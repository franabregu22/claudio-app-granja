/**
 * Verification profile ADR025_POST_0158 — the exact database state after target migrations 0001…0158 (erp-mejoras):
 *   0158 Cuentas a pagar (owner 2026-12-14): what a supplier has on account covers its open invoices by itself, the oldest first —
 *        fin_purchase_payment_status re-created (same columns, credited appended; other_payments / pending include it) and
 *        fin_payables_due re-created (on account takes the first open items of a plan). Nothing written; no function, trigger,
 *        grant or policy changes; DEFINER functions in public stay 222.
 *
 * The whole 0001…0157 state is verified by ADR025_POST_0157. Its expectations that change with 0158 are translated back before
 * evaluating it (and checked here exactly instead): the definitions of the two re-created views and the column list of
 * fin_purchase_payment_status. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0157.mjs';

export const NAME = 'ADR025_POST_0158';
export const THROUGH = '0158';
const MIGRATION = '0158_pagos_a_cuenta_proveedor_automaticos.sql';
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const STATUS_MD5 = 'a8765676d902e633db38c27880a3c561';
const DUE_MD5 = '73097d749e14ed7276c2befcd9791d4a';
const STATUS_COLS = 'purchase_id,purchase_root_id,supplier_id,supplier_name,supplier_invoice_number,fiscal_document_id,economic_date,amount_total,scheduled,debited,other_payments,pending,voided_instruments,due_date,planned_date';
// after 0158 → as ADR025_POST_0157 (and the profiles it chains) expects it (0157 state)
const SWAPS = [
  [STATUS_MD5, '87c08e47b0009216690d5e34679a70ca'],   // fin_purchase_payment_status (0124 definition)
  [DUE_MD5, 'd71403d090e59393170da51d2a5fb69d'],      // fin_payables_due (0121 definition)
  [`fin_purchase_payment_status:${STATUS_COLS},credited`, `fin_purchase_payment_status:${STATUS_COLS}`],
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
  'a0158', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0158'),
    'views', (SELECT coalesce(json_agg(c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname), '[]')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('fin_payables_due', 'fin_purchase_payment_status')),
    'status_cols', (SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'fin_purchase_payment_status'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0158 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0158 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0158 views fin_payables_due / fin_purchase_payment_status re-created: the 0158 definitions, security_invoker, owner postgres, SELECT for authenticated only',
    eq(a.views, [`fin_payables_due:${DUE_MD5}:${ACL}`, `fin_purchase_payment_status:${STATUS_MD5}:${ACL}`]), JSON.stringify(a.views).slice(0, 400));
  check('0158 fin_purchase_payment_status keeps every column in place and only appends credited', a.status_cols === `${STATUS_COLS},credited`, String(a.status_cols));
  check('0158 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 222, unchanged', Number(a.definers) === 222, String(a.definers));
  return out;
}
