/**
 * Verification profile ADR025_POST_0167 — the exact database state after target migrations 0001…0167 (erp-mejoras):
 *   0167 Pagar una cuota (o un gasto pendiente sin proveedor) con Mercado Pago y vincularla después (owner 2026-12-17):
 *        tables expense_payable_mp / _settlement / _annulment (immutable, RLS on, SELECT ADMIN only, no write grant), the helper
 *        expense_payable_mp_waiting (INVOKER), the DEFINER register_expense_payable_mp / settle_expense_payable_mp /
 *        annul_expense_payable_mp (EXECUTE authenticated only), the security_invoker view fin_expense_payable_mp_link.
 *        No existing object is re-created; nothing written; DEFINER 232 → 235.
 *
 * The whole 0001…0166 state is verified by ADR025_POST_0166. Its expectations that change with 0167 are translated back before
 * evaluating it (and checked here exactly instead): the three new DEFINER identities (lists and counts) and the grant of the new view.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0166.mjs';

export const NAME = 'ADR025_POST_0167';
export const THROUGH = '0167';
const MIGRATION = '0167_pago_cuota_mp_pendiente.sql';
const OWN = 'search_path=public, pg_temp';
const REG = 'register_expense_payable_mp(uuid,bigint,numeric,date,character varying,text)';
const SET = 'settle_expense_payable_mp(bigint,text,character varying,text)';
const ANU = 'annul_expense_payable_mp(bigint,text,character varying)';
const WAIT = 'expense_payable_mp_waiting(uuid,integer)';
// as ADR025_POST_0166 sees the state: without the new DEFINER identities (lists and counts)
const NEW_DEFINERS = [REG, SET, ANU];
const TABLES = ['expense_payable_mp', 'expense_payable_mp_annulment', 'expense_payable_mp_settlement'];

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
const VIEW_GRANT = 'fin_expense_payable_mp_link:authenticated:SELECT';
function back(node, key) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).filter((x) => x !== VIEW_GRANT).map((x) => back(x, undefined));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  // the exact grant lists of the earlier profiles know nothing of the new view (checked exactly here instead)
  if (typeof node === 'string' && node.includes(VIEW_GRANT)) return node.split(' ').filter((x) => x !== VIEW_GRANT).join(' ');
  if (key === 'definers' && (typeof node === 'number' || /^\d+$/.test(String(node)))) {
    return typeof node === 'number' ? node - NEW_DEFINERS.length : String(Number(node) - NEW_DEFINERS.length);
  }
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
  'a0167', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0167'),
    'fns', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname IN ('register_expense_payable_mp', 'settle_expense_payable_mp', 'annul_expense_payable_mp', 'expense_payable_mp_waiting')")},
    'tables', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT c.relname || ':' || c.relrowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
        || ':' || (SELECT count(*) FROM pg_policy po WHERE po.polrelid = c.oid) || ':' || (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal) AS t
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname LIKE 'expense_payable_mp%') q),
    'rows', (SELECT (SELECT count(*) FROM expense_payable_mp) || '/' || (SELECT count(*) FROM expense_payable_mp_settlement) || '/' || (SELECT count(*) FROM expense_payable_mp_annulment)),
    'view', (SELECT c.relname || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
              FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'fin_expense_payable_mp_link'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0167 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev)), undefined), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0167 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0167 functions: register / settle / annul DEFINER and the waiting helper INVOKER; owner postgres, pinned search_path, EXECUTE authenticated only, the 0167 bodies',
    eq(a.fns, [
      `${ANU}|true|postgres|${OWN}|falsetruefalse|${md5('annul_expense_payable_mp')}`,
      `${WAIT}|false|postgres|${OWN}|falsetruefalse|${md5('expense_payable_mp_waiting')}`,
      `${REG}|true|postgres|${OWN}|falsetruefalse|${md5('register_expense_payable_mp')}`,
      `${SET}|true|postgres|${OWN}|falsetruefalse|${md5('settle_expense_payable_mp')}`,
    ]), JSON.stringify(a.fns));
  check('0167 tables: RLS on, owner postgres, SELECT authenticated only (no write grant), one ADMIN select policy, the immutability trigger',
    eq(a.tables, TABLES.map((t) => `${t}:true:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:1:1`)), JSON.stringify(a.tables));
  check('0167 fin_expense_payable_mp_link: security_invoker, owner postgres, SELECT authenticated only',
    a.view === 'fin_expense_payable_mp_link:{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}', String(a.view));
  if (ctx.deploymentCheck) check('0167 nothing written by the migration (0 payments / 0 links / 0 annulments)', a.rows === '0/0/0', String(a.rows));
  check('0167 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 235 (232 + register / settle / annul)', Number(a.definers) === 235, String(a.definers));
  return out;
}
