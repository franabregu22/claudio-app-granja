-- ============================================================================
-- TARGET V1 — 0170 FERIA: DESCUENTO POR PAGO EN EFECTIVO EN EL CONTROL DEL CIERRE (owner 2026-12-18)
--
--   Paying cash at the feria some presentaciones cost less (N1, N2, XL: $500 less; Docena, N3 and the promos: no discount). Nobody
--   counts which maples were paid in cash, so the control estimates it:
--     % efectivo = (teórico at list − MP de la feria) / teórico at list   (between 0 and 1; MP buyers pay the list price)
--     descuento por efectivo = Σ public units outside promos × their discount × % efectivo
--     teórico (esperado) = teórico at list − descuento por efectivo; diferencia = real − esperado (informative, as before).
--   feria_descuento_efectivo: the discount in pesos per product (no row = 0), read by ADMIN, written only through
--   feria_guardar_descuento_efectivo (ADMIN, idempotent; 0 removes it; never above the minorista price). Seeded with the owner's
--   values: N1 - Grande, N2 - Mediano and XL - Extra grande at 500.
--   feria_calc re-created (same identity, INVOKER, STABLE): it reads the current discounts, so the open feria takes them too; a closed
--   feria keeps its stored esperado / diferencia / resumen. The money recorded at the closing (the public line at the real money,
--   the cash collection, the adjustments) does not change: feria_cerrar is not touched.
--
--   Also in 0170 (owner 2026-12-19): the feria is ONE screen — the closing is not a separate window any more:
--   · feria_cierre_borrador: the closing draft of an open feria (cambio, efectivo contado, maples que volvieron), loaded by the ADMIN
--     at any moment (the cambio before the feria starts) from any device; read by ADMIN only, written only through
--     feria_guardar_borrador_cierre (ADMIN, open feria). It is a draft: feria_cierre_preview / feria_cerrar keep taking the values as
--     parameters, unchanged.
--   · feria_venta.nota: a note on a sale a otro precio o a cuenta; feria_cargar_venta re-created with p_nota (DEFAULT NULL; the old
--     5-argument identity is dropped, so a call without the note keeps working) and feria_detalle re-created (same identity) to show it.
-- ============================================================================

CREATE TABLE feria_descuento_efectivo (
  producto_id UUID          PRIMARY KEY REFERENCES products(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  monto       NUMERIC(15,2) NOT NULL CHECK (monto > 0),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_by  UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE feria_descuento_efectivo ENABLE ROW LEVEL SECURITY;
ALTER TABLE feria_descuento_efectivo OWNER TO postgres;
REVOKE ALL ON TABLE feria_descuento_efectivo FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE feria_descuento_efectivo TO authenticated;
CREATE POLICY feria_descuento_efectivo_admin_select ON feria_descuento_efectivo FOR SELECT TO authenticated USING (current_app_role() = 'ADMIN');

-- the owner's values (2026-12-18); a product not found is simply not seeded (editable from Ferias)
INSERT INTO feria_descuento_efectivo (producto_id, monto)
SELECT p.id, 500 FROM products p
 WHERE p.nombre IN ('N1 - Grande', 'N2 - Mediano', 'XL - Extra grande') AND p.activo AND NOT p.is_system;

-- ── ADMIN: set the cash discount of a product (0 = no discount) ─
CREATE FUNCTION feria_guardar_descuento_efectivo(p_producto UUID, p_monto NUMERIC)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_prev  NUMERIC;
  v_price NUMERIC;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_producto AND activo AND NOT is_system AND product_type::TEXT <> 'INPUT') THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
  END IF;
  IF p_monto IS NULL OR p_monto < 0 OR p_monto <> round(p_monto, 2) THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
  SELECT h.precio INTO v_price FROM price_history h
   WHERE h.producto_id = p_producto AND h.price_list_type = 'MINORISTA' AND h.effective_to IS NULL
   ORDER BY h.effective_from DESC LIMIT 1;
  IF v_price IS NOT NULL AND p_monto >= v_price THEN
    RAISE EXCEPTION 'FERIA_DESCUENTO_EXCEDE_PRECIO';
  END IF;
  SELECT monto INTO v_prev FROM feria_descuento_efectivo WHERE producto_id = p_producto FOR UPDATE;
  IF coalesce(v_prev, 0) = p_monto THEN
    RETURN jsonb_build_object('replayed', true, 'monto', p_monto);
  END IF;
  IF p_monto = 0 THEN
    DELETE FROM feria_descuento_efectivo WHERE producto_id = p_producto;
  ELSE
    INSERT INTO feria_descuento_efectivo (producto_id, monto, updated_by) VALUES (p_producto, p_monto, auth.uid())
    ON CONFLICT (producto_id) DO UPDATE SET monto = EXCLUDED.monto, updated_at = now(), updated_by = auth.uid();
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, performed_by)
  VALUES ('feria_descuento_efectivo', p_producto::TEXT, 'FERIA_DESCUENTO_EFECTIVO',
          jsonb_build_object('monto', coalesce(v_prev, 0)), jsonb_build_object('monto', p_monto), auth.uid());
  RETURN jsonb_build_object('replayed', false, 'monto', p_monto);
END $$;
ALTER FUNCTION feria_guardar_descuento_efectivo(uuid, numeric) OWNER TO postgres;
REVOKE ALL ON FUNCTION feria_guardar_descuento_efectivo(uuid, numeric) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION feria_guardar_descuento_efectivo(uuid, numeric) TO authenticated;

-- ── the control (preview and closing): [0170] the teórico minus the estimated cash discount ─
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
  v_desc_base NUMERIC := 0;  -- [0170] Σ public units outside promos × their cash discount
  v_lista_esp NUMERIC;       -- [0170] the teórico at list price (promos included), before the cash discount
  v_pct_ef   NUMERIC := 0;   -- [0170] share of the public sale paid in cash
  v_desc     NUMERIC := 0;   -- [0170] estimated cash discount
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
    SELECT i.producto_id, p.nombre::TEXT AS nombre, i.cargado, i.precio, coalesce(de.monto, 0) AS descuento,
           coalesce((p_devueltos->>i.producto_id::TEXT)::NUMERIC, 0) AS devuelto,
           coalesce(me.q, 0) AS merma, coalesce(cl.q, 0) AS clientes, coalesce(cl.imp, 0) AS importe_clientes, coalesce(pr.q, 0) AS promo
      FROM feria_item i JOIN products p ON p.id = i.producto_id
      LEFT JOIN me ON me.producto_id = i.producto_id LEFT JOIN cl ON cl.producto_id = i.producto_id LEFT JOIN pr ON pr.producto_id = i.producto_id
      LEFT JOIN feria_descuento_efectivo de ON de.producto_id = i.producto_id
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
    v_desc_base := v_desc_base + v_normal * least(r.descuento, r.precio);
    v_pct := CASE WHEN r.cargado > 0 THEN round(r.merma * 100 / r.cargado, 1) ELSE 0 END;
    v_alerta := v_alerta OR v_pct > 3;
    v_prods := v_prods || jsonb_build_object('producto_id', r.producto_id, 'nombre', r.nombre, 'cargado', r.cargado, 'devuelto', r.devuelto,
                                             'merma', r.merma, 'merma_pct', v_pct, 'merma_alerta', v_pct > 3, 'clientes', r.clientes,
                                             'importe_clientes', r.importe_clientes, 'publico', v_pub, 'en_promo', r.promo, 'precio', r.precio,
                                             'descuento_efectivo', least(r.descuento, r.precio));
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

  -- [0170] cash discount: what did not come in by Mercado Pago was paid in cash; assuming the same mix of presentaciones for both,
  -- that share of the public units outside promos carries each one's discount. The teórico (esperado) is the list one minus it.
  v_lista_esp := v_esperado;
  IF v_lista_esp > 0 THEN
    v_pct_ef := greatest(0, least(1, (v_lista_esp - v_mp) / v_lista_esp));
  END IF;
  v_desc := round(v_desc_base * v_pct_ef, 2);
  v_esperado := v_lista_esp - v_desc;
  v_real := v_pub_cash + v_mp;

  -- [0155] the public sale is ONE line «Venta feria d/m» at the real money (the system product «Venta Feria (resumen)»): no price per
  -- maple; the units per presentación stay in productos
  IF v_real > 0 THEN
    SELECT id INTO v_sys FROM products WHERE is_system AND nombre = 'Venta Feria (resumen)';
    IF v_sys IS NULL THEN
      RAISE EXCEPTION 'FERIA_REFERENCE_DATA_MISSING';
    END IF;
    v_reales := jsonb_build_array(jsonb_build_object('producto_id', v_sys, 'nombre', 'Venta feria ' || to_char(v_s.session_date, 'FMDD/FMMM'),
                                                     'cantidad', 1, 'precio', v_real, 'subtotal', v_real, 'promo', NULL, 'precio_minorista', v_lista_esp));
    v_total := v_real;
  END IF;

  RETURN jsonb_build_object(
    'sales_session_id', p_session, 'fecha', v_s.session_date, 'etiqueta', feria_etiqueta(v_s.session_date),
    'productos', v_prods, 'lineas', v_lineas, 'lineas_reales', v_reales,
    'esperado', v_esperado, 'a_precio_de_lista', v_lista, 'descuento_promos', v_lista - v_lista_esp,
    'esperado_lista', v_lista_esp, 'pct_efectivo', round(v_pct_ef * 100, 1), 'descuento_efectivo', v_desc,
    'descuento_efectivo_maximo', round(v_desc_base, 2),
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

-- ════════════════════════════════════════════════════════════════════════════
-- [0170] owner 2026-12-19: one feria screen — the closing draft in the database, and a note on the sales a otro precio o a cuenta
-- ════════════════════════════════════════════════════════════════════════════

-- ── the closing draft of an open feria (ADMIN): cambio, efectivo contado, maples que volvieron ─
CREATE TABLE feria_cierre_borrador (
  sales_session_id UUID          PRIMARY KEY REFERENCES sales_session(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  cambio           NUMERIC(15,2) CHECK (cambio IS NULL OR cambio >= 0),
  contado          NUMERIC(15,2) CHECK (contado IS NULL OR contado >= 0),
  devueltos        JSONB         NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(devueltos) = 'object'),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_by       UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE feria_cierre_borrador ENABLE ROW LEVEL SECURITY;
ALTER TABLE feria_cierre_borrador OWNER TO postgres;
REVOKE ALL ON TABLE feria_cierre_borrador FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE feria_cierre_borrador TO authenticated;
CREATE POLICY feria_cierre_borrador_admin_select ON feria_cierre_borrador FOR SELECT TO authenticated USING (current_app_role() = 'ADMIN');

-- ── ADMIN: save the closing draft of an open feria (NULL = not loaded yet); devueltos = {producto_id: maples} of its load ─
CREATE FUNCTION feria_guardar_borrador_cierre(p_session UUID, p_cambio NUMERIC, p_contado NUMERIC, p_devueltos JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s    sales_session;
  v_dev  JSONB := coalesce(p_devueltos, '{}'::jsonb);
  v_k    TEXT;
  v_v    JSONB;
  v_q    NUMERIC;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  v_s := feria_abierta(p_session);
  IF p_cambio IS NOT NULL THEN PERFORM feria_assert_monto(p_cambio, true); END IF;
  IF p_contado IS NOT NULL THEN PERFORM feria_assert_monto(p_contado, true); END IF;
  IF jsonb_typeof(v_dev) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_LINES';
  END IF;
  FOR v_k, v_v IN SELECT * FROM jsonb_each(v_dev) LOOP
    BEGIN
      v_q := (v_v #>> '{}')::NUMERIC;
      PERFORM feria_assert_producto(p_session, v_k::UUID);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'INVALID_LINES';
    END;
    IF v_q IS NULL OR v_q < 0 OR v_q <> trunc(v_q) OR v_q > 1000000 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
  END LOOP;
  INSERT INTO feria_cierre_borrador (sales_session_id, cambio, contado, devueltos, updated_by)
  VALUES (p_session, p_cambio, p_contado, v_dev, auth.uid())
  ON CONFLICT (sales_session_id) DO UPDATE SET cambio = EXCLUDED.cambio, contado = EXCLUDED.contado, devueltos = EXCLUDED.devueltos,
                                                updated_at = now(), updated_by = auth.uid();
  RETURN jsonb_build_object('sales_session_id', p_session, 'cambio', p_cambio, 'contado', p_contado, 'devueltos', v_dev);
END $$;
ALTER FUNCTION feria_guardar_borrador_cierre(uuid, numeric, numeric, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION feria_guardar_borrador_cierre(uuid, numeric, numeric, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION feria_guardar_borrador_cierre(uuid, numeric, numeric, jsonb) TO authenticated;

-- ── a note on a sale a otro precio o a cuenta ─
ALTER TABLE feria_venta ADD COLUMN nota TEXT CHECK (nota IS NULL OR (btrim(nota) <> '' AND length(nota) <= 300));

-- ── ADMIN or FERIA: a sale to a registered client, or ([0169]) without client, paid on the spot; [0170] with an optional note ─
DROP FUNCTION feria_cargar_venta(uuid, uuid, text, jsonb, text);
CREATE FUNCTION feria_cargar_venta(p_session UUID, p_cliente UUID, p_pago TEXT, p_lineas JSONB, p_client_key TEXT DEFAULT NULL, p_nota TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_s       sales_session;
  v_id      UUID;
  x         JSONB;
  v_prod    UUID;
  v_q       NUMERIC;
  v_p       NUMERIC;
  v_total   NUMERIC := 0;
  v_cliente UUID := p_cliente;
  v_nota    TEXT := nullif(btrim(p_nota), '');
BEGIN
  PERFORM feria_actor();
  PERFORM feria_assert_key(p_client_key);
  SELECT id INTO v_id FROM feria_venta WHERE client_key = p_client_key;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'id', v_id); END IF;
  v_s := feria_abierta(p_session);
  IF p_pago IS NULL OR p_pago NOT IN ('EFECTIVO', 'MP', 'CUENTA_CORRIENTE') THEN
    RAISE EXCEPTION 'INVALID_PAYMENT';
  END IF;
  IF p_cliente IS NULL THEN
    -- [0169] without client: on CONSUMIDOR FINAL, paid on the spot only
    IF p_pago = 'CUENTA_CORRIENTE' THEN
      RAISE EXCEPTION 'FERIA_SIN_CLIENTE_CUENTA_CORRIENTE: a sale without client is paid on the spot';
    END IF;
    SELECT id INTO v_cliente FROM clients WHERE nombre = 'CONSUMIDOR FINAL' AND activo;
    IF v_cliente IS NULL THEN
      RAISE EXCEPTION 'CONSUMIDOR_FINAL_MISSING';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_cliente AND activo AND nombre <> 'CONSUMIDOR FINAL') THEN
    RAISE EXCEPTION 'CLIENT_NOT_FOUND_OR_INACTIVE';
  END IF;
  IF length(v_nota) > 300 THEN
    RAISE EXCEPTION 'FERIA_NOTA_LARGA: at most 300 characters';
  END IF;
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) = 0 THEN
    RAISE EXCEPTION 'INVALID_LINES';
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO feria_venta (id, sales_session_id, cliente_id, pago, client_key, created_by, nota)
  VALUES (v_id, p_session, v_cliente, p_pago, p_client_key, auth.uid(), v_nota);
  FOR x IN SELECT * FROM jsonb_array_elements(p_lineas) LOOP
    BEGIN
      v_prod := (x->>'producto_id')::UUID;
      v_q := (x->>'cantidad')::NUMERIC;
      v_p := (x->>'precio')::NUMERIC;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_LINES';
    END;
    PERFORM feria_assert_producto(p_session, v_prod);
    PERFORM feria_assert_cantidad(v_q, false);
    PERFORM feria_assert_monto(v_p, true);
    IF EXISTS (SELECT 1 FROM feria_venta_linea WHERE venta_id = v_id AND producto_id = v_prod) THEN
      RAISE EXCEPTION 'INVALID_LINES: one line per product';
    END IF;
    -- [0169] without client the suggestion is the wholesale price (no client history)
    INSERT INTO feria_venta_linea (venta_id, producto_id, cantidad, precio, precio_sugerido)
    VALUES (v_id, v_prod, v_q, v_p, feria_precio_cliente(p_session, p_cliente, v_prod));
    v_total := v_total + round(v_q * v_p, 2);
  END LOOP;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: the sale has no amount';
  END IF;
  RETURN jsonb_build_object('replayed', false, 'id', v_id, 'total', v_total);
END $$;
ALTER FUNCTION feria_cargar_venta(uuid, uuid, text, jsonb, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION feria_cargar_venta(uuid, uuid, text, jsonb, text, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION feria_cargar_venta(uuid, uuid, text, jsonb, text, text) TO authenticated;

-- ── ADMIN or FERIA: everything loaded in a feria (0155 body; [0170] the note of each sale) ─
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
    'ventas', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'cliente_id', v.cliente_id, 'cliente', cl.nombre, 'pago', v.pago, 'nota', v.nota,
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
