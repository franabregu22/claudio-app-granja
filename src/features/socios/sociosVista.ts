/** 0152 — Socios: presentation helpers (pure). The figures come from socio_monthly_summary as they are. */
import type { SocioAllowanceRow, SocioMonthRow } from '../../target/socios';

/** React Query key of every Socios read (invalidated after any change). */
export const SOCIOS_KEY = ['socios'];
/** Query keys an aporte / a manual bank charge changes: balances, operations, reconciliation, Socios, P&L / Finanzas lists. */
export const CLAVES_MOVIMIENTO_SOCIO = [['treasury'], ['operations'], ['bank-reconciliation'], SOCIOS_KEY, ['pnl']];

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** «diciembre 2026» for a first-day-of-month period. */
export const nombreMes = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** First day of the month `n` months away from the month of `date` (negative = before). */
export function mesDesplazado(date: string, n: number): string {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);
}

/** Last day of the month of `period`. */
export const finDeMes = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** Default range: the last 6 months up to the current one. */
export function rangoPorDefecto(hoy: string): { desde: string; hasta: string } {
  return { desde: mesDesplazado(hoy, -5), hasta: mesDesplazado(hoy, 0) };
}

/** Green when the socio still has money to withdraw, red when he withdrew more than his amount. */
export function claseSaldo(n: number | null): string {
  if (n === null) return 'text-gray-500';
  if (n < 0) return 'text-red-700';
  if (n > 0) return 'text-green-700';
  return 'text-gray-700';
}

/** Table rows: newest month first, then socios by name, «Sin socio» last; optional socio filter ('' = all). */
export function filasTabla(rows: readonly SocioMonthRow[], socioFiltro: string): SocioMonthRow[] {
  return rows
    .filter((r) => socioFiltro === '' || (socioFiltro === 'SIN' ? r.socio_category_id === null : r.socio_category_id === socioFiltro))
    .filter((r) => r.socio_category_id !== null || r.contributions !== 0 || r.withdrawals !== 0)
    .sort((a, b) => b.period.localeCompare(a.period)
      || Number(a.socio_category_id === null) - Number(b.socio_category_id === null)
      || a.socio.localeCompare(b.socio, 'es'));
}

/** The amount in force for a socio in a month (latest «desde» not after it); 0 without one. */
export function montoVigente(allowances: readonly SocioAllowanceRow[], socioId: string, period: string): { amount: number; desde: string | null } {
  const v = allowances.filter((a) => a.socio_category_id === socioId && a.from_period <= period)
    .sort((a, b) => b.from_period.localeCompare(a.from_period))[0];
  return v ? { amount: v.amount, desde: v.from_period } : { amount: 0, desde: null };
}
