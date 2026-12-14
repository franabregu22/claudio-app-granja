-- ============================================================================
-- TARGET V1 — 0158 ESTADO DE RESULTADOS SIN IVA, GASTOS QUE CORRESPONDEN A VARIOS MESES E IMPUESTO A LAS GANANCIAS
--                                                                                     (owner decisions 2026-12-14)
--
--   «El primer mes confiable es diciembre. Para mí debemos traer todo sin IVA para el P&L y después contar el pago de ese IVA aparte.
--   No perdamos de vista el impuesto a las ganancias: pongamos un 25 %. El canon de riego se reparte; el gasto va en el mes al que
--   corresponde y las cuotas o cheques van en el flujo de caja.»
--   1. purchase_accrual (new, by chain root): an expense that belongs to n months (1–60, e.g. the yearly canon de riego). set_purchase_accrual
--      (ADMIN, DEFINER) sets it; 1 month removes it. Nothing else changes: the payment, its cuotas and cheques are cash, not P&L.
--   2. pnl_setting (new, one row): the income-tax rate of the monthly provision, 25 %. set_income_tax_rate (ADMIN, DEFINER) changes it.
--   3. pnl_line_item (0154 body; marked change only): an expense counts WITHOUT the recoverable VAT of its Factura A (the IVA and percepción
--      de IVA components of its fiscal document: crédito fiscal; IIBB and other taxes stay a cost), and an expense spread over n months
--      counts 1/n in each (its month, then the first day of each following month). Sales already exclude the VAT (0143: Factura B; a
--      Factura A sale is recorded at its net amount).
--   4. pnl_summary (same columns, same order; appended): margen_bruto (ventas + costos directos), gastos_estructura (indirectos + diferencia
--      de caja + sin clasificar), resultado_antes_de_ganancias (= resultado antes de reinversión), impuesto_ganancias (the rate × that
--      result when positive, else 0 — a monthly provision; the débitos y créditos tax stays a payment on account, not a cost) and
--      resultado_neto (antes de Ganancias − Ganancias).
--   No data is written besides the pnl_setting row (25 %).
-- ============================================================================

-- ── 1. what month(s) an expense belongs to ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE purchase_accrual (
  purchase_root_id UUID PRIMARY KEY REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  months           SMALLINT NOT NULL CHECK (months BETWEEN 2 AND 60),
  reason           TEXT,
  set_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  set_by           UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE purchase_accrual ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_accrual OWNER TO postgres;
REVOKE ALL ON TABLE purchase_accrual FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE purchase_accrual TO authenticated;
CREATE POLICY purchase_accrual_admin_select ON purchase_accrual FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE FUNCTION set_purchase_accrual(p_purchase_id UUID, p_months INT, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_root UUID;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_months IS NULL OR p_months < 1 OR p_months > 60 THEN RAISE EXCEPTION 'INVALID_MONTHS: between 1 and 60'; END IF;
  IF NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_purchase_id) THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  v_root := purchase_chain_root(p_purchase_id);
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = v_root) THEN RAISE EXCEPTION 'PURCHASE_ANNULLED'; END IF;
  IF p_months = 1 THEN
    DELETE FROM purchase_accrual WHERE purchase_root_id = v_root;
  ELSE
    INSERT INTO purchase_accrual (purchase_root_id, months, reason, set_by)
    VALUES (v_root, p_months, nullif(btrim(p_reason), ''), auth.uid())
    ON CONFLICT (purchase_root_id) DO UPDATE SET months = EXCLUDED.months, reason = EXCLUDED.reason, set_at = NOW(), set_by = EXCLUDED.set_by;
  END IF;
  RETURN jsonb_build_object('purchase_root_id', v_root, 'months', p_months);
END $$;
ALTER FUNCTION set_purchase_accrual(UUID, INT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_purchase_accrual(UUID, INT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_purchase_accrual(UUID, INT, TEXT) TO authenticated;

-- ── 2. the income-tax rate of the monthly provision ─────────────────────────────────────────────────────────────────────
CREATE TABLE pnl_setting (
  id              BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  income_tax_rate NUMERIC(5,4) NOT NULL CHECK (income_tax_rate >= 0 AND income_tax_rate <= 0.6),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by      UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE pnl_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE pnl_setting OWNER TO postgres;
REVOKE ALL ON TABLE pnl_setting FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE pnl_setting TO authenticated;
CREATE POLICY pnl_setting_admin_select ON pnl_setting FOR SELECT USING (current_app_role() = 'ADMIN');
INSERT INTO pnl_setting (income_tax_rate) VALUES (0.25);

CREATE FUNCTION set_income_tax_rate(p_rate NUMERIC)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_rate IS NULL OR p_rate < 0 OR p_rate > 0.6 THEN RAISE EXCEPTION 'INVALID_RATE: between 0 and 0.6'; END IF;
  UPDATE pnl_setting SET income_tax_rate = p_rate, updated_at = NOW(), updated_by = auth.uid();
  RETURN jsonb_build_object('income_tax_rate', p_rate);
END $$;
ALTER FUNCTION set_income_tax_rate(NUMERIC) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_income_tax_rate(NUMERIC) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_income_tax_rate(NUMERIC) TO authenticated;

-- ── 3. P&L lines: pnl_line_item (0154 body; [0158] an expense without its recoverable VAT, spread over its months) ──────────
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
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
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
    CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                          FROM fiscal_document fd
                          JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                         WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') iva
    CROSS JOIN LATERAL (SELECT coalesce((SELECT a.months FROM purchase_accrual a WHERE a.purchase_root_id = purchase_chain_root(pu.id)), 1)::INT AS n) n
    CROSS JOIN LATERAL generate_series(0, n.n - 1) AS k(k)
   WHERE pu.is_current AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(pu.id))
     -- [0126] feed ingredients and feed freight are stock, not expense, from feed_cost_start()
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  -- [0139] the rounding of a Mercado Pago link (the movement paid up to $1 more / less than the expense): part of THAT expense — same
  -- bucket, category, nature, date and exclusions (owner 2026-11-25: «la diferencia va al gasto», no other category)
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -s.rounding,
         'purchase_mp_rounding', s.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (redondeo del pago Mercado Pago)')::TEXT
    FROM purchase_mp_settlement s
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = s.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE s.rounding <> 0
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = s.purchase_root_id)
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         f.economic_date, -fa.allocated_amount,
         'freight_allocation', fa.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(f.document_ref, 'flete asignado')::TEXT
    FROM freight_allocation fa
    JOIN freight f ON f.id = fa.freight_id AND f.is_current
    JOIN purchases pu ON pu.id = fa.purchase_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   -- [0126] freight allocated to a feed-ingredient purchase follows the purchase
   WHERE NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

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
  -- [0143] the IVA included in what was invoiced to consumidor final (Factura B issued): the sales are recorded WITH IVA, so the
  -- invoiced part's IVA leaves the net sales (owner 2026-11-26). Only issued Facturas B; on the invoice date.
  SELECT 'VENTAS_NETAS', d.document_date, -sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de ventas facturadas (Factura B' || coalesce(' ' || d.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'INVOICE_B'
   GROUP BY d.id, d.document_date, d.external_number

  UNION ALL
  -- [0146] a credit note of a Factura B gives back its IVA to the net sales, on the credit note's date (the inverse of the line above)
  SELECT 'VENTAS_NETAS', d.document_date, sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA devuelto por nota de crédito' || coalesce(' ' || d.external_number, '') || ' (Factura B' || coalesce(' ' || o.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document o ON o.id = d.cancels_document_id AND o.document_type = 'INVOICE_B'
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'CREDIT_NOTE'
   GROUP BY d.id, d.document_date, d.external_number, o.external_number
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- ── 4. P&L summary (0154 body, same columns; [0158] appended: margen bruto, gastos de estructura, Ganancias, resultado neto) ─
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
         COALESCE(SUM(signed_amount) FILTER (WHERE bucket = 'GASTOS_SIN_CLASIFICAR'), 0)      AS gastos_sin_clasificar
    FROM pnl_line_item
   GROUP BY period
), r AS (
  SELECT b.*,
         b.ventas_netas_devengadas + b.costos_directos + b.costos_indirectos + b.diferencia_caja + b.gastos_sin_clasificar
           + b.otros_ingresos_financieros AS antes_ganancias,
         (SELECT s.income_tax_rate FROM pnl_setting s) AS tasa
    FROM b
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
       antes_ganancias - round(greatest(antes_ganancias, 0) * coalesce(tasa, 0), 2) AS resultado_neto
  FROM r;

-- 4. the P&L drill-down (pnl_line_item, read with the ADMIN's own rights) labels a feria's cash difference with feria_etiqueta();
--    0153 left that pure label function without EXECUTE for authenticated, so reading the description failed (permission denied)
GRANT EXECUTE ON FUNCTION feria_etiqueta(date) TO authenticated;
