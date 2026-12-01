#!/usr/bin/env node
/**
 * 0144 â€” fecha de pago editable (change_expense_payment_date: reverse on the old date + pay again on the new one, one transaction) and
 * Todas las operaciones by expense date (#8) and by any feed ingredient of an invoice (#7). LOCAL TEST DATABASE ONLY; one transaction,
 * rolled back. 0144 is applied inside it when not yet in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/fecha_pago_0144.test.mjs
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

const FILES = ['0144_fecha_pago_y_operaciones.sql', '0145_operaciones_importe.sql'];   // 0145: the restored amount / tipo / informativo
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0144-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0144-0000-0000-00000000000b';
const C_MAIZ = 'cccccccc-0144-0000-0000-0000000000c1';
const C_SOJA = 'cccccccc-0144-0000-0000-0000000000c2';
const C_OTRA = 'cccccccc-0144-0000-0000-0000000000c4';
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;
const PU = (k) => `(${RES(k, 'purchase_id')})::uuid`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);
const readAdmin = (q) => `pg_temp.read_as('${ADMIN}', ${lit(q)})`;

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0144')) AS has_0144 \\gset
\\if :has_0144
\\else
\\i /tmp/${FILES[0]}
\\endif
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0145')) AS has_0145 \\gset
\\if :has_0145
\\else
\\i /tmp/${FILES[1]}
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'fecha-0144-admin@test.local', 'ADMIN'), ('${OPER}', 'fecha-0144-oper@test.local', 'OPERATOR');
INSERT INTO feed_ingredient (nombre) VALUES ('Ing 0144 Maiz'), ('Ing 0144 Soja');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id, feed_ingredient_id, is_feed_freight) VALUES
  ('${C_MAIZ}', 'MaÃ­z 0144', 'DIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'), (SELECT id FROM feed_ingredient WHERE nombre = 'Ing 0144 Maiz'), false),
  ('${C_SOJA}', 'Soja 0144', 'DIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'), (SELECT id FROM feed_ingredient WHERE nombre = 'Ing 0144 Soja'), false),
  ('${C_OTRA}', 'Otra 0144', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'), NULL, false);
CREATE FUNCTION pg_temp.try(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE msg TEXT;
BEGIN
  BEGIN EXECUTE p_sql; RETURN 'OK'; EXCEPTION WHEN others THEN GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT; RETURN 'ERR:' || msg; END;
END $f$;`);

const CAJA = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo LIMIT 1)`;
const TODAY = `(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`;
const OP_A = `(SELECT paid_operation_id FROM purchases WHERE idempotency_key = 'T0144-A')`;
const ROOT_A = `(SELECT purchase_chain_root(id) FROM purchases WHERE idempotency_key = 'T0144-A')`;
const CUR_A = `(SELECT id FROM purchases WHERE is_current AND purchase_chain_root(id) = ${ROOT_A})`;
const CHANGE = (op, date, key, reason = 'fecha mal cargada', who = ADM) =>
  who(`SELECT change_expense_payment_date(${P(CUR_A)}::uuid, ${P(op)}::bigint, ${date}, ${lit(reason)}, ${lit(key)})::text`);
const ROWS = (args) => readAdmin(`SELECT coalesce(string_agg((r ->> 'row_kind') || '|' || (r ->> 'date') || '|' || (r ->> 'expense_date') || '|' || (r ->> 'estado'), ',' ORDER BY r ->> 'date'), 'none')
  FROM jsonb_array_elements(fin_operation_list(${args}, p_limit => 100) -> 'rows') r WHERE r ->> 'purchase_root_id' = (${ROOT_A})::text`);

// â”€â”€ A. A cash expense paid when registered (20/11), dated wrong â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
add(`SELECT ${ADM(`SELECT register_casual_purchase('2026-11-20'::date, 187187, 187187, '${C_OTRA}'::uuid, 'Carbonato 0144', 'OPERATING', ${P(CAJA)}::uuid, 'CASH'::payment_method, 'T0144-A', 'Comercio 0144')::text`, 'A')};`);
expect('A0 paid at registration from the cash account', `(SELECT count(*) FROM purchases WHERE idempotency_key = 'T0144-A' AND paid_operation_id IS NOT NULL)`, '1');
expect('A1 OPERATOR cannot change it', CHANGE(OP_A, `'2026-11-10'::date`, 'K1', 'x', OPE), 'ERR:FORBIDDEN%');
expect('A2 a reason is required', CHANGE(OP_A, `'2026-11-10'::date`, 'K2', '  '), 'ERR:REASON_REQUIRED%');
expect('A3 not after today', CHANGE(OP_A, `${TODAY} + 1`, 'K3'), 'ERR:FUTURE_DATE%');
expect('A4 the same date is refused', CHANGE(OP_A, `'2026-11-20'::date`, 'K4'), 'ERR:SAME_DATE%');
expect('A5 a date is required', CHANGE(OP_A, 'NULL::date', 'K5'), 'ERR:INVALID_DATE%');
expect('A6 nothing was written by the refusals', `(SELECT count(*) FROM expense_payment_reversal WHERE purchase_root_id = ${ROOT_A})`, '0');

// â”€â”€ B. Change it to 10/11 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
expect('B1 changed: 20/11 â†’ 10/11', CHANGE(OP_A, `'2026-11-10'::date`, 'K-B'), 'OK:%"new_date": "2026-11-10"%"old_date": "2026-11-20"%');
expect('B2 replay with the same key', CHANGE(OP_A, `'2026-11-10'::date`, 'K-B'), 'OK:%"replayed": true%');
expect('B3 the same key for another date: IDEMPOTENCY_CONFLICT', CHANGE(OP_A, `'2026-11-11'::date`, 'K-B'), 'ERR:IDEMPOTENCY_CONFLICT%');
expect('B4 the old payment cannot be changed again', CHANGE(OP_A, `'2026-11-12'::date`, 'K-B4'), 'ERR:ALREADY_REVERSED%');
expect('B5 the cash moved: âˆ’187.187 on 10/11, nothing left on 20/11',
  `(SELECT string_agg(d || ':' || s, ',' ORDER BY d) FROM (SELECT p.effective_date AS d, sum(p.signed_amount) AS s FROM financial_posting p
     WHERE p.financial_operation_id IN (SELECT old_operation_id FROM expense_payment_date_change UNION SELECT reversal_operation_id FROM expense_payment_date_change
                                        UNION SELECT new_operation_id FROM expense_payment_date_change) GROUP BY 1) x)`,
  '2026-11-10:-187187.00,2026-11-20:0.00');
expect('B6 the expense is paid (nothing pending)', `(SELECT coalesce(sum(pending), 0) FROM fin_expense_payables WHERE purchase_root_id = ${ROOT_A})`, '0%');
expect('B7 the expense keeps its date and amount (P&L untouched)', `(SELECT economic_date || '|' || amount_total FROM purchases WHERE id = ${CUR_A})`, '2026-11-20|187187.00');
expect('B8 Todas las operaciones: ONE row, paid on 10/11, expense of 20/11 (no reversal, no old payment)',
  ROWS(`p_amount => 187187`), 'OP|2026-11-10|2026-11-20|COMPLETADA');
expect('B9 audited', `(SELECT action || '|' || (before_values ->> 'effective_date') || '|' || (after_values ->> 'effective_date') || '|' || reason
  FROM audit_events WHERE action = 'CHANGE_PAYMENT_DATE' AND entity_id = (${ROOT_A})::text)`, 'CHANGE_PAYMENT_DATE|2026-11-20|2026-11-10|fecha mal cargada');
expect('B10 the change is evidence (no UPDATE)', `(SELECT pg_temp.try('UPDATE expense_payment_date_change SET reason = ''x'''))`, 'ERR:FIN_EVIDENCE_IMMUTABLE%');

// â”€â”€ C. The new payment can be changed again â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const OP_NEW = `(SELECT new_operation_id FROM expense_payment_date_change WHERE idempotency_key = 'K-B')`;
expect('C1 the new payment is moved to 12/11', CHANGE(OP_NEW, `'2026-11-12'::date`, 'K-C'), 'OK:%"new_date": "2026-11-12"%"old_date": "2026-11-10"%');
expect('C2 still ONE row, paid on 12/11', ROWS(`p_amount => 187187`), 'OP|2026-11-12|2026-11-20|COMPLETADA');
expect('C3 [0145] every row carries its amount, type and informative flag (0144 had commented them out)',
  readAdmin(`SELECT string_agg((r ->> 'amount') || '|' || (r ? 'tipo') || '|' || (r ? 'informativo'), ',') FROM jsonb_array_elements(fin_operation_list(p_amount => 187187, p_limit => 100) -> 'rows') r WHERE r ->> 'purchase_root_id' = (${ROOT_A})::text`),
  '%187187%|true|true');
expect('C4 [0145] no row of the list lacks its amount', readAdmin(`SELECT count(*)::text FROM jsonb_array_elements(fin_operation_list(p_limit => 100) -> 'rows') r WHERE NOT (r ? 'amount' AND r ? 'tipo' AND r ? 'informativo')`), '0');

// â”€â”€ D. #8 the date filter is the expense date â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
expect('D1 Desde/Hasta on the expense date (20/11) finds it', ROWS(`p_from => '2026-11-20', p_to => '2026-11-20'`), 'OP|2026-11-12|2026-11-20|COMPLETADA');
expect('D2 the payment date (12/11) does not', ROWS(`p_from => '2026-11-12', p_to => '2026-11-12'`), 'none');

// â”€â”€ E. #7 an invoice with several feed ingredients matches by any of them â”€â”€
add(`SELECT ${ADM(`SELECT register_pending_expense('2026-11-21'::date, 1000, 1000, '${C_MAIZ}'::uuid, 'Compra 0144 insumos', 'OPERATING', 'G-0144-I', NULL, 'Proveedor 0144', '[]'::jsonb, '[]'::jsonb, NULL)::text`, 'I')};`);
const part = (cat, kg, amount) => `{"expense_category_id":"${cat}","quantity_kg":${kg},"amount":${amount}}`;
expect('E0 MaÃ­z + Soja', ADM(`SELECT set_feed_purchase_parts(${P(PU('I'))}::uuid, '[${part(C_MAIZ, 5, 600)},${part(C_SOJA, 5, 400)}]'::jsonb, NULL)::text`), 'OK:%');
const BY = (cat) => readAdmin(`SELECT count(*)::text FROM jsonb_array_elements(fin_operation_list(p_search => 'Compra 0144 insumos', p_category_id => '${cat}', p_limit => 100) -> 'rows') r`);
expect('E1 filtered by MaÃ­z (its category)', BY(C_MAIZ), '1');
expect('E2 filtered by Soja (its second ingredient) â€” backlog #7', BY(C_SOJA), '1');
expect('E3 filtered by another category: not there', BY(C_OTRA), '0');

add('ROLLBACK;');

// â”€â”€ run (rolled back) on the container behind the guarded local URL â”€â”€â”€â”€â”€â”€â”€â”€â”€
const target = assertSafeDestructiveTarget(process.env.TEST_DATABASE_URL);
const containers = (dockerRun(['ps', '--filter', 'name=supabase_db', '--format', '{{.Names}}']).stdout || '').trim().split('\n').filter(Boolean);
const container = containers.find((c) => (dockerRun(['port', c, '5432/tcp']).stdout || '').includes(`:${target.port}`));
if (!container) { console.error(`  no running supabase_db container mapped to the guarded port ${target.port}. Run \`supabase start\`.`); process.exit(1); }
console.log(`  container: ${container}`);
for (const f of FILES) {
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
