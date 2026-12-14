#!/usr/bin/env node
/**
 * 0158 — what a supplier has on account (payments not allocated to an invoice, Mercado Pago payments waiting, credit in its favour)
 * covers its open invoices by itself, the oldest first; a payment made from one invoice keeps going to it (owner 2026-12-14).
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0158 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/pagos_a_cuenta_0158.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafeDestructiveTarget } from '../test-env/guard.mjs';

function resolveDockerBin() {
  if (process.env.DOCKER_BIN) return process.env.DOCKER_BIN;
  const onPath = spawnSync('docker', ['--version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) return 'docker';
  const c = resolve(process.env.LOCALAPPDATA ?? '', 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe');
  return existsSync(c) ? c : 'docker';
}
const DOCKER = resolveDockerBin();
const dockerRun = (args, input) => {
  const r = spawnSync(DOCKER, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`docker: ${r.error.message}`);
  return r;
};

const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const FILE = '0158_pagos_a_cuenta_proveedor_automaticos.sql';
const ADMIN = 'aaaaaaaa-0158-0000-0000-00000000000a';
const SA = 'bbbbbbbb-0158-0000-0000-0000000000a1';
const SB = 'bbbbbbbb-0158-0000-0000-0000000000b2';
const SC = 'bbbbbbbb-0158-0000-0000-0000000000c3';
const CAT = 'cccccccc-0158-0000-0000-0000000000c1';
const BNA = `(SELECT id FROM financial_account WHERE nombre = 'BNA' AND account_type = 'BANK_ACCOUNT')`;
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0158')) AS has_0158 \\gset
\\if :has_0158
\\else
\\i /tmp/${FILE}
\\endif
CREATE TEMP TABLE res (k TEXT PRIMARY KEY, v JSONB);
CREATE FUNCTION pg_temp.run_as(p_role TEXT, p_uid TEXT, p_sql TEXT, p_key TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE v TEXT; m TEXT; ok BOOLEAN := false; e TEXT; val TEXT;
BEGIN
  LOOP
    e := substring(p_sql FROM '\\{\\{(.+?)\\}\\}');
    EXIT WHEN e IS NULL;
    EXECUTE 'SELECT (' || e || ')::text' INTO val;
    p_sql := replace(p_sql, '{{' || e || '}}', quote_nullable(val));
  END LOOP;
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    PERFORM set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
    EXECUTE p_sql INTO v;
    ok := true;
    RESET ROLE;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS m = MESSAGE_TEXT;
    RESET ROLE;
  END;
  IF ok AND p_key IS NOT NULL THEN INSERT INTO res VALUES (p_key, v::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v; END IF;
  RETURN CASE WHEN ok THEN 'OK:' || coalesce(v, 'null') ELSE 'ERR:' || m END;
END $f$;
CREATE FUNCTION pg_temp.expect(p_name TEXT, p_got TEXT, p_like TEXT) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_like THEN RAISE NOTICE 'FAIL % :: got [%] expected like [%]', p_name, left(p_got, 400), p_like;
  ELSE RAISE NOTICE 'PASS %', p_name; END IF;
END $f$;
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'pac-0158-admin@test.local', 'ADMIN');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN'), ('2030-12-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
INSERT INTO suppliers (id, nombre) VALUES ('${SA}', 'Proveedor 0158 A'), ('${SB}', 'Proveedor 0158 B'), ('${SC}', 'Proveedor 0158 C');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES ('${CAT}', 'Categoría 0158', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));`);

const invoice = (sup, key, day, total, number) => ADM(`SELECT register_purchase('${sup}'::uuid, '${day}'::date, ${total}, ${total}, '${CAT}'::uuid, 'Insumo 0158', 'OPERATING',
  '[]'::jsonb, '[]'::jsonb, '${key}', NULL, NULL, '${number}', NULL, 'fixture')::text`, key);
const ROOT = (k) => RES(k, 'purchase_id');
const paySupplier = (sup, amount, day, key) => ADM(`SELECT pay_supplier('${sup}'::uuid, ${amount}, '${day}'::date, 'TRANSFER', ${P(BNA)}::uuid, '${key}', 'pago a cuenta')::text`, key);
const payInvoice = (k, amount, day, key) => ADM(`SELECT pay_purchase_invoice(${P(ROOT(k))}::uuid, ${amount}, '${day}'::date, 'TRANSFER', ${P(BNA)}::uuid, '${key}', 'pago de la factura')::text`, key);
// pending|credited|other_payments of one invoice, as the ADMIN reads it
const ST = (k) => ADM(`SELECT pending || '|' || credited || '|' || other_payments FROM fin_purchase_payment_status WHERE purchase_root_id = ${P(ROOT(k))}::uuid`);
const DEBT = (sup) => `(SELECT coalesce(sum(signed_amount), 0)::text FROM supplier_ledger WHERE supplier_id = '${sup}')`;
const SUM = (sup) => ADM(`SELECT coalesce(sum(pending), 0)::text FROM fin_purchase_payment_status WHERE supplier_id = '${sup}'`);
const DUE = (sup) => ADM(`SELECT coalesce(string_agg(row_kind || ':' || amount, ',' ORDER BY economic_date, seq), '-') FROM fin_payables_due WHERE supplier_id = '${sup}' AND row_kind <> 'CHEQUE' AND row_kind <> 'ECHEQ'`);

// ── A. three invoices, one paid from the invoice, a payment on account ──────
expect('A-1 invoice F1 01/11 100.000', invoice(SA, 'F1', '2030-11-01', 100000, 'A-0158-1'), 'OK:%');
expect('A-2 invoice F2 05/11 200.000', invoice(SA, 'F2', '2030-11-05', 200000, 'A-0158-2'), 'OK:%');
expect('A-3 invoice F3 10/11 50.000', invoice(SA, 'F3', '2030-11-10', 50000, 'A-0158-3'), 'OK:%');
expect('A-4 F2 paid 50.000 from the invoice', payInvoice('F2', 50000, '2030-11-12', 'PF2'), 'OK:%');
expect('A-5 nothing on account yet: F1 100.000 pending, nothing credited', ST('F1'), 'OK:100000.00|0.00|0.00');
expect('A-6 … F2 150.000 pending (its own payment of 50.000)', ST('F2'), 'OK:150000.00|0.00|50000.00');
expect('A-7 a payment of 120.000 on account (not to an invoice)', paySupplier(SA, 120000, '2030-11-15', 'PA1'), 'OK:%');
expect('A-8 … covers the OLDEST first: F1 paid in full', ST('F1'), 'OK:0.00|100000.00|100000.00');
expect('A-9 … the rest (20.000) goes to F2: 130.000 pending, other payments 70.000', ST('F2'), 'OK:130000.00|20000.00|70000.00');
expect('A-10 … F3 untouched', ST('F3'), 'OK:50000.00|0.00|0.00');
expect('A-11 the invoices add up to the supplier debt (180.000)', `(${SUM(SA)} || '=' || ${DEBT(SA)})`, 'OK:180000.00=180000.00');
expect('A-12 Vencimientos: F1 is gone, F2 130.000 and F3 50.000', DUE(SA), 'OK:PAGO:130000.00,PAGO:50000.00');
expect('A-13 the calendar agrees', ADM(`SELECT string_agg(amount::text, ',' ORDER BY economic_date) FROM fin_payment_calendar WHERE supplier_id = '${SA}' AND item_kind = 'FACTURA'`), 'OK:130000.00,50000.00');
expect('A-14 nothing was written: no allocation of the payment on account', `(SELECT count(*)::text FROM purchase_payment_allocation WHERE financial_operation_id = (${RES('PA1', 'financial_operation_id')})::bigint)`, '0');

// ── B. an invoice covered only by what is on account can still be annulled ──
expect('B-1 F1 annulled (nothing allocated to it)', ADM(`SELECT annul_expense(${P(ROOT('F1'))}::uuid, 'cargada dos veces', 'AN-F1')::text`), 'OK:%');
expect('B-2 … the 120.000 on account now go to F2: 30.000 pending', ST('F2'), 'OK:30000.00|120000.00|170000.00');
expect('B-3 … and still add up to the debt (80.000)', `(${SUM(SA)} || '=' || ${DEBT(SA)})`, 'OK:80000.00=80000.00');

// ── C. a Mercado Pago payment waiting for its movement counts as on account ─
expect('C-1 paid 30.000 with Mercado Pago (waiting)', ADM(`SELECT register_supplier_payment_mp('${SA}'::uuid, 30000, '2030-11-20'::date, 'MPW1', 'pago con MP')::text`), 'OK:%PENDIENTE_VINCULACION_MP%');
expect('C-2 … F2 is paid, F3 still 50.000', `(${ST('F2')} || ' ' || ${ST('F3')})`, 'OK:0.00|150000.00|200000.00 OK:50000.00|0.00|0.00');
expect('C-3 Vencimientos: only F3', DUE(SA), 'OK:PAGO:50000.00');

// ── D. credit in the supplier's favour covers a new invoice ─────────────────
expect('D-1 a payment of 100.000 on account: 50.000 in its favour', paySupplier(SA, 100000, '2030-11-25', 'PA2'), 'OK:%');
expect('D-2 … every invoice paid, the debt is −50.000', `(${SUM(SA)} || '=' || ${DEBT(SA)})`, 'OK:0.00=-50000.00');
expect('D-3 a new invoice F4 of 40.000 is born paid by the credit', `(${invoice(SA, 'F4', '2030-11-28', 40000, 'A-0158-4')} || ${ST('F4')})`, 'OK:%OK:0.00|40000.00|40000.00');
expect('D-4 nothing of supplier A in Vencimientos', DUE(SA), 'OK:-');

// ── E. another supplier is never covered by A's credit ──────────────────────
expect('E-1 supplier B invoice 10.000', invoice(SB, 'FB', '2030-11-02', 10000, 'B-0158-1'), 'OK:%');
expect('E-2 … 10.000 pending, nothing credited', ST('FB'), 'OK:10000.00|0.00|0.00');

// ── F. a payment plan: on account covers the FIRST instalments ──────────────
expect('F-1 supplier C invoice 90.000', invoice(SC, 'FC', '2030-11-03', 90000, 'C-0158-1'), 'OK:%');
expect('F-2 … in 3 instalments of 30.000', ADM(`SELECT set_payment_plan(${P(ROOT('FC'))}::uuid, ${lit(JSON.stringify([
  { due_date: '2030-12-01', amount: 30000 }, { due_date: '2030-12-15', amount: 30000 }, { due_date: '2030-12-30', amount: 30000 }]))}::jsonb, 'PLAN-FC', NULL)::text`), 'OK:%');
expect('F-3 a payment of 40.000 on account', paySupplier(SC, 40000, '2030-11-20', 'PC1'), 'OK:%');
expect('F-4 … the first instalment is gone, the second has 20.000 left, the third untouched', DUE(SC), 'OK:CUOTA:20000.00,CUOTA:30000.00');
expect('F-5 … they add up to the debt (50.000)', `(${ADM(`SELECT sum(amount)::text FROM fin_payables_due WHERE supplier_id = '${SC}'`)} || '=' || ${DEBT(SC)})`, 'OK:50000.00=50000.00');

add('ROLLBACK;');
// ── run (rolled back) on the container behind the guarded local URL ─────────
const target = assertSafeDestructiveTarget(process.env.TEST_DATABASE_URL);
const containers = (dockerRun(['ps', '--filter', 'name=supabase_db', '--format', '{{.Names}}']).stdout || '').trim().split('\n').filter(Boolean);
const container = containers.find((c) => (dockerRun(['port', c, '5432/tcp']).stdout || '').includes(`:${target.port}`));
if (!container) { console.error(`  no running supabase_db container mapped to the guarded port ${target.port}. Run \`supabase start\`.`); process.exit(1); }
console.log(`  container: ${container}`);
const cp = dockerRun(['exec', '-i', container, 'sh', '-c', `cat > /tmp/${FILE}`], readFileSync(resolve(import.meta.dirname, '../../supabase/target-migrations', FILE), 'utf8'));
if (cp.status !== 0) { console.error(`  could not copy ${FILE} into the container`); process.exit(1); }
const r = dockerRun(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], sql.join('\n'));
const lines = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.replace(/^.*NOTICE:\s*/, '')).filter((l) => /^(PASS|FAIL) /.test(l));
for (const l of lines) console.log(`    ${l.startsWith('PASS') ? 'OK ' : 'MAL'}  ${l.slice(5)}`);
const pass = lines.filter((l) => l.startsWith('PASS')).length;
const fail = lines.length - pass;
if (r.status !== 0) {
  console.log(`    MAL  psql aborted: ${(`${r.stdout}\n${r.stderr}`.split('\n').find((l) => /ERROR/.test(l)) || '').slice(0, 300)}`);
  process.exit(1);
}
console.log(`\n  ${pass} PASS, ${fail} FAIL`);
process.exit(fail === 0 && pass > 0 ? 0 : 1);
