import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TARGET_READ_TABLES, TARGET_RPCS } from '../../src/target/db';
import {
  PNL_DESTINATION_LINES, PNL_FIRST_RELIABLE, PNL_LINES, PNL_RESULT_LINES, PNL_STRUCTURE_LINES, getIncomeTaxRate, getPurchaseAccrualMonths,
  listPnlSummary, setIncomeTaxRate, setPurchaseAccrual,
} from '../../src/target/pnl';

/** PostgREST-shaped stub recording every read / rpc, answering from a queue. */
function stub(results: { data: unknown; error: unknown }[] = []) {
  const calls: { kind: string; table?: string; fn?: string; args?: any; columns?: string; filters: unknown[] }[] = [];
  const next = () => results.shift() ?? { data: {}, error: null };
  const client = {
    from(table: string) {
      const filters: unknown[] = [];
      let columns = '';
      const q: any = {
        select: (c: string) => { columns = c; return q; }, eq: (...a: unknown[]) => { filters.push(['eq', ...a]); return q; },
        gte: (...a: unknown[]) => { filters.push(['gte', ...a]); return q; }, lte: (...a: unknown[]) => { filters.push(['lte', ...a]); return q; },
        order: () => q, limit: () => q,
        then: (res: (v: unknown) => void) => { calls.push({ kind: 'select', table, columns, filters }); res(next()); },
      };
      return q;
    },
    rpc: async (fn: string, args: unknown) => { calls.push({ kind: 'rpc', fn, args, filters: [] }); return next(); },
  };
  return { client: client as never, calls };
}
const cols = PNL_LINES.map(([c]) => c);

describe('0158 estado de resultados sin IVA, gastos de varios meses y Ganancias', () => {
  it('the statement: ventas → directos → margen bruto → estructura → operativo → financieros → antes de Ganancias → Ganancias → neto, then the destination', () => {
    expect(cols).toEqual(['ventas_netas_devengadas', 'costos_directos', 'margen_bruto', 'gastos_estructura', 'costos_indirectos', 'diferencia_caja',
      'gastos_sin_clasificar', 'resultado_operativo', 'otros_ingresos_financieros', 'resultado_antes_de_ganancias', 'impuesto_ganancias', 'resultado_neto',
      'reinversion', 'retiros', 'reservas_internas', 'inversiones']);
    expect(PNL_RESULT_LINES).toEqual(['margen_bruto', 'resultado_operativo', 'resultado_antes_de_ganancias', 'resultado_neto']);
    expect(PNL_STRUCTURE_LINES).toEqual(['costos_indirectos', 'diferencia_caja', 'gastos_sin_clasificar']);
    expect(cols.slice(-4)).toEqual([...PNL_DESTINATION_LINES]);
    expect(PNL_FIRST_RELIABLE).toBe('2026-12-01');
  });

  it('every new column is read as reported by pnl_summary (nothing recomputed)', async () => {
    const { client } = stub([{ data: [{ period: '2026-12-01', margen_bruto: '900.5', gastos_estructura: '-300', resultado_antes_de_ganancias: '600.5',
      impuesto_ganancias: '-150.13', resultado_neto: '450.37' }], error: null }]);
    const [r] = await listPnlSummary(client, '2026-12-01', '2026-12-01');
    expect([r.margen_bruto, r.gastos_estructura, r.resultado_antes_de_ganancias, r.impuesto_ganancias, r.resultado_neto]).toEqual([900.5, -300, 600.5, -150.13, 450.37]);
  });

  it('the months of an expense: purchase_accrual by its root, 1 when it has none; set through set_purchase_accrual', async () => {
    const { client, calls } = stub([{ data: [{ months: 12 }], error: null }, { data: [], error: null }, { data: { months: 12 }, error: null }]);
    expect(await getPurchaseAccrualMonths(client, 'root-1')).toBe(12);
    expect(calls[0]).toMatchObject({ table: 'purchase_accrual', columns: 'months', filters: [['eq', 'purchase_root_id', 'root-1']] });
    expect(await getPurchaseAccrualMonths(client, 'root-2')).toBe(1);
    await setPurchaseAccrual(client, { purchaseId: 'p-1', months: 12, reason: 'canon anual' });
    expect(calls[2]).toMatchObject({ kind: 'rpc', fn: 'set_purchase_accrual', args: { p_purchase_id: 'p-1', p_months: 12, p_reason: 'canon anual' } });
  });

  it('the Ganancias rate: pnl_setting, set through set_income_tax_rate', async () => {
    const { client, calls } = stub([{ data: [{ income_tax_rate: '0.2500' }], error: null }, { data: {}, error: null }]);
    expect(await getIncomeTaxRate(client)).toBe(0.25);
    await setIncomeTaxRate(client, 0.3);
    expect(calls[1]).toMatchObject({ kind: 'rpc', fn: 'set_income_tax_rate', args: { p_rate: 0.3 } });
  });

  it('the data layer allows exactly the 0158 objects', () => {
    expect(TARGET_RPCS).toEqual(expect.arrayContaining(['set_purchase_accrual', 'set_income_tax_rate']));
    expect(TARGET_READ_TABLES).toEqual(expect.arrayContaining(['purchase_accrual', 'pnl_setting']));
  });

  it('Editar gasto offers the months and saves them before the rectification, with the same reason', () => {
    const src = readFileSync(resolve(__dirname, '../../src/features/caja/EditarGasto.tsx'), 'utf8');
    expect(src).toContain('En el estado de resultados corresponde a');
    expect(src).toMatch(/if \(cambioMeses\) await repartir\.mutateAsync\(\{ purchaseId: compra\.id, months: mesesNuevo, reason: motivo \}\)/);
  });
});
