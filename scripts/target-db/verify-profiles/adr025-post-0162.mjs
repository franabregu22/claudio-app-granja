/**
 * Verification profile ADR025_POST_0162 — the exact database state after target migrations 0001…0162 (erp-mejoras):
 *   0162 Redondeo de la cuenta corriente de un cliente (owner 2026-12-15): table client_rounding (ADMIN read, no direct write) and the
 *        DEFINER RPCs register_client_rounding / reverse_client_rounding (an ADJUSTMENT / REVERSAL in client_ledger; no money). DEFINER
 *        count 224 → 226.
 *
 * The whole 0001…0161 state is verified by ADR025_POST_0161; it sees the state without the two new DEFINER identities (lists and
 * counts translated back), which are checked here exactly instead. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0161.mjs';

export const NAME = 'ADR025_POST_0162';
export const THROUGH = '0162';
const MIGRATION = '0162_redondeo_cobros_clientes.sql';
const FUNCS = ['register_client_rounding', 'reverse_client_rounding'];
// as ADR025_POST_0161 sees the state: without the two new DEFINER identities (lists and counts)
const NEW_DEFINERS = ['register_client_rounding(character varying,uuid,date,numeric,text)', 'reverse_client_rounding(uuid,text)'];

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

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0162', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0162'),
    'table', (SELECT c.relrowsecurity || ':' || c.relforcerowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'client_rounding'),
    'columns', (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NN' ELSE '' END, ', ' ORDER BY a.attnum)
                  FROM pg_attribute a WHERE a.attrelid = 'public.client_rounding'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
    'constraints', (SELECT string_agg(conname || ':' || contype::text, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.client_rounding'::regclass),
    'policies', (SELECT string_agg(polname || ':' || polcmd::text || ':' || pg_get_expr(polqual, polrelid), ',' ORDER BY polname) FROM pg_policy WHERE polrelid = 'public.client_rounding'::regclass),
    'funcs', (SELECT json_object_agg(p.proname, md5(p.prosrc) || ':' || p.prosecdef || ':' || pg_get_function_identity_arguments(p.oid) || ':' || coalesce(p.proacl::text, 'NULL')
                                     || ':' || coalesce(array_to_string(p.proconfig, ';'), '-'))
                FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${FUNCS.map((f) => `'${f}'`).join(', ')})),
    'rows', (SELECT count(*) FROM client_rounding),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0162 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0162 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0162 client_rounding: RLS on, owner postgres, SELECT for authenticated only',
    a.table === 'true:false:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}', String(a.table));
  check('0162 client_rounding columns',
    a.columns === 'id uuid NN, idempotency_key character varying(120) NN, cliente_id uuid NN, amount numeric(15,2) NN, effective_date date NN, '
      + 'client_ledger_id bigint NN, note text, created_by uuid, created_at timestamp with time zone NN, reversed_at timestamp with time zone, '
      + 'reversed_by uuid, reversal_reason text, reversal_ledger_id bigint', String(a.columns));
  check('0162 client_rounding constraints (amount ≠ 0 and ≤ 5.000, complete reversal, keys, references)',
    a.constraints === 'client_rounding_amount_check:c,client_rounding_client_ledger_id_fkey:f,client_rounding_client_ledger_id_key:u,'
      + 'client_rounding_cliente_id_fkey:f,client_rounding_created_by_fkey:f,client_rounding_idempotency_key_key:u,client_rounding_pkey:p,'
      + 'client_rounding_reversal_complete:c,client_rounding_reversal_ledger_id_fkey:f,client_rounding_reversal_ledger_id_key:u,client_rounding_reversed_by_fkey:f',
    String(a.constraints));
  check('0162 client_rounding policy: ADMIN select only', a.policies === "client_rounding_admin_select:r:(current_app_role() = 'ADMIN'::text)", String(a.policies));
  const bodies = bodiesOf(ctx.repo);
  const f = a.funcs ?? {};
  check('0162 register_client_rounding = the file body, SECURITY DEFINER, search_path public, pg_temp, EXECUTE authenticated only',
    f.register_client_rounding === `${bodies.register_client_rounding}:true:p_idempotency_key character varying, p_cliente_id uuid, p_effective_date date, p_expected_amount numeric, p_note text:`
      + '{postgres=X/postgres,authenticated=X/postgres}:search_path=public, pg_temp', String(f.register_client_rounding));
  check('0162 reverse_client_rounding = the file body, SECURITY DEFINER, search_path public, pg_temp, EXECUTE authenticated only',
    f.reverse_client_rounding === `${bodies.reverse_client_rounding}:true:p_rounding_id uuid, p_reason text:`
      + '{postgres=X/postgres,authenticated=X/postgres}:search_path=public, pg_temp', String(f.reverse_client_rounding));
  check('0162 client_rounding rows: a number (0 right after the apply)', Number.isInteger(Number(a.rows)), String(a.rows));
  check('0162 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 226 (224 + the two rounding RPCs)', Number(a.definers) === 226, String(a.definers));
  return out;
}
