-- ============================================================================
-- TARGET V1 — 0156 PAGO A PROVEEDOR CON MERCADO PAGO: SE CARGA AHORA, SE VINCULA DESPUÉS (owner 2026-12-09)
--
--   «Cuando voy a saldar la cuenta de un proveedor con Mercado Pago me hace elegir un movimiento; quiero poner el monto y después
--   vincularlo con un movimiento como hacemos con todo.» The Mercado Pago report arrives the next day, so a payment made today had
--   no movement to choose. Now, as an expense paid with Mercado Pago (0111):
--   1. register_supplier_payment_mp(supplier, amount, date, key, reason) — ADMIN: the supplier's debt goes down NOW (supplier_ledger
--      PAYMENT −amount on that date, source 'supplier_payment_mp'); NO money moves (the Mercado Pago balance is moved only by the real
--      outflow, never twice). The payment waits for its movement.
--   2. settle_supplier_payment_mp(payment, source_id, key, reason) — ADMIN, from «Por revisar»: the real outflow (same amount up to
--      $1, same account; any date — the candidates of the view are the same day ±1) becomes the payment's money side: provisional
--      effect released, financial_operation SUPPLIER_PAYMENT on the movement's date, posting, reconciliation, charges,
--      mp_outflow_classification SUPPLIER_PAYMENT. No second ledger entry: only the rounding (the movement paid up to $1 more / less)
--      is a PAYMENT of the difference.
--   3. annul_supplier_payment_mp(payment, reason, key, date) — ADMIN, only while it waits (a duplicate): the debt goes back up
--      (supplier_ledger REVERSAL +amount, reversal_of_id the payment's entry).
--   4. fin_supplier_payment_mp_link: every such payment with its status (PENDIENTE_VINCULACION_MP / VINCULADO; an annulled one is not
--      listed) and, while it waits, its candidate outflows: pending, same amount up to $1, the payment's date ±1 day (as 0148).
--   No category: the category was chosen on the expense; a supplier payment only cancels debt (owner 2026-12-09).
--   Nothing is written by this migration; DEFINER functions +3.
-- ============================================================================

CREATE TABLE supplier_payment_mp (
  id                 BIGSERIAL PRIMARY KEY,
  supplier_id        UUID NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount             NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  payment_date       DATE NOT NULL,
  mp_account_id      UUID NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  supplier_ledger_id BIGINT NOT NULL UNIQUE REFERENCES supplier_ledger(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason             TEXT,
  idempotency_key    VARCHAR(100) NOT NULL UNIQUE,
  created_by         UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE supplier_payment_mp_settlement (
  id                       BIGSERIAL PRIMARY KEY,
  payment_id               BIGINT NOT NULL UNIQUE REFERENCES supplier_payment_mp(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  source_id                VARCHAR(30) NOT NULL UNIQUE CHECK (source_id ~ '^[0-9]{1,20}$'),
  mp_financial_movement_id BIGINT NOT NULL UNIQUE REFERENCES mp_financial_movement(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_operation_id   BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  movement_date            DATE NOT NULL,
  paid                     NUMERIC(15,2) NOT NULL CHECK (paid > 0),
  rounding                 NUMERIC(15,2) NOT NULL DEFAULT 0,
  rounding_ledger_id       BIGINT REFERENCES supplier_ledger(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key          VARCHAR(100) NOT NULL UNIQUE,
  reason                   TEXT,
  result                   JSONB NOT NULL,
  created_by               UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE supplier_payment_mp_annulment (
  id                 BIGSERIAL PRIMARY KEY,
  payment_id         BIGINT NOT NULL UNIQUE REFERENCES supplier_payment_mp(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  supplier_ledger_id BIGINT NOT NULL UNIQUE REFERENCES supplier_ledger(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  annulled_date      DATE NOT NULL,
  reason             TEXT NOT NULL,
  idempotency_key    VARCHAR(100) NOT NULL UNIQUE,
  created_by         UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_supplier_payment_mp_immutable BEFORE UPDATE OR DELETE ON supplier_payment_mp
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_supplier_payment_mp_settlement_immutable BEFORE UPDATE OR DELETE ON supplier_payment_mp_settlement
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_supplier_payment_mp_annulment_immutable BEFORE UPDATE OR DELETE ON supplier_payment_mp_annulment
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE supplier_payment_mp ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_payment_mp_settlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_payment_mp_annulment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE supplier_payment_mp, supplier_payment_mp_settlement, supplier_payment_mp_annulment FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE supplier_payment_mp_id_seq, supplier_payment_mp_settlement_id_seq, supplier_payment_mp_annulment_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE supplier_payment_mp, supplier_payment_mp_settlement, supplier_payment_mp_annulment TO authenticated;
CREATE POLICY supplier_payment_mp_admin_select ON supplier_payment_mp FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY supplier_payment_mp_settlement_admin_select ON supplier_payment_mp_settlement FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY supplier_payment_mp_annulment_admin_select ON supplier_payment_mp_annulment FOR SELECT USING (current_app_role() = 'ADMIN');

-- ── 1. the payment, its movement still to come ──────────────────────────────
CREATE FUNCTION register_supplier_payment_mp(p_supplier_id UUID, p_amount NUMERIC, p_payment_date DATE, p_idempotency_key VARCHAR,
                                             p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_prev   supplier_payment_mp;
  v_mp     UUID;
  v_ledger BIGINT;
  v_id     BIGINT;
  v_name   TEXT;
  v_rsn    TEXT := nullif(btrim(p_reason), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('supplier_payment_mp:' || p_idempotency_key, 0));
  SELECT * INTO v_prev FROM supplier_payment_mp WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.supplier_id = p_supplier_id AND v_prev.amount = p_amount AND v_prev.payment_date = p_payment_date THEN
      RETURN jsonb_build_object('replayed', true, 'payment_id', v_prev.id, 'supplier_ledger_id', v_prev.supplier_ledger_id, 'status', 'PENDIENTE_VINCULACION_MP');
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another payment';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF p_payment_date IS NULL THEN RAISE EXCEPTION 'DATE_REQUIRED'; END IF;
  SELECT nombre INTO v_name FROM suppliers WHERE id = p_supplier_id AND activo;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND_OR_INACTIVE'; END IF;
  SELECT id INTO v_mp FROM financial_account WHERE activo AND nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE';
  IF NOT FOUND THEN RAISE EXCEPTION 'MP_ACCOUNT_REQUIRED: the active Mercado Pago account is required'; END IF;
  PERFORM assert_period_open(p_payment_date);
  v_id := nextval('supplier_payment_mp_id_seq');   -- the ledger entry names its payment
  INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, source_entity_id, reason, created_by)
  VALUES (p_supplier_id, 'PAYMENT', -p_amount, p_payment_date, 'supplier_payment_mp', v_id::TEXT,
          coalesce(v_rsn, 'Pago con Mercado Pago'), v_uid)
  RETURNING id INTO v_ledger;
  INSERT INTO supplier_payment_mp (id, supplier_id, amount, payment_date, mp_account_id, supplier_ledger_id, reason, idempotency_key, created_by)
  VALUES (v_id, p_supplier_id, p_amount, p_payment_date, v_mp, v_ledger, v_rsn, p_idempotency_key, v_uid);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('supplier_payment_mp', v_id::TEXT, 'REGISTER_MP_PENDING',
          jsonb_build_object('supplier_id', p_supplier_id, 'supplier', v_name, 'amount', p_amount, 'payment_date', p_payment_date,
                             'supplier_ledger_id', v_ledger), coalesce(v_rsn, 'Pago a proveedor con Mercado Pago'), v_uid);
  RETURN jsonb_build_object('replayed', false, 'payment_id', v_id, 'supplier_ledger_id', v_ledger, 'status', 'PENDIENTE_VINCULACION_MP');
END $$;

-- ── 2. the payment meets its movement ───────────────────────────────────────
CREATE FUNCTION settle_supplier_payment_mp(p_payment_id BIGINT, p_source_id TEXT, p_idempotency_key VARCHAR, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_p     supplier_payment_mp;
  v_set   supplier_payment_mp_settlement;
  v_out   RECORD;
  v_cls   mp_outflow_classification;
  v_name  TEXT;
  v_op    BIGINT;
  v_paid  NUMERIC(15,2);
  v_round NUMERIC(15,2);
  v_rl    BIGINT;
  v_res   JSONB;
  v_rsn   TEXT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  IF coalesce(p_source_id, '') !~ '^[0-9]{1,20}$' THEN RAISE EXCEPTION 'INVALID_SOURCE_ID: a Mercado Pago operation number is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('supplier_payment_mp_settle:' || p_payment_id, 0));
  SELECT * INTO v_p FROM supplier_payment_mp WHERE id = p_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_NOT_FOUND'; END IF;
  SELECT * INTO v_set FROM supplier_payment_mp_settlement WHERE payment_id = p_payment_id;
  IF FOUND THEN
    IF v_set.source_id = p_source_id THEN RETURN v_set.result || jsonb_build_object('replayed', true); END IF;
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_ALREADY_LINKED: the payment is linked to operation %', v_set.source_id;
  END IF;
  IF EXISTS (SELECT 1 FROM supplier_payment_mp_annulment WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_ANNULLED: the payment was annulled';
  END IF;
  IF EXISTS (SELECT 1 FROM supplier_payment_mp_settlement WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another link';
  END IF;
  -- the real outflow: never re-pointed, never applied twice (same checks as settle_purchase_mp, 0139)
  SELECT * INTO v_out FROM mp_outflow_resolve(p_source_id);
  SELECT * INTO v_cls FROM mp_outflow_classification WHERE source_id = p_source_id;
  IF FOUND THEN RAISE EXCEPTION 'ALREADY_CLASSIFIED: operation % is already classified as %', p_source_id, v_cls.classification; END IF;
  IF v_out.applied THEN RAISE EXCEPTION 'PAYOUT_ALREADY_APPLIED: the movement already has a financial operation'; END IF;
  IF v_out.kind = 'PAYOUT' AND v_out.match_status = 'OWN_ACCOUNT_EXACT' THEN
    RAISE EXCEPTION 'OWN_ACCOUNT_PAYOUT: payout % goes to an own account — confirm it as a transfer', p_source_id;
  END IF;
  IF v_out.kind = 'PAYOUT' AND v_out.match_status IS DISTINCT FROM 'NO_OWN_ACCOUNT_MATCH' THEN
    RAISE EXCEPTION 'DESTINATION_REVIEW_REQUIRED: payout % is %', p_source_id, v_out.match_status;
  END IF;
  IF v_out.mp_account_id IS DISTINCT FROM v_p.mp_account_id THEN RAISE EXCEPTION 'MP_ACCOUNT_MISMATCH: the movement belongs to another account'; END IF;
  v_paid := -v_out.gross_amount;   -- the comparable gross (ADR-020: fee / tax are separate charges)
  v_round := v_paid - v_p.amount;
  IF abs(v_round) > 1.00 THEN
    RAISE EXCEPTION 'MP_AMOUNT_MISMATCH: the outflow''s gross is % and the payment %  (more than $1 apart)', v_paid, v_p.amount;
  END IF;
  PERFORM assert_period_open(v_out.occurred_date);
  SELECT nombre INTO v_name FROM suppliers WHERE id = v_p.supplier_id;
  v_rsn := coalesce(nullif(btrim(p_reason), ''), 'Pago a ' || v_name || ' con Mercado Pago (operación ' || p_source_id || ')');

  PERFORM mp_pending_outflow_release(v_out.movement_id, v_uid, 'SUPPLIER_PAYMENT');
  BEGIN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('SUPPLIER_PAYMENT', v_out.occurred_date, 'MP-OUTFLOW:' || p_source_id, 'suppliers', v_p.supplier_id::TEXT, v_rsn, v_uid)
    RETURNING id INTO v_op;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'DUPLICATE_PAYMENT';
  END;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, v_out.mp_account_id, -v_paid, v_out.occurred_date, v_uid);
  INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
  VALUES (v_out.movement_id, v_op, v_out.mp_account_id, v_out.gross_amount, 'MP-OUTFLOW:' || p_source_id, NOW(), v_uid);
  PERFORM mp_outflow_apply_charges(v_out.movement_id, p_source_id, v_out.mp_account_id, v_out.fee_amount, v_out.tax_amount, v_out.occurred_date, v_uid, v_out.kind);
  -- the debt already went down by the loaded amount: only the rounding is a payment of its own
  IF v_round <> 0 THEN
    INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, source_entity_id, reason, created_by)
    VALUES (v_p.supplier_id, 'PAYMENT', -v_round, v_out.occurred_date, 'supplier_payment_mp', v_p.id::TEXT,
            'Redondeo del pago con Mercado Pago (operación ' || p_source_id || ')', v_uid)
    RETURNING id INTO v_rl;
  END IF;
  INSERT INTO mp_outflow_classification (source_id, mp_financial_movement_id, classification, supplier_id, financial_operation_id,
         destination_run_id, destination_row_number, amount, reason, created_by)
  VALUES (p_source_id, v_out.movement_id, 'SUPPLIER_PAYMENT', v_p.supplier_id, v_op, v_out.destination_run_id, v_out.destination_row_number,
          v_paid, v_rsn, v_uid);
  v_res := jsonb_build_object('replayed', false, 'payment_id', v_p.id, 'supplier_id', v_p.supplier_id, 'source_id', p_source_id,
                              'financial_operation_id', v_op, 'payment_date', v_p.payment_date, 'movement_date', v_out.occurred_date,
                              'amount', v_p.amount, 'paid', v_paid, 'rounding', v_round, 'fee', v_out.fee_amount, 'tax', v_out.tax_amount,
                              'status', 'VINCULADO');
  INSERT INTO supplier_payment_mp_settlement (payment_id, source_id, mp_financial_movement_id, financial_operation_id, movement_date, paid, rounding,
         rounding_ledger_id, idempotency_key, reason, result, created_by)
  VALUES (v_p.id, p_source_id, v_out.movement_id, v_op, v_out.occurred_date, v_paid, v_round, v_rl, p_idempotency_key,
          nullif(btrim(coalesce(p_reason, '')), ''), v_res, v_uid);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('supplier_payment_mp', v_p.id::TEXT, 'SETTLE_MP', v_res, v_rsn, v_uid);
  RETURN v_res;
END $$;

-- ── 3. a payment loaded twice: annulled while it waits ──────────────────────
CREATE FUNCTION annul_supplier_payment_mp(p_payment_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR, p_annulled_date DATE DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_p      supplier_payment_mp;
  v_prev   supplier_payment_mp_annulment;
  v_date   DATE := coalesce(p_annulled_date, current_date);
  v_ledger BIGINT;
  v_id     BIGINT;
  v_rsn    TEXT := nullif(btrim(p_reason), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('supplier_payment_mp_settle:' || p_payment_id, 0));
  SELECT * INTO v_prev FROM supplier_payment_mp_annulment WHERE payment_id = p_payment_id;
  IF FOUND THEN
    IF v_prev.idempotency_key = p_idempotency_key THEN
      RETURN jsonb_build_object('replayed', true, 'payment_id', p_payment_id, 'annulment_id', v_prev.id, 'supplier_ledger_id', v_prev.supplier_ledger_id);
    END IF;
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_ANNULLED: the payment was already annulled';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say why it is annulled'; END IF;
  SELECT * INTO v_p FROM supplier_payment_mp WHERE id = p_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM supplier_payment_mp_settlement WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'SUPPLIER_PAYMENT_MP_LINKED: the payment is already linked to its Mercado Pago movement';
  END IF;
  PERFORM assert_period_open(v_date);
  INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, source_entity_id, reversal_of_id, reason, created_by)
  VALUES (v_p.supplier_id, 'REVERSAL', v_p.amount, v_date, 'supplier_payment_mp', v_p.id::TEXT, v_p.supplier_ledger_id,
          'Pago con Mercado Pago anulado: ' || v_rsn, v_uid)
  RETURNING id INTO v_ledger;
  INSERT INTO supplier_payment_mp_annulment (payment_id, supplier_ledger_id, annulled_date, reason, idempotency_key, created_by)
  VALUES (v_p.id, v_ledger, v_date, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('supplier_payment_mp', v_p.id::TEXT, 'ANNUL',
          jsonb_build_object('annulled_date', v_date, 'amount', v_p.amount, 'supplier_ledger_id', v_ledger, 'annulment_id', v_id), v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'payment_id', v_p.id, 'annulment_id', v_id, 'supplier_ledger_id', v_ledger);
END $$;

ALTER FUNCTION register_supplier_payment_mp(UUID, NUMERIC, DATE, VARCHAR, TEXT) OWNER TO postgres;
ALTER FUNCTION settle_supplier_payment_mp(BIGINT, TEXT, VARCHAR, TEXT) OWNER TO postgres;
ALTER FUNCTION annul_supplier_payment_mp(BIGINT, TEXT, VARCHAR, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION register_supplier_payment_mp(UUID, NUMERIC, DATE, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION settle_supplier_payment_mp(BIGINT, TEXT, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION annul_supplier_payment_mp(BIGINT, TEXT, VARCHAR, DATE) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION register_supplier_payment_mp(UUID, NUMERIC, DATE, VARCHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION settle_supplier_payment_mp(BIGINT, TEXT, VARCHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION annul_supplier_payment_mp(BIGINT, TEXT, VARCHAR, DATE) TO authenticated;

-- ── 4. what waits, what was linked, and the outflows it could be ────────────
CREATE VIEW fin_supplier_payment_mp_link WITH (security_invoker = true) AS
  SELECT p.id AS payment_id, p.supplier_id, s.nombre AS supplier_name, p.amount, p.payment_date, p.reason, p.created_at, p.supplier_ledger_id,
         CASE WHEN st.id IS NULL THEN 'PENDIENTE_VINCULACION_MP' ELSE 'VINCULADO' END AS status,
         st.source_id, st.movement_date, st.financial_operation_id, st.created_at AS linked_at,
         (CURRENT_DATE - p.payment_date) AS age_days,
         CASE WHEN st.id IS NULL THEN
           (SELECT coalesce(jsonb_agg(jsonb_build_object('source_id', v.source_id, 'date', v.business_date, 'amount', v.economic_amount,
                                                         'difference', v.economic_amount - p.amount)
                                      ORDER BY abs(v.economic_amount - p.amount), abs(v.business_date - p.payment_date), v.source_id), '[]'::jsonb)
              FROM fin_mp_pending_classification v
             WHERE v.direction = 'OUT' AND v.status = 'PENDING' AND abs(v.economic_amount - p.amount) <= 1.00
               AND abs(v.business_date - p.payment_date) <= 1)
         END AS candidates
    FROM supplier_payment_mp p
    JOIN suppliers s ON s.id = p.supplier_id
    LEFT JOIN supplier_payment_mp_settlement st ON st.payment_id = p.id
   WHERE NOT EXISTS (SELECT 1 FROM supplier_payment_mp_annulment an WHERE an.payment_id = p.id);
ALTER VIEW fin_supplier_payment_mp_link OWNER TO postgres;
REVOKE ALL ON fin_supplier_payment_mp_link FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_supplier_payment_mp_link TO authenticated;
