#!/usr/bin/env node
/**
 * 0153 — Feria V2 (carga, encargada, merma, promos, ventas a clientes, gastos, cierre por stock, reabrir) and the «Fecha pago» filter of
 * fin_operation_list (owner 2026-12-08). LOCAL DATABASE ONLY (e.g. postgres); one transaction, rolled back; 0153 applied inside it when
 * not in the ledger. The rol_type value FERIA is added (committed, IF NOT EXISTS) before the transaction: Postgres refuses to use an enum
 * value in the transaction that adds it.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/feria_v2_0153.test.mjs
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
const FILE = '0153_feria_v2.sql';
const cp = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'sh', '-c', `cat > /tmp/${FILE}`],
  { input: readFileSync(resolve('supabase/target-migrations', FILE), 'utf8'), encoding: 'utf8' });
if (cp.status !== 0) { console.error(cp.stderr); process.exit(2); }

const sql = String.raw`\set ON_ERROR_STOP 1
ALTER TYPE rol_type ADD VALUE IF NOT EXISTS 'FERIA';
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0153')) AS has_0153 \gset
\if :has_0153
\else
\i /tmp/${FILE}
\endif
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
CREATE TEMP TABLE ctx (k TEXT PRIMARY KEY, v TEXT);
INSERT INTO ctx VALUES
  ('admin', (SELECT id::text FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1)),
  ('cash',  (SELECT id::text FROM financial_account WHERE activo AND account_type::text = 'CASH' ORDER BY nombre LIMIT 1)),
  ('cat',   (SELECT id::text FROM expense_category WHERE activo ORDER BY nombre LIMIT 1)),
  ('d',     '2026-12-20'),
  ('feria_uid', gen_random_uuid()::text);
INSERT INTO products (nombre, product_type, unit_type) VALUES ('T0153 Grande', 'VENDIBLE', 'CARTON'), ('T0153 Chico', 'VENDIBLE', 'CARTON');
INSERT INTO ctx SELECT 'A', id::text FROM products WHERE nombre = 'T0153 Grande';
INSERT INTO ctx SELECT 'B', id::text FROM products WHERE nombre = 'T0153 Chico';
WITH x AS (INSERT INTO clients (nombre, activo) VALUES ('T0153 Mandy', true) RETURNING id) INSERT INTO ctx SELECT 'cli', id::text FROM x;
WITH x AS (INSERT INTO clients (nombre, activo) VALUES ('T0153 Pedro', true) RETURNING id) INSERT INTO ctx SELECT 'pedro', id::text FROM x;
INSERT INTO auth.users (id, email) VALUES ((SELECT v FROM ctx WHERE k = 'feria_uid')::uuid, 't0153-encargada@test.local');
INSERT INTO ctx VALUES ('op_uid', gen_random_uuid()::text);
INSERT INTO auth.users (id, email) VALUES ((SELECT v FROM ctx WHERE k = 'op_uid')::uuid, 't0153-operador@test.local');
INSERT INTO perfiles (id, email, rol_type) VALUES ((SELECT v FROM ctx WHERE k = 'op_uid')::uuid, 't0153-operador@test.local', 'OPERATOR');

CREATE FUNCTION pg_temp.c(p TEXT) RETURNS TEXT LANGUAGE sql AS $f$ SELECT v FROM ctx WHERE k = p $f$;
CREATE FUNCTION pg_temp.as_user(p TEXT) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claim.sub', pg_temp.c(p), true),
         set_config('request.jwt.claims', json_build_object('sub', pg_temp.c(p), 'role', 'authenticated')::text, true);
$f$;
CREATE FUNCTION pg_temp.err(q TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
BEGIN EXECUTE q; RETURN 'NO_ERROR'; EXCEPTION WHEN others THEN RETURN SQLERRM; END $f$;
CREATE FUNCTION pg_temp.bal(acc TEXT) RETURNS NUMERIC LANGUAGE sql AS $f$
  SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE financial_account_id = pg_temp.c(acc)::uuid $f$;
CREATE FUNCTION pg_temp.cli(cl UUID) RETURNS NUMERIC LANGUAGE sql AS $f$
  SELECT coalesce(sum(signed_amount), 0) FROM client_ledger WHERE cliente_id = cl $f$;
-- an approved Mercado Pago inflow of the feria day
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
        v_promo UUID; v_venta_cc UUID; v_admin_merma BIGINT; v_own BIGINT; v_cash0 NUMERIC; v_cf0 NUMERIC; v_cli0 NUMERIC; v_c1 UUID; v_c2 UUID; n INT;
        -- 0154 records the public sale at the real money (lineas_reales) and only the rounding in the P&L
        v_154 BOOLEAN := to_regprocedure('feria_cargar_cobro(uuid,uuid,text,numeric,text)') IS NOT NULL;
        -- [0155] one public line; the encargada gets no categories; the report importe / promedio are the client sales
        v_155 BOOLEAN := (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'feria_gasto' AND column_name = 'expense_category_id');
        v_pnl0 NUMERIC; v_prev JSONB; v_cierre JSONB; v_public UUID;
BEGIN
  -- baseline: nothing else on the test day
  INSERT INTO chk (name, ok, detail) SELECT 'B0 test day free of MP inflows / declared collections',
    NOT EXISTS (SELECT 1 FROM mp_financial_movement WHERE occurred_date = v_d) AND NOT EXISTS (SELECT 1 FROM declared_collection WHERE effective_date = v_d), '';

  -- the encargada profile (ADMIN)
  PERFORM pg_temp.as_user('admin');
  r := feria_alta_encargada('T0153-Encargada@test.local', 'Ana', NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'E1 alta: perfil FERIA activo del usuario de Auth', p.rol_type::text = 'FERIA' AND p.activo AND p.nombre = 'Ana', r::text
    FROM perfiles p WHERE p.id = pg_temp.c('feria_uid')::uuid;
  e := pg_temp.err($$SELECT feria_alta_encargada('nadie@test.local')$$);
  INSERT INTO chk (name, ok, detail) VALUES ('E2 alta sin usuario de Auth → AUTH_USER_NOT_FOUND', e LIKE 'AUTH_USER_NOT_FOUND%', e);
  e := pg_temp.err(format('SELECT feria_alta_encargada(%L)', 't0153-operador@test.local'));
  INSERT INTO chk (name, ok, detail) VALUES ('E3 alta de un usuario con otro rol → PROFILE_EXISTS', e LIKE 'PROFILE_EXISTS%', e);
  INSERT INTO ctx VALUES ('feria', pg_temp.c('feria_uid'));

  -- open (ADMIN), with a predefined promo
  r := feria_abrir(v_d, NULL, jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cargado', 40, 'precio', 6000),
                                                jsonb_build_object('producto_id', v_B, 'cargado', 20, 'precio', 5500)),
                   jsonb_build_array(jsonb_build_object('descripcion', '2 chicos por 10.000', 'precio', 10000,
                                                        'items', jsonb_build_array(jsonb_build_object('producto_id', v_B, 'cantidad', 2)))), 'T0153-OPEN');
  v_s := (r->>'sales_session_id')::uuid;
  INSERT INTO ctx VALUES ('s', v_s::text);
  INSERT INTO chk (name, ok, detail) SELECT 'O1 feria abierta: V2, OPEN, lugar Feria, etiqueta Feria 20/12, 2 productos cargados',
    s.feria_v2 AND s.estado = 'OPEN' AND s.location = 'Feria' AND r->>'etiqueta' = 'Feria 20/12' AND (SELECT count(*) FROM feria_item WHERE sales_session_id = v_s) = 2, r::text
    FROM sales_session s WHERE s.id = v_s;
  r := feria_abrir(v_d, NULL, '[{"producto_id":"00000000-0000-0000-0000-000000000000","cargado":1,"precio":1}]', NULL, 'T0153-OPEN');
  INSERT INTO chk (name, ok, detail) VALUES ('O2 same key → replayed, same feria', (r->>'replayed')::boolean AND (r->>'sales_session_id')::uuid = v_s, r::text);
  e := pg_temp.err(format('SELECT feria_abrir(%L, NULL, %L, NULL, %L)', v_d, '[]', 'T0153-EMPTY'));
  INSERT INTO chk (name, ok, detail) VALUES ('O3 without load → FERIA_SIN_CARGA', e LIKE 'FERIA_SIN_CARGA%', e);
  SELECT id INTO v_promo FROM feria_promo WHERE sales_session_id = v_s;

  -- the encargada loads
  PERFORM pg_temp.as_user('feria');
  INSERT INTO chk (name, ok, detail) VALUES ('F1 current_app_role() = FERIA', current_app_role() = 'FERIA', current_app_role());
  r := feria_sesiones(NULL);
  INSERT INTO chk (name, ok, detail) VALUES ('F2 feria_sesiones: the open feria, no closing data', jsonb_array_length(r) >= 1 AND r->0->>'id' IS NOT NULL
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r) x WHERE (x->>'id')::uuid = v_s AND x->'cierre' = 'null'::jsonb), left(r::text, 300));
  r := feria_cargar_merma(v_s, v_A, 1, 'huevo roto', 'T0153-M1');
  v_own := (r->>'id')::bigint;
  r := feria_cargar_merma(v_s, v_A, 1, 'huevo roto', 'T0153-M1');
  INSERT INTO chk (name, ok, detail) VALUES ('F3 merma; same client key → replayed (one row)', (r->>'replayed')::boolean
    AND (SELECT count(*) FROM feria_merma WHERE sales_session_id = v_s) = 1, r::text);
  e := pg_temp.err(format('SELECT feria_cargar_merma(%L, %L, 1, %L)', v_s, v_A, ' '));
  INSERT INTO chk (name, ok, detail) VALUES ('F4 merma without reason → REASON_REQUIRED', e LIKE 'REASON_REQUIRED%', e);
  e := pg_temp.err(format('SELECT feria_cargar_merma(%L, %L, 1, %L)', v_s, (SELECT id FROM products WHERE nombre = 'Docena'), 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('F5 merma of a product not loaded → FERIA_PRODUCTO_NO_CARGADO', e LIKE 'FERIA_PRODUCTO_NO_CARGADO%', e);
  r := feria_cargar_venta(v_s, v_cli, 'CUENTA_CORRIENTE', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 4, 'precio', 5000)), 'T0153-V1');
  v_venta_cc := (r->>'id')::uuid;
  PERFORM feria_cargar_venta(v_s, v_cli, 'EFECTIVO', jsonb_build_array(jsonb_build_object('producto_id', v_B, 'cantidad', 2, 'precio', 5000)), 'T0153-V2');
  PERFORM feria_cargar_venta(v_s, v_cli, 'MP', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 1, 'precio', 6000)), 'T0153-V3');
  INSERT INTO chk (name, ok, detail) SELECT 'F6 ventas a cliente: 3, total 20.000 / sugerido = feria (sin historial) → precio cambiado',
    (SELECT count(*) FROM feria_venta WHERE sales_session_id = v_s) = 3 AND (r->>'total')::numeric = 20000
    AND (SELECT precio_sugerido FROM feria_venta_linea WHERE venta_id = v_venta_cc) = 6000, r::text;
  e := pg_temp.err(format('SELECT feria_cargar_venta(%L, %L, %L, %L)', v_s, v_cf, 'EFECTIVO', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 1, 'precio', 1))));
  INSERT INTO chk (name, ok, detail) VALUES ('F7 venta a CONSUMIDOR FINAL → refused (public is not loaded)', e LIKE 'CLIENT_NOT_FOUND%', e);
  PERFORM feria_cargar_promo(v_s, v_promo, NULL, 3, 'T0153-P1');
  r := feria_cargar_promo(v_s, NULL, jsonb_build_object('descripcion', '1 grande + 1 chico por 11.000', 'precio', 11000,
         'items', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 1), jsonb_build_object('producto_id', v_B, 'cantidad', 1))), 1, 'T0153-P2');
  INSERT INTO chk (name, ok, detail) SELECT 'F8 promo armada en la feria: en_feria, por la encargada', pm.en_feria AND pm.created_by = pg_temp.c('feria')::uuid, r::text
    FROM feria_promo pm WHERE pm.id = (r->>'promo_id')::uuid;
  PERFORM feria_cargar_gasto(v_s, pg_temp.c('cat')::uuid, 'comida', 3000, 'T0153-G1');
  PERFORM feria_cargar_novedad(v_s, 'vino un cliente a reclamar');
  -- a wrong merma, annulled by the encargada herself
  r := feria_cargar_merma(v_s, v_B, 3, 'error', 'T0153-M2');
  PERFORM feria_anular('MERMA', r->>'id');
  INSERT INTO chk (name, ok, detail) SELECT 'F9 own merma annulled (kept, marked)', m.anulada_at IS NOT NULL AND m.anulada_by = pg_temp.c('feria')::uuid, ''
    FROM feria_merma m WHERE m.id = (r->>'id')::bigint;
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('F10 feria_detalle as FERIA: loads, clients and categories; no closing data',
    jsonb_array_length(r->'mermas') = 2 AND jsonb_array_length(r->'ventas') = 3 AND jsonb_array_length(r->'clientes') > 0
    AND (jsonb_array_length(r->'categorias') > 0) <> v_155 AND r->'cierres' = 'null'::jsonb
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'ventas') x WHERE x->'lineas'->0->>'precio_cambiado' = 'true')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'ventas') x WHERE x->'lineas'->0->>'precio_cambiado' = 'false'), left(r::text, 300));
  e := pg_temp.err(format('SELECT feria_cierre_preview(%L, %L, 0)', v_s, '{}'));
  INSERT INTO chk (name, ok, detail) VALUES ('F11 FERIA cannot preview / close', e LIKE 'FORBIDDEN%', e);
  e := pg_temp.err('SELECT fin_operation_list()');
  INSERT INTO chk (name, ok, detail) VALUES ('F12 FERIA cannot read Caja (fin_operation_list)', e LIKE 'FORBIDDEN%', e);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT (SELECT count(*) FROM feria_item) + (SELECT count(*) FROM clients) + (SELECT count(*) FROM feria_cierre) INTO n;
  EXECUTE 'RESET ROLE';
  INSERT INTO chk (name, ok, detail) VALUES ('F13 FERIA reads no table directly (RLS: feria_item / clients / feria_cierre empty)', n = 0, n::text);

  -- ADMIN: a merma of the admin cannot be annulled by the encargada
  PERFORM pg_temp.as_user('admin');
  r := feria_cargar_merma(v_s, v_B, 1, 'admin', NULL);
  v_admin_merma := (r->>'id')::bigint;
  PERFORM pg_temp.as_user('feria');
  e := pg_temp.err(format('SELECT feria_anular(%L, %L)', 'MERMA', v_admin_merma));
  INSERT INTO chk (name, ok, detail) VALUES ('F14 FERIA cannot annul another user''s row', e LIKE 'FORBIDDEN%', e);
  PERFORM pg_temp.as_user('admin');
  PERFORM feria_anular('MERMA', v_admin_merma::text);

  -- Mercado Pago of the day: 100.000 public + 6.000 Mandy (her MP sale) + 30.000 Pedro (a normal order, declared that day)
  PERFORM pg_temp.mp_in(100000, 'T0153-MP1');
  PERFORM pg_temp.mp_in(6000, 'T0153-MP2');
  PERFORM pg_temp.mp_in(30000, 'T0153-MP3');
  PERFORM register_declared_collection(pg_temp.c('pedro')::uuid, 30000, v_d, 'pedido', 'T0153-DECL-PEDRO');

  -- preview
  e := pg_temp.err(format('SELECT feria_cierre_preview(%L, %L, 0)', v_s, jsonb_build_object(v_A, 100)));
  INSERT INTO chk (name, ok, detail) VALUES ('C1 returns above the stock → FERIA_STOCK_NEGATIVO', e LIKE 'FERIA_STOCK_NEGATIVO%', e);
  r := feria_cierre_preview(v_s, jsonb_build_object(v_A, 10, v_B, 5), 120000, 10000);
  INSERT INTO chk (name, ok, detail) VALUES ('C2 esperado 212.000 (138.000 + 33.000 + promos 30.000 + 5.739,13 + 5.260,87)', (r->>'esperado')::numeric = 212000, r->>'esperado');
  INSERT INTO chk (name, ok, detail) VALUES ('C3 MP: ingresos 136.000, descontado 36.000, de la feria 100.000',
    (r->>'mp_ingresos')::numeric = 136000 AND (r->>'mp_descontado')::numeric = 36000 AND (r->>'mp_feria')::numeric = 100000,
    concat_ws(' / ', r->>'mp_ingresos', r->>'mp_descontado', r->>'mp_feria'));
  INSERT INTO chk (name, ok, detail) VALUES ('C4 efectivo del público 103.000, real 203.000, diferencia −9.000',
    (r->>'efectivo_publico')::numeric = 103000 AND (r->>'real')::numeric = 203000 AND (r->>'diferencia')::numeric = -9000,
    concat_ws(' / ', r->>'efectivo_publico', r->>'real', r->>'diferencia'));
  INSERT INTO chk (name, ok, detail) SELECT 'C5 per product: Grande público 24 (merma 1, 2,5 %, sin alerta), Chico público 13; descuento promos 3.500',
    (SELECT bool_and(CASE WHEN x->>'producto_id' = v_A::text THEN (x->>'publico')::numeric = 24 AND (x->>'merma_pct')::numeric = 2.5 AND NOT (x->>'merma_alerta')::boolean
                         ELSE (x->>'publico')::numeric = 13 END) FROM jsonb_array_elements(r->'productos') x)
    AND (r->>'descuento_promos')::numeric = 3500 AND NOT (r->>'merma_alerta')::boolean, left(r->>'productos', 400);

  -- close
  v_cash0 := pg_temp.bal('cash'); v_cf0 := pg_temp.cli(v_cf); v_cli0 := pg_temp.cli(v_cli);
  SELECT coalesce(sum(signed_amount), 0) INTO v_pnl0 FROM pnl_line_item WHERE business_date = v_d;
  e := pg_temp.err(format('SELECT feria_cerrar(%L, %L, 120000, 10000, %L, %L)', v_s, jsonb_build_object(v_A, 10, v_B, 5),
                          (SELECT id FROM financial_account WHERE nombre = 'Mercado Pago'), 'T0153-CLOSE-MP'));
  INSERT INTO chk (name, ok, detail) VALUES ('C6 Mercado Pago as cash account → CASH_ACCOUNT_INVALID', e LIKE 'CASH_ACCOUNT_INVALID%', e);
  v_cierre := feria_cerrar(v_s, jsonb_build_object(v_A, 10, v_B, 5), 120000, 10000, pg_temp.c('cash')::uuid, 'T0153-CLOSE');
  v_c1 := (v_cierre->>'cierre_id')::uuid;
  INSERT INTO chk (name, ok, detail) SELECT 'C7 closed: session CLOSED, one VIGENTE closing, diferencia −9.000',
    s.estado = 'CLOSED' AND c.estado = 'VIGENTE' AND c.diferencia = -9000 AND s.aggregated_pedido_id = c.public_pedido_id, v_cierre->>'diferencia'
    FROM sales_session s JOIN feria_cierre c ON c.sales_session_id = s.id WHERE s.id = v_s;
  SELECT public_pedido_id INTO v_public FROM feria_cierre WHERE id = v_c1;
  INSERT INTO chk (name, ok, detail) SELECT 'C8 public order: CONSUMIDOR FINAL, aggregated, delivered 20/12, 212.000 in 5 lines',
    p.cliente_id = v_cf AND p.is_aggregated_retail AND p.estado = 'DELIVERED' AND p.delivered_date = v_d
    AND (SELECT sum(subtotal) FROM pedido_lineas WHERE pedido_id = p.id AND is_current)
        = CASE WHEN v_154 THEN (SELECT (resumen->>'total_real')::numeric FROM feria_cierre WHERE id = v_c1) ELSE 212000 END AND (SELECT count(*) FROM pedido_lineas WHERE pedido_id = p.id) = CASE WHEN v_155 THEN 1 ELSE 5 END, ''
    FROM pedidos p WHERE p.id = v_public;
  INSERT INTO chk (name, ok, detail) VALUES ('C9 client orders: 3 delivered orders of Mandy in the feria (canal FERIA in the sales report)',
    (SELECT count(*) FROM pedidos WHERE sales_session_id = v_s AND cliente_id = v_cli AND estado = 'DELIVERED') = 3
    AND (SELECT count(*) FROM report_sales_line WHERE sales_session_id = v_s AND canal = 'FERIA') = CASE WHEN v_155 THEN 4 ELSE 8 END,
    (SELECT count(*) FROM report_sales_line WHERE sales_session_id = v_s AND canal = 'FERIA')::text);
  INSERT INTO chk (name, ok, detail) VALUES ('C10 cash account = + contado − fondo (110.000)', pg_temp.bal('cash') - v_cash0 = 110000, (pg_temp.bal('cash') - v_cash0)::text);
  INSERT INTO chk (name, ok, detail) VALUES ('C11 CONSUMIDOR FINAL ledger unchanged (sale − cash − MP declared)', pg_temp.cli(v_cf) = v_cf0, (pg_temp.cli(v_cf) - v_cf0)::text);
  INSERT INTO chk (name, ok, detail) VALUES ('C12 Mandy owes only the unpaid sale (+20.000)', pg_temp.cli(v_cli) - v_cli0 = 20000, (pg_temp.cli(v_cli) - v_cli0)::text);
  INSERT INTO chk (name, ok, detail) SELECT 'C13 P&L of the day: ventas 248.000 − gasto 3.000 − diferencia 9.000',
    (SELECT sum(signed_amount) FROM pnl_line_item WHERE business_date = v_d) - v_pnl0 = 236000
    AND EXISTS (SELECT 1 FROM pnl_line_item WHERE bucket = 'DIFERENCIA_CAJA' AND source_entity_type = 'feria_cierre' AND signed_amount = -9000) <> v_154, '';
  INSERT INTO chk (name, ok, detail) SELECT 'C14 the expense: casual purchase in its category, paid in cash on 20/12',
    pu.economic_date = v_d AND pu.amount_total = 3000 AND pu.expense_category_id = pg_temp.c('cat')::uuid AND pu.subcategory = 'comida', ''
    FROM feria_cierre_efecto e JOIN purchases pu ON pu.id = e.ref_uuid WHERE e.cierre_id = v_c1 AND e.tipo = 'GASTO';
  r := feria_cerrar(v_s, '{}', 1, 0, pg_temp.c('cash')::uuid, 'T0153-CLOSE');
  INSERT INTO chk (name, ok, detail) VALUES ('C15 same key → replayed', (r->>'replayed')::boolean AND (r->>'cierre_id')::uuid = v_c1, r::text);
  PERFORM pg_temp.as_user('feria');
  e := pg_temp.err(format('SELECT feria_cargar_novedad(%L, %L)', v_s, 'tarde'));
  INSERT INTO chk (name, ok, detail) VALUES ('C16 closed feria: the encargada cannot load', e LIKE 'FERIA_CERRADA%', e);
  r := feria_sesiones(NULL);
  INSERT INTO chk (name, ok, detail) VALUES ('C17 the closed feria is not listed to the encargada',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r) x WHERE (x->>'id')::uuid = v_s), '');

  -- «Fecha pago» filter
  PERFORM pg_temp.as_user('admin');
  r := fin_operation_list(p_pay_from => v_d, p_pay_to => v_d, p_limit => 100);
  INSERT INTO chk (name, ok, detail) SELECT 'P1 fin_operation_list by payment date: rows of that day only, all completed, the feria expense among them',
    (r->>'total')::int > 0 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'rows') x WHERE x->>'estado' <> 'COMPLETADA' OR (x->>'date')::date <> v_d)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'rows') x WHERE (x->>'amount')::numeric = -3000), left(r::text, 300);
  e := pg_temp.err(format('SELECT fin_operation_list(p_pay_from => %L, p_pay_to => %L)', v_d, v_d - 1));
  INSERT INTO chk (name, ok, detail) VALUES ('P2 payment range from after to → INVALID_RANGE', e LIKE 'INVALID_RANGE%', e);

  -- report
  r := feria_reporte(v_d, v_d);
  INSERT INTO chk (name, ok, detail) SELECT 'R1 report: Grande vendido 29 (24 + 5), importe 138.000 + 5.739,13 + 26.000, promedio 5.991,00',
    (x->>'vendido')::numeric = 29
    AND (x->>'importe')::numeric = CASE WHEN v_155 THEN 26000 WHEN v_154 THEN (SELECT (q->>'importe_clientes')::numeric FROM feria_cierre c, jsonb_array_elements(c.resumen->'productos') q
                                                       WHERE c.id = v_c1 AND q->>'producto_id' = v_A::text) + (SELECT sum((l->>'subtotal')::numeric) FROM feria_cierre c, jsonb_array_elements(c.resumen->'lineas_reales') l
                                                                     WHERE c.id = v_c1 AND l->>'producto_id' = v_A::text) ELSE 169739.13 END
    AND (x->>'precio_promedio')::numeric = round((x->>'importe')::numeric / CASE WHEN v_155 THEN 5 ELSE 29 END, 2), x::text
    FROM jsonb_array_elements(r->'productos') x WHERE x->>'producto_id' = v_A::text;
  INSERT INTO chk (name, ok, detail) VALUES ('R2 report: one feria, diferencia −9.000', (r->>'ferias_cerradas')::int = 1 AND (r->>'diferencia_total')::numeric = -9000, left(r::text, 200));

  -- reopen
  e := pg_temp.err(format('SELECT feria_reabrir(%L, %L)', v_s, ' '));
  INSERT INTO chk (name, ok, detail) VALUES ('X1 reopen without reason → REASON_REQUIRED', e LIKE 'REASON_REQUIRED%', e);
  r := feria_reabrir(v_s, 'faltó contar un maple');
  INSERT INTO chk (name, ok, detail) SELECT 'X2 reopened: session OPEN, closing ANULADO with reason',
    s.estado = 'OPEN' AND s.aggregated_pedido_id IS NULL AND c.estado = 'ANULADO' AND c.motivo_anulacion = 'faltó contar un maple', ''
    FROM sales_session s JOIN feria_cierre c ON c.id = v_c1 WHERE s.id = v_s;
  INSERT INTO chk (name, ok, detail) VALUES ('X3 every effect compensated: cash account, CONSUMIDOR FINAL and Mandy back; orders CANCELLED',
    pg_temp.bal('cash') = v_cash0 AND pg_temp.cli(v_cf) = v_cf0 AND pg_temp.cli(v_cli) = v_cli0
    AND NOT EXISTS (SELECT 1 FROM pedidos WHERE sales_session_id = v_s AND estado <> 'CANCELLED'),
    concat_ws(' / ', pg_temp.bal('cash') - v_cash0, pg_temp.cli(v_cf) - v_cf0, pg_temp.cli(v_cli) - v_cli0));
  INSERT INTO chk (name, ok, detail) SELECT 'X4 P&L of the day back to before the closing', coalesce(sum(signed_amount), 0) = v_pnl0,
    (SELECT string_agg(bucket || ':' || source_entity_type || ':' || signed_amount, ', ') FROM pnl_line_item WHERE business_date = v_d)
    FROM pnl_line_item WHERE business_date = v_d;
  -- close again (a new aggregate is allowed: the old one is CANCELLED)
  v_cierre := feria_cerrar(v_s, jsonb_build_object(v_A, 9, v_B, 5), 126000, 10000, pg_temp.c('cash')::uuid, 'T0153-CLOSE-2');
  v_c2 := (v_cierre->>'cierre_id')::uuid;
  INSERT INTO chk (name, ok, detail) SELECT 'X5 closed again: one more Grande sold (esperado 218.000), diferencia −9.000; one VIGENTE closing',
    c.esperado = 218000 AND c.diferencia = -9000 AND (SELECT count(*) FROM feria_cierre WHERE sales_session_id = v_s AND estado = 'VIGENTE') = 1,
    concat_ws(' / ', c.esperado, c.diferencia) FROM feria_cierre c WHERE c.id = v_c2;

  -- period closed
  UPDATE management_period SET status = 'CLOSED', closed_at = now() WHERE periodo_fecha = date_trunc('month', v_d)::date;
  e := pg_temp.err(format('SELECT feria_reabrir(%L, %L)', v_s, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('X6 closed period → reopen refused', e <> 'NO_ERROR', e);
  UPDATE management_period SET status = 'OPEN', closed_at = NULL WHERE periodo_fecha = date_trunc('month', v_d)::date;

  -- the encargada leaves
  r := feria_baja_encargada(pg_temp.c('feria')::uuid);
  PERFORM pg_temp.as_user('feria');
  e := pg_temp.err('SELECT feria_sesiones(NULL)');
  INSERT INTO chk (name, ok, detail) VALUES ('E4 baja: the profile can no longer use the feria', e <> 'NO_ERROR', e);
  PERFORM pg_temp.as_user('admin');
END $t$;

-- privileges
INSERT INTO chk (name, ok, detail) SELECT 'privileges: ' || p.oid::regprocedure::text || ' DEFINER, owner postgres, EXECUTE authenticated only',
  p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND (p.proname LIKE 'feria\_%' OR p.proname = 'fin_operation_list');
INSERT INTO chk (name, ok, detail) SELECT 'internal: ' || p.oid::regprocedure::text || ' invoker, no API EXECUTE',
  NOT p.prosecdef AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND NOT p.prosecdef AND p.proname LIKE 'feria\_%';
INSERT INTO chk (name, ok, detail) SELECT 'tables: ' || c.relname || ' RLS, SELECT only, one ADMIN policy',
  c.relrowsecurity AND has_table_privilege('authenticated', c.oid, 'SELECT') AND NOT has_table_privilege('authenticated', c.oid, 'INSERT')
  AND NOT has_table_privilege('authenticated', c.oid, 'UPDATE') AND NOT has_table_privilege('authenticated', c.oid, 'DELETE')
  AND NOT has_table_privilege('anon', c.oid, 'SELECT') AND (SELECT count(*) FROM pg_policy pol WHERE pol.polrelid = c.oid) = 1, ''
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'feria\_%';
INSERT INTO chk (name, ok, detail) SELECT 'fin_operation_list: one signature (the 0153 one)', count(*) = 1 AND bool_and(p.pronargs = 21), string_agg(p.oid::regprocedure::text, ' ')
  FROM pg_proc p WHERE p.proname = 'fin_operation_list';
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
