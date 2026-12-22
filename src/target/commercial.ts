/**
 * Phase 27 (F27-C) — commercial flows over the target schema (RPC_CONTRACTS_V1 §COMMERCIAL / §COLLECTIONS,
 * RLS_IMPLEMENTATION_SPEC_V1: pedidos / pedido_lineas / collections / client_ledger are ADMIN-only).
 *
 * Authority split:
 *   - PENDING orders and their lines: the only authorized direct writes (frozen Part 3: a PENDING order is not a
 *     sale and is edited freely). Lines snapshot `precio_unitario` and `producto_nombre` at creation.
 *   - Delivery, cancellation, rectification of a delivered order and collections: RPCs 1–4 only. The backend
 *     derives totals, ledger entries, postings and periods; the frontend sends contract inputs only.
 *   - Balances: `report_balance_period` (client ledger). Sales: `report_sales_line`. Nothing is recomputed here.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView, TargetDbError, writeTable } from './db';
import { profileDisplayName, type PriceList, type PriceRow } from './masters';

export type OrderEstado = 'PENDING' | 'DELIVERED' | 'CANCELLED';
export const COLLECTION_METHODS = ['CASH', 'TRANSFER', 'MERCADOPAGO'] as const;   // CHEQUE → receive_cheque (instruments)
export type CollectionMethod = (typeof COLLECTION_METHODS)[number];

/** The register_collection method implied by the destination account: cash → CASH, bank → TRANSFER. The Mercado Pago
 * account (EXTERNAL_SERVICE) has no manual method: its collection is the allocation of a Mercado Pago receipt (0091). */
export function collectionMethodFor(accountType: string | null | undefined): Exclude<CollectionMethod, 'MERCADOPAGO'> | null {
  return accountType === 'CASH' ? 'CASH' : accountType === 'BANK_ACCOUNT' ? 'TRANSFER' : null;
}

export interface OrderLineRow {
  id: string; pedido_id: string; producto_id: string; producto_nombre: string; cantidad: number; precio_unitario: number;
  subtotal: number; version_seq: number; is_current: boolean;
}
export interface OrderRow {
  id: string; numero_pedido: number | null; cliente_id: string; estado: OrderEstado; delivered_at: string | null;
  delivered_date: string | null; cancelled_date: string | null; rectification_seq: number; created_at: string;
  /** The ADMIN who confirmed the delivery (0100, set by deliver_order); null = no verifiable evidence. */
  delivered_by: string | null;
  /** "Nombre Apellido" of delivered_by (perfiles, 0109); null when unknown, without a name loaded or not visible. Never the
   * e-mail, never updated_by / created_by. */
  entregado_por_nombre: string | null;
  /** 0151: who annulled a delivered order (perfiles) and why; null on any other order. */
  voided_by: string | null; void_reason: string | null; anulado_por_nombre: string | null;
  cancelled_at: string | null;
  cliente_nombre: string; lineas: OrderLineRow[];
  /** 0153: the feria the order belongs to (the public sale of a feria, or a sale to a client loaded in it); null = a normal order. */
  sales_session_id: string | null;
  /** 0135: a Factura A order — its lines are the NET price; the client owes net + IVA 21 % (computed by deliver_order). */
  factura_a: boolean;
  /** 0135: the issued Factura A of a delivered order (fiscal_document.pedido_id): its number, loaded later; null = none. */
  factura: { id: string; external_number: string | null; net_amount: number; total_amount: number } | null;
  /** Rectifications of a delivered order, oldest first (display only; built from the stored line versions). */
  rectificaciones: OrderRectification[];
}
/**
 * Owner 2026-12-22: which kind of feria order it is, so the history does not look duplicated — the public sale (one line «Venta feria d/m»
 * on CONSUMIDOR FINAL) against the wholesale sales without client (also on CONSUMIDOR FINAL, each its own order). A sale to a registered
 * client gets no kind (just «Feria»); null = not a feria order.
 */
export function tipoPedidoFeria(p: Pick<OrderRow, 'sales_session_id' | 'cliente_nombre' | 'lineas'>): 'venta al público' | 'mayorista sin cliente' | '' | null {
  if (!p.sales_session_id) return null;
  if (p.lineas.some((l) => /^venta feria/i.test(l.producto_nombre.trim()))) return 'venta al público';
  return p.cliente_nombre.trim().toUpperCase() === 'CONSUMIDOR FINAL' ? 'mayorista sin cliente' : '';
}
/** One product's change between two consecutive line versions. */
export interface LineChange {
  producto_id: string; producto_nombre: string; tipo: 'AGREGADO' | 'ELIMINADO' | 'MODIFICADO';
  cantidad_antes: number | null; cantidad_despues: number | null;
  /** null when the price is unchanged, or when the product has more than one price in a version (not comparable). */
  precio_antes: number | null; precio_despues: number | null;
}
/** Version N−1 → N of an order's lines: when (the new version's created_at) and by whom (its created_by). */
export interface OrderRectification {
  version: number; at: string | null; by_name: string | null; by_id: string | null;
  total_antes: number; total_despues: number; cambios: LineChange[];
}
/** A line as entered in the order form. The subtotal is never sent: the database generates it. */
export interface LineInput { producto_id: string; producto_nombre: string; cantidad: number; precio_unitario: number }

export interface CollectionRow {
  id: string; cliente_id: string; cliente_nombre: string; amount: number; payment_method: CollectionMethod | 'CHEQUE';
  receipt_id: string; effective_date: string; created_at: string;
}
export interface ClientBalance { cliente_id: string; cliente_nombre: string; balance: number; period: string }

/** A client-ledger balance as the user reads it: positive = debe, zero = al día, negative = a favor (credit). */
export type BalanceState = 'DEBE' | 'AL_DIA' | 'A_FAVOR';
export function balanceState(balance: number): { estado: BalanceState; monto: number } {
  const b = Math.round(balance * 100) / 100;
  return { estado: b > 0 ? 'DEBE' : b < 0 ? 'A_FAVOR' : 'AL_DIA', monto: Math.abs(b) };
}

/**
 * Preview only (the ledger stays the authority): the balance after a collection of `amount`, and whether it creates or
 * increases a credit in the client's favour — which the user must confirm before saving.
 */
export function balanceAfterCollection(balance: number, amount: number): { resultante: number; generaCredito: boolean } {
  const resultante = Math.round((balance - (amount > 0 ? amount : 0)) * 100) / 100;
  return { resultante, generaCredito: amount > 0 && resultante < 0 };
}
export interface SalesLineRow {
  business_date: string; period: string; pedido_id: string; numero_pedido: number | null; cliente_id: string; cliente_nombre: string;
  pedido_linea_id: string; producto_id: string; producto_nombre: string; cantidad: number; precio_unitario: number; subtotal: number;
  /** 0151: Feria / aggregated retail vs a normal order; the price the client pays (× 1.21 on a Factura A order, rounded per line). */
  sales_session_id: string | null; is_aggregated_retail: boolean; factura_a: boolean; canal: 'PEDIDO' | 'FERIA';
  precio_final: number; subtotal_final: number;
}

/** A stored line of any version, with its author's name (perfiles is ADMIN-readable; null when not visible). */
export type VersionedLine = OrderLineRow & { created_at?: string | null; created_by?: string | null; perfiles?: { nombre: string | null; apellido: string | null } | null };
type RawOrder = Omit<OrderRow, 'cliente_nombre' | 'lineas' | 'rectificaciones' | 'entregado_por_nombre' | 'delivered_by' | 'factura_a' | 'factura' | 'voided_by' | 'void_reason' | 'anulado_por_nombre' | 'cancelled_at'>
  & { factura_a?: boolean | null; fiscal_document?: { id: string; external_number: string | null; net_amount: number | string; total_amount: number | string }[] | null; delivered_by?: string | null; clients: { nombre: string } | null; entrego?: { nombre: string | null; apellido: string | null } | null; pedido_lineas: VersionedLine[];
    voided_by?: string | null; void_reason?: string | null; cancelled_at?: string | null; anulo?: { nombre: string | null; apellido: string | null } | null };
const num = (v: unknown) => Number(v ?? 0);

/**
 * Rectification history from the stored line versions (version_seq 0 = original, N = Nth rectification). Each version is
 * compared with the PREVIOUS one only; unchanged products are omitted. Presentation only: nothing is sent back.
 */
export function buildRectifications(lines: VersionedLine[]): OrderRectification[] {
  const byVersion = new Map<number, VersionedLine[]>();
  for (const l of lines) {
    const v = num(l.version_seq);
    byVersion.set(v, [...(byVersion.get(v) ?? []), l]);
  }
  const versions = [...byVersion.keys()].sort((a, b) => a - b);
  const porProducto = (ls: VersionedLine[]) => {
    const m = new Map<string, { nombre: string; cantidad: number; precios: Set<number> }>();
    for (const l of ls) {
      const e = m.get(l.producto_id) ?? { nombre: l.producto_nombre, cantidad: 0, precios: new Set<number>() };
      e.cantidad += num(l.cantidad);
      e.precios.add(num(l.precio_unitario));
      m.set(l.producto_id, e);
    }
    return m;
  };
  const precio = (p: Set<number> | undefined) => (p && p.size === 1 ? [...p][0] : null);
  const total = (ls: VersionedLine[]) => ls.reduce((t, l) => t + num(l.subtotal), 0);
  const out: OrderRectification[] = [];
  for (let i = 1; i < versions.length; i++) {
    const prev = byVersion.get(versions[i - 1])!;
    const next = byVersion.get(versions[i])!;
    const a = porProducto(prev);
    const b = porProducto(next);
    const cambios: LineChange[] = [];
    for (const [id, x] of a) {
      const y = b.get(id);
      if (!y) {
        cambios.push({ producto_id: id, producto_nombre: x.nombre, tipo: 'ELIMINADO', cantidad_antes: x.cantidad, cantidad_despues: null, precio_antes: precio(x.precios), precio_despues: null });
        continue;
      }
      const pa = precio(x.precios);
      const pb = precio(y.precios);
      const precioCambio = pa !== null && pb !== null && pa !== pb;
      if (x.cantidad !== y.cantidad || precioCambio) {
        cambios.push({ producto_id: id, producto_nombre: y.nombre, tipo: 'MODIFICADO', cantidad_antes: x.cantidad, cantidad_despues: y.cantidad,
          precio_antes: precioCambio ? pa : null, precio_despues: precioCambio ? pb : null });
      }
    }
    for (const [id, y] of b) {
      if (!a.has(id)) cambios.push({ producto_id: id, producto_nombre: y.nombre, tipo: 'AGREGADO', cantidad_antes: null, cantidad_despues: y.cantidad, precio_antes: null, precio_despues: precio(y.precios) });
    }
    const autor = next.find((l) => l.created_by) ?? null;
    const fechas = next.map((l) => l.created_at).filter((d): d is string => !!d).sort();
    out.push({
      version: versions[i], at: fechas[0] ?? null, by_id: autor?.created_by ?? null, by_name: profileDisplayName(autor?.perfiles),
      total_antes: total(prev), total_despues: total(next), cambios,
    });
  }
  return out;
}

// ── reads ───────────────────────────────────────────────────────────────────

/** Orders in the given states, with their CURRENT line version and the history of rectified-away versions. */
export async function listOrders(client: SupabaseClient, estados: OrderEstado[]): Promise<OrderRow[]> {
  const rows = await readTable<RawOrder>(client, 'pedidos',
    (q) => q.in('estado', estados).order('created_at', { ascending: false }), '*, clients(nombre), entrego:perfiles!pedidos_delivered_by_fkey(nombre, apellido), anulo:perfiles!pedidos_voided_by_fkey(nombre, apellido), pedido_lineas(*, perfiles(nombre, apellido)), fiscal_document(id, external_number, net_amount, total_amount)');
  return rows.map(({ clients, entrego, anulo, pedido_lineas, fiscal_document, ...o }) => ({
    ...o,
    factura_a: o.factura_a === true,
    factura: fiscal_document?.[0] ? { ...fiscal_document[0], net_amount: num(fiscal_document[0].net_amount), total_amount: num(fiscal_document[0].total_amount) } : null,
    delivered_by: o.delivered_by ?? null,
    entregado_por_nombre: o.delivered_by ? profileDisplayName(entrego) : null,
    voided_by: o.voided_by ?? null, void_reason: o.void_reason ?? null, cancelled_at: o.cancelled_at ?? null,
    anulado_por_nombre: o.voided_by ? profileDisplayName(anulo) : null,
    cliente_nombre: clients?.nombre ?? '—',
    sales_session_id: o.sales_session_id ?? null,
    lineas: (pedido_lineas ?? []).filter((l) => l.is_current)
      .map(({ perfiles: _autor, ...l }) => ({ ...l, cantidad: num(l.cantidad), precio_unitario: num(l.precio_unitario), subtotal: num(l.subtotal) })),
    rectificaciones: buildRectifications(pedido_lineas ?? []),
  }));
}

/** 0135: the IVA rate of a Factura A (the snapshot deliver_order records on the fiscal document). */
export const IVA_FACTURA_A = 0.21;
const round2 = (x: number) => Math.round(x * 100) / 100;
/** The net of an order: the sum of the database-generated subtotals of its current lines (presentation only). */
export function orderNet(order: Pick<OrderRow, 'lineas'>): number {
  return order.lineas.reduce((s, l) => s + num(l.subtotal), 0);
}
/** The IVA of a Factura A order (round(net × 21 %, 2), as deliver_order books it); 0 otherwise. */
export function orderIva(order: Pick<OrderRow, 'lineas'> & { factura_a?: boolean }): number {
  return order.factura_a ? round2(orderNet(order) * IVA_FACTURA_A) : 0;
}
/** Display total of an order: what the client owes for it — the net, plus its IVA on a Factura A (presentation only). */
export function orderTotal(order: Pick<OrderRow, 'lineas'> & { factura_a?: boolean }): number {
  return round2(orderNet(order) + orderIva(order));
}
/** A client's CUIT as 11 digits, or null (clients.fiscal_id is free text «CUIT / DNI»; the same rule as client_cuit, 0135). */
export function clientCuit(fiscalId: string | null | undefined): string | null {
  const d = String(fiscalId ?? '').replace(/[^0-9]/g, '');
  return d.length === 11 ? d : null;
}

/** The current price of a product in a price list (the price_history row with no end date), if any. */
export function currentPrice(prices: PriceRow[], productoId: string, list: PriceList): number | null {
  const row = prices.find((p) => p.producto_id === productoId && p.price_list_type === list && p.effective_to === null);
  return row ? num(row.precio) : null;
}

/** Latest client balance per client: the closing balance of its most recent period in report_balance_period. */
export async function listClientBalances(client: SupabaseClient): Promise<ClientBalance[]> {
  const rows = await readView<{ entity_id: string; entity_name: string; period: string; closing_balance: number }>(client,
    'report_balance_period', (q) => q.eq('ledger', 'CLIENT').order('period', { ascending: true }));
  const latest = new Map<string, ClientBalance>();
  for (const r of rows) latest.set(r.entity_id, { cliente_id: r.entity_id, cliente_nombre: r.entity_name, balance: num(r.closing_balance), period: r.period });
  return [...latest.values()];
}

export async function listCollections(client: SupabaseClient, limit = 200): Promise<CollectionRow[]> {
  const rows = await readTable<Omit<CollectionRow, 'cliente_nombre'> & { clients: { nombre: string } | null }>(client, 'collections',
    (q) => q.order('created_at', { ascending: false }).limit(limit),
    'id, cliente_id, amount, payment_method, receipt_id, effective_date, created_at, clients(nombre)');
  return rows.map(({ clients, ...c }) => ({ ...c, amount: num(c.amount), cliente_nombre: clients?.nombre ?? '—' }));
}

export async function listSalesLines(client: SupabaseClient, from: string, to: string): Promise<SalesLineRow[]> {
  // pages of 1000 (the PostgREST response cap): a long custom period is never cut silently; deterministic order
  const PAGE = 1000;
  const rows: SalesLineRow[] = [];
  for (let page = 0; ; page += 1) {
    const chunk = await readView<SalesLineRow>(client, 'report_sales_line',
      (q) => q.gte('business_date', from).lte('business_date', to).order('business_date').order('pedido_linea_id').range(page * PAGE, page * PAGE + PAGE - 1));
    rows.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return rows.map((r) => ({ ...r, cantidad: num(r.cantidad), precio_unitario: num(r.precio_unitario), subtotal: num(r.subtotal),
    precio_final: num(r.precio_final), subtotal_final: num(r.subtotal_final), factura_a: r.factura_a === true, is_aggregated_retail: r.is_aggregated_retail === true }));
}

// ── PENDING orders (authorized direct writes) ───────────────────────────────

function lineRows(orderId: string, lines: LineInput[], userId: string | null) {
  if (lines.length === 0) throw new TargetDbError('EMPTY_LINE_SET', 'an order needs at least one line');
  return lines.map((l) => ({
    pedido_id: orderId, producto_id: l.producto_id, producto_nombre: l.producto_nombre, cantidad: l.cantidad,
    precio_unitario: l.precio_unitario, created_by: userId,
  }));
}

/**
 * Create a PENDING order and its lines. The target has no order-creation RPC, so if the lines are refused the
 * just-created empty order is cancelled through RPC 3 (it can never be delivered: ORDER_HAS_NO_LINES).
 */
export async function createPendingOrder(client: SupabaseClient, p: { clienteId: string; lines: LineInput[]; userId: string | null; facturaA?: boolean }):
  Promise<{ id: string }> {
  if (p.lines.length === 0) throw new TargetDbError('EMPTY_LINE_SET', 'an order needs at least one line');
  const [order] = await writeTable(client, 'pedidos', 'insert', { cliente_id: p.clienteId, estado: 'PENDING', created_by: p.userId, factura_a: p.facturaA === true }) as { id: string }[];
  try {
    await writeTable(client, 'pedido_lineas', 'insert', lineRows(order.id, p.lines, p.userId));
  } catch (err) {
    await cancelOrder(client, order.id, 'alta de pedido incompleta: líneas rechazadas').catch(() => undefined);
    throw err;
  }
  return order;
}

/**
 * Replace the client and the lines of a PENDING order. New lines are inserted before the old ones are removed, so
 * the order never passes through an empty state; RLS refuses every write once the order is no longer PENDING.
 */
export async function updatePendingOrder(client: SupabaseClient, p: {
  orderId: string; clienteId: string; lines: LineInput[]; previousLineIds: string[]; userId: string | null; facturaA?: boolean;
}): Promise<void> {
  const updated = await writeTable(client, 'pedidos', 'update',
    { cliente_id: p.clienteId, factura_a: p.facturaA === true, updated_at: new Date().toISOString(), updated_by: p.userId }, { id: p.orderId });
  if (updated.length === 0) throw new TargetDbError('NOT_UPDATED', `pedido ${p.orderId}`);
  await writeTable(client, 'pedido_lineas', 'insert', lineRows(p.orderId, p.lines, p.userId));
  for (const id of p.previousLineIds) await writeTable(client, 'pedido_lineas', 'delete', null, { id });
}

// ── state transitions and collections (RPCs 1–4) ────────────────────────────

export function deliverOrder(client: SupabaseClient, orderId: string, deliveredAt = new Date().toISOString(), reason: string | null = null) {
  return callRpc<{ id: string; estado: 'DELIVERED'; delivered_date: string; order_total: number }>(client, 'deliver_order',
    { p_order_id: orderId, p_delivered_at: deliveredAt, p_reason: reason });
}

/** 0135: the number of the order's Factura A as issued in ARCA (ADMIN; unique among issued invoices; null / '' clears it). */
export function setSaleInvoiceNumber(client: SupabaseClient, orderId: string, number: string | null) {
  return callRpc<{ fiscal_document_id: string; number: string | null; changed: boolean }>(client, 'set_sale_invoice_number', { p_order_id: orderId, p_number: number });
}

/** 0136: tick / untick Factura A on a DELIVERED order (ADMIN, reason; the client ledger is re-booked; an unnumbered invoice is removed). */
export function setOrderInvoiceA(client: SupabaseClient, orderId: string, facturaA: boolean, reason: string) {
  return callRpc<{ id: string; factura_a: boolean; changed: boolean; previous_total?: number; new_total?: number }>(client, 'set_order_invoice_a',
    { p_order_id: orderId, p_factura_a: facturaA, p_reason: reason });
}

export function cancelOrder(client: SupabaseClient, orderId: string, reason: string | null, cancelledAt = new Date().toISOString()) {
  return callRpc<{ id: string; estado: 'CANCELLED' }>(client, 'cancel_order', { p_order_id: orderId, p_cancelled_at: cancelledAt, p_reason: reason });
}

/** 0151: annul a DELIVERED order (ADMIN, reason): CANCELLED, its client-ledger charge reversed, an unnumbered Factura A removed. */
export function voidDeliveredOrder(client: SupabaseClient, orderId: string, reason: string) {
  return callRpc<OrderReversal>(client, 'void_delivered_order', { p_order_id: orderId, p_reason: reason });
}

/** 0151: a DELIVERED order back to PENDING (ADMIN, reason; not a rectified one): the same reversal, delivery data cleared. */
export function undeliverOrder(client: SupabaseClient, orderId: string, reason: string) {
  return callRpc<OrderReversal>(client, 'undeliver_order', { p_order_id: orderId, p_reason: reason });
}
export interface OrderReversal { id: string; estado: 'CANCELLED' | 'PENDING'; reversed: number; fiscal_document_removed: boolean }

export function rectifyDeliveredOrder(client: SupabaseClient, orderId: string, lines: LineInput[], reason: string) {
  return callRpc<{ id: string; version_seq: number; previous_total: number; new_total: number; adjustment: number }>(client,
    'rectify_delivered_order', {
      p_order_id: orderId,
      p_new_lines: lines.map((l) => ({ producto_id: l.producto_id, cantidad: l.cantidad, precio_unitario: l.precio_unitario })),
      p_reason: reason,
    });
}

export function registerCollection(client: SupabaseClient, p: {
  clienteId: string; amount: number; method: CollectionMethod; receiptId: string; effectiveDate: string; accountId: string; reason?: string | null;
}) {
  return callRpc<{ collection_id: string; financial_operation_id: string; client_ledger_id: string }>(client, 'register_collection', {
    p_cliente_id: p.clienteId, p_amount: p.amount, p_payment_method: p.method, p_receipt_id: p.receiptId,
    p_effective_date: p.effectiveDate, p_financial_account_id: p.accountId, p_reason: p.reason && p.reason.trim() !== '' ? p.reason.trim() : null,
  });
}

/** ADR-027 (0112): a client says it paid by Mercado Pago. Lowers its current account only: no money moves, no movement is linked. */
export function registerDeclaredCollection(client: SupabaseClient, p: { clienteId: string; amount: number; effectiveDate: string; note?: string | null; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; declared_collection_id: string; client_ledger_id: number }>(client, 'register_declared_collection', {
    p_cliente_id: p.clienteId, p_amount: p.amount, p_effective_date: p.effectiveDate, p_note: p.note && p.note.trim() !== '' ? p.note.trim() : null, p_idempotency_key: p.idempotencyKey,
  });
}

/** 0162 (owner 2026-12-15): the server refuses a rounding of more than this, either side. Shown only to offer the option. */
export const ROUNDING_LIMIT = 5000;

/**
 * 0162: the adjustment that leaves a client balance at zero (−balance): positive = «a favor tuyo» (the client paid more and kept no
 * change), negative = «a favor del cliente» (the difference is forgiven). null when the balance is zero or above the limit.
 */
export function roundingFor(balance: number): number | null {
  const b = Math.round(balance * 100) / 100;
  return b !== 0 && Math.abs(b) <= ROUNDING_LIMIT ? -b : null;
}

/** 0162: one rounding of a client's current account (client_rounding, ADMIN read). amount = the ledger adjustment (see roundingFor). */
export interface ClientRoundingRow {
  id: string; cliente_id: string; amount: number; effective_date: string; note: string | null; created_by: string | null; created_at: string;
  reversed_at: string | null; reversed_by: string | null; reversal_reason: string | null;
}

export async function listClientRoundings(client: SupabaseClient): Promise<ClientRoundingRow[]> {
  const rows = await readTable<ClientRoundingRow>(client, 'client_rounding', (q) => q.order('effective_date', { ascending: false }).order('created_at', { ascending: false }),
    'id, cliente_id, amount, effective_date, note, created_by, created_at, reversed_at, reversed_by, reversal_reason');
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

/**
 * 0162: leaves the client's balance at zero (ADJUSTMENT in the client ledger; no money, no P&L). expectedAmount = what the screen
 * showed: a different balance on the server is refused (ROUNDING_BALANCE_CHANGED). Idempotent by key.
 */
export function registerClientRounding(client: SupabaseClient, p: { idempotencyKey: string; clienteId: string; date: string; expectedAmount: number; note?: string | null }) {
  return callRpc<{ replayed: boolean; rounding_id: string; amount: number; client_ledger_id: number }>(client, 'register_client_rounding', {
    p_idempotency_key: p.idempotencyKey, p_cliente_id: p.clienteId, p_effective_date: p.date, p_expected_amount: p.expectedAmount,
    p_note: p.note && p.note.trim() !== '' ? p.note.trim() : null,
  });
}

/** 0162: annuls a rounding (the same amount back, at its date); the reason is mandatory. */
export function reverseClientRounding(client: SupabaseClient, p: { roundingId: string; reason: string }) {
  return callRpc<{ rounding_id: string; reversal_ledger_id: number }>(client, 'reverse_client_rounding', { p_rounding_id: p.roundingId, p_reason: p.reason });
}

/** ADR-027 (0112): annul a declared collection — compensation in the client ledger at its date; the original stays as evidence. */
export function reverseDeclaredCollection(client: SupabaseClient, p: { id: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; reversal_id: number }>(client, 'reverse_declared_collection', { p_id: p.id, p_reason: p.reason, p_idempotency_key: p.idempotencyKey });
}

/** ADR-027 (0112): reversal of the declaration + the correct one, in ONE server transaction. */
export function rectifyDeclaredCollection(client: SupabaseClient, p: { id: string; clienteId: string; amount: number; effectiveDate: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; reversal_id: number; replacement_id: string }>(client, 'rectify_declared_collection', {
    p_id: p.id, p_cliente_id: p.clienteId, p_amount: p.amount, p_effective_date: p.effectiveDate, p_reason: p.reason, p_idempotency_key: p.idempotencyKey,
  });
}

/** Lote 1E (0108): annul a cash / bank collection — compensating reversal at its date; the original stays as evidence. */
export function reverseCollection(client: SupabaseClient, p: { collectionId: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; reversal_id: number; reversal_operation_id: number }>(client, 'reverse_collection',
    { p_collection_id: p.collectionId, p_reason: p.reason, p_idempotency_key: p.idempotencyKey });
}

/** Lote 1E (0108): reversal of the original + the correct collection, in ONE server transaction (all or nothing). */
export function rectifyCollection(client: SupabaseClient, p: {
  collectionId: string; clienteId: string; amount: number; accountId: string; effectiveDate: string; reason: string; idempotencyKey: string;
}) {
  return callRpc<{ replayed: boolean; reversal_id: number; replacement_collection_id: string }>(client, 'rectify_collection', {
    p_collection_id: p.collectionId, p_cliente_id: p.clienteId, p_amount: p.amount, p_financial_account_id: p.accountId,
    p_effective_date: p.effectiveDate, p_reason: p.reason, p_idempotency_key: p.idempotencyKey,
  });
}
