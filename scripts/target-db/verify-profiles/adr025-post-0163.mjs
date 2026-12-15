/**
 * Verification profile ADR025_POST_0163 — the exact database state after target migrations 0001…0163 (erp-mejoras):
 *   0163 Proveedores (owner 2026-12-15): suppliers.rubro; table supplier_contact (ADMIN select / insert / update / delete); the DEFINER
 *        trigger function supplier_audit() on suppliers and supplier_contact (every real change in audit_events). DEFINER 226 → 227.
 *
 * The whole 0001…0162 state is verified by ADR025_POST_0162; it sees the state without the new DEFINER identity (lists and counts
 * translated back), which is checked here exactly instead. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0162.mjs';

export const NAME = 'ADR025_POST_0163';
export const THROUGH = '0163';
const MIGRATION = '0163_proveedores_rubro_contactos.sql';
const FUNCS = ['supplier_audit'];
// as ADR025_POST_0162 sees the state: without the new DEFINER identity (lists and counts)
const NEW_DEFINERS = ['supplier_audit()'];

const shaOf = (repo, f) => createHash('sha256').update(readFileSync(join(repo, 'supabase', 'target-migrations', f), 'utf8')).digest('hex');
function innerJson(sql) {
  const m = /^SELECT ([\s\S]*)::text;$/.exec(sql.trim());
  if (!m) throw new Error(`profile ${NAME}: unexpected query shape of the previous profile`);
  return m[1];
}
function back(node, key) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k);
    return o;
  }
  if (key === 'definers' && (typeof node === 'number' || /^\d+$/.test(String(node)))) return Number(node) - NEW_DEFINERS.length;
  return node;
}
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}

/** The migration's function bodies (between the $$ of each CREATE FUNCTION), to pin the installed prosrc to the file. */
function bodiesOf(repo) {
  const src = readFileSync(join(repo, 'supabase', 'target-migrations', MIGRATION), 'utf8');
  const out = {};
  for (const f of FUNCS) {
    const m = new RegExp(`CREATE FUNCTION ${f}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(src);
    if (!m) throw new Error(`profile ${NAME}: ${f} not found in ${MIGRATION}`);
    out[f] = createHash('md5').update(m[1]).digest('hex');
  }
  return out;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0163', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0163'),
    'rubro', (SELECT format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull FROM pg_attribute a WHERE a.attrelid = 'public.suppliers'::regclass AND a.attname = 'rubro' AND NOT a.attisdropped),
    'rubro_check', (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.suppliers'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%rubro%'),
    'table', (SELECT c.relrowsecurity || ':' || c.relforcerowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'supplier_contact'),
    'columns', (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NN' ELSE '' END, ', ' ORDER BY a.attnum)
                  FROM pg_attribute a WHERE a.attrelid = 'public.supplier_contact'::regclass AND a.attnum > 0 AND NOT a.attisdropped),
    'constraints', (SELECT string_agg(conname || ':' || contype::text, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'public.supplier_contact'::regclass),
    'policies', (SELECT string_agg(polname || ':' || polcmd::text || ':' || coalesce(pg_get_expr(polqual, polrelid), '-') || ':' || coalesce(pg_get_expr(polwithcheck, polrelid), '-'), ',' ORDER BY polname)
                   FROM pg_policy WHERE polrelid = 'public.supplier_contact'::regclass),
    'funcs', (SELECT json_object_agg(p.proname, md5(p.prosrc) || ':' || p.prosecdef || ':' || pg_get_function_identity_arguments(p.oid) || ':' || coalesce(p.proacl::text, 'NULL')
                                     || ':' || coalesce(array_to_string(p.proconfig, ';'), '-'))
                FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (${FUNCS.map((f) => `'${f}'`).join(', ')})),
    'triggers', (SELECT string_agg(t.tgrelid::regclass::text || ':' || t.tgname || ':' || t.tgenabled::text || ':' || t.tgtype || ':' || t.tgfoid::regproc::text, ',' ORDER BY t.tgname)
                   FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgfoid = 'public.supplier_audit'::regproc),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0163 ?? {};
  const out = prev.evaluate(back(JSON.parse(JSON.stringify(s.prev))), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0163 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0163 suppliers.rubro: text, nullable, one CHECK (1…80 characters)', a.rubro === 'text:false' && Number(a.rubro_check) === 1, `${a.rubro} · ${a.rubro_check}`);
  check('0163 supplier_contact: RLS on, owner postgres, SELECT / INSERT / UPDATE / DELETE for authenticated only',
    a.table === 'true:false:postgres:{postgres=arwdDxtm/postgres,authenticated=arwd/postgres}', String(a.table));
  check('0163 supplier_contact columns',
    a.columns === 'id uuid NN, supplier_id uuid NN, nombre character varying(120) NN, rol character varying(60), telefono character varying(40), '
      + 'created_at timestamp with time zone NN, updated_at timestamp with time zone NN', String(a.columns));
  check('0163 supplier_contact constraints (name / role / phone not blank, key, supplier reference)',
    a.constraints === 'supplier_contact_nombre_check:c,supplier_contact_pkey:p,supplier_contact_rol_check:c,supplier_contact_supplier_id_fkey:f,supplier_contact_telefono_check:c',
    String(a.constraints));
  const adm = "(current_app_role() = 'ADMIN'::text)";
  check('0163 supplier_contact policies: ADMIN select / insert / update / delete',
    a.policies === `supplier_contact_admin_delete:d:${adm}:-,supplier_contact_admin_insert:a:-:${adm},supplier_contact_admin_select:r:${adm}:-,supplier_contact_admin_update:w:${adm}:${adm}`,
    String(a.policies));
  const bodies = bodiesOf(ctx.repo);
  const f = a.funcs ?? {};
  check('0163 supplier_audit() = the file body, SECURITY DEFINER, search_path public, pg_temp, no API EXECUTE',
    f.supplier_audit === `${bodies.supplier_audit}:true::{postgres=X/postgres}:search_path=public, pg_temp`, String(f.supplier_audit));
  check('0163 triggers: AFTER INSERT / UPDATE / DELETE on suppliers and supplier_contact, enabled, row level',
    a.triggers === 'supplier_contact:trg_supplier_contact_audit:O:29:supplier_audit,suppliers:trg_suppliers_audit:O:29:supplier_audit', String(a.triggers));
  check('0163 DEFINER functions in public (pg_proc.prosecdef, rls_auto_enable aside): 227 (226 + supplier_audit)', Number(a.definers) === 227, String(a.definers));
  return out;
}
