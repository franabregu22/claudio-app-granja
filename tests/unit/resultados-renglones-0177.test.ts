import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { PNL_LINE_VALUES } from '../../src/target/masters';
import { listPnlBreakdown, listPnlSummary, PNL_COLUMNS_0177, PNL_LINE_LABEL } from '../../src/target/pnl';

// 0177 (owner 2026-12-27): the estado de resultados by line — «¿ganó o perdió plata?», margen bruto / de contribución, resultado operativo
// (mes normal), gastos extraordinarios apart, nothing left out («Sin ubicar»)
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const sql = src('supabase/target-migrations/0177_resultados_por_renglon.sql');

function fakeClient(rows: Record<string, unknown>[]) {
  const calls: { op: string; args: unknown[] }[] = [];
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'eq', 'in', 'gte', 'lte', 'order']) q[op] = (...args: unknown[]) => { calls.push({ op, args }); return q; };
  (q as { then: unknown }).then = (ok: (v: unknown) => void) => ok({ data: rows, error: null });
  return { client: { from: () => q } as never, calls };
}

describe('0177 — the line of each subcategory', () => {
  it('the eight lines of a subcategory, named as in the statement; the database checks the same list', () => {
    expect(PNL_LINE_VALUES).toEqual(['COSTO_VENDIDO', 'VARIABLES', 'PERSONAL', 'SERVICIOS', 'MANTENIMIENTO', 'IMPUESTOS', 'OTROS', 'CREDITOS']);
    expect(PNL_LINE_LABEL.COSTO_VENDIDO).toBe('Costo de producción');   // renamed by the owner 2026-12-29 (0179)
    expect(PNL_LINE_LABEL.CREDITOS).toBe('Cuotas de créditos');
    expect(sql).toContain("CHECK (pnl_line IN ('COSTO_VENDIDO', 'VARIABLES', 'PERSONAL', 'SERVICIOS', 'MANTENIMIENTO', 'IMPUESTOS', 'OTROS', 'CREDITOS'))");
  });
  it('the seed of the owner (one update per subcategory): medicamentos in costo de lo vendido, veterinario in servicios, comisiones and gastos bancarios variables, Pollitas BB to Aves / lotes', () => {
    expect(sql).toContain("WHEN 'medicamentos' THEN 'COSTO_VENDIDO'");
    expect(sql).toContain("WHEN 'servicios' THEN 'SERVICIOS'");
    expect(sql).toContain("WHEN 'comisiones' THEN 'VARIABLES' WHEN 'gastos bancarios' THEN 'VARIABLES'");
    expect(sql).toContain("WHEN 'creditos' THEN 'CREDITOS'");
    expect(sql).toContain("SET nombre = 'Aves / lotes'");
    expect(sql).toMatch(/group_id = CASE WHEN pg_temp\.n\(ec\.nombre\) = 'pollitas bb'/);
    expect(sql).toContain("WHERE pg_temp.n(g.nombre) <> 'retiros de socios'");
    expect(sql.match(/^UPDATE expense_category ec/gm)).toHaveLength(1);
  });
  it('a new subcategory takes its group\'s usual line; an expense without one (or not classified) is SIN_UBICAR, never left out', () => {
    expect(sql).toMatch(/IF NEW\.pnl_line IS NULL THEN[\s\S]*GROUP BY c\.pnl_line ORDER BY count\(\*\) DESC/);
    expect(sql).toContain("WHEN l.bucket = 'GASTOS_SIN_CLASIFICAR' THEN 'SIN_UBICAR'");
    expect(sql).toContain("ELSE coalesce(ec.pnl_line, 'SIN_UBICAR') END)::TEXT AS renglon");
    expect(sql).toContain("WHEN l.bucket = 'REINVERSION' THEN 'EXTRAORDINARIOS'");
  });
  it('Admin → Categorías: the line of each subcategory (a red chip without one) and its select', () => {
    const a = src('src/features/admin/CategoriasAdmin.tsx');
    expect(a).toContain('Renglón del estado de resultados');
    expect(a).toContain('Sin renglón');
    expect(a).toContain("pnl_line: retiro || renglon === '' ? null : renglon");
  });
});

describe('0177 — pnl_summary / pnl_breakdown', () => {
  it('the summary appends the lines; operativo + extraordinarios + rendimientos + créditos = antes de impuestos', async () => {
    expect(sql).toContain('(r_ventas + r_iva + r_costo_vendido)::NUMERIC(15,2) AS margen_bruto_cmv');
    expect(sql).toMatch(/FROM pnl_line_detail   -- \[0177\]/);
    const { client } = fakeClient([{ period: '2026-12-01', ventas_con_iva: '100', resultado_operativo_recurrente: '40', extraordinarios: '-10', cuotas_creditos: '-5' }]);
    const [r] = await listPnlSummary(client, '2026-12-01', '2026-12-01');
    expect([r.ventas_con_iva, r.resultado_operativo_recurrente, r.extraordinarios, r.cuotas_creditos, r.amortizaciones]).toEqual([100, 40, -10, -5, 0]);
    expect(PNL_COLUMNS_0177).toContain('resultado_sin_extraordinarios');
  });
  it('the breakdown filters by line when asked', async () => {
    const { client, calls } = fakeClient([]);
    await listPnlBreakdown(client, '2026-12-01', ['COSTOS_INDIRECTOS'], ['PERSONAL']);
    expect(calls.filter((c) => c.op === 'in').map((c) => c.args)).toEqual([['bucket', ['COSTOS_INDIRECTOS']], ['renglon', ['PERSONAL']]]);
  });
});

describe('0177 — the statement', () => {
  it('in the owner\'s order, «ganó / perdió» on top and the money apart below', () => {
    const s = src('src/features/finanzas/EstadoResultados.tsx');
    const orden = ["'Ventas del mes (con IVA)'", "'IVA 21 % de lo cobrado por Mercado Pago y banco'", "'Ventas netas'", "'Costo de producción'", "'Margen bruto'", "'Costos variables'",
      "'Margen de contribución'", "'Personal'", "'Servicios'", "'Mantenimiento'", "'Impuestos'", "'Otros gastos'", "'Sin ubicar'", 'Amortizaciones',
      "'Resultado operativo (mes normal)'", "'Gastos extraordinarios (reinversión)'", "'Rendimientos financieros'", "'Cuotas de créditos'",
      "'Resultado antes de Ganancias'", "'Inversiones'", "'Retiros de socios'", "'Queda en el negocio'", '<FilaGanancias', "'RESULTADO DEL MES'", 'Aparte: no es resultado'];
    const pos = orden.map((t) => s.indexOf(t));
    pos.forEach((p, i) => expect(p, orden[i]).toBeGreaterThan(0));
    expect(pos.slice(0, 22)).toEqual([...pos.slice(0, 22)].sort((a, b) => a - b));
    expect(pos[23]).toBeLessThan(pos[24]);
    expect(s).toContain('¿El negocio ganó o perdió plata');
    expect(s).toContain('Sin los gastos extraordinarios del mes habría');
    expect(s).toContain("label: 'Facturadas (sin IVA)'");
    expect(s).toContain('Anticipo de Ganancias (imp. débitos y créditos)');
  });
});
