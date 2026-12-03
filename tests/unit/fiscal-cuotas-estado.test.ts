import { describe, expect, it } from 'vitest';
import { estadoCuotas } from '../../src/target/fiscal';

const o = {
  id: 'O1',
  installments: [
    { id: 'C2', installment_number: 2, amount: 126593.8, due_date: '2026-11-16' },
    { id: 'C1', installment_number: 1, amount: 126593.8, due_date: '2026-10-16' },
    { id: 'C3', installment_number: 3, amount: 126593.8, due_date: '2026-12-16' },
  ],
};
const pago = (p: Partial<{ installment_id: string | null; effective_date: string; amount: number; fiscal_obligation_id: string }>) => ({
  fiscal_obligation_id: 'O1', installment_id: null, effective_date: '2026-10-16', amount: 126593.8, cuenta: 'BNA', ...p,
});

describe('estadoCuotas (owner 2026-12-03: cuotas pagas y por pagar)', () => {
  it('a payment without a cuota covers the oldest open cuota', () => {
    const r = estadoCuotas(o, [pago({})]);
    expect(r.map((c) => [c.installment_number, c.estado])).toEqual([[1, 'PAGADA'], [2, 'PENDIENTE'], [3, 'PENDIENTE']]);
    expect(r[0].pagos).toEqual([{ fecha: '2026-10-16', monto: 126593.8, cuenta: 'BNA' }]);
    expect(r[1].pendiente).toBe(126593.8);
  });
  it('a payment for a cuota covers that cuota', () => {
    const r = estadoCuotas(o, [pago({ installment_id: 'C3', effective_date: '2026-12-16' })]);
    expect(r.map((c) => c.estado)).toEqual(['PENDIENTE', 'PENDIENTE', 'PAGADA']);
  });
  it('partial payments and other obligations', () => {
    const r = estadoCuotas(o, [pago({ amount: 100000 }), pago({ fiscal_obligation_id: 'OTRA', amount: 999999 })]);
    expect(r[0].estado).toBe('PARCIAL');
    expect(r[0].pendiente).toBe(26593.8);
    expect(r[1].estado).toBe('PENDIENTE');
  });
  it('the cuota 1 of the IVA junio plan (136,026.83) paid on 16/10, cuota 2 open', () => {
    const junio = { id: 'J', installments: [{ id: 'J1', installment_number: 1, amount: 136026.83, due_date: '2026-10-16' },
      { id: 'J2', installment_number: 2, amount: 136026.84, due_date: '2026-11-16' }] };
    const r = estadoCuotas(junio, [pago({ fiscal_obligation_id: 'J', amount: 136026.83 })]);
    expect(r.map((c) => c.estado)).toEqual(['PAGADA', 'PENDIENTE']);
    expect(r[1].pendiente).toBe(136026.84);
  });
});
