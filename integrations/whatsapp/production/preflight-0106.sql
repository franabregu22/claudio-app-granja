-- 0106 (ADR-026 pending expenses) — PRODUCTION preflight, STRICTLY READ-ONLY (one REPEATABLE READ READ ONLY transaction, rolled back).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value. No secret, e-mail, phone or bank identifier is printed.
\set ON_ERROR_STOP 1
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH c(grp, name, got, expected) AS (VALUES
  ('1_IDENTIDAD', 'database postgres, ERP fingerprint (ledger + perfiles + purchases), no staging schema sim',
     current_database() || '|' || (to_regclass('migration_ledger.applied') IS NOT NULL) || (to_regclass('public.perfiles') IS NOT NULL)
       || (to_regclass('public.purchases') IS NOT NULL) || (to_regnamespace('sim') IS NULL), 'postgres|truetruetruetrue'),
  ('1_IDENTIDAD', 'server major version 17', split_part(current_setting('server_version'), '.', 1), '17'),
  ('1_IDENTIDAD', 'default transaction read-only in this session', current_setting('transaction_read_only'), 'on'),
  ('2_LEDGER', 'ledger 105 rows, first 0001, last 0105',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '105|0001|0105'),
  ('2_LEDGER', 'versions 0001…0105 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 105) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0106 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0105')::text, '0'),
  ('2_LEDGER', '0103 / 0104 / 0105 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0103', '0104', '0105')),
     '0103:0103_documents_whatsapp_receipts.sql:967661e6d480,0104:0104_purchase_payments_instruments.sql:5fbdeea2eaec,0105:0105_mp_pending_classification_performance.sql:1413356eae30'),
  ('2_LEDGER', 'historical CRLF rows 0042 / 0046 as recorded (sha256[0..12])',
     (SELECT string_agg(version || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0042', '0046')), '0042:c98b9ef24aeb,0046:0fee172d057b'),
  ('3_BLOQUEOS', 'no prepared (two-phase) transaction', (SELECT count(*) FROM pg_prepared_xacts)::text, '0'),
  ('3_BLOQUEOS', 'no session blocked by another', (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)::text, '0'),
  ('3_BLOQUEOS', 'no session idle in transaction for more than 60 s',
     (SELECT count(*) FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::text, '0'),
  ('3_BLOQUEOS', 'the migration runner lock (hashtext target_v1_migration_runner) is free',
     (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.objid::bigint = (hashtext('target_v1_migration_runner')::bigint & 4294967295))::text, '0'),
  ('4_ESTADO', '0106 absent: no expense_payable, chk_purchases_casual_paid in place, no PENDING_EXPENSE draft type, wa_propose = the 0103 wrapper',
     ((to_regclass('public.expense_payable') IS NULL) AND (to_regclass('public.fin_expense_payables') IS NULL)
      AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.purchases'::regclass AND conname = 'chk_purchases_casual_paid')
      AND (to_regprocedure('public.register_pending_expense(date,numeric,numeric,uuid,character varying,purchase_nature,character varying,date,character varying,jsonb,jsonb,jsonb,text,text)') IS NULL)
      AND (to_regprocedure('wa.propose_0103(bigint,text,jsonb)') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'wa.draft'::regclass AND pg_get_constraintdef(oid) LIKE '%PENDING_EXPENSE%'))::text, 'true'),
  ('4_ESTADO', 'ADR-019 holds today: every casual purchase is paid (the rule 0106 widens to "paid OR pending")',
     (SELECT count(*) FROM purchases WHERE supplier_id IS NULL AND paid_operation_id IS NULL)::text, '0'),
  ('5_DEPENDENCIAS', 'what 0106 builds on: purchase_chain_root, fiscal_document_insert, assert_period_open, fin_evidence_immutable_guard, PURCHASE_PAYMENT, the 0103 wa wrappers',
     ((to_regprocedure('public.purchase_chain_root(uuid)') IS NOT NULL) AND (to_regprocedure('public.assert_period_open(date)') IS NOT NULL)
      AND (to_regprocedure('public.fin_evidence_immutable_guard()') IS NOT NULL)
      AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fiscal_document_insert' AND pronamespace = 'public'::regnamespace)
      AND EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = 'financial_operation_type'::regtype AND enumlabel = 'PURCHASE_PAYMENT')
      AND (to_regprocedure('public.wa_propose(bigint,text,jsonb)') IS NOT NULL) AND (to_regprocedure('wa.propose_0102(bigint,text,jsonb)') IS NOT NULL)
      AND (to_regprocedure('wa.validate_payload(text,jsonb)') IS NOT NULL) AND (to_regprocedure('wa.dispatch(wa.draft,text)') IS NOT NULL))::text, 'true'),
  ('5_DEPENDENCIAS', 'no WhatsApp draft in the middle of a confirmation (the draft type constraint is replaced)',
     (SELECT count(*) FROM wa.draft WHERE state = 'CONFIRMING')::text, '0'),
  ('6_PERFILES', 'application SECURITY DEFINER set = 113 (POST_0105; 115 after 0106)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '113'),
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
UNION ALL SELECT 'info|financial operations / postings|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) FROM financial_posting)
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend');
ROLLBACK;
