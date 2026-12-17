-- ============================================================================
-- TARGET V1 — 0166 EDITAR UNA CUOTA (EL TOTAL ACOMPAÑA) + UN GASTO EN CUOTAS ES UNA FILA POR CUOTA EN TODAS LAS OPERACIONES
--                                                                                                              (owner 2026-12-17)
--
--   «En todos los planes debería aparecer un botón de editar al lado de las cuotas, y que se pueda modificar eso modificando el total.»
--   «No quiero que me cuente como gasto más de un millón y medio de pesos para noviembre cuando eso lo pago en cuotas.»
--   Decisions (owner 2026-12-17): a gasto en cuotas is ONE ROW PER CUOTA in Todas las operaciones; a plan of an expense WITH a supplier
--   invoice is not edited cuota by cuota (its total is a fiscal record: Cambiar forma de pago, as before).
--   1. fin_payables_due (0121 text, same columns): «of how many» is the highest cuota number of the plan, so a cuota changed alone keeps
--      its number. A plan written by set_payment_plan is numbered 1..n: nothing changes for it.
--   2. rectify_purchase_details (live body, same signature): the 0124 lock «a pending expense with payments keeps its amount» does not
--      apply inside set_plan_item_amount for THAT expense (transaction-local setting app.plan_item_amount = its root). Every other lock
--      (paid at registration, fiscal document, Mercado Pago purchase, supplier) stays.
--   3. set_plan_item_amount(item, amount, key, reason) — ADMIN, idempotent, audited SET_PLAN_ITEM_AMOUNT: ONE open cuota of a pending
--      expense WITHOUT supplier and WITHOUT invoice gets a new amount (what is open in it); the expense's total moves by the same
--      difference (a new version through rectify_purchase_details, audited) and a new plan version keeps every other open cuota with
--      its number, date and open amount. Never below what is paid (only open cuotas change; each stays above zero). A plan whose cuotas
--      do not carry what is open (a DIFERENCIA row) is adjusted first (Ajustar plan).
--   4. fin_operation_list (0165 body, same signature; [0166] marks the lines): a pending expense with a payment plan is one row per open
--      cuota (its due date, what is open in it, «Cuota n/12»; pendiente.item_id = the cuota, paid by itself with pay_plan_item) instead of
--      one row of its whole pending on the expense date. Without a plan: one row, as before.
--   Nothing is written by this migration; DEFINER functions +1 (set_plan_item_amount).
-- ============================================================================

-- ── 1. fin_payables_due: «Cuota n/12» keeps its number ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW fin_payables_due WITH (security_invoker = true) AS
WITH ob AS (   -- the open obligations of the calendar (invoices and pending expenses), own cheques excluded
  SELECT c.purchase_root_id, c.item_kind AS obligation_kind, c.purchase_id, c.supplier_id, c.supplier_name, c.concept, c.document_number,
         c.economic_date, c.amount_total, c.amount AS open_amount, c.due_date, c.planned_date
    FROM fin_payment_calendar c WHERE c.item_kind IN ('FACTURA', 'GASTO')
), planned AS (
  SELECT ob.*, payment_plan_current_version(ob.purchase_root_id) AS ver FROM ob
), items AS (
  SELECT p.purchase_root_id, i.id AS item_id, i.seq, i.due_date AS item_date, i.amount,
         greatest(i.amount - payment_plan_item_covered(i.id), 0) AS item_open,
         -- [0166] «of how many»: the highest number of the plan (a cuota changed alone keeps its number: «Cuota 3/12», not «2/11»)
         max(i.seq) OVER (PARTITION BY i.purchase_root_id) AS n_items, p.open_amount
    FROM planned p JOIN payment_plan_item i ON i.purchase_root_id = p.purchase_root_id AND i.plan_version = p.ver
), trimmed AS (   -- a lower total (rectification) is taken from the last items; never below zero
  SELECT t.*, sum(item_open) OVER (PARTITION BY purchase_root_id) AS items_open,
         coalesce(sum(item_open) OVER (PARTITION BY purchase_root_id ORDER BY seq DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS open_after
    FROM items t
)
SELECT 'ITEM:' || t.item_id AS row_key, CASE WHEN t.n_items > 1 THEN 'CUOTA' ELSE 'PAGO' END AS row_kind,
       p.obligation_kind, t.purchase_root_id, p.purchase_id, t.item_id, t.seq, t.n_items::int AS n_items, t.item_date AS due_date, NULL::date AS planned_date,
       t.amount AS item_amount,
       t.item_open - least(t.item_open, greatest(t.items_open - p.open_amount - t.open_after, 0)) AS amount,
       p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total,
       NULL::text AS instrument_id, NULL::varchar AS cheque_number, NULL::text AS bank_account_name, NULL::text AS link_status
  FROM trimmed t JOIN planned p ON p.purchase_root_id = t.purchase_root_id
 WHERE t.item_open - least(t.item_open, greatest(t.items_open - p.open_amount - t.open_after, 0)) > 0
UNION ALL   -- a later increase of the total that no item carries yet
SELECT 'DIF:' || p.purchase_root_id, 'DIFERENCIA', p.obligation_kind, p.purchase_root_id, p.purchase_id, NULL, NULL, NULL, NULL, NULL, NULL,
       p.open_amount - x.items_open, p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total, NULL, NULL, NULL, NULL
  FROM planned p JOIN (SELECT purchase_root_id, sum(item_open) AS items_open FROM items GROUP BY purchase_root_id) x ON x.purchase_root_id = p.purchase_root_id
 WHERE p.open_amount - x.items_open > 0
UNION ALL   -- an obligation without plan: one due item (its estimated payment date, else its due date)
SELECT 'OB:' || p.purchase_root_id, 'PAGO', p.obligation_kind, p.purchase_root_id, p.purchase_id, NULL, 1, 1, p.due_date, p.planned_date, p.open_amount,
       p.open_amount, p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total, NULL, NULL, NULL, NULL
  FROM planned p WHERE p.ver IS NULL
UNION ALL   -- own cheques / eCheqs still to be debited
SELECT 'INS:' || c.item_id, c.item_kind, NULL, c.purchase_root_id, NULL, NULL, NULL, NULL, c.due_date, NULL, c.amount,
       c.amount, c.supplier_id, c.supplier_name, NULL, c.linked_invoice_number, c.economic_date, c.amount_total, c.item_id, c.document_number, c.bank_account_name, c.link_status
  FROM fin_payment_calendar c WHERE c.item_kind IN ('CHEQUE', 'ECHEQ');

-- ── 2. rectify_purchase_details (live body): the total of a pending expense with payments follows ONE changed cuota ─────────
CREATE OR REPLACE FUNCTION public.rectify_purchase_details(p_purchase_id uuid, p_concept character varying, p_expense_category_id uuid, p_nature purchase_nature, p_economic_date date, p_supplier_id uuid, p_invoice_number character varying, p_amount_total numeric, p_amount_net numeric, p_reason text, p_fiscal jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_uid       UUID := auth.uid();
  v_old       purchases%ROWTYPE;
  v_root      UUID;
  v_casual    BOOLEAN;
  v_concept   VARCHAR := nullif(btrim(p_concept), '');
  v_invoice   VARCHAR := nullif(btrim(p_invoice_number), '');
  v_supplier  UUID;
  v_net       NUMERIC;
  v_fiscal    UUID;
  v_allocated NUMERIC;
  v_version   INTEGER;
  v_new_id    UUID;
  v_ledger    BOOLEAN;
  v_before    JSONB;
  v_after     JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_old FROM purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF NOT v_old.is_current THEN RAISE EXCEPTION 'PURCHASE_SUPERSEDED: rectify the current version instead'; END IF;
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = purchase_chain_root(v_old.id)) THEN RAISE EXCEPTION 'EXPENSE_ANNULLED: an annulled expense is not rectified'; END IF;
  v_root := purchase_chain_root(v_old.id);
  v_casual := v_old.supplier_id IS NULL;

  -- the corrected values (validated completely before anything changes)
  IF v_concept IS NULL OR length(v_concept) > 100 THEN RAISE EXCEPTION 'CONCEPT_REQUIRED: a concept of 1 to 100 characters is required'; END IF;
  IF p_expense_category_id IS NULL OR NOT EXISTS (SELECT 1 FROM expense_category WHERE id = p_expense_category_id AND activo) THEN
    RAISE EXCEPTION 'CATEGORY_REQUIRED: an active expense category is required';
  END IF;
  IF p_nature IS NULL THEN RAISE EXCEPTION 'NATURE_REQUIRED'; END IF;
  IF p_economic_date IS NULL THEN RAISE EXCEPTION 'DATE_REQUIRED'; END IF;
  IF p_amount_total IS NULL OR p_amount_total <= 0 OR p_amount_net IS NULL OR p_amount_net < 0 OR p_amount_net > p_amount_total THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
  IF p_fiscal IS NOT NULL AND jsonb_typeof(p_fiscal) <> 'object' THEN RAISE EXCEPTION 'INVALID_FISCAL_DOCUMENT'; END IF;
  v_supplier := CASE WHEN v_casual THEN NULL ELSE p_supplier_id END;
  v_net := p_amount_net;

  -- what each kind of expense allows
  IF v_casual THEN
    IF p_supplier_id IS NOT NULL THEN
      RAISE EXCEPTION 'SUPPLIER_CHANGE_NOT_ALLOWED: an expense without supplier is linked to one from its pending payment (Vincular a proveedor); a paid one keeps no supplier';
    END IF;
    IF v_invoice IS DISTINCT FROM v_old.supplier_invoice_number THEN
      RAISE EXCEPTION 'INVOICE_NUMBER_NOT_ALLOWED: the number of the invoice of an expense without supplier is its fiscal document''s';
    END IF;
    IF v_old.paid_operation_id IS NOT NULL AND p_economic_date <> v_old.economic_date THEN
      RAISE EXCEPTION 'PAID_EXPENSE_DATE_LOCKED: a paid expense keeps the date of its payment';
    END IF;
    IF p_amount_total <> v_old.amount_total THEN
      IF v_old.paid_operation_id IS NOT NULL THEN
        RAISE EXCEPTION 'CASUAL_PURCHASE_AMOUNT_LOCKED: a paid expense keeps the amount of its payment; a correction needs a reversal / refund';
      END IF;
      -- 0124 (owner decision 2026-11-13): a pending expense without supplier changes its amount while nothing is paid (its obligation follows
      -- the current version); with a payment, or with its fiscal document, it stays
      -- [0166] owner 2026-12-17: except ONE cuota changed by set_plan_item_amount (its total follows; never below what is paid)
      IF EXISTS (SELECT 1 FROM expense_payable e WHERE e.purchase_root_id = v_root AND expense_payable_paid(e.id) > 0)
         AND current_setting('app.plan_item_amount', true) IS DISTINCT FROM v_root::TEXT THEN
        RAISE EXCEPTION 'PENDING_EXPENSE_AMOUNT_LOCKED: the pending expense already has payments: its amount stays';
      END IF;
      IF EXISTS (SELECT 1 FROM expense_payable WHERE purchase_root_id = v_root) AND v_old.fiscal_document_id IS NOT NULL THEN
        RAISE EXCEPTION 'FISCAL_DOCUMENT_LOCKED: the amount of an expense with its fiscal document is a fiscal record (correct it with a credit or debit note)';
      END IF;
      IF EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE purchase_chain_root(s.purchase_id) = v_root) THEN
        RAISE EXCEPTION 'MP_LINKED_AMOUNT_LOCKED: the purchase is linked to its Mercado Pago movement and keeps its amount';
      END IF;
    END IF;
  ELSE
    IF v_supplier IS NULL THEN RAISE EXCEPTION 'SUPPLIER_REQUIRED: a supplier purchase keeps a supplier'; END IF;
    IF NOT EXISTS (SELECT 1 FROM suppliers WHERE id = v_supplier AND activo) THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND_OR_INACTIVE'; END IF;
    v_allocated := purchase_allocated_amount(v_root);
    IF v_supplier <> v_old.supplier_id AND v_allocated > 0 THEN
      RAISE EXCEPTION 'PURCHASE_HAS_PAYMENTS: payments or cheques are allocated to this invoice; its supplier cannot change';
    END IF;
    IF p_amount_total < v_allocated THEN
      RAISE EXCEPTION 'OVER_ALLOCATION: % is already allocated to this invoice', v_allocated;
    END IF;
  END IF;
  IF v_old.fiscal_document_id IS NOT NULL THEN
    IF p_fiscal IS NOT NULL THEN RAISE EXCEPTION 'FISCAL_DOCUMENT_LOCKED: the purchase already has its fiscal document'; END IF;
    IF v_supplier IS DISTINCT FROM v_old.supplier_id OR p_amount_total <> v_old.amount_total OR p_amount_net <> v_old.amount_net
       OR v_invoice IS DISTINCT FROM v_old.supplier_invoice_number THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_LOCKED: supplier, amounts and invoice number of a purchase with a fiscal document are fiscal records (correct them with a credit or debit note)';
    END IF;
  END IF;
  IF v_supplier IS NOT DISTINCT FROM v_old.supplier_id AND p_economic_date = v_old.economic_date AND p_expense_category_id = v_old.expense_category_id
     AND p_nature = v_old.nature AND v_concept IS NOT DISTINCT FROM v_old.subcategory AND v_invoice IS NOT DISTINCT FROM v_old.supplier_invoice_number
     AND p_amount_total = v_old.amount_total AND p_amount_net = v_old.amount_net AND p_fiscal IS NULL THEN
    RAISE EXCEPTION 'NOTHING_TO_RECTIFY: the corrected expense is identical to the current one';
  END IF;
  IF v_invoice IS NOT NULL AND v_supplier IS NOT NULL AND EXISTS (
       SELECT 1 FROM purchases WHERE is_current AND supplier_id = v_supplier AND supplier_invoice_number = v_invoice AND id <> v_old.id) THEN
    RAISE EXCEPTION 'DUPLICATE_SUPPLIER_INVOICE: % already recorded for this supplier', v_invoice;
  END IF;

  PERFORM assert_period_open(v_old.economic_date);
  PERFORM assert_period_open(p_economic_date);

  -- the received invoice added now (same forms as the registration RPCs: supplier, or issuer CUIT without supplier)
  v_fiscal := v_old.fiscal_document_id;
  IF p_fiscal IS NOT NULL THEN
    IF v_casual AND coalesce(p_fiscal ->> 'issuer_tax_id', '') = '' THEN
      RAISE EXCEPTION 'INVALID_FISCAL_DOCUMENT: an issuer CUIT is required for the invoice of an expense without supplier';
    END IF;
    v_fiscal := (fiscal_document_insert((p_fiscal ->> 'document_type')::fiscal_document_type, 'CREDITO', p_economic_date,
                   (p_fiscal ->> 'fiscal_period')::DATE, (p_fiscal ->> 'net_amount')::NUMERIC, (p_fiscal ->> 'total_amount')::NUMERIC,
                   coalesce(p_fiscal -> 'components', '[]'::jsonb), v_supplier, NULL,
                   CASE WHEN v_casual THEN nullif(btrim(p_fiscal ->> 'external_number'), '') ELSE v_invoice END,
                   CASE WHEN v_casual THEN p_fiscal ->> 'issuer_tax_id' END, CASE WHEN v_casual THEN p_fiscal ->> 'issuer_name' END,
                   p_reason) ->> 'fiscal_document_id')::UUID;
  END IF;

  -- the new version (0022 / 0088 mechanism)
  v_version := v_old.version_seq + 1;
  UPDATE purchases SET is_current = false WHERE id = v_old.id;
  INSERT INTO purchases (supplier_id, counterparty_name, economic_date, amount_net, amount_total, expense_category_id, subcategory, nature,
         project_id, fiscal_document_id, supplier_invoice_number, flock_id, paid_operation_id, is_current, version_seq, idempotency_key, created_by)
  VALUES (v_supplier, v_old.counterparty_name, p_economic_date, v_net, p_amount_total, p_expense_category_id, v_concept, p_nature,
          v_old.project_id, v_fiscal, v_invoice, v_old.flock_id, v_old.paid_operation_id, true, v_version,
          'RECTIFY:' || v_old.id::TEXT || ':v' || v_version, v_uid)
  RETURNING id INTO v_new_id;
  INSERT INTO purchase_line (purchase_id, producto_id, feed_ingredient_id, descripcion, cantidad, unit_type, precio_unitario)
  SELECT v_new_id, producto_id, feed_ingredient_id, descripcion, cantidad, unit_type, precio_unitario FROM purchase_line WHERE purchase_id = v_old.id;
  INSERT INTO purchase_attachment (purchase_id, storage_path, file_name, content_type, byte_size, uploaded_by)
  SELECT v_new_id, storage_path, file_name, content_type, byte_size, v_uid FROM purchase_attachment WHERE purchase_id = v_old.id;
  UPDATE freight_allocation SET purchase_id = v_new_id WHERE purchase_id = v_old.id;

  -- supplier debt: the old purchase reversed at its own date and supplier, the corrected one booked (only when one of them changes)
  v_ledger := NOT v_casual AND (v_supplier <> v_old.supplier_id OR p_economic_date <> v_old.economic_date OR p_amount_total <> v_old.amount_total);
  IF v_ledger THEN
    INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, source_entity_id, reason, created_by)
    VALUES (v_old.supplier_id, 'REVERSAL', -v_old.amount_total, v_old.economic_date, 'purchases', v_old.id::TEXT, p_reason, v_uid);
    INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, source_entity_id, reason, created_by)
    VALUES (v_supplier, 'PURCHASE', p_amount_total, p_economic_date, 'purchases', v_new_id::TEXT, p_reason, v_uid);
  END IF;

  v_before := jsonb_build_object('concept', v_old.subcategory, 'expense_category_id', v_old.expense_category_id, 'nature', v_old.nature,
                'economic_date', v_old.economic_date, 'supplier_id', v_old.supplier_id, 'supplier_invoice_number', v_old.supplier_invoice_number,
                'amount_total', v_old.amount_total, 'amount_net', v_old.amount_net, 'fiscal_document_id', v_old.fiscal_document_id,
                'version', v_old.version_seq);
  v_after := jsonb_build_object('concept', v_concept, 'expense_category_id', p_expense_category_id, 'nature', p_nature,
                'economic_date', p_economic_date, 'supplier_id', v_supplier, 'supplier_invoice_number', v_invoice,
                'amount_total', p_amount_total, 'amount_net', v_net, 'fiscal_document_id', v_fiscal,
                'version', v_version, 'new_id', v_new_id, 'root_id', v_root);
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('purchases', v_old.id::TEXT, 'RECTIFY_DETAILS', v_before, v_after, btrim(p_reason), v_uid);

  RETURN jsonb_build_object('previous_purchase_id', v_old.id, 'new_purchase_id', v_new_id, 'purchase_root_id', v_root,
                            'version_seq', v_version, 'supplier_ledger_rebooked', v_ledger, 'fiscal_document_id', v_fiscal);
END $$;

-- ── 3. set_plan_item_amount: change ONE cuota, the total follows ───────────────────────────────────────────────────────
CREATE FUNCTION set_plan_item_amount(p_item_id BIGINT, p_amount NUMERIC, p_idempotency_key VARCHAR, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid       UUID := auth.uid();
  it          payment_plan_item;
  v_root      UUID;
  v_ver       INTEGER;
  v_cur       purchases%ROWTYPE;
  v_open      NUMERIC;   -- what is open in the expense
  v_items     NUMERIC;   -- what its open cuotas carry
  v_item_open NUMERIC;   -- what is open in the chosen cuota
  v_delta     NUMERIC;
  v_total     NUMERIC;
  v_net       NUMERIC;
  v_n         INTEGER;
  v_rsn       TEXT;
  v_concept   VARCHAR;
  v_rect      JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 100 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('set_payment_plan:' || p_idempotency_key, 0));
  SELECT purchase_root_id, plan_version INTO v_root, v_ver FROM payment_plan_item WHERE idempotency_key = p_idempotency_key LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('replayed', true, 'purchase_root_id', v_root, 'plan_version', v_ver); END IF;

  SELECT * INTO it FROM payment_plan_item WHERE id = p_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAN_ITEM_NOT_FOUND'; END IF;
  v_root := it.purchase_root_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('payment_plan:' || v_root::text, 0));
  v_ver := payment_plan_current_version(v_root);
  IF it.plan_version <> v_ver THEN RAISE EXCEPTION 'PLAN_ITEM_NOT_CURRENT: the plan was changed'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) <> p_amount THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: a cuota needs an amount above zero with at most 2 decimals';
  END IF;
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = v_root) THEN RAISE EXCEPTION 'EXPENSE_ANNULLED: an annulled expense is not changed'; END IF;
  SELECT * INTO v_cur FROM purchases WHERE id = (SELECT p.id FROM purchases p WHERE p.is_current AND purchase_chain_root(p.id) = v_root);
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  -- owner 2026-12-17: only a pending expense without supplier and without invoice (with an invoice the total is a fiscal record)
  IF NOT EXISTS (SELECT 1 FROM expense_payable WHERE purchase_root_id = v_root) OR v_cur.supplier_id IS NOT NULL OR v_cur.fiscal_document_id IS NOT NULL THEN
    RAISE EXCEPTION 'PLAN_ITEM_AMOUNT_NOT_ALLOWED: only the cuotas of an expense without supplier and without invoice change with their total (otherwise: Cambiar forma de pago)';
  END IF;

  v_open := payment_plan_open_amount(v_root);
  SELECT coalesce(sum(greatest(i.amount - payment_plan_item_covered(i.id), 0)), 0), max(i.seq) INTO v_items, v_n
    FROM payment_plan_item i WHERE i.purchase_root_id = v_root AND i.plan_version = v_ver;
  IF v_items <> v_open THEN
    RAISE EXCEPTION 'PLAN_HAS_DIFFERENCE: the cuotas carry %, what is open is % (adjust the plan first: Ajustar plan)', v_items, v_open;
  END IF;
  v_item_open := it.amount - payment_plan_item_covered(it.id);
  IF v_item_open <= 0 THEN RAISE EXCEPTION 'PLAN_ITEM_PAID: that cuota is already paid'; END IF;
  v_delta := p_amount - v_item_open;
  IF v_delta = 0 THEN RAISE EXCEPTION 'NOTHING_TO_CHANGE: the cuota already has that amount'; END IF;

  -- the expense's total moves by the same difference (a new version, audited RECTIFY_DETAILS); the net with it (late interest has no VAT)
  v_total := v_cur.amount_total + v_delta;
  v_net := least(greatest(v_cur.amount_net + v_delta, 0), v_total);
  v_concept := left(coalesce(nullif(btrim(v_cur.subcategory), ''),
                             (SELECT nullif(btrim(l.descripcion), '') FROM purchase_line l WHERE l.purchase_id = v_cur.id ORDER BY l.descripcion LIMIT 1),
                             nullif(btrim(v_cur.counterparty_name), ''), 'Gasto'), 100);
  v_rsn := coalesce(nullif(btrim(p_reason), ''),
                    'Cuota ' || it.seq || '/' || v_n || ': ' || to_char(v_item_open, 'FM999999999990.00') || ' → ' || to_char(p_amount, 'FM999999999990.00'));
  PERFORM set_config('app.plan_item_amount', v_root::TEXT, true);
  v_rect := rectify_purchase_details(v_cur.id, v_concept, v_cur.expense_category_id, v_cur.nature, v_cur.economic_date, NULL,
                                     v_cur.supplier_invoice_number, v_total, v_net, v_rsn, NULL);
  PERFORM set_config('app.plan_item_amount', '', true);

  -- the new plan version: every open cuota with its number, date and open amount; the chosen one with its new amount
  INSERT INTO payment_plan_item (purchase_root_id, plan_version, seq, due_date, amount, idempotency_key, reason, created_by)
  SELECT v_root, v_ver + 1, i.seq, i.due_date, CASE WHEN i.id = it.id THEN p_amount ELSE i.amount - payment_plan_item_covered(i.id) END,
         p_idempotency_key, v_rsn, v_uid
    FROM payment_plan_item i
   WHERE i.purchase_root_id = v_root AND i.plan_version = v_ver AND i.amount - payment_plan_item_covered(i.id) > 0;
  IF (SELECT sum(amount) FROM payment_plan_item WHERE purchase_root_id = v_root AND plan_version = v_ver + 1) <> payment_plan_open_amount(v_root) THEN
    RAISE EXCEPTION 'PLAN_TOTAL_MISMATCH: the cuotas do not add up to what is open after the change';
  END IF;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('purchases', v_root::TEXT, 'SET_PLAN_ITEM_AMOUNT',
          jsonb_build_object('plan_version', v_ver, 'item_id', it.id, 'seq', it.seq, 'open', v_item_open, 'amount_total', v_cur.amount_total, 'purchase_id', v_cur.id),
          jsonb_build_object('plan_version', v_ver + 1, 'amount', p_amount, 'amount_total', v_total, 'purchase_id', v_rect ->> 'new_purchase_id'),
          v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'purchase_root_id', v_root, 'plan_version', v_ver + 1, 'amount_total', v_total,
                            'new_purchase_id', v_rect ->> 'new_purchase_id');
END $$;
ALTER FUNCTION set_plan_item_amount(BIGINT, NUMERIC, VARCHAR, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION set_plan_item_amount(BIGINT, NUMERIC, VARCHAR, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION set_plan_item_amount(BIGINT, NUMERIC, VARCHAR, TEXT) TO authenticated;

-- ── 4. Todas las operaciones: a pending expense in cuotas is one row per cuota ────────────────────────────────────────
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
     WHERE (v_focus IS NOT NULL AND u.row_key = v_focus)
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
               'detalle', pg.detalle, 'operation_id', pg.op_id, 'ref_uuid', pg.ref_uuid, 'ref_id', pg.ref_id,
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
