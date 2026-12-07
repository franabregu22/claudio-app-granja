-- 0118 (fecha de pago de cheques) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again after
-- the first real payment-date correction (eCheq 039). Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.
-- No supplier name, e-mail, phone or bank identifier is printed.
WITH r AS (SELECT a.id, a.entity_id, a.before_values b, a.after_values x, a.reason, a.performed_by FROM audit_events a WHERE a.action = 'RESCHEDULE_PAYMENT_DATE'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 118 rows, last 0118', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '118|0118'),
  ('1_ESTADO', '0118 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0118'), '0118_issued_instrument_payment_date.sql:2e7acfc50612'),
  ('1_ESTADO', 'reschedule_issued_instrument: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'reschedule_issued_instrument'), 'reschedule_issued_instrument:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 146', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '146'),
  ('2_CORRECCIONES', 'every correction is of an own cheque / eCheq, with its reason, its user and the date before and after',
     (SELECT count(*)::text FROM r LEFT JOIN financial_instrument i ON i.id::text = r.entity_id
       WHERE i.id IS NULL OR i.direction::text <> 'ISSUED' OR coalesce(btrim(r.reason), '') = '' OR r.performed_by IS NULL
          OR NOT (r.b ? 'maturity_date') OR r.x ->> 'maturity_date' IS NULL OR r.x ->> 'maturity_date' IS NOT DISTINCT FROM r.b ->> 'maturity_date'), '0'),
  ('2_CORRECCIONES', 'the corrections of each cheque chain: each one starts where the previous one ended, and the last one is its current payment date',
     (SELECT count(*)::text FROM (SELECT r.entity_id, r.b ->> 'maturity_date' AS antes, r.x ->> 'maturity_date' AS despues,
                                         lag(r.x ->> 'maturity_date') OVER (PARTITION BY r.entity_id ORDER BY r.id) AS previa,
                                         row_number() OVER (PARTITION BY r.entity_id ORDER BY r.id DESC) AS desde_el_final FROM r) q
        JOIN financial_instrument i ON i.id::text = q.entity_id
       WHERE (q.previa IS NOT NULL AND q.previa IS DISTINCT FROM q.antes) OR (q.desde_el_final = 1 AND i.maturity_date::text IS DISTINCT FROM q.despues)), '0'),
  ('3_INTEGRIDAD', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('3_INTEGRIDAD', 'no current supplier invoice below what is allocated to it',
     (SELECT count(*)::text FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total), '0'),
  ('3_INTEGRIDAD', 'no supplier payment allocated above what it paid',
     (SELECT count(*)::text FROM financial_operation o WHERE o.operation_type::text = 'SUPPLIER_PAYMENT'
        AND coalesce((SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id), 0)
          > coalesce((SELECT -sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id), 0)), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|payment-date corrections (cheque · before → after)|' || coalesce((SELECT string_agg(i.instrument_type || ' ' || coalesce(i.cheque_number, '-') || ' · ' || (a.before_values ->> 'maturity_date') || ' → ' || (a.after_values ->> 'maturity_date'), '; ' ORDER BY a.id)
    FROM audit_events a JOIN financial_instrument i ON i.id::text = a.entity_id WHERE a.action = 'RESCHEDULE_PAYMENT_DATE'), 'none')
UNION ALL SELECT 'info|own cheques / eCheqs not yet debited (number · payment date · amount)|' || coalesce((SELECT string_agg(instrument_type || ' ' || coalesce(cheque_number, '-') || ' · ' || coalesce(maturity_date::text, '-') || ' · ' || amount, '; ' ORDER BY maturity_date, cheque_number) FROM financial_instrument WHERE direction = 'ISSUED' AND estado = 'ISSUED'), 'none')
UNION ALL SELECT 'info|balances by account|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ' ORDER BY a.nombre) FROM financial_account a WHERE a.activo)
UNION ALL SELECT 'info|financial operations / postings · sum · instruments|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting) || ' · ' || (SELECT count(*) FROM financial_instrument);
