/**
 * Verification profile ADR025_POST_0157 — the exact database state after target migrations 0001…0157 (erp-mejoras):
 *   0157 WhatsApp (owner 2026-12-09): an invoice left to pay whose issuer CUIT is a supplier's goes to that supplier's account;
 *        «solo crédito fiscal» after the photo turns the open expense draft into a VAT-only document; wa_context lists the suppliers
 *        with CUIT and the sender's messages after the current one (≤ 10 min). wa.validate_payload / wa.dispatch wrapped again (the
 *        bodies moved, unchanged, to wa.validate_payload_0149 / wa.dispatch_0111); the entry points wa_correct / wa_context wrapped again
 *        (bodies moved, unchanged, to wa.correct_0149 / wa.context_0149). Nothing written; DEFINER functions in public stay 222.
 *
 * The whole 0001…0156 state is verified by ADR025_POST_0156. Its expectations that change with 0157 are translated back before
 * evaluating it (and checked here exactly instead): the two entry-point bodies, the wa.validate_payload / wa.dispatch bodies, the wa
 * function inventory and the two DEFINER bodies moved to wa. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0156.mjs';

export const NAME = 'ADR025_POST_0157';
export const THROUGH = '0157';
const MIGRATION = '0157_wa_factura_proveedor_y_solo_credito.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
// after 0157 → as ADR025_POST_0156 expects it (0156 state)
const SWAPS = [
  ['7172e0baf9a6843f256f4d461ef0467d', '2081708e5bdbda3dea53a22a83fb15fc'],   // wa_correct
  ['f19346a632b0153ca01908f565554277', '58831d7280159799b509962380b61822'],   // wa_context
  ['1853803a171f0e16a7d12448f8d5abde', 'fe9b9d1955a862cc94bf6742aeed9f82'],   // wa.validate_payload
  ['2882acd679e0e96d8a306c258b5447a5', 'e423d89e60d077c6f97ea1d658499fe3'],   // wa.dispatch
  ['48|15|0|postgres|1a275d2f4840d732a1dfc159387ccbd6', '44|13|0|postgres|ff7ca1d827fb9b5486d1164d4979c67f'],   // wa function inventory
];
const NEW_WA_DEFINERS = ['wa.correct_0149(bigint,uuid,integer,jsonb)', 'wa.context_0149(bigint)'];
// 0157 exactly
const ENTRY = [
  `wa_context(bigint)|true|postgres|${OWN}|falsetruefalse|f19346a632b0153ca01908f565554277`,
  `wa_correct(bigint,uuid,integer,jsonb)|true|postgres|${OWN}|falsetruefalse|7172e0baf9a6843f256f4d461ef0467d`];
const WA_FN = ['validate_payload', 'validate_payload_0149', 'dispatch', 'dispatch_0111', 'correct_0149', 'context_0149'];
const WA_FUNCTIONS = [
  `wa.context_0149(bigint)|true|postgres|${OWN}|falsefalsefalse|58831d7280159799b509962380b61822`,
  `wa.correct_0149(bigint,uuid,integer,jsonb)|true|postgres|${OWN}|falsefalsefalse|2081708e5bdbda3dea53a22a83fb15fc`,
  `wa.dispatch(wa.draft,text)|false|postgres|${OWN}|falsefalsefalse|2882acd679e0e96d8a306c258b5447a5`,
  `wa.dispatch_0111(wa.draft,text)|false|postgres|${OWN}|falsefalsefalse|e423d89e60d077c6f97ea1d658499fe3`,
  `wa.validate_payload(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|1853803a171f0e16a7d12448f8d5abde`,
  `wa.validate_payload_0149(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|fe9b9d1955a862cc94bf6742aeed9f82`];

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
  if (Array.isArray(node)) {
    const arr = key === 'wa_definers' ? node.filter((x) => !NEW_WA_DEFINERS.includes(x)) : node;
    return arr.map((x) => back(x));
  }
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of SWAPS) s = s.split(now).join(old); return s; }
  return node;
}
const FN_ROW = (schema, names) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t
    FROM pg_proc p WHERE p.pronamespace = '${schema}'::regnamespace AND p.proname IN (${names.map(lit).join(', ')})) q)`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0157', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0157'),
    'entry', ${FN_ROW('public', ['wa_correct', 'wa_context'])},
    'wa_functions', ${FN_ROW('wa', WA_FN)},
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0157 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0157 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0157 entry points wa_correct / wa_context: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0157 bodies',
    eq(a.entry, ENTRY), JSON.stringify(a.entry).slice(0, 600));
  check('0157 wa functions: wa.validate_payload / wa.dispatch (invoker) wrap the moved bodies; wa.correct_0149 / wa.context_0149 keep the 0149 bodies (DEFINER); no API EXECUTE, owner postgres',
    eq(a.wa_functions, WA_FUNCTIONS), JSON.stringify(a.wa_functions).slice(0, 900));
  check('0157 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 222, unchanged', Number(a.definers) === 222, String(a.definers));
  return out;
}
