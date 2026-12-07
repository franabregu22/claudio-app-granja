-- 0146 (erp-mejoras: comprobantes sin duplicados, nota de crédito de venta, anular un registro de venta) — PRODUCTION preflight, STRICTLY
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
  ('2_LEDGER', 'ledger 145 rows, first 0001, last 0145',
     (SELECT count(*) || '|' || min(version) || '|' || max(version) FROM migration_ledger.applied), '145|0001|0145'),
  ('2_LEDGER', 'versions 0001…0145 contiguous (no gap, no duplicate)',
     (SELECT count(*) FROM generate_series(1, 145) g WHERE (SELECT count(*) FROM migration_ledger.applied a WHERE a.version = lpad(g::text, 4, '0')) <> 1)::text, '0'),
  ('2_LEDGER', 'no 0146 / later row', (SELECT count(*) FROM migration_ledger.applied WHERE version > '0145')::text, '0'),
  ('2_LEDGER', '0143 / 0144 / 0145 = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0143', '0144', '0145')),
     '0143:0143_facturar_cobros_mp.sql:d7309c11948f,0144:0144_fecha_pago_y_operaciones.sql:a2c6069797a4,0145:0145_operaciones_importe.sql:d1ae568defbf'),
  ('2_LEDGER', 'historical CRLF rows 0042 / 0046 as recorded (sha256[0..12])',
     (SELECT string_agg(version || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0042', '0046')), '0042:c98b9ef24aeb,0046:0fee172d057b'),
  ('3_BLOQUEOS', 'no prepared (two-phase) transaction', (SELECT count(*) FROM pg_prepared_xacts)::text, '0'),
  ('3_BLOQUEOS', 'no session blocked by another', (SELECT count(*) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0)::text, '0'),
  ('3_BLOQUEOS', 'no session idle in transaction for more than 60 s',
     (SELECT count(*) FROM pg_stat_activity WHERE state LIKE 'idle in transaction%' AND now() - state_change > interval '60 seconds')::text, '0'),
  ('3_BLOQUEOS', 'the migration runner lock (hashtext target_v1_migration_runner) is free',
     (SELECT count(*) FROM pg_locks l WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.objid::bigint = (hashtext('target_v1_migration_runner')::bigint & 4294967295))::text, '0'),
  ('4_ESTADO', '0146 not applied yet: no fiscal_number_key / register_sale_credit_note / annul_sale_fiscal_document, no cancels_document_id, no user trigger on fiscal_document',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fiscal_number_key', 'fiscal_document_label', 'fiscal_document_no_duplicate', 'register_sale_credit_note', 'annul_sale_fiscal_document'))::text
       || '|' || (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.fiscal_document'::regclass AND attname = 'cancels_document_id' AND NOT attisdropped)
       || '|' || (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.fiscal_document'::regclass AND NOT tgisinternal), '0|0|0'),
  ('4_ESTADO', 'what 0146 uses / re-creates exists: fiscal_document_insert, assert_period_open, register_fiscal_document (one overload each); mp_cobro; pnl_line_item, report_mp_facturar_dia / _mes as 0143 left them (md5 of the definition)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fiscal_document_insert', 'assert_period_open', 'register_fiscal_document'))::text
       || (to_regclass('public.mp_cobro') IS NOT NULL)::text || '|'
       || (SELECT string_agg(relname || ':' || md5(pg_get_viewdef(oid)), ',' ORDER BY relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('pnl_line_item', 'report_mp_facturar_dia', 'report_mp_facturar_mes')),
     '3true|pnl_line_item:ec0b18b2efc8298de6f6277add49cfb6,report_mp_facturar_dia:471ae393f6eef2fe3ef168ec732208ac,report_mp_facturar_mes:0aa40db28ac5fa483107d3b267e44378'),
  ('4_ESTADO', 'no fiscal document is a credit note yet (cancels_document_id starts empty: nothing to back-fill)',
     (SELECT count(*) FROM fiscal_document WHERE document_type = 'CREDIT_NOTE')::text, '0'),
  ('4_ESTADO', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('4_ESTADO', 'every posting carries its operation date (the history filters by the operation date)',
     (SELECT count(*) FROM financial_posting p JOIN financial_operation o ON o.id = p.financial_operation_id WHERE p.effective_date <> o.effective_date)::text, '0'),
  ('5_MP', 'no payer mapping at all (the 0112 guard keeps it at 0)', (SELECT count(*) || '|' || count(*) FILTER (WHERE activo) FROM mp_payer_client_map), '0|0'),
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
  ('5_MP', 'every declared collection has exactly its client-ledger COLLECTION and moved no money',
     ((SELECT count(*) FROM declared_collection d WHERE NOT EXISTS (SELECT 1 FROM client_ledger l WHERE l.id = d.client_ledger_id AND l.movement_type = 'COLLECTION' AND l.signed_amount = -d.amount))
       + (SELECT count(*) FROM financial_operation o WHERE o.source_entity_type LIKE 'declared%'))::text, '0'),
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
  ('6_PERFILES', 'application SECURITY DEFINER set = 184 (POST_0145; 0146 adds 2)',
     (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')::text, '184'),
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
UNION ALL SELECT 'info|issued documents (type · count) / pairs with the same number as ARCA identifies it (0146 does not touch them: annulled from the ERP)|'
       || (SELECT coalesce(string_agg(document_type || ' ' || n, ', ' ORDER BY document_type), '-') FROM (SELECT document_type, count(*) n FROM fiscal_document WHERE direction = 'DEBITO' GROUP BY 1) q) || ' / '
       || (SELECT coalesce(string_agg(t || ' ' || k || ' ×' || n || ' (' || fechas || ')', '; ' ORDER BY t, k), 'none') FROM (
            SELECT document_type::text t, k, count(*) n, string_agg(document_date::text, ' ' ORDER BY document_date) fechas FROM (
              SELECT document_type, document_date, CASE WHEN regexp_replace(external_number, '\s', '', 'g') ~ '^[0-9]{1,9}-[0-9]{1,15}$'
                       THEN split_part(regexp_replace(external_number, '\s', '', 'g'), '-', 1)::bigint || '-' || split_part(regexp_replace(external_number, '\s', '', 'g'), '-', 2)::bigint
                       ELSE upper(btrim(external_number)) END k
                FROM fiscal_document WHERE direction = 'DEBITO' AND external_number IS NOT NULL) x GROUP BY 1, 2 HAVING count(*) > 1) d)
UNION ALL SELECT 'info|expenses paid with Mercado Pago waiting for their movement|' || (SELECT count(*) FROM purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id))
UNION ALL SELECT 'info|feed freight allocations (rows · amount) · freight expenses (rows · total)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM feed_freight_allocation) || ' · '
       || (SELECT count(*) || ' · ' || coalesce(sum(p.amount_total), 0) FROM purchases p JOIN expense_category ec ON ec.id = p.expense_category_id AND ec.is_feed_freight WHERE p.is_current)
UNION ALL SELECT 'info|Mercado Pago outflows pending classification (before the 01/12/2026 cutover · from it)|' || (SELECT count(*) FILTER (WHERE p.occurred_date < DATE '2026-12-01') || ' · ' || count(*) FILTER (WHERE p.occurred_date >= DATE '2026-12-01') FROM mp_pending_outflow p WHERE p.kind IN ('PAYOUT', 'OUTBOUND') AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution r WHERE r.pending_id = p.id))
UNION ALL SELECT 'info|cash accounts (active) and their ERP balance|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ') FROM financial_account a WHERE a.account_type::text = 'CASH' AND a.activo)
UNION ALL SELECT 'info|Mercado Pago links (pending · linked)|' || (SELECT count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)) || ' · ' || count(*) FILTER (WHERE EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)) FROM purchase_mp_link l)
UNION ALL SELECT 'info|feed purchases (rows · with kg · freight allocations)|' || (SELECT count(*) FROM purchases p JOIN expense_category ec ON ec.id = p.expense_category_id AND ec.feed_ingredient_id IS NOT NULL WHERE p.is_current) || ' · ' || (SELECT count(*) FROM feed_purchase_quantity) || ' · ' || (SELECT count(*) FROM feed_freight_allocation)
UNION ALL SELECT 'info|BNA cut (line:opening) · active matches · bank taxes · booked charges · cheques debited before the cut (06/11: 326:335713.00 · 44 · 25 · 28 · 2)|'
       || coalesce((SELECT c.cutoff_statement_line_id || ':' || c.opening_balance FROM fin_statement_cutover c JOIN financial_account a ON a.id = c.financial_account_id WHERE a.nombre = 'BNA' AND c.superseded_at IS NULL), '-') || ' · '
       || (SELECT count(*) FROM fin_statement_match WHERE reversed_at IS NULL) || ' · ' || (SELECT count(*) FROM bank_tax_charge) || ' · ' || (SELECT count(*) FROM fin_statement_charge_booking) || ' · ' || (SELECT count(*) FROM fin_instrument_precut_debit)
UNION ALL SELECT 'info|client cheques (in portfolio · deposited · endorsed)|' || (SELECT count(*) FILTER (WHERE estado::text = 'RECEIVED') || ' · ' || count(*) FILTER (WHERE estado::text = 'DEPOSITED') || ' · ' || count(*) FILTER (WHERE estado::text = 'ENDORSED') FROM financial_instrument WHERE direction::text = 'RECEIVED')
UNION ALL SELECT 'info|WhatsApp bot (live: messages may arrive during the window)|' || (SELECT CASE WHEN enabled THEN 'ENABLED' ELSE 'disabled' END FROM wa.config) || ' · senders ' || (SELECT count(*) FROM wa.sender WHERE activo)
UNION ALL SELECT 'info|pending expenses without supplier (open / total · pending amount)|' || (SELECT count(*) FILTER (WHERE pending > 0) || ' / ' || count(*) || ' · ' || coalesce(sum(pending) FILTER (WHERE pending > 0), 0) FROM fin_expense_payables)
UNION ALL SELECT 'info|supplier ledger (rows · suppliers in debt · debt)|' || (SELECT count(*) FROM supplier_ledger) || ' · '
       || (SELECT count(*) FILTER (WHERE s > 0) || ' · ' || coalesce(sum(s) FILTER (WHERE s > 0), 0) FROM (SELECT sum(signed_amount) s FROM supplier_ledger GROUP BY supplier_id) q)
UNION ALL SELECT 'info|WhatsApp drafts WAITING_MP (legacy: they keep wa_link_mp) / DRAFT paid with Mercado Pago|' || (SELECT count(*) FILTER (WHERE state = 'WAITING_MP') || ' / ' || count(*) FILTER (WHERE state = 'DRAFT' AND payload ->> 'method' = 'MERCADOPAGO') FROM wa.draft)
UNION ALL SELECT 'info|Mercado Pago outflows pending classification (ADR-021 provisionals)|' || (SELECT count(*) FROM mp_pending_outflow o WHERE NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution r WHERE r.pending_id = o.id))
UNION ALL SELECT 'info|BNA ERP balance|' || (SELECT coalesce(sum(p.signed_amount), 0) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE a.nombre = 'BNA')
UNION ALL SELECT 'info|own instruments still to be debited (count · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM financial_instrument WHERE direction = 'ISSUED' AND estado = 'ISSUED')
UNION ALL SELECT 'info|Mercado Pago client allocations (manual · auto · reversals) / client ledger rows|' || (SELECT count(*) FILTER (WHERE mode = 'MANUAL') || ' · ' || count(*) FILTER (WHERE mode = 'AUTO') || ' · ' || count(*) FILTER (WHERE reversal_of_id IS NOT NULL) FROM mp_client_allocation) || ' / ' || (SELECT count(*) FROM client_ledger)
UNION ALL SELECT 'info|collections (rows · annulled or rectified)|' || (SELECT count(*) FROM collections) || ' · ' || (SELECT count(*) FROM collection_reversal)
UNION ALL SELECT 'info|manual collections on Mercado Pago before the 0091 invariant (rows · corrected · not corrected · amount not corrected)|' || (SELECT count(*) || ' · ' || count(cc.id) || ' · ' || (count(*) - count(cc.id)) || ' · ' || coalesce(sum(c.amount) FILTER (WHERE cc.id IS NULL), 0)
    FROM collections c JOIN financial_account a ON a.id = c.financial_account_id LEFT JOIN collection_correction cc ON cc.collection_id = c.id WHERE a.account_type = 'EXTERNAL_SERVICE')
UNION ALL SELECT 'info|purchases (rows · current · with a supplier · with a fiscal document) / fiscal documents / supplier payment allocations|' || (SELECT count(*) || ' · ' || count(*) FILTER (WHERE is_current) || ' · ' || count(*) FILTER (WHERE is_current AND supplier_id IS NOT NULL) || ' · ' || count(*) FILTER (WHERE is_current AND fiscal_document_id IS NOT NULL) FROM purchases) || ' / ' || (SELECT count(*) FROM fiscal_document) || ' / ' || (SELECT count(*) FROM purchase_payment_allocation)
UNION ALL SELECT 'info|own cheques / eCheqs not yet debited (number · payment date · amount)|' || coalesce((SELECT string_agg(instrument_type || ' ' || coalesce(cheque_number, '-') || ' · ' || coalesce(maturity_date::text, '-') || ' · ' || amount, '; ' ORDER BY maturity_date, cheque_number) FROM financial_instrument WHERE direction = 'ISSUED' AND estado = 'ISSUED'), 'none')
UNION ALL SELECT 'info|clients (active · with an 11-digit CUIT) / orders pending|' || (SELECT count(*) FILTER (WHERE activo) || ' · ' || count(*) FILTER (WHERE activo AND length(regexp_replace(coalesce(fiscal_id, ''), '[^0-9]', '', 'g')) = 11) FROM clients) || ' / ' || (SELECT count(*) FROM pedidos WHERE estado = 'PENDING')
UNION ALL SELECT 'info|ERP profiles (active / total)|' || (SELECT count(*) FILTER (WHERE activo) || ' / ' || count(*) FROM perfiles)
UNION ALL SELECT 'info|financial operations / postings · with a posting (the history total) · without one|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) FROM financial_posting) || ' · '
       || (SELECT count(*) FROM financial_operation o WHERE EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id)) || ' · ' || (SELECT count(*) FROM financial_operation o WHERE NOT EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id))
UNION ALL SELECT 'info|declared collections (rows · reversals)|' || (SELECT count(*) FROM declared_collection) || ' · ' || (SELECT count(*) FROM declared_collection_reversal)
UNION ALL SELECT 'info|sessions (non-idle / total, excluding this one)|' || (SELECT count(*) FILTER (WHERE state <> 'idle') || ' / ' || count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend');
ROLLBACK;
