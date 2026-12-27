-- ============================================================================
-- TARGET V1 — 0178 AMORTIZACIÓN DE LOTES (owner 2026-12-27)
--
--   Owner 2026-12-27: the renglón «Amortizaciones» of the statement (0177) takes the cost of each NEW flock:
--   · the cost of a flock = the purchase of the chicks + its rearing: the expenses the owner assigns to it («Lote» in the expense) and
--     the rearing feed (the consumption of the feed types marked «de recría» while the flock is rearing; two flocks rearing at once
--     share it by bird-days). While it rears, that cost does not lower the result: it is an investment (apart).
--   · from the month it starts laying (the date the owner sets), the cost in equal parts over the months the owner chooses; no salvage
--     value (the culled hens are sold as a normal sale); a flock that leaves earlier takes what is left in the month it leaves.
--   · only new flocks: entered from flock_amortization_start() (2026-12-01); the flocks already laying and the past months stay as they are.
--   1. feed_type.is_rearing (seeded: Pre Inicio, Recría, Pre Postura). 2. flock_amortization, purchase_flock (RLS, ADMIN read; written
--   only through set_flock_amortization / set_purchase_flock, DEFINER, ADMIN, audited: 254 → 256). 3. flock_rearing_feed,
--   flock_lote_cost, fin_purchase_flock (security_invoker). 4. pnl_line_item. 5. pnl_line_detail, pnl_summary.
--   6. [owner 2026-12-27] the cost of a feed ingredient purchase and of a feed / carton freight with Factura A = its total minus the
--      recoverable VAT and perceptions of ITS invoice, as the P&L and carton_purchase already do (purchases.amount_net is not that
--      net: many Factura A expenses keep it equal to the total, so Alimento costed them with VAT): report_feed_purchase and
--      carton_purchase re-created, same columns.
-- ============================================================================

-- ── 1. the feed types of the rearing ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE feed_type ADD COLUMN is_rearing BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN feed_type.is_rearing IS
  'Rearing feed (0178): while a new flock rears, its consumption is part of the flock''s cost (amortized from laying), not of the cost of goods sold';
UPDATE feed_type SET is_rearing = true
 WHERE translate(lower(nombre), 'áéíóúüñ', 'aeiouun') ~ '(pre[ -]?inicio|recria|pre[ -]?postura)';

-- ── 2. the amortization of a new flock and the expenses that are part of its cost ────────────────────────────────────────
CREATE FUNCTION flock_amortization_start() RETURNS DATE LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-12-01' $$;
ALTER FUNCTION flock_amortization_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION flock_amortization_start() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION flock_amortization_start() TO authenticated;

CREATE TABLE flock_amortization (
  flock_id     UUID PRIMARY KEY REFERENCES flocks(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  laying_start DATE,
  months       INT NOT NULL CHECK (months BETWEEN 1 AND 60),
  set_by       UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  set_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE flock_amortization IS 'A new flock amortized (0178): from the month laying_start falls in, its cost over months';
ALTER TABLE flock_amortization OWNER TO postgres;
ALTER TABLE flock_amortization ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON flock_amortization FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON flock_amortization TO authenticated;
CREATE POLICY flock_amortization_admin_select ON flock_amortization FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE purchase_flock (
  purchase_root_id UUID PRIMARY KEY REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  flock_id         UUID NOT NULL REFERENCES flock_amortization(flock_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  set_by           UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  set_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE purchase_flock IS 'An expense that is part of the cost of a new flock (0178): an investment, amortized with the flock';
ALTER TABLE purchase_flock OWNER TO postgres;
ALTER TABLE purchase_flock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON purchase_flock FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON purchase_flock TO authenticated;
CREATE POLICY purchase_flock_admin_select ON purchase_flock FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');
CREATE INDEX idx_purchase_flock_flock ON purchase_flock (flock_id);

-- p_laying_start NULL = still rearing; p_months NULL = the flock is not amortized any more (only with no expense assigned)
CREATE FUNCTION set_flock_amortization(p_flock_id UUID, p_laying_start DATE, p_months INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_flock flocks;
  v_old   flock_amortization;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  SELECT * INTO v_flock FROM flocks WHERE id = p_flock_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FLOCK_NOT_FOUND'; END IF;
  SELECT * INTO v_old FROM flock_amortization WHERE flock_id = p_flock_id FOR UPDATE;
  IF p_months IS NULL THEN
    IF v_old.flock_id IS NULL THEN RAISE EXCEPTION 'NO_CHANGES'; END IF;
    IF EXISTS (SELECT 1 FROM purchase_flock WHERE flock_id = p_flock_id) THEN
      RAISE EXCEPTION 'FLOCK_HAS_EXPENSES: remove the expenses of the flock first';
    END IF;
    DELETE FROM flock_amortization WHERE flock_id = p_flock_id;
  ELSE
    IF v_flock.entry_date < flock_amortization_start() THEN
      RAISE EXCEPTION 'FLOCK_NOT_NEW: only flocks entered from % are amortized', flock_amortization_start();
    END IF;
    IF p_months < 1 OR p_months > 60 THEN RAISE EXCEPTION 'INVALID_MONTHS: between 1 and 60'; END IF;
    IF p_laying_start IS NOT NULL AND p_laying_start < v_flock.entry_date THEN
      RAISE EXCEPTION 'LAYING_BEFORE_ENTRY: the flock entered on %', v_flock.entry_date;
    END IF;
    IF p_laying_start IS NOT NULL AND EXISTS (
         SELECT 1 FROM purchase_flock pf JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = pf.purchase_root_id
          WHERE pf.flock_id = p_flock_id AND pu.economic_date >= p_laying_start) THEN
      RAISE EXCEPTION 'EXPENSE_AFTER_LAYING: an expense of the flock is dated from the laying start on';
    END IF;
    IF v_old.flock_id IS NOT NULL AND v_old.laying_start IS NOT DISTINCT FROM p_laying_start AND v_old.months = p_months THEN
      RAISE EXCEPTION 'NO_CHANGES';
    END IF;
    INSERT INTO flock_amortization (flock_id, laying_start, months, set_by, set_at) VALUES (p_flock_id, p_laying_start, p_months, v_uid, NOW())
    ON CONFLICT (flock_id) DO UPDATE SET laying_start = EXCLUDED.laying_start, months = EXCLUDED.months, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('flock_amortization', p_flock_id::TEXT, CASE WHEN p_months IS NULL THEN 'REMOVE' WHEN v_old.flock_id IS NULL THEN 'SET' ELSE 'CHANGE' END,
          CASE WHEN v_old.flock_id IS NULL THEN NULL ELSE jsonb_build_object('laying_start', v_old.laying_start, 'months', v_old.months) END,
          CASE WHEN p_months IS NULL THEN NULL ELSE jsonb_build_object('laying_start', p_laying_start, 'months', p_months) END, v_uid);
  RETURN jsonb_build_object('flock_id', p_flock_id, 'laying_start', p_laying_start, 'months', p_months);
END $$;
ALTER FUNCTION set_flock_amortization(UUID, DATE, INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_flock_amortization(UUID, DATE, INT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_flock_amortization(UUID, DATE, INT) TO authenticated;

-- p_flock_id NULL = the expense is not of a flock any more
CREATE FUNCTION set_purchase_flock(p_purchase_id UUID, p_flock_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_root UUID;
  v_cur  purchases;
  v_cat  expense_category;
  v_am   flock_amortization;
  v_old  purchase_flock;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_purchase_id) THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  v_root := purchase_chain_root(p_purchase_id);
  SELECT * INTO v_old FROM purchase_flock WHERE purchase_root_id = v_root FOR UPDATE;
  IF v_old.flock_id IS NOT DISTINCT FROM p_flock_id THEN RAISE EXCEPTION 'NO_CHANGES'; END IF;
  IF p_flock_id IS NULL THEN
    DELETE FROM purchase_flock WHERE purchase_root_id = v_root;
  ELSE
    IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = v_root) THEN RAISE EXCEPTION 'PURCHASE_ANNULLED'; END IF;
    SELECT * INTO v_cur FROM purchases WHERE is_current AND purchase_chain_root(id) = v_root;
    SELECT * INTO v_cat FROM expense_category WHERE id = v_cur.expense_category_id;
    -- the feed ingredients / feed freight and the cartons are stock (their cost comes from the consumption): never a flock's expense
    IF v_cat.feed_ingredient_id IS NOT NULL OR v_cat.is_feed_freight OR v_cat.is_carton OR v_cat.is_carton_freight THEN
      RAISE EXCEPTION 'PURCHASE_IS_STOCK: feed ingredients and cartons are stock';
    END IF;
    SELECT * INTO v_am FROM flock_amortization WHERE flock_id = p_flock_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'FLOCK_NOT_AMORTIZED: set the amortization of the flock first'; END IF;
    IF v_am.laying_start IS NOT NULL AND v_cur.economic_date >= v_am.laying_start THEN
      RAISE EXCEPTION 'FLOCK_ALREADY_LAYING: the flock lays since %', v_am.laying_start;
    END IF;
    INSERT INTO purchase_flock (purchase_root_id, flock_id, set_by, set_at) VALUES (v_root, p_flock_id, v_uid, NOW())
    ON CONFLICT (purchase_root_id) DO UPDATE SET flock_id = EXCLUDED.flock_id, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('purchase_flock', v_root::TEXT, CASE WHEN p_flock_id IS NULL THEN 'REMOVE' WHEN v_old.purchase_root_id IS NULL THEN 'SET' ELSE 'CHANGE' END,
          CASE WHEN v_old.purchase_root_id IS NULL THEN NULL ELSE jsonb_build_object('flock_id', v_old.flock_id) END,
          jsonb_build_object('flock_id', p_flock_id), v_uid);
  RETURN jsonb_build_object('purchase_root_id', v_root, 'flock_id', p_flock_id);
END $$;
ALTER FUNCTION set_purchase_flock(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_purchase_flock(UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_purchase_flock(UUID, UUID) TO authenticated;

-- ── 3. the rearing feed of each new flock and the cost of each new flock ─────────────────────────────────────────────────
-- each month with consumption of a rearing type: shared among the new flocks rearing in that month by bird-days (initial birds × days
-- between its entry and its laying start / exit, inside the month); a month with no new flock rearing keeps it in the cost of goods sold
CREATE VIEW flock_rearing_feed WITH (security_invoker = true) AS
WITH m AS (
  SELECT cc.period, cc.feed_type_id, cc.feed_type_nombre, cc.consumption_cost
    FROM report_feed_consumption_cost cc
    JOIN feed_type ft ON ft.id = cc.feed_type_id
   WHERE ft.is_rearing AND cc.period >= feed_cost_start() AND cc.consumption_cost IS NOT NULL AND cc.consumption_cost <> 0
), r AS (
  SELECT p.period, fa.flock_id,
         f.initial_population * greatest(0, least(coalesce(fa.laying_start, f.exit_date, 'infinity'::DATE), (p.period + INTERVAL '1 month')::DATE)
                                              - greatest(f.entry_date, p.period)) AS bird_days
    FROM (SELECT DISTINCT period FROM m) p
    CROSS JOIN flock_amortization fa
    JOIN flocks f ON f.id = fa.flock_id
)
SELECT m.period, m.feed_type_id, m.feed_type_nombre::TEXT AS feed_type_nombre, r.flock_id,
       round(m.consumption_cost * r.bird_days / sum(r.bird_days) OVER (PARTITION BY m.period, m.feed_type_id), 2)::NUMERIC(15,2) AS amount
  FROM m JOIN r ON r.period = m.period AND r.bird_days > 0;
ALTER VIEW flock_rearing_feed OWNER TO postgres;
REVOKE ALL ON flock_rearing_feed FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON flock_rearing_feed TO authenticated;

-- the cost of each new flock = what its pnl_line_item INVERSIONES lines add up to: its expenses as the P&L counts them (without the
-- recoverable IVA of a Factura A; the Mercado Pago rounding, what left the cash, the freight allocated to them) + its rearing feed
CREATE VIEW flock_lote_cost WITH (security_invoker = true) AS
SELECT fa.flock_id, fa.laying_start, fa.months,
       coalesce(g.gastos, 0)::NUMERIC(15,2) AS gastos,
       coalesce(a.alimento, 0)::NUMERIC(15,2) AS alimento,
       (coalesce(g.gastos, 0) + coalesce(a.alimento, 0))::NUMERIC(15,2) AS total,
       coalesce(g.n, 0) AS expenses
  FROM flock_amortization fa
  LEFT JOIN LATERAL (
    SELECT sum(x.amount) AS gastos, count(DISTINCT x.root) FILTER (WHERE x.k = 'P') AS n FROM (
      SELECT 'P' AS k, pf.purchase_root_id AS root, pu.amount_total - (SELECT coalesce(sum(c.tax_amount), 0) FROM fiscal_document fd
               JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
              WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') AS amount
        FROM purchase_flock pf JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = pf.purchase_root_id
       WHERE pf.flock_id = fa.flock_id AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = pf.purchase_root_id)
      UNION ALL
      SELECT 'R', s.purchase_root_id, s.rounding FROM purchase_mp_settlement s JOIN purchase_flock pf ON pf.purchase_root_id = s.purchase_root_id
       WHERE pf.flock_id = fa.flock_id AND s.rounding <> 0 AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = s.purchase_root_id)
      UNION ALL
      SELECT 'C', r.purchase_root_id, r.difference FROM cash_payment_real r JOIN purchase_flock pf ON pf.purchase_root_id = r.purchase_root_id
       WHERE pf.flock_id = fa.flock_id AND NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment x WHERE x.cash_payment_real_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.purchase_root_id)
      UNION ALL
      SELECT 'F', pf.purchase_root_id, al.allocated_amount FROM freight_allocation al
        JOIN freight f ON f.id = al.freight_id AND f.is_current
        JOIN purchases pu ON pu.id = al.purchase_id
        JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)
       WHERE pf.flock_id = fa.flock_id) x) g ON true
  LEFT JOIN LATERAL (SELECT sum(r.amount) AS alimento FROM flock_rearing_feed r WHERE r.flock_id = fa.flock_id) a ON true;
ALTER VIEW flock_lote_cost OWNER TO postgres;
REVOKE ALL ON flock_lote_cost FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON flock_lote_cost TO authenticated;

-- The flock of each expense, any version of its chain (the screens show it like the tag: fin_purchase_tag).
CREATE VIEW fin_purchase_flock WITH (security_invoker = true) AS
SELECT pu.id AS purchase_id, pf.purchase_root_id, pf.flock_id
  FROM purchases pu
  JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)
 WHERE (SELECT current_app_role()) = 'ADMIN';
ALTER VIEW fin_purchase_flock OWNER TO postgres;
REVOKE ALL ON fin_purchase_flock FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_purchase_flock TO authenticated;

-- ── 4. P&L: pnl_line_item (the 0176 body; [0178] a new flock's expenses and rearing feed are its cost, and its amortization) ─────
CREATE OR REPLACE VIEW pnl_line_item
WITH (security_invoker = true)
AS
SELECT u.bucket, u.business_date, date_trunc('month', u.business_date)::DATE AS period,
       u.signed_amount, u.source_entity_type, u.source_entity_id,
       u.expense_category_id, u.nature, u.project_id, u.description
FROM (
  SELECT 'VENTAS_NETAS'::TEXT AS bucket, p.delivered_date AS business_date,
         SUM(l.subtotal)::NUMERIC(15,2) AS signed_amount,
         'pedidos'::TEXT AS source_entity_type, p.id::TEXT AS source_entity_id,
         NULL::UUID AS expense_category_id, NULL::purchase_nature AS nature, NULL::UUID AS project_id,
         c.nombre::TEXT AS description
    FROM pedidos p
    JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
    JOIN clients c ON c.id = p.cliente_id
   WHERE p.estado = 'DELIVERED'
   GROUP BY p.id, p.delivered_date, c.nombre

  UNION ALL
  SELECT CASE WHEN pf.flock_id IS NOT NULL THEN 'INVERSIONES' ELSE CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END END,   -- [0178] a new flock's expense: its cost
         -- [0158] the month it belongs to (k = 0) and, for an expense spread over n months, the first day of each later month
         CASE WHEN k.k = 0 THEN pu.economic_date ELSE (date_trunc('month', pu.economic_date) + make_interval(months => k.k))::DATE END,
         -- [0158] without the recoverable VAT of its Factura A (IVA and percepción de IVA: crédito fiscal), split evenly; the last part
         -- takes the cents
         -(CASE WHEN k.k < n.n - 1 THEN round((pu.amount_total - iva.recuperable) / n.n, 2)
                ELSE (pu.amount_total - iva.recuperable) - round((pu.amount_total - iva.recuperable) / n.n, 2) * (n.n - 1) END),
         'purchases', pu.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || CASE WHEN n.n > 1 THEN ' (mes ' || (k.k + 1) || ' de ' || n.n || ')' ELSE '' END)::TEXT
    FROM purchases pu
    JOIN expense_category ec ON ec.id = pu.expense_category_id
    LEFT JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)   -- [0178]
    CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                          FROM fiscal_document fd
                          JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                         WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') iva
    CROSS JOIN LATERAL (SELECT coalesce((SELECT a.months FROM purchase_accrual a WHERE a.purchase_root_id = purchase_chain_root(pu.id)), 1)::INT AS n) n
    CROSS JOIN LATERAL generate_series(0, n.n - 1) AS k(k)
   WHERE pu.is_current AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(pu.id))
     -- [0126] feed ingredients and feed freight are stock, not expense, from feed_cost_start()
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     -- [0164] carton purchases and their freight are stock from carton_cost_start(): the P&L takes the cartons dispatched × cost
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())

  UNION ALL
  -- [0139] the rounding of a Mercado Pago link (the movement paid up to $1 more / less than the expense): part of THAT expense — same
  -- bucket, category, nature, date and exclusions (owner 2026-11-25: «la diferencia va al gasto», no other category)
  SELECT CASE WHEN pf.flock_id IS NOT NULL THEN 'INVERSIONES' ELSE CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END END,   -- [0178] a new flock's expense: its cost
         pu.economic_date, -s.rounding,
         'purchase_mp_rounding', s.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (redondeo del pago Mercado Pago)')::TEXT
    FROM purchase_mp_settlement s
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = s.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
    LEFT JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)   -- [0178]
   WHERE s.rounding <> 0
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = s.purchase_root_id)
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())   -- [0164]

  UNION ALL
  SELECT CASE WHEN pf.flock_id IS NOT NULL THEN 'INVERSIONES' ELSE CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END END,   -- [0178] a new flock's expense: its cost
         f.economic_date, -fa.allocated_amount,
         'freight_allocation', fa.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(f.document_ref, 'flete asignado')::TEXT
    FROM freight_allocation fa
    JOIN freight f ON f.id = fa.freight_id AND f.is_current
    JOIN purchases pu ON pu.id = fa.purchase_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
    LEFT JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)   -- [0178]
   -- [0126] freight allocated to a feed-ingredient purchase follows the purchase
   WHERE NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         f.economic_date,
         -(f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0)),
         'freight', f.id::TEXT, f.expense_category_id, NULL::purchase_nature, NULL::UUID,
         coalesce(f.document_ref, ec.nombre)::TEXT
    FROM freight f
    JOIN expense_category ec ON ec.id = f.expense_category_id
   WHERE f.is_current
     AND f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0) <> 0
     -- [0126] unallocated freight of a feed-freight category is not expense either
     AND NOT (ec.is_feed_freight AND f.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE e.event_type WHEN 'WITHDRAWAL' THEN 'RETIROS'
                           ELSE CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END END,
         e.event_date, -e.amount,
         'sales_session_cash_event', e.id::TEXT, e.expense_category_id, NULL::purchase_nature, NULL::UUID,
         e.reason
    FROM sales_session_cash_event e
    LEFT JOIN expense_category ec ON ec.id = e.expense_category_id
   WHERE e.event_type IN ('EXPENSE', 'WITHDRAWAL')

  UNION ALL
  -- [ADR-016] summarized Feria closing, current version: the aggregate expense, once, by its category class
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         sc.closing_date, -sc.expenses,
         'sales_session_closing', sc.id::TEXT, sc.expense_category_id, NULL::purchase_nature, NULL::UUID,
         'Gastos de Feria'::TEXT
    FROM sales_session_closing sc
    JOIN expense_category ec ON ec.id = sc.expense_category_id
   WHERE sc.is_current AND sc.expenses <> 0

  UNION ALL
  -- [ADR-016] "Diferencia de caja": counted − expected, current version, once (overage > 0, shortage < 0)
  SELECT 'DIFERENCIA_CAJA',
         sc.closing_date, sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses),
         'sales_session_closing', sc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Diferencia de caja (Feria)'::TEXT
    FROM sales_session_closing sc
   WHERE sc.is_current AND sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses) <> 0

  UNION ALL
  -- [0153] Feria V2: «Diferencia de caja» of the current closing ([0154] its ajuste: the sales are the real money; a 0153 closing: real − expected)
  SELECT 'DIFERENCIA_CAJA', fc.fecha, coalesce(fc.ajuste, fc.diferencia),
         'feria_cierre', fc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('Diferencia de caja (' || feria_etiqueta(fc.fecha) || ')')::TEXT
    FROM feria_cierre fc
   WHERE fc.estado = 'VIGENTE' AND coalesce(fc.ajuste, fc.diferencia) <> 0

  UNION ALL
  SELECT 'COSTOS_INDIRECTOS', m.occurred_date, -abs(m.fee_amount),
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('MP fee ' || m.movement_kind)::TEXT
    FROM mp_financial_movement m
   WHERE m.fee_amount <> 0

  UNION ALL
  SELECT 'OTROS_INGRESOS_FINANCIEROS', m.occurred_date, m.net_amount,
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'MP yield'::TEXT
    FROM mp_financial_movement m
   WHERE m.movement_kind = 'yield'

  UNION ALL
  -- [0174] the yield of the Mercado Pago reserve (it stays inside the reserve: a balance update or the excess of a withdrawal), not annulled
  SELECT 'OTROS_INGRESOS_FINANCIEROS', y.effective_date, y.amount,
         'mp_reserve_yield', y.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Rendimiento de la reserva de Mercado Pago'::TEXT
    FROM mp_reserve_yield y
   WHERE NOT EXISTS (SELECT 1 FROM mp_reserve_yield_annulment an WHERE an.yield_id = y.id)

  UNION ALL
  SELECT CASE me.event_type WHEN 'RETIRO' THEN 'RETIROS' ELSE 'RESERVAS_INTERNAS' END,
         me.effective_date,
         CASE WHEN me.compensates_event_id IS NULL THEN -me.amount ELSE me.amount END,
         'management_event', me.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         me.reason
    FROM management_event me
   WHERE me.event_type::TEXT IN ('RETIRO', 'RESERVA_INTERNA')   -- [0152] an aporte de socio is never in the P&L

  UNION ALL
  -- [0101] a registered expense without a current purchase on its payment: SIN CLASIFICAR (once; the purchase replaces it)
  SELECT 'GASTOS_SIN_CLASIFICAR', ep.economic_date, -ep.amount,
         'expense_pending_classification', ep.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         (ep.concept || ' (sin clasificar)')::TEXT
    FROM expense_pending_classification ep
   WHERE NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = ep.payment_operation_id AND pu.is_current)

  UNION ALL
  -- [0126] the feed consumed in a closed month, at its recipe cost per kg (from feed_cost_start())
  SELECT 'COSTOS_DIRECTOS', (cc.period + INTERVAL '1 month - 1 day')::DATE, -cc.consumption_cost,
         'feed_consumption', (cc.feed_type_id::TEXT || ':' || cc.period::TEXT), NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Alimento consumido — ' || cc.feed_type_nombre)::TEXT
    FROM report_feed_consumption_cost cc
   WHERE cc.period >= feed_cost_start() AND cc.consumption_cost IS NOT NULL AND cc.consumption_cost <> 0

  UNION ALL
  -- [0159] ventas brutas = what the client pays: a Factura A sale is recorded at its net amount, so its invoiced IVA is added back (on
  -- the invoice date); a credit note of a Factura A takes it away again. The IVA itself leaves below, with the collections.
  SELECT 'VENTAS_NETAS', d.document_date, sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA cobrado al cliente (Factura A' || coalesce(' ' || d.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'INVOICE_A'
   GROUP BY d.id, d.document_date, d.external_number

  UNION ALL
  SELECT 'VENTAS_NETAS', d.document_date, -sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de nota de crédito' || coalesce(' ' || d.external_number, '') || ' (Factura A' || coalesce(' ' || o.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document o ON o.id = d.cancels_document_id AND o.document_type = 'INVOICE_A'
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'CREDIT_NOTE'
   GROUP BY d.id, d.document_date, d.external_number, o.external_number

  UNION ALL
  -- [0159] the IVA of the sales (owner 2026-12-14): 21 % included in what is collected through Mercado Pago (the base of «Facturar cobros
  -- MP», mp_cobro) — one line a day, on the day it came in. Cash collections keep their full amount.
  SELECT 'VENTAS_NETAS', mc.business_date, -round(sum(mc.amount) * 21 / 121, 2),
         'mp_cobro', mc.business_date::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de cobros Mercado Pago (' || count(*) || CASE WHEN count(*) = 1 THEN ' cobro' ELSE ' cobros' END || ')')::TEXT
    FROM mp_cobro mc
   WHERE mc.business_date >= feed_cost_start()   -- from November 2026, as the feed consumption: before it the ERP had no sales
   GROUP BY mc.business_date

  UNION ALL
  -- [0159] … and 21 % included in what a client paid by bank transfer or cheque (a collection on a bank account, or by transfer / cheque
  -- outside Mercado Pago), on its date; an annulled collection does not count
  SELECT 'VENTAS_NETAS', co.effective_date, -round(co.amount * 21 / 121, 2),
         'collections', co.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de cobro por ' || CASE co.payment_method::TEXT WHEN 'CHEQUE' THEN 'cheque' ELSE 'banco' END || ' — ' || cl.nombre)::TEXT
    FROM collections co
    JOIN financial_account fa ON fa.id = co.financial_account_id
    JOIN clients cl ON cl.id = co.cliente_id
   WHERE fa.account_type::TEXT <> 'EXTERNAL_SERVICE'
     AND (fa.account_type::TEXT = 'BANK_ACCOUNT' OR co.payment_method::TEXT IN ('TRANSFER', 'CHEQUE'))
     AND NOT EXISTS (SELECT 1 FROM collection_reversal r WHERE r.collection_id = co.id)
     AND co.effective_date >= feed_cost_start()

  UNION ALL
  -- [0164] the cartons used, one line per carton type: cartons dispatched in the month × its cost per carton (carton_month), on the
  -- last day of the month
  SELECT 'COSTOS_DIRECTOS', (cm.period + INTERVAL '1 month - 1 day')::DATE, -cm.costo,
         'carton_consumption', cm.period::TEXT || ':' || cm.expense_category_id::TEXT, NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         (cm.tipo || ' — ' || trim(to_char(cm.cartones_despachados, 'FM999G999G990')) || ' usados')::TEXT
    FROM carton_month cm
   WHERE cm.costo IS NOT NULL AND cm.costo <> 0

  UNION ALL
  -- [0168] what left the cash for an expense paid in cash differs from what was loaded: the difference is part of THAT expense — same
  -- bucket, category, nature, date and exclusions as 0139's Mercado Pago rounding (owner 2026-12-17: «el gasto real es lo que salió»)
  SELECT CASE WHEN pf.flock_id IS NOT NULL THEN 'INVERSIONES' ELSE CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END END,   -- [0178] a new flock's expense: its cost
         pu.economic_date, -r.difference,
         'cash_payment_real', r.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (lo que salió de caja)')::TEXT
    FROM cash_payment_real r
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = r.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
    LEFT JOIN purchase_flock pf ON pf.purchase_root_id = purchase_chain_root(pu.id)   -- [0178]
   WHERE NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment a WHERE a.cash_payment_real_id = r.id)
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.purchase_root_id)
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())

  UNION ALL
  -- [0176] eggs given to an employee (owner 2026-12-27: «como venta», at the price set each time): a sale on its date, maples × price;
  -- an annulled one does not count
  SELECT 'VENTAS_NETAS', d.business_date, d.amount,
         'employee_debt', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('Huevos a ' || btrim(regexp_replace(ec.nombre, '^\s*sueldo\s+', '', 'i')))::TEXT
    FROM employee_debt d
    JOIN employee e ON e.id = d.employee_id
    JOIN expense_category ec ON ec.id = e.expense_category_id
   WHERE d.kind = 'HUEVOS' AND NOT EXISTS (SELECT 1 FROM employee_debt_annulment a WHERE a.debt_id = d.id)

  UNION ALL
  -- [0178] the rearing feed of a new flock leaves the cost of goods sold (a positive line next to the consumption of its type) …
  SELECT 'COSTOS_DIRECTOS', (r.period + INTERVAL '1 month - 1 day')::DATE, r.amount,
         'feed_consumption', (r.feed_type_id::TEXT || ':' || r.period::TEXT || ':' || r.flock_id::TEXT), NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Alimento de recría al costo del lote ' || s.nombre || ' — ' || r.feed_type_nombre)::TEXT
    FROM flock_rearing_feed r
    JOIN flocks f ON f.id = r.flock_id
    JOIN sheds s ON s.id = f.shed_id

  UNION ALL
  -- [0178] … and is part of the flock's cost (an investment, apart from the result)
  SELECT 'INVERSIONES', (r.period + INTERVAL '1 month - 1 day')::DATE, -r.amount,
         'flock_rearing_feed', (r.feed_type_id::TEXT || ':' || r.period::TEXT || ':' || r.flock_id::TEXT), NULL::UUID, 'INVESTMENT'::purchase_nature, NULL::UUID,
         ('Alimento de recría — lote ' || s.nombre || ' (' || r.feed_type_nombre || ')')::TEXT
    FROM flock_rearing_feed r
    JOIN flocks f ON f.id = r.flock_id
    JOIN sheds s ON s.id = f.shed_id

  UNION ALL
  -- [0178] the amortization of a new flock (owner 2026-12-27): its cost in equal parts over its months from the month it starts laying,
  -- one line per month on its last day, up to the current month; the last part takes the cents; a flock that leaves before its last
  -- month takes what is left in the month it leaves
  SELECT 'COSTOS_DIRECTOS', (date_trunc('month', c.laying_start) + make_interval(months => k.k + 1) - INTERVAL '1 day')::DATE,
         -(CASE WHEN k.k < n.n - 1 THEN round(c.total / c.months, 2) ELSE c.total - round(c.total / c.months, 2) * (n.n - 1) END),
         'flock_amortization', (c.flock_id::TEXT || ':' || k.k), NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Amortización del lote ' || s.nombre || ' (mes ' || (k.k + 1) || ' de ' || c.months || ')')::TEXT
    FROM flock_lote_cost c
    JOIN flocks f ON f.id = c.flock_id
    JOIN sheds s ON s.id = f.shed_id
    CROSS JOIN LATERAL (SELECT CASE WHEN f.exit_date IS NULL THEN c.months
                                    ELSE greatest(1, least(c.months, ((extract(year FROM f.exit_date) - extract(year FROM c.laying_start)) * 12
                                                                     + extract(month FROM f.exit_date) - extract(month FROM c.laying_start))::INT + 1)) END AS n) n
    CROSS JOIN LATERAL generate_series(0, n.n - 1) AS k(k)
   WHERE c.laying_start IS NOT NULL AND c.total <> 0
     AND date_trunc('month', c.laying_start) + make_interval(months => k.k) <= date_trunc('month', (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- ── 5. pnl_line_detail (the 0177 body; [0178]) and pnl_summary (the 0177 body; [0178] amortizaciones = the AMORTIZACIONES line) ──
CREATE OR REPLACE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
          WHEN l.source_entity_type = 'employee_debt' THEN 'Huevos al personal'   -- [0176]
          WHEN l.source_entity_type = 'fiscal_document' THEN 'IVA de Facturas A'   -- [0177] added back to the sales (with IVA)
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'IVA de ventas'
          WHEN l.source_entity_type = 'carton_consumption' THEN 'Cartones'
          WHEN l.source_entity_type = 'flock_amortization' THEN 'Amortización de lotes'   -- [0178]
          WHEN l.source_entity_type = 'flock_rearing_feed' THEN 'Alimento de recría (costo del lote)'   -- [0178]
          WHEN l.source_entity_type = 'feed_consumption' THEN 'Alimento consumido'
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(g.nombre, 'Sin grupo')
          WHEN l.source_entity_type = 'mp_reserve_yield' THEN 'Rendimientos de la reserva'   -- [0174]
          WHEN l.source_entity_type = 'mp_financial_movement' THEN 'Rendimientos Mercado Pago'
          WHEN l.bucket = 'GASTOS_SIN_CLASIFICAR' THEN 'Sin clasificar'
          WHEN l.bucket = 'DIFERENCIA_CAJA' THEN 'Ferias'
          WHEN l.bucket = 'RETIROS' THEN 'Retiros de socios'
          WHEN l.bucket = 'RESERVAS_INTERNAS' THEN 'Reservas internas'
          ELSE 'Otros' END)::TEXT AS grupo,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN l.description
          WHEN l.source_entity_type = 'employee_debt' THEN l.description   -- [0176]
          WHEN l.source_entity_type = 'mp_cobro' THEN 'Cobros Mercado Pago'
          WHEN l.source_entity_type = 'collections' THEN 'Cobros por banco o cheque'
          WHEN l.bucket = 'VENTAS_NETAS' AND l.signed_amount >= 0 THEN 'Facturas A (IVA cobrado al cliente)'
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'Notas de crédito'
          WHEN l.source_entity_type = 'feed_consumption' THEN l.description
          WHEN l.source_entity_type = 'carton_consumption' THEN l.description
          WHEN l.source_entity_type IN ('flock_amortization', 'flock_rearing_feed') THEN l.description   -- [0178]
          WHEN l.bucket = 'RETIROS' AND soc.nombre IS NOT NULL THEN soc.nombre::TEXT   -- [0164] one row per socio
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(ec.nombre, 'Sin categoría')
          ELSE coalesce(l.description, l.source_entity_type) END)::TEXT AS detalle,
       -- [0177] the line of the owner's statement (owner 2026-12-27): what the bucket decides first (sales, IVA, financial, extraordinary,
       -- investments, partners), then the feed / cartons consumed, the Feria cash difference and the Mercado Pago fees, then the
       -- subcategory's pnl_line; an expense without one (or not classified yet) is SIN_UBICAR — shown, never left out
       (CASE
          WHEN l.bucket = 'VENTAS_NETAS' THEN CASE WHEN l.source_entity_type IN ('mp_cobro', 'collections') THEN 'IVA_VENTAS' ELSE 'VENTAS' END
          WHEN l.bucket = 'OTROS_INGRESOS_FINANCIEROS' THEN 'RENDIMIENTOS'
          WHEN l.bucket = 'REINVERSION' THEN 'EXTRAORDINARIOS'
          WHEN l.bucket = 'INVERSIONES' THEN 'INVERSIONES'
          WHEN l.bucket = 'RETIROS' THEN 'RETIROS'
          WHEN l.bucket = 'RESERVAS_INTERNAS' THEN 'RESERVAS'
          WHEN l.source_entity_type = 'flock_amortization' THEN 'AMORTIZACIONES'   -- [0178]
          WHEN l.source_entity_type IN ('feed_consumption', 'carton_consumption') THEN 'COSTO_VENDIDO'
          WHEN l.bucket = 'DIFERENCIA_CAJA' THEN 'VARIABLES'
          WHEN l.source_entity_type = 'mp_financial_movement' THEN 'VARIABLES'
          WHEN l.bucket = 'GASTOS_SIN_CLASIFICAR' THEN 'SIN_UBICAR'
          ELSE coalesce(ec.pnl_line, 'SIN_UBICAR') END)::TEXT AS renglon
  FROM pnl_line_item l
  LEFT JOIN expense_category ec ON ec.id = l.expense_category_id
  LEFT JOIN expense_category_group g ON g.id = ec.group_id
  LEFT JOIN management_event me ON l.source_entity_type = 'management_event' AND me.id::TEXT = l.source_entity_id
  LEFT JOIN expense_category soc ON soc.id = me.socio_category_id;

CREATE OR REPLACE VIEW pnl_summary
WITH (security_invoker = true)
AS
WITH b AS (
  SELECT period,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'VENTAS_NETAS'), 0)               AS ventas_netas_devengadas,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'COSTOS_DIRECTOS'), 0)            AS costos_directos,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'COSTOS_INDIRECTOS'), 0)          AS costos_indirectos,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'DIFERENCIA_CAJA'), 0)            AS diferencia_caja,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'OTROS_INGRESOS_FINANCIEROS'), 0) AS otros_ingresos_financieros,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'REINVERSION'), 0)                AS reinversion,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'RETIROS'), 0)                    AS retiros,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'RESERVAS_INTERNAS'), 0)          AS reservas_internas,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'INVERSIONES'), 0)                AS inversiones,
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'GASTOS_SIN_CLASIFICAR'), 0)      AS gastos_sin_clasificar,
         -- [0164] costos directos of the owner's statement: only the feed consumed and the cartons used
         COALESCE(SUM(signed_amount) FILTER (WHERE source_entity_type IN ('feed_consumption', 'carton_consumption')), 0) AS alimento_cartones,
         -- [0177] the lines of the owner's statement (pnl_line_detail.renglon)
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'VENTAS'), 0)          AS r_ventas,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'IVA_VENTAS'), 0)      AS r_iva,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'COSTO_VENDIDO'), 0)   AS r_costo_vendido,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'VARIABLES'), 0)       AS r_variables,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'PERSONAL'), 0)        AS r_personal,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'SERVICIOS'), 0)       AS r_servicios,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'MANTENIMIENTO'), 0)   AS r_mantenimiento,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'IMPUESTOS'), 0)       AS r_impuestos,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'OTROS'), 0)           AS r_otros,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'SIN_UBICAR'), 0)      AS r_sin_ubicar,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'CREDITOS'), 0)        AS r_creditos,
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'AMORTIZACIONES'), 0)  AS r_amortizaciones   -- [0178]
    FROM pnl_line_detail   -- [0177] pnl_line_item's rows with their line (one pass)
   GROUP BY period
), f AS (
  -- [0164] facturadas = what came in through Mercado Pago and the banks in the month, without its IVA (owner 2026-12-16: «se factura
  -- lo que entra»; known every day, before the invoices are issued — at month end it matches Fiscal); the rest of the sales are cash
  SELECT period, cobrado_mp + cobrado_banco - iva_cobros AS facturadas FROM pnl_sales_vat
), r AS (
  SELECT b.*, coalesce(f.facturadas, 0) AS facturadas,
         -- [0164] before taxes: the operating result + financial income + the operating reinvestment
         b.ventas_netas_devengadas + b.costos_directos + b.costos_indirectos + b.diferencia_caja + b.gastos_sin_clasificar
           + b.otros_ingresos_financieros + b.reinversion AS antes_impuestos,
         b.ventas_netas_devengadas + b.costos_directos + b.costos_indirectos + b.diferencia_caja + b.gastos_sin_clasificar
           + b.otros_ingresos_financieros AS antes_ganancias,
         (SELECT s.income_tax_rate FROM pnl_setting s) AS tasa
    FROM b LEFT JOIN f ON f.period = b.period
)
SELECT period,
       ventas_netas_devengadas,
       costos_directos,
       costos_indirectos,
       ventas_netas_devengadas + costos_directos + costos_indirectos + diferencia_caja + gastos_sin_clasificar AS resultado_operativo,
       otros_ingresos_financieros,
       antes_ganancias AS resultado_antes_de_reinversion,
       reinversion,
       antes_ganancias + reinversion AS resultado_post_reinversion,
       retiros,
       antes_ganancias + reinversion + retiros AS disponible_post_retiros,
       reservas_internas,
       antes_ganancias + reinversion + retiros + reservas_internas AS post_reservas,
       inversiones,
       antes_ganancias + reinversion + retiros + reservas_internas + inversiones AS resultado_post_inversiones,
       diferencia_caja,
       gastos_sin_clasificar,
       ventas_netas_devengadas + costos_directos AS margen_bruto,
       costos_indirectos + diferencia_caja + gastos_sin_clasificar AS gastos_estructura,
       antes_ganancias AS resultado_antes_de_ganancias,
       -round(greatest(antes_ganancias, 0) * coalesce(tasa, 0), 2) AS impuesto_ganancias,
       antes_ganancias - round(greatest(antes_ganancias, 0) * coalesce(tasa, 0), 2) AS resultado_neto,
       -- [0164] appended: the income statement as the owner reads it (owner 2026-12-15)
       facturadas::NUMERIC(15,2) AS ventas_facturadas,
       alimento_cartones::NUMERIC(15,2) AS costos_alimento_cartones,
       (ventas_netas_devengadas + alimento_cartones)::NUMERIC(15,2) AS margen_bruto_alimento_cartones,
       -- every other expense (the categories marked direct too: wages, other supplies) is a gasto operativo
       (costos_directos - alimento_cartones + costos_indirectos + diferencia_caja + gastos_sin_clasificar)::NUMERIC(15,2) AS gastos_operativos,
       (ventas_netas_devengadas - facturadas)::NUMERIC(15,2) AS ventas_no_facturadas,
       antes_impuestos AS resultado_antes_impuestos,
       -round(greatest(antes_impuestos, 0) * coalesce(tasa, 0), 2) AS reserva_ganancias,
       antes_impuestos - round(greatest(antes_impuestos, 0) * coalesce(tasa, 0), 2) AS resultado_despues_impuestos,
       antes_impuestos - round(greatest(antes_impuestos, 0) * coalesce(tasa, 0), 2) + inversiones AS flujo_libre,
       antes_impuestos - round(greatest(antes_impuestos, 0) * coalesce(tasa, 0), 2) + inversiones + retiros + reservas_internas AS resultado_retenido,
       -- [0177] appended: the statement as the owner reads it (owner 2026-12-27). Ventas con IVA − IVA = ventas netas; − costo de lo
       -- vendido = margen bruto; − costos variables = margen de contribución; − gastos fijos − amortizaciones = resultado operativo
       -- (recurrente); − extraordinarios (reinversión) + rendimientos − cuotas de créditos = resultado antes de impuestos (the same as
       -- resultado_antes_impuestos: every row is in exactly one line)
       r_ventas::NUMERIC(15,2) AS ventas_con_iva,
       r_iva::NUMERIC(15,2) AS iva_ventas,
       r_costo_vendido::NUMERIC(15,2) AS costo_vendido,
       (r_ventas + r_iva + r_costo_vendido)::NUMERIC(15,2) AS margen_bruto_cmv,
       r_variables::NUMERIC(15,2) AS costos_variables,
       (r_ventas + r_iva + r_costo_vendido + r_variables)::NUMERIC(15,2) AS margen_contribucion,
       r_personal::NUMERIC(15,2) AS personal,
       r_servicios::NUMERIC(15,2) AS servicios,
       r_mantenimiento::NUMERIC(15,2) AS mantenimiento,
       r_impuestos::NUMERIC(15,2) AS impuestos_tasas,
       r_otros::NUMERIC(15,2) AS otros_gastos,
       r_sin_ubicar::NUMERIC(15,2) AS sin_ubicar,
       r_amortizaciones::NUMERIC(15,2) AS amortizaciones,   -- [0178] the amortization of the new flocks
       (r_ventas + r_iva + r_costo_vendido + r_variables + r_personal + r_servicios + r_mantenimiento + r_impuestos + r_otros + r_sin_ubicar
         + r_amortizaciones)::NUMERIC(15,2)
         AS resultado_operativo_recurrente,
       reinversion::NUMERIC(15,2) AS extraordinarios,
       r_creditos::NUMERIC(15,2) AS cuotas_creditos,
       -- what the month would have left without its extraordinary expenses (after the Ganancias provision)
       ((antes_impuestos - reinversion) - round(greatest(antes_impuestos - reinversion, 0) * coalesce(tasa, 0), 2))::NUMERIC(15,2) AS resultado_sin_extraordinarios
  FROM r;

-- ── 6. Alimento and carton freight: the cost without the recoverable VAT of the invoice ──────────────────────────────────
-- One row per part (or the purchase as before). Amounts shared by the parts' amounts (by kg if they are all 0), freight by kg.
-- [0178] cost = total − the IVA / perceptions of its Factura A (was amount_net); the freight's cost the same, per freight invoice.
CREATE OR REPLACE VIEW report_feed_purchase
WITH (security_invoker = true)
AS
SELECT b.purchase_root_id, b.purchase_id, b.economic_date, b.period, b.feed_ingredient_id, b.ingredient_nombre, b.expense_category_id,
       b.supplier_name, b.amount_total, b.invoice_a, b.cost_amount, b.quantity_kg, b.no_freight, b.freight_amount, b.freight_cost,
       b.freight_status,
       CASE WHEN b.quantity_kg IS NULL THEN NULL ELSE round(b.cost_amount / b.quantity_kg, 4) END AS price_per_kg,
       CASE WHEN b.quantity_kg IS NULL THEN NULL ELSE round((b.cost_amount + b.freight_cost) / b.quantity_kg, 4) END AS cost_per_kg,
       b.part_position, b.purchase_quantity_kg
  FROM (
SELECT r.root AS purchase_root_id, pu.id AS purchase_id, pu.economic_date, date_trunc('month', pu.economic_date)::DATE AS period,
       COALESCE(pec.feed_ingredient_id, ec.feed_ingredient_id) AS feed_ingredient_id, COALESCE(pfi.nombre, fi.nombre) AS ingredient_nombre,
       COALESCE(pt.expense_category_id, ec.id) AS expense_category_id,
       COALESCE(s.nombre, pu.counterparty_name) AS supplier_name,
       feed_share(pu.amount_total, pt.w, pt.cw, pt.tw)::NUMERIC(15,2) AS amount_total,
       (fd.document_type = 'INVOICE_A') IS TRUE AS invoice_a,
       feed_share(pu.amount_total - iva.recuperable, pt.w, pt.cw, pt.tw)::NUMERIC(15,2) AS cost_amount,   -- [0178]
       COALESCE(pt.quantity_kg, q.quantity_kg) AS quantity_kg, COALESCE(q.no_freight, false) AS no_freight,
       feed_share(COALESCE(fr.freight, 0), pt.quantity_kg, pt.ck, pt.tk) AS freight_amount,
       feed_share(COALESCE(fr.freight_cost, 0), pt.quantity_kg, pt.ck, pt.tk) AS freight_cost,
       CASE WHEN COALESCE(fr.freight, 0) > 0 THEN 'ASIGNADO' WHEN q.no_freight THEN 'SIN_FLETE' ELSE 'PENDIENTE' END AS freight_status,
       pt.position AS part_position, q.quantity_kg AS purchase_quantity_kg
  FROM purchases pu
  JOIN expense_category ec ON ec.id = pu.expense_category_id AND ec.feed_ingredient_id IS NOT NULL
  JOIN feed_ingredient fi ON fi.id = ec.feed_ingredient_id
 CROSS JOIN LATERAL (SELECT purchase_chain_root(pu.id) AS root) r
  LEFT JOIN fiscal_document fd ON fd.id = pu.fiscal_document_id
 CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                       FROM fiscal_document xd
                       JOIN fiscal_document_component c ON c.fiscal_document_id = xd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                      WHERE xd.id = pu.fiscal_document_id AND xd.direction = 'CREDITO' AND xd.document_type = 'INVOICE_A') iva   -- [0178]
  LEFT JOIN suppliers s ON s.id = pu.supplier_id
  LEFT JOIN feed_purchase_quantity q ON q.purchase_root_id = r.root
  LEFT JOIN LATERAL (
    SELECT x.position, x.expense_category_id, x.quantity_kg, x.w,
           SUM(x.w) OVER (ORDER BY x.position) AS cw, SUM(x.w) OVER () AS tw,
           SUM(x.quantity_kg) OVER (ORDER BY x.position) AS ck, SUM(x.quantity_kg) OVER () AS tk
      FROM (SELECT p.position, p.expense_category_id, p.quantity_kg,
                   CASE WHEN SUM(p.amount) OVER () > 0 THEN p.amount ELSE p.quantity_kg END AS w
              FROM feed_purchase_part p WHERE p.purchase_root_id = r.root) x) pt ON true
  LEFT JOIN expense_category pec ON pec.id = pt.expense_category_id
  LEFT JOIN feed_ingredient pfi ON pfi.id = pec.feed_ingredient_id
  LEFT JOIN LATERAL (
    SELECT SUM(fa.amount) AS freight,
           SUM(CASE WHEN f.amount_total > 0 THEN round(fa.amount * (f.amount_total - fiva.recuperable) / f.amount_total, 2)
                    ELSE fa.amount END) AS freight_cost   -- [0178]
      FROM feed_freight_allocation fa
      JOIN purchases f ON purchase_chain_root(f.id) = fa.freight_purchase_root_id AND f.is_current
     CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                           FROM fiscal_document xd
                           JOIN fiscal_document_component c ON c.fiscal_document_id = xd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                          WHERE xd.id = f.fiscal_document_id AND xd.direction = 'CREDITO' AND xd.document_type = 'INVOICE_A') fiva
     WHERE fa.purchase_root_id = r.root
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = fa.freight_purchase_root_id)) fr ON true
 WHERE pu.is_current
   AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.root)
   AND (SELECT current_app_role()) = 'ADMIN'
  ) b;

-- every current carton purchase: its cost (without the recoverable VAT of its Factura A, as the P&L), its allocated freight (the
-- freight's share without the VAT of ITS Factura A — [0178] was amount_net / amount_total) and its lines (empty = missing)
CREATE OR REPLACE VIEW carton_purchase
WITH (security_invoker = true)
AS
SELECT r.root AS purchase_root_id, pu.id AS purchase_id, pu.economic_date, ec.nombre::TEXT AS categoria,
       COALESCE(s.nombre, pu.counterparty_name)::TEXT AS proveedor, pu.amount_total,
       (pu.amount_total - iva.recuperable)::NUMERIC(15,2) AS costo,
       coalesce(fr.flete, 0)::NUMERIC(15,2) AS flete,
       coalesce(fr.flete_costo, 0)::NUMERIC(15,2) AS flete_costo,
       (pu.amount_total - iva.recuperable + coalesce(fr.flete_costo, 0))::NUMERIC(15,2) AS costo_total,
       coalesce(ln.lineas, '[]'::JSONB) AS lineas,
       coalesce(ln.importe, 0)::NUMERIC(15,2) AS importe_lineas,
       coalesce(ln.cantidad, 0)::NUMERIC(15,0) AS cartones
  FROM purchases pu
  JOIN expense_category ec ON ec.id = pu.expense_category_id AND ec.is_carton
 CROSS JOIN LATERAL (SELECT purchase_chain_root(pu.id) AS root) r
 CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                       FROM fiscal_document fd
                       JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                      WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') iva
  LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('expense_category_id', l.expense_category_id, 'tipo', t.nombre, 'cantidad', l.cantidad, 'importe', l.importe)
                                      ORDER BY t.nombre) AS lineas,
                            sum(l.importe) AS importe, sum(l.cantidad) AS cantidad
                       FROM carton_purchase_line l JOIN expense_category t ON t.id = l.expense_category_id
                      WHERE l.purchase_root_id = r.root) ln ON true
  LEFT JOIN LATERAL (
    SELECT SUM(fa.amount) AS flete,
           SUM(CASE WHEN f.amount_total > 0 THEN round(fa.amount * (f.amount_total - fiva.recuperable) / f.amount_total, 2)
                    ELSE fa.amount END) AS flete_costo   -- [0178]
      FROM carton_freight_allocation fa
      JOIN purchases f ON purchase_chain_root(f.id) = fa.freight_purchase_root_id AND f.is_current
     CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                           FROM fiscal_document xd
                           JOIN fiscal_document_component c ON c.fiscal_document_id = xd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                          WHERE xd.id = f.fiscal_document_id AND xd.direction = 'CREDITO' AND xd.document_type = 'INVOICE_A') fiva
     WHERE fa.purchase_root_id = r.root
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = fa.freight_purchase_root_id)) fr ON true
  LEFT JOIN suppliers s ON s.id = pu.supplier_id
 WHERE pu.is_current
   AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.root)
   AND (SELECT current_app_role()) = 'ADMIN';
