/**
 * Verification profile ADR025_POST_0168 — the exact database state after target migrations 0001…0168 (erp-mejoras):
 *   0168 «Salió de caja» y reajuste del saldo inicial (owner 2026-12-17):
 *        tables cash_opening_readjustment / cash_payment_real / cash_payment_real_annulment (immutable, RLS on, SELECT ADMIN only,
 *        no write grant); the DEFINER readjust_cash_opening / cash_payment_real_set / cash_payment_real_annul (EXECUTE authenticated
 *        only); the INVOKER cash_payment_real_active (EXECUTE authenticated) and cash_payment_real_apply (closed); the guards
 *        cash_payment_real_guard_reversal (BEFORE INSERT on financial_operation) / _guard_annulment (BEFORE INSERT on
 *        purchase_annulment), closed; the security_invoker view fin_cash_payment_real; wa.validate_payload / wa.dispatch /
 *        wa.dispatch_unclassified wrapped again (bodies moved, unchanged, to wa.validate_payload_0157 / wa.dispatch_0157 /
 *        wa.dispatch_unclassified_0102); pnl_line_item and fin_movement_class re-created. Nothing written; DEFINER 235 → 238.
 *
 * The whole 0001…0167 state is verified by ADR025_POST_0167. Its expectations that change with 0168 are translated back before
 * evaluating it (and checked here exactly instead): the re-created bodies (pnl_line_item, fin_movement_class, wa.validate_payload,
 * wa.dispatch), the wa function inventory, the three new DEFINER identities (lists and counts) and the grant of the new view.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0167.mjs';

export const NAME = 'ADR025_POST_0168';
export const THROUGH = '0168';
const MIGRATION = '0168_salio_de_caja_y_reajuste_saldo_inicial.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
const READJ = 'readjust_cash_opening(uuid,text,character varying)';
const SET = 'cash_payment_real_set(bigint,numeric,character varying,text)';
const ANU = 'cash_payment_real_annul(bigint,text,character varying)';
const NEW_DEFINERS = [READJ, SET, ANU];
const VIEW_GRANT = 'fin_cash_payment_real:authenticated:SELECT';
const TABLES = ['cash_opening_readjustment', 'cash_payment_real', 'cash_payment_real_annulment'];
// after 0168 → as ADR025_POST_0167 expects it (0167 state)
const PNL = 'da8ccc894bd17bd0efac9de1127392da', PNL_0167 = '88f5d774d29382f5bba876884754a08a';
const MOVE = '5e75da149eb26a929cff01f68073ed6c', MOVE_0167 = 'fdf728889256b802eacc9d338ecbd70d';
const VALIDATE = '6a2febb36aeae2c9ef77aa03410f805e', VALIDATE_0167 = '1853803a171f0e16a7d12448f8d5abde';
const DISPATCH = '27f320058fdd6c541de62e79e16086d9', DISPATCH_0167 = '2882acd679e0e96d8a306c258b5447a5';
const UNCLASSIFIED_0167 = '83b1404d718b745ed818be2356b36a9c';   // wa.dispatch_unclassified as 0102 left it (moved unchanged)
const WA_INV = '51|15|0|postgres|57915925ff8eb72aee11adfcec213c01', WA_INV_0167 = '48|15|0|postgres|1a275d2f4840d732a1dfc159387ccbd6';
const SWAPS = [[PNL, PNL_0167], [MOVE, MOVE_0167], [VALIDATE, VALIDATE_0167], [DISPATCH, DISPATCH_0167], [WA_INV, WA_INV_0167]];

const shaOf = (repo, f) => createHash('sha256').update(readFileSync(join(repo, 'supabase', 'target-migrations', f), 'utf8')).digest('hex');
function innerJson(sql) {
  const m = /^SELECT ([\s\S]*)::text;$/.exec(sql.trim());
  if (!m) throw new Error(`profile ${NAME}: unexpected query shape of the previous profile`);
  return m[1];
}
/** The md5 of a function body as pg_proc.prosrc stores it (the last definition of that name in the file). */
function bodyMd5(repo, file, fn) {
  const text = readFileSync(join(repo, 'supabase', 'target-migrations', file), 'utf8').replace(/\r/g, '');
  const re = /CREATE (?:OR REPLACE )?FUNCTION (?:public\.|wa\.)?(\w+)\([\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g;
  let m; let last = 'missing';
  while ((m = re.exec(text))) if (m[1] === fn) last = createHash('md5').update(m[2]).digest('hex');
  return last;
}
function back(node, key) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).filter((x) => x !== VIEW_GRANT).map((x) => back(x, undefined));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (typeof node === 'string') {
    let s = node;
    if (s.includes(VIEW_GRANT)) s = s.split(' ').filter((x) => x !== VIEW_GRANT).join(' ');
    for (const [now, old] of SWAPS) s = s.split(now).join(old);
    if (key === 'definers' && /^\d+$/.test(s)) return String(Number(s) - NEW_DEFINERS.length);
    return s;
  }
  if (key === 'definers' && typeof node === 'number') return node - NEW_DEFINERS.length;
  return node;
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}
const FN_ROW = (schema, names) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t
    FROM pg_proc p WHERE p.pronamespace = '${schema}'::regnamespace AND p.proname IN (${names.map(lit).join(', ')})) q)`;
const PUB_FN = ['readjust_cash_opening', 'cash_payment_real_active', 'cash_payment_real_apply', 'cash_payment_real_set', 'cash_payment_real_annul',
  'cash_payment_real_guard_reversal', 'cash_payment_real_guard_annulment', 'fin_movement_class'];
const WA_FN = ['validate_payload', 'validate_payload_0157', 'dispatch', 'dispatch_0157', 'dispatch_unclassified', 'dispatch_unclassified_0102'];

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0168', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0168'),
    'fns', ${FN_ROW('public', PUB_FN)},
    'wa', ${FN_ROW('wa', WA_FN)},
    'tables', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT c.relname || ':' || c.relrowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
        || ':' || (SELECT count(*) FROM pg_policy po WHERE po.polrelid = c.oid) || ':' || (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal) AS t
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})) q),
    'seqs', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT c.relname || ':' || coalesce(c.relacl::text, 'NULL') AS t FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND c.relname IN ('cash_opening_readjustment_id_seq', 'cash_payment_real_id_seq', 'cash_payment_real_annulment_id_seq')) q),
    'guards', (SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT tg.tgrelid::regclass::text || ':' || tg.tgname || ':' || tg.tgenabled::text || ':' || tg.tgfoid::regprocedure::text AS t
        FROM pg_trigger tg WHERE NOT tg.tgisinternal AND tg.tgname IN ('trg_cash_payment_real_guard_reversal', 'trg_cash_payment_real_guard_annulment')) q),
    'view', (SELECT c.relname || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
              FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'fin_cash_payment_real'),
    'pnl', (SELECT md5(pg_get_viewdef('public.pnl_line_item'::regclass))),
    'rows', (SELECT (SELECT count(*) FROM cash_opening_readjustment) || '/' || (SELECT count(*) FROM cash_payment_real) || '/' || (SELECT count(*) FROM cash_payment_real_annulment)),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0168 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev)), undefined), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0168 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0168 functions: readjust / set / annul DEFINER (EXECUTE authenticated only); active INVOKER (EXECUTE authenticated); apply and the guards INVOKER, closed; fin_movement_class re-created closed; owner postgres, pinned search_path, the 0168 bodies',
    eq(a.fns, [
      `${ANU}|true|postgres|${OWN}|falsetruefalse|${md5('cash_payment_real_annul')}`,
      `cash_payment_real_active(bigint)|false|postgres|${OWN}|falsetruefalse|${md5('cash_payment_real_active')}`,
      `cash_payment_real_apply(bigint,numeric,character varying,text)|false|postgres|${OWN}|falsefalsefalse|${md5('cash_payment_real_apply')}`,
      `cash_payment_real_guard_annulment()|false|postgres|${OWN}|falsefalsefalse|${md5('cash_payment_real_guard_annulment')}`,
      `cash_payment_real_guard_reversal()|false|postgres|${OWN}|falsefalsefalse|${md5('cash_payment_real_guard_reversal')}`,
      `${SET}|true|postgres|${OWN}|falsetruefalse|${md5('cash_payment_real_set')}`,
      `fin_movement_class(text,text)|false|postgres|${OWN}|falsefalsefalse|${MOVE}`,
      `${READJ}|true|postgres|${OWN}|falsetruefalse|${md5('readjust_cash_opening')}`,
    ].sort()), JSON.stringify(a.fns).slice(0, 1200));
  check('0168 fin_movement_class body = the 0168 file', md5('fin_movement_class') === MOVE, md5('fin_movement_class'));
  check('0168 wa functions: validate_payload / dispatch / dispatch_unclassified (invoker) wrap the moved bodies; no API EXECUTE, owner postgres',
    eq(a.wa, [
      `wa.dispatch(wa.draft,text)|false|postgres|${OWN}|falsefalsefalse|${DISPATCH}`,
      `wa.dispatch_0157(wa.draft,text)|false|postgres|${OWN}|falsefalsefalse|${DISPATCH_0167}`,
      `wa.dispatch_unclassified(wa.draft,text,bigint)|false|postgres|${OWN}|falsefalsefalse|${md5('dispatch_unclassified')}`,
      `wa.dispatch_unclassified_0102(wa.draft,text,bigint)|false|postgres|${OWN}|falsefalsefalse|${UNCLASSIFIED_0167}`,
      `wa.validate_payload(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|${VALIDATE}`,
      `wa.validate_payload_0157(text,jsonb)|false|postgres|${OWN}|falsefalsefalse|${VALIDATE_0167}`,
    ]) && md5('dispatch') === DISPATCH && md5('validate_payload') === VALIDATE, JSON.stringify(a.wa).slice(0, 1200));
  check('0168 tables: RLS on, owner postgres, SELECT authenticated only (no write grant), one ADMIN select policy, the immutability trigger; sequences without API privilege',
    eq(a.tables, TABLES.map((t) => `${t}:true:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:1:1`))
    && (a.seqs || []).length === 3 && (a.seqs || []).every((x) => !/anon=|authenticated=|service_role=/.test(x)), JSON.stringify([a.tables, a.seqs]));
  check('0168 guards: BEFORE INSERT on financial_operation (reversal) and purchase_annulment (annulment), enabled',
    eq(a.guards, ['financial_operation:trg_cash_payment_real_guard_reversal:O:cash_payment_real_guard_reversal()',
                  'purchase_annulment:trg_cash_payment_real_guard_annulment:O:cash_payment_real_guard_annulment()']), JSON.stringify(a.guards));
  check('0168 fin_cash_payment_real: security_invoker, owner postgres, SELECT authenticated only',
    a.view === 'fin_cash_payment_real:{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}', String(a.view));
  check('0168 pnl_line_item re-created with the «lo que salió de caja» branch (the 0168 definition)', a.pnl === PNL, String(a.pnl));
  if (ctx.deploymentCheck) check('0168 nothing written by the migration (0 readjustments / 0 cash payments / 0 annulments)', a.rows === '0/0/0', String(a.rows));
  check('0168 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 238 (235 + readjust / set / annul)', Number(a.definers) === 238, String(a.definers));
  return out;
}
