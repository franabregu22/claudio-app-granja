-- ============================================================================
-- TARGET V1 — 0175 COBROS ANULADOS FUERA DE TODAS LAS OPERACIONES (owner 2026-12-24)
--
--   Owner 2026-12-24: «no quiero datos repetidos, no quiero que un movimiento se netee con otro. que desaparezca y listo. que quede el
--   historial de los eliminados en la solapa cobros de pedidos».
--   fin_operation_list (the 0166 body, same signature, ACL kept by CREATE OR REPLACE; [0175] marks the lines): a cash or bank
--   collection annulled or rectified with 0108 (collection_reversal) is not a row of Todas las operaciones, nor is its reversal —
--   as [0165] already does for a reversed expense payment. The pair nets to zero: balances, totals and the P&L are untouched.
--   A rectified collection keeps its replacement collection (an ordinary row). The history stays in Cobros de pedidos
--   (fin_customer_collections, unchanged).
--   Todas las operaciones como el Excel del owner (2026-12-24):
--   · operation_note + set_operation_note(root, operation, nota) (DEFINER, ADMIN): one free comment per expense (its root) or per
--     operation (a row without expense), audited (SET_NOTE); the row carries it as 'comentario'.
--   · expense_paid_edit + edit_paid_expense(purchase, date, amount, reason, key) (DEFINER, ADMIN): the date / amount of a PAID expense
--     without supplier — its single cash / bank payment reversed, the expense rectified, paid again from the same account, one
--     transaction, audited (EDIT_PAID_EXPENSE); the old payment and its reversal are not rows ([0165]).
--   · fin_operation_list: also 'comentario' and 'collection_id' (a cobro row: its collection, corrected from the row with 0108).
--   SECURITY DEFINER set 246 → 248.
-- ============================================================================

-- ── 2. the comment of a row (owner 2026-12-24): one free note per expense (its root) or per operation, audited ─────────────
CREATE TABLE operation_note (
  id                BIGSERIAL PRIMARY KEY,
  purchase_root_id  UUID   UNIQUE REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  operation_id      BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  nota              TEXT   NOT NULL CHECK (btrim(nota) <> '' AND length(nota) <= 500),
  updated_by        UUID   REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_operation_note_one_key CHECK ((purchase_root_id IS NULL) <> (operation_id IS NULL))
);
ALTER TABLE operation_note OWNER TO postgres;
ALTER TABLE operation_note ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE operation_note FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE operation_note TO authenticated;
REVOKE ALL ON SEQUENCE operation_note_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY operation_note_admin_select ON operation_note FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

-- set_operation_note: exactly one key (the expense root of the row, or its operation when it has no expense); an empty note removes it
CREATE FUNCTION set_operation_note(p_purchase_root_id UUID, p_operation_id BIGINT, p_nota TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_nota TEXT := nullif(btrim(p_nota), '');
  v_old  operation_note;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF (p_purchase_root_id IS NULL) = (p_operation_id IS NULL) THEN RAISE EXCEPTION 'NOTE_KEY_REQUIRED: exactly one of expense or operation'; END IF;
  IF length(v_nota) > 500 THEN RAISE EXCEPTION 'NOTE_TOO_LONG: up to 500 characters'; END IF;
  IF p_purchase_root_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchases WHERE id = p_purchase_root_id AND purchase_chain_root(id) = id) THEN
    RAISE EXCEPTION 'PURCHASE_NOT_FOUND';
  END IF;
  IF p_operation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM financial_operation WHERE id = p_operation_id) THEN RAISE EXCEPTION 'OPERATION_NOT_FOUND'; END IF;
  SELECT * INTO v_old FROM operation_note
   WHERE (p_purchase_root_id IS NOT NULL AND purchase_root_id = p_purchase_root_id) OR (p_operation_id IS NOT NULL AND operation_id = p_operation_id) FOR UPDATE;
  IF v_old.nota IS NOT DISTINCT FROM v_nota THEN RETURN jsonb_build_object('changed', false, 'nota', v_nota); END IF;
  IF v_nota IS NULL THEN
    DELETE FROM operation_note WHERE id = v_old.id;
  ELSIF v_old.id IS NULL THEN
    INSERT INTO operation_note (purchase_root_id, operation_id, nota, updated_by) VALUES (p_purchase_root_id, p_operation_id, v_nota, v_uid);
  ELSE
    UPDATE operation_note SET nota = v_nota, updated_by = v_uid, updated_at = now() WHERE id = v_old.id;
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES (CASE WHEN p_purchase_root_id IS NOT NULL THEN 'purchases' ELSE 'financial_operation' END,
          coalesce(p_purchase_root_id::TEXT, p_operation_id::TEXT), 'SET_NOTE',
          jsonb_build_object('nota', v_old.nota), jsonb_build_object('nota', v_nota), 'Comentario en Todas las operaciones', v_uid);
  RETURN jsonb_build_object('changed', true, 'nota', v_nota);
END $$;
ALTER FUNCTION set_operation_note(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_operation_note(UUID, BIGINT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_operation_note(UUID, BIGINT, TEXT) TO authenticated;

-- ── 3. date / amount of a PAID expense without supplier (owner 2026-12-24: «como en el Excel») ─────────────────────────────
-- In ONE transaction: its single cash / bank payment is reversed (reverse_expense_payment: every «Revertir pago» guard — never
-- Mercado Pago, not bank-matched, not in a payment plan, period open), the expense is rectified with the new date / amount
-- (rectify_purchase_details, audited, a new version) and paid again from the same account (pay_pending_expense). Paid at
-- registration: the payment takes the new date too; paid later (a pending expense paid once): it keeps its payment date. The old
-- payment and its reversal are not rows of Todas las operaciones ([0165]); the account moves by the difference.
CREATE TABLE expense_paid_edit (
  id                     BIGSERIAL PRIMARY KEY,
  purchase_root_id       UUID NOT NULL REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  old_operation_id       BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_id            BIGINT NOT NULL UNIQUE REFERENCES expense_payment_reversal(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  new_operation_id       BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_account_id   UUID NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  old_amount             NUMERIC(15,2) NOT NULL CHECK (old_amount > 0),
  new_amount             NUMERIC(15,2) NOT NULL CHECK (new_amount > 0),
  old_date               DATE NOT NULL,
  new_date               DATE NOT NULL,
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  reason                 TEXT NOT NULL CHECK (btrim(reason) <> ''),
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_expense_paid_edit_root ON expense_paid_edit(purchase_root_id);
ALTER TABLE expense_paid_edit OWNER TO postgres;
ALTER TABLE expense_paid_edit ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_expense_paid_edit_immutable BEFORE UPDATE OR DELETE ON expense_paid_edit
  FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE expense_paid_edit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE expense_paid_edit TO authenticated;
REVOKE ALL ON SEQUENCE expense_paid_edit_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY expense_paid_edit_admin_select ON expense_paid_edit FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE FUNCTION edit_paid_expense(p_purchase_id UUID, p_economic_date DATE, p_amount NUMERIC, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_rsn    TEXT := nullif(btrim(p_reason), '');
  v_today  DATE := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE;
  v_prev   expense_paid_edit;
  v_cur    purchases;
  v_root   UUID;
  v_op     BIGINT;
  v_post   financial_posting;
  v_type   TEXT;
  v_pdate  DATE;
  v_rev    JSONB;
  v_new    purchases;
  v_pay    JSONB;
  v_row    expense_paid_edit;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR length(p_idempotency_key) > 90 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 90 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('expense_paid_edit:' || p_idempotency_key, 0));
  SELECT * INTO v_prev FROM expense_paid_edit WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_prev.new_amount IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    RETURN jsonb_build_object('replayed', true, 'edit_id', v_prev.id, 'new_operation_id', v_prev.new_operation_id);
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF p_economic_date IS NULL THEN RAISE EXCEPTION 'DATE_REQUIRED'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;

  SELECT * INTO v_cur FROM purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF NOT v_cur.is_current THEN RAISE EXCEPTION 'PURCHASE_SUPERSEDED: use the current version'; END IF;
  IF v_cur.supplier_id IS NOT NULL THEN RAISE EXCEPTION 'SUPPLIER_EXPENSE: a supplier invoice is corrected in its own circuit'; END IF;
  IF v_cur.fiscal_document_id IS NOT NULL AND p_amount <> v_cur.amount_total THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_LOCKED: the amount of an expense with its fiscal document is a fiscal record (correct it with a credit or debit note)';
  END IF;
  IF p_amount = v_cur.amount_total AND p_economic_date = v_cur.economic_date THEN RAISE EXCEPTION 'NOTHING_TO_RECTIFY'; END IF;
  v_root := purchase_chain_root(v_cur.id);

  -- the single payment in force: paid at registration, or the one payment of a fully paid pending expense
  IF v_cur.paid_operation_id IS NOT NULL THEN
    v_op := v_cur.paid_operation_id;
  ELSE
    SELECT min(p.financial_operation_id) INTO v_op FROM expense_payable_payment p JOIN expense_payable e ON e.id = p.payable_id
     WHERE e.purchase_root_id = v_root AND NOT EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.expense_payable_payment_id = p.id)
    HAVING count(*) = 1 AND sum(p.amount) = v_cur.amount_total;
    IF v_op IS NULL THEN RAISE EXCEPTION 'PAID_EXPENSE_EDIT_NOT_APPLICABLE: the expense is not paid with exactly one cash or bank payment'; END IF;
  END IF;
  SELECT * INTO v_post FROM financial_posting WHERE financial_operation_id = v_op ORDER BY id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;
  SELECT account_type::TEXT INTO v_type FROM financial_account WHERE id = v_post.financial_account_id;
  v_pdate := CASE WHEN v_cur.paid_operation_id IS NOT NULL THEN p_economic_date ELSE v_post.effective_date END;
  IF v_pdate > v_today THEN RAISE EXCEPTION 'FUTURE_DATE: a payment cannot be dated after today'; END IF;

  v_rev := reverse_expense_payment(v_cur.id, v_op, v_rsn, 'EDITPAID:' || p_idempotency_key);
  SELECT * INTO v_new FROM purchases WHERE purchase_chain_root(id) = v_root AND is_current;
  PERFORM rectify_purchase_details(v_new.id, v_new.subcategory, v_new.expense_category_id, v_new.nature, p_economic_date, NULL, NULL,
                                   p_amount, CASE WHEN v_new.amount_net = v_new.amount_total THEN p_amount ELSE least(v_new.amount_net, p_amount) END,
                                   v_rsn, NULL);
  v_pay := pay_pending_expense((v_rev ->> 'payable_id')::UUID, p_amount, v_pdate, v_post.financial_account_id,
                               (CASE WHEN v_type = 'CASH' THEN 'CASH' ELSE 'TRANSFER' END)::payment_method, 'EDITPAID:' || p_idempotency_key, v_rsn);

  INSERT INTO expense_paid_edit (purchase_root_id, old_operation_id, reversal_id, new_operation_id, financial_account_id, old_amount, new_amount,
         old_date, new_date, idempotency_key, reason, created_by)
  VALUES (v_root, v_op, (v_rev ->> 'reversal_id')::BIGINT, (v_pay ->> 'financial_operation_id')::BIGINT, v_post.financial_account_id,
          -v_post.signed_amount, p_amount, v_cur.economic_date, p_economic_date, p_idempotency_key, v_rsn, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('purchases', v_root::TEXT, 'EDIT_PAID_EXPENSE',
          jsonb_build_object('economic_date', v_cur.economic_date, 'amount_total', v_cur.amount_total, 'payment_operation_id', v_op, 'payment_date', v_post.effective_date),
          jsonb_build_object('economic_date', p_economic_date, 'amount_total', p_amount, 'payment_operation_id', v_row.new_operation_id, 'payment_date', v_pdate,
                             'edit_id', v_row.id),
          v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'edit_id', v_row.id, 'new_operation_id', v_row.new_operation_id);
END $$;
ALTER FUNCTION edit_paid_expense(UUID, DATE, NUMERIC, TEXT, VARCHAR) OWNER TO postgres;
REVOKE ALL ON FUNCTION edit_paid_expense(UUID, DATE, NUMERIC, TEXT, VARCHAR) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION edit_paid_expense(UUID, DATE, NUMERIC, TEXT, VARCHAR) TO authenticated;

-- ── 4. fin_operation_list ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fin_operation_list(
  p_from        DATE    DEFAULT NULL,
  p_to          DATE    DEFAULT NULL,
  p_tipo        TEXT    DEFAULT NULL,
  p_account_id  UUID    DEFAULT NULL,
  p_sin_cuenta  BOOLEAN DEFAULT false,
  p_estado      TEXT    DEFAULT NULL,
  p_group_id    UUID    DEFAULT NULL,
  p_category_id UUID    DEFAULT NULL,
  p_nature      TEXT    DEFAULT NULL,
  p_supplier_id UUID    DEFAULT NULL,
  p_search      TEXT    DEFAULT NULL,
  p_amount      NUMERIC DEFAULT NULL,
  p_order       TEXT    DEFAULT 'FECHA',
  p_focus       TEXT    DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0,
  p_tag_id      UUID    DEFAULT NULL,    -- [0127] only the rows of expenses with this tag
  p_sin_etiqueta BOOLEAN DEFAULT false,  -- [0127] only the rows of expenses WITHOUT a tag
  p_comprobante TEXT    DEFAULT NULL,    -- [0137] 'CON': rows of expenses with an invoice number or a file; 'SIN': rows of expenses with neither
  p_pay_from    DATE    DEFAULT NULL,    -- [0153] «Fecha pago» from: only rows paid / collected / done on or after it
  p_pay_to      DATE    DEFAULT NULL     -- [0153] «Fecha pago» to
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_search TEXT := nullif(btrim(p_search), '');
  v_like   TEXT;
  v_amount NUMERIC := abs(p_amount);
  v_focus  TEXT := nullif(btrim(p_focus), '');
  v_mp     UUID;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'INVALID_LIMIT: 1 to 100'; END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN RAISE EXCEPTION 'INVALID_OFFSET'; END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;
  IF p_pay_from IS NOT NULL AND p_pay_to IS NOT NULL AND p_pay_from > p_pay_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;   -- [0153]
  IF p_tipo IS NOT NULL AND p_tipo NOT IN ('INGRESO', 'EGRESO', 'TRANSFERENCIA') THEN RAISE EXCEPTION 'INVALID_TIPO'; END IF;
  IF p_estado IS NOT NULL AND p_estado NOT IN ('PENDIENTE', 'COMPLETADA', 'POR_REVISAR') THEN RAISE EXCEPTION 'INVALID_ESTADO'; END IF;
  IF p_nature IS NOT NULL AND p_nature NOT IN ('OPERATING', 'REINVESTMENT', 'INVESTMENT') THEN RAISE EXCEPTION 'INVALID_NATURE'; END IF;
  IF coalesce(p_order, 'FECHA') NOT IN ('FECHA', 'CARGA') THEN RAISE EXCEPTION 'INVALID_ORDER'; END IF;
  IF p_comprobante IS NOT NULL AND p_comprobante NOT IN ('CON', 'SIN') THEN RAISE EXCEPTION 'INVALID_COMPROBANTE'; END IF;
  IF length(v_search) > 100 OR length(v_focus) > 120 THEN RAISE EXCEPTION 'INVALID_SEARCH: too long'; END IF;
  v_like := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  SELECT id INTO v_mp FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE';

  RETURN (
  WITH cur AS MATERIALIZED (
    -- the current version of every purchase, by chain root (few rows: the chain is resolved once here)
    SELECT pu.id, purchase_chain_root(pu.id) AS root, pu.supplier_id, pu.expense_category_id, pu.nature::TEXT AS nature, pu.subcategory,
           pu.counterparty_name, pu.amount_total, pu.economic_date, pu.created_at, pu.supplier_invoice_number, pu.fiscal_document_id
      FROM purchases pu WHERE pu.is_current
  ), comp AS MATERIALIZED (
    -- [0137] the expenses (by root) with an invoice / receipt: the invoice number or a file (ERP upload or WhatsApp) of the version in
    -- force or of the original one — what the column «Factura / comprobante» shows
    SELECT c.root FROM cur c
     WHERE p_comprobante IS NOT NULL
       AND (nullif(btrim(c.supplier_invoice_number), '') IS NOT NULL
         OR EXISTS (SELECT 1 FROM purchases r WHERE r.id = c.root AND nullif(btrim(r.supplier_invoice_number), '') IS NOT NULL)
         OR EXISTS (SELECT 1 FROM purchase_attachment pa WHERE pa.purchase_id IN (c.id, c.root))
         OR EXISTS (SELECT 1 FROM document_link dl WHERE dl.target_kind = 'PURCHASE' AND dl.target_id IN (c.id::TEXT, c.root::TEXT)))
  ), lk AS MATERIALIZED (
    -- the expense / invoice an operation belongs to, from the recorded links only (first by link kind, then by root)
    SELECT DISTINCT ON (x.op) x.op, x.root FROM (
      SELECT c.paid_operation_id AS op, c.root, 1 AS prio FROM (SELECT p.paid_operation_id, cu.root FROM purchases p JOIN cur cu ON cu.id = p.id WHERE p.paid_operation_id IS NOT NULL) c
      UNION ALL SELECT ep.financial_operation_id, e.purchase_root_id, 2 FROM expense_payable_payment ep JOIN expense_payable e ON e.id = ep.payable_id
      UNION ALL SELECT a.financial_operation_id, a.purchase_root_id, 3 FROM purchase_payment_allocation a WHERE a.financial_operation_id IS NOT NULL
      UNION ALL SELECT ev.financial_operation_id, a.purchase_root_id, 4 FROM financial_instrument_event ev
                  JOIN purchase_payment_allocation a ON a.financial_instrument_id = ev.financial_instrument_id WHERE ev.financial_operation_id IS NOT NULL
      UNION ALL SELECT s.financial_operation_id, s.purchase_root_id, 5 FROM purchase_mp_settlement s WHERE s.financial_operation_id IS NOT NULL
    ) x ORDER BY x.op, x.prio, x.root
  ), rectif AS MATERIALIZED (
    -- [0165] owner 2026-12-17: what was undone is not a row (the list says «Rectificado»; the detail stays in the history) —
    -- a reversed payment of an expense and its reversal; a partner withdrawal / aporte annulled IN FULL and its compensations
    -- (a partial annulment keeps its rows: the money still moved). Balances are untouched: each pair nets to zero.
    SELECT r.payment_operation_id AS op FROM expense_payment_reversal r
    UNION ALL SELECT r.reversal_operation_id FROM expense_payment_reversal r
    UNION ALL SELECT x.financial_operation_id FROM management_event e
                JOIN management_event x ON x.id = e.id OR x.compensates_event_id = e.id
               WHERE e.compensates_event_id IS NULL AND e.financial_operation_id IS NOT NULL AND x.financial_operation_id IS NOT NULL
                 AND e.amount <= (SELECT coalesce(sum(c.amount), 0) FROM management_event c WHERE c.compensates_event_id = e.id)
    -- [0175] owner 2026-12-24: an annulled / rectified cash or bank collection (0108) is not a row — the collection and its reversal
    -- (the history stays in Cobros de pedidos; a rectified collection keeps its replacement, an ordinary collection row)
    UNION ALL SELECT o.id FROM collection_reversal cr
                JOIN financial_operation o ON o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = cr.collection_id::TEXT
    UNION ALL SELECT cr.reversal_operation_id FROM collection_reversal cr
  ), ops AS MATERIALIZED (
    SELECT o.id, o.effective_date, o.created_at, o.operation_type::TEXT AS operation_type, o.external_ref, o.reason, o.source_entity_type,
           o.source_entity_id, c.kind, c.label, pa.total, pa.has_in, pa.has_out,
           CASE WHEN o.operation_type::TEXT = 'TRANSFER' OR (pa.has_in AND pa.has_out AND pa.total = 0) THEN 'TRANSFERENCIA'
                WHEN pa.total > 0 THEN 'INGRESO' ELSE 'EGRESO' END AS tipo,
           lk.root,
           CASE WHEN o.operation_type::TEXT = 'SUPPLIER_PAYMENT' THEN sp.id END AS payee,
           concat_ws(' ', sp.nombre, cl.nombre, pu.subcategory, pu.counterparty_name, ie.nm, al.nm) AS names
      FROM financial_operation o
     CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c
     CROSS JOIN LATERAL (SELECT sum(p.signed_amount) AS total, bool_or(p.signed_amount > 0) AS has_in, bool_or(p.signed_amount < 0) AS has_out
                           FROM financial_posting p WHERE p.financial_operation_id = o.id) pa
      LEFT JOIN lk ON lk.op = o.id
      LEFT JOIN suppliers sp ON o.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND sp.id::TEXT = o.source_entity_id
      LEFT JOIN collections co ON o.source_entity_type = 'collections' AND co.id::TEXT = o.source_entity_id
      LEFT JOIN clients cl ON cl.id = co.cliente_id
      LEFT JOIN LATERAL (SELECT x.subcategory, x.counterparty_name FROM purchases x WHERE x.paid_operation_id = o.id AND x.is_current LIMIT 1) pu ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', i.cheque_number, s2.nombre, c2.nombre), ' ') AS nm FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                           LEFT JOIN suppliers s2 ON s2.id = i.supplier_id LEFT JOIN clients c2 ON c2.id = i.cliente_id WHERE ev.financial_operation_id = o.id) ie ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', s3.nombre, r.supplier_invoice_number), ' ') AS nm FROM purchase_payment_allocation x
                           JOIN purchases r ON r.id = x.purchase_root_id LEFT JOIN suppliers s3 ON s3.id = r.supplier_id WHERE x.financial_operation_id = o.id) al ON true
     WHERE pa.total IS NOT NULL
       -- [0132] a CLASSIFIED Mercado Pago outflow: its provisional («pendiente de clasificar») and its release («salida clasificada») are
       -- bookkeeping that nets to zero (ADR-021) — only the classified operation (and its tax) is a movement of the list
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = o.id
                          AND EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.pending_id = mpo.id))
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.reversal_operation_id = o.id)
       -- [0144] a payment date change is not a movement: the replaced payment and its reversal are not rows (the new payment is)
       AND NOT EXISTS (SELECT 1 FROM expense_payment_date_change dc WHERE dc.old_operation_id = o.id OR dc.reversal_operation_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM rectif x WHERE x.op = o.id)   -- [0165]
  ), pend_exp AS MATERIALIZED (
    SELECT e.payable_id, e.purchase_root_id, e.economic_date, e.concept, e.counterparty_name, e.category_name, e.pending, e.amount, e.paid, e.due_date,
           e.planned_date, e.created_at, e.created_by
      FROM fin_expense_payables e WHERE e.pending > 0
  ), pend_cuota AS MATERIALIZED (
    -- [0166] owner 2026-12-17: a pending expense paid in cuotas is one row per open cuota, on its due date (the plan's own rows,
    -- the rule of fin_payables_due, for the pending expenses only: the open cuotas always add up to what is open — a lower total is
    -- taken from the last cuotas, a later increase no cuota carries yet is its DIFERENCIA row)
    WITH it AS (
      SELECT e.purchase_root_id, e.pending, i.id AS item_id, i.seq, i.due_date, greatest(i.amount - payment_plan_item_covered(i.id), 0) AS item_open,
             max(i.seq) OVER (PARTITION BY i.purchase_root_id) AS n_items
        FROM pend_exp e JOIN payment_plan_item i ON i.purchase_root_id = e.purchase_root_id AND i.plan_version = payment_plan_current_version(e.purchase_root_id)
    ), tr AS (
      SELECT it.*, sum(item_open) OVER (PARTITION BY purchase_root_id) AS items_open,
             coalesce(sum(item_open) OVER (PARTITION BY purchase_root_id ORDER BY seq DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS open_after
        FROM it
    )
    SELECT t.purchase_root_id, t.item_id, t.seq, t.n_items, t.due_date,
           t.item_open - least(t.item_open, greatest(t.items_open - t.pending - t.open_after, 0)) AS amount,
           CASE WHEN t.n_items > 1 THEN 'CUOTA' ELSE 'PAGO' END AS row_kind
      FROM tr t WHERE t.item_open - least(t.item_open, greatest(t.items_open - t.pending - t.open_after, 0)) > 0
    UNION ALL
    SELECT DISTINCT t.purchase_root_id, NULL::BIGINT, NULL::INTEGER, NULL::INTEGER, NULL::DATE, t.pending - t.items_open, 'DIFERENCIA'
      FROM tr t WHERE t.pending - t.items_open > 0
  ), pend_inv AS MATERIALIZED (
    SELECT f.purchase_id, f.purchase_root_id, f.supplier_id, f.supplier_name, f.supplier_invoice_number, f.economic_date, f.amount_total, f.scheduled, f.debited,
           f.other_payments, f.amount_total - f.debited - f.other_payments AS unpaid, f.due_date, f.planned_date,
           (SELECT pu.created_at FROM purchases pu WHERE pu.id = f.purchase_root_id) AS created_at,
           (SELECT c.subcategory FROM cur c WHERE c.id = f.purchase_id) AS concept
      FROM fin_purchase_payment_status f WHERE f.amount_total - f.debited - f.other_payments > 0
  ), mp_pend AS MATERIALIZED (
    -- paid with Mercado Pago, its movement not linked yet (no settlement)
    SELECT l.purchase_root_id, l.mp_account_id, l.created_at, c.id AS purchase_id, c.economic_date, c.amount_total, c.subcategory, c.counterparty_name
      FROM purchase_mp_link l JOIN cur c ON c.root = l.purchase_root_id
     WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = l.purchase_root_id)   -- [0142] annulled: not waiting
  ), u AS (
    SELECT 'OP:' || o.id AS row_key, 'OP' AS row_kind, o.effective_date AS d, o.created_at AS ca, o.tipo,
           CASE WHEN o.tipo = 'INGRESO' THEN o.total ELSE -abs(CASE WHEN o.tipo = 'TRANSFERENCIA' THEN (SELECT sum(p.signed_amount) FILTER (WHERE p.signed_amount > 0) FROM financial_posting p WHERE p.financial_operation_id = o.id) ELSE o.total END) END AS amount,
           'COMPLETADA' AS estado, NULL::TEXT AS concepto, o.label AS detalle,
           (SELECT array_agg(DISTINCT p.financial_account_id) FROM financial_posting p WHERE p.financial_operation_id = o.id) AS accounts,
           o.id AS op_id, NULL::UUID AS ref_uuid, NULL::BIGINT AS ref_id,
           concat_ws(' ', o.names, o.label, o.reason, o.external_ref) AS hay,
           o.root, coalesce(c.supplier_id, o.payee) AS supplier_id,
           -- [0133] a partner withdrawal: its socio is its subcategory (group «Retiros de socios»)
           coalesce(c.expense_category_id, (SELECT me.socio_category_id FROM management_event me WHERE me.financial_operation_id = o.id LIMIT 1)) AS category_id,
           c.nature, false AS informativo
      FROM ops o LEFT JOIN cur c ON c.root = o.root
    UNION ALL
    SELECT 'GASTO:' || e.payable_id, 'GASTO', e.economic_date, e.created_at, 'EGRESO', -e.pending, 'PENDIENTE', coalesce(e.concept, e.counterparty_name, 'Gasto a pagar'),
           'Gasto pendiente de pago' || CASE WHEN e.paid > 0 THEN ' (resto)' ELSE '' END, NULL::UUID[], NULL::BIGINT, e.payable_id, NULL::BIGINT,
           concat_ws(' ', e.concept, e.counterparty_name, e.category_name),
           e.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_exp e LEFT JOIN cur c ON c.root = e.purchase_root_id
     WHERE NOT EXISTS (SELECT 1 FROM pend_cuota q WHERE q.purchase_root_id = e.purchase_root_id)   -- [0166] in cuotas: its cuotas
    UNION ALL
    -- [0166] each open cuota of a pending expense paid in cuotas: its due date, what is open in it; ref_id = the cuota (payable by itself)
    SELECT 'GASTO:' || e.payable_id || ':' || coalesce(q.item_id::TEXT, 'DIF'), 'GASTO', coalesce(q.due_date, e.economic_date), e.created_at, 'EGRESO', -q.amount, 'PENDIENTE',
           coalesce(e.concept, e.counterparty_name, 'Gasto a pagar')
             || CASE q.row_kind WHEN 'CUOTA' THEN ' · Cuota ' || q.seq || '/' || q.n_items WHEN 'DIFERENCIA' THEN ' · diferencia sin cuota' ELSE '' END,
           CASE q.row_kind WHEN 'DIFERENCIA' THEN 'Aumento del total sin cuota asignada (Ajustar plan)' ELSE 'Cuota pendiente de pago' END,
           NULL::UUID[], NULL::BIGINT, e.payable_id, q.item_id,
           concat_ws(' ', e.concept, e.counterparty_name, e.category_name),
           e.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_cuota q JOIN pend_exp e ON e.purchase_root_id = q.purchase_root_id LEFT JOIN cur c ON c.root = e.purchase_root_id
    UNION ALL
    SELECT 'FACTURA:' || f.purchase_root_id, 'FACTURA', f.economic_date, f.created_at, 'EGRESO', -f.unpaid, 'PENDIENTE',
           coalesce(f.concept, f.supplier_name) || coalesce(' · Factura ' || f.supplier_invoice_number, ''),
           'Factura de proveedor pendiente' || CASE WHEN f.scheduled > 0 THEN ' · con cheques por debitar' ELSE '' END, NULL::UUID[], NULL::BIGINT, f.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', f.supplier_name, f.supplier_invoice_number, f.concept),
           f.purchase_root_id, f.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_inv f LEFT JOIN cur c ON c.root = f.purchase_root_id
    UNION ALL
    SELECT 'CHEQUE:' || i.id, 'CHEQUE', coalesce(i.maturity_date, i.issued_date), i.created_at, 'EGRESO', -i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, ''),
           'Cheque propio por debitar', ARRAY[i.bank_account_id], NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, s.nombre), NULL::UUID, i.supplier_id, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.direction::TEXT = 'ISSUED' AND i.estado::TEXT = 'ISSUED'
       AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)
    UNION ALL
    SELECT 'CHEQUE_RECIBIDO:' || i.id, 'CHEQUE_RECIBIDO', coalesce(i.maturity_date, i.received_date), i.created_at, 'INGRESO', i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || coalesce(' · ' || cl.nombre, ''),
           CASE i.estado::TEXT WHEN 'DEPOSITED' THEN 'Cheque recibido depositado, por acreditar' ELSE 'Cheque recibido en cartera' END,
           CASE WHEN i.bank_account_id IS NOT NULL THEN ARRAY[i.bank_account_id] END, NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, cl.nombre), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN clients cl ON cl.id = i.cliente_id
     WHERE i.direction::TEXT = 'RECEIVED' AND i.estado::TEXT IN ('RECEIVED', 'DEPOSITED')
    UNION ALL
    SELECT 'TRANSFERENCIA:' || t.id, 'TRANSFERENCIA', t.effective_date, t.created_at, 'TRANSFERENCIA', -t.amount, 'PENDIENTE',
           fa.nombre || ' → ' || ta.nombre, 'Transferencia anticipada, esperando su movimiento', ARRAY[t.from_account_id, t.to_account_id], NULL::BIGINT, NULL::UUID, t.id,
           concat_ws(' ', fa.nombre, ta.nombre, t.reason), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM fin_transfer_intent t JOIN financial_account fa ON fa.id = t.from_account_id JOIN financial_account ta ON ta.id = t.to_account_id
     WHERE t.status = 'PENDIENTE'
    UNION ALL
    SELECT 'MP_PENDIENTE:' || m.purchase_root_id, 'MP_PENDIENTE', m.economic_date, m.created_at, 'EGRESO', -m.amount_total, 'COMPLETADA',
           coalesce(m.subcategory, m.counterparty_name, 'Gasto pagado con Mercado Pago'), 'Pagado con Mercado Pago · falta vincular su movimiento',
           ARRAY[m.mp_account_id], NULL::BIGINT, m.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', m.subcategory, m.counterparty_name), m.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, true
      FROM mp_pend m LEFT JOIN cur c ON c.root = m.purchase_root_id
  ), ud AS (
    -- [0144] backlog #8: the date of the row's expense (its current version); a row of no expense keeps its own date
    -- [0166] a cuota row is dated by its due date (not by the expense date)
    SELECT u.*, CASE WHEN u.row_kind = 'GASTO' AND u.row_key LIKE 'GASTO:%:%' THEN u.d
                     ELSE coalesce((SELECT c.economic_date FROM cur c WHERE c.root = u.root), u.d) END AS fd FROM u
  ), fl AS MATERIALIZED (
    SELECT * FROM ud u
     WHERE (v_focus IS NOT NULL AND (u.row_key = v_focus
              -- [0175] «Últimas modificaciones»: every row of one expense (COMPRA:<root>) / the row of one collection (COBRO:<collection id>)
              OR (v_focus LIKE 'COMPRA:%' AND u.root::TEXT = substr(v_focus, 8))
              OR (v_focus LIKE 'COBRO:%' AND u.row_key = (SELECT 'OP:' || o.id FROM financial_operation o
                                                           WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections'
                                                             AND o.source_entity_id = substr(v_focus, 7) LIMIT 1))))
        OR (v_focus IS NULL
            AND (p_from IS NULL OR u.fd >= p_from) AND (p_to IS NULL OR u.fd <= p_to)   -- [0144] by the expense date
            -- [0153] by the payment date: the movement date of a row that is paid / collected / done
            AND (p_pay_from IS NULL OR (u.estado = 'COMPLETADA' AND u.d >= p_pay_from)) AND (p_pay_to IS NULL OR (u.estado = 'COMPLETADA' AND u.d <= p_pay_to))
            AND (p_tipo IS NULL OR u.tipo = p_tipo)
            -- [0127] expense tag: rows linked to an expense (root) with that tag / with none
            AND (p_tag_id IS NULL OR EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root AND t.project_id = p_tag_id))
            AND (NOT coalesce(p_sin_etiqueta, false) OR (u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root)))
            -- [0137] invoice / receipt: rows linked to an expense (root) with one / without one (rows of no expense are never «sin comprobante»)
            AND (p_comprobante IS NULL
              OR (p_comprobante = 'CON' AND EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root))
              OR (p_comprobante = 'SIN' AND u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root)))
            AND (p_estado IS NULL OR u.estado = p_estado
              -- Por revisar: what still needs a classification or its Mercado Pago movement (never money: a filter of the same rows)
              OR (p_estado = 'POR_REVISAR' AND (u.row_kind = 'MP_PENDIENTE'
                    OR EXISTS (SELECT 1 FROM ops o WHERE o.id = u.op_id AND o.kind = 'PENDIENTE_MP')
                    OR EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = u.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)))))
            AND (p_account_id IS NULL OR p_account_id = ANY (u.accounts))
            AND (NOT coalesce(p_sin_cuenta, false) OR u.accounts IS NULL)
            -- [0144] backlog #7: an invoice with several feed ingredients matches by any of them (feed_purchase_part)
            AND (p_category_id IS NULL OR u.category_id = p_category_id
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp WHERE fp.purchase_root_id = u.root AND fp.expense_category_id = p_category_id))
            AND (p_group_id IS NULL OR EXISTS (SELECT 1 FROM expense_category ec WHERE ec.id = u.category_id AND ec.group_id = p_group_id)
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp JOIN expense_category ec ON ec.id = fp.expense_category_id
                             WHERE fp.purchase_root_id = u.root AND ec.group_id = p_group_id))
            AND (p_nature IS NULL OR u.nature = p_nature)
            AND (p_supplier_id IS NULL OR u.supplier_id = p_supplier_id)
            AND ((v_search IS NULL AND v_amount IS NULL)
              OR (v_search IS NOT NULL AND (u.hay ILIKE v_like OR u.op_id::TEXT = v_search))
              OR (v_amount IS NOT NULL AND (abs(u.amount) = v_amount
                    OR (u.op_id IS NOT NULL AND EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = u.op_id AND abs(p.signed_amount) = v_amount))))))
  ), page AS (
    SELECT * FROM fl
     ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN fl.ca END DESC NULLS LAST, fl.fd DESC NULLS LAST, fl.ca DESC NULLS LAST, fl.row_key DESC   -- [0144] fd
     LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM fl),
    -- the money of the filtered rows, each amount once (an informative Mercado Pago row is already its provisional outflow)
    'importe', (SELECT coalesce(sum(fl.amount) FILTER (WHERE NOT fl.informativo), 0) FROM fl),
    'rows', coalesce((SELECT jsonb_agg(r.j ORDER BY r.n) FROM (
      SELECT row_number() OVER (ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN pg.ca END DESC NULLS LAST, pg.fd DESC NULLS LAST, pg.ca DESC NULLS LAST, pg.row_key DESC) AS n,
             jsonb_build_object(
               'row_key', pg.row_key, 'row_kind', pg.row_kind, 'date', pg.d, 'expense_date', pg.fd, 'created_at', pg.ca, 'tipo', pg.tipo, 'amount', pg.amount, 'informativo', pg.informativo,   -- [0144] expense_date; [0145] restored tipo / amount / informativo
               'estado', pg.estado,
               'concepto', coalesce(pg.concepto, (SELECT coalesce(
                   -- [0139] the bank debit of an own cheque / eCheq paid for an expense: «eCheq 035 · <expense>» (backlog #6, owner 2026-11-25)
                   (SELECT CASE WHEN o2.operation_type::TEXT = 'INSTRUMENT_DEBIT'
                                THEN coalesce((SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number || ' · ', '')
                                                 FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                                                WHERE ev.financial_operation_id = o2.id LIMIT 1), '')
                                ELSE '' END || coalesce(c.subcategory, c.counterparty_name) FROM cur c WHERE c.root = pg.root),
                   (SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || ' · ' || coalesce(s.nombre, cl.nombre, '')
                      FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                      LEFT JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN clients cl ON cl.id = i.cliente_id WHERE ev.financial_operation_id = o2.id LIMIT 1),
                   (SELECT 'Cobro · ' || cl.nombre FROM collections co JOIN clients cl ON cl.id = co.cliente_id
                     WHERE o2.source_entity_type = 'collections' AND co.id::TEXT = o2.source_entity_id),
                   (SELECT 'Pago a ' || s.nombre FROM suppliers s WHERE o2.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND s.id::TEXT = o2.source_entity_id),
                   -- [0132] a Mercado Pago inflow says what it is (its movement kind and payment method; never the payer — 0097) and
                   -- its client when one is allocated
                   (SELECT CASE
                             WHEN m.movement_kind = 'yield' THEN 'Rendimiento MP'
                             WHEN coalesce(r.event_data->>'operation_type', '') IN ('money_transfer', 'account_fund')
                               OR coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'bank_transfer' THEN 'Transferencia recibida MP'
                             WHEN coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'credit_card' THEN 'Cobro con tarjeta MP'
                             ELSE 'Cobro MP' END
                           || coalesce(' · ' || (SELECT string_agg(DISTINCT cl.nombre, ', ') FROM mp_client_allocation a JOIN clients cl ON cl.id = a.cliente_id
                                                  WHERE a.mp_financial_movement_id = m.id AND a.reversal_of_id IS NULL
                                                    AND NOT EXISTS (SELECT 1 FROM mp_client_allocation b WHERE b.reversal_of_id = a.id)), '')
                      FROM mp_financial_movement m JOIN mp_source_record r ON r.id = m.mp_source_record_id
                     WHERE o2.operation_type::TEXT = 'MP_SETTLEMENT'
                       AND m.id = CASE WHEN o2.source_entity_type = 'mp_financial_movement' AND o2.source_entity_id ~ '^[0-9]{1,18}$' THEN o2.source_entity_id::BIGINT
                                       ELSE (SELECT rc.mp_financial_movement_id FROM mp_reconciliation rc WHERE rc.financial_operation_id = o2.id ORDER BY rc.id LIMIT 1) END),
                   -- [0132] short concepts: never the internal reference text (ids, ADR notes, statement line numbers)
                   CASE WHEN o2.external_ref LIKE 'MP-PENDING:%' AND o2.effective_date < corte_clasificacion_mp() THEN 'Salida MP sin detalle (antes del corte)'   -- [0140]
                        WHEN o2.external_ref LIKE 'MP-PENDING:%' THEN 'Salida MP sin clasificar'
                        WHEN o2.external_ref LIKE 'MP-OUTFLOW-TAX:%' OR o2.reason ILIKE 'Impuesto débitos y créditos%' OR tax_is_debcred_mp(o2.external_ref)
                          THEN 'Imp. débitos y créditos' || CASE WHEN o2.external_ref LIKE 'MP%' OR o2.reason ILIKE '%Mercado Pago%' THEN ' MP' ELSE '' END
                        WHEN o2.operation_type::TEXT IN ('OWNER_WITHDRAWAL', 'OWNER_CONTRIBUTION') THEN c2.label   -- [0152] aporte
                        WHEN o2.reason ~ '→' THEN initcap(left(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 1))
                                                   || substr(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 2)
                        WHEN o2.reason IS NOT NULL AND o2.reason !~* '^(ADR-?\d|phase\d)'
                          THEN nullif(btrim(regexp_replace(split_part(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', ''), ' — ', 1), '\s*\([^)]*\)\s*$', '')), '') END,
                   c2.label)
                   FROM financial_operation o2 CROSS JOIN LATERAL fin_movement_class(o2.operation_type::TEXT, o2.external_ref) c2 WHERE o2.id = pg.op_id)),
               'detalle', pg.detalle, 'operation_id', pg.op_id,
               -- [0175] the row's comment (its expense, else its operation) and, on a cobro row, its collection (corrected from the row)
               'comentario', (SELECT n.nota FROM operation_note n WHERE (pg.root IS NOT NULL AND n.purchase_root_id = pg.root)
                                OR (pg.root IS NULL AND pg.op_id IS NOT NULL AND n.operation_id = pg.op_id) LIMIT 1),
               'collection_id', (SELECT o3.source_entity_id FROM financial_operation o3
                                  WHERE o3.id = pg.op_id AND o3.source_entity_type = 'collections' AND o3.operation_type = 'COLLECTION'), 'ref_uuid', pg.ref_uuid, 'ref_id', pg.ref_id,
               -- [0132] the Mercado Pago SOURCE_ID of an outflow still to classify (the cell classifies it; the concept no longer carries it)
               'mp_source_id', (SELECT mpo.source_id FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = pg.op_id),
               -- [0133] a partner withdrawal (not a compensation): its socio can be set from the row
               'retiro', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'RETIRO' AND me.compensates_event_id IS NULL LIMIT 1),
               -- [0152] an aporte de socio (not a compensation): its socio can be set from the row, it can be annulled
               'aporte', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'APORTE' AND me.compensates_event_id IS NULL LIMIT 1),
               'purchase_root_id', pg.root, 'purchase_id', (SELECT c.id FROM cur c WHERE c.root = pg.root),
               -- [0165] a payment of this expense was reversed: the row says «Rectificado»
               'rectificado', (pg.root IS NOT NULL AND EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.purchase_root_id = pg.root)),
               'supplier_id', pg.supplier_id, 'supplier', (SELECT s.nombre FROM suppliers s WHERE s.id = pg.supplier_id),
               'category_id', pg.category_id, 'subcategory', (SELECT ec.nombre FROM expense_category ec WHERE ec.id = pg.category_id),
               'group_id', (SELECT ec.group_id FROM expense_category ec WHERE ec.id = pg.category_id),
               'category', (SELECT g.nombre FROM expense_category ec JOIN expense_category_group g ON g.id = ec.group_id WHERE ec.id = pg.category_id),
               'nature', pg.nature,
               'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('account_id', a.id, 'account_name', a.nombre, 'signed_amount',
                                  (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id))
                                  ORDER BY (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id) NULLS FIRST, a.nombre)
                                FROM financial_account a WHERE a.id = ANY (pg.accounts)), '[]'::jsonb),
               'conciliacion', CASE WHEN pg.op_id IS NULL THEN NULL ELSE (
                   SELECT CASE WHEN count(*) FILTER (WHERE q.needs) = 0 THEN CASE WHEN EXISTS (SELECT 1 FROM mp_reconciliation rr WHERE rr.financial_operation_id = pg.op_id) THEN 'MERCADO_PAGO' END
                               WHEN count(*) FILTER (WHERE q.needs AND q.matched) >= count(*) FILTER (WHERE q.needs) THEN 'CONCILIADA' ELSE 'SIN_CONCILIAR' END
                     FROM (SELECT (cut.anchor_date IS NOT NULL AND p.effective_date > cut.anchor_date) OR sm.id IS NOT NULL AS needs, sm.id IS NOT NULL AS matched
                             FROM financial_posting p
                             LEFT JOIN LATERAL (SELECT al.value_date AS anchor_date FROM fin_statement_cutover c JOIN fin_statement_line al ON al.id = c.cutoff_statement_line_id
                                                 WHERE c.financial_account_id = p.financial_account_id AND c.superseded_at IS NULL) cut ON true
                             LEFT JOIN fin_statement_match sm ON sm.financial_posting_id = p.id AND sm.reversed_at IS NULL
                            WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id IS DISTINCT FROM v_mp) q) END,
               'clasificacion', CASE
                   WHEN pg.row_kind = 'MP_PENDIENTE' THEN 'MP_SIN_VINCULAR'
                   WHEN pg.op_id IS NULL THEN NULL
                   -- [0140] before the cutover (01/12/2026) a pending Mercado Pago outflow is closed without detail: nothing to review
                   WHEN pg.d >= corte_clasificacion_mp() AND (SELECT c.kind FROM financial_operation o CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c WHERE o.id = pg.op_id) = 'PENDIENTE_MP' THEN 'MP_SIN_CLASIFICAR'
                   WHEN EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)) THEN 'GASTO_SIN_CLASIFICAR' END,
               'pending_class_id', CASE WHEN pg.op_id IS NOT NULL THEN (SELECT e.id FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current) LIMIT 1) END,
               'pendiente', CASE pg.row_kind
                   -- [0166] a cuota row: what is open in THAT cuota, its due date and the cuota (item_id) it pays
                   WHEN 'GASTO' THEN (SELECT jsonb_build_object('total', e.amount, 'pagado', e.paid,
                                         'pendiente', CASE WHEN pg.row_key LIKE 'GASTO:%:%' THEN -pg.amount ELSE e.pending END,
                                         'vence', CASE WHEN pg.row_key LIKE 'GASTO:%:%' THEN pg.d ELSE e.due_date END, 'estimada', e.planned_date,
                                         'item_id', pg.ref_id) FROM pend_exp e WHERE e.payable_id = pg.ref_uuid)
                   WHEN 'FACTURA' THEN (SELECT jsonb_build_object('purchase_id', f.purchase_id, 'total', f.amount_total, 'pagado', f.debited + f.other_payments, 'cheques_por_debitar', f.scheduled,
                                         'sin_cubrir', f.amount_total - f.debited - f.other_payments - f.scheduled, 'pendiente', f.unpaid, 'vence', f.due_date, 'estimada', f.planned_date)
                                          FROM pend_inv f WHERE f.purchase_root_id = pg.ref_uuid) END
             ) AS j
        FROM page pg) r), '[]'::jsonb))
  );
END $$;

