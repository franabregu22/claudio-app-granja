/**
 * Verification profile ADR025_POST_0175 — the exact database state after target migrations 0001…0175 (erp-mejoras):
 *   0175 Cobros anulados fuera de Todas las operaciones (owner 2026-12-24): fin_operation_list re-created (same 21-argument identity,
 *        the 0166 body + [0175]: a cash / bank collection annulled or rectified with 0108 and its reversal are not rows). Nothing
 *        written; DEFINER 246 (unchanged).
 *
 * The whole 0001…0174 state is verified by ADR025_POST_0174. Its expectations that change with 0175 are translated back before
 * evaluating it (and checked here exactly instead): the fin_operation_list body (md5 0175 → md5 0166).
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
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0175 ?? {};
  const now = bodyMd5(ctx.repo, MIGRATION, 'fin_operation_list');
  let txt = JSON.stringify(s.prev);
  txt = txt.split(now).join(bodyMd5(ctx.repo, FOL_MIGRATION, 'fin_operation_list'));
  const out = prev.evaluate(JSON.parse(txt), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0175 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0175 fin_operation_list: the 21-argument identity only, DEFINER, owner postgres, EXECUTE authenticated only, the 0175 body',
    eq(a.fol, [`${FOL}|true|postgres|${OWN}|falsetruefalse|${now}`]), JSON.stringify(a.fol));
  check('0175 DEFINER functions in public (rls_auto_enable aside): 246 (unchanged)', Number(a.definers) === 246, String(a.definers));
  return out;
}
