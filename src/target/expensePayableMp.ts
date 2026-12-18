/**
 * 0167 (owner 2026-12-17) — a pending expense without supplier, or ONE cuota of its plan, paid with Mercado Pago: loaded now, linked to
 * its real outflow later in «Por revisar» (like a supplier payment, 0156).
 *
 * Authority (nothing is derived here):
 *   - register_expense_payable_mp loads the payment: NO money moves and the expense stays open until the movement comes;
 *   - fin_expense_payable_mp_link lists each one PENDIENTE_VINCULACION_MP (with every pending outflow of its date ±1 day and its
 *     difference; `suggested` = up to $1 apart) or VINCULADO; an annulled one is not listed;
 *   - settle_expense_payable_mp pays it with the chosen outflow (its gross; fee / taxes apart). A different amount is the real one: the
 *     cuota (or the expense) takes it and the total moves with it; annul_expense_payable_mp (only while it waits) opens it again.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readView } from './db';
import type { PayableDueRow } from './paymentPlan';

export interface ExpensePaymentMpCandidate { source_id: string; date: string; amount: number; difference: number; suggested: boolean }
export interface ExpensePaymentMpRow {
  payment_id: number; purchase_root_id: string; payable_id: string; item_seq: number | null; item_id: number | null; n_items: number | null;
  concept: string; amount: number; payment_date: string; reason: string | null; created_at: string;
  status: 'PENDIENTE_VINCULACION_MP' | 'VINCULADO'; source_id: string | null; movement_date: string | null; financial_operation_id: number | null;
  paid: number | null; adjustment: number | null; linked_at: string | null; age_days: number; candidates: ExpensePaymentMpCandidate[] | null;
}

const num = (v: unknown) => Number(v ?? 0);
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function listExpensePaymentsMp(client: SupabaseClient): Promise<ExpensePaymentMpRow[]> {
  const rows = await readView<ExpensePaymentMpRow>(client, 'fin_expense_payable_mp_link', (q) => q.order('payment_date', { ascending: true }).limit(500));
  return rows.map((r) => ({ ...r, payment_id: num(r.payment_id), amount: num(r.amount), age_days: num(r.age_days), item_seq: numOrNull(r.item_seq),
    item_id: numOrNull(r.item_id), n_items: numOrNull(r.n_items), paid: numOrNull(r.paid), adjustment: numOrNull(r.adjustment),
    financial_operation_id: numOrNull(r.financial_operation_id),
    candidates: r.candidates ? r.candidates.map((c) => ({ ...c, source_id: String(c.source_id), amount: num(c.amount), difference: num(c.difference), suggested: !!c.suggested })) : null }));
}

/** «Cuota 2/12 · Plan de pago canon de riego» or the expense's concept. */
export const etiquetaPagoMp = (p: Pick<ExpensePaymentMpRow, 'item_seq' | 'n_items' | 'concept'>) =>
  (p.item_seq !== null ? `Cuota ${p.item_seq}${p.n_items ? `/${p.n_items}` : ''} · ${p.concept}` : p.concept);

/** Owner 2026-12-17: an outflow is offered for a payment only up to 10 % apart (interests); farther it is another payment. The fix of a
 * bigger difference is the cuota's pencil first (then it is offered, green when it matches). */
export const TOPE_DIFERENCIA = 0.10;
export const candidatoCercano = (p: Pick<ExpensePaymentMpRow, 'amount'>, c: ExpensePaymentMpCandidate) =>
  c.suggested || Math.abs(c.difference) <= p.amount * TOPE_DIFERENCIA + 0.005;
/** The waiting payments this outflow is offered for: the suggested ones (up to $1 apart) first, then the others of its date ±1 day up to 10 % apart. */
export function pagosDeGastoParaSalida(rows: readonly ExpensePaymentMpRow[], sourceId: string): { pago: ExpensePaymentMpRow; candidato: ExpensePaymentMpCandidate }[] {
  const out: { pago: ExpensePaymentMpRow; candidato: ExpensePaymentMpCandidate }[] = [];
  for (const p of rows) {
    if (p.status !== 'PENDIENTE_VINCULACION_MP') continue;
    const c = (p.candidates ?? []).find((x) => x.source_id === sourceId);
    if (c && candidatoCercano(p, c)) out.push({ pago: p, candidato: c });
  }
  return out.sort((a, b) => Number(b.candidato.suggested) - Number(a.candidato.suggested) || Math.abs(a.candidato.difference) - Math.abs(b.candidato.difference));
}

/** What waits for Mercado Pago on each row of Cuentas a pagar / Todas las operaciones: `root:seq` (a cuota) or `root:` (the expense). */
export function esperandoMpPorFila(rows: readonly ExpensePaymentMpRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of rows) {
    if (p.status !== 'PENDIENTE_VINCULACION_MP') continue;
    const k = `${p.purchase_root_id}:${p.item_seq ?? ''}`;
    m.set(k, Math.round(((m.get(k) ?? 0) + p.amount) * 100) / 100);
  }
  return m;
}
export const claveEsperandoMp = (purchaseRootId: string | null, seq: number | null) => `${purchaseRootId ?? ''}:${seq ?? ''}`;

export function registerExpensePaymentMp(client: SupabaseClient, p: { purchaseRootId: string; itemId: number | null; amount: number; date: string; idempotencyKey: string; reason?: string | null }) {
  return callRpc<{ replayed: boolean; payment_id: number; status: 'PENDIENTE_VINCULACION_MP' }>(client, 'register_expense_payable_mp', {
    p_purchase_root_id: p.purchaseRootId, p_item_id: p.itemId, p_amount: p.amount, p_payment_date: p.date, p_idempotency_key: p.idempotencyKey,
    p_reason: p.reason?.trim() || null,
  });
}

export function settleExpensePaymentMp(client: SupabaseClient, p: { paymentId: number; sourceId: string; idempotencyKey: string; reason?: string | null }) {
  return callRpc<{ replayed: boolean; payment_id: number; source_id: string; paid: number; adjustment: number; pending: number; status: 'VINCULADO' }>(
    client, 'settle_expense_payable_mp', { p_payment_id: p.paymentId, p_source_id: p.sourceId, p_idempotency_key: p.idempotencyKey, p_reason: p.reason?.trim() || null });
}

export function annulExpensePaymentMp(client: SupabaseClient, p: { paymentId: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; payment_id: number; annulment_id: number }>(client, 'annul_expense_payable_mp', {
    p_payment_id: p.paymentId, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}

/** What waits for Mercado Pago on one row of the payables (a pending expense without supplier: the cuota, or the expense without plan). */
export function esperaMpDeFila(m: ReadonlyMap<string, number>, r: { obligation_kind: string | null; supplier_id: string | null; purchase_root_id: string | null; row_kind: string; seq: number | null }): number {
  if (r.obligation_kind !== 'GASTO' || r.supplier_id || !r.purchase_root_id) return 0;
  if (r.row_kind === 'CUOTA') return m.get(claveEsperandoMp(r.purchase_root_id, r.seq)) ?? 0;
  if (r.row_kind === 'DIFERENCIA') return 0;
  return m.get(claveEsperandoMp(r.purchase_root_id, null)) ?? 0;
}

/** What waits for Mercado Pago on a pending row of Todas las operaciones: its cuota (by the current item id) or its expense without plan. */
export function esperaMpDeOperacion(rows: readonly ExpensePaymentMpRow[] | undefined, purchaseRootId: string | null, itemId: number | null): number {
  if (!rows || !purchaseRootId) return 0;
  const s = rows.filter((p) => p.status === 'PENDIENTE_VINCULACION_MP' && p.purchase_root_id === purchaseRootId
    && (itemId !== null ? p.item_id === itemId : p.item_seq === null)).reduce((x, p) => x + p.amount, 0);
  return Math.round(s * 100) / 100;
}

/**
 * Owner 2026-12-18 — «Pago de una cuota» straight from an outflow in «Por revisar» (besides «Registrar pago» → Mercado Pago, 0167): the
 * open cuotas / pending expenses without supplier, each with what is still open (minus what already waits for Mercado Pago). Paying it
 * loads the payment (register_expense_payable_mp) for what the outflow covers — at most what is open — and links it at once
 * (settle_expense_payable_mp): above what is open the cuota takes the real amount (interests, the 10 % cap of 0167); below it is a
 * partial payment and the rest stays to pay.
 */
export interface CuotaParaSalida {
  fila: PayableDueRow; abierto: number; registrar: number; diferencia: number;
  /** false: the outflow is more than 10 % above what is open — another payment, or fix the cuota first (its pencil) */
  admitida: boolean;
}
const r2 = (x: number) => Math.round(x * 100) / 100;
export function cuotasParaPagarConSalida(filas: readonly PayableDueRow[], esperando: readonly ExpensePaymentMpRow[], monto: number): CuotaParaSalida[] {
  const espera = esperandoMpPorFila(esperando);
  const out: CuotaParaSalida[] = [];
  for (const fila of filas) {
    if (fila.obligation_kind !== 'GASTO' || fila.supplier_id || !fila.purchase_root_id || (fila.row_kind !== 'CUOTA' && fila.row_kind !== 'PAGO')) continue;
    const abierto = r2(fila.amount - esperaMpDeFila(espera, fila));
    if (abierto <= 0.005) continue;
    const registrar = r2(Math.min(abierto, monto));
    const diferencia = r2(monto - abierto);
    out.push({ fila, abierto, registrar, diferencia, admitida: diferencia <= abierto * TOPE_DIFERENCIA + 0.005 });
  }
  return out.sort((a, b) => Number(b.admitida) - Number(a.admitida) || Math.abs(a.diferencia) - Math.abs(b.diferencia));
}
