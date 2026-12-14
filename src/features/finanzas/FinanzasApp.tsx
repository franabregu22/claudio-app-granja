import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/useAuth';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import {
  PNL_DESTINATION_LINES, PNL_FIRST_RELIABLE, PNL_LINES, PNL_RESULT_LINES, PNL_STRUCTURE_LINES, getIncomeTaxRate, listPnlLineItems, listPnlSummary,
  setIncomeTaxRate, type ManagementEventRow, type PnlColumn, type PnlSummaryRow,
} from '../../target/pnl';
import { getTodayDate } from '../../utils/dateUtils';
import { useBankTaxPeriods, useExpenseCategories } from '../caja/useTreasury';
import { formatoPesos } from '../pedidos/helpers';
import { EVENTO_LABEL, EventoGestionModal, useManagementEvents } from './EventoGestionModal';
import { TendenciaMeses } from './TendenciaMeses';
import { debitosCreditosPorMes } from '../../target/fiscalLibro';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { usePendingSummary } from '../caja/useMpActivity';
import { mandatoryPending } from '../../target/pendingClassification';
import { MP_CORTE } from '../../target/cashOpening';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesCorto = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]}-${period.slice(2, 4)}`.toUpperCase();
/** First day of the month `n` months before the month of `date` (period selection only). */
const periodoAtras = (date: string, n: number) => {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 - n, 1));
  return d.toISOString().slice(0, 10);
};
const BUCKET: Record<string, string> = {
  VENTAS_NETAS: 'Ventas netas', COSTOS_DIRECTOS: 'Costos directos', COSTOS_INDIRECTOS: 'Costos indirectos', DIFERENCIA_CAJA: 'Diferencia de caja',
  OTROS_INGRESOS_FINANCIEROS: 'Otros ingresos financieros', REINVERSION: 'Reinversión', RETIROS: 'Retiros de socios',
  RESERVAS_INTERNAS: 'Reservas internas', INVERSIONES: 'Inversiones', GASTOS_SIN_CLASIFICAR: 'Gastos sin clasificar',
};
const PNL = ['pnl'];

/**
 * Finanzas (F27-G, ADMIN). The monthly P&L is pnl_summary exactly as reported (ADR-004 cascade); the drill-down lists
 * the month's pnl_line_item rows (never summed here: the bucket totals are the summary's columns). Management events
 * (retiros / reservas internas, ADR-004 D9) are registered only through register_management_event. The monthly trend
 * is the single TendenciaMeses presentation over pnl_summary (P27-D2); the legacy cash-flow formula is retired.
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
  const [detalle, setDetalle] = useState<string | null>(null);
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
              <TablaResultados filas={filas} detalle={detalle} onDetalle={setDetalle} anticipoDe={anticipoDe} />
            )}
            {detalle && <DetalleMes period={detalle} onClose={() => setDetalle(null)} />}
          </section>

          <section>
            <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-3">Tendencia meses</p>
            <TendenciaMeses />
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

const pct = (rate: number) => `${(rate * 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`;

function TablaResultados({ filas, detalle, onDetalle, anticipoDe }: {
  filas: PnlSummaryRow[]; detalle: string | null; onDetalle: (p: string | null) => void; anticipoDe: (period: string) => number;
}) {
  const qc = useQueryClient();
  const tasa = useQuery({ queryKey: [...PNL, 'income-tax-rate'], queryFn: () => getIncomeTaxRate(supabase) });
  const [editarTasa, setEditarTasa] = useState<string | null>(null);
  const guardarTasa = useMutation({
    mutationFn: (rate: number) => setIncomeTaxRate(supabase, rate),
    onSuccess: () => { setEditarTasa(null); return qc.invalidateQueries({ queryKey: PNL }); },
  });
  const noComparable = (period: string) => period < PNL_FIRST_RELIABLE;
  const hayNoComparables = filas.some((f) => noComparable(f.period));
  const tasaNueva = editarTasa === null ? NaN : Number(editarTasa.replace(',', '.')) / 100;
  const fila = (col: PnlColumn, label: string) => {
    const resultado = PNL_RESULT_LINES.includes(col);
    const neto = col === 'resultado_neto';
    const sangria = PNL_STRUCTURE_LINES.includes(col);
    return (
      <tr key={col} className={`border-b border-amber-100 ${neto ? 'bg-amber-100 font-bold text-[#2C2419]' : resultado ? 'bg-amber-50 font-semibold' : ''} ${col === 'gastos_estructura' ? 'font-medium' : ''}`}>
        <td className={`px-3 py-2 text-left whitespace-nowrap ${sangria ? 'pl-7 text-[#6B5D45]' : ''}`}>
          {label}
          {col === 'impuesto_ganancias' && (editarTasa === null ? (
            <>
              {tasa.data !== undefined && ` (${pct(tasa.data)})`}
              <button type="button" onClick={() => setEditarTasa(String((tasa.data ?? 0) * 100))} className="ml-2 text-xs font-normal text-[#A8552E] hover:underline">cambiar</button>
            </>
          ) : (
            <span className="ml-2 inline-flex items-center gap-1 font-normal">
              <input value={editarTasa} onChange={(e) => setEditarTasa(e.target.value)} inputMode="decimal" className="w-14 border border-[#E4DCC8] rounded px-1 py-0.5 text-right" aria-label="Tasa de Ganancias (%)" />%
              <button type="button" disabled={!(tasaNueva >= 0 && tasaNueva <= 0.6) || guardarTasa.isPending} onClick={() => guardarTasa.mutate(tasaNueva)}
                className="text-xs text-[#A8552E] hover:underline disabled:text-gray-400">guardar</button>
              <button type="button" onClick={() => setEditarTasa(null)} className="text-xs text-gray-500 hover:underline">cancelar</button>
            </span>
          ))}
        </td>
        {filas.map((f) => (
          <td key={f.period} className={`px-3 py-2 text-right whitespace-nowrap ${noComparable(f.period) ? 'text-gray-400' : ''} ${resultado && f[col] < 0 ? 'text-red-700' : ''} ${col === 'gastos_sin_clasificar' && f[col] !== 0 ? 'text-amber-800 font-medium' : ''}`}
            title={col === 'gastos_sin_clasificar' && f[col] !== 0 ? 'Egresos ya pagados sin categoría (incluidos en el resultado). Clasificalos en Caja → Movimientos → Por resolver → Gastos sin clasificar.'
              : col === 'impuesto_ganancias' ? 'Provisión: la tasa sobre el resultado del mes si es positivo; no se paga ahora, se separa para la declaración anual.' : undefined}>{formatoPesos(f[col])}</td>
        ))}
      </tr>
    );
  };
  return (
    <>
      <div className="bg-white rounded-lg border border-amber-200 overflow-x-auto">
        <table className="w-full text-xs md:text-sm">
          <thead className="bg-amber-50 border-b border-amber-200 text-amber-900">
            <tr>
              <th className="px-3 py-2 text-left">Concepto</th>
              {filas.map((f) => (
                <th key={f.period} className={`px-3 py-2 text-right ${noComparable(f.period) ? 'text-gray-400' : ''}`}>
                  <button onClick={() => onDetalle(detalle === f.period ? null : f.period)} className="underline decoration-dotted" title="Ver detalle del mes">
                    {mesCorto(f.period)}{noComparable(f.period) ? '*' : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PNL_LINES.filter(([col]) => !PNL_DESTINATION_LINES.includes(col)).map(([col, label]) => fila(col, label))}
            <tr className="text-[#6B5D45] italic border-b border-amber-100" title="No resta del resultado: como PyME, el impuesto a los débitos y créditos se computa al 100 % como pago a cuenta de Ganancias.">
              <td className="px-3 py-2 text-left whitespace-nowrap">Anticipo de Ganancias (imp. débitos y créditos)</td>
              {filas.map((f) => <td key={f.period} className="px-3 py-2 text-right whitespace-nowrap">{formatoPesos(anticipoDe(f.period))}</td>)}
            </tr>
            <tr className="bg-stone-50">
              <td colSpan={filas.length + 1} className="px-3 pt-3 pb-1 text-left text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Destino del resultado</td>
            </tr>
            {PNL_LINES.filter(([col]) => PNL_DESTINATION_LINES.includes(col)).map(([col, label]) => fila(col, label))}
          </tbody>
        </table>
      </div>
      {guardarTasa.error ? <p className="mt-2 text-sm text-red-700">{errorMessage(guardarTasa.error)}</p> : null}
      {hayNoComparables && (
        <p className="mt-2 text-xs text-[#8A7A5C]">* Antes de diciembre 2026 los meses mezclan reglas (insumos como gasto, compras con IVA, gastos de varios meses en uno): no son comparables.</p>
      )}
    </>
  );
}

function DetalleMes({ period, onClose }: { period: string; onClose: () => void }) {
  const items = useQuery({ queryKey: [...PNL, 'items', period], queryFn: () => listPnlLineItems(supabase, period) });
  const categorias = useExpenseCategories();
  const nombreCat = (id: string | null) => (id ? (categorias.data ?? []).find((c) => c.id === id)?.nombre ?? '—' : null);
  const buckets = [...new Set((items.data ?? []).map((i) => i.bucket))];
  return (
    <div className="mt-3 bg-white rounded-lg border border-[#E4DCC8] p-4 text-sm">
      <div className="flex items-center justify-between mb-2">
        <p className="font-semibold text-amber-900">Detalle {mesCorto(period)}</p>
        <button onClick={onClose} className="text-xs text-[#A8552E] hover:underline">Cerrar</button>
      </div>
      {items.isLoading ? <p className="text-gray-500">Cargando…</p> : items.error ? <p className="text-red-700">{errorMessage(items.error)}</p> : buckets.length === 0 ? (
        <p className="text-[#8A7A5C]">Sin movimientos en el mes.</p>
      ) : buckets.map((b) => (
        <div key={b} className="mb-3">
          <p className="text-xs font-semibold text-[#6B5D45] uppercase">{BUCKET[b] ?? b}</p>
          {(items.data ?? []).filter((i) => i.bucket === b).map((i) => (
            <p key={`${i.source_entity_type}-${i.source_entity_id}-${i.business_date}`} className="text-xs text-gray-700">
              {i.business_date} · {i.description ?? i.source_entity_type}{nombreCat(i.expense_category_id) ? ` · ${nombreCat(i.expense_category_id)}` : ''} · {formatoPesos(i.signed_amount)}
            </p>
          ))}
        </div>
      ))}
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
