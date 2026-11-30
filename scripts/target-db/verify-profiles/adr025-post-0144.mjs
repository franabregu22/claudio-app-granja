/**
 * Verification profile ADR025_POST_0144 — the exact database state after target migrations 0001…0144 (erp-mejoras):
 *   0144 fecha de pago editable + Todas las operaciones por fecha del gasto e insumo: table expense_payment_date_change (RLS, SELECT
 *        authenticated only, immutable trigger), change_expense_payment_date (DEFINER, EXECUTE authenticated only), fin_operation_list
 *        re-created (date-change pairs hidden, expense_date, filter by any feed ingredient). Nothing written; DEFINER functions in public 184 → 185.
 *
 * The whole 0001…0143 state is verified by ADR025_POST_0143; before evaluating it the 0144 objects are taken out and the re-created
 * function is translated back to what the earlier profiles pinned. The 0144 objects are checked here exactly. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0143.mjs';

export const NAME = 'ADR025_POST_0144';
export const THROUGH = '0144';
const MIGRATION = '0144_fecha_pago_y_operaciones.sql';
const NEW_MARKERS = ['expense_payment_date_change', 'change_expense_payment_date', 'idx_epdc_root', 'chk_epdc_dates'];
const OLD_BODY = { fin_operation_list: '0142_anular_gasto_esperando_mp.sql' };
const VIEW_MD5 = {};
const SP = 'search_path=public, pg_temp';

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
const isNew = (x) => NEW_MARKERS.some((k) => x.includes(k));
/** Walks the previous profile's result: drops every string / key naming a 0144 object, re-created bodies and views back to their pins. */
function back(node, swaps) {
  if (Array.isArray(node)) return node.filter((x) => !(typeof x === 'string' && isNew(x))).map((x) => back(x, swaps));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) if (!isNew(k)) o[k] = back(v, swaps);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of swaps) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0144', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0144'),
    'functions', (SELECT coalesce(json_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
        || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
        || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        || '|' || md5(replace(p.prosrc, E'\r', '')) ORDER BY p.oid::regprocedure::text), '[]')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('change_expense_payment_date', 'fin_operation_list')),
    'table', (SELECT c.relrowsecurity::text || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL') || ':'
        || (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)::text || ':'
        || (SELECT count(*) FROM expense_payment_date_change)::text
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'expense_payment_date_change'),
    'policies', (SELECT coalesce(json_agg(pol.polname || ':' || pol.polcmd::text || ':' || pg_get_expr(pol.polqual, pol.polrelid) ORDER BY pol.polname), '[]')
        FROM pg_policy pol WHERE pol.polrelid = 'public.expense_payment_date_change'::regclass),
    'triggers', (SELECT coalesce(json_agg(t.tgname || ':' || t.tgenabled::text || ':' || t.tgfoid::regprocedure::text ORDER BY t.tgname), '[]')
        FROM pg_trigger t WHERE t.tgrelid = 'public.expense_payment_date_change'::regclass AND NOT t.tgisinternal),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0144 ?? {};
  const swaps = [
    ...Object.entries(OLD_BODY).map(([fn, file]) => [bodyMd5(ctx.repo, MIGRATION, fn), bodyMd5(ctx.repo, file, fn)]),
    ...Object.values(VIEW_MD5).map(([old, now]) => [now, old]),
  ];
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev)), swaps), { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0144 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const OL = 'date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text';
  const B = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const fns = [
    `change_expense_payment_date(uuid,bigint,date,text,character varying)|true|postgres|${SP}|falsetruefalse|${B('change_expense_payment_date')}`,
    `fin_operation_list(${OL})|true|postgres|${SP}|falsetruefalse|${B('fin_operation_list')}`,
  ].sort();
  check('0144 functions: change_expense_payment_date (new) and fin_operation_list re-created (DEFINER, EXECUTE authenticated only, the 0144 bodies)',
    eq([...(a.functions ?? [])].sort(), fns), JSON.stringify((a.functions ?? []).filter((f) => !fns.includes(f))).slice(0, 600));
  check('0144 expense_payment_date_change: RLS on, owner postgres, SELECT authenticated only, 14 columns, no rows',
    a.table === 'true:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:14:0', String(a.table));
  check('0144 expense_payment_date_change: ADMIN read policy only', eq(a.policies, ["expense_payment_date_change_admin_select:r:(current_app_role() = 'ADMIN'::text)"]), JSON.stringify(a.policies));
  check('0144 expense_payment_date_change: immutable (UPDATE / DELETE refused)',
    eq(a.triggers, ['trg_expense_payment_date_change_immutable:O:fin_evidence_immutable_guard()']), JSON.stringify(a.triggers));
  check('0144 DEFINER functions in public (pg_proc.prosecdef): 185 = the 184 of 0143 + change_expense_payment_date', Number(a.definers) === 185, String(a.definers));
  return out;
}
