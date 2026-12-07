/**
 * Verification profile ADR025_POST_0152 — the exact database state after target migrations 0001…0152 (erp-mejoras):
 *   0152 socios: aportes (financial_operation_type OWNER_CONTRIBUTION, management_event_type APORTE, chk_management_event_treasury,
 *        register_management_event re-created), register_owner_contribution / set_contribution_socio / annul_owner_contribution;
 *        manual bank charge (fin_manual_bank_charge, register_bank_charge; fin_statement_recorded_charges / fin_statement_charge_proposal
 *        re-created); monthly allowance and balance (socio_allowance, socio_ledger_start, fin_assert_socio internal, set_socio_allowance,
 *        set_socio_ledger_start, socio_monthly_summary, socio_movements); aporte from a Mercado Pago inflow (mp_inbound_contribution,
 *        mp_classify_inflow_as_contribution). fin_movement_class, fin_operation_list and the pnl_line_item view re-created.
 *        Nothing written; DEFINER functions in public: 189 → 198 (+ rls_auto_enable).
 *
 * The whole 0001…0151 state is verified by ADR025_POST_0151. Its expectations that change with 0152 are translated back before
 * evaluating it (and checked here exactly instead): the nine new DEFINER identities, fin_manual_bank_charge in the fin_* table and
 * grant lists, the re-created bodies (md5 0152 → md5 0151), the pnl_line_item definition, the mp_* fingerprints (one more mp_ function)
 * and the DEFINER counts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0151.mjs';

export const NAME = 'ADR025_POST_0152';
export const THROUGH = '0152';
const MIGRATION = '0152_socios_aportes_cargos.sql';
const OWN = 'search_path=public, pg_temp';
const RPC_IDS = [
  'annul_owner_contribution(uuid,text)',
  'mp_classify_inflow_as_contribution(text,text,uuid)',
  'register_bank_charge(uuid,text,numeric,date,text,bigint,character varying)',
  'register_owner_contribution(uuid,numeric,date,text,character varying,uuid,bigint,numeric)',
  'set_contribution_socio(bigint,uuid,text)',
  'set_socio_allowance(uuid,date,numeric,text)',
  'set_socio_ledger_start(date,text)',
  'socio_monthly_summary(date,date)',
  'socio_movements(uuid,date)',
];
const RPC_NAMES = RPC_IDS.map((x) => x.slice(0, x.indexOf('(')));
const NEW_TABLE = 'fin_manual_bank_charge';
/** Body md5 at 0151 of each function 0152 re-creates (the 0152 md5 is computed from the file). */
const OLD_BODY = {
  register_management_event: '8037bc142553dbd46675a192a672a9b2',
  fin_movement_class: 'be6995c11a2efb154d0cca5dd7512321',
  fin_statement_charge_proposal: '8b0a0d5039bfd716f9e480d4bd7a3dda',
  fin_statement_recorded_charges: 'ecf78de15bca640f7b301937a1c0c79c',
  fin_operation_list: 'cf99e63fec78ffd3a545c0832ef7b62c',
};
/** Fixed pairs [0152, 0151]: the pnl_line_item definition md5 and the mp_* fingerprints (ADR018_POST_0079). */
const FIXED = [
  ['c3641306a3245456206fa6e788719b5b', '25c10da900b637ad8fac7b5d37343954'],
  ['020b21caa4ccb2d199818d53efb302d1', 'df76d32111c161a731bd19d60cf0ef78'],
  ['c38f7b56b12723b55721b8e6704d3441', '8cea14fdbec23b0c69792f7db74319ec'],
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
/** The md5 of a function body as pg_proc.prosrc stores it (the last definition of that name in the file). */
function bodyMd5(repo, file, fn) {
  const text = readFileSync(join(repo, 'supabase', 'target-migrations', file), 'utf8').replace(/\r/g, '');
  const re = /CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?(\w+)\([\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g;
  let m; let last = 'missing';
  while ((m = re.exec(text))) if (m[1] === fn) last = createHash('md5').update(m[2]).digest('hex');
  return last;
}
function back(node, key) {
  if (Array.isArray(node)) {
    let arr = node;
    if (key === 'definers') arr = arr.filter((x) => !RPC_IDS.includes(x));
    if (key === 'fin_tables') arr = arr.filter((x) => x !== NEW_TABLE);
    if (key === 'table_grants') arr = arr.filter((x) => typeof x !== 'string' || !x.startsWith(`${NEW_TABLE}:`));
    return arr.map((x) => back(x));
  }
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  const num = typeof node === 'number' || (typeof node === 'string' && /^\d+$/.test(node));
  const minus = (d) => (typeof node === 'number' ? node - d : String(Number(node) - d));
  if (key === 'definers' && num) return minus(RPC_IDS.length);
  if (key === 'mp_pre_count' && num) return minus(1);
  return node;
}
/** The 0151 expectations of the bodies / definitions 0152 re-creates: md5 0152 → md5 0151, everywhere in the previous JSON. */
function bodiesBack(repo, json) {
  let t = JSON.stringify(json);
  const pairs = [...Object.entries(OLD_BODY).map(([fn, old]) => [bodyMd5(repo, MIGRATION, fn), old]), ...FIXED];
  for (const [now, old] of pairs) t = t.split(now).join(old);
  return JSON.parse(t);
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;
const TABLES = ['fin_manual_bank_charge', 'mp_inbound_contribution', 'socio_allowance', 'socio_ledger_start'];
const TABLE_ROW = `(SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|'
    || has_table_privilege('authenticated', c.oid, 'SELECT')::text || has_table_privilege('authenticated', c.oid, 'INSERT')::text
    || has_table_privilege('authenticated', c.oid, 'UPDATE')::text || has_table_privilege('authenticated', c.oid, 'DELETE')::text
    || has_table_privilege('anon', c.oid, 'SELECT')::text || has_table_privilege('service_role', c.oid, 'SELECT')::text || '|'
    || (SELECT count(*) FROM pg_policy pol WHERE pol.polrelid = c.oid) ORDER BY c.relname)
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map((x) => `'${x}'`).join(', ')}))`;

export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  return `SELECT json_build_object('prev', ${prevSql},
  'a0152', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0152'),
    'rpcs', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${RPC_NAMES.map((x) => `'${x}'`).join(', ')})`)},
    'internal', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_assert_socio', 'fin_statement_recorded_charges', 'fin_statement_charge_proposal', 'fin_movement_class')")},
    'rme', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname IN ('register_management_event', 'fin_operation_list')")},
    'enums', (SELECT json_agg(t.typname || ':' || e.enumlabel ORDER BY t.typname) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE (t.typname = 'financial_operation_type' AND e.enumlabel = 'OWNER_CONTRIBUTION') OR (t.typname = 'management_event_type' AND e.enumlabel = 'APORTE')),
    'treasury_check', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'chk_management_event_treasury' AND conrelid = 'public.management_event'::regclass),
    'tables', ${TABLE_ROW},
    'immutable', (SELECT json_agg(tgname ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal
                   AND tgrelid IN ('public.fin_manual_bank_charge'::regclass, 'public.mp_inbound_contribution'::regclass)),
    'mibc_check', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'chk_mibc_reversal' AND conrelid = 'public.mp_inbound_contribution'::regclass),
    'rows', (SELECT json_build_object('fmbc', (SELECT count(*) FROM fin_manual_bank_charge), 'mibc', (SELECT count(*) FROM mp_inbound_contribution),
               'allow', (SELECT count(*) FROM socio_allowance), 'start', (SELECT count(*) FROM socio_ledger_start))),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0152 ?? {};
  const out = prev.evaluate(bodiesBack(ctx.repo, back(JSON.parse(JSON.stringify(s.prev)))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  check('0152 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0152 the nine RPCs: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0152 bodies',
    eq(a.rpcs, RPC_IDS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${md5(id.slice(0, id.indexOf('(')))}`)), JSON.stringify(a.rpcs));
  const internal = (a.internal ?? []).map((x) => x.split('|'));
  check('0152 fin_assert_socio / fin_statement_* / fin_movement_class: invoker, owner postgres, no API EXECUTE, the 0152 bodies',
    internal.length === 4 && internal.every((p) => p[1] === 'false' && p[2] === 'postgres' && p[4] === 'falsefalsefalse' && p[5] === md5(p[0].slice(0, p[0].indexOf('(')))),
    JSON.stringify(a.internal));
  const rme = (a.rme ?? []).map((x) => x.split('|'));
  check('0152 register_management_event / fin_operation_list: DEFINER, EXECUTE authenticated only, the 0152 bodies',
    rme.length === 2 && rme.every((p) => p[1] === 'true' && p[2] === 'postgres' && p[4] === 'falsetruefalse' && p[5] === md5(p[0].slice(0, p[0].indexOf('(')))),
    JSON.stringify(a.rme));
  check('0152 enum values financial_operation_type.OWNER_CONTRIBUTION and management_event_type.APORTE',
    eq(a.enums, ['financial_operation_type:OWNER_CONTRIBUTION', 'management_event_type:APORTE']), JSON.stringify(a.enums));
  check('0152 chk_management_event_treasury: RETIRO and APORTE carry account + operation, RESERVA_INTERNA neither',
    /'RETIRO'.*'APORTE'/.test(String(a.treasury_check)) && /RESERVA_INTERNA/.test(String(a.treasury_check)), String(a.treasury_check));
  check('0152 the four new tables: RLS on, owner postgres, SELECT authenticated only (no INSERT/UPDATE/DELETE, no anon, no service_role), one policy',
    eq(a.tables, TABLES.map((t) => `${t}|true|postgres|truefalsefalsefalsefalsefalse|1`)), JSON.stringify(a.tables));
  check('0152 fin_manual_bank_charge and mp_inbound_contribution immutable (BEFORE UPDATE OR DELETE trigger)',
    eq(a.immutable, ['trg_fin_manual_bank_charge_immutable', 'trg_mp_inbound_contribution_immutable']), JSON.stringify(a.immutable));
  check('0152 mp_inbound_contribution: settlement and reversal both or neither', /settlement_operation_id IS NULL.*reversal_operation_id IS NULL/.test(String(a.mibc_check)),
    String(a.mibc_check));
  check('0152 the migration writes nothing (new tables empty)', eq(a.rows, { fmbc: 0, mibc: 0, allow: 0, start: 0 }), JSON.stringify(a.rows));
  check('0152 DEFINER functions in public (rls_auto_enable aside): 198 (+ the nine RPCs)', Number(a.definers) === 198, String(a.definers));
  return out;
}
