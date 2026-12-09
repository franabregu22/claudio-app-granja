#!/usr/bin/env node
/**
 * 0156 — a supplier paid with Mercado Pago: loaded now (the debt goes down, no money moves), linked later to its real outflow (the
 * money side only, on the movement's date; the rounding up to $1 is a payment of its own), annulled while it waits (owner 2026-12-09).
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0156 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/pago_proveedor_mp_0156.test.mjs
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
const FILE = '0156_pago_proveedor_mp_pendiente.sql';
const ADMIN = 'aaaaaaaa-0156-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0156-0000-0000-00000000000b';
const SUP = 'bbbbbbbb-0156-0000-0000-0000000000b1';
const SUP2 = 'bbbbbbbb-0156-0000-0000-0000000000b2';
const MPACC = `(SELECT id FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE')`;
const sha = (seed) => createHash('sha256').update(`PAGO-PROV-0156-${seed}`).digest('hex');
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0156')) AS has_0156 \\gset
\\if :has_0156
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'mp-0156-admin@test.local', 'ADMIN'), ('${OPER}', 'mp-0156-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN'), ('2030-12-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
INSERT INTO suppliers (id, nombre) VALUES ('${SUP}', 'Proveedor 0156'), ('${SUP2}', 'Otro 0156');
INSERT INTO supplier_ledger (supplier_id, movement_type, signed_amount, effective_date, source_entity_type, reason)
VALUES ('${SUP}', 'OPENING_BALANCE', 500000, '2030-11-01', 'test', 'deuda 0156');`);


const MPB = `(SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE financial_account_id = ${MPACC})`;
const DEBT = (sup = SUP) => `(SELECT coalesce(sum(signed_amount), 0)::text FROM supplier_ledger WHERE supplier_id = '${sup}')`;
const PAYID = (k) => RES(k, 'payment_id');
const REG = (key, amount, day, sup = SUP, who = ADMIN) => as('authenticated', who,
  `SELECT register_supplier_payment_mp('${sup}'::uuid, ${amount}, '${day}'::date, '${key}', 'pago de prueba')::text`, key);
const SETTLE = (k, src, key, who = ADMIN) => as('authenticated', who, `SELECT settle_supplier_payment_mp(${P(PAYID(k))}::bigint, '${src}', '${key}')::text`);
const ANNUL = (k, key, why = 'duplicado') => ADM(`SELECT annul_supplier_payment_mp(${P(PAYID(k))}::bigint, ${lit(why)}, '${key}')::text`);
const LINK = (k) => ADM(`SELECT status || ':' || coalesce((SELECT string_agg(c ->> 'source_id', ',' ORDER BY ord) FROM jsonb_array_elements(candidates) WITH ORDINALITY t(c, ord)), '-') FROM fin_supplier_payment_mp_link WHERE payment_id = ${P(PAYID(k))}::bigint`);

// ── Mercado Pago outflows: 300.000 on 01/12 and 02/12, 300.000,40 on 03/12 (rounding), 200.000 on 01/12 (another amount) ──
const EMPTY = { BALANCE_AMOUNT: '', BUSINESS_UNIT: '', DATE: '', DESCRIPTION: '', GROSS_AMOUNT: '', MP_FEE_AMOUNT: '', NET_CREDIT_AMOUNT: '', NET_DEBIT_AMOUNT: '',
  PAYMENT_METHOD: '', PAYMENT_METHOD_TYPE: '', PURCHASE_ID: '', SOURCE_ID: '', SUB_UNIT: '', TAXES_AMOUNT: '', TRANSACTION_APPROVAL_DATE: '' };
const pay = (day, sid, gross, tax = 0) => ({ ...EMPTY, DATE: `${day}T10:00:00.000-03:00`, SOURCE_ID: sid, DESCRIPTION: 'payment', NET_CREDIT_AMOUNT: '0.00',
  NET_DEBIT_AMOUNT: (gross + tax).toFixed(2), GROSS_AMOUNT: (-gross).toFixed(2), MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: (-tax).toFixed(2),
  PAYMENT_METHOD: 'available_money', TRANSACTION_APPROVAL_DATE: `${day}T10:00:00.000-03:00`, BALANCE_AMOUNT: '0.00', PAYMENT_METHOD_TYPE: 'account_money' });
const O1 = '930015600101'; const O2 = '930015600102'; const O3 = '930015600103'; const O4 = '930015600104';
const FROM = '2030-11-30'; const TO = '2030-12-03';
const ROWS = [
  { ...EMPTY, DATE: `${FROM}T00:00:00.000-03:00`, NET_CREDIT_AMOUNT: '2000000.00', NET_DEBIT_AMOUNT: '0.00', GROSS_AMOUNT: '2000000.00', MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: '0.00', BALANCE_AMOUNT: '2000000.00' },
  pay('2030-12-01', O1, 300000, 1800), pay('2030-12-02', O2, 300000), pay('2030-12-03', O3, 300000.4), pay('2030-12-01', O4, 200000),
  { ...EMPTY, NET_CREDIT_AMOUNT: '0.00', NET_DEBIT_AMOUNT: '0.00', GROSS_AMOUNT: '0.00', MP_FEE_AMOUNT: '0.00', TAXES_AMOUNT: '0.00', BALANCE_AMOUNT: '0.00' },
].map((raw_row, i) => ({ row_number: i + 1, raw_row }));
const s = sha('day');
expect('0 four Mercado Pago outflows imported (provisional, pending classification)',
  as('service_role', null, `SELECT fin_ingest_mp_release_report(NULL::uuid, 'mp-release-report-csv/1.1.0', 'MP_RELEASE_REPORT_CSV_V1', ${lit(s)},
    ${P(`'mp/' || ${MPACC} || '/${s}.csv'`)}, 'release-report.csv', 2048, ${lit(FROM)}::date, ${lit(TO)}::date,
    ${lit(JSON.stringify({ report_type: 'release_report', task_id: '1' }))}::jsonb, NULL, ${lit(JSON.stringify(ROWS))}::jsonb)::text`), 'OK:%');
add(`CREATE TEMP TABLE mp0 AS SELECT ${MPB} AS mp;`);

// ── A. load the payment: the debt goes down now, no money moves ─────────────
expect('A-1 an OPERATOR cannot load it', REG('T-OP', 300000, '2030-12-01', SUP, OPER), 'ERR:FORBIDDEN%');
expect('A-2 a zero amount is refused', REG('T-ZERO', 0, '2030-12-01'), 'ERR:INVALID_AMOUNT%');
expect('A-3 a supplier paid 300.000 with Mercado Pago on 01/12', REG('T-A', 300000, '2030-12-01'), 'OK:%"status": "PENDIENTE_VINCULACION_MP"%');
expect('A-4 … its debt went down NOW (500.000 → 200.000)', DEBT(), '200000.00');
expect('A-5 … the ledger entry is a PAYMENT that names the payment', `(SELECT movement_type || ':' || source_entity_type || ':' || (source_entity_id = ${PAYID('T-A')}) FROM supplier_ledger WHERE id = (${RES('T-A', 'supplier_ledger_id')})::bigint)`, 'PAYMENT:supplier_payment_mp:true');
expect('A-6 … no money moved (no operation, the Mercado Pago balance unchanged)', `((SELECT ${MPB} - mp FROM mp0)::NUMERIC(15,2))::text`, '0.00');
expect('A-7 the same form again → replayed, the debt does not go down twice', REG('T-A', 300000, '2030-12-01'), 'OK:%"replayed": true%');
expect('A-7b … still 200.000', DEBT(), '200000.00');
expect('A-8 the same key for another amount → IDEMPOTENCY_CONFLICT', REG('T-A', 1, '2030-12-01'), 'ERR:IDEMPOTENCY_CONFLICT%');
expect('A-9 waiting, with the same-amount outflows of 01/12 and 02/12 as candidates (03/12 is +0,40 but 2 days away; 200.000 is not)',
  LINK('T-A'), `OK:PENDIENTE_VINCULACION_MP:${O1},${O2}`);
expect('A-10 an OPERATOR reads nothing (RLS)', as('authenticated', OPER, `SELECT ((SELECT count(*) FROM supplier_payment_mp) + (SELECT count(*) FROM fin_supplier_payment_mp_link))::text`), 'OK:0');

// ── B. linked to its real outflow: only the money side ──────────────────────
expect('B-1 an OPERATOR cannot link', SETTLE('T-A', O1, 'S-OP', OPER), 'ERR:FORBIDDEN%');
expect('B-2 another amount (200.000) → MP_AMOUNT_MISMATCH', SETTLE('T-A', O4, 'S-BAD'), 'ERR:MP_AMOUNT_MISMATCH%');
add(`CREATE TEMP TABLE mp1 AS SELECT ${MPB} AS mp;`);
expect('B-3 linked to O1 (300.000 + 1.800 of tax) → VINCULADO on the movement date', SETTLE('T-A', O1, 'S-A'),
  'OK:%"paid": 300000.00%"status": "VINCULADO"%"rounding": 0.00%"movement_date": "2030-12-01"%');
expect('B-4 … the debt did NOT go down again (still 200.000)', DEBT(), '200000.00');
expect('B-5 … Mercado Pago unchanged by the link (the provisional already took it: release + payment + tax)', `((SELECT ${MPB} - mp FROM mp1)::NUMERIC(15,2))::text`, '0.00');
expect('B-6 … a SUPPLIER_PAYMENT operation of the supplier, its classification SUPPLIER_PAYMENT',
  `(SELECT o.operation_type || ':' || o.source_entity_id || ':' || c.classification || ':' || c.supplier_id FROM supplier_payment_mp_settlement st JOIN financial_operation o ON o.id = st.financial_operation_id JOIN mp_outflow_classification c ON c.source_id = st.source_id WHERE st.source_id = '${O1}')`,
  `SUPPLIER_PAYMENT:${SUP}:SUPPLIER_PAYMENT:${SUP}`);
expect('B-7 … O1 is no longer pending classification', `(SELECT count(*)::text FROM fin_mp_pending_classification WHERE source_id = '${O1}' AND status = 'PENDING')`, '0');
expect('B-8 the same link again → replayed', SETTLE('T-A', O1, 'S-A'), 'OK:%"replayed": true%');
expect('B-9 another outflow for the same payment → ALREADY_LINKED', SETTLE('T-A', O2, 'S-A2'), 'ERR:SUPPLIER_PAYMENT_MP_ALREADY_LINKED%');
expect('B-10 state VINCULADO, no candidates', LINK('T-A'), 'OK:VINCULADO:-');
expect('B-11 a linked payment cannot be annulled', ANNUL('T-A', 'AN-A'), 'ERR:SUPPLIER_PAYMENT_MP_LINKED%');
expect('B-12 the records are append-only', `(${as('postgres', null, `UPDATE supplier_payment_mp SET reason = 'x' RETURNING 'x'`)} || '|' || ${as('postgres', null, `DELETE FROM supplier_payment_mp_settlement RETURNING 'x'`)})`, 'ERR:%|ERR:%');

// ── C. rounding: 300.000 loaded on 03/12, the movement paid 300.000,40 ──────
expect('C-1 a second payment of 300.000 on 03/12', REG('T-C', 300000, '2030-12-03'), 'OK:%');
expect('C-2 … candidates: the exact amount (O2, 02/12) first, then O3 (+0,40, same day) — as expenses (0148)', LINK('T-C'), `OK:PENDIENTE_VINCULACION_MP:${O2},${O3}`);
expect('C-3 linked to O3 → rounding 0,40', SETTLE('T-C', O3, 'S-C'), 'OK:%"paid": 300000.40%"rounding": 0.40%');
expect('C-4 … the debt went down by what was really paid (200.000 − 300.000 − 0,40 = −100.000,40: credit in favour)', DEBT(), '-100000.40');

// ── D. a duplicate annulled while it waits ──────────────────────────────────
expect('D-1 a third payment (a duplicate) of 300.000 on 02/12', REG('T-D', 300000, '2030-12-02'), 'OK:%');
expect('D-2 … debt −400.000,40', DEBT(), '-400000.40');
expect('D-3 annul without a reason → refused', ANNUL('T-D', 'AN-D0', ' '), 'ERR:REASON_REQUIRED%');
expect('D-4 annulled → the debt goes back up', ANNUL('T-D', 'AN-D'), 'OK:%"replayed": false%');
expect('D-5 … −100.000,40 again', DEBT(), '-100000.40');
expect('D-6 … the REVERSAL points to the payment entry', `(SELECT l.movement_type || ':' || (l.reversal_of_id = p.supplier_ledger_id) FROM supplier_payment_mp_annulment a JOIN supplier_ledger l ON l.id = a.supplier_ledger_id JOIN supplier_payment_mp p ON p.id = a.payment_id WHERE p.id = (${PAYID('T-D')})::bigint)`, 'REVERSAL:true');
expect('D-7 … annulling again with the same key → replayed', ANNUL('T-D', 'AN-D'), 'OK:%"replayed": true%');
expect('D-8 … it is no longer listed', ADM(`SELECT count(*)::text FROM fin_supplier_payment_mp_link WHERE payment_id = ${P(PAYID('T-D'))}::bigint`), 'OK:0');
expect('D-9 … and cannot be linked', SETTLE('T-D', O2, 'S-D'), 'ERR:SUPPLIER_PAYMENT_MP_ANNULLED%');
expect('E-1 the other supplier is untouched', DEBT(SUP2), '0');
expect('E-2 audit: REGISTER_MP_PENDING ×3, SETTLE_MP ×2, ANNUL ×1', `(SELECT string_agg(action || '=' || n, ',' ORDER BY action) FROM (SELECT action, count(*) n FROM audit_events WHERE entity_type = 'supplier_payment_mp' GROUP BY action) x)`,
  'ANNUL=1,REGISTER_MP_PENDING=3,SETTLE_MP=2');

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
