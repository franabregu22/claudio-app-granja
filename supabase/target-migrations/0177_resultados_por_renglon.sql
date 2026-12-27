-- ============================================================================
-- TARGET V1 — 0177 ESTADO DE RESULTADOS POR RENGLÓN (owner 2026-12-27)
--
--   Owner 2026-12-27 (maqueta aprobada: «dale vamos a ver que onda eso»): the statement answers «¿el negocio ganó o perdió plata este
--   mes?» with the lines of a professional P&L, simple but without leaving anything out:
--     Ventas cobradas con IVA − IVA de las ventas = Ventas netas − Costo de lo vendido (alimento consumido, cartones usados,
--     medicamentos) = Margen bruto − Costos variables (comisiones de cobro, Feria y su diferencia de caja, combustible, fletes de
--     venta) = Margen de contribución − Personal − Servicios (veterinario incluido) − Mantenimiento − Impuestos − Otros gastos
--     − Amortizaciones (space, later) = Resultado operativo (mes normal) − Gastos extraordinarios (what is marked Reinversión)
--     + Rendimientos − Cuotas de créditos (ProPAV, whole: interest and capital are not split) = antes de Ganancias − reserva =
--     RESULTADO DEL MES; apart: inversiones (Pollitas BB until amortized), retiros, reservas.
--   · The nature of each expense keeps deciding normal / extraordinary / investment (editable per operation); the subcategory decides
--     the line: expense_category.pnl_line (Admin → Categorías), seeded here; a new subcategory takes its group's usual line; an
--     expense of a subcategory without one, or not classified yet, is «Sin ubicar» (shown in red, never left out).
--   · Pollitas BB (the purchase of the chicks) leaves the group Feria for «Aves / lotes» (the empty «Recria» renamed).
--   1. expense_category.pnl_line, «Aves / lotes», seed (one update per subcategory). 2. expense_category_defaults ([0177] the line).
--   3. pnl_line_detail ([0177] renglon, the group of the Factura A IVA), pnl_breakdown ([0177] renglon, the group's total per line),
--   pnl_summary (reads pnl_line_detail; appends the lines).
--   No function is SECURITY DEFINER: the set stays 254.
-- ============================================================================

-- ── 1. the line of the statement of each subcategory ─────────────────────────────────────────────────────────────────────
ALTER TABLE expense_category ADD COLUMN pnl_line TEXT
  CONSTRAINT chk_expense_category_pnl_line
  CHECK (pnl_line IN ('COSTO_VENDIDO', 'VARIABLES', 'PERSONAL', 'SERVICIOS', 'MANTENIMIENTO', 'IMPUESTOS', 'OTROS', 'CREDITOS'));
COMMENT ON COLUMN expense_category.pnl_line IS
  'Line of the income statement its operating expenses go to (0177); NULL = «Sin ubicar». The nature still sends reinvestment / investment apart';

-- the group of Pollitas BB first: the empty «Recria» renamed «Aves / lotes» (created only if there is no «Recria»)
CREATE FUNCTION pg_temp.n(t TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$ SELECT translate(lower(btrim(t)), 'áéíóúüñ', 'aeiouun') $$;
UPDATE expense_category_group g SET nombre = 'Aves / lotes'
 WHERE pg_temp.n(g.nombre) = 'recria'
   AND NOT EXISTS (SELECT 1 FROM expense_category_group x WHERE pg_temp.n(x.nombre) = 'aves / lotes');
INSERT INTO expense_category_group (nombre, display_order)
SELECT 'Aves / lotes', coalesce((SELECT max(display_order) FROM expense_category_group), 0) + 1
 WHERE NOT EXISTS (SELECT 1 FROM expense_category_group x WHERE pg_temp.n(x.nombre) = 'aves / lotes')
   AND EXISTS (SELECT 1 FROM expense_category c WHERE pg_temp.n(c.nombre) = 'pollitas bb');

-- seed (owner 2026-12-27), ONE update per subcategory (one audit row each): the subcategories that differ from their group, else the
-- group's line; the partners' subcategories (Retiros de socios) never get one; Pollitas BB also moves to «Aves / lotes». Names are
-- compared without case / accents; a subcategory of no listed group keeps NULL («Sin ubicar» until it is chosen).
UPDATE expense_category ec
   SET pnl_line = m.line,
       group_id = CASE WHEN pg_temp.n(ec.nombre) = 'pollitas bb'
                       THEN (SELECT x.id FROM expense_category_group x WHERE pg_temp.n(x.nombre) = 'aves / lotes') ELSE ec.group_id END
  FROM (SELECT c.id,
               coalesce(
                 CASE pg_temp.n(c.nombre)
                   WHEN 'flete cartones' THEN 'COSTO_VENDIDO' WHEN 'flete insumos balanceado' THEN 'COSTO_VENDIDO'
                   WHEN 'medicamentos' THEN 'COSTO_VENDIDO' WHEN 'agua potable' THEN 'SERVICIOS' WHEN 'gas' THEN 'SERVICIOS'
                   WHEN 'comisiones' THEN 'VARIABLES' WHEN 'gastos bancarios' THEN 'VARIABLES' WHEN 'pollitas bb' THEN 'OTROS' END,
                 CASE pg_temp.n(g.nombre)
                   WHEN 'insumos alimento balanceado' THEN 'COSTO_VENDIDO' WHEN 'cartones / envases' THEN 'COSTO_VENDIDO'
                   WHEN 'combustible' THEN 'VARIABLES' WHEN 'creditos' THEN 'CREDITOS' WHEN 'feria' THEN 'VARIABLES'
                   WHEN 'impuestos y tasas' THEN 'IMPUESTOS' WHEN 'insumos varios' THEN 'OTROS' WHEN 'logistica / fletes' THEN 'VARIABLES'
                   WHEN 'mano de obra' THEN 'PERSONAL' WHEN 'materiales / repuestos' THEN 'MANTENIMIENTO' WHEN 'otros' THEN 'OTROS'
                   WHEN 'servicios' THEN 'SERVICIOS' WHEN 'aves / lotes' THEN 'OTROS' END) AS line
          FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
         WHERE pg_temp.n(g.nombre) <> 'retiros de socios') m
 WHERE m.id = ec.id AND m.line IS NOT NULL;

-- ── 2. a new subcategory takes its group's usual line (the 0099 body; [0177] the line) ──────────────────────────────────
CREATE OR REPLACE FUNCTION expense_category_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.group_id IS NULL THEN
    RAISE EXCEPTION 'EXPENSE_CATEGORY_PARENT_REQUIRED: subcategory "%" needs its category (group_id)', NEW.nombre
      USING ERRCODE = 'not_null_violation';
  END IF;
  IF NEW.pnl_cost_class IS NULL THEN
    SELECT c.pnl_cost_class INTO NEW.pnl_cost_class FROM expense_category c
     WHERE c.group_id = NEW.group_id AND c.group_id IS NOT NULL
     GROUP BY c.pnl_cost_class ORDER BY count(*) DESC, c.pnl_cost_class LIMIT 1;
    NEW.pnl_cost_class := coalesce(NEW.pnl_cost_class, 'INDIRECT');
  END IF;
  -- [0177] the line of the statement most subcategories of its group have (none: «Sin ubicar» until it is chosen)
  IF NEW.pnl_line IS NULL THEN
    SELECT c.pnl_line INTO NEW.pnl_line FROM expense_category c
     WHERE c.group_id = NEW.group_id AND c.pnl_line IS NOT NULL
     GROUP BY c.pnl_line ORDER BY count(*) DESC, c.pnl_line LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;

-- ── 3. the P&L views ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- pnl_line_detail: the 0176 body; [0177] the Factura A IVA has its own group and every row its line (appended)
CREATE OR REPLACE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
          WHEN l.source_entity_type = 'employee_debt' THEN 'Huevos al personal'   -- [0176]
          WHEN l.source_entity_type = 'fiscal_document' THEN 'IVA de Facturas A'   -- [0177] added back to the sales (with IVA)
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'IVA de ventas'
          WHEN l.source_entity_type = 'carton_consumption' THEN 'Cartones'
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

-- pnl_breakdown: the 0159 body; [0177] the line (appended, one more grouping column: a detail is one subcategory, one line; the
-- group's total is per line)
CREATE OR REPLACE VIEW pnl_breakdown WITH (security_invoker = true) AS
SELECT period, bucket, grupo, detalle, count(*)::INT AS lines, sum(signed_amount)::NUMERIC(15,2) AS total,
       -- the group's total, on each of its rows ([0177] within its line: a group can feed two lines, e.g. Servicios → Gastos bancarios)
       (sum(sum(signed_amount)) OVER (PARTITION BY period, bucket, grupo, renglon))::NUMERIC(15,2) AS total_grupo,
       renglon
  FROM pnl_line_detail
 GROUP BY period, bucket, grupo, detalle, renglon;

-- pnl_summary: the 0164 body; [0177] it reads pnl_line_detail and appends the lines of the statement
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
         COALESCE(SUM(signed_amount) FILTER (WHERE renglon = 'CREDITOS'), 0)        AS r_creditos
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
       0::NUMERIC(15,2) AS amortizaciones,   -- the space of the amortizations (a later release)
       (r_ventas + r_iva + r_costo_vendido + r_variables + r_personal + r_servicios + r_mantenimiento + r_impuestos + r_otros + r_sin_ubicar)::NUMERIC(15,2)
         AS resultado_operativo_recurrente,
       reinversion::NUMERIC(15,2) AS extraordinarios,
       r_creditos::NUMERIC(15,2) AS cuotas_creditos,
       -- what the month would have left without its extraordinary expenses (after the Ganancias provision)
       ((antes_impuestos - reinversion) - round(greatest(antes_impuestos - reinversion, 0) * coalesce(tasa, 0), 2))::NUMERIC(15,2) AS resultado_sin_extraordinarios
  FROM r;
