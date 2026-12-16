#!/usr/bin/env node
/**
 * 0164 — estado de resultados: ventas por entrega y factura, cartones por maples despachados (owner 2026-12-15).
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0164 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/resultados_0164.test.mjs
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

const FILE = '0164_resultados_ventas_cartones.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0164-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0164-0000-0000-00000000000b';

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0164')) AS has_0164 \\gset
\\if :has_0164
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cls-0164-admin@test.local', 'ADMIN'), ('${OPER}', 'cls-0164-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

const C = 'cccccccc-0164-0000-0000-0000000000c1', P = 'cccccccc-0164-0000-0000-0000000000a1', Q = 'cccccccc-0164-0000-0000-0000000000a2';
const K = 'cccccccc-0164-0000-0000-0000000000e1', G = 'cccccccc-0164-0000-0000-0000000000e2', S = 'cccccccc-0164-0000-0000-0000000000f1';
const PK = 'cccccccc-0164-0000-0000-0000000000b1', PG = 'cccccccc-0164-0000-0000-0000000000b2', PK2 = 'cccccccc-0164-0000-0000-0000000000b3', FR = 'cccccccc-0164-0000-0000-0000000000b4';
const FK2 = 'cccccccc-0164-0000-0000-0000000000e3';
const FB = 'cccccccc-0164-0000-0000-0000000000d1', NC = 'cccccccc-0164-0000-0000-0000000000d2', CL = 'cccccccc-0164-0000-0000-000000000011';
const PER = "'2030-11-01'";
const SUM = (col) => ADM(`SELECT ${col} FROM pnl_summary WHERE period = ${PER}`);
add(`INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
INSERT INTO clients (id, nombre) VALUES ('${C}', 'Cliente 0164');
INSERT INTO products (id, nombre, product_type, unit_type) VALUES ('${P}', 'Maple 0164', 'VENDIBLE', 'CARTON'), ('${Q}', 'Docena 0164', 'VENDIBLE', 'UNIT');
UPDATE products SET carton_category_id = (SELECT id FROM expense_category WHERE nombre = 'Maple 126 violeta'), maples_por_unidad = 1 WHERE id = '${P}';
UPDATE products SET carton_category_id = (SELECT id FROM expense_category WHERE nombre = 'Estuche docena gris'), maples_por_unidad = 1 WHERE id = '${Q}';
WITH p AS (INSERT INTO pedidos (cliente_id, created_by) VALUES ('${C}', '${ADMIN}') RETURNING id)
INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre)
SELECT id, '${P}'::uuid, 10, 1000, 'Maple 0164' FROM p UNION ALL SELECT id, '${Q}'::uuid, 2, 500, 'Docena 0164' FROM p;
INSERT INTO suppliers (id, nombre) VALUES ('${S}', 'Prov 0164');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id, is_carton) SELECT '${K}'::uuid, 'Cartones 0164', 'DIRECT'::expense_cost_class, (SELECT id FROM expense_category_group ORDER BY id LIMIT 1), true UNION ALL SELECT '${G}', 'Sueldo 0164', 'DIRECT', (SELECT id FROM expense_category_group ORDER BY id LIMIT 1), false;
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id, is_carton_freight) SELECT '${FK2}'::uuid, 'Flete cartones 0164', 'DIRECT'::expense_cost_class, (SELECT id FROM expense_category_group ORDER BY id LIMIT 1), true;
INSERT INTO purchases (id, supplier_id, economic_date, amount_net, amount_total, expense_category_id, subcategory, nature, is_current, version_seq, idempotency_key)
VALUES ('${PK}', '${S}', '2030-11-05', 5000, 5000, '${K}', 'Cartones', 'OPERATING', true, 0, 'T0164-K'),
       ('${PG}', '${S}', '2030-11-06', 3000, 3000, '${G}', 'Sueldo', 'OPERATING', true, 0, 'T0164-G'),
       ('${PK2}', '${S}', '2030-11-09', 100, 100, '${K}', 'Cartones', 'OPERATING', true, 0, 'T0164-K2'),
       ('${FR}', '${S}', '2030-11-08', 1000, 1000, '${FK2}', 'Flete', 'OPERATING', true, 0, 'T0164-FR');
INSERT INTO fiscal_document (id, document_type, direction, document_date, fiscal_period, cliente_id, external_number, net_amount, total_amount)
VALUES ('${FB}', 'INVOICE_B', 'DEBITO', '2030-11-20', '2030-11-01', '${C}', '0001-B', 826.45, 1000);
INSERT INTO fiscal_document (id, document_type, direction, document_date, fiscal_period, cliente_id, external_number, net_amount, total_amount, cancels_document_id)
VALUES ('${NC}', 'CREDIT_NOTE', 'DEBITO', '2030-11-25', '2030-11-01', '${C}', '0001-NC', 82.64, 100, '${FB}');
INSERT INTO fiscal_document_component (fiscal_document_id, tax_kind, direction, base_amount, rate_applied, tax_amount)
VALUES ('${FB}', 'IVA', 'DEBITO', 826.45, 0.21, 173.55), ('${NC}', 'IVA', 'DEBITO', 82.64, 0.21, 17.36);
INSERT INTO classification (id, idempotency_key, classification_date) VALUES ('${CL}', gen_random_uuid(), '2030-11-10');
INSERT INTO classification_line (classification_id, classification_grade_id, quantity, entered_quantity, entered_unit)
SELECT '${CL}', id, CASE nombre WHEN 'N1' THEN 300 ELSE 60 END, CASE nombre WHEN 'N1' THEN 300 ELSE 60 END, 'UNIDAD' FROM classification_grade WHERE nombre IN ('N1', 'Sucios');`);

expect('C-1 every CARTON product (not system) takes 1 maple', `(SELECT count(*) FROM products WHERE unit_type = 'CARTON' AND NOT is_system AND id <> '${P}' AND maples_por_unidad <> 1)`, '0');
expect('C-2 the system product «Venta Feria (resumen)» takes no maple', `(SELECT coalesce(max(maples_por_unidad), 0) FROM products WHERE is_system)`, '0.000');
expect('C-3 the pending order: 10 maples + 2 docenas', `(SELECT count(*) FROM pedido_lineas l JOIN pedidos p ON p.id = l.pedido_id WHERE p.cliente_id = '${C}')`, '2');
expect('C-3b delivered on the chosen date',
  ADM(`SELECT deliver_order(id, '2030-11-10T12:00:00-03:00', NULL) ->> 'delivered_date' FROM pedidos WHERE cliente_id = '${C}'`), 'OK:2030-11-10');
expect('C-1b every weight grade N1 / N2 / N3 / XL has its carton type', `(SELECT count(*) FROM classification_grade WHERE nombre IN ('N1', 'N2', 'N3', 'XL') AND carton_category_id IS NULL)`, '0');
const VIO = `(SELECT id FROM expense_category WHERE nombre = 'Maple 126 violeta')`, EST = `(SELECT id FROM expense_category WHERE nombre = 'Estuche docena gris')`;
const lines = (...l) => `jsonb_build_array(${l.join(', ')})`;
const line = (t, c, i) => `jsonb_build_object('expense_category_id', ${t}, 'cantidad', ${c}, 'importe', ${i})`;
expect('C-4 OPERATOR cannot set the lines of a purchase', OPE(`SELECT set_carton_purchase_lines('${PK}', '[]')`), 'ERR:FORBIDDEN%');
expect('C-5 quantities must be whole numbers', ADM(`SELECT set_carton_purchase_lines('${PK}', ${lines(line(VIO, 12.5, 100))})`), 'ERR:INVALID_QUANTITY%');
expect('C-5b one line per type', ADM(`SELECT set_carton_purchase_lines('${PK}', ${lines(line(VIO, 10, 100), line(VIO, 5, 50))})`), 'ERR:DUPLICATE_CARTON_TYPE%');
expect('C-5c an unknown type', ADM(`SELECT set_carton_purchase_lines('${PK}', ${lines(line(`gen_random_uuid()`, 10, 100))})`), 'ERR:CARTON_TYPE_NOT_FOUND%');
expect('C-6 only a carton purchase', ADM(`SELECT set_carton_purchase_lines('${PG}', ${lines(line(VIO, 10, 100))})`), 'ERR:NOT_A_CARTON_PURCHASE%');
expect('C-7 ADMIN loads two lines: 100 violeta $ 4.000 + 50 estuches $ 1.000', ADM(`SELECT set_carton_purchase_lines('${PK}', ${lines(line(VIO, 100, 4000), line(EST, 50, 1000))}) ->> 'changed'`), 'OK:true');
expect('C-7b the same lines again (other order) change nothing', ADM(`SELECT set_carton_purchase_lines('${PK}', ${lines(line(EST, 50, 1000), line(VIO, 100, 4000))}) ->> 'changed'`), 'OK:false');
expect('C-7c audited once', `(SELECT count(*) FROM audit_events WHERE entity_type = 'carton_purchase_line' AND entity_id = '${PK}')`, '1');
expect('C-8 the carton purchase: cost 5000, 150 cartons, lines 5000', ADM(`SELECT costo || '|' || cartones || '|' || importe_lineas || '|' || jsonb_array_length(lineas) FROM carton_purchase WHERE purchase_id = '${PK}'`), 'OK:5000.00|150|5000.00|2');
expect('C-8b OPERATOR cannot allocate carton freight', OPE(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK}', 'amount', 1000)))`), 'ERR:FORBIDDEN%');
expect('C-8c a carton purchase without lines takes no freight', ADM(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK2}', 'amount', 100)))`), 'ERR:CARTON_LINES_REQUIRED%');
expect('C-8d only a carton purchase', ADM(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PG}', 'amount', 100)))`), 'ERR:NOT_A_CARTON_PURCHASE%');
expect('C-8e only a carton freight', ADM(`SELECT allocate_carton_freight('${PG}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK}', 'amount', 100)))`), 'ERR:NOT_A_CARTON_FREIGHT%');
expect('C-8f no more than the freight', ADM(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK}', 'amount', 1000.01)))`), 'ERR:OVER_ALLOCATION%');
expect('C-8g the whole freight to the purchase', ADM(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK}', 'amount', 1000))) ->> 'remaining'`), 'OK:0.00');
expect('C-8h removed (audited) and allocated again', `(${ADM(`SELECT unallocate_carton_freight('${FR}', '${PK}', 'prueba') ->> 'released'`)} || ${ADM(`SELECT allocate_carton_freight('${FR}', jsonb_build_array(jsonb_build_object('purchase_id', '${PK}', 'amount', 1000))) ->> 'allocated'`)})`, 'OK:1000.00OK:1000');
expect('C-8i the purchase: freight 1000, total cost 6000; violeta 48 a carton (40 + 8 of freight), estuche 24',
  ADM(`SELECT (SELECT flete || '|' || costo_total FROM carton_purchase WHERE purchase_id = '${PK}') || '|' || string_agg(tipo || '=' || precio_por_carton || '/' || costo_por_carton, ',' ORDER BY tipo) FROM carton_purchase_line_cost WHERE purchase_id = '${PK}'`),
  'OK:1000.00|6000.00|Estuche docena gris=20.0000/24.0000,Maple 126 violeta=40.0000/48.0000');
expect('C-9 violeta: classified 10 (N1, not Sucios), dispatched 10, bought 100, 48 a carton (with freight), cost 480; one purchase without lines',
  ADM(`SELECT maples_clasificados || '|' || cartones_despachados || '|' || diferencia || '|' || cartones_comprados || '|' || costo_por_carton || '|' || costo || '|' || compras_sin_renglones FROM carton_month WHERE period = ${PER} AND tipo = 'Maple 126 violeta'`),
  'OK:10.0|10.0|0.0|100|48.0000|480.00|1');
expect('C-9b estuche: no grade (no difference), dispatched 2, bought 50, 24 a carton, cost 48',
  ADM(`SELECT maples_clasificados || '|' || cartones_despachados || '|' || coalesce(diferencia::text, '-') || '|' || cartones_comprados || '|' || costo_por_carton || '|' || costo FROM carton_month WHERE period = ${PER} AND tipo = 'Estuche docena gris'`),
  'OK:0.0|2.0|-|50|24.0000|48.00');
expect('C-10 the carton purchases and the carton freight are not an expense; the cartons used are a direct cost, one line per type',
  ADM(`SELECT string_agg(source_entity_type || ':' || signed_amount, ',' ORDER BY source_entity_type, signed_amount) FROM pnl_line_item WHERE period = ${PER} AND bucket IN ('COSTOS_DIRECTOS', 'COSTOS_INDIRECTOS')`),
  'OK:carton_consumption:-480.00,carton_consumption:-48.00,purchases:-3000.00');
const BANK = `(SELECT id FROM financial_account WHERE account_type = 'BANK_ACCOUNT' AND activo ORDER BY nombre LIMIT 1)`;
expect('C-10b a bank collection of 1.210 on the 15th', ADM(`SELECT register_collection('${C}'::uuid, 1210, 'TRANSFER'::payment_method, 'T0164-COL', '2030-11-15'::date, ${BANK}, NULL, 'prueba 0164')::text`, 'T0164-COL'), 'OK:%');
expect('C-11 sales: delivered gross − 21/121 of the bank collection (the Factura B changes nothing)', SUM('ventas_netas_devengadas'), 'OK:10790.00');
expect('C-12 facturadas = MP + bank collections without IVA; no facturadas = the rest', SUM(`ventas_facturadas || '|' || ventas_no_facturadas`), 'OK:1000.00|9790.00');
expect('C-13 costos directos = only feed + cartons; every other expense is operativo', SUM(`costos_alimento_cartones || '|' || margen_bruto_alimento_cartones || '|' || gastos_operativos || '|' || resultado_operativo`), 'OK:-528.00|10262.00|-3000.00|7262.00');
expect('C-14 reserva de Ganancias on the result before taxes; flujo libre; retenido',
  SUM(`resultado_antes_impuestos || '|' || reserva_ganancias || '|' || resultado_despues_impuestos || '|' || flujo_libre || '|' || resultado_retenido`),
  'OK:7262.00|' + "-" + '1815.50|5446.50|5446.50|5446.50');
expect('C-15 the apertura: Cartones; no Facturas B group',
  ADM(`SELECT string_agg(grupo || '/' || detalle || ':' || total, ',' ORDER BY grupo, detalle) FROM pnl_breakdown WHERE period = ${PER} AND (grupo = 'Cartones' OR grupo ILIKE '%facturas B%')`),
  'OK:Cartones/Estuche docena gris — 2 usados:-48.00,Cartones/Maple 126 violeta — 10 usados:-480.00');
expect('C-16 OPERATOR reads no carton data', OPE(`SELECT (SELECT count(*) FROM carton_purchase) + (SELECT count(*) FROM carton_month) + (SELECT count(*) FROM carton_freight) + (SELECT count(*) FROM carton_freight_allocation) + (SELECT count(*) FROM carton_purchase_line)`), 'OK:0');
const FI = 'cccccccc-0164-0000-0000-0000000000a9', FK = 'cccccccc-0164-0000-0000-0000000000e9';
add(`INSERT INTO feed_ingredient (id, nombre) VALUES ('${FI}', 'Insumo sin receta 0164');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id, feed_ingredient_id) SELECT '${FK}'::uuid, 'Insumo sin receta 0164', 'DIRECT'::expense_cost_class, (SELECT id FROM expense_category_group ORDER BY id LIMIT 1), '${FI}';
INSERT INTO purchases (supplier_id, economic_date, amount_net, amount_total, expense_category_id, subcategory, nature, is_current, version_seq, idempotency_key)
VALUES ('${S}', '2030-11-07', 700, 700, '${FK}', 'Insumo', 'OPERATING', true, 0, 'T0164-FI');`);
expect('C-17 an ingredient in no recipe is an ordinary expense (gastos operativos), not stock',
  ADM(`SELECT signed_amount FROM pnl_line_item WHERE period = ${PER} AND expense_category_id = '${FK}'`), 'OK:-700.00');
expect('C-17b … and it is in gastos operativos', SUM('gastos_operativos'), 'OK:-3700.00');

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
