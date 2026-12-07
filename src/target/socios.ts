/**
 * 0152 — Socios: aportes de socio, monthly amount per socio and its accumulated balance (data layer).
 * The server computes every figure (socio_monthly_summary / socio_movements); here only reads, RPC calls and the card summary.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable } from './db';
import type { MpActivityRow, MpCandidate } from './mpActivity';

const reasonOrNull = (r?: string | null) => (r && r.trim() !== '' ? r.trim() : null);

/** One month of one socio (socio_category_id NULL = «Sin socio»: aportes / retiros whose socio is still to be set). */
export interface SocioMonthRow {
  period: string;
  socio_category_id: string | null;
  socio: string;
  allowance: number;
  contributions: number;
  withdrawals: number;
  net: number;
  /** Accumulated balance at the end of the month; NULL for «Sin socio» and for months before the start of the ledger. */
  balance: number | null;
  counted: boolean;
}

export interface SocioMovement {
  event_id: string;
  event_type: 'APORTE' | 'RETIRO';
  effective_date: string;
  /** Signed for the balance: an aporte +, a retiro −. */
  amount: number;
  account: string | null;
  reason: string | null;
  is_compensation: boolean;
  compensated: boolean;
  financial_operation_id: number | null;
}

export interface TarjetaSocio {
  socioId: string | null;
  nombre: string;
  disponible: number | null;
  montoMensual: number;
  /** «Sin socio» only: the amount (aportes + retiros) still to be assigned to a socio; 0 for a socio. */
  pendientes: number;
}

const num = (v: unknown) => Number(v ?? 0);

export async function listSocioMonthlySummary(client: SupabaseClient, from: string, to: string): Promise<SocioMonthRow[]> {
  const rows = await callRpc<SocioMonthRow[]>(client, 'socio_monthly_summary', { p_from: from, p_to: to });
  return (rows ?? []).map((r) => ({
    ...r, allowance: num(r.allowance), contributions: num(r.contributions), withdrawals: num(r.withdrawals), net: num(r.net),
    balance: r.balance === null || r.balance === undefined ? null : Number(r.balance),
  }));
}

export async function listSocioMovements(client: SupabaseClient, socioId: string | null, period: string): Promise<SocioMovement[]> {
  const rows = await callRpc<SocioMovement[]>(client, 'socio_movements', { p_socio_category_id: socioId, p_period: period });
  return (rows ?? []).map((r) => ({ ...r, amount: num(r.amount) }));
}

/** The balance of the last counted month of the socio; null when it has none. */
export function saldoActual(rows: readonly SocioMonthRow[], socioId: string): number | null {
  const own = rows.filter((r) => r.socio_category_id === socioId && r.counted && r.balance !== null);
  if (!own.length) return null;
  return own.reduce((a, b) => (b.period > a.period ? b : a)).balance;
}

/** One card per socio (by name), «Sin socio» last and only when it has movements. */
export function tarjetasSocios(rows: readonly SocioMonthRow[]): TarjetaSocio[] {
  const byId = new Map<string | null, SocioMonthRow[]>();
  for (const r of rows) byId.set(r.socio_category_id, [...(byId.get(r.socio_category_id) ?? []), r]);
  const socios: TarjetaSocio[] = [];
  for (const [id, own] of byId) {
    if (id === null) continue;
    const last = own.reduce((a, b) => (b.period > a.period ? b : a));
    socios.push({ socioId: id, nombre: last.socio, disponible: saldoActual(own, id), montoMensual: last.allowance, pendientes: 0 });
  }
  socios.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  const sin = byId.get(null) ?? [];
  const pendientes = Math.round(sin.reduce((s, r) => s + r.contributions + r.withdrawals, 0) * 100) / 100;
  if (pendientes !== 0) socios.push({ socioId: null, nombre: 'Sin socio', disponible: null, montoMensual: 0, pendientes });
  return socios;
}

export function registerOwnerContribution(client: SupabaseClient, p: {
  accountId: string; amount: number; date: string; reason: string; idempotencyKey: string;
  socioId?: string | null; statementLineId?: number | null; debcredAmount?: number | null;
}) {
  return callRpc<{ event_id: string; financial_operation_id: number; match_id: number | null; debcred_operation_id: number | null; replayed: boolean }>(
    client, 'register_owner_contribution', {
      p_account_id: p.accountId, p_amount: p.amount, p_date: p.date, p_reason: p.reason.trim(), p_idempotency_key: p.idempotencyKey,
      p_socio_category_id: p.socioId ?? null, p_statement_line_id: p.statementLineId ?? null, p_debcred_amount: p.debcredAmount ?? null,
    });
}

export function setContributionSocio(client: SupabaseClient, operationId: number, socioId: string | null, reason?: string | null) {
  return callRpc<{ event_id: string; socio_id: string | null; changed: boolean }>(client, 'set_contribution_socio', {
    p_operation_id: operationId, p_socio_category_id: socioId, p_reason: reasonOrNull(reason),
  });
}

export function annulOwnerContribution(client: SupabaseClient, eventId: string, reason: string) {
  return callRpc<{ event_id: string }>(client, 'annul_owner_contribution', { p_event_id: eventId, p_reason: reason.trim() });
}

export function classifyMpInflowAsContribution(client: SupabaseClient, paymentId: string, reason: string, socioId?: string | null) {
  return callRpc<{ classification_id: number; event_id: string; replayed: boolean; amount: number }>(client, 'mp_classify_inflow_as_contribution', {
    p_payment_id: paymentId, p_reason: reasonOrNull(reason), p_socio_category_id: socioId ?? null,
  });
}

export function setSocioAllowance(client: SupabaseClient, socioId: string, fromPeriod: string, amount: number, reason?: string | null) {
  return callRpc<unknown>(client, 'set_socio_allowance', {
    p_socio_category_id: socioId, p_from_period: fromPeriod, p_amount: amount, p_reason: reasonOrNull(reason),
  });
}

export function setSocioLedgerStart(client: SupabaseClient, period: string, reason?: string | null) {
  return callRpc<unknown>(client, 'set_socio_ledger_start', { p_start_period: period, p_reason: reasonOrNull(reason) });
}

export interface SocioAllowanceRow { socio_category_id: string; from_period: string; amount: number }

/** Every monthly amount (one row per socio and «desde» month), newest first. */
export async function listSocioAllowances(client: SupabaseClient): Promise<SocioAllowanceRow[]> {
  const rows = await readTable<SocioAllowanceRow>(client, 'socio_allowance', (q) => q.order('from_period', { ascending: false }),
    'socio_category_id, from_period, amount');
  return rows.map((r) => ({ ...r, amount: num(r.amount) }));
}

/** The first month that counts for the balance; null when it was never set (every month counts). */
export async function getSocioLedgerStart(client: SupabaseClient): Promise<string | null> {
  const rows = await readTable<{ start_period: string }>(client, 'socio_ledger_start', (q) => q.limit(1), 'start_period');
  return rows[0]?.start_period ?? null;
}

/** The Mercado Pago payments already turned into an aporte (they are not offered again). */
export async function listMpContributionPaymentIds(client: SupabaseClient): Promise<Set<string>> {
  const rows = await readTable<{ payment_id: string }>(client, 'mp_inbound_contribution', (q) => q, 'payment_id');
  return new Set(rows.map((r) => r.payment_id));
}

const MP_INFLOW_COVERAGE = new Set(['COVERED', 'BACKFILL_PROCESSED', 'CLASSIFY_INFLOW']);
/**
 * 0152 — Mercado Pago inflows that can be an aporte: money put into the account by bank transfer (DEBIN / CVU), applied as a collection
 * or still waiting, not already an aporte. The server checks it again (account_fund only, no fee / tax).
 */
export function mpAporteCandidates(rows: readonly MpActivityRow[], usados: ReadonlySet<string>): MpCandidate[] {
  return rows.filter((r) => r.source_id && r.description === 'payment' && (r.net_amount ?? 0) > 0 && MP_INFLOW_COVERAGE.has(r.coverage_status)
    && !usados.has(r.source_id) && (r.payment_method === 'debin_transfer' || r.payment_method === 'cvu' || r.payment_method_type === 'bank_transfer'))
    .map((r) => ({ sourceId: r.source_id as string, date: r.business_date, amount: r.net_amount ?? 0,
      label: `${r.business_date} · Ingreso · $ ${(r.net_amount ?? 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${r.source_id}` }));
}
