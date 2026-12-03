/**
 * Verification profile ADR025_POST_0146 — the exact database state after target migrations 0001…0146 (erp-mejoras):
 *   0146 comprobantes: fiscal_number_key / fiscal_document_label (internal, no EXECUTE), the trigger trg_fiscal_document_no_duplicate
 *        (fiscal_document_no_duplicate, internal), fiscal_document.cancels_document_id (FK, CHECK, partial index),
 *        register_sale_credit_note and annul_sale_fiscal_document (DEFINER, EXECUTE authenticated only), report_mp_facturar_dia / _mes
 *        and pnl_line_item re-created (credit notes). Nothing written; DEFINER functions in public 185 → 187.
 *
 * The whole 0001…0145 state is verified by ADR025_POST_0145; before evaluating it the 0146 objects are taken out, the re-created
 * views are translated back to what the earlier profiles pinned and the DEFINER count of 0145 is read without the two new ones.
 * The 0146 objects are checked here exactly. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0145.mjs';

export const NAME = 'ADR025_POST_0146';
export const THROUGH = '0146';
const MIGRATION = '0146_comprobantes_duplicados_anular_nc.sql';
const NEW_MARKERS = ['fiscal_number_key', 'fiscal_document_label', 'fiscal_document_no_duplicate', 'register_sale_credit_note',
  'annul_sale_fiscal_document', 'cancels_document_id', 'chk_fiscal_document_cancels', 'idx_fiscal_document_cancels'];
/** re-created view → [md5 the earlier profiles pinned, md5 0146 serves] (md5 of pg_get_viewdef) */
const VIEW_MD5 = {
  pnl_line_item: ['ec0b18b2efc8298de6f6277add49cfb6', '25c10da900b637ad8fac7b5d37343954'],
  report_mp_facturar_dia: ['471ae393f6eef2fe3ef168ec732208ac', '14f0aa347d2fe3d2184c85af8f4e03f8'],
  report_mp_facturar_mes: ['0aa40db28ac5fa483107d3b267e44378', '44c3d8630e57a4207188bf8485afa235'],
};
const SP = 'search_path=public, pg_temp';
const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
const DEFINERS = 187;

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
/** Walks the previous profile's result: drops every string / key naming a 0146 object, re-created views back to their pins. */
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
  'a0146', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0146'),
    'functions', (SELECT coalesce(json_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
        || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
        || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        || '|' || md5(replace(p.prosrc, E'\\r', '')) ORDER BY p.oid::regprocedure::text), '[]')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fiscal_number_key', 'fiscal_document_label',
          'fiscal_document_no_duplicate', 'register_sale_credit_note', 'annul_sale_fiscal_document')),
    'trigger', (SELECT coalesce(json_agg(t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid) ORDER BY t.tgname), '[]')
        FROM pg_trigger t WHERE t.tgrelid = 'public.fiscal_document'::regclass AND NOT t.tgisinternal),
    'column', (SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
        WHERE a.attrelid = 'public.fiscal_document'::regclass AND a.attname = 'cancels_document_id' AND NOT a.attisdropped),
    'constraints', (SELECT coalesce(json_agg(c.conname || '|' || pg_get_constraintdef(c.oid) ORDER BY c.conname), '[]')
        FROM pg_constraint c WHERE c.conrelid = 'public.fiscal_document'::regclass AND pg_get_constraintdef(c.oid) LIKE '%cancels_document_id%'),
    'index', (SELECT coalesce(json_agg(pg_get_indexdef(i.indexrelid) ORDER BY 1), '[]') FROM pg_index i
        WHERE i.indrelid = 'public.fiscal_document'::regclass AND pg_get_indexdef(i.indexrelid) LIKE '%cancels_document_id%'),
    'views', (SELECT json_object_agg(c.relname, md5(pg_get_viewdef(c.oid)) || ':' || coalesce(c.reloptions::text, '-') || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL'))
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_line_item', 'report_mp_facturar_dia', 'report_mp_facturar_mes')),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0146 ?? {};
  const swaps = Object.values(VIEW_MD5).map(([old, now]) => [now, old]);
  const p = back(JSON.parse(JSON.stringify(s.prev)), swaps);
  // the live DEFINER count as 0145 / 0144 read it, without the two 0146 functions
  for (const o of [p.a0145, p.prev?.a0144]) if (o && o.definers !== undefined) o.definers = Number(o.definers) - 2;
  const out = prev.evaluate(p, { ...ctx, deploymentCheck: false }).filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0146 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const b = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const fns = [
    `annul_sale_fiscal_document(uuid,text)|true|postgres|${SP}|falsetruefalse|${b('annul_sale_fiscal_document')}`,
    `fiscal_document_label(fiscal_document_type)|false|postgres|${SP}|falsefalsefalse|${b('fiscal_document_label')}`,
    `fiscal_document_no_duplicate()|false|postgres|${SP}|falsefalsefalse|${b('fiscal_document_no_duplicate')}`,
    `fiscal_number_key(text)|false|postgres|${SP}|falsefalsefalse|${b('fiscal_number_key')}`,
    `register_sale_credit_note(uuid,date,date,character varying,numeric,text)|true|postgres|${SP}|falsetruefalse|${b('register_sale_credit_note')}`,
  ];
  check('0146 functions: credit note and annulment DEFINER with EXECUTE authenticated only; the number key, label and trigger function internal (no EXECUTE); the 0146 bodies',
    eq(a.functions ?? [], fns), JSON.stringify(a.functions ?? []).slice(0, 600));
  check('0146 trigger trg_fiscal_document_no_duplicate: BEFORE INSERT / UPDATE OF the number columns, enabled, the only user trigger of fiscal_document',
    eq(a.trigger ?? [], ['trg_fiscal_document_no_duplicate|O|CREATE TRIGGER trg_fiscal_document_no_duplicate BEFORE INSERT OR UPDATE OF external_number, document_type, direction, supplier_id, issuer_tax_id ON public.fiscal_document FOR EACH ROW EXECUTE FUNCTION fiscal_document_no_duplicate()']),
    JSON.stringify(a.trigger ?? []).slice(0, 400));
  check('0146 fiscal_document.cancels_document_id: uuid, nullable; FK to fiscal_document RESTRICT / CASCADE; CHECK only a credit note; partial index',
    a.column === 'uuid|false'
    && eq(a.constraints ?? [], ['chk_fiscal_document_cancels|CHECK (((cancels_document_id IS NULL) OR ((document_type = \'CREDIT_NOTE\'::fiscal_document_type) AND (cancels_document_id <> id))))',
      'fiscal_document_cancels_document_id_fkey|FOREIGN KEY (cancels_document_id) REFERENCES fiscal_document(id) ON UPDATE CASCADE ON DELETE RESTRICT'])
    && eq(a.index ?? [], ['CREATE INDEX idx_fiscal_document_cancels ON public.fiscal_document USING btree (cancels_document_id) WHERE (cancels_document_id IS NOT NULL)']),
    `${a.column} ${JSON.stringify(a.constraints)} ${JSON.stringify(a.index)}`.slice(0, 600));
  const v = a.views ?? {};
  check('0146 views re-created: report_mp_facturar_dia / _mes and pnl_line_item (security_invoker, owner postgres, SELECT authenticated only)',
    Object.entries(VIEW_MD5).every(([k, [, md5]]) => v[k] === `${md5}:{security_invoker=true}:postgres:${ACL}`), JSON.stringify(v).slice(0, 600));
  check(`0146 DEFINER functions in public (pg_proc.prosecdef): ${DEFINERS} (+2)`, Number(a.definers) === DEFINERS, String(a.definers));
  return out;
}
