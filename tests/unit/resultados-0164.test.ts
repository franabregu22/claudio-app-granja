import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNL_COLUMNS_0164, listPnlBreakdownRange, listPnlSummary } from '../../src/target/pnl';
import { allocateCartonFreight, listCartonMonths, listCartonPurchases, setCartonPurchaseLines, unallocateCartonFreight } from '../../src/target/cartones';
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
  it('the breakdown of the whole range in one read; the carton views by type; the lines and freight RPCs', async () => {
    const { client, calls } = stub([
      { data: [{ period: '2026-12-01', bucket: 'RETIROS', grupo: 'Retiros de socios', detalle: 'Santi', lines: '1', total: '-234000', total_grupo: '-345100' }], error: null },
      { data: [{ period: '2026-12-01', expense_category_id: 't', tipo: 'Maple 126 violeta', maples_clasificados: '1200.0', cartones_despachados: '1224.0', diferencia: '-24.0',
        cartones_comprados: '3150', costo_por_carton: '141', costo: '172584', compras_sin_renglones: '0' },
        { period: '2026-12-01', expense_category_id: 'e', tipo: 'Estuche docena gris', maples_clasificados: '0', cartones_despachados: '10', diferencia: null,
          cartones_comprados: '0', costo_por_carton: null, costo: null, compras_sin_renglones: '0' }], error: null },
      { data: [{ purchase_root_id: 'r', purchase_id: 'p', economic_date: '2026-12-02', categoria: 'Cartones', proveedor: 'X', amount_total: '1000', costo: '1000',
        flete: '100', flete_costo: '100', costo_total: '1100',
        lineas: [{ expense_category_id: 't', tipo: 'Maple 126 violeta', cantidad: 5, importe: 1000 }], importe_lineas: '1000', cartones: '5' }], error: null },
      { data: { changed: true }, error: null },
      { data: { allocated: 100, remaining: 0 }, error: null },
      { data: { released: 100, remaining: 100 }, error: null },
    ]);
    const [b] = await listPnlBreakdownRange(client, '2026-11-01', '2026-12-01');
    expect(calls[0]).toMatchObject({ table: 'pnl_breakdown', filters: [['gte', 'period', '2026-11-01'], ['lte', 'period', '2026-12-01']] });
    expect(b.total).toBe(-234000);
    const [m, e] = await listCartonMonths(client, '2026-11-01', '2026-12-01');
    expect([m.cartones_despachados, m.diferencia, m.cartones_comprados, m.costo_por_carton, m.costo]).toEqual([1224, -24, 3150, 141, 172584]);
    expect([e.diferencia, e.costo_por_carton, e.costo]).toEqual([null, null, null]);
    const [c] = await listCartonPurchases(client);
    expect([c.importe_lineas, c.cartones, c.lineas[0].cantidad, c.flete_costo, c.costo_total]).toEqual([1000, 5, 5, 100, 1100]);
    await setCartonPurchaseLines(client, { purchaseId: 'p', lines: [{ expense_category_id: 't', tipo: 'x', cantidad: 3150, importe: 444150 }] });
    expect(calls[3]).toMatchObject({ kind: 'rpc', fn: 'set_carton_purchase_lines',
      args: { p_purchase_id: 'p', p_lines: [{ expense_category_id: 't', cantidad: 3150, importe: 444150 }] } });
    await allocateCartonFreight(client, { freightPurchaseId: 'f', allocations: [{ purchaseId: 'p', amount: 100 }] });
    expect(calls[4]).toMatchObject({ kind: 'rpc', fn: 'allocate_carton_freight', args: { p_freight_purchase_id: 'f', p_allocations: [{ purchase_id: 'p', amount: 100 }] } });
    await unallocateCartonFreight(client, { freightPurchaseId: 'f', purchaseId: 'p', reason: ' mal ' });
    expect(calls[5]).toMatchObject({ kind: 'rpc', fn: 'unallocate_carton_freight', args: { p_reason: 'mal' } });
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
  it('Finanzas shows the statement; the cartons live in their own module (Resumen + Compras); the mock is gone; no collections IVA box', () => {
    const f = src('features/finanzas/FinanzasApp.tsx');
    expect(f).toContain('<EstadoResultados');
    expect(f).not.toContain('CartonesControl');
    expect(src('App.tsx')).toMatch(/currentTab === 'cartones' && <CartonesApp \/>/);
    expect(src('features/cartones/CartonesApp.tsx')).toMatch(/<Resumen \/>[\s\S]*<Compras \/>/);
    expect(f).not.toMatch(/Maqueta|ResultadosMaqueta/);
    expect(src('features/finanzas/AperturaResultados.tsx')).not.toMatch(/ControlIva|getPnlSalesVat/);
  });
  it('carton types are expense subcategories (Admin → Categorías); products point to one; Nuevo gasto loads the quantities; lines and freight only through RPCs', () => {
    const a = src('features/admin/PreciosAdmin.tsx');
    expect(a).toMatch(/key: 'carton_category_id'/);
    expect(a).toMatch(/key: 'maples_por_unidad'/);
    expect(src('features/admin/CategoriasAdmin.tsx')).toMatch(/CARTON: 'Es un tipo de cartón[\s\S]*FLETE_CARTON: 'Es flete de cartones'/);
    const g = src('features/caja/Compras.tsx');
    expect(g).toMatch(/<BloqueCartonesGasto /);
    expect(g).toMatch(/await cartones\.guardar\(purchaseId, insumosForm, baseInsumos, categoriaId\)/);
    for (const t of ['carton_type', 'carton_purchase_line', 'carton_freight_allocation']) expect(Object.keys(DIRECT_WRITES)).not.toContain(t);
  });
});

describe('cartones — Cantidades con redondeo de factura (owner 2026-12-21)', () => {
  it('with Factura A, lines that differ from the cost by up to TOPE_REDONDEO_FACTURA are accepted (the cost is spread in proportion)', () => {
    const c = src('features/cartones/Compras.tsx');
    expect(c).toContain("import { TOPE_REDONDEO_FACTURA } from '../../target/expenses';");
    expect(c).toContain('const redondeo = Math.abs(resta) > 1 && conFacturaA && Math.abs(resta) <= TOPE_REDONDEO_FACTURA;');
    expect(c).toContain('(Math.abs(resta) <= 1 || redondeo)');
  });
});

describe('0173 — cartones: precio de la última compra anterior (owner 2026-12-21)', () => {
  it('carton_month falls back to the last purchase of the type before carton_cost_start(); the Resumen says so', () => {
    const m = readFileSync(resolve(__dirname, '../../supabase/target-migrations/0173_cartones_precio_compra_anterior.sql'), 'utf8');
    expect(m.match(/CREATE (OR REPLACE )?(VIEW|FUNCTION|TABLE) \w+/g)).toEqual(['CREATE OR REPLACE VIEW carton_month']);
    expect(m).toContain('x.economic_date < carton_cost_start()');
    expect(src('features/cartones/Resumen.tsx')).toContain('Un tipo sin compras desde diciembre toma el precio de su última compra anterior');
  });
});
