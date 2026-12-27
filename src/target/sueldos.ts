/**
 * Sueldos (0176, owner 2026-12-27): the employee (one per «Sueldo <nombre>» subcategory of «Mano de obra»), its agreed salary from a
 * date, what it owes (advances: money that left; eggs: a sale at the price set each time) and «Pagar sueldo» (the gross is the
 * expense, what is discounted stays in the cash: only the net leaves). Transport only: the backend computes and enforces everything.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable, readView } from './db';

export type Frecuencia = 'SEMANAL' | 'MENSUAL';
export type ConceptoSueldo = 'SUELDO' | 'HORAS_EXTRA' | 'FERIADO' | 'BONO' | 'AGUINALDO';
export const CONCEPTOS_SUELDO: [ConceptoSueldo, string][] = [
  ['SUELDO', 'Sueldo'], ['HORAS_EXTRA', 'Horas extra'], ['FERIADO', 'Feriado'], ['BONO', 'Bono'], ['AGUINALDO', 'Aguinaldo'],
];
export const CONCEPTO_LABEL = Object.fromEntries(CONCEPTOS_SUELDO) as Record<ConceptoSueldo, string>;
export type TipoDeuda = 'ADELANTO' | 'HUEVOS';
export const DEUDA_LABEL: Record<TipoDeuda, string> = { ADELANTO: 'Adelanto', HUEVOS: 'Huevos' };

export interface EmployeeRow { id: string; expense_category_id: string; pay_frequency: Frecuencia }
export interface SalaryRow { id: number; employee_id: string; amount: number; valid_from: string }
export interface DebtRow {
  id: number; employee_id: string; kind: TipoDeuda; business_date: string; amount: number; maples: number | null; unit_price: number | null;
  description: string | null; financial_account_id: string | null; open_amount: number; annulment_id: number | null; annulment_reason: string | null;
}
export interface PayrollLine { concept: ConceptoSueldo; amount: number; detail: string | null }
export interface PayrollDiscount { debt_id: number; kind: TipoDeuda; date: string; amount: number }
export interface PayrollRow {
  id: number; employee_id: string; period_from: string; period_to: string; business_date: string; gross: number; discount_total: number; net: number;
  financial_account_id: string; purchase_id: string; lines: PayrollLine[]; discounts: PayrollDiscount[];
  annulment_id: number | null; annulment_reason: string | null;
}

const num = (v: unknown) => Number(v ?? 0);

export async function listEmployees(client: SupabaseClient): Promise<EmployeeRow[]> {
  return readTable<EmployeeRow>(client, 'employee', (q) => q.order('created_at'), 'id, expense_category_id, pay_frequency');
}
export async function listSalaries(client: SupabaseClient): Promise<SalaryRow[]> {
  const rows = await readTable<SalaryRow>(client, 'employee_salary', (q) => q.order('valid_from', { ascending: false }), 'id, employee_id, amount, valid_from');
  return rows.map((r) => ({ ...r, amount: num(r.amount) }));
}
export async function listDebts(client: SupabaseClient, employeeId: string): Promise<DebtRow[]> {
  const rows = await readView<DebtRow>(client, 'employee_debt_status', (q) => q.eq('employee_id', employeeId).order('business_date', { ascending: false }).order('id', { ascending: false }));
  return rows.map((r) => ({ ...r, amount: num(r.amount), open_amount: num(r.open_amount), maples: r.maples == null ? null : num(r.maples),
    unit_price: r.unit_price == null ? null : num(r.unit_price) }));
}
export async function listPayrolls(client: SupabaseClient, employeeId: string): Promise<PayrollRow[]> {
  const rows = await readView<PayrollRow>(client, 'employee_payroll_status', (q) => q.eq('employee_id', employeeId).order('business_date', { ascending: false }).order('id', { ascending: false }));
  return rows.map((r) => ({ ...r, gross: num(r.gross), discount_total: num(r.discount_total), net: num(r.net),
    lines: (r.lines ?? []).map((l) => ({ ...l, amount: num(l.amount) })), discounts: (r.discounts ?? []).map((d) => ({ ...d, amount: num(d.amount) })) }));
}

/** The salary in force on a date (the latest «desde» on or before it); null when none. */
export function sueldoVigente(salaries: SalaryRow[], employeeId: string, fecha: string): SalaryRow | null {
  return salaries.filter((s) => s.employee_id === employeeId && s.valid_from <= fecha).sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0] ?? null;
}

export const saveEmployee = (client: SupabaseClient, p: { categoryId: string; frequency: Frecuencia; salary: number | null; validFrom: string | null }) =>
  callRpc<{ employee_id: string; created: boolean }>(client, 'employee_save', {
    p_category_id: p.categoryId, p_frequency: p.frequency, p_salary: p.salary, p_valid_from: p.validFrom,
  });

export const registerAdvance = (client: SupabaseClient, p: { employeeId: string; date: string; amount: number; accountId: string; description: string; key: string }) =>
  callRpc<{ debt_id: number; replayed: boolean }>(client, 'employee_advance_register', {
    p_employee_id: p.employeeId, p_date: p.date, p_amount: p.amount, p_account_id: p.accountId, p_description: p.description.trim() || null, p_idempotency_key: p.key,
  });

export const registerEggs = (client: SupabaseClient, p: { employeeId: string; date: string; maples: number; unitPrice: number; description: string; key: string }) =>
  callRpc<{ debt_id: number; replayed: boolean; amount: number }>(client, 'employee_eggs_register', {
    p_employee_id: p.employeeId, p_date: p.date, p_maples: p.maples, p_unit_price: p.unitPrice, p_description: p.description.trim() || null, p_idempotency_key: p.key,
  });

export const annulDebt = (client: SupabaseClient, p: { debtId: number; reason: string; key: string }) =>
  callRpc<{ annulment_id: number; replayed: boolean }>(client, 'employee_debt_annul', { p_debt_id: p.debtId, p_reason: p.reason.trim(), p_idempotency_key: p.key });

export interface PagoSueldoInput {
  employeeId: string; periodFrom: string; periodTo: string; date: string; accountId: string;
  lines: { concept: ConceptoSueldo; amount: number; detail: string | null }[];
  discounts: { debt_id: number; amount: number }[];
  key: string;
}
export const payPayroll = (client: SupabaseClient, p: PagoSueldoInput) =>
  callRpc<{ payroll_id: number; replayed: boolean; gross: number; discount: number; net: number }>(client, 'employee_payroll_pay', {
    p_employee_id: p.employeeId, p_period_from: p.periodFrom, p_period_to: p.periodTo, p_date: p.date, p_account_id: p.accountId,
    p_lines: p.lines, p_discounts: p.discounts, p_idempotency_key: p.key,
  });

export const annulPayroll = (client: SupabaseClient, p: { payrollId: number; reason: string; key: string }) =>
  callRpc<{ annulment_id: number; replayed: boolean }>(client, 'employee_payroll_annul', { p_payroll_id: p.payrollId, p_reason: p.reason.trim(), p_idempotency_key: p.key });

const c2 = (v: number) => Math.round(v * 100) / 100;
/** What the form shows: gross (the lines), discount, net; and whether it can be sent (the backend checks the same). */
export function totalesPago(lines: { amount: number }[], discounts: { amount: number }[]) {
  const bruto = c2(lines.reduce((s, l) => s + (Number.isFinite(l.amount) ? l.amount : 0), 0));
  const descuento = c2(discounts.reduce((s, d) => s + (Number.isFinite(d.amount) ? d.amount : 0), 0));
  return { bruto, descuento, neto: c2(bruto - descuento) };
}
