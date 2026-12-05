#!/usr/bin/env node
/**
 * 0148 — «Vincular el gasto con su pago de Mercado Pago» lists only outflows of the same amount (up to $1) whose date is the expense's
 * date, one day before or one day after (owner 2026-12-05). LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0148 applied
 * inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/vincular_mp_fecha_0148.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const FILE = '0148_vincular_mp_misma_fecha.sql';
const ADMIN = 'aaaaaaaa-0148-0000-0000-00000000000a';
const CAT = 'cccccccc-0148-0000-0000-0000000000c1';
const MPACC = `(SELECT id FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE')`;
const sha = (seed) => createHash('sha256').update(`VINCULAR-0148-${seed}`).digest('hex');
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;
const AMT = 100000.37;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0148')) AS has_0148 \\gset
\\if :has_0148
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
    PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN json_build_object('role', p_role)::text
                                                  ELSE json_build_object('sub', p_uid, 'role', p_role)::text END, true);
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'mp-0148-admin@test.local', 'ADMIN');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN'), ('2030-12-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES ('${CAT}', 'Gasoil 0148', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));`);

// ── Pending Mercado Pago outflows of the same amount on six different days ──
const EMPTY = { BALANCE_AMOUNT: '', BUSINESS_UNIT: '', DATE: '', DESCRIPTION: '', GROSS_AMOUNT: '', MP_FEE_AMOUNT: '', NET_CREDIT_AMOUNT: '', NET_DEBIT_AMOUNT: '',
  PAYMENT_METHOD: '', PAYMENT_METHOD_TYPE: '', PURCHASE_ID: '', SOURCE_ID: '', SUB_UNIT: '', TAXES_AMOUNT: '', TRANSACTION_APPROVAL_DATE: '' };
const pay = (day, sid, gross) => ({ ...EMPTY, DATE: `${day}T10:00:00.000-03:00`, SOURCE_ID: sid, DESCRIPTION: 'payment', NET_CREDIT_AMOUNT: '0.00',
  NET_DEBIT_AMOUNT: gross.toFixed(2), GROSS_AMOUNT: (-gross).toFixed(2), MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: '0.00',
  PAYMENT_METHOD: 'available_money', TRANSACTION_APPROVAL_DATE: `${day}T10:00:00.000-03:00`, BALANCE_AMOUNT: '0.00', PAYMENT_METHOD_TYPE: 'account_money' });
const DAYS = { '930014800101': '2030-11-28', '930014800102': '2030-11-29', '930014800103': '2030-11-30', '930014800104': '2030-12-01', '930014800105': '2030-12-02', '930014800106': '2030-12-03' };
const FROM = '2030-11-28';
const TO = '2030-12-03';
const ROWS = [
  { ...EMPTY, DATE: `${FROM}T00:00:00.000-03:00`, NET_CREDIT_AMOUNT: '1000000.00', NET_DEBIT_AMOUNT: '0.00', GROSS_AMOUNT: '1000000.00', MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: '0.00', BALANCE_AMOUNT: '1000000.00' },
  ...Object.entries(DAYS).map(([sid, day]) => pay(day, sid, AMT)),
  { ...EMPTY, NET_CREDIT_AMOUNT: '0.00', NET_DEBIT_AMOUNT: '0.00', GROSS_AMOUNT: '0.00', MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: '0.00', BALANCE_AMOUNT: '0.00' },
].map((raw_row, i) => ({ row_number: i + 1, raw_row }));
const s = sha('days');
expect('0 six pending outflows of the same amount on six days',
  as('service_role', null, `SELECT fin_ingest_mp_release_report(NULL::uuid, 'mp-release-report-csv/1.1.0', 'MP_RELEASE_REPORT_CSV_V1', ${lit(s)},
    ${P(`'mp/' || ${MPACC} || '/${s}.csv'`)}, 'release-report.csv', 2048, ${lit(FROM)}::date, ${lit(TO)}::date,
    ${lit(JSON.stringify({ report_type: 'release_report', task_id: '1' }))}::jsonb, NULL, ${lit(JSON.stringify(ROWS))}::jsonb)::text`), 'OK:%');

const gasto = (day, key) => ADM(`SELECT register_casual_purchase_mp_pending('${day}'::date, ${AMT}, ${AMT}, '${CAT}'::uuid, 'Gasoil ${key}', 'OPERATING', '${key}', ${P(MPACC)}::uuid)::text`, key);
const CANDS = (key) => ADM(`SELECT coalesce(string_agg((c ->> 'source_id') || '@' || (c ->> 'date'), ',' ORDER BY ord), '-') FROM fin_purchase_mp_link v
  CROSS JOIN LATERAL jsonb_array_elements(v.candidates) WITH ORDINALITY AS t(c, ord) WHERE v.purchase_id = ${P(RES(key, 'purchase_id'))}::uuid`);

expect('1 an expense of 01/12 recorded as paid with Mercado Pago', gasto('2030-12-01', 'T0148-A'), 'OK:%');
expect('2 its options: only 30/11, 01/12 and 02/12 — the same day first, then the day before / after',
  CANDS('T0148-A'), 'OK:930014800104@2030-12-01,930014800103@2030-11-30,930014800105@2030-12-02');
expect('3a an expense of 28/11', gasto('2030-11-28', 'T0148-B'), 'OK:%');
expect('3 its options: 28/11 and 29/11 only', CANDS('T0148-B'), 'OK:930014800101@2030-11-28,930014800102@2030-11-29');
expect('4a an expense of 05/12', gasto('2030-12-05', 'T0148-C'), 'OK:%');
expect('4 no payment within a day: no options, it keeps waiting', CANDS('T0148-C'), 'OK:-');
expect('5 … and it is still PENDIENTE_VINCULACION_MP', ADM(`SELECT status FROM fin_purchase_mp_link WHERE purchase_id = ${P(RES('T0148-C', 'purchase_id'))}::uuid`), 'OK:PENDIENTE_VINCULACION_MP');

add('ROLLBACK;');
// ── run (rolled back) on the container behind the guarded local URL ─────────
const target = assertSafeDestructiveTarget(process.env.TEST_DATABASE_URL);
const containers = (dockerRun(['ps', '--filter', 'name=supabase_db', '--format', '{{.Names}}']).stdout || '').trim().split('\n').filter(Boolean);
const container = containers.find((c) => (dockerRun(['port', c, '5432/tcp']).stdout || '').includes(`:${target.port}`));
if (!container) { console.error(`  no running supabase_db container mapped to the guarded port ${target.port}. Run \`supabase start\`.`); process.exit(1); }
console.log(`  container: ${container}`);
for (const f of [FILE]) {
  const cp = dockerRun(['exec', '-i', container, 'sh', '-c', `cat > /tmp/${f}`], readFileSync(resolve(import.meta.dirname, '../../supabase/target-migrations', f), 'utf8'));
  if (cp.status !== 0) { console.error(`  could not copy ${f} into the container`); process.exit(1); }
}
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
