-- 0109 (nombre y apellido de usuarios) — PRODUCTION preflight, STRICTLY READ-ONLY (one REPEATABLE READ READ ONLY
-- transaction, rolled back). Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value. No secret, e-mail, phone or bank
-- identifier is printed.
\set ON_ERROR_STOP 1
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH c(grp, name, got, expected) AS (VALUES
  ('1_IDENTIDAD', 'database postgres, ERP fingerprint (ledger + perfiles + purchases), no staging schema sim',
     current_database() || '|' || (to_regclass('migration_ledger.applied') IS NOT NULL) || (to_regclass('public.perfiles') IS NOT NULL)
       || (to_regclass('public.purchases') IS NOT NULL) || (to_regnamespace('sim') IS NULL), 'postgres|truetruetruetrue'),
  ('1_IDENTIDAD', 'server major version 17', split_part(current_setting('server_version'), '.', 1), '17'),
  ('1_IDENTIDAD', 'default transaction read-only in this session', current_setting('transaction_read_only'), 'on'),
  ('2_LEDGER', 'ledger 108 rows, first 0001, last 0108',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '108|0001|0108'),
  ('2_LEDGER', 'versions 0001…0108 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 108) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0109 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0108')::text, '0'),
  ('2_LEDGER', '0106 / 0107 / 0108 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0106', '0107', '0108')),
     '0106:0106_pending_expenses.sql:1d13e307f13c,0107:0107_pending_expense_commit_check.sql:9ab323a85910,0108:0108_collection_reversal.sql:7152210b6700'),
  ('2_LEDGER', 'historical CRLF rows 0042 / 0046 as recorded (sha256[0..12])',
     (SELECT string_agg(version || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0042', '0046')), '0042:c98b9ef24aeb,0046:0fee172d057b'),
  ('3_BLOQUEOS', 'no prepared (two-phase) transaction', (SELECT count(*) FROM pg_prepared_xacts)::text, '0'),
  ('3_BLOQUEOS', 'no session blocked by another', (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)::text, '0'),
  ('3_BLOQUEOS', 'no session idle in transaction for more than 60 s',
     (SELECT count(*) FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::text, '0'),
  ('3_BLOQUEOS', 'the migration runner lock (hashtext target_v1_migration_runner) is free',
     (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.objid::bigint = (hashtext('target_v1_migration_runner')::bigint & 4294967295))::text, '0'),
  ('4_ESTADO', '0109 absent: perfiles has no nombre / apellido, no set_profile_name',
     (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'perfiles' AND column_name IN ('nombre', 'apellido')) || '|'
       || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'set_profile_name'),
     '0|0'),
  ('4_ESTADO', 'perfiles as 0007 / 0013 left it: columns, RLS on, SELECT for authenticated only, the four policies, no trigger',
     (SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'perfiles') || '|'
       || (SELECT relrowsecurity::text || relforcerowsecurity::text || ':' || coalesce(relacl::text, 'NULL') FROM pg_class WHERE oid = 'public.perfiles'::regclass) || '|'
       || (SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'perfiles') || '|'
       || (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.perfiles'::regclass AND NOT tgisinternal),
     'id,email,rol_type,activo,created_at,updated_at|truefalse:{postgres=arwdDxtm/postgres,authenticated=r/postgres}|perfiles_admin_insert:INSERT,perfiles_admin_select:SELECT,perfiles_admin_update:UPDATE,perfiles_self_select:SELECT|0'),
  ('4_ESTADO', 'fin_customer_collections is the 0108 view (definition md5, 22 columns, security_invoker, SELECT authenticated only)',
     md5(pg_get_viewdef('public.fin_customer_collections'::regclass)) || '|'
       || (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fin_customer_collections') || '|'
       || (SELECT (reloptions @> ARRAY['security_invoker=true']) || ':' || relacl::text FROM pg_class WHERE oid = 'public.fin_customer_collections'::regclass),
     'aa5193fcd40e34176ecf49350296671b|22|true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'),
  ('5_COBROS', 'every collection has exactly one COLLECTION operation, one posting on its own account for its amount, one client-ledger COLLECTION',
     (SELECT count(*) FROM collections c WHERE
        (SELECT count(*) FROM financial_operation o WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = c.id::text) <> 1
        OR (SELECT count(*) FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id
             WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = c.id::text
               AND p.financial_account_id = c.financial_account_id AND p.signed_amount = c.amount) <> 1
        OR (SELECT count(*) FROM client_ledger l WHERE l.movement_type = 'COLLECTION' AND l.source_entity_type = 'collections' AND l.source_entity_id = c.id::text) <> 1)::text,
     '0'),
  ('5_COBROS', 'every collection reversal is consistent: one ADJUSTMENT posting −amount on the original account + one client-ledger REVERSAL +amount',
     (SELECT count(*) FROM collection_reversal r JOIN collections c ON c.id = r.collection_id WHERE
        (SELECT count(*) FROM financial_posting p WHERE p.financial_operation_id = r.reversal_operation_id AND p.financial_account_id = c.financial_account_id AND p.signed_amount = -c.amount) <> 1
        OR (SELECT count(*) FROM client_ledger l WHERE l.id = r.client_reversal_ledger_id AND l.movement_type = 'REVERSAL' AND l.signed_amount = c.amount) <> 1)::text, '0'),
  ('5_DEPENDENCIAS', 'no WhatsApp draft in the middle of a confirmation', (SELECT count(*) FROM wa.draft WHERE state = 'CONFIRMING')::text, '0'),
  ('6_PERFILES', 'application SECURITY DEFINER set = 120 (POST_0108; 121 after 0109)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '120'),
  ('8_RESTAURABLE', 'no row violates a validated foreign key in public / migration_ledger / wa (orphans make a logical restore fail)',
     (SELECT coalesce(sum(n), 0) || coalesce(':' || string_agg(conname || '=' || n, ',' ORDER BY conname) FILTER (WHERE n > 0), '') FROM (
        SELECT c.conname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s ch WHERE %s AND NOT EXISTS (SELECT 1 FROM %s pa WHERE %s)',
                 c.conrelid::regclass,
                 (SELECT string_agg(format('ch.%I IS NOT NULL', a.attname), ' AND ') FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k),
                 c.confrelid::regclass,
                 (SELECT string_agg(format('pa.%I = ch.%I', pa.attname, ca.attname), ' AND ') FROM unnest(c.conkey, c.confkey) AS u(ck, pk)
                    JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = u.ck JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = u.pk)),
               false, true, '')))[1]::text::bigint AS n
          FROM pg_constraint c WHERE c.contype = 'f' AND c.convalidated
           AND c.connamespace IN ('public'::regnamespace, 'migration_ledger'::regnamespace, 'wa'::regnamespace)) f), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|server_version|' || current_setting('server_version')
UNION ALL SELECT 'info|WhatsApp bot (live: messages may arrive during the window)|' || (SELECT CASE WHEN enabled THEN 'ENABLED' ELSE 'disabled' END FROM wa.config) || ' · senders ' || (SELECT count(*) FROM wa.sender WHERE activo)
UNION ALL SELECT 'info|collections (cash / bank / Mercado Pago account / Feria) · amount|' || (SELECT count(*) FILTER (WHERE a.account_type = 'CASH') || ' / ' || count(*) FILTER (WHERE a.account_type = 'BANK_ACCOUNT') || ' / '
       || count(*) FILTER (WHERE a.account_type = 'EXTERNAL_SERVICE') || ' / ' || count(*) FILTER (WHERE c.sales_session_id IS NOT NULL) || ' · ' || coalesce(sum(c.amount), 0)
       FROM collections c JOIN financial_account a ON a.id = c.financial_account_id)
UNION ALL SELECT 'info|client ledger (rows · sum) / MP client allocations (rows · net)|' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM client_ledger) || ' / '
       || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM mp_client_allocation)
UNION ALL SELECT 'info|ERP profiles (active / total) · collection reversals|' || (SELECT count(*) FILTER (WHERE activo) || ' / ' || count(*) FROM perfiles) || ' · ' || (SELECT count(*) FROM collection_reversal)
UNION ALL SELECT 'info|active bank-statement matches|' || (SELECT count(*) FROM fin_statement_match WHERE reversed_at IS NULL)
UNION ALL SELECT 'info|financial operations / postings|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) FROM financial_posting)
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend');
ROLLBACK;
