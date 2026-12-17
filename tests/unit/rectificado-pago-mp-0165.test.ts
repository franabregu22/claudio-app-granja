import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { payPendingExpenseMp, type PayableDueRow } from '../../src/target/paymentPlan';
import { TARGET_RPCS } from '../../src/target/db';
import { errorMessage } from '../../src/target/messages';
import { cuotasPagablesConMp } from '../../src/features/caja/EdicionEnFila';

// 0165 (owner 2026-12-17): «Rectificado» instead of reversed-payment rows; a pending expense / cuota paid by a Mercado Pago outflow
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const due = (x: Partial<PayableDueRow>): PayableDueRow => ({
  row_key: 'k', row_kind: 'CUOTA', obligation_kind: 'GASTO', purchase_root_id: 'root-1', purchase_id: 'p-1', item_id: 7, seq: 1, n_items: 12,
  due_date: '2026-11-16', planned_date: null, item_amount: 107845.97, amount: 107845.97, supplier_id: null, supplier_name: null,
  concept: 'Plan de pago canon de riego', document_number: null, economic_date: null, amount_total: null, instrument_id: null,
  cheque_number: null, bank_account_name: null, link_status: null, ...x,
});

describe('0165 — pago de un gasto pendiente / cuota con una salida de Mercado Pago', () => {
  it('calls pay_pending_expense_mp with the expense root, the movement and the chosen item', async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const client = { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: { replayed: false }, error: null }; } };
    await payPendingExpenseMp(client as never, { purchaseRootId: 'root-1', sourceId: '190841863049', itemId: 7, idempotencyKey: 'K' });
    expect(calls).toEqual([{ fn: 'pay_pending_expense_mp', args: { p_purchase_root_id: 'root-1', p_source_id: '190841863049', p_idempotency_key: 'K', p_item_id: 7, p_reason: null } }]);
    expect(TARGET_RPCS).toContain('pay_pending_expense_mp');
  });
  it('offers only the open items of pending expenses without supplier (a cuota names its number)', () => {
    const rows = [
      due({}),
      due({ row_kind: 'PAGO', item_id: null, seq: null, purchase_root_id: 'root-2', concept: 'Luz', amount: 5000 }),
      due({ supplier_id: 's-1', purchase_root_id: 'root-3' }),                 // a supplier's debt: «Pago a proveedor»
      due({ obligation_kind: 'FACTURA', purchase_root_id: 'root-4' }),
      due({ row_kind: 'DIFERENCIA', item_id: null, purchase_root_id: 'root-5' }),
      due({ row_kind: 'CHEQUE', purchase_root_id: 'root-6' }),
    ];
    const op = cuotasPagablesConMp(rows);
    expect(op.map((o) => o.valor)).toEqual(['GASTO:root-1:7', 'GASTO:root-2:']);
    expect(op[0].texto).toContain('Plan de pago canon de riego · cuota 1/12 · falta');
  });
  it('an over-payment of a cuota says how to raise it first', () => {
    expect(errorMessage({ message: 'OVER_ITEM: the item has 0.00 open, the payment is 1' })).toMatch(/subí primero el importe/);
  });
  it('the list marks «Rectificado» and the migration hides the reversed pairs without touching money', () => {
    expect(src('src/features/caja/TodasLasOperaciones.tsx')).toMatch(/r\.rectificado && <span[^>]*>Rectificado<\/span>/);
    const sql = src('supabase/target-migrations/0165_rectificado_y_pago_mp_de_gasto.sql');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION fin_operation_list(');
    expect(sql).toContain('AND NOT EXISTS (SELECT 1 FROM rectif x WHERE x.op = o.id)');
    expect(sql).toContain("'rectificado', (pg.root IS NOT NULL AND EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.purchase_root_id = pg.root))");
    expect(sql).toMatch(/CREATE FUNCTION pay_pending_expense_mp\([\s\S]*SECURITY DEFINER/);
    expect(sql).toContain("IF v_paid > v_pending THEN");
  });
});
