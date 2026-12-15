/**
 * Verification profile ADR025_POST_0161 — the exact database state after target migrations 0001…0161 (erp-mejoras):
 *   0161 Clasificación «Cachados» (owner 2026-12-15): classification_grade gains Cachados (active); classification_unit_factor marks it
 *        without weight, like Descarte / Sucios / Rotos. No table, no function: DEFINER count stays 224.
 *
 * The whole 0001…0160 state is verified by ADR025_POST_0160. Its expectation that changes with 0161 (the classification_unit_factor
 * definition md5) is translated back before evaluating it, and checked here exactly instead. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0160.mjs';

export const NAME = 'ADR025_POST_0161';
export const THROUGH = '0161';
const MIGRATION = '0161_clasificacion_cachados.sql';
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const FACTOR_MD5 = '82eb188dc9643a83dea3ca005f8b2108';
// after 0161 → as ADR025_POST_0160 expects it (0160 state)
const SWAPS = [[FACTOR_MD5, '56aa078cbe181045c71006de6ab76788']];

const shaOf = (repo, f) => createHash('sha256').update(readFileSync(join(repo, 'supabase', 'target-migrations', f), 'utf8')).digest('hex');
function innerJson(sql) {
  const m = /^SELECT ([\s\S]*)::text;$/.exec(sql.trim());
  if (!m) throw new Error(`profile ${NAME}: unexpected query shape of the previous profile`);
  return m[1];
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}
function back(node) {
  if (Array.isArray(node)) return node.map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of SWAPS) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0161', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0161'),
    'view', (SELECT c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
               FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'classification_unit_factor'),
    'grades', (SELECT string_agg(nombre || ':' || activo, ',' ORDER BY nombre) FROM classification_grade),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0161 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0161 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0161 view classification_unit_factor re-created: the 0161 definition (Cachados without weight), security_invoker, owner postgres, SELECT for authenticated only',
    a.view === `classification_unit_factor:${FACTOR_MD5}:${ACL}`, String(a.view));
  check('0161 grades: Cachados added and active; the 0008 seven as they were (Rotos inactive)',
    a.grades === 'Cachados:true,Descarte:true,N1:true,N2:true,N3:true,Rotos:false,Sucios:true,XL:true', String(a.grades));
  check('0161 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 224 (no new function)', Number(a.definers) === 224, String(a.definers));
  return out;
}
