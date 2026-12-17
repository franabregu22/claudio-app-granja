import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { difiere, validarSalioDeCaja, vigentesPorPago, type CashPaymentReal } from '../../src/target/cashPaymentReal';
import { desvioApertura } from '../../src/target/cashOpening';
import { TARGET_RPCS, TARGET_VIEWS } from '../../src/target/db';

const fila = (p: Partial<CashPaymentReal>): CashPaymentReal => ({
  id: 1, payment_operation_id: 10, purchase_root_id: 'r', financial_account_id: 'a', loaded: 100, paid: 99, difference: -1, financial_operation_id: 11,
  reason: null, created_at: '', annulment_id: null, annulment_reason: null, annulled_at: null, ...p,
});
const sql = readFileSync('supabase/target-migrations/0168_salio_de_caja_y_reajuste_saldo_inicial.sql', 'utf8');

describe('0168 lo que salió de caja', () => {
  it('valida el importe: > 0, dos decimales, hasta 10 % de lo pagado', () => {
    expect(validarSalioDeCaja(44000.11, 44000)).toBeNull();
    expect(validarSalioDeCaja(1000, 1100)).toBeNull();
    expect(validarSalioDeCaja(1000, 1100.01)).toMatch(/10 %/);
    expect(validarSalioDeCaja(1000, 0)).toMatch(/Ingresá/);
    expect(validarSalioDeCaja(1000, 999.999)).toMatch(/decimales/);
  });
  it('difiere solo desde un centavo', () => {
    expect(difiere(44000.11, 44000)).toBe(true);
    expect(difiere(44000, 44000)).toBe(false);
    expect(difiere(0.1 + 0.2, 0.3)).toBe(false);
  });
  it('por pago, solo el vigente (uno anulado no cuenta)', () => {
    const m = vigentesPorPago([fila({ id: 1, annulment_id: 5 }), fila({ id: 2, paid: 98, difference: -2 })]);
    expect(m.get(10)?.id).toBe(2);
    expect(vigentesPorPago([fila({ annulment_id: 5 })]).size).toBe(0);
  });
  it('el saldo inicial movido: saldo al conteo menos lo contado', () => {
    expect(desvioApertura({ counted_amount: 455200 }, 563045.97)).toBe(107845.97);
    expect(desvioApertura({ counted_amount: 455200 }, 455200)).toBe(0);
  });
  it('las RPC y la vista están habilitadas', () => {
    for (const f of ['readjust_cash_opening', 'cash_payment_real_set', 'cash_payment_real_annul']) expect(TARGET_RPCS).toContain(f);
    expect(TARGET_VIEWS).toContain('fin_cash_payment_real');
  });
  it('la migración: ajuste en la misma caja, en resultados como parte del gasto, y protege revertir / anular', () => {
    expect(sql).toMatch(/'CASH-PAID-REAL:' \|\| v_op\.id/);
    expect(sql).toMatch(/VALUES \(v_adj, v_acc\.id, -v_diff, v_post\.effective_date, v_uid\)/);
    expect(sql).toMatch(/'cash_payment_real', r\.id::TEXT/);
    expect(sql).toMatch(/BEFORE INSERT ON purchase_annulment/);
    expect(sql).toMatch(/EXPENSE-PAYMENT-REVERSAL:\(\[0-9\]\+\)\$/);
    expect(sql).toMatch(/'CASH-OPENING-READJUST:'/);
    // the WhatsApp answer: only an expense paid now in cash
    expect(sql).toMatch(/r ->> 'method' IS DISTINCT FROM 'CASH'/);
  });
});
