import { salidaPagable } from '../../target/pendingClassification';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { campo, etiqueta } from './Modal';
import { usePendingPage } from './useMpActivity';

/**
 * Owner 2026-12-17: a pending expense without supplier (or ONE cuota of its plan) paid with Mercado Pago from «Registrar pago» is
 * linked to its real Mercado Pago outflow, never recorded as a separate payment (the outflow would stay unclassified and the money
 * would count twice). The outflow is chosen among the unclassified ones; pay_pending_expense_mp (0165) pays and links it in one step,
 * with the outflow's date and gross amount (never above what is pending).
 */
export function SalidaMpCampo({ maximo, value, onChange }: { maximo: number; value: string; onChange: (sourceId: string) => void }) {
  const q = usePendingPage('current', 0);
  const salidas = (q.data?.rows ?? []).filter((s) => s.direction === 'OUT');
  const pagables = salidas.filter((s) => salidaPagable(s, maximo));
  return (
    <>
      <label className={etiqueta}>Salida de Mercado Pago
        <select value={value} onChange={(e) => onChange(e.target.value)} className={campo} disabled={q.isLoading}>
          <option value="">{q.isLoading ? 'Cargando salidas…' : 'Elegir la salida de Mercado Pago…'}</option>
          {salidas.map((s) => (
            <option key={s.source_id} value={s.source_id} disabled={!salidaPagable(s, maximo)}>
              {formatearFechaLocal(s.business_date)} · {formatoPesos(s.economic_amount)}{s.description ? ` · ${s.description.slice(0, 40)}` : ''}
              {salidaPagable(s, maximo) ? '' : ' (supera lo pendiente)'}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-[#6B5D45]">
        Queda pagado con esa salida y vinculado a ella: con su fecha y su importe, y sus comisiones aparte. La salida deja de estar «sin clasificar».
      </p>
      {!q.isLoading && pagables.length === 0 && (
        <p className="text-xs text-red-700">
          No hay salidas de Mercado Pago sin clasificar de hasta {formatoPesos(maximo)}. Si pagaste más (por ejemplo, intereses), primero subí el importe
          con el lápiz de la cuota en Cuentas a pagar.
        </p>
      )}
    </>
  );
}
