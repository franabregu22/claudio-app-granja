import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import {
  balanceOn, correctCashOpening, DIAS_SIN_CONTAR, diasEntre, listCashCounts, registerCashCount, type CashCount, type CashOpening,
} from '../../target/cashOpening';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesosCentavos } from '../pedidos/helpers';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from './Modal';

const TREASURY = [['treasury'], ['operations'], ['pnl']];
const useConteos = () => useQuery({ queryKey: ['treasury', 'cash-counts'], queryFn: () => listCashCounts(supabase) });
const conSigno = (v: number) => `${v > 0 ? '+' : ''}${formatoPesosCentavos(v)}`;

/** 0179 (owner 2026-12-29): on the card of a cash account — when it was counted last (a warning after DIAS_SIN_CONTAR days) and «Contar caja». */
export function UltimoConteo({ cuentaId, apertura, onContar }: { cuentaId: string; apertura?: CashOpening; onContar: () => void }) {
  const conteos = useConteos();
  const ultimo = (conteos.data ?? []).find((c) => c.financial_account_id === cuentaId);
  const desde = ultimo?.count_date ?? apertura?.count_date;
  const dias = desde ? diasEntre(desde, getTodayDate()) : null;
  const atrasado = dias === null || dias > DIAS_SIN_CONTAR;
  return (
    <span className="mt-1 block text-[11px]">
      {!conteos.isLoading && !conteos.error && (
        <span className={atrasado ? 'text-red-700' : 'text-[#6B5D45]'}>
          {dias === null ? 'Nunca se contó' : dias === 0 ? 'Contada hoy' : `Contada hace ${dias} día${dias === 1 ? '' : 's'}`}
          {ultimo && ultimo.difference !== 0 && !ultimo.financial_operation_id ? ` · diferencia ${conSigno(ultimo.difference)}` : ''}
          {' · '}
        </span>
      )}
      <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); onContar(); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onContar(); } }}
        className="font-semibold text-[#A8552E] hover:underline">Contar caja</span>
    </span>
  );
}

/**
 * 0179 «Contar caja»: what is in the cash now against the ERP balance. The count is always kept; a difference is only recorded (to look for
 * its cause) or, when the cause was not found, booked today as «Diferencia de caja», outside the P&L. The movements to check are the ones
 * after the last count that matched.
 */
export function ContarCajaModal({ cuenta, onClose }: { cuenta: { id: string; nombre: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const hoy = getTodayDate();
  const saldo = useQuery({ queryKey: ['treasury', 'balance-on', cuenta.id, hoy], queryFn: () => balanceOn(supabase, cuenta.id, hoy), refetchOnMount: 'always' });
  const conteos = useConteos();
  const [monto, setMonto] = useState('');
  const [nota, setNota] = useState('');
  const [registrarDif, setRegistrarDif] = useState(false);
  const [clave] = useState(() => `CONTEO-${crypto.randomUUID()}`);
  const guardar = useMutation({
    mutationFn: () => registerCashCount(supabase, { accountId: cuenta.id, counted: Number(monto), expectedBalance: saldo.data ?? 0, book: registrarDif && dif !== 0, note: nota, idempotencyKey: clave }),
    onSuccess: () => Promise.all(TREASURY.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  const listo = saldo.data !== undefined && !saldo.isFetching;
  const dif = listo && monto !== '' ? Math.round((Number(monto) - (saldo.data ?? 0)) * 100) / 100 : null;
  const historial = (conteos.data ?? []).filter((c) => c.financial_account_id === cuenta.id);
  const coincidio = historial.find((c) => c.difference === 0 || c.financial_operation_id !== null);
  return (
    <Modal titulo={`Contar caja — ${cuenta.nombre}`} onClose={onClose} guardando={guardar.isPending} error={guardar.error ?? saldo.error}
      textoGuardar={registrarDif && dif ? 'Guardar y registrar la diferencia' : 'Guardar conteo'}
      puedeGuardar={dif !== null && Number(monto) >= 0 && (!registrarDif || dif === 0 || nota.trim() !== '')} onSubmit={() => guardar.mutate(undefined, { onSuccess: onClose })}>
      <p className="text-sm text-[#6B5D45]">Saldo en el ERP ahora: <b>{listo ? formatoPesosCentavos(saldo.data ?? 0) : '…'}</b></p>
      <label className={etiqueta}>¿Cuánta plata hay en la caja?<NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} /></label>
      {dif === 0 && <p className="text-sm font-semibold text-green-700">Coincide con el ERP.</p>}
      {dif !== null && dif !== 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm space-y-2">
          <p className="font-semibold text-red-700">{dif > 0 ? `Sobran ${formatoPesosCentavos(dif)}: hay más plata que en el ERP.` : `Faltan ${formatoPesosCentavos(-dif)}: hay menos plata que en el ERP.`}</p>
          <p className="text-xs text-[#6B5D45]">
            {dif > 0 ? 'Buscá un cobro en efectivo sin cargar o un gasto cargado de más.' : 'Buscá un gasto o retiro en efectivo sin cargar, o un cobro cargado como efectivo que entró por otro lado.'}
            {coincidio ? ` La última vez que quedó igual fue el ${formatearFechaLocal(coincidio.count_date)}: revisá los movimientos desde ese día.` : ''}
          </p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={registrarDif} onChange={(e) => setRegistrarDif(e.target.checked)} />
            <span>No encontré la causa: registrarla hoy como «Diferencia de caja». El saldo del ERP queda en {formatoPesosCentavos(Number(monto))}. No va al estado de resultados.</span></label>
        </div>
      )}
      <label className={etiqueta}>{registrarDif && dif ? 'Qué revisaste (obligatorio)' : 'Nota (opcional)'}
        <input type="text" value={nota} onChange={(e) => setNota(e.target.value)} maxLength={300} className={campo} placeholder="Ej.: conteo después de la feria" /></label>
      <Historial filas={historial} />
    </Modal>
  );
}

function Historial({ filas }: { filas: CashCount[] }) {
  if (filas.length === 0) return null;
  return (
    <div className="border-t border-[#EFE8D6] pt-3">
      <p className="text-sm font-medium text-[#3D3424] mb-1">Conteos anteriores</p>
      <ul className="space-y-1 max-h-40 overflow-y-auto text-xs">
        {filas.map((c) => (
          <li key={c.id} className="flex justify-between gap-2" title={c.note ?? undefined}>
            <span className="min-w-0 truncate">{formatearFechaLocal(c.count_date)} · {formatoPesosCentavos(c.counted_amount)}{c.note ? ` · ${c.note}` : ''}</span>
            <span className={`shrink-0 ${c.difference === 0 ? 'text-green-700' : 'text-red-700'}`}>{c.difference === 0 ? 'coincidió' : `${conSigno(c.difference)}${c.financial_operation_id ? ' (registrada)' : ''}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 0179: the opening amount was wrong (the first count stays in the history): the balance of every day from the count date moves by the difference. */
export function CorregirAperturaModal({ apertura, onClose }: { apertura: CashOpening; onClose: () => void }) {
  const qc = useQueryClient();
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `CORRECCION-${crypto.randomUUID()}`);
  const corregir = useMutation({
    mutationFn: () => correctCashOpening(supabase, { accountId: apertura.financial_account_id, amount: Number(monto), reason: motivo, idempotencyKey: clave }),
    onSuccess: () => Promise.all(TREASURY.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  const dif = monto === '' ? null : Math.round((Number(monto) - apertura.counted_amount) * 100) / 100;
  return (
    <Modal titulo="Corregir el saldo inicial" onClose={onClose} textoGuardar="Corregir" guardando={corregir.isPending} error={corregir.error}
      puedeGuardar={dif !== null && dif !== 0 && Number(monto) >= 0 && motivo.trim() !== ''} onSubmit={() => corregir.mutate(undefined, { onSuccess: onClose })}>
      <p className="text-sm text-[#6B5D45]">Saldo inicial al {formatearFechaLocal(apertura.count_date)}: <b>{formatoPesosCentavos(apertura.counted_amount)}</b></p>
      <label className={etiqueta}>Saldo inicial correcto<NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} /></label>
      {dif !== null && dif !== 0 && <p className="text-sm">El saldo de la caja cambia en <b>{conSigno(dif)}</b> desde ese día hasta hoy. No va al estado de resultados.</p>}
      <label className={etiqueta}>Motivo<input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} className={campo} placeholder="Ej.: había $ 60.000 más de lo contado" /></label>
    </Modal>
  );
}
