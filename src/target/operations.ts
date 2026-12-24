/**
 * Caja → Movimientos → Todas las operaciones (0119): ONE list of everything recorded, from fin_operation_list (ADMIN). Every amount once:
 * an operation with money (a transfer between own accounts is one row), and what is still unpaid — a pending expense, the unpaid part of a
 * supplier invoice (its cheques not yet debited are inside it), an own cheque not linked to an invoice, a client cheque not credited, an
 * anticipated transfer. The page, the total and the filters are the server's.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc } from './db';
import { parseAmountSearch } from './movementHistory';

export const OPERATION_PAGE = 50;
export type OperationTipo = 'INGRESO' | 'EGRESO' | 'TRANSFERENCIA';
export type OperationEstado = 'PENDIENTE' | 'COMPLETADA';
export type OperationNature = 'OPERATING' | 'REINVESTMENT' | 'INVESTMENT';
export type OperationRowKind = 'OP' | 'GASTO' | 'FACTURA' | 'CHEQUE' | 'CHEQUE_RECIBIDO' | 'TRANSFERENCIA' | 'MP_PENDIENTE';
export type Conciliacion = 'CONCILIADA' | 'SIN_CONCILIAR' | 'MERCADO_PAGO' | null;
export type Clasificacion = 'MP_SIN_CLASIFICAR' | 'GASTO_SIN_CLASIFICAR' | 'MP_SIN_VINCULAR' | null;

export interface OperationFilter {
  from?: string; to?: string; tipo?: OperationTipo; accountId?: string; sinCuenta?: boolean; estado?: OperationEstado | 'POR_REVISAR'; search?: string;
  order?: 'FECHA' | 'CARGA'; groupId?: string; categoryId?: string; nature?: OperationNature; supplierId?: string;
  tagId?: string; sinEtiqueta?: boolean;   // 0127: rows of expenses with that tag / without a tag
  comprobante?: 'CON' | 'SIN';   // 0137: rows of expenses with / without an invoice number or file
  payFrom?: string; payTo?: string;   // 0153: «Fecha pago» — paid rows only, by the day the money moved
}
export interface OperationAccount { account_id: string; account_name: string; signed_amount: number | null }
export interface PendienteGasto { total: number; pagado: number; pendiente: number; vence: string | null; estimada: string | null;
  /** 0166: a row of ONE cuota of a pending expense in cuotas (its open amount in pendiente): paid by itself (pay_plan_item) */
  item_id?: number | null }
export interface PendienteFactura extends PendienteGasto { purchase_id: string; cheques_por_debitar: number; sin_cubrir: number }
export interface OperationRow {
  row_key: string; row_kind: OperationRowKind; date: string | null; created_at: string | null; tipo: OperationTipo;
  /** 0144: the date of the row's expense (current version); a row of no expense: its own date. Desde / Hasta and the order use it. */
  expense_date?: string | null;
  /** Signed: an egreso negative, an ingreso positive; a transfer, minus what moved. */
  amount: number; estado: OperationEstado; concepto: string; detalle: string;
  operation_id: number | null; ref_uuid: string | null; ref_id: number | null;
  /** 0132: the Mercado Pago SOURCE_ID of an outflow still to classify (absent before 0132). */
  mp_source_id?: string | null;
  /** 0133: a partner withdrawal (not a compensation) and its socio (an OWNER_WITHDRAWAL subcategory), editable from the row. */
  retiro?: { event_id: string; socio_id: string | null } | null;
  /** 0152: an aporte de socio (not a compensation) and its socio, editable from the row; it can be annulled while not reconciled. */
  aporte?: { event_id: string; socio_id: string | null } | null;
  /** 0165: a payment of this expense was reversed (the reversed payment and its reversal are not rows): the row says «Rectificado». */
  rectificado?: boolean;
  accounts: OperationAccount[];
  conciliacion: Conciliacion; clasificacion: Clasificacion;
  pendiente: PendienteGasto | PendienteFactura | null;
  /** 0120: the expense / invoice the row belongs to (current version + chain root) and what it says; null = "—". */
  purchase_id: string | null; purchase_root_id: string | null; supplier_id: string | null; supplier: string | null;
  group_id: string | null; category: string | null; category_id: string | null; subcategory: string | null; nature: OperationNature | null;
  /** 0101: the unclassified-expense key of an operation (its classification action). */
  pending_class_id: number | null;
  /** 0120: a Mercado Pago expense whose movement is not linked yet: its money is the provisional outflow already listed. */
  informativo: boolean;
  /** 0175: the row's comment (an expense's, by its chain root; any other row's, by its operation); absent before 0175. */
  comentario?: string | null;
  /** 0175: the collection behind a collection row (rectified in its cells with rectify_collection, 0108). */
  collection_id?: string | null;
}
export interface OperationPage { rows: OperationRow[]; total: number; importe: number }

export const TIPO_LABEL: Record<OperationTipo, string> = { INGRESO: 'Ingreso', EGRESO: 'Egreso', TRANSFERENCIA: 'Transferencia' };
/** The state in the owner's words: Pendiente / Pagado (egreso) / Cobrado (ingreso) / Realizada (transferencia). */
export function estadoLabel(r: Pick<OperationRow, 'tipo' | 'estado'>): string {
  if (r.estado === 'PENDIENTE') return 'Pendiente';
  return r.tipo === 'INGRESO' ? 'Cobrado' : r.tipo === 'EGRESO' ? 'Pagado' : 'Realizada';
}
export const CONCILIACION_LABEL: Record<Exclude<Conciliacion, null>, string> = {
  CONCILIADA: 'Conciliada con el banco', SIN_CONCILIAR: 'Sin conciliar', MERCADO_PAGO: 'Movimiento de Mercado Pago',
};
export const CLASIFICACION_LABEL: Record<Exclude<Clasificacion, null>, string> = {
  MP_SIN_CLASIFICAR: 'Mercado Pago sin clasificar', GASTO_SIN_CLASIFICAR: 'Gasto sin clasificar', MP_SIN_VINCULAR: 'Falta vincular el movimiento de Mercado Pago',
};
export const NATURALEZA_LABEL: Record<OperationNature, string> = { OPERATING: 'Operativo', REINVESTMENT: 'Reinversión operativa', INVESTMENT: 'Inversión' };

/** "Caja chica → BNA" (money leaves first), the account for one, "Sin asignar" for none. */
export function cuentasLabel(r: Pick<OperationRow, 'accounts' | 'row_kind'>): string {
  if (r.accounts.length === 0) return 'Sin asignar';
  if (r.row_kind === 'TRANSFERENCIA') return r.accounts.map((a) => a.account_name).join(' → ');
  const salen = r.accounts.filter((a) => (a.signed_amount ?? 0) < 0).map((a) => a.account_name);
  const entran = r.accounts.filter((a) => (a.signed_amount ?? 0) > 0).map((a) => a.account_name);
  const otras = r.accounts.filter((a) => a.signed_amount === null || a.signed_amount === 0).map((a) => a.account_name);
  return salen.length > 0 && entran.length > 0 ? `${salen.join(', ')} → ${entran.join(', ')}` : [...salen, ...entran, ...otras].join(', ');
}

/**
 * The key of the row a just-recorded expense shows as, from its route (src/target/expenses.ts) and the RPC result; null when it is not
 * a row yet (a Mercado Pago expense waits for its movement).
 */
export function claveDeRegistro(ruta: string, r: unknown): string | null {
  const x = (r ?? {}) as Record<string, unknown>;
  const op = x.financial_operation_id ?? x.payment_operation_id;
  if (ruta === 'FACTURA_PENDIENTE') return typeof x.purchase_id === 'string' ? `FACTURA:${x.purchase_id}` : null;
  if (ruta === 'SIN_PROVEEDOR_PENDIENTE') return typeof x.payable_id === 'string' ? `GASTO:${x.payable_id}` : null;
  if (ruta === 'SIN_PROVEEDOR_MP') return null;
  return op !== undefined && op !== null ? `OP:${op}` : null;
}

/** 0166: the row of one cuota of a pending expense is keyed GASTO:<payable>:<item>; its history is the expense's (GASTO:<payable>). */
export const claveHistorial = (rowKey: string): string => (rowKey.startsWith('GASTO:') ? rowKey.split(':').slice(0, 2).join(':') : rowKey);

export async function listOperations(client: SupabaseClient, f: OperationFilter, page = 0, focus: string | null = null, pageSize = OPERATION_PAGE): Promise<OperationPage> {
  const search = f.search?.trim() || null;
  const r = await callRpc<{ total: number; importe: number; rows: OperationRow[] }>(client, 'fin_operation_list', {
    p_from: f.from || null, p_to: f.to || null, p_tipo: f.tipo || null, p_account_id: f.accountId || null, p_sin_cuenta: !!f.sinCuenta,
    p_estado: f.estado || null, p_group_id: f.groupId || null, p_category_id: f.categoryId || null, p_nature: f.nature || null, p_supplier_id: f.supplierId || null,
    p_search: search, p_amount: search ? parseAmountSearch(search) : null, p_order: f.order ?? 'FECHA',
    p_focus: focus, p_limit: pageSize, p_offset: page * pageSize, p_tag_id: f.tagId || null, p_sin_etiqueta: !!f.sinEtiqueta,
    // 0137: sent only when set, so the list keeps working against a database still before 0137
    ...(f.comprobante ? { p_comprobante: f.comprobante } : {}),
    // 0153: likewise sent only when set
    ...(f.payFrom ? { p_pay_from: f.payFrom } : {}),
    ...(f.payTo ? { p_pay_to: f.payTo } : {}),
  });
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    total: Number(r.total), importe: Number(r.importe ?? 0),
    rows: r.rows.map((x) => ({
      ...x, amount: Number(x.amount), ref_id: n(x.ref_id), operation_id: n(x.operation_id), pending_class_id: n(x.pending_class_id),
      accounts: x.accounts.map((a) => ({ ...a, signed_amount: n(a.signed_amount) })),
      pendiente: x.pendiente ? Object.fromEntries(Object.entries(x.pendiente).map(([k, v]) => [k, typeof v === 'string' && !['vence', 'estimada', 'purchase_id'].includes(k) ? Number(v) : v])) as never : null,
    })),
  };
}

/** 0119: a supplier invoice paid from its row (cash or transfer): one movement + its allocation; replay by key. */
export function payPurchaseInvoice(client: SupabaseClient, p: { rootId: string; amount: number; date: string; method: 'CASH' | 'TRANSFER'; accountId: string; idempotencyKey: string; reference: string }) {
  return callRpc<{ replayed: boolean; financial_operation_id: number; pending: number }>(client, 'pay_purchase_invoice', {
    p_purchase_root_id: p.rootId, p_amount: p.amount, p_effective_date: p.date, p_payment_method: p.method, p_account_id: p.accountId,
    p_idempotency_key: p.idempotencyKey, p_reference: p.reference.trim() || null,
  });
}

export interface TimelineEvent {
  at: string; by: string | null; action: string; entity?: string; reason?: string | null;
  before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; detail?: Record<string, unknown> | null;
}
export function operationTimeline(client: SupabaseClient, rowKey: string) {
  return callRpc<TimelineEvent[]>(client, 'fin_operation_timeline', { p_row_key: rowKey });
}

/** What each recorded event means, in the owner's words (unknown codes are shown as recorded). */
export const ACCION_HISTORIAL: Record<string, string> = {
  OPERACION_REGISTRADA: 'Operación registrada', CONCILIADA: 'Conciliada con el extracto', CONCILIACION_REVERTIDA: 'Conciliación revertida',
  IMPUTACION: 'Imputado a la factura', PAY: 'Pago registrado', PAY_INVOICE: 'Pago de la factura registrado', CREATE: 'Gasto registrado',
  CREATE_CASUAL: 'Gasto registrado (sin proveedor)', CREATE_PENDING_EXPENSE: 'Gasto pendiente registrado', RECTIFY: 'Rectificación de importes',
  RECTIFY_DETAILS: 'Rectificación', RECLASSIFY: 'Reclasificación', LINK_SUPPLIER: 'Vinculado a proveedor', ISSUE_INSTRUMENTS: 'Cheques emitidos', SET_PAYMENT_PLAN: 'Plan de pagos (cuotas)', ANNUL_EXPENSE: 'Gasto anulado', ENDORSE_TO_PAYABLE: 'Cheque de cliente endosado',
  ISSUE: 'Cheque emitido', DEBIT: 'Cheque debitado', DEBIT_PRE_CUTOVER: 'Cheque debitado antes del corte', CANCEL_ISSUED: 'Cheque anulado',
  RESCHEDULE_PAYMENT_DATE: 'Fecha de pago corregida', FECHA_DUE: 'Vencimiento cargado', FECHA_PLANNED: 'Fecha estimada de pago cargada',
  TRANSFER: 'Transferencia registrada', BANK_TAX: 'Impuesto bancario registrado', REGISTER_BANK_TAX: 'Impuesto bancario registrado',
  TRANSFERENCIA_ANTICIPADA: 'Transferencia anticipada registrada', TRANSFERENCIA_VINCULADA: 'Transferencia vinculada a su movimiento',
  TRANSFERENCIA_ANULADA: 'Transferencia anticipada anulada', CHEQUE_ISSUED: 'Cheque emitido', CHEQUE_DEBITED: 'Cheque debitado',
  CHEQUE_CANCELLED: 'Cheque anulado', CHEQUE_REJECTED: 'Cheque rechazado', CHEQUE_RECEIVED: 'Cheque recibido', CHEQUE_DEPOSITED: 'Cheque depositado',
  CHEQUE_CLEARED: 'Cheque acreditado', CHEQUE_ENDORSED: 'Cheque endosado',
  REVERSE_PAYMENT: 'Pago revertido (rectificado)', PAY_MP: 'Pago con Mercado Pago registrado',   // 0130 / 0165
  CHANGE_PAYMENT_DATE: 'Fecha de pago cambiada', EDIT_PAID_EXPENSE: 'Gasto pagado corregido (fecha / importe)', SET_NOTE: 'Comentario',   // 0144 / 0175
  RECTIFY_COLLECTION: 'Cobro rectificado', ANNUL_COLLECTION: 'Cobro anulado', SET_PLAN_ITEM_AMOUNT: 'Importe de cuota cambiado',
};

/** 0133: the socio of a partner withdrawal (its compensations follow; NULL clears it). ADMIN; audited; the period must be open. */
export function setWithdrawalSocio(client: SupabaseClient, p: { operationId: number; socioId: string | null; reason?: string | null }) {
  return callRpc<{ event_id: string; socio_id: string | null; changed: boolean }>(client, 'set_withdrawal_socio', {
    p_operation_id: p.operationId, p_socio_category_id: p.socioId, p_reason: p.reason?.trim() || null,
  });
}

/** Owner 2026-11-18: a partner withdrawal is fully given back (its compensations reach its amount). */
export function retiroAnulado(r: OperationRow, compensados: Map<string, number> | undefined): boolean {
  return !!r.retiro && (compensados?.get(r.retiro.event_id) ?? 0) >= Math.abs(r.amount) - 0.005;
}
/** 0152: an aporte de socio fully annulled (its compensations reach its amount). */
export function aporteAnulado(r: OperationRow, compensados: Map<string, number> | undefined): boolean {
  return !!r.aporte && (compensados?.get(r.aporte.event_id) ?? 0) >= Math.abs(r.amount) - 0.005;
}
/** 0152: an aporte into cash / a bank, not reconciled with the statement (a Mercado Pago one is its payment: it is not annulled). */
export function aporteAnulable(r: OperationRow, cuentas: readonly { id: string; account_type: string }[], compensados: Map<string, number> | undefined): boolean {
  if (!r.aporte || r.tipo !== 'INGRESO' || r.operation_id === null || compensados === undefined || aporteAnulado(r, compensados) || r.conciliacion === 'CONCILIADA') return false;
  return r.accounts.length === 1 && cuentas.some((c) => c.id === r.accounts[0].account_id && (c.account_type === 'CASH' || c.account_type === 'BANK_ACCOUNT'));
}
/** A withdrawal recorded from cash / bank, not yet given back (a Mercado Pago one is its movement: nothing to give back here). */
export function retiroAnulable(r: OperationRow, cuentas: readonly { id: string; account_type: string }[], compensados: Map<string, number> | undefined): boolean {
  if (!r.retiro || r.tipo !== 'EGRESO' || r.operation_id === null || compensados === undefined || retiroAnulado(r, compensados)) return false;
  return r.accounts.length === 1 && cuentas.some((c) => c.id === r.accounts[0].account_id && (c.account_type === 'CASH' || c.account_type === 'BANK_ACCOUNT'));
}

/**
 * 0175 (owner 2026-12-24): the comment of a row — an expense's rows share it (its chain root), any other row has its operation's. An empty
 * text deletes it; every change is audited (SET_NOTE). null when the row has nothing to attach a comment to.
 */
export function claveComentario(r: Pick<OperationRow, 'purchase_root_id' | 'operation_id'>): { purchaseRootId: string | null; operationId: number | null } | null {
  if (r.purchase_root_id) return { purchaseRootId: r.purchase_root_id, operationId: null };
  if (r.operation_id !== null) return { purchaseRootId: null, operationId: r.operation_id };
  return null;
}
export function setOperationNote(client: SupabaseClient, p: { purchaseRootId: string | null; operationId: number | null; nota: string }) {
  return callRpc<{ changed: boolean; nota: string | null }>(client, 'set_operation_note', {
    p_purchase_root_id: p.purchaseRootId, p_operation_id: p.operationId, p_nota: p.nota,
  });
}
