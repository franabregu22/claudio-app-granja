import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { setPlanItemAmount, type PayableDueRow } from '../../src/target/paymentPlan';
import { TARGET_RPCS } from '../../src/target/db';
import { errorMessage } from '../../src/target/messages';
import type { GastoItem } from '../../src/target/expenseHub';
import { cuotaEditable } from '../../src/features/caja/PendientesPagar';
import { pagableDesdeFila } from '../../src/features/caja/TodasLasOperaciones';
import type { OperationRow } from '../../src/target/operations';

// 0166 (owner 2026-12-17): edit ONE cuota (the expense's total follows); a gasto en cuotas is one row per cuota in Todas las operaciones
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const due = (x: Partial<PayableDueRow>): PayableDueRow => ({
  row_key: 'ITEM:7', row_kind: 'CUOTA', obligation_kind: 'GASTO', purchase_root_id: 'root-1', purchase_id: 'p-1', item_id: 7, seq: 2, n_items: 12,
  due_date: '2026-12-21', planned_date: null, item_amount: 128212.89, amount: 128212.89, supplier_id: null, supplier_name: null,
  concept: 'Plan de pago canon de riego', document_number: null, economic_date: null, amount_total: null, instrument_id: null,
  cheque_number: null, bank_account_name: null, link_status: null, ...x,
});
const gasto = (fiscal: string | null) => ({ kind: 'A_PAGAR', gasto: { fiscal_document_id: fiscal } }) as unknown as GastoItem;

describe('0166 — editar una cuota (el total acompaña)', () => {
  it('calls set_plan_item_amount with the cuota, its new amount and the key', async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const client = { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: { replayed: false }, error: null }; } };
    await setPlanItemAmount(client as never, { itemId: 7, amount: 140000, idempotencyKey: 'K' });
    expect(calls).toEqual([{ fn: 'set_plan_item_amount', args: { p_item_id: 7, p_amount: 140000, p_idempotency_key: 'K', p_reason: null } }]);
    expect(TARGET_RPCS).toContain('set_plan_item_amount');
  });
  it('only the cuotas of a pending expense without supplier and without invoice, whose plan carries what is open', () => {
    const r = due({});
    expect(cuotaEditable(r, gasto(null), [r], r)).toBe(true);
    expect(cuotaEditable(r, gasto('fd-1'), [r], r)).toBe(false);                                            // with an invoice: no
    expect(cuotaEditable(due({ supplier_id: 's-1' }), gasto(null), [r], r)).toBe(false);                     // a supplier's debt
    expect(cuotaEditable(r, gasto(null), [r, due({ row_kind: 'DIFERENCIA', item_id: null })], r)).toBe(false);   // Ajustar plan first
    expect(cuotaEditable(r, null, [r], r)).toBe(false);
  });
  it('the errors say what to do', () => {
    expect(errorMessage({ message: 'PLAN_ITEM_AMOUNT_NOT_ALLOWED: x' })).toMatch(/Cambiar forma de pago/);
    expect(errorMessage({ message: 'PLAN_HAS_DIFFERENCE: x' })).toMatch(/Ajustar plan/);
    expect(errorMessage({ message: 'OVER_ITEM: x' })).toMatch(/lápiz al lado de la cuota/);
  });
  it('a cuota row of Todas las operaciones pays what is open in THAT cuota, with pay_plan_item', () => {
    const row = { row_kind: 'GASTO', estado: 'PENDIENTE', pendiente: { total: 1518187.76, pagado: 0, pendiente: 128212.89, vence: '2026-12-21', estimada: null, item_id: 7 } } as unknown as OperationRow;
    expect(pagableDesdeFila(row)).toBe(128212.89);
    expect(src('src/features/caja/TodasLasOperaciones.tsx')).toMatch(/if \(itemId !== null\) \{\s*planItem\.mutate\(\{ itemId,/);
  });
  it('the migration: one row per cuota on its due date, the lock skipped only inside set_plan_item_amount, numbers kept', () => {
    const sql = src('supabase/target-migrations/0166_editar_cuota_y_filas_por_cuota.sql');
    expect(sql).toContain("SELECT 'GASTO:' || e.payable_id || ':' || coalesce(q.item_id::TEXT, 'DIF'), 'GASTO', coalesce(q.due_date, e.economic_date)");
    expect(sql).toContain('WHERE NOT EXISTS (SELECT 1 FROM pend_cuota q WHERE q.purchase_root_id = e.purchase_root_id)');
    expect(sql).toContain("AND current_setting('app.plan_item_amount', true) IS DISTINCT FROM v_root::TEXT THEN");
    expect(sql).toContain('max(i.seq) OVER (PARTITION BY i.purchase_root_id) AS n_items');
    expect(sql).toMatch(/CREATE FUNCTION set_plan_item_amount\([\s\S]*SECURITY DEFINER/);
    expect(sql).toContain("RAISE EXCEPTION 'PLAN_ITEM_AMOUNT_NOT_ALLOWED");
  });
});

describe('0166 historial de una fila de cuota', () => {
  it('una cuota (GASTO:<gasto>:<cuota>) muestra el historial de su gasto; las demás claves no cambian', async () => {
    const { claveHistorial } = await import('../../src/target/operations');
    expect(claveHistorial('GASTO:8a1b-uuid:118')).toBe('GASTO:8a1b-uuid');
    expect(claveHistorial('GASTO:8a1b-uuid:DIF')).toBe('GASTO:8a1b-uuid');
    expect(claveHistorial('GASTO:8a1b-uuid')).toBe('GASTO:8a1b-uuid');
    expect(claveHistorial('OP:10063')).toBe('OP:10063');
    expect(claveHistorial('FACTURA:abc')).toBe('FACTURA:abc');
  });
});
