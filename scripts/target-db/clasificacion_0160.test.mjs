#!/usr/bin/env node
/**
 * 0160 — clasificación en cajas, maples y unidades (owner 2026-12-15): a session may carry the same grade once per unit
 * (2 cajas + 1 maple + 3 unidades of N1 = 393); CAJA = 6 maples (180, XL 120); the backend converts (ADR-012); Descarte / Sucios
 * in units; classification_unit_factor gives the screen the factors.
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0160 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/clasificacion_0160.test.mjs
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

const FILE = '0160_clasificacion_cajas_maples_unidades.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0160-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0160-0000-0000-00000000000b';

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0160')) AS has_0160 \\gset
\\if :has_0160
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cls-0160-admin@test.local', 'ADMIN'), ('${OPER}', 'cls-0160-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

const line = (n, q, u) => `jsonb_build_object('classification_grade_id', (SELECT id FROM classification_grade WHERE nombre = '${n}'), 'quantity', ${q}, 'unit', '${u}')`;
const lines = (...ls) => `jsonb_build_array(${ls.join(', ')})`;
const reg = (key, ls) => `SELECT register_classification('${key}'::uuid, '2030-11-12'::date, ${lines(...ls)}, NULL, NULL)::text`;
const K1 = 'cccccccc-0160-0000-0000-000000000001';
const SES = `(SELECT id FROM classification WHERE idempotency_key = '${K1}')`;

// ── A. one session: N1 2 cajas + 1 maple + 3 u; XL 1 caja + 1 maple + 2 u; Descarte 5 u; Sucios 7 u ─────────
expect('A-1 N1 2 cajas + 1 maple + 3 unidades, XL 1 caja + 1 maple + 2, Descarte 5, Sucios 7 → 8 lines, 547 eggs',
  OPE(reg(K1, [line('N1', 2, 'CAJA'), line('N1', 1, 'MAPLE'), line('N1', 3, 'UNIDAD'), line('XL', 1, 'CAJA'), line('XL', 1, 'MAPLE'),
    line('XL', 2, 'UNIDAD'), line('Descarte', 5, 'UNIDAD'), line('Sucios', 7, 'UNIDAD')]), 'k1'),
  'OK:{"line_count": 8, "total_quantity": 547, "classification_id": "%"}');
expect('A-2 each line keeps what was typed and its eggs (N1: CAJA 2=360, MAPLE 1=30, UNIDAD 3=3)',
  `(SELECT string_agg(l.entered_unit || ' ' || l.entered_quantity || '=' || l.quantity, ', ' ORDER BY l.quantity DESC)
      FROM classification_line l JOIN classification_grade g ON g.id = l.classification_grade_id WHERE l.classification_id = ${SES} AND g.nombre = 'N1')`,
  'CAJA 2=360, MAPLE 1=30, UNIDAD 3=3');
expect('A-3 XL: CAJA 1=120, MAPLE 1=20, UNIDAD 2=2',
  `(SELECT string_agg(l.entered_unit || ' ' || l.entered_quantity || '=' || l.quantity, ', ' ORDER BY l.quantity DESC)
      FROM classification_line l JOIN classification_grade g ON g.id = l.classification_grade_id WHERE l.classification_id = ${SES} AND g.nombre = 'XL')`,
  'CAJA 1=120, MAPLE 1=20, UNIDAD 2=2');
expect('A-4 the day report sums the eggs by grade (N1 393, XL 142, Descarte 5, Sucios 7; day 547)',
  ADM(`SELECT string_agg(grade_nombre || '=' || quantity, ',' ORDER BY grade_nombre) || ' day ' || max(day_total) FROM report_classification_day WHERE business_date = '2030-11-12'`),
  'OK:Descarte=5,N1=393,Sucios=7,XL=142 day 547');
expect('A-5 the same grade twice in the same unit is refused',
  OPE(reg('cccccccc-0160-0000-0000-000000000002', [line('N2', 1, 'CAJA'), line('N2', 2, 'CAJA')])), 'ERR:DUPLICATE_GRADE_IN_SESSION%');
expect('A-6 an unknown unit is refused',
  OPE(reg('cccccccc-0160-0000-0000-000000000003', [line('N2', 1, 'BOLSA')])), 'ERR:INVALID_UNIT: BOLSA');
expect('A-7 N2 / N3 boxes hold 180 (1 caja N2 + 1 caja N3 = 360)',
  OPE(reg('cccccccc-0160-0000-0000-000000000004', [line('N2', 1, 'CAJA'), line('N3', 1, 'CAJA')])), 'OK:{"line_count": 2, "total_quantity": 360, %');
expect('A-8 a maple (0063) still holds 30 / XL 20 (2 maples N1 + 2 maples XL = 100)',
  OPE(reg('cccccccc-0160-0000-0000-000000000005', [line('N1', 2, 'MAPLE'), line('XL', 2, 'MAPLE')])), 'OK:{"line_count": 2, "total_quantity": 100, %');

// ── B. rectification with boxes ─────────────────────────────────────────────
expect('B-1 rectifying the session with N1 3 cajas + 0 maples + 1 unidad and Sucios 2 → 543 eggs',
  OPE(`SELECT rectify_classification('cccccccc-0160-0000-0000-0000000000b1'::uuid, ${SES}, ${lines(line('N1', 3, 'CAJA'), line('N1', 1, 'UNIDAD'), line('Sucios', 2, 'UNIDAD'))}, 'conté mal')::text`),
  'OK:{%"total_quantity": 543, %');
expect('B-2 the rectified version repeats a grade+unit → refused',
  OPE(`SELECT rectify_classification('cccccccc-0160-0000-0000-0000000000b2'::uuid, (SELECT id FROM classification WHERE idempotency_key = 'cccccccc-0160-0000-0000-0000000000b1')::uuid, ${lines(line('N1', 1, 'MAPLE'), line('N1', 1, 'MAPLE'))}, 'x')::text`),
  'ERR:DUPLICATE_GRADE_IN_SESSION%');
expect('B-3 the day report uses the current version (N1 541, Sucios 2, +360 +100 of A-7/A-8)',
  ADM(`SELECT string_agg(grade_nombre || '=' || quantity, ',' ORDER BY grade_nombre) || ' day ' || max(day_total) FROM report_classification_day WHERE business_date = '2030-11-12'`),
  'OK:N1=601,N2=180,N3=180,Sucios=2,XL=40 day 1003');

// ── C. the factors the screen reads ──────────────────────────────────────────
expect('C-1 classification_unit_factor (ADMIN): every grade, maple / box eggs and weight grade',
  ADM(`SELECT string_agg(nombre || ':' || con_peso || ':' || huevos_por_maple || ':' || huevos_por_caja, ' ' ORDER BY nombre) FROM classification_unit_factor`),
  'OK:Descarte:false:30:180 N1:true:30:180 N2:true:30:180 N3:true:30:180 Rotos:false:30:180 Sucios:false:30:180 XL:true:20:120');
expect('C-2 OPERATOR reads the factors (the screen keeps the active grades)',
  OPE(`SELECT string_agg(nombre, ',' ORDER BY nombre) FROM classification_unit_factor`), 'OK:Descarte,N1,N2,N3,Rotos,Sucios,XL');
expect('C-3 anon cannot read the factors', as('anon', null, `SELECT count(*)::text FROM classification_unit_factor`), 'ERR:permission denied%');
expect('C-4 classification_unit_eggs is the one conversion (N2 CAJA 180, XL CAJA 120, XL MAPLE 20, N1 UNIDAD 1)',
  `(SELECT classification_unit_eggs('N2','CAJA') || ',' || classification_unit_eggs('XL','CAJA') || ',' || classification_unit_eggs('XL','MAPLE') || ',' || classification_unit_eggs('N1','UNIDAD'))`,
  '180,120,20,1');
expect('C-5 the old one-line-per-grade key is gone; the key is (classification, grade, unit)',
  `(SELECT string_agg(conname, ',') FROM pg_constraint WHERE conrelid = 'classification_line'::regclass AND contype = 'u')`,
  'classification_line_classification_grade_unit_key');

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
