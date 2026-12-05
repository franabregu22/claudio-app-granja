/**
 * Verification profile ADR025_POST_0149 — the exact database state after target migrations 0001…0149 (erp-mejoras):
 *   0148 fin_purchase_mp_link re-created from 0142: a candidate Mercado Pago outflow only within one day of the expense date.
 *   0149 the WhatsApp bot records a partner withdrawal: wa.draft type OWNER_WITHDRAWAL, wa.selectable_socios / wa.socio_check /
 *        wa.confirm_withdrawal, wa.validate_payload wrapped again (the 0111 body moved to wa.validate_payload_0111), and the four
 *        entry points wa_propose / wa_correct / wa_confirm / wa_context wrapped again (their bodies moved, unchanged, to
 *        wa.propose_0106 / wa.correct_0111 / wa.confirm_0111 / wa.context_0134). Nothing written; DEFINER functions in public stay 186
 *        (+ rls_auto_enable).
 *
 * The whole 0001…0147 state is verified by ADR025_POST_0147. Its expectations that change with 0148 / 0149 are translated back
 * before evaluating it (and checked here exactly instead): the four entry-point bodies, the wa function inventory, the moved
 * DEFINER bodies in wa, the wa.validate_payload body, the wa.draft type CHECK and the fin_purchase_mp_link definition. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0147.mjs';

export const NAME = 'ADR025_POST_0149';
export const THROUGH = '0149';
const M0148 = '0148_vincular_mp_misma_fecha.sql';
const M0149 = '0149_wa_retiro_socios.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
// after 0149 → as ADR025_POST_0147 expects it (0147 state)
const SWAPS = [
  ['808e7bc52a4b3ec66295eef662ad187e', 'b11d8c590b3c0c9c7e5287af095e6d80'],   // wa_confirm
  ['2081708e5bdbda3dea53a22a83fb15fc', '6b5dd85ae431454af5756464954781a0'],   // wa_correct
  ['f084f0016f041c40c65cae862d3b87e2', '97fc02c6d69b5ee68a0f83f9e91e6c2d'],   // wa_propose
  ['58831d7280159799b509962380b61822', '83be9dccac8bd9cfbd539779ad852b2c'],   // wa_context
  ['fe9b9d1955a862cc94bf6742aeed9f82', '64ef5fab3be92aa8e543e1d3ef82f0c0'],   // wa.validate_payload
  ['44|13|0|postgres|28842f07d4ce44f0e9779be86c45ab84', '36|9|0|postgres|2b03b4589977bcb96bd2631fe4edc0e2'],   // wa function inventory
  ['e990e278c45339d1edd1583309e69598', '4d9f80a89bb97a687206945595c3086f'],   // fin_purchase_mp_link (0148)
  ["'PENDING_EXPENSE'::text, 'OWNER_WITHDRAWAL'::text]", "'PENDING_EXPENSE'::text]"],   // wa.draft type CHECK
];
const NEW_WA_DEFINERS = ['wa.propose_0106(bigint,text,jsonb)', 'wa.correct_0111(bigint,uuid,integer,jsonb)', 'wa.confirm_0111(bigint,uuid,integer)', 'wa.context_0134(bigint)'];
// 0149 exactly
const ENTRY = [
  `wa_confirm(bigint,uuid,integer)|true|postgres|${OWN}|falsetruefalse|808e7bc52a4b3ec66295eef662ad187e`,
  `wa_context(bigint)|true|postgres|${OWN}|falsetruefalse|58831d7280159799b509962380b61822`,
  `wa_correct(bigint,uuid,integer,jsonb)|true|postgres|${OWN}|falsetruefalse|2081708e5bdbda3dea53a22a83fb15fc`,
  `wa_propose(bigint,text,jsonb)|true|postgres|${OWN}|falsetruefalse|f084f0016f041c40c65cae862d3b87e2`];
const WA_FN = ['confirm_0111', 'confirm_withdrawal', 'context_0134', 'correct_0111', 'propose_0106', 'selectable_socios', 'socio_check', 'validate_payload', 'validate_payload_0111'];
const WA_FUNCTIONS = [
  `wa.confirm_0111(bigint,uuid,integer)|true|postgres|${OWN}|falsefalsefalse|b11d8c590b3c0c9c7e5287af095e6d80`,
  `wa.confirm_withdrawal(bigint,uuid,integer)|false|postgres|${OWN}|falsefalsefalse|9c77307a8a10d7425d10970211c11815`,
  `wa.context_0134(bigint)|true|postgres|${OWN}|falsefalsefalse|83be9dccac8bd9cfbd539779ad852b2c`,
  `wa.correct_0111(bigint,uuid,integer,jsonb)|true|postgres|${OWN}|falsefalsefalse|6b5dd85ae431454af5756464954781a0`,
  `wa.propose_0106(bigint,text,jsonb)|true|postgres|${OWN}|falsefalsefalse|97fc02c6d69b5ee68a0f83f9e91e6c2d`,
  `wa.selectable_socios()|false|postgres|${OWN}|falsefalsefalse|62ca2abe9da004fda301db1e67b8f4e1`,
  `wa.socio_check(uuid,boolean)|false|postgres|${OWN}|falsefalsefalse|37970d632222eb0bbd342b124fda684d`,
  `wa.validate_payload(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|fe9b9d1955a862cc94bf6742aeed9f82`,
  `wa.validate_payload_0111(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|64ef5fab3be92aa8e543e1d3ef82f0c0`];
const VIEW = 'e990e278c45339d1edd1583309e69598:{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const DRAFT_TYPES = "CHECK ((type = ANY (ARRAY['CASUAL_EXPENSE'::text, 'CASUAL_WITH_INVOICE'::text, 'SUPPLIER_CREDIT_PURCHASE'::text, 'SUPPLIER_PURCHASE_WITH_INVOICE'::text, 'VAT_ONLY_DOCUMENT'::text, 'PENDING_EXPENSE'::text, 'OWNER_WITHDRAWAL'::text])))";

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
  'a0149', json_build_object(
    'ledger', (SELECT coalesce(json_agg(filename || '|' || sha256 ORDER BY version), '[]') FROM migration_ledger.applied WHERE version IN ('0148', '0149')),
    'entry', ${FN_ROW('public', ['wa_propose', 'wa_correct', 'wa_confirm', 'wa_context'])},
    'wa_functions', ${FN_ROW('wa', WA_FN)},
    'view', (SELECT md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
               FROM pg_class c WHERE c.oid = 'public.fin_purchase_mp_link'::regclass),
    'window', (SELECT position('(abs((v.business_date - cur.economic_date)) <= 1)' IN pg_get_viewdef('public.fin_purchase_mp_link'::regclass)) > 0),
    'draft_types', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'wa.draft'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%PENDING_EXPENSE%'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'),
    'withdrawal_drafts', (SELECT count(*) FROM wa.draft WHERE type = 'OWNER_WITHDRAWAL'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0149 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0148 / 0149 ledger rows = repository files (name + full sha256)',
    eq(a.ledger, [`${M0148}|${shaOf(ctx.repo, M0148)}`, `${M0149}|${shaOf(ctx.repo, M0149)}`]), JSON.stringify(a.ledger).slice(0, 200));
  check('0148 fin_purchase_mp_link re-created (candidates within one day of the expense date): definition, security_invoker, owner postgres, SELECT authenticated only',
    a.view === VIEW && a.window === true, `${a.view} window=${a.window}`);
  check('0149 entry points wa_propose / wa_correct / wa_confirm / wa_context: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0149 bodies',
    eq(a.entry, ENTRY), JSON.stringify(a.entry).slice(0, 600));
  check('0149 wa functions: the moved bodies unchanged (DEFINER), the new helpers and wa.validate_payload (invoker); no API EXECUTE, owner postgres',
    eq(a.wa_functions, WA_FUNCTIONS), JSON.stringify(a.wa_functions).slice(0, 900));
  check('0149 wa.draft accepts the type OWNER_WITHDRAWAL', a.draft_types === DRAFT_TYPES, String(a.draft_types));
  check('0149 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 186, unchanged', Number(a.definers) === 186, String(a.definers));
  if (ctx.deploymentCheck) check('DEPLOYMENT CHECK 0149: no withdrawal draft yet', Number(a.withdrawal_drafts) === 0, String(a.withdrawal_drafts));
  return out;
}
