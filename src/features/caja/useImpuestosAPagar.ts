import { estadoCuotas, filasImpuestos, type CuotaEstado, type ObligationRow } from '../../target/fiscal';
import type { PayableDueRow } from '../../target/paymentPlan';
import { useFiscalPayments, useObligations } from '../feria/useFeriaFiscal';

/**
 * Owner 2026-12-14: the tax obligations of Fiscal still to pay, as Cuentas a pagar rows (Vencimientos and Calendario). Fiscal is ADMIN
 * only (RLS): for another role the read fails and the list simply has no taxes.
 */
export function useImpuestosAPagar(): { filas: PayableDueRow[]; obligacion: (id: string) => ObligationRow | undefined; cuota: (o: ObligationRow, id: string | null) => CuotaEstado | undefined } {
  const obligaciones = useObligations();
  const pagos = useFiscalPayments();
  const listas = obligaciones.data && pagos.data;
  return {
    filas: listas ? filasImpuestos(obligaciones.data!, pagos.data!) : [],
    obligacion: (id) => obligaciones.data?.find((o) => o.id === id),
    cuota: (o, id) => (id ? estadoCuotas(o, pagos.data ?? []).find((c) => c.id === id) : undefined),
  };
}
export const useFilasImpuestos = () => useImpuestosAPagar().filas;
