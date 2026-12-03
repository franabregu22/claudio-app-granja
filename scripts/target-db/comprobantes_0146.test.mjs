#!/usr/bin/env node
/**
 * 0146 — comprobantes: duplicates by the number as ARCA identifies it (0001-… = 00001-…), the credit note of an issued invoice, the
 * annulment of a sales invoice registered by mistake, and the credit note in «facturar» / Resultados. LOCAL TEST DATABASE ONLY; one
 * transaction, rolled back. 0146 is applied inside it when not yet in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/comprobantes_0146.test.mjs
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

const FILES = ['0146_comprobantes_duplicados_anular_nc.sql'];
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0146-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0146-0000-0000-00000000000b';
const CF = 'cccccccc-0146-0000-0000-0000000000c1';
const SUP = 'eeeeeeee-0146-0000-0000-0000000000e1';
const SUP2 = 'eeeeeeee-0146-0000-0000-0000000000e2';
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;
const ID = (k) => `(${RES(k, 'fiscal_document_id')})::uuid`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);
const readAdmin = (q) => `pg_temp.read_as('${ADMIN}', ${lit(q)})`;
const IVA = (net, iva) => `'[{"tax_kind":"IVA","direction":"DEBITO","base_amount":${net},"rate_applied":21,"tax_amount":${iva}}]'::jsonb`;
const IVAC = (net, iva) => `'[{"tax_kind":"IVA","direction":"CREDITO","base_amount":${net},"rate_applied":21,"tax_amount":${iva}}]'::jsonb`;
const venta = (tipo, fecha, numero, net, iva) => `SELECT register_fiscal_document('${tipo}', 'DEBITO', '${fecha}', date_trunc('month', '${fecha}'::date)::date, ${net}, ${net + iva}, ${IVA(net, iva)}, NULL, '${CF}', '${numero}')::text`;
const compra = (sup, numero) => `SELECT register_fiscal_document('INVOICE_A', 'CREDITO', '2030-12-03', '2030-12-01', 1000, 1210, ${IVAC(1000, 210)}, '${sup}', NULL, '${numero}')::text`;
const nc = (doc, fecha, numero, total) => `SELECT register_sale_credit_note(${doc}, '${fecha}', NULL, '${numero}', ${total})::text`;

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0146')) AS has_0146 \\gset
\\if :has_0146
\\else
\\i /tmp/${FILES[0]}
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cmp-0146-admin@test.local', 'ADMIN'), ('${OPER}', 'cmp-0146-oper@test.local', 'OPERATOR');
INSERT INTO clients (id, nombre) VALUES ('${CF}', 'Consumidor final 0146');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-12-01', 'OPEN') ON CONFLICT DO NOTHING;
GRANT SELECT ON res TO authenticated;
INSERT INTO suppliers (id, nombre) VALUES ('${SUP}', 'Proveedor 0146'), ('${SUP2}', 'Otro proveedor 0146');
CREATE FUNCTION pg_temp.try_sql(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE msg TEXT;
BEGIN
  BEGIN EXECUTE p_sql; RETURN 'OK'; EXCEPTION WHEN others THEN GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT; RETURN 'ERR:' || msg; END;
END $f$;
-- the Factura A of an order (as 0136 creates it), then the annulment attempt as ADMIN
CREATE FUNCTION pg_temp.try_order_doc() RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE v UUID; p UUID; c UUID;
BEGIN
  SELECT pe.id, pe.cliente_id INTO p, c FROM pedidos pe WHERE NOT EXISTS (SELECT 1 FROM fiscal_document f WHERE f.pedido_id = pe.id) LIMIT 1;
  IF p IS NULL THEN RETURN 'SKIP: no order without invoice in this database'; END IF;
  INSERT INTO fiscal_document (document_type, direction, document_date, fiscal_period, cliente_id, net_amount, total_amount, pedido_id)
  VALUES ('INVOICE_A', 'DEBITO', '2030-12-20', '2030-12-01', c, 100, 121, p) RETURNING id INTO v;
  RETURN pg_temp.run_as('authenticated', '${ADMIN}', 'SELECT annul_sale_fiscal_document(' || quote_literal(v) || '::uuid, ''x'')::text', NULL);
END $f$;`);

// ── A. El número como lo identifica ARCA ────────────────────────────────────
expect('A0 fiscal_number_key: 00001-00000068 = 0001-00000068 = 1-68', `fiscal_number_key('00001-00000068') || '|' || fiscal_number_key(' 0001 - 00000068 ') || '|' || fiscal_number_key('b-12') || '|' || coalesce(fiscal_number_key(' '), 'null')`, '1-68|1-68|B-12|null');
expect('A1 a Factura B is registered', ADM(venta('INVOICE_B', '2030-12-05', '0001-00000146', 10000, 2100), 'B1'), 'OK:%');
expect('A2 the same Factura B written 00001-… is rejected, naming the one already registered', ADM(venta('INVOICE_B', '2030-12-07', '00001-00000146', 10000, 2100)),
  'ERR:DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: Factura B 0001-00000146 del 05/12/2030');
expect('A3 the same number of another type (a Factura A has its own numbering) is accepted', ADM(venta('INVOICE_A', '2030-12-07', '00001-00000146', 10000, 2100), 'A1'), 'OK:%');
expect('A4 a purchase invoice of a supplier', ADM(compra(SUP, '0003-00000010'), 'P1'), 'OK:%');
expect('A5 the same invoice of that supplier written 3-10 is rejected', ADM(compra(SUP, '3-10')), 'ERR:DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: Factura A 0003-00000010 del 03/12/2030');
expect('A6 the same number from another supplier is accepted', ADM(compra(SUP2, '00003-00000010')), 'OK:%');
expect('A7 another Factura B', ADM(venta('INVOICE_B', '2030-12-06', '0001-00000147', 100, 21), 'B3'), 'OK:%');
expect('A8 changing its number to one already registered is rejected too',
  `pg_temp.try_sql('UPDATE fiscal_document SET external_number = ''1-146'' WHERE id = ' || quote_literal(${RES('B3', 'fiscal_document_id')}))`,
  'ERR:DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: Factura B 0001-00000146 del 05/12/2030');

// ── B. Nota de crédito ──────────────────────────────────────────────────────
expect('B1 OPERATOR cannot', OPE(nc(P(ID('B1')), '2030-12-10', '0001-00000001', 100)), 'ERR:FORBIDDEN%');
expect('B2 more than the invoice', ADM(nc(P(ID('B1')), '2030-12-10', '0001-00000001', 12100.01)), 'ERR:CREDIT_NOTE_EXCEEDS_INVOICE%');
expect('B3 dated before its invoice', ADM(nc(P(ID('B1')), '2030-12-04', '0001-00000001', 100)), 'ERR:CREDIT_NOTE_BEFORE_INVOICE%');
expect('B4 without number', ADM(nc(P(ID('B1')), '2030-12-10', ' ', 100)), 'ERR:CREDIT_NOTE_NUMBER_REQUIRED%');
expect('B5 half of the Factura B', ADM(nc(P(ID('B1')), '2030-12-10', '0001-00000001', 6050), 'N1'), 'OK:%');
expect('B6 the credit note: type, period, client, amounts, IVA in proportion, the invoice it cancels',
  readAdmin(`SELECT d.document_type || '|' || d.direction || '|' || d.fiscal_period || '|' || d.net_amount || '|' || d.total_amount || '|' || (d.cliente_id = '${CF}') || '|' || c.tax_amount || '|' || c.base_amount
     FROM fiscal_document d JOIN fiscal_document_component c ON c.fiscal_document_id = d.id WHERE d.id = (SELECT (v ->> 'fiscal_document_id')::uuid FROM res WHERE k = 'N1') AND d.cancels_document_id = (SELECT (v ->> 'fiscal_document_id')::uuid FROM res WHERE k = 'B1')`),
  'CREDIT_NOTE|DEBITO|2030-12-01|5000.00|6050.00|true|1050.00|5000.00');
expect('B7 the same credit note number again is rejected', ADM(nc(P(ID('B1')), '2030-12-11', '00001-00000001', 100)), 'ERR:DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: Nota de crédito 0001-00000001 del 10/12/2030');
expect('B8 the rest of the invoice', ADM(nc(P(ID('B1')), '2030-12-11', '0001-00000002', 6050), 'N2'), 'OK:%');
expect('B9 nothing left', ADM(nc(P(ID('B1')), '2030-12-12', '0001-00000003', 1)), 'ERR:CREDIT_NOTE_EXCEEDS_INVOICE%');
expect('B10 a credit note does not cancel a credit note', ADM(nc(P(ID('N1')), '2030-12-12', '0001-00000004', 1)), 'ERR:NOT_A_SALES_INVOICE%');
expect('B11 nor a purchase invoice', ADM(nc(P(ID('P1')), '2030-12-12', '0001-00000004', 1)), 'ERR:NOT_A_SALES_INVOICE%');
expect('B12 facturar por día: the credit note subtracts on its date', readAdmin(`SELECT facturado_b || '|' || facturas_b FROM report_mp_facturar_dia WHERE business_date = '2030-12-10'`), '-6050.00|0');
expect('B13 facturar por mes: invoiced net of credit notes', readAdmin(`SELECT facturado_b || '|' || facturas_b FROM report_mp_facturar_mes WHERE period = '2030-12-01'`), '121.00|2');   // the Factura B of A7 (121) is left
expect('B14 Resultados: the credit note gives back the IVA to the net sales', readAdmin(`SELECT bucket || '|' || business_date || '|' || signed_amount FROM pnl_line_item WHERE source_entity_type = 'fiscal_document' AND source_entity_id = (SELECT v ->> 'fiscal_document_id' FROM res WHERE k = 'N1')`),
  'VENTAS_NETAS|2030-12-10|1050.00');
expect('B15 Resultados: Factura B and its credit notes net to zero IVA', readAdmin(`SELECT sum(signed_amount)::text FROM pnl_line_item WHERE source_entity_type = 'fiscal_document' AND source_entity_id IN (SELECT v ->> 'fiscal_document_id' FROM res WHERE k IN ('B1', 'N1', 'N2'))`), '0.00');
expect('B16 IVA position: débito of December net of the credit notes of the Factura B', readAdmin(`SELECT debit_amount::text FROM report_fiscal_period WHERE period = '2030-12-01' AND tax_kind = 'IVA'`), '2121.00');   // B1 2100 − 1050 − 1050, A1 2100, A7 21
expect('B17 a credit note of the Factura A subtracts from that client\'s Facturas A', ADM(nc(P(ID('A1')), '2030-12-12', '0001-00000005', 12100), 'N3'), 'OK:%');
expect('B18 IVA position after the credit note of the Factura A', readAdmin(`SELECT debit_amount::text FROM report_fiscal_period WHERE period = '2030-12-01' AND tax_kind = 'IVA'`), '21.00');

// ── C. Anular un registro de venta cargado por error ─────────────────────────
expect('C1 OPERATOR cannot', OPE(`SELECT annul_sale_fiscal_document(${P(ID('B1'))}, 'x')::text`), 'ERR:FORBIDDEN%');
expect('C2 the reason is required', ADM(`SELECT annul_sale_fiscal_document(${P(ID('B1'))}, ' ')::text`), 'ERR:REASON_REQUIRED%');
expect('C3 not an invoice with credit notes', ADM(`SELECT annul_sale_fiscal_document(${P(ID('B1'))}, 'x')::text`), 'ERR:FISCAL_DOCUMENT_HAS_CREDIT_NOTE%');
expect('C4 not a purchase invoice', ADM(`SELECT annul_sale_fiscal_document(${P(ID('P1'))}, 'x')::text`), 'ERR:NOT_A_SALES_DOCUMENT%');
expect('C5 a Factura B registered twice', ADM(venta('INVOICE_B', '2030-12-15', '0001-00000999', 1000, 210), 'B2'), 'OK:%');
expect('C6 annulled: the row and its components are gone', ADM(`SELECT annul_sale_fiscal_document(${P(ID('B2'))}, 'Registrada dos veces')::text`, 'X1'), 'OK:%');
expect('C7 nothing left of it', readAdmin(`SELECT (SELECT count(*) FROM fiscal_document WHERE id = (SELECT (v ->> 'fiscal_document_id')::uuid FROM res WHERE k = 'B2')) + (SELECT count(*) FROM fiscal_document_component WHERE fiscal_document_id = (SELECT (v ->> 'fiscal_document_id')::uuid FROM res WHERE k = 'B2'))`), '0');
expect('C8 the snapshot in the audit', `(SELECT action || '|' || reason || '|' || (before_values -> 'fiscal_document' ->> 'external_number') || '|' || jsonb_array_length(before_values -> 'components') FROM audit_events WHERE entity_type = 'fiscal_document' AND action = 'ANNUL_SALE_FISCAL_DOCUMENT' AND entity_id = ${RES('B2', 'fiscal_document_id')})`,
  'ANNUL_SALE_FISCAL_DOCUMENT|Registrada dos veces|0001-00000999|1');
expect('C9 the number can be registered again', ADM(venta('INVOICE_B', '2030-12-15', '00001-00000999', 1000, 210)), 'OK:%');
expect('C10 not the Factura A of an order', `(SELECT pg_temp.try_order_doc())`, 'ERR:FISCAL_DOCUMENT_OF_ORDER%');
expect('C11 unknown document', ADM(`SELECT annul_sale_fiscal_document('dddddddd-0146-0000-0000-0000000000ff'::uuid, 'x')::text`), 'ERR:FISCAL_DOCUMENT_NOT_FOUND%');

add('ROLLBACK;');

// ── run (rolled back) on the container behind the guarded local URL ─────────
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
