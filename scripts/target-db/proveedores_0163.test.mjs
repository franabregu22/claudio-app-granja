#!/usr/bin/env node
/**
 * 0163 — proveedores: rubro, varios contactos (nombre, rol, teléfono) e historial de cambios (owner 2026-12-15).
 * Every real change of a supplier or a contact is in audit_events.
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back; 0163 applied inside it when not in the ledger.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/proveedores_0163.test.mjs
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

const FILE = '0163_proveedores_rubro_contactos.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0163-0000-0000-00000000000a';
const OPER = 'aaaaaaaa-0163-0000-0000-00000000000b';

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const ADM = (call, key) => as('authenticated', ADMIN, call, key);
const OPE = (call, key) => as('authenticated', OPER, call, key);

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0163')) AS has_0163 \\gset
\\if :has_0163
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
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'cls-0163-admin@test.local', 'ADMIN'), ('${OPER}', 'cls-0163-oper@test.local', 'OPERATOR');
INSERT INTO management_period (periodo_fecha, status) VALUES ('2030-11-01', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

const SUP = 'cccccccc-0163-0000-0000-0000000000a1';
const AUD = (where) => `(SELECT string_agg(entity_type || ':' || action, ',' ORDER BY id) FROM audit_events WHERE ${where})`;
add(`CREATE TEMP TABLE aud0 AS SELECT coalesce(max(id), 0) AS id FROM audit_events; GRANT SELECT ON aud0 TO authenticated;`);
const NEWAUD = (extra = 'true') => AUD(`id > (SELECT id FROM aud0) AND ${extra}`);

expect('P-1 ADMIN creates a supplier with CUIT and rubro',
  ADM(`INSERT INTO suppliers (id, nombre, fiscal_id, rubro) VALUES ('${SUP}', 'Prov 0163', '30-71530945-5', 'Alimento balanceado') RETURNING rubro`), 'OK:Alimento balanceado');
expect('P-1b the creation is audited (who = the ADMIN)',
  `(SELECT action || '|' || (performed_by = '${ADMIN}') || '|' || (after_values ->> 'rubro') FROM audit_events WHERE entity_type = 'suppliers' AND entity_id = '${SUP}' AND id > (SELECT id FROM aud0))`,
  'CREATE|true|Alimento balanceado');
expect('P-2 a blank rubro is refused', ADM(`UPDATE suppliers SET rubro = '  ' WHERE id = '${SUP}' RETURNING 1`), 'ERR:%check constraint%');
expect('P-3 ADMIN adds two contacts with role and phone',
  ADM(`WITH i AS (INSERT INTO supplier_contact (supplier_id, nombre, rol, telefono) VALUES ('${SUP}', 'Juan', 'Vendedor', '351 555 1234'), ('${SUP}', 'Ana', 'Administración / Cobranzas', NULL) RETURNING 1) SELECT count(*) FROM i`), 'OK:2');
expect('P-3b a contact needs a name', ADM(`INSERT INTO supplier_contact (supplier_id, nombre) VALUES ('${SUP}', ' ') RETURNING 1`), 'ERR:%check constraint%');
expect('P-4 ADMIN updates a contact phone', ADM(`UPDATE supplier_contact SET telefono = '351 999 0000', updated_at = now() WHERE supplier_id = '${SUP}' AND nombre = 'Juan' RETURNING telefono`), 'OK:351 999 0000');
expect('P-5 an update that changes nothing (only updated_at) is not audited',
  ADM(`UPDATE supplier_contact SET updated_at = now() + interval '1 minute' WHERE supplier_id = '${SUP}' AND nombre = 'Ana' RETURNING 1`), 'OK:1');
expect('P-6 ADMIN removes a contact', ADM(`DELETE FROM supplier_contact WHERE supplier_id = '${SUP}' AND nombre = 'Ana' RETURNING nombre`), 'OK:Ana');
expect('P-7 ADMIN changes the rubro and deactivates', ADM(`UPDATE suppliers SET rubro = 'Cartones', activo = false, updated_at = now() WHERE id = '${SUP}' RETURNING rubro || activo`), 'OK:Cartonesfalse');
expect('P-8 every real change is in audit_events, in order',
  NEWAUD(), 'suppliers:CREATE,supplier_contact:CREATE,supplier_contact:CREATE,supplier_contact:UPDATE,supplier_contact:DELETE,suppliers:UPDATE');
expect('P-8b the contact update keeps before / after phone and the supplier id',
  `(SELECT (before_values ->> 'telefono') || '→' || (after_values ->> 'telefono') || '|' || (after_values ->> 'supplier_id') FROM audit_events WHERE entity_type = 'supplier_contact' AND action = 'UPDATE' AND id > (SELECT id FROM aud0))`,
  `351 555 1234→351 999 0000|${SUP}`);
expect('P-8c the deletion keeps what was removed', `(SELECT before_values ->> 'nombre' || '|' || (after_values IS NULL) FROM audit_events WHERE entity_type = 'supplier_contact' AND action = 'DELETE' AND id > (SELECT id FROM aud0))`, 'Ana|true');
expect('P-9 ADMIN reads the history', ADM(`SELECT count(*) FROM audit_events WHERE id > (SELECT id FROM aud0) AND entity_type IN ('suppliers', 'supplier_contact')`), 'OK:6');
expect('P-10 OPERATOR sees no contact and cannot add one',
  OPE(`SELECT count(*) FROM supplier_contact`), 'OK:0');
expect('P-10b OPERATOR insert refused', OPE(`INSERT INTO supplier_contact (supplier_id, nombre) VALUES ('${SUP}', 'X') RETURNING 1`), 'ERR:%row-level security%');
expect('P-11 nobody can call the trigger function from the API', ADM(`SELECT supplier_audit()`), 'ERR:%');
expect('P-12 a supplier with contacts cannot be deleted from the API (no DELETE grant on suppliers)', ADM(`DELETE FROM suppliers WHERE id = '${SUP}' RETURNING 1`), 'ERR:permission denied%');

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
