/**
 * Verification profile ADR025_POST_0179 — the exact database state after target migrations 0001…0179 (erp-mejoras):
 *   0179 Contar caja y alimento provisorio (owner 2026-12-29): cash_opening_correction and cash_count (append-only, RLS, ADMIN SELECT
 *        wrapped, no direct write) written only by correct_cash_opening / register_cash_count (DEFINER, ADMIN, audited; EXECUTE
 *        authenticated only); readjust_cash_opening (back to the last corrected amount) and fin_movement_class (their labels) re-created;
 *        report_feed_consumption_cost (+ the months not closed, closing stock 0, `provisional`) and pnl_breakdown (the cents of an MP
 *        payment are not a line) re-created; the MP report fallback also at 13, 16 and 19 h Argentina. DEFINER 258 (256 + 2).
 *
 * The whole 0001…0178 state is verified by ADR025_POST_0178. Its expectations that change with 0179 are translated back before
 * evaluating it (and checked here exactly instead): the re-created views and functions (md5), the cron schedule, the two new DEFINER
 * functions (out of every definer list / count) and the two new wrapped ADMIN policies.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0178.mjs';

export const NAME = 'ADR025_POST_0179';
export const THROUGH = '0179';
const MIGRATION = '0179_contar_caja_y_alimento_provisorio.sql';
const OWN = 'search_path=public, pg_temp';
const NEW_DEFINERS = ['correct_cash_opening(uuid,numeric,text,character varying)', 'register_cash_count(uuid,numeric,numeric,boolean,text,character varying)'];
const TABLES = ['cash_count', 'cash_opening_correction'];
const FIN_RELATIONS = [];
const CRON = '0 11,14,16,19,22 * * *';
// re-created: [0179, what the previous profiles pin] (views: pg_get_viewdef compact and pretty; functions: prosrc)
const SWAPS = [
  ['f9173b3ca8d62e8fd49fd0d6386d019f', '53d7ee02447e3f1fda9b16eedd8501c3'],   // report_feed_consumption_cost
  ['b67a850234d1c61c0bcc73ea7c39f038', 'e19ea285340e1259063ad2599754f6ea'],   // pnl_breakdown (0177)
  ['bad0252c67ddd9e081976e27dac8773d', '9d6d29aef31871e8171a196c5d7ecc64'],   // report_feed_consumption_cost, pretty
  ['a702283aff1ba7de2ee94a9ec847fdf8', 'cfaf225bced0d5e59a8b11c3f1af1a5a'],   // pnl_breakdown, pretty
  ['c52ff74005c70d01866ed831b7636d0f', '6b427474ca92a5eea6ea7a218f60e28c'],   // fin_movement_class (0176)
  ['2929b7b451d46e8be716a4e06c2ba49f', '40990417c3e9958e2771e951c2a7923d'],   // readjust_cash_opening (0168)
  [CRON, '0 11,14 * * *'],   // mp_release_report_daily_fallback
];
const VIEW_MD5 = { pnl_breakdown: SWAPS[1][0], report_feed_consumption_cost: SWAPS[0][0] };

const shaOf = (repo, f) => createHash('sha256').update(readFileSync(join(repo, 'supabase', 'target-migrations', f), 'utf8')).digest('hex');
function innerJson(sql) {
  const m = /^SELECT ([\s\S]*)::text;$/.exec(sql.trim());
  if (!m) throw new Error(`profile ${NAME}: unexpected query shape of the previous profile`);
  return m[1];
}
/** The md5 of a function body as pg_proc.prosrc stores it (the last definition of that name in the file). */
function bodyMd5(repo, file, fn) {
  const text = readFileSync(join(repo, 'supabase', 'target-migrations', file), 'utf8').replace(/\r/g, '');
  const re = /CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?(\w+)\([\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g;
  let m; let last = 'missing';
  while ((m = re.exec(text))) if (m[1] === fn) last = createHash('md5').update(m[2]).digest('hex');
  return last;
}
function back(node, key) {
  if (Array.isArray(node)) {
    const kept = key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x))
      : key === 'table_grants' ? node.filter((g) => !FIN_RELATIONS.includes(String(g).split(':')[0])) : node;
    return kept.map((x) => back(x));
  }
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && typeof node === 'string' && /^\d+$/.test(node)) return String(Number(node) - NEW_DEFINERS.length);
  if (key === 'definers' && typeof node === 'number') return node - NEW_DEFINERS.length;
  if (key === 'wrapped_public' && typeof node === 'string' && /^\d+$/.test(node)) return String(Number(node) - TABLES.length);
  if (key === 'wrapped_public' && typeof node === 'number') return node - TABLES.length;
  return node;
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}
const lit = (s) => `'${s.replace(/'/g, "''")}'`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0179', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0179'),
    'fns', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
             || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('correct_cash_opening', 'register_cash_count', 'readjust_cash_opening')) q),
    'class', (SELECT md5(replace(p.prosrc, E'\\r', '')) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_movement_class'),
    'tables', (SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL')
                 || '|' || (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ';' ORDER BY p.polname)
                              FROM pg_policy p WHERE p.polrelid = c.oid)
                 || '|' || (SELECT string_agg(t.tgname || ':' || t.tgenabled::text || ':' || t.tgtype::text || ':' || t.tgfoid::regproc::text, ';' ORDER BY t.tgname)
                              FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal) ORDER BY c.relname)
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})),
    'views', (SELECT json_agg(c.relname || '|' || md5(pg_get_viewdef(c.oid)) || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL') || '|' || coalesce(array_to_string(c.reloptions, ','), '') ORDER BY c.relname)
               FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND c.relname IN (${Object.keys(VIEW_MD5).map(lit).join(', ')})),
    'cron', (SELECT string_agg(schedule || '|' || active, ',') FROM cron.job WHERE jobname = 'mp_release_report_daily_fallback'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0179 ?? {};
  let txt = JSON.stringify(s.prev);
  for (const [now, was] of SWAPS) txt = txt.split(now).join(was);
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0179 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const name = (id) => id.slice(0, id.indexOf('('));
  check('0179 correct_cash_opening / register_cash_count / readjust_cash_opening: DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0179 bodies',
    eq(a.fns, [...NEW_DEFINERS, 'readjust_cash_opening(uuid,text,character varying)'].map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, name(id))}`).sort()), JSON.stringify(a.fns));
  check('0179 fin_movement_class: the 0179 body', a.class === bodyMd5(ctx.repo, MIGRATION, 'fin_movement_class'), String(a.class));
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  const WRAPPED = '( SELECT current_app_role() AS current_app_role)';
  check('0179 tables cash_count / cash_opening_correction: RLS on, owner postgres, SELECT authenticated only, one ADMIN SELECT policy (wrapped), append-only',
    eq(a.tables, TABLES.map((t) => `${t}|true|postgres|${ACL}|${t}_admin_select:r:(${WRAPPED} = 'ADMIN'::text)|trg_${t}_immutable:O:27:fin_evidence_immutable_guard`)), JSON.stringify(a.tables));
  check('0179 views: report_feed_consumption_cost / pnl_breakdown re-created — the 0179 definitions, owner postgres, SELECT authenticated only, security_invoker',
    eq(a.views, Object.keys(VIEW_MD5).sort().map((v) => `${v}|${VIEW_MD5[v]}|postgres|${ACL}|security_invoker=true`)), JSON.stringify(a.views));
  check('0179 cron: the Mercado Pago report fallback at 8, 11, 13, 16 and 19 h Argentina (0 11,14,16,19,22 UTC), active', a.cron === `${CRON}|true`, String(a.cron));
  check('0179 DEFINER functions in public (rls_auto_enable aside): 258 (256 + correct_cash_opening, register_cash_count)', Number(a.definers) === 258, String(a.definers));
  return out;
}
