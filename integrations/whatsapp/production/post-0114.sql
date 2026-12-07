-- 0114 (cargos bancarios desde el extracto, ADR-018 §23) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published
-- and again after the first confirmed batch. The proposals themselves need an ADMIN session (the screen and apply-0114.sh P2 read them).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No client name, e-mail, phone or bank identifier is printed.
WITH c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 114 rows, last 0114', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '114|0114'),
  ('1_ESTADO', '0114 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0114'), '0114_fin_statement_charges.sql:c7e915310f95'),
  ('1_ESTADO', 'the two RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_statement_charge_proposals', 'fin_book_statement_charges')),
     'fin_book_statement_charges:truefalsetruefalse,fin_statement_charge_proposals:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 135', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '135'),
  ('1_ESTADO', '"Gastos bancarios" under Servicios, OPERATING, active; the two fee rules use it; 5 rules',
     (SELECT c.nombre || ':' || g.nombre || ':' || c.default_nature || ':' || c.activo FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE c.nombre = 'Gastos bancarios') || '|'
       || (SELECT count(*) || ':' || count(*) FILTER (WHERE kind = 'BANK_FEE' AND expense_category_id = (SELECT id FROM expense_category WHERE nombre = 'Gastos bancarios')) FROM fin_statement_charge_rule),
     'Gastos bancarios:Servicios:OPERATING:true|5:2'),
  ('1_ESTADO', 'the history names a booked fee "Cargo bancario" and keeps every other name',
     (SELECT (fin_movement_class('PURCHASE_PAYMENT', 'PURCHASE-PAY:STMT-LINE:1')).label || '|' || (fin_movement_class('PURCHASE_PAYMENT', 'PURCHASE-PAY:x')).label || '|' || (fin_movement_class('BANK_TAX', 'STMT-LINE:1')).label),
     'Cargo bancario|Pago de compra|Impuesto bancario'),
  ('2_REGISTRO', 'every booking has its line, its operation, its posting on the line''s account for the line''s amount, and its active match',
     (SELECT count(*)::text FROM fin_statement_charge_booking b JOIN fin_statement_line l ON l.id = b.statement_line_id
       WHERE NOT EXISTS (SELECT 1 FROM financial_posting p WHERE p.id = b.financial_posting_id AND p.financial_operation_id = b.financial_operation_id AND p.financial_account_id = l.financial_account_id AND p.signed_amount = l.signed_amount)
          OR NOT EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.id = b.statement_match_id AND m.statement_line_id = l.id AND m.financial_posting_id = b.financial_posting_id)), '0'),
  ('2_REGISTRO', 'every booked operation has exactly one posting (the balance moves once per line)',
     (SELECT count(*)::text FROM fin_statement_charge_booking b WHERE (SELECT count(*) FROM financial_posting p WHERE p.financial_operation_id = b.financial_operation_id) <> 1), '0'),
  ('2_REGISTRO', 'debits / credits tax and IVA are bank taxes of their kind; a fee is one purchase in Gastos bancarios with no fiscal document',
     (SELECT count(*)::text FROM fin_statement_charge_booking b
       WHERE (b.kind = 'BANK_TAX_DEBCRED' AND NOT EXISTS (SELECT 1 FROM bank_tax_charge t WHERE t.financial_operation_id = b.financial_operation_id AND t.tax_kind = 'DEBITOS_CREDITOS'))
          OR (b.kind = 'BANK_IVA' AND NOT EXISTS (SELECT 1 FROM bank_tax_charge t WHERE t.financial_operation_id = b.financial_operation_id AND t.tax_kind = 'IVA'))
          OR (b.kind = 'BANK_FEE' AND NOT EXISTS (SELECT 1 FROM purchases pu JOIN expense_category c ON c.id = pu.expense_category_id
                 WHERE pu.id = b.purchase_id AND pu.paid_operation_id = b.financial_operation_id AND c.nombre = 'Gastos bancarios' AND pu.fiscal_document_id IS NULL))), '0'),
  ('2_REGISTRO', 'nothing booked on a cheque, fiscal instalment or transfer line',
     (SELECT count(*)::text FROM fin_statement_charge_booking b JOIN fin_statement_line l ON l.id = b.statement_line_id WHERE l.description_raw ~* '^(48HS|DEBITO|DEBIN|DB |DEB\.|TRANSF|CR |INTERESES|VARIOS)'), '0'),
  ('2_REGISTRO', 'one batch audit per batch key', (SELECT ((SELECT count(DISTINCT batch_key) FROM fin_statement_charge_booking) - (SELECT count(*) FROM audit_events WHERE action = 'FIN_STATEMENT_CHARGES_BOOKED'))::text), '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|bookings (lines · batches) by kind|' || coalesce((SELECT string_agg(kind || '=' || n || ' · ' || s, ', ' ORDER BY kind) FROM (SELECT b.kind, count(*) AS n, sum(-l.signed_amount) AS s FROM fin_statement_charge_booking b JOIN fin_statement_line l ON l.id = b.statement_line_id GROUP BY 1) q), 'none') || ' · batches ' || (SELECT count(DISTINCT batch_key) FROM fin_statement_charge_booking)
UNION ALL SELECT 'info|BNA: ERP balance · post-cut lines unmatched (lines · amount)|' || (SELECT sum(p.signed_amount) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE a.nombre = 'BNA')
       || ' · ' || (SELECT count(*) || ' · ' || coalesce(sum(l.signed_amount), 0) FROM fin_statement_line l JOIN financial_account a ON a.id = l.financial_account_id
                     WHERE a.nombre = 'BNA' AND fin_statement_line_cut_class(l.id) = 'POST_CUTOVER' AND NOT EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = l.id AND m.reversed_at IS NULL))
UNION ALL SELECT 'info|financial operations / postings · sum|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting)
