#!/usr/bin/env node
/**
 * 0158 — the P&L without the recoverable VAT of a Factura A, an expense that belongs to several months (purchase_accrual) and the
 * monthly income-tax provision (pnl_setting, 25 %) with the net result (owner 2026-12-14).
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0158 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/resultados_0158.test.mjs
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
const FILE = '0158_resultados_sin_iva_y_ganancias.sql';
const ADMIN = 'aaaaaaaa-0158-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0158-0000-0000-00000000000b';
const CAT = 'cccccccc-0158-0000-0000-0000000000c1';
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'res-0158-admin@test.local', 'ADMIN'), ('${OPER}', 'res-0158-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN'), ('2030-12-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES ('${CAT}', 'Categoría 0158', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));`);

const D = '2030-11-13';
const CASH = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo ORDER BY nombre LIMIT 1)`;
const casual = (key, concept, total, fiscal = null) => ADM(`SELECT register_casual_purchase('${D}'::date, ${total}, ${total}, '${CAT}'::uuid, ${lit(concept)}, 'OPERATING'::purchase_nature,
    ${P(CASH)}::uuid, 'CASH'::payment_method, ${lit(key)}, NULL, '[]'::jsonb, '[]'::jsonb, ${fiscal ? `${lit(JSON.stringify(fiscal))}::jsonb` : 'NULL'}, NULL, NULL, NULL, NULL)::text`, key);
const PID = (key) => `(SELECT id FROM purchases WHERE idempotency_key = '${key}' AND is_current)`;
const LINES = (key) => ADM(`SELECT string_agg(business_date || '=' || signed_amount, ',' ORDER BY business_date) FROM pnl_line_item WHERE source_entity_type = 'purchases' AND source_entity_id = ${P(`${PID(key)}::text`)}`);
const FISCAL = { document_type: 'INVOICE_A', document_date: D, fiscal_period: '2030-11-01', net_amount: 1000, total_amount: 1260, external_number: '0001-00000158',
  issuer_tax_id: '30712345678', issuer_name: 'Proveedor 0158', components: [
    { tax_kind: 'IVA', direction: 'CREDITO', base_amount: 1000, rate_applied: 21, tax_amount: 210 },
    { tax_kind: 'PERCEPTION', direction: 'CREDITO', base_amount: 1000, rate_applied: 3, tax_amount: 30 },
    { tax_kind: 'IIBB', direction: 'CREDITO', base_amount: 1000, rate_applied: 2, tax_amount: 20 }] };

// ── A. without the recoverable VAT of its Factura A ─────────────────────────
expect('A-1 an expense of 1.260 with a Factura A (IVA 210, percepción IVA 30, IIBB 20)', casual('R-A', 'Gasto 0158 con factura A', 1260, FISCAL), 'OK:%');
expect('A-2 … counts 1.020 in the P&L: the IVA and the percepción de IVA are crédito fiscal, the IIBB stays a cost', LINES('R-A'), 'OK:2030-11-13=-1020.00');
expect('A-3 an expense without invoice counts in full (500)', `(${casual('R-B', 'Gasto 0158 sin factura', 500)} || ${LINES('R-B')})`, 'OK:%OK:2030-11-13=-500.00');

// ── B. an expense that belongs to several months ─────────────────────────────
expect('B-1 an expense of 1.000', casual('R-C', 'Canon 0158', 1000), 'OK:%');
expect('B-2 an OPERATOR cannot spread it', as('authenticated', OPER, `SELECT set_purchase_accrual(${P(PID('R-C'))}::uuid, 3, 'x')::text`), 'ERR:FORBIDDEN%');
expect('B-3 0 months / 61 months are refused', `(${ADM(`SELECT set_purchase_accrual(${P(PID('R-C'))}::uuid, 0)::text`)} || ' ' || ${ADM(`SELECT set_purchase_accrual(${P(PID('R-C'))}::uuid, 61)::text`)})`,
  'ERR:INVALID_MONTHS% ERR:INVALID_MONTHS%');
expect('B-4 the ADMIN spreads it over 3 months', ADM(`SELECT set_purchase_accrual(${P(PID('R-C'))}::uuid, 3, 'canon anual')::text`), 'OK:%"months": 3%');
expect('B-5 … 1/3 in its month and the first day of the next two; the last part takes the cents', LINES('R-C'), 'OK:2030-11-13=-333.33,2030-12-01=-333.33,2031-01-01=-333.34');
expect('B-6 … the description says which month', ADM(`SELECT string_agg(description, ',' ORDER BY business_date) FROM pnl_line_item WHERE source_entity_id = ${P(`${PID('R-C')}::text`)}`),
  'OK:Canon 0158 (mes 1 de 3),Canon 0158 (mes 2 de 3),Canon 0158 (mes 3 de 3)');
expect('B-7 a Factura A spread over 2 months: the net without VAT is what is spread (510 + 510)', `(${ADM(`SELECT set_purchase_accrual(${P(PID('R-A'))}::uuid, 2)::text`)} || ${LINES('R-A')})`,
  'OK:%OK:2030-11-13=-510.00,2030-12-01=-510.00');
expect('B-8 1 month puts it back in its month', `(${ADM(`SELECT set_purchase_accrual(${P(PID('R-C'))}::uuid, 1)::text`)} || ${LINES('R-C')})`, 'OK:%OK:2030-11-13=-1000.00');
add(`INSERT INTO purchase_annulment (purchase_root_id, purchase_id, amount_total, annulled_date, reason, idempotency_key)
  SELECT purchase_chain_root(id), id, amount_total, '${D}', 'prueba 0158', 'AN-R-B' FROM purchases WHERE idempotency_key = 'R-B' AND is_current;`);
expect('B-9 an annulled expense cannot be spread', ADM(`SELECT set_purchase_accrual(${P(PID('R-B'))}::uuid, 2)::text`), 'ERR:PURCHASE_ANNULLED%');
expect('B-10 … and leaves the P&L', LINES('R-B'), 'OK:null');
expect('B-11 the ADMIN reads the whole drill-down of a month (feria labels included)', ADM(`SELECT (count(*) > 0 AND count(description) = count(*))::text FROM pnl_line_item WHERE period = '2030-11-01'`), 'OK:true');

// ── C. Ganancias and the net result ──────────────────────────────────────────
expect('C-1 a month with a loss: no income tax, the net result is the loss',
  ADM(`SELECT (resultado_antes_de_ganancias < 0 AND impuesto_ganancias = 0 AND resultado_neto = resultado_antes_de_ganancias)::text FROM pnl_summary WHERE period = '2030-11-01'`), 'OK:true');
expect('C-2 every month: Ganancias = 25 % of a positive result, 0 otherwise; neto = antes − Ganancias; margen bruto = ventas + directos',
  ADM(`SELECT count(*) FILTER (WHERE impuesto_ganancias <> -round(greatest(resultado_antes_de_ganancias, 0) * 0.25, 2)
         OR resultado_neto <> resultado_antes_de_ganancias + impuesto_ganancias OR margen_bruto <> ventas_netas_devengadas + costos_directos
         OR gastos_estructura <> costos_indirectos + diferencia_caja + gastos_sin_clasificar OR resultado_antes_de_ganancias <> resultado_antes_de_reinversion)::text FROM pnl_summary`), 'OK:0');
expect('C-3 an OPERATOR cannot change the rate', as('authenticated', OPER, `SELECT set_income_tax_rate(0.3)::text`), 'ERR:FORBIDDEN%');
expect('C-4 a rate above 60 % is refused', ADM(`SELECT set_income_tax_rate(0.7)::text`), 'ERR:INVALID_RATE%');
expect('C-5 the ADMIN sets 30 %: the provision follows', `(${ADM(`SELECT set_income_tax_rate(0.3)::text`)} || ' ' || ${ADM(`SELECT count(*) FILTER (WHERE impuesto_ganancias <> -round(greatest(resultado_antes_de_ganancias, 0) * 0.30, 2))::text FROM pnl_summary`)})`,
  'OK:% OK:0');
expect('C-6 an OPERATOR reads no P&L setting and no accrual', as('authenticated', OPER, `SELECT (SELECT count(*) FROM pnl_setting) || '|' || (SELECT count(*) FROM purchase_accrual)`), 'OK:0|0');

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
