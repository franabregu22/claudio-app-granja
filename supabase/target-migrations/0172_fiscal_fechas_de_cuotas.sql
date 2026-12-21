-- ============================================================================
-- TARGET V1 — 0172 FISCAL: CORREGIR LAS FECHAS DE LAS CUOTAS DE UN IMPUESTO (owner 2026-12-21)
--
--   · The cuotas of a tax obligation (fiscal_obligation_installment) had no way to be corrected once loaded. fiscal_set_installment_dates
--     (ADMIN, audited, with a reason) changes the due date of cuotas WITHOUT payments; amounts, payments and the obligation stay as they
--     are. A cuota with a payment registered for it keeps its date; an obligation with a payment not tied to a cuota (it covers the oldest
--     ones) is refused as a whole. Nothing else is written.
--   · + FERIA (owner 2026-12-21, second part below): a socio's withdrawal among the feria's expenses.
-- ============================================================================

CREATE FUNCTION fiscal_set_installment_dates(p_obligation UUID, p_dates JSONB, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ob  fiscal_obligation;
  v_x   JSONB;
  v_n   INT;
  v_d   DATE;
  v_bef JSONB;
  v_aft JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_ob FROM fiscal_obligation WHERE id = p_obligation FOR UPDATE;
  IF NOT FOUND OR v_ob.status::TEXT = 'CANCELLED' THEN
    RAISE EXCEPTION 'OBLIGATION_NOT_FOUND';
  END IF;
  IF p_dates IS NULL OR jsonb_typeof(p_dates) <> 'array' OR jsonb_array_length(p_dates) = 0 THEN
    RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES';
  END IF;
  IF EXISTS (SELECT 1 FROM fiscal_payment WHERE fiscal_obligation_id = p_obligation AND installment_id IS NULL) THEN
    RAISE EXCEPTION 'INSTALLMENT_DATES_LOCKED: the obligation has a payment not tied to a cuota';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('n', installment_number, 'due_date', due_date) ORDER BY installment_number) INTO v_bef
    FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation;
  FOR v_x IN SELECT * FROM jsonb_array_elements(p_dates) LOOP
    IF jsonb_typeof(v_x) <> 'object' OR jsonb_typeof(v_x -> 'installment_number') <> 'number' OR jsonb_typeof(v_x -> 'due_date') <> 'string'
       OR (v_x ->> 'due_date') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES';
    END IF;
    v_n := (v_x ->> 'installment_number')::INT;
    v_d := (v_x ->> 'due_date')::DATE;
    IF NOT EXISTS (SELECT 1 FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation AND installment_number = v_n) THEN
      RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: %', v_n;
    END IF;
    IF EXISTS (SELECT 1 FROM fiscal_payment fp JOIN fiscal_obligation_installment i ON i.id = fp.installment_id
                WHERE i.fiscal_obligation_id = p_obligation AND i.installment_number = v_n) THEN
      RAISE EXCEPTION 'INSTALLMENT_PAID: %', v_n;
    END IF;
    UPDATE fiscal_obligation_installment SET due_date = v_d WHERE fiscal_obligation_id = p_obligation AND installment_number = v_n;
  END LOOP;
  IF (SELECT count(DISTINCT (e ->> 'installment_number')) FROM jsonb_array_elements(p_dates) e) <> jsonb_array_length(p_dates) THEN
    RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES: a cuota appears twice';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('n', installment_number, 'due_date', due_date) ORDER BY installment_number) INTO v_aft
    FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation;
  IF v_aft = v_bef THEN
    RETURN jsonb_build_object('changed', false);
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('fiscal_obligation', p_obligation::TEXT, 'INSTALLMENT_DATES', jsonb_build_object('cuotas', v_bef), jsonb_build_object('cuotas', v_aft),
          btrim(p_reason), auth.uid());
  RETURN jsonb_build_object('changed', true);
END $$;
ALTER FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) TO authenticated;

-- ============================================================================
-- 0172 FERIA: UN RETIRO DE SOCIO ENTRE LOS GASTOS DE LA FERIA (owner 2026-12-21)
--
--   · A client paid the feria into a socio's own account: the owner counts it as cash of the feria and loads a row «Retiro de socios →
--     (socio)» among the feria's expenses, so the cash closes. Until now the closing turned every row into a casual purchase and the
--     category guard refused a withdrawal (CATEGORY_NOT_SELECTABLE).
--   · feria_cerrar: a row whose category is a socio (group kind OWNER_WITHDRAWAL) is registered as that socio's RETIRO from the closing's
--     cash account (register_management_event, as Caja does) — effect tipo RETIRO (ref_uuid = management_event, ref_op = its operation).
--     Every other row stays a casual purchase (IVA / Ganancias are still refused by the guard). The closing's numbers do not change.
--   · feria_reabrir: a RETIRO effect is compensated (the part Caja did not compensate already), like the expenses are reversed.
--   · feria_cierre_efecto: tipo RETIRO accepted; RETIRO requires ref_uuid, ref_op and monto.
-- ============================================================================

ALTER TABLE feria_cierre_efecto DROP CONSTRAINT feria_cierre_efecto_tipo_check;
ALTER TABLE feria_cierre_efecto ADD CONSTRAINT feria_cierre_efecto_tipo_check
  CHECK (tipo IN ('PEDIDO', 'COBRO', 'DECLARADO', 'GASTO', 'AJUSTE', 'AJUSTE_CC', 'RETIRO'));
ALTER TABLE feria_cierre_efecto DROP CONSTRAINT chk_feria_cierre_efecto_ref;
ALTER TABLE feria_cierre_efecto ADD CONSTRAINT chk_feria_cierre_efecto_ref
  CHECK (CASE tipo WHEN 'AJUSTE' THEN ref_op IS NOT NULL AND monto IS NOT NULL
                   WHEN 'GASTO' THEN ref_uuid IS NOT NULL AND ref_op IS NOT NULL
                   WHEN 'RETIRO' THEN ref_uuid IS NOT NULL AND ref_op IS NOT NULL AND monto IS NOT NULL
                   WHEN 'AJUSTE_CC' THEN ref_ledger IS NOT NULL AND monto IS NOT NULL
                   ELSE ref_uuid IS NOT NULL END);

-- ── ADMIN: close the feria ([0172] a socio's row → his withdrawal) ─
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
  v_retiro   BOOLEAN;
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

  -- the expenses: casual purchases paid in cash from the cash account, each in its category; [0172] a row whose category is a socio of
  -- «Retiro de socios» is that socio's withdrawal from the cash account (as Caja's Retiro de socios: not an expense, not in the P&L)
  FOR g IN SELECT * FROM feria_gasto WHERE sales_session_id = p_session AND anulada_at IS NULL ORDER BY created_at, id LOOP
    SELECT gr.kind::TEXT = 'OWNER_WITHDRAWAL' INTO v_retiro
      FROM expense_category c JOIN expense_category_group gr ON gr.id = c.group_id WHERE c.id = g.expense_category_id;
    IF coalesce(v_retiro, false) THEN
      v_r := register_management_event(
        p_event_type => 'RETIRO', p_effective_date => v_s.session_date, p_amount => g.importe,
        p_idempotency_key => ('FERIA:' || v_id || ':R:' || g.id)::VARCHAR, p_reason => v_label || ': ' || g.concepto,
        p_financial_account_id => p_cash_account_id, p_socio_category_id => g.expense_category_id);
      INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, ref_op, monto)
      VALUES (v_id, 'RETIRO', (v_r->>'management_event_id')::UUID, (v_r->>'financial_operation_id')::BIGINT, g.importe);
    ELSE
      v_r := register_casual_purchase(
        p_economic_date => v_s.session_date, p_amount_net => g.importe, p_amount_total => g.importe, p_expense_category_id => g.expense_category_id,
        p_concept => left(g.concepto, 255)::VARCHAR, p_nature => 'OPERATING', p_paid_from_account_id => p_cash_account_id, p_payment_method => 'CASH',
        p_idempotency_key => ('FERIA:' || v_id || ':G:' || g.id)::VARCHAR, p_reason => v_label);
      INSERT INTO feria_cierre_efecto (cierre_id, tipo, ref_uuid, ref_op, monto)
      VALUES (v_id, 'GASTO', (v_r->>'purchase_id')::UUID, (v_r->>'payment_operation_id')::BIGINT, g.importe);
    END IF;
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

-- ── ADMIN: reopen a closed feria ([0172] + RETIRO) ─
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
  v_out   NUMERIC;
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
            ORDER BY CASE tipo WHEN 'COBRO' THEN 1 WHEN 'DECLARADO' THEN 2 WHEN 'GASTO' THEN 3 WHEN 'RETIRO' THEN 3 WHEN 'AJUSTE' THEN 4 WHEN 'AJUSTE_CC' THEN 5 ELSE 6 END, id LOOP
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
      WHEN 'RETIRO' THEN
        -- [0172] a socio's withdrawal of the closing: compensated on its cash account (what Caja did not compensate already)
        SELECT m.amount - coalesce((SELECT sum(x.amount) FROM management_event x WHERE x.compensates_event_id = m.id), 0) INTO v_out
          FROM management_event m WHERE m.id = e.ref_uuid;
        IF v_out > 0 THEN
          PERFORM register_management_event(
            p_event_type => 'RETIRO', p_effective_date => v_s.session_date, p_amount => v_out,
            p_idempotency_key => ('FERIA-RE:' || e.id)::VARCHAR, p_reason => 'Feria reabierta: ' || v_rsn, p_compensates_event_id => e.ref_uuid);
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
