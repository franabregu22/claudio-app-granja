/**
 * Verification profile ADR025_POST_0164 — the exact database state after target migrations 0001…0164 (erp-mejoras):
 *   0164 Estado de resultados del owner + cartones por tipo (owner 2026-12-15 / 16):
 *        expense_category.is_carton / is_carton_freight (one role at most); five carton-type subcategories; «Flete Cartones» marked;
 *        products.carton_category_id / maples_por_unidad, classification_grade.carton_category_id; carton_cost_start() = 2026-12-01;
 *        tables carton_purchase_line / carton_freight_allocation (ADMIN select); DEFINER set_carton_purchase_lines,
 *        allocate_carton_freight, unallocate_carton_freight (226 + 1 of 0163 + 3 = 230); views carton_freight, carton_purchase,
 *        carton_purchase_line_cost, carton_dispatch, carton_month; pnl_line_item / pnl_line_detail / pnl_summary re-created
 *        (sales without IVA by what is collected, direct costs = recipe feed + cartons used, pnl_summary appends its columns).
 *
 * The whole 0001…0163 state is verified by ADR025_POST_0163. Its expectations that change with 0164 are translated back before
 * evaluating it (and checked here exactly instead): the three new DEFINER identities (lists and counts), the pnl_line_item /
 * pnl_line_detail / pnl_summary definitions (plain and pretty md5) and the columns pnl_summary appends. A is replaced.
 * The one-time backfill (which product / grade goes in which carton) is checked by apply-0164.sh, not here: the owner edits it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0163.mjs';

export const NAME = 'ADR025_POST_0164';
export const THROUGH = '0164';
const MIGRATION = '0164_resultados_ventas_cartones.sql';
const FUNCS = ['allocate_carton_freight', 'carton_cost_start', 'set_carton_purchase_lines', 'unallocate_carton_freight'];
// as ADR025_POST_0163 sees the state: without the new DEFINER identities (lists and counts)
const NEW_DEFINERS = ['allocate_carton_freight(uuid,jsonb)', 'set_carton_purchase_lines(uuid,jsonb)', 'unallocate_carton_freight(uuid,uuid,text)'];
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const VIEWS = {
  carton_dispatch: 'a1ec526cc30437f7304d75f452e601dd',
  carton_freight: 'e7ea9293f19ac522c55ebd26cc6d8a3c',
  carton_month: '6dc5db8597305078bedb53e3a8e74ba1',
  carton_purchase: 'a83545ee944c32fbf7a1d9d83c2b066f',
  carton_purchase_line_cost: '0844c86e1ef150e497bae60de23c106c',
  pnl_line_detail: '3378588853e33bff39bd60c68193ef7b',
  pnl_line_item: '88f5d774d29382f5bba876884754a08a',
  pnl_summary: '414a8dd30fb8707b7377e4287301d053',
};
const NEW_COLS = ',ventas_facturadas,costos_alimento_cartones,margen_bruto_alimento_cartones,gastos_operativos,ventas_no_facturadas,'
  + 'resultado_antes_impuestos,reserva_ganancias,resultado_despues_impuestos,flujo_libre,resultado_retenido';
// after 0164 → as ADR025_POST_0163 (and the profiles it chains) expects it (0163 state)
const SWAPS = [
  [VIEWS.pnl_line_item, '8ab3f60e74d92bebc1c1d17dc448c90b'],                // pnl_line_item (0159 definition)
  ['d8f71c12961b39cbb131694bbaad29f7', 'a351837c2018bafa77cb6641180091ce'],   // pnl_line_item, pretty
  [VIEWS.pnl_summary, '742a7ddd787d4f2c44b31a8c6e9e0d0f'],                  // pnl_summary (0158 definition)
  ['cf23d7c98daab37455344151010ae49b', '8d1e11d3c659e194eca00b82b538ecb9'],   // pnl_summary, pretty
  [VIEWS.pnl_line_detail, '9784021e6c25aed7b49e2abece47a3d1'],              // pnl_line_detail (0159 definition)
  ['6e963007ca21d24eefc0aa5455d86d48', '396a41a74bbbef6ab0d3d09676284272'],   // pnl_line_detail, pretty
  [NEW_COLS, ''],                                                             // pnl_summary appends its 0164 columns
];
const CARTON_TYPES = ['Estuche docena gris', 'Maple 120 25 libras gris', 'Maple 126 gris', 'Maple 126 violeta', 'Maple 140 gris'];

const shaOf = (repo, f) => createHash('sha256').update(readFileSync(join(repo, 'supabase', 'target-migrations', f), 'utf8')).digest('hex');
function innerJson(sql) {
  const m = /^SELECT ([\s\S]*)::text;$/.exec(sql.trim());
  if (!m) throw new Error(`profile ${NAME}: unexpected query shape of the previous profile`);
  return m[1];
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
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}

/** The migration's function bodies (between the $$ of each CREATE FUNCTION), to pin the installed prosrc to the file. */
function bodiesOf(repo) {
  const src = readFileSync(join(repo, 'supabase', 'target-migrations', MIGRATION), 'utf8');
  const out = {};
  for (const f of FUNCS) {
    const m = new RegExp(`CREATE FUNCTION ${f}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(src);
    if (!m) throw new Error(`profile ${NAME}: ${f} not found in ${MIGRATION}`);
    out[f] = createHash('md5').update(m[1]).digest('hex');
  }
  return out;
}

const tableSql = (t) => `(SELECT c.relrowsecurity || ':' || c.relforcerowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
      || '|' || (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NN' ELSE '' END, ', ' ORDER BY a.attnum)
                   FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)
      || '|' || (SELECT string_agg(conname || ':' || contype::text, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = c.oid)
      || '|' || (SELECT string_agg(polname || ':' || polcmd::text || ':' || coalesce(pg_get_expr(polqual, polrelid), '-') || ':' || coalesce(pg_get_expr(polwithcheck, polrelid), '-'), ',' ORDER BY polname)
                   FROM pg_policy WHERE polrelid = c.oid)
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = '${t}')`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0164', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0164'),
    'columns', (SELECT string_agg(c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-'), ', ' ORDER BY c.relname, a.attname)
                  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                 WHERE c.relnamespace = 'public'::regnamespace AND NOT a.attisdropped
                   AND ((c.relname = 'expense_category' AND a.attname IN ('is_carton', 'is_carton_freight'))
                     OR (c.relname = 'products' AND a.attname IN ('carton_category_id', 'maples_por_unidad'))
                     OR (c.relname = 'classification_grade' AND a.attname = 'carton_category_id'))),
    'role_check', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.expense_category'::regclass AND conname = 'chk_expense_category_carton_role'),
    'fks', (SELECT string_agg(conrelid::regclass::text || ':' || confrelid::regclass::text || ':' || confdeltype::text, ',' ORDER BY conrelid::regclass::text)
              FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('public.products'::regclass, 'public.classification_grade'::regclass)
               AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = conrelid AND attname = 'carton_category_id')]),
    'line_table', ${tableSql('carton_purchase_line')},
    'alloc_table', ${tableSql('carton_freight_allocation')},
    'funcs', (SELECT json_object_agg(p.proname, md5(p.prosrc) || ':' || p.prosecdef || ':' || pg_get_function_identity_arguments(p.oid) || ':' || coalesce(p.proacl::text, 'NULL')
                                     || ':' || coalesce(array_to_string(p.proconfig, ';'), '-'))
                FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${FUNCS.map((f) => `'${f}'`).join(', ')})),
    'views', (SELECT coalesce(json_agg(c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname), '[]')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (${Object.keys(VIEWS).map((v) => `'${v}'`).join(', ')})),
    'types', (SELECT string_agg(nombre, ',' ORDER BY nombre) FROM public.expense_category WHERE is_carton AND nombre IN (${CARTON_TYPES.map((t) => `'${t}'`).join(', ')})),
    'freight', (SELECT count(*) FROM public.expense_category WHERE nombre = 'Flete Cartones' AND is_carton_freight),
    'start', (SELECT carton_cost_start()::text),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0164 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0164 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0164 new columns: expense_category.is_carton / is_carton_freight (boolean, NOT NULL, false), products.carton_category_id / maples_por_unidad, classification_grade.carton_category_id',
    a.columns === 'classification_grade.carton_category_id uuid:false:-, expense_category.is_carton boolean:true:false, expense_category.is_carton_freight boolean:true:false, '
      + 'products.carton_category_id uuid:false:-, products.maples_por_unidad numeric(10,3):true:0', String(a.columns));
  check('0164 a category has one role at most (feed ingredient, feed freight, carton, carton freight)',
    a.role_check === 'CHECK ((num_nonnulls(feed_ingredient_id, NULLIF(is_feed_freight, false), NULLIF(is_carton, false), NULLIF(is_carton_freight, false)) <= 1))', String(a.role_check));
  check('0164 products / classification_grade.carton_category_id reference expense_category (ON DELETE RESTRICT)',
    a.fks === 'classification_grade:expense_category:r,products:expense_category:r', String(a.fks));
  const adm = "(current_app_role() = 'ADMIN'::text)";
  check('0164 carton_purchase_line: RLS on, owner postgres, SELECT for authenticated only, columns, constraints, one ADMIN SELECT policy',
    a.line_table === 'true:false:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'
      + '|id uuid NN, purchase_root_id uuid NN, expense_category_id uuid NN, cantidad numeric(12,0) NN, importe numeric(15,2) NN, updated_by uuid, updated_at timestamp with time zone NN'
      + '|carton_purchase_line_expense_category_id_fkey:f,carton_purchase_line_pkey:p,carton_purchase_line_purchase_root_id_fkey:f,carton_purchase_line_updated_by_fkey:f,'
      + 'chk_carton_purchase_line_cantidad:c,chk_carton_purchase_line_importe:c,uq_carton_purchase_line:u'
      + `|carton_purchase_line_admin_select:r:${adm}:-`, String(a.line_table));
  check('0164 carton_freight_allocation: RLS on, owner postgres, SELECT for authenticated only, columns, constraints (one allocation per freight and purchase), one ADMIN SELECT policy',
    a.alloc_table === 'true:false:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'
      + '|id bigint NN, freight_purchase_root_id uuid NN, purchase_root_id uuid NN, amount numeric(15,2) NN, allocated_by uuid, allocated_at timestamp with time zone NN'
      + '|carton_freight_allocation_allocated_by_fkey:f,carton_freight_allocation_freight_purchase_root_id_fkey:f,carton_freight_allocation_freight_purchase_root_id_purchase_key:u,'
      + 'carton_freight_allocation_pkey:p,carton_freight_allocation_purchase_root_id_fkey:f,chk_carton_freight_allocation_amount:c'
      + `|carton_freight_allocation_admin_select:r:${adm}:-`, String(a.alloc_table));
  const b = bodiesOf(ctx.repo);
  const f = a.funcs ?? {};
  const rpc = '{postgres=X/postgres,authenticated=X/postgres}';
  check('0164 set_carton_purchase_lines / allocate_carton_freight / unallocate_carton_freight = the file bodies, SECURITY DEFINER, search_path public, pg_temp, EXECUTE authenticated only',
    f.set_carton_purchase_lines === `${b.set_carton_purchase_lines}:true:p_purchase_id uuid, p_lines jsonb:${rpc}:search_path=public, pg_temp`
      && f.allocate_carton_freight === `${b.allocate_carton_freight}:true:p_freight_purchase_id uuid, p_allocations jsonb:${rpc}:search_path=public, pg_temp`
      && f.unallocate_carton_freight === `${b.unallocate_carton_freight}:true:p_freight_purchase_id uuid, p_purchase_id uuid, p_reason text:${rpc}:search_path=public, pg_temp`,
    JSON.stringify(f).slice(0, 500));
  check('0164 carton_cost_start() = the file body, invoker, EXECUTE authenticated only, 2026-12-01',
    f.carton_cost_start === `${b.carton_cost_start}:false::${rpc}:-` && a.start === '2026-12-01', `${f.carton_cost_start} · ${a.start}`);
  check('0164 views carton_* new, pnl_line_item / pnl_line_detail / pnl_summary re-created: the 0164 definitions, security_invoker, owner postgres, SELECT for authenticated only',
    eq(a.views, Object.entries(VIEWS).map(([n, m]) => `${n}:${m}:${ACL}`)), JSON.stringify(a.views).slice(0, 500));
  check('0164 the five carton types are carton subcategories; «Flete Cartones» is the carton freight',
    a.types === CARTON_TYPES.join(',') && Number(a.freight) === 1, `${a.types} · ${a.freight}`);
  check('0164 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 230 (227 + set_carton_purchase_lines, allocate_carton_freight, unallocate_carton_freight)',
    Number(a.definers) === 230, String(a.definers));
  return out;
}
