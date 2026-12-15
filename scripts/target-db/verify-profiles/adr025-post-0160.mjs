/**
 * Verification profile ADR025_POST_0160 — the exact database state after target migrations 0001…0160 (erp-mejoras):
 *   0160 Clasificación en cajas, maples y unidades (owner 2026-12-15): classification_line.entered_unit becomes TEXT checked to
 *        UNIDAD | MAPLE | CAJA (the classification_entry_unit enum is dropped); a session line is unique per (classification, grade,
 *        unit); register_classification / rectify_classification accept CAJA and convert through classification_unit_eggs
 *        (UNIDAD 1; MAPLE 30, XL 20; CAJA 6 maples); new read-only view classification_unit_factor. No new DEFINER: 224.
 *
 * The whole 0001…0159 state is verified by ADR025_POST_0159. Its expectations that change with 0160 are translated back before
 * evaluating it (and checked here exactly instead). A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0159.mjs';

export const NAME = 'ADR025_POST_0160';
export const THROUGH = '0160';
const MIGRATION = '0160_clasificacion_cajas_maples_unidades.sql';
const ACL = '{security_invoker=true}:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const FACTOR_VIEW = 'classification_unit_factor:56aa078cbe181045c71006de6ab76788';
// after 0160 → as ADR025_POST_0159 (and the profiles it chains) expects it (0159 state)
const SWAPS = [];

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
function back(node) {
  if (Array.isArray(node)) return node.map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of SWAPS) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0160', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0160'),
    'view', (SELECT c.relname || ':' || md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
               FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'classification_unit_factor'),
    'factor_cols', (SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'classification_unit_factor'),
    'unit_type', (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'classification_line' AND column_name = 'entered_unit'),
    'enum_gone', to_regtype('public.classification_entry_unit') IS NULL,
    'line_cons', (SELECT string_agg(conname || '=' || pg_get_constraintdef(oid), ' | ' ORDER BY conname) FROM pg_constraint
                   WHERE conrelid = 'public.classification_line'::regclass AND contype IN ('u', 'c')),
    'eggs', (SELECT classification_unit_eggs('N1', 'UNIDAD') || ',' || classification_unit_eggs('N1', 'MAPLE') || ',' || classification_unit_eggs('N1', 'CAJA')
                    || ',' || classification_unit_eggs('XL', 'MAPLE') || ',' || classification_unit_eggs('XL', 'CAJA')),
    'eggs_fn', (SELECT p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(p.proacl::text, 'NULL') FROM pg_proc p
                 WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'classification_unit_eggs'),
    'rpcs', (SELECT string_agg(p.proname || ':' || md5(p.prosrc), ',' ORDER BY p.proname) FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('register_classification', 'rectify_classification')),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0160 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0160 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0160 view classification_unit_factor: the 0160 definition, security_invoker, owner postgres, SELECT for authenticated only',
    a.view === `${FACTOR_VIEW}:${ACL}`, String(a.view));
  check('0160 classification_unit_factor columns', a.factor_cols === 'classification_grade_id,nombre,activo,con_peso,huevos_por_maple,huevos_por_caja', String(a.factor_cols));
  check('0160 classification_line.entered_unit is text and the enum is gone', a.unit_type === 'text' && a.enum_gone === true, `${a.unit_type} / ${a.enum_gone}`);
  check('0160 classification_line constraints: unit check, UNIDAD = eggs, one line per (classification, grade, unit)',
    a.line_cons === "chk_classification_line_entered=CHECK ((entered_quantity >= 0)) | chk_classification_line_unidad=CHECK (((entered_unit <> 'UNIDAD'::text) OR (quantity = entered_quantity))) | "
      + "chk_classification_line_unit=CHECK ((entered_unit = ANY (ARRAY['UNIDAD'::text, 'MAPLE'::text, 'CAJA'::text]))) | "
      + 'classification_line_classification_grade_unit_key=UNIQUE (classification_id, classification_grade_id, entered_unit) | classification_line_quantity_check=CHECK ((quantity >= 0))', String(a.line_cons));
  check('0160 classification_unit_eggs: N1 1/30/180, XL 20/120; immutable, invoker, EXECUTE for authenticated only',
    a.eggs === '1,30,180,20,120' && a.eggs_fn === 'i:false:{postgres=X/postgres,authenticated=X/postgres}', `${a.eggs} · ${a.eggs_fn}`);
  check('0160 register_classification / rectify_classification: the 0160 bodies', a.rpcs === 'rectify_classification:34fee786e882a50d8961758fbcb55d31,register_classification:d1240103fd8a511866c242af4f3ce9b4', String(a.rpcs));
  check('0160 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 224 (no new definer)', Number(a.definers) === 224, String(a.definers));
  return out;
}
