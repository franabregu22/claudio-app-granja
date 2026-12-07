-- 0112 (cobros declarados de Mercado Pago, ADR-027) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again after
-- the first real declared collections. No synthetic data is needed: with no declaration, the declared checks hold trivially.
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No client name, e-mail, phone or bank identifier is printed.
WITH applied AS (SELECT applied_at FROM migration_ledger.applied WHERE version = '0112'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 112 rows, last 0112', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '112|0112'),
  ('1_ESTADO', 'both guards enabled', (SELECT count(*)::text FROM pg_trigger WHERE tgenabled = 'O' AND tgname IN ('trg_mp_client_allocation_manual_guard', 'trg_mp_payer_client_map_guard')), '2'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 132', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '132'),
  ('2_DOBLE', 'no payer mapping', (SELECT count(*)::text FROM mp_payer_client_map), '0'),
  ('2_DOBLE', 'no new manual allocation since 0112, except the 0092 correction',
     (SELECT count(*)::text FROM mp_client_allocation a, applied x WHERE a.created_at > x.applied_at AND a.origin = 'ALLOCATION' AND a.mode = 'MANUAL' AND a.idempotency_key NOT LIKE 'COLLECTION-CORRECTION-MP:%'), '0'),
  ('2_DOBLE', 'no automatic allocation', (SELECT count(*)::text FROM mp_client_allocation WHERE mode = 'AUTO'), '0'),
  ('3_DECLARADOS', 'every declaration has exactly its ledger COLLECTION (client, −amount, date)',
     (SELECT count(*)::text FROM declared_collection d WHERE NOT EXISTS (SELECT 1 FROM client_ledger l WHERE l.id = d.client_ledger_id AND l.cliente_id = d.cliente_id AND l.movement_type = 'COLLECTION'
        AND l.signed_amount = -d.amount AND l.effective_date = d.effective_date AND l.source_entity_type = 'declared_collection' AND l.source_entity_id = d.id::text)), '0'),
  ('3_DECLARADOS', 'every ledger row of a declaration belongs to one',
     (SELECT count(*)::text FROM client_ledger l WHERE l.source_entity_type = 'declared_collection' AND NOT EXISTS (SELECT 1 FROM declared_collection d WHERE d.client_ledger_id = l.id)), '0'),
  ('3_DECLARADOS', 'every annulled or rectified declaration has exactly its ledger REVERSAL (+amount, original date)',
     (SELECT count(*)::text FROM declared_collection_reversal r JOIN declared_collection d ON d.id = r.declared_collection_id
       WHERE NOT EXISTS (SELECT 1 FROM client_ledger l WHERE l.id = r.client_reversal_ledger_id AND l.cliente_id = d.cliente_id AND l.movement_type = 'REVERSAL'
         AND l.signed_amount = d.amount AND l.effective_date = d.effective_date AND l.reversal_of_id = d.client_ledger_id)), '0'),
  ('3_DECLARADOS', 'a declaration moved no money: no operation or posting points to it',
     (SELECT count(*)::text FROM financial_operation o WHERE o.source_entity_type LIKE 'declared%' OR o.external_ref LIKE 'DECLARED%'), '0'),
  ('3_DECLARADOS', 'declaration count = audit count', (SELECT ((SELECT count(*) FROM declared_collection) - (SELECT count(*) FROM audit_events WHERE action = 'DECLARE_COLLECTION'))::text), '0'),
  ('3_DECLARADOS', 'reversal count = audit count', (SELECT ((SELECT count(*) FROM declared_collection_reversal) - (SELECT count(*) FROM audit_events WHERE action IN ('ANNUL_DECLARED_COLLECTION', 'RECTIFY_DECLARED_COLLECTION')))::text), '0'),
  ('4_HISTORIA', 'every collection keeps its operation, posting and ledger row',
     (SELECT count(*)::text FROM collections c WHERE
        (SELECT count(*) FROM financial_operation o WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = c.id::text) <> 1
        OR (SELECT count(*) FROM client_ledger l WHERE l.movement_type = 'COLLECTION' AND l.source_entity_type = 'collections' AND l.source_entity_id = c.id::text) <> 1), '0'),
  ('4_HISTORIA', 'every Mercado Pago allocation keeps its ledger row', (SELECT count(*)::text FROM mp_client_allocation a WHERE NOT EXISTS (SELECT 1 FROM client_ledger l WHERE l.id = a.client_ledger_id)), '0'),
  ('4_HISTORIA', 'no Mercado Pago posting since the 0091 invariant without its movement or an audited exception',
     (SELECT count(*)::text FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
       WHERE a.nombre = 'Mercado Pago' AND a.account_type = 'EXTERNAL_SERVICE' AND p.created_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0091')
         AND NOT EXISTS (SELECT 1 FROM mp_reconciliation r WHERE r.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM mp_source_exception e WHERE e.financial_operation_id = p.financial_operation_id)), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|declarations (alive / annulled / rectified · alive amount)|' || (SELECT count(*) FILTER (WHERE r.id IS NULL) || ' / ' || count(*) FILTER (WHERE r.kind = 'ANNUL') || ' / ' || count(*) FILTER (WHERE r.kind = 'RECTIFY') || ' · ' || coalesce(sum(d.amount) FILTER (WHERE r.id IS NULL), 0)
    FROM declared_collection d LEFT JOIN declared_collection_reversal r ON r.declared_collection_id = d.id)
UNION ALL SELECT 'info|possible duplicates to review (same client, amount and date, both alive)|' || (SELECT count(*) FROM (SELECT 1 FROM declared_collection d WHERE NOT EXISTS (SELECT 1 FROM declared_collection_reversal r WHERE r.declared_collection_id = d.id) GROUP BY d.cliente_id, d.amount, d.effective_date HAVING count(*) > 1) q)
UNION ALL SELECT 'info|collections · Mercado Pago allocations · client ledger rows · balance|' || (SELECT count(*) FROM collections) || ' · ' || (SELECT count(*) FROM mp_client_allocation) || ' · ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM client_ledger)
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting)
