import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { FechaInput } from '../../components/FechaInput';
import { NumeroInput } from '../../components/NumeroInput';
import { balanceOn } from '../../target/cashOpening';
import { errorMessage } from '../../target/messages';
import { isMercadoPagoAccount } from '../../target/mpActivity';
import { isMpReserveAccount, mpReserveReturnCandidates, mpReserveUpdatePreview, mpReserveYieldTotal, type MpReserveYield } from '../../target/mpReserve';
import { listMpContributionPaymentIds } from '../../target/socios';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesosCentavos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { campo, etiqueta, Modal } from './Modal';
import { SelectorMovimientoMp, useActividadMp } from './MovimientoMp';
import { useMpReserveMutations, useMpReserveYields } from './useMpActivity';

type Modo = 'VOLVIO' | 'SALDO';

/**
 * 0174 (owner 2026-12-22) — Caja → «Reserva MP»: the Mercado Pago reserve.
 *   · «Volvió de la reserva»: the Mercado Pago inflow that is money back from the reserve (a transfer, not a sale); what comes back above
 *     the reserve's ERP balance is recorded as its yield.
 *   · «Actualizar saldo»: the balance Mercado Pago shows for the reserve on a date; the difference with the ERP is the yield to that date.
 *   · The yields recorded; one from «Actualizar saldo» can be annulled (a wrong balance), one from a return cannot.
 * The pass TO the reserve is chosen in Por revisar («Pasé plata a la reserva»). The yield goes to the P&L, apart from the common MP yield.
 */
export function ReservaMpModal({ onClose }: { onClose: () => void }) {
  const cuentas = useFinancialAccounts();
  const lista = cuentas.data ?? [];
  const reserva = lista.find((a) => isMpReserveAccount(a));
  const mpId = lista.find((a) => isMercadoPagoAccount(a))?.id ?? '';
  const [modo, setModo] = useState<Modo>('VOLVIO');
  const hoy = getTodayDate();
  const [fecha, setFecha] = useState(hoy);
  const [saldoMp, setSaldoMp] = useState('');
  const [movimiento, setMovimiento] = useState('');
  const [clave] = useState(() => `RESERVA-${crypto.randomUUID()}`);   // idempotency of the balance update: one per opened form
  const [hecho, setHecho] = useState<string | null>(null);
  const saldoHoy = useQuery({ queryKey: ['mp-reserve', 'balance', reserva?.id, hoy], queryFn: () => balanceOn(supabase, reserva!.id, hoy), enabled: !!reserva });
  const saldoFecha = useQuery({ queryKey: ['mp-reserve', 'balance', reserva?.id, fecha], queryFn: () => balanceOn(supabase, reserva!.id, fecha),
    enabled: !!reserva && modo === 'SALDO' && fecha !== '' });
  const rendimientos = useMpReserveYields();
  const actividad = useActividadMp(mpId, modo === 'VOLVIO' && mpId !== '');
  const aportes = useQuery({ queryKey: ['socios', 'mp-aportes'], queryFn: () => listMpContributionPaymentIds(supabase), enabled: modo === 'VOLVIO' });
  const candidatos = mpReserveReturnCandidates(actividad.rows, aportes.data ?? new Set());
  const { volver, actualizar } = useMpReserveMutations();

  const previa = saldoFecha.data !== undefined && saldoMp !== '' ? mpReserveUpdatePreview(saldoFecha.data, Number(saldoMp)) : null;
  const puede = !!reserva && (modo === 'VOLVIO' ? candidatos.some((c) => c.sourceId === movimiento)
    : fecha !== '' && fecha <= hoy && saldoMp !== '' && previa?.tipo === 'RENDIMIENTO');
  const guardar = async () => {
    setHecho(null);
    if (modo === 'VOLVIO') {
      const r = await volver.mutateAsync(movimiento);
      setMovimiento('');
      setHecho(r.replayed ? 'Ese ingreso ya estaba registrado como vuelta de la reserva.'
        : `Registrado: volvieron ${formatoPesosCentavos(r.amount)} de la reserva${r.rendimiento ? `, con ${formatoPesosCentavos(r.rendimiento)} de rendimiento` : ''}.`);
    } else {
      await actualizar.mutateAsync({ date: fecha, balance: Number(saldoMp), idempotencyKey: clave });
      onClose();   // the key is one per opened form: another balance is a new form
    }
  };
  const mutacion = modo === 'VOLVIO' ? volver : actualizar;
  const filas = rendimientos.data ?? [];

  return (
    <Modal titulo="Reserva de Mercado Pago" onClose={onClose} onSubmit={() => { void guardar().catch(() => undefined); }} puedeGuardar={puede}
      guardando={mutacion.isPending} error={mutacion.error ?? cuentas.error ?? rendimientos.error ?? (modo === 'VOLVIO' ? actividad.error ?? aportes.error : saldoFecha.error)}
      textoGuardar={modo === 'VOLVIO' ? 'Registrar vuelta' : 'Registrar rendimiento'}>
      {!reserva && !cuentas.isLoading ? <p className="text-sm text-red-700">No existe la cuenta «Mercado Pago – Reserva».</p> : (
        <div className="rounded-lg bg-stone-50 border border-[#E4DCC8] p-3 text-sm">
          <p className="text-[#2C2419]">Saldo en el ERP hoy: <b>{saldoHoy.data === undefined ? '…' : formatoPesosCentavos(saldoHoy.data)}</b></p>
          <p className="text-xs text-[#8A7A5C]">Rendimiento acumulado: {formatoPesosCentavos(mpReserveYieldTotal(filas))}. El pase a la reserva se elige en Por revisar («Pasé plata a la reserva»).</p>
        </div>
      )}
      <div role="radiogroup" aria-label="Qué registrar" className="grid grid-cols-2 gap-2">
        {([['VOLVIO', 'Volvió de la reserva'], ['SALDO', 'Actualizar saldo']] as const).map(([m, t]) => (
          <button key={m} type="button" role="radio" aria-checked={modo === m} onClick={() => { setModo(m); setHecho(null); }}
            className={`px-3 py-2 rounded-lg border text-sm font-medium ${modo === m ? 'border-amber-600 bg-amber-50 text-amber-900' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{t}</button>
        ))}
      </div>
      {modo === 'VOLVIO' ? (
        <>
          <SelectorMovimientoMp titulo="Ingreso de Mercado Pago que volvió de la reserva" candidatos={candidatos} cargando={actividad.cargando || aportes.isLoading}
            value={movimiento} onChange={setMovimiento} />
          <p className="text-xs text-gray-500">Se registra como transferencia de la reserva a Mercado Pago: no es una venta. Si vuelve más de lo que la reserva tiene en el ERP, la diferencia es rendimiento.</p>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <label className={etiqueta}>Fecha
              <FechaInput value={fecha} max={hoy} onChange={(e) => setFecha(e.target.value)} className={campo} />
            </label>
            <label className={etiqueta}>Saldo que muestra Mercado Pago
              <NumeroInput value={saldoMp} min={0} onChange={(e) => setSaldoMp(e.target.value)} className={campo} />
            </label>
          </div>
          {saldoFecha.data !== undefined && (
            <p className="text-xs text-gray-600">
              En el ERP la reserva tiene {formatoPesosCentavos(saldoFecha.data)} al {formatearFechaLocal(fecha)}.
              {previa?.tipo === 'RENDIMIENTO' ? ` Se registran ${formatoPesosCentavos(previa.diferencia)} de rendimiento.`
                : previa?.tipo === 'IGUAL' ? ' Es el mismo saldo: no hay rendimiento.'
                  : previa?.tipo === 'MENOR' ? ' Es menor: primero registrá la vuelta de la reserva que falta.' : ''}
            </p>
          )}
        </>
      )}
      {hecho && <p className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2" role="status">{hecho}</p>}
      <Rendimientos filas={filas} cargando={rendimientos.isLoading} />
    </Modal>
  );
}

function Rendimientos({ filas, cargando }: { filas: MpReserveYield[]; cargando: boolean }) {
  if (cargando) return <p className="text-xs text-gray-500">Cargando rendimientos…</p>;
  if (filas.length === 0) return null;
  return (
    <div className="border-t border-[#EFE8D6] pt-3">
      <p className="text-sm font-medium text-[#3D3424] mb-1">Rendimientos registrados</p>
      <ul className="space-y-1 max-h-48 overflow-y-auto">
        {filas.map((r) => <FilaRendimiento key={r.id} r={r} />)}
      </ul>
    </div>
  );
}

function FilaRendimiento({ r }: { r: MpReserveYield }) {
  const { anular } = useMpReserveMutations();
  const [abierta, setAbierta] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `RESERVA-ANUL-${crypto.randomUUID()}`);
  const origen = r.origin === 'UPDATE' ? `saldo informado ${formatoPesosCentavos(r.reported_balance ?? 0)}` : `vuelta de la reserva (Nº ${r.payment_id})`;
  return (
    <li className="text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={r.annulled ? 'line-through text-gray-400' : 'text-[#2C2419]'}>
          {formatearFechaLocal(r.effective_date)} · <b>{formatoPesosCentavos(r.amount)}</b> · {origen}
        </span>
        {r.annulled ? <span className="text-gray-400">anulado</span>
          : r.origin === 'UPDATE' && !abierta && <button type="button" className="text-red-700 hover:underline" onClick={() => setAbierta(true)}>Anular</button>}
      </div>
      {abierta && !r.annulled && (
        <div className="flex gap-2 mt-1">
          <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo (ej.: saldo mal cargado)" aria-label="Motivo de la anulación"
            className="flex-1 border border-gray-300 rounded px-2 py-1" />
          <button type="button" disabled={motivo.trim() === '' || anular.isPending} className="px-2 py-1 rounded bg-red-700 text-white disabled:opacity-50"
            onClick={() => anular.mutate({ yieldId: r.id, reason: motivo.trim(), idempotencyKey: clave })}>{anular.isPending ? '…' : 'Confirmar'}</button>
          <button type="button" className="px-2 py-1 text-gray-600" onClick={() => setAbierta(false)}>No</button>
        </div>
      )}
      {anular.error ? <p className="text-red-700">{errorMessage(anular.error)}</p> : null}
    </li>
  );
}
