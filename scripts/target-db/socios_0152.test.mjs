#!/usr/bin/env node
/**
 * 0152 — Socios: aporte de socio (BNA con conciliación, Mercado Pago), cargo bancario manual reconocido al conciliar, monto mensual
 * por socio y saldo acumulado (owner 2026-12-07). LOCAL DATABASE ONLY.
 *
 * 0152 adds enum values (OWNER_CONTRIBUTION, APORTE) that Postgres refuses to use inside the transaction that adds them, so this
 * test cannot apply 0152 and roll it back like the earlier ones: it clones the 0151 template into a work database
 * (TEST_TEMPLATE, default erp_t0151g → TEST_WORK_DB, default erp_t0152w), applies 0152 there committed (with its ledger row), and
 * runs every check in ONE transaction that is rolled back.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/socios_0152.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafeDestructiveTarget } from '../test-env/guard.mjs';

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) { console.error('TEST_DATABASE_URL required'); process.exit(2); }
assertSafeDestructiveTarget(URL_);
const DB = process.env.TEST_WORK_DB || 'erp_t0152w';   // a clone on the same local instance the guard proved (its URL names postgres)
const TEMPLATE = process.env.TEST_TEMPLATE || 'erp_t0151g';
if (!/^erp_t0152[a-z]*$/.test(DB)) { console.error(`work database must be erp_t0152*, got ${DB}`); process.exit(2); }
function dockerBin() {
  const onPath = spawnSync('docker', ['--version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) return 'docker';
  const c = resolve(process.env.LOCALAPPDATA ?? '', 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe');
  return existsSync(c) ? c : 'docker';
}
const DOCKER = dockerBin();
const CLIENT = process.env.TEST_DB_CONTAINER || 'supabase_db_Claudio_app_Granja';
const FILE = '0152_socios_aportes_cargos.sql';
const psql = (db, input) => spawnSync(DOCKER, ['exec', '-i', CLIENT, 'psql', '-U', 'postgres', '-d', db, '-X', '-q', '-t', '-A', '-f', '-'],
  { input, encoding: 'utf8', maxBuffer: 1 << 26 });

// 1. fresh work database from the 0151 template
const mk = psql('postgres', `DROP DATABASE IF EXISTS ${DB} WITH (FORCE);\nCREATE DATABASE ${DB} TEMPLATE ${TEMPLATE};\n`);
if (mk.status !== 0 || /ERROR/.test(mk.stderr)) { console.error(mk.stderr); process.exit(2); }

// 2. 0152 applied and committed, with its ledger row (as the release runner does)
const path = resolve('supabase/target-migrations', FILE);
if (!existsSync(path)) { console.log('  FAIL  0152 migration file missing'); console.log('0 PASS, 1 FAIL'); process.exit(1); }
const body = readFileSync(path, 'utf8');
const sha = createHash('sha256').update(body).digest('hex');
const ap = psql(DB, `\\set ON_ERROR_STOP 1\nBEGIN;\n${body}\nINSERT INTO migration_ledger.applied (version, filename, sha256) VALUES ('0152', '${FILE}', '${sha}');\nCOMMIT;\n`);
if (ap.status !== 0) { console.log(`  FAIL  0152 applies on ${TEMPLATE} :: ${(ap.stderr || '').split('\n').filter(Boolean).slice(-3).join(' | ')}`); console.log('0 PASS, 1 FAIL'); process.exit(1); }

// 3. checks, one transaction, rolled back
const sql = String.raw`\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
CREATE TEMP TABLE ctx AS
SELECT (SELECT id FROM financial_account WHERE nombre = 'BNA') AS bna,
       (SELECT id FROM financial_account WHERE nombre = 'Patagonia') AS pata,
       (SELECT id FROM financial_account WHERE nombre = 'Mercado Pago') AS mp,
       (SELECT c.id FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE g.kind = 'OWNER_WITHDRAWAL' AND c.nombre = 'Padres') AS padres,
       (SELECT c.id FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE g.kind = 'OWNER_WITHDRAWAL' AND c.nombre = 'Santi') AS santi,
       (SELECT c.id FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE g.kind = 'OWNER_WITHDRAWAL' AND c.nombre = 'Fran') AS fran,
       (SELECT c.id FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE g.kind = 'EXPENSE' ORDER BY c.nombre LIMIT 1) AS no_socio,
       (SELECT r.id FROM fin_import_run r JOIN fin_import_run_line a ON a.run_id = r.id JOIN fin_statement_line l ON l.id = a.statement_line_id
         WHERE l.financial_account_id = (SELECT id FROM financial_account WHERE nombre = 'BNA') ORDER BY r.coverage_to DESC LIMIT 1) AS run;
-- statement lines of the test (today: after the BNA cut, period open)
CREATE TEMP TABLE tl (k TEXT PRIMARY KEY, id BIGINT);
DO $f$ DECLARE c ctx; r RECORD; v BIGINT; BEGIN
  SELECT * INTO c FROM ctx;
  FOR r IN SELECT * FROM (VALUES ('ok', 3800000.00), ('other', 3799999.00), ('neg', -3800000.00), ('done', 3800000.00), ('ok2', 3800000.00), ('fee', -500.00), ('fee4', -777.00)) v(k, amt) LOOP
    INSERT INTO fin_statement_line (financial_account_id, value_date, description_raw, description_norm, signed_amount, fingerprint, first_run_id)
    VALUES (c.bna, current_date, CASE WHEN r.k LIKE 'fee%' THEN 'COMIS.COMPENSACION ATEN C' ELSE 'TRANSF RECIBIDA PRUEBA ' || r.k END,
            CASE WHEN r.k LIKE 'fee%' THEN 'COMIS.COMPENSACION ATEN C' ELSE 'TRANSF RECIBIDA PRUEBA ' || upper(r.k) END, r.amt, md5('t0152' || r.k) || md5(r.k || 't0152'), c.run)
    RETURNING id INTO v;
    -- its appearance in the latest BNA run, after every line of that run (the cut needs the line's statement position)
    INSERT INTO fin_import_run_line (run_id, row_number, source_kind, mode, raw_row, outcome, statement_line_id, statement_position)
    SELECT c.run, 900000 + v % 1000, 'BANK_STATEMENT', 'NORMAL', '{}'::jsonb, 'NEW', v,
           (SELECT max(statement_position) FROM fin_import_run_line WHERE run_id = c.run) + 1;
    INSERT INTO tl VALUES (r.k, v);
  END LOOP;
END $f$;
INSERT INTO management_period (periodo_fecha) SELECT d::DATE FROM generate_series(DATE '2027-01-01', DATE '2027-04-01', INTERVAL '1 month') d
 WHERE NOT EXISTS (SELECT 1 FROM management_period p WHERE p.periodo_fecha = d::DATE);
-- Mercado Pago inflows of the test (0089's fixture): account_fund + DEBIN, approved now (after the cutover), normalized
--   P1 unapplied (legacy state) · P2 applied as a collection (0095) · P3 classified as a collection (no client: ADR-027) · P4 own transfer
CREATE TEMP TABLE mpres (pid TEXT PRIMARY KEY, mv BIGINT);
DO $f$ DECLARE p RECORD; d RECORD; v JSONB; pl JSONB;
  at TEXT := to_char(now() AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD"T"HH24:MI:SS".000-03:00"');
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOR p IN SELECT * FROM (VALUES ('881520000001'), ('881520000002'), ('881520000003'), ('881520000004')) v(pid) LOOP
    PERFORM mp_register_delivery('webhook', 'payment', 'payment', 'payment.updated', p.pid, NULL, 'T0152', jsonb_build_object('notification_id', 't0152-' || p.pid), true);
  END LOOP;
  FOR d IN SELECT * FROM mp_claim_deliveries(50, 120) c WHERE c.resource_id LIKE '88152000000%' LOOP
    pl := jsonb_build_object('id', d.resource_id::BIGINT, 'operation_type', 'account_fund', 'payment_method_id', 'debin_transfer', 'payment_type_id', 'bank_transfer',
      'status', 'approved', 'status_detail', 'accredited', 'currency_id', 'ARS', 'live_mode', true, 'collector_id', 100000001, 'payer', jsonb_build_object('id', '800000998'),
      'external_reference', NULL, 'date_created', at, 'date_approved', at, 'date_last_updated', at,
      'transaction_amount', 100000 * right(d.resource_id, 1)::INT, 'transaction_details', jsonb_build_object('net_received_amount', 100000 * right(d.resource_id, 1)::INT),
      'fee_details', '[]'::jsonb, 'refunds', '[]'::jsonb, 'transaction_amount_refunded', 0, 'taxes_amount', 0, 'charges_details', '[]'::jsonb);
    v := mp_ingest_api_snapshot(d.delivery_id, d.claim_token, d.resource_id, pl);
    PERFORM mp_normalize_source((v ->> 'source_record_id')::UUID);
  END LOOP;
  INSERT INTO mpres SELECT t.resource_id, t.mp_financial_movement_id FROM mp_transition_identity t
   WHERE t.resource_type = 'payment' AND t.resource_id LIKE '88152000000%' AND t.transition = 'APPROVAL';
  PERFORM mp_apply_transition((SELECT mv FROM mpres WHERE pid = '881520000002'));
  PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);
  PERFORM mp_classify_inflow_as_collection('881520000003', NULL);
  PERFORM mp_reclassify_inbound_own_transfer('881520000004', (SELECT bna FROM ctx), 'test');
END $f$;
GRANT ALL ON chk, chk_n_seq, ctx, tl, mpres TO authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

-- A1 aporte sin línea
DO $t$ DECLARE c ctx; r JSONB; bal0 NUMERIC; bal1 NUMERIC; BEGIN
  SELECT * INTO c FROM ctx;
  SELECT coalesce(sum(signed_amount), 0) INTO bal0 FROM financial_posting WHERE financial_account_id = c.bna;
  r := register_owner_contribution(c.bna, 3800000, current_date, 'Aporte de prueba', 'T0152-A1');
  SELECT coalesce(sum(signed_amount), 0) INTO bal1 FROM financial_posting WHERE financial_account_id = c.bna;
  INSERT INTO chk (name, ok, detail) VALUES ('A1 aporte: +3.800.000 en BNA, APORTE sin socio, fuera del P&L',
    bal1 - bal0 = 3800000
    AND EXISTS (SELECT 1 FROM management_event me WHERE me.id = (r ->> 'event_id')::UUID AND me.event_type::TEXT = 'APORTE' AND me.socio_category_id IS NULL
                  AND me.financial_operation_id = (r ->> 'financial_operation_id')::BIGINT)
    AND (SELECT operation_type::TEXT FROM financial_operation WHERE id = (r ->> 'financial_operation_id')::BIGINT) = 'OWNER_CONTRIBUTION'
    AND NOT EXISTS (SELECT 1 FROM pnl_line_item WHERE source_entity_type = 'management_event' AND source_entity_id = r ->> 'event_id'), r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A1 (error)', false, SQLERRM);
END $t$;

-- A2 replay
DO $t$ DECLARE c ctx; r JSONB; BEGIN
  SELECT * INTO c FROM ctx;
  r := register_owner_contribution(c.bna, 3800000, current_date, 'Aporte de prueba', 'T0152-A1');
  INSERT INTO chk (name, ok, detail) VALUES ('A2 replay de la misma clave: replayed, un solo evento',
    (r ->> 'replayed')::BOOLEAN AND (SELECT count(*) FROM management_event WHERE idempotency_key = 'T0152-A1') = 1, r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A2 (error)', false, SQLERRM);
END $t$;

-- A3 aporte con línea: concilia en el mismo paso
DO $t$ DECLARE c ctx; r JSONB; v_line BIGINT; BEGIN
  SELECT * INTO c FROM ctx; SELECT id INTO v_line FROM tl WHERE k = 'ok';
  r := register_owner_contribution(c.bna, 3800000, current_date, 'Aporte con línea', 'T0152-A3', c.padres, v_line);
  INSERT INTO chk (name, ok, detail) VALUES ('A3 con línea: match activo, propuesta MATCHED, socio Padres',
    EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = v_line AND m.reversed_at IS NULL AND m.id = (r ->> 'match_id')::BIGINT)
    AND (SELECT socio_category_id FROM management_event WHERE id = (r ->> 'event_id')::UUID) = c.padres, r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A3 (error)', false, SQLERRM);
END $t$;

-- A4 línea que no corresponde: nada se crea
DO $t$ DECLARE c ctx; x RECORD; n0 INT; BEGIN
  SELECT * INTO c FROM ctx;
  FOR x IN SELECT * FROM (VALUES ('other', 3800000.00, 'bna', 'LINE_AMOUNT_MISMATCH'), ('neg', 3800000.00, 'bna', 'LINE_NOT_CREDIT'),
                                 ('ok2', 3800000.00, 'pata', 'LINE_NOT_IN_ACCOUNT'), ('ok', 3800000.00, 'bna', 'LINE_ALREADY_MATCHED')) v(k, amt, acc, code) LOOP
    SELECT count(*) INTO n0 FROM management_event;
    BEGIN
      PERFORM register_owner_contribution(CASE x.acc WHEN 'bna' THEN c.bna ELSE c.pata END, x.amt, current_date, 'Aporte inválido', 'T0152-A4-' || x.k,
                                          NULL, (SELECT id FROM tl WHERE k = x.k));
      INSERT INTO chk (name, ok, detail) VALUES ('A4 ' || x.code, false, 'no error');
    EXCEPTION WHEN others THEN
      INSERT INTO chk (name, ok, detail) VALUES ('A4 ' || x.code || ' sin crear nada', SQLERRM LIKE x.code || '%' AND (SELECT count(*) FROM management_event) = n0, SQLERRM);
    END;
  END LOOP;
END $t$;

-- A5 socio editable
DO $t$ DECLARE c ctx; v_op BIGINT; BEGIN
  SELECT * INTO c FROM ctx;
  SELECT financial_operation_id INTO v_op FROM management_event WHERE idempotency_key = 'T0152-A1';
  PERFORM set_contribution_socio(v_op, c.padres, 'Definido con el contador');
  INSERT INTO chk (name, ok, detail) VALUES ('A5 set_contribution_socio → Padres',
    (SELECT socio_category_id FROM management_event WHERE idempotency_key = 'T0152-A1') = c.padres, '');
  BEGIN
    PERFORM set_contribution_socio(v_op, c.no_socio);
    INSERT INTO chk (name, ok, detail) VALUES ('A5 subcategoría que no es socio → INVALID_SOCIO', false, 'no error');
  EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A5 subcategoría que no es socio → INVALID_SOCIO', SQLERRM LIKE 'INVALID_SOCIO%', SQLERRM); END;
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A5 (error)', false, SQLERRM);
END $t$;

-- A6 anular
DO $t$ DECLARE c ctx; v_ev UUID; bal0 NUMERIC; bal1 NUMERIC; BEGIN
  SELECT * INTO c FROM ctx;
  BEGIN
    PERFORM annul_owner_contribution((SELECT id FROM management_event WHERE idempotency_key = 'T0152-A3'), 'Prueba');
    INSERT INTO chk (name, ok, detail) VALUES ('A6 anular conciliado → CONTRIBUTION_RECONCILED', false, 'no error');
  EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A6 anular conciliado → CONTRIBUTION_RECONCILED', SQLERRM LIKE 'CONTRIBUTION_RECONCILED%', SQLERRM); END;
  SELECT id INTO v_ev FROM management_event WHERE idempotency_key = 'T0152-A1';
  SELECT sum(signed_amount) INTO bal0 FROM financial_posting WHERE financial_account_id = c.bna;
  PERFORM annul_owner_contribution(v_ev, 'Cargado por error');
  SELECT sum(signed_amount) INTO bal1 FROM financial_posting WHERE financial_account_id = c.bna;
  INSERT INTO chk (name, ok, detail) VALUES ('A6 anular sin conciliar: compensación −3.800.000, mismo socio',
    bal1 - bal0 = -3800000 AND EXISTS (SELECT 1 FROM management_event WHERE compensates_event_id = v_ev AND amount = 3800000 AND socio_category_id = c.padres), (bal1 - bal0)::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A6 (error)', false, SQLERRM);
END $t$;

-- A7 clase del movimiento y P&L de retiros sin cambios
INSERT INTO chk (name, ok, detail) SELECT 'A7 un RETIRO sigue en pnl_line_item como RETIROS; ningún APORTE aparece',
  (NOT EXISTS (SELECT 1 FROM management_event WHERE event_type::TEXT = 'RETIRO')
     OR EXISTS (SELECT 1 FROM pnl_line_item WHERE bucket = 'RETIROS'))
  AND NOT EXISTS (SELECT 1 FROM pnl_line_item p JOIN management_event me ON p.source_entity_type = 'management_event' AND me.id::TEXT = p.source_entity_id
                   WHERE me.event_type::TEXT = 'APORTE'), '';
DO $t$ DECLARE r JSONB; BEGIN
  r := fin_operation_list(p_search := 'Aporte con línea', p_limit := 10);
  INSERT INTO chk (name, ok, detail) VALUES ('A7 fin_operation_list: la fila del aporte trae «aporte» y concepto «Aporte de socio»',
    EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'rows') e WHERE e -> 'aporte' ->> 'event_id' IS NOT NULL AND e ->> 'concepto' = 'Aporte de socio'), r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('A7 (error)', false, SQLERRM);
END $t$;

-- C1 impuesto débitos / créditos manual
DO $t$ DECLARE c ctx; r JSONB; BEGIN
  SELECT * INTO c FROM ctx;
  r := register_bank_charge(c.bna, 'DEBCRED', 1234.56, current_date, 'Imp. del día', NULL, 'T0152-C1');
  INSERT INTO chk (name, ok, detail) VALUES ('C1 DEBCRED manual: −1.234,56 en BNA, bank_tax_charge DEBITOS_CREDITOS, fuera del P&L',
    (SELECT sum(signed_amount) FROM financial_posting WHERE financial_operation_id = (r ->> 'financial_operation_id')::BIGINT) = -1234.56
    AND EXISTS (SELECT 1 FROM bank_tax_charge b WHERE b.financial_operation_id = (r ->> 'financial_operation_id')::BIGINT AND b.tax_kind::TEXT = 'DEBITOS_CREDITOS')
    AND EXISTS (SELECT 1 FROM fin_manual_bank_charge m WHERE m.financial_operation_id = (r ->> 'financial_operation_id')::BIGINT AND m.kind = 'DEBCRED')
    AND NOT EXISTS (SELECT 1 FROM pnl_line_item p WHERE p.source_entity_id = r ->> 'financial_operation_id'), r::TEXT);
  r := register_bank_charge(c.bna, 'DEBCRED', 1234.56, current_date, 'Imp. del día', NULL, 'T0152-C1');
  INSERT INTO chk (name, ok, detail) VALUES ('C1 replay misma clave → replayed, un solo cargo',
    (r ->> 'replayed')::BOOLEAN AND (SELECT count(*) FROM fin_manual_bank_charge WHERE idempotency_key = 'T0152-C1') = 1, r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('C1 (error)', false, SQLERRM);
END $t$;

-- C2 comisión manual (gasto en la categoría de la regla de comisión) + C3 fixtures
DO $t$ DECLARE c ctx; r JSONB; BEGIN
  SELECT * INTO c FROM ctx;
  r := register_bank_charge(c.bna, 'FEE', 500, current_date - 1, 'Comisión del día', NULL, 'T0152-C2');
  INSERT INTO chk (name, ok, detail) VALUES ('C2 FEE manual: gasto pagado desde BNA, en el P&L',
    (r ->> 'purchase_id') IS NOT NULL
    AND (SELECT sum(signed_amount) FROM financial_posting WHERE financial_operation_id = (r ->> 'financial_operation_id')::BIGINT) = -500
    AND EXISTS (SELECT 1 FROM pnl_line_item p WHERE p.source_entity_id = r ->> 'purchase_id'), r::TEXT);
  PERFORM register_bank_charge(c.bna, 'FEE', 777, current_date - 4, 'Comisión vieja', NULL, 'T0152-C3');
  BEGIN
    PERFORM register_bank_charge(c.mp, 'DEBCRED', 10, current_date, 'MP', NULL, 'T0152-C4');
    INSERT INTO chk (name, ok, detail) VALUES ('C4 cuenta MP → MP_ACCOUNT_NOT_ALLOWED', false, 'no error');
  EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('C4 cuenta MP → MP_ACCOUNT_NOT_ALLOWED', SQLERRM LIKE 'MP_ACCOUNT_NOT_ALLOWED%', SQLERRM); END;
  r := register_owner_contribution(c.bna, 1000000, current_date, 'Aporte con impuesto', 'T0152-C5', c.santi, NULL, 6000);
  INSERT INTO chk (name, ok, detail) VALUES ('C5 aporte + impuesto: el impuesto relacionado al aporte, −6.000',
    EXISTS (SELECT 1 FROM fin_manual_bank_charge mc JOIN bank_tax_charge b ON b.financial_operation_id = mc.financial_operation_id
             WHERE mc.financial_operation_id = (r ->> 'debcred_operation_id')::BIGINT AND mc.kind = 'DEBCRED'
               AND mc.related_operation_id = (r ->> 'financial_operation_id')::BIGINT AND b.amount = 6000), r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('C2 (error)', false, SQLERRM);
END $t$;

-- S: monto mensual y saldo (meses de 2027: períodos abiertos)
DO $t$ DECLARE c ctx; BEGIN
  SELECT * INTO c FROM ctx;
  PERFORM set_socio_allowance(c.santi, DATE '2027-01-01', 600000);
  PERFORM register_management_event('RETIRO', DATE '2027-01-10', 500000, 'T0152-S1a', 'Retiro', c.bna, NULL, c.santi);
  PERFORM register_management_event('RETIRO', DATE '2027-02-10', 800000, 'T0152-S1b', 'Retiro', c.bna, NULL, c.santi);
  PERFORM register_management_event('RETIRO', DATE '2027-01-15', 50000, 'T0152-S3', 'Retiro', c.bna, NULL, c.fran);
  PERFORM register_management_event('RETIRO', current_date, 90000, 'T0152-S4', 'Retiro anterior al inicio', c.bna, NULL, c.santi);
  PERFORM register_owner_contribution(c.bna, 3800000, DATE '2027-01-05', 'Aporte Padres', 'T0152-S5', c.padres);
  PERFORM register_owner_contribution(c.bna, 70000, DATE '2027-02-03', 'Aporte sin socio', 'T0152-S6');
  CREATE TEMP TABLE s1 AS SELECT * FROM socio_monthly_summary(DATE '2026-12-01', DATE '2027-03-31');
  INSERT INTO chk (name, ok, detail) SELECT 'S1 Santi 600.000/mes: ene saldo 100.000, feb −100.000',
    (SELECT balance FROM s1 WHERE socio_category_id = c.santi AND period = DATE '2027-01-01') = 100000
    AND (SELECT balance FROM s1 WHERE socio_category_id = c.santi AND period = DATE '2027-02-01') = -100000,
    (SELECT string_agg(period || ':' || coalesce(balance::text, 'null'), ' ') FROM s1 WHERE socio_category_id = c.santi);
  PERFORM set_socio_allowance(c.santi, DATE '2027-03-01', 700000);
  CREATE TEMP TABLE s2 AS SELECT * FROM socio_monthly_summary(DATE '2027-01-01', DATE '2027-03-31');
  INSERT INTO chk (name, ok, detail) SELECT 'S2 monto 700.000 desde mar: mar asignado 700.000, ene y feb igual',
    (SELECT allowance FROM s2 WHERE socio_category_id = c.santi AND period = DATE '2027-03-01') = 700000
    AND (SELECT allowance FROM s2 WHERE socio_category_id = c.santi AND period = DATE '2027-02-01') = 600000
    AND (SELECT balance FROM s2 WHERE socio_category_id = c.santi AND period = DATE '2027-03-01') = 600000, '';
  INSERT INTO chk (name, ok, detail) SELECT 'S3 Fran sin monto: asignado 0, saldo −50.000 (sin NULL)',
    (SELECT allowance = 0 AND withdrawals = 50000 AND balance = -50000 FROM s1 WHERE socio_category_id = c.fran AND period = DATE '2027-01-01'), '';
  INSERT INTO chk (name, ok, detail) SELECT 'S4 retiro anterior al inicio (2027-01): no cuenta, se ve en su mes',
    (SELECT NOT counted AND balance IS NULL AND withdrawals >= 90000 FROM s1 WHERE socio_category_id = c.santi AND period = date_trunc('month', current_date)::date), '';
  INSERT INTO chk (name, ok, detail) SELECT 'S5 aporte de Padres suma al saldo',
    (SELECT contributions = 3800000 AND balance = 3800000 FROM s1 WHERE socio_category_id = c.padres AND period = DATE '2027-01-01'), '';
  PERFORM annul_owner_contribution((SELECT id FROM management_event WHERE idempotency_key = 'T0152-S5'), 'Prueba');
  INSERT INTO chk (name, ok, detail) SELECT 'S5 aporte anulado → 0 en el mes',
    (SELECT contributions = 0 AND balance = 0 FROM socio_monthly_summary(DATE '2027-01-01', DATE '2027-01-31') WHERE socio_category_id = c.padres), '';
  INSERT INTO chk (name, ok, detail) SELECT 'S6 aporte sin socio: fila «Sin socio», sin saldo; ningún socio cambia',
    (SELECT contributions = 70000 AND balance IS NULL AND socio = 'Sin socio' FROM s1 WHERE socio_category_id IS NULL AND period = DATE '2027-02-01')
    AND EXISTS (SELECT 1 FROM socio_movements(NULL, DATE '2027-02-01') m WHERE m.amount = 70000 AND m.event_type = 'APORTE'), '';
  INSERT INTO chk (name, ok, detail) SELECT 'S6 socio_movements de Santi en feb: el retiro con signo −',
    EXISTS (SELECT 1 FROM socio_movements(c.santi, DATE '2027-02-01') m WHERE m.amount = -800000 AND m.event_type = 'RETIRO'), '';
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('S (error)', false, SQLERRM);
END $t$;

-- M: aporte desde un ingreso de Mercado Pago
DO $t$ DECLARE c ctx; r JSONB; bal0 NUMERIC; bal1 NUMERIC; BEGIN
  SELECT * INTO c FROM ctx;
  SELECT coalesce(sum(signed_amount), 0) INTO bal0 FROM financial_posting WHERE financial_account_id = c.mp;
  r := mp_classify_inflow_as_contribution('881520000001', 'Aporte por MP', c.padres);
  SELECT coalesce(sum(signed_amount), 0) INTO bal1 FROM financial_posting WHERE financial_account_id = c.mp;
  INSERT INTO chk (name, ok, detail) VALUES ('M1 ingreso sin aplicar → APORTE +100.000 en MP (Padres), clave A1, fuente RECONCILED, fuera del P&L',
    bal1 - bal0 = 100000
    AND EXISTS (SELECT 1 FROM management_event me WHERE me.id = (r ->> 'event_id')::UUID AND me.event_type::TEXT = 'APORTE' AND me.amount = 100000
                  AND me.financial_account_id = c.mp AND me.socio_category_id = c.padres)
    AND EXISTS (SELECT 1 FROM mp_reconciliation rc JOIN management_event me ON me.financial_operation_id = rc.financial_operation_id
                 WHERE rc.mp_financial_movement_id = (SELECT mv FROM mpres WHERE pid = '881520000001') AND rc.idempotency_key LIKE 'MPA:%:SETTLE'
                   AND me.id = (r ->> 'event_id')::UUID)
    AND (SELECT s.processing_status::TEXT FROM mp_source_record s JOIN mp_financial_movement m ON m.mp_source_record_id = s.id
          WHERE m.id = (SELECT mv FROM mpres WHERE pid = '881520000001')) = 'RECONCILED'
    AND NOT EXISTS (SELECT 1 FROM pnl_line_item WHERE source_entity_type = 'management_event' AND source_entity_id = r ->> 'event_id'), r::TEXT || ' Δ' || (bal1 - bal0));
  r := mp_classify_inflow_as_contribution('881520000001', 'Aporte por MP', c.padres);
  INSERT INTO chk (name, ok, detail) VALUES ('M2 replay → replayed, un solo aporte',
    (r ->> 'replayed')::BOOLEAN AND (SELECT count(*) FROM management_event WHERE idempotency_key = 'MP-INFLOW-APORTE:881520000001') = 1, r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('M1 (error)', false, SQLERRM);
END $t$;
DO $t$ DECLARE c ctx; r JSONB; bal0 NUMERIC; bal1 NUMERIC; BEGIN
  SELECT * INTO c FROM ctx;
  SELECT coalesce(sum(signed_amount), 0) INTO bal0 FROM financial_posting WHERE financial_account_id = c.mp;
  r := mp_classify_inflow_as_contribution('881520000002', NULL);
  SELECT coalesce(sum(signed_amount), 0) INTO bal1 FROM financial_posting WHERE financial_account_id = c.mp;
  INSERT INTO chk (name, ok, detail) VALUES ('M3 ingreso ya aplicado como cobro → reversión del cobro −200.000 + aporte +200.000, saldo MP igual',
    bal1 = bal0
    AND (SELECT string_agg(o.operation_type::TEXT || ':' || rc.assigned_amount, ',' ORDER BY o.id) FROM mp_reconciliation rc
           JOIN financial_operation o ON o.id = rc.financial_operation_id WHERE rc.mp_financial_movement_id = (SELECT mv FROM mpres WHERE pid = '881520000002'))
        = 'MP_SETTLEMENT:200000.00,MP_SETTLEMENT:-200000.00,OWNER_CONTRIBUTION:200000.00'
    AND (SELECT socio_category_id FROM management_event WHERE id = (r ->> 'event_id')::UUID) IS NULL, r::TEXT);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('M3 (error)', false, SQLERRM);
END $t$;
DO $t$ DECLARE c ctx; x RECORD; BEGIN
  SELECT * INTO c FROM ctx;
  FOR x IN SELECT * FROM (VALUES ('M4 clasificado como cobro', 'SELECT mp_classify_inflow_as_contribution(''881520000003'', NULL)', 'ALREADY_CLASSIFIED'),
                                 ('M5 transferencia propia', 'SELECT mp_classify_inflow_as_contribution(''881520000004'', NULL)', 'ALREADY_CLASSIFIED'),
                                 ('M5 aporte → luego transferencia propia', format('SELECT mp_reclassify_inbound_own_transfer(''881520000001'', %L::uuid, ''x'')', c.bna), 'UNSUPPORTED_APPLICATION'),
                                 ('M5 aporte → luego cobro', 'SELECT mp_classify_inflow_as_collection(''881520000001'', NULL)', 'ALREADY_APPLIED'),
                                 ('M6 anular un aporte de MP', format('SELECT annul_owner_contribution(%L::uuid, ''x'')', (SELECT id FROM management_event WHERE idempotency_key = 'MP-INFLOW-APORTE:881520000001')), 'CONTRIBUTION_FROM_MP'),
                                 ('M8 socio que no es socio', format('SELECT mp_classify_inflow_as_contribution(''881520000009'', NULL, %L::uuid)', c.no_socio), 'INVALID_SOCIO')) v(n, q, code) LOOP
    BEGIN
      EXECUTE x.q;
      INSERT INTO chk (name, ok, detail) VALUES (x.n || ' → ' || x.code, false, 'no error');
    EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES (x.n || ' → ' || x.code, SQLERRM LIKE x.code || '%', SQLERRM); END;
  END LOOP;
END $t$;
RESET ROLE;
INSERT INTO chk (name, ok, detail) SELECT 'A7 fin_movement_class OWNER_CONTRIBUTION = (OTRO, Aporte de socio)',
  (SELECT kind = 'OTRO' AND label = 'Aporte de socio' FROM fin_movement_class('OWNER_CONTRIBUTION', '')), '';
INSERT INTO chk (name, ok, detail) SELECT 'A3 la propuesta de cargos de la línea conciliada es MATCHED', (SELECT status FROM fin_statement_charge_proposal((SELECT id FROM tl WHERE k = 'ok'))) = 'MATCHED', '';

INSERT INTO chk (name, ok, detail) SELECT 'C3 comisión del extracto ya cargada a mano (±3 días) → RECORDED, con su posting',
  (SELECT status FROM fin_statement_charge_proposal((SELECT id FROM tl WHERE k = 'fee'))) = 'RECORDED'
  AND EXISTS (SELECT 1 FROM fin_statement_recorded_charges((SELECT id FROM tl WHERE k = 'fee'), 'BANK_FEE') x
               JOIN financial_posting p ON p.id = x JOIN fin_manual_bank_charge m ON m.financial_operation_id = p.financial_operation_id AND m.idempotency_key = 'T0152-C2'), '';
INSERT INTO chk (name, ok, detail) SELECT 'C3 a 4 días ya no se reconoce → PROPOSED',
  (SELECT status FROM fin_statement_charge_proposal((SELECT id FROM tl WHERE k = 'fee4'))) = 'PROPOSED', '';

-- privilegios de las RPC nuevas
INSERT INTO chk (name, ok, detail) SELECT 'privilegios: DEFINER, owner postgres, EXECUTE solo authenticated · ' || p.oid::regprocedure::text,
  p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.proname IN ('register_owner_contribution', 'set_contribution_socio', 'annul_owner_contribution', 'register_bank_charge', 'set_socio_allowance', 'set_socio_ledger_start', 'socio_monthly_summary', 'socio_movements', 'mp_classify_inflow_as_contribution') AND p.pronamespace = 'public'::regnamespace;

SELECT 'R|' || CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END || '|' || name || CASE WHEN ok THEN '' ELSE ' :: ' || left(coalesce(detail, ''), 400) END FROM chk ORDER BY n;
ROLLBACK;
`;
const r = psql(DB, sql);
const out = (r.stdout || '') + (r.stderr || '');
const lines = out.split('\n').filter((l) => l.startsWith('R|'));
for (const l of lines) console.log(l.slice(2).replace(/^PASS\|/, '  PASS  ').replace(/^FAIL\|/, '  FAIL  '));
const fail = lines.filter((l) => l.startsWith('R|FAIL')).length;
if (!lines.length || /ERROR/.test(out)) { console.log(out.split('\n').filter((l) => /ERROR|psql:/.test(l)).join('\n')); }
console.log(`${lines.length - fail} PASS, ${fail} FAIL`);
process.exit(lines.length && !fail && !/ERROR/.test(out) ? 0 : 1);
