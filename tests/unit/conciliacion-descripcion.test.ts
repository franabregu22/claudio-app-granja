/** Owner 2026-12-03: the candidate movements of a statement line read in Spanish, never the internal codes. */
import { describe, expect, it } from 'vitest';
import { describirMovimiento } from '../../src/target/bankReconciliation';

describe('describirMovimiento', () => {
  it('a cheque debit: kind, cheque type and number, supplier — no INSTRUMENT_DEBIT nor the id', () => {
    const d = describirMovimiento('INSTRUMENT_DEBIT', 'DEBIT:ed543134-15d7-49ec-86d8-91acfc458abd', 'financial_instrument ed543134-15d7-49ec-86d8-91acfc458abd',
      { instrument_type: 'ECHEQ', cheque_number: '35', proveedor: 'Vesprini S.A.' });
    expect(d).toBe('Cheque debitado · eCheq Nº 35 · Vesprini S.A.');
  });
  it('a transfer keeps its recorded reason; a bank tax without technical reason; unknown kinds read «Movimiento»', () => {
    expect(describirMovimiento('TRANSFER', 'MP-PAYOUT-TRANSFER:1', 'Retiro de Mercado Pago a cuenta propia (payout 186516120301)'))
      .toBe('Transferencia · Retiro de Mercado Pago a cuenta propia (payout 186516120301)');
    expect(describirMovimiento('BANK_TAX', null, 'financial_operation 9593')).toBe('Impuesto bancario');
    expect(describirMovimiento('XYZ', null, null)).toBe('Movimiento');
  });
});
