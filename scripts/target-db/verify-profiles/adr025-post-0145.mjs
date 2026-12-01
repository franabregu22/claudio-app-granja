/**
 * Verification profile ADR025_POST_0145 — the exact database state after target migrations 0001…0145 (erp-mejoras):
 *   0145 fin_operation_list re-created from 0144 with the 'tipo' / 'amount' / 'informativo' keys restored (0144 had commented them
 *        out by a mid-line comment). Nothing written; no new object; DEFINER functions in public stay 185.
 *
 * The whole 0001…0144 state is verified by ADR025_POST_0144; before evaluating it the re-created function is translated back to the
 * 0144 body. One relaxation: expense_payment_date_change may now hold rows (the owner can change payment dates since 0144), so its
 * check is repeated here without the row count. A is replaced.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0144.mjs';

export const NAME = 'ADR025_POST_0145';
export const THROUGH = '0145';
const MIGRATION = '0145_operaciones_importe.sql';
const OLD_BODY = { fin_operation_list: '0144_fecha_pago_y_operaciones.sql' };
const SP = 'search_path=public, pg_temp';
const EPDC_LABEL = '0144 expense_payment_date_change: RLS on, owner postgres, SELECT authenticated only, 14 columns, no rows';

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
function back(node, swaps) {
  if (Array.isArray(node)) return node.map((x) => back(x, swaps));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, swaps);
    return o;
  }
  if (typeof node === 'string') { let s = node; for (const [now, old] of swaps) s = s.split(now).join(old); return s; }
  return node;
}

export function buildSql(repo) {
  return `SELECT json_build_object('prev', ${innerJson(prev.buildSql(repo))},
  'a0145', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0145'),
    'functions', (SELECT coalesce(json_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || pg_get_userbyid(p.proowner) || '|'
        || coalesce(array_to_string(p.proconfig, ','), '') || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
        || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text
        || '|' || md5(replace(p.prosrc, E'\r', '')) ORDER BY p.oid::regprocedure::text), '[]')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'),
    'restored', (SELECT bool_and(position(k IN p.prosrc) > 0) FROM pg_proc p,
        unnest(ARRAY['''tipo'', pg.tipo, ''amount'', pg.amount, ''informativo'', pg.informativo,']) k
        WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0145 ?? {};
  const swaps = Object.entries(OLD_BODY).map(([fn, file]) => [bodyMd5(ctx.repo, MIGRATION, fn), bodyMd5(ctx.repo, file, fn)]);
  const p = back(JSON.parse(JSON.stringify(s.prev)), swaps);
  const out = prev.evaluate(p, { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger ') && c.label !== EPDC_LABEL);
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  const t = String(p.a0144?.table ?? '');
  check('0144 expense_payment_date_change: RLS on, owner postgres, SELECT authenticated only, 14 columns (rows allowed since 0144)',
    /^true:postgres:\{postgres=arwdDxtm\/postgres,authenticated=r\/postgres\}:14:\d+$/.test(t), t);
  check('0145 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  const OL = 'date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text';
  check('0145 fin_operation_list re-created (one signature, DEFINER, EXECUTE authenticated only, the 0145 body)',
    eq(a.functions, [`fin_operation_list(${OL})|true|postgres|${SP}|falsetruefalse|${bodyMd5(ctx.repo, MIGRATION, 'fin_operation_list')}`]),
    JSON.stringify(a.functions).slice(0, 400));
  check('0145 the row carries tipo / amount / informativo again (uncommented in the body)', a.restored === true, String(a.restored));
  check('0145 DEFINER functions in public (pg_proc.prosecdef): 185, unchanged', Number(a.definers) === 185, String(a.definers));
  return out;
}
