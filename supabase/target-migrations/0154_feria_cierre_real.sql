-- ============================================================================
-- TARGET V1 — 0154 FERIA V2: CARGA AL PRECIO MINORISTA, COBROS DE CUENTA CORRIENTE Y CIERRE POR EL DINERO REAL (owner 2026-12-08)
--
--   1. The load carries no price: each product takes its current MINORISTA price (feria_guardar_items; a product without one is
--      refused). It is the reference of the control, never shown as «precio de feria».
--   2. feria_cobro: the encargada records what a client pays at the feria for its current account (cash or Mercado Pago).
--      feria_cargar_cobro (ADMIN / FERIA), annulled by feria_anular('COBRO'); feria_saldo_cliente shows what the client owes.
--   3. feria_calc: público = cargado − devuelto − merma − clientes; teórico (esperado) = Σ público at the minorista price + promos;
--        efectivo del público = contado − cambio + gastos − efectivo de ventas a clientes − cobros en efectivo;
--        MP de la feria = MP of the day − MP collections declared that day (+ client MP sales and MP cobros of every V2 feria of that day);
--        real = efectivo del público + MP de la feria; diferencia = real − teórico (shown as faltante / sobrante, informative);
--        lineas_reales = the theoretical lines scaled to the real money (price × real / teórico, cents per line);
--        ajuste = real − Σ lineas_reales (rounding; the whole real money when there is no theoretical sale).
--   4. feria_cerrar: the public pedido (CONSUMIDOR FINAL) at the real lines; client sales as pedidos of the client (cash or MP →
--      a declared collection of the client: the money is in the feria's cash / in Mercado Pago); cobros → declared collections of
--      the client; public MP → declared collection of CONSUMIDOR FINAL; ONE collection «Feria d/m: efectivo» of
--      contado − cambio + gastos on the cash account (an ADJUSTMENT if negative); CONSUMIDOR FINAL's account nets to zero with one
--      ADJUSTMENT ledger row (effect AJUSTE_CC); expenses as before. P&L «Diferencia de caja» = feria_cierre.ajuste (0153 closings:
--      their diferencia, unchanged). feria_reabrir compensates the new effects too.
--   5. feria_detalle (+ cobros), feria_sesiones / feria_reporte (real totals), feria_anular (+ COBRO) re-created.
-- ============================================================================

ALTER TABLE feria_cierre ADD COLUMN ajuste NUMERIC(15,2);   -- NULL: a 0153 closing (its P&L difference is its diferencia)

ALTER TABLE feria_cierre_efecto ADD COLUMN ref_ledger BIGINT REFERENCES client_ledger(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE feria_cierre_efecto DROP CONSTRAINT feria_cierre_efecto_tipo_check;
ALTER TABLE feria_cierre_efecto ADD CONSTRAINT feria_cierre_efecto_tipo_check
  CHECK (tipo IN ('PEDIDO', 'COBRO', 'DECLARADO', 'GASTO', 'AJUSTE', 'AJUSTE_CC'));
ALTER TABLE feria_cierre_efecto DROP CONSTRAINT chk_feria_cierre_efecto_ref;
ALTER TABLE feria_cierre_efecto ADD CONSTRAINT chk_feria_cierre_efecto_ref
  CHECK (CASE tipo WHEN 'AJUSTE' THEN ref_op IS NOT NULL AND monto IS NOT NULL
                   WHEN 'GASTO' THEN ref_uuid IS NOT NULL AND ref_op IS NOT NULL
                   WHEN 'AJUSTE_CC' THEN ref_ledger IS NOT NULL AND monto IS NOT NULL
                   ELSE ref_uuid IS NOT NULL END);

CREATE TABLE feria_cobro (
  id               BIGSERIAL     PRIMARY KEY,
  sales_session_id UUID          NOT NULL REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cliente_id       UUID          NOT NULL REFERENCES clients(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  pago             VARCHAR(20)   NOT NULL CHECK (pago IN ('EFECTIVO', 'MP')),
  importe          NUMERIC(15,2) NOT NULL CHECK (importe > 0),
  client_key       VARCHAR(100)  UNIQUE CHECK (client_key IS NULL OR btrim(client_key) <> ''),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  anulada_at       TIMESTAMPTZ,
  anulada_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_feria_cobro_anulada CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))
);
CREATE INDEX idx_feria_cobro_session ON feria_cobro(sales_session_id);
ALTER TABLE feria_cobro ENABLE ROW LEVEL SECURITY;
ALTER TABLE feria_cobro OWNER TO postgres;
REVOKE ALL ON TABLE feria_cobro FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE feria_cobro TO authenticated;
CREATE POLICY feria_cobro_admin_select ON feria_cobro FOR SELECT TO authenticated USING (current_app_role() = 'ADMIN');
REVOKE ALL ON SEQUENCE feria_cobro_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- ── the load: quantities; the price is the current MINORISTA one (an explicit precio is still accepted) ─
CREATE OR REPLACE FUNCTION feria_guardar_items(p_session UUID, p_items JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  x JSONB;
  v_prod UUID;
  v_q NUMERIC;
  v_p NUMERIC;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'INVALID_ITEMS';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_prod := (x->>'producto_id')::UUID;
      v_q := (x->>'cargado')::NUMERIC;
      v_p := (x->>'precio')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_ITEMS';
    END;
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_prod AND activo AND NOT is_system AND product_type::TEXT <> 'INPUT') THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
    END IF;
    PERFORM feria_assert_cantidad(v_q, true);
    IF v_p IS NULL THEN
      SELECT h.precio INTO v_p FROM price_history h
       WHERE h.producto_id = v_prod AND h.price_list_type = 'MINORISTA' AND h.effective_to IS NULL
       ORDER BY h.effective_from DESC LIMIT 1;
      IF v_p IS NULL THEN
        RAISE EXCEPTION 'PRECIO_MINORISTA_FALTANTE: % has no Minorista price', (SELECT nombre FROM products WHERE id = v_prod);
      END IF;
    END IF;
    PERFORM feria_assert_monto(v_p, true);
    INSERT INTO feria_item (sales_session_id, producto_id, cargado, precio, updated_by)
    VALUES (p_session, v_prod, v_q, v_p, auth.uid())
    ON CONFLICT (sales_session_id, producto_id) DO UPDATE SET cargado = EXCLUDED.cargado, precio = EXCLUDED.precio, updated_at = now(), updated_by = auth.uid();
  END LOOP;
END $$;

-- ── ADMIN or FERIA: a client pays its current account at the feria ──────────
CREATE FUNCTION feria_cargar_cobro(p_session UUID, p_cliente UUID, p_pago TEXT, p_importe NUMERIC, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s  sales_session;
  v_id BIGINT;
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_cobro WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_cliente AND activo AND nombre <> 'CONSUMIDOR FINAL') THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND_OR_INACTIVE';
  END IF;
  IF p_pago IS NULL OR p_pago NOT IN ('EFECTIVO', 'MP') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT';
  END IF;
  PERFORM feria_assert_monto(p_importe, false);
  INSERT INTO feria_cobro (sales_session_id, cliente_id, pago, importe, client_key, created_by)
  VALUES (p_session, p_cliente, p_pago, p_importe, p_client_key, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('replayed', false, 'id', v_id);
END $$;

-- ── ADMIN or FERIA: what a client owes (its current account) and what this open feria already loaded for it ─
CREATE FUNCTION feria_saldo_cliente(p_session UUID, p_cliente UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
  v_s    sales_session;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session;
  IF NOT FOUND OR NOT v_s.feria_v2 OR (v_role = 'FERIA' AND v_s.estado <> 'OPEN') THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_cliente AND activo AND nombre <> 'CONSUMIDOR FINAL') THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND_OR_INACTIVE';
  END IF;
  RETURN jsonb_build_object(
    'saldo', (SELECT coalesce(sum(signed_amount), 0) FROM client_ledger WHERE cliente_id = p_cliente),
    'en_esta_feria', CASE WHEN v_s.estado = 'OPEN' THEN
        (SELECT coalesce(sum(round(l.cantidad * l.precio, 2)), 0) FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
          WHERE v.sales_session_id = p_session AND v.cliente_id = p_cliente AND v.pago = 'CUENTA_CORRIENTE' AND v.anulada_at IS NULL)
      - (SELECT coalesce(sum(importe), 0) FROM feria_cobro
          WHERE sales_session_id = p_session AND cliente_id = p_cliente AND anulada_at IS NULL) ELSE 0 END);
END $$;

-- ── the control (preview and closing): teórico at the minorista price, the real money and the real lines ─
CREATE OR REPLACE FUNCTION feria_calc(p_session UUID, p_devueltos JSONB, p_counted NUMERIC, p_float NUMERIC)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_s        sales_session;
  v_float    NUMERIC := coalesce(p_float, 0);
  v_k        TEXT;
  v_v        NUMERIC;
  r          RECORD;
  c          RECORD;
  l          JSONB;
  v_pub      NUMERIC;
  v_normal   NUMERIC;
  v_lineas   JSONB := '[]'::jsonb;
  v_reales   JSONB := '[]'::jsonb;
  v_prods    JSONB := '[]'::jsonb;
  v_val      NUMERIC;
  v_units    NUMERIC;
  v_unit     NUMERIC;
  v_esperado NUMERIC := 0;
  v_lista    NUMERIC := 0;
  v_mp_in    NUMERIC;
  v_mp_decl  NUMERIC;
  v_mp       NUMERIC;
  v_cli_cash NUMERIC;
  v_cli_mp   NUMERIC;
  v_cli_cc   NUMERIC;
  v_cob_cash NUMERIC;
  v_cob_mp   NUMERIC;
  v_gastos   NUMERIC;
  v_pub_cash NUMERIC;
  v_real     NUMERIC;
  v_factor   NUMERIC;
  v_preal    NUMERIC;
  v_total    NUMERIC := 0;
  v_alerta   BOOLEAN := false;
  v_pct      NUMERIC;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session;
  IF NOT FOUND OR NOT v_s.feria_v2 THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  PERFORM feria_assert_monto(p_counted, true);
  PERFORM feria_assert_monto(v_float, true);
  IF p_devueltos IS NOT NULL AND jsonb_typeof(p_devueltos) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_RETURNS';
  END IF;
  FOR v_k IN SELECT jsonb_object_keys(coalesce(p_devueltos, '{}'::jsonb)) LOOP
    BEGIN
      v_v := (p_devueltos->>v_k)::NUMERIC;
      PERFORM feria_assert_producto(p_session, v_k::UUID);
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'INVALID_RETURNS';
    END;
    PERFORM feria_assert_cantidad(v_v, true);
  END LOOP;

  FOR r IN
    WITH me AS (SELECT producto_id, sum(cantidad) AS q FROM feria_merma WHERE sales_session_id = p_session AND anulada_at IS NULL GROUP BY 1),
         cl AS (SELECT l.producto_id, sum(l.cantidad) AS q, sum(round(l.cantidad * l.precio, 2)) AS imp
                  FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
                 WHERE v.sales_session_id = p_session AND v.anulada_at IS NULL GROUP BY 1),
         pr AS (SELECT pi.producto_id, sum(u.veces * pi.cantidad) AS q
                  FROM feria_promo pm JOIN feria_promo_uso u ON u.promo_id = pm.id AND u.anulada_at IS NULL
                  JOIN feria_promo_item pi ON pi.promo_id = pm.id
                 WHERE pm.sales_session_id = p_session AND pm.anulada_at IS NULL GROUP BY 1)
    SELECT i.producto_id, p.nombre::TEXT AS nombre, i.cargado, i.precio,
           coalesce((p_devueltos->>i.producto_id::TEXT)::NUMERIC, 0) AS devuelto,
           coalesce(me.q, 0) AS merma, coalesce(cl.q, 0) AS clientes, coalesce(cl.imp, 0) AS importe_clientes, coalesce(pr.q, 0) AS promo
      FROM feria_item i JOIN products p ON p.id = i.producto_id
      LEFT JOIN me ON me.producto_id = i.producto_id LEFT JOIN cl ON cl.producto_id = i.producto_id LEFT JOIN pr ON pr.producto_id = i.producto_id
     WHERE i.sales_session_id = p_session
     ORDER BY p.nombre
  LOOP
    v_pub := r.cargado - r.devuelto - r.merma - r.clientes;
    IF v_pub < 0 THEN
      RAISE EXCEPTION 'FERIA_STOCK_NEGATIVO: % — cargado %, devuelto %, merma %, clientes %', r.nombre, r.cargado, r.devuelto, r.merma, r.clientes;
    END IF;
    IF r.promo > v_pub THEN
      RAISE EXCEPTION 'FERIA_PROMO_EXCEDE: % — % en promos y % vendidos al público', r.nombre, r.promo, v_pub;
    END IF;
    v_normal := v_pub - r.promo;
    IF v_normal > 0 THEN
      v_lineas := v_lineas || jsonb_build_object('producto_id', r.producto_id, 'nombre', r.nombre, 'cantidad', v_normal, 'precio', r.precio,
                                                 'subtotal', round(v_normal * r.precio, 2), 'promo', NULL);
    END IF;
    v_lista := v_lista + round(v_pub * r.precio, 2);
    v_pct := CASE WHEN r.cargado > 0 THEN round(r.merma * 100 / r.cargado, 1) ELSE 0 END;
    v_alerta := v_alerta OR v_pct > 3;
    v_prods := v_prods || jsonb_build_object('producto_id', r.producto_id, 'nombre', r.nombre, 'cargado', r.cargado, 'devuelto', r.devuelto,
                                             'merma', r.merma, 'merma_pct', v_pct, 'merma_alerta', v_pct > 3, 'clientes', r.clientes,
                                             'importe_clientes', r.importe_clientes, 'publico', v_pub, 'en_promo', r.promo, 'precio', r.precio);
  END LOOP;

  -- promo lines: the promo price split over its products by list value (by units when the list value is 0)
  FOR r IN SELECT pm.id, pm.descripcion, pm.precio, sum(u.veces) AS veces
             FROM feria_promo pm JOIN feria_promo_uso u ON u.promo_id = pm.id AND u.anulada_at IS NULL
            WHERE pm.sales_session_id = p_session AND pm.anulada_at IS NULL
            GROUP BY pm.id, pm.descripcion, pm.precio, pm.created_at ORDER BY pm.created_at, pm.id
  LOOP
    SELECT sum(pi.cantidad * i.precio), sum(pi.cantidad) INTO v_val, v_units
      FROM feria_promo_item pi JOIN feria_item i ON i.sales_session_id = p_session AND i.producto_id = pi.producto_id
     WHERE pi.promo_id = r.id;
    FOR c IN SELECT pi.producto_id, p.nombre::TEXT AS nombre, pi.cantidad, i.precio
               FROM feria_promo_item pi JOIN feria_item i ON i.sales_session_id = p_session AND i.producto_id = pi.producto_id
               JOIN products p ON p.id = pi.producto_id
              WHERE pi.promo_id = r.id ORDER BY p.nombre
    LOOP
      v_unit := round(CASE WHEN v_val > 0 THEN r.precio * c.precio / v_val ELSE r.precio / v_units END, 2);
      v_lineas := v_lineas || jsonb_build_object('producto_id', c.producto_id, 'nombre', c.nombre || ' (promo ' || r.descripcion || ')',
                                                 'cantidad', r.veces * c.cantidad, 'precio', v_unit, 'subtotal', round(r.veces * c.cantidad * v_unit, 2),
                                                 'promo', r.descripcion);
    END LOOP;
  END LOOP;
  SELECT coalesce(sum((x->>'subtotal')::NUMERIC), 0) INTO v_esperado FROM jsonb_array_elements(v_lineas) x;

  -- Mercado Pago of the day
  SELECT coalesce(sum(m.gross_amount), 0) - coalesce(sum((SELECT sum(a.amount) FROM mp_client_allocation a WHERE a.mp_financial_movement_id = m.id)), 0)
    INTO v_mp_in
    FROM mp_financial_movement m
   WHERE m.movement_kind IN ('payment', 'inflow') AND m.gross_amount <> 0 AND m.occurred_date = v_s.session_date
     AND NOT EXISTS (SELECT 1 FROM mp_inbound_reclassification x WHERE x.mp_financial_movement_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM mp_inbound_contribution x WHERE x.mp_financial_movement_id = m.id);
  SELECT coalesce(sum(d.amount), 0) INTO v_mp_decl
    FROM declared_collection d
   WHERE d.effective_date = v_s.session_date AND d.idempotency_key NOT LIKE 'FERIA:%'
     AND NOT EXISTS (SELECT 1 FROM declared_collection_reversal x WHERE x.declared_collection_id = d.id);
  v_mp_decl := v_mp_decl
    + (SELECT coalesce(sum(round(l.cantidad * l.precio, 2)), 0)
         FROM feria_venta v JOIN sales_session s ON s.id = v.sales_session_id AND s.feria_v2 AND s.session_date = v_s.session_date
         JOIN feria_venta_linea l ON l.venta_id = v.id
        WHERE v.pago = 'MP' AND v.anulada_at IS NULL)
    + (SELECT coalesce(sum(fc.importe), 0)
         FROM feria_cobro fc JOIN sales_session s ON s.id = fc.sales_session_id AND s.feria_v2 AND s.session_date = v_s.session_date
        WHERE fc.pago = 'MP' AND fc.anulada_at IS NULL);
  v_mp := greatest(v_mp_in - v_mp_decl, 0);

  SELECT coalesce(sum(round(l.cantidad * l.precio, 2)) FILTER (WHERE v.pago = 'EFECTIVO'), 0),
         coalesce(sum(round(l.cantidad * l.precio, 2)) FILTER (WHERE v.pago = 'MP'), 0),
         coalesce(sum(round(l.cantidad * l.precio, 2)) FILTER (WHERE v.pago = 'CUENTA_CORRIENTE'), 0)
    INTO v_cli_cash, v_cli_mp, v_cli_cc
    FROM feria_venta v JOIN feria_venta_linea l ON l.venta_id = v.id
   WHERE v.sales_session_id = p_session AND v.anulada_at IS NULL;
  SELECT coalesce(sum(importe) FILTER (WHERE pago = 'EFECTIVO'), 0), coalesce(sum(importe) FILTER (WHERE pago = 'MP'), 0)
    INTO v_cob_cash, v_cob_mp
    FROM feria_cobro WHERE sales_session_id = p_session AND anulada_at IS NULL;
  SELECT coalesce(sum(importe), 0) INTO v_gastos FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL;
  v_pub_cash := p_counted - v_float + v_gastos - v_cli_cash - v_cob_cash;
  v_real := v_pub_cash + v_mp;

  -- the real lines: the theoretical ones scaled to the real money (nothing to scale without a theoretical sale)
  v_factor := CASE WHEN v_esperado > 0 THEN greatest(v_real, 0) / v_esperado ELSE 0 END;
  FOR l IN SELECT * FROM jsonb_array_elements(v_lineas) LOOP
    v_preal := round((l->>'precio')::NUMERIC * v_factor, 2);
    v_reales := v_reales || (l || jsonb_build_object('precio', v_preal, 'subtotal', round((l->>'cantidad')::NUMERIC * v_preal, 2),
                                                     'precio_minorista', (l->>'precio')::NUMERIC));
    v_total := v_total + round((l->>'cantidad')::NUMERIC * v_preal, 2);
  END LOOP;

  RETURN jsonb_build_object(
    'sales_session_id', p_session, 'fecha', v_s.session_date, 'etiqueta', feria_etiqueta(v_s.session_date),
    'productos', v_prods, 'lineas', v_lineas, 'lineas_reales', v_reales,
    'esperado', v_esperado, 'a_precio_de_lista', v_lista, 'descuento_promos', v_lista - v_esperado,
    'mp_ingresos', v_mp_in, 'mp_descontado', v_mp_decl, 'mp_feria', v_mp,
    'efectivo_contado', p_counted, 'fondo_inicial', v_float, 'cambio', v_float, 'gastos', v_gastos,
    'efectivo_clientes', v_cli_cash, 'mp_clientes', v_cli_mp, 'cc_clientes', v_cli_cc,
    'cobros_efectivo', v_cob_cash, 'cobros_mp', v_cob_mp,
    'importe_clientes', v_cli_cash + v_cli_mp + v_cli_cc,
    'efectivo_publico', v_pub_cash, 'real', v_real, 'diferencia', v_real - v_esperado,
    'total_real', v_total, 'ajuste', v_real - v_total, 'caja_efectivo', p_counted - v_float + v_gastos,
    'merma_alerta', v_alerta);
END $$;

-- ── ADMIN: close the feria (the sales at the real money, one cash collection) ─
CREATE OR REPLACE FUNCTION feria_cerrar(p_session UUID, p_devueltos JSONB, p_counted NUMERIC, p_float NUMERIC, p_cash_account_id UUID, p_idempotency_key TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid      UUID := auth.uid();
  v_prev     feria_cierre;
  v_s        sales_session;
  v_calc     JSONB;
  v_id       UUID := gen_random_uuid();
  v_cf       UUID;
  v_cf_name  TEXT;
  v_at       TIMESTAMPTZ;
  v_label    TEXT;
  v_pedido   UUID;
  v_public   UUID;
  l          JSONB;
  v          RECORD;
  g          RECORD;
  k          RECORD;
  v_total    NUMERIC;
  v_ref      UUID;
  v_esperado NUMERIC;
  v_real_tot NUMERIC;
  v_mp       NUMERIC;
  v_caja     NUMERIC;
  v_decl     NUMERIC := 0;
  v_cfa      NUMERIC;
  v_op       BIGINT;
  v_led      BIGINT;
  v_r        JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('feria_cerrar:' || p_idempotency_key, 0));
  SELECT * INTO v_prev FROM feria_cierre WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('replayed', true, 'cierre_id', v_prev.id, 'esperado', v_prev.esperado, 'diferencia', v_prev.diferencia);
  END IF;
  v_s := feria_abierta(p_session);
  IF NOT EXISTS (SELECT 1 FROM financial_account WHERE id = p_cash_account_id AND activo AND account_type::TEXT <> 'EXTERNAL_SERVICE') THEN
    RAISE EXCEPTION 'CASH_ACCOUNT_INVALID';
  END IF;
  SELECT id, nombre INTO v_cf, v_cf_name FROM clients WHERE nombre = 'CONSUMIDOR FINAL' AND activo;
  IF v_cf IS NULL THEN
    RAISE EXCEPTION 'CONSUMIDOR_FINAL_MISSING';
  END IF;

  v_calc := feria_calc(p_session, p_devueltos, p_counted, p_float);
  v_esperado := (v_calc->>'esperado')::NUMERIC;
  v_real_tot := (v_calc->>'total_real')::NUMERIC;
  v_mp := (v_calc->>'mp_feria')::NUMERIC;
  v_caja := (v_calc->>'caja_efectivo')::NUMERIC;
  v_at := (v_s.session_date + TIME '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires';
  v_label := feria_etiqueta(v_s.session_date);

  INSERT INTO feria_cierre (id, sales_session_id, fecha, cash_account_id, opening_float, counted_cash, efectivo_clientes, gastos, mp_ingresos,
         mp_descontado, mp_feria, esperado, efectivo_publico, diferencia, ajuste, resumen, idempotency_key, created_by)
  VALUES (v_id, p_session, v_s.session_date, p_cash_account_id, (v_calc->>'fondo_inicial')::NUMERIC, p_counted,
          (v_calc->>'efectivo_clientes')::NUMERIC, (v_calc->>'gastos')::NUMERIC, (v_calc->>'mp_ingresos')::NUMERIC,
          (v_calc->>'mp_descontado')::NUMERIC, v_mp, v_esperado, (v_calc->>'efectivo_publico')::NUMERIC, (v_calc->>'diferencia')::NUMERIC,
          (v_calc->>'ajuste')::NUMERIC, v_calc, p_idempotency_key, v_uid);

  -- the public sale, at the real money
  IF v_real_tot > 0 THEN
    INSERT INTO pedidos (cliente_id, estado, sales_session_id, is_aggregated_retail, created_by, updated_by)
    VALUES (v_cf, 'PENDING', p_session, true, v_uid, v_uid) RETURNING id INTO v_public;
    FOR l IN SELECT * FROM jsonb_array_elements(v_calc->'lineas_reales') LOOP
      INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre, created_by)
      VALUES (v_public, (l->>'producto_id')::UUID, (l->>'cantidad')::NUMERIC, (l->>'precio')::NUMERIC, left(l->>'nombre', 255), v_uid);
    END LOOP;
    PERFORM deliver_order(v_public, v_at, v_label || ': venta al público');
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid) VALUES (v_id, 'PEDIDO', v_public);
  END IF;

  -- each sale to a client: its delivered pedido; cash or Mercado Pago → a declared collection of the client (the money is in the
  -- feria's cash collection / in Mercado Pago); current account → it stays owed
  FOR v IN SELECT * FROM feria_venta WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    INSERT INTO pedidos (cliente_id, estado, sales_session_id, created_by, updated_by)
    VALUES (v.cliente_id, 'PENDING', p_session, v_uid, v_uid) RETURNING id INTO v_pedido;
    INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre, created_by)
    SELECT v_pedido, fl.producto_id, fl.cantidad, fl.precio, p.nombre, v_uid
      FROM feria_venta_linea fl JOIN products p ON p.id = fl.producto_id WHERE fl.venta_id = v.id;
    PERFORM deliver_order(v_pedido, v_at, v_label || ': venta a cliente');
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid) VALUES (v_id, 'PEDIDO', v_pedido);
    SELECT sum(round(cantidad * precio, 2)) INTO v_total FROM feria_venta_linea WHERE venta_id = v.id;
    IF v.pago IN ('EFECTIVO', 'MP') AND v_total > 0 THEN
      v_ref := (declared_collection_new(v.cliente_id, v_total, v_s.session_date,
                  v_label || CASE v.pago WHEN 'EFECTIVO' THEN ': pagó en efectivo' ELSE ': pagó por Mercado Pago' END,
                  'FERIA:' || v_id || CASE v.pago WHEN 'EFECTIVO' THEN ':VEF:' ELSE ':VMP:' END || v.id) ->> 'declared_collection_id')::UUID;
      INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'DECLARADO', v_ref, v_total);
    END IF;
  END LOOP;

  -- what clients paid for their current account at the feria
  FOR k IN SELECT * FROM feria_cobro WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    v_ref := (declared_collection_new(k.cliente_id, k.importe, v_s.session_date,
                v_label || CASE k.pago WHEN 'EFECTIVO' THEN ': cobro de cuenta corriente en efectivo' ELSE ': cobro de cuenta corriente por Mercado Pago' END,
                'FERIA:' || v_id || CASE k.pago WHEN 'EFECTIVO' THEN ':CEF:' ELSE ':CMP:' END || k.id) ->> 'declared_collection_id')::UUID;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'DECLARADO', v_ref, k.importe);
  END LOOP;

  -- the public Mercado Pago (declared, no money)
  v_decl := least(v_mp, v_real_tot);
  IF v_decl > 0 THEN
    v_ref := (declared_collection_new(v_cf, v_decl, v_s.session_date, v_label || ': Mercado Pago', 'FERIA:' || v_id || ':PMP') ->> 'declared_collection_id')::UUID;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'DECLARADO', v_ref, v_decl);
  ELSE
    v_decl := 0;
  END IF;

  -- the cash: ONE collection «Feria d/m: efectivo» = contado − cambio + gastos (the expenses leave the account below)
  IF v_caja > 0 THEN
    v_ref := (register_collection(v_cf, v_caja, 'CASH', 'FERIA:' || v_id || ':EF', v_s.session_date, p_cash_account_id,
                                  p_session, v_label || ': efectivo') ->> 'collection_id')::UUID;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, monto) VALUES (v_id, 'COBRO', v_ref, v_caja);
  ELSIF v_caja < 0 THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA:' || v_id || ':DIF', 'feria_cierre', v_id::TEXT, v_label || ': efectivo faltante', v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, p_cash_account_id, v_caja, v_s.session_date, v_uid);
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_op, monto) VALUES (v_id, 'AJUSTE', v_op, v_caja);
  END IF;

  -- CONSUMIDOR FINAL nets to zero: its sale − its Mercado Pago − the cash collection (+ the clients' cash and the rounding)
  v_cfa := v_decl + greatest(v_caja, 0) - CASE WHEN v_real_tot > 0 THEN v_real_tot ELSE 0 END;
  IF v_cfa <> 0 THEN
    INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
           reason, created_by)
    VALUES (v_cf, 'ADJUSTMENT', v_cfa, v_s.session_date, v_cf_name, 'feria_cierre', v_id::TEXT,
            v_label || ': efectivo de clientes y redondeo', v_uid)
    RETURNING id INTO v_led;
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_ledger, monto) VALUES (v_id, 'AJUSTE_CC', v_led, v_cfa);
  END IF;

  -- the expenses: casual purchases paid in cash from the cash account, each in its category
  FOR g IN SELECT * FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    v_r := register_casual_purchase(
      p_economic_date => v_s.session_date, p_amount_net => g.importe, p_amount_total => g.importe, p_expense_category_id => g.expense_category_id,
      p_concept => left(g.concepto, 255)::VARCHAR, p_nature => 'OPERATING', p_paid_from_account_id => p_cash_account_id, p_payment_method => 'CASH',
      p_idempotency_key => ('FERIA:' || v_id || ':G:' || g.id)::VARCHAR, p_reason => v_label);
    INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, ref_op, monto)
    VALUES (v_id, 'GASTO', (v_r->>'purchase_id')::UUID, (v_r->>'payment_operation_id')::BIGINT, g.importe);
  END LOOP;

  UPDATE feria_cierre SET public_pedido_id = v_public WHERE id = v_id;
  UPDATE sales_session SET estado = 'CLOSED', closed_at = now(), closed_by = v_uid, aggregated_pedido_id = v_public WHERE id = p_session;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('feria_cierre', v_id::TEXT, 'FERIA_CERRAR',
          jsonb_build_object('sales_session_id', p_session, 'esperado', v_esperado, 'total_real', v_real_tot, 'mp_feria', v_mp,
                             'diferencia', v_calc->'diferencia', 'ajuste', v_calc->'ajuste', 'caja_efectivo', v_caja,
                             'efectivo_contado', p_counted, 'cash_account_id', p_cash_account_id), v_uid);
  RETURN v_calc || jsonb_build_object('replayed', false, 'cierre_id', v_id);
END $$;

-- ── ADMIN: reopen a closed feria ([0154] + the CONSUMIDOR FINAL netting row) ─
CREATE OR REPLACE FUNCTION feria_reabrir(p_session UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_rsn   TEXT := nullif(btrim(p_reason), '');
  v_s     sales_session;
  v_c     feria_cierre;
  e       feria_cierre_efecto;
  v_o     pedidos;
  v_total NUMERIC;
  v_op    BIGINT;
  v_col   collections;
  v_led   client_ledger;
  v_now   TIMESTAMPTZ := now();
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF v_rsn IS NULL THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_s FROM sales_session WHERE id = p_session FOR UPDATE;
  IF NOT FOUND OR NOT v_s.feria_v2 THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  SELECT * INTO v_c FROM feria_cierre WHERE sales_session_id = p_session AND estado = 'VIGENTE' FOR UPDATE;
  IF v_s.estado <> 'CLOSED' OR NOT FOUND THEN
    RAISE EXCEPTION 'FERIA_ABIERTA: the feria is not closed';
  END IF;
  PERFORM assert_period_open(v_s.session_date);

  -- money first, then the expenses, the adjustment and the orders
  FOR e IN SELECT * FROM feria_cierre_efecto WHERE cierre_id = v_c.id
            ORDER BY CASE tipo WHEN 'COBRO' THEN 1 WHEN 'DECLARADO' THEN 2 WHEN 'GASTO' THEN 3 WHEN 'AJUSTE' THEN 4 WHEN 'AJUSTE_CC' THEN 5 ELSE 6 END, id LOOP
    CASE e.tipo
      WHEN 'COBRO' THEN
        -- a Feria collection is never annulled from Cobros (FERIA_COLLECTION): compensated here, as rectify_feria_closing does
        SELECT * INTO v_col FROM collections WHERE id = e.ref_uuid;
        SELECT * INTO v_led FROM client_ledger WHERE source_entity_type = 'collections' AND source_entity_id = v_col.id::TEXT AND movement_type = 'COLLECTION';
        INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
               reversal_of_id, reason, created_by)
        VALUES (v_col.cliente_id, 'REVERSAL', -v_led.signed_amount, v_s.session_date, v_led.ledger_client_name, 'feria_cierre', v_c.id::TEXT,
                v_led.id, 'Feria reabierta: ' || v_rsn, v_uid);
        INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
        VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA-RE:' || e.id, 'feria_cierre', v_c.id::TEXT, 'Feria reabierta: reversión de cobro', v_uid)
        RETURNING id INTO v_op;
        INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
        VALUES (v_op, v_col.financial_account_id, -v_col.amount, v_s.session_date, v_uid);
      WHEN 'DECLARADO' THEN
        PERFORM reverse_declared_collection(e.ref_uuid, 'Feria reabierta: ' || v_rsn, 'FERIA-RE:' || e.id);
      WHEN 'GASTO' THEN
        -- an expense the owner already annulled in Caja stays as it is
        IF NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(e.ref_uuid)) THEN
          PERFORM reverse_expense_payment(e.ref_uuid, e.ref_op, 'Feria reabierta: ' || v_rsn, ('FERIA-RE:' || e.id)::VARCHAR);
          PERFORM annul_expense(e.ref_uuid, 'Feria reabierta: ' || v_rsn, ('FERIA-RE-ANUL:' || e.id)::VARCHAR, v_s.session_date);
        END IF;
      WHEN 'AJUSTE' THEN
        INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
        VALUES ('ADJUSTMENT', v_s.session_date, 'FERIA-RE:' || e.id, 'feria_cierre', v_c.id::TEXT, 'Feria reabierta: ' || v_rsn, v_uid)
        RETURNING id INTO v_op;
        INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
        VALUES (v_op, v_c.cash_account_id, -e.monto, v_s.session_date, v_uid);
      WHEN 'AJUSTE_CC' THEN
        -- [0154] CONSUMIDOR FINAL's netting row of the closing
        INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
               reversal_of_id, reason, created_by)
        SELECT x.cliente_id, 'REVERSAL', -x.signed_amount, v_s.session_date, x.ledger_client_name, 'feria_cierre', v_c.id::TEXT, x.id,
               'Feria reabierta: ' || v_rsn, v_uid
          FROM client_ledger x WHERE x.id = e.ref_ledger;
      WHEN 'PEDIDO' THEN
        SELECT * INTO v_o FROM pedidos WHERE id = e.ref_uuid FOR UPDATE;
        IF v_o.estado = 'DELIVERED' THEN
          SELECT coalesce(sum(signed_amount), 0) INTO v_total FROM client_ledger WHERE source_entity_type = 'pedido' AND source_entity_id = v_o.id::TEXT;
          IF v_total <> 0 THEN
            INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id,
                   reason, created_by)
            VALUES (v_o.cliente_id, 'REVERSAL', -v_total, v_o.delivered_date, (SELECT nombre FROM clients WHERE id = v_o.cliente_id),
                    'pedido', v_o.id::TEXT, 'Feria reabierta: ' || v_rsn, v_uid);
          END IF;
          UPDATE pedidos SET estado = 'CANCELLED', cancelled_at = v_now, cancelled_date = (v_now AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE,
                 voided_by = v_uid, void_reason = 'Feria reabierta: ' || v_rsn, updated_at = v_now, updated_by = v_uid
           WHERE id = v_o.id;
        END IF;
    END CASE;
  END LOOP;

  UPDATE feria_cierre SET estado = 'ANULADO', anulado_at = v_now, anulado_by = v_uid, motivo_anulacion = v_rsn WHERE id = v_c.id;
  UPDATE sales_session SET estado = 'OPEN', closed_at = NULL, closed_by = NULL, aggregated_pedido_id = NULL WHERE id = p_session;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, reason, performed_by)
  VALUES ('feria_cierre', v_c.id::TEXT, 'FERIA_REABRIR', jsonb_build_object('esperado', v_c.esperado, 'diferencia', v_c.diferencia), v_rsn, v_uid);
  RETURN jsonb_build_object('sales_session_id', p_session, 'cierre_anulado', v_c.id);
END $$;

-- ── ADMIN or FERIA: annul a load row ([0154] + COBRO) ─
CREATE OR REPLACE FUNCTION feria_anular(p_tipo TEXT, p_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role    TEXT := feria_actor();
  v_uid     UUID := auth.uid();
  v_session UUID;
  v_by      UUID;
  v_done    TIMESTAMPTZ;
  v_s       sales_session;
BEGIN
  BEGIN
    CASE p_tipo
      WHEN 'MERMA' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_merma WHERE id = p_id::BIGINT;
      WHEN 'GASTO' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_gasto WHERE id = p_id::BIGINT;
      WHEN 'VENTA' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_venta WHERE id = p_id::UUID;
      WHEN 'COBRO' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_cobro WHERE id = p_id::BIGINT;
      WHEN 'PROMO' THEN SELECT sales_session_id, created_by, anulada_at INTO v_session, v_by, v_done FROM feria_promo WHERE id = p_id::UUID;
      WHEN 'PROMO_USO' THEN SELECT pm.sales_session_id, u.created_by, u.anulada_at INTO v_session, v_by, v_done
                              FROM feria_promo_uso u JOIN feria_promo pm ON pm.id = u.promo_id WHERE u.id = p_id::BIGINT;
      ELSE RAISE EXCEPTION 'INVALID_TYPE';
    END CASE;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END;
  IF v_session IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
  IF v_done IS NOT NULL THEN
    RETURN jsonb_build_object('replayed', true);
  END IF;
  IF v_role = 'FERIA' AND v_by IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'FORBIDDEN: only what you loaded';
  END IF;
  v_s := feria_abierta(v_session);
  CASE p_tipo
    WHEN 'MERMA' THEN UPDATE feria_merma SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
    WHEN 'GASTO' THEN UPDATE feria_gasto SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
    WHEN 'VENTA' THEN UPDATE feria_venta SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::UUID;
    WHEN 'COBRO' THEN UPDATE feria_cobro SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
    WHEN 'PROMO' THEN UPDATE feria_promo SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::UUID;
    WHEN 'PROMO_USO' THEN UPDATE feria_promo_uso SET anulada_at = now(), anulada_by = v_uid WHERE id = p_id::BIGINT;
  END CASE;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, performed_by)
  VALUES ('sales_session', v_session::TEXT, 'FERIA_ANULAR', jsonb_build_object('tipo', p_tipo, 'id', p_id), v_uid);
  RETURN jsonb_build_object('replayed', false);
END $$;

-- ── ADMIN or FERIA: everything loaded in a feria ([0154] + cobros) ─
CREATE OR REPLACE FUNCTION feria_detalle(p_session UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
  v_s    sales_session;
BEGIN
  SELECT * INTO v_s FROM sales_session WHERE id = p_session;
  IF NOT FOUND OR NOT v_s.feria_v2 OR (v_role = 'FERIA' AND v_s.estado <> 'OPEN') THEN
    RAISE EXCEPTION 'FERIA_NOT_FOUND';
  END IF;
  RETURN jsonb_build_object(
    'id', v_s.id, 'fecha', v_s.session_date, 'lugar', v_s.location, 'estado', v_s.estado, 'etiqueta', feria_etiqueta(v_s.session_date),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', i.cargado, 'precio', i.precio) ORDER BY p.nombre), '[]'::jsonb)
                FROM feria_item i JOIN products p ON p.id = i.producto_id WHERE i.sales_session_id = p_session),
    'promos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', pm.id, 'descripcion', pm.descripcion, 'precio', pm.precio, 'en_feria', pm.en_feria, 'anulada', pm.anulada_at IS NOT NULL,
                 'created_at', pm.created_at, 'created_by', pm.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = pm.created_by),
                 'items', (SELECT jsonb_agg(jsonb_build_object('producto_id', pi.producto_id, 'nombre', p.nombre, 'cantidad', pi.cantidad) ORDER BY p.nombre)
                             FROM feria_promo_item pi JOIN products p ON p.id = pi.producto_id WHERE pi.promo_id = pm.id),
                 'usos', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'veces', u.veces, 'anulada', u.anulada_at IS NOT NULL, 'created_at', u.created_at,
                                   'created_by', u.created_by,
                                   'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = u.created_by))
                                   ORDER BY u.created_at), '[]'::jsonb) FROM feria_promo_uso u WHERE u.promo_id = pm.id)) ORDER BY pm.created_at), '[]'::jsonb)
                 FROM feria_promo pm WHERE pm.sales_session_id = p_session),
    'mermas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'producto_id', m.producto_id, 'nombre', p.nombre, 'cantidad', m.cantidad, 'motivo', m.motivo,
                 'anulada', m.anulada_at IS NOT NULL, 'created_at', m.created_at, 'created_by', m.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = m.created_by)) ORDER BY m.created_at), '[]'::jsonb)
                 FROM feria_merma m JOIN products p ON p.id = m.producto_id WHERE m.sales_session_id = p_session),
    'gastos', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'expense_category_id', g.expense_category_id, 'categoria', ec.nombre, 'concepto', g.concepto,
                 'importe', g.importe, 'anulada', g.anulada_at IS NOT NULL, 'created_at', g.created_at, 'created_by', g.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = g.created_by)) ORDER BY g.created_at), '[]'::jsonb)
                 FROM feria_gasto g JOIN expense_category ec ON ec.id = g.expense_category_id WHERE g.sales_session_id = p_session),
    'ventas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'cliente_id', v.cliente_id, 'cliente', cl.nombre, 'pago', v.pago,
                 'anulada', v.anulada_at IS NOT NULL, 'created_at', v.created_at, 'created_by', v.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = v.created_by),
                 'total', (SELECT sum(round(l.cantidad * l.precio, 2)) FROM feria_venta_linea l WHERE l.venta_id = v.id),
                 'lineas', (SELECT jsonb_agg(jsonb_build_object('producto_id', l.producto_id, 'nombre', p.nombre, 'cantidad', l.cantidad, 'precio', l.precio,
                                     'precio_sugerido', l.precio_sugerido, 'precio_cambiado', l.precio_sugerido IS DISTINCT FROM l.precio) ORDER BY p.nombre)
                              FROM feria_venta_linea l JOIN products p ON p.id = l.producto_id WHERE l.venta_id = v.id)) ORDER BY v.created_at), '[]'::jsonb)
                 FROM feria_venta v JOIN clients cl ON cl.id = v.cliente_id WHERE v.sales_session_id = p_session),
    'cobros', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'cliente_id', k.cliente_id, 'cliente', cl.nombre, 'pago', k.pago,
                 'importe', k.importe, 'anulada', k.anulada_at IS NOT NULL, 'created_at', k.created_at, 'created_by', k.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = k.created_by)) ORDER BY k.created_at), '[]'::jsonb)
                 FROM feria_cobro k JOIN clients cl ON cl.id = k.cliente_id WHERE k.sales_session_id = p_session),
    'novedades', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'texto', n.texto, 'created_at', n.created_at,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = n.created_by)) ORDER BY n.created_at), '[]'::jsonb)
                 FROM feria_novedad n WHERE n.sales_session_id = p_session),
    'clientes', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nombre', c.nombre) ORDER BY c.nombre), '[]'::jsonb)
                   FROM clients c WHERE c.activo AND c.nombre <> 'CONSUMIDOR FINAL'),
    'categorias', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ec.id, 'nombre', ec.nombre) ORDER BY ec.nombre), '[]'::jsonb)
                     FROM expense_category ec WHERE ec.activo),
    'cierres', CASE WHEN v_role = 'ADMIN' THEN (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'idempotency_key' ORDER BY c.created_at), '[]'::jsonb)
                                                  FROM feria_cierre c WHERE c.sales_session_id = p_session) END,
    'yo', auth.uid());
END $$;

-- ── ADMIN or FERIA: the ferias ([0154] the sold total at the real money) ─
CREATE OR REPLACE FUNCTION feria_sesiones(p_desde DATE DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
BEGIN
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', s.id, 'fecha', s.session_date, 'lugar', s.location, 'estado', s.estado, 'etiqueta', feria_etiqueta(s.session_date),
             'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', i.cargado) ORDER BY p.nombre), '[]'::jsonb)
                         FROM feria_item i JOIN products p ON p.id = i.producto_id WHERE i.sales_session_id = s.id AND i.cargado > 0),
             'cierre', CASE WHEN v_role = 'ADMIN' THEN (SELECT jsonb_build_object('id', c.id, 'esperado', c.esperado, 'diferencia', c.diferencia,
                                                                                   'total_vendido', coalesce((c.resumen->>'total_real')::NUMERIC, c.esperado) + (c.resumen->>'importe_clientes')::NUMERIC,
                                                                                   'merma_alerta', (c.resumen->>'merma_alerta')::BOOLEAN)
                                                         FROM feria_cierre c WHERE c.sales_session_id = s.id AND c.estado = 'VIGENTE') END)
           ORDER BY s.session_date DESC, s.created_at DESC)
      FROM sales_session s
     WHERE s.feria_v2 AND (v_role = 'ADMIN' OR s.estado = 'OPEN')
       AND (p_desde IS NULL OR s.session_date >= p_desde OR s.estado = 'OPEN')), '[]'::jsonb);
END $$;

-- ── ADMIN: report by feria and product ([0154] the real lines; 0153 closings: their lines) ─
CREATE OR REPLACE FUNCTION feria_reporte(p_from DATE, p_to DATE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RAISE EXCEPTION 'INVALID_RANGE';
  END IF;
  RETURN (
    WITH c AS (SELECT * FROM feria_cierre WHERE estado = 'VIGENTE' AND fecha BETWEEN p_from AND p_to),
    pr AS (SELECT c.id AS cierre_id, (x->>'producto_id')::UUID AS producto_id, x->>'nombre' AS nombre, (x->>'cargado')::NUMERIC AS cargado,
                  (x->>'devuelto')::NUMERIC AS devuelto, (x->>'merma')::NUMERIC AS merma, (x->>'clientes')::NUMERIC AS clientes,
                  (x->>'importe_clientes')::NUMERIC AS importe_clientes, (x->>'publico')::NUMERIC AS publico,
                  coalesce((SELECT sum((l->>'subtotal')::NUMERIC) FROM jsonb_array_elements(coalesce(c.resumen->'lineas_reales', c.resumen->'lineas')) l WHERE l->>'producto_id' = x->>'producto_id'), 0) AS importe_publico
             FROM c CROSS JOIN LATERAL jsonb_array_elements(c.resumen->'productos') x),
    tot AS (SELECT producto_id, min(nombre) AS nombre, sum(cargado) AS cargado, sum(devuelto) AS devuelto, sum(merma) AS merma, sum(clientes) AS clientes,
                   sum(publico) AS publico, sum(importe_publico) AS importe_publico, sum(importe_clientes) AS importe_clientes
              FROM pr GROUP BY producto_id)
    SELECT jsonb_build_object(
      'ferias', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'cierre_id', c.id, 'sales_session_id', c.sales_session_id, 'fecha', c.fecha, 'etiqueta', feria_etiqueta(c.fecha),
                  'esperado', c.esperado, 'diferencia', c.diferencia, 'mp_feria', c.mp_feria, 'gastos', c.gastos,
                  'merma_alerta', (c.resumen->>'merma_alerta')::BOOLEAN,
                  'productos', (SELECT jsonb_agg(jsonb_build_object('producto_id', pr.producto_id, 'nombre', pr.nombre, 'cargado', pr.cargado, 'merma', pr.merma,
                                   'merma_pct', CASE WHEN pr.cargado > 0 THEN round(pr.merma * 100 / pr.cargado, 1) ELSE 0 END,
                                   'merma_alerta', pr.cargado > 0 AND pr.merma * 100 / pr.cargado > 3,
                                   'publico', pr.publico, 'clientes', pr.clientes, 'vendido', pr.publico + pr.clientes,
                                   'importe', pr.importe_publico + pr.importe_clientes,
                                   'precio_promedio', CASE WHEN pr.publico + pr.clientes > 0 THEN round((pr.importe_publico + pr.importe_clientes) / (pr.publico + pr.clientes), 2) END)
                                   ORDER BY pr.nombre) FROM pr WHERE pr.cierre_id = c.id)) ORDER BY c.fecha DESC) FROM c), '[]'::jsonb),
      'productos', coalesce((SELECT jsonb_agg(jsonb_build_object('producto_id', t.producto_id, 'nombre', t.nombre, 'cargado', t.cargado, 'merma', t.merma,
                  'merma_pct', CASE WHEN t.cargado > 0 THEN round(t.merma * 100 / t.cargado, 1) ELSE 0 END,
                  'merma_alerta', t.cargado > 0 AND t.merma * 100 / t.cargado > 3,
                  'publico', t.publico, 'clientes', t.clientes, 'vendido', t.publico + t.clientes, 'importe', t.importe_publico + t.importe_clientes,
                  'precio_promedio', CASE WHEN t.publico + t.clientes > 0 THEN round((t.importe_publico + t.importe_clientes) / (t.publico + t.clientes), 2) END)
                  ORDER BY t.nombre) FROM tot t), '[]'::jsonb),
      'diferencia_total', (SELECT coalesce(sum(diferencia), 0) FROM c),
      'ferias_cerradas', (SELECT count(*) FROM c))
  );
END $$;

-- ── P&L: pnl_line_item (0153 body; [0154] the V2 difference is the closing's ajuste) ─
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
         pu.economic_date, -pu.amount_total,
         'purchases', pu.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(pu.subcategory, ec.nombre)::TEXT
    FROM purchases pu
    JOIN expense_category ec ON ec.id = pu.expense_category_id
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

DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['feria_cargar_cobro(uuid,uuid,text,numeric,text)', 'feria_saldo_cliente(uuid,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $g$;
