/** 0147 (owner 2026-12-03): «Revertir pago» also for the payment of a cuota; every reason it cannot be done reads in Spanish. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorMessage } from '../../src/target/messages';

describe('0147 revertir el pago de una cuota', () => {
  it('the migration lifts PAYMENT_IN_PLAN and a reversed payment stops covering its cuota', () => {
    const sql = readFileSync(resolve(__dirname, '../../supabase/target-migrations/0147_revertir_pago_de_cuota.sql'), 'utf8');
    expect(sql).not.toContain("RAISE EXCEPTION 'PAYMENT_IN_PLAN");
    expect(sql).toContain('AND NOT EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.payment_operation_id = l.financial_operation_id)   -- [0147]');
  });
  it('the reasons «Revertir pago» / «Fecha de pago» refuse read in Spanish (not the generic message)', () => {
    const generic = 'No se pudo completar la operación. Intentá de nuevo.';
    for (const code of ['SUPPLIER_EXPENSE', 'EXPENSE_ANNULLED', 'PAYMENT_NOT_SUPPORTED', 'PAYMENT_ACCOUNT_NOT_SUPPORTED', 'BANK_MATCHED', 'ALREADY_REVERSED', 'SAME_DATE', 'FUTURE_DATE', 'PERIOD_CLOSED']) {
      expect(errorMessage({ message: `${code}: detail` })).not.toBe(generic);
    }
    expect(errorMessage({ message: 'BANK_MATCHED: x' })).toContain('Deshacé la conciliación');
  });
  it('a reversed payment row reads only «Pago revertido» (no «Pagado» chip); the open expense is its own row', () => {
    const ui = readFileSync(resolve(__dirname, '../../src/features/caja/TodasLasOperaciones.tsx'), 'utf8');
    expect(ui).toContain('{revertido ? null : enCheques(r)');
  });
  it('«Pagar de nuevo» on a reversed payment: the open obligation of that expense, prefilled with the original amount and date', () => {
    const ui = readFileSync(resolve(__dirname, '../../src/features/caja/TodasLasOperaciones.tsx'), 'utf8');
    expect(ui).toContain('{revertido && !r.retiro && r.purchase_root_id && !r.supplier_id && (');
    expect(ui).toContain("inicial: { monto: Math.min(Math.abs(r.amount), p.pending), fecha: r.date ?? getTodayDate() } });");
    expect(ui).toContain('const [fecha, setFecha] = useState(r.inicial?.fecha ?? getTodayDate());');
    const pay = readFileSync(resolve(__dirname, '../../src/target/payables.ts'), 'utf8');
    expect(pay).toContain(".eq('purchase_root_id', purchaseRootId).gt('pending', 0)");
  });
});
