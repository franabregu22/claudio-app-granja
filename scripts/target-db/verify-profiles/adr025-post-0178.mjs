/**
 * Verification profile ADR025_POST_0178 — the exact database state after target migrations 0001…0178 (erp-mejoras):
 *   0178 Amortización de lotes (owner 2026-12-27): feed_type.is_rearing (seeded: Pre Inicio, Recría, Pre Postura); flock_amortization and
 *        purchase_flock (RLS, ADMIN SELECT wrapped, no direct write) written only by set_flock_amortization / set_purchase_flock (DEFINER,
 *        ADMIN, audited; EXECUTE authenticated only); flock_amortization_start() 2026-12-01; flock_rearing_feed / flock_lote_cost
 *        / fin_purchase_flock (security_invoker); pnl_line_item (a new flock's expenses and rearing feed are its cost: INVERSIONES; its amortization),
 *        pnl_line_detail (the AMORTIZACIONES line) and pnl_summary (amortizaciones = that line) re-created; report_feed_purchase (cost) and
 *        carton_purchase (freight) re-created without the recoverable VAT of the Factura A. DEFINER 256 (254 + 2).
 *
 * The whole 0001…0177 state is verified by ADR025_POST_0177. Its expectations that change with 0178 are translated back before
 * evaluating it (and checked here exactly instead): the re-created view definitions (md5 0178 → 0177 / 0176), the two new DEFINER
 * functions (out of every definer list / count) and the two new wrapped ADMIN policies.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0177.mjs';

export const NAME = 'ADR025_POST_0178';
export const THROUGH = '0178';
const MIGRATION = '0178_amortizacion_de_lotes.sql';
const OWN = 'search_path=public, pg_temp';
const NEW_DEFINERS = ['set_flock_amortization(uuid,date,integer)', 'set_purchase_flock(uuid,uuid)'];
const TABLES = ['flock_amortization', 'purchase_flock'];
// the K check of the earlier profiles lists every fin_* grant: the new one is checked here
const FIN_RELATIONS = ['fin_purchase_flock'];
const VIEWS = ['fin_purchase_flock', 'flock_lote_cost', 'flock_rearing_feed'];
// views re-created: [0178 definition, the definition the previous profiles pin] (pg_get_viewdef compact and pretty)
const SWAPS = [
  ['8f656613dc222d37c5ea0b087f865936', 'f2adc1eb833e70d182db1b6e675ede28'],   // pnl_line_item (0176)
  ['632c524248704b3635de006bdd7e7a33', 'b113993cc3fa0c2c27e2098f70f12238'],   // pnl_line_detail (0177)
  ['a7122fcbc95e5c0e3669303410b14929', 'f5d162de121dcb568aa2ae8f984aea85'],   // pnl_summary (0177)
  ['ababb071927726309ac5d9773c4d2cb6', 'e66a8ac28e43f7806bb6f91ca0cf7fea'],   // pnl_line_item, pretty
  ['202135f927f50f898e9a53ba7a112eee', 'c47d7e79bddf561668a3d5efa0d8f339'],   // pnl_line_detail, pretty
  ['9743801f27ee16b35e8b648340441cc6', '484ec3b1068467b90b7eb57aff9adb6a'],   // pnl_summary, pretty
  ['7e3a5dfc81c818e4e941ade89bfec448', 'd0d9b2c291baf991727f9970a80b73ac'],   // report_feed_purchase (0138): cost without the invoice VAT
  ['9354c09051a4e5950c29b034013219d6', 'a83545ee944c32fbf7a1d9d83c2b066f'],   // carton_purchase (0164): freight without the invoice VAT
  ['c98a4ba7558b5b3b6d165de067a77620', '8ff330e04046ab324f6d27f8a58f2ded'],   // report_feed_purchase, pretty
  ['a1f55713442f6b26789860fb3a668083', '4b316099b6a33b0051733b7b4f0cfda1'],   // carton_purchase, pretty
];
const VIEW_MD5 = { pnl_line_item: SWAPS[0][0], pnl_line_detail: SWAPS[1][0], pnl_summary: SWAPS[2][0],
  flock_rearing_feed: '6fee9658114d98539a85ba1dac55d94e', flock_lote_cost: '61e12655cb8212fcaf1577b6eff4ca66',
  fin_purchase_flock: '0b52f54ea5cc89f8185628a9add2dfe7', report_feed_purchase: SWAPS[6][0], carton_purchase: SWAPS[7][0] };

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
  'a0178', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0178'),
    'column', (SELECT a.attname || '|' || format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || pg_get_expr(d.adbin, d.adrelid) FROM pg_attribute a
                LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                WHERE a.attrelid = 'public.feed_type'::regclass AND a.attname = 'is_rearing' AND NOT a.attisdropped),
    'fns', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
             || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_flock_amortization', 'set_purchase_flock')) q),
    'start', (SELECT flock_amortization_start()::text || '|' || has_function_privilege('anon', 'public.flock_amortization_start()'::regprocedure, 'EXECUTE')::text
               || has_function_privilege('authenticated', 'public.flock_amortization_start()'::regprocedure, 'EXECUTE')::text
               || has_function_privilege('service_role', 'public.flock_amortization_start()'::regprocedure, 'EXECUTE')::text),
    'tables', (SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL')
                 || '|' || (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ';' ORDER BY p.polname)
                              FROM pg_policy p WHERE p.polrelid = c.oid) ORDER BY c.relname)
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})),
    'views', (SELECT json_agg(c.relname || '|' || md5(pg_get_viewdef(c.oid)) || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL') || '|' || coalesce(array_to_string(c.reloptions, ','), '') ORDER BY c.relname)
               FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v'
                AND c.relname IN ('pnl_line_item', 'pnl_line_detail', 'pnl_summary', 'report_feed_purchase', 'carton_purchase', ${VIEWS.map(lit).join(', ')})),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0178 ?? {};
  let txt = JSON.stringify(s.prev);
  for (const [now, was] of SWAPS) txt = txt.split(now).join(was);
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0178 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0178 feed_type.is_rearing: boolean NOT NULL DEFAULT false', a.column === 'is_rearing|boolean|true|false', String(a.column));
  const name = (id) => id.slice(0, id.indexOf('('));
  check('0178 set_flock_amortization / set_purchase_flock: DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0178 bodies',
    eq(a.fns, NEW_DEFINERS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, name(id))}`).sort()), JSON.stringify(a.fns));
  check('0178 flock_amortization_start() = 2026-12-01, EXECUTE authenticated only', a.start === '2026-12-01|falsetruefalse', String(a.start));
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  const WRAPPED = '( SELECT current_app_role() AS current_app_role)';
  check('0178 tables flock_amortization / purchase_flock: RLS on, owner postgres, SELECT authenticated only, one ADMIN SELECT policy (wrapped)',
    eq(a.tables, TABLES.map((t) => `${t}|true|postgres|${ACL}|${t}_admin_select:r:(${WRAPPED} = 'ADMIN'::text)`)), JSON.stringify(a.tables));
  check('0178 views: pnl_line_item / pnl_line_detail / pnl_summary / report_feed_purchase / carton_purchase re-created and flock_rearing_feed / flock_lote_cost / fin_purchase_flock new — the 0178 definitions, owner postgres, SELECT authenticated only, security_invoker',
    eq(a.views, Object.keys(VIEW_MD5).sort().map((v) => `${v}|${VIEW_MD5[v]}|postgres|${ACL}|security_invoker=true`)), JSON.stringify(a.views));
  check('0178 DEFINER functions in public (rls_auto_enable aside): 256 (254 + set_flock_amortization, set_purchase_flock)', Number(a.definers) === 256, String(a.definers));
  return out;
}
