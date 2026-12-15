-- ============================================================================
-- TARGET V1 — 0159 VENTAS NETAS POR LO COBRADO Y APERTURA DEL ESTADO DE RESULTADOS          (owner decisions 2026-12-14)
--
--   «Para sacar las ventas netas se debe contar lo que ingresa por Mercado Pago como bruto (a eso sacarle el IVA) y lo que ingresa en
--   efectivo no se le saca nada.» Transfers to the bank and cheques: like Mercado Pago. The IVA goes in the month it was collected. «El
--   IVA que se suma de todas las facturas de venta de cada mes debe coincidir con el IVA de todas las ventas por Mercado Pago + bancos.»
--   1. mp_cobro (0143, same columns): an aporte de socio that came in through Mercado Pago (mp_inbound_contribution, 0152) is not a
--      collection to invoice.
--   2. pnl_line_item (0158 body; only the sales IVA lines change):
--      · ventas brutas = the delivered orders as before + the IVA of each issued Factura A (the order is recorded at its net; the client
--        pays the total) − that of its credit notes;
--      · minus 21/121 of what was collected through Mercado Pago (mp_cobro, one line a day) and through the banks / cheques (collections,
--        not annulled), on the day collected — from November 2026 (feed_cost_start(), as the feed consumption: the ERP had no sales
--        before; the Mercado Pago history goes back to February);
--      · the Factura B lines (0143) and their credit notes (0146) leave: the IVA comes from the collections, not twice.
--   3. pnl_line_detail (new view): every P&L line with its group and detail — the category group / category of an expense, the client of
--      an order, «IVA de ventas», «Alimento consumido» … — and pnl_breakdown (new view): per month, bucket, group and detail, the count
--      and the total. Finanzas opens every row with them (nothing is summed on the screen).
--   4. pnl_sales_vat (new view): per month, collected through Mercado Pago / banks, its IVA (what the P&L takes away) and the IVA of the
--      sales invoices issued (Factura A + B − credit notes), and the difference: what is left to invoice (or invoiced over).
--   No table, no function, nothing written.
-- ============================================================================

-- ── 1. collections to invoice: not an aporte de socio ──────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW mp_cobro WITH (security_invoker = true) AS
SELECT m.id AS mp_financial_movement_id, m.occurred_date AS business_date, m.gross_amount AS amount, m.movement_kind::TEXT AS movement_kind
  FROM mp_financial_movement m
 WHERE m.movement_kind IN ('payment', 'inflow') AND m.gross_amount <> 0
   AND NOT EXISTS (SELECT 1 FROM mp_inbound_reclassification x WHERE x.mp_financial_movement_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM mp_inbound_contribution k WHERE k.mp_financial_movement_id = m.id)   -- [0159]
   AND (SELECT current_app_role()) = 'ADMIN';

-- ── 2. P&L lines (0158 body; [0159] the sales IVA by what was collected) ───────────────────────────────────────────────────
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
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- ── 3. every line with its group and detail; the breakdown per month ──────────────────────────────────────────────────────
CREATE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'IVA de ventas'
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
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(ec.nombre, 'Sin categoría')
          ELSE coalesce(l.description, l.source_entity_type) END)::TEXT AS detalle
  FROM pnl_line_item l
  LEFT JOIN expense_category ec ON ec.id = l.expense_category_id
  LEFT JOIN expense_category_group g ON g.id = ec.group_id;
ALTER VIEW pnl_line_detail OWNER TO postgres;
REVOKE ALL ON pnl_line_detail FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON pnl_line_detail TO authenticated;

CREATE VIEW pnl_breakdown WITH (security_invoker = true) AS
SELECT period, bucket, grupo, detalle, count(*)::INT AS lines, sum(signed_amount)::NUMERIC(15,2) AS total,
       (sum(sum(signed_amount)) OVER (PARTITION BY period, bucket, grupo))::NUMERIC(15,2) AS total_grupo   -- the group's total, on each of its rows
  FROM pnl_line_detail
 GROUP BY period, bucket, grupo, detalle;
ALTER VIEW pnl_breakdown OWNER TO postgres;
REVOKE ALL ON pnl_breakdown FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON pnl_breakdown TO authenticated;

-- ── 4. the IVA of the collections vs the IVA invoiced, per month ──────────────────────────────────────────────────────────
CREATE VIEW pnl_sales_vat WITH (security_invoker = true) AS
WITH mp AS (SELECT date_trunc('month', business_date)::DATE AS period, sum(amount) AS cobrado FROM mp_cobro WHERE business_date >= feed_cost_start() GROUP BY 1),
     bk AS (SELECT date_trunc('month', co.effective_date)::DATE AS period, sum(co.amount) AS cobrado
              FROM collections co JOIN financial_account fa ON fa.id = co.financial_account_id
             WHERE fa.account_type::TEXT <> 'EXTERNAL_SERVICE' AND (fa.account_type::TEXT = 'BANK_ACCOUNT' OR co.payment_method::TEXT IN ('TRANSFER', 'CHEQUE'))
               AND NOT EXISTS (SELECT 1 FROM collection_reversal r WHERE r.collection_id = co.id) AND co.effective_date >= feed_cost_start() GROUP BY 1),
     iv AS (SELECT period, -sum(signed_amount) AS iva FROM pnl_line_item WHERE source_entity_type IN ('mp_cobro', 'collections') GROUP BY 1),
     fx AS (SELECT date_trunc('month', d.document_date)::DATE AS period,
                   sum(c.tax_amount * CASE WHEN d.document_type = 'CREDIT_NOTE' THEN -1 ELSE 1 END) AS iva
              FROM fiscal_document d JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
             WHERE d.direction = 'DEBITO' AND d.document_type IN ('INVOICE_A', 'INVOICE_B', 'CREDIT_NOTE') AND d.document_date >= feed_cost_start() GROUP BY 1),
     p AS (SELECT period FROM mp UNION SELECT period FROM bk UNION SELECT period FROM fx)
SELECT p.period,
       coalesce(mp.cobrado, 0)::NUMERIC(15,2) AS cobrado_mp,
       coalesce(bk.cobrado, 0)::NUMERIC(15,2) AS cobrado_banco,
       coalesce(iv.iva, 0)::NUMERIC(15,2) AS iva_cobros,
       coalesce(fx.iva, 0)::NUMERIC(15,2) AS iva_facturado,
       (coalesce(iv.iva, 0) - coalesce(fx.iva, 0))::NUMERIC(15,2) AS iva_sin_facturar
  FROM p LEFT JOIN mp ON mp.period = p.period LEFT JOIN bk ON bk.period = p.period LEFT JOIN iv ON iv.period = p.period LEFT JOIN fx ON fx.period = p.period
 WHERE (SELECT current_app_role()) = 'ADMIN';
ALTER VIEW pnl_sales_vat OWNER TO postgres;
REVOKE ALL ON pnl_sales_vat FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON pnl_sales_vat TO authenticated;
