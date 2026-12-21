-- ============================================================================
-- TARGET V1 — 0173 CARTONES: PRECIO DE LA ÚLTIMA COMPRA ANTERIOR (owner 2026-12-21)
--
--   · The cost per carton of a month (carton_month, 0164) is the weighted cost of the purchase lines of that type from carton_cost_start()
--     (2026-12-01) to the month end. A type with no purchase since then had no price: its cartons dispatched cost $0 in the P&L.
--   · Owner: the analysis starts in December; the October purchases (already an expense of October, a month the owner does not analyse)
--     give the price until a new purchase of the type arrives. carton_month re-created (same columns): the cost per carton falls back to
--     the last purchase of the type before carton_cost_start() (the lines of that day). Nothing else changes; nothing is written.
-- ============================================================================

CREATE OR REPLACE VIEW carton_month
WITH (security_invoker = true)
AS
WITH months AS (
  SELECT gs::DATE AS period
    FROM generate_series(feed_cost_start(),
                         GREATEST(date_trunc('month', (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))::DATE,
                                  (SELECT date_trunc('month', max(fecha))::DATE FROM carton_dispatch)), INTERVAL '1 month') gs
), cl AS (
  SELECT date_trunc('month', c.classification_date)::DATE AS period, g.carton_category_id AS expense_category_id,
         sum(l.quantity::NUMERIC / f.huevos_por_maple) AS maples
    FROM classification c
    JOIN classification_line l ON l.classification_id = c.id
    JOIN classification_grade g ON g.id = l.classification_grade_id AND g.carton_category_id IS NOT NULL
    JOIN classification_unit_factor f ON f.classification_grade_id = l.classification_grade_id AND f.con_peso
   WHERE c.is_current
   GROUP BY 1, 2
), di AS (
  SELECT date_trunc('month', fecha)::DATE AS period, expense_category_id, sum(cartones) AS cartones FROM carton_dispatch GROUP BY 1, 2
), co AS (
  SELECT date_trunc('month', economic_date)::DATE AS period, expense_category_id, sum(cantidad) AS cartones FROM carton_purchase_line_cost GROUP BY 1, 2
), keys AS (
  SELECT ms.period, t.id AS expense_category_id FROM months ms CROSS JOIN expense_category t WHERE t.is_carton AND t.activo
  UNION SELECT period, expense_category_id FROM cl WHERE period >= feed_cost_start()
  UNION SELECT period, expense_category_id FROM di WHERE period >= feed_cost_start()
  UNION SELECT period, expense_category_id FROM co WHERE period >= feed_cost_start()
), m AS (
  SELECT k.period, k.expense_category_id,
         coalesce(cl.maples, 0) AS clasificados,
         coalesce(di.cartones, 0) AS despachados,
         coalesce(co.cartones, 0) AS comprados,
         CASE WHEN k.period >= carton_cost_start() AND k.expense_category_id IS NOT NULL THEN
           coalesce(
             (SELECT round(sum(lc.costo) / nullif(sum(lc.cantidad), 0), 4) FROM carton_purchase_line_cost lc
               WHERE lc.expense_category_id = k.expense_category_id AND lc.economic_date >= carton_cost_start()
                 AND lc.economic_date <= (k.period + INTERVAL '1 month - 1 day')::DATE),
             -- [0173] a type without purchases from carton_cost_start() takes the price of its last purchase before it (its lines of that day)
             (SELECT round(sum(lc.costo) / nullif(sum(lc.cantidad), 0), 4) FROM carton_purchase_line_cost lc
               WHERE lc.expense_category_id = k.expense_category_id
                 AND lc.economic_date = (SELECT max(x.economic_date) FROM carton_purchase_line_cost x
                                          WHERE x.expense_category_id = k.expense_category_id AND x.economic_date < carton_cost_start()))) END AS cpc,
         CASE WHEN k.period >= carton_cost_start() THEN
           (SELECT count(*)::INT FROM carton_purchase cp
             WHERE cp.lineas = '[]'::JSONB AND cp.economic_date >= carton_cost_start()
               AND cp.economic_date <= (k.period + INTERVAL '1 month - 1 day')::DATE) ELSE 0 END AS sin_lineas
    FROM keys k
    LEFT JOIN cl ON cl.period = k.period AND cl.expense_category_id IS NOT DISTINCT FROM k.expense_category_id
    LEFT JOIN di ON di.period = k.period AND di.expense_category_id IS NOT DISTINCT FROM k.expense_category_id
    LEFT JOIN co ON co.period = k.period AND co.expense_category_id IS NOT DISTINCT FROM k.expense_category_id
)
SELECT m.period, m.expense_category_id, coalesce(t.nombre, 'Sin tipo de cartón')::TEXT AS tipo,
       round(clasificados, 1)::NUMERIC(15,1) AS maples_clasificados,
       round(despachados, 1)::NUMERIC(15,1) AS cartones_despachados,
       CASE WHEN m.expense_category_id IS NOT NULL AND EXISTS (SELECT 1 FROM classification_grade g WHERE g.carton_category_id = m.expense_category_id)
            THEN round(clasificados - despachados, 1)::NUMERIC(15,1) END AS diferencia,
       comprados::NUMERIC(15,0) AS cartones_comprados,
       cpc AS costo_por_carton,
       CASE WHEN cpc IS NOT NULL THEN round(despachados * cpc, 2)::NUMERIC(15,2) END AS costo,
       sin_lineas AS compras_sin_renglones
  FROM m LEFT JOIN expense_category t ON t.id = m.expense_category_id
 WHERE (SELECT current_app_role()) = 'ADMIN';
