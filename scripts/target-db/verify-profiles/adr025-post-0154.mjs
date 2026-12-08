/**
 * Verification profile ADR025_POST_0154 — the exact database state after target migrations 0001…0154 (erp-mejoras):
 *   0154 Feria: cierre con la plata real — feria_cierre.ajuste (redondeo), feria_cierre_efecto.ref_ledger + tipo AJUSTE_CC,
 *        table feria_cobro (cobros de cuenta corriente en la feria: RLS, SELECT authenticated, one ADMIN policy), two DEFINER RPCs
 *        (feria_cargar_cobro, feria_saldo_cliente); feria_guardar_items, feria_calc, feria_cerrar, feria_reabrir, feria_anular,
 *        feria_detalle, feria_sesiones, feria_reporte re-created (same identities) and the pnl_line_item view re-created
 *        (the P&L feria difference is the rounding, feria_cierre.ajuste). Nothing written; DEFINER functions in public: 217 → 219.
 *
 * The whole 0001…0153 state is verified by ADR025_POST_0153. Its expectations that change with 0154 are translated back before
 * evaluating it (and checked here exactly instead): the two new DEFINER identities, the re-created bodies (md5 0154 → md5 0153),
 * the pnl_line_item definition and the DEFINER counts. Its «no V2 session yet» / «feria tables empty» checks hold only right after
 * 0153 (the owner uses Feria V2 since): they are replaced by the column check alone.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0153.mjs';

export const NAME = 'ADR025_POST_0154';
export const THROUGH = '0154';
const MIGRATION = '0154_feria_cierre_real.sql';
const PREV_MIGRATION = '0153_feria_v2.sql';
const OWN = 'search_path=public, pg_temp';
const RPC_IDS = ['feria_cargar_cobro(uuid,uuid,text,numeric,text)', 'feria_saldo_cliente(uuid,uuid)'];
const RPC_NAMES = RPC_IDS.map((x) => x.slice(0, x.indexOf('(')));
/** Re-created with the same identity: the 0153 profile pins their 0153 bodies. */
const REPLACED = ['feria_guardar_items', 'feria_calc', 'feria_cerrar', 'feria_reabrir', 'feria_anular', 'feria_detalle', 'feria_sesiones', 'feria_reporte'];
/** Fixed pairs [0154, 0153]: the pnl_line_item definition md5 (plain and pretty). */
const FIXED = [
  ['72959047595d6b07cc20f060937a8041', '425678ac864204ec604530c9e8ffc2b6'],
  ['8e783dccf2dd8f6017cc6d3f8f5a24f5', '51d0bafbd19261f0ea9546fbb130a73b'],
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
  return node;
}
/** The 0153 expectations of what 0154 re-creates: md5 0154 → 0153, everywhere in the previous JSON. */
function bodiesBack(repo, json) {
  let t = JSON.stringify(json);
  const pairs = [...REPLACED.map((fn) => [bodyMd5(repo, MIGRATION, fn), bodyMd5(repo, PREV_MIGRATION, fn)]), ...FIXED];
  for (const [now, old] of pairs) if (now && now !== 'missing') t = t.split(now).join(old);
  return JSON.parse(t);
}
const FN_ROW = (where) => `(SELECT coalesce(json_agg(t ORDER BY t), '[]') FROM (SELECT p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
    || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
    || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || '|' || md5(replace(p.prosrc, E'\\r', '')) AS t FROM pg_proc p WHERE ${where}) q)`;
const COL = (tbl, col) => `(SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
    WHERE a.attrelid = 'public.${tbl}'::regclass AND a.attname = '${col}' AND NOT a.attisdropped)`;

export function buildSql(repo) {
  const prevSql = innerJson(prev.buildSql(repo));
  return `SELECT json_build_object('prev', ${prevSql},
  'a0154', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0154'),
    'rpcs', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${RPC_NAMES.map((x) => `'${x}'`).join(', ')})`)},
    'replaced', ${FN_ROW(`p.pronamespace = 'public'::regnamespace AND p.proname IN (${REPLACED.map((x) => `'${x}'`).join(', ')})`)},
    'ajuste', ${COL('feria_cierre', 'ajuste')},
    'ref_ledger', ${COL('feria_cierre_efecto', 'ref_ledger')},
    'efecto_checks', (SELECT json_agg(pg_get_constraintdef(c.oid) ORDER BY c.conname) FROM pg_constraint c
                       WHERE c.conrelid = 'public.feria_cierre_efecto'::regclass AND c.conname IN ('feria_cierre_efecto_tipo_check', 'chk_feria_cierre_efecto_ref')),
    'v2_col', ${COL('sales_session', 'feria_v2')},
    'cobro_table', (SELECT c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|'
        || has_table_privilege('authenticated', c.oid, 'SELECT')::text || has_table_privilege('authenticated', c.oid, 'INSERT')::text
        || has_table_privilege('authenticated', c.oid, 'UPDATE')::text || has_table_privilege('authenticated', c.oid, 'DELETE')::text
        || has_table_privilege('anon', c.oid, 'SELECT')::text || has_table_privilege('service_role', c.oid, 'SELECT')::text || '|'
        || (SELECT string_agg(pol.polname, ',' ORDER BY pol.polname) FROM pg_policy pol WHERE pol.polrelid = c.oid)
        FROM pg_class c WHERE c.oid = 'public.feria_cobro'::regclass),
    'cobro_seq', (SELECT has_sequence_privilege('authenticated', 'public.feria_cobro_id_seq', 'USAGE')::text
        || has_sequence_privilege('anon', 'public.feria_cobro_id_seq', 'USAGE')::text),
    'pnl_ajuste', (SELECT pg_get_viewdef('public.pnl_line_item'::regclass, true) LIKE '%ajuste%'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0154 ?? {};
  const out = prev.evaluate(bodiesBack(ctx.repo, back(JSON.parse(JSON.stringify(s.prev)))), { ...ctx, deploymentCheck: false })
    // these hold only right after 0153: with Feria V2 in use the owner has V2 sessions and feria rows (the column is checked below)
    .filter((c) => !c.label.startsWith('A ledger ') && !c.label.startsWith('0153 the migration writes nothing')
      && !c.label.startsWith('0153 sales_session.feria_v2'));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const name = (id) => id.slice(0, id.indexOf('('));
  check('0154 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0154 feria_cargar_cobro / feria_saldo_cliente: one signature each, DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0154 bodies',
    eq(a.rpcs, RPC_IDS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${md5(name(id))}`)), JSON.stringify(a.rpcs));
  const rep = (a.replaced ?? []).map((x) => x.split('|'));
  check('0154 the eight re-created feria functions: one signature each, the 0154 bodies',
    rep.length === REPLACED.length && rep.every((p) => p[5] === md5(name(p[0]))), JSON.stringify(a.replaced));
  check('0154 sales_session.feria_v2 boolean NOT NULL', a.v2_col === 'boolean|true', String(a.v2_col));
  check('0154 feria_cierre.ajuste numeric(15,2) NULL; feria_cierre_efecto.ref_ledger bigint NULL',
    a.ajuste === 'numeric(15,2)|false' && a.ref_ledger === 'bigint|false', `${a.ajuste} / ${a.ref_ledger}`);
  check('0154 feria_cierre_efecto: tipo AJUSTE_CC accepted, AJUSTE_CC requires ref_ledger and monto',
    (a.efecto_checks ?? []).length === 2 && (a.efecto_checks ?? []).every((x) => x.includes('AJUSTE_CC')) && (a.efecto_checks ?? []).some((x) => x.includes('ref_ledger IS NOT NULL')),
    JSON.stringify(a.efecto_checks));
  check('0154 feria_cobro: RLS on, owner postgres, SELECT authenticated only (no INSERT/UPDATE/DELETE, no anon, no service_role), the ADMIN policy',
    a.cobro_table === 'feria_cobro|true|postgres|truefalsefalsefalsefalsefalse|feria_cobro_admin_select', String(a.cobro_table));
  check('0154 feria_cobro_id_seq: no USAGE for authenticated / anon', a.cobro_seq === 'falsefalse', String(a.cobro_seq));
  check('0154 pnl_line_item: the feria difference is the rounding (feria_cierre.ajuste)', a.pnl_ajuste === true, String(a.pnl_ajuste));
  check('0154 DEFINER functions in public (rls_auto_enable aside): 219 (+ the two RPCs)', Number(a.definers) === 219, String(a.definers));
  return out;
}
