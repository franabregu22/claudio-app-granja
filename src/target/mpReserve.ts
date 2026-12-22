import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable } from './db';
import type { MpActivityRow, MpCandidate } from './mpActivity';

/**
 * 0174 — the Mercado Pago reserve (owner 2026-12-22): money moved inside Mercado Pago to a reserve that yields interest.
 *   · «Pasé plata a la reserva» — an outbound payment of Mercado Pago (Por revisar) is a transfer Mercado Pago → reserve: not an expense.
 *   · «Volvió de la reserva» — an inflow of Mercado Pago is a transfer reserve → Mercado Pago; what comes back above the reserve's ERP
 *     balance is its yield (automatic).
 *   · «Actualizar saldo de la reserva» — the balance Mercado Pago shows on a date: the difference is the yield up to that date.
 * The yield is an «Otros ingresos financieros» line of the P&L («Rendimientos de la reserva»), apart from the common MP yield.
 * Only identifiers are sent: amounts, dates and accounts of the movements are resolved by the server.
 */
export const MP_RESERVE_ACCOUNT_NAME = 'Mercado Pago – Reserva';
export const isMpReserveAccount = (a: { nombre: string; account_type: string }) => a.nombre === MP_RESERVE_ACCOUNT_NAME && a.account_type === 'EXTERNAL_SERVICE';

export interface MpReserveYieldRow {
  id: number; effective_date: string; amount: number; origin: 'UPDATE' | 'WITHDRAWAL'; reported_balance: number | null; payment_id: string | null; created_at: string;
}
export interface MpReserveDepositRow { id: number; source_id: string; amount: number; effective_date: string }
export interface MpReserveYield extends MpReserveYieldRow { annulled: boolean }

export async function depositToMpReserve(client: SupabaseClient, sourceId: string): Promise<{ replayed: boolean; amount: number }> {
  return callRpc(client, 'mp_reserve_deposit_to_reserve', { p_source_id: sourceId });
}
export async function returnFromMpReserve(client: SupabaseClient, paymentId: string): Promise<{ replayed: boolean; amount: number; rendimiento?: number }> {
  return callRpc(client, 'mp_reserve_return', { p_payment_id: paymentId });
}
export async function updateMpReserveBalance(client: SupabaseClient, p: { date: string; balance: number; idempotencyKey: string }): Promise<{ replayed: boolean; amount: number }> {
  return callRpc(client, 'mp_reserve_update_balance', { p_date: p.date, p_balance: p.balance, p_idempotency_key: p.idempotencyKey });
}
export async function annulMpReserveYield(client: SupabaseClient, p: { yieldId: number; reason: string; idempotencyKey: string }): Promise<{ replayed: boolean }> {
  return callRpc(client, 'mp_reserve_yield_annul', { p_yield_id: p.yieldId, p_reason: p.reason, p_idempotency_key: p.idempotencyKey });
}

/** The reserve's yields, newest first, each with whether it was annulled. */
export async function listMpReserveYields(client: SupabaseClient): Promise<MpReserveYield[]> {
  const [rows, anuladas] = await Promise.all([
    readTable<MpReserveYieldRow>(client, 'mp_reserve_yield', (q) => q.order('effective_date', { ascending: false }).order('id', { ascending: false }),
      'id, effective_date, amount, origin, reported_balance, payment_id, created_at'),
    readTable<{ yield_id: number }>(client, 'mp_reserve_yield_annulment', (q) => q, 'yield_id'),
  ]);
  const fuera = new Set(anuladas.map((a) => a.yield_id));
  return rows.map((r) => ({ ...r, amount: Number(r.amount), reported_balance: r.reported_balance === null ? null : Number(r.reported_balance), annulled: fuera.has(r.id) }));
}
export async function listMpReserveDeposits(client: SupabaseClient): Promise<MpReserveDepositRow[]> {
  const rows = await readTable<MpReserveDepositRow>(client, 'mp_reserve_deposit', (q) => q.order('effective_date', { ascending: false }), 'id, source_id, amount, effective_date');
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

const INFLOW_COVERAGE = new Set(['COVERED', 'BACKFILL_PROCESSED', 'CLASSIFY_INFLOW']);
/**
 * Mercado Pago inflows that can be money back from the reserve: a payment that came in (net > 0), not already a transfer from an own
 * account (OWN_TRANSFER) nor an aporte. The server checks it again (no client allocation, a single settlement of the full amount).
 */
export function mpReserveReturnCandidates(rows: readonly MpActivityRow[], aportes: ReadonlySet<string>): MpCandidate[] {
  return rows.filter((r) => r.source_id && r.description === 'payment' && (r.net_amount ?? 0) > 0 && INFLOW_COVERAGE.has(r.coverage_status) && !aportes.has(r.source_id))
    .map((r) => ({ sourceId: r.source_id as string, date: r.business_date, amount: r.net_amount ?? 0,
      label: `${r.business_date} · Ingreso · $ ${(r.net_amount ?? 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${r.source_id}` }));
}

/** The yield the reserve earned (not annulled) — total and by origin. */
export function mpReserveYieldTotal(rows: readonly MpReserveYield[]): number {
  return Math.round(rows.filter((r) => !r.annulled).reduce((s, r) => s + r.amount, 0) * 100) / 100;
}

/** What «Actualizar saldo» will record: the difference between the balance Mercado Pago shows and the ERP's (null when it cannot). */
export function mpReserveUpdatePreview(saldoErp: number, saldoMp: number): { tipo: 'RENDIMIENTO' | 'IGUAL' | 'MENOR'; diferencia: number } {
  const d = Math.round((saldoMp - saldoErp) * 100) / 100;
  return { tipo: d > 0 ? 'RENDIMIENTO' : d === 0 ? 'IGUAL' : 'MENOR', diferencia: d };
}
