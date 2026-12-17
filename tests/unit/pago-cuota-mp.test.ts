import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { salidaPagable } from '../../src/target/pendingClassification';
import { payPendingExpenseMp } from '../../src/target/paymentPlan';

const src = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');

describe('owner 2026-12-17: «Registrar pago» con Mercado Pago vincula la salida', () => {
  it('una salida sirve solo hasta lo pendiente (su importe bruto)', () => {
    expect(salidaPagable({ economic_amount: 127500 }, 127500)).toBe(true);
    expect(salidaPagable({ economic_amount: 127500.004 }, 127500)).toBe(true);
    expect(salidaPagable({ economic_amount: 140000 }, 127500)).toBe(false);
    expect(salidaPagable({ economic_amount: 0 }, 127500)).toBe(false);
  });

  it('paga la cuota con la salida elegida (pay_pending_expense_mp con la cuota)', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { replayed: false, financial_operation_id: 1, paid: 100, pending: 0 }, error: null });
    await payPendingExpenseMp({ rpc } as never, { purchaseRootId: 'root-1', sourceId: '123456789', itemId: 118, idempotencyKey: 'k-1' });
    expect(rpc).toHaveBeenCalledWith('pay_pending_expense_mp', expect.objectContaining({ p_purchase_root_id: 'root-1', p_source_id: '123456789', p_item_id: 118, p_idempotency_key: 'k-1' }));
  });

  it('las dos pantallas de pago ofrecen Mercado Pago y eligen la salida (nunca un pago suelto por MP)', () => {
    const ops = src('src/features/caja/TodasLasOperaciones.tsx');
    expect(ops).toMatch(/account_type === 'EXTERNAL_SERVICE'/);
    expect(ops).toMatch(/<SalidaMpCampo maximo=\{maximo\}/);
    expect(ops).toMatch(/payMp\.mutate\(\{ purchaseRootId: r\.purchase_root_id!, sourceId: salidaMp, itemId/);
    expect(ops).not.toMatch(/no lo cargues acá/);
    const cxp = src('src/features/caja/PendientesPagar.tsx');
    expect(cxp).toMatch(/<option value="MERCADOPAGO">Mercado Pago \(vincular la salida\)<\/option>/);
    expect(cxp).toMatch(/payMp\.mutateAsync\(\{ purchaseRootId: r\.purchase_root_id!, sourceId: salidaMp, itemId: r\.item_id/);
  });
});
