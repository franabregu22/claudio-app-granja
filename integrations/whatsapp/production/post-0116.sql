-- 0116 (simplificación de Caja) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again after
-- the first anticipated transfer or tax association. fin_movement_list needs an ADMIN session (the screen and apply-0116.sh P2 read it).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No client name, e-mail, phone or bank identifier is printed.
WITH c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 116 rows, last 0116', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '116|0116'),
  ('1_ESTADO', '0116 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0116'), '0116_caja_movements_transfers.sql:f344915021ed'),
  ('1_ESTADO', 'the five RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_movement_list', 'fin_register_transfer_intent', 'fin_link_transfer_intent', 'fin_cancel_transfer_intent', 'fin_relate_bank_tax')),
     'fin_cancel_transfer_intent:truefalsetruefalse,fin_link_transfer_intent:truefalsetruefalse,fin_movement_list:truefalsetruefalse,fin_register_transfer_intent:truefalsetruefalse,fin_relate_bank_tax:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 142', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '142'),
  ('1_ESTADO', 'fin_transfer_intent: RLS on, read by ADMIN only, not writable through the API',
     (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.fin_transfer_intent'::regclass) || '|' || has_table_privilege('authenticated', 'public.fin_transfer_intent', 'SELECT')::text
       || '|' || has_table_privilege('authenticated', 'public.fin_transfer_intent', 'INSERT,UPDATE,DELETE')::text || '|' || (SELECT count(*) FROM pg_policies WHERE tablename = 'fin_transfer_intent'),
     'true|true|false|1'),
  ('2_INTEGRIDAD', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('2_INTEGRIDAD', 'every linked intent is exactly its transfer (amount out of its origin, into its destination); a pending or cancelled one has no operation',
     (SELECT count(*)::text FROM fin_transfer_intent i
       WHERE (i.status = 'VINCULADA' AND (SELECT string_agg(p.financial_account_id::text || ':' || p.signed_amount, ',' ORDER BY p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = i.transfer_operation_id)
                                         IS DISTINCT FROM (i.from_account_id::text || ':' || (-i.amount)::numeric(15,2) || ',' || i.to_account_id::text || ':' || i.amount::numeric(15,2)))
          OR (i.status <> 'VINCULADA' AND i.transfer_operation_id IS NOT NULL)), '0'),
  ('2_INTEGRIDAD', 'every tax related to a transfer is a debits/credits tax on one of its accounts',
     (SELECT count(*)::text FROM bank_tax_charge t WHERE t.related_operation_id IS NOT NULL
        AND (t.tax_kind::text <> 'DEBITOS_CREDITOS' OR NOT EXISTS (SELECT 1 FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id
                                                                  WHERE o.id = t.related_operation_id AND o.operation_type::text = 'TRANSFER' AND p.financial_account_id = t.financial_account_id))), '0'),
  ('2_INTEGRIDAD', 'no tax counted twice: no statement line booked as a charge while a recorded tax of the same account, amount and ±3 days was already there and unmatched',
     (SELECT count(*)::text FROM fin_statement_charge_booking b JOIN fin_statement_line l ON l.id = b.statement_line_id
       WHERE b.booked_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0116')
         AND EXISTS (SELECT 1 FROM bank_tax_charge t JOIN financial_posting p ON p.financial_operation_id = t.financial_operation_id AND p.financial_account_id = l.financial_account_id
                      WHERE t.financial_operation_id <> b.financial_operation_id AND p.signed_amount = l.signed_amount AND p.effective_date BETWEEN l.value_date - 3 AND l.value_date + 3
                        AND p.created_at < b.booked_at)), '0'),
  ('2_INTEGRIDAD', 'one posting matched at most once; one line matched at most once',
     ((SELECT count(*) FROM (SELECT financial_posting_id FROM fin_statement_match WHERE reversed_at IS NULL GROUP BY 1 HAVING count(*) > 1) x)
       + (SELECT count(*) FROM (SELECT statement_line_id FROM fin_statement_match WHERE reversed_at IS NULL GROUP BY 1 HAVING count(*) > 1) y))::text, '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|anticipated transfers by state|' || coalesce((SELECT string_agg(status || '=' || n, ', ' ORDER BY status) FROM (SELECT status, count(*) n FROM fin_transfer_intent GROUP BY 1) q), 'none')
UNION ALL SELECT 'info|taxes related to a transfer · associated after 0116|' || (SELECT count(*) FROM bank_tax_charge WHERE related_operation_id IS NOT NULL) || ' · ' || (SELECT count(*) FROM audit_events WHERE action = 'RELATE_BANK_TAX')
UNION ALL SELECT 'info|BNA: ERP balance · post-cut lines unmatched (lines · amount)|' || (SELECT sum(p.signed_amount) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE a.nombre = 'BNA')
       || ' · ' || (SELECT count(*) || ' · ' || coalesce(sum(l.signed_amount), 0) FROM fin_statement_line l JOIN financial_account a ON a.id = l.financial_account_id
                     WHERE a.nombre = 'BNA' AND fin_statement_line_cut_class(l.id) = 'POST_CUTOVER' AND NOT EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = l.id AND m.reversed_at IS NULL))
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting)
