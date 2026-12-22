/**
 * Verification profile ADR025_POST_0174 — the exact database state after target migrations 0001…0174 (erp-mejoras):
 *   0174 Permisos (owner 2026-12-22): every RLS policy in public that calls current_app_role() calls it as (SELECT current_app_role())
 *        — evaluated once per query instead of once per row. Same meaning; storage policies untouched.
 *   0174 Reserva de Mercado Pago (owner 2026-12-22): account «Mercado Pago – Reserva»; tables mp_reserve_deposit / mp_reserve_yield /
 *        mp_reserve_yield_annulment (immutable, RLS, SELECT ADMIN); internal mp_reserve_account / mp_reserve_balance /
 *        mp_reserve_yield_post; DEFINER entry points mp_reserve_deposit_to_reserve, mp_reserve_return, mp_reserve_update_balance,
 *        mp_reserve_yield_annul (EXECUTE authenticated only). pnl_line_item / pnl_line_detail / fin_mp_report_activity re-created
 *        (reserve yield line, OWN_TRANSFER for the pass to the reserve); fin_movement_class re-created (labels). DEFINER 242 → 246.
 *
 * The whole 0001…0173 state is verified by ADR025_POST_0173. Its expectations that change with 0174 are translated back before
 * evaluating it (and checked here exactly instead): the wrapped policy expressions, the re-created view definitions and function
 * body (md5 0174 → the md5 the previous profiles pin) and the new DEFINER identities (lists and counts).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0173.mjs';

export const NAME = 'ADR025_POST_0174';
export const THROUGH = '0174';
const MIGRATION = '0174_permisos_rapidos_y_reserva_mp.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
const ENTRY = [
  'mp_reserve_deposit_to_reserve(text)',
  'mp_reserve_return(text)',
  'mp_reserve_update_balance(date,numeric,character varying)',
  'mp_reserve_yield_annul(bigint,text,character varying)',
];
const INTERNAL = ['mp_reserve_account()', 'mp_reserve_balance(date)', 'mp_reserve_yield_post(date,numeric,text,numeric,text,text,uuid)'];
const NEW_DEFINERS = ENTRY;
const WRAPPED = '( SELECT current_app_role() AS current_app_role)';
/** Re-created with the same identity, and the migration whose body the previous profiles pin. */
const REPLACED = [['fin_movement_class', '0168_salio_de_caja_y_reajuste_saldo_inicial.sql']];
// views (pg_get_viewdef compact; the previous profiles pin no pretty md5 of these): the 0174 definition → the one the previous
// profiles pin — fin_mp_report_activity 0111, pnl_line_detail 0164, pnl_line_item 0168 (a restored copy re-deparses the old ones)
const SWAPS = [
  ['8a9844093c7505f69f6682d8d57b913f', '5ea661403a157dae343d022d774abe38'],   // fin_mp_report_activity
  ['f004420738751e6b4cad8926a43bc4c3', '3378588853e33bff39bd60c68193ef7b'],   // pnl_line_detail
  ['da3a1358c1a36d6c13ba28d6cd857008', 'da8ccc894bd17bd0efac9de1127392da'],   // pnl_line_item
];
const VIEWS = { fin_mp_report_activity: SWAPS[0][0], pnl_line_detail: SWAPS[1][0], pnl_line_item: SWAPS[2][0] };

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
function back(node, key) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && typeof node === 'string' && /^\d+$/.test(node)) return String(Number(node) - NEW_DEFINERS.length);
  if (key === 'definers' && typeof node === 'number') return node - NEW_DEFINERS.length;
  if (typeof node === 'string' && node.includes(WRAPPED)) return node.split(WRAPPED).join('current_app_role()');
  return node;
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}
const FN_ROW = (names) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${names.map(lit).join(', ')})) q)`;
const TABLES = ['mp_reserve_deposit', 'mp_reserve_yield', 'mp_reserve_yield_annulment'];
export function buildSql(repo) {
  // the pre-0079 / pre-0101 mp_* sets of the previous profiles: the 0174 mp_reserve_* functions are checked here instead
  const prevSql = innerJson(prev.buildSql(repo)).split("proname LIKE 'mp\\_%' AND ").join("proname LIKE 'mp\\_%' AND proname NOT LIKE 'mp\\_reserve\\_%' AND ");
  return `SELECT json_build_object('prev', ${prevSql},
  'a0174', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0174'),
    'unwrapped_public', (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
                          WHERE c.relnamespace = 'public'::regnamespace
                            AND (replace(coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ${lit(WRAPPED)}, '') LIKE '%current_app_role()%'
                              OR replace(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), ${lit(WRAPPED)}, '') LIKE '%current_app_role()%')),
    'wrapped_public', (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
                        WHERE c.relnamespace = 'public'::regnamespace
                          AND (coalesce(pg_get_expr(p.polqual, p.polrelid), '') LIKE ${lit('%' + WRAPPED + '%')}
                            OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') LIKE ${lit('%' + WRAPPED + '%')})),
    'wrapped_storage', (SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
                         WHERE c.relnamespace = 'storage'::regnamespace
                           AND (coalesce(pg_get_expr(p.polqual, p.polrelid), '') LIKE ${lit('%' + WRAPPED + '%')}
                             OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') LIKE ${lit('%' + WRAPPED + '%')})),
    'account', (SELECT json_agg(account_type::text ORDER BY id) FROM financial_account WHERE nombre = 'Mercado Pago – Reserva'),
    'fns', ${FN_ROW(['mp_reserve_account', 'mp_reserve_balance', 'mp_reserve_yield_post', 'mp_reserve_deposit_to_reserve', 'mp_reserve_return',
                     'mp_reserve_update_balance', 'mp_reserve_yield_annul', 'fin_movement_class'])},
    'tables', (SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL')
                 || '|' || (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal)
                 || '|' || (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ';' ORDER BY p.polname)
                              FROM pg_policy p WHERE p.polrelid = c.oid) ORDER BY c.relname)
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})),
    'seqs', (SELECT json_agg(c.relname || '|' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname) FROM pg_class c
              WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND c.relname LIKE 'mp\\_reserve\\_%'),
    'views', (SELECT json_agg(c.relname || '|' || md5(pg_get_viewdef(c.oid)) ORDER BY c.relname) FROM pg_class c
               WHERE c.oid IN ('public.fin_mp_report_activity'::regclass, 'public.pnl_line_detail'::regclass, 'public.pnl_line_item'::regclass)),
    'policy_swaps', (SELECT coalesce(json_agg(json_build_array(md5(x), md5(replace(x, ${lit(WRAPPED)}, 'current_app_role()')))), '[]')
                      FROM pg_policies q, LATERAL (VALUES (q.qual), (q.with_check)) v(x)
                      WHERE q.schemaname = 'public' AND q.tablename NOT IN (${TABLES.map(lit).join(', ')}) AND x LIKE ${lit('%' + WRAPPED + '%')}),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0174 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  let txt = JSON.stringify(s.prev);
  for (const [fn, file] of REPLACED) txt = txt.split(md5(fn)).join(bodyMd5(ctx.repo, file, fn));
  for (const [now, old] of [...SWAPS, ...(a.policy_swaps ?? [])]) txt = txt.split(now).join(old);
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0174 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0174 RLS public: no policy calls current_app_role() unwrapped', Number(a.unwrapped_public) === 0, String(a.unwrapped_public));
  check('0174 RLS public: 199 policies wrapped + 3 new reserve policies', Number(a.wrapped_public) === 202, String(a.wrapped_public));
  check('0174 RLS storage untouched (no wrapped policy)', Number(a.wrapped_storage) === 0, String(a.wrapped_storage));
  check('0174 account «Mercado Pago – Reserva» exists once, EXTERNAL_SERVICE', eq(a.account, ['EXTERNAL_SERVICE']), JSON.stringify(a.account));
  const fnRows = [
    ...ENTRY.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${md5(id.slice(0, id.indexOf('(')))}`),
    ...INTERNAL.map((id) => `${id}|false|postgres|${OWN}|falsefalsefalse|${md5(id.slice(0, id.indexOf('(')))}`),
  ];
  const fmc = (a.fns ?? []).filter((x) => x.startsWith('fin_movement_class('));
  check('0174 reserve functions: 4 DEFINER entry points EXECUTE authenticated only, 3 internal closed, owner postgres, pinned search_path, the 0174 bodies',
    eq((a.fns ?? []).filter((x) => x.startsWith('mp_reserve_')), [...fnRows].sort()), JSON.stringify((a.fns ?? []).filter((x) => x.startsWith('mp_reserve_'))));
  check('0174 fin_movement_class re-created (same identity), the 0174 body', fmc.length === 1 && fmc[0].endsWith(`|${md5('fin_movement_class')}`), JSON.stringify(fmc));
  const t = a.tables ?? [];
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  check('0174 reserve tables: RLS on, owner postgres, SELECT authenticated only, immutable (triggers), ADMIN SELECT policy (wrapped)',
    t.length === 3 && TABLES.every((n, i) => t[i].startsWith(`${n}|true|postgres|${ACL}|`) && Number(t[i].split('|')[4]) >= 1
      && t[i].split('|')[5] === `${n}_admin_select:r:(${WRAPPED} = 'ADMIN'::text)`), JSON.stringify(t));
  check('0174 reserve sequences: no grants beyond the owner', eq(a.seqs, TABLES.map((n) => `${n}_id_seq|{postgres=rwU/postgres}`).sort()), JSON.stringify(a.seqs));
  check('0174 views re-created: fin_mp_report_activity, pnl_line_detail, pnl_line_item — the 0174 definitions',
    eq(a.views, Object.entries(VIEWS).map(([n, h]) => `${n}|${h}`)), JSON.stringify(a.views));
  check('0174 DEFINER functions in public (rls_auto_enable aside): 246 (242 + 4 reserve entry points)', Number(a.definers) === 246, String(a.definers));
  return out;
}
