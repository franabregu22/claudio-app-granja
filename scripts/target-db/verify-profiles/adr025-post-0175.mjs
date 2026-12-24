/**
 * Verification profile ADR025_POST_0175 — the exact database state after target migrations 0001…0175 (erp-mejoras):
 *   0175 Cobros anulados fuera de Todas las operaciones (owner 2026-12-24): fin_operation_list re-created (same 21-argument identity,
 *        the 0166 body + [0175]: a cash / bank collection annulled or rectified with 0108 and its reversal are not rows; plus
 *        'comentario' and 'collection_id'); operation_note + set_operation_note (a comment on any row, audited);
 *        expense_paid_edit + edit_paid_expense (date / amount of a paid expense: payment reversed, rectified, paid again).
 *        DEFINER 248 (246 + 2).
 *
 * The whole 0001…0174 state is verified by ADR025_POST_0174. Its expectations that change with 0175 are translated back before
 * evaluating it (and checked here exactly instead): the fin_operation_list body (md5 0175 → md5 0166), the two new DEFINER
 * functions (out of every definer list / count) and the 2 new wrapped ADMIN policies (0174 wrapped_public count).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0174.mjs';

export const NAME = 'ADR025_POST_0175';
export const THROUGH = '0175';
const MIGRATION = '0175_cobros_anulados_fuera_de_operaciones.sql';
const FOL_MIGRATION = '0166_editar_cuota_y_filas_por_cuota.sql';   // the fin_operation_list body ADR025_POST_0166 pins
const OWN = 'search_path=public, pg_temp';
const NEW_DEFINERS = ['edit_paid_expense(uuid,date,numeric,text,character varying)', 'set_operation_note(uuid,bigint,text)'];
const TABLES = ['expense_paid_edit', 'operation_note'];
const WRAPPED = '( SELECT current_app_role() AS current_app_role)';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const FOL = 'fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text,date,date)';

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
  'a0175', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0175'),
    'fol', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'")},
    'fns', ${FN_ROW("p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_operation_note', 'edit_paid_expense')")},
    'tables', (SELECT json_agg(c.relname || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL')
                 || '|' || (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal)
                 || '|' || (SELECT string_agg(p.polname || ':' || p.polcmd::text || ':' || coalesce(pg_get_expr(p.polqual, p.polrelid), ''), ';' ORDER BY p.polname)
                              FROM pg_policy p WHERE p.polrelid = c.oid) ORDER BY c.relname)
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname IN (${TABLES.map(lit).join(', ')})),
    'seqs', (SELECT json_agg(c.relname || '|' || coalesce(c.relacl::text, 'NULL') ORDER BY c.relname) FROM pg_class c
              WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND c.relname IN (${TABLES.map((n) => lit(n + '_id_seq')).join(', ')})),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0175 ?? {};
  const now = bodyMd5(ctx.repo, MIGRATION, 'fin_operation_list');
  let txt = JSON.stringify(s.prev);
  txt = txt.split(now).join(bodyMd5(ctx.repo, FOL_MIGRATION, 'fin_operation_list'));
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0175 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0175 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0175 body',
    eq(a.fol, [`${FOL}|true|postgres|${OWN}|falsetruefalse|${now}`]), JSON.stringify(a.fol));
  const fnRows = NEW_DEFINERS.map((id) => `${id}|true|postgres|${OWN}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, id.slice(0, id.indexOf('(')))}`);
  check('0175 set_operation_note / edit_paid_expense: DEFINER, owner postgres, pinned search_path, EXECUTE authenticated only, the 0175 bodies',
    eq(a.fns, fnRows), JSON.stringify(a.fns));
  const t = a.tables ?? [];
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  check('0175 tables operation_note / expense_paid_edit: RLS on, owner postgres, SELECT authenticated only, ADMIN SELECT policy (wrapped), expense_paid_edit immutable',
    t.length === 2 && TABLES.every((n, i) => t[i].startsWith(`${n}|true|postgres|${ACL}|`)
      && t[i].split('|')[5] === `${n}_admin_select:r:(${WRAPPED} = 'ADMIN'::text)`)
      && Number(t[0].split('|')[4]) >= 1, JSON.stringify(t));
  check('0175 sequences: no grants beyond the owner', eq(a.seqs, TABLES.map((n) => `${n}_id_seq|{postgres=rwU/postgres}`)), JSON.stringify(a.seqs));
  check('0175 DEFINER functions in public (rls_auto_enable aside): 248 (246 + set_operation_note, edit_paid_expense)', Number(a.definers) === 248, String(a.definers));
  return out;
}
