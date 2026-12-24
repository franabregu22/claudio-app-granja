/**
 * Nuevo gasto and Editar / Rectificar (0117) — one form, the existing accounting RPCs (the same the WhatsApp bot uses):
 *
 *   supplier,     pending of payment → register_purchase (_with_fiscal_document): the supplier debt, no money
 *   supplier,     paid (cash / bank) → register_paid_supplier_purchase: purchase + ONE payment on the real date + its allocation
 *   supplier,     paid by Mercado Pago → refused here: the outflow is classified from its movement (never a second movement)
 *   no supplier,  pending of payment → register_pending_expense: the obligation, no money
 *   no supplier,  paid by Mercado Pago → register_casual_purchase_mp_pending: linked to its real movement later
 *   no supplier,  paid (cash / bank) on the date of the expense → register_casual_purchase: born paid
 *   no supplier,  paid on a later date → register_pending_expense + pay_pending_expense (both replay-safe by key)
 *
 * A rectification is rectify_purchase_details: a new version, audited (who, when, why, every field before / after); the backend
 * refuses what would break payments, cheques, Mercado Pago links or fiscal documents. Nothing is computed here.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView } from './db';
import { FISCAL_VACIO, type FiscalForm, type PurchaseFiscalInput } from './fiscal';
import type { PurchaseNatureValue } from './masters';
import { payPendingExpense } from './payables';
import { difiere, setCashPaymentReal } from './cashPaymentReal';
import { registerPurchase, registerPurchaseWithFiscal, type PurchaseRow } from './treasury';

/** The three natures of the form, on the existing internal values (no new nature). */
export const NATURALEZA_GASTO: [PurchaseNatureValue, string][] = [
  ['OPERATING', 'Operativo'], ['REINVESTMENT', 'Reinversión operativa'], ['INVESTMENT', 'Inversión'],
];
export const NATURALEZA_GASTO_LABEL = Object.fromEntries(NATURALEZA_GASTO) as Record<PurchaseNatureValue, string>;

export type EstadoPago = 'PENDIENTE' | 'PAGADO';
export type MedioPago = 'CASH' | 'TRANSFER' | 'MERCADOPAGO';
export const MEDIO_PAGO_LABEL: Record<MedioPago, string> = { CASH: 'Efectivo', TRANSFER: 'Transferencia', MERCADOPAGO: 'Mercado Pago' };

export type RutaGasto =
  | 'FACTURA_PENDIENTE' | 'FACTURA_PAGADA' | 'PROVEEDOR_MP_NO_PERMITIDO'
  | 'SIN_PROVEEDOR_PENDIENTE' | 'SIN_PROVEEDOR_MP' | 'SIN_PROVEEDOR_PAGADO' | 'SIN_PROVEEDOR_PAGADO_DESPUES';

/** Which existing RPC records the expense (see the table above). */
export function rutaGasto(i: { supplierId: string | null; estado: EstadoPago; medio: MedioPago | null; fecha: string; fechaPago: string }): RutaGasto {
  if (i.supplierId) {
    if (i.estado === 'PENDIENTE') return 'FACTURA_PENDIENTE';
    return i.medio === 'MERCADOPAGO' ? 'PROVEEDOR_MP_NO_PERMITIDO' : 'FACTURA_PAGADA';
  }
  if (i.estado === 'PENDIENTE') return 'SIN_PROVEEDOR_PENDIENTE';
  if (i.medio === 'MERCADOPAGO') return 'SIN_PROVEEDOR_MP';
  return i.fechaPago === i.fecha ? 'SIN_PROVEEDOR_PAGADO' : 'SIN_PROVEEDOR_PAGADO_DESPUES';
}

/** The account types a payment method is paid from (the backend checks the same). */
export const cuentaAdmitida = (medio: MedioPago, accountType: string) =>
  (medio === 'CASH' && accountType === 'CASH') || (medio === 'TRANSFER' && accountType === 'BANK_ACCOUNT')
  || (medio === 'MERCADOPAGO' && accountType === 'EXTERNAL_SERVICE');

/** The fiscal document as the casual / pending / paid-supplier RPCs take it (components as typed, direction CREDITO). */
export function fiscalJson(f: PurchaseFiscalInput, extra: { fecha: string; numero?: string | null; cuitEmisor?: string | null; nombreEmisor?: string | null }) {
  return {
    document_type: f.documentType, document_date: extra.fecha, fiscal_period: f.fiscalPeriod, net_amount: f.netAmount, total_amount: f.totalAmount,
    components: f.components.map((c) => ({ ...c, direction: 'CREDITO' })),
    external_number: extra.numero?.trim() || null, issuer_tax_id: extra.cuitEmisor ?? null, issuer_name: extra.nombreEmisor?.trim() || null,
  };
}

export interface NuevoGastoInput {
  concept: string; supplierId: string | null; amountTotal: number; fecha: string; categoryId: string; nature: PurchaseNatureValue;
  estado: EstadoPago; medio: MedioPago | null; accountId: string | null; fechaPago: string;
  invoiceNumber: string | null; fiscal: PurchaseFiscalInput | null; cuitEmisor: string | null; nombreEmisor: string | null;
  idempotencyKey: string;
  /** 0168: paid in cash, what really left the cash when it is not the total (the expense keeps its invoice; the difference is its cost). */
  salioDeCaja?: number | null;
}
type Meta = { storage_path: string; file_name: string; content_type: string; byte_size: number }[];

/** Records the expense through its route, with the already uploaded attachments. */
export async function registrarGasto(client: SupabaseClient, g: NuevoGastoInput, attachments: Meta) {
  const ruta = rutaGasto(g);
  const concept = g.concept.trim();
  const net = g.fiscal ? g.fiscal.netAmount : g.amountTotal;
  const invoice = g.invoiceNumber?.trim() || null;
  const casualFiscal = g.fiscal ? fiscalJson(g.fiscal, { fecha: g.fecha, numero: invoice, cuitEmisor: g.cuitEmisor, nombreEmisor: g.nombreEmisor }) : null;
  const casual = {
    p_economic_date: g.fecha, p_amount_net: net, p_amount_total: g.amountTotal, p_expense_category_id: g.categoryId, p_concept: concept, p_nature: g.nature,
    p_attachments: attachments, p_fiscal: casualFiscal,
  };
  switch (ruta) {
    case 'PROVEEDOR_MP_NO_PERMITIDO':
      throw new Error('PROVEEDOR_MP_NO_PERMITIDO');
    case 'FACTURA_PENDIENTE': {
      const base = { supplierId: g.supplierId!, economicDate: g.fecha, amountNet: net, amountTotal: g.amountTotal, categoryId: g.categoryId, subcategory: concept,
        nature: g.nature, lines: [], attachments, idempotencyKey: g.idempotencyKey, invoiceNumber: invoice };
      return g.fiscal ? registerPurchaseWithFiscal(client, { ...base, fiscal: g.fiscal }) : registerPurchase(client, base);
    }
    case 'FACTURA_PAGADA':
      return callRpc(client, 'register_paid_supplier_purchase', {
        p_supplier_id: g.supplierId, p_economic_date: g.fecha, p_amount_total: g.amountTotal, p_expense_category_id: g.categoryId, p_concept: concept,
        p_nature: g.nature, p_idempotency_key: g.idempotencyKey, p_payment_date: g.fechaPago, p_payment_method: g.medio, p_account_id: g.accountId,
        p_invoice_number: invoice, p_attachments: attachments,
        p_fiscal: g.fiscal ? { document_type: g.fiscal.documentType, fiscal_period: g.fiscal.fiscalPeriod, net_amount: g.fiscal.netAmount,
          total_amount: g.fiscal.totalAmount, components: g.fiscal.components } : null,
      });
    case 'SIN_PROVEEDOR_PENDIENTE':
      return callRpc(client, 'register_pending_expense', { ...casual, p_idempotency_key: g.idempotencyKey, p_origin: 'ERP' });
    case 'SIN_PROVEEDOR_MP':
      return callRpc(client, 'register_casual_purchase_mp_pending', { ...casual, p_idempotency_key: g.idempotencyKey, p_mp_account_id: g.accountId, p_origin: 'ERP' });
    case 'SIN_PROVEEDOR_PAGADO': {
      const r = await callRpc<{ purchase_id: string; payment_operation_id: number }>(client, 'register_casual_purchase',
        { ...casual, p_paid_from_account_id: g.accountId, p_payment_method: g.medio, p_idempotency_key: g.idempotencyKey });
      await salioDeCaja(client, g, Number(r.payment_operation_id));
      return r;
    }
    case 'SIN_PROVEEDOR_PAGADO_DESPUES': {
      const r = await callRpc<{ payable_id: string; purchase_id: string }>(client, 'register_pending_expense', { ...casual, p_idempotency_key: g.idempotencyKey, p_origin: 'ERP' });
      // the purchase id travels with the payment's result (the kg / ingredients of a feed purchase are set on it right after)
      const pago = await payPendingExpense(client, { payableId: r.payable_id, amount: g.amountTotal, effectiveDate: g.fechaPago, accountId: g.accountId!,
        method: g.medio === 'CASH' ? 'CASH' : 'TRANSFER', idempotencyKey: `${g.idempotencyKey}:PAY` });
      await salioDeCaja(client, g, Number(pago.financial_operation_id));
      return { purchase_id: r.purchase_id, ...(pago as object) };
    }
  }
}
/** 0168: what left the cash, recorded against the payment just made (same key: a retry replays it). */
async function salioDeCaja(client: SupabaseClient, g: NuevoGastoInput, operationId: number) {
  if (g.medio !== 'CASH' || g.salioDeCaja == null || !difiere(g.amountTotal, g.salioDeCaja)) return;
  await setCashPaymentReal(client, { operationId, paid: g.salioDeCaja, idempotencyKey: `${g.idempotencyKey}:CAJA` });
}

// ── Editar / Rectificar ──────────────────────────────────────────────────────────────────────────────────────────────────
export interface RectificacionInput {
  purchaseId: string; concept: string; categoryId: string; nature: PurchaseNatureValue; fecha: string; supplierId: string | null;
  invoiceNumber: string | null; amountTotal: number; amountNet: number; reason: string; fiscal: ReturnType<typeof fiscalJson> | null;
}
export function rectificarGasto(client: SupabaseClient, r: RectificacionInput) {
  return callRpc<{ previous_purchase_id: string; new_purchase_id: string; purchase_root_id: string; version_seq: number; supplier_ledger_rebooked: boolean }>(
    client, 'rectify_purchase_details', {
      p_purchase_id: r.purchaseId, p_concept: r.concept.trim(), p_expense_category_id: r.categoryId, p_nature: r.nature, p_economic_date: r.fecha,
      p_supplier_id: r.supplierId, p_invoice_number: r.invoiceNumber?.trim() || null, p_amount_total: r.amountTotal, p_amount_net: r.amountNet,
      p_reason: r.reason.trim(), p_fiscal: r.fiscal,
    });
}

/** What can be corrected in an expense, from its links (the backend decides again; this only explains it before trying). */
export type CampoBloqueable = 'proveedor' | 'fecha' | 'importe' | 'numero';
export interface ReglasEdicion {
  proveedor: boolean; fecha: boolean; importe: boolean; numero: boolean; agregarFactura: boolean; motivos: string[];
  /** caja-mejoras-v2: the short reason shown with a lock next to each locked field (same rules, 0117). */
  porque: Partial<Record<CampoBloqueable, string>>;
}
export function reglasEdicion(g: {
  conProveedor: boolean; pagadoAlRegistrar: boolean; pendienteSinProveedor: boolean; mpVinculado: boolean; asignado: number; conFactura: boolean;
  /** 0124: what a pending expense without supplier has already paid (its amount is free while it is 0). */
  pagadoPendiente?: number;
}): ReglasEdicion {
  const motivos: string[] = [];
  const porque: Partial<Record<CampoBloqueable, string>> = {};
  let proveedor = g.conProveedor; let fecha = true; let importe = true; let numero = g.conProveedor;
  if (!g.conProveedor) {
    if (!g.pendienteSinProveedor) {   // a pending one gets its supplier right in the edit form (assign_payable_to_supplier, 0110)
      motivos.push('Un gasto sin proveedor ya pagado queda sin proveedor.');
      porque.proveedor = 'Un gasto sin proveedor ya pagado queda sin proveedor.';
    }
    if (g.pagadoAlRegistrar) {
      fecha = false; importe = false; motivos.push('Ya está pagado: conserva la fecha y el importe de su pago.');
      porque.fecha = 'Ya está pagado: es la fecha de su pago.'; porque.importe = 'Ya está pagado: es el importe de su pago.';
    }
    if (g.pendienteSinProveedor && (g.pagadoPendiente ?? 0) > 0) {   // 0124: free while nothing is paid
      importe = false; motivos.push('Ya tiene pagos registrados: su importe queda como está.');
      porque.importe = 'Ya tiene pagos registrados.';
    }
    if (g.mpVinculado) { importe = false; motivos.push('Ya está vinculado a su movimiento de Mercado Pago: conserva su importe.'); porque.importe = 'Es el de su movimiento de Mercado Pago.'; }
  } else if (g.asignado > 0) {
    proveedor = false; motivos.push('Tiene pagos o cheques asignados: el proveedor no cambia y el importe no puede bajar de lo asignado.');
    porque.proveedor = 'Tiene pagos o cheques asignados.';
  }
  if (g.conFactura) {
    proveedor = false; importe = false; numero = false;
    motivos.push('Tiene comprobante fiscal: proveedor, importe y número se corrigen con una nota de crédito o débito en Fiscal.');
    porque.proveedor = porque.importe = porque.numero = 'Tiene factura fiscal: se corrige con nota de crédito o débito (Fiscal).';
  }
  return { proveedor, fecha, importe, numero, agregarFactura: !g.conFactura, motivos, porque };
}

/** The expense's links as its row in Cuentas a pagar → Gastos shows them, and how its payment is handled. */
export interface VinculosGasto { pendienteSinProveedor: boolean; mpVinculado: boolean; asignado: number; estadoPago: string; comoPagar: string; pagadoPendiente?: number; payableId?: string }
export const reglasDeCompra = (c: PurchaseRow, v: VinculosGasto): ReglasEdicion => reglasEdicion({
  conProveedor: !!c.supplier_id, pagadoAlRegistrar: !!c.paid_operation_id, pendienteSinProveedor: v.pendienteSinProveedor,
  mpVinculado: v.mpVinculado, asignado: v.asignado, conFactura: !!c.fiscal_document_id, pagadoPendiente: v.pagadoPendiente,
});

/**
 * owner 2026-12-21: a Factura A added to an expense already paid keeps its own total (the invoice as printed, for the Libro IVA) while the
 * expense keeps what was paid; the supplier took the difference as rounding (up to TOPE_REDONDEO_FACTURA). The cost without IVA is what was
 * paid minus the invoice taxes (as carton_purchase / the P&L compute it): neto = pagado − (total factura − neto factura).
 */
export const TOPE_REDONDEO_FACTURA = 5000;
export function netoConRedondeo(pagado: number, factura: { netAmount: number; totalAmount: number }) {
  const c = (n: number) => Math.round(n * 100);
  return { neto: (c(pagado) - (c(factura.totalAmount) - c(factura.netAmount))) / 100, diferencia: (c(factura.totalAmount) - c(pagado)) / 100 };
}

// ── 0124: annul an expense without payments (struck through, audited) ──────
export interface AnulacionRow {
  annulment_id: number; purchase_root_id: string; purchase_id: string; concept: string | null; counterparty: string | null; supplier_id: string | null;
  amount_total: number; economic_date: string; annulled_date: string; reason: string; created_at: string; created_by: string | null; created_by_name: string | null;
}
export function anularGasto(client: SupabaseClient, p: { purchaseId: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; purchase_root_id: string }>(client, 'annul_expense', { p_purchase_id: p.purchaseId, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey });
}
/** 0130: the payment of an expense without supplier (cash / bank) is reversed — the expense is pending again, the money back. */
export function revertirPago(client: SupabaseClient, p: { purchaseId: string; operationId: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; kind: 'AT_REGISTRATION' | 'PAYABLE_PAYMENT'; reversal_operation_id: number }>(client, 'reverse_expense_payment', {
    p_purchase_id: p.purchaseId, p_payment_operation_id: p.operationId, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
/**
 * 0144 (owner 2026-11-30): the date of an expense payment (cash / bank, from the ERP) is changed — reversed on its date and paid again on
 * the new one, in one transaction (the ledger is append-only). The same guards as «Revertir pago»; the new date not after today.
 */
export function cambiarFechaPago(client: SupabaseClient, p: { purchaseId: string; operationId: number; fecha: string; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; new_operation_id: number; old_date: string; new_date: string }>(client, 'change_expense_payment_date', {
    p_purchase_id: p.purchaseId, p_payment_operation_id: p.operationId, p_new_date: p.fecha, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
/**
 * 0175 (owner 2026-12-24): the date / amount of an expense without supplier already paid ONCE in cash or by bank from the ERP — the payment
 * reversed, the expense rectified (a new version, audited) and paid again from the same account, in one transaction; the account moves by
 * the difference. Paid at registration the payment takes the new date too; paid later it keeps its payment date.
 */
export function editarGastoPagado(client: SupabaseClient, p: { purchaseId: string; fecha: string; amount: number; reason: string; idempotencyKey: string }) {
  return callRpc<{ replayed: boolean; edit_id: number; new_operation_id: number }>(client, 'edit_paid_expense', {
    p_purchase_id: p.purchaseId, p_economic_date: p.fecha, p_amount: p.amount, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
  });
}
/** The payment operations already reversed (0130). */
export async function listPagosRevertidos(client: SupabaseClient): Promise<Set<number>> {
  const rows = await readTable<{ payment_operation_id: number }>(client, 'expense_payment_reversal', (q) => q, 'payment_operation_id');
  return new Set(rows.map((r) => Number(r.payment_operation_id)));
}
export async function listAnulaciones(client: SupabaseClient): Promise<AnulacionRow[]> {
  const rows = await readView<AnulacionRow>(client, 'fin_expense_annulments', (q) => q.order('created_at', { ascending: false }).limit(200));
  return rows.map((r) => ({ ...r, amount_total: Number(r.amount_total) }));
}

/** The optional receipt / invoice block of the form (file, number, fiscal data, issuer CUIT without supplier). */
export interface ComprobanteForm { numero: string; archivos: File[]; errorArchivo: unknown; fiscal: FiscalForm; cuitEmisor: string; nombreEmisor: string }
export const COMPROBANTE_VACIO: ComprobanteForm = { numero: '', archivos: [], errorArchivo: null, fiscal: FISCAL_VACIO, cuitEmisor: '', nombreEmisor: '' };

// ── history ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface AuditoriaRow {
  audit_id: number; purchase_root_id: string; purchase_id: string; action: string; before_values: Record<string, unknown> | null;
  after_values: Record<string, unknown> | null; reason: string | null; performed_by: string | null; performed_at: string;
}
export async function listAuditoriaGasto(client: SupabaseClient, rootId: string): Promise<AuditoriaRow[]> {
  return readView<AuditoriaRow>(client, 'fin_purchase_audit', (q) => q.eq('purchase_root_id', rootId).order('performed_at', { ascending: true }).order('audit_id'));
}
export const raizDeCompra = (client: SupabaseClient, purchaseId: string) => callRpc<string>(client, 'purchase_chain_root', { p_purchase: purchaseId });

export const ACCION_AUDITORIA: Record<string, string> = {
  CREATE: 'Registro', RECTIFY: 'Rectificación de importes', RECTIFY_DETAILS: 'Rectificación', RECLASSIFY: 'Reclasificación', LINK_SUPPLIER: 'Vinculado a proveedor',
  SET_PAYMENT_PLAN: 'Plan de pagos', ANNUL_EXPENSE: 'Anulado',
};
const CAMPO: Record<string, string> = {
  concept: 'Concepto', expense_category_id: 'Categoría', nature: 'Naturaleza', economic_date: 'Fecha', supplier_id: 'Proveedor',
  supplier_invoice_number: 'Nº de factura', amount_total: 'Importe', amount_net: 'Neto', fiscal_document_id: 'Comprobante fiscal', counterparty_name: 'Comercio',
};
const igual = (a: unknown, b: unknown) => (a === null || a === undefined ? null : String(a)) === (b === null || b === undefined ? null : String(b))
  || (a !== null && b !== null && a !== undefined && b !== undefined && !Number.isNaN(Number(a)) && Number(a) === Number(b) && String(a).trim() !== '');

/** The fields an audit row changed, labelled; ids are resolved by the caller (categories, suppliers). */
export function cambiosAuditoria(r: Pick<AuditoriaRow, 'before_values' | 'after_values'>): { campo: string; clave: string; antes: unknown; despues: unknown }[] {
  const antes = r.before_values ?? {};
  const despues = r.after_values ?? {};
  return Object.keys(CAMPO).filter((k) => k in despues && !igual(antes[k], despues[k]))
    .map((k) => ({ campo: CAMPO[k], clave: k, antes: antes[k] ?? null, despues: despues[k] ?? null }));
}
