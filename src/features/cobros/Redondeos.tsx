import { useState } from 'react';
import { roundingFor, type ClientBalance, type ClientRoundingRow } from '../../target/commercial';
import { RESPONSABLE_NO_DISPONIBLE } from '../../target/masters';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { textoRedondeo } from './textoRedondeo';
import { useClientRoundingMutations, useProfileDisplayNames } from '../pedidos/useCommercial';
import { FechaInput } from '../../components/FechaInput';

/** 0162 (owner 2026-12-15): «Redondear saldo» from the client — leaves its balance at zero; no money moves, the P&L is not touched. */
export function RedondearSaldoModal({ cliente, onClose }: { cliente: ClientBalance; onClose: () => void }) {
  const { registrar } = useClientRoundingMutations();
  const [fecha, setFecha] = useState(getTodayDate());
  const [nota, setNota] = useState('');
  const [clave] = useState(() => `RED-${crypto.randomUUID()}`);
  const ajuste = roundingFor(cliente.balance);
  return (
    <Modal titulo={`Redondear saldo — ${cliente.cliente_nombre}`} onClose={onClose} textoGuardar="Redondear"
      puedeGuardar={ajuste !== null && fecha !== ''} guardando={registrar.isPending} error={registrar.error}
      onSubmit={() => ajuste !== null && registrar.mutate({ idempotencyKey: clave, clienteId: cliente.cliente_id, date: fecha, expectedAmount: ajuste, note: nota }, { onSuccess: onClose })}>
      {ajuste === null ? <p className="text-sm text-gray-700">Solo se puede redondear un saldo de hasta $ 5.000.</p> : (
        <p className="text-sm text-gray-700">
          El saldo queda en <b>$ 0</b>. Ajuste de <b>{textoRedondeo(ajuste)}</b>. No mueve dinero ni cambia el estado de resultados.
        </p>
      )}
      <label className={etiqueta}>Fecha<FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} /></label>
      <label className={etiqueta}>Nota (opcional)<input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Redondeo" className={campo} /></label>
    </Modal>
  );
}

function AnularRedondeoModal({ redondeo, onClose }: { redondeo: ClientRoundingRow; onClose: () => void }) {
  const { anular } = useClientRoundingMutations();
  const [motivo, setMotivo] = useState('');
  return (
    <Modal titulo="Anular redondeo" onClose={onClose} textoGuardar="Anular" puedeGuardar={motivo.trim() !== ''} guardando={anular.isPending} error={anular.error}
      onSubmit={() => anular.mutate({ roundingId: redondeo.id, reason: motivo.trim() }, { onSuccess: onClose })}>
      <p className="text-sm text-gray-700">Redondeo del {formatearFechaLocal(redondeo.effective_date)}: {textoRedondeo(redondeo.amount)}. Al anularlo, el saldo del cliente vuelve a como estaba.</p>
      <label className={etiqueta}>Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} /></label>
    </Modal>
  );
}

const TH = 'py-0.5 pr-3 text-left font-normal whitespace-nowrap';
const TD = 'py-0.5 pr-3 align-top whitespace-nowrap text-gray-700';

/** A client's roundings: Fecha | Ajuste | Quién | Nota, with «Anular» while in force; an annulled one stays listed, struck through. */
export function TablaRedondeos({ redondeos }: { redondeos: ClientRoundingRow[] }) {
  const nombres = useProfileDisplayNames().data ?? new Map<string, string>();
  const [anulando, setAnulando] = useState<ClientRoundingRow | null>(null);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr className="text-[#8A7A5C] border-b border-[#E4DCC8]">
          <th className={TH}>Fecha</th><th className={TH}>Ajuste</th><th className={TH}>Quién registró</th><th className="py-0.5 text-left font-normal w-full">Nota</th>
        </tr></thead>
        <tbody>
          {redondeos.map((r) => (
            <tr key={r.id} className="border-b border-[#EFE8D6] last:border-0">
              <td className={TD}>{formatearFechaLocal(r.effective_date)}</td>
              <td className={`${TD} ${r.reversed_at ? 'line-through text-stone-500' : ''}`}>{textoRedondeo(r.amount)}</td>
              <td className={TD}>{(r.created_by && nombres.get(r.created_by)) || RESPONSABLE_NO_DISPONIBLE}</td>
              <td className="py-0.5 text-gray-700">
                {r.note ?? 'Redondeo'}
                {r.reversed_at ? <span className="ml-2 text-stone-500">· Anulado: {r.reversal_reason}</span>
                  : <button type="button" onClick={() => setAnulando(r)} className="ml-2 text-[11px] underline text-red-700">Anular</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {anulando && <AnularRedondeoModal redondeo={anulando} onClose={() => setAnulando(null)} />}
    </div>
  );
}
