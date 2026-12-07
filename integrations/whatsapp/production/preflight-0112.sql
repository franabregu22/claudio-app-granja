-- 0112 (cobros declarados de Mercado Pago, ADR-027) — PRODUCTION preflight, STRICTLY
-- READ-ONLY (one REPEATABLE READ READ ONLY transaction, rolled back). Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.
-- No secret, e-mail, phone or bank identifier is printed.
\set ON_ERROR_STOP 1
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH c(grp, name, got, expected) AS (VALUES
  ('1_IDENTIDAD', 'database postgres, ERP fingerprint (ledger + perfiles + purchases), no staging schema sim',
     current_database() || '|' || (to_regclass('migration_ledger.applied') IS NOT NULL) || (to_regclass('public.perfiles') IS NOT NULL)
       || (to_regclass('public.purchases') IS NOT NULL) || (to_regnamespace('sim') IS NULL), 'postgres|truetruetruetrue'),
  ('1_IDENTIDAD', 'server major version 17', split_part(current_setting('server_version'), '.', 1), '17'),
  ('1_IDENTIDAD', 'default transaction read-only in this session', current_setting('transaction_read_only'), 'on'),
  ('2_LEDGER', 'ledger 111 rows, first 0001, last 0111',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '111|0001|0111'),
  ('2_LEDGER', 'versions 0001…0111 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 111) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0112 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0111')::text, '0'),
  ('2_LEDGER', '0109 / 0110 / 0111 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0109', '0110', '0111')),
     '0109:0109_profile_names.sql:9cf417aac1ff,0110:0110_payables_supplier_link_calendar.sql:c4bd54663971,0111:0111_wa_invoice_receiver_mp_link.sql:6c0eef7f8028'),
  ('2_LEDGER', 'historical CRLF rows 0042 / 0046 as recorded (sha256[0..12])',
     (SELECT string_agg(version || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0042', '0046')), '0042:c98b9ef24aeb,0046:0fee172d057b'),
  ('3_BLOQUEOS', 'no prepared (two-phase) transaction', (SELECT count(*) FROM pg_prepared_xacts)::text, '0'),
  ('3_BLOQUEOS', 'no session blocked by another', (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)::text, '0'),
  ('3_BLOQUEOS', 'no session idle in transaction for more than 60 s',
     (SELECT count(*) FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::text, '0'),
  ('3_BLOQUEOS', 'the migration runner lock (hashtext target_v1_migration_runner) is free',
     (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.objid::bigint = (hashtext('target_v1_migration_runner')::bigint & 4294967295))::text, '0'),
  ('4_ESTADO', '0112 absent: no declared table, no 0112 function, no guard trigger, no audit action',
     (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('declared_collection', 'declared_collection_reversal')) || '|'
       || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('register_declared_collection', 'reverse_declared_collection', 'rectify_declared_collection', 'declared_collection_new', 'declared_collection_undo', 'client_allocation_manual_guard', 'payer_client_map_guard')) || '|'
       || (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_mp_client_allocation_manual_guard', 'trg_mp_payer_client_map_guard')) || '|'
       || (SELECT count(*) FROM audit_events WHERE action IN ('DECLARE_COLLECTION', 'ANNUL_DECLARED_COLLECTION', 'RECTIFY_DECLARED_COLLECTION')),
     '0|0|0|0'),
  ('4_ESTADO', 'fin_customer_collections as 0109 left it (definition md5, invoker, SELECT authenticated only) — 0112 re-creates it',
     (SELECT md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || coalesce(c.relacl::text, 'NULL') FROM pg_class c WHERE c.oid = 'public.fin_customer_collections'::regclass),
     'd4743fdfab73680886276cf8eab2fb94:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'),
  ('4_ESTADO', 'what 0112 uses exists: immutable guard, client_ledger.reversal_of_id, the REVERSAL movement type',
     (to_regprocedure('public.fin_evidence_immutable_guard()') IS NOT NULL)::text || '|'
       || (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'client_ledger' AND column_name = 'reversal_of_id') || '|'
       || (SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'client_ledger_movement_type' AND e.enumlabel IN ('COLLECTION', 'REVERSAL')),
     'true|1|2'),
  ('5_MP', 'no payer mapping at all (ADR-027: 0 before the guard)', (SELECT count(*) || '|' || count(*) FILTER (WHERE activo) FROM mp_payer_client_map), '0|0'),
  ('5_MP', 'no automatic allocation and no payment with a GST reference (the known limit of ADR-027 stays unreachable)',
     (SELECT count(*) FROM mp_client_allocation WHERE mode = 'AUTO') || '|' || (SELECT count(*) FROM mp_source_record WHERE source_type = 'api_payment' AND event_data ->> 'external_reference' LIKE 'GST:%'), '0|0'),
  ('5_MP', 'every Mercado Pago client allocation has exactly its client-ledger row',
     (SELECT count(*) FROM mp_client_allocation a WHERE NOT EXISTS (SELECT 1 FROM client_ledger l WHERE l.id = a.client_ledger_id))::text, '0'),
  ('5_MP', 'no movement allocated above its gross',
     (SELECT count(*) FROM (SELECT m.id FROM mp_financial_movement m JOIN mp_client_allocation a ON a.mp_financial_movement_id = m.id GROUP BY m.id, m.gross_amount HAVING sum(a.amount) > m.gross_amount) q)::text, '0'),
  ('5_MP', 'no Mercado Pago posting since the 0091 invariant without its movement or an audited exception',
     (SELECT count(*) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
       WHERE a.nombre = 'Mercado Pago' AND a.account_type = 'EXTERNAL_SERVICE' AND p.created_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0091')
         AND NOT EXISTS (SELECT 1 FROM mp_reconciliation r WHERE r.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM mp_source_exception e WHERE e.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM financial_operation o WHERE o.id = p.financial_operation_id AND o.source_entity_type = 'phase31_opening'))::text, '0'),
  ('5_MP', 'no client-ledger row of a declared collection yet',
     (SELECT count(*) FROM client_ledger WHERE source_entity_type IN ('declared_collection', 'declared_collection_reversal'))::text, '0'),
  ('5_PAGAR', 'every casual purchase is paid, a pending expense or awaiting its Mercado Pago movement',
     (SELECT count(*) FROM purchases p WHERE p.is_current AND p.supplier_id IS NULL AND p.paid_operation_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM expense_payable e WHERE e.purchase_root_id = purchase_chain_root(p.id))
        AND NOT EXISTS (SELECT 1 FROM purchase_mp_link l WHERE l.purchase_root_id = purchase_chain_root(p.id)))::text, '0'),
  ('5_PAGAR', 'no pending expense paid above its amount', (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > e.amount)::text, '0'),
  ('5_PAGAR', 'no supplier payment allocated above what it paid',
     (SELECT count(*) FROM financial_operation o WHERE o.operation_type::text = 'SUPPLIER_PAYMENT'
        AND coalesce((SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id), 0)
          > coalesce((SELECT -sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id), 0))::text, '0'),
  ('5_PAGAR', 'no invoice allocated above its total', (SELECT count(*) FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total)::text, '0'),
  ('5_COBROS', 'every collection has exactly one COLLECTION operation, one posting on its own account for its amount, one client-ledger COLLECTION',
     (SELECT count(*) FROM collections c WHERE
        (SELECT count(*) FROM financial_operation o WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = c.id::text) <> 1
        OR (SELECT count(*) FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id
             WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = c.id::text
               AND p.financial_account_id = c.financial_account_id AND p.signed_amount = c.amount) <> 1
        OR (SELECT count(*) FROM client_ledger l WHERE l.movement_type = 'COLLECTION' AND l.source_entity_type = 'collections' AND l.source_entity_id = c.id::text) <> 1)::text,
     '0'),
  ('5_DEPENDENCIAS', 'no WhatsApp draft in the middle of a confirmation', (SELECT count(*) FROM wa.draft WHERE state = 'CONFIRMING')::text, '0'),
  ('6_PERFILES', 'application SECURITY DEFINER set = 127 (POST_0111; 132 after 0112)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '127'),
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
UNION ALL SELECT 'info|pending expenses without supplier (open / total · pending amount)|' || (SELECT count(*) FILTER (WHERE pending > 0) || ' / ' || count(*) || ' · ' || coalesce(sum(pending) FILTER (WHERE pending > 0), 0) FROM fin_expense_payables)
UNION ALL SELECT 'info|supplier ledger (rows · suppliers in debt · debt)|' || (SELECT count(*) FROM supplier_ledger) || ' · '
       || (SELECT count(*) FILTER (WHERE s > 0) || ' · ' || coalesce(sum(s) FILTER (WHERE s > 0), 0) FROM (SELECT sum(signed_amount) s FROM supplier_ledger GROUP BY supplier_id) q)
UNION ALL SELECT 'info|WhatsApp drafts WAITING_MP (legacy: they keep wa_link_mp) / DRAFT paid with Mercado Pago|' || (SELECT count(*) FILTER (WHERE state = 'WAITING_MP') || ' / ' || count(*) FILTER (WHERE state = 'DRAFT' AND payload ->> 'method' = 'MERCADOPAGO') FROM wa.draft)
UNION ALL SELECT 'info|Mercado Pago outflows pending classification (ADR-021 provisionals)|' || (SELECT count(*) FROM mp_pending_outflow o WHERE NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution r WHERE r.pending_id = o.id))
UNION ALL SELECT 'info|own instruments still to be debited (count · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM financial_instrument WHERE direction = 'ISSUED' AND estado = 'ISSUED')
UNION ALL SELECT 'info|Mercado Pago client allocations (manual · auto · reversals) / client ledger rows|' || (SELECT count(*) FILTER (WHERE mode = 'MANUAL') || ' · ' || count(*) FILTER (WHERE mode = 'AUTO') || ' · ' || count(*) FILTER (WHERE reversal_of_id IS NOT NULL) FROM mp_client_allocation) || ' / ' || (SELECT count(*) FROM client_ledger)
UNION ALL SELECT 'info|collections (rows · annulled or rectified)|' || (SELECT count(*) FROM collections) || ' · ' || (SELECT count(*) FROM collection_reversal)
UNION ALL SELECT 'info|manual collections on Mercado Pago before the 0091 invariant (rows · corrected · not corrected · amount not corrected)|' || (SELECT count(*) || ' · ' || count(cc.id) || ' · ' || (count(*) - count(cc.id)) || ' · ' || coalesce(sum(c.amount) FILTER (WHERE cc.id IS NULL), 0)
    FROM collections c JOIN financial_account a ON a.id = c.financial_account_id LEFT JOIN collection_correction cc ON cc.collection_id = c.id WHERE a.account_type = 'EXTERNAL_SERVICE')
UNION ALL SELECT 'info|ERP profiles (active / total)|' || (SELECT count(*) FILTER (WHERE activo) || ' / ' || count(*) FROM perfiles)
UNION ALL SELECT 'info|financial operations / postings|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) FROM financial_posting)
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend');
ROLLBACK;
