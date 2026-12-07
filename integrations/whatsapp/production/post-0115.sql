-- 0115 (cheques debitados antes del corte bancario) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is
-- published and again after each cheque marked "Debitado antes del corte". The candidates themselves need an ADMIN session (the screen and
-- apply-0115.sh P2 read them).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No client name, e-mail, phone or bank identifier is printed.
WITH c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 115 rows, last 0115', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '115|0115'),
  ('1_ESTADO', '0115 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0115'), '0115_fin_instrument_precut_debit.sql:8b2f162a38e8'),
  ('1_ESTADO', 'the two RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_instrument_precut_candidates', 'fin_mark_instrument_debited_precut')),
     'fin_instrument_precut_candidates:truefalsetruefalse,fin_mark_instrument_debited_precut:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 137', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '137'),
  ('1_ESTADO', 'the evidence is immutable and RLS-protected; a cheque debited before the cut stays debited (both triggers enabled)',
     (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.fin_instrument_precut_debit'::regclass) || '|'
       || (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND tgname IN ('trg_fin_instrument_precut_debit_immutable', 'trg_financial_instrument_precut_final')),
     'true|2'),
  ('2_REGISTRO', 'every evidence row: an own instrument now DEBITED on the date of its line; the line on its bank account for exactly −amount, its number = the cheque number, before the active cut it was checked against',
     (SELECT count(*)::text FROM fin_instrument_precut_debit d JOIN financial_instrument i ON i.id = d.financial_instrument_id JOIN fin_statement_line l ON l.id = d.statement_line_id
       WHERE i.direction <> 'ISSUED' OR i.estado <> 'DEBITED' OR i.debited_date IS DISTINCT FROM d.debited_date OR d.debited_date <> l.value_date
          OR l.financial_account_id IS DISTINCT FROM i.bank_account_id OR l.signed_amount <> -i.amount
          OR ltrim(btrim(l.bank_reference), '0') IS DISTINCT FROM ltrim(btrim(i.cheque_number), '0')
          OR fin_statement_line_cut_class(l.id) IS DISTINCT FROM 'PRE_CUTOVER'
          OR d.cutover_id IS DISTINCT FROM (SELECT x.id FROM fin_statement_cutover x WHERE x.financial_account_id = l.financial_account_id AND x.superseded_at IS NULL)), '0'),
  ('2_REGISTRO', 'no money moved: each such instrument has exactly one DEBITED event, without an operation, and no event with an operation after the issue',
     (SELECT count(*)::text FROM fin_instrument_precut_debit d
       WHERE (SELECT count(*) FROM financial_instrument_event e WHERE e.financial_instrument_id = d.financial_instrument_id AND e.event_type = 'DEBITED' AND e.financial_operation_id IS NULL) <> 1
          OR EXISTS (SELECT 1 FROM financial_instrument_event e WHERE e.financial_instrument_id = d.financial_instrument_id AND e.event_type <> 'ISSUED' AND e.financial_operation_id IS NOT NULL)), '0'),
  ('2_REGISTRO', 'no evidence line is also matched or booked as a charge',
     (SELECT count(*)::text FROM fin_instrument_precut_debit d
       WHERE EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = d.statement_line_id AND m.reversed_at IS NULL)
          OR EXISTS (SELECT 1 FROM fin_statement_charge_booking b WHERE b.statement_line_id = d.statement_line_id)), '0'),
  ('2_REGISTRO', 'one DEBIT_PRE_CUTOVER audit per evidence row',
     ((SELECT count(*) FROM audit_events WHERE action = 'DEBIT_PRE_CUTOVER') - (SELECT count(*) FROM fin_instrument_precut_debit))::text, '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|cheques debited before the cut (count · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(i.amount), 0) FROM fin_instrument_precut_debit d JOIN financial_instrument i ON i.id = d.financial_instrument_id)
UNION ALL SELECT 'info|own instruments still to be debited (count · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM financial_instrument WHERE direction = 'ISSUED' AND estado = 'ISSUED')
UNION ALL SELECT 'info|BNA: ERP balance · post-cut lines unmatched (lines · amount)|' || (SELECT sum(p.signed_amount) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE a.nombre = 'BNA')
       || ' · ' || (SELECT count(*) || ' · ' || coalesce(sum(l.signed_amount), 0) FROM fin_statement_line l JOIN financial_account a ON a.id = l.financial_account_id
                     WHERE a.nombre = 'BNA' AND fin_statement_line_cut_class(l.id) = 'POST_CUTOVER' AND NOT EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = l.id AND m.reversed_at IS NULL))
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting)
