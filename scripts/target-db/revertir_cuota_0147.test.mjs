#!/usr/bin/env node
/**
 * 0147 — reverse the payment of a payment-plan item (owner 2026-12-03: a cuota paid from the wrong account): the money back to its
 * account, the cuota open again, paid anew from the right account; the date change works on a cuota payment too. LOCAL TEST DATABASE
 * ONLY; everything runs inside ONE transaction that is rolled back. 0147 is applied inside it when not yet in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/revertir_cuota_0147.test.mjs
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

const FILE = '0147_revertir_pago_de_cuota.sql';
const MIGRATION = resolve(import.meta.dirname, '../../supabase/target-migrations', FILE);
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0147-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0147-0000-0000-00000000000b';
const CAT = 'cccccccc-0147-0000-0000-0000000000c1';
const CAJA = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo ORDER BY id LIMIT 1)`;
const BNA = `(SELECT id FROM financial_account WHERE nombre = 'BNA' AND account_type = 'BANK_ACCOUNT')`;
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);

// ── harness ─────────────────────────────────────────────────────────────────
add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0147')) AS has_0147 \\gset
\\if :has_0147
\\else
\\i /tmp/${FILE}
\\endif
CREATE TEMP TABLE res (k TEXT PRIMARY KEY, v JSONB);
CREATE FUNCTION pg_temp.run_as(p_role TEXT, p_uid TEXT, p_sql TEXT, p_key TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE v TEXT; msg TEXT; ok BOOLEAN := false; e TEXT; val TEXT;
BEGIN
  LOOP
    e := substring(p_sql FROM '\\{\\{(.+?)\\}\\}');
    EXIT WHEN e IS NULL;
    EXECUTE 'SELECT (' || e || ')::text' INTO val;
    p_sql := replace(p_sql, '{{' || e || '}}', quote_nullable(val));
  END LOOP;
  LOOP
    e := substring(p_sql FROM '\\[\\[(.+?)\\]\\]');
    EXIT WHEN e IS NULL;
    -- the raw marker sits inside a SQL literal: its quotes arrive doubled
    EXECUTE 'SELECT (' || replace(e, '''''', '''') || ')::text' INTO val;
    p_sql := replace(p_sql, '[[' || e || ']]', coalesce(val, ''));
  END LOOP;
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    EXECUTE p_sql INTO v;
    RESET ROLE;
    ok := true;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    RESET ROLE;
  END;
  IF ok AND p_key IS NOT NULL THEN
    INSERT INTO res VALUES (p_key, v::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
  END IF;
  RETURN CASE WHEN ok THEN 'OK:' || coalesce(v, 'null') ELSE 'ERR:' || msg END;
END $f$;
CREATE FUNCTION pg_temp.read_as(p_uid TEXT, p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE v TEXT; msg TEXT;
BEGIN
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  BEGIN
    EXECUTE p_sql INTO v;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT; v := 'ERR:' || msg;
  END;
  RESET ROLE;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.expect(p_name TEXT, p_got TEXT, p_like TEXT) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_like THEN
    RAISE NOTICE 'FAIL % :: got [%] expected like [%]', p_name, p_got, p_like;
  ELSE
    RAISE NOTICE 'PASS %', p_name;
  END IF;
END $f$;
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cuota-0147-admin@test.local', 'ADMIN'), ('${OPER}', 'cuota-0147-oper@test.local', 'OPERATOR');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES ('${CAT}', 'Canon 0147', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));`);

const RES = (k, f) => `(SELECT v ->> '${f}' FROM res WHERE k = '${k}')`;
const ROOT = `purchase_chain_root((${RES('g', 'purchase_id')})::uuid)`;
const CUR = `(SELECT id FROM purchases WHERE is_current AND purchase_chain_root(id) = ${ROOT})`;
const ITEM = (seq) => `(SELECT id FROM payment_plan_item WHERE purchase_root_id = ${ROOT} AND seq = ${seq} AND plan_version = payment_plan_current_version(${ROOT}))`;
const BAL = (acc) => `(SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE financial_account_id = ${acc})`;
const revert = (op, key) => `SELECT reverse_expense_payment(${P(CUR)}::uuid, ${P(op)}::bigint, 'se cargó mal la cuenta de pago', ${lit(key)})::text`;
const payItem = (seq, amount, acc, method, key, date = '2026-11-27') =>
  `SELECT pay_plan_item(${P(ITEM(seq))}::bigint, ${amount}, '${date}'::date, '${method}'::payment_method, ${P(acc)}::uuid, ${lit(key)})::text`;

add(`CREATE TEMP TABLE bal AS SELECT ${BAL(BNA)} AS bna, ${BAL(CAJA)} AS caja;`);
expect('A0 a pending expense of 300.000 (canon de riego)', ADM(`SELECT register_pending_expense('2026-11-10'::date, 300000, 300000, '${CAT}'::uuid, 'Plan de pago canon de riego', 'OPERATING', 'C0147-G', NULL, 'Consorcio 0147', '[]'::jsonb, '[]'::jsonb, NULL)::text`, 'g'), 'OK:%');
expect('A1 a plan of three cuotas', ADM(`SELECT set_payment_plan(${P(`(${RES('g', 'purchase_id')})::uuid`)}::uuid, ${lit(JSON.stringify([{ due_date: '2026-11-27', amount: 100000 }, { due_date: '2026-12-27', amount: 100000 }, { due_date: '2027-01-27', amount: 100000 }]))}::jsonb, 'C0147-PL', NULL)::text`), 'OK:%');
expect('A2 cuota 1 paid by transfer from BNA (the wrong account)', ADM(payItem(1, 100000, BNA, 'TRANSFER', 'C0147-PAY-1'), 'p1'), 'OK:%');
expect('A3 … cuota 1 covered, BNA −100.000', `payment_plan_item_covered(${ITEM(1)}) || '|' || (${BAL(BNA)} - (SELECT bna FROM bal))`, '100000.00|-100000.00');

// ── B. revertir el pago de la cuota ─────────────────────────────────────────
expect('B0 OPERATOR cannot', as('authenticated', OPER, revert(`(${RES('p1', 'financial_operation_id')})::bigint`, 'C0147-REV-X')), 'ERR:FORBIDDEN%');
expect('B1 the payment of a cuota is reversed (0130 refused it: PAYMENT_IN_PLAN)', ADM(revert(`(${RES('p1', 'financial_operation_id')})::bigint`, 'C0147-REV-1'), 'r1'), 'OK:%PAYABLE_PAYMENT%');
expect('B2 … the money back to BNA on 27/11; nothing paid; cuota 1 open again (100.000)',
  `(${BAL(BNA)} = (SELECT bna FROM bal))::text || '|' || (SELECT expense_payable_paid(id) FROM expense_payable WHERE purchase_root_id = ${ROOT}) || '|' || payment_plan_item_covered(${ITEM(1)})
    || '|' || (SELECT effective_date FROM financial_operation WHERE id = (${RES('r1', 'reversal_operation_id')})::bigint)`, 'true|0|0|2026-11-27');
expect('B3 … the link row stays (append-only evidence)', `(SELECT count(*) FROM payment_plan_item_link WHERE financial_operation_id = (${RES('p1', 'financial_operation_id')})::bigint)::text`, '1');
expect('B4 the due list shows cuota 1 again (as it did before paying)', `(SELECT count(*) FROM fin_payables_due WHERE purchase_root_id = ${ROOT} AND seq = 1 AND amount = 100000)::text`, '1');
expect('B5 a replay by key returns the same reversal', ADM(revert(`(${RES('p1', 'financial_operation_id')})::bigint`, 'C0147-REV-1')), 'OK:%"replayed": true%');
expect('B6 a second reversal of the same payment is refused', ADM(revert(`(${RES('p1', 'financial_operation_id')})::bigint`, 'C0147-REV-2')), 'ERR:ALREADY_REVERSED%');

// ── C. pagarla de nuevo desde la cuenta correcta ────────────────────────────
expect('C1 cuota 1 paid again from Caja chica on 27/11', ADM(payItem(1, 100000, CAJA, 'CASH', 'C0147-PAY-2'), 'p2'), 'OK:%');
expect('C2 … covered once (not twice), paid 100.000, BNA as before, Caja −100.000',
  `payment_plan_item_covered(${ITEM(1)}) || '|' || (SELECT expense_payable_paid(id) FROM expense_payable WHERE purchase_root_id = ${ROOT})
    || '|' || (${BAL(BNA)} = (SELECT bna FROM bal))::text || '|' || (${BAL(CAJA)} - (SELECT caja FROM bal))`, '100000.00|100000.00|true|-100000.00');
expect('C3 never above the cuota: another 1 on cuota 1 is refused', ADM(payItem(1, 1, CAJA, 'CASH', 'C0147-PAY-3')), 'ERR:OVER_ITEM%');

// ── D. cambiar la fecha del pago de una cuota (0144 reverses through it) ───
expect('D1 the payment of cuota 1 moves to 26/11', ADM(`SELECT change_expense_payment_date(${P(CUR)}::uuid, ${P(`(${RES('p2', 'financial_operation_id')})::bigint`)}::bigint, '2026-11-26'::date, 'fecha real', 'C0147-DATE-1')::text`, 'd1'), 'OK:%');
expect('D2 … cuota 1 still covered once, paid 100.000, Caja still −100.000',
  `payment_plan_item_covered(${ITEM(1)}) || '|' || (SELECT expense_payable_paid(id) FROM expense_payable WHERE purchase_root_id = ${ROOT}) || '|' || (${BAL(CAJA)} - (SELECT caja FROM bal))`,
  '100000.00|100000.00|-100000.00');
expect('D3 … cuotas 2 and 3 untouched (open)', `payment_plan_item_covered(${ITEM(2)}) || '|' || payment_plan_item_covered(${ITEM(3)})`, '0|0');

// ── E. lo que sigue sin revertirse ──────────────────────────────────────────
expect('E1 a payment reconciled with the bank: still refused (BANK_MATCHED rule unchanged in the body)',
  `(SELECT (prosrc LIKE '%BANK_MATCHED%' AND prosrc NOT LIKE '%PAYMENT_IN_PLAN:%')::text FROM pg_proc WHERE proname = 'reverse_expense_payment')`, 'true');

add('ROLLBACK;');

// ── run (rolled back) on the container behind the guarded local URL ─────────
if (process.env.DUMP_SQL) { (await import('node:fs')).writeFileSync(process.env.DUMP_SQL, sql.join('\n')); }
const target = assertSafeDestructiveTarget(process.env.TEST_DATABASE_URL);
const containers = (dockerRun(['ps', '--filter', 'name=supabase_db', '--format', '{{.Names}}']).stdout || '').trim().split('\n').filter(Boolean);
const container = containers.find((c) => (dockerRun(['port', c, '5432/tcp']).stdout || '').includes(`:${target.port}`));
if (!container) { console.error(`  no running supabase_db container mapped to the guarded port ${target.port}. Run \`supabase start\`.`); process.exit(1); }
console.log(`  container: ${container}`);
const cp = dockerRun(['exec', '-i', container, 'sh', '-c', `cat > /tmp/${FILE}`], readFileSync(MIGRATION, 'utf8'));
if (cp.status !== 0) { console.error('  could not copy the migration into the container'); process.exit(1); }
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
