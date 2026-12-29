-- ============================================================================
-- TARGET V1 — 0179 CONTAR CAJA + SALDO INICIAL CORREGIDO + ALIMENTO PROVISORIO (owner decisions 2026-12-29)
--
--   1. Corrección del saldo inicial (cash_opening_correction, correct_cash_opening): the amount of an opening by count (0140) was wrong
--      (Caja chica 30/11/2026: $ 60.000 more than counted). The original count stays; one ADJUSTMENT on the count date for the difference
--      (CASH-OPENING-CORRECTION), outside the P&L. readjust_cash_opening (0168) goes back to the CORRECTED amount from now on.
--   2. Contar caja (cash_count, register_cash_count): what is in the cash today against the ERP balance, kept every time. The difference is
--      only recorded, or — when its cause was not found — booked that day as «Diferencia de caja» (ADJUSTMENT CASH-COUNT-DIFF), outside
--      the P&L, with a reason. The caller sends the balance it showed: if it moved meanwhile, nothing is written (BALANCE_CHANGED).
--   3. Alimento provisorio: report_feed_consumption_cost also has the months not closed yet (from feed_cost_start() to the current one),
--      supposing a closing stock of 0 (consumption = opening + manufactured − sales − losses ± adjustments), provisional = true. Closing the
--      month replaces it. The opening of a month whose previous one is not closed is 0 (that one supposed 0). The P&L reads this view: the
--      feed of the current month is in the result from the first batch. The feed of the lotes in recría (0178) follows it.
--   4. pnl_breakdown.lines does not count the rounding cents of the Mercado Pago payments (0139, under $ 1): their amount stays in the total.
--   5. Mercado Pago daily report: the fallback job also runs at 13, 16 and 19 h of Buenos Aires (same command, idempotent).
--   SECURITY DEFINER set 256 → 258 (correct_cash_opening, register_cash_count). No data is written.
-- ============================================================================

-- ── 1. corrección del saldo inicial ──────────────────────────────────────────
CREATE TABLE cash_opening_correction (
  id                     BIGSERIAL PRIMARY KEY,
  cash_opening_id        BIGINT NOT NULL REFERENCES cash_opening_count(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_account_id   UUID   NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  previous_amount        NUMERIC(15,2) NOT NULL,
  new_amount             NUMERIC(15,2) NOT NULL CONSTRAINT chk_cash_opening_correction_new CHECK (new_amount >= 0),
  difference             NUMERIC(15,2) NOT NULL,
  financial_operation_id BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                 TEXT   NOT NULL CONSTRAINT chk_cash_opening_correction_reason CHECK (btrim(reason) <> ''),
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE,
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_opening_correction_diff CHECK (difference = new_amount - previous_amount AND difference <> 0)
);
CREATE INDEX cash_opening_correction_opening_idx ON cash_opening_correction (cash_opening_id, id);

CREATE FUNCTION correct_cash_opening(p_account_id UUID, p_new_amount NUMERIC, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_open cash_opening_count;
  v_prev cash_opening_correction;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
  v_cur  NUMERIC(15,2);
  v_id   BIGINT;
  v_op   BIGINT;
  v_res  JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  IF p_new_amount IS NULL OR p_new_amount < 0 OR p_new_amount <> round(p_new_amount, 2) OR p_new_amount >= 1e13 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_opening:' || coalesce(p_account_id::TEXT, ''), 0));
  SELECT * INTO v_prev FROM cash_opening_correction WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.financial_account_id = p_account_id AND v_prev.new_amount = p_new_amount THEN
      RETURN jsonb_build_object('replayed', true, 'id', v_prev.id, 'previous', v_prev.previous_amount, 'amount', v_prev.new_amount,
                                'difference', v_prev.difference, 'financial_operation_id', v_prev.financial_operation_id);
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another correction';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say why the opening is corrected'; END IF;
  SELECT * INTO v_open FROM cash_opening_count WHERE financial_account_id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASH_OPENING_NOT_FOUND: the account has no opening by count'; END IF;
  v_cur := coalesce((SELECT k.new_amount FROM cash_opening_correction k WHERE k.cash_opening_id = v_open.id ORDER BY k.id DESC LIMIT 1), v_open.counted_amount);
  IF p_new_amount = v_cur THEN RAISE EXCEPTION 'NOTHING_TO_CORRECT: the opening is already that amount'; END IF;
  PERFORM assert_period_open(v_open.count_date);
  v_id := nextval('cash_opening_correction_id_seq');
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_open.count_date, 'CASH-OPENING-CORRECTION:' || v_id, 'cash_opening_count', v_open.id::TEXT,
          'Corrección del saldo inicial (conteo de caja) — ' || v_rsn, v_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, p_account_id, p_new_amount - v_cur, v_open.count_date, v_uid);
  INSERT INTO cash_opening_correction (id, cash_opening_id, financial_account_id, previous_amount, new_amount, difference, financial_operation_id, reason, idempotency_key, created_by)
  VALUES (v_id, v_open.id, p_account_id, v_cur, p_new_amount, p_new_amount - v_cur, v_op, v_rsn, p_idempotency_key, v_uid);
  v_res := jsonb_build_object('replayed', false, 'id', v_id, 'account_id', p_account_id, 'count_date', v_open.count_date, 'previous', v_cur,
                              'amount', p_new_amount, 'difference', p_new_amount - v_cur, 'financial_operation_id', v_op);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('cash_opening_count', v_open.id::TEXT, 'CASH_OPENING_CORRECT', v_res, v_rsn, v_uid);
  RETURN v_res;
END $$;

-- readjust_cash_opening (0168 body; [0179] back to the corrected amount)
CREATE OR REPLACE FUNCTION readjust_cash_opening(p_account_id UUID, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_open cash_opening_count;
  v_prev cash_opening_readjustment;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
  v_cnt  NUMERIC(15,2);   -- [0179] what was counted, as last corrected
  v_bal  NUMERIC(15,2);
  v_diff NUMERIC(15,2);
  v_n    INTEGER;
  v_op   BIGINT;
  v_id   BIGINT;
  v_res  JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_opening:' || coalesce(p_account_id::TEXT, ''), 0));
  SELECT * INTO v_prev FROM cash_opening_readjustment WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.financial_account_id = p_account_id THEN
      RETURN jsonb_build_object('replayed', true, 'id', v_prev.id, 'difference', v_prev.difference, 'financial_operation_id', v_prev.financial_operation_id);
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another account';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say why the opening is readjusted'; END IF;
  SELECT * INTO v_open FROM cash_opening_count WHERE financial_account_id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASH_OPENING_NOT_FOUND: the account has no opening by count'; END IF;
  v_cnt := coalesce((SELECT k.new_amount FROM cash_opening_correction k WHERE k.cash_opening_id = v_open.id ORDER BY k.id DESC LIMIT 1), v_open.counted_amount);   -- [0179]
  PERFORM assert_period_open(v_open.count_date);
  v_bal := coalesce((SELECT sum(signed_amount) FROM financial_posting WHERE financial_account_id = p_account_id AND effective_date <= v_open.count_date), 0);
  v_diff := v_cnt - v_bal;
  IF v_diff = 0 THEN RAISE EXCEPTION 'NOTHING_TO_READJUST: the balance at % is what was counted', v_open.count_date; END IF;
  SELECT count(*) + 1 INTO v_n FROM cash_opening_readjustment WHERE financial_account_id = p_account_id;
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_open.count_date, 'CASH-OPENING-READJUST:' || p_account_id || ':' || v_n, 'cash_opening_count', v_open.id::TEXT,
          'Reajuste del saldo inicial (conteo de caja) — ' || v_rsn, v_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, p_account_id, v_diff, v_open.count_date, v_uid);
  INSERT INTO cash_opening_readjustment (cash_opening_id, financial_account_id, erp_balance, difference, financial_operation_id, reason, idempotency_key, created_by)
  VALUES (v_open.id, p_account_id, v_bal, v_diff, v_op, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  v_res := jsonb_build_object('replayed', false, 'id', v_id, 'account_id', p_account_id, 'count_date', v_open.count_date,
                              'counted', v_cnt, 'erp_balance', v_bal, 'difference', v_diff, 'financial_operation_id', v_op);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('cash_opening_count', v_open.id::TEXT, 'CASH_OPENING_READJUST', v_res, v_rsn, v_uid);
  RETURN v_res;
END $$;

-- ── 2. contar caja ───────────────────────────────────────────────────────────
CREATE TABLE cash_count (
  id                     BIGSERIAL PRIMARY KEY,
  financial_account_id   UUID NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  count_date             DATE NOT NULL,
  counted_amount         NUMERIC(15,2) NOT NULL CONSTRAINT chk_cash_count_counted CHECK (counted_amount >= 0),
  erp_balance            NUMERIC(15,2) NOT NULL,
  difference             NUMERIC(15,2) NOT NULL,
  financial_operation_id BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,   -- NULL: not booked
  note                   TEXT CONSTRAINT chk_cash_count_note CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 300)),
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE,
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_count_difference CHECK (difference = counted_amount - erp_balance),
  CONSTRAINT chk_cash_count_booked CHECK (financial_operation_id IS NULL OR (difference <> 0 AND note IS NOT NULL))
);
CREATE INDEX cash_count_account_idx ON cash_count (financial_account_id, id DESC);

CREATE FUNCTION register_cash_count(p_account_id UUID, p_counted NUMERIC, p_expected_balance NUMERIC, p_book_difference BOOLEAN, p_note TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_today DATE := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE;
  v_acc   financial_account;
  v_prev  cash_count;
  v_note  TEXT := nullif(btrim(p_note), '');
  v_bal   NUMERIC(15,2);
  v_diff  NUMERIC(15,2);
  v_id    BIGINT;
  v_op    BIGINT;
  v_res   JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  SELECT * INTO v_acc FROM financial_account WHERE id = p_account_id;
  IF NOT FOUND OR NOT v_acc.activo OR v_acc.account_type::TEXT <> 'CASH' THEN RAISE EXCEPTION 'NOT_A_CASH_ACCOUNT: an active cash account is required'; END IF;
  IF p_counted IS NULL OR p_counted < 0 OR p_counted <> round(p_counted, 2) OR p_counted >= 1e13 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF length(v_note) > 300 THEN RAISE EXCEPTION 'NOTE_TOO_LONG: up to 300 characters'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_count:' || p_account_id::TEXT, 0));
  SELECT * INTO v_prev FROM cash_count WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.financial_account_id = p_account_id AND v_prev.counted_amount = p_counted THEN
      RETURN jsonb_build_object('replayed', true, 'id', v_prev.id, 'counted', v_prev.counted_amount, 'erp_balance', v_prev.erp_balance,
                                'difference', v_prev.difference, 'financial_operation_id', v_prev.financial_operation_id);
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another count';
  END IF;
  v_bal := coalesce((SELECT sum(signed_amount) FROM financial_posting WHERE financial_account_id = p_account_id AND effective_date <= v_today), 0);
  IF p_expected_balance IS NULL OR p_expected_balance <> v_bal THEN
    RAISE EXCEPTION 'BALANCE_CHANGED: the balance is now %', v_bal;
  END IF;
  v_diff := p_counted - v_bal;
  v_id := nextval('cash_count_id_seq');
  IF coalesce(p_book_difference, false) AND v_diff <> 0 THEN
    IF v_note IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say what was checked before booking the difference'; END IF;
    PERFORM assert_period_open(v_today);
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', v_today, 'CASH-COUNT-DIFF:' || v_id, 'cash_count', v_id::TEXT, 'Diferencia de caja (conteo) — ' || v_note, v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, p_account_id, v_diff, v_today, v_uid);
  END IF;
  INSERT INTO cash_count (id, financial_account_id, count_date, counted_amount, erp_balance, difference, financial_operation_id, note, idempotency_key, created_by)
  VALUES (v_id, p_account_id, v_today, p_counted, v_bal, v_diff, v_op, v_note, p_idempotency_key, v_uid);
  v_res := jsonb_build_object('replayed', false, 'id', v_id, 'account_id', p_account_id, 'count_date', v_today, 'counted', p_counted, 'erp_balance', v_bal,
                              'difference', v_diff, 'financial_operation_id', v_op);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('cash_count', v_id::TEXT, 'CASH_COUNT', v_res, coalesce(v_note, 'Conteo de caja'), v_uid);
  RETURN v_res;
END $$;

-- both tables: append-only, RLS, ADMIN reads, no direct write
DO $p$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['cash_opening_correction', 'cash_count'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%s_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard()', t, t);
    EXECUTE format('ALTER TABLE %I OWNER TO postgres', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON TABLE %I TO authenticated', t);
    EXECUTE format('REVOKE ALL ON SEQUENCE %I FROM PUBLIC, anon, authenticated, service_role', t || '_id_seq');
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING ((SELECT current_app_role()) = ''ADMIN'')', t || '_admin_select', t);
  END LOOP;
END $p$;

-- fin_movement_class (0176 body; [0179] the labels of the correction and of the cash difference)
CREATE OR REPLACE FUNCTION fin_movement_class(p_type TEXT, p_ref TEXT, OUT kind TEXT, OUT label TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'CARGO'   -- [0152] manual fee
      WHEN p_type = 'ADJUSTMENT' AND (p_ref LIKE 'CASH-PAID-REAL:%' OR p_ref LIKE 'CASH-PAID-REAL-ANNUL:%') THEN 'PAGO'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'PAGO'
      WHEN p_ref LIKE 'MP-PENDING%' THEN 'PENDIENTE_MP'
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD%' THEN 'OTRO'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-%' THEN 'OTRO'   -- [0176]
      WHEN p_type = 'TRANSFER' THEN 'TRANSFERENCIA'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'OTRO'
      WHEN p_type IN ('COLLECTION', 'MP_SETTLEMENT', 'CHEQUE_CLEAR') THEN 'COBRO'
      WHEN p_type IN ('SUPPLIER_PAYMENT', 'PURCHASE_PAYMENT', 'FREIGHT_PAYMENT', 'INSTRUMENT_DEBIT', 'FISCAL_PAYMENT') THEN 'PAGO'
      WHEN p_type IN ('BANK_TAX', 'FEE') OR p_ref LIKE 'MP-OUTFLOW-TAX:%' OR (p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%') THEN 'CARGO'
      ELSE 'OTRO'
    END,
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'Cargo bancario'   -- [0152]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'CASH-PAID-REAL-ANNUL:%' THEN 'Salió de caja (anulado)'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'CASH-PAID-REAL:%' THEN 'Salió de caja (diferencia con lo cargado)'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'Reversión de pago'
      WHEN p_ref LIKE 'MP-PENDING-RELEASE:%' THEN 'Clasificación de salida'
      WHEN p_ref LIKE 'MP-PENDING:%' THEN 'Pendiente de clasificar'
      WHEN p_ref LIKE 'EXPENSE-PENDING:%' THEN 'Gasto (sin clasificar al registrarse)'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'Reclasificación de entrada Mercado Pago'
      WHEN p_ref LIKE 'MP-OUTFLOW-TAX:%' THEN 'Impuesto Débitos/Créditos (Mercado Pago)'
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%' THEN 'Impuesto de Mercado Pago'
      WHEN p_ref LIKE 'COLLECTION-CORRECTION%' THEN 'Corrección de cobro'
      WHEN p_ref LIKE 'PHASE31-OPENING%' THEN 'Saldo inicial'
      WHEN p_ref LIKE 'CASH-OPENING-CORRECTION:%' THEN 'Corrección del saldo inicial (conteo de caja)'   -- [0179]
      WHEN p_ref LIKE 'CASH-COUNT-DIFF:%' THEN 'Diferencia de caja (conteo)'   -- [0179]
      WHEN p_ref LIKE 'CASH-OPENING-READJUST:%' THEN 'Reajuste del saldo inicial (conteo de caja)'   -- [0168]
      WHEN p_ref LIKE 'CASH-OPENING:%' THEN 'Saldo inicial (conteo de caja)'   -- [0140]
      WHEN p_ref LIKE 'MP-HIST-OPENING-NEUTRALIZATION:%' THEN 'Neutralización de saldo inicial'
      WHEN p_ref LIKE 'MP-RESERVE-IN:%' THEN 'Pase a la reserva de Mercado Pago'   -- [0174]
      WHEN p_ref LIKE 'MP-RESERVE-OUT:%' THEN 'Vuelta de la reserva de Mercado Pago'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD-ANNUL:%' THEN 'Rendimiento de la reserva (anulado)'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD:%' THEN 'Rendimiento de la reserva de Mercado Pago'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-ADVANCE-ANNUL:%' THEN 'Adelanto de sueldo (anulado)'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-ADVANCE:%' THEN 'Adelanto de sueldo'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-PAYROLL-DISCOUNT-ANNUL:%' THEN 'Descuento del sueldo (anulado)'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-PAYROLL-DISCOUNT:%' THEN 'Descuento del sueldo (adelantos / huevos)'   -- [0176]
      WHEN p_type = 'TRANSFER' THEN 'Transferencia'
      WHEN p_type = 'FEE' THEN 'Comisión'
      WHEN p_type = 'COLLECTION' THEN 'Cobro'
      WHEN p_type = 'CHEQUE_CLEAR' THEN 'Cheque acreditado'
      WHEN p_type = 'CHEQUE_REJECTION' THEN 'Cheque rechazado'
      WHEN p_type = 'SUPPLIER_PAYMENT' THEN 'Pago a proveedor'
      WHEN p_type = 'PURCHASE_PAYMENT' THEN 'Pago de compra'
      WHEN p_type = 'FREIGHT_PAYMENT' THEN 'Pago de flete'
      WHEN p_type = 'INSTRUMENT_DEBIT' THEN 'Cheque debitado'
      WHEN p_type = 'INSTRUMENT_DEBIT_REVERSAL' THEN 'Reversión de cheque debitado'
      WHEN p_type = 'FISCAL_PAYMENT' THEN 'Pago fiscal'
      WHEN p_type = 'SESSION_CASH' THEN 'Efectivo de feria'
      WHEN p_type = 'MP_SETTLEMENT' THEN 'Cobro Mercado Pago'
      WHEN p_type = 'OWNER_WITHDRAWAL' THEN 'Retiro de socios'
      WHEN p_type = 'OWNER_CONTRIBUTION' THEN 'Aporte de socio'   -- [0152]
      WHEN p_type = 'BANK_TAX' THEN 'Impuesto bancario'
      WHEN p_type = 'ADJUSTMENT' THEN 'Ajuste'
      ELSE p_type
    END;
$$;

-- ── 3. alimento provisorio ───────────────────────────────────────────────────
-- the 0126 view plus the months not closed yet; `provisional` is appended (every other column as it was)
CREATE OR REPLACE VIEW report_feed_consumption_cost
WITH (security_invoker = true)
AS
WITH consumo AS (
  SELECT fm.feed_type_id, fm.feed_type_nombre, fm.period, fm.internal_consumption_kg, false AS provisional
    FROM report_feed_month fm
  UNION ALL
  SELECT ft.id, ft.nombre, m.period,
         GREATEST(coalesce(op.quantity_kg, 0) + mf.kg + mv.kg, 0), true
    FROM (SELECT gs::DATE AS period
            FROM generate_series(feed_cost_start()::TIMESTAMP, date_trunc('month', now() AT TIME ZONE 'America/Argentina/Buenos_Aires'), INTERVAL '1 month') gs) m
   CROSS JOIN feed_type ft
    LEFT JOIN feed_inventory_count op ON op.feed_type_id = ft.id AND op.count_date = m.period - 1
          AND NOT EXISTS (SELECT 1 FROM feed_stock_period pp WHERE pp.period = (m.period - INTERVAL '1 month')::DATE AND pp.status <> 'CLOSED')
   CROSS JOIN LATERAL (
     SELECT coalesce(sum(fb.quantity_kg), 0) AS kg
       FROM feed_manufacturing fb JOIN feed_formula_version v ON v.id = fb.formula_version_id
      WHERE v.feed_type_id = ft.id AND fb.is_current AND fb.manufacturing_date >= m.period AND fb.manufacturing_date < (m.period + INTERVAL '1 month')::DATE) mf
   CROSS JOIN LATERAL (
     SELECT coalesce(sum(CASE WHEN x.movement_type = 'ADJUSTMENT_POSITIVE' THEN x.quantity_kg
                              WHEN x.movement_type IN ('EXTERNAL_SALE', 'LOSS', 'ADJUSTMENT_NEGATIVE') THEN -x.quantity_kg END), 0) AS kg
       FROM feed_movement x
      WHERE x.feed_type_id = ft.id AND x.movement_date >= m.period AND x.movement_date < (m.period + INTERVAL '1 month')::DATE) mv
   WHERE NOT EXISTS (SELECT 1 FROM feed_stock_period p WHERE p.period = m.period AND p.status = 'CLOSED')
     AND coalesce(op.quantity_kg, 0) + mf.kg + mv.kg > 0
     AND (SELECT current_app_role()) = 'ADMIN'
)
SELECT c.feed_type_id, c.feed_type_nombre, c.period, c.internal_consumption_kg,
       rc.cost_per_kg, rc.estimated, rc.missing_ingredients,
       CASE WHEN c.internal_consumption_kg IS NOT NULL AND rc.cost_per_kg IS NOT NULL
            THEN round(c.internal_consumption_kg * rc.cost_per_kg, 2) END AS consumption_cost,
       c.provisional
  FROM consumo c
  LEFT JOIN report_feed_recipe_cost_month rc ON rc.feed_type_id = c.feed_type_id AND rc.period = c.period;

-- ── 4. the rounding cents of the Mercado Pago payments are not a movement of the apertura (their amount stays in the total) ──
CREATE OR REPLACE VIEW pnl_breakdown WITH (security_invoker = true) AS
SELECT period, bucket, grupo, detalle,
       (count(*) FILTER (WHERE NOT (source_entity_type = 'purchase_mp_rounding' AND abs(signed_amount) < 1)))::INTEGER AS lines,
       sum(signed_amount)::NUMERIC(15,2) AS total,
       (sum(sum(signed_amount)) OVER (PARTITION BY period, bucket, grupo, renglon))::NUMERIC(15,2) AS total_grupo,
       renglon
  FROM pnl_line_detail
 GROUP BY period, bucket, grupo, detalle, renglon;

-- ── 5. Mercado Pago daily report: 08, 11, 13, 16 and 19 h of Buenos Aires (UTC-3), same command ──
SELECT cron.alter_job(job_id := (SELECT jobid FROM cron.job WHERE jobname = 'mp_release_report_daily_fallback'), schedule := '0 11,14,16,19,22 * * *');

-- ── privileges ───────────────────────────────────────────────────────────────
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.correct_cash_opening(uuid,numeric,text,character varying)',
                               'public.register_cash_count(uuid,numeric,numeric,boolean,text,character varying)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $p$;
ALTER VIEW report_feed_consumption_cost OWNER TO postgres;
ALTER VIEW pnl_breakdown OWNER TO postgres;
