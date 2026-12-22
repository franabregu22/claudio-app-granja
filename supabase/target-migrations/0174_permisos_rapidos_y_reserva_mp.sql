-- ============================================================================
-- TARGET V1 — 0174 VELOCIDAD DE PERMISOS + RESERVA DE MERCADO PAGO (owner 2026-12-21 / 2026-12-22)
--
--   1. Speed (owner 2026-12-21, measured on a production copy: report_flock_day 90 days 605 ms → 21 ms): every RLS policy of the
--      public schema that calls current_app_role() per row gets it wrapped as (SELECT current_app_role()) — evaluated once per
--      query (an InitPlan), the SAME permissions. Only the expression text changes (ALTER POLICY: name, command, roles, permissive
--      unchanged). The storage schema is not touched (not owned by postgres).
--   2. Mercado Pago reserve (owner 2026-12-22): money moved inside Mercado Pago to a reserve is the owner's money in another place,
--      not an expense nor a withdrawal. The report shows it as an ordinary outbound payment (with the usual reserve_for_payment pair),
--      so the owner picks it.
--      · financial_account «Mercado Pago – Reserva» (EXTERNAL_SERVICE): the reserve, with its own balance.
--      · mp_reserve_deposit + mp_reserve_deposit_to_reserve(source_id) (DEFINER, ADMIN): an outbound payment still pending
--        classification → its provisional released (route OWN_TRANSFER, ADR-021) and ONE transfer Mercado Pago → reserve of the
--        economic amount (MP-RESERVE-IN:<id>), reconciled to the movement; fees / tax (none expected) applied as for any outflow.
--      · mp_reserve_return(payment_id) (DEFINER, ADMIN): an approved inflow that is money coming back from the reserve → the 0086
--        own-account transfer, from the reserve (mp_inbound_reclassification, source = the reserve): never a collection (mp_cobro, the
--        feria Mercado Pago and the activity already exclude it). If more comes back than the reserve holds in the ERP, the excess is
--        first the reserve's yield of that day.
--      · mp_reserve_update_balance(date, balance, key) (DEFINER, ADMIN): the balance Mercado Pago shows for the reserve → the
--        difference with the ERP is the reserve's yield of that date (only up: a lower balance is a withdrawal not registered).
--        mp_reserve_yield_annul(id, reason, key) (DEFINER, ADMIN): a mistaken update is annulled (reversal; out of the P&L).
--      · P&L: the reserve's yield is OTROS_INGRESOS_FINANCIEROS, group «Rendimientos de la reserva» (apart from the Mercado Pago one).
--      · fin_mp_report_activity: an outbound payment that went to the reserve is OWN_TRANSFER with the reserve as counterpart.
--      · fin_movement_class: labels of the reserve operations.
-- SECURITY DEFINER set 242 → 246.
-- ============================================================================

-- ── 1. policies: current_app_role() once per query ─────────────────────────────────────────────────────────────────────────
DO $rls$
DECLARE
  p    RECORD;
  v_q  TEXT;
  v_c  TEXT;
  v_n  INTEGER := 0;
BEGIN
  FOR p IN SELECT pol.polname, c.relname, pg_get_expr(pol.polqual, pol.polrelid) AS q, pg_get_expr(pol.polwithcheck, pol.polrelid) AS c
             FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
            WHERE c.relnamespace = 'public'::regnamespace
              AND (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) LIKE '%current_app_role()%'
            ORDER BY c.relname, pol.polname
  LOOP
    IF (coalesce(p.q, '') || coalesce(p.c, '')) LIKE '%SELECT current_app_role()%' THEN
      RAISE EXCEPTION 'RLS_ALREADY_WRAPPED: policy % on % already wraps current_app_role()', p.polname, p.relname;
    END IF;
    v_q := replace(p.q, 'current_app_role()', '(SELECT current_app_role())');
    v_c := replace(p.c, 'current_app_role()', '(SELECT current_app_role())');
    IF v_q IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', p.polname, p.relname, v_q);
    END IF;
    IF v_c IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON public.%I WITH CHECK (%s)', p.polname, p.relname, v_c);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE '0174: % policies now evaluate current_app_role() once per query', v_n;
END $rls$;

-- ── 2. the reserve account and its tables ──────────────────────────────────────────────────────────────────────────────────
INSERT INTO financial_account (nombre, account_type) VALUES ('Mercado Pago – Reserva', 'EXTERNAL_SERVICE');

CREATE FUNCTION mp_reserve_account() RETURNS UUID LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT id FROM financial_account WHERE nombre = 'Mercado Pago – Reserva' AND account_type = 'EXTERNAL_SERVICE' AND activo
$$;
ALTER FUNCTION mp_reserve_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION mp_reserve_account() FROM PUBLIC, anon, authenticated, service_role;

-- the reserve balance in the ERP at a date (every posting of the account up to that day)
CREATE FUNCTION mp_reserve_balance(p_date DATE) RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(fp.signed_amount), 0)::NUMERIC FROM financial_posting fp
   WHERE fp.financial_account_id = mp_reserve_account() AND fp.effective_date <= p_date
$$;
ALTER FUNCTION mp_reserve_balance(DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION mp_reserve_balance(DATE) FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE mp_reserve_deposit (
  id                       BIGSERIAL     PRIMARY KEY,
  source_id                VARCHAR(30)   NOT NULL UNIQUE CHECK (source_id ~ '^[0-9]{1,20}$'),
  mp_financial_movement_id BIGINT        NOT NULL UNIQUE REFERENCES mp_financial_movement(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  mp_account_id            UUID          NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reserve_account_id       UUID          NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount                   NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  effective_date           DATE          NOT NULL,
  transfer_operation_id    BIGINT        NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_by               UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mrd_accounts CHECK (mp_account_id <> reserve_account_id)
);
CREATE TABLE mp_reserve_yield (
  id                       BIGSERIAL     PRIMARY KEY,
  reserve_account_id       UUID          NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  effective_date           DATE          NOT NULL,
  amount                   NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  origin                   VARCHAR(12)   NOT NULL CHECK (origin IN ('UPDATE', 'WITHDRAWAL')),
  reported_balance         NUMERIC(15,2) CHECK (reported_balance IS NULL OR reported_balance >= 0),
  payment_id               VARCHAR(30)   CHECK (payment_id IS NULL OR payment_id ~ '^[0-9]{1,20}$'),
  financial_operation_id   BIGINT        NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key          VARCHAR(100)  NOT NULL UNIQUE,
  created_by               UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mry_origin CHECK ((origin = 'UPDATE') = (reported_balance IS NOT NULL) AND (origin = 'WITHDRAWAL') = (payment_id IS NOT NULL))
);
CREATE TABLE mp_reserve_yield_annulment (
  id                       BIGSERIAL     PRIMARY KEY,
  yield_id                 BIGINT        NOT NULL UNIQUE REFERENCES mp_reserve_yield(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_operation_id    BIGINT        NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                   TEXT          NOT NULL CHECK (btrim(reason) <> ''),
  idempotency_key          VARCHAR(100)  NOT NULL UNIQUE,
  created_by               UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE TRIGGER trg_mp_reserve_deposit_immutable BEFORE UPDATE OR DELETE ON mp_reserve_deposit FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_mp_reserve_yield_immutable BEFORE UPDATE OR DELETE ON mp_reserve_yield FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_mp_reserve_yield_annulment_immutable BEFORE UPDATE OR DELETE ON mp_reserve_yield_annulment FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE mp_reserve_deposit OWNER TO postgres;
ALTER TABLE mp_reserve_yield OWNER TO postgres;
ALTER TABLE mp_reserve_yield_annulment OWNER TO postgres;
ALTER TABLE mp_reserve_deposit ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_reserve_yield ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_reserve_yield_annulment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mp_reserve_deposit, mp_reserve_yield, mp_reserve_yield_annulment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON mp_reserve_deposit, mp_reserve_yield, mp_reserve_yield_annulment TO authenticated;
REVOKE ALL ON SEQUENCE mp_reserve_deposit_id_seq, mp_reserve_yield_id_seq, mp_reserve_yield_annulment_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY mp_reserve_deposit_admin_select ON mp_reserve_deposit FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');
CREATE POLICY mp_reserve_yield_admin_select ON mp_reserve_yield FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');
CREATE POLICY mp_reserve_yield_annulment_admin_select ON mp_reserve_yield_annulment FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

-- one yield of the reserve: ADJUSTMENT +amount on the reserve (internal; the callers check role, date and amount)
CREATE FUNCTION mp_reserve_yield_post(p_date DATE, p_amount NUMERIC, p_origin TEXT, p_reported NUMERIC, p_payment_id TEXT, p_key TEXT, p_uid UUID)
RETURNS BIGINT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_res UUID := mp_reserve_account();
  v_op  BIGINT;
  v_id  BIGINT;
BEGIN
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', p_date, 'MP-RESERVE-YIELD:' || p_key, 'mp_reserve_yield', p_key,
          CASE p_origin WHEN 'UPDATE' THEN 'Rendimiento de la reserva de Mercado Pago (saldo actualizado)'
                        ELSE 'Rendimiento de la reserva de Mercado Pago (al retirar, pago ' || p_payment_id || ')' END, p_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, v_res, p_amount, p_date, p_uid);
  INSERT INTO mp_reserve_yield (reserve_account_id, effective_date, amount, origin, reported_balance, payment_id, financial_operation_id, idempotency_key, created_by)
  VALUES (v_res, p_date, p_amount, p_origin, p_reported, p_payment_id, v_op, p_key, p_uid)
  RETURNING id INTO v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('mp_reserve_yield', v_id::TEXT, 'MP_RESERVE_YIELD',
          jsonb_build_object('date', p_date, 'amount', p_amount, 'origin', p_origin, 'reported_balance', p_reported, 'payment_id', p_payment_id, 'operation', v_op),
          'Rendimiento de la reserva de Mercado Pago', p_uid);
  RETURN v_id;
END $$;
ALTER FUNCTION mp_reserve_yield_post(DATE, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION mp_reserve_yield_post(DATE, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── 3. an outbound payment that went to the reserve ────────────────────────────────────────────────────────────────────────
CREATE FUNCTION mp_reserve_deposit_to_reserve(p_source_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_row  mp_reserve_deposit;
  v_out  RECORD;
  v_res  UUID;
  v_amt  NUMERIC(15,2);
  v_ref  TEXT;
  v_trf  BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_source_id IS NULL OR p_source_id !~ '^[0-9]{1,20}$' THEN
    RAISE EXCEPTION 'INVALID_SOURCE_ID';
  END IF;
  -- lock + resolve (the same lock and resolution as every outflow classification)
  SELECT * INTO v_out FROM mp_outflow_resolve(p_source_id);
  SELECT * INTO v_row FROM mp_reserve_deposit WHERE source_id = p_source_id;
  IF FOUND THEN
    RETURN jsonb_build_object('deposit_id', v_row.id, 'replayed', true, 'transfer_operation_id', v_row.transfer_operation_id, 'amount', v_row.amount);
  END IF;
  IF v_out.kind IS DISTINCT FROM 'OUTBOUND' THEN
    RAISE EXCEPTION 'NOT_AN_OUTBOUND_PAYMENT: only a payment out of Mercado Pago goes to the reserve';
  END IF;
  IF EXISTS (SELECT 1 FROM mp_outflow_classification WHERE source_id = p_source_id) THEN
    RAISE EXCEPTION 'ALREADY_CLASSIFIED: payment % is already classified', p_source_id;
  END IF;
  IF v_out.applied THEN
    RAISE EXCEPTION 'PAYOUT_ALREADY_APPLIED: the movement already has a financial operation';
  END IF;
  v_res := mp_reserve_account();
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'MP_RESERVE_ACCOUNT_MISSING';
  END IF;

  -- ADR-021: the provisional released before the classified effect
  PERFORM mp_pending_outflow_release(v_out.movement_id, v_uid, 'OWN_TRANSFER');
  v_amt := -v_out.gross_amount;
  v_ref := 'MP-RESERVE-IN:' || p_source_id;
  v_trf := (transfer_between_accounts(v_out.mp_account_id, v_res, v_amt, v_out.occurred_date, v_ref,
              'Pase a la reserva de Mercado Pago (pago ' || p_source_id || ')') ->> 'financial_operation_id')::BIGINT;
  INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
  VALUES (v_out.movement_id, v_trf, v_out.mp_account_id, v_out.gross_amount, v_ref, NOW(), v_uid);
  PERFORM mp_outflow_apply_charges(v_out.movement_id, p_source_id, v_out.mp_account_id, v_out.fee_amount, v_out.tax_amount, v_out.occurred_date, v_uid, v_out.kind);

  INSERT INTO mp_reserve_deposit (source_id, mp_financial_movement_id, mp_account_id, reserve_account_id, amount, effective_date, transfer_operation_id, created_by)
  VALUES (p_source_id, v_out.movement_id, v_out.mp_account_id, v_res, v_amt, v_out.occurred_date, v_trf, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('mp_reserve_deposit', v_row.id::TEXT, 'MP_RESERVE_DEPOSIT',
          jsonb_build_object('source_id', p_source_id, 'amount', v_amt, 'transfer_operation', v_trf), 'Pase a la reserva de Mercado Pago', v_uid);
  RETURN jsonb_build_object('deposit_id', v_row.id, 'replayed', false, 'transfer_operation_id', v_trf, 'amount', v_amt);
END $$;

-- ── 4. an inflow that is money coming back from the reserve (the 0086 own-account transfer, from the reserve) ──────────────
CREATE FUNCTION mp_reserve_return(p_payment_id TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_mp     UUID;
  v_res    UUID;
  v_row    mp_inbound_reclassification;
  v_mv     mp_financial_movement;
  v_src    mp_source_record;
  v_settle BIGINT;
  v_others INTEGER;
  v_rev    BIGINT;
  v_trf    BIGINT;
  v_bal    NUMERIC;
  v_yield  NUMERIC(15,2) := 0;
  v_yid    BIGINT;
  v_why    TEXT := 'Vuelta de la reserva de Mercado Pago (pago ' || p_payment_id || ')';
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_payment_id IS NULL OR p_payment_id !~ '^[0-9]{1,20}$' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_ID';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mp_inbound_reclassification:' || p_payment_id, 0));   -- same lock as 0086 / 0089 / 0152
  v_res := mp_reserve_account();
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'MP_RESERVE_ACCOUNT_MISSING';
  END IF;
  SELECT * INTO v_row FROM mp_inbound_reclassification WHERE payment_id = p_payment_id;
  IF FOUND THEN
    IF v_row.source_account_id IS DISTINCT FROM v_res THEN
      RAISE EXCEPTION 'ALREADY_RECLASSIFIED_FROM_ANOTHER_ACCOUNT';
    END IF;
    RETURN jsonb_build_object('reclassification_id', v_row.id, 'replayed', true, 'transfer_operation_id', v_row.transfer_operation_id, 'amount', v_row.amount);
  END IF;
  IF EXISTS (SELECT 1 FROM mp_inflow_classification WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_CLASSIFIED: payment % is already classified as a collection', p_payment_id;
  END IF;
  IF EXISTS (SELECT 1 FROM mp_inbound_contribution WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_CLASSIFIED: payment % is an aporte de socio', p_payment_id;
  END IF;
  SELECT id INTO v_mp FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE' AND activo;
  IF v_mp IS NULL THEN
    RAISE EXCEPTION 'MP_ACCOUNT_MISSING';
  END IF;
  SELECT m.* INTO v_mv FROM mp_transition_identity t JOIN mp_financial_movement m ON m.id = t.mp_financial_movement_id
   WHERE t.resource_type = 'payment' AND t.resource_id = p_payment_id AND t.transition = 'APPROVAL' AND t.transition_ref = ''
   FOR UPDATE OF m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND: no approved inbound payment %', p_payment_id;
  END IF;
  IF v_mv.movement_kind <> 'payment' OR v_mv.net_amount <= 0 THEN
    RAISE EXCEPTION 'NOT_AN_INBOUND_PAYMENT';
  END IF;
  SELECT * INTO v_src FROM mp_source_record WHERE id = v_mv.mp_source_record_id FOR UPDATE;
  IF v_src.processing_status IN ('ERROR', 'IGNORED') THEN
    RAISE EXCEPTION 'SOURCE_NOT_APPLICABLE: source is %', v_src.processing_status;
  END IF;
  IF EXISTS (SELECT 1 FROM mp_client_allocation WHERE mp_financial_movement_id = v_mv.id) THEN
    RAISE EXCEPTION 'CLIENT_ALLOCATION_EXISTS: reverse the client allocation first';
  END IF;
  -- the current application: nothing, or exactly the A1 MP_SETTLEMENT of the full net (0086's rule)
  SELECT count(*) FILTER (WHERE o.operation_type <> 'MP_SETTLEMENT' OR r.assigned_amount <> v_mv.net_amount),
         min(o.id) FILTER (WHERE o.operation_type = 'MP_SETTLEMENT' AND r.assigned_amount = v_mv.net_amount)
    INTO v_others, v_settle
    FROM mp_reconciliation r JOIN financial_operation o ON o.id = r.financial_operation_id
   WHERE r.mp_financial_movement_id = v_mv.id;
  IF v_others > 0 THEN
    RAISE EXCEPTION 'UNSUPPORTED_APPLICATION: the movement carries other operations (fee / tax / partial)';
  END IF;

  PERFORM assert_period_open(v_mv.occurred_date);
  IF v_settle IS NOT NULL THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('MP_SETTLEMENT', v_mv.occurred_date, 'MP-INBOUND-RECLASS:' || p_payment_id, 'mp_inbound_reclassification', p_payment_id,
            'Reclasificación: vuelta de la reserva de Mercado Pago, no es cobro', v_uid)
    RETURNING id INTO v_rev;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_rev, v_mp, -v_mv.net_amount, v_mv.occurred_date, v_uid);
    INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
    VALUES (v_mv.id, v_rev, v_mp, -v_mv.net_amount, 'MP-INBOUND-RECLASS:' || p_payment_id, NOW(), v_uid);
  END IF;

  -- more than the reserve holds in the ERP: the excess is the reserve's yield of that day
  PERFORM pg_advisory_xact_lock(hashtextextended('mp_reserve_balance', 0));
  v_bal := mp_reserve_balance(v_mv.occurred_date);
  IF v_mv.net_amount > v_bal THEN
    v_yield := v_mv.net_amount - greatest(v_bal, 0);
    v_yid := mp_reserve_yield_post(v_mv.occurred_date, v_yield, 'WITHDRAWAL', NULL, p_payment_id, 'WITHDRAWAL:' || p_payment_id, v_uid);
  END IF;

  v_trf := (transfer_between_accounts(v_res, v_mp, v_mv.net_amount, v_mv.occurred_date, 'MP-RESERVE-OUT:' || p_payment_id, v_why) ->> 'financial_operation_id')::BIGINT;
  INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
  VALUES (v_mv.id, v_trf, v_mp, v_mv.net_amount, 'MP-RESERVE-OUT:' || p_payment_id, NOW(), v_uid);
  UPDATE mp_source_record SET processing_status = 'RECONCILED', processed_at = NOW()
   WHERE id = v_mv.mp_source_record_id AND processing_status <> 'RECONCILED'
     AND NOT EXISTS (SELECT 1 FROM mp_financial_movement m WHERE m.mp_source_record_id = v_mv.mp_source_record_id
                      AND m.net_amount <> coalesce((SELECT sum(r.assigned_amount) FROM mp_reconciliation r WHERE r.mp_financial_movement_id = m.id), 0));

  INSERT INTO mp_inbound_reclassification (payment_id, mp_financial_movement_id, settlement_operation_id, reversal_operation_id,
         transfer_operation_id, source_account_id, amount, reason, created_by)
  VALUES (p_payment_id, v_mv.id, v_settle, v_rev, v_trf, v_res, v_mv.net_amount, v_why, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('mp_inbound_reclassification', v_row.id::TEXT, 'MP_RESERVE_RETURN',
          jsonb_build_object('payment_id', p_payment_id, 'amount', v_mv.net_amount, 'settlement_operation', v_settle, 'reversal_operation', v_rev,
                             'transfer_operation', v_trf, 'yield', v_yield, 'yield_id', v_yid), v_why, v_uid);
  RETURN jsonb_build_object('reclassification_id', v_row.id, 'replayed', false, 'transfer_operation_id', v_trf, 'amount', v_mv.net_amount, 'rendimiento', v_yield);
END $$;

-- ── 5. the balance Mercado Pago shows for the reserve → its yield; annulling a mistaken one ────────────────────────────────
CREATE FUNCTION mp_reserve_update_balance(p_date DATE, p_balance NUMERIC, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_row  mp_reserve_yield;
  v_bal  NUMERIC;
  v_diff NUMERIC(15,2);
  v_id   BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mp_reserve_balance', 0));
  SELECT * INTO v_row FROM mp_reserve_yield WHERE idempotency_key = 'UPDATE:' || p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('yield_id', v_row.id, 'replayed', true, 'amount', v_row.amount);
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE THEN
    RAISE EXCEPTION 'INVALID_DATE: a date up to today is required';
  END IF;
  IF p_balance IS NULL OR p_balance < 0 OR p_balance <> round(p_balance, 2) THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
  IF mp_reserve_account() IS NULL THEN
    RAISE EXCEPTION 'MP_RESERVE_ACCOUNT_MISSING';
  END IF;
  PERFORM assert_period_open(p_date);
  v_bal := mp_reserve_balance(p_date);
  v_diff := p_balance - v_bal;
  IF v_diff = 0 THEN
    RAISE EXCEPTION 'MP_RESERVE_NO_CHANGE: the reserve already holds % on that date', v_bal;
  END IF;
  IF v_diff < 0 THEN
    RAISE EXCEPTION 'MP_RESERVE_BALANCE_LOWER: the reserve holds % in the ERP on that date; a lower balance is a withdrawal not registered yet', v_bal;
  END IF;
  v_id := mp_reserve_yield_post(p_date, v_diff, 'UPDATE', p_balance, NULL, 'UPDATE:' || p_idempotency_key, v_uid);
  RETURN jsonb_build_object('yield_id', v_id, 'replayed', false, 'amount', v_diff, 'saldo_anterior', v_bal);
END $$;

CREATE FUNCTION mp_reserve_yield_annul(p_yield_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_y   mp_reserve_yield;
  v_an  mp_reserve_yield_annulment;
  v_op  BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mp_reserve_balance', 0));
  SELECT * INTO v_an FROM mp_reserve_yield_annulment WHERE yield_id = p_yield_id;
  IF FOUND THEN
    RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', true);
  END IF;
  SELECT * INTO v_y FROM mp_reserve_yield WHERE id = p_yield_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MP_RESERVE_YIELD_NOT_FOUND';
  END IF;
  IF v_y.origin <> 'UPDATE' THEN
    RAISE EXCEPTION 'MP_RESERVE_YIELD_OF_WITHDRAWAL: the yield of a withdrawal goes with it';
  END IF;
  PERFORM assert_period_open(v_y.effective_date);
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_y.effective_date, 'MP-RESERVE-YIELD-ANNUL:' || p_idempotency_key, 'mp_reserve_yield_annulment', v_y.id::TEXT,
          'Anulación del rendimiento de la reserva: ' || btrim(p_reason), v_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, v_y.reserve_account_id, -v_y.amount, v_y.effective_date, v_uid);
  INSERT INTO mp_reserve_yield_annulment (yield_id, reversal_operation_id, reason, idempotency_key, created_by)
  VALUES (v_y.id, v_op, btrim(p_reason), p_idempotency_key, v_uid)
  RETURNING * INTO v_an;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('mp_reserve_yield', v_y.id::TEXT, 'MP_RESERVE_YIELD_ANNUL', jsonb_build_object('amount', v_y.amount, 'reversal_operation', v_op), btrim(p_reason), v_uid);
  RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', false);
END $$;

-- ── 6. views: P&L (0168 / 0164 bodies, [0174] the reserve yield), Mercado Pago activity (0111 body, [0174] the reserve) ──────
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
  -- [0174] the yield of the Mercado Pago reserve (it stays inside the reserve: a balance update or the excess of a withdrawal), not annulled
  SELECT 'OTROS_INGRESOS_FINANCIEROS', y.effective_date, y.amount,
         'mp_reserve_yield', y.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Rendimiento de la reserva de Mercado Pago'::TEXT
    FROM mp_reserve_yield y
   WHERE NOT EXISTS (SELECT 1 FROM mp_reserve_yield_annulment an WHERE an.yield_id = y.id)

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

CREATE OR REPLACE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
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

CREATE OR REPLACE VIEW fin_mp_report_activity
WITH (security_invoker = false)
AS
WITH a AS (
  SELECT l.run_id, l.row_number, l.raw_row, l.outcome, l.review_code, l.mp_source_record_id, l.appearance_meta ->> 'row_class' AS row_class,
         r.financial_account_id, r.coverage_from, r.coverage_to
    FROM fin_import_run_line l
    JOIN fin_import_run r ON r.id = l.run_id
   WHERE r.source_kind = 'MP_RELEASE_REPORT' AND r.mode = 'NORMAL' AND r.status = 'PARSED'
), s AS (
  SELECT a.*, src.processing_status, src.processing_note, src.occurred_at, src.occurred_date, src.external_id,
         (SELECT t.id FROM mp_transition_identity t
           WHERE t.resource_type = 'payment' AND t.resource_id = a.raw_row ->> 'SOURCE_ID' AND t.transition = 'APPROVAL'
             AND t.transition_ref = '' AND (a.raw_row ->> 'DESCRIPTION') = 'payment') AS approval_id,
         (SELECT d.status::TEXT FROM mp_webhook_delivery d WHERE d.report_source_id = a.mp_source_record_id
           ORDER BY d.received_at DESC LIMIT 1) AS backfill_status
    FROM a LEFT JOIN mp_source_record src ON src.id = a.mp_source_record_id
), x AS (
  SELECT s.*, coalesce(ir.source_account_id, pc.destination_account_id, rd.reserve_account_id) AS own_account_id,   -- [0174] the reserve
         (SELECT NOT EXISTS (SELECT 1 FROM mp_reconciliation rc WHERE rc.mp_financial_movement_id = t.mp_financial_movement_id)
                 AND ps.event_data ->> 'operation_type' = 'account_fund' AND ps.event_data ->> 'payment_method_id' = 'debin_transfer'
            FROM mp_transition_identity t JOIN mp_financial_movement m ON m.id = t.mp_financial_movement_id
            JOIN mp_source_record ps ON ps.id = m.mp_source_record_id
           WHERE t.id = s.approval_id) AS classify_inflow,
         oc.classification AS outflow_classification,
         EXISTS (SELECT 1 FROM mp_pending_outflow po
                  WHERE po.source_id = s.raw_row ->> 'SOURCE_ID'
                    AND po.kind = CASE s.raw_row ->> 'DESCRIPTION' WHEN 'payout' THEN 'PAYOUT' ELSE 'OUTBOUND' END
                    AND (s.raw_row ->> 'DESCRIPTION' = 'payout' OR (s.raw_row ->> 'DESCRIPTION' = 'payment' AND s.external_id LIKE '%:D'))
                    AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution pr WHERE pr.pending_id = po.id)) AS pending_open,   -- [0093]
         CASE oc.classification
           WHEN 'EXPENSE' THEN oc.concept || ' · ' || ec.nombre || ' · ' || sp.nombre
           WHEN 'SUPPLIER_PAYMENT' THEN sp.nombre
           WHEN 'CASUAL_PURCHASE' THEN cp.subcategory || ' · ' || cpc.nombre || coalesce(' · ' || cp.counterparty_name, '')
         END::TEXT AS outflow_detail
    FROM s LEFT JOIN mp_inbound_reclassification ir ON ir.payment_id = s.raw_row ->> 'SOURCE_ID' AND s.raw_row ->> 'DESCRIPTION' = 'payment'
           LEFT JOIN mp_payout_transfer_confirmation pc ON pc.source_id = s.raw_row ->> 'SOURCE_ID' AND s.raw_row ->> 'DESCRIPTION' = 'payout'
           -- [0174] an outbound payment that went to the Mercado Pago reserve
           LEFT JOIN mp_reserve_deposit rd ON rd.source_id = s.raw_row ->> 'SOURCE_ID' AND s.raw_row ->> 'DESCRIPTION' = 'payment' AND s.external_id LIKE '%:D'
           LEFT JOIN mp_outflow_classification oc ON oc.source_id = s.raw_row ->> 'SOURCE_ID'
                 AND (s.raw_row ->> 'DESCRIPTION' = 'payout' OR (s.raw_row ->> 'DESCRIPTION' = 'payment' AND s.external_id LIKE '%:D'))
           LEFT JOIN suppliers sp ON sp.id = oc.supplier_id
           LEFT JOIN expense_category ec ON ec.id = oc.expense_category_id
           -- [0111] a purchase settled later (ADR-021 §2.3(c)) has no paid_operation_id: found through its link
           LEFT JOIN purchase_mp_settlement pms ON pms.financial_operation_id = oc.financial_operation_id
           -- the CURRENT version of a casual purchase (its classification may have been rectified, ADR-019 §7)
           LEFT JOIN purchases cp ON oc.classification = 'CASUAL_PURCHASE' AND cp.is_current
                 AND (cp.paid_operation_id = oc.financial_operation_id OR (pms.purchase_root_id IS NOT NULL AND purchase_chain_root(cp.id) = pms.purchase_root_id))
           LEFT JOIN expense_category cpc ON cpc.id = cp.expense_category_id
)
SELECT x.run_id, x.row_number, x.financial_account_id,
       x.occurred_at,
       coalesce(x.occurred_date, x.coverage_from) AS business_date,
       nullif(x.raw_row ->> 'DESCRIPTION', '') AS description,
       nullif(x.raw_row ->> 'SOURCE_ID', '') AS source_id,
       CASE WHEN x.row_class = 'MOVEMENT'
            THEN (x.raw_row ->> 'NET_CREDIT_AMOUNT')::NUMERIC(15,2) - (x.raw_row ->> 'NET_DEBIT_AMOUNT')::NUMERIC(15,2) END AS net_amount,
       CASE WHEN x.row_class = 'MOVEMENT' THEN (x.raw_row ->> 'GROSS_AMOUNT')::NUMERIC(15,2) END AS gross_amount,
       nullif(x.raw_row ->> 'PAYMENT_METHOD', '') AS payment_method,
       nullif(x.raw_row ->> 'PAYMENT_METHOD_TYPE', '') AS payment_method_type,
       x.outcome AS appearance_outcome, x.review_code, x.mp_source_record_id, x.processing_status::TEXT AS processing_status,
       x.backfill_status,
       CASE
         WHEN x.row_class = 'CONTROL' THEN 'CONTROL'
         WHEN x.processing_status = 'IGNORED' AND x.processing_note LIKE 'PRE\_CUTOVER%' THEN 'PRE_CUTOVER'
         WHEN x.processing_status = 'ERROR' THEN 'EXCEPTION'
         WHEN x.raw_row ->> 'DESCRIPTION' IN ('reserve_for_payment', 'reserve_for_payout') THEN 'RESERVE'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'asset_management' THEN 'YIELD'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payout' AND x.own_account_id IS NOT NULL THEN 'OWN_TRANSFER'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payout' AND x.outflow_classification IS NOT NULL THEN 'CLASSIFIED_OUTFLOW'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payout' AND x.pending_open THEN 'PENDING_CLASSIFICATION'   -- [0093]
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payout' THEN 'PAYOUT'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.external_id LIKE '%:D' AND x.own_account_id IS NOT NULL THEN 'OWN_TRANSFER'   -- [0174]
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.external_id LIKE '%:D' AND x.outflow_classification IS NOT NULL THEN 'CLASSIFIED_OUTFLOW'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.external_id LIKE '%:D' AND x.pending_open THEN 'PENDING_CLASSIFICATION'   -- [0093]
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.external_id LIKE '%:D' THEN 'OUTBOUND'
         WHEN x.own_account_id IS NOT NULL THEN 'OWN_TRANSFER'
         WHEN x.classify_inflow THEN 'CLASSIFY_INFLOW'
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.approval_id IS NOT NULL
              THEN CASE WHEN x.backfill_status = 'FETCHED' THEN 'BACKFILL_PROCESSED' ELSE 'COVERED' END
         WHEN x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.backfill_status IN ('RECEIVED', 'PROCESSING', 'FAILED_RETRYABLE', 'CONFIG_BLOCKED')
              THEN 'BACKFILL_PENDING'
         ELSE 'EXCEPTION'
       END AS coverage_status,
       (SELECT min(rc.financial_operation_id) FROM mp_transition_identity t
          JOIN mp_reconciliation rc ON rc.mp_financial_movement_id = t.mp_financial_movement_id
         WHERE t.id = x.approval_id
            OR ((x.raw_row ->> 'DESCRIPTION' IN ('asset_management', 'payout') OR (x.raw_row ->> 'DESCRIPTION' = 'payment' AND x.external_id LIKE '%:D'))
                AND t.resource_type = 'report'
                AND t.resource_id = x.external_id)) AS financial_operation_id,
       (SELECT fa.nombre::TEXT FROM financial_account fa WHERE fa.id = x.own_account_id) AS counterpart_account_name,
       x.outflow_classification::TEXT AS classification,
       x.outflow_detail AS classification_detail
  FROM x
 WHERE (SELECT current_app_role()) = 'ADMIN';

-- fin_movement_class (0168 body; [0174] the reserve operations)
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
      WHEN p_ref LIKE 'MP-RESERVE-IN:%' THEN 'Pase a la reserva de Mercado Pago'   -- [0174]
      WHEN p_ref LIKE 'MP-RESERVE-OUT:%' THEN 'Vuelta de la reserva de Mercado Pago'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD-ANNUL:%' THEN 'Rendimiento de la reserva (anulado)'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD:%' THEN 'Rendimiento de la reserva de Mercado Pago'   -- [0174]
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

-- ── privileges: API entry points DEFINER, owner postgres, EXECUTE authenticated only ──
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.mp_reserve_deposit_to_reserve(text)', 'public.mp_reserve_return(text)',
                               'public.mp_reserve_update_balance(date,numeric,character varying)',
                               'public.mp_reserve_yield_annul(bigint,text,character varying)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $p$;
