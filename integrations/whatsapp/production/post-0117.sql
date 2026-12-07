-- 0117 (gastos y rectificaciones) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again after
-- the first "Nuevo gasto" paid to a supplier and the first Editar / Rectificar. fin_purchase_audit needs an ADMIN session (the screen reads it).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No supplier name, e-mail, phone or bank identifier is printed.
WITH paid AS (SELECT o.id, o.operation_type::text AS op_type, o.effective_date FROM financial_operation o WHERE o.external_ref LIKE 'GASTO-PAGADO:%'),
     rect AS (SELECT a.id, a.entity_id, a.before_values b, a.after_values x FROM audit_events a WHERE a.action = 'RECTIFY_DETAILS'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 117 rows, last 0117', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '117|0117'),
  ('1_ESTADO', '0117 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0117'), '0117_expense_paid_supplier_rectify.sql:2fbae4f143aa'),
  ('1_ESTADO', 'the two RPCs definer, EXECUTE authenticated only; the trigger function definer without API EXECUTE',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('register_paid_supplier_purchase', 'rectify_purchase_details', 'purchase_allocation_cover_check')),
     'purchase_allocation_cover_check:truefalsefalsefalse,rectify_purchase_details:truefalsetruefalse,register_paid_supplier_purchase:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 145', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '145'),
  ('1_ESTADO', 'fin_purchase_audit security_invoker, SELECT authenticated (not anon); trg_purchases_allocation_cover enabled',
     (SELECT array_to_string(reloptions, ',') FROM pg_class WHERE oid = 'public.fin_purchase_audit'::regclass) || '|' || has_table_privilege('authenticated', 'public.fin_purchase_audit', 'SELECT')::text
       || has_table_privilege('anon', 'public.fin_purchase_audit', 'SELECT')::text || '|' || (SELECT tgenabled::text FROM pg_trigger WHERE tgname = 'trg_purchases_allocation_cover'),
     'security_invoker=true|truefalse|O'),
  ('2_PAGADOS', 'every paid supplier expense is ONE supplier payment with ONE posting, on a cash or bank account (never Mercado Pago), on the payment date',
     (SELECT count(*)::text FROM paid o WHERE o.op_type <> 'SUPPLIER_PAYMENT'
        OR (SELECT count(*) FROM financial_posting p WHERE p.financial_operation_id = o.id) <> 1
        OR EXISTS (SELECT 1 FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
                    WHERE p.financial_operation_id = o.id AND (a.account_type::text NOT IN ('CASH', 'BANK_ACCOUNT') OR p.signed_amount >= 0 OR p.effective_date <> o.effective_date))), '0'),
  ('2_PAGADOS', 'every paid supplier expense is allocated once, in full, to its own invoice, which carries no pending-expense obligation',
     (SELECT count(*)::text FROM paid o WHERE (SELECT count(*) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id) <> 1
        OR (SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id) <> -(SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id)
        OR EXISTS (SELECT 1 FROM purchase_payment_allocation a JOIN expense_payable e ON e.purchase_root_id = a.purchase_root_id WHERE a.financial_operation_id = o.id)), '0'),
  ('2_PAGADOS', 'no pending expense has a money movement of its own beyond its recorded payments (a pending expense moves no money)',
     (SELECT count(*)::text FROM expense_payable e WHERE EXISTS (SELECT 1 FROM financial_operation o WHERE o.source_entity_type = 'expense_payable' AND o.source_entity_id = e.id::text
        AND NOT EXISTS (SELECT 1 FROM expense_payable_payment pp WHERE pp.financial_operation_id = o.id))), '0'),
  ('3_RECTIFICACIONES', 'every rectification retired its version and points to the current chain: old not current, new exists with the next version and the same root',
     (SELECT count(*)::text FROM rect r WHERE EXISTS (SELECT 1 FROM purchases p WHERE p.id = r.entity_id::uuid AND p.is_current)
        OR NOT EXISTS (SELECT 1 FROM purchases n WHERE n.id = (r.x ->> 'new_id')::uuid AND n.version_seq = (r.x ->> 'version')::int AND purchase_chain_root(n.id) = (r.x ->> 'root_id')::uuid)), '0'),
  ('3_RECTIFICACIONES', 'every rectification carries its reason, its user, and every field before and after',
     (SELECT count(*)::text FROM audit_events a WHERE a.action = 'RECTIFY_DETAILS' AND (coalesce(btrim(a.reason), '') = '' OR a.performed_by IS NULL
        OR NOT (a.before_values ?& ARRAY['concept', 'expense_category_id', 'nature', 'economic_date', 'supplier_id', 'supplier_invoice_number', 'amount_total', 'amount_net', 'fiscal_document_id', 'version'])
        OR NOT (a.after_values ?& ARRAY['concept', 'expense_category_id', 'nature', 'economic_date', 'supplier_id', 'supplier_invoice_number', 'amount_total', 'amount_net', 'fiscal_document_id', 'version', 'new_id', 'root_id']))), '0'),
  ('3_RECTIFICACIONES', 'a purchase with a fiscal document kept its document, supplier, amounts and invoice number',
     (SELECT count(*)::text FROM rect r WHERE r.b ->> 'fiscal_document_id' IS NOT NULL
        AND (r.x ->> 'fiscal_document_id' IS DISTINCT FROM r.b ->> 'fiscal_document_id' OR r.x ->> 'supplier_id' IS DISTINCT FROM r.b ->> 'supplier_id'
             OR (r.x ->> 'amount_total')::numeric <> (r.b ->> 'amount_total')::numeric OR (r.x ->> 'amount_net')::numeric <> (r.b ->> 'amount_net')::numeric
             OR r.x ->> 'supplier_invoice_number' IS DISTINCT FROM r.b ->> 'supplier_invoice_number')), '0'),
  ('3_RECTIFICACIONES', 'no current supplier invoice below what is allocated to it (payments and cheques)',
     (SELECT count(*)::text FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total), '0'),
  ('3_RECTIFICACIONES', 'the supplier ledger of every supplier invoice chain = its current total (rectifications reversed and booked again)',
     (SELECT count(*)::text FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND EXISTS (SELECT 1 FROM rect r WHERE (r.x ->> 'root_id')::uuid = purchase_chain_root(p.id))
        AND (SELECT coalesce(sum(l.signed_amount), 0) FROM supplier_ledger l WHERE l.source_entity_type = 'purchases' AND l.movement_type IN ('PURCHASE', 'REVERSAL')
               AND l.source_entity_id IN (SELECT q.id::text FROM purchases q WHERE purchase_chain_root(q.id) = purchase_chain_root(p.id))) <> p.amount_total), '0'),
  ('3_RECTIFICACIONES', 'a paid expense without supplier kept the amount and date of its money movement',
     (SELECT count(*)::text FROM purchases p JOIN financial_posting fp ON fp.financial_operation_id = p.paid_operation_id
       WHERE p.is_current AND p.supplier_id IS NULL AND p.paid_operation_id IS NOT NULL AND EXISTS (SELECT 1 FROM rect r WHERE (r.x ->> 'root_id')::uuid = purchase_chain_root(p.id))
         AND (-fp.signed_amount <> p.amount_total OR fp.effective_date <> p.economic_date)), '0'),
  ('4_INTEGRIDAD', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('4_INTEGRIDAD', 'no Mercado Pago posting since the 0091 invariant without its movement or an audited exception',
     (SELECT count(*) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
       WHERE a.nombre = 'Mercado Pago' AND a.account_type = 'EXTERNAL_SERVICE' AND p.created_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0091')
         AND NOT EXISTS (SELECT 1 FROM mp_reconciliation r WHERE r.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM mp_source_exception e WHERE e.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM financial_operation o WHERE o.id = p.financial_operation_id AND o.source_entity_type = 'phase31_opening'))::text, '0'),
  ('4_INTEGRIDAD', 'no supplier payment allocated above what it paid; no pending expense paid above its amount',
     ((SELECT count(*) FROM financial_operation o WHERE o.operation_type::text = 'SUPPLIER_PAYMENT'
        AND coalesce((SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id), 0)
          > coalesce((SELECT -sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id), 0))
       + (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > e.amount))::text, '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|paid supplier expenses (Nuevo gasto) · amount|' || (SELECT count(*) || ' · ' || coalesce(-sum(p.signed_amount), 0) FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id WHERE o.external_ref LIKE 'GASTO-PAGADO:%')
UNION ALL SELECT 'info|rectifications (rows · chains)|' || (SELECT count(*) || ' · ' || count(DISTINCT after_values ->> 'root_id') FROM audit_events WHERE action = 'RECTIFY_DETAILS')
UNION ALL SELECT 'info|purchases (rows · current) / fiscal documents / allocations|' || (SELECT count(*) || ' · ' || count(*) FILTER (WHERE is_current) FROM purchases) || ' / ' || (SELECT count(*) FROM fiscal_document) || ' / ' || (SELECT count(*) FROM purchase_payment_allocation)
UNION ALL SELECT 'info|balances by account|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ' ORDER BY a.nombre) FROM financial_account a WHERE a.activo)
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting);
