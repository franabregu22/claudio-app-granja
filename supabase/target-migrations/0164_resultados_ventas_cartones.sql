-- ============================================================================
-- TARGET V1 — 0164 ESTADO DE RESULTADOS: VENTAS POR ENTREGA Y FACTURA, CARTONES POR MAPLES DESPACHADOS          (owner 2026-12-15)
--
--   Owner decisions 2026-12-15 (maqueta aprobada):
--   · Ventas: by delivery date (the date chosen on «Entregar»); the IVA that leaves stays 0159's: 21/121 of what came in through
--     Mercado Pago and the banks, on the day (owner 2026-12-16: sin IVA before invoicing). Facturadas = that money without its IVA (at
--     month end it matches the invoices in Fiscal); No facturadas = the rest of the sales, as it came in.
--   · Alimento balanceado (costos directos) takes only what is in a recipe: an ingredient purchase of an ingredient in no recipe is an
--     ordinary expense (gastos operativos).
--   · Cartones (costos directos): the maples dispatched in the month (delivered orders + ferias: public sales and merma) × the cost per
--     maple of the carton purchases (pesos ÷ maples, weighted, every purchase up to that month). Each carton purchase records how many
--     maples it brought (set_carton_purchase_quantity); from carton_cost_start() the carton purchases are stock, not expense.
--   · Control (does not touch the result): maples classified vs dispatched per month.
--   · Then: resultado operativo + rendimientos + reinversión operativa = resultado antes de impuestos; reserva de Ganancias (the editable
--     rate) = resultado después de impuestos; − inversiones = flujo libre; − retiros de socios (one row per socio) and reservas internas
--     = resultado retenido. pnl_summary keeps every column and appends the new ones.
--   1. products.maples_por_unidad (a CARTON product = 1 maple). 2. expense_category.is_carton. 3. carton_cost_start() = 2026-12-01
--   (December 2026 is the first reliable month). 4. carton_purchase_quantity + set_carton_purchase_quantity (ADMIN, audited).
--   5. carton_purchase, carton_dispatch, carton_month (views). 6–8. pnl_line_item, pnl_line_detail, pnl_summary.
-- ============================================================================

-- ── 1. maples per unit of each product ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE products ADD COLUMN maples_por_unidad NUMERIC(10,3) NOT NULL DEFAULT 0
  CONSTRAINT chk_products_maples_por_unidad CHECK (maples_por_unidad >= 0 AND maples_por_unidad < 1000);
COMMENT ON COLUMN products.maples_por_unidad IS 'Maples (cartones) one unit of the product takes: a CARTON product = 1; 0 = no maple (0164)';
UPDATE products SET maples_por_unidad = 1 WHERE unit_type = 'CARTON' AND NOT is_system;

-- ── 2. carton categories ────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE expense_category ADD COLUMN is_carton BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN expense_category.is_carton IS 'Egg-carton (maple) purchases: stock, costed by maples dispatched (0164)';
UPDATE expense_category SET is_carton = true WHERE nombre IN ('Cartones', 'Manga x125U - Maples30u', 'Manga x125U - Maples20u');

-- ── 3. from when the carton purchases are stock ─────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION carton_cost_start() RETURNS DATE LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-12-01' $$;
ALTER  FUNCTION carton_cost_start() OWNER TO postgres;
REVOKE ALL     ON FUNCTION carton_cost_start() FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION carton_cost_start() TO authenticated;

-- ── 4. maples of each carton purchase ───────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE carton_purchase_quantity (
  purchase_root_id UUID PRIMARY KEY REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  maples           NUMERIC(12,0) NOT NULL CONSTRAINT chk_carton_purchase_quantity_maples CHECK (maples > 0),
  updated_by       UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE carton_purchase_quantity OWNER TO postgres;
ALTER TABLE carton_purchase_quantity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON carton_purchase_quantity FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON carton_purchase_quantity TO authenticated;
CREATE POLICY carton_purchase_quantity_admin_select ON carton_purchase_quantity FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE FUNCTION set_carton_purchase_quantity(p_purchase_id UUID, p_maples NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_root UUID;
  v_pu   purchases;
  v_old  carton_purchase_quantity;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_maples IS NULL OR p_maples <= 0 OR p_maples <> trunc(p_maples) OR p_maples >= 1e9 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;
  SELECT * INTO v_pu FROM purchases WHERE id = p_purchase_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  v_root := purchase_chain_root(p_purchase_id);
  SELECT * INTO v_pu FROM purchases WHERE purchase_chain_root(id) = v_root AND is_current;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = v_root) THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_category WHERE id = v_pu.expense_category_id AND is_carton) THEN
    RAISE EXCEPTION 'NOT_A_CARTON_PURCHASE';
  END IF;
  SELECT * INTO v_old FROM carton_purchase_quantity WHERE purchase_root_id = v_root FOR UPDATE;
  IF v_old.purchase_root_id IS NOT NULL AND v_old.maples = p_maples THEN
    RETURN jsonb_build_object('purchase_root_id', v_root, 'maples', p_maples, 'changed', false);
  END IF;
  INSERT INTO carton_purchase_quantity (purchase_root_id, maples, updated_by, updated_at)
  VALUES (v_root, p_maples, v_uid, NOW())
  ON CONFLICT (purchase_root_id) DO UPDATE SET maples = EXCLUDED.maples, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('carton_purchase_quantity', v_root::TEXT, CASE WHEN v_old.purchase_root_id IS NULL THEN 'CREATE' ELSE 'UPDATE' END,
          CASE WHEN v_old.purchase_root_id IS NULL THEN NULL ELSE jsonb_build_object('maples', v_old.maples) END,
          jsonb_build_object('maples', p_maples), v_uid);
  RETURN jsonb_build_object('purchase_root_id', v_root, 'maples', p_maples, 'changed', true);
END;
$$;
ALTER  FUNCTION set_carton_purchase_quantity(UUID, NUMERIC) OWNER TO postgres;
REVOKE ALL     ON FUNCTION set_carton_purchase_quantity(UUID, NUMERIC) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION set_carton_purchase_quantity(UUID, NUMERIC) TO authenticated;

-- ── 5. carton views ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- every current carton purchase: its cost (without the recoverable VAT of its Factura A, as the P&L) and its maples (NULL = missing)
CREATE VIEW carton_purchase
WITH (security_invoker = true)
AS
SELECT r.root AS purchase_root_id, pu.id AS purchase_id, pu.economic_date, ec.nombre::TEXT AS categoria,
       COALESCE(s.nombre, pu.counterparty_name)::TEXT AS proveedor, pu.amount_total,
       (pu.amount_total - iva.recuperable)::NUMERIC(15,2) AS costo,
       q.maples,
       CASE WHEN q.maples IS NOT NULL THEN round((pu.amount_total - iva.recuperable) / q.maples, 4) END AS costo_por_maple
  FROM purchases pu
  JOIN expense_category ec ON ec.id = pu.expense_category_id AND ec.is_carton
 CROSS JOIN LATERAL (SELECT purchase_chain_root(pu.id) AS root) r
 CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                       FROM fiscal_document fd
                       JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                      WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') iva
  LEFT JOIN suppliers s ON s.id = pu.supplier_id
  LEFT JOIN carton_purchase_quantity q ON q.purchase_root_id = r.root
 WHERE pu.is_current
   AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.root)
   AND (SELECT current_app_role()) = 'ADMIN';

-- maples dispatched: each delivered order (its products × maples per unit — a feria client sale is an order too) and each current
-- feria closing (public sales + merma, from its summary)
CREATE VIEW carton_dispatch
WITH (security_invoker = true)
AS
SELECT p.delivered_date AS fecha, 'pedido'::TEXT AS origen, p.id::TEXT AS source_id,
       sum(l.cantidad * pr.maples_por_unidad)::NUMERIC(15,3) AS maples
  FROM pedidos p
  JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
  JOIN products pr ON pr.id = l.producto_id
 WHERE p.estado = 'DELIVERED' AND pr.maples_por_unidad > 0
 GROUP BY p.id, p.delivered_date
UNION ALL
SELECT fc.fecha, 'feria'::TEXT, fc.id::TEXT,
       sum((coalesce((x->>'publico')::NUMERIC, 0) + coalesce((x->>'merma')::NUMERIC, 0)) * pr.maples_por_unidad)::NUMERIC(15,3)
  FROM feria_cierre fc
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(fc.resumen->'productos', '[]'::JSONB)) x
  JOIN products pr ON pr.id = (x->>'producto_id')::UUID
 WHERE fc.estado = 'VIGENTE' AND pr.maples_por_unidad > 0
 GROUP BY fc.id, fc.fecha;

-- per month: maples classified (weight grades, current sessions) vs dispatched; from carton_cost_start() the cost per maple (weighted
-- over every carton purchase with maples up to the month end), the cost of the maples dispatched, and the purchases without maples
CREATE VIEW carton_month
WITH (security_invoker = true)
AS
WITH months AS (
  SELECT gs::DATE AS period
    FROM generate_series(feed_cost_start(),
                         GREATEST(date_trunc('month', (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))::DATE,
                                  (SELECT date_trunc('month', max(fecha))::DATE FROM carton_dispatch)), INTERVAL '1 month') gs
), cl AS (
  SELECT date_trunc('month', c.classification_date)::DATE AS period,
         sum(l.quantity::NUMERIC / f.huevos_por_maple) AS maples
    FROM classification c
    JOIN classification_line l ON l.classification_id = c.id
    JOIN classification_unit_factor f ON f.classification_grade_id = l.classification_grade_id AND f.con_peso
   WHERE c.is_current
   GROUP BY 1
), di AS (
  SELECT date_trunc('month', fecha)::DATE AS period, sum(maples) AS maples FROM carton_dispatch GROUP BY 1
), m AS (
  SELECT ms.period,
         coalesce(cl.maples, 0) AS clasificados,
         coalesce(di.maples, 0) AS despachados,
         CASE WHEN ms.period >= carton_cost_start() THEN
           (SELECT round(sum(cp.costo) / nullif(sum(cp.maples), 0), 4) FROM carton_purchase cp
             WHERE cp.maples IS NOT NULL AND cp.economic_date <= (ms.period + INTERVAL '1 month - 1 day')::DATE) END AS cpm,
         CASE WHEN ms.period >= carton_cost_start() THEN
           (SELECT count(*)::INT FROM carton_purchase cp
             WHERE cp.maples IS NULL AND cp.economic_date >= carton_cost_start()
               AND cp.economic_date <= (ms.period + INTERVAL '1 month - 1 day')::DATE) ELSE 0 END AS sin_cantidad
    FROM months ms LEFT JOIN cl ON cl.period = ms.period LEFT JOIN di ON di.period = ms.period
)
SELECT period,
       round(clasificados, 1)::NUMERIC(15,1) AS maples_clasificados,
       round(despachados, 1)::NUMERIC(15,1) AS maples_despachados,
       round(clasificados - despachados, 1)::NUMERIC(15,1) AS diferencia,
       cpm AS costo_por_maple,
       CASE WHEN cpm IS NOT NULL THEN round(despachados * cpm, 2)::NUMERIC(15,2) END AS costo,
       sin_cantidad AS compras_sin_maples
  FROM m
 WHERE (SELECT current_app_role()) = 'ADMIN';

ALTER VIEW carton_purchase OWNER TO postgres;
ALTER VIEW carton_dispatch OWNER TO postgres;
ALTER VIEW carton_month    OWNER TO postgres;
REVOKE ALL ON carton_purchase, carton_dispatch, carton_month FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON carton_purchase, carton_dispatch, carton_month TO authenticated;

-- ── 6. P&L lines (0159 body; [0164] marks the changes) ──────────────────────────────────────────────────────────────────────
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
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     -- [0164] carton purchases are stock from carton_cost_start(): the P&L takes the maples dispatched × cost per maple
     AND NOT (ec.is_carton AND pu.economic_date >= carton_cost_start())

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
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT (ec.is_carton AND pu.economic_date >= carton_cost_start())   -- [0164]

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
  -- [0164] the cartons used: maples dispatched in the month × cost per maple (carton_month), on the last day of the month
  SELECT 'COSTOS_DIRECTOS', (cm.period + INTERVAL '1 month - 1 day')::DATE, -cm.costo,
         'carton_consumption', cm.period::TEXT, NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Cartones usados — ' || trim(to_char(cm.maples_despachados, 'FM999G999G990')) || ' maples')::TEXT
    FROM carton_month cm
   WHERE cm.costo IS NOT NULL AND cm.costo <> 0
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- ── 7. every line with its group and detail (0159 body; [0164] cartones, retiros por socio) ────────────────────
CREATE OR REPLACE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'IVA de ventas'
          WHEN l.source_entity_type = 'carton_consumption' THEN 'Cartones'
          WHEN l.source_entity_type = 'feed_consumption' THEN 'Alimento consumido'
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(g.nombre, 'Sin grupo')
          WHEN l.source_entity_type = 'mp_financial_movement' THEN 'Rendimientos Mercado Pago'
          WHEN l.bucket = 'GASTOS_SIN_CLASIFICAR' THEN 'Sin clasificar'
          WHEN l.bucket = 'DIFERENCIA_CAJA' THEN 'Ferias'
          WHEN l.bucket = 'RETIROS' THEN 'Retiros de socios'
          WHEN l.bucket = 'RESERVAS_INTERNAS' THEN 'Reservas internas'
          ELSE 'Otros' END)::TEXT AS grupo,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN l.description
          WHEN l.source_entity_type = 'mp_cobro' THEN 'Cobros Mercado Pago'
          WHEN l.source_entity_type = 'collections' THEN 'Cobros por banco o cheque'
          WHEN l.bucket = 'VENTAS_NETAS' AND l.signed_amount >= 0 THEN 'Facturas A (IVA cobrado al cliente)'
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'Notas de crédito'
          WHEN l.source_entity_type = 'feed_consumption' THEN l.description
          WHEN l.source_entity_type = 'carton_consumption' THEN l.description
          WHEN l.bucket = 'RETIROS' AND soc.nombre IS NOT NULL THEN soc.nombre::TEXT   -- [0164] one row per socio
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(ec.nombre, 'Sin categoría')
          ELSE coalesce(l.description, l.source_entity_type) END)::TEXT AS detalle
  FROM pnl_line_item l
  LEFT JOIN expense_category ec ON ec.id = l.expense_category_id
  LEFT JOIN expense_category_group g ON g.id = ec.group_id
  LEFT JOIN management_event me ON l.source_entity_type = 'management_event' AND me.id::TEXT = l.source_entity_id
  LEFT JOIN expense_category soc ON soc.id = me.socio_category_id;

-- ── 8. the monthly summary (0158 body; [0164] columns appended) ─────────────────────────────────────────────────────────────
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
         COALESCE(SUM(signed_amount) FILTER (WHERE source_entity_type IN ('feed_consumption', 'carton_consumption')), 0) AS alimento_cartones
    FROM pnl_line_item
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
       antes_impuestos - round(greatest(antes_impuestos, 0) * coalesce(tasa, 0), 2) + inversiones + retiros + reservas_internas AS resultado_retenido
  FROM r;
