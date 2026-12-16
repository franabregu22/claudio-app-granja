import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNL_COLUMNS_0164, listCartonMonths, listCartonPurchases, listPnlBreakdownRange, listPnlSummary, setCartonPurchaseQuantity } from '../../src/target/pnl';
import { DIRECT_WRITES } from '../../src/target/db';

// 0164 (owner 2026-12-15): ventas por entrega, sin el IVA de lo cobrado por MP y banco; costos directos = alimento + cartones; reservas; retiros por socio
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
const src = (p: string) => readFileSync(resolve(__dirname, '../../src', p), 'utf8');

describe('0164 — estado de resultados', () => {
  it('the new pnl_summary columns are read as reported', async () => {
    const row = Object.fromEntries([['period', '2026-12-01'], ...PNL_COLUMNS_0164.map((c, i) => [c, String(i + 1)])]);
    const { client } = stub([{ data: [row], error: null }]);
    const [r] = await listPnlSummary(client, '2026-12-01', '2026-12-01');
    PNL_COLUMNS_0164.forEach((c, i) => expect(r[c]).toBe(i + 1));
  });
  it('the breakdown of the whole range in one read; the carton views; the maples RPC', async () => {
    const { client, calls } = stub([
      { data: [{ period: '2026-12-01', bucket: 'RETIROS', grupo: 'Retiros de socios', detalle: 'Santi', lines: '1', total: '-234000', total_grupo: '-345100' }], error: null },
      { data: [{ period: '2026-12-01', maples_clasificados: '1200.0', maples_despachados: '1224.0', diferencia: '-24.0', costo_por_maple: '86.5', costo: '105876', compras_sin_maples: '0' }], error: null },
      { data: [{ purchase_root_id: 'r', purchase_id: 'p', economic_date: '2026-12-02', categoria: 'Cartones', proveedor: 'X', amount_total: '1000', costo: '1000', maples: null, costo_por_maple: null }], error: null },
      { data: { changed: true }, error: null },
    ]);
    const [b] = await listPnlBreakdownRange(client, '2026-11-01', '2026-12-01');
    expect(calls[0]).toMatchObject({ table: 'pnl_breakdown', filters: [['gte', 'period', '2026-11-01'], ['lte', 'period', '2026-12-01']] });
    expect(b.total).toBe(-234000);
    const [m] = await listCartonMonths(client, '2026-11-01', '2026-12-01');
    expect([m.maples_despachados, m.diferencia, m.costo_por_maple, m.costo]).toEqual([1224, -24, 86.5, 105876]);
    const [c] = await listCartonPurchases(client);
    expect(c.maples).toBeNull();
    await setCartonPurchaseQuantity(client, { purchaseId: 'p', maples: 1250 });
    expect(calls[3]).toMatchObject({ kind: 'rpc', fn: 'set_carton_purchase_quantity', args: { p_purchase_id: 'p', p_maples: 1250 } });
  });
  it('the statement in the owner\'s order: ventas, costos directos, margen, gastos operativos, resultado, reinversión, impuestos, inversiones, retiros, retenido', () => {
    const s = src('features/finanzas/EstadoResultados.tsx');
    const orden = ['filaNodo(ventas)', 'filaNodo(directos)', "'margen_bruto_alimento_cartones'", 'filaNodo(operativos)', "'resultado_operativo'",
      'filaNodo(reinversion)', "'resultado_antes_impuestos'", '<FilaGanancias', "'resultado_despues_impuestos'", 'filaNodo(inversiones)',
      "'flujo_libre'", 'filaNodo(retiros)', "'resultado_retenido'"];
    const pos = orden.map((t) => s.lastIndexOf(t));
    pos.forEach((p, i) => expect(p, orden[i]).toBeGreaterThan(0));
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(s).toMatch(/GRUPOS_DIRECTOS = \['Alimento consumido', 'Cartones'\]/);
    expect(s).toContain("label: 'Facturadas (sin IVA)'");
    expect(s).toContain("label: 'No facturadas'");
  });
  it('Finanzas shows the statement and the cartons control; the mock is gone; the sales apertura has no collections IVA box', () => {
    const f = src('features/finanzas/FinanzasApp.tsx');
    expect(f).toContain('<EstadoResultados');
    expect(f).toContain('<CartonesControl');
    expect(f).not.toMatch(/Maqueta|ResultadosMaqueta/);
    expect(src('features/finanzas/AperturaResultados.tsx')).not.toMatch(/ControlIva|getPnlSalesVat/);
  });
  it('products carry their maples per unit (Admin); carton maples only through the RPC', () => {
    expect(src('features/admin/PreciosAdmin.tsx')).toMatch(/key: 'maples_por_unidad'/);
    expect(Object.keys(DIRECT_WRITES)).not.toContain('carton_purchase_quantity');
  });
});
