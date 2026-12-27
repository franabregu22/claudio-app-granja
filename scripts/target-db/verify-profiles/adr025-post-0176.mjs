/**
 * Verification profile ADR025_POST_0176 — the exact database state after target migrations 0001…0176 (erp-mejoras):
 *   0176 Sueldos del personal (owner 2026-12-27): employee / employee_salary (the agreed salary and the date it applies from);
 *        employee_debt (+ _annulment): advances (an ADJUSTMENT on the account) and eggs (a sale in the P&L); employee_payroll
 *        (+ _line, _discount, _annulment): «Pagar sueldo» — the gross as an expense, the discount as an ADJUSTMENT on the same cash
 *        account. Internal employee_name / employee_debt_open / employee_assert_account and the two guards (INVOKER, closed);
 *        DEFINER employee_save, employee_advance_register, employee_eggs_register, employee_debt_annul, employee_payroll_pay,
 *        employee_payroll_annul (EXECUTE authenticated only). Views employee_debt_status / employee_payroll_status. pnl_line_item /
 *        pnl_line_detail (the eggs), fin_movement_class (labels) and fin_operation_list (annulled rows out) re-created.
 *        DEFINER 254 (248 + 6).
 *
 * The whole 0001…0175 state is verified by ADR025_POST_0175. Its expectations that change with 0176 are translated back before
 * evaluating it (and checked here exactly instead): the re-created bodies (fin_operation_list md5 0176 → 0175, fin_movement_class
 * md5 0176 → 0174), the re-created view definitions (md5 0176 → 0174), the six new DEFINER functions (out of every definer list /
 * count) and the eight new wrapped ADMIN policies (0174 wrapped_public count).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0175.mjs';

export const NAME = 'ADR025_POST_0176';
export const THROUGH = '0176';
const MIGRATION = '0176_sueldos_del_personal.sql';
const OWN = 'search_path=public, pg_temp';
const NEW_DEFINERS = [
  'employee_advance_register(uuid,date,numeric,uuid,text,character varying)',
  'employee_debt_annul(bigint,text,character varying)',
  'employee_eggs_register(uuid,date,numeric,numeric,text,character varying)',
  'employee_payroll_annul(bigint,text,character varying)',
  'employee_payroll_pay(uuid,date,date,date,uuid,jsonb,jsonb,character varying)',
  'employee_save(uuid,text,numeric,date)',
];
const INTERNAL = ['employee_assert_account(uuid)', 'employee_debt_open(bigint)', 'employee_name(uuid)',
  'employee_payroll_guard_annulment()', 'employee_payroll_guard_reversal()'];
const TABLES = ['employee', 'employee_debt', 'employee_debt_annulment', 'employee_payroll', 'employee_payroll_annulment',
  'employee_payroll_discount', 'employee_payroll_line', 'employee_salary'];
const IMMUTABLE = TABLES.filter((t) => t !== 'employee' && t !== 'employee_salary');
const VIEWS = ['employee_debt_status', 'employee_payroll_status'];
const WRAPPED = '( SELECT current_app_role() AS current_app_role)';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const FOL = 'fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text,date,date)';
// views re-created: [0176 definition, the 0174 definition the previous profiles pin] (pg_get_viewdef compact and pretty)
const SWAPS = [
  ['f2adc1eb833e70d182db1b6e675ede28', 'da3a1358c1a36d6c13ba28d6cd857008'],   // pnl_line_item
  ['972d26c8bfb6ae3e29e618257f3da98b', 'f004420738751e6b4cad8926a43bc4c3'],   // pnl_line_detail
  ['e66a8ac28e43f7806bb6f91ca0cf7fea', '05f097208cfca0280dbedf2238f8725f'],   // pnl_line_item, pretty
  ['cd338ab0a995c9be6a990360c1a4e0ef', 'e2ee00617651a4a100efb93dee65f919'],   // pnl_line_detail, pretty
];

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
  if (key === 'wrapped_public' && typeof node === 'string' && /^\d+$/.test(node)) return String(Number(node) - TABLES.length);
  if (key === 'wrapped_public' && typeof node === 'number') return node - TABLES.length;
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
  'a0176', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0176'),
    'fol', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'")},
    'fmc', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_movement_class'")},
    'fns', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'employee\\_%'")},
    'tables', (SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL')
                 || '|' || (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal)
                 || '|' || (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ';' ORDER BY p.polname)
                              FROM pg_policy p WHERE p.polrelid = c.oid) ORDER BY c.relname)
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})),
    'seqs', (SELECT json_agg(c.relname || '|' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname) FROM pg_class c
              WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND c.relname LIKE 'employee\\_%'),
    'views', (SELECT json_agg(c.relname || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL') || '|' || coalesce(array_to_string(c.reloptions, ','), '') ORDER BY c.relname)
               FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'v' AND c.relname IN (${VIEWS.map(lit).join(', ')})),
    'pnl', json_build_array(md5(pg_get_viewdef('public.pnl_line_item'::regclass)), md5(pg_get_viewdef('public.pnl_line_detail'::regclass))),
    'guards', (SELECT json_agg(t.tgname || '|' || t.tgrelid::regclass::text ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgname LIKE 'trg_employee_payroll_guard_%'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0176 ?? {};
  const fol = bodyMd5(ctx.repo, MIGRATION, 'fin_operation_list');
  const fmc = bodyMd5(ctx.repo, MIGRATION, 'fin_movement_class');
  let txt = JSON.stringify(s.prev);
  txt = txt.split(fol).join(bodyMd5(ctx.repo, '0175_cobros_anulados_fuera_de_operaciones.sql', 'fin_operation_list'));
  txt = txt.split(fmc).join(bodyMd5(ctx.repo, '0174_permisos_rapidos_y_reserva_mp.sql', 'fin_movement_class'));
  for (const [now, was] of SWAPS) txt = txt.split(now).join(was);
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0176 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0176 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0176 body',
    eq(a.fol, [`${FOL}|true|postgres|${OWN}|falsetruefalse|${fol}`]), JSON.stringify(a.fol));
  check('0176 fin_movement_class re-created (same identity, closed), the 0176 body',
    Array.isArray(a.fmc) && a.fmc.length === 1 && a.fmc[0].startsWith('fin_movement_class(text,text)|false|postgres|') && a.fmc[0].endsWith(`|${fmc}`), JSON.stringify(a.fmc));
  const name = (id) => id.slice(0, id.indexOf('('));
  const fnRows = [
    ...NEW_DEFINERS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, name(id))}`),
    ...INTERNAL.map((id) => `${id}|false|postgres|${OWN}|falsefalsefalse|${bodyMd5(ctx.repo, MIGRATION, name(id))}`),
  ].sort();
  check('0176 employee_* functions: six DEFINER entry points (EXECUTE authenticated only) and five closed INVOKER helpers / guards; owner postgres, pinned search_path, the 0176 bodies',
    eq(a.fns, fnRows), JSON.stringify(a.fns));
  const t = a.tables ?? [];
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  check('0176 tables employee*: RLS on, owner postgres, SELECT authenticated only, ADMIN SELECT policy (wrapped); evidence tables immutable',
    t.length === TABLES.length && TABLES.every((n, i) => t[i].startsWith(`${n}|true|postgres|${ACL}|`)
      && t[i].split('|')[5] === `${n}_admin_select:r:(${WRAPPED} = 'ADMIN'::text)`
      && Number(t[i].split('|')[4]) === (IMMUTABLE.includes(n) ? 1 : 0)), JSON.stringify(t));
  check('0176 sequences: no grants beyond the owner',
    eq(a.seqs, TABLES.filter((n) => n !== 'employee').map((n) => `${n}_id_seq|{postgres=rwU/postgres}`).sort()), JSON.stringify(a.seqs));
  check('0176 views employee_debt_status / employee_payroll_status: owner postgres, SELECT authenticated only, security_invoker',
    eq(a.views, VIEWS.map((v) => `${v}|postgres|${ACL}|security_invoker=true`)), JSON.stringify(a.views));
  check('0176 pnl_line_item / pnl_line_detail: the 0176 definitions (eggs to the personnel)', eq(a.pnl, [SWAPS[0][0], SWAPS[1][0]]), JSON.stringify(a.pnl));
  check('0176 guards: the payment of a payroll in force is not reverted, its expense not annulled',
    eq(a.guards, ['trg_employee_payroll_guard_annulment|purchase_annulment', 'trg_employee_payroll_guard_reversal|financial_operation']), JSON.stringify(a.guards));
  check('0176 DEFINER functions in public (rls_auto_enable aside): 254 (248 + 6 employee_*)', Number(a.definers) === 254, String(a.definers));
  return out;
}
