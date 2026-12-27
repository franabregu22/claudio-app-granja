import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { modulesFor } from '../../src/target/roles';
import { PNL_LINES, PNL_OPEN, getPnlSalesVat, listPnlBreakdown, listPnlDetailLines, listPnlLineItems, listPnlSummary, registerManagementEvent } from '../../src/target/pnl';

/** PostgREST-shaped stub recording every read / rpc, answering from a queue. */
function stub(results: { data: unknown; error: unknown }[] = []) {
  const calls: { kind: string; table?: string; fn?: string; args?: any; filters: unknown[] }[] = [];
  const next = () => results.shift() ?? { data: {}, error: null };
  const client = {
    from(table: string) {
      const filters: unknown[] = [];
      const q: any = {
        select: () => q, eq: (...a: unknown[]) => { filters.push(['eq', ...a]); return q; }, gte: (...a: unknown[]) => { filters.push(['gte', ...a]); return q; },
        lte: (...a: unknown[]) => { filters.push(['lte', ...a]); return q; }, in: (...a: unknown[]) => { filters.push(['in', ...a]); return q; }, order: () => q, limit: () => q,
        then: (res: (v: unknown) => void) => { calls.push({ kind: 'select', table, filters }); res(next()); },
      };
      return q;
    },
    rpc: async (fn: string, args: unknown) => { calls.push({ kind: 'rpc', fn, args, filters: [] }); return next(); },
  };
  return { client: client as never, calls };
}

describe('F27-G P&L data layer', () => {
  it('the monthly P&L is pnl_summary for the selected periods, every column as reported (no recomputation)', async () => {
    const row = Object.fromEntries([['period', '2026-09-01'], ...PNL_LINES.map(([c], i) => [c, String(i * 10)])]);
    const { client, calls } = stub([{ data: [row], error: null }]);
    const [r] = await listPnlSummary(client, '2026-07-01', '2026-09-01');
    expect(calls[0]).toMatchObject({ table: 'pnl_summary', filters: [['gte', 'period', '2026-07-01'], ['lte', 'period', '2026-09-01']] });
    PNL_LINES.forEach(([c], i) => expect(r[c]).toBe(i * 10));
    expect(PNL_LINES).toHaveLength(16);
    // ADR-016 / ADR-025 (0101): the unclassified expenses are a component of the operating result, shown just before it
    // 0158: under «Gastos de estructura»
    expect(PNL_LINES.map(([c]) => c).slice(4, 8)).toEqual(['costos_indirectos', 'diferencia_caja', 'gastos_sin_clasificar', 'resultado_operativo']);
  });

  it('the drill-down is pnl_line_item of one period', async () => {
    const { client, calls } = stub([{ data: [{ bucket: 'RETIROS', signed_amount: '-1500', period: '2026-09-01' }], error: null }]);
    const [i] = await listPnlLineItems(client, '2026-09-01');
    expect(calls[0]).toMatchObject({ table: 'pnl_line_item', filters: [['eq', 'period', '2026-09-01']] });
    expect(i.signed_amount).toBe(-1500);
  });

  it('0159: the apertura reads pnl_breakdown (detail and group totals from the view) and pnl_line_detail; the IVA control is pnl_sales_vat', async () => {
    const { client, calls } = stub([
      { data: [{ period: '2026-12-01', bucket: 'VENTAS_NETAS', grupo: 'Pedidos entregados', detalle: 'Mandy', lines: '2', total: '1260000', total_grupo: '1500000' }], error: null },
      { data: [{ business_date: '2026-12-03', signed_amount: '-630', description: 'IVA de cobros Mercado Pago (2 cobros)' }], error: null },
      { data: [{ period: '2026-12-01', cobrado_mp: '3630', cobrado_banco: '0', iva_cobros: '630', iva_facturado: '500', iva_sin_facturar: '130' }], error: null },
    ]);
    const [b] = await listPnlBreakdown(client, '2026-12-01', ['VENTAS_NETAS']);
    expect(calls[0]).toMatchObject({ table: 'pnl_breakdown', filters: [['eq', 'period', '2026-12-01'], ['in', 'bucket', ['VENTAS_NETAS']]] });
    expect([b.lines, b.total, b.total_grupo]).toEqual([2, 1260000, 1500000]);
    const [l] = await listPnlDetailLines(client, { period: '2026-12-01', bucket: 'VENTAS_NETAS', grupo: 'IVA de ventas', detalle: 'Cobros Mercado Pago' });
    expect(calls[1]).toMatchObject({ table: 'pnl_line_detail', filters: [['eq', 'period', '2026-12-01'], ['eq', 'bucket', 'VENTAS_NETAS'], ['eq', 'grupo', 'IVA de ventas'], ['eq', 'detalle', 'Cobros Mercado Pago']] });
    expect(l.signed_amount).toBe(-630);
    expect(await getPnlSalesVat(client, '2026-12-01')).toMatchObject({ cobrado_mp: 3630, iva_cobros: 630, iva_facturado: 500, iva_sin_facturar: 130 });
    expect(calls[2]).toMatchObject({ table: 'pnl_sales_vat', filters: [['eq', 'period', '2026-12-01']] });
  });

  it('0159: every component line opens; subtotals and the Ganancias provision do not', () => {
    expect(PNL_OPEN.ventas_netas_devengadas).toEqual(['VENTAS_NETAS']);
    expect(PNL_OPEN.gastos_estructura).toEqual(['COSTOS_INDIRECTOS', 'DIFERENCIA_CAJA', 'GASTOS_SIN_CLASIFICAR']);
    for (const c of ['margen_bruto', 'resultado_operativo', 'resultado_antes_de_ganancias', 'impuesto_ganancias', 'resultado_neto'] as const) expect(PNL_OPEN[c]).toBeUndefined();
  });

  it('management events send exactly the RPC 43 arguments', async () => {
    const { client, calls } = stub();
    await registerManagementEvent(client, { type: 'RESERVA_INTERNA', effectiveDate: '2026-09-30', amount: 800, idempotencyKey: 'GEST-1', reason: 'r' });
    expect(calls[0]).toEqual({ kind: 'rpc', fn: 'register_management_event', filters: [], args: {
      p_event_type: 'RESERVA_INTERNA', p_effective_date: '2026-09-30', p_amount: 800, p_idempotency_key: 'GEST-1', p_reason: 'r',
      p_financial_account_id: null, p_compensates_event_id: null, p_socio_category_id: null,   // ADR-024: optional socio of a retiro
    } });
  });

  it('Finanzas is an ADMIN module only', () => {
    expect(modulesFor('ADMIN')).toContain('finanzas');
    expect(modulesFor('OPERATOR')).not.toContain('finanzas');
  });
});

describe('F27-G files carry no legacy authority and no frontend accounting formula', () => {
  const SRC = resolve(__dirname, '../../src');
  const FILES = ['target/pnl.ts', 'features/finanzas/FinanzasApp.tsx', 'features/finanzas/AperturaResultados.tsx'];

  it.each(FILES)('%s: no legacy table / hook, no direct write, no revenue − cost or cash-flow arithmetic', (f) => {
    const text = readFileSync(resolve(SRC, f), 'utf8');
    for (const n of ['movimientos_caja', 'pedidos', 'pagos', 'categorias_finanzas', 'dueño', 'colaborador', 'repartidor']) {
      expect(text).not.toMatch(new RegExp(`['"\`]${n}['"\`]`));
    }
    expect(text).not.toMatch(/(?<!Array)\.from\(/);
    expect(text).not.toMatch(/\.(insert|update|delete|upsert)\(/);
    expect(text).not.toMatch(/useMovimientosCaja|usePedidos|api\/(caja|pedidos)\b|monto_total|ingresos\s*-\s*egresos|ventas\w*\s*-\s*costo|margen(?![_ ]bruto|_contribucion| de contribución)|flujo(?!_libre)/i);   // 0158: margen_bruto is a pnl_summary column; 0164: flujo_libre too; 0177: margen_contribucion
    expect(text).not.toMatch(/\.reduce\(/);   // no summing of amounts: totals are view columns
  });

  it('the legacy P&L sources are gone, and so is the trend chart (0159, owner 2026-12-14)', () => {
    for (const f of ['features/caja/PyL.tsx', 'features/caja/PyLProesional.tsx', 'api/caja.ts', 'hooks/useCaja.ts', 'api/pedidos.ts', 'hooks/usePedidos.ts',
      'features/caja/TendenciaMeses.tsx', 'features/caja/ResumenFlujoCaja.tsx', 'features/finanzas/TendenciaMeses.tsx']) {
      expect(existsSync(resolve(SRC, f)), f).toBe(false);
    }
    expect(readFileSync(resolve(SRC, 'features/caja/CajaApp.tsx'), 'utf8')).not.toMatch(/TendenciaMeses/);
  });
});
