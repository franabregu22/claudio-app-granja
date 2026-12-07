-- 0124 (caja-mejoras-v2: anular / editar gastos) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published
-- and again after the first annulment or amount correction. The due list and the cash flow need an ADMIN session (the screens and apply-0123.sh P2 read them).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No supplier name, e-mail, phone or bank identifier is printed.
WITH ann AS (SELECT a.*, (SELECT c.id FROM purchases c WHERE c.is_current AND purchase_chain_root(c.id) = a.purchase_root_id) AS cur FROM purchase_annulment a),
ends AS (SELECT a.financial_instrument_id AS ins, a.purchase_root_id AS root, a.amount FROM purchase_payment_allocation a JOIN financial_instrument i ON i.id = a.financial_instrument_id WHERE i.direction::text = 'RECEIVED'),
pi AS (SELECT a.entity_id::uuid AS root, (a.after_values ->> 'operation')::bigint AS op, (a.after_values ->> 'amount')::numeric AS amount FROM audit_events a WHERE a.action = 'PAY_INVOICE'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 124 rows, last 0124', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '124|0124'),
  ('1_ESTADO', '0124 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0124'), '0124_gastos_anular_y_editar.sql:29c7e0876269'),
  ('1_ESTADO', 'annul_expense: definer, EXECUTE authenticated only; the payment guard no API EXECUTE',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('annul_expense', 'fin_annulled_payment_guard')),
     'annul_expense:truefalsetruefalse,fin_annulled_payment_guard:truefalsefalsefalse'),
  ('2_ANULACIONES', 'every annulled expense has nothing paid, allocated or linked, and its current version is the one annulled',
     (SELECT count(*) FROM ann a WHERE a.cur IS DISTINCT FROM a.purchase_id OR purchase_allocated_amount(a.purchase_root_id) > 0
        OR EXISTS (SELECT 1 FROM expense_payable e WHERE e.purchase_root_id = a.purchase_root_id AND expense_payable_paid(e.id) > 0)
        OR EXISTS (SELECT 1 FROM purchase_mp_link l WHERE l.purchase_root_id = a.purchase_root_id))::text, '0'),
  ('2_ANULACIONES', 'every annulled supplier expense has its REVERSAL (−total) in the supplier ledger; none without supplier has one',
     (SELECT count(*) FROM ann a WHERE (a.supplier_id IS NOT NULL) <> (a.supplier_ledger_id IS NOT NULL)
        OR (a.supplier_ledger_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM supplier_ledger s WHERE s.id = a.supplier_ledger_id AND s.movement_type::text = 'REVERSAL' AND s.signed_amount = -a.amount_total)))::text, '0'),
  ('2_ANULACIONES', 'an annulled expense is in no read model: pending, invoices, calendar',
     ((SELECT count(*) FROM fin_expense_payables WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann))
       + (SELECT count(*) FROM fin_purchase_payment_status WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann))
       + (SELECT count(*) FROM fin_payment_calendar WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann)))::text, '0'),   -- P&L: an ADMIN view, covered by fin_expense_annul B-6
  ('2_ANULACIONES', 'no pending expense paid above its amount in force (current version)', (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > expense_payable_amount(e.id))::text, '0'),
  ('1_ESTADO', '0121 / 0122 / 0123 ledger rows = repository files (name + sha256[0..12])',
     (SELECT string_agg(filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0121', '0122', '0123')),
     '0121_cuentas_a_pagar_plan_pagos.sql:dfc3c04ab3d7,0122_caja_flujo_de_caja.sql:2c6f9ec55c65,0123_cartera_cheques_endoso.sql:8c16fba1cdce'),
  ('1_ESTADO', 'the five new RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_payment_plan', 'pay_plan_item', 'issue_plan_item_instruments', 'fin_cash_flow', 'endorse_cheque_to_payable')),
     'endorse_cheque_to_payable:truefalsetruefalse,fin_cash_flow:truefalsetruefalse,issue_plan_item_instruments:truefalsetruefalse,pay_plan_item:truefalsetruefalse,set_payment_plan:truefalsetruefalse'),
  ('1_ESTADO', 'fin_operation_list: only the 0120 signature', (to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer)') IS NOT NULL)::text || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fin_operation_list'), 'true|1'),
  ('1_ESTADO', 'the three RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_operation_list', 'fin_operation_timeline', 'pay_purchase_invoice')),
     'fin_operation_list:truefalsetruefalse,fin_operation_timeline:truefalsetruefalse,pay_purchase_invoice:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 157', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '157'),
  ('2_PLANES', 'every plan in force adds up to at most what its obligation had when it was set; no item covered above its amount',
     (SELECT count(*) FROM payment_plan_item i WHERE payment_plan_item_covered(i.id) > i.amount)::text, '0'),
  ('2_PLANES', 'every endorsement against an invoice is ONE allocation of an ENDORSED client cheque to that supplier, never above the cheque',
     (SELECT count(*) FROM ends e JOIN financial_instrument i ON i.id = e.ins JOIN purchases p ON p.id = e.root
       WHERE i.estado::text NOT IN ('ENDORSED', 'REJECTED') OR e.amount > i.amount OR i.endorsed_to_supplier_id IS DISTINCT FROM (SELECT c.supplier_id FROM purchases c WHERE c.is_current AND purchase_chain_root(c.id) = e.root))::text, '0'),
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
UNION ALL SELECT 'info|annulled expenses (rows · amount · with supplier)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount_total), 0) || ' · ' || count(*) FILTER (WHERE supplier_id IS NOT NULL) FROM ann)
UNION ALL SELECT 'info|invoices paid from their row (rows · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM pi)
UNION ALL SELECT 'info|payment plans (obligations · items in force · links chosen / oldest first)|' || (SELECT count(DISTINCT purchase_root_id) || ' · ' || count(*) FILTER (WHERE plan_version = payment_plan_current_version(purchase_root_id)) FROM payment_plan_item)
       || ' · ' || (SELECT count(*) FILTER (WHERE chosen) || ' / ' || count(*) FILTER (WHERE NOT chosen) FROM payment_plan_item_link)
UNION ALL SELECT 'info|client cheques endorsed against an invoice (rows · allocated)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM ends)
UNION ALL SELECT 'info|pending rows (expenses · invoices · own cheques without invoice · client cheques · anticipated transfers)|'
       || (SELECT count(*) FROM fin_expense_payables WHERE pending > 0) || ' · ' || (SELECT count(*) FROM fin_purchase_payment_status WHERE amount_total - debited - other_payments > 0) || ' · '
       || (SELECT count(*) FROM financial_instrument i WHERE i.direction::text = 'ISSUED' AND i.estado::text = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)) || ' · '
       || (SELECT count(*) FROM financial_instrument WHERE direction::text = 'RECEIVED' AND estado::text IN ('RECEIVED', 'DEPOSITED')) || ' · ' || (SELECT count(*) FROM fin_transfer_intent WHERE status = 'PENDIENTE')
       || ' · Mercado Pago expenses to link ' || (SELECT count(*) FROM purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id))
UNION ALL SELECT 'info|balances by account|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ' ORDER BY a.nombre) FROM financial_account a WHERE a.activo)
UNION ALL SELECT 'info|financial operations / postings · sum · allocations|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting) || ' · ' || (SELECT count(*) FROM purchase_payment_allocation);
