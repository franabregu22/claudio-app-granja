/**
 * 0156 (owner 2026-12-09) — a supplier paid with Mercado Pago, loaded now and linked to its real outflow later.
 *
 * Authority (nothing is derived here):
 *   - register_supplier_payment_mp lowers the supplier's debt NOW (supplier_ledger PAYMENT, source 'supplier_payment_mp'); no money moves;
 *   - fin_supplier_payment_mp_link lists each one PENDIENTE_VINCULACION_MP (with the pending outflows of the same amount up to $1 and the
 *     same day ±1 — listed only, the user picks) or VINCULADO; an annulled one is not listed;
 *   - settle_supplier_payment_mp writes ONLY the money side against the chosen outflow, on the movement's date (the rounding up to $1 is a
 *     payment of its own); annul_supplier_payment_mp (only while it waits) raises the debt back.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readView } from './db';
import type { MpOutflowCandidate } from './purchaseMpLink';

export interface SupplierPaymentMpRow {
  payment_id: number; supplier_id: string; supplier_name: string; amount: number; payment_date: string; reason: string | null; created_at: string;
  supplier_ledger_id: number; status: 'PENDIENTE_VINCULACION_MP' | 'VINCULADO'; source_id: string | null; movement_date: string | null;
  linked_at: string | null; age_days: number; candidates: MpOutflowCandidate[] | null;
}

const num = (v: unknown) => Number(v ?? 0);

export async function listSupplierPaymentsMp(client: SupabaseClient): Promise<SupplierPaymentMpRow[]> {
  const rows = await readView<SupplierPaymentMpRow>(client, 'fin_supplier_payment_mp_link', (q) => q.order('payment_date', { ascending: true }).limit(500));
  return rows.map((r) => ({ ...r, payment_id: num(r.payment_id), amount: num(r.amount), age_days: num(r.age_days), supplier_ledger_id: num(r.supplier_ledger_id),
    candidates: r.candidates ? r.candidates.map((c) => ({ ...c, source_id: String(c.source_id), amount: num(c.amount) })) : null }));
}

/** The waiting supplier payments this Mercado Pago outflow is a candidate of (same amount up to $1, same day ±1: the view decides). */
export const pagosQueCoinciden = (rows: readonly SupplierPaymentMpRow[], sourceId: string) =>
  rows.filter((r) => r.status === 'PENDIENTE_VINCULACION_MP' && (r.candidates ?? []).some((c) => c.source_id === sourceId));

/** The payment ids still waiting for their movement (to mark their ledger entry). */
export const pagosEsperando = (rows: readonly SupplierPaymentMpRow[]) =>
  new Set(rows.filter((r) => r.status === 'PENDIENTE_VINCULACION_MP').map((r) => String(r.payment_id)));

export function registerSupplierPaymentMp(client: SupabaseClient, p: { supplierId: string; amount: number; date: string; idempotencyKey: string; reason?: string | null }) {
  return callRpc<{ replayed: boolean; payment_id: number; supplier_ledger_id: number; status: 'PENDIENTE_VINCULACION_MP' }>(client, 'register_supplier_payment_mp', {
    p_supplier_id: p.supplierId, p_amount: p.amount, p_payment_date: p.date, p_idempotency_key: p.idempotencyKey, p_reason: p.reason?.trim() || null,
  });
}

export function settleSupplierPaymentMp(client: SupabaseClient, p: { paymentId: number; sourceId: string; idempotencyKey: string; reason?: string | null }) {
  return callRpc<{ replayed: boolean; payment_id: number; source_id: string; rounding: number; status: 'VINCULADO' }>(client, 'settle_supplier_payment_mp', {
    p_payment_id: p.paymentId, p_source_id: p.sourceId, p_idempotency_key: p.idempotencyKey, p_reason: p.reason?.trim() || null,
  });
}

export function annulSupplierPaymentMp(client: SupabaseClient, p: { paymentId: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; payment_id: number; annulment_id: number }>(client, 'annul_supplier_payment_mp', {
    p_payment_id: p.paymentId, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
