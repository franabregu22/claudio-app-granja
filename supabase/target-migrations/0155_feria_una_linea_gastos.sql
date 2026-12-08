-- ============================================================================
-- TARGET V1 — 0155 FERIA: VENTA AL PÚBLICO EN UNA LÍNEA, GASTOS SIN CATEGORÍA, LA ENCARGADA SIN CANTIDADES (owner 2026-12-08)
--
--   1. feria_calc / feria_cerrar: the public pedido is ONE line «Venta feria d/m» at the real money (efectivo del público + MP de la
--      feria) on the system product «Venta Feria (resumen)» — no price per maple; the units per presentación stay in the summary.
--      ajuste = real − that line (0 unless the real money is negative).
--   2. feria_gasto.expense_category_id nullable: the encargada loads concept + amount (feria_cargar_gasto accepts no category);
--      the admin sets each category on the closing screen (feria_cambiar_categoria_gasto) and feria_cerrar refuses an expense
--      without one (FERIA_GASTO_SIN_CATEGORIA). feria_calc returns gastos_sin_categoria.
--   3. feria_detalle / feria_sesiones: the FERIA role gets no loaded quantities (cargado) and no expense categories;
--      the closings carry who closed / annulled them (cerrado_por / anulado_por).
--   4. feria_reporte: importe and precio promedio per presentación are the client sales only; each feria carries total_publico.
--   Nothing is written; no new function (same identities, privileges kept).
-- ============================================================================

ALTER TABLE feria_gasto ALTER COLUMN expense_category_id DROP NOT NULL;

-- ── ADMIN or FERIA: an expense paid with the feria's cash ([0155] category optional) ─
CREATE OR REPLACE FUNCTION feria_cargar_gasto(p_session UUID, p_category UUID, p_concepto TEXT, p_importe NUMERIC, p_client_key TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s  sales_session;
  v_id BIGINT;
  v_c  TEXT := nullif(btrim(p_concepto), '');
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_gasto WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  -- [0155] the category is optional: the encargada loads concept + amount; the admin categorizes it before closing
  IF p_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM expense_category WHERE id = p_category AND activo) THEN
    RAISE EXCEPTION 'CATEGORY_NOT_FOUND';
  END IF;
  IF v_c IS NULL OR length(v_c) > 200 THEN
    RAISE EXCEPTION 'CONCEPT_REQUIRED: up to 200 characters';
  END IF;
  PERFORM feria_assert_monto(p_importe, false);
  INSERT INTO feria_gasto (sales_session_id, expense_category_id, concepto, importe, client_key, created_by)
  VALUES (p_session, p_category, v_c, p_importe, p_client_key, auth.uid()) RETURNING id INTO v_id;
  RETURN jsonb_build_object('replayed', false, 'id', v_id);
END $$;

-- ── the closing calculation ([0155] the public sale in one line) ─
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
  v_sys      UUID;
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

  -- [0155] the public sale is ONE line «Venta feria d/m» at the real money (the system product «Venta Feria (resumen)»): no price per
  -- maple; the units per presentación stay in productos
  IF v_real > 0 THEN
    SELECT id INTO v_sys FROM products WHERE is_system AND nombre = 'Venta Feria (resumen)';
    IF v_sys IS NULL THEN
      RAISE EXCEPTION 'FERIA_REFERENCE_DATA_MISSING';
    END IF;
    v_reales := jsonb_build_array(jsonb_build_object('producto_id', v_sys, 'nombre', 'Venta feria ' || to_char(v_s.session_date, 'FMDD/FMMM'),
                                                     'cantidad', 1, 'precio', v_real, 'subtotal', v_real, 'promo', NULL, 'precio_minorista', v_esperado));
    v_total := v_real;
  END IF;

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
    'merma_alerta', v_alerta,
    'gastos_sin_categoria', (SELECT count(*) FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL AND expense_category_id IS NULL));
END $$;

-- ── ADMIN: close the feria ([0155] categories required; one public line) ─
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
  v_sincat   TEXT;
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

  -- [0155] every expense needs its category (the admin sets it on the closing screen)
  SELECT string_agg(concepto, ', ' ORDER BY created_at, id) INTO v_sincat
    FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL AND expense_category_id IS NULL;
  IF v_sincat IS NOT NULL THEN
    RAISE EXCEPTION 'FERIA_GASTO_SIN_CATEGORIA: %', v_sincat;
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

  -- the public sale, at the real money ([0155] one line «Venta feria d/m»)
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

-- ── ADMIN or FERIA: everything loaded in a feria ([0155] FERIA: no quantities, no categories; who closed) ─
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
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', CASE WHEN v_role = 'ADMIN' THEN i.cargado END, 'precio', i.precio) ORDER BY p.nombre), '[]'::jsonb)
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
    'gastos', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'expense_category_id', CASE WHEN v_role = 'ADMIN' THEN g.expense_category_id END, 'categoria', CASE WHEN v_role = 'ADMIN' THEN ec.nombre END, 'concepto', g.concepto,
                 'importe', g.importe, 'anulada', g.anulada_at IS NOT NULL, 'created_at', g.created_at, 'created_by', g.created_by,
                 'por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = g.created_by)) ORDER BY g.created_at), '[]'::jsonb)
                 FROM feria_gasto g LEFT JOIN expense_category ec ON ec.id = g.expense_category_id WHERE g.sales_session_id = p_session),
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
    'categorias', CASE WHEN v_role = 'ADMIN' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ec.id, 'nombre', ec.nombre) ORDER BY ec.nombre), '[]'::jsonb)
                     FROM expense_category ec WHERE ec.activo) ELSE '[]'::jsonb END,
    'cierres', CASE WHEN v_role = 'ADMIN' THEN (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'idempotency_key' || jsonb_build_object('cerrado_por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = c.created_by), 'anulado_por', (SELECT coalesce(nullif(btrim(concat_ws(' ', pf.nombre, pf.apellido)), ''), pf.email) FROM perfiles pf WHERE pf.id = c.anulado_by)) ORDER BY c.created_at), '[]'::jsonb)
                                                  FROM feria_cierre c WHERE c.sales_session_id = p_session) END,
    'yo', auth.uid());
END $$;

-- ── ADMIN or FERIA: the ferias ([0155] FERIA: no quantities) ─
CREATE OR REPLACE FUNCTION feria_sesiones(p_desde DATE DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role TEXT := feria_actor();
BEGIN
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', s.id, 'fecha', s.session_date, 'lugar', s.location, 'estado', s.estado, 'etiqueta', feria_etiqueta(s.session_date),
             'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', i.producto_id, 'nombre', p.nombre, 'cargado', CASE WHEN v_role = 'ADMIN' THEN i.cargado END) ORDER BY p.nombre), '[]'::jsonb)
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

-- ── ADMIN: report by feria and product ([0155] importe / promedio of the client sales; total_publico per feria) ─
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
                  'total_publico', coalesce((c.resumen->>'total_real')::NUMERIC, c.esperado), 'importe_clientes', (c.resumen->>'importe_clientes')::NUMERIC,
                  'merma_alerta', (c.resumen->>'merma_alerta')::BOOLEAN,
                  'productos', (SELECT jsonb_agg(jsonb_build_object('producto_id', pr.producto_id, 'nombre', pr.nombre, 'cargado', pr.cargado, 'merma', pr.merma,
                                   'merma_pct', CASE WHEN pr.cargado > 0 THEN round(pr.merma * 100 / pr.cargado, 1) ELSE 0 END,
                                   'merma_alerta', pr.cargado > 0 AND pr.merma * 100 / pr.cargado > 3,
                                   'publico', pr.publico, 'clientes', pr.clientes, 'vendido', pr.publico + pr.clientes,
                                   'importe', pr.importe_clientes,
                                   'precio_promedio', CASE WHEN pr.clientes > 0 THEN round(pr.importe_clientes / pr.clientes, 2) END)
                                   ORDER BY pr.nombre) FROM pr WHERE pr.cierre_id = c.id)) ORDER BY c.fecha DESC) FROM c), '[]'::jsonb),
      'productos', coalesce((SELECT jsonb_agg(jsonb_build_object('producto_id', t.producto_id, 'nombre', t.nombre, 'cargado', t.cargado, 'merma', t.merma,
                  'merma_pct', CASE WHEN t.cargado > 0 THEN round(t.merma * 100 / t.cargado, 1) ELSE 0 END,
                  'merma_alerta', t.cargado > 0 AND t.merma * 100 / t.cargado > 3,
                  'publico', t.publico, 'clientes', t.clientes, 'vendido', t.publico + t.clientes, 'importe', t.importe_clientes,
                  'precio_promedio', CASE WHEN t.clientes > 0 THEN round(t.importe_clientes / t.clientes, 2) END)
                  ORDER BY t.nombre) FROM tot t), '[]'::jsonb),
      'diferencia_total', (SELECT coalesce(sum(diferencia), 0) FROM c),
      'ferias_cerradas', (SELECT count(*) FROM c))
  );
END $$;
