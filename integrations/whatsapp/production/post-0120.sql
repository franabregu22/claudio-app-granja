-- 0120 (rediseño de caja) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again after the first
-- invoice paid from its row. The list itself needs an ADMIN session (the screen and apply-0119.sh P2 read it).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No supplier name, e-mail, phone or bank identifier is printed.
WITH pi AS (SELECT a.entity_id::uuid AS root, (a.after_values ->> 'operation')::bigint AS op, (a.after_values ->> 'amount')::numeric AS amount FROM audit_events a WHERE a.action = 'PAY_INVOICE'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 120 rows, last 0120', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '120|0120'),
  ('1_ESTADO', '0120 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0120'), '0120_todas_las_operaciones_detalle.sql:86cc0811e43e'),
  ('1_ESTADO', 'fin_operation_list: only the 0120 signature', (to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer)') IS NOT NULL)::text || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fin_operation_list'), 'true|1'),
  ('1_ESTADO', 'the three RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_operation_list', 'fin_operation_timeline', 'pay_purchase_invoice')),
     'fin_operation_list:truefalsetruefalse,fin_operation_timeline:truefalsetruefalse,pay_purchase_invoice:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 149', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '149'),
  ('2_PAGOS', 'every invoice paid from its row is ONE supplier payment, ONE posting on a cash or bank account (never Mercado Pago) and ONE allocation of the same amount to that invoice',
     (SELECT count(*)::text FROM pi WHERE (SELECT o.operation_type::text FROM financial_operation o WHERE o.id = pi.op) IS DISTINCT FROM 'SUPPLIER_PAYMENT'
        OR (SELECT count(*) FROM financial_posting p WHERE p.financial_operation_id = pi.op) <> 1
        OR EXISTS (SELECT 1 FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE p.financial_operation_id = pi.op AND (a.account_type::text NOT IN ('CASH', 'BANK_ACCOUNT') OR p.signed_amount <> -pi.amount))
        OR (SELECT count(*) || ':' || sum(x.amount) FROM purchase_payment_allocation x WHERE x.financial_operation_id = pi.op AND x.purchase_root_id = pi.root) <> ('1:' || pi.amount)), '0'),
  ('2_PAGOS', 'no current supplier invoice below what is allocated to it; no supplier payment allocated above what it paid; no pending expense paid above its amount',
     ((SELECT count(*) FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total)
       + (SELECT count(*) FROM financial_operation o WHERE o.operation_type::text = 'SUPPLIER_PAYMENT'
            AND coalesce((SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id), 0) > coalesce((SELECT -sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id), 0))
       + (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > e.amount))::text, '0'),
  ('3_INTEGRIDAD', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('3_INTEGRIDAD', 'no Mercado Pago posting since the 0091 invariant without its movement or an audited exception',
     (SELECT count(*) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
       WHERE a.nombre = 'Mercado Pago' AND a.account_type = 'EXTERNAL_SERVICE' AND p.created_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0091')
         AND NOT EXISTS (SELECT 1 FROM mp_reconciliation r WHERE r.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM mp_source_exception e WHERE e.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM financial_operation o WHERE o.id = p.financial_operation_id AND o.source_entity_type = 'phase31_opening'))::text, '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|invoices paid from their row (rows · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM pi)
UNION ALL SELECT 'info|pending rows (expenses · invoices · own cheques without invoice · client cheques · anticipated transfers)|'
       || (SELECT count(*) FROM fin_expense_payables WHERE pending > 0) || ' · ' || (SELECT count(*) FROM fin_purchase_payment_status WHERE amount_total - debited - other_payments > 0) || ' · '
       || (SELECT count(*) FROM financial_instrument i WHERE i.direction::text = 'ISSUED' AND i.estado::text = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)) || ' · '
       || (SELECT count(*) FROM financial_instrument WHERE direction::text = 'RECEIVED' AND estado::text IN ('RECEIVED', 'DEPOSITED')) || ' · ' || (SELECT count(*) FROM fin_transfer_intent WHERE status = 'PENDIENTE')
       || ' · Mercado Pago expenses to link ' || (SELECT count(*) FROM purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id))
UNION ALL SELECT 'info|balances by account|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ' ORDER BY a.nombre) FROM financial_account a WHERE a.activo)
UNION ALL SELECT 'info|financial operations / postings · sum · allocations|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting) || ' · ' || (SELECT count(*) FROM purchase_payment_allocation);
