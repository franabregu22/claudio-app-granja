import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cambioDeReceta, historialPorInsumo, type FeedPurchase, type IngredientCostMonth } from '../../src/target/alimento';
import { correctCashOpening, diasEntre, listCashOpenings, registerCashCount } from '../../src/target/cashOpening';
import { esRedondeoMp, nombreConcepto, type PnlBreakdownRow } from '../../src/target/pnl';
import { filtrarBreakdown } from '../../src/features/finanzas/filtroApertura';

const sql = readFileSync('supabase/target-migrations/0179_contar_caja_y_alimento_provisorio.sql', 'utf8');

function fake(tables: Record<string, unknown[]>) {
  const rpc: { fn: string; args: unknown }[] = [];
  const from = (t: string) => {
    const q: Record<string, unknown> = {};
    for (const op of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'limit']) q[op] = () => q;
    (q as { then: unknown }).then = (ok: (v: unknown) => void) => ok({ data: tables[t] ?? [], error: null });
    return q;
  };
  return { client: { from, rpc: (fn: string, args: unknown) => { rpc.push({ fn, args }); return Promise.resolve({ data: { replayed: false }, error: null }); } } as never, rpc };
}

describe('0179 — the cash: opening corrected and counts', () => {
  const apertura = { id: 1, financial_account_id: 'c', count_date: '2026-11-30', counted_amount: '455200', erp_balance: '0', difference: '455200', financial_operation_id: 1, reason: null, created_at: '' };
  it('the opening is worth its last correction and keeps what was counted', async () => {
    const { client } = fake({ cash_opening_count: [apertura], cash_opening_correction: [
      { financial_account_id: 'c', new_amount: '500000', reason: 'a' }, { financial_account_id: 'c', new_amount: '515200', reason: 'b' }, { financial_account_id: 'x', new_amount: '1', reason: 'z' }] });
    const [a] = await listCashOpenings(client);
    expect([a.counted_amount, a.original_amount, a.correction_reason]).toEqual([515200, 455200, 'b']);
    const [b] = await listCashOpenings(fake({ cash_opening_count: [apertura] }).client);
    expect([b.counted_amount, b.original_amount]).toEqual([455200, null]);
  });
  it('the RPC wrappers send the parameters of the migration', async () => {
    const { client, rpc } = fake({});
    await correctCashOpening(client, { accountId: 'c', amount: 515200, reason: ' x ', idempotencyKey: 'k' });
    await registerCashCount(client, { accountId: 'c', counted: 10, expectedBalance: 12, book: true, note: ' ', idempotencyKey: 'k2' });
    expect(rpc).toEqual([
      { fn: 'correct_cash_opening', args: { p_account_id: 'c', p_new_amount: 515200, p_reason: 'x', p_idempotency_key: 'k' } },
      { fn: 'register_cash_count', args: { p_account_id: 'c', p_counted: 10, p_expected_balance: 12, p_book_difference: true, p_note: null, p_idempotency_key: 'k2' } },
    ]);
    for (const { args } of rpc) for (const p of Object.keys(args as object)) expect(sql).toContain(p);
  });
  it('days without counting', () => {
    expect(diasEntre('2026-12-22', '2026-12-29')).toBe(7);
    expect(diasEntre('2026-12-29', '2027-01-01')).toBe(3);
  });
});

describe('0179 — the statement, clearer', () => {
  const fila = (grupo: string, detalle: string, total: number, total_grupo: number) => ({ period: '2026-12-01', bucket: 'COSTOS_INDIRECTOS', grupo, detalle, renglon: 'VARIABLES', total, total_grupo, lines: 1 }) as PnlBreakdownRow;
  const rows = [fila('Combustible', 'Gasoil', -100, -130), fila('Combustible', 'Nafta', -30, -130), fila('Logística / Fletes', 'Flete', -50, -50)];
  it('a group opens only itself, a concept only that concept; without a filter, the whole line', () => {
    expect(filtrarBreakdown(rows, { grupo: 'Combustible' }).map((r) => [r.detalle, r.total_grupo])).toEqual([['Gasoil', -130], ['Nafta', -130]]);
    expect(filtrarBreakdown(rows, { grupo: 'Combustible', detalle: 'Nafta' }).map((r) => [r.detalle, r.total_grupo])).toEqual([['Nafta', -30]]);
    expect(filtrarBreakdown(rows)).toHaveLength(3);
  });
  it('only the cents of a Mercado Pago payment are hidden', () => {
    expect(esRedondeoMp({ source_entity_type: 'purchase_mp_rounding', signed_amount: -0.02 })).toBe(true);
    expect(esRedondeoMp({ source_entity_type: 'purchase_mp_rounding', signed_amount: -5 })).toBe(false);
    expect(esRedondeoMp({ source_entity_type: 'purchase', signed_amount: -0.02 })).toBe(false);
  });
  it('MP yield in Spanish', () => expect(nombreConcepto('MP yield')).toBe('Rendimiento diario del saldo de Mercado Pago'));
});

describe('0179 — how the feed prices changed', () => {
  const compra = (id: string, fecha: string, cost: number | null) => ({ purchase_root_id: id, part_position: 0, feed_ingredient_id: 'i', ingredient_nombre: 'Carbonato', economic_date: fecha, cost_per_kg: cost }) as unknown as FeedPurchase;
  it('each purchase against the one before, latest first; without kg it is not compared', () => {
    const [h] = historialPorInsumo([compra('b', '2026-12-09', 150), compra('a', '2026-11-01', 100), compra('x', '2026-12-01', null)]);
    expect(h.compras.map((c) => [c.compra.purchase_root_id, c.variacion])).toEqual([['b', 50], ['a', null]]);
  });
  const costo = (id: string, period: string, c: number) => ({ feed_ingredient_id: id, period, cost_per_kg: c }) as unknown as IngredientCostMonth;
  const l = (id: string, kg: number) => ({ ingredient_id: id, ingredient_name: id, quantity_kg: kg });
  it('the differences by ingredient add up to the change of the recipe; null without a price', () => {
    const costos = [costo('maiz', '2026-11-01', 200), costo('maiz', '2026-12-01', 220), costo('soja', '2026-11-01', 500)];
    const c = cambioDeReceta([l('maiz', 600), l('soja', 400)], [l('maiz', 500), l('soja', 500)], costos, '2026-11-01', '2026-12-01')!;
    expect(c.reduce((s, x) => s + x.diferencia, 0)).toBeCloseTo((110 + 250) - (120 + 200), 6);
    expect(c.every((x) => x.cambioReceta)).toBe(true);
    expect(cambioDeReceta([l('maiz', 1)], [l('otro', 1)], costos, '2026-11-01', '2026-12-01')).toBeNull();
  });
});
