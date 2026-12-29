/**
 * Phase 27 (F27-G) — P&L and management events over the target schema (ADR-004; Phase 24 views pnl_summary /
 * pnl_line_item, both security_invoker and ADMIN-only through the underlying RLS; RPC 43 register_management_event,
 * ADMIN-only).
 *
 * Every accounting number is the view's: the monthly result lines come from pnl_summary exactly as reported, and the
 * drill-down lists pnl_line_item rows as they are. Nothing here adds, nets or re-classifies amounts.
 * Management events are ADR-004 D9 source decisions: RETIRO (moves money out of a financial account) and
 * RESERVA_INTERNA (moves no money); either can be compensated by a later event of the same type.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView } from './db';
import type { PnlLineValue } from './masters';

/**
 * pnl_summary columns in the order of the statement (0158, owner 2026-12-14), with their display labels: amounts without the
 * recoverable VAT, an expense spread over the months it belongs to, the Ganancias provision and the net result; then what was done
 * with the result (reinversión, retiros, reservas, inversiones). Every number is the view's.
 */
export const PNL_LINES = [
  ['ventas_netas_devengadas', 'Ventas netas (sin IVA)'],
  ['costos_directos', 'Costos directos'],
  ['margen_bruto', 'Margen bruto'],
  ['gastos_estructura', 'Gastos de estructura'],
  ['costos_indirectos', 'Costos indirectos'],
  ['diferencia_caja', 'Diferencia de caja'],   // ADR-016: Feria counted − expected (shortage < 0, overage > 0)
  ['gastos_sin_clasificar', 'Gastos sin clasificar'],   // ADR-025 (0101): paid expenses whose category is still pending (inside the operating result)
  ['resultado_operativo', 'Resultado operativo'],
  ['otros_ingresos_financieros', 'Otros ingresos financieros'],
  ['resultado_antes_de_ganancias', 'Resultado antes de Ganancias'],
  ['impuesto_ganancias', 'Impuesto a las ganancias'],
  ['resultado_neto', 'Resultado neto'],
  ['reinversion', 'Reinversión'],
  ['retiros', 'Retiros'],
  ['reservas_internas', 'Reservas internas'],
  ['inversiones', 'Inversiones'],
] as const;
/**
 * 0164 (owner 2026-12-15): the statement as the owner reads it — appended to pnl_summary. Ventas (facturadas / no facturadas) −
 * costos directos (only the feed consumed and the cartons used) = margen bruto − gastos operativos = resultado operativo; + rendimientos
 * + reinversión = antes de impuestos − reserva de Ganancias = después de impuestos − inversiones − retiros = retenido (every subtotal is the view's).
 */
export const PNL_COLUMNS_0164 = [
  'ventas_facturadas', 'ventas_no_facturadas', 'costos_alimento_cartones', 'margen_bruto_alimento_cartones', 'gastos_operativos',
  'resultado_antes_impuestos', 'reserva_ganancias', 'resultado_despues_impuestos', 'flujo_libre', 'resultado_retenido',
] as const;
/**
 * 0177 (owner 2026-12-27): the statement by line — ventas con IVA − IVA = ventas netas − costo de producción = margen bruto − costos
 * variables = margen de contribución − personal − servicios − mantenimiento − impuestos − otros (− sin ubicar) − amortizaciones =
 * resultado operativo (recurrente) − extraordinarios + rendimientos − cuotas de créditos = resultado antes de impuestos (every one the view's).
 */
export const PNL_COLUMNS_0177 = [
  'ventas_con_iva', 'iva_ventas', 'costo_vendido', 'margen_bruto_cmv', 'costos_variables', 'margen_contribucion', 'personal', 'servicios',
  'mantenimiento', 'impuestos_tasas', 'otros_gastos', 'sin_ubicar', 'amortizaciones', 'resultado_operativo_recurrente', 'extraordinarios',
  'cuotas_creditos', 'resultado_sin_extraordinarios',
] as const;
export type PnlColumn = (typeof PNL_LINES)[number][0] | (typeof PNL_COLUMNS_0164)[number] | (typeof PNL_COLUMNS_0177)[number];
/** 0177: the line of a breakdown row (pnl_breakdown.renglon) — the subcategory lines plus the ones the view decides. */
export type PnlRenglon = PnlLineValue | 'VENTAS' | 'IVA_VENTAS' | 'RENDIMIENTOS' | 'EXTRAORDINARIOS' | 'INVERSIONES' | 'RETIROS' | 'RESERVAS' | 'SIN_UBICAR'
  | 'AMORTIZACIONES';   // 0178: the monthly part of each new flock's cost
/** 0177: what each subcategory line is called (Admin → Categorías and the statement). */
export const PNL_LINE_LABEL: Record<PnlLineValue, string> = {
  COSTO_VENDIDO: 'Costo de producción', VARIABLES: 'Costos variables', PERSONAL: 'Personal', SERVICIOS: 'Servicios',
  MANTENIMIENTO: 'Mantenimiento', IMPUESTOS: 'Impuestos', OTROS: 'Otros gastos', CREDITOS: 'Cuotas de créditos',
};
export type PnlSummaryRow = { period: string } & Record<PnlColumn, number>;
/** The subtotals of the statement (shown emphasised); the others are its components. */
export const PNL_RESULT_LINES: readonly PnlColumn[] = ['margen_bruto', 'resultado_operativo', 'resultado_antes_de_ganancias', 'resultado_neto'];
/** The components of «Gastos de estructura» (shown indented under it). */
export const PNL_STRUCTURE_LINES: readonly PnlColumn[] = ['costos_indirectos', 'diferencia_caja', 'gastos_sin_clasificar'];
/** What was done with the result: below the net result, apart. */
export const PNL_DESTINATION_LINES: readonly PnlColumn[] = ['reinversion', 'retiros', 'reservas_internas', 'inversiones'];
/** Owner 2026-12-14: the first month whose P&L is reliable (earlier months mix rules: not comparable). */
export const PNL_FIRST_RELIABLE = '2026-12-01';

export interface PnlLineItem {
  bucket: string; business_date: string; period: string; signed_amount: number; source_entity_type: string; source_entity_id: string;
  expense_category_id: string | null; nature: string | null; project_id: string | null; description: string | null;
}
export const MANAGEMENT_EVENT_TYPES = ['RETIRO', 'RESERVA_INTERNA'] as const;
export type ManagementEventType = (typeof MANAGEMENT_EVENT_TYPES)[number];
export interface ManagementEventRow {
  /** 0152: an APORTE (aporte de socio) is read here too; it is registered by register_owner_contribution, never by this form */
  id: string; event_type: ManagementEventType | 'APORTE'; effective_date: string; amount: number; compensates_event_id: string | null;
  financial_account_id: string | null; reason: string | null; created_at: string;
}

const num = (v: unknown) => Number(v ?? 0);

/** pnl_summary periods in [fromPeriod, toPeriod] (first days of month), oldest first, values as reported. */
export async function listPnlSummary(client: SupabaseClient, fromPeriod: string, toPeriod: string): Promise<PnlSummaryRow[]> {
  const rows = await readView<Record<string, unknown>>(client, 'pnl_summary',
    (q) => q.gte('period', fromPeriod).lte('period', toPeriod).order('period', { ascending: true }));
  return rows.map((r) => {
    const out = { period: String(r.period) } as PnlSummaryRow;
    for (const [col] of PNL_LINES) out[col] = num(r[col]);
    for (const col of PNL_COLUMNS_0164) out[col] = num(r[col]);
    for (const col of PNL_COLUMNS_0177) out[col] = num(r[col]);
    return out;
  });
}

/** pnl_line_item rows of one period, by bucket then date (the drill-down; rows as reported, never summed here). */
export async function listPnlLineItems(client: SupabaseClient, period: string): Promise<PnlLineItem[]> {
  const rows = await readView<PnlLineItem>(client, 'pnl_line_item',
    (q) => q.eq('period', period).order('bucket').order('business_date'));
  return rows.map((r) => ({ ...r, signed_amount: num(r.signed_amount) }));
}

export async function listManagementEvents(client: SupabaseClient, limit = 100): Promise<ManagementEventRow[]> {
  const rows = await readTable<ManagementEventRow>(client, 'management_event', (q) => q.order('effective_date', { ascending: false }).limit(limit),
    'id, event_type, effective_date, amount, compensates_event_id, financial_account_id, reason, created_at');
  return rows.map((r) => ({ ...r, amount: num(r.amount) }));
}

/** Owner 2026-11-18: how much of each withdrawal was already given back (compensations), by the withdrawal's event id. */
export async function listCompensatedAmounts(client: SupabaseClient): Promise<Map<string, number>> {
  const rows = await readTable<{ compensates_event_id: string; amount: number }>(client, 'management_event',
    (q) => q.not('compensates_event_id', 'is', null), 'compensates_event_id, amount');
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.compensates_event_id, (out.get(r.compensates_event_id) ?? 0) + num(r.amount));
  return out;
}

/**
 * RPC 43 (ADMIN). RETIRO needs the account the money leaves (ACCOUNT_REQUIRED); RESERVA_INTERNA must not have one
 * (ACCOUNT_NOT_ALLOWED); a reason is required; the idempotency key is 1–95 characters.
 */
export function registerManagementEvent(client: SupabaseClient, p: {
  type: ManagementEventType; effectiveDate: string; amount: number; idempotencyKey: string; reason: string;
  accountId?: string | null; compensatesEventId?: string | null;
  /** ADR-024: the optional socio of a Retiro de socios (a Retiros de socios subcategory) */
  socioCategoryId?: string | null;
}) {
  return callRpc<{ management_event_id: string; financial_operation_id: number | null }>(client, 'register_management_event', {
    p_event_type: p.type, p_effective_date: p.effectiveDate, p_amount: p.amount, p_idempotency_key: p.idempotencyKey, p_reason: p.reason,
    p_financial_account_id: p.accountId ?? null, p_compensates_event_id: p.compensatesEventId ?? null, p_socio_category_id: p.socioCategoryId ?? null,
  });
}

/** 0158: the months the P&L spreads an expense over (1 = only its own month), by the root of its version chain. */
export async function getPurchaseAccrualMonths(client: SupabaseClient, rootId: string): Promise<number> {
  const rows = await readTable<{ months: number }>(client, 'purchase_accrual', (q) => q.eq('purchase_root_id', rootId), 'months');
  return rows.length > 0 ? num(rows[0].months) : 1;
}

/** 0158 (ADMIN): spread an expense over `months` months from its own (1 puts it back in its month); 1–60. */
export function setPurchaseAccrual(client: SupabaseClient, p: { purchaseId: string; months: number; reason?: string | null }) {
  return callRpc<{ purchase_root_id: string; months: number }>(client, 'set_purchase_accrual',
    { p_purchase_id: p.purchaseId, p_months: p.months, p_reason: p.reason ?? null });
}

/** 0158: the Ganancias provision rate of the P&L (0.25 = 25 %). */
export async function getIncomeTaxRate(client: SupabaseClient): Promise<number> {
  const rows = await readTable<{ income_tax_rate: number }>(client, 'pnl_setting', (q) => q.limit(1), 'income_tax_rate');
  return rows.length > 0 ? num(rows[0].income_tax_rate) : 0;
}

/** 0158 (ADMIN): change the Ganancias provision rate (0–0.6). */
export function setIncomeTaxRate(client: SupabaseClient, rate: number) {
  return callRpc<{ income_tax_rate: number }>(client, 'set_income_tax_rate', { p_rate: rate });
}

/**
 * 0159: the buckets behind each openable line of the statement (the apertura); «Gastos de estructura» opens its three components.
 * Subtotals (margen bruto, resultados) and the Ganancias provision are not opened: they are the view's arithmetic of other lines.
 */
export const PNL_OPEN: Partial<Record<PnlColumn, readonly string[]>> = {
  ventas_netas_devengadas: ['VENTAS_NETAS'],
  costos_directos: ['COSTOS_DIRECTOS'],
  gastos_estructura: ['COSTOS_INDIRECTOS', 'DIFERENCIA_CAJA', 'GASTOS_SIN_CLASIFICAR'],
  costos_indirectos: ['COSTOS_INDIRECTOS'],
  diferencia_caja: ['DIFERENCIA_CAJA'],
  gastos_sin_clasificar: ['GASTOS_SIN_CLASIFICAR'],
  otros_ingresos_financieros: ['OTROS_INGRESOS_FINANCIEROS'],
  reinversion: ['REINVERSION'],
  retiros: ['RETIROS'],
  reservas_internas: ['RESERVAS_INTERNAS'],
  inversiones: ['INVERSIONES'],
};

/** 0159 pnl_breakdown: one row per month, bucket, group and detail, with its group's total (both computed by the view). */
export interface PnlBreakdownRow { period: string; bucket: string; grupo: string; detalle: string; lines: number; total: number; total_grupo: number; renglon: PnlRenglon }
/** [0177] with `renglones`, only the rows of those lines of the statement (the buckets still narrow them). */
export async function listPnlBreakdown(client: SupabaseClient, period: string, buckets: readonly string[], renglones?: readonly PnlRenglon[]): Promise<PnlBreakdownRow[]> {
  const rows = await readView<PnlBreakdownRow>(client, 'pnl_breakdown',
    (q) => { const base = q.eq('period', period).in('bucket', [...buckets]); return (renglones ? base.in('renglon', [...renglones]) : base).order('grupo').order('detalle'); });
  return rows.map((r) => ({ ...r, lines: num(r.lines), total: num(r.total), total_grupo: num(r.total_grupo) }));
}

/** 0159 pnl_line_detail: the lines of one detail of the breakdown (the leaves), by date. */
export interface PnlDetailLine { business_date: string; signed_amount: number; description: string | null; source_entity_type: string; source_entity_id: string }
export async function listPnlDetailLines(client: SupabaseClient, p: { period: string; bucket: string; grupo: string; detalle: string }): Promise<PnlDetailLine[]> {
  const rows = await readView<PnlDetailLine>(client, 'pnl_line_detail',
    (q) => q.eq('period', p.period).eq('bucket', p.bucket).eq('grupo', p.grupo).eq('detalle', p.detalle).order('business_date').order('signed_amount'),
    'business_date, signed_amount, description, source_entity_type, source_entity_id');
  return rows.map((r) => ({ ...r, signed_amount: num(r.signed_amount) })).filter((l) => !esRedondeoMp(l));
}
/** Owner 2026-12-29: the cents of a Mercado Pago payment (0139) are not a movement to show; they stay in the total (pnl_breakdown.lines neither counts them, 0179). */
export const esRedondeoMp = (l: Pick<PnlDetailLine, 'source_entity_type' | 'signed_amount'>) => l.source_entity_type === 'purchase_mp_rounding' && Math.abs(l.signed_amount) < 1;
/** Owner 2026-12-29: the concept names that the views keep in English, as shown. */
export const nombreConcepto = (detalle: string) => (detalle === 'MP yield' ? 'Rendimiento diario del saldo de Mercado Pago' : detalle);

/** What the owner touched in the statement: only a group, or only a concept, of the line (0179: «Combustible» no longer opens the whole line). */
export interface PnlFiltro { grupo?: string; detalle?: string }

/** 0159 pnl_sales_vat: the IVA of what was collected (MP + banks, 21/121) vs the IVA of the sales invoices of the month. */
export interface PnlSalesVat { period: string; cobrado_mp: number; cobrado_banco: number; iva_cobros: number; iva_facturado: number; iva_sin_facturar: number }
export async function getPnlSalesVat(client: SupabaseClient, period: string): Promise<PnlSalesVat | null> {
  const rows = await readView<PnlSalesVat>(client, 'pnl_sales_vat', (q) => q.eq('period', period));
  if (rows.length === 0) return null;
  const r = rows[0];
  return { period: r.period, cobrado_mp: num(r.cobrado_mp), cobrado_banco: num(r.cobrado_banco), iva_cobros: num(r.iva_cobros),
    iva_facturado: num(r.iva_facturado), iva_sin_facturar: num(r.iva_sin_facturar) };
}

/** 0164: the breakdown of every month in [from, to] (one query for the whole statement; each row's totals are the view's). */
export async function listPnlBreakdownRange(client: SupabaseClient, fromPeriod: string, toPeriod: string): Promise<PnlBreakdownRow[]> {
  const rows = await readView<PnlBreakdownRow>(client, 'pnl_breakdown',
    (q) => q.gte('period', fromPeriod).lte('period', toPeriod).order('period').order('grupo').order('detalle'));
  return rows.map((r) => ({ ...r, lines: num(r.lines), total: num(r.total), total_grupo: num(r.total_grupo) }));
}

