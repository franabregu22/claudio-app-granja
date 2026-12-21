/**
 * Verification profile ADR025_POST_0172 — the exact database state after target migrations 0001…0172 (erp-mejoras):
 *   0172 Fiscal (owner 2026-12-21): fiscal_set_installment_dates — the due dates of the cuotas of a tax obligation without payments,
 *        corrected by the ADMIN (DEFINER, EXECUTE authenticated only, audited). DEFINER 241 → 242.
 *   0172 Feria (owner 2026-12-21): a socio's withdrawal among the feria's expenses — feria_cerrar / feria_reabrir re-created (same
 *        identities); feria_cierre_efecto accepts tipo RETIRO (ref_uuid, ref_op and monto required).
 *
 * The whole 0001…0171 state is verified by ADR025_POST_0171. Its expectations that change with 0172 are translated back before
 * evaluating it (and checked here exactly instead): the re-created bodies (md5 0172 → the md5 the previous profiles pin) and the new
 * DEFINER identity (lists and counts).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0171.mjs';

export const NAME = 'ADR025_POST_0172';
export const THROUGH = '0172';
const MIGRATION = '0172_fiscal_fechas_de_cuotas.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
const SETTER = 'fiscal_set_installment_dates(uuid,jsonb,text)';
const NEW_DEFINERS = [SETTER];
/** Re-created with the same identity, and the migration whose body the previous profiles pin. */
const REPLACED = [
  ['feria_cerrar', '0155_feria_una_linea_gastos.sql'],
  ['feria_reabrir', '0154_feria_cierre_real.sql'],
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
export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0172', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0172'),
    'fns', ${FN_ROW(['fiscal_set_installment_dates'])},
    'feria', ${FN_ROW(['feria_cerrar', 'feria_reabrir'])},
    'efecto_checks', (SELECT json_agg(pg_get_constraintdef(c.oid) ORDER BY c.conname) FROM pg_constraint c
                       WHERE c.conrelid = 'public.feria_cierre_efecto'::regclass AND c.conname IN ('feria_cierre_efecto_tipo_check', 'chk_feria_cierre_efecto_ref')),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0172 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  let txt = JSON.stringify(s.prev);
  for (const [fn, file] of REPLACED) txt = txt.split(md5(fn)).join(bodyMd5(ctx.repo, file, fn));
  const out = prev.evaluate(back(JSON.parse(txt)), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0172 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0172 fiscal_set_installment_dates DEFINER, EXECUTE authenticated only, owner postgres, pinned search_path, the 0172 body',
    eq(a.fns, [`${SETTER}|true|postgres|${OWN}|falsetruefalse|${md5('fiscal_set_installment_dates')}`]), JSON.stringify(a.fns));
  check('0172 feria_cerrar / feria_reabrir DEFINER, EXECUTE authenticated only, owner postgres, pinned search_path (same identities), the 0172 bodies',
    eq(a.feria, [
      `feria_cerrar(uuid,jsonb,numeric,numeric,uuid,text)|true|postgres|${OWN}|falsetruefalse|${md5('feria_cerrar')}`,
      `feria_reabrir(uuid,text)|true|postgres|${OWN}|falsetruefalse|${md5('feria_reabrir')}`,
    ]), JSON.stringify(a.feria));
  const ck = a.efecto_checks ?? [];
  check('0172 feria_cierre_efecto: tipo RETIRO accepted; RETIRO requires ref_uuid, ref_op and monto',
    ck.length === 2 && ck.some((x) => x.includes("'RETIRO'") && x.includes("'AJUSTE_CC'") && !x.includes('CASE'))
    && ck.some((x) => /WHEN 'RETIRO'::text THEN \(\(ref_uuid IS NOT NULL\) AND \(ref_op IS NOT NULL\) AND \(monto IS NOT NULL\)\)/.test(x)),
    JSON.stringify(ck));
  check('0172 DEFINER functions in public (rls_auto_enable aside): 242 (241 + fiscal_set_installment_dates)', Number(a.definers) === 242, String(a.definers));
  return out;
}
