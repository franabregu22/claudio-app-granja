/**
 * Verification profile ADR025_POST_0156 — the exact database state after target migrations 0001…0156 (erp-mejoras):
 *   0156 Pago a proveedor con Mercado Pago, cargado ahora y vinculado después (owner 2026-12-09): tables supplier_payment_mp,
 *        supplier_payment_mp_settlement, supplier_payment_mp_annulment (append-only, RLS, SELECT authenticated, one ADMIN policy each,
 *        sequences without API grants); DEFINER RPCs register_supplier_payment_mp, settle_supplier_payment_mp, annul_supplier_payment_mp
 *        (owner postgres, EXECUTE authenticated only); view fin_supplier_payment_mp_link (security_invoker, SELECT authenticated).
 *        Nothing written; DEFINER functions in public: 219 → 222.
 *
 * The whole 0001…0155 state is verified by ADR025_POST_0155. Its expectations that change with 0156 are translated back before
 * evaluating it (and checked here exactly instead): the three new DEFINER identities (list and count) and the ledger count / last version.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0155.mjs';

export const NAME = 'ADR025_POST_0156';
export const THROUGH = '0156';
const MIGRATION = '0156_pago_proveedor_mp_pendiente.sql';
const OWN = 'search_path=public, pg_temp';
const RPC_IDS = ['register_supplier_payment_mp(uuid,numeric,date,character varying,text)', 'settle_supplier_payment_mp(bigint,text,character varying,text)',
  'annul_supplier_payment_mp(bigint,text,character varying,date)'];
const RPC_NAMES = RPC_IDS.map((x) => x.slice(0, x.indexOf('(')));
const TABLES = ['supplier_payment_mp', 'supplier_payment_mp_settlement', 'supplier_payment_mp_annulment'];
const VIEW_GRANT = 'fin_supplier_payment_mp_link:authenticated:SELECT';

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
/** The 0155 expectations: without the three new DEFINER RPCs (in a list of identities, or in a count). */
function back(node, key) {
  if (Array.isArray(node)) {
    let arr = node;
    if (key === 'definers') arr = arr.filter((x) => !RPC_IDS.includes(x));
    arr = arr.filter((x) => x !== VIEW_GRANT);
    return arr.map((x) => back(x));
  }
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  // the exact grant lists of the earlier profiles know nothing of the new view (checked exactly here instead)
  if (typeof node === 'string' && node.includes(VIEW_GRANT)) return node.split(' ').filter((x) => x !== VIEW_GRANT).join(' ');
  const num = typeof node === 'number' || (typeof node === 'string' && /^\d+$/.test(node));
  if (key === 'definers' && num) return typeof node === 'number' ? node - RPC_IDS.length : String(Number(node) - RPC_IDS.length);
  return node;
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;
export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  const tables = TABLES.map((t) => `'${t}', (SELECT c.relrowsecurity::text || '|' || has_table_privilege('anon', c.oid, 'SELECT')::text
      || has_table_privilege('authenticated', c.oid, 'SELECT')::text || has_table_privilege('authenticated', c.oid, 'INSERT')::text
      || has_table_privilege('service_role', c.oid, 'SELECT')::text || '|' || (SELECT count(*) FROM pg_policy po WHERE po.polrelid = c.oid)
      || '|' || (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal AND tg.tgname LIKE '%\\_immutable')
      || '|' || has_sequence_privilege('authenticated', '${t}_id_seq', 'USAGE')::text || '|' || (SELECT count(*) FROM ${t})
      FROM pg_class c WHERE c.oid = 'public.${t}'::regclass)`).join(',\n      ');
  return `SELECT json_build_object('prev', ${prevSql},
  'a0156', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0156'),
    'rpcs', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${RPC_NAMES.map((x) => `'${x}'`).join(', ')})`)},
    'tables', json_build_object(${tables}),
    'view', (SELECT c.reloptions::text || '|' || has_table_privilege('anon', c.oid, 'SELECT')::text || has_table_privilege('authenticated', c.oid, 'SELECT')::text
             || has_table_privilege('service_role', c.oid, 'SELECT')::text FROM pg_class c WHERE c.oid = 'public.fin_supplier_payment_mp_link'::regclass),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0156 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger ') && !c.label.startsWith('0155 ledger row'));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0156 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const rpcs = (a.rpcs ?? []).map((x) => x.split('|'));
  check('0156 the three RPCs: one signature each, DEFINER, owner postgres, search_path public, pg_temp, EXECUTE authenticated only, the 0156 bodies',
    rpcs.length === 3 && RPC_IDS.every((id) => rpcs.some((p) => p[0] === id)) && rpcs.every((p) => p[1] === 'true' && p[2] === 'postgres' && p[3] === OWN
      && p[4] === 'falsetruefalse' && p[5] === bodyMd5(ctx.repo, MIGRATION, p[0].slice(0, p[0].indexOf('(')))), JSON.stringify(a.rpcs));
  for (const t of TABLES) {
    // RLS on | SELECT anon/auth/INSERT auth/SELECT service_role | 1 policy | 1 immutable trigger | sequence without USAGE | rows (whatever the owner did)
    const v = String((a.tables ?? {})[t]);
    check(`0156 ${t}: RLS, SELECT authenticated only (no INSERT), one ADMIN policy, append-only, sequence without API grants`,
      /^true\|falsetruefalsefalse\|1\|1\|false\|\d+$/.test(v), v);
  }
  check('0156 view fin_supplier_payment_mp_link: security_invoker, SELECT authenticated only', a.view === '{security_invoker=true}|falsetruefalse', String(a.view));
  check('0156 DEFINER functions in public (rls_auto_enable aside): 222 (219 + 3)', Number(a.definers) === 222, String(a.definers));
  return out;
}
