import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readView } from './db';

/**
 * 0168 (owner 2026-12-17): «Lo que salió de caja». An expense paid in cash keeps the amount of its invoice / of what was loaded; the cash
 * that really left is recorded against its payment: the difference is an adjustment in the same cash (same date) and, in the P&L, part
 * of that expense («el gasto real es lo que salió»). Up to 10 % apart; one in force per payment (annulled with a reason, then set again).
 */
export interface CashPaymentReal {
  id: number; payment_operation_id: number; purchase_root_id: string; financial_account_id: string;
  loaded: number; paid: number; difference: number; financial_operation_id: number; reason: string | null; created_at: string;
  annulment_id: number | null; annulment_reason: string | null; annulled_at: string | null;
}
const n = (v: unknown) => Number(v ?? 0);
/** Up to this share of what was paid; farther is another payment. */
export const TOPE_SALIO_DE_CAJA = 0.10;

export async function listCashPaymentReal(c: SupabaseClient): Promise<CashPaymentReal[]> {
  const rows = await readView<CashPaymentReal>(c, 'fin_cash_payment_real', (q) => q.order('id'));
  return rows.map((r) => ({ ...r, loaded: n(r.loaded), paid: n(r.paid), difference: n(r.difference) }));
}
/** The one in force for each payment operation. */
export const vigentesPorPago = (rows: readonly CashPaymentReal[]) =>
  new Map(rows.filter((r) => r.annulment_id === null).map((r) => [r.payment_operation_id, r]));
/** What left the cash vs what was paid: null when it is the same, the reason it cannot be when it is not valid. */
export function validarSalioDeCaja(pagado: number, salio: number): string | null {
  if (!(salio > 0)) return 'Ingresá cuánto salió de caja.';
  if (Math.abs(salio * 100 - Math.round(salio * 100)) > 1e-6) return 'Hasta dos decimales.';
  if (Math.abs(salio - pagado) > Math.round(pagado * TOPE_SALIO_DE_CAJA * 100) / 100 + 0.005) return 'Difiere más de 10 % de lo pagado: es otro pago, no una diferencia.';
  return null;
}
export const difiere = (pagado: number, salio: number) => Math.abs(Math.round((salio - pagado) * 100)) >= 1;

export function setCashPaymentReal(c: SupabaseClient, p: { operationId: number; paid: number; idempotencyKey: string; reason?: string | null }) {
  return callRpc<{ replayed: boolean; id: number; paid: number; loaded: number; difference: number; financial_operation_id: number }>(c, 'cash_payment_real_set', {
    p_operation_id: p.operationId, p_paid: p.paid, p_idempotency_key: p.idempotencyKey, p_reason: p.reason?.trim() || null,
  });
}
export function annulCashPaymentReal(c: SupabaseClient, p: { id: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; id: number; annulment_id: number }>(c, 'cash_payment_real_annul', {
    p_id: p.id, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
