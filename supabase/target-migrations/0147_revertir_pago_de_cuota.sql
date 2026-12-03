-- ============================================================================
-- TARGET V1 — 0147 REVERTIR EL PAGO DE UNA CUOTA (owner decision 2026-12-03)
--
--   «Plan de pago canon de riego»: a cuota paid from the wrong account (BNA instead of Caja chica) could not be corrected —
--   reverse_expense_payment refused every payment that covers a payment-plan item (PAYMENT_IN_PLAN).
--   * payment_plan_item_covered (re-created from 0123, [0147] marks the line): a payment that was reversed (expense_payment_reversal)
--     no longer covers its item — the same rule expense_payable_paid follows since 0130. The link rows stay (append-only evidence).
--   * reverse_expense_payment (re-created from 0130, [0147] marks the change): the payment of a cuota is reversed like any other
--     payment of a pending expense — the money back to its account on the payment date, the expense and the cuota open again; paid
--     anew (Registrar pago / Pagar cuota) the payment links to the open cuotas as always. Every other guard is unchanged (supplier
--     invoice, Mercado Pago, bank match, one posting, closed period). change_expense_payment_date (0144) reverses through it, so a
--     cuota payment can now change its date too.
--   No data is written by this migration; no new object; DEFINER count unchanged (187).
-- ============================================================================

-- ── 1. Lo cubierto de una cuota, sin los pagos revertidos (0123 body; [0147]) ──
CREATE OR REPLACE FUNCTION payment_plan_item_covered(p_item BIGINT) RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(sum(l.amount), 0) FROM payment_plan_item_link l LEFT JOIN financial_instrument i ON i.id = l.financial_instrument_id
   WHERE l.item_id = p_item AND (l.financial_operation_id IS NOT NULL OR i.estado::text IN ('ISSUED', 'DEBITED', 'ENDORSED'))
     AND NOT EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.payment_operation_id = l.financial_operation_id)   -- [0147]
$$;

-- ── 2. Revertir pago, también el de una cuota (0130 body; [0147]) ──────────
CREATE OR REPLACE FUNCTION reverse_expense_payment(p_purchase_id UUID, p_payment_operation_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_rsn     TEXT := nullif(btrim(p_reason), '');
  v_row     expense_payment_reversal;
  v_old     purchases;
  v_root    UUID;
  v_kind    TEXT;
  v_epp     expense_payable_payment;
  v_payable UUID;
  v_op      financial_operation;
  v_post    financial_posting;
  v_type    TEXT;
  v_rev     BIGINT;
  v_new     UUID;
  v_version INT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  IF p_purchase_id IS NULL OR p_payment_operation_id IS NULL THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('expense_payment_reversal:' || p_payment_operation_id::text, 0));
  SELECT * INTO v_row FROM expense_payment_reversal WHERE payment_operation_id = p_payment_operation_id;
  IF FOUND THEN
    IF v_row.idempotency_key = p_idempotency_key THEN
      RETURN jsonb_build_object('replayed', true, 'reversal_id', v_row.id, 'kind', v_row.kind, 'reversal_operation_id', v_row.reversal_operation_id,
        'purchase_root_id', v_row.purchase_root_id, 'payable_id', v_row.payable_id, 'new_purchase_id', v_row.new_purchase_id);
    END IF;
    RAISE EXCEPTION 'ALREADY_REVERSED: that payment was already reversed';
  END IF;
  IF EXISTS (SELECT 1 FROM expense_payment_reversal WHERE idempotency_key = p_idempotency_key) THEN RAISE EXCEPTION 'DUPLICATE_IDEMPOTENCY_KEY'; END IF;

  SELECT * INTO v_old FROM purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURCHASE_NOT_FOUND'; END IF;
  IF NOT v_old.is_current THEN RAISE EXCEPTION 'PURCHASE_SUPERSEDED: use the current version'; END IF;
  IF v_old.supplier_id IS NOT NULL THEN
    RAISE EXCEPTION 'SUPPLIER_EXPENSE: the payment of a supplier invoice is reversed in its own circuit';
  END IF;
  v_root := purchase_chain_root(v_old.id);
  IF EXISTS (SELECT 1 FROM purchase_annulment WHERE purchase_root_id = v_root) THEN RAISE EXCEPTION 'EXPENSE_ANNULLED'; END IF;

  IF v_old.paid_operation_id = p_payment_operation_id THEN
    v_kind := 'AT_REGISTRATION';
  ELSE
    SELECT p.* INTO v_epp FROM expense_payable_payment p JOIN expense_payable e ON e.id = p.payable_id
     WHERE e.purchase_root_id = v_root AND p.financial_operation_id = p_payment_operation_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND: that operation is not a payment of this expense'; END IF;
    v_kind := 'PAYABLE_PAYMENT';
    v_payable := v_epp.payable_id;
    -- [0147] the payment of a payment-plan item is reversed too: payment_plan_item_covered leaves a reversed payment out (the cuota opens)
  END IF;

  SELECT * INTO v_op FROM financial_operation WHERE id = p_payment_operation_id;
  IF (SELECT count(*) FROM financial_posting WHERE financial_operation_id = v_op.id) <> 1 THEN
    RAISE EXCEPTION 'PAYMENT_NOT_SUPPORTED: the payment does not have exactly one posting';
  END IF;
  SELECT * INTO v_post FROM financial_posting WHERE financial_operation_id = v_op.id FOR UPDATE;   -- the row fin_match_statement_line locks
  IF v_post.signed_amount >= 0 THEN RAISE EXCEPTION 'PAYMENT_NOT_SUPPORTED: the operation is not an outflow'; END IF;
  SELECT account_type::TEXT INTO v_type FROM financial_account WHERE id = v_post.financial_account_id;
  IF v_type IS DISTINCT FROM 'CASH' AND v_type IS DISTINCT FROM 'BANK_ACCOUNT' THEN
    RAISE EXCEPTION 'PAYMENT_ACCOUNT_NOT_SUPPORTED: only cash and bank payments are reversed here (Mercado Pago never)';
  END IF;
  IF EXISTS (SELECT 1 FROM fin_statement_match WHERE financial_posting_id = v_post.id AND reversed_at IS NULL) THEN
    RAISE EXCEPTION 'BANK_MATCHED: the payment is reconciled with a bank statement line; reverse that match first';
  END IF;
  PERFORM assert_period_open(v_post.effective_date);

  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', v_post.effective_date, 'EXPENSE-PAYMENT-REVERSAL:' || v_op.id, 'purchases', v_root::TEXT, v_rsn, v_uid)
  RETURNING id INTO v_rev;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_rev, v_post.financial_account_id, -v_post.signed_amount, v_post.effective_date, v_uid);

  IF v_kind = 'AT_REGISTRATION' THEN
    -- the expense becomes a pending one: a version without the payment (the chain keeps its root) and its obligation
    v_version := v_old.version_seq + 1;
    UPDATE purchases SET is_current = false WHERE id = v_old.id;
    INSERT INTO purchases (supplier_id, counterparty_name, economic_date, amount_net, amount_total, expense_category_id, subcategory, nature,
           project_id, fiscal_document_id, supplier_invoice_number, flock_id, paid_operation_id, is_current, version_seq, idempotency_key, created_by)
    VALUES (NULL, v_old.counterparty_name, v_old.economic_date, v_old.amount_net, v_old.amount_total, v_old.expense_category_id, v_old.subcategory,
            v_old.nature, v_old.project_id, v_old.fiscal_document_id, v_old.supplier_invoice_number, v_old.flock_id, NULL, true, v_version,
            'RECTIFY:' || v_old.id::TEXT || ':v' || v_version, v_uid)
    RETURNING id INTO v_new;
    INSERT INTO purchase_line (purchase_id, producto_id, feed_ingredient_id, descripcion, cantidad, unit_type, precio_unitario)
    SELECT v_new, producto_id, feed_ingredient_id, descripcion, cantidad, unit_type, precio_unitario FROM purchase_line WHERE purchase_id = v_old.id;
    INSERT INTO purchase_attachment (purchase_id, storage_path, file_name, content_type, byte_size, uploaded_by)
    SELECT v_new, storage_path, file_name, content_type, byte_size, v_uid FROM purchase_attachment WHERE purchase_id = v_old.id;
    UPDATE freight_allocation SET purchase_id = v_new WHERE purchase_id = v_old.id;
    INSERT INTO expense_payable (purchase_root_id, amount, due_date, origin, idempotency_key, reason, created_by)
    VALUES (v_root, v_old.amount_total, NULL, 'ERP', 'PAYMENT-REVERSAL:' || p_idempotency_key, v_rsn, v_uid)
    RETURNING id INTO v_payable;
  END IF;

  INSERT INTO expense_payment_reversal (kind, purchase_root_id, purchase_id, new_purchase_id, payable_id, payment_operation_id, expense_payable_payment_id,
         financial_account_id, amount, effective_date, reversal_operation_id, idempotency_key, reason, created_by)
  VALUES (v_kind, v_root, v_old.id, v_new, v_payable, v_op.id, CASE WHEN v_kind = 'PAYABLE_PAYMENT' THEN v_epp.id END,
          v_post.financial_account_id, -v_post.signed_amount, v_post.effective_date, v_rev, p_idempotency_key, v_rsn, v_uid)
  RETURNING * INTO v_row;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('purchases', v_old.id::TEXT, 'REVERSE_PAYMENT',
          jsonb_build_object('estado', 'PAGADO', 'payment_operation_id', v_op.id, 'amount', v_row.amount, 'account_id', v_row.financial_account_id,
                             'effective_date', v_row.effective_date),
          jsonb_build_object('estado', 'PENDIENTE', 'kind', v_kind, 'reversal_operation_id', v_rev, 'payable_id', v_payable, 'new_id', v_new, 'root_id', v_root),
          v_rsn, v_uid);
  RETURN jsonb_build_object('replayed', false, 'reversal_id', v_row.id, 'kind', v_kind, 'reversal_operation_id', v_rev,
    'purchase_root_id', v_root, 'payable_id', v_payable, 'new_purchase_id', v_new);
END $$;
