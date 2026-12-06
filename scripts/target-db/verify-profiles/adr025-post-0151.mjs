/**
 * Verification profile ADR025_POST_0151 — the exact database state after target migrations 0001…0151 (erp-mejoras):
 *   0151 report_sales_line re-created (+ factura_a, canal, precio_final, subtotal_final at the end); pedidos.voided_by / void_reason
 *        (+ FK, CHECK); pedido_revert_delivery (internal, no API EXECUTE); void_delivered_order and undeliver_order (new DEFINER,
 *        EXECUTE authenticated only); pedidos_numero_entrega_guard re-created (delivered_by back to NULL only on DELIVERED → PENDING).
 *        Nothing written; DEFINER functions in public: 187 → 189 (+ rls_auto_enable).
 *
 * The whole 0001…0150 state is verified by ADR025_POST_0150. Its expectations that change with 0151 are translated back before
 * evaluating it (and checked here exactly instead): the two new DEFINER identities and the DEFINER counts. Its query is rewritten
 * in ONE place: ADR018_POST_0100's «responsible on an order that is not delivered» now excludes an annulled delivered order
 * (voided_by set — it keeps who delivered it, by design); every other order still must have none. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0150.mjs';

export const NAME = 'ADR025_POST_0151';
export const THROUGH = '0151';
const MIGRATION = '0151_ventas_anular_deshacer_entrega.sql';
const NEW_DEFINERS = ['undeliver_order(uuid,text)', 'void_delivered_order(uuid,text)'];
const OWN = 'search_path=public, pg_temp';
const BY_ON_NOT_DELIVERED = "(SELECT count(*) FROM pedidos WHERE delivered_by IS NOT NULL AND estado <> 'DELIVERED')";
const BY_ON_NOT_DELIVERED_0151 = "(SELECT count(*) FROM pedidos WHERE delivered_by IS NOT NULL AND estado <> 'DELIVERED' AND voided_by IS NULL)";
const VIEW_COLUMNS = ['business_date|date', 'period|date', 'pedido_id|uuid', 'numero_pedido|bigint', 'cliente_id|uuid', 'cliente_nombre|text',
  'pedido_linea_id|uuid', 'producto_id|uuid', 'producto_nombre|character varying', 'cantidad|numeric', 'precio_unitario|numeric', 'subtotal|numeric',
  'sales_session_id|uuid', 'is_aggregated_retail|boolean', 'factura_a|boolean', 'canal|text', 'precio_final|numeric', 'subtotal_final|numeric'];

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
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && (typeof node === 'number' || (typeof node === 'string' && /^\d+$/.test(node)))) return typeof node === 'number' ? node - 2 : String(Number(node) - 2);
  return node;
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;

export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  if (prevSql.split(BY_ON_NOT_DELIVERED).length !== 2) throw new Error(`profile ${NAME}: the ADR018_POST_0100 responsible check was not found exactly once`);
  return `SELECT json_build_object('prev', ${prevSql.replace(BY_ON_NOT_DELIVERED, BY_ON_NOT_DELIVERED_0151)},
  'a0151', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0151'),
    'rpcs', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname IN ('void_delivered_order', 'undeliver_order')")},
    'revert', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'pedido_revert_delivery'")},
    'guard', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'pedidos_numero_entrega_guard'")},
    'view_cols', (SELECT json_agg(column_name || '|' || data_type ORDER BY ordinal_position) FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'report_sales_line'),
    'view_invoker', (SELECT coalesce(array_to_string(reloptions, ','), '') FROM pg_class WHERE oid = 'public.report_sales_line'::regclass),
    'view_grants', (SELECT has_table_privilege('authenticated', 'public.report_sales_line', 'SELECT')::text || has_table_privilege('anon', 'public.report_sales_line', 'SELECT')::text),
    'void_cols', (SELECT json_agg(column_name || '|' || data_type ORDER BY column_name) FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'pedidos' AND column_name IN ('voided_by', 'void_reason')),
    'void_check', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'chk_pedidos_void_coherent' AND conrelid = 'public.pedidos'::regclass),
    'void_fk', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'pedidos_voided_by_fkey' AND conrelid = 'public.pedidos'::regclass),
    'voided_incoherent', (SELECT count(*) FROM pedidos WHERE voided_by IS NOT NULL AND (estado <> 'CANCELLED' OR delivered_date IS NULL)),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0151 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  check('0151 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0151 void_delivered_order / undeliver_order: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0151 bodies',
    eq(a.rpcs, [`undeliver_order(uuid,text)|true|postgres|${OWN}|falsetruefalse|${md5('undeliver_order')}`,
      `void_delivered_order(uuid,text)|true|postgres|${OWN}|falsetruefalse|${md5('void_delivered_order')}`]), JSON.stringify(a.rpcs));
  check('0151 pedido_revert_delivery: invoker, owner postgres, no API EXECUTE, the 0151 body',
    eq(a.revert, [`pedido_revert_delivery(pedidos,text)|false|postgres|${OWN}|falsefalsefalse|${md5('pedido_revert_delivery')}`]), JSON.stringify(a.revert));
  check('0151 pedidos_numero_entrega_guard: the 0151 body (delivered_by back to NULL only on DELIVERED → PENDING), no API EXECUTE',
    eq(a.guard, [`pedidos_numero_entrega_guard()|false|postgres|search_path=public|falsefalsefalse|${md5('pedidos_numero_entrega_guard')}`]), JSON.stringify(a.guard));
  check('0151 report_sales_line: the 14 columns of 0046 unchanged + factura_a, canal, precio_final, subtotal_final', eq(a.view_cols, VIEW_COLUMNS), JSON.stringify(a.view_cols));
  check('0151 report_sales_line still security_invoker; SELECT authenticated, not anon', a.view_invoker === 'security_invoker=true' && a.view_grants === 'truefalse',
    `${a.view_invoker} / ${a.view_grants}`);
  check('0151 pedidos.voided_by uuid / void_reason text, FK to perfiles, coherence CHECK',
    eq(a.void_cols, ['void_reason|text', 'voided_by|uuid']) && /REFERENCES perfiles\(id\)/.test(String(a.void_fk)) && /voided_by IS NULL/.test(String(a.void_check)),
    `${JSON.stringify(a.void_cols)} / ${a.void_fk} / ${a.void_check}`);
  check('0151 every annulled order is a CANCELLED order that had been delivered', Number(a.voided_incoherent) === 0, String(a.voided_incoherent));
  check('0151 DEFINER functions in public (rls_auto_enable aside): 189 (+ void_delivered_order, undeliver_order)', Number(a.definers) === 189, String(a.definers));
  return out;
}
