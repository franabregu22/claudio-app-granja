-- ============================================================================
-- TARGET V1 — 0167 PAGO DE UN GASTO PENDIENTE / UNA CUOTA CON MERCADO PAGO: SE CARGA AHORA, SE VINCULA DESPUÉS (owner 2026-12-17)
--
--   «No quiero que me pida vincularlo justo en esa pantalla al movimiento: que después se vincule en la pantalla de Caja donde
--   vinculamos todos.» «Le cargué la cuota sin el impuesto al débito y crédito y probablemente no coincida exacto con lo que trae
--   Mercado Pago.» As a supplier payment with Mercado Pago (0156):
--   1. register_expense_payable_mp(expense, item, amount, date, key, reason) — ADMIN: a pending expense WITHOUT supplier (or ONE open
--      cuota of its plan) is loaded as paid with Mercado Pago. NO money moves and the expense stays open (the Mercado Pago balance is
--      moved only by the real outflow, never twice); the payment waits for its movement. Never above what is open (minus what already
--      waits). An expense with a plan needs its cuota.
--   2. settle_expense_payable_mp(payment, source_id, key, reason) — ADMIN, from «Por revisar»: the real outflow pays it. Its gross is
--      what was paid (fee / taxes are its separate charges, ADR-020). When it differs from the loaded amount, the cuota takes the real
--      amount and the expense's total moves by the same difference (set_plan_item_amount, 0166; without a plan the total itself,
--      through rectify_purchase_details) — with a supplier invoice the total is a fiscal record: only a smaller payment is accepted
--      (the rest stays to pay). Then pay_pending_expense_mp (0165) writes the money side on the movement's date, classifies the outflow
--      and books its charges.
--   3. annul_expense_payable_mp(payment, reason, key) — ADMIN, only while it waits (a duplicate): the expense / cuota is open again.
--   4. fin_expense_payable_mp_link: every such payment (an annulled one is not listed) with its status (PENDIENTE_VINCULACION_MP /
--      VINCULADO), its cuota in the plan in force and, while it waits, the pending outflows of the payment's date ±1 day with their
--      difference (suggested = up to $1 apart, as 0139 / 0148 / 0156).
--   Nothing is written by this migration; DEFINER functions +3.
-- ============================================================================

CREATE TABLE expense_payable_mp (
  id               BIGSERIAL PRIMARY KEY,
  purchase_root_id UUID NOT NULL,
  payable_id       UUID NOT NULL REFERENCES expense_payable(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  item_seq         INTEGER CHECK (item_seq IS NULL OR item_seq > 0),   -- the cuota number (its id changes with every plan version)
  amount           NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  payment_date     DATE NOT NULL,
  mp_account_id    UUID NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason           TEXT,
  idempotency_key  VARCHAR(100) NOT NULL UNIQUE,
  created_by       UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX expense_payable_mp_root_idx ON expense_payable_mp (purchase_root_id);
CREATE TABLE expense_payable_mp_settlement (
  id                       BIGSERIAL PRIMARY KEY,
  payment_id               BIGINT NOT NULL UNIQUE REFERENCES expense_payable_mp(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  source_id                VARCHAR(30) NOT NULL UNIQUE CHECK (source_id ~ '^[0-9]{1,20}$'),
  financial_operation_id   BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  movement_date            DATE NOT NULL,
  paid                     NUMERIC(15,2) NOT NULL CHECK (paid > 0),
  adjustment               NUMERIC(15,2) NOT NULL DEFAULT 0,   -- paid − loaded: what the cuota / the total moved
  idempotency_key          VARCHAR(100) NOT NULL UNIQUE,
  reason                   TEXT,
  result                   JSONB NOT NULL,
  created_by               UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE expense_payable_mp_annulment (
  id              BIGSERIAL PRIMARY KEY,
  payment_id      BIGINT NOT NULL UNIQUE REFERENCES expense_payable_mp(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason          TEXT NOT NULL,
  idempotency_key VARCHAR(100) NOT NULL UNIQUE,
  created_by      UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_expense_payable_mp_immutable BEFORE UPDATE OR DELETE ON expense_payable_mp
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_expense_payable_mp_settlement_immutable BEFORE UPDATE OR DELETE ON expense_payable_mp_settlement
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
CREATE TRIGGER trg_expense_payable_mp_annulment_immutable BEFORE UPDATE OR DELETE ON expense_payable_mp_annulment
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE expense_payable_mp ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_payable_mp_settlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_payable_mp_annulment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE expense_payable_mp, expense_payable_mp_settlement, expense_payable_mp_annulment FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE expense_payable_mp_id_seq, expense_payable_mp_settlement_id_seq, expense_payable_mp_annulment_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE expense_payable_mp, expense_payable_mp_settlement, expense_payable_mp_annulment TO authenticated;
CREATE POLICY expense_payable_mp_admin_select ON expense_payable_mp FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY expense_payable_mp_settlement_admin_select ON expense_payable_mp_settlement FOR SELECT USING (current_app_role() = 'ADMIN');
CREATE POLICY expense_payable_mp_annulment_admin_select ON expense_payable_mp_annulment FOR SELECT USING (current_app_role() = 'ADMIN');

-- what already waits for its movement on an expense (one cuota, or the whole expense)
CREATE FUNCTION expense_payable_mp_waiting(p_root UUID, p_seq INTEGER) RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(p.amount), 0) FROM expense_payable_mp p
   WHERE p.purchase_root_id = p_root AND (p_seq IS NULL OR p.item_seq = p_seq)
     AND NOT EXISTS (SELECT 1 FROM expense_payable_mp_settlement s WHERE s.payment_id = p.id)
     AND NOT EXISTS (SELECT 1 FROM expense_payable_mp_annulment a WHERE a.payment_id = p.id)
$$;
ALTER FUNCTION expense_payable_mp_waiting(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION expense_payable_mp_waiting(UUID, INTEGER) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION expense_payable_mp_waiting(UUID, INTEGER) TO authenticated;

-- ── 1. the payment, its movement still to come ──────────────────────────────
CREATE FUNCTION register_expense_payable_mp(p_purchase_root_id UUID, p_item_id BIGINT, p_amount NUMERIC, p_payment_date DATE,
                                            p_idempotency_key VARCHAR, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_prev    expense_payable_mp;
  v_payable UUID;
  v_cur     purchases;
  v_mp      UUID;
  v_ver     INTEGER;
  it        payment_plan_item;
  v_seq     INTEGER;
  v_open    NUMERIC;
  v_id      BIGINT;
  v_rsn     TEXT := nullif(btrim(p_reason), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('expense_payable_mp:' || coalesce(p_purchase_root_id::TEXT, ''), 0));
  SELECT * INTO v_prev FROM expense_payable_mp WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.purchase_root_id = p_purchase_root_id AND v_prev.amount = p_amount AND v_prev.payment_date = p_payment_date THEN
      RETURN jsonb_build_object('replayed', true, 'payment_id', v_prev.id, 'status', 'PENDIENTE_VINCULACION_MP');
    END IF;
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another payment';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) <> p_amount THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF p_payment_date IS NULL THEN RAISE EXCEPTION 'DATE_REQUIRED'; END IF;
  -- the pending expense without supplier (a supplier's debt is paid from its account: 0156)
  SELECT g.payable_id INTO v_payable FROM fin_expense_payables g WHERE g.purchase_root_id = p_purchase_root_id AND g.pending > 0;
  IF v_payable IS NULL THEN RAISE EXCEPTION 'NOTHING_PENDING: the expense has nothing left to pay'; END IF;
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = p_purchase_root_id) THEN RAISE EXCEPTION 'EXPENSE_ANNULLED: an annulled expense is not paid'; END IF;
  SELECT * INTO v_cur FROM purchases WHERE is_current AND supplier_id IS NULL AND paid_operation_id IS NULL AND purchase_chain_root(id) = p_purchase_root_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_PENDING_EXPENSE: the expense is not a pending expense without supplier'; END IF;
  SELECT id INTO v_mp FROM financial_account WHERE activo AND nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE';
  IF NOT FOUND THEN RAISE EXCEPTION 'MP_ACCOUNT_REQUIRED: the active Mercado Pago account is required'; END IF;
  PERFORM assert_period_open(p_payment_date);
  v_ver := payment_plan_current_version(p_purchase_root_id);
  IF p_item_id IS NOT NULL THEN
    SELECT * INTO it FROM payment_plan_item WHERE id = p_item_id;
    IF NOT FOUND OR it.purchase_root_id IS DISTINCT FROM p_purchase_root_id THEN RAISE EXCEPTION 'PLAN_ITEM_NOT_FOUND'; END IF;
    IF it.plan_version <> v_ver THEN RAISE EXCEPTION 'PLAN_ITEM_NOT_CURRENT: the plan was changed'; END IF;
    v_seq := it.seq;
    v_open := it.amount - payment_plan_item_covered(it.id) - expense_payable_mp_waiting(p_purchase_root_id, v_seq);
  ELSE
    IF EXISTS (SELECT 1 FROM payment_plan_item i WHERE i.purchase_root_id = p_purchase_root_id AND i.plan_version = v_ver) THEN
      RAISE EXCEPTION 'PLAN_ITEM_REQUIRED: an expense with a payment plan is paid cuota by cuota';
    END IF;
    v_open := expense_payable_amount(v_payable) - expense_payable_paid(v_payable) - expense_payable_mp_waiting(p_purchase_root_id, NULL);
  END IF;
  IF p_amount > v_open THEN
    RAISE EXCEPTION 'OVER_PAYMENT: what is open is % (counting what already waits for Mercado Pago) and the payment is %', greatest(v_open, 0), p_amount;
  END IF;
  INSERT INTO expense_payable_mp (purchase_root_id, payable_id, item_seq, amount, payment_date, mp_account_id, reason, idempotency_key, created_by)
  VALUES (p_purchase_root_id, v_payable, v_seq, p_amount, p_payment_date, v_mp, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('expense_payable_mp', v_id::TEXT, 'REGISTER_MP_PENDING',
          jsonb_build_object('purchase_root_id', p_purchase_root_id, 'payable_id', v_payable, 'item_id', p_item_id, 'seq', v_seq,
                             'amount', p_amount, 'payment_date', p_payment_date),
          coalesce(v_rsn, 'Pago con Mercado Pago, esperando su movimiento'), v_uid);
  RETURN jsonb_build_object('replayed', false, 'payment_id', v_id, 'status', 'PENDIENTE_VINCULACION_MP');
END $$;

-- ── 2. the payment meets its movement ───────────────────────────────────────
CREATE FUNCTION settle_expense_payable_mp(p_payment_id BIGINT, p_source_id TEXT, p_idempotency_key VARCHAR, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_p     expense_payable_mp;
  v_set   expense_payable_mp_settlement;
  v_out   RECORD;
  v_cur   purchases;
  it      payment_plan_item;
  v_ver   INTEGER;
  v_n     INTEGER;
  v_paid  NUMERIC(15,2);
  v_diff  NUMERIC(15,2);
  v_open  NUMERIC;
  v_total NUMERIC;
  v_net   NUMERIC;
  v_con   VARCHAR;
  v_rsn   TEXT;
  v_pay   JSONB;
  v_res   JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  IF coalesce(p_source_id, '') !~ '^[0-9]{1,20}$' THEN RAISE EXCEPTION 'INVALID_SOURCE_ID: a Mercado Pago operation number is required'; END IF;
  SELECT * INTO v_p FROM expense_payable_mp WHERE id = p_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('expense_payable_mp:' || v_p.purchase_root_id::TEXT, 0));
  SELECT * INTO v_set FROM expense_payable_mp_settlement WHERE payment_id = p_payment_id;
  IF FOUND THEN
    IF v_set.source_id = p_source_id THEN RETURN v_set.result || jsonb_build_object('replayed', true); END IF;
    RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_ALREADY_LINKED: the payment is linked to operation %', v_set.source_id;
  END IF;
  IF EXISTS (SELECT 1 FROM expense_payable_mp_annulment WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_ANNULLED: the payment was annulled';
  END IF;
  IF EXISTS (SELECT 1 FROM expense_payable_mp_settlement WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key was used for another link';
  END IF;
  -- what the movement paid (pay_pending_expense_mp checks the movement again: classified, applied, own account, destination)
  SELECT * INTO v_out FROM mp_outflow_resolve(p_source_id);
  IF v_out.mp_account_id IS DISTINCT FROM v_p.mp_account_id THEN RAISE EXCEPTION 'MP_ACCOUNT_MISMATCH: the movement belongs to another account'; END IF;
  v_paid := -v_out.gross_amount;   -- the comparable gross (ADR-020: fee / tax are separate charges)
  IF v_paid <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  v_diff := v_paid - v_p.amount;
  SELECT * INTO v_cur FROM purchases WHERE is_current AND purchase_chain_root(id) = v_p.purchase_root_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF v_p.item_seq IS NOT NULL THEN   -- its cuota in the plan in force (the id changes with each version; the number stays)
    v_ver := payment_plan_current_version(v_p.purchase_root_id);
    SELECT * INTO it FROM payment_plan_item WHERE purchase_root_id = v_p.purchase_root_id AND plan_version = v_ver AND seq = v_p.item_seq;
    IF NOT FOUND THEN RAISE EXCEPTION 'PLAN_ITEM_NOT_FOUND: cuota % is not in the plan any more', v_p.item_seq; END IF;
  END IF;

  -- the real amount: the cuota (or the expense) takes it; with a supplier invoice only a smaller payment (the rest stays to pay)
  IF v_diff <> 0 THEN
    IF v_cur.fiscal_document_id IS NOT NULL THEN
      IF v_diff > 0 THEN
        RAISE EXCEPTION 'MP_AMOUNT_ABOVE_INVOICE: the movement paid % and % was loaded: with an invoice its total does not change', v_paid, v_p.amount;
      END IF;
    ELSIF v_p.item_seq IS NOT NULL THEN
      SELECT max(i.seq) INTO v_n FROM payment_plan_item i WHERE i.purchase_root_id = v_p.purchase_root_id AND i.plan_version = v_ver;
      v_open := it.amount - payment_plan_item_covered(it.id);
      IF v_open + v_diff <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT: the cuota would be % after the difference', v_open + v_diff; END IF;
      PERFORM set_plan_item_amount(it.id, v_open + v_diff, p_idempotency_key || ':AJUSTE',
        'Cuota ' || it.seq || '/' || v_n || ': pagada con Mercado Pago (operación ' || p_source_id || ') por '
        || to_char(v_paid, 'FM999999999990.00') || ' (cargado ' || to_char(v_p.amount, 'FM999999999990.00') || ')');
      SELECT * INTO it FROM payment_plan_item
       WHERE purchase_root_id = v_p.purchase_root_id AND plan_version = payment_plan_current_version(v_p.purchase_root_id) AND seq = v_p.item_seq;
    ELSE
      v_total := v_cur.amount_total + v_diff;
      v_net := least(greatest(v_cur.amount_net + v_diff, 0), v_total);
      v_con := left(coalesce(nullif(btrim(v_cur.subcategory), ''),
                             (SELECT nullif(btrim(l.descripcion), '') FROM purchase_line l WHERE l.purchase_id = v_cur.id ORDER BY l.descripcion LIMIT 1),
                             nullif(btrim(v_cur.counterparty_name), ''), 'Gasto'), 100);
      PERFORM set_config('app.plan_item_amount', v_p.purchase_root_id::TEXT, true);
      PERFORM rectify_purchase_details(v_cur.id, v_con, v_cur.expense_category_id, v_cur.nature, v_cur.economic_date, NULL,
        v_cur.supplier_invoice_number, v_total, v_net,
        'Pagado con Mercado Pago (operación ' || p_source_id || ') por ' || to_char(v_paid, 'FM999999999990.00')
        || ' (cargado ' || to_char(v_p.amount, 'FM999999999990.00') || ')', NULL);
      PERFORM set_config('app.plan_item_amount', '', true);
    END IF;
  END IF;

  -- the money side: the outflow pays it (operation on the movement's date, posting, reconciliation, charges, classification)
  v_rsn := nullif(btrim(coalesce(p_reason, '')), '');
  v_pay := pay_pending_expense_mp(v_p.purchase_root_id, p_source_id, p_idempotency_key || ':PAGO', CASE WHEN v_p.item_seq IS NOT NULL THEN it.id END, v_rsn);
  v_res := jsonb_build_object('replayed', false, 'payment_id', v_p.id, 'purchase_root_id', v_p.purchase_root_id, 'seq', v_p.item_seq,
                              'source_id', p_source_id, 'financial_operation_id', (v_pay ->> 'financial_operation_id')::BIGINT,
                              'payment_date', v_p.payment_date, 'movement_date', v_out.occurred_date, 'amount', v_p.amount, 'paid', v_paid,
                              'adjustment', v_diff, 'fee', v_out.fee_amount, 'tax', v_out.tax_amount, 'pending', (v_pay ->> 'pending')::NUMERIC,
                              'status', 'VINCULADO');
  INSERT INTO expense_payable_mp_settlement (payment_id, source_id, financial_operation_id, movement_date, paid, adjustment, idempotency_key, reason, result, created_by)
  VALUES (v_p.id, p_source_id, (v_pay ->> 'financial_operation_id')::BIGINT, v_out.occurred_date, v_paid, v_diff, p_idempotency_key, v_rsn, v_res, v_uid);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('expense_payable_mp', v_p.id::TEXT, 'SETTLE_MP', v_res,
          coalesce(v_rsn, 'Pago con Mercado Pago vinculado a su movimiento (operación ' || p_source_id || ')'), v_uid);
  RETURN v_res;
END $$;

-- ── 3. a payment loaded twice: annulled while it waits ──────────────────────
CREATE FUNCTION annul_expense_payable_mp(p_payment_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_p    expense_payable_mp;
  v_prev expense_payable_mp_annulment;
  v_id   BIGINT;
  v_rsn  TEXT := nullif(btrim(p_reason), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  SELECT * INTO v_p FROM expense_payable_mp WHERE id = p_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('expense_payable_mp:' || v_p.purchase_root_id::TEXT, 0));
  SELECT * INTO v_prev FROM expense_payable_mp_annulment WHERE payment_id = p_payment_id;
  IF FOUND THEN
    IF v_prev.idempotency_key = p_idempotency_key THEN RETURN jsonb_build_object('replayed', true, 'payment_id', p_payment_id, 'annulment_id', v_prev.id); END IF;
    RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_ANNULLED: the payment was already annulled';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED: say why it is annulled'; END IF;
  IF EXISTS (SELECT 1 FROM expense_payable_mp_settlement WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'EXPENSE_PAYMENT_MP_LINKED: the payment is already linked to its Mercado Pago movement';
  END IF;
  INSERT INTO expense_payable_mp_annulment (payment_id, reason, idempotency_key, created_by)
  VALUES (v_p.id, v_rsn, p_idempotency_key, v_uid)
  RETURNING id INTO v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('expense_payable_mp', v_p.id::TEXT, 'ANNUL', jsonb_build_object('amount', v_p.amount, 'purchase_root_id', v_p.purchase_root_id, 'seq', v_p.item_seq,
          'annulment_id', v_id), v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'payment_id', v_p.id, 'annulment_id', v_id);
END $$;

ALTER FUNCTION register_expense_payable_mp(UUID, BIGINT, NUMERIC, DATE, VARCHAR, TEXT) OWNER TO postgres;
ALTER FUNCTION settle_expense_payable_mp(BIGINT, TEXT, VARCHAR, TEXT) OWNER TO postgres;
ALTER FUNCTION annul_expense_payable_mp(BIGINT, TEXT, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION register_expense_payable_mp(UUID, BIGINT, NUMERIC, DATE, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION settle_expense_payable_mp(BIGINT, TEXT, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION annul_expense_payable_mp(BIGINT, TEXT, VARCHAR) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION register_expense_payable_mp(UUID, BIGINT, NUMERIC, DATE, VARCHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION settle_expense_payable_mp(BIGINT, TEXT, VARCHAR, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION annul_expense_payable_mp(BIGINT, TEXT, VARCHAR) TO authenticated;

-- ── 4. what waits, what was linked, and the outflows it could be ────────────
CREATE VIEW fin_expense_payable_mp_link WITH (security_invoker = true) AS
  SELECT p.id AS payment_id, p.purchase_root_id, p.payable_id, p.item_seq, ci.id AS item_id, pl.n_items,
         left(coalesce(nullif(btrim(pc.subcategory), ''), nullif(btrim(pc.counterparty_name), ''), 'Gasto'), 100) AS concept,
         p.amount, p.payment_date, p.reason, p.created_at,
         CASE WHEN st.id IS NULL THEN 'PENDIENTE_VINCULACION_MP' ELSE 'VINCULADO' END AS status,
         st.source_id, st.movement_date, st.financial_operation_id, st.paid, st.adjustment, st.created_at AS linked_at,
         (CURRENT_DATE - p.payment_date) AS age_days,
         CASE WHEN st.id IS NULL THEN
           (SELECT coalesce(jsonb_agg(jsonb_build_object('source_id', v.source_id, 'date', v.business_date, 'amount', v.economic_amount,
                                                         'difference', v.economic_amount - p.amount, 'suggested', abs(v.economic_amount - p.amount) <= 1.00)
                                      ORDER BY abs(v.economic_amount - p.amount), abs(v.business_date - p.payment_date), v.source_id), '[]'::jsonb)
              FROM fin_mp_pending_classification v
             WHERE v.direction = 'OUT' AND v.status = 'PENDING' AND abs(v.business_date - p.payment_date) <= 1)
         END AS candidates
    FROM expense_payable_mp p
    LEFT JOIN expense_payable_mp_settlement st ON st.payment_id = p.id
    LEFT JOIN LATERAL (SELECT x.* FROM purchases x WHERE x.is_current AND purchase_chain_root(x.id) = p.purchase_root_id LIMIT 1) pc ON true
    LEFT JOIN LATERAL (SELECT payment_plan_current_version(p.purchase_root_id) AS ver) cv ON true
    LEFT JOIN LATERAL (SELECT i.id FROM payment_plan_item i WHERE i.purchase_root_id = p.purchase_root_id AND i.plan_version = cv.ver AND i.seq = p.item_seq) ci ON true
    LEFT JOIN LATERAL (SELECT max(i.seq) AS n_items FROM payment_plan_item i WHERE i.purchase_root_id = p.purchase_root_id AND i.plan_version = cv.ver) pl ON true
   WHERE NOT EXISTS (SELECT 1 FROM expense_payable_mp_annulment an WHERE an.payment_id = p.id);
ALTER VIEW fin_expense_payable_mp_link OWNER TO postgres;
REVOKE ALL ON fin_expense_payable_mp_link FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON fin_expense_payable_mp_link TO authenticated;
