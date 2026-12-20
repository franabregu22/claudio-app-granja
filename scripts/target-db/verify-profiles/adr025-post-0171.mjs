/**
 * Verification profile ADR025_POST_0171 — the exact database state after target migrations 0001…0171 (erp-mejoras):
 *   0171 Feria (owner 2026-12-20): the cash discount per feria — feria_item.descuento_efectivo (NULL = the default) and the DEFINER
 *        feria_guardar_descuento_feria (EXECUTE authenticated only); novedades annullable — feria_novedad.anulada_at / anulada_by;
 *        feria_calc (INVOKER, closed), feria_anular and feria_detalle (DEFINER) re-created with the same identities. DEFINER 240 → 241.
 *
 * The whole 0001…0170 state is verified by ADR025_POST_0170. Its expectations that change with 0171 are translated back before
 * evaluating it (and checked here exactly instead): the re-created bodies (md5 0171 → the md5 the previous profiles pin) and the new
 * DEFINER identity (lists and counts).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0170.mjs';

export const NAME = 'ADR025_POST_0171';
export const THROUGH = '0171';
const MIGRATION = '0171_feria_descuento_por_feria_novedades.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
const SETTER = 'feria_guardar_descuento_feria(uuid,uuid,numeric)';
const NEW_DEFINERS = [SETTER];
/** Re-created with the same identity, and the migration whose body the previous profiles pin. */
const REPLACED = [
  ['feria_calc', '0170_feria_descuento_efectivo.sql'],
  ['feria_detalle', '0170_feria_descuento_efectivo.sql'],
  ['feria_anular', '0154_feria_cierre_real.sql'],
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
const COL = (table, col) => `(SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
        WHERE a.attrelid = ${lit(`public.${table}`)}::regclass AND a.attname = ${lit(col)} AND NOT a.attisdropped)`;

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0171', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0171'),
    'fns', ${FN_ROW(['feria_guardar_descuento_feria', 'feria_calc', 'feria_anular', 'feria_detalle'])},
    'item_desc', ${COL('feria_item', 'descuento_efectivo')},
    'nov', ${COL('feria_novedad', 'anulada_at')} || ',' || ${COL('feria_novedad', 'anulada_by')},
    'checks', (SELECT string_agg(pg_get_constraintdef(co.oid), ' · ' ORDER BY co.conname) FROM pg_constraint co
        WHERE co.contype = 'c' AND ((co.conrelid = 'public.feria_item'::regclass AND pg_get_constraintdef(co.oid) LIKE '%descuento_efectivo%')
          OR co.conname = 'chk_feria_novedad_anulada')),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0171 ?? {};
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
  check('0171 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0171 functions: feria_guardar_descuento_feria DEFINER (EXECUTE authenticated only); feria_calc INVOKER, closed; feria_anular / feria_detalle DEFINER, EXECUTE authenticated only (same identities); owner postgres, pinned search_path, the 0171 bodies',
    eq(a.fns, [
      `feria_anular(text,text)|true|postgres|${OWN}|falsetruefalse|${md5('feria_anular')}`,
      `feria_calc(uuid,jsonb,numeric,numeric)|false|postgres|${OWN}|falsefalsefalse|${md5('feria_calc')}`,
      `feria_detalle(uuid)|true|postgres|${OWN}|falsetruefalse|${md5('feria_detalle')}`,
      `${SETTER}|true|postgres|${OWN}|falsetruefalse|${md5('feria_guardar_descuento_feria')}`,
    ]), JSON.stringify(a.fns));
  check('0171 columns: feria_item.descuento_efectivo numeric(15,2) nullable, not negative; feria_novedad.anulada_at / anulada_by nullable, set together',
    a.item_desc === 'numeric(15,2)|false' && a.nov === 'timestamp with time zone|false,uuid|false'
    && a.checks === 'CHECK (((anulada_at IS NULL) = (anulada_by IS NULL))) · CHECK (((descuento_efectivo IS NULL) OR (descuento_efectivo >= (0)::numeric)))',
    JSON.stringify([a.item_desc, a.nov, a.checks]));
  check('0171 DEFINER functions in public (rls_auto_enable aside): 241 (240 + feria_guardar_descuento_feria)', Number(a.definers) === 241, String(a.definers));
  return out;
}
