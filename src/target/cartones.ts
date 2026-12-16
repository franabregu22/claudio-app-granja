/**
 * 0164 Cartones (owner 2026-12-15/16): each carton type is an expense subcategory marked as carton (like the feed ingredients); a
 * carton invoice is an ordinary expense with its quantity — or one line per type (quantity + importe) — and the carton freight is
 * allocated to the carton purchases like the feed freight. Every cost here is the backend's (carton_purchase, carton_purchase_line_cost,
 * carton_month): Factura A without IVA, the freight included in the final cost per carton.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView } from './db';

const num = (v: unknown) => Number(v ?? 0);
const opt = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** carton_month: per month and carton type, maples classified vs cartons dispatched and bought; from December 2026 the cost. */
export interface CartonMonthRow {
  period: string; expense_category_id: string | null; tipo: string; maples_clasificados: number; cartones_despachados: number;
  diferencia: number | null; cartones_comprados: number; costo_por_carton: number | null; costo: number | null; compras_sin_renglones: number;
}
export async function listCartonMonths(client: SupabaseClient, fromPeriod: string, toPeriod: string): Promise<CartonMonthRow[]> {
  const rows = await readView<CartonMonthRow>(client, 'carton_month', (q) => q.gte('period', fromPeriod).lte('period', toPeriod).order('period').order('tipo'));
  return rows.map((r) => ({ ...r, maples_clasificados: num(r.maples_clasificados), cartones_despachados: num(r.cartones_despachados), diferencia: opt(r.diferencia),
    cartones_comprados: num(r.cartones_comprados), costo_por_carton: opt(r.costo_por_carton), costo: opt(r.costo), compras_sin_renglones: num(r.compras_sin_renglones) }));
}

/** One line of a carton purchase: a carton subcategory, how many and its importe (without IVA with Factura A), as on the invoice. */
export interface CartonLine { expense_category_id: string; tipo?: string; cantidad: number; importe: number }
/** carton_purchase: every current carton purchase, its cost, its allocated freight and its lines (empty = still missing). */
export interface CartonPurchaseRow {
  purchase_root_id: string; purchase_id: string; economic_date: string; categoria: string; proveedor: string | null;
  amount_total: number; costo: number; flete: number; flete_costo: number; costo_total: number;
  lineas: CartonLine[]; importe_lineas: number; cartones: number;
}
export async function listCartonPurchases(client: SupabaseClient): Promise<CartonPurchaseRow[]> {
  const rows = await readView<CartonPurchaseRow>(client, 'carton_purchase', (q) => q.order('economic_date', { ascending: false }));
  return rows.map((r) => ({ ...r, amount_total: num(r.amount_total), costo: num(r.costo), flete: num(r.flete), flete_costo: num(r.flete_costo),
    costo_total: num(r.costo_total), importe_lineas: num(r.importe_lineas), cartones: num(r.cartones),
    lineas: (r.lineas ?? []).map((l) => ({ ...l, cantidad: num(l.cantidad), importe: num(l.importe) })) }));
}

/** carton_purchase_line_cost: each line with its price per carton (without freight) and its final cost per carton (with freight). */
export interface CartonLineCostRow {
  purchase_root_id: string; purchase_id: string; economic_date: string; proveedor: string | null; expense_category_id: string; tipo: string;
  cantidad: number; importe: number; flete: number; costo: number; precio_por_carton: number; costo_por_carton: number;
}
export async function listCartonLineCosts(client: SupabaseClient): Promise<CartonLineCostRow[]> {
  const rows = await readView<CartonLineCostRow>(client, 'carton_purchase_line_cost', (q) => q.order('economic_date', { ascending: false }).order('tipo'));
  return rows.map((r) => ({ ...r, cantidad: num(r.cantidad), importe: num(r.importe), flete: num(r.flete), costo: num(r.costo),
    precio_por_carton: num(r.precio_por_carton), costo_por_carton: num(r.costo_por_carton) }));
}

/** (ADMIN) replaces the lines of a carton purchase (one per type; whole quantities; audited). */
export function setCartonPurchaseLines(client: SupabaseClient, p: { purchaseId: string; lines: CartonLine[] }) {
  return callRpc<{ purchase_root_id: string; lines: number; changed: boolean }>(client, 'set_carton_purchase_lines', {
    p_purchase_id: p.purchaseId, p_lines: p.lines.map((l) => ({ expense_category_id: l.expense_category_id, cantidad: l.cantidad, importe: l.importe })),
  });
}

/** carton_freight: every carton-freight expense, what was allocated and what is left. */
export interface CartonFreightRow {
  freight_purchase_root_id: string; purchase_id: string; economic_date: string; supplier_name: string | null; supplier_invoice_number: string | null;
  amount_total: number; allocated: number; remaining: number;
}
export async function listCartonFreights(client: SupabaseClient): Promise<CartonFreightRow[]> {
  const rows = await readView<CartonFreightRow>(client, 'carton_freight', (q) => q.order('economic_date', { ascending: false }));
  return rows.map((r) => ({ ...r, amount_total: num(r.amount_total), allocated: num(r.allocated), remaining: num(r.remaining) }));
}
export interface CartonFreightAllocation { freight_purchase_root_id: string; purchase_root_id: string; amount: number; allocated_at: string }
export async function listCartonFreightAllocations(client: SupabaseClient): Promise<CartonFreightAllocation[]> {
  const rows = await readTable<CartonFreightAllocation>(client, 'carton_freight_allocation', (q) => q.order('allocated_at'),
    'freight_purchase_root_id, purchase_root_id, amount, allocated_at');
  return rows.map((r) => ({ ...r, amount: num(r.amount) }));
}
/** (ADMIN) allocates a carton freight to carton purchases with their lines; the sum ≤ what is left of the freight (audited). */
export const allocateCartonFreight = (client: SupabaseClient, p: { freightPurchaseId: string; allocations: { purchaseId: string; amount: number }[] }) =>
  callRpc<{ allocated: number; remaining: number }>(client, 'allocate_carton_freight', {
    p_freight_purchase_id: p.freightPurchaseId, p_allocations: p.allocations.map((a) => ({ purchase_id: a.purchaseId, amount: a.amount })),
  });
/** (ADMIN) removes one allocation (audited, with its reason): its amount is free again on the freight. */
export const unallocateCartonFreight = (client: SupabaseClient, p: { freightPurchaseId: string; purchaseId: string; reason: string }) =>
  callRpc<{ released: number; remaining: number }>(client, 'unallocate_carton_freight', {
    p_freight_purchase_id: p.freightPurchaseId, p_purchase_id: p.purchaseId, p_reason: p.reason.trim(),
  });
