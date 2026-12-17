/**
 * Verification profile ADR025_POST_0165 — the exact database state after target migrations 0001…0165 (erp-mejoras):
 *   0165 Rectificado + pago de un gasto pendiente / cuota con una salida de Mercado Pago (owner 2026-12-17):
 *        fin_operation_list re-created (same 21-argument identity, the 0153 body + [0165]: a reversed expense payment and its reversal,
 *        and a withdrawal / aporte annulled in full and its compensations, are not rows; every row carries rectificado); the DEFINER
 *        pay_pending_expense_mp (EXECUTE authenticated only). Nothing written; DEFINER 230 → 231.
 *
 * The whole 0001…0164 state is verified by ADR025_POST_0164. Its expectations that change with 0165 are translated back before
 * evaluating it (and checked here exactly instead): the fin_operation_list body (md5 0165 → md5 0153) and the new DEFINER identity
 * (lists and counts). A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0164.mjs';

export const NAME = 'ADR025_POST_0165';
export const THROUGH = '0165';
const MIGRATION = '0165_rectificado_y_pago_mp_de_gasto.sql';
const FOL_MIGRATION = '0153_feria_v2.sql';   // the fin_operation_list body ADR025_POST_0164 (and the profiles it chains) pins
const OWN = 'search_path=public, pg_temp';
const FOL = 'fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text,date,date)';
const PAY = 'pay_pending_expense_mp(uuid,text,character varying,bigint,text)';
// as ADR025_POST_0164 sees the state: without the new DEFINER identity (lists and counts)
const NEW_DEFINERS = [PAY];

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
  'a0165', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0165'),
    'fol', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'")},
    'pay', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'pay_pending_expense_mp'")},
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0165 ?? {};
  const swaps = [[bodyMd5(ctx.repo, MIGRATION, 'fin_operation_list'), bodyMd5(ctx.repo, FOL_MIGRATION, 'fin_operation_list')]];
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev)), undefined, swaps), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  check('0165 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0165 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0165 body',
    eq(a.fol, [`${FOL}|true|postgres|${OWN}|falsetruefalse|${md5('fin_operation_list')}`]), JSON.stringify(a.fol));
  check('0165 pay_pending_expense_mp: one signature, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0165 body',
    eq(a.pay, [`${PAY}|true|postgres|${OWN}|falsetruefalse|${md5('pay_pending_expense_mp')}`]), JSON.stringify(a.pay));
  check('0165 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 231 (230 + pay_pending_expense_mp)', Number(a.definers) === 231, String(a.definers));
  return out;
}
