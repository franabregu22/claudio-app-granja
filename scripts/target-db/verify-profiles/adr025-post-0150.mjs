/**
 * Verification profile ADR025_POST_0150 — the exact database state after target migrations 0001…0150 (erp-mejoras):
 *   0150 fin_cash_flow_detail (new: the operations of one cell of Caja → Flujo de caja; DEFINER, EXECUTE authenticated only) and
 *        wa.confirm_withdrawal re-created (its result also names the socio and the account; still internal). Nothing written;
 *        DEFINER functions in public: 186 → 187 (+ rls_auto_enable).
 *
 * The whole 0001…0149 state is verified by ADR025_POST_0149. Its expectations that change with 0150 are translated back before
 * evaluating it (and checked here exactly instead): the new DEFINER identity, the DEFINER counts, the wa function inventory and the
 * confirm_withdrawal body. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0149.mjs';

export const NAME = 'ADR025_POST_0150';
export const THROUGH = '0150';
const MIGRATION = '0150_flujo_detalle_y_retiro_nombres.sql';
const NEW_DEFINER = 'fin_cash_flow_detail(date,date,text,text,text)';
const OWN = 'search_path=public, pg_temp';
// after 0150 → as ADR025_POST_0149 expects it
const SWAPS = [
  ['44|13|0|postgres|ff7ca1d827fb9b5486d1164d4979c67f', '44|13|0|postgres|28842f07d4ce44f0e9779be86c45ab84'],   // wa function inventory
  ['fa3227f735db1e112175fee3b39739d8', '9c77307a8a10d7425d10970211c11815'],   // wa.confirm_withdrawal body
];
const CONFIRM_WITHDRAWAL = `wa.confirm_withdrawal(bigint,uuid,integer)|false|postgres|${OWN}|falsefalsefalse|fa3227f735db1e112175fee3b39739d8`;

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
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => x !== NEW_DEFINER) : node).map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && (typeof node === 'number' || (typeof node === 'string' && /^\d+$/.test(node)))) return typeof node === 'number' ? node - 1 : String(Number(node) - 1);
  if (typeof node === 'string') { let s = node; for (const [now, old] of SWAPS) s = s.split(now).join(old); return s; }
  return node;
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0150', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0150'),
    'detail', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_cash_flow_detail'")},
    'confirm', ${FN_ROW("p.pronamespace = 'wa'::regnamespace AND p.proname = 'confirm_withdrawal'")},
    'cash_flow', (SELECT md5(replace(p.prosrc, E'\\r', '')) FROM pg_proc p WHERE p.oid = 'public.fin_cash_flow(date,date,text)'::regprocedure),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0150 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0150 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0150 fin_cash_flow_detail: one signature, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0150 body',
    eq(a.detail, [`${NEW_DEFINER}|true|postgres|${OWN}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, 'fin_cash_flow_detail')}`]), JSON.stringify(a.detail));
  check('0150 wa.confirm_withdrawal re-created (names the socio and the account): invoker, owner postgres, no API EXECUTE',
    eq(a.confirm, [CONFIRM_WITHDRAWAL]), JSON.stringify(a.confirm));
  check('0150 fin_cash_flow untouched (the 0130 body)', a.cash_flow === bodyMd5(ctx.repo, '0130_gastos_revertir_pago.sql', 'fin_cash_flow'), String(a.cash_flow));
  check('0150 DEFINER functions in public (rls_auto_enable aside): 187 (+ fin_cash_flow_detail)', Number(a.definers) === 187, String(a.definers));
  return out;
}
