/**
 * Verification profile ADR025_POST_0169 — the exact database state after target migrations 0001…0169 (erp-mejoras):
 *   0169 Feria: venta a otro precio sin cliente (owner 2026-12-18) — feria_cargar_venta re-created (same identity): p_cliente NULL is a
 *        sale without client, stored on CONSUMIDOR FINAL, paid on the spot only (EFECTIVO / MP). Nothing written; no new function:
 *        DEFINER functions in public stay 238.
 *
 * The whole 0001…0168 state is verified by ADR025_POST_0168. Its expectation of the re-created body is translated back before
 * evaluating it (md5 0169 → md5 0153, which the 0153 profile pins) and checked here exactly instead; the ledger count / last version too.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0168.mjs';

export const NAME = 'ADR025_POST_0169';
export const THROUGH = '0169';
const MIGRATION = '0169_feria_venta_sin_cliente.sql';
/** Re-created with the same identity, and the migration whose body the previous profiles pin. */
const REPLACED = [
  ['feria_cargar_venta', '0153_feria_v2.sql'],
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
/** The previous expectations of what 0169 re-creates: md5 0169 → the pinned one, everywhere in the previous JSON. */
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
  'a0169', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0169'),
    'replaced', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${REPLACED.map(([x]) => `'${x}'`).join(', ')})`)},
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0169 ?? {};
  const out = prev.evaluate(bodiesBack(ctx.repo, JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0169 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0169 feria_cargar_venta re-created: one signature, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0169 body',
    JSON.stringify(a.replaced) === JSON.stringify([`feria_cargar_venta(uuid,uuid,text,jsonb,text)|true|postgres|search_path=public, pg_temp|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, 'feria_cargar_venta')}`]),
    JSON.stringify(a.replaced));
  check('0169 DEFINER functions in public (rls_auto_enable aside): 238 (no new function)', Number(a.definers) === 238, String(a.definers));
  return out;
}
