import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { balanceOn, desvioApertura, registerCashOpening, type CashOpening } from '../../target/cashOpening';
import { useSalioDeCajaMutations } from './useSalioDeCaja';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { campo, etiqueta, Modal } from './Modal';
import { CorregirAperturaModal } from './ContarCaja';
import { NumeroInput } from '../../components/NumeroInput';
import { FechaInput } from '../../components/FechaInput';

/** Owner 2026-12-01: Caja chica starts December with the balance the owner sets at the close of November. */
const CIERRE_NOVIEMBRE = '2026-11-30';

/** 0140: the opening of a cash account by a count — shown on its card once recorded, else the way to record it (once per account). */
export function AperturaCaja({ apertura, onRegistrar }: { apertura?: CashOpening; onRegistrar: () => void }) {
  if (apertura) return <AperturaRegistrada apertura={apertura} />;
  return (
    <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); onRegistrar(); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); onRegistrar(); } }}
      className="mt-1 inline-block text-[11px] text-[#A8552E] hover:underline">Fijar saldo inicial</span>
  );
}

/**
 * 0168 (owner 2026-12-17): the opening recorded; when a change dated on or before the count date moved that day's balance (a cash payment
 * reverted afterwards, a movement loaded late), the card says by how much and offers to readjust it: one more adjustment on the count date,
 * outside the P&L, so the account is again what was counted.
 */
function AperturaRegistrada({ apertura }: { apertura: CashOpening }) {
  const saldo = useQuery({ queryKey: ['treasury', 'balance-on', apertura.financial_account_id, apertura.count_date],
    queryFn: () => balanceOn(supabase, apertura.financial_account_id, apertura.count_date) });
  const [abierto, setAbierto] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState(false);   // 0179
  const desvio = saldo.data === undefined ? 0 : desvioApertura(apertura, saldo.data);
  return (
    <>
      <p className="mt-1 text-[11px] text-[#6B5D45]" title={`ERP ${formatoPesos(apertura.erp_balance)} · saldo inicial ${formatoPesos(apertura.counted_amount)} · ajuste ${formatoPesos(apertura.difference)} (fuera de resultados)`}>
        Saldo inicial al {formatearFechaLocal(apertura.count_date)}: {formatoPesos(apertura.counted_amount)}
        {apertura.original_amount !== null && <span title={apertura.correction_reason ?? undefined}> (corregido, se había contado {formatoPesos(apertura.original_amount)})</span>}
        {' · '}<span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setCorrigiendo(true); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setCorrigiendo(true); } }}
          className="text-[#A8552E] hover:underline">Corregir</span></p>
      {desvio !== 0 && (
        <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setAbierto(true); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setAbierto(true); } }}
          className="mt-1 block text-[11px] text-red-700 hover:underline">
          Un cambio con fecha anterior al conteo movió el saldo inicial {desvio > 0 ? '+' : ''}{formatoPesos(desvio)} · Reajustar</span>
      )}
      {/* the portal's React events bubble to the card (a button): a click in the form must not filter by the account */}
      <span onClick={(e) => e.stopPropagation()}>
        {abierto && <ReajusteAperturaModal apertura={apertura} desvio={desvio} saldo={saldo.data ?? 0} onClose={() => setAbierto(false)} />}
        {corrigiendo && <CorregirAperturaModal apertura={apertura} onClose={() => setCorrigiendo(false)} />}
      </span>
    </>
  );
}

function ReajusteAperturaModal({ apertura, desvio, saldo, onClose }: { apertura: CashOpening; desvio: number; saldo: number; onClose: () => void }) {
  const { reajustar } = useSalioDeCajaMutations();
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `REAJUSTE-${crypto.randomUUID()}`);
  return (
    <Modal titulo="Reajustar el saldo inicial" onClose={onClose} textoGuardar="Reajustar" guardando={reajustar.isPending} error={reajustar.error}
      puedeGuardar={motivo.trim() !== ''} onSubmit={() => reajustar.mutate({ accountId: apertura.financial_account_id, reason: motivo, idempotencyKey: clave }, { onSuccess: onClose })}>
      <p className="text-sm text-[#6B5D45]">Contado al {formatearFechaLocal(apertura.count_date)}: <b>{formatoPesos(apertura.counted_amount)}</b>. Saldo del ERP a esa fecha hoy: <b>{formatoPesos(saldo)}</b>.</p>
      <p className="text-sm">Se registra un ajuste de <b>{formatoPesos(-desvio)}</b> el {formatearFechaLocal(apertura.count_date)}, fuera del estado de resultados: la caja vuelve a lo que se contó y su saldo de hoy cambia en ese importe.</p>
      <label className={etiqueta}>Motivo<input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} className={campo} placeholder="Ej.: la cuota del canon se pagó con Mercado Pago, no en efectivo" /></label>
    </Modal>
  );
}

/**
 * 0140 (owner 2026-11-25): the cash counted at the end of a day becomes the opening balance of the account. Owner 2026-12-01: presented
 * as «Fijar saldo inicial» — the owner sets the amount the account starts December with (default date 30/11, the close of November). The ERP balance of that day
 * is shown; the difference is posted once as «Saldo inicial (conteo de caja)» on that date, outside the P&L. Every cash movement up to
 * that day must be recorded first (a later one would move the balance before the opening).
 */
export function ConteoCajaModal({ cuenta, onClose }: { cuenta: { id: string; nombre: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const [fecha, setFecha] = useState(CIERRE_NOVIEMBRE <= getTodayDate() ? CIERRE_NOVIEMBRE : getTodayDate());
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const saldo = useQuery({ queryKey: ['treasury', 'balance-on', cuenta.id, fecha], queryFn: () => balanceOn(supabase, cuenta.id, fecha), enabled: fecha !== '' });
  const registrar = useMutation({
    mutationFn: () => registerCashOpening(supabase, { accountId: cuenta.id, date: fecha, counted: Number(monto), reason: motivo }),
    onSuccess: () => Promise.all([['treasury'], ['operations'], ['pnl']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  const contado = Number(monto);
  const dif = saldo.data !== undefined && monto !== '' ? Math.round((contado - saldo.data) * 100) / 100 : null;
  return (
    <Modal titulo={`Saldo inicial — ${cuenta.nombre}`} onClose={onClose} textoGuardar="Registrar saldo inicial" guardando={registrar.isPending} error={registrar.error ?? saldo.error}
      puedeGuardar={fecha !== '' && monto !== '' && contado >= 0 && saldo.data !== undefined} onSubmit={() => registrar.mutate(undefined, { onSuccess: onClose })}>
      <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1">
        El monto que pongas pasa a ser el saldo de la caja al cierre de esa fecha (con el 30/11, el saldo con el que arranca diciembre). Se fija una sola vez por caja; si estaba mal, después se corrige desde la tarjeta. Los movimientos de efectivo posteriores a esa fecha se cargan normalmente.</p>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Saldo al cierre del día<FechaInput value={fecha} max={getTodayDate()} onChange={(e) => setFecha(e.target.value)} className={campo} /></label>
        <label className={etiqueta}>Saldo inicial<NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} /></label>
      </div>
      <p className="text-sm text-[#6B5D45]">Saldo en el ERP al {fecha ? formatearFechaLocal(fecha) : '—'}: <b>{saldo.data === undefined ? '…' : formatoPesos(saldo.data)}</b></p>
      {dif !== null && (
        <p className={`text-sm ${dif === 0 ? 'text-green-700' : 'text-[#2C2419]'}`}>
          {dif === 0 ? 'Coincide con el ERP: no hace falta ajuste.' : <>Ajuste: <b>{formatoPesos(dif)}</b> — queda como «Saldo inicial», fuera del estado de resultados (no es gasto ni ingreso).</>}</p>
      )}
      <label className={etiqueta}>Nota (opcional)<input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} className={campo} placeholder="Ej.: saldo inicial de diciembre" /></label>
    </Modal>
  );
}
