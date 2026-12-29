import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable } from './db';

/**
 * 0140 (owner 2026-11-25): the opening balance of a cash account by a physical count (Caja chica counted on 30/11/2026 at the end of
 * the day). The ERP balance at the count date vs the counted cash; the difference is posted once as «Saldo inicial (conteo de caja)»,
 * outside the P&L. One per cash account.
 */
export interface CashOpening {
  financial_account_id: string; count_date: string; counted_amount: number; erp_balance: number; difference: number;
  financial_operation_id: number | null; reason: string | null; created_at: string;
  /** 0179: what was counted at first, when it was corrected later (counted_amount is then the corrected one); null = never corrected */
  original_amount: number | null; correction_reason: string | null;
}
const n = (v: unknown) => Number(v ?? 0);

export async function listCashOpenings(c: SupabaseClient): Promise<CashOpening[]> {
  const [rows, correcciones] = await Promise.all([
    readTable<CashOpening>(c, 'cash_opening_count', (q) => q.order('count_date')),
    readTable<{ financial_account_id: string; new_amount: number; reason: string }>(c, 'cash_opening_correction', (q) => q.order('id'), 'financial_account_id, new_amount, reason'),
  ]);
  return rows.map((r) => {
    const ultima = correcciones.filter((k) => k.financial_account_id === r.financial_account_id).pop();
    return { ...r, counted_amount: ultima ? n(ultima.new_amount) : n(r.counted_amount), erp_balance: n(r.erp_balance), difference: n(r.difference),
      original_amount: ultima ? n(r.counted_amount) : null, correction_reason: ultima?.reason ?? null };
  });
}
/** The ERP balance of an account at the end of a day (the caller's RLS). */
export async function balanceOn(c: SupabaseClient, accountId: string, date: string): Promise<number> {
  return n(await callRpc<number>(c, 'fin_account_balance_on', { p_account_id: accountId, p_date: date }));
}
export function registerCashOpening(c: SupabaseClient, p: { accountId: string; date: string; counted: number; reason: string }) {
  return callRpc<{ replayed: boolean; erp_balance: number; counted: number; difference: number }>(c, 'register_cash_opening', {
    p_account_id: p.accountId, p_count_date: p.date, p_counted: p.counted, p_reason: p.reason.trim() || null,
  });
}
/** The Mercado Pago classification cutover (0140): pending outflows before it are closed without detail. */
export const MP_CORTE = '2026-12-01';

/** 0168: the opening by count again what was counted, after a change dated on or before the count date moved that day's balance. */
export function readjustCashOpening(c: SupabaseClient, p: { accountId: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; difference: number; erp_balance: number; counted: number }>(c, 'readjust_cash_opening', {
    p_account_id: p.accountId, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
/** 0168: what moved the balance at the count date since the count (0 = still what was counted). */
export const desvioApertura = (apertura: Pick<CashOpening, 'counted_amount'>, saldoAlConteo: number) =>
  Math.round((saldoAlConteo - apertura.counted_amount) * 100) / 100;

/** 0179: the amount of an opening by count was wrong: one adjustment on the count date for the difference, outside the P&L. */
export function correctCashOpening(c: SupabaseClient, p: { accountId: string; amount: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; previous: number; amount: number; difference: number }>(c, 'correct_cash_opening', {
    p_account_id: p.accountId, p_new_amount: p.amount, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}

/** 0179: one count of a cash account — what was in it against the ERP balance at that moment; financial_operation_id = the difference was booked. */
export interface CashCount {
  id: number; financial_account_id: string; count_date: string; counted_amount: number; erp_balance: number; difference: number;
  financial_operation_id: number | null; note: string | null; created_at: string;
}
/** The counts of every cash account, latest first. */
export async function listCashCounts(c: SupabaseClient): Promise<CashCount[]> {
  const rows = await readTable<CashCount>(c, 'cash_count', (q) => q.order('id', { ascending: false }).limit(200));
  return rows.map((r) => ({ ...r, counted_amount: n(r.counted_amount), erp_balance: n(r.erp_balance), difference: n(r.difference) }));
}
/** Records a count of today; expectedBalance is the balance shown (BALANCE_CHANGED if it moved); book = the difference becomes «Diferencia de caja». */
export function registerCashCount(c: SupabaseClient, p: { accountId: string; counted: number; expectedBalance: number; book: boolean; note: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; erp_balance: number; counted: number; difference: number }>(c, 'register_cash_count', {
    p_account_id: p.accountId, p_counted: p.counted, p_expected_balance: p.expectedBalance, p_book_difference: p.book, p_note: p.note.trim() || null,
    p_idempotency_key: p.idempotencyKey,
  });
}
/** Owner 2026-12-29: the card warns when a cash account was not counted for more than these days. */
export const DIAS_SIN_CONTAR = 7;
/** Whole days between two YYYY-MM-DD dates. */
export const diasEntre = (desde: string, hasta: string) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000);
