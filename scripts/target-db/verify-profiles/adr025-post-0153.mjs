/**
 * Verification profile ADR025_POST_0153 — the exact database state after target migrations 0001…0153 (erp-mejoras):
 *   0153 Feria V2: rol_type.FERIA («Encargado feria»), sales_session.feria_v2, idx_pedidos_one_aggregate_per_session re-created to ignore
 *        CANCELLED orders (a reopened feria closes again); eleven feria_* tables (RLS, SELECT authenticated, one ADMIN policy each);
 *        eleven internal invoker helpers and nineteen DEFINER RPCs; the pnl_line_item view re-created (+ the feria cash difference);
 *        fin_operation_list re-created with p_pay_from / p_pay_to («Fecha pago»): its identity changes (19 → 21 arguments).
 *        Nothing written; DEFINER functions in public: 198 → 217 (+ rls_auto_enable).
 *
 * The whole 0001…0152 state is verified by ADR025_POST_0152. Its expectations that change with 0153 are translated back before
 * evaluating it (and checked here exactly instead): the nineteen new DEFINER identities, the fin_operation_list identity and body
 * (md5 0153 → md5 0152), the pnl_line_item definition and the DEFINER counts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0152.mjs';

export const NAME = 'ADR025_POST_0153';
export const THROUGH = '0153';
const MIGRATION = '0153_feria_v2.sql';
const PREV_MIGRATION = '0152_socios_aportes_cargos.sql';
const OWN = 'search_path=public, pg_temp';
const RPC_IDS = [
  'feria_abrir(date,text,jsonb,jsonb,text)',
  'feria_alta_encargada(text,text,text)',
  'feria_anular(text,text)',
  'feria_baja_encargada(uuid)',
  'feria_cambiar_categoria_gasto(bigint,uuid)',
  'feria_cargar_gasto(uuid,uuid,text,numeric,text)',
  'feria_cargar_merma(uuid,uuid,numeric,text,text)',
  'feria_cargar_novedad(uuid,text)',
  'feria_cargar_promo(uuid,uuid,jsonb,integer,text)',
  'feria_cargar_venta(uuid,uuid,text,jsonb,text)',
  'feria_cerrar(uuid,jsonb,numeric,numeric,uuid,text)',
  'feria_cierre_preview(uuid,jsonb,numeric,numeric)',
  'feria_detalle(uuid)',
  'feria_encargadas()',
  'feria_guardar_carga(uuid,jsonb,jsonb)',
  'feria_precios_cliente(uuid,uuid)',
  'feria_reabrir(uuid,text)',
  'feria_reporte(date,date)',
  'feria_sesiones(date)',
];
const RPC_NAMES = RPC_IDS.map((x) => x.slice(0, x.indexOf('(')));
const INTERNAL = ['feria_abierta', 'feria_actor', 'feria_assert_cantidad', 'feria_assert_key', 'feria_assert_monto', 'feria_assert_producto', 'feria_calc',
  'feria_etiqueta', 'feria_guardar_items', 'feria_precio_cliente', 'feria_promo_nueva'];
const FOL_OLD = 'fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text)';
const FOL_NEW = `${FOL_OLD.slice(0, -1)},date,date)`;
const TABLES = ['feria_cierre', 'feria_cierre_efecto', 'feria_gasto', 'feria_item', 'feria_merma', 'feria_novedad', 'feria_promo', 'feria_promo_item',
  'feria_promo_uso', 'feria_venta', 'feria_venta_linea'];
/** Fixed pairs [0153, 0152]: the pnl_line_item definition md5. */
const FIXED = [
  ['425678ac864204ec604530c9e8ffc2b6', 'c3641306a3245456206fa6e788719b5b'],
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
function back(node, key) {
  if (Array.isArray(node)) {
    let arr = node;
    if (key === 'definers') arr = arr.filter((x) => !RPC_IDS.includes(x));
    return arr.map((x) => back(x));
  }
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  const num = typeof node === 'number' || (typeof node === 'string' && /^\d+$/.test(node));
  const minus = (d) => (typeof node === 'number' ? node - d : String(Number(node) - d));
  if (key === 'definers' && num) return minus(RPC_IDS.length);
  return node;
}
/** The 0152 expectations of what 0153 re-creates: identity and md5 0153 → 0152, everywhere in the previous JSON. */
function bodiesBack(repo, json) {
  let t = JSON.stringify(json);
  const pairs = [[FOL_NEW, FOL_OLD], [bodyMd5(repo, MIGRATION, 'fin_operation_list'), bodyMd5(repo, PREV_MIGRATION, 'fin_operation_list')],
    ...FIXED];
  for (const [now, old] of pairs) if (now) t = t.split(now).join(old);
  return JSON.parse(t);
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;
const TABLE_ROW = `(SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|'
    || has_table_privilege('authenticated', c.oid, 'SELECT')::text || has_table_privilege('authenticated', c.oid, 'INSERT')::text
    || has_table_privilege('authenticated', c.oid, 'UPDATE')::text || has_table_privilege('authenticated', c.oid, 'DELETE')::text
    || has_table_privilege('anon', c.oid, 'SELECT')::text || has_table_privilege('service_role', c.oid, 'SELECT')::text || '|'
    || (SELECT count(*) FROM pg_policy pol WHERE pol.polrelid = c.oid) ORDER BY c.relname)
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map((x) => `'${x}'`).join(', ')}))`;

export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  return `SELECT json_build_object('prev', ${prevSql},
  'a0153', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0153'),
    'rpcs', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${RPC_NAMES.map((x) => `'${x}'`).join(', ')})`)},
    'internal', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${INTERNAL.map((x) => `'${x}'`).join(', ')})`)},
    'fol', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'")},
    'pnl_feria', (SELECT pg_get_viewdef('public.pnl_line_item'::regclass, true) LIKE '%feria_cierre%'),
    'rol', (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = 'public.rol_type'::regtype),
    'col', (SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || pg_get_expr(d.adbin, d.adrelid)
              FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = 'public.sales_session'::regclass AND a.attname = 'feria_v2' AND NOT a.attisdropped),
    'v2_rows', (SELECT count(*) FROM sales_session WHERE feria_v2),
    'agg_index', (SELECT pg_get_indexdef('public.idx_pedidos_one_aggregate_per_session'::regclass)),
    'tables', ${TABLE_ROW},
    'policies', (SELECT json_agg(pol.polname ORDER BY pol.polname) FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (${TABLES.map((x) => `'${x}'`).join(', ')})),
    'rows', (SELECT json_object_agg(t, n) FROM (VALUES ${TABLES.map((x) => `('${x}', (SELECT count(*) FROM ${x}))`).join(', ')}) v(t, n)),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0153 ?? {};
  const out = prev.evaluate(bodiesBack(ctx.repo, back(JSON.parse(JSON.stringify(s.prev)))), { ...ctx, deploymentCheck: false })
    // «0152 writes nothing» holds only right after 0152: with 0152 in use its tables carry the owner's rows (integrity is in post-0153.sql)
    .filter((c) => !c.label.startsWith('A ledger ') && !c.label.startsWith('0152 the migration writes nothing'));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const name = (id) => id.slice(0, id.indexOf('('));
  check('0153 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0153 the nineteen feria RPCs: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0153 bodies',
    eq(a.rpcs, RPC_IDS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${md5(name(id))}`)), JSON.stringify(a.rpcs));
  const internal = (a.internal ?? []).map((x) => x.split('|'));
  check('0153 the eleven internal feria helpers: invoker, owner postgres, no API EXECUTE, the 0153 bodies',
    internal.length === INTERNAL.length && internal.every((p) => p[1] === 'false' && p[2] === 'postgres' && p[4] === 'falsefalsefalse' && p[5] === md5(name(p[0]))),
    JSON.stringify(a.internal));
  check('0153 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0153 body',
    eq(a.fol, [`${FOL_NEW}|true|postgres|${OWN}|falsetruefalse|${md5('fin_operation_list')}`]), JSON.stringify(a.fol));
  check('0153 pnl_line_item carries the feria cash difference (feria_cierre)', a.pnl_feria === true, String(a.pnl_feria));
  check('0153 rol_type: ADMIN, OPERATOR, FERIA', eq((a.rol ?? []).filter((x) => ['ADMIN', 'OPERATOR', 'FERIA'].includes(x)), ['ADMIN', 'OPERATOR', 'FERIA']) && (a.rol ?? []).at(-1) === 'FERIA',
    JSON.stringify(a.rol));
  check('0153 sales_session.feria_v2 boolean NOT NULL DEFAULT false, no V2 session yet', a.col === 'boolean|true|false' && Number(a.v2_rows) === 0, `${a.col} / ${a.v2_rows}`);
  check('0153 idx_pedidos_one_aggregate_per_session: unique per session, aggregated and not CANCELLED',
    /UNIQUE INDEX idx_pedidos_one_aggregate_per_session ON public\.pedidos USING btree \(sales_session_id\) WHERE \(is_aggregated_retail AND \(estado <> 'CANCELLED'/.test(String(a.agg_index)),
    String(a.agg_index));
  check('0153 the eleven feria tables: RLS on, owner postgres, SELECT authenticated only (no INSERT/UPDATE/DELETE, no anon, no service_role), one policy',
    eq(a.tables, TABLES.map((t) => `${t}|true|postgres|truefalsefalsefalsefalsefalse|1`)), JSON.stringify(a.tables));
  check('0153 one ADMIN select policy per feria table', eq(a.policies, TABLES.map((t) => `${t}_admin_select`)), JSON.stringify(a.policies));
  check('0153 the migration writes nothing (feria tables empty)', Object.values(a.rows ?? { x: 1 }).every((n) => Number(n) === 0) && Object.keys(a.rows ?? {}).length === TABLES.length,
    JSON.stringify(a.rows));
  check('0153 DEFINER functions in public (rls_auto_enable aside): 217 (+ the nineteen RPCs)', Number(a.definers) === 217, String(a.definers));
  return out;
}
