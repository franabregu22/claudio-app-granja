-- ADR-025 — PRODUCTION preflight of 0101 + 0102, STRICTLY READ-ONLY (one REPEATABLE READ READ ONLY transaction, rolled back).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value. No secret, e-mail, phone or bank identifier is printed.
\set ON_ERROR_STOP 1
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH c(grp, name, got, expected) AS (VALUES
  -- 1 identity
  ('1_IDENTIDAD', 'database postgres, ERP fingerprint (ledger + perfiles + purchases), no staging schema sim',
     current_database() || '|' || (to_regclass('migration_ledger.applied') IS NOT NULL) || (to_regclass('public.perfiles') IS NOT NULL)
       || (to_regclass('public.purchases') IS NOT NULL) || (to_regnamespace('sim') IS NULL), 'postgres|truetruetruetrue'),
  ('1_IDENTIDAD', 'server major version 17', split_part(current_setting('server_version'), '.', 1), '17'),
  ('1_IDENTIDAD', 'default transaction read-only in this session', current_setting('transaction_read_only'), 'on'),
  -- 2 ledger
  ('2_LEDGER', 'ledger 100 rows, first 0001, last 0100',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '100|0001|0100'),
  ('2_LEDGER', 'versions 0001…0100 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 100) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0101 / 0102 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0100')::text, '0'),
  ('2_LEDGER', '0099 / 0100 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0099', '0100')),
     '0099:0099_expense_category_parent_required.sql:2e3309d5c675,0100:0100_pedidos_numero_delivered_by.sql:260710c0b10b'),
  ('2_LEDGER', 'historical CRLF rows 0042 / 0046 as recorded (sha256[0..12])',
     (SELECT string_agg(version || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0042', '0046')), '0042:c98b9ef24aeb,0046:0fee172d057b'),
  -- 3 locks / incomplete work
  ('3_BLOQUEOS', 'no prepared (two-phase) transaction', (SELECT count(*) FROM pg_prepared_xacts)::text, '0'),
  ('3_BLOQUEOS', 'no session blocked by another', (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)::text, '0'),
  ('3_BLOQUEOS', 'no session idle in transaction for more than 60 s',
     (SELECT count(*) FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::text, '0'),
  ('3_BLOQUEOS', 'the migration runner lock (hashtext target_v1_migration_runner) is free',
     (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.objid::bigint = (hashtext('target_v1_migration_runner')::bigint & 4294967295))::text, '0'),
  -- 4 nothing of 0101 / 0102 exists yet (no partial apply)
  ('4_AUSENCIA', '0101 tables / view absent',
     (to_regclass('public.expense_pending_classification') IS NULL AND to_regclass('public.expense_pending_resolution') IS NULL
      AND to_regclass('public.fin_expense_pending_classification') IS NULL)::text, 'true'),
  ('4_AUSENCIA', '0101 functions absent (register / classify / check / integrity / close guard)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('register_unclassified_expense', 'classify_pending_expense',
        'expense_pending_check', 'expense_pending_integrity', 'expense_pending_close_guard'))::text, '0'),
  ('4_AUSENCIA', '0101 triggers absent', (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'trg\_expense\_pending\_%')::text, '0'),
  ('4_AUSENCIA', 'pnl_summary has no gastos_sin_clasificar column yet',
     (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pnl_summary' AND column_name = 'gastos_sin_clasificar')::text, '0'),
  ('4_AUSENCIA', '0102: schema wa, public.wa_* and fin_mp_whatsapp_notes absent',
     ((to_regnamespace('wa') IS NULL) AND (to_regclass('public.fin_mp_whatsapp_notes') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%'))::text, 'true'),
  -- 5 what 0101 / 0102 depend on
  ('5_DEPENDENCIAS', 'the four accounting RPC signatures checked by the 0102 guard',
     ((to_regprocedure('public.register_casual_purchase(date,numeric,numeric,uuid,varchar,purchase_nature,uuid,payment_method,varchar,varchar,jsonb,jsonb,jsonb,uuid,uuid,text,text)') IS NOT NULL)
      AND (to_regprocedure('public.register_purchase(uuid,date,numeric,numeric,uuid,varchar,purchase_nature,jsonb,jsonb,varchar,uuid,uuid,varchar,uuid,text)') IS NOT NULL)
      AND (to_regprocedure('public.register_purchase_with_fiscal_document(uuid,date,numeric,numeric,uuid,purchase_nature,jsonb,jsonb,varchar,fiscal_document_type,date,numeric,numeric,jsonb,varchar,uuid,varchar,uuid,text)') IS NOT NULL)
      AND (to_regprocedure('public.register_fiscal_document(fiscal_document_type,fiscal_direction,date,date,numeric,numeric,jsonb,uuid,uuid,varchar,text,varchar,varchar)') IS NOT NULL))::text, 'true'),
  ('5_DEPENDENCIAS', 'helpers used by 0101: fin_evidence_immutable_guard(), current_app_role(), auth.uid()',
     ((to_regprocedure('public.fin_evidence_immutable_guard()') IS NOT NULL) AND (to_regprocedure('public.current_app_role()') IS NOT NULL)
      AND (to_regprocedure('auth.uid()') IS NOT NULL))::text, 'true'),
  ('5_DEPENDENCIAS', 'pnl_line_item / pnl_summary definitions = the 0100 state (0101 replaces them)',
     (SELECT string_agg(c.relname || ':' || md5(pg_get_viewdef(c.oid)), ',' ORDER BY c.relname) FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_line_item', 'pnl_summary')),
     'pnl_line_item:e77d8769e18e139c9a2c569ce921b035,pnl_summary:b41d8193a955ba9ad1c2ad65186f94b4'),
  ('5_DEPENDENCIAS', 'no other view depends on pnl_line_item / pnl_summary',
     (SELECT count(DISTINCT v.oid) FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid JOIN pg_class v ON v.oid = r.ev_class
       WHERE d.refobjid IN ('public.pnl_line_item'::regclass, 'public.pnl_summary'::regclass)
         AND v.oid NOT IN ('public.pnl_line_item'::regclass, 'public.pnl_summary'::regclass))::text, '0'),
  ('5_DEPENDENCIAS', '0102 extensions: pgcrypto in extensions, supabase_vault in vault; postgres reads vault.decrypted_secrets',
     (SELECT string_agg(extname || '@' || extnamespace::regnamespace, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('pgcrypto', 'supabase_vault'))
       || '|' || coalesce(has_table_privilege('postgres', 'vault.decrypted_secrets', 'SELECT')::text, 'NULL'),
     'pgcrypto@extensions,supabase_vault@vault|true'),
  -- 6 the state the new profiles build on
  ('6_PERFILES', 'application SECURITY DEFINER set = 94 (POST_0100; 98 after 0101, 106 after 0102)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '94'),
  -- 8 a logical recovery point of this database restores as it is: pg_restore re-validates every foreign key
  ('8_RESTAURABLE', 'no row violates a validated foreign key in public / migration_ledger (orphans make a logical restore fail)',
     (SELECT coalesce(sum(n), 0) || coalesce(':' || string_agg(conname || '=' || n, ',' ORDER BY conname) FILTER (WHERE n > 0), '') FROM (
        SELECT c.conname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s ch WHERE %s AND NOT EXISTS (SELECT 1 FROM %s pa WHERE %s)',
                 c.conrelid::regclass,
                 (SELECT string_agg(format('ch.%I IS NOT NULL', a.attname), ' AND ') FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k),
                 c.confrelid::regclass,
                 (SELECT string_agg(format('pa.%I = ch.%I', pa.attname, ca.attname), ' AND ') FROM unnest(c.conkey, c.confkey) AS u(ck, pk)
                    JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = u.ck JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = u.pk)),
               false, true, '')))[1]::text::bigint AS n
          FROM pg_constraint c WHERE c.contype = 'f' AND c.convalidated AND c.connamespace IN ('public'::regnamespace, 'migration_ledger'::regnamespace)) f), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|server_version|' || current_setting('server_version')
UNION ALL SELECT 'info|TimeZone|' || current_setting('TimeZone')
UNION ALL SELECT 'info|hosted rls_auto_enable() present|' || EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'rls_auto_enable')
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend')
UNION ALL SELECT 'info|longest running statement (s, other sessions)|' || coalesce((SELECT round(extract(epoch FROM max(now() - query_start)))::text FROM pg_stat_activity
              WHERE state = 'active' AND pid <> pg_backend_pid() AND backend_type = 'client backend'), '0')
UNION ALL SELECT 'info|advisory locks held by other sessions|' || (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid())
UNION ALL SELECT 'info|database size|' || pg_size_pretty(pg_database_size(current_database()));
ROLLBACK;
