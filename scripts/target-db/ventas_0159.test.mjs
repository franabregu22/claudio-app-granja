#!/usr/bin/env node
/**
 * 0159 — ventas netas by what was collected (owner 2026-12-14): the IVA (21/121) of what came in through Mercado Pago and through a
 * bank account / transfer leaves the sales, in the month of the collection; cash keeps its full amount; a Factura A sale is grossed
 * up with its IVA; the Factura B IVA is no longer deducted. The breakdown views (pnl_line_detail / pnl_breakdown) and the IVA control
 * (pnl_sales_vat).
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0159 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/ventas_0159.test.mjs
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
const FILE = '0159_ventas_netas_por_cobros_y_apertura.sql';
const ADMIN = 'aaaaaaaa-0159-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0159-0000-0000-00000000000b';
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0159')) AS has_0159 \\gset
\\if :has_0159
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'ven-0159-admin@test.local', 'ADMIN'), ('${OPER}', 'ven-0159-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN'), ('2030-12-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

// ── fixtures (2030-11; direct rows where the app has no RPC for them) ───────
const CLI = `(SELECT id FROM clients WHERE activo ORDER BY nombre LIMIT 1)`;
const BANK = `(SELECT id FROM financial_account WHERE account_type = 'BANK_ACCOUNT' AND activo ORDER BY nombre LIMIT 1)`;
const CASH = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo ORDER BY nombre LIMIT 1)`;
// three MP source records without an 'inflow' movement: each gets one, on 2030-11-12 (two) and 2030-11-14 (an aporte de socio)
add(`CREATE TEMP TABLE src AS SELECT id, row_number() OVER (ORDER BY id) AS n FROM (SELECT s.id FROM mp_source_record s
       WHERE NOT EXISTS (SELECT 1 FROM mp_financial_movement m WHERE m.mp_source_record_id = s.id AND m.movement_kind = 'inflow') ORDER BY s.id LIMIT 4) x;
INSERT INTO mp_financial_movement (mp_source_record_id, movement_kind, gross_amount, net_amount, occurred_date)
  SELECT id, 'inflow', a, a, d::date FROM src JOIN (VALUES (1, 1210, '2030-11-12'), (2, 2420, '2030-11-12'), (3, 12100, '2030-11-14'), (4, 1210, '2026-10-15')) v(n, a, d) USING (n);
INSERT INTO management_event (id, event_type, effective_date, amount, idempotency_key, reason)
  VALUES ('eeeeeeee-0159-0000-0000-0000000000e1', 'RESERVA_INTERNA', '2030-11-14', 12100, 'ven-0159-aporte', 'aporte de prueba 0159');
INSERT INTO mp_inbound_contribution (payment_id, mp_financial_movement_id, management_event_id, amount, reason)
  SELECT 'ven-0159-aporte', m.id, 'eeeeeeee-0159-0000-0000-0000000000e1', 12100, 'aporte de prueba 0159'
    FROM mp_financial_movement m JOIN src ON src.id = m.mp_source_record_id AND src.n = 3 WHERE m.movement_kind = 'inflow';
INSERT INTO fiscal_document (id, document_type, direction, document_date, fiscal_period, cliente_id, external_number, net_amount, total_amount, cancels_document_id) VALUES
  ('dddddddd-0159-0000-0000-0000000000a1', 'INVOICE_A', 'DEBITO', '2030-11-10', '2030-11-01', ${CLI}, '9159-00000001', 1000, 1210, NULL),
  ('dddddddd-0159-0000-0000-0000000000b1', 'INVOICE_B', 'DEBITO', '2030-11-11', '2030-11-01', ${CLI}, '9159-00000002', 5000, 6050, NULL),
  ('dddddddd-0159-0000-0000-0000000000c1', 'CREDIT_NOTE', 'DEBITO', '2030-11-20', '2030-11-01', ${CLI}, '9159-00000003', 400, 484, 'dddddddd-0159-0000-0000-0000000000a1');
INSERT INTO fiscal_document_component (fiscal_document_id, tax_kind, direction, base_amount, rate_applied, tax_amount) VALUES
  ('dddddddd-0159-0000-0000-0000000000a1', 'IVA', 'DEBITO', 1000, 21, 210),
  ('dddddddd-0159-0000-0000-0000000000b1', 'IVA', 'DEBITO', 5000, 21, 1050),
  ('dddddddd-0159-0000-0000-0000000000c1', 'IVA', 'DEBITO', 400, 21, 84);`);
const col = (key, amount, method, acc, date = '2030-11-15') => ADM(`SELECT register_collection(${P(`${CLI}::text`)}::uuid, ${amount}, '${method}'::payment_method, ${lit(key)}, '${date}'::date, ${P(`${acc}::text`)}::uuid, NULL, 'prueba 0159')::text`, key);
const COL = (key) => `(SELECT id::text FROM collections WHERE receipt_id = '${key}')`;
const NOV = (where) => ADM(`SELECT coalesce(string_agg(business_date || '=' || signed_amount, ',' ORDER BY business_date, signed_amount), 'none') FROM pnl_line_item WHERE period = '2030-11-01' AND ${where}`);

// ── A. Factura A grossed up, Factura B not deducted ─────────────────────────
expect('A-1 an issued Factura A adds its IVA to the sales (+210, invoice date)', NOV(`source_entity_id = 'dddddddd-0159-0000-0000-0000000000a1'`), 'OK:2030-11-10=210.00');
expect('A-2 its credit note takes its IVA away (−84)', NOV(`source_entity_id = 'dddddddd-0159-0000-0000-0000000000c1'`), 'OK:2030-11-20=-84.00');
expect('A-3 a Factura B no longer deducts its IVA', NOV(`source_entity_id = 'dddddddd-0159-0000-0000-0000000000b1'`), 'OK:none');

// ── B. Mercado Pago: 21/121 of what came in, one line a day ─────────────────
expect('B-1 two MP collections of 1.210 + 2.420 on the 12th: one line −630', NOV(`source_entity_type = 'mp_cobro'`), 'OK:2030-11-12=-630.00');
expect('B-2 … described with its count', ADM(`SELECT description FROM pnl_line_item WHERE source_entity_type = 'mp_cobro' AND business_date = '2030-11-12'`), 'OK:IVA de cobros Mercado Pago (2 cobros)');
expect('B-3 an MP movement recorded as aporte de socio is not a collection (mp_cobro) and deducts nothing',
  ADM(`SELECT count(*)::text FROM mp_cobro WHERE business_date = '2030-11-14'`), 'OK:0');
expect('B-4 before feed_cost_start() (Oct 2026) MP collections deduct nothing', ADM(`SELECT count(*)::text FROM pnl_line_item WHERE source_entity_type = 'mp_cobro' AND business_date < feed_cost_start()`), 'OK:0');

// ── C. banks: 21/121; cash: nothing; an annulled collection: nothing ────────
expect('C-1 a bank-account collection of 2.420', col('ven-0159-bank', 2420, 'TRANSFER', BANK), 'OK:%');
expect('C-2 … deducts 420 on its date', ADM(`SELECT business_date || '=' || signed_amount || '|' || description FROM pnl_line_item WHERE source_entity_type = 'collections' AND source_entity_id = ${P(COL('ven-0159-bank'))}`),
  'OK:2030-11-15=-420.00|IVA de cobro por banco — %');
expect('C-3 a cash collection of 1.000', col('ven-0159-cash', 1000, 'CASH', CASH), 'OK:%');
expect('C-4 … deducts nothing', ADM(`SELECT count(*)::text FROM pnl_line_item WHERE source_entity_type = 'collections' AND source_entity_id = ${P(COL('ven-0159-cash'))}`), 'OK:0');
expect('C-5 another bank collection of 1.210, then annulled', `(${col('ven-0159-rev', 1210, 'TRANSFER', BANK)} || ${ADM(`SELECT reverse_collection(${P(COL('ven-0159-rev'))}::uuid, 'prueba 0159', 'ven-0159-rev-x')::text`)})`, 'OK:%OK:%');
expect('C-6 … deducts nothing', ADM(`SELECT count(*)::text FROM pnl_line_item WHERE source_entity_type = 'collections' AND source_entity_id = ${P(COL('ven-0159-rev'))}`), 'OK:0');

// ── D. the breakdown ────────────────────────────────────────────────────────
expect('D-1 pnl_breakdown adds up to pnl_line_item, every month and bucket',
  ADM(`SELECT count(*)::text FROM (SELECT period, bucket, sum(signed_amount) s FROM pnl_line_item GROUP BY 1, 2) l
         FULL JOIN (SELECT period, bucket, sum(total) s FROM pnl_breakdown GROUP BY 1, 2) b USING (period, bucket) WHERE l.s IS DISTINCT FROM b.s`), 'OK:0');
expect('D-2 … and its sales to pnl_summary.ventas_netas_devengadas',
  ADM(`SELECT ((SELECT sum(total) FROM pnl_breakdown WHERE period = '2030-11-01' AND bucket = 'VENTAS_NETAS') = ventas_netas_devengadas)::text FROM pnl_summary WHERE period = '2030-11-01'`), 'OK:true');
expect('D-3 the sales IVA rows of 2030-11 by group / detail',
  ADM(`SELECT string_agg(detalle || '=' || total, ',' ORDER BY detalle) FROM pnl_breakdown WHERE period = '2030-11-01' AND grupo = 'IVA de ventas'`),
  'OK:Cobros Mercado Pago=-630.00,Cobros por banco o cheque=-420.00,Facturas A (IVA cobrado al cliente)=210.00,Notas de crédito=-84.00');
expect('D-4 each row carries its group total (total_grupo)', ADM(`SELECT count(*)::text FROM pnl_breakdown b
         WHERE total_grupo IS DISTINCT FROM (SELECT sum(total) FROM pnl_breakdown x WHERE x.period = b.period AND x.bucket = b.bucket AND x.grupo = b.grupo)`), 'OK:0');
expect('D-5 an expense category row: grupo = its category group, detalle = its category',
  ADM(`SELECT count(*)::text FROM pnl_line_detail d JOIN expense_category ec ON ec.id = d.expense_category_id LEFT JOIN expense_category_group g ON g.id = ec.group_id
         WHERE d.detalle <> ec.nombre OR d.grupo <> coalesce(g.nombre, 'Sin grupo')`), 'OK:0');

// ── E. the IVA control ──────────────────────────────────────────────────────
expect('E-1 pnl_sales_vat 2030-11: MP 3.630, banco 2.420, IVA cobros 1.050, IVA facturado 1.176 (210 + 1.050 − 84), sin facturar −126',
  ADM(`SELECT cobrado_mp || '|' || cobrado_banco || '|' || iva_cobros || '|' || iva_facturado || '|' || iva_sin_facturar FROM pnl_sales_vat WHERE period = '2030-11-01'`),
  'OK:3630.00|2420.00|1050.00|1176.00|-126.00');

// ── F. ADMIN only ───────────────────────────────────────────────────────────
expect('F-1 an OPERATOR reads no breakdown, no IVA control, no MP collection',
  as('authenticated', OPER, `SELECT (SELECT count(*) FROM pnl_breakdown) || '|' || (SELECT count(*) FROM pnl_sales_vat) || '|' || (SELECT count(*) FROM mp_cobro)`), 'OK:0|0|0');
expect('F-2 anon cannot select the new views', as('anon', null, `SELECT count(*)::text FROM pnl_line_detail`), 'ERR:permission denied%');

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
