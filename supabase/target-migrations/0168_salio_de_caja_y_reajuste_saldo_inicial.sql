-- ============================================================================
-- TARGET V1 — 0168 LO QUE SALIÓ DE CAJA + REAJUSTE DEL SALDO INICIAL (owner decisions 2026-12-17)
--
--   1. Reajuste del saldo inicial de una caja (cash_opening_readjustment, readjust_cash_opening): the opening by count (0140) fixed
--      the balance at the end of the count date; a later change dated on or before it (a payment reverted, a movement loaded late)
--      moves that balance again. readjust_cash_opening(account, reason, key) — ADMIN — posts ONE more ADJUSTMENT on the count date
--      for (counted − ERP balance at the count date) so the account is again what was counted; outside the P&L, like the opening.
--      Nothing else changes: the count stays as recorded.
--   2. Lo que salió de caja (cash_payment_real, cash_payment_real_set / cash_payment_real_annul): an expense paid in cash keeps the
--      amount of its invoice / of what was loaded (a fiscal record); the cash that really left is recorded against its payment: an
--      ADJUSTMENT on the same cash account and date for the difference (what was loaded − what left), and in the P&L the difference
--      is part of THAT expense (same bucket, category, nature, date, exclusions; as 0139's Mercado Pago rounding: «el gasto real es lo
--      que salió»). Only a PURCHASE_PAYMENT of an expense (paid at once, or a pending expense / cuota paid) from a cash account; up to
--      10 % apart (more is another payment); one in force per payment (annulled with a reason, then set again). While one is in
--      force the payment is not reverted and the expense is not annulled (the adjustment would stay alone in the cash).
--   3. WhatsApp: an expense draft paid now in cash may carry cash_paid (what left the cash, asked by the bot). wa.validate_payload
--      (wraps 0157) checks it (> 0, cents, up to 10 % from the total; dropped when the method is not cash or the expense is left to
--      pay); wa.dispatch (wraps 0157) records it with cash_payment_real_set when it differs from the total; wa.dispatch_unclassified
--      (wraps 0102) registers an expense without subcategory for what left the cash (it keeps no invoice).
--   4. pnl_line_item (0164 body; [0168] one more branch) and fin_movement_class (0152 body; [0168] labels).
--   No data is written by this migration; DEFINER functions +3 (readjust_cash_opening, cash_payment_real_set, cash_payment_real_annul;
--   and the internal cash_payment_real_apply is INVOKER).
-- ============================================================================

-- ── 1. reajuste del saldo inicial ─────────────────────────────────────────────
CREATE TABLE cash_opening_readjustment (
  id                     BIGSERIAL PRIMARY KEY,
  cash_opening_id        BIGINT NOT NULL REFERENCES cash_opening_count(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_account_id   UUID   NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  erp_balance            NUMERIC(15,2) NOT NULL,
  difference             NUMERIC(15,2) NOT NULL CONSTRAINT chk_cash_opening_readj_diff CHECK (difference <> 0),
  financial_operation_id BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                 TEXT   NOT NULL,
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE,
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_cash_opening_readjustment_immutable BEFORE UPDATE OR DELETE ON cash_opening_readjustment
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE cash_opening_readjustment OWNER TO postgres;
ALTER TABLE cash_opening_readjustment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cash_opening_readjustment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON cash_opening_readjustment TO authenticated;
CREATE POLICY cash_opening_readjustment_admin_select ON cash_opening_readjustment FOR SELECT USING (current_app_role() = 'ADMIN');
REVOKE ALL ON SEQUENCE cash_opening_readjustment_id_seq FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION readjust_cash_opening(p_account_id UUID, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_open cash_opening_count;
  v_prev cash_opening_readjustment;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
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
  PERFORM assert_period_open(v_open.count_date);
  v_bal := coalesce((SELECT sum(signed_amount) FROM financial_posting WHERE financial_account_id = p_account_id AND effective_date <= v_open.count_date), 0);
  v_diff := v_open.counted_amount - v_bal;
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
                              'counted', v_open.counted_amount, 'erp_balance', v_bal, 'difference', v_diff, 'financial_operation_id', v_op);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('cash_opening_count', v_open.id::TEXT, 'CASH_OPENING_READJUST', v_res, v_rsn, v_uid);
  RETURN v_res;
END $$;

-- ── 2. lo que salió de caja ───────────────────────────────────────────────────
CREATE TABLE cash_payment_real (
  id                     BIGSERIAL PRIMARY KEY,
  payment_operation_id   BIGINT NOT NULL REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purchase_root_id       UUID   NOT NULL,
  financial_account_id   UUID   NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  loaded                 NUMERIC(15,2) NOT NULL CONSTRAINT chk_cash_payment_real_loaded CHECK (loaded > 0),
  paid                   NUMERIC(15,2) NOT NULL CONSTRAINT chk_cash_payment_real_paid CHECK (paid > 0),
  difference             NUMERIC(15,2) NOT NULL,   -- paid − loaded: what the expense really cost more (+) or less (−)
  financial_operation_id BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                 TEXT,
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE,
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cash_payment_real_difference CHECK (difference = paid - loaded AND difference <> 0 AND abs(difference) <= round(loaded * 0.10, 2))
);
CREATE INDEX cash_payment_real_payment_idx ON cash_payment_real (payment_operation_id);
CREATE INDEX cash_payment_real_root_idx ON cash_payment_real (purchase_root_id);
CREATE TABLE cash_payment_real_annulment (
  id                     BIGSERIAL PRIMARY KEY,
  cash_payment_real_id   BIGINT NOT NULL UNIQUE REFERENCES cash_payment_real(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_operation_id BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                 TEXT NOT NULL,
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE,
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_cash_payment_real_immutable BEFORE UPDATE OR DELETE ON cash_payment_real
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_cash_payment_real_annulment_immutable BEFORE UPDATE OR DELETE ON cash_payment_real_annulment
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE cash_payment_real OWNER TO postgres;
ALTER TABLE cash_payment_real_annulment OWNER TO postgres;
ALTER TABLE cash_payment_real ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_payment_real_annulment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cash_payment_real, cash_payment_real_annulment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON cash_payment_real, cash_payment_real_annulment TO authenticated;
CREATE POLICY cash_payment_real_admin_select ON cash_payment_real FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY cash_payment_real_annulment_admin_select ON cash_payment_real_annulment FOR SELECT USING (current_app_role() = 'ADMIN');
REVOKE ALL ON SEQUENCE cash_payment_real_id_seq, cash_payment_real_annulment_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- the one in force for a payment (none when annulled)
CREATE FUNCTION cash_payment_real_active(p_operation_id BIGINT) RETURNS BIGINT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT r.id FROM cash_payment_real r
   WHERE r.payment_operation_id = p_operation_id AND NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment a WHERE a.cash_payment_real_id = r.id)
   ORDER BY r.id DESC LIMIT 1
$$;
ALTER FUNCTION cash_payment_real_active(BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION cash_payment_real_active(BIGINT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION cash_payment_real_active(BIGINT) TO authenticated;

-- the work (no role check: called by the ADMIN entry point and by the WhatsApp dispatch, which runs as the draft's ADMIN owner)
CREATE FUNCTION cash_payment_real_apply(p_operation_id BIGINT, p_paid NUMERIC, p_idempotency_key VARCHAR, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_prev cash_payment_real;
  v_op   financial_operation;
  v_post financial_posting;
  v_n    INTEGER;
  v_acc  financial_account;
  v_root UUID;
  v_cur  purchases;
  v_load NUMERIC(15,2);
  v_diff NUMERIC(15,2);
  v_con  TEXT;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
  v_adj  BIGINT;
  v_id   BIGINT;
  v_res  JSONB;
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_payment_real:' || coalesce(p_operation_id::TEXT, ''), 0));
  SELECT * INTO v_prev FROM cash_payment_real WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.payment_operation_id = p_operation_id AND v_prev.paid = p_paid THEN
      RETURN jsonb_build_object('replayed', true, 'id', v_prev.id, 'paid', v_prev.paid, 'loaded', v_prev.loaded, 'difference', v_prev.difference,
                                'financial_operation_id', v_prev.financial_operation_id);
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another payment';
  END IF;
  IF p_paid IS NULL OR p_paid <= 0 OR round(p_paid, 2) <> p_paid OR p_paid >= 1e13 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  -- the payment: an expense's, in cash, still in force
  SELECT * INTO v_op FROM financial_operation WHERE id = p_operation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'OPERATION_NOT_FOUND'; END IF;
  IF v_op.operation_type::TEXT <> 'PURCHASE_PAYMENT' OR v_op.source_entity_type NOT IN ('purchases', 'expense_payable') THEN
    RAISE EXCEPTION 'NOT_AN_EXPENSE_PAYMENT: only the payment of an expense';
  END IF;
  SELECT count(*) INTO v_n FROM financial_posting WHERE financial_operation_id = v_op.id;
  SELECT * INTO v_post FROM financial_posting WHERE financial_operation_id = v_op.id;
  IF v_n <> 1 OR v_post.signed_amount >= 0 THEN RAISE EXCEPTION 'NOT_AN_EXPENSE_PAYMENT: one outflow from one account expected'; END IF;
  SELECT * INTO v_acc FROM financial_account WHERE id = v_post.financial_account_id;
  IF v_acc.account_type::TEXT <> 'CASH' THEN RAISE EXCEPTION 'NOT_A_CASH_PAYMENT: only a payment from a cash account'; END IF;
  IF EXISTS (SELECT 1 FROM financial_operation r WHERE r.external_ref = 'EXPENSE-PAYMENT-REVERSAL:' || v_op.id) THEN
    RAISE EXCEPTION 'PAYMENT_REVERTED: the payment was reverted';
  END IF;
  IF v_op.source_entity_type = 'purchases' THEN
    v_root := purchase_chain_root(v_op.source_entity_id::UUID);
  ELSE
    SELECT e.purchase_root_id INTO v_root FROM expense_payable e WHERE e.id = v_op.source_entity_id::UUID;
  END IF;
  IF v_root IS NULL THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = v_root) THEN RAISE EXCEPTION 'EXPENSE_ANNULLED: an annulled expense is not adjusted'; END IF;
  SELECT * INTO v_cur FROM purchases WHERE is_current AND purchase_chain_root(id) = v_root;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF cash_payment_real_active(v_op.id) IS NOT NULL THEN
    RAISE EXCEPTION 'CASH_PAID_REAL_EXISTS: what left the cash is already recorded for this payment (annul it first)';
  END IF;
  v_load := -v_post.signed_amount;
  v_diff := p_paid - v_load;
  IF v_diff = 0 THEN RAISE EXCEPTION 'NOTHING_TO_ADJUST: what left the cash is what was paid'; END IF;
  IF abs(v_diff) > round(v_load * 0.10, 2) THEN
    RAISE EXCEPTION 'CASH_PAID_TOO_FAR: % left the cash and % was paid: more than 10 %% apart is another payment', p_paid, v_load;
  END IF;
  PERFORM assert_period_open(v_post.effective_date);
  v_con := coalesce(nullif(btrim(v_cur.subcategory), ''), nullif(btrim(v_cur.counterparty_name), ''), 'Gasto');
  SELECT count(*) + 1 INTO v_n FROM cash_payment_real WHERE payment_operation_id = v_op.id;
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_post.effective_date, 'CASH-PAID-REAL:' || v_op.id || ':' || v_n, 'purchases', v_root::TEXT,
          left(v_con || ' — diferencia con lo que salió de caja' || coalesce(' (' || v_rsn || ')', ''), 300), v_uid)
  RETURNING id INTO v_adj;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_adj, v_acc.id, -v_diff, v_post.effective_date, v_uid);
  INSERT INTO cash_payment_real (payment_operation_id, purchase_root_id, financial_account_id, loaded, paid, difference, financial_operation_id, reason, idempotency_key, created_by)
  VALUES (v_op.id, v_root, v_acc.id, v_load, p_paid, v_diff, v_adj, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  v_res := jsonb_build_object('replayed', false, 'id', v_id, 'payment_operation_id', v_op.id, 'purchase_root_id', v_root, 'loaded', v_load,
                              'paid', p_paid, 'difference', v_diff, 'financial_operation_id', v_adj);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('purchases', v_cur.id::TEXT, 'CASH_PAID_REAL', v_res, coalesce(v_rsn, 'Lo que salió de caja'), v_uid);
  RETURN v_res;
END $$;
ALTER FUNCTION cash_payment_real_apply(BIGINT, NUMERIC, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION cash_payment_real_apply(BIGINT, NUMERIC, VARCHAR, TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION cash_payment_real_set(p_operation_id BIGINT, p_paid NUMERIC, p_idempotency_key VARCHAR, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  RETURN cash_payment_real_apply(p_operation_id, p_paid, p_idempotency_key, p_reason);
END $$;

CREATE FUNCTION cash_payment_real_annul(p_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_r    cash_payment_real;
  v_prev cash_payment_real_annulment;
  v_date DATE;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
  v_op   BIGINT;
  v_id   BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  SELECT * INTO v_r FROM cash_payment_real WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CASH_PAID_REAL_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_payment_real:' || v_r.payment_operation_id::TEXT, 0));
  SELECT * INTO v_prev FROM cash_payment_real_annulment WHERE cash_payment_real_id = p_id;
  IF FOUND THEN
    IF v_prev.idempotency_key = p_idempotency_key THEN RETURN jsonb_build_object('replayed', true, 'id', p_id, 'annulment_id', v_prev.id); END IF;
    RAISE EXCEPTION 'CASH_PAID_REAL_ANNULLED: it was already annulled';
  END IF;
  IF EXISTS (SELECT 1 FROM cash_payment_real_annulment WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another annulment';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say why it is annulled'; END IF;
  SELECT effective_date INTO v_date FROM financial_operation WHERE id = v_r.financial_operation_id;
  PERFORM assert_period_open(v_date);
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_date, 'CASH-PAID-REAL-ANNUL:' || v_r.id, 'purchases', v_r.purchase_root_id::TEXT,
          'Anulado lo que salió de caja — ' || v_rsn, v_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, v_r.financial_account_id, v_r.difference, v_date, v_uid);
  INSERT INTO cash_payment_real_annulment (cash_payment_real_id, financial_operation_id, reason, idempotency_key, created_by)
  VALUES (v_r.id, v_op, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('cash_payment_real', v_r.id::TEXT, 'ANNUL', jsonb_build_object('payment_operation_id', v_r.payment_operation_id, 'paid', v_r.paid,
          'loaded', v_r.loaded, 'difference', v_r.difference, 'annulment_id', v_id, 'financial_operation_id', v_op), v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'id', v_r.id, 'annulment_id', v_id, 'financial_operation_id', v_op);
END $$;

-- while one is in force: the payment is not reverted, the expense is not annulled
CREATE FUNCTION cash_payment_real_guard_reversal() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.external_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%'
     AND cash_payment_real_active(substring(NEW.external_ref FROM 'EXPENSE-PAYMENT-REVERSAL:([0-9]+)$')::BIGINT) IS NOT NULL THEN
    RAISE EXCEPTION 'CASH_PAID_REAL_ACTIVE: the payment has what left the cash recorded: annul it first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_cash_payment_real_guard_reversal BEFORE INSERT ON financial_operation
  FOR EACH ROW WHEN (NEW.operation_type = 'ADJUSTMENT') EXECUTE FUNCTION cash_payment_real_guard_reversal();
CREATE FUNCTION cash_payment_real_guard_annulment() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM cash_payment_real r WHERE r.purchase_root_id = NEW.purchase_root_id
              AND NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment a WHERE a.cash_payment_real_id = r.id)) THEN
    RAISE EXCEPTION 'CASH_PAID_REAL_ACTIVE: the expense has what left the cash recorded: annul it first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_cash_payment_real_guard_annulment BEFORE INSERT ON purchase_annulment
  FOR EACH ROW EXECUTE FUNCTION cash_payment_real_guard_annulment();
ALTER FUNCTION cash_payment_real_guard_reversal() OWNER TO postgres;
ALTER FUNCTION cash_payment_real_guard_annulment() OWNER TO postgres;
REVOKE ALL ON FUNCTION cash_payment_real_guard_reversal(), cash_payment_real_guard_annulment() FROM PUBLIC, anon, authenticated, service_role;

-- every one, for the screens (an annulled one is listed with its annulment)
CREATE VIEW fin_cash_payment_real WITH (security_invoker = true) AS
  SELECT r.id, r.payment_operation_id, r.purchase_root_id, r.financial_account_id, r.loaded, r.paid, r.difference, r.financial_operation_id,
         r.reason, r.created_at, a.id AS annulment_id, a.reason AS annulment_reason, a.created_at AS annulled_at
    FROM cash_payment_real r LEFT JOIN cash_payment_real_annulment a ON a.cash_payment_real_id = r.id
   WHERE (SELECT current_app_role()) = 'ADMIN';
ALTER VIEW fin_cash_payment_real OWNER TO postgres;
REVOKE ALL ON fin_cash_payment_real FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_cash_payment_real TO authenticated;

-- ── 3. WhatsApp: what left the cash on a draft paid now in cash ──────────────
ALTER FUNCTION wa.validate_payload(TEXT, JSONB) RENAME TO validate_payload_0157;
CREATE FUNCTION wa.validate_payload(p_type TEXT, p_payload JSONB) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r JSONB; v_paid NUMERIC; v_total NUMERIC;
BEGIN
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR NOT p_payload ? 'cash_paid' THEN RETURN wa.validate_payload_0157(p_type, p_payload); END IF;
  r := wa.validate_payload_0157(p_type, p_payload - 'cash_paid');
  -- only an expense paid now in cash (another method, left to pay or a withdrawal: the answer does not apply and is dropped)
  IF jsonb_typeof(p_payload -> 'cash_paid') = 'null' OR p_type NOT IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE')
     OR r ->> 'method' IS DISTINCT FROM 'CASH' OR coalesce((r ->> 'pending_payment')::boolean, false) OR coalesce((r ->> 'withdrawal')::boolean, false) THEN
    RETURN r;
  END IF;
  IF jsonb_typeof(p_payload -> 'cash_paid') <> 'number' THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: cash_paid'; END IF;
  v_paid := (p_payload ->> 'cash_paid')::numeric;
  v_total := (r ->> 'total')::numeric;
  IF v_paid <= 0 OR round(v_paid, 2) <> v_paid THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: cash_paid > 0 with cents'; END IF;
  IF abs(v_paid - v_total) > round(v_total * 0.10, 2) THEN
    RAISE EXCEPTION 'WA_CASH_PAID_TOO_FAR: % left the cash for a total of %: more than 10 %% apart', v_paid, v_total;
  END IF;
  RETURN r || jsonb_build_object('cash_paid', v_paid);
END $$;

ALTER FUNCTION wa.dispatch(wa.draft, TEXT) RENAME TO dispatch_0157;
CREATE FUNCTION wa.dispatch(d wa.draft, p_key TEXT) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r JSONB; v_paid NUMERIC;
BEGIN
  r := wa.dispatch_0157(d, p_key);
  IF d.type IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE') AND d.payload ->> 'method' = 'CASH' AND jsonb_typeof(d.payload -> 'cash_paid') = 'number' THEN
    v_paid := (d.payload ->> 'cash_paid')::numeric;
    IF v_paid <> (d.payload ->> 'total')::numeric THEN
      IF r ->> 'payment_operation_id' IS NULL THEN RAISE EXCEPTION 'WA_CASH_PAID: the expense returned no payment'; END IF;
      r := r || jsonb_build_object('cash_paid', cash_payment_real_apply((r ->> 'payment_operation_id')::BIGINT, v_paid, left(p_key, 90) || ':CAJA',
                                                                        'WhatsApp ' || d.short_code));
    END IF;
  END IF;
  RETURN r;
END $$;

ALTER FUNCTION wa.dispatch_unclassified(wa.draft, TEXT, BIGINT) RENAME TO dispatch_unclassified_0102;
CREATE FUNCTION wa.dispatch_unclassified(d wa.draft, p_key TEXT, p_inbound BIGINT) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- without subcategory the expense keeps no invoice: it is registered for what left the cash
  IF d.payload ->> 'method' = 'CASH' AND jsonb_typeof(d.payload -> 'cash_paid') = 'number' THEN
    d.payload := (d.payload - 'net') || jsonb_build_object('total', (d.payload ->> 'cash_paid')::numeric);
  END IF;
  RETURN wa.dispatch_unclassified_0102(d, p_key, p_inbound);
END $$;

-- ── 4. P&L lines (0164 body; [0168] one more branch) ──────────────────────────────────────────────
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

  UNION ALL
  -- [0168] what left the cash for an expense paid in cash differs from what was loaded: the difference is part of THAT expense — same
  -- bucket, category, nature, date and exclusions as 0139's Mercado Pago rounding (owner 2026-12-17: «el gasto real es lo que salió»)
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -r.difference,
         'cash_payment_real', r.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (lo que salió de caja)')::TEXT
    FROM cash_payment_real r
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = r.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment a WHERE a.cash_payment_real_id = r.id)
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.purchase_root_id)
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- fin_movement_class (0152 body; [0168] the labels of what left the cash and of the opening readjustment)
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
      WHEN p_ref LIKE 'CASH-OPENING-READJUST:%' THEN 'Reajuste del saldo inicial (conteo de caja)'   -- [0168]
      WHEN p_ref LIKE 'CASH-OPENING:%' THEN 'Saldo inicial (conteo de caja)'   -- [0140]
      WHEN p_ref LIKE 'MP-HIST-OPENING-NEUTRALIZATION:%' THEN 'Neutralización de saldo inicial'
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
ALTER  FUNCTION fin_movement_class(TEXT, TEXT) OWNER TO postgres;

-- ── privileges: API entry points DEFINER, owner postgres, EXECUTE authenticated only; internals closed ──
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.readjust_cash_opening(uuid,text,character varying)', 'public.cash_payment_real_set(bigint,numeric,character varying,text)',
                               'public.cash_payment_real_annul(bigint,text,character varying)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOR f IN SELECT unnest(ARRAY['wa.validate_payload(text,jsonb)', 'wa.validate_payload_0157(text,jsonb)', 'wa.dispatch(wa.draft,text)',
                               'wa.dispatch_0157(wa.draft,text)', 'wa.dispatch_unclassified(wa.draft,text,bigint)',
                               'wa.dispatch_unclassified_0102(wa.draft,text,bigint)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $p$;
