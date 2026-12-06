#!/usr/bin/env node
/**
 * 0151 — report_sales_line with the final price (IVA included on Factura A), void_delivered_order and undeliver_order
 * (owner 2026-12-06). LOCAL DATABASE ONLY (e.g. postgres); one transaction, rolled back; 0151 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/pedidos_0151.test.mjs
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
const FILE = '0151_ventas_anular_deshacer_entrega.sql';
const cp = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'sh', '-c', `cat > /tmp/${FILE}`],
  { input: readFileSync(resolve('supabase/target-migrations', FILE), 'utf8'), encoding: 'utf8' });
if (cp.status !== 0) { console.error(cp.stderr); process.exit(2); }

const sql = String.raw`\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0151')) AS has_0151 \gset
\if :has_0151
\else
\i /tmp/${FILE}
\endif
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
CREATE TEMP TABLE ctx (k TEXT PRIMARY KEY, v TEXT);
INSERT INTO ctx VALUES
  ('admin', (SELECT id::text FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1)),
  ('oper',  (SELECT id::text FROM perfiles WHERE rol_type::text = 'OPERATOR' AND activo ORDER BY id LIMIT 1)),
  ('prod',  (SELECT id::text FROM products WHERE activo AND product_type::text <> 'INPUT' AND nombre NOT LIKE 'Venta Feria%' ORDER BY nombre LIMIT 1)),
  ('cash',  (SELECT id::text FROM financial_account WHERE activo AND account_type::text = 'CASH' ORDER BY nombre LIMIT 1));
WITH x AS (INSERT INTO clients (nombre, activo, fiscal_id) VALUES ('T0151 cliente', true, '20-12345678-6') RETURNING id) INSERT INTO ctx SELECT 'client', id::text FROM x;

CREATE FUNCTION pg_temp.as_user(p TEXT) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.jwt.claim.sub', (SELECT v FROM ctx WHERE k = p), true),
         set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM ctx WHERE k = p), 'role', 'authenticated')::text, true);
$f$;
-- a delivered order of the test client: one line qty × price, Factura A or not (as ADMIN)
CREATE FUNCTION pg_temp.mk(p_fa BOOLEAN, p_qty NUMERIC, p_price NUMERIC) RETURNS UUID LANGUAGE plpgsql AS $f$
DECLARE o UUID;
BEGIN
  PERFORM pg_temp.as_user('admin');
  INSERT INTO pedidos (cliente_id, created_by, factura_a) VALUES ((SELECT v FROM ctx WHERE k = 'client')::uuid, (SELECT v FROM ctx WHERE k = 'admin')::uuid, p_fa) RETURNING id INTO o;
  INSERT INTO pedido_lineas (pedido_id, producto_id, cantidad, precio_unitario, producto_nombre, created_by)
  VALUES (o, (SELECT v FROM ctx WHERE k = 'prod')::uuid, p_qty, p_price, 'T0151', (SELECT v FROM ctx WHERE k = 'admin')::uuid);
  PERFORM deliver_order(o, now(), NULL);
  RETURN o;
END $f$;
CREATE FUNCTION pg_temp.ledger(o UUID) RETURNS NUMERIC LANGUAGE sql AS $f$
  SELECT coalesce(sum(signed_amount), 0) FROM client_ledger WHERE source_entity_type = 'pedido' AND source_entity_id = o::text;
$f$;
CREATE FUNCTION pg_temp.err(q TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
BEGIN EXECUTE q; RETURN 'NO_ERROR'; EXCEPTION WHEN others THEN RETURN SQLERRM; END $f$;

DO $t$
DECLARE o UUID; o2 UUID; e TEXT; r JSONB; v_cli UUID := (SELECT v FROM ctx WHERE k = 'client')::uuid; v_bal NUMERIC; v_doc UUID; n INT;
        v_by UUID; v_prod UUID := (SELECT v FROM ctx WHERE k = 'prod')::uuid;
BEGIN
  -- V1 / V2: the view
  o := pg_temp.mk(true, 3, 1000);
  PERFORM pg_temp.as_user('admin');
  INSERT INTO chk (name, ok, detail) SELECT 'V1 Factura A line: precio_final 1210, subtotal_final 3630, factura_a, canal PEDIDO',
    precio_final = 1210 AND subtotal_final = 3630 AND factura_a AND canal = 'PEDIDO', row_to_json(s)::text FROM report_sales_line s WHERE pedido_id = o;
  o2 := pg_temp.mk(false, 2, 950);
  PERFORM pg_temp.as_user('admin');
  INSERT INTO chk (name, ok, detail) SELECT 'V1 plain line: final = original',
    precio_final = 950 AND subtotal_final = 1900 AND NOT factura_a AND canal = 'PEDIDO', row_to_json(s)::text FROM report_sales_line s WHERE pedido_id = o2;
  INSERT INTO chk (name, ok, detail) SELECT 'V1 a Feria aggregated sale: canal FERIA', bool_and(canal = 'FERIA'), count(*)::text
    FROM report_sales_line WHERE is_aggregated_retail OR sales_session_id IS NOT NULL HAVING count(*) > 0
    UNION ALL SELECT 'V1 a Feria aggregated sale: canal FERIA (no Feria sale in this copy)', true, 'skipped'
    WHERE NOT EXISTS (SELECT 1 FROM report_sales_line WHERE is_aggregated_retail OR sales_session_id IS NOT NULL);
  SELECT count(*) INTO n FROM information_schema.columns c
   WHERE c.table_name = 'report_sales_line' AND (c.ordinal_position, c.column_name, c.data_type) IN (
     (1,'business_date','date'),(2,'period','date'),(3,'pedido_id','uuid'),(4,'numero_pedido','bigint'),(5,'cliente_id','uuid'),
     (6,'cliente_nombre','text'),(7,'pedido_linea_id','uuid'),(8,'producto_id','uuid'),(9,'producto_nombre','character varying'),
     (10,'cantidad','numeric'),(11,'precio_unitario','numeric'),(12,'subtotal','numeric'),(13,'sales_session_id','uuid'),(14,'is_aggregated_retail','boolean'),
     (15,'factura_a','boolean'),(16,'canal','text'),(17,'precio_final','numeric'),(18,'subtotal_final','numeric'));
  INSERT INTO chk (name, ok, detail) VALUES ('V2 the 14 previous columns unchanged, 4 new at the end', n = 18, n::text);

  -- A: guards
  PERFORM pg_temp.as_user('oper');
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o2, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('A1 OPERATOR cannot void', e LIKE 'FORBIDDEN%', e);
  e := pg_temp.err(format('SELECT undeliver_order(%L, %L)', o2, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('A1 OPERATOR cannot undeliver', e LIKE 'FORBIDDEN%', e);
  PERFORM pg_temp.as_user('admin');
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o2, '  '));
  INSERT INTO chk (name, ok, detail) VALUES ('A2 blank reason → REASON_REQUIRED', e LIKE 'REASON_REQUIRED%', e);
  INSERT INTO pedidos (cliente_id, created_by) VALUES (v_cli, (SELECT v FROM ctx WHERE k = 'admin')::uuid) RETURNING id INTO v_doc;
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', v_doc, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('A3 PENDING order → ORDER_NOT_DELIVERED', e LIKE 'ORDER_NOT_DELIVERED%', e);

  -- B1: annul a plain delivered order
  SELECT delivered_by INTO v_by FROM pedidos WHERE id = o2;
  r := void_delivered_order(o2, 'cargado duplicado');
  INSERT INTO chk (name, ok, detail) SELECT 'B1 annulled: CANCELLED, voided_by / void_reason, delivered_by kept, result',
    p.estado = 'CANCELLED' AND p.voided_by = (SELECT v FROM ctx WHERE k = 'admin')::uuid AND p.void_reason = 'cargado duplicado'
    AND p.delivered_by IS NOT DISTINCT FROM v_by AND p.delivered_date IS NOT NULL AND (r ->> 'reversed')::numeric = 1900
    AND (r ->> 'fiscal_document_removed')::boolean = false, r::text FROM pedidos p WHERE p.id = o2;
  INSERT INTO chk (name, ok, detail) VALUES ('B1 order ledger nets to 0', pg_temp.ledger(o2) = 0, pg_temp.ledger(o2)::text);
  INSERT INTO chk (name, ok, detail) VALUES ('B1 out of report_sales_line and pnl_line_item',
    NOT EXISTS (SELECT 1 FROM report_sales_line WHERE pedido_id = o2)
    AND NOT EXISTS (SELECT 1 FROM pnl_line_item WHERE source_entity_id = o2::text), '');
  INSERT INTO chk (name, ok, detail) SELECT 'B1 audit VOID_DELIVERED_ORDER', count(*) = 1, count(*)::text
    FROM audit_events WHERE entity_id = o2::text AND action = 'VOID_DELIVERED_ORDER';

  -- D1: twice
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o2, 'otra vez'));
  INSERT INTO chk (name, ok, detail) SELECT 'D1 second void → ORDER_NOT_DELIVERED, one REVERSAL',
    e LIKE 'ORDER_NOT_DELIVERED%' AND count(*) = 1, e || ' / ' || count(*)
    FROM client_ledger WHERE source_entity_id = o2::text AND movement_type = 'REVERSAL';

  -- B2: a collection already received stays; the client ends with a credit balance
  o2 := pg_temp.mk(false, 1, 500);
  PERFORM pg_temp.as_user('admin');
  PERFORM register_collection(v_cli, 500, 'CASH', 'T0151-B2', current_date, (SELECT v FROM ctx WHERE k = 'cash')::uuid);
  SELECT coalesce(sum(signed_amount), 0) INTO v_bal FROM client_ledger WHERE cliente_id = v_cli;
  PERFORM void_delivered_order(o2, 'duplicado');
  INSERT INTO chk (name, ok, detail) SELECT 'B2 collection kept; client balance moves by −500',
    coalesce(sum(signed_amount), 0) = v_bal - 500 AND EXISTS (SELECT 1 FROM client_ledger WHERE cliente_id = v_cli AND movement_type = 'COLLECTION'),
    v_bal::text || ' → ' || coalesce(sum(signed_amount), 0) FROM client_ledger WHERE cliente_id = v_cli;

  -- B3: a rectified order reverses its CURRENT total
  o2 := pg_temp.mk(false, 4, 1000);
  PERFORM pg_temp.as_user('admin');
  PERFORM rectify_delivered_order(o2, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 5, 'precio_unitario', 1100)), 'ajuste');
  r := void_delivered_order(o2, 'duplicado');
  INSERT INTO chk (name, ok, detail) VALUES ('B3 rectified: reversed = current total 5500, ledger 0',
    (r ->> 'reversed')::numeric = 5500 AND pg_temp.ledger(o2) = 0, r::text);

  -- C1: unnumbered Factura A removed (o = Factura A 3 × 1000)
  SELECT id INTO v_doc FROM fiscal_document WHERE pedido_id = o;
  r := void_delivered_order(o, 'duplicado');
  INSERT INTO chk (name, ok, detail) VALUES ('C1 unnumbered Factura A removed, reversed 3630, audit keeps it (with its attached files)',
    NOT EXISTS (SELECT 1 FROM fiscal_document WHERE id = v_doc) AND NOT EXISTS (SELECT 1 FROM fiscal_document_component WHERE fiscal_document_id = v_doc)
    AND (r ->> 'reversed')::numeric = 3630 AND (r ->> 'fiscal_document_removed')::boolean AND pg_temp.ledger(o) = 0
    AND EXISTS (SELECT 1 FROM audit_events WHERE entity_id = o::text AND action = 'VOID_DELIVERED_ORDER' AND before_values -> 'fiscal_document' ->> 'id' = v_doc::text
                AND jsonb_typeof(before_values -> 'files') = 'array'),
    r::text);

  -- C2: numbered Factura A refused, nothing changes
  o := pg_temp.mk(true, 1, 1000);
  PERFORM pg_temp.as_user('admin');
  PERFORM set_sale_invoice_number(o, '00001-00009151');
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o, 'x'));
  INSERT INTO chk (name, ok, detail) SELECT 'C2 numbered Factura A → SALE_INVOICE_ISSUED, nothing changes',
    e LIKE 'SALE_INVOICE_ISSUED%' AND p.estado = 'DELIVERED' AND pg_temp.ledger(o) = 1210, e FROM pedidos p WHERE p.id = o;
  e := pg_temp.err(format('SELECT undeliver_order(%L, %L)', o, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('C2 numbered Factura A → undeliver refused too', e LIKE 'SALE_INVOICE_ISSUED%', e);

  -- C3: an unnumbered Factura A with a credit note → FISCAL_DOCUMENT_HAS_CREDIT_NOTE (not a raw FK error), nothing changes
  o := pg_temp.mk(true, 1, 1000);
  PERFORM pg_temp.as_user('admin');
  SELECT id INTO v_doc FROM fiscal_document WHERE pedido_id = o;
  PERFORM register_sale_credit_note(v_doc, current_date, date_trunc('month', current_date)::date, '00001-00009152', 1210, 'nc test');
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o, 'x'));
  INSERT INTO chk (name, ok, detail) SELECT 'C3 Factura A with a credit note → FISCAL_DOCUMENT_HAS_CREDIT_NOTE, nothing changes',
    e LIKE 'FISCAL_DOCUMENT_HAS_CREDIT_NOTE%' AND p.estado = 'DELIVERED' AND pg_temp.ledger(o) = 1210, e FROM pedidos p WHERE p.id = o;

  -- D3: an aggregated retail (Feria) order is refused
  SELECT id INTO o FROM pedidos WHERE estado = 'DELIVERED' AND (sales_session_id IS NOT NULL OR is_aggregated_retail) LIMIT 1;
  IF o IS NULL THEN
    INSERT INTO chk (name, ok, detail) VALUES ('D3 Feria / aggregated retail → ORDER_LINKED (no Feria order in this copy)', true, 'skipped');
  ELSE
    e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o, 'x'));
    INSERT INTO chk (name, ok, detail) VALUES ('D3 Feria / aggregated retail → ORDER_LINKED', e LIKE 'ORDER_LINKED%', e);
  END IF;

  -- U1: back to pending
  o := pg_temp.mk(false, 2, 700);
  PERFORM pg_temp.as_user('admin');
  r := undeliver_order(o, 'marcado por error');
  INSERT INTO chk (name, ok, detail) SELECT 'U1 undeliver: PENDING, delivered_* / delivered_by NULL, ledger 0, audit',
    p.estado = 'PENDING' AND p.delivered_at IS NULL AND p.delivered_date IS NULL AND p.delivered_by IS NULL AND p.voided_by IS NULL
    AND pg_temp.ledger(o) = 0 AND (r ->> 'reversed')::numeric = 1400
    AND EXISTS (SELECT 1 FROM audit_events WHERE entity_id = o::text AND action = 'UNDELIVER_ORDER'), r::text FROM pedidos p WHERE p.id = o;
  -- U4: the responsible stays immutable otherwise
  e := pg_temp.err(format('UPDATE pedidos SET delivered_by = %L WHERE id = %L', (SELECT v FROM ctx WHERE k = 'oper'), o));
  INSERT INTO chk (name, ok, detail) VALUES ('U4 a direct delivered_by write is still refused', e LIKE 'DELIVERED_BY_IMMUTABLE%', e);
  -- delivered again: the ledger holds the total once
  PERFORM deliver_order(o, now(), NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'U1 delivered again: DELIVERED, ledger = 1400 once',
    p.estado = 'DELIVERED' AND pg_temp.ledger(o) = 1400 AND p.delivered_by IS NOT NULL, pg_temp.ledger(o)::text FROM pedidos p WHERE p.id = o;

  -- U2: rectified → ORDER_RECTIFIED
  PERFORM rectify_delivered_order(o, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 3, 'precio_unitario', 700)), 'ajuste');
  e := pg_temp.err(format('SELECT undeliver_order(%L, %L)', o, 'x'));
  INSERT INTO chk (name, ok, detail) VALUES ('U2 rectified → ORDER_RECTIFIED', e LIKE 'ORDER_RECTIFIED%', e);

  -- U3: Factura A without number → undeliver → deliver again: a new invoice, ledger with IVA once
  o := pg_temp.mk(true, 2, 1000);
  PERFORM pg_temp.as_user('admin');
  SELECT id INTO v_doc FROM fiscal_document WHERE pedido_id = o;
  PERFORM undeliver_order(o, 'marcado por error');
  INSERT INTO chk (name, ok, detail) SELECT 'U3 undeliver removes the unnumbered invoice, factura_a kept',
    NOT EXISTS (SELECT 1 FROM fiscal_document WHERE pedido_id = o) AND p.factura_a, '' FROM pedidos p WHERE p.id = o;
  PERFORM deliver_order(o, now(), NULL);
  INSERT INTO chk (name, ok, detail) SELECT 'U3 delivered again: a new invoice, ledger 2420 once',
    count(*) = 1 AND bool_and(f.id <> v_doc) AND pg_temp.ledger(o) = 2420, count(*) || ' / ' || pg_temp.ledger(o)
    FROM fiscal_document f WHERE f.pedido_id = o;

  -- E1: cancel_order still refuses a delivered order
  e := pg_temp.err(format('SELECT cancel_order(%L, now(), NULL)', o));
  INSERT INTO chk (name, ok, detail) VALUES ('E1 cancel_order on DELIVERED → ONLY_PENDING_CAN_CANCEL', e LIKE 'ONLY_PENDING_CAN_CANCEL%', e);

  -- D2: closed delivery period
  UPDATE management_period SET status = 'CLOSED', closed_at = now() WHERE periodo_fecha = date_trunc('month', current_date)::date;
  e := pg_temp.err(format('SELECT void_delivered_order(%L, %L)', o, 'x'));
  INSERT INTO chk (name, ok, detail) SELECT 'D2 closed period → refused, nothing changes', e <> 'NO_ERROR' AND p.estado = 'DELIVERED', e FROM pedidos p WHERE p.id = o;
  UPDATE management_period SET status = 'OPEN', closed_at = NULL WHERE periodo_fecha = date_trunc('month', current_date)::date;
END $t$;

-- privileges
INSERT INTO chk (name, ok, detail) SELECT 'privileges: ' || p.oid::regprocedure::text || ' DEFINER, owner postgres, EXECUTE authenticated only',
  p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.oid IN ('public.void_delivered_order(uuid,text)'::regprocedure, 'public.undeliver_order(uuid,text)'::regprocedure);
INSERT INTO chk (name, ok, detail) SELECT 'pedido_revert_delivery: internal, no API EXECUTE',
  NOT p.prosecdef AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.oid = 'public.pedido_revert_delivery(pedidos,text)'::regprocedure;
SELECT 'R|' || CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END || '|' || name || CASE WHEN ok THEN '' ELSE ' :: ' || coalesce(detail, '') END FROM chk ORDER BY n;
ROLLBACK;
`;
const r = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'psql', '-U', 'postgres', '-d', DB, '-X', '-q', '-t', '-A', '-f', '-'], { input: sql, encoding: 'utf8', maxBuffer: 1 << 26 });
const out = (r.stdout || '') + (r.stderr || '');
const lines = out.split('\n').filter((l) => l.startsWith('R|'));
for (const l of lines) console.log(l.slice(2).replace(/^PASS\|/, '  PASS  ').replace(/^FAIL\|/, '  FAIL  '));
const fail = lines.filter((l) => l.startsWith('R|FAIL')).length;
if (!lines.length || /ERROR/.test(out)) { console.log(out.split('\n').filter((l) => /ERROR|psql:/.test(l)).join('\n')); }
console.log(`${lines.length - fail} PASS, ${fail} FAIL`);
process.exit(lines.length && !fail && !/ERROR/.test(out) ? 0 : 1);
