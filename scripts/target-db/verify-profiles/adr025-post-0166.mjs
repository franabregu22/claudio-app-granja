/**
 * Verification profile ADR025_POST_0166 — the exact database state after target migrations 0001…0166 (erp-mejoras):
 *   0166 Editar una cuota (el total acompaña) + un gasto en cuotas es una fila por cuota (owner 2026-12-17):
 *        fin_payables_due re-created (same columns; «of how many» = the highest cuota number), rectify_purchase_details re-created (same
 *        identity; the 0124 «pending expense with payments keeps its amount» lock skipped inside set_plan_item_amount only),
 *        fin_operation_list re-created (same 21-argument identity, the 0165 body + [0166]: one row per open cuota of a pending expense
 *        with a plan), the DEFINER set_plan_item_amount (EXECUTE authenticated only). Nothing written; DEFINER 231 → 232.
 *
 * The whole 0001…0165 state is verified by ADR025_POST_0165. Its expectations that change with 0166 are translated back before
 * evaluating it (and checked here exactly instead): the fin_operation_list body (md5 0166 → md5 0165), the rectify_purchase_details
 * body (md5 0166 → md5 0124), the fin_payables_due definition (md5 0166 → md5 0121) and the new DEFINER identity (lists and counts).
 * A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0165.mjs';

export const NAME = 'ADR025_POST_0166';
export const THROUGH = '0166';
const MIGRATION = '0166_editar_cuota_y_filas_por_cuota.sql';
const FOL_MIGRATION = '0165_rectificado_y_pago_mp_de_gasto.sql';   // the fin_operation_list body ADR025_POST_0165 pins
const RECT_MIGRATION = '0124_gastos_anular_y_editar.sql';           // the rectify_purchase_details body ADR025_POST_0165 (0124) pins
const DUE_0121 = 'd71403d090e59393170da51d2a5fb69d';               // md5(pg_get_viewdef) of fin_payables_due as 0121 created it
const DUE_0166 = '2a31933f7e186ba67fbc95c1b4cdba85';               // … as 0166 re-creates it
const OWN = 'search_path=public, pg_temp';
const FOL = 'fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text,date,date)';
const RECT = 'rectify_purchase_details(uuid,character varying,uuid,purchase_nature,date,uuid,character varying,numeric,numeric,text,jsonb)';
const SPA = 'set_plan_item_amount(bigint,numeric,character varying,text)';
// as ADR025_POST_0165 sees the state: without the new DEFINER identity (lists and counts)
const NEW_DEFINERS = [SPA];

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
function back(node, key, swaps) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x, undefined, swaps));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k, swaps);
    return o;
  }
  if (key === 'definers' && (typeof node === 'number' || /^\d+$/.test(String(node)))) {
    return typeof node === 'number' ? node - NEW_DEFINERS.length : String(Number(node) - NEW_DEFINERS.length);
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of swaps) s = s.split(now).join(old); return s; }
  return node;
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0166', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0166'),
    'fol', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'")},
    'rect', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'rectify_purchase_details'")},
    'spa', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'set_plan_item_amount'")},
    'due', (SELECT c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
              FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'fin_payables_due'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0166 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const swaps = [
    [md5('fin_operation_list'), bodyMd5(ctx.repo, FOL_MIGRATION, 'fin_operation_list')],
    [md5('rectify_purchase_details'), bodyMd5(ctx.repo, RECT_MIGRATION, 'rectify_purchase_details')],
    [DUE_0166, DUE_0121],
  ];
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev)), undefined, swaps), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0166 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0166 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0166 body',
    eq(a.fol, [`${FOL}|true|postgres|${OWN}|falsetruefalse|${md5('fin_operation_list')}`]), JSON.stringify(a.fol));
  check('0166 rectify_purchase_details: one identity, DEFINER, owner postgres, EXECUTE authenticated only, the 0166 body (lock skipped only inside set_plan_item_amount)',
    eq(a.rect, [`${RECT}|true|postgres|search_path=public, pg_temp|falsetruefalse|${md5('rectify_purchase_details')}`]), JSON.stringify(a.rect));
  check('0166 set_plan_item_amount: one signature, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0166 body',
    eq(a.spa, [`${SPA}|true|postgres|${OWN}|falsetruefalse|${md5('set_plan_item_amount')}`]), JSON.stringify(a.spa));
  check('0166 fin_payables_due: security_invoker, owner postgres, SELECT authenticated only, the 0166 definition',
    a.due === `fin_payables_due:${DUE_0166}:{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}`, String(a.due));
  check('0166 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 232 (231 + set_plan_item_amount)', Number(a.definers) === 232, String(a.definers));
  return out;
}
