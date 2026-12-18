-- ============================================================================
-- TARGET V1 — 0169 FERIA: VENTA A OTRO PRECIO SIN CLIENTE (owner 2026-12-18)
--
--   feria_cargar_venta accepts a sale WITHOUT a registered client (p_cliente NULL): a box sold at another price (e.g. wholesale) to
--   someone who is not a regular client. It is stored on CONSUMIDOR FINAL and only paid on the spot (EFECTIVO / MP): there is nobody
--   to owe a current account. The suggested price is the wholesale one (no client history). An explicit CONSUMIDOR FINAL id keeps
--   being refused (CLIENT_NOT_FOUND_OR_INACTIVE), as before.
--   Nothing else changes: feria_calc already takes every sale out of the public units and its cash out of the counted cash, and
--   feria_cerrar already books it as the client's delivered pedido + declared collection (CONSUMIDOR FINAL nets to zero).
--   Nothing is written; no new function (same identity, privileges kept).
-- ============================================================================

-- ── ADMIN or FERIA: a sale to a registered client, or ([0169]) without client, paid on the spot ─
CREATE OR REPLACE FUNCTION feria_cargar_venta(p_session UUID, p_cliente UUID, p_pago TEXT, p_lineas JSONB, p_client_key TEXT DEFAULT NULL)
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
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) = 0 THEN
    RAISE EXCEPTION 'INVALID_LINES';
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO feria_venta (id, sales_session_id, cliente_id, pago, client_key, created_by)
  VALUES (v_id, p_session, v_cliente, p_pago, p_client_key, auth.uid());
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
