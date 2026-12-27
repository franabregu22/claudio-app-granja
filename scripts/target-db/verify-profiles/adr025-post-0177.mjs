/**
 * Verification profile ADR025_POST_0177 — the exact database state after target migrations 0001…0177 (erp-mejoras):
 *   0177 Estado de resultados por renglón (owner 2026-12-27): expense_category.pnl_line (CHECK of the eight lines, seeded; a new
 *        subcategory takes its group's usual line through expense_category_defaults); Pollitas BB in «Aves / lotes»; pnl_line_detail
 *        (renglon appended, the Factura A IVA group), pnl_breakdown (renglon appended, the group's total per line) and pnl_summary
 *        (reads pnl_line_detail, appends the lines) re-created. No new function: DEFINER stays 254.
 *        Expectations translated back: the view md5s, the appended columns, the group «Aves / lotes» (was «Recria», same order).
 *
 * The whole 0001…0176 state is verified by ADR025_POST_0176. Its expectations that change with 0177 are translated back before
 * evaluating it (and checked here exactly instead): the re-created view definitions (md5 0177 → 0176) and the expense_category_defaults
 * body (0177 → its previous one).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0176.mjs';

export const NAME = 'ADR025_POST_0177';
export const THROUGH = '0177';
const MIGRATION = '0177_resultados_por_renglon.sql';
const LINES = ['COSTO_VENDIDO', 'VARIABLES', 'PERSONAL', 'SERVICIOS', 'MANTENIMIENTO', 'IMPUESTOS', 'OTROS', 'CREDITOS'];
// views re-created: [0177 definition, the 0176 definition the previous profiles pin] (pg_get_viewdef compact and pretty)
const SWAPS = [
  ['b113993cc3fa0c2c27e2098f70f12238', '972d26c8bfb6ae3e29e618257f3da98b'],   // pnl_line_detail
  ['e19ea285340e1259063ad2599754f6ea', '15eb52289a6c9161b16b67cfff29bc9b'],   // pnl_breakdown
  ['f5d162de121dcb568aa2ae8f984aea85', '414a8dd30fb8707b7377e4287301d053'],   // pnl_summary
  ['c47d7e79bddf561668a3d5efa0d8f339', 'cd338ab0a995c9be6a990360c1a4e0ef'],   // pnl_line_detail, pretty
  ['cfaf225bced0d5e59a8b11c3f1af1a5a', '833a2330a5f1c40e6029c10c004d328e'],   // pnl_breakdown, pretty
  ['484ec3b1068467b90b7eb57aff9adb6a', 'cf23d7c98daab37455344151010ae49b'],   // pnl_summary, pretty
  [',ventas_con_iva,iva_ventas,costo_vendido,margen_bruto_cmv,costos_variables,margen_contribucion,personal,servicios,mantenimiento,'
    + 'impuestos_tasas,otros_gastos,sin_ubicar,amortizaciones,resultado_operativo_recurrente,extraordinarios,cuotas_creditos,resultado_sin_extraordinarios', ''],   // pnl_summary appends its 0177 columns
  ['total_grupo,renglon', 'total_grupo'],                                     // pnl_breakdown appends renglon
  ['13:Aves / lotes:EXPENSE', '13:Recria:EXPENSE'],                           // the empty «Recria» renamed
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
function find(o, key) {
  if (!o || typeof o !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o;
  for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; }
  return null;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0177', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0177'),
    'column', (SELECT a.attname || '|' || format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
                WHERE a.attrelid = 'public.expense_category'::regclass AND a.attname = 'pnl_line' AND NOT a.attisdropped),
    'check', (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = 'public.expense_category'::regclass AND c.conname = 'chk_expense_category_pnl_line'),
    'defaults', (SELECT md5(replace(p.prosrc, E'\\r', '')) || '|' || p.prosecdef FROM pg_proc p WHERE p.oid = 'public.expense_category_defaults()'::regprocedure),
    'views', json_build_array(md5(pg_get_viewdef('public.pnl_line_detail'::regclass)), md5(pg_get_viewdef('public.pnl_breakdown'::regclass)),
                              md5(pg_get_viewdef('public.pnl_summary'::regclass))),
    'acl', (SELECT json_agg(c.relname || '|' || pg_get_userbyid(c.relowner) || '|' || coalesce(c.relacl::text, 'NULL') || '|' || coalesce(array_to_string(c.reloptions, ','), '') ORDER BY c.relname)
             FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_line_detail', 'pnl_breakdown', 'pnl_summary')),
    'group', (SELECT display_order || ':' || nombre || ':' || kind FROM expense_category_group WHERE nombre = 'Aves / lotes'),
    'pollitas', (SELECT string_agg(g.nombre, ',') FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
                  WHERE translate(lower(btrim(c.nombre)), 'áéíóúüñ', 'aeiouun') = 'pollitas bb'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0177 ?? {};
  const def = bodyMd5(ctx.repo, MIGRATION, 'expense_category_defaults');
  let txt = JSON.stringify(s.prev);
  txt = txt.split(def).join(bodyMd5(ctx.repo, '0099_expense_category_parent_required.sql', 'expense_category_defaults'));
  for (const [now, was] of SWAPS) txt = txt.split(now).join(was);
  const out = prev.evaluate(JSON.parse(txt), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0177 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0177 expense_category.pnl_line: text, nullable', a.column === 'pnl_line|text|false', String(a.column));
  check('0177 chk_expense_category_pnl_line: the eight lines', typeof a.check === 'string' && LINES.every((l) => a.check.includes(`'${l}'::text`))
    && (a.check.match(/'[A-Z_]+'::text/g) ?? []).length === LINES.length, String(a.check));
  check('0177 expense_category_defaults: the 0177 body (the group\'s usual line), INVOKER', a.defaults === `${def}|false`, String(a.defaults));
  check('0177 pnl_line_detail / pnl_breakdown / pnl_summary: the 0177 definitions', eq(a.views, [SWAPS[0][0], SWAPS[1][0], SWAPS[2][0]]), JSON.stringify(a.views));
  const ACL = '{postgres=arwdDxtm/postgres,authenticated=r/postgres}';
  check('0177 the three views keep owner postgres, SELECT authenticated only, security_invoker',
    eq(a.acl, ['pnl_breakdown', 'pnl_line_detail', 'pnl_summary'].map((v) => `${v}|postgres|${ACL}|security_invoker=true`)), JSON.stringify(a.acl));
  check('0177 group «Aves / lotes» (the 13th, where «Recria» was) holds Pollitas BB', a.group === '13:Aves / lotes:EXPENSE' && (a.pollitas ?? 'Aves / lotes') === 'Aves / lotes',
    `${a.group} / ${a.pollitas}`);
  check('0177 DEFINER functions in public (rls_auto_enable aside): 254 (no new one)', Number(a.definers) === 254, String(a.definers));
  return out;
}
