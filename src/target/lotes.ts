/**
 * 0178 (owner 2026-12-27) — amortización de lotes. A new flock (entered from flock_amortization_start) gets its laying start and the
 * months its cost is spread over (set_flock_amortization); an expense is assigned to it with set_purchase_flock (its cost: the chicks
 * and the recría expenses); the recría feed goes to it automatically (feed types «de recría», by birds). The cost and the monthly
 * part are the views' (flock_lote_cost, pnl_line_item). Transport only.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView } from './db';

/** The first entry date of a flock that is amortized (flocks before it keep the old rule: owner 2026-12-27). */
export const AMORTIZACION_DESDE = '2026-12-01';

export interface LoteAmortizacion { flock_id: string; laying_start: string | null; months: number }
export interface CostoLote { flock_id: string; laying_start: string | null; months: number; gastos: number; alimento: number; total: number; expenses: number }

export const listLotesAmortizados = (c: SupabaseClient) =>
  readTable<LoteAmortizacion>(c, 'flock_amortization', (q) => q, 'flock_id, laying_start, months');
export async function listCostoLotes(c: SupabaseClient): Promise<CostoLote[]> {
  const rows = await readView<CostoLote>(c, 'flock_lote_cost', (q) => q);
  return rows.map((r) => ({ ...r, months: Number(r.months), gastos: Number(r.gastos), alimento: Number(r.alimento), total: Number(r.total), expenses: Number(r.expenses) }));
}
/** purchase id (any version) → the flock it is assigned to. */
export async function listLotesDeGastos(c: SupabaseClient): Promise<Map<string, string>> {
  const rows = await readView<{ purchase_id: string; flock_id: string }>(c, 'fin_purchase_flock', (q) => q, 'purchase_id, flock_id');
  return new Map(rows.map((r) => [r.purchase_id, r.flock_id]));
}
/** months NULL = stop amortizing it (only while it has no expense assigned). */
export const setAmortizacionLote = (c: SupabaseClient, p: { flockId: string; layingStart: string | null; months: number | null }) =>
  callRpc(c, 'set_flock_amortization', { p_flock_id: p.flockId, p_laying_start: p.layingStart, p_months: p.months });
/** flockId NULL = «Sin lote». */
export const setLoteGasto = (c: SupabaseClient, p: { purchaseId: string; flockId: string | null }) =>
  callRpc(c, 'set_purchase_flock', { p_purchase_id: p.purchaseId, p_flock_id: p.flockId });

/** The month (YYYY-MM-01) of a date shifted by whole months. */
function addMonths(month: string, n: number): string {
  const y = Number(month.slice(0, 4)); const m = Number(month.slice(5, 7)) - 1 + n;
  return `${y + Math.floor(m / 12)}-${String((((m % 12) + 12) % 12) + 1).padStart(2, '0')}-01`;
}
/**
 * The amortization of a lote up to a month (presentation of what pnl_line_item books, same rule): from the laying start's month, one
 * equal part a month (the last one takes the rounding); a flock that exits before its N months takes the rest in its exit month.
 */
export function amortizadoHasta(p: { total: number; laying_start: string | null; months: number; exit_date: string | null }, hoy: string):
  { amortizado: number; resta: number; cuota: number; mesesHechos: number; ultimoMes: string | null } {
  if (!p.laying_start || p.months <= 0) return { amortizado: 0, resta: p.total, cuota: 0, mesesHechos: 0, ultimoMes: null };
  const inicio = `${p.laying_start.slice(0, 7)}-01`;
  const salida = p.exit_date ? `${p.exit_date.slice(0, 7)}-01` : null;
  let n = p.months;
  if (salida) { const k = (Number(salida.slice(0, 4)) - Number(inicio.slice(0, 4))) * 12 + Number(salida.slice(5, 7)) - Number(inicio.slice(5, 7)) + 1; n = Math.max(1, Math.min(n, k)); }
  const cuota = Math.round((p.total / p.months) * 100) / 100;
  const actual = `${hoy.slice(0, 7)}-01`;
  let hechos = 0;
  for (let k = 0; k < n; k++) if (addMonths(inicio, k) <= actual) hechos = k + 1;
  const amortizado = hechos === 0 ? 0 : hechos === n ? p.total : Math.round(cuota * hechos * 100) / 100;
  return { amortizado, resta: Math.round((p.total - amortizado) * 100) / 100, cuota, mesesHechos: hechos, ultimoMes: addMonths(inicio, n - 1) };
}
