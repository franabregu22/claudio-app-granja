/**
 * Verification profile ADR025_POST_0173 — the exact database state after target migrations 0001…0173 (erp-mejoras):
 *   0173 Cartones (owner 2026-12-21): carton_month re-created (same columns, security_invoker, owner, grants) — a carton type without
 *        purchases from carton_cost_start() takes the price of its last purchase before it. Nothing else changes; DEFINER 242.
 *
 * The whole 0001…0172 state is verified by ADR025_POST_0172. Its expectations that change with 0173 are translated back before
 * evaluating it (and checked here exactly instead): the carton_month definition (md5 0173 → the md5 ADR025_POST_0164 pins).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0172.mjs';

export const NAME = 'ADR025_POST_0173';
export const THROUGH = '0173';
const MIGRATION = '0173_cartones_precio_compra_anterior.sql';
// carton_month: the 0173 definition → the 0164 one (pg_get_viewdef, compact and pretty)
const VIEW = '0a6de55961d13206b83664d74deb1c3a', VIEW_0172 = '6dc5db8597305078bedb53e3a8e74ba1';
const VIEW_PRETTY = 'e4fa678df8899dfdc3e4766d52fc574b', VIEW_PRETTY_0172 = 'af31aa72aed26261bb4893ed7de47c81';
const SWAPS = [[VIEW, VIEW_0172], [VIEW_PRETTY, VIEW_PRETTY_0172]];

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
export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0173', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0173'),
    'view', (SELECT md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
               FROM pg_class c WHERE c.oid = 'public.carton_month'::regclass),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0173 ?? {};
  let txt = JSON.stringify(s.prev);
  for (const [now, old] of SWAPS) txt = txt.split(now).join(old);
  const out = prev.evaluate(JSON.parse(txt), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0173 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0173 carton_month re-created: the 0173 definition, security_invoker, owner postgres, SELECT for authenticated only',
    a.view === `${VIEW}:{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}`, String(a.view));
  check('0173 DEFINER functions in public (rls_auto_enable aside): 242 (unchanged)', Number(a.definers) === 242, String(a.definers));
  return out;
}
