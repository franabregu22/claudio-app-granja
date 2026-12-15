import { useState } from 'react';
import type { OrderRow } from '../../target/commercial';
import { orderTotal } from '../../target/commercial';
import { errorMessage } from '../../target/messages';
import { getTodayDate } from '../../utils/dateUtils';
import { formatoPesos, momentoEntrega } from './helpers';
import { FechaInput } from '../../components/FechaInput';

/**
 * «Entregar» (owner 2026-12-15): the delivery date is the sale date in the income statement (Caja counts the collection date).
 * Today by default; it can be changed to an earlier day, never a later one. The database checks that the month is open.
 */
export function EntregarPedidoModal({ p, pending, error, onConfirm, onClose }: {
  p: OrderRow; pending: boolean; error: unknown; onConfirm: (deliveredAt: string) => void; onClose: () => void;
}) {
  const hoy = getTodayDate();
  const [fecha, setFecha] = useState(hoy);
  const valida = /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha <= hoy;
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-[#FAF6EE] rounded-xl shadow-xl w-full max-w-sm p-5 space-y-4">
        <div>
          <h2 className="text-lg font-bold text-[#2C2419]">Entregar pedido</h2>
          <p className="text-sm text-[#6B5D45] mt-1">{p.cliente_nombre} · {formatoPesos(orderTotal(p))}</p>
        </div>
        <label className="block text-sm">
          <span className="font-semibold text-[#2C2419]">Fecha de entrega</span>
          <FechaInput value={fecha} max={hoy} onChange={(e) => setFecha(e.target.value)}
            className="mt-1 w-full border border-[#E4DCC8] rounded-lg px-3 py-2 bg-white" />
          <span className="block text-xs text-[#8A7A5C] mt-1">Es la fecha de la venta en el estado de resultados. En Caja cuenta la fecha en que se cobra.</span>
        </label>
        {error ? <p className="text-sm text-red-700">{errorMessage(error)}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-2 text-sm rounded-lg text-[#6B5D45] hover:bg-stone-200">Cancelar</button>
          <button type="button" disabled={!valida || pending} onClick={() => onConfirm(momentoEntrega(fecha, hoy))}
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#3B6D11] disabled:bg-[#B0C85E] text-white">
            {pending ? 'Entregando…' : 'Entregar'}
          </button>
        </div>
      </div>
    </div>
  );
}
