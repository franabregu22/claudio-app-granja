#!/usr/bin/env node
/**
 * 0155 — Feria: the public sale in ONE line «Venta feria d/m» at the real money; expenses loaded without category and categorised
 * at the closing (the closing refuses one without); the encargada sees no loaded quantities nor categories; who closed / annulled;
 * the report's importe is the client sales (owner 2026-12-08). LOCAL DATABASE ONLY (e.g. postgres); one transaction, rolled back;
 * 0153 / 0154 / 0155 applied inside it when not in the ledger (the rol_type value FERIA is added, committed, before the transaction).
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/feria_v2_0155.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafeDestructiveTarget } from '../test-env/guard.mjs';

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) { console.error('TEST_DATABASE_URL required'); process.exit(2); }
assertSafeDestructiveTarget(URL_);
const DB = new URL(URL_).pathname.slice(1) || 'postgres';
function dockerBin() {
  const onPath = spawnSync('docker', ['--version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) return 'docker';
  const c = resolve(process.env.LOCALAPPDATA ?? '', 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe');
  return existsSync(c) ? c : 'docker';
}
const DOCKER = dockerBin();
const CLIENT = process.env.TEST_DB_CONTAINER || 'supabase_db_Claudio_app_Granja';
for (const f of ['0153_feria_v2.sql', '0154_feria_cierre_real.sql', '0155_feria_una_linea_gastos.sql']) {
  const cp = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'sh', '-c', `cat > /tmp/${f}`],
    { input: readFileSync(resolve('supabase/target-migrations', f), 'utf8'), encoding: 'utf8' });
  if (cp.status !== 0) { console.error(cp.stderr); process.exit(2); }
}

const sql = String.raw`\set ON_ERROR_STOP 1
ALTER TYPE rol_type ADD VALUE IF NOT EXISTS 'FERIA';
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0153')) AS has_0153 \gset
\if :has_0153
\else
\i /tmp/0153_feria_v2.sql
\endif
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0154')) AS has_0154 \gset
\if :has_0154
\else
\i /tmp/0154_feria_cierre_real.sql
\endif
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0155')) AS has_0155 \gset
\if :has_0155
\else
\i /tmp/0155_feria_una_linea_gastos.sql
\endif
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
CREATE TEMP TABLE ctx (k TEXT PRIMARY KEY, v TEXT);
INSERT INTO ctx VALUES
  ('admin', (SELECT id::text FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1)),
  ('cash',  (SELECT id::text FROM financial_account WHERE activo AND account_type::text = 'CASH' ORDER BY nombre LIMIT 1)),
  ('cat',   (SELECT id::text FROM expense_category WHERE activo ORDER BY nombre LIMIT 1)),
  ('d',     '2026-12-20'),
  ('feria_uid', gen_random_uuid()::text);
INSERT INTO products (nombre, product_type, unit_type) VALUES ('T0155 Grande', 'VENDIBLE', 'CARTON'), ('T0155 Chico', 'VENDIBLE', 'CARTON');
INSERT INTO ctx SELECT 'A', id::text FROM products WHERE nombre = 'T0155 Grande';
INSERT INTO ctx SELECT 'B', id::text FROM products WHERE nombre = 'T0155 Chico';
INSERT INTO price_history (producto_id, price_list_type, precio, effective_from) VALUES
  ((SELECT v FROM ctx WHERE k = 'A')::uuid, 'MINORISTA', 6000, '2026-01-01'), ((SELECT v FROM ctx WHERE k = 'B')::uuid, 'MINORISTA', 5500, '2026-01-01');
WITH x AS (INSERT INTO clients (nombre, activo) VALUES ('T0155 Mandy', true) RETURNING id) INSERT INTO ctx SELECT 'cli', id::text FROM x;
INSERT INTO auth.users (id, email) VALUES ((SELECT v FROM ctx WHERE k = 'feria_uid')::uuid, 't0155-encargada@test.local');
INSERT INTO perfiles (id, email, rol_type, activo) VALUES ((SELECT v FROM ctx WHERE k = 'feria_uid')::uuid, 't0155-encargada@test.local', 'FERIA', true);
INSERT INTO ctx VALUES ('feria', (SELECT v FROM ctx WHERE k = 'feria_uid'));

CREATE FUNCTION pg_temp.c(p TEXT) RETURNS TEXT LANGUAGE sql AS $f$ SELECT v FROM ctx WHERE k = p $f$;
CREATE FUNCTION pg_temp.as_user(p TEXT) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claim.sub', pg_temp.c(p), true),
         set_config('request.jwt.claims', json_build_object('sub', pg_temp.c(p), 'role', 'authenticated')::text, true);
$f$;
CREATE FUNCTION pg_temp.err(q TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
BEGIN EXECUTE q; RETURN 'NO_ERROR'; EXCEPTION WHEN others THEN RETURN SQLERRM; END $f$;
CREATE FUNCTION pg_temp.cli(cl UUID) RETURNS NUMERIC LANGUAGE sql AS $f$
  SELECT coalesce(sum(signed_amount), 0) FROM client_ledger WHERE cliente_id = cl $f$;
CREATE FUNCTION pg_temp.mp_in(amount NUMERIC, ext TEXT) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE s UUID;
BEGIN
  INSERT INTO mp_source_record (source_type, external_id, event_data, occurred_at, occurred_date)
  VALUES ('api_payment', ext, '{}'::jsonb, (pg_temp.c('d')::date + TIME '11:00') AT TIME ZONE 'America/Argentina/Buenos_Aires', pg_temp.c('d')::date) RETURNING id INTO s;
  INSERT INTO mp_financial_movement (mp_source_record_id, movement_kind, gross_amount, net_amount, occurred_date)
  VALUES (s, 'payment', amount, amount, pg_temp.c('d')::date);
END $f$;

DO $t$
DECLARE r JSONB; e TEXT; v_s UUID; v_A UUID := pg_temp.c('A')::uuid; v_B UUID := pg_temp.c('B')::uuid; v_cli UUID := pg_temp.c('cli')::uuid;
        v_cf UUID := (SELECT id FROM clients WHERE nombre = 'CONSUMIDOR FINAL'); v_d DATE := pg_temp.c('d')::date;
        v_g1 BIGINT; v_g2 BIGINT; v_cierre JSONB; v_c1 UUID; v_public UUID; v_sys UUID := (SELECT id FROM products WHERE is_system AND nombre = 'Venta Feria (resumen)');
BEGIN
  INSERT INTO chk (name, ok, detail) SELECT 'B0 test day free of MP inflows / declared collections; system product present',
    NOT EXISTS (SELECT 1 FROM mp_financial_movement WHERE occurred_date = v_d) AND NOT EXISTS (SELECT 1 FROM declared_collection WHERE effective_date = v_d)
    AND v_sys IS NOT NULL, coalesce(v_sys::text, 'no system product');

  PERFORM pg_temp.as_user('admin');
  r := feria_abrir(v_d, NULL, jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cargado', 40), jsonb_build_object('producto_id', v_B, 'cargado', 20)), NULL, 'T0155-OPEN');
  v_s := (r->>'sales_session_id')::uuid;

  -- the encargada: expenses with concept and amount only; she sees no loaded quantities nor categories
  PERFORM pg_temp.as_user('feria');
  r := feria_cargar_gasto(v_s, NULL, 'comida', 3000, 'T0155-G1');
  v_g1 := (r->>'id')::bigint;
  r := feria_cargar_gasto(v_s, NULL, 'bolsas', 1000, 'T0155-G2');
  v_g2 := (r->>'id')::bigint;
  INSERT INTO chk (name, ok, detail) SELECT 'G1 the encargada loads expenses without category', count(*) = 2 AND bool_and(expense_category_id IS NULL), count(*)::text
    FROM feria_gasto WHERE sales_session_id = v_s;
  e := pg_temp.err(format('SELECT feria_cargar_gasto(%L, %L, %L, 100)', v_s, gen_random_uuid(), 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('G2 an unknown category is still refused', e LIKE 'CATEGORY_NOT_FOUND%', e);
  PERFORM feria_cargar_venta(v_s, v_cli, 'CUENTA_CORRIENTE', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 4, 'precio', 5000)), 'T0155-V1');
  PERFORM feria_cargar_venta(v_s, v_cli, 'EFECTIVO', jsonb_build_array(jsonb_build_object('producto_id', v_B, 'cantidad', 2, 'precio', 5000)), 'T0155-V2');
  PERFORM feria_cargar_merma(v_s, v_A, 1, 'huevo roto', 'T0155-M1');
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('F1 feria_detalle (FERIA): no cargado, no categorias, prices kept',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') x WHERE x->'cargado' <> 'null'::jsonb)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'items') x WHERE (x->>'precio')::numeric = 6000)
    AND r->'categorias' = '[]'::jsonb, left(r->>'items', 300));
  INSERT INTO chk (name, ok, detail) VALUES ('F2 feria_detalle (FERIA): who loaded each expense, sale and merma',
    (SELECT bool_and(x->>'por' = 't0155-encargada@test.local') FROM jsonb_array_elements(r->'gastos') x)
    AND (SELECT bool_and(x->>'por' = 't0155-encargada@test.local') FROM jsonb_array_elements(r->'ventas') x)
    AND (SELECT bool_and(x->>'por' = 't0155-encargada@test.local') FROM jsonb_array_elements(r->'mermas') x), left(r->>'gastos', 300));
  r := feria_sesiones(NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'F3 feria_sesiones (FERIA): no cargado',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(x->'items') i WHERE i->'cargado' <> 'null'::jsonb), x->>'items'
    FROM jsonb_array_elements(r) x WHERE (x->>'id')::uuid = v_s;

  -- ADMIN
  PERFORM pg_temp.as_user('admin');
  PERFORM feria_cambiar_categoria_gasto(v_g2, pg_temp.c('cat')::uuid);
  PERFORM pg_temp.as_user('feria');
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('F4 a categorised expense: the encargada still sees no category',
    (SELECT bool_and(x->'categoria' = 'null'::jsonb AND x->'expense_category_id' = 'null'::jsonb) FROM jsonb_array_elements(r->'gastos') x), r->>'gastos');
  PERFORM pg_temp.as_user('admin');
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('A1 feria_detalle (ADMIN): cargado, categorias and the expense categories',
    (SELECT (x->>'cargado')::numeric FROM jsonb_array_elements(r->'items') x WHERE x->>'producto_id' = v_A::text) = 40
    AND jsonb_array_length(r->'categorias') > 0
    AND (SELECT count(*) FROM jsonb_array_elements(r->'gastos') x WHERE x->>'categoria' IS NOT NULL) = 1, left(r->>'gastos', 300));
  PERFORM pg_temp.mp_in(50000, 'T0155-MP1');

  -- preview: contado 60.000, cambio 10.000 → efectivo del público 60.000 − 10.000 + 4.000 − 10.000 = 44.000; real 94.000
  r := feria_cierre_preview(v_s, jsonb_build_object(v_A, 10, v_B, 5), 60000, 10000);
  INSERT INTO chk (name, ok, detail) VALUES ('P1 preview: real 94.000 in ONE line «Venta feria 20/12» on the system product, ajuste 0; 1 expense without category',
    (r->>'real')::numeric = 94000 AND jsonb_array_length(r->'lineas_reales') = 1
    AND r->'lineas_reales'->0->>'producto_id' = v_sys::text AND r->'lineas_reales'->0->>'nombre' = 'Venta feria 20/12'
    AND (r->'lineas_reales'->0->>'cantidad')::numeric = 1 AND (r->'lineas_reales'->0->>'precio')::numeric = 94000
    AND (r->>'total_real')::numeric = 94000 AND (r->>'ajuste')::numeric = 0 AND (r->>'gastos_sin_categoria')::int = 1,
    concat_ws(' / ', r->>'real', r->>'total_real', r->>'ajuste', r->>'gastos_sin_categoria', r->>'lineas_reales'));

  -- the closing refuses an expense without category
  e := pg_temp.err(format('SELECT feria_cerrar(%L, %L, 60000, 10000, %L, %L)', v_s, jsonb_build_object(v_A, 10, v_B, 5), pg_temp.c('cash'), 'T0155-CLOSE-X'));
  INSERT INTO chk (name, ok, detail) VALUES ('C1 closing with an expense without category → FERIA_GASTO_SIN_CATEGORIA naming it',
    e LIKE 'FERIA_GASTO_SIN_CATEGORIA%comida%' AND NOT EXISTS (SELECT 1 FROM feria_cierre WHERE sales_session_id = v_s), e);
  PERFORM feria_cambiar_categoria_gasto(v_g1, pg_temp.c('cat')::uuid);
  v_cierre := feria_cerrar(v_s, jsonb_build_object(v_A, 10, v_B, 5), 60000, 10000, pg_temp.c('cash')::uuid, 'T0155-CLOSE');
  v_c1 := (v_cierre->>'cierre_id')::uuid;
  SELECT public_pedido_id INTO v_public FROM feria_cierre WHERE id = v_c1;
  INSERT INTO chk (name, ok, detail) SELECT 'C2 categorised → closed; the public order is ONE line «Venta feria 20/12» of 94.000, ajuste 0',
    (SELECT count(*) FROM pedido_lineas WHERE pedido_id = p.id) = 1
    AND (SELECT sum(subtotal) FROM pedido_lineas WHERE pedido_id = p.id AND is_current) = 94000
    AND (SELECT bool_and(producto_id = v_sys) FROM pedido_lineas WHERE pedido_id = p.id)
    AND p.estado = 'DELIVERED' AND p.cliente_id = v_cf AND (SELECT ajuste FROM feria_cierre WHERE id = v_c1) = 0,
    (SELECT string_agg(producto_id || ':' || subtotal, ',') FROM pedido_lineas WHERE pedido_id = p.id)
    FROM pedidos p WHERE p.id = v_public;
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('C3 feria_detalle (ADMIN): who closed', r->'cierres'->0->>'cerrado_por' IS NOT NULL
    AND r->'cierres'->0->'anulado_por' = 'null'::jsonb, left(r->>'cierres', 200));
  r := feria_reporte(v_d, v_d);
  INSERT INTO chk (name, ok, detail) SELECT 'C4 report: Grande importe 20.000 = client sales only, average 5.000; the feria carries total_publico 94.000',
    (x->>'importe')::numeric = 20000 AND (x->>'precio_promedio')::numeric = 5000
    AND (SELECT (f->>'total_publico')::numeric FROM jsonb_array_elements(r->'ferias') f LIMIT 1) = 94000
    AND (SELECT (f->>'importe_clientes')::numeric FROM jsonb_array_elements(r->'ferias') f LIMIT 1) = 30000, x::text
    FROM jsonb_array_elements(r->'productos') x WHERE x->>'producto_id' = v_A::text;
  r := feria_sesiones(NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'C5 feria_sesiones (ADMIN): cargado and total vendido 94.000 + 30.000',
    (x->'cierre'->>'total_vendido')::numeric = 124000
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(x->'items') i WHERE (i->>'cargado')::numeric = 40), x->>'cierre'
    FROM jsonb_array_elements(r) x WHERE (x->>'id')::uuid = v_s;

  -- reopen: who annulled; Mandy's account back
  PERFORM feria_reabrir(v_s, 'prueba');
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('R1 reopened: the annulled closing says who annulled it; Mandy''s account back to zero',
    r->'cierres'->0->>'anulado_por' IS NOT NULL AND pg_temp.cli(v_cli) = 0, left(r->>'cierres', 200));
END $t$;

INSERT INTO chk (name, ok, detail) SELECT 'feria_gasto.expense_category_id nullable', is_nullable = 'YES', is_nullable
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'feria_gasto' AND column_name = 'expense_category_id';
SELECT 'R|' || CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END || '|' || name || CASE WHEN ok THEN '' ELSE ' :: ' || coalesce(detail, '') END FROM chk ORDER BY n;
ROLLBACK;
`;
const r = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'psql', '-U', 'postgres', '-d', DB, '-X', '-q', '-t', '-A', '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 26 });
const out = (r.stdout || '') + (r.stderr || '');
const lines = out.split('\n').filter((l) => l.startsWith('R|'));
for (const l of lines) console.log(l.slice(2).replace(/^PASS\|/, '  PASS  ').replace(/^FAIL\|/, '  FAIL  '));
const fail = lines.filter((l) => l.startsWith('R|FAIL')).length;
if (!lines.length || /ERROR/.test(out)) { console.log(out.split('\n').filter((l) => /ERROR|psql:|CONTEXT/.test(l)).join('\n')); }
console.log(`${lines.length - fail} PASS, ${fail} FAIL`);
process.exit(lines.length && !fail && !/ERROR/.test(out) ? 0 : 1);
