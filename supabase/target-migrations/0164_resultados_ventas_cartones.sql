-- ============================================================================
-- TARGET V1 — 0164 ESTADO DE RESULTADOS: VENTAS POR ENTREGA, COSTOS DIRECTOS (ALIMENTO + CARTONES POR TIPO)          (owner 2026-12-15/16)
--
--   Owner decisions 2026-12-15 (maqueta aprobada) and 2026-12-16:
--   · Ventas: by delivery date (the date chosen on «Entregar»); the IVA that leaves stays 0159's: 21/121 of what came in through
--     Mercado Pago and the banks, on the day (sin IVA before invoicing). Facturadas = that money without its IVA (at month end it
--     matches the invoices in Fiscal); No facturadas = the rest of the sales, as it came in.
--   · Alimento balanceado (costos directos) takes only what is in a recipe: an ingredient purchase of an ingredient in no recipe is an
--     ordinary expense (gastos operativos).
--   · Cartones (costos directos), by carton TYPE: each type is a subcategory of «Cartones / envases» marked as carton (is_carton),
--     as the feed ingredients are; a carton invoice is loaded as an ordinary expense in Caja → Nuevo gasto with its quantity, or one
--     row per type (quantity + importe) when it brings several (owner 2026-12-16). Each product says which carton subcategory it uses
--     and how many per unit (N1 → Maple 126 violeta, N2 → Maple 126 gris, N3 → Maple 140 gris, XL → Maple 120 25 libras gris, Docena →
--     1 Estuche docena gris). The cost of a type = weighted cost per carton of every purchase line of that type from carton_cost_start()
--     up to the month end (the purchase cost, without recoverable IVA, spread over its lines by their importe). The month cost =
--     cartons dispatched of each type (delivered orders + ferias: public sales and merma) × its cost. From carton_cost_start() the
--     carton purchases are stock, not expense. The carton freight (a subcategory marked is_carton_freight, «Flete Cartones») is
--     allocated to the carton purchases as the feed freight is (allocate_carton_freight / unallocate_carton_freight) and is part of
--     their cost; from carton_cost_start() it is not expense either.
--   · Control (does not touch the result): per month and type, maples classified vs cartons dispatched, and cartons bought.
--   · Then: resultado operativo + rendimientos + reinversión operativa = resultado antes de impuestos; reserva de Ganancias (the editable
--     rate) = resultado después de impuestos; − inversiones = flujo libre; − retiros de socios (one row per socio) and reservas internas
--     = resultado retenido. pnl_summary keeps every column and appends the new ones.
--   1. expense_category.is_carton / is_carton_freight + the carton subcategories. 2. products.carton_category_id / maples_por_unidad (cartons per unit) +
--   classification_grade.carton_category_id. 3. carton_cost_start() = 2026-12-01. 4. carton_purchase_line + set_carton_purchase_lines
--   (ADMIN, audited) + carton_freight_allocation, allocate_carton_freight, unallocate_carton_freight. 5. carton_freight, carton_purchase, carton_purchase_line_cost, carton_dispatch, carton_month (views). 6–8. pnl_line_item,
--   pnl_line_detail, pnl_summary.
-- ============================================================================

-- ── 1. carton subcategories ────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE expense_category ADD COLUMN is_carton BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE expense_category ADD COLUMN is_carton_freight BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE expense_category ADD CONSTRAINT chk_expense_category_carton_role
  CHECK (num_nonnulls(feed_ingredient_id, NULLIF(is_feed_freight, false), NULLIF(is_carton, false), NULLIF(is_carton_freight, false)) <= 1);
COMMENT ON COLUMN expense_category.is_carton_freight IS 'Freight of egg cartons: allocated to the carton purchases, part of their cost (0164)';
UPDATE expense_category SET is_carton_freight = true WHERE nombre = 'Flete Cartones';
COMMENT ON COLUMN expense_category.is_carton IS 'A carton type (maple 126 violeta, estuche docena, …): its purchases are stock, costed by cartons dispatched (0164)';
UPDATE expense_category SET is_carton = true
 WHERE nombre IN ('Cartones', 'Manga x125U - Maples30u', 'Manga x125U - Maples20u', 'Manga x125U - Docenas');
-- one subcategory per type, in the group of «Cartones»; the old ones stay for their purchases, inactive
INSERT INTO expense_category (nombre, description, pnl_cost_class, group_id, default_nature, is_carton)
SELECT n.nombre, 'Tipo de cartón (0164)', c.pnl_cost_class, c.group_id, c.default_nature, true
  FROM (VALUES ('Maple 126 violeta'), ('Maple 126 gris'), ('Maple 140 gris'), ('Maple 120 25 libras gris'), ('Estuche docena gris')) n(nombre)
  JOIN expense_category c ON c.nombre = 'Cartones'
 WHERE NOT EXISTS (SELECT 1 FROM expense_category x WHERE x.nombre = n.nombre);
UPDATE expense_category SET is_carton = true WHERE nombre IN ('Maple 126 violeta', 'Maple 126 gris', 'Maple 140 gris', 'Maple 120 25 libras gris', 'Estuche docena gris') AND NOT is_carton;
UPDATE expense_category SET activo = false
 WHERE nombre IN ('Cartones', 'Manga x125U - Maples30u', 'Manga x125U - Maples20u', 'Manga x125U - Docenas') AND activo;

-- ── 2. the carton each product uses; the carton of each classification grade ────────────────────────────────────────────────
ALTER TABLE products ADD COLUMN carton_category_id UUID REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE products ADD COLUMN maples_por_unidad NUMERIC(10,3) NOT NULL DEFAULT 0
  CONSTRAINT chk_products_maples_por_unidad CHECK (maples_por_unidad >= 0 AND maples_por_unidad < 1000);
COMMENT ON COLUMN products.carton_category_id IS 'The carton type (an is_carton expense subcategory) one unit of the product goes in (0164); NULL = no carton';
COMMENT ON COLUMN products.maples_por_unidad IS 'Cartons of its carton type one unit of the product takes (a maple = 1, a docena = 1 estuche); 0 = none (0164)';
UPDATE products p SET carton_category_id = c.id, maples_por_unidad = 1
  FROM expense_category c
 WHERE NOT p.is_system AND c.is_carton
   AND c.nombre = CASE WHEN p.nombre ILIKE 'N1 %' OR p.nombre = 'N1' THEN 'Maple 126 violeta'
                       WHEN p.nombre ILIKE 'N2 %' OR p.nombre = 'N2' THEN 'Maple 126 gris'
                       WHEN p.nombre ILIKE 'N3 %' OR p.nombre = 'N3' THEN 'Maple 140 gris'
                       WHEN p.nombre ILIKE 'XL %' OR p.nombre = 'XL' THEN 'Maple 120 25 libras gris'
                       WHEN p.nombre ILIKE 'Docena%' THEN 'Estuche docena gris' END;
-- every other CARTON product: 1 carton, its type still to choose in Admin (counted as «sin tipo» until then)
UPDATE products SET maples_por_unidad = 1 WHERE unit_type = 'CARTON' AND NOT is_system AND carton_category_id IS NULL;

ALTER TABLE classification_grade ADD COLUMN carton_category_id UUID REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE;
COMMENT ON COLUMN classification_grade.carton_category_id IS 'The carton the maples of this grade go in: the classified-vs-dispatched control by type (0164)';
UPDATE classification_grade g SET carton_category_id = c.id
  FROM expense_category c
 WHERE c.is_carton AND c.nombre = CASE g.nombre WHEN 'N1' THEN 'Maple 126 violeta' WHEN 'N2' THEN 'Maple 126 gris'
                                                WHEN 'N3' THEN 'Maple 140 gris' WHEN 'XL' THEN 'Maple 120 25 libras gris' END;

-- ── 3. from when the carton purchases are stock ─────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION carton_cost_start() RETURNS DATE LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-12-01' $$;
ALTER  FUNCTION carton_cost_start() OWNER TO postgres;
REVOKE ALL     ON FUNCTION carton_cost_start() FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION carton_cost_start() TO authenticated;

-- ── 4. the lines of each carton purchase (one per carton type: quantity + importe, as on the invoice) ───────────────────────
CREATE TABLE carton_purchase_line (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_root_id UUID NOT NULL REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  expense_category_id UUID NOT NULL REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cantidad         NUMERIC(12,0) NOT NULL CONSTRAINT chk_carton_purchase_line_cantidad CHECK (cantidad > 0),
  importe          NUMERIC(15,2) NOT NULL CONSTRAINT chk_carton_purchase_line_importe CHECK (importe > 0),
  updated_by       UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_carton_purchase_line UNIQUE (purchase_root_id, expense_category_id)
);
CREATE INDEX idx_carton_purchase_line_category ON carton_purchase_line (expense_category_id);
ALTER TABLE carton_purchase_line OWNER TO postgres;
ALTER TABLE carton_purchase_line ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON carton_purchase_line FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON carton_purchase_line TO authenticated;
CREATE POLICY carton_purchase_line_admin_select ON carton_purchase_line FOR SELECT USING (current_app_role() = 'ADMIN');

-- replaces every line of a carton purchase (Caja → Nuevo gasto, or later from Finanzas): p_lines = [{"expense_category_id": "…" (a
-- carton subcategory), "cantidad": 3150, "importe": 444150.00}, …]; one line = the whole purchase of one type; [] clears
CREATE FUNCTION set_carton_purchase_lines(p_purchase_id UUID, p_lines JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_root UUID;
  v_pu   purchases;
  v_new  JSONB;
  v_old  JSONB;
  x      JSONB;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    IF jsonb_typeof(x) <> 'object' OR NOT (x ? 'expense_category_id') OR jsonb_typeof(x->'cantidad') <> 'number' OR jsonb_typeof(x->'importe') <> 'number'
       OR (x->>'cantidad')::NUMERIC <= 0 OR (x->>'cantidad')::NUMERIC <> trunc((x->>'cantidad')::NUMERIC) OR (x->>'cantidad')::NUMERIC >= 1e9
       OR (x->>'importe')::NUMERIC <= 0 OR (x->>'importe')::NUMERIC <> round((x->>'importe')::NUMERIC, 2) OR (x->>'importe')::NUMERIC >= 1e12 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM expense_category WHERE id::TEXT = x->>'expense_category_id' AND is_carton) THEN
      RAISE EXCEPTION 'CARTON_TYPE_NOT_FOUND';
    END IF;
  END LOOP;
  IF (SELECT count(DISTINCT e->>'expense_category_id') FROM jsonb_array_elements(p_lines) e) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'DUPLICATE_CARTON_TYPE';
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
  PERFORM 1 FROM purchases WHERE id = v_root FOR UPDATE;
  SELECT coalesce(jsonb_agg(jsonb_build_object('expense_category_id', expense_category_id, 'cantidad', cantidad, 'importe', importe) ORDER BY expense_category_id), '[]')
    INTO v_old FROM carton_purchase_line WHERE purchase_root_id = v_root;
  SELECT coalesce(jsonb_agg(jsonb_build_object('expense_category_id', (e->>'expense_category_id')::UUID, 'cantidad', (e->>'cantidad')::NUMERIC(12,0),
                                               'importe', (e->>'importe')::NUMERIC(15,2)) ORDER BY (e->>'expense_category_id')::UUID), '[]')
    INTO v_new FROM jsonb_array_elements(p_lines) e;
  IF v_old = v_new THEN
    RETURN jsonb_build_object('purchase_root_id', v_root, 'lines', jsonb_array_length(v_new), 'changed', false);
  END IF;
  DELETE FROM carton_purchase_line WHERE purchase_root_id = v_root;
  INSERT INTO carton_purchase_line (purchase_root_id, expense_category_id, cantidad, importe, updated_by)
  SELECT v_root, (e->>'expense_category_id')::UUID, (e->>'cantidad')::NUMERIC, (e->>'importe')::NUMERIC, v_uid FROM jsonb_array_elements(p_lines) e;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('carton_purchase_line', v_root::TEXT, CASE WHEN v_old = '[]'::JSONB THEN 'CREATE' ELSE 'UPDATE' END,
          CASE WHEN v_old = '[]'::JSONB THEN NULL ELSE jsonb_build_object('lines', v_old) END, jsonb_build_object('lines', v_new), v_uid);
  RETURN jsonb_build_object('purchase_root_id', v_root, 'lines', jsonb_array_length(v_new), 'changed', true);
END;
$$;
ALTER  FUNCTION set_carton_purchase_lines(UUID, JSONB) OWNER TO postgres;
REVOKE ALL     ON FUNCTION set_carton_purchase_lines(UUID, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION set_carton_purchase_lines(UUID, JSONB) TO authenticated;

-- the carton freight allocated to carton purchases (as feed_freight_allocation, 0126 / 0141)
CREATE TABLE carton_freight_allocation (
  id                       BIGSERIAL PRIMARY KEY,
  freight_purchase_root_id UUID NOT NULL REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purchase_root_id         UUID NOT NULL REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount                   NUMERIC(15,2) NOT NULL CONSTRAINT chk_carton_freight_allocation_amount CHECK (amount > 0),
  allocated_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  allocated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (freight_purchase_root_id, purchase_root_id)
);
ALTER TABLE carton_freight_allocation OWNER TO postgres;
ALTER TABLE carton_freight_allocation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON carton_freight_allocation FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON carton_freight_allocation TO authenticated;
CREATE POLICY carton_freight_allocation_admin_select ON carton_freight_allocation FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE INDEX idx_carton_freight_allocation_purchase ON carton_freight_allocation (purchase_root_id);

-- p_allocations: [{purchase_id, amount}] — carton purchases with their lines; their sum ≤ what is left of the freight
CREATE FUNCTION allocate_carton_freight(p_freight_purchase_id UUID, p_allocations JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_froot   UUID;
  v_freight purchases;
  v_a       JSONB;
  v_root    UUID;
  v_amount  NUMERIC;
  v_sum     NUMERIC := 0;
  v_seen    UUID[] := '{}';
  v_left    NUMERIC;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_freight_purchase_id) THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  v_froot := purchase_chain_root(p_freight_purchase_id);
  PERFORM pg_advisory_xact_lock(hashtext('carton_freight_allocation'), hashtext(v_froot::TEXT));
  SELECT * INTO v_freight FROM purchases WHERE purchase_chain_root(id) = v_froot AND is_current;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = v_froot) THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_category WHERE id = v_freight.expense_category_id AND is_carton_freight) THEN
    RAISE EXCEPTION 'NOT_A_CARTON_FREIGHT';
  END IF;
  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'EMPTY_LINE_SET';
  END IF;

  FOR v_a IN SELECT value FROM jsonb_array_elements(p_allocations) LOOP
    v_amount := (v_a->>'amount')::NUMERIC;
    IF (v_a->>'purchase_id') IS NULL OR NOT EXISTS (SELECT 1 FROM purchases WHERE id = (v_a->>'purchase_id')::UUID) THEN
      RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
    END IF;
    v_root := purchase_chain_root((v_a->>'purchase_id')::UUID);
    IF v_root = ANY (v_seen) THEN
      RAISE EXCEPTION 'DUPLICATE_PURCHASE';
    END IF;
    v_seen := v_seen || v_root;
    IF v_amount IS NULL OR v_amount <= 0 OR v_amount <> round(v_amount, 2) THEN
      RAISE EXCEPTION 'INVALID_AMOUNT';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM purchases pu JOIN expense_category ec ON ec.id = pu.expense_category_id
                    WHERE purchase_chain_root(pu.id) = v_root AND pu.is_current AND ec.is_carton)
       OR EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = v_root) THEN
      RAISE EXCEPTION 'NOT_A_CARTON_PURCHASE';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM carton_purchase_line WHERE purchase_root_id = v_root) THEN
      RAISE EXCEPTION 'CARTON_LINES_REQUIRED';
    END IF;
    IF EXISTS (SELECT 1 FROM carton_freight_allocation WHERE freight_purchase_root_id = v_froot AND purchase_root_id = v_root) THEN
      RAISE EXCEPTION 'ALREADY_ALLOCATED';
    END IF;
    v_sum := v_sum + v_amount;
  END LOOP;

  v_left := v_freight.amount_total - COALESCE((SELECT SUM(amount) FROM carton_freight_allocation WHERE freight_purchase_root_id = v_froot), 0);
  IF v_sum > v_left THEN
    RAISE EXCEPTION 'OVER_ALLOCATION: quedan % del flete', v_left;
  END IF;

  FOR v_a IN SELECT value FROM jsonb_array_elements(p_allocations) LOOP
    INSERT INTO carton_freight_allocation (freight_purchase_root_id, purchase_root_id, amount, allocated_by)
    VALUES (v_froot, purchase_chain_root((v_a->>'purchase_id')::UUID), (v_a->>'amount')::NUMERIC, v_uid);
  END LOOP;

  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('carton_freight_allocation', v_froot::TEXT, 'ALLOCATE', jsonb_build_object('allocations', p_allocations, 'total', v_sum), v_uid);

  RETURN jsonb_build_object('freight_purchase_root_id', v_froot, 'allocated', v_sum, 'remaining', v_left - v_sum);
END;
$$;
ALTER  FUNCTION allocate_carton_freight(UUID, JSONB) OWNER TO postgres;
REVOKE ALL     ON FUNCTION allocate_carton_freight(UUID, JSONB) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION allocate_carton_freight(UUID, JSONB) TO authenticated;

-- removes one allocation (audited, with its reason): its amount is free again on the freight
CREATE FUNCTION unallocate_carton_freight(p_freight_purchase_id UUID, p_purchase_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_froot   UUID;
  v_root    UUID;
  v_freight purchases;
  v_row     carton_freight_allocation;
  v_left    NUMERIC;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 OR length(trim(p_reason)) > 200 THEN
    RAISE EXCEPTION 'INVALID_REASON';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_freight_purchase_id) OR NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_purchase_id) THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  v_froot := purchase_chain_root(p_freight_purchase_id);
  v_root := purchase_chain_root(p_purchase_id);
  PERFORM pg_advisory_xact_lock(hashtext('carton_freight_allocation'), hashtext(v_froot::TEXT));
  SELECT * INTO v_freight FROM purchases WHERE purchase_chain_root(id) = v_froot AND is_current;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  SELECT * INTO v_row FROM carton_freight_allocation WHERE freight_purchase_root_id = v_froot AND purchase_root_id = v_root FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ALLOCATION_NOT_FOUND';
  END IF;
  DELETE FROM carton_freight_allocation WHERE id = v_row.id;
  v_left := v_freight.amount_total - COALESCE((SELECT SUM(amount) FROM carton_freight_allocation WHERE freight_purchase_root_id = v_froot), 0);
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by, reason)
  VALUES ('carton_freight_allocation', v_froot::TEXT, 'UNALLOCATE',
          jsonb_build_object('purchase_root_id', v_root, 'amount', v_row.amount, 'allocated_by', v_row.allocated_by, 'allocated_at', v_row.allocated_at),
          jsonb_build_object('remaining', v_left), v_uid, trim(p_reason));
  RETURN jsonb_build_object('freight_purchase_root_id', v_froot, 'purchase_root_id', v_root, 'released', v_row.amount, 'remaining', v_left);
END;
$$;
ALTER  FUNCTION unallocate_carton_freight(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL     ON FUNCTION unallocate_carton_freight(UUID, UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION unallocate_carton_freight(UUID, UUID, TEXT) TO authenticated;

-- ── 5. carton views ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- every current carton-freight expense: its total, what was allocated and what is left
CREATE VIEW carton_freight
WITH (security_invoker = true)
AS
SELECT r.root AS freight_purchase_root_id, pu.id AS purchase_id, pu.economic_date,
       COALESCE(s.nombre, pu.counterparty_name)::TEXT AS supplier_name, pu.supplier_invoice_number, pu.amount_total,
       COALESCE((SELECT SUM(fa.amount) FROM carton_freight_allocation fa WHERE fa.freight_purchase_root_id = r.root), 0)::NUMERIC(15,2) AS allocated,
       (pu.amount_total - COALESCE((SELECT SUM(fa.amount) FROM carton_freight_allocation fa WHERE fa.freight_purchase_root_id = r.root), 0))::NUMERIC(15,2) AS remaining
  FROM purchases pu
  JOIN expense_category ec ON ec.id = pu.expense_category_id AND ec.is_carton_freight
 CROSS JOIN LATERAL (SELECT purchase_chain_root(pu.id) AS root) r
  LEFT JOIN suppliers s ON s.id = pu.supplier_id
 WHERE pu.is_current
   AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.root)
   AND (SELECT current_app_role()) = 'ADMIN';

-- every current carton purchase: its cost (without the recoverable VAT of its Factura A, as the P&L), its allocated freight (the
-- freight's share without VAT when the freight has Factura A) and its lines (empty = missing)
CREATE VIEW carton_purchase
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
           SUM(CASE WHEN ffd.document_type = 'INVOICE_A' AND f.amount_total > 0 THEN round(fa.amount * f.amount_net / f.amount_total, 2)
                    ELSE fa.amount END) AS flete_costo
      FROM carton_freight_allocation fa
      JOIN purchases f ON purchase_chain_root(f.id) = fa.freight_purchase_root_id AND f.is_current
      LEFT JOIN fiscal_document ffd ON ffd.id = f.fiscal_document_id
     WHERE fa.purchase_root_id = r.root
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = fa.freight_purchase_root_id)) fr ON true
  LEFT JOIN suppliers s ON s.id = pu.supplier_id
 WHERE pu.is_current
   AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.root)
   AND (SELECT current_app_role()) = 'ADMIN';

-- each line of a carton purchase with its share of the purchase cost and of its freight (× its importe ÷ the importe of every
-- line): the price per carton (without freight) and the final cost per carton (with freight)
CREATE VIEW carton_purchase_line_cost
WITH (security_invoker = true)
AS
SELECT cp.purchase_root_id, cp.purchase_id, cp.economic_date, cp.proveedor, l.expense_category_id, t.nombre::TEXT AS tipo, l.cantidad, l.importe,
       round(cp.flete_costo * l.importe / nullif(cp.importe_lineas, 0), 2)::NUMERIC(15,2) AS flete,
       round(cp.costo_total * l.importe / nullif(cp.importe_lineas, 0), 2)::NUMERIC(15,2) AS costo,
       round(cp.costo * l.importe / nullif(cp.importe_lineas, 0) / l.cantidad, 4) AS precio_por_carton,
       round(cp.costo_total * l.importe / nullif(cp.importe_lineas, 0) / l.cantidad, 4) AS costo_por_carton
  FROM carton_purchase cp
  JOIN carton_purchase_line l ON l.purchase_root_id = cp.purchase_root_id
  JOIN expense_category t ON t.id = l.expense_category_id;

-- cartons dispatched, by type: each delivered order (its products × cartons per unit — a feria client sale is an order too) and
-- each current feria closing (public sales + merma, from its summary); a product with cartons but no type counts as «sin tipo» (NULL)
CREATE VIEW carton_dispatch
WITH (security_invoker = true)
AS
SELECT p.delivered_date AS fecha, 'pedido'::TEXT AS origen, p.id::TEXT AS source_id, pr.carton_category_id AS expense_category_id,
       sum(l.cantidad * pr.maples_por_unidad)::NUMERIC(15,3) AS cartones
  FROM pedidos p
  JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
  JOIN products pr ON pr.id = l.producto_id
 WHERE p.estado = 'DELIVERED' AND pr.maples_por_unidad > 0
 GROUP BY p.id, p.delivered_date, pr.carton_category_id
UNION ALL
SELECT fc.fecha, 'feria'::TEXT, fc.id::TEXT, pr.carton_category_id,
       sum((coalesce((x->>'publico')::NUMERIC, 0) + coalesce((x->>'merma')::NUMERIC, 0)) * pr.maples_por_unidad)::NUMERIC(15,3)
  FROM feria_cierre fc
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(fc.resumen->'productos', '[]'::JSONB)) x
  JOIN products pr ON pr.id = (x->>'producto_id')::UUID
 WHERE fc.estado = 'VIGENTE' AND pr.maples_por_unidad > 0
 GROUP BY fc.id, fc.fecha, pr.carton_category_id;

-- per month and carton type: maples classified (weight grades with that carton, current sessions), cartons dispatched, cartons bought;
-- from carton_cost_start() the cost per carton (weighted over every purchase line of the type from carton_cost_start() up to the month
-- end: an older purchase was already an expense) and the cost of
-- the cartons dispatched; the purchases still without lines (same figure on every row of the month)
CREATE VIEW carton_month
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
           (SELECT round(sum(lc.costo) / nullif(sum(lc.cantidad), 0), 4) FROM carton_purchase_line_cost lc
             WHERE lc.expense_category_id = k.expense_category_id AND lc.economic_date >= carton_cost_start()
               AND lc.economic_date <= (k.period + INTERVAL '1 month - 1 day')::DATE) END AS cpc,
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

ALTER VIEW carton_freight            OWNER TO postgres;
ALTER VIEW carton_purchase           OWNER TO postgres;
ALTER VIEW carton_purchase_line_cost OWNER TO postgres;
ALTER VIEW carton_dispatch           OWNER TO postgres;
ALTER VIEW carton_month              OWNER TO postgres;
REVOKE ALL ON carton_freight, carton_purchase, carton_purchase_line_cost, carton_dispatch, carton_month FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON carton_freight, carton_purchase, carton_purchase_line_cost, carton_dispatch, carton_month TO authenticated;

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
     -- [0164] carton purchases and their freight are stock from carton_cost_start(): the P&L takes the cartons dispatched × cost
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())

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
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())   -- [0164]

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
  -- [0164] the cartons used, one line per carton type: cartons dispatched in the month × its cost per carton (carton_month), on the
  -- last day of the month
  SELECT 'COSTOS_DIRECTOS', (cm.period + INTERVAL '1 month - 1 day')::DATE, -cm.costo,
         'carton_consumption', cm.period::TEXT || ':' || cm.expense_category_id::TEXT, NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         (cm.tipo || ' — ' || trim(to_char(cm.cartones_despachados, 'FM999G999G990')) || ' usados')::TEXT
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
