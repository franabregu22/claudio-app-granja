-- 0113 (historial financiero unificado de Caja) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published.
-- The RPC itself needs an ADMIN session (the screen and apply-0113.sh P2 call it); here, what it reads and what must not have moved.
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No client name, e-mail, phone or bank identifier is printed.
WITH c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 113 rows, last 0113', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '113|0113'),
  ('1_ESTADO', '0113 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0113'), '0113_fin_movement_history.sql:35d49491fbcd'),
  ('1_ESTADO', 'fin_movement_history: definer, stable, EXECUTE authenticated only',
     (SELECT p.prosecdef::text || p.provolatile::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.fin_movement_history(date,date,uuid,text,text,numeric,integer,integer)')), 'truesfalsetruefalse'),
  ('1_ESTADO', 'fin_movement_class: no API EXECUTE',
     (SELECT has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.fin_movement_class(text,text)')), 'falsefalsefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 133', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '133'),
  ('1_ESTADO', '0112 guards still enabled', (SELECT count(*)::text FROM pg_trigger WHERE tgenabled = 'O' AND tgname IN ('trg_mp_client_allocation_manual_guard', 'trg_mp_payer_client_map_guard')), '2'),
  ('2_DATOS', 'every operation type has a kind and a Spanish name',
     (SELECT count(*)::text FROM pg_enum e CROSS JOIN LATERAL fin_movement_class(e.enumlabel, NULL) k WHERE e.enumtypid = 'financial_operation_type'::regtype AND (k.kind IS NULL OR k.label = e.enumlabel)), '0'),
  ('2_DATOS', 'every posting carries its operation date', (SELECT count(*)::text FROM financial_posting p JOIN financial_operation o ON o.id = p.financial_operation_id WHERE p.effective_date <> o.effective_date), '0'),
  ('2_DATOS', 'no operation of a declared collection (they are not movements)', (SELECT count(*)::text FROM financial_operation WHERE source_entity_type LIKE 'declared%'), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|operations with a posting (the history total) · without one|' || (SELECT count(*) FROM financial_operation o WHERE EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id))
       || ' · ' || (SELECT count(*) FROM financial_operation o WHERE NOT EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id))
UNION ALL SELECT 'info|history rows by kind|' || (SELECT string_agg(kind || '=' || n, ' · ' ORDER BY kind) FROM (SELECT k.kind, count(*) AS n FROM financial_operation o CROSS JOIN LATERAL fin_movement_class(o.operation_type::text, o.external_ref) k
       WHERE EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id) GROUP BY 1) q)
UNION ALL SELECT 'info|account balances (Σ posting)|' || (SELECT string_agg(a.nombre || '=' || coalesce(s, 0), ' · ' ORDER BY a.nombre) FROM financial_account a LEFT JOIN LATERAL (SELECT sum(signed_amount) AS s FROM financial_posting p WHERE p.financial_account_id = a.id) x ON true WHERE a.activo)
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting)
