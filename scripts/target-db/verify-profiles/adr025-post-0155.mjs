/**
 * Verification profile ADR025_POST_0155 — the exact database state after target migrations 0001…0155 (erp-mejoras):
 *   0155 Feria: the public sale in ONE line «Venta feria d/m», expenses without category (feria_gasto.expense_category_id nullable;
 *        the closing refuses one without), the encargada without loaded quantities nor categories, who closed / annulled.
 *        feria_cargar_gasto, feria_calc, feria_cerrar, feria_detalle, feria_sesiones, feria_reporte re-created (same identities).
 *        Nothing written; no new function: DEFINER functions in public stay 219.
 *
 * The whole 0001…0154 state is verified by ADR025_POST_0154. Its expectations that change with 0155 are translated back before
 * evaluating it (and checked here exactly instead): the re-created bodies (md5 0155 → md5 0154, feria_cargar_gasto → md5 0153,
 * which the 0153 profile pins) and the ledger count / last version.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0154.mjs';

export const NAME = 'ADR025_POST_0155';
export const THROUGH = '0155';
const MIGRATION = '0155_feria_una_linea_gastos.sql';
/** Re-created with the same identity, and the migration whose body the previous profiles pin. */
const REPLACED = [
  ['feria_cargar_gasto', '0153_feria_v2.sql'],
  ['feria_calc', '0154_feria_cierre_real.sql'],
  ['feria_cerrar', '0154_feria_cierre_real.sql'],
  ['feria_detalle', '0154_feria_cierre_real.sql'],
  ['feria_sesiones', '0154_feria_cierre_real.sql'],
  ['feria_reporte', '0154_feria_cierre_real.sql'],
];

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
/** The md5 of a function body as pg_proc.prosrc stores it (the last definition of that name in the file). */
function bodyMd5(repo, file, fn) {
  const text = readFileSync(join(repo, 'supabase', 'target-migrations', file), 'utf8').replace(/\r/g, '');
  const re = /CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?(\w+)\([\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g;
  let m; let last = 'missing';
  while ((m = re.exec(text))) if (m[1] === fn) last = createHash('md5').update(m[2]).digest('hex');
  return last;
}
/** The previous expectations of what 0155 re-creates: md5 0155 → the pinned one, everywhere in the previous JSON. */
function bodiesBack(repo, json) {
  let t = JSON.stringify(json);
  for (const [fn, file] of REPLACED) {
    const now = bodyMd5(repo, MIGRATION, fn);
    if (now !== 'missing') t = t.split(now).join(bodyMd5(repo, file, fn));
  }
  return JSON.parse(t);
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;

export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  return `SELECT json_build_object('prev', ${prevSql},
  'a0155', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0155'),
    'replaced', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${REPLACED.map(([x]) => `'${x}'`).join(', ')})`)},
    'gasto_cat', (SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
                   WHERE a.attrelid = 'public.feria_gasto'::regclass AND a.attname = 'expense_category_id' AND NOT a.attisdropped),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0155 ?? {};
  const out = prev.evaluate(bodiesBack(ctx.repo, JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0155 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const rep = (a.replaced ?? []).map((x) => x.split('|'));
  // feria_calc is an internal helper (invoker, no API EXECUTE); the five others are DEFINER RPCs for authenticated
  const helper = (p) => p[0].startsWith('feria_calc(');
  check('0155 the six re-created feria functions: one signature each, owner postgres; the RPCs DEFINER + EXECUTE authenticated only, feria_calc invoker without API EXECUTE; the 0155 bodies',
    rep.length === REPLACED.length && rep.every((p) => p[1] === String(!helper(p)) && p[2] === 'postgres' && p[4] === (helper(p) ? 'falsefalsefalse' : 'falsetruefalse')
      && p[5] === bodyMd5(ctx.repo, MIGRATION, p[0].slice(0, p[0].indexOf('(')))), JSON.stringify(a.replaced));
  check('0155 feria_gasto.expense_category_id uuid NULL (the encargada loads expenses without category)', a.gasto_cat === 'uuid|false', String(a.gasto_cat));
  check('0155 DEFINER functions in public (rls_auto_enable aside): 219 (no new function)', Number(a.definers) === 219, String(a.definers));
  return out;
}
