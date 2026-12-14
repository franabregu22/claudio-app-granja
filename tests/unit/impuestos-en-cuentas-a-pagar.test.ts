import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { calendarioImpuestos, filasImpuestos, type FiscalPaymentRow, type ObligationRow } from '../../src/target/fiscal';
import { totales } from '../../src/target/paymentPlan';
import { monthCommitments } from '../../src/target/paymentCalendar';

const cuotas = (n: number, monto: number, primera: number) => Array.from({ length: n }, (_, i) => ({
  id: `c${i + 1}`, installment_number: i + 1, amount: monto, due_date: `2027-${String(primera + i).padStart(2, '0')}-16` }));
const ob = (id: string, status: ObligationRow['status'], extra: Partial<ObligationRow> = {}): ObligationRow =>
  ({ id, tax_kind: 'IVA', fiscal_period: '2026-06-01', amount: 600, due_date: null, status, installments: [], ...extra });
const pago = (o: string, amount: number, installment_id: string | null = null): FiscalPaymentRow =>
  ({ id: `p${Math.random()}`, fiscal_obligation_id: o, installment_id, effective_date: '2026-10-16', amount, tax_kind: 'IVA', fiscal_period: '2026-06-01', cuenta: 'BNA' });

describe('owner 2026-12-14 — the Fiscal obligations in Cuentas a pagar (Vencimientos and Calendario)', () => {
  it('each cuota still to pay is a row with its pending amount and due date; paid cuotas are out', () => {
    const o = ob('A', 'PARTIALLY_PAID', { installments: cuotas(6, 100, 1) });
    const filas = filasImpuestos([o], [pago('A', 100, 'c1'), pago('A', 150)]);   // c1 paid; 150 without cuota: c2 paid, c3 half
    expect(filas.map((f) => [f.row_key, f.amount, f.due_date, f.seq, f.n_items])).toEqual([
      ['FIS:A:c3', 50, '2027-03-16', 3, 6], ['FIS:A:c4', 100, '2027-04-16', 4, 6], ['FIS:A:c5', 100, '2027-05-16', 5, 6], ['FIS:A:c6', 100, '2027-06-16', 6, 6]]);
    expect(filas.every((f) => f.obligation_kind === 'IMPUESTO' && f.row_kind === 'CUOTA' && f.concept === 'IVA · período 2026-06' && f.fiscal?.obligationId === 'A')).toBe(true);
  });
  it('an obligation without cuotas: what it still owes, on its due date; paid / annulled obligations are out', () => {
    const filas = filasImpuestos([ob('B', 'PARTIALLY_PAID', { due_date: '2026-12-20' }), ob('C', 'PAID'), ob('D', 'CANCELLED')], [pago('B', 200)]);
    expect(filas.map((f) => [f.row_key, f.row_kind, f.amount, f.due_date, f.fiscal?.installmentId])).toEqual([['FIS:B', 'PAGO', 400, '2026-12-20', null]]);
  });
  it('they add to the cards and to the Calendario month', () => {
    const filas = filasImpuestos([ob('E', 'PENDING', { installments: [{ id: 'x', installment_number: 1, amount: 85550, due_date: '2026-12-16' }] })], []);
    expect(totales(filas, '2026-12-14').PROX7).toBe(85550);
    const m = monthCommitments(calendarioImpuestos(filas), '2026-12', '2026-12-14');
    expect(m.enMes.map((r) => [r.item_kind, r.amount, r.cuota])).toEqual([['IMPUESTO', 85550, { seq: 1, n: 1 }]]);
  });
  it('the screens use them: Vencimientos (Pagar opens the Fiscal payment form, type filter) and Calendario', () => {
    const v = readFileSync('src/features/caja/PendientesPagar.tsx', 'utf8');
    expect(v).toMatch(/const todas = \[\.\.\.\(due\.data \?\? \[\]\), \.\.\.impuestos\.filas\];/);
    expect(v).toMatch(/<PagoImpuestoModal obligacion=\{o\}/);
    expect(v).toMatch(/<option value="IMPUESTO">Impuestos<\/option>/);
    const c = readFileSync('src/features/caja/CalendarioPagos.tsx', 'utf8');
    expect(c).toMatch(/\.\.\.calendarioImpuestos\(impuestos\)\]/);
  });
});
