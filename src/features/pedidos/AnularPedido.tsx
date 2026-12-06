import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { orderTotal, type OrderRow } from '../../target/commercial';
import { RESPONSABLE_NO_DISPONIBLE } from '../../target/masters';
import { errorMessage } from '../../target/messages';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from './helpers';
import { useOrderMutations, useOrders } from './useCommercial';

export type AccionEntregado = 'anular' | 'pendiente';
const ref = (p: OrderRow) => (p.numero_pedido !== null ? String(p.numero_pedido).padStart(4, '0') : p.id.slice(0, 8));

/**
 * 0151 (owner 2026-12-06): annul a delivered order (a duplicate, say) or send it back to Pendientes (marked delivered by mistake).
 * The reason is required; the database reverses the client-ledger charge and removes an unnumbered Factura A. Nothing is computed here.
 */
export function ModalAccionEntregado({ p, accion, onClose }: { p: OrderRow; accion: AccionEntregado; onClose: () => void }) {
  const m = useOrderMutations();
  const mut = accion === 'anular' ? m.void : m.undeliver;
  const [motivo, setMotivo] = useState('');
  useEffect(() => {   // the mutations are this modal's own (fresh on every open): no stale error to reset
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const total = formatoPesos(orderTotal(p));
  const titulo = accion === 'anular' ? `Anular pedido #${ref(p)}` : `Volver a pendiente el pedido #${ref(p)}`;
  const texto = accion === 'anular'
    ? `El pedido #${ref(p)} de ${p.cliente_nombre} por ${total} deja de contar como venta y se descuenta de su cuenta corriente.`
    : `El pedido #${ref(p)} de ${p.cliente_nombre} vuelve a Pendientes; sus ${total} se descuentan de la cuenta corriente hasta que lo entregues de nuevo.`;
  // one call per open: a second Enter / click before the first answers is ignored (react-query's isPending lags one render)
  const enviado = useRef(false);
  const confirmar = () => {
    if (enviado.current || !motivo.trim()) return;
    enviado.current = true;
    mut.mutate({ orderId: p.id, reason: motivo.trim() }, { onSuccess: onClose, onError: () => { enviado.current = false; } });
  };
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={titulo} onClick={(e) => e.stopPropagation()} className="w-full max-w-md bg-[#FAF6EE] rounded-lg shadow-xl">
        <div className="flex items-center justify-between px-5 py-3 border-b border-[#E4DCC8]">
          <h2 className="text-base font-bold text-[#2C2419]">{titulo}</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar" className="text-[#8A7A5C] hover:text-[#2C2419]"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-5 py-4 space-y-3">
          <p className="text-sm text-[#4A4338]">{texto}</p>
          {p.factura_a && (
            <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded px-2 py-1.5">
              Tiene Factura A: si todavía no tiene número se borra; si ya se emitió en ARCA, primero hay que hacer la nota de crédito.
            </p>
          )}
          <label className="block text-xs font-semibold text-gray-700">Motivo
            <input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200}
              placeholder={accion === 'anular' ? 'Ej.: cargado duplicado' : 'Ej.: se marcó entregado por error'}
              onKeyDown={(e) => { if (e.key === 'Enter') confirmar(); }}
              className="w-full mt-1 px-3 py-2 border border-amber-300 rounded text-sm font-normal" />
          </label>
          {mut.error && <p className="text-sm text-[#A32D2D] bg-[#FCE4E4] border border-[#E4B0B0] rounded px-3 py-2">{errorMessage(mut.error)}</p>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-[#E4DCC8]">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded border border-[#D8CDB0] bg-white text-[#2C2419]">Volver</button>
          <button type="button" onClick={confirmar} disabled={!motivo.trim() || mut.isPending}
            className={`px-4 py-2 text-sm font-semibold rounded text-white disabled:opacity-50 ${accion === 'anular' ? 'bg-[#A32D2D] hover:bg-[#8A2525]' : 'bg-[#A8552E] hover:bg-[#8B4423]'}`}>
            {mut.isPending ? 'Guardando…' : accion === 'anular' ? 'Anular pedido' : 'Volver a pendiente'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Annulled delivered orders (0151): cancelled orders that had a delivery date — who annulled them, when and why. */
export function ListaAnulados() {
  const cancelados = useOrders(['CANCELLED']);
  const anulados = (cancelados.data ?? []).filter((p) => p.delivered_date !== null);
  if (cancelados.error) return <div className="text-sm text-[#A32D2D]">{errorMessage(cancelados.error)}</div>;
  if (anulados.length === 0) return null;
  return (
    <details className="border-t-2 border-[#D8CDB0] pt-6 group">
      <summary className="cursor-pointer text-sm font-bold text-amber-900 uppercase tracking-wide select-none">Anulados — {anulados.length}</summary>
      <div className="mt-3 space-y-2">
        {anulados.map((p) => (
          <div key={p.id} className="bg-white rounded-lg border border-[#E4DCC8] p-3 text-sm">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 flex-1 truncate font-semibold text-[#2C2419]">
                <span className="text-[#8A7A5C] font-medium">#{ref(p)}</span> · {p.cliente_nombre}
                <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide bg-[#FCE4E4] text-[#A32D2D] px-1.5 py-0.5 rounded">Anulado</span>
              </p>
              <span className="shrink-0 text-gray-500 line-through">{formatoPesos(orderTotal(p))}</span>
            </div>
            <p className="text-xs text-gray-500 mt-1 break-words">{p.lineas.map((l) => `${l.cantidad} ${l.producto_nombre}`).join(' · ') || '—'}</p>
            <p className="text-xs text-gray-600 mt-1 break-words">
              Entregado {p.delivered_date ? formatearFechaLocal(p.delivered_date) : '—'} · anuló {p.anulado_por_nombre ?? RESPONSABLE_NO_DISPONIBLE}
              {p.cancelled_date ? ` el ${formatearFechaLocal(p.cancelled_date)}` : ''} · {p.void_reason ?? '—'}
            </p>
          </div>
        ))}
      </div>
    </details>
  );
}
