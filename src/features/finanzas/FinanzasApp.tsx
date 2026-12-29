import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/useAuth';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import { PNL_FIRST_RELIABLE, listPnlSummary, type ManagementEventRow, type PnlFiltro, type PnlRenglon } from '../../target/pnl';
import { getTodayDate } from '../../utils/dateUtils';
import { useBankTaxPeriods } from '../caja/useTreasury';
import { formatoPesos } from '../pedidos/helpers';
import { EVENTO_LABEL, EventoGestionModal, useManagementEvents } from './EventoGestionModal';
import { AperturaResultados } from './AperturaResultados';
import { EstadoResultados } from './EstadoResultados';
import { debitosCreditosPorMes } from '../../target/fiscalLibro';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { usePendingSummary } from '../caja/useMpActivity';
import { mandatoryPending } from '../../target/pendingClassification';
import { MP_CORTE } from '../../target/cashOpening';

/** First day of the month `n` months before the month of `date` (period selection only). */
const periodoAtras = (date: string, n: number) => {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - n, 1));
  return d.toISOString().slice(0, 10);
};
const PNL = ['pnl'];

/**
 * Finanzas (F27-G, ADMIN). The monthly P&L is pnl_summary exactly as reported (ADR-004 cascade). 0159 (owner 2026-12-14): every
 * line with movements opens its apertura (AperturaResultados: groups → details → lines, from pnl_breakdown / pnl_line_detail, never
 * summed here); the monthly trend chart and the flat month detail are gone. Management events (retiros / reservas internas,
 * ADR-004 D9) are registered only through register_management_event.
 */
export function FinanzasApp({ onIrAClasificar, onIrASocios }: { onIrAClasificar?: () => void; onIrASocios?: () => void } = {}) {
  const pendientesMp = usePendingSummary();
  const sinClasificar = pendientesMp.data ? mandatoryPending(pendientesMp.data) : null;
  const { rol } = useAuth();
  const hoy = getTodayDate();
  // owner 2026-12-14: December 2026 is the first reliable month — the default range starts there
  const [meses, setMeses] = useState(0);
  const hasta = periodoAtras(hoy, 0);
  const desde = meses === 0 ? (PNL_FIRST_RELIABLE < hasta ? PNL_FIRST_RELIABLE : hasta) : periodoAtras(hoy, meses - 1);
  const resumen = useQuery({ queryKey: [...PNL, 'summary', desde, hasta], queryFn: () => listPnlSummary(supabase, desde, hasta), enabled: rol === 'ADMIN' });
  const eventos = useManagementEvents();
  // owner 2026-11-26: the debits / credits tax is not an expense — as a PyME 100 % is a payment on account of Ganancias: shown below
  const impDebCred = useBankTaxPeriods();
  const anticipos = debitosCreditosPorMes(impDebCred.data ?? []);
  const anticipoDe = (period: string) => anticipos.find((m) => m.period === period)?.total ?? 0;
  const [apertura, setApertura] = useState<{ titulo: string; buckets: readonly string[]; period: string; renglones?: readonly PnlRenglon[]; filtro?: PnlFiltro } | null>(null);
  const [nuevoEvento, setNuevoEvento] = useState(false);

  if (rol !== 'ADMIN') {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg text-center max-w-sm mx-4">
          <p className="text-lg font-semibold text-gray-800">Acceso restringido</p>
          <p className="text-gray-600 mt-2">Solo un administrador puede acceder a Finanzas.</p>
        </div>
      </div>
    );
  }
  const filas = resumen.data ?? [];
  const error = resumen.error ?? eventos.error;

  return (
    <div className="min-h-screen bg-stone-100 flex justify-center relative">
      <div className="w-full max-w-6xl bg-[#FAF6EE] min-h-screen flex flex-col">
        <header className="px-4 md:px-6 pt-6 pb-4 border-b border-[#E4DCC8] flex items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Granja Santo Tomás</p>
            <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Finanzas</h1>
          </div>
          <select value={meses} onChange={(e) => setMeses(Number(e.target.value))} className="border border-[#E4DCC8] rounded-lg px-3 py-1.5 text-sm bg-white">
            <option value={0}>Desde dic-26</option>
            {[3, 6, 12].map((n) => <option key={n} value={n}>Últimos {n} meses</option>)}
          </select>
        </header>

        <div className="flex-1 overflow-y-auto px-4 md:px-6 pt-6 pb-20 space-y-8">
          {error ? <div className="bg-red-100 border border-red-300 text-red-800 px-3 py-2 rounded text-sm">{errorMessage(error)}</div> : null}

          <section>
            <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-1">Estado de resultados (devengado, sin IVA)</p>
            <p className="text-xs text-[#8A7A5C] mb-3">Cada gasto en el mes al que corresponde; el IVA de las facturas A es crédito fiscal y no está acá. Cuándo se paga (cuotas, cheques) no cambia el mes del gasto.</p>
            {/* owner 2026-11-25: what is not classified is NOT in this statement — said here, with the way to classify it */}
            {sinClasificar && sinClasificar.current > 0 && (
              <button type="button" onClick={onIrAClasificar} disabled={!onIrAClasificar}
                className="mb-3 w-full text-left rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-sm text-orange-900 hover:bg-orange-100">
                <b>Faltan clasificar {sinClasificar.current} salida{sinClasificar.current === 1 ? '' : 's'} de Mercado Pago</b>: no aparecen en este estado de resultados.
                <span className="ml-1 underline">Clasificalas en Caja ›</span>
              </button>
            )}
            {sinClasificar && sinClasificar.historical > 0 && (
              <p className="mb-3 text-xs text-[#8A7A5C]">Las salidas de Mercado Pago sin clasificar anteriores al {formatearFechaLocal(MP_CORTE)} ({sinClasificar.historical}) quedaron cerradas sin detalle (corte): siguen en el saldo, no en resultados.</p>
            )}
            {resumen.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : filas.length === 0 ? (
              <p className="text-sm text-[#8A7A5C]">No hay períodos con resultados en el rango elegido.</p>
            ) : (
              <EstadoResultados filas={filas} onAbrir={(titulo, buckets, period, renglones, filtro) => setApertura({ titulo, buckets, period, renglones, filtro })} anticipoDe={anticipoDe} />
            )}
            {apertura && (
              <AperturaResultados titulo={apertura.titulo} buckets={apertura.buckets} renglones={apertura.renglones} filtro={apertura.filtro} periodos={filas.map((f) => f.period)} inicial={apertura.period}
                onClose={() => setApertura(null)} />
            )}
          </section>

          <section>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Retiros, aportes de socios y reservas internas
                {onIrASocios && <button type="button" onClick={onIrASocios} className="ml-3 normal-case tracking-normal font-medium text-[#A8552E] hover:underline">Ver por socio →</button>}
              </p>
              <details className="relative text-sm">
                <summary className="cursor-pointer text-[#A8552E]">Más acciones</summary>
                <div className="absolute right-0 z-10 mt-1 bg-white border border-[#E4DCC8] rounded-lg shadow p-2 w-56">
                  <button onClick={() => setNuevoEvento(true)} className="w-full text-left px-2 py-1 rounded hover:bg-amber-50">Registrar reserva interna</button>
                  <p className="px-2 pt-1 text-xs text-gray-500">Los retiros de socios se registran en Caja → Más acciones.</p>
                </div>
              </details>
            </div>
            <ListaEventos eventos={eventos.data ?? []} />
          </section>
        </div>
      </div>
      {nuevoEvento && <EventoGestionModal tipo="RESERVA_INTERNA" onClose={() => setNuevoEvento(false)} />}
    </div>
  );
}

function ListaEventos({ eventos }: { eventos: ManagementEventRow[] }) {
  if (eventos.length === 0) return <p className="text-sm text-[#8A7A5C]">Sin retiros, aportes de socios ni reservas registrados.</p>;
  return (
    <div className="space-y-1 text-sm">
      {eventos.map((e) => (
        <p key={e.id} className="text-gray-700">
          {e.effective_date} · <b>{EVENTO_LABEL[e.event_type]}</b>{e.compensates_event_id ? ' (compensación)' : ''} · {formatoPesos(e.amount)}{e.reason ? ` · ${e.reason}` : ''}
        </p>
      ))}
    </div>
  );
}
