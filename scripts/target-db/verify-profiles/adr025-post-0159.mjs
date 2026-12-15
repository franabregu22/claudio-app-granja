/**
 * Verification profile ADR025_POST_0159 — the exact database state after target migrations 0001…0159 (erp-mejoras):
 *   0159 Ventas netas por lo cobrado (owner 2026-12-14): pnl_line_item deducts the IVA (21/121) of what is collected through
 *        Mercado Pago (one line per day) and through a bank account / transfer / cheque (one line per collection), in the month of
 *        the collection, from feed_cost_start(); cash deducts nothing; Factura A sales are grossed up with their IVA and the
 *        Factura B IVA lines are no longer deducted. mp_cobro leaves out MP movements recorded as aportes de socios.
 *        New read-only views pnl_line_detail / pnl_breakdown (apertura) and pnl_sales_vat (control IVA de cobros vs facturado).
 *        No table, no function: DEFINER count stays 224.
 *
 * The whole 0001…0158 state is verified by ADR025_POST_0158. Its expectations that change with 0159 are translated back before
 * evaluating it (and checked here exactly instead): the pnl_line_item and mp_cobro definitions (plain and pretty md5). A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0158.mjs';

export const NAME = 'ADR025_POST_0159';
export const THROUGH = '0159';
const MIGRATION = '0159_ventas_netas_por_cobros_y_apertura.sql';
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const VIEWS = {
  mp_cobro: '835ebd523ff0e5571b409ad924a9c6ed',
  pnl_breakdown: '15eb52289a6c9161b16b67cfff29bc9b',
  pnl_line_detail: '9784021e6c25aed7b49e2abece47a3d1',
  pnl_line_item: '8ab3f60e74d92bebc1c1d17dc448c90b',
  pnl_sales_vat: '55f42b118176e520637f540add5388b3',
};
// after 0159 → as ADR025_POST_0158 (and the profiles it chains) expects it (0158 state)
const SWAPS = [
  [VIEWS.pnl_line_item, 'ad973516197ca04fa7b1747b3e270950'],                // pnl_line_item (0158 definition)
  ['a351837c2018bafa77cb6641180091ce', 'e0e254b6a7555334d2305f43f48b95d9'],   // pnl_line_item, pretty
  [VIEWS.mp_cobro, '9579c66ebe330cc6280665386b0f2973'],                     // mp_cobro (0143 definition)
  ['fba5e53d3b2c2820430eb9f17eb88d58', '013b4790313ccbc8a8d17eae34d57682'],   // mp_cobro, pretty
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
  'a0159', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0159'),
    'views', (SELECT coalesce(json_agg(c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname), '[]')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('mp_cobro', 'pnl_breakdown', 'pnl_line_detail', 'pnl_line_item', 'pnl_sales_vat')),
    'vat_cols', (SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'pnl_sales_vat'),
    'breakdown_cols', (SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'pnl_breakdown'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0159 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0159 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0159 views mp_cobro / pnl_line_item re-created, pnl_line_detail / pnl_breakdown / pnl_sales_vat new: the 0159 definitions, security_invoker, owner postgres, SELECT for authenticated only',
    eq(a.views, Object.entries(VIEWS).map(([n, m]) => `${n}:${m}:${ACL}`)), JSON.stringify(a.views).slice(0, 500));
  check('0159 pnl_sales_vat columns', a.vat_cols === 'period,cobrado_mp,cobrado_banco,iva_cobros,iva_facturado,iva_sin_facturar', String(a.vat_cols));
  check('0159 pnl_breakdown columns', a.breakdown_cols === 'period,bucket,grupo,detalle,lines,total,total_grupo', String(a.breakdown_cols));
  check('0159 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 224 (no new function)', Number(a.definers) === 224, String(a.definers));
  return out;
}
