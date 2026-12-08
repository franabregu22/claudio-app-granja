#!/usr/bin/env node
/**
 * 0154 — Feria V2: load at the Minorista price, current-account collections at the feria, the closing at the real money with ONE cash
 * collection (owner 2026-12-08). LOCAL DATABASE ONLY (e.g. postgres); one transaction, rolled back; 0153 / 0154 applied inside it when
 * not in the ledger (the rol_type value FERIA is added, committed, before the transaction).
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/feria_v2_0154.test.mjs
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
for (const f of ['0153_feria_v2.sql', '0154_feria_cierre_real.sql']) {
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
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
CREATE TEMP TABLE ctx (k TEXT PRIMARY KEY, v TEXT);
INSERT INTO ctx VALUES
  ('admin', (SELECT id::text FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1)),
  ('cash',  (SELECT id::text FROM financial_account WHERE activo AND account_type::text = 'CASH' ORDER BY nombre LIMIT 1)),
  ('cat',   (SELECT id::text FROM expense_category WHERE activo ORDER BY nombre LIMIT 1)),
  ('d',     '2026-12-20'),
  ('feria_uid', gen_random_uuid()::text);
INSERT INTO products (nombre, product_type, unit_type) VALUES ('T0154 Grande', 'VENDIBLE', 'CARTON'), ('T0154 Chico', 'VENDIBLE', 'CARTON'),
  ('T0154 Sin precio', 'VENDIBLE', 'CARTON');
INSERT INTO ctx SELECT 'A', id::text FROM products WHERE nombre = 'T0154 Grande';
INSERT INTO ctx SELECT 'B', id::text FROM products WHERE nombre = 'T0154 Chico';
INSERT INTO ctx SELECT 'Z', id::text FROM products WHERE nombre = 'T0154 Sin precio';
INSERT INTO price_history (producto_id, price_list_type, precio, effective_from) VALUES
  ((SELECT v FROM ctx WHERE k = 'A')::uuid, 'MINORISTA', 6000, '2026-01-01'), ((SELECT v FROM ctx WHERE k = 'B')::uuid, 'MINORISTA', 5500, '2026-01-01');
WITH x AS (INSERT INTO clients (nombre, activo) VALUES ('T0154 Mandy', true) RETURNING id) INSERT INTO ctx SELECT 'cli', id::text FROM x;
WITH x AS (INSERT INTO clients (nombre, activo) VALUES ('T0154 Pedro', true) RETURNING id) INSERT INTO ctx SELECT 'pedro', id::text FROM x;
INSERT INTO auth.users (id, email) VALUES ((SELECT v FROM ctx WHERE k = 'feria_uid')::uuid, 't0154-encargada@test.local');
INSERT INTO perfiles (id, email, rol_type, activo) VALUES ((SELECT v FROM ctx WHERE k = 'feria_uid')::uuid, 't0154-encargada@test.local', 'FERIA', true);
INSERT INTO ctx VALUES ('feria', (SELECT v FROM ctx WHERE k = 'feria_uid'));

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
        v_pedro UUID := pg_temp.c('pedro')::uuid; v_cf UUID := (SELECT id FROM clients WHERE nombre = 'CONSUMIDOR FINAL'); v_d DATE := pg_temp.c('d')::date;
        v_promo UUID; v_cash0 NUMERIC; v_cf0 NUMERIC; v_cli0 NUMERIC; v_pedro0 NUMERIC; v_c1 UUID; v_c2 UUID; v_pnl0 NUMERIC; v_cierre JSONB;
        v_public UUID; v_real NUMERIC; v_ajuste NUMERIC; v_annul BIGINT;
        -- [0155] the public pedido is one line «Venta feria d/m»; the report importe is the client sales only
        v_155 BOOLEAN := (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'feria_gasto' AND column_name = 'expense_category_id');
BEGIN
  INSERT INTO chk (name, ok, detail) SELECT 'B0 test day free of MP inflows / declared collections',
    NOT EXISTS (SELECT 1 FROM mp_financial_movement WHERE occurred_date = v_d) AND NOT EXISTS (SELECT 1 FROM declared_collection WHERE effective_date = v_d), '';

  -- open without prices: each product takes its Minorista price
  PERFORM pg_temp.as_user('admin');
  e := pg_temp.err(format('SELECT feria_abrir(%L, NULL, %L, NULL, %L)', v_d, jsonb_build_array(jsonb_build_object('producto_id', pg_temp.c('Z'), 'cargado', 5)), 'T0154-Z'));
  INSERT INTO chk (name, ok, detail) VALUES ('O1 a product without Minorista price → PRECIO_MINORISTA_FALTANTE', e LIKE 'PRECIO_MINORISTA_FALTANTE%', e);
  r := feria_abrir(v_d, NULL, jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cargado', 40), jsonb_build_object('producto_id', v_B, 'cargado', 20)),
                   jsonb_build_array(jsonb_build_object('descripcion', '2 chicos por 10.000', 'precio', 10000,
                                                        'items', jsonb_build_array(jsonb_build_object('producto_id', v_B, 'cantidad', 2)))), 'T0154-OPEN');
  v_s := (r->>'sales_session_id')::uuid;
  INSERT INTO chk (name, ok, detail) SELECT 'O2 the load took the Minorista prices (6.000 / 5.500)',
    (SELECT precio FROM feria_item WHERE sales_session_id = v_s AND producto_id = v_A) = 6000
    AND (SELECT precio FROM feria_item WHERE sales_session_id = v_s AND producto_id = v_B) = 5500, r::text;
  PERFORM feria_guardar_carga(v_s, jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cargado', 40)), NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'O3 editing the load keeps the Minorista price',
    (SELECT precio FROM feria_item WHERE sales_session_id = v_s AND producto_id = v_A) = 6000, '';
  SELECT id INTO v_promo FROM feria_promo WHERE sales_session_id = v_s;

  -- the encargada
  PERFORM pg_temp.as_user('feria');
  PERFORM feria_cargar_merma(v_s, v_A, 1, 'huevo roto', 'T0154-M1');
  PERFORM feria_cargar_venta(v_s, v_cli, 'CUENTA_CORRIENTE', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 4, 'precio', 5000)), 'T0154-V1');
  PERFORM feria_cargar_venta(v_s, v_cli, 'EFECTIVO', jsonb_build_array(jsonb_build_object('producto_id', v_B, 'cantidad', 2, 'precio', 5000)), 'T0154-V2');
  PERFORM feria_cargar_venta(v_s, v_cli, 'MP', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 1, 'precio', 6000)), 'T0154-V3');
  PERFORM feria_cargar_promo(v_s, v_promo, NULL, 3, 'T0154-P1');
  PERFORM feria_cargar_promo(v_s, NULL, jsonb_build_object('descripcion', '1 grande + 1 chico por 11.000', 'precio', 11000,
         'items', jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cantidad', 1), jsonb_build_object('producto_id', v_B, 'cantidad', 1))), 1, 'T0154-P2');
  PERFORM feria_cargar_gasto(v_s, pg_temp.c('cat')::uuid, 'comida', 3000, 'T0154-G1');
  -- Pedro pays his current account: 5.000 cash and 2.000 by Mercado Pago; a wrong one annulled by the encargada
  r := feria_cargar_cobro(v_s, v_pedro, 'EFECTIVO', 5000, 'T0154-K1');
  r := feria_cargar_cobro(v_s, v_pedro, 'EFECTIVO', 5000, 'T0154-K1');
  INSERT INTO chk (name, ok, detail) VALUES ('K1 cobro de cuenta corriente; same client key → replayed (one row)',
    (r->>'replayed')::boolean AND (SELECT count(*) FROM feria_cobro WHERE sales_session_id = v_s) = 1, r::text);
  PERFORM feria_cargar_cobro(v_s, v_pedro, 'MP', 2000, 'T0154-K2');
  r := feria_cargar_cobro(v_s, v_pedro, 'EFECTIVO', 999, 'T0154-K3');
  v_annul := (r->>'id')::bigint;
  PERFORM feria_anular('COBRO', v_annul::text);
  INSERT INTO chk (name, ok, detail) SELECT 'K2 own cobro annulled (kept, marked)', k.anulada_at IS NOT NULL AND k.anulada_by = pg_temp.c('feria')::uuid, ''
    FROM feria_cobro k WHERE k.id = v_annul;
  e := pg_temp.err(format('SELECT feria_cargar_cobro(%L, %L, %L, 100)', v_s, v_cf, 'EFECTIVO'));
  INSERT INTO chk (name, ok, detail) VALUES ('K3 cobro of CONSUMIDOR FINAL → refused', e LIKE 'CLIENT_NOT_FOUND%', e);
  e := pg_temp.err(format('SELECT feria_cargar_cobro(%L, %L, %L, 100)', v_s, v_pedro, 'CUENTA_CORRIENTE'));
  INSERT INTO chk (name, ok, detail) VALUES ('K4 cobro paid «a cuenta corriente» → INVALID_PAYMENT', e LIKE 'INVALID_PAYMENT%', e);
  e := pg_temp.err(format('SELECT feria_cargar_cobro(%L, %L, %L, 0)', v_s, v_pedro, 'MP'));
  INSERT INTO chk (name, ok, detail) VALUES ('K5 cobro without amount → refused', e <> 'NO_ERROR', e);
  r := feria_saldo_cliente(v_s, v_cli);
  INSERT INTO chk (name, ok, detail) VALUES ('K6 saldo (FERIA): Mandy owes 20.000 more in this feria (her current-account sale)', (r->>'en_esta_feria')::numeric = 20000, r::text);
  r := feria_saldo_cliente(v_s, v_pedro);
  INSERT INTO chk (name, ok, detail) VALUES ('K7 saldo (FERIA): Pedro paid 7.000 in this feria (the annulled one aside)', (r->>'en_esta_feria')::numeric = -7000, r::text);
  r := feria_detalle(v_s);
  INSERT INTO chk (name, ok, detail) VALUES ('K8 feria_detalle lists the 3 cobros (one annulled) with client and who loaded them',
    jsonb_array_length(r->'cobros') = 3 AND (SELECT count(*) FROM jsonb_array_elements(r->'cobros') x WHERE (x->>'anulada')::boolean) = 1
    AND r->'cobros'->0->>'cliente' = 'T0154 Pedro', left(r->>'cobros', 300));

  -- ADMIN: Mercado Pago of the day (100.000 public + 6.000 Mandy + 2.000 Pedro's cobro + 30.000 a normal order declared that day)
  PERFORM pg_temp.as_user('admin');
  PERFORM pg_temp.mp_in(100000, 'T0154-MP1');
  PERFORM pg_temp.mp_in(6000, 'T0154-MP2');
  PERFORM pg_temp.mp_in(2000, 'T0154-MP3');
  PERFORM pg_temp.mp_in(30000, 'T0154-MP4');
  PERFORM register_declared_collection(v_pedro, 30000, v_d, 'pedido', 'T0154-DECL-PEDRO');

  -- preview: contado 125.000, cambio 10.000
  r := feria_cierre_preview(v_s, jsonb_build_object(v_A, 10, v_B, 5), 125000, 10000);
  INSERT INTO chk (name, ok, detail) VALUES ('C1 teórico 212.000 at the Minorista prices (promos included)', (r->>'esperado')::numeric = 212000, r->>'esperado');
  INSERT INTO chk (name, ok, detail) VALUES ('C2 MP: ingresos 138.000, descontado 38.000 (order + Mandy + Pedro''s cobro), de la feria 100.000',
    (r->>'mp_ingresos')::numeric = 138000 AND (r->>'mp_descontado')::numeric = 38000 AND (r->>'mp_feria')::numeric = 100000,
    concat_ws(' / ', r->>'mp_ingresos', r->>'mp_descontado', r->>'mp_feria'));
  INSERT INTO chk (name, ok, detail) VALUES ('C3 efectivo del público 103.000 (125.000 − 10.000 + 3.000 − 10.000 − 5.000), real 203.000, faltante −9.000',
    (r->>'efectivo_publico')::numeric = 103000 AND (r->>'real')::numeric = 203000 AND (r->>'diferencia')::numeric = -9000
    AND (r->>'cobros_efectivo')::numeric = 5000 AND (r->>'cobros_mp')::numeric = 2000 AND (r->>'cc_clientes')::numeric = 20000,
    concat_ws(' / ', r->>'efectivo_publico', r->>'real', r->>'diferencia', r->>'cobros_efectivo', r->>'cobros_mp', r->>'cc_clientes'));
  v_real := (r->>'total_real')::numeric; v_ajuste := (r->>'ajuste')::numeric;
  INSERT INTO chk (name, ok, detail) VALUES ('C4 real lines: the theoretical ones scaled to 203.000 (rounding only), Grande at 5.745,28',
    v_real + v_ajuste = 203000 AND abs(v_ajuste) < 1 AND CASE WHEN v_155 THEN jsonb_array_length(r->'lineas_reales') = 1
      AND (r->'lineas_reales'->0->>'precio')::numeric = 203000 AND v_ajuste = 0 ELSE jsonb_array_length(r->'lineas_reales') = jsonb_array_length(r->'lineas')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(r->'lineas_reales') x WHERE x->>'producto_id' = v_A::text AND x->>'promo' IS NULL
                AND (x->>'precio')::numeric = round(6000 * 203000 / 212000.0, 2) AND (x->>'precio_minorista')::numeric = 6000) END
    AND (r->>'caja_efectivo')::numeric = 118000, concat_ws(' / ', v_real, v_ajuste, r->>'caja_efectivo'));

  -- close
  v_cash0 := pg_temp.bal('cash'); v_cf0 := pg_temp.cli(v_cf); v_cli0 := pg_temp.cli(v_cli); v_pedro0 := pg_temp.cli(v_pedro);
  SELECT coalesce(sum(signed_amount), 0) INTO v_pnl0 FROM pnl_line_item WHERE business_date = v_d;
  v_cierre := feria_cerrar(v_s, jsonb_build_object(v_A, 10, v_B, 5), 125000, 10000, pg_temp.c('cash')::uuid, 'T0154-CLOSE');
  v_c1 := (v_cierre->>'cierre_id')::uuid;
  SELECT public_pedido_id INTO v_public FROM feria_cierre WHERE id = v_c1;
  INSERT INTO chk (name, ok, detail) SELECT 'X1 closing: diferencia −9.000 (informative), ajuste = rounding',
    c.estado = 'VIGENTE' AND c.diferencia = -9000 AND c.ajuste = v_ajuste, concat_ws(' / ', c.diferencia, c.ajuste)
    FROM feria_cierre c WHERE c.id = v_c1;
  INSERT INTO chk (name, ok, detail) SELECT 'X2 public order at the real money (not the theoretical 212.000), 5 lines',
    (SELECT sum(subtotal) FROM pedido_lineas WHERE pedido_id = p.id AND is_current) = v_real AND (SELECT count(*) FROM pedido_lineas WHERE pedido_id = p.id) = CASE WHEN v_155 THEN 1 ELSE 5 END
    AND p.estado = 'DELIVERED' AND p.cliente_id = v_cf, (SELECT sum(subtotal) FROM pedido_lineas WHERE pedido_id = p.id AND is_current)::text
    FROM pedidos p WHERE p.id = v_public;
  INSERT INTO chk (name, ok, detail) VALUES ('X3 ONE cash collection «Feria 20/12: efectivo» of 118.000 (contado − cambio + gastos); no other feria collection',
    (SELECT count(*) FROM collections WHERE sales_session_id = v_s) = 1
    AND EXISTS (SELECT 1 FROM collections co JOIN financial_operation o ON o.source_entity_type = 'collections' AND o.source_entity_id = co.id::text
                 WHERE co.sales_session_id = v_s AND co.amount = 118000 AND o.reason = 'Feria 20/12: efectivo')
    AND NOT EXISTS (SELECT 1 FROM financial_operation WHERE external_ref LIKE 'FERIA:' || v_c1 || ':DIF'),
    (SELECT string_agg(amount::text, ',') FROM collections WHERE sales_session_id = v_s));
  INSERT INTO chk (name, ok, detail) VALUES ('X4 cash account = + contado − cambio (115.000)', pg_temp.bal('cash') - v_cash0 = 115000, (pg_temp.bal('cash') - v_cash0)::text);
  INSERT INTO chk (name, ok, detail) VALUES ('X5 CONSUMIDOR FINAL nets to zero', pg_temp.cli(v_cf) = v_cf0, (pg_temp.cli(v_cf) - v_cf0)::text);
  INSERT INTO chk (name, ok, detail) VALUES ('X6 Mandy owes only the current-account sale (+20.000); Pedro''s account −7.000',
    pg_temp.cli(v_cli) - v_cli0 = 20000 AND pg_temp.cli(v_pedro) - v_pedro0 = -7000,
    concat_ws(' / ', pg_temp.cli(v_cli) - v_cli0, pg_temp.cli(v_pedro) - v_pedro0));
  INSERT INTO chk (name, ok, detail) VALUES ('X7 declared collections: Mandy cash 10.000 + MP 6.000, Pedro 5.000 + 2.000, public MP 100.000',
    (SELECT string_agg(split_part(idempotency_key, ':', 3) || '=' || amount, ',' ORDER BY split_part(idempotency_key, ':', 3), amount)
       FROM declared_collection WHERE idempotency_key LIKE 'FERIA:' || v_c1 || ':%') = 'CEF=5000.00,CMP=2000.00,PMP=100000.00,VEF=10000.00,VMP=6000.00',
    (SELECT string_agg(split_part(idempotency_key, ':', 3) || '=' || amount, ',') FROM declared_collection WHERE idempotency_key LIKE 'FERIA:' || v_c1 || ':%'));
  INSERT INTO chk (name, ok, detail) SELECT 'X8 P&L of the day: ventas al dinero real 203.000 + clientes 36.000 − gasto 3.000; no −9.000 difference',
    (SELECT sum(signed_amount) FROM pnl_line_item WHERE business_date = v_d) - v_pnl0 = 236000
    AND NOT EXISTS (SELECT 1 FROM pnl_line_item WHERE bucket = 'DIFERENCIA_CAJA' AND source_entity_type = 'feria_cierre' AND signed_amount = -9000),
    (SELECT string_agg(bucket || ':' || signed_amount, ', ') FROM pnl_line_item WHERE business_date = v_d AND source_entity_type = 'feria_cierre');
  r := feria_reporte(v_d, v_d);
  INSERT INTO chk (name, ok, detail) SELECT 'X9 report: Grande importe = its real lines + 26.000 of clients; average below the Minorista 6.000',
    (x->>'vendido')::numeric = 29 AND (x->>'importe')::numeric = CASE WHEN v_155 THEN 26000 ELSE (SELECT sum((l->>'subtotal')::numeric) FROM feria_cierre c, jsonb_array_elements(c.resumen->'lineas_reales') l
                                                                   WHERE c.id = v_c1 AND l->>'producto_id' = v_A::text) + 26000 END
    AND (x->>'precio_promedio')::numeric < 6000, x::text
    FROM jsonb_array_elements(r->'productos') x WHERE x->>'producto_id' = v_A::text;
  r := feria_sesiones(NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'X10 feria_sesiones: total vendido = real + clientes', (x->'cierre'->>'total_vendido')::numeric = v_real + 36000, x->>'cierre'
    FROM jsonb_array_elements(r) x WHERE (x->>'id')::uuid = v_s;

  -- reopen: everything back
  r := feria_reabrir(v_s, 'faltó contar un maple');
  INSERT INTO chk (name, ok, detail) VALUES ('R1 reopened: cash account, CONSUMIDOR FINAL, Mandy and Pedro back; orders CANCELLED; declared reversed',
    pg_temp.bal('cash') = v_cash0 AND pg_temp.cli(v_cf) = v_cf0 AND pg_temp.cli(v_cli) = v_cli0 AND pg_temp.cli(v_pedro) = v_pedro0
    AND NOT EXISTS (SELECT 1 FROM pedidos WHERE sales_session_id = v_s AND estado <> 'CANCELLED')
    AND NOT EXISTS (SELECT 1 FROM declared_collection d WHERE d.idempotency_key LIKE 'FERIA:' || v_c1 || ':%'
                     AND NOT EXISTS (SELECT 1 FROM declared_collection_reversal x WHERE x.declared_collection_id = d.id)),
    concat_ws(' / ', pg_temp.bal('cash') - v_cash0, pg_temp.cli(v_cf) - v_cf0, pg_temp.cli(v_cli) - v_cli0, pg_temp.cli(v_pedro) - v_pedro0));
  INSERT INTO chk (name, ok, detail) SELECT 'R2 P&L of the day back to before the closing', coalesce(sum(signed_amount), 0) = v_pnl0,
    (SELECT string_agg(bucket || ':' || source_entity_type || ':' || signed_amount, ', ') FROM pnl_line_item WHERE business_date = v_d)
    FROM pnl_line_item WHERE business_date = v_d;
  -- close again, one more Grande sold and 6.000 more cash
  v_cierre := feria_cerrar(v_s, jsonb_build_object(v_A, 9, v_B, 5), 131000, 10000, pg_temp.c('cash')::uuid, 'T0154-CLOSE-2');
  v_c2 := (v_cierre->>'cierre_id')::uuid;
  INSERT INTO chk (name, ok, detail) SELECT 'R3 closed again: teórico 218.000, real 209.000, faltante −9.000; cash +121.000; CONSUMIDOR FINAL at zero',
    c.esperado = 218000 AND c.diferencia = -9000 AND pg_temp.bal('cash') - v_cash0 = 121000 AND pg_temp.cli(v_cf) = v_cf0
    AND (SELECT count(*) FROM feria_cierre WHERE sales_session_id = v_s AND estado = 'VIGENTE') = 1,
    concat_ws(' / ', c.esperado, c.diferencia, pg_temp.bal('cash') - v_cash0, pg_temp.cli(v_cf) - v_cf0) FROM feria_cierre c WHERE c.id = v_c2;

  -- no public money at all: the whole cash short is a cash adjustment, nothing sold to the public in money
  r := feria_abrir(v_d + 1, NULL, jsonb_build_array(jsonb_build_object('producto_id', v_A, 'cargado', 2)), NULL, 'T0154-OPEN-2');   -- another day: no MP
  v_cash0 := pg_temp.bal('cash'); v_cf0 := pg_temp.cli(v_cf);
  v_cierre := feria_cerrar((r->>'sales_session_id')::uuid, '{}', 0, 500, pg_temp.c('cash')::uuid, 'T0154-CLOSE-3');
  INSERT INTO chk (name, ok, detail) SELECT 'Z1 nothing came back but the cambio was lost: no public order, cash −500 by adjustment, CONSUMIDOR FINAL at zero',
    c.public_pedido_id IS NULL AND c.ajuste = -500 AND pg_temp.bal('cash') - v_cash0 = -500 AND pg_temp.cli(v_cf) = v_cf0,
    concat_ws(' / ', c.public_pedido_id, c.ajuste, pg_temp.bal('cash') - v_cash0, pg_temp.cli(v_cf) - v_cf0)
    FROM feria_cierre c WHERE c.id = (v_cierre->>'cierre_id')::uuid;
END $t$;

INSERT INTO chk (name, ok, detail) SELECT 'privileges: ' || p.oid::regprocedure::text || ' DEFINER, owner postgres, EXECUTE authenticated only',
  p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('feria_cargar_cobro', 'feria_saldo_cliente');
INSERT INTO chk (name, ok, detail) SELECT 'table feria_cobro: RLS, SELECT only, one ADMIN policy',
  c.relrowsecurity AND has_table_privilege('authenticated', c.oid, 'SELECT') AND NOT has_table_privilege('authenticated', c.oid, 'INSERT')
  AND NOT has_table_privilege('anon', c.oid, 'SELECT') AND (SELECT count(*) FROM pg_policy pol WHERE pol.polrelid = c.oid) = 1, ''
  FROM pg_class c WHERE c.oid = 'public.feria_cobro'::regclass;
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
