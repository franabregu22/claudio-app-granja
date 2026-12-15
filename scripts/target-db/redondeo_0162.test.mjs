#!/usr/bin/env node
/**
 * 0162 — redondeo de la cuenta corriente de un cliente (owner 2026-12-15): un ajuste que deja el saldo en cero, a favor de
 * cualquiera de los dos, tope $5.000, sin dinero ni estado de resultados; se puede anular con motivo.
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0162 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/redondeo_0162.test.mjs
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

const FILE = '0162_redondeo_cobros_clientes.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0162-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0162-0000-0000-00000000000b';

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0162')) AS has_0162 \\gset
\\if :has_0162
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cls-0162-admin@test.local', 'ADMIN'), ('${OPER}', 'cls-0162-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

const CLI = 'cccccccc-0162-0000-0000-0000000000c1';
const CLI2 = 'cccccccc-0162-0000-0000-0000000000c2';
add(`INSERT INTO clients (id, nombre) VALUES ('${CLI}', 'Kerosenero 0162'), ('${CLI2}', 'Deudor 0162');
INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id)
VALUES ('${CLI}', 'SALE_DELIVERY', 261360, '2030-11-10', 'Kerosenero 0162', 'pedido', 't1'),
       ('${CLI}', 'COLLECTION', -261500, '2030-11-10', 'Kerosenero 0162', 'collections', 't2'),
       ('${CLI2}', 'SALE_DELIVERY', 10350, '2030-11-10', 'Deudor 0162', 'pedido', 't3'),
       ('${CLI2}', 'COLLECTION', -10000, '2030-11-10', 'Deudor 0162', 'collections', 't4');
CREATE TEMP TABLE money0 AS SELECT (SELECT count(*) FROM financial_operation) AS ops, (SELECT count(*) FROM financial_posting) AS posts;
GRANT SELECT ON money0 TO authenticated;`);
const BAL = (c) => `(SELECT COALESCE(sum(signed_amount), 0) FROM client_ledger WHERE cliente_id = '${c}')`;
const rnd = (key, c, exp, note = null) => `SELECT register_client_rounding('${key}', '${c}'::uuid, '2030-11-10'::date, ${exp}, ${lit(note)})::text`;
const RID = (key) => `(SELECT id FROM client_rounding WHERE idempotency_key = '${key}')`;

expect('R-1 OPERATOR cannot round', OPE(rnd('k-op', CLI, 140)), 'ERR:FORBIDDEN%');
expect('R-2 a stale amount is refused (the screen showed 100, the adjustment is 140)', ADM(rnd('k-stale', CLI, 100)), 'ERR:ROUNDING_BALANCE_CHANGED%');
expect('R-3 credit of 140 -> adjustment +140 (a favor tuyo)', ADM(rnd('k-1', CLI, 140, 'cambio'), 'r1'), 'OK:{"amount": 140.00, %"replayed": false%');
expect('R-3b balance of the client is 0', BAL(CLI), '0.00');
expect('R-4 replay with the same key: same rounding, nothing new', ADM(rnd('k-1', CLI, 140)), 'OK:{"amount": 140.00, %"replayed": true%');
expect('R-4b one ADJUSTMENT row in the ledger, with the note',
  `(SELECT count(*) || '|' || string_agg(reason, ',') || '|' || string_agg(source_entity_type, ',') FROM client_ledger WHERE cliente_id = '${CLI}' AND movement_type = 'ADJUSTMENT')`, '1|cambio|client_rounding');
expect('R-5 nothing left to round', ADM(rnd('k-2', CLI, 'NULL')), 'ERR:NOTHING_TO_ROUND%');
expect('R-6 debt of 350 -> adjustment -350 (a favor del cliente)', ADM(rnd('k-3', CLI2, -350), 'r3'), 'OK:{"amount": -350.00, %');
expect('R-6b balance of the debtor is 0', BAL(CLI2), '0.00');
expect('R-7 no money moved and no operation (P&L untouched)',
  `(SELECT ((SELECT count(*) FROM financial_operation) - ops) || '|' || ((SELECT count(*) FROM financial_posting) - posts) FROM money0)`, '0|0');
expect('R-8 ADMIN reads the roundings', ADM(`SELECT count(*) FROM client_rounding WHERE cliente_id IN ('${CLI}', '${CLI2}')`), 'OK:2');
expect('R-8b OPERATOR reads none', OPE('SELECT count(*) FROM client_rounding'), 'OK:0');
expect('R-8c nobody writes the table directly',
  ADM(`INSERT INTO client_rounding (idempotency_key, cliente_id, amount, effective_date, client_ledger_id) VALUES ('x', '${CLI}', 1, '2030-11-10', 1) RETURNING 1`), 'ERR:permission denied%');
expect('R-9 reverse needs a reason', ADM(`SELECT reverse_client_rounding(${RID('k-3')}, '  ')::text`), 'ERR:REASON_REQUIRED%');
expect('R-9b OPERATOR cannot reverse', OPE(`SELECT reverse_client_rounding('${CLI}'::uuid, 'x')::text`), 'ERR:FORBIDDEN%');
expect('R-10 reverse the -350: the debt is back', ADM(`SELECT reverse_client_rounding(${RID('k-3')}, 'me equivoqué')::text`), 'OK:{"rounding_id": %');
expect('R-10b balance back to 350', BAL(CLI2), '350.00');
expect('R-10c the reversal row points at the adjustment',
  `(SELECT r.movement_type || '|' || r.signed_amount || '|' || (r.reversal_of_id = c.client_ledger_id) || '|' || c.reversal_reason FROM client_rounding c JOIN client_ledger r ON r.id = c.reversal_ledger_id WHERE c.idempotency_key = 'k-3')`,
  'REVERSAL|350.00|true|me equivoqué');
expect('R-11 a second reversal is refused', ADM(`SELECT reverse_client_rounding(${RID('k-3')}, 'otra vez')::text`), 'ERR:ROUNDING_ALREADY_REVERSED%');
add(`INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id)
VALUES ('${CLI2}', 'SALE_DELIVERY', 4651, '2030-11-11', 'Deudor 0162', 'pedido', 't5');`);
expect('R-12 more than $5.000 is refused (5.001)', ADM(rnd('k-4', CLI2, 'NULL')), 'ERR:ROUNDING_TOO_LARGE%');
add(`INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name, source_entity_type, source_entity_id)
VALUES ('${CLI2}', 'COLLECTION', -1, '2030-11-11', 'Deudor 0162', 'collections', 't6');`);
expect('R-13 exactly $5.000 is accepted', ADM(rnd('k-5', CLI2, -5000)), 'OK:{"amount": -5000.00, %');
expect('R-14 audit: three creations and one reversal',
  `(SELECT string_agg(action, ',' ORDER BY action) FROM audit_events WHERE entity_type = 'client_rounding')`, 'CREATE,CREATE,CREATE,REVERSE');
expect('R-15 a closed period is refused',
  ADM(`SELECT register_client_rounding('k-6', '${CLI2}'::uuid, '1999-01-10'::date, NULL, NULL)::text`), 'ERR:PERIOD_%');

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
const out = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.replace(/^.*NOTICE:\s*/, '')).filter((l) => /^(PASS|FAIL) /.test(l));
for (const l of out) console.log(`    ${l.startsWith('PASS') ? 'OK ' : 'MAL'}  ${l.slice(5)}`);
const pass = out.filter((l) => l.startsWith('PASS')).length;
const fail = out.length - pass;
if (r.status !== 0) {
  console.log(`    MAL  psql aborted: ${(`${r.stdout}\n${r.stderr}`.split('\n').find((l) => /ERROR/.test(l)) || '').slice(0, 300)}`);
  process.exit(1);
}
console.log(`\n  ${pass} PASS, ${fail} FAIL`);
process.exit(fail === 0 && pass > 0 ? 0 : 1);
