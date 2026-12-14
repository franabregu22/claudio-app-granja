/**
 * Verification profile ADR025_POST_0158 — the exact database state after target migrations 0001…0158 (erp-mejoras):
 *   0158 Estado de resultados (owner 2026-12-14): an expense counts without the recoverable VAT of its Factura A and, when it belongs
 *        to n months (purchase_accrual, new), 1/n in each; pnl_summary appends margen_bruto, gastos_estructura,
 *        resultado_antes_de_ganancias, impuesto_ganancias (pnl_setting.income_tax_rate, new: 25 %) and resultado_neto.
 *        Two new DEFINER RPCs (set_purchase_accrual, set_income_tax_rate): DEFINER functions in public 222 → 224.
 *
 * The whole 0001…0157 state is verified by ADR025_POST_0157. Its expectations that change with 0158 are translated back before
 * evaluating it (and checked here exactly instead): the pnl_line_item / pnl_summary definitions (plain and pretty md5), the
 * pnl_summary column list, the DEFINER identities and counts. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0157.mjs';

export const NAME = 'ADR025_POST_0158';
export const THROUGH = '0158';
const MIGRATION = '0158_resultados_sin_iva_y_ganancias.sql';
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const LINE_MD5 = 'ad973516197ca04fa7b1747b3e270950';
const SUMMARY_MD5 = '742a7ddd787d4f2c44b31a8c6e9e0d0f';
const APPENDED = ',margen_bruto,gastos_estructura,resultado_antes_de_ganancias,impuesto_ganancias,resultado_neto';
const FERIA_ETIQUETA = 'feria_etiqueta(date)|false|postgres|search_path=public, pg_temp';
const NEW_DEFINERS = ['set_income_tax_rate(numeric)', 'set_purchase_accrual(uuid,integer,text)'];
// after 0158 → as ADR025_POST_0157 (and the profiles it chains) expects it (0157 state)
const SWAPS = [
  [LINE_MD5, '72959047595d6b07cc20f060937a8041'],                   // pnl_line_item (0154 definition)
  ['e0e254b6a7555334d2305f43f48b95d9', '8e783dccf2dd8f6017cc6d3f8f5a24f5'],   // pnl_line_item, pretty
  [SUMMARY_MD5, 'baef19e93b2dedefa079614fed4bb79c'],                // pnl_summary (0101 definition)
  ['8d1e11d3c659e194eca00b82b538ecb9', 'bf7e55188df41e254f471a60e86e8fe8'],   // pnl_summary, pretty
  [`gastos_sin_clasificar${APPENDED}`, 'gastos_sin_clasificar'],
  [`${FERIA_ETIQUETA}|falsetruefalse|`, `${FERIA_ETIQUETA}|falsefalsefalse|`],   // feria_etiqueta now executable by authenticated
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
function back(node, key) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && (typeof node === 'number' || /^\d+$/.test(String(node)))) return Number(node) - NEW_DEFINERS.length;
  if (typeof node === 'string') { let s = node; for (const [now, old] of SWAPS) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0158', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0158'),
    'views', (SELECT coalesce(json_agg(c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname), '[]')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_line_item', 'pnl_summary')),
    'summary_cols', (SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'pnl_summary'),
    'tables', (SELECT coalesce(json_agg(c.relname || ':' || c.relrowsecurity || ':' || coalesce(c.relacl::text, 'NULL') || ':' ||
                 (SELECT string_agg(p.polname || '/' || p.polcmd::text || '/' || pg_get_expr(p.polqual, p.polrelid), ';' ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid = c.oid)
                 ORDER BY c.relname), '[]')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_setting', 'purchase_accrual')),
    'rate', (SELECT string_agg(income_tax_rate::text, ',') FROM pnl_setting),
    'accruals', (SELECT count(*) FROM purchase_accrual),
    'fns', (SELECT coalesce(json_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(array_to_string(p.proconfig, ','), '')
               || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
               || has_function_privilege('service_role', p.oid, 'EXECUTE')::text ORDER BY p.oid::regprocedure::text), '[]')
              FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_purchase_accrual', 'set_income_tax_rate')),
    'feria_etiqueta', (SELECT has_function_privilege('anon', 'feria_etiqueta(date)'::regprocedure, 'EXECUTE')::text || has_function_privilege('authenticated', 'feria_etiqueta(date)'::regprocedure, 'EXECUTE')::text
               || has_function_privilege('service_role', 'feria_etiqueta(date)'::regprocedure, 'EXECUTE')::text),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0158 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0158 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0158 views pnl_line_item / pnl_summary re-created: the 0158 definitions, security_invoker, owner postgres, SELECT for authenticated only',
    eq(a.views, [`pnl_line_item:${LINE_MD5}:${ACL}`, `pnl_summary:${SUMMARY_MD5}:${ACL}`]), JSON.stringify(a.views).slice(0, 400));
  check('0158 pnl_summary keeps every column in place and appends margen_bruto … resultado_neto', String(a.summary_cols).endsWith(`gastos_sin_clasificar${APPENDED}`)
    && String(a.summary_cols).startsWith('period,ventas_netas_devengadas,costos_directos,costos_indirectos,resultado_operativo,'), String(a.summary_cols));
  const pol = "(current_app_role() = 'ADMIN'::text)";
  check('0158 tables pnl_setting / purchase_accrual: RLS on, SELECT for authenticated only, one ADMIN SELECT policy each',
    eq(a.tables, [`pnl_setting:true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:pnl_setting_admin_select/r/${pol}`,
      `purchase_accrual:true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:purchase_accrual_admin_select/r/${pol}`]), JSON.stringify(a.tables));
  check('0158 pnl_setting: one row, income-tax rate 25 %', a.rate === '0.2500', String(a.rate));
  check('0158 set_purchase_accrual / set_income_tax_rate: DEFINER, owner postgres, search_path pinned, EXECUTE for authenticated only',
    eq(a.fns, ['set_income_tax_rate(numeric)|true|postgres|search_path=public, pg_temp|falsetruefalse',
      'set_purchase_accrual(uuid,integer,text)|true|postgres|search_path=public, pg_temp|falsetruefalse']), JSON.stringify(a.fns));
  check('0158 feria_etiqueta(date): EXECUTE for authenticated (the P&L drill-down reads its label), not for anon / service_role',
    a.feria_etiqueta === 'falsetruefalse', String(a.feria_etiqueta));
  check('0158 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 224 (222 + 2)', Number(a.definers) === 224, String(a.definers));
  return out;
}
