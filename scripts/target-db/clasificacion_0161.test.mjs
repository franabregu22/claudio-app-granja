#!/usr/bin/env node
/**
 * 0161 — clasificación «Cachados» (owner 2026-12-15): huevos rotos que se pueden usar todavía — a grade without weight, counted in
 * units, like Descarte / Sucios.
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0161 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/clasificacion_0161.test.mjs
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

const FILE = '0161_clasificacion_cachados.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0161-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0161-0000-0000-00000000000b';

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0161')) AS has_0161 \\gset
\\if :has_0161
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cls-0161-admin@test.local', 'ADMIN'), ('${OPER}', 'cls-0161-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

const line = (n, q, u) => `jsonb_build_object('classification_grade_id', (SELECT id FROM classification_grade WHERE nombre = '${n}'), 'quantity', ${q}, 'unit', '${u}')`;
const lines = (...ls) => `jsonb_build_array(${ls.join(', ')})`;
const reg = (key, ls) => `SELECT register_classification('${key}'::uuid, '2030-11-12'::date, ${lines(...ls)}, NULL, NULL)::text`;
const K1 = 'cccccccc-0161-0000-0000-000000000001';
const SES = `(SELECT id FROM classification WHERE idempotency_key = '${K1}')`;

// ── Cachados ─────────────────────────────────────────────────────────────────
expect('A-1 Cachados is a grade, active, without weight (classification_unit_factor), next to Descarte / Sucios',
  ADM(`SELECT string_agg(nombre || ':' || activo || ':' || con_peso, ' ' ORDER BY nombre) FROM classification_unit_factor WHERE NOT con_peso`),
  'OK:Cachados:true:false Descarte:true:false Rotos:false:false Sucios:true:false');
expect('A-2 the weight grades are still N1 / N2 / N3 / XL (30/180, XL 20/120)',
  ADM(`SELECT string_agg(nombre || ':' || huevos_por_maple || ':' || huevos_por_caja, ' ' ORDER BY nombre) FROM classification_unit_factor WHERE con_peso`),
  'OK:N1:30:180 N2:30:180 N3:30:180 XL:20:120');
expect('A-3 OPERATOR records Cachados in units with the rest of the session (N1 1 caja + Cachados 12 + Descarte 3 = 195)',
  OPE(reg(K1, [line('N1', 1, 'CAJA'), line('Cachados', 12, 'UNIDAD'), line('Descarte', 3, 'UNIDAD')]), 'k1'),
  'OK:{"line_count": 3, "total_quantity": 195, %');
expect('A-4 the day report shows Cachados under its own name',
  ADM(`SELECT string_agg(grade_nombre || '=' || quantity, ',' ORDER BY grade_nombre) FROM report_classification_day WHERE business_date = '2030-11-12'`),
  'OK:Cachados=12,Descarte=3,N1=180');
expect('A-5 the active grades a new session offers: 7 (Rotos stays inactive)',
  OPE(`SELECT count(*) FILTER (WHERE activo) || '|' || count(*) FROM classification_unit_factor`), 'OK:7|8');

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
