-- ADR-025 / ADR-026 — PRODUCTION preflight of 0103 + 0104 (the state after 0102), STRICTLY READ-ONLY (one REPEATABLE READ READ ONLY
-- transaction, rolled back). Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value. No secret, e-mail, phone or bank
-- identifier is printed.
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
  ('2_LEDGER', 'ledger 102 rows, first 0001, last 0102',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '102|0001|0102'),
  ('2_LEDGER', 'versions 0001…0102 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 102) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0103 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0102')::text, '0'),
  ('2_LEDGER', '0100 / 0101 / 0102 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0100', '0101', '0102')),
     '0100:0100_pedidos_numero_delivered_by.sql:260710c0b10b,0101:0101_unclassified_expenses.sql:0b525fd0b365,0102:0102_wa_whatsapp_gateway.sql:b51c8dc21d72'),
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
  -- 4 0102 present, bot OFF and unused; nothing of 0103 / 0104 yet (no partial apply)
  ('4_ESTADO', '0102 present: schema wa, 8 public.wa_* entry points, fin_mp_whatsapp_notes',
     ((to_regnamespace('wa') IS NOT NULL) AND (to_regclass('public.fin_mp_whatsapp_notes') IS NOT NULL))::text
       || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%'), 'true|8'),
  ('4_ESTADO', 'bot OFF and unused: wa.config, wa.sender, drafts, inbound messages, confirmations all empty',
     (SELECT count(*) FROM wa.config) || '|' || (SELECT count(*) FROM wa.sender) || '|' || (SELECT count(*) FROM wa.draft) || '|'
       || (SELECT count(*) FROM wa.inbound_message) || '|' || (SELECT count(*) FROM wa.confirmation), '0|0|0|0|0'),
  ('4_ESTADO', '0103 absent: document_file / document_link / fin_document_links, wa_store_media, the 0102 bodies not yet moved, bucket wa-media',
     ((to_regclass('public.document_file') IS NULL) AND (to_regclass('public.document_link') IS NULL) AND (to_regclass('public.fin_document_links') IS NULL)
      AND (to_regprocedure('public.wa_store_media(bigint,text,text,bigint)') IS NULL) AND (to_regprocedure('wa.confirm_0102(bigint,uuid,integer)') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'wa-media')
      AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'wa\_media%'))::text, 'true'),
  ('4_ESTADO', '0104 absent: purchase_payment_allocation, financial_instrument.replaces_instrument_id, the 0104 RPCs and views',
     ((to_regclass('public.purchase_payment_allocation') IS NULL) AND (to_regclass('public.fin_purchase_payment_status') IS NULL)
      AND (to_regclass('public.fin_scheduled_payments') IS NULL) AND (to_regclass('public.fin_purchase_payment_detail') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'financial_instrument' AND column_name = 'replaces_instrument_id')
      AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('issue_purchase_instruments', 'allocate_purchase_payment',
            'attach_instrument_document', 'register_erp_document', 'purchase_chain_root', 'purchase_allocated_amount')))::text, 'true'),
  -- 5 what 0103 / 0104 depend on
  ('5_DEPENDENCIAS', 'the 0102 functions wrapped by 0103 (public.wa_ingest / wa_propose / wa_correct / wa_confirm, wa.validate_payload)',
     ((to_regprocedure('public.wa_ingest(text,text)') IS NOT NULL) AND (to_regprocedure('public.wa_propose(bigint,text,jsonb)') IS NOT NULL)
      AND (to_regprocedure('public.wa_correct(bigint,uuid,integer,jsonb)') IS NOT NULL) AND (to_regprocedure('public.wa_confirm(bigint,uuid,integer)') IS NOT NULL)
      AND (to_regprocedure('wa.validate_payload(text,jsonb)') IS NOT NULL))::text, 'true'),
  ('5_DEPENDENCIAS', 'instrument economics used by 0104 (unchanged): issue_supplier_instrument / mark_supplier_instrument_debited / pay_supplier; immutability guard; current_app_role()',
     ((to_regprocedure('public.issue_supplier_instrument(uuid,financial_instrument_type,character varying,numeric,date,date,uuid,character varying,text)') IS NOT NULL)
      AND (to_regprocedure('public.mark_supplier_instrument_debited(uuid,date,text)') IS NOT NULL)
      AND (to_regprocedure('public.pay_supplier(uuid,numeric,date,payment_method,uuid,character varying,text)') IS NOT NULL)
      AND (to_regprocedure('public.fin_evidence_immutable_guard()') IS NOT NULL) AND (to_regprocedure('public.current_app_role()') IS NOT NULL))::text, 'true'),
  ('5_DEPENDENCIAS', 'tables used by 0103 / 0104: expense_pending_resolution, purchase_attachment, purchases.is_current, financial_instrument, financial_posting',
     ((to_regclass('public.expense_pending_resolution') IS NOT NULL) AND (to_regclass('public.purchase_attachment') IS NOT NULL)
      AND (to_regclass('public.financial_instrument') IS NOT NULL) AND (to_regclass('public.financial_posting') IS NOT NULL)
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'purchases' AND column_name = 'is_current'))::text, 'true'),
  ('5_DEPENDENCIAS', 'storage: postgres may create the bucket and its policies (same pattern as 0058 / 0070 / 0074)',
     has_table_privilege('postgres', 'storage.buckets', 'INSERT')::text || '|' || (SELECT relowner::regrole::text <> '' FROM pg_class WHERE oid = 'storage.objects'::regclass)::text, 'true|true'),
  -- 6 the state ADR025_POST_0104 builds on
  ('6_PERFILES', 'application SECURITY DEFINER set = 106 (POST_0102; 113 after 0104)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '106'),
  -- 8 a logical recovery point of this database restores as it is: pg_restore re-validates every foreign key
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
UNION ALL SELECT 'info|own instruments (issued / debited / other) — must be identical after the apply|'
  || (SELECT count(*) FILTER (WHERE direction = 'ISSUED' AND estado = 'ISSUED') || ' / ' || count(*) FILTER (WHERE direction = 'ISSUED' AND estado = 'DEBITED')
             || ' / ' || count(*) FILTER (WHERE direction <> 'ISSUED' OR estado NOT IN ('ISSUED', 'DEBITED')) FROM financial_instrument)
UNION ALL SELECT 'info|financial operations / postings|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) FROM financial_posting)
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend')
UNION ALL SELECT 'info|advisory locks held by other sessions|' || (SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid());
ROLLBACK;
