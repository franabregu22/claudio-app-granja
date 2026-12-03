/**
 * Verification profile ADR025_POST_0147 — the exact database state after target migrations 0001…0147 (erp-mejoras):
 *   0147 reverse_expense_payment re-created from 0130 without the PAYMENT_IN_PLAN refusal; payment_plan_item_covered re-created from
 *        0123 leaving reversed payments out. Nothing written; no new object; DEFINER functions in public stay 187.
 *
 * The whole 0001…0146 state is verified by ADR025_POST_0146; before evaluating it the two re-created bodies are translated back to the
 * bodies the earlier profiles pinned. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0146.mjs';

export const NAME = 'ADR025_POST_0147';
export const THROUGH = '0147';
const MIGRATION = '0147_revertir_pago_de_cuota.sql';
const OLD_BODY = { reverse_expense_payment: '0130_gastos_revertir_pago.sql', payment_plan_item_covered: '0123_cartera_cheques_endoso.sql' };
const SP_DEF = 'search_path=public, pg_temp';
const SP_SQL = 'search_path=public';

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
function back(node, swaps) {
  if (Array.isArray(node)) return node.map((x) => back(x, swaps));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, swaps);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of swaps) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0147', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0147'),
    'functions', (SELECT coalesce(json_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
        || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
        || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        || '|' || md5(replace(p.prosrc, E'\r', '')) ORDER BY p.oid::regprocedure::text), '[]')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('reverse_expense_payment', 'payment_plan_item_covered')),
    'lifted', (SELECT bool_and(position('PAYMENT_IN_PLAN:' IN p.prosrc) = 0) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'reverse_expense_payment'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0147 ?? {};
  const swaps = Object.entries(OLD_BODY).map(([fn, file]) => [bodyMd5(ctx.repo, MIGRATION, fn), bodyMd5(ctx.repo, file, fn)]);
  const p = back(JSON.parse(JSON.stringify(s.prev)), swaps);
  const out = prev.evaluate(p, { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0147 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const b = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  check('0147 reverse_expense_payment (DEFINER) and payment_plan_item_covered re-created: one overload each, owner postgres, pinned search_path, EXECUTE authenticated only, the 0147 bodies',
    eq(a.functions ?? [], [
      `payment_plan_item_covered(bigint)|false|postgres|${SP_SQL}|falsetruefalse|${b('payment_plan_item_covered')}`,
      `reverse_expense_payment(uuid,bigint,text,character varying)|true|postgres|${SP_DEF}|falsetruefalse|${b('reverse_expense_payment')}`,
    ]), JSON.stringify(a.functions ?? []).slice(0, 500));
  check('0147 the payment of a cuota is no longer refused (no PAYMENT_IN_PLAN in the body)', a.lifted === true, String(a.lifted));
  check('0147 DEFINER functions in public (pg_proc.prosecdef): 187, unchanged', Number(a.definers) === 187, String(a.definers));
  return out;
}
