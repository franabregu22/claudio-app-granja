/**
 * Verification profile ADR025_POST_0170 — the exact database state after target migrations 0001…0170 (erp-mejoras):
 *   0170 Feria: descuento por pago en efectivo (owner 2026-12-18) — table feria_descuento_efectivo (RLS on, owner postgres, SELECT
 *        authenticated only, one ADMIN select policy, no trigger), seeded N1 - Grande / N2 - Mediano / XL - Extra grande at 500; the
 *        DEFINER feria_guardar_descuento_efectivo (EXECUTE authenticated only); feria_calc re-created (same identity, INVOKER).
 *        DEFINER 238 → 239.
 *   0170 (owner 2026-12-19) one feria screen: table feria_cierre_borrador (same shape: RLS on, owner postgres, SELECT authenticated
 *        only, one ADMIN select policy, no trigger) and the DEFINER feria_guardar_borrador_cierre (EXECUTE authenticated only);
 *        feria_venta.nota; feria_cargar_venta dropped and created with p_nota (identity (uuid,uuid,text,jsonb,text) →
 *        (uuid,uuid,text,jsonb,text,text), same privileges); feria_detalle re-created (same identity). DEFINER 239 → 240.
 *
 * The whole 0001…0169 state is verified by ADR025_POST_0169. Its expectations that change with 0170 are translated back before
 * evaluating it (and checked here exactly instead): the feria_calc / feria_detalle bodies (md5 0170 → md5 0155), the feria_cargar_venta
 * identity and body (0170 → 0169) and the new DEFINER identities (lists and counts).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as prev from './adr025-post-0169.mjs';

export const NAME = 'ADR025_POST_0170';
export const THROUGH = '0170';
const MIGRATION = '0170_feria_descuento_efectivo.sql';
const lit = (s) => `'${s.replace(/'/g, "''")}'`;
const OWN = 'search_path=public, pg_temp';
const SETTER = 'feria_guardar_descuento_efectivo(uuid,numeric)';
const BORRADOR_FN = 'feria_guardar_borrador_cierre(uuid,numeric,numeric,jsonb)';
const NEW_DEFINERS = [SETTER, BORRADOR_FN];
const TABLE = 'feria_descuento_efectivo';
const BORRADOR = 'feria_cierre_borrador';
const VENTA_OLD = 'feria_cargar_venta(uuid,uuid,text,jsonb,text)';
const VENTA_NEW = 'feria_cargar_venta(uuid,uuid,text,jsonb,text,text)';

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
function back(node, key, swaps) {
  if (Array.isArray(node)) return (key === 'definers' ? node.filter((x) => !NEW_DEFINERS.includes(x)) : node).map((x) => back(x, undefined, swaps));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) o[k] = back(v, k, swaps);
    return o;
  }
  if (typeof node === 'string') {
    let s = node;
    for (const [now, old] of swaps) s = s.split(now).join(old);
    if (key === 'definers' && /^\d+$/.test(s)) return String(Number(s) - NEW_DEFINERS.length);
    return s;
  }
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
  'a0170', json_build_object(
    'ledger', (SELECT filename || '|' || sha256 FROM migration_ledger.applied WHERE version = '0170'),
    'fns', ${FN_ROW(['feria_guardar_descuento_efectivo', 'feria_calc', 'feria_guardar_borrador_cierre', 'feria_cargar_venta', 'feria_detalle'])},
    'table', (SELECT c.relname || ':' || c.relrowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
        || ':' || (SELECT count(*) FROM pg_policy po WHERE po.polrelid = c.oid) || ':' || (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal)
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ${lit(TABLE)}),
    'policy', (SELECT po.polname || ':' || po.polcmd::text || ':' || pg_get_expr(po.polqual, po.polrelid) FROM pg_policy po WHERE po.polrelid = ${lit(TABLE)}::regclass),
    'borrador', (SELECT c.relname || ':' || c.relrowsecurity || ':' || pg_get_userbyid(c.relowner) || ':' || coalesce(c.relacl::text, 'NULL')
        || ':' || (SELECT count(*) FROM pg_policy po WHERE po.polrelid = c.oid) || ':' || (SELECT count(*) FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND NOT tg.tgisinternal)
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ${lit(BORRADOR)}),
    'borrador_policy', (SELECT po.polname || ':' || po.polcmd::text || ':' || pg_get_expr(po.polqual, po.polrelid) FROM pg_policy po WHERE po.polrelid = ${lit(BORRADOR)}::regclass),
    'borrador_cols', (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NN' ELSE '' END, ', ' ORDER BY a.attnum)
        FROM pg_attribute a WHERE a.attrelid = ${lit(BORRADOR)}::regclass AND a.attnum > 0 AND NOT a.attisdropped),
    'nota', (SELECT format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull FROM pg_attribute a
        WHERE a.attrelid = 'public.feria_venta'::regclass AND a.attname = 'nota' AND NOT a.attisdropped),
    'nota_check', (SELECT pg_get_constraintdef(co.oid) FROM pg_constraint co WHERE co.conrelid = 'public.feria_venta'::regclass AND co.contype = 'c'
        AND pg_get_constraintdef(co.oid) LIKE '%nota%'),
    'seed', (SELECT coalesce(string_agg(p.nombre || '=' || d.monto, ', ' ORDER BY p.nombre), '') FROM ${TABLE} d JOIN products p ON p.id = d.producto_id),
    'definers', (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname <> 'rls_auto_enable'))
)::text;`;
}

/** Evaluates the JSON result. Returns [{ label, ok, detail }]. */
export function evaluate(s, ctx) {
  const a = s.a0170 ?? {};
  const md5 = (fn) => bodyMd5(ctx.repo, MIGRATION, fn);
  const swaps = [
    [md5('feria_calc'), bodyMd5(ctx.repo, '0155_feria_una_linea_gastos.sql', 'feria_calc')],
    [md5('feria_detalle'), bodyMd5(ctx.repo, '0155_feria_una_linea_gastos.sql', 'feria_detalle')],
    [md5('feria_cargar_venta'), bodyMd5(ctx.repo, '0169_feria_venta_sin_cliente.sql', 'feria_cargar_venta')],
    [VENTA_NEW, VENTA_OLD],
  ];
  // the swaps run on the whole JSON text (identities can be object keys too); back() then drops the new DEFINER identities
  let txt = JSON.stringify(s.prev);
  for (const [now, old] of swaps) txt = txt.split(now).join(old);
  const out = prev.evaluate(back(JSON.parse(txt), undefined, []), { ...ctx, deploymentCheck: false })
    .filter((c) => !c.label.startsWith('A ledger '));
  const check = (label, ok, detail = '') => out.push({ label, ok: !!ok, detail });
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const real = find(s.prev, 'ledger_count') ?? {};
  out.unshift({ label: `A ledger ${ctx.expectedLedger} rows, last ${THROUGH}`, ok: real.ledger_count === ctx.expectedLedger && real.ledger_max === THROUGH,
    detail: `${real.ledger_count} / ${real.ledger_max}` });
  check('0170 ledger row = repository file (name + full sha256)', a.ledger === `${MIGRATION}|${shaOf(ctx.repo, MIGRATION)}`, String(a.ledger).slice(0, 60));
  check('0170 functions: feria_guardar_descuento_efectivo / feria_guardar_borrador_cierre DEFINER (EXECUTE authenticated only); feria_calc re-created INVOKER, closed; feria_cargar_venta with p_nota (the only identity) and feria_detalle DEFINER, EXECUTE authenticated only; owner postgres, pinned search_path, the 0170 bodies',
    eq(a.fns, [
      `feria_calc(uuid,jsonb,numeric,numeric)|false|postgres|${OWN}|falsefalsefalse|${md5('feria_calc')}`,
      `${VENTA_NEW}|true|postgres|${OWN}|falsetruefalse|${md5('feria_cargar_venta')}`,
      `feria_detalle(uuid)|true|postgres|${OWN}|falsetruefalse|${md5('feria_detalle')}`,
      `${BORRADOR_FN}|true|postgres|${OWN}|falsetruefalse|${md5('feria_guardar_borrador_cierre')}`,
      `${SETTER}|true|postgres|${OWN}|falsetruefalse|${md5('feria_guardar_descuento_efectivo')}`,
    ]), JSON.stringify(a.fns));
  check('0170 feria_cierre_borrador: RLS on, owner postgres, SELECT authenticated only, one ADMIN select policy, no trigger, its columns',
    a.borrador === `${BORRADOR}:true:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:1:0`
    && a.borrador_policy === "feria_cierre_borrador_admin_select:r:(current_app_role() = 'ADMIN'::text)"
    && a.borrador_cols === 'sales_session_id uuid NN, cambio numeric(15,2), contado numeric(15,2), devueltos jsonb NN, updated_at timestamp with time zone NN, updated_by uuid',
    JSON.stringify([a.borrador, a.borrador_policy, a.borrador_cols]));
  check('0170 feria_venta.nota: text, nullable, not blank, at most 300 characters',
    a.nota === 'text|false' && a.nota_check === "CHECK (((nota IS NULL) OR ((btrim(nota) <> ''::text) AND (length(nota) <= 300))))",
    JSON.stringify([a.nota, a.nota_check]));
  check('0170 feria_descuento_efectivo: RLS on, owner postgres, SELECT authenticated only (no write grant), one ADMIN select policy, no trigger',
    a.table === `${TABLE}:true:postgres:{postgres=arwdDxtm/postgres,authenticated=r/postgres}:1:0`
    && a.policy === "feria_descuento_efectivo_admin_select:r:(current_app_role() = 'ADMIN'::text)", JSON.stringify([a.table, a.policy]));
  if (ctx.deploymentCheck) check('0170 seeded with the owner values (N1 / N2 / XL at 500)',
    a.seed === 'N1 - Grande=500.00, N2 - Mediano=500.00, XL - Extra grande=500.00', String(a.seed));
  check('0170 DEFINER functions in public (rls_auto_enable aside): 240 (238 + feria_guardar_descuento_efectivo + feria_guardar_borrador_cierre)', Number(a.definers) === 240, String(a.definers));
  return out;
}
