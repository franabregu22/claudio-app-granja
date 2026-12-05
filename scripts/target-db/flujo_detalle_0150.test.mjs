#!/usr/bin/env node
/**
 * 0150 — Caja → Flujo de caja: fin_cash_flow_detail lists exactly the operations of each cell (owner 2026-12-05, option B), and
 * wa.confirm_withdrawal names the socio and the account. LOCAL DATABASE ONLY (best on a copy with real data, e.g. erp_t0150g);
 * one transaction, rolled back; 0150 applied inside it when not in the ledger.
 *
 * Every cell of fin_cash_flow (months and weeks, the last 18 months) — each subcategory, each group, each tipo total — must equal
 * the sum of its detail rows, and every operation with postings in the range must be in exactly one detail row of its tipo
 * (transfers that net to zero excepted, as in fin_cash_flow).
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/erp_t0150g" node scripts/target-db/flujo_detalle_0150.test.mjs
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
const FILE = '0150_flujo_detalle_y_retiro_nombres.sql';
const cp = spawnSync(DOCKER, ['exec', '-i', CLIENT, 'sh', '-c', `cat > /tmp/${FILE}`],
  { input: readFileSync(resolve('supabase/target-migrations', FILE), 'utf8'), encoding: 'utf8' });
if (cp.status !== 0) { console.error(cp.stderr); process.exit(2); }

const sql = String.raw`\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0150')) AS has_0150 \gset
\if :has_0150
\else
\i /tmp/${FILE}
\endif
CREATE TEMP TABLE chk (n SERIAL, name TEXT, ok BOOLEAN, detail TEXT);
GRANT ALL ON chk, chk_n_seq TO authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $t$
DECLARE g TEXT; v_unit TEXT; v_from DATE := (date_trunc('month', current_date) - interval '17 months')::date; v_to DATE := current_date;
        cf JSONB; r RECORD; bad TEXT; n INT; d JSONB; v_cells INT;
BEGIN
  FOREACH g IN ARRAY ARRAY['MONTH', 'WEEK'] LOOP
    v_unit := lower(g);
    IF g = 'WEEK' THEN v_from := date_trunc('week', current_date - 120)::date; END IF;
    cf := fin_cash_flow(v_from, v_to, g);
    bad := NULL; n := 0; v_cells := 0;
    -- every (period, tipo, grupo, sub) row, every (period, tipo, grupo) and every (period, tipo-row) total
    FOR r IN
      WITH x AS (SELECT (e ->> 'period')::date AS period, e ->> 'tipo' AS tipo, e ->> 'grupo' AS grupo, e ->> 'sub' AS sub, (e ->> 'amount')::numeric AS amount
                   FROM jsonb_array_elements(cf -> 'rows') e),
           y AS (SELECT period, CASE WHEN tipo IN ('OTRO', 'AJUSTE') THEN 'OTROS' ELSE tipo END AS t, grupo, sub, amount FROM x)
      SELECT period, t, grupo, coalesce(sub, grupo) AS sub, sum(amount) AS amount FROM y GROUP BY 1, 2, 3, 4
      UNION ALL SELECT period, t, grupo, NULL, sum(amount) FROM y GROUP BY 1, 2, 3
      UNION ALL SELECT period, t, NULL, NULL, sum(amount) FROM y GROUP BY 1, 2
    LOOP
      d := fin_cash_flow_detail(greatest(r.period, v_from), least((r.period + ('1 ' || v_unit)::interval - interval '1 day')::date, v_to), r.t, r.grupo, r.sub);
      v_cells := v_cells + 1;
      IF (d ->> 'total')::numeric <> r.amount
         OR (SELECT coalesce(sum((e ->> 'amount')::numeric), 0) FROM jsonb_array_elements(d -> 'rows') e) <> r.amount
         OR jsonb_array_length(d -> 'rows') <> (d ->> 'count')::int THEN
        n := n + 1; bad := coalesce(bad, '') || format('%s %s %s/%s: flow %s detail %s; ', r.period, r.t, r.grupo, r.sub, r.amount, d ->> 'total');
      END IF;
    END LOOP;
    INSERT INTO chk (name, ok, detail) VALUES (format('%s: every cell (%s checked) = the sum of its detail rows', g, v_cells), n = 0 AND v_cells > 0, left(bad, 900));
  END LOOP;
  -- one month as a whole: every operation with postings is in exactly one detail row (net-zero transfers aside)
  v_from := date_trunc('month', current_date - 40)::date; v_to := (v_from + interval '1 month' - interval '1 day')::date;
  WITH det AS (SELECT (e ->> 'operation_id')::bigint AS id FROM unnest(ARRAY['INGRESO', 'EGRESO', 'OTROS']) t, jsonb_array_elements(fin_cash_flow_detail(v_from, v_to, t) -> 'rows') e),
       ops AS (SELECT o.id FROM financial_operation o WHERE o.effective_date BETWEEN v_from AND v_to
                 AND (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id) IS DISTINCT FROM 0
                 AND EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = o.id))
  SELECT count(*) INTO n FROM (SELECT id FROM ops EXCEPT ALL SELECT id FROM det UNION ALL (SELECT id FROM det EXCEPT ALL SELECT id FROM ops)) q;
  INSERT INTO chk (name, ok, detail) VALUES ('a month: each operation with money in exactly one detail row', n = 0, n::text);
  SELECT count(*) INTO n FROM jsonb_array_elements(fin_cash_flow_detail(v_from, v_to, 'EGRESO') -> 'rows') e WHERE e ->> 'concepto' IS NULL OR e ->> 'cuentas' IS NULL;
  INSERT INTO chk (name, ok, detail) VALUES ('every detail row has a concept and its accounts', n = 0, n::text);
  BEGIN PERFORM fin_cash_flow_detail(v_from, v_to, 'TRANSFERENCIA'); INSERT INTO chk (name, ok) VALUES ('an unknown tipo is refused', false);
  EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('an unknown tipo is refused', SQLERRM LIKE 'INVALID_TIPO%', SQLERRM); END;
  BEGIN PERFORM fin_cash_flow_detail(v_to, v_from, 'EGRESO'); INSERT INTO chk (name, ok) VALUES ('a reversed range is refused', false);
  EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('a reversed range is refused', SQLERRM LIKE 'INVALID_RANGE%', SQLERRM); END;
END $t$;
RESET ROLE;
SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text <> 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $t$ BEGIN
  PERFORM fin_cash_flow_detail(current_date - 30, current_date, 'EGRESO'); INSERT INTO chk (name, ok) VALUES ('a non-ADMIN profile is refused', false);
EXCEPTION WHEN others THEN INSERT INTO chk (name, ok, detail) VALUES ('a non-ADMIN profile is refused', SQLERRM LIKE 'FORBIDDEN%' OR SQLERRM LIKE 'NOT_AUTHENTICATED%', SQLERRM); END $t$;
RESET ROLE;
INSERT INTO chk (name, ok, detail) SELECT 'privileges: DEFINER, owner postgres, EXECUTE authenticated only',
  p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), p.oid::regprocedure::text
  FROM pg_proc p WHERE p.oid = 'public.fin_cash_flow_detail(date,date,text,text,text)'::regprocedure;
INSERT INTO chk (name, ok, detail) SELECT 'wa.confirm_withdrawal returns socio_name / account_name; still internal (no API EXECUTE)',
  position('''socio_name''' IN p.prosrc) > 0 AND position('''account_name''' IN p.prosrc) > 0 AND NOT p.prosecdef
  AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'), ''
  FROM pg_proc p WHERE p.oid = 'wa.confirm_withdrawal(bigint,uuid,integer)'::regprocedure;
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
