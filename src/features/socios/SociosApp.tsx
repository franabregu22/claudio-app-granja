import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { socios } from '../../target/expenseCategories';
import { errorMessage } from '../../target/messages';
import { getSocioLedgerStart, listSocioAllowances, listSocioMonthlySummary, tarjetasSocios, type SocioMonthRow, type TarjetaSocio } from '../../target/socios';
import { getTodayDate } from '../../utils/dateUtils';
import { useAllExpenseSubcategories, useExpenseGroups } from '../caja/useTreasury';
import { formatoPesos } from '../pedidos/helpers';
import { ConfigurarMontosModal } from './ConfigurarMontosModal';
import { MovimientosSocioModal } from './MovimientosSocioModal';
import { claseSaldo, filasTabla, finDeMes, mesDesplazado, nombreMes, rangoPorDefecto, SOCIOS_KEY } from './sociosVista';

/**
 * 0152 — Socios (owner 2026-12-07): how much each socio can still withdraw. Each month adds his amount, his aportes add, his retiros
 * subtract; the balance accumulates from the first month that counts. Every figure is the server's (socio_monthly_summary).
 */
export function SociosApp() {
  const hoy = getTodayDate();
  const mesActual = mesDesplazado(hoy, 0);
  const [rango, setRango] = useState(() => rangoPorDefecto(hoy));
  const [filtro, setFiltro] = useState('');
  const [detalle, setDetalle] = useState<{ socioId: string | null; socio: string; period: string } | null>(null);
  const [configurar, setConfigurar] = useState(false);
  // the cards: everything up to the current month (10 years at most), so the balance is today's and «Sin socio» counts every pending one
  const hastaHoy = useQuery({ queryKey: [...SOCIOS_KEY, 'summary', 'hoy', mesActual],
    queryFn: () => listSocioMonthlySummary(supabase, mesDesplazado(hoy, -119), finDeMes(mesActual)) });
  const tabla = useQuery({ queryKey: [...SOCIOS_KEY, 'summary', rango.desde, rango.hasta],
    queryFn: () => listSocioMonthlySummary(supabase, rango.desde, finDeMes(rango.hasta)), enabled: rango.desde <= rango.hasta });
  const allowances = useQuery({ queryKey: [...SOCIOS_KEY, 'allowances'], queryFn: () => listSocioAllowances(supabase) });
  const inicio = useQuery({ queryKey: [...SOCIOS_KEY, 'start'], queryFn: () => getSocioLedgerStart(supabase) });
  const grupos = useExpenseGroups();
  const subs = useAllExpenseSubcategories();
  const lista = socios(grupos.data ?? [], subs.data ?? []);
  const tarjetas = tarjetasSocios(hastaHoy.data ?? []);
  const filas = filasTabla(tabla.data ?? [], filtro);
  const abrir = (r: SocioMonthRow) => setDetalle({ socioId: r.socio_category_id, socio: r.socio, period: r.period });
  // «Sin socio»: the table filtered to it, from the first month with a movement still to be assigned
  const verSinSocio = () => {
    const meses = (hastaHoy.data ?? []).filter((r) => r.socio_category_id === null && (r.contributions !== 0 || r.withdrawals !== 0)).map((r) => r.period).sort();
    setFiltro('SIN');
    setRango({ desde: meses[0] ?? rango.desde, hasta: mesActual });
  };

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#2C2419]">Socios</h1>
          <p className="text-sm text-[#6B5D45]">Cada mes suma el monto del socio y sus aportes; sus retiros lo descuentan. El saldo se acumula
            {inicio.data ? ` desde ${nombreMes(inicio.data)}` : ''}.</p>
        </div>
        <button type="button" onClick={() => setConfigurar(true)} disabled={!allowances.data || inicio.isLoading}
          className="px-3 py-2 rounded-lg bg-amber-600 text-white text-sm font-medium hover:bg-amber-700 disabled:opacity-50">Configurar montos</button>
      </div>

      {hastaHoy.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
        : hastaHoy.isError ? <p className="text-sm text-red-700">{errorMessage(hastaHoy.error)}</p> : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {tarjetas.map((t) => <Tarjeta key={t.socioId ?? 'sin'} t={t} onAbrir={t.socioId === null ? verSinSocio : () => setDetalle({ socioId: t.socioId, socio: t.nombre, period: mesActual })} />)}
          </div>
        )}

      <section className="bg-white rounded-xl border border-[#E4DCC8] p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-[#6B5D45]">Desde
            <input type="month" value={rango.desde.slice(0, 7)} onChange={(e) => e.target.value && setRango((r) => ({ ...r, desde: `${e.target.value}-01` }))}
              className="block border border-gray-300 rounded px-2 py-1 text-sm" />
          </label>
          <label className="text-xs text-[#6B5D45]">Hasta
            <input type="month" value={rango.hasta.slice(0, 7)} onChange={(e) => e.target.value && setRango((r) => ({ ...r, hasta: `${e.target.value}-01` }))}
              className="block border border-gray-300 rounded px-2 py-1 text-sm" />
          </label>
          <label className="text-xs text-[#6B5D45]">Socio
            <select value={filtro} onChange={(e) => setFiltro(e.target.value)} className="block border border-gray-300 rounded px-2 py-1 text-sm">
              <option value="">Todos</option>
              {lista.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              <option value="SIN">Sin socio</option>
            </select>
          </label>
        </div>
        {rango.desde > rango.hasta ? <p className="text-sm text-red-700">El mes «desde» es posterior al «hasta».</p>
          : tabla.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
            : tabla.isError ? <p className="text-sm text-red-700">{errorMessage(tabla.error)}</p>
              : filas.length === 0 ? <p className="text-sm text-gray-500">Sin movimientos en el rango.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-[#8A7A5C] border-b border-[#E4DCC8]">
                        <th className="py-1 font-normal">Mes</th><th className="py-1 font-normal">Socio</th>
                        <th className="py-1 font-normal text-right">Asignado</th><th className="py-1 font-normal text-right">Aportes</th>
                        <th className="py-1 font-normal text-right">Retiros</th><th className="py-1 font-normal text-right">Neto del mes</th>
                        <th className="py-1 font-normal text-right">Saldo acumulado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filas.map((r) => (
                        <tr key={`${r.period}-${r.socio_category_id ?? 'sin'}`} className={`border-b border-[#EFE8D6] last:border-0 ${r.counted ? '' : 'text-gray-400'}`}>
                          <td className="py-1 whitespace-nowrap capitalize">{nombreMes(r.period)}</td>
                          <td className={`py-1 ${r.socio_category_id === null ? 'text-orange-700 font-medium' : ''}`}>{r.socio}</td>
                          <td className="py-1 text-right tabular-nums">{r.socio_category_id === null ? '—' : formatoPesos(r.allowance)}</td>
                          <td className="py-1 text-right tabular-nums"><Importe valor={r.contributions} onClick={() => abrir(r)} /></td>
                          <td className="py-1 text-right tabular-nums"><Importe valor={r.withdrawals} onClick={() => abrir(r)} /></td>
                          <td className={`py-1 text-right tabular-nums ${claseSaldo(r.net)}`}>{formatoPesos(r.net)}</td>
                          <td className={`py-1 text-right tabular-nums font-semibold ${claseSaldo(r.balance)}`}>
                            {r.balance === null ? (r.counted ? '—' : 'no cuenta') : formatoPesos(r.balance)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
      </section>

      {detalle && <MovimientosSocioModal socioId={detalle.socioId} socioNombre={detalle.socio} period={detalle.period} onClose={() => setDetalle(null)} />}
      {configurar && allowances.data && (
        <ConfigurarMontosModal lista={lista} allowances={allowances.data} inicio={inicio.data ?? null} mesActual={mesActual} onClose={() => setConfigurar(false)} />
      )}
    </div>
  );
}

function Importe({ valor, onClick }: { valor: number; onClick: () => void }) {
  if (valor === 0) return <span className="text-gray-400">—</span>;
  return <button type="button" onClick={onClick} className="underline decoration-dotted hover:text-amber-700">{formatoPesos(valor)}</button>;
}

function Tarjeta({ t, onAbrir }: { t: TarjetaSocio; onAbrir: () => void }) {
  if (t.socioId === null) {
    return (
      <button type="button" onClick={onAbrir} className="text-left rounded-xl border-2 border-orange-300 bg-orange-50 p-4">
        <p className="text-sm font-semibold text-orange-800">Sin socio</p>
        <p className="text-2xl font-bold text-orange-800 tabular-nums">{formatoPesos(Math.abs(t.pendientes))}</p>
        <p className="text-xs text-orange-700">a asignar a un socio · tocá para ver cuáles</p>
      </button>
    );
  }
  return (
    <button type="button" onClick={onAbrir} className="text-left rounded-xl border border-[#E4DCC8] bg-white p-4 shadow-sm">
      <p className="text-sm font-semibold text-[#2C2419]">{t.nombre}</p>
      <p className="text-xs text-[#8A7A5C]">Disponible hoy</p>
      <p className={`text-2xl font-bold tabular-nums ${claseSaldo(t.disponible)}`}>
        {t.disponible === null ? '—' : `${t.disponible < 0 ? '− ' : ''}${formatoPesos(Math.abs(t.disponible))}`}
      </p>
      <p className="text-xs text-[#6B5D45]">{t.montoMensual > 0 ? `${formatoPesos(t.montoMensual)} / mes` : 'sin monto'}</p>
    </button>
  );
}
