import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { errorMessage } from '../../target/messages';
import { agregarDiasAFecha, formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from './helpers';
import { inicioSemana, rangosPeriodo, type Periodo } from './periodos';
import { useSalesLines } from './useCommercial';
import { porCliente, porPresentacion, resumenVentas, serieSemanal, variacionPct } from './ventas';
import { FechaInput } from '../../components/FechaInput';

const COLORES = ['#A8552E', '#D4A574', '#8A6A2E', '#6B7A4E', '#C9A27E', '#5C4A32', '#E8D4C0', '#F5E6D3'];
const SEMANAS_PRECIO = 12;
const SEMANAS_UNIDADES = 6;

const entero = (n: number) => n.toLocaleString('es-AR');
const pct = (v: number | null) => (v === null ? '—' : `${v > 0 ? '↑' : v < 0 ? '↓' : ''} ${Math.abs(v).toFixed(1)}%`);
const colorPct = (v: number | null) => (v === null || v === 0 ? 'text-gray-400' : v > 0 ? 'text-green-600' : 'text-red-600');

/**
 * Dashboard → Ventas (owner 2026-12-06): what is sold, of which presentation and at what price. Delivered orders only, by delivery
 * date; every amount is the price the client pays (IVA included on Factura A — report_sales_line, 0151). No costs here.
 */
type Canal = 'TODO' | 'PEDIDOS' | 'FERIA';
const CANALES: [Canal, string][] = [['TODO', 'Todo'], ['PEDIDOS', 'Solo pedidos'], ['FERIA', 'Solo feria']];

export function DashboardVentas() {
  const hoy = getTodayDate();
  const [periodo, setPeriodo] = useState<Periodo>('semana');
  const [desde, setDesde] = useState(agregarDiasAFecha(hoy, -1));
  const [hasta, setHasta] = useState(agregarDiasAFecha(hoy, -1));
  const [canal, setCanal] = useState<Canal>('TODO');   // 0153: pedidos + feria consolidated, or each one alone

  const { actual: rActual, anterior: rAnterior } = rangosPeriodo(periodo, hoy, desde, hasta);
  const rango = (r: { desde: string; hasta: string }) => `${formatearFechaLocal(r.desde)} – ${formatearFechaLocal(r.hasta)}`;
  const lunes = inicioSemana(hoy);
  const desdePrecio = agregarDiasAFecha(lunes, -7 * (SEMANAS_PRECIO - 1));
  const desdeUnidades = agregarDiasAFecha(lunes, -7 * (SEMANAS_UNIDADES - 1));

  const actual = useSalesLines(rActual.desde, rActual.hasta);
  const comparacion = useSalesLines(rAnterior?.desde ?? rActual.desde, rAnterior?.hasta ?? rActual.hasta, rAnterior !== null);
  const semanas = useSalesLines(desdePrecio, hoy);
  const error = actual.error ?? comparacion.error ?? semanas.error;

  const delCanal = <T extends { canal: 'PEDIDO' | 'FERIA' }>(ls: T[]) => (canal === 'TODO' ? ls : ls.filter((l) => l.canal === (canal === 'FERIA' ? 'FERIA' : 'PEDIDO')));
  const lineasActual = delCanal(actual.data ?? []);
  const lineasAnterior = rAnterior ? delCanal(comparacion.data ?? []) : null;
  const a = resumenVentas(lineasActual);
  const b = lineasAnterior ? resumenVentas(lineasAnterior) : null;
  const presentaciones = porPresentacion(lineasActual, lineasAnterior);
  const clientes = porCliente(lineasActual);
  const lineasSemanas = delCanal(semanas.data ?? []);
  const productos = [...new Set(lineasSemanas.map((l) => l.producto_nombre))].sort();
  const color = (p: string) => COLORES[productos.indexOf(p) % COLORES.length];
  const precios = serieSemanal(lineasSemanas, desdePrecio, SEMANAS_PRECIO, 'precio');
  const unidades = serieSemanal(lineasSemanas.filter((l) => l.business_date >= desdeUnidades), desdeUnidades, SEMANAS_UNIDADES, 'unidades');
  const presentacionesCliente = presentaciones.map((p) => p.producto);

  const Tarjeta = ({ label, valor, anterior, x, y }: { label: string; valor: string; anterior: string; x: number; y: number | null }) => {
    const v = y === null ? null : variacionPct(x, y);
    return (
      <div className="bg-white rounded-lg p-4 border border-amber-200">
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-2">{label}</p>
        <p className="text-2xl md:text-3xl font-bold text-amber-900 break-words">{valor}</p>
        <p className="text-xs text-gray-500 mt-1">{y === null ? 'Sin comparación' : `vs ${anterior}`}</p>
        {v !== null && v !== 0 && <p className={`text-sm font-semibold mt-2 ${colorPct(v)}`}>{pct(v)}</p>}
      </div>
    );
  };
  const boton = (p: Periodo, label: string) => (
    <button type="button" onClick={() => setPeriodo(p)} aria-pressed={periodo === p}
      className={`px-4 py-2 text-sm font-medium rounded transition ${periodo === p ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>
      {label}
    </button>
  );
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap';
  const thNum = `${th} text-right`;
  const td = 'px-3 py-2 text-sm text-[#2C2419] whitespace-nowrap';
  const tdNum = `${td} text-right tabular-nums`;

  return (
    <div className="px-4 md:px-6 pb-10 space-y-6">
      <div className="border-t border-[#D8CDB0] pt-6">
        <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Dashboard</p>
        <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Ventas</h1>
        <p className="text-xs text-gray-500 mt-1">Precios con IVA incluido. Solo pedidos entregados, por fecha de entrega.</p>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Período de ventas">
          {boton('semana', 'Semana')}
          {boton('mes', 'Mes')}
          {boton('personalizado', 'Período personalizado')}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Canal de venta">
          {CANALES.map(([c, label]) => (
            <button key={c} type="button" onClick={() => setCanal(c)} aria-pressed={canal === c}
              className={`px-3 py-1.5 text-xs font-medium rounded-full transition ${canal === c ? 'bg-[#2C2419] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>
              {label}
            </button>
          ))}
        </div>
        {periodo === 'personalizado' && (
          <div className="grid grid-cols-2 gap-3 bg-amber-50 rounded-lg p-4 border border-amber-200 max-w-md">
            <label className="text-xs font-semibold text-gray-700">Desde
              <FechaInput value={desde} onChange={(e) => setDesde(e.target.value)} className="w-full px-3 py-2 border border-amber-300 rounded text-sm mt-1" />
            </label>
            <label className="text-xs font-semibold text-gray-700">Hasta
              <FechaInput value={hasta} onChange={(e) => setHasta(e.target.value)} className="w-full px-3 py-2 border border-amber-300 rounded text-sm mt-1" />
            </label>
          </div>
        )}
        <p className="text-[11px] text-gray-400">{rango(rActual)}{rAnterior ? ` · vs ${rango(rAnterior)}` : ''}</p>
      </div>

      {error ? (
        <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-4 py-3 rounded-lg">{errorMessage(error)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tarjeta label="Facturación" valor={formatoPesos(a.facturacion)} anterior={formatoPesos(b?.facturacion)} x={a.facturacion} y={b?.facturacion ?? null} />
            <Tarjeta label="Unidades" valor={entero(a.unidades)} anterior={entero(b?.unidades ?? 0)} x={a.unidades} y={b?.unidades ?? null} />
            <Tarjeta label="Pedidos entregados" valor={entero(a.pedidos)} anterior={entero(b?.pedidos ?? 0)} x={a.pedidos} y={b?.pedidos ?? null} />
            <Tarjeta label="Ticket promedio" valor={formatoPesos(a.ticket)} anterior={formatoPesos(b?.ticket)} x={a.ticket} y={b?.ticket ?? null} />
          </div>

          <div className="bg-white rounded-lg border border-amber-200">
            <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide px-3 pt-3">Por presentación</p>
            {presentaciones.length === 0 ? (
              <p className="text-sm text-gray-500 px-3 py-4">Sin ventas en el período.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead><tr className="border-b border-amber-100">
                    <th className={th}>Presentación</th><th className={thNum}>Unidades</th><th className={thNum}>Facturación</th>
                    <th className={thNum}>Precio prom.</th><th className={thNum}>Mín.</th><th className={thNum}>Máx.</th><th className={thNum}>Var. precio</th>
                  </tr></thead>
                  <tbody>
                    {presentaciones.map((f) => (
                      <tr key={f.producto} className="border-b border-amber-50 last:border-0">
                        <td className={td}><span className="inline-block w-2.5 h-2.5 rounded-sm mr-2 align-middle" style={{ background: color(f.producto) }} />{f.producto}</td>
                        <td className={tdNum}>{entero(f.unidades)}</td>
                        <td className={tdNum}>{formatoPesos(f.facturacion)}</td>
                        <td className={`${tdNum} font-semibold`}>{formatoPesos(f.precioProm)}</td>
                        <td className={tdNum}>{formatoPesos(f.precioMin)}</td>
                        <td className={tdNum}>{formatoPesos(f.precioMax)}</td>
                        <td className={`${tdNum} ${colorPct(f.variacionPrecio)}`}>{pct(f.variacionPrecio)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="border-t border-amber-200 font-semibold">
                    <td className={td}>Total</td><td className={tdNum}>{entero(a.unidades)}</td><td className={tdNum}>{formatoPesos(a.facturacion)}</td>
                    <td className={tdNum} colSpan={4} />
                  </tr></tfoot>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="bg-white rounded-lg p-3 border border-amber-200">
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-3">Precio promedio por semana (últimas {SEMANAS_PRECIO})</p>
              {productos.length === 0 ? <p className="text-sm text-gray-500">Sin ventas en ese lapso.</p> : (
                <ResponsiveContainer width="100%" height={280}>
                  <LineChart data={precios} margin={{ top: 5, right: 10, left: 10, bottom: 5 }}>
                    <CartesianGrid stroke="#F1EADB" vertical={false} />
                    <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} width={70} tickFormatter={(v) => formatoPesos(Number(v))} domain={['auto', 'auto']} />
                    <Tooltip formatter={(v) => (v === null || v === undefined ? '—' : formatoPesos(Number(v)))} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {productos.map((p) => <Line key={p} dataKey={p} stroke={color(p)} strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />)}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="bg-white rounded-lg p-3 border border-amber-200">
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-3">Unidades por semana (últimas {SEMANAS_UNIDADES})</p>
              {productos.length === 0 ? <p className="text-sm text-gray-500">Sin ventas en ese lapso.</p> : (
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart data={unidades} margin={{ top: 5, right: 5, left: 0, bottom: 5 }}>
                    <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
                    <YAxis hide />
                    <Tooltip formatter={(v) => Number(v ?? 0).toLocaleString('es-AR')} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {productos.map((p) => <Bar key={p} dataKey={p} stackId="u" fill={color(p)} />)}
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="bg-white rounded-lg border border-amber-200">
            <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide px-3 pt-3">Por cliente</p>
            {clientes.length === 0 ? (
              <p className="text-sm text-gray-500 px-3 py-4">Sin ventas en el período.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead><tr className="border-b border-amber-100">
                    <th className={th}>Cliente</th><th className={thNum}>Pedidos</th><th className={thNum}>Unidades</th><th className={thNum}>Facturación</th>
                    {presentacionesCliente.map((p) => <th key={p} className={thNum}>{p}</th>)}
                  </tr></thead>
                  <tbody>
                    {clientes.map((c) => (
                      <tr key={c.cliente} className="border-b border-amber-50 last:border-0">
                        <td className={td}>{c.cliente}{c.canal === 'FERIA' && <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded">Feria</span>}</td>
                        <td className={tdNum}>{entero(c.pedidos)}</td>
                        <td className={tdNum}>{entero(c.unidades)}</td>
                        <td className={`${tdNum} font-semibold`}>{formatoPesos(c.facturacion)}</td>
                        {presentacionesCliente.map((p) => <td key={p} className={tdNum}>{c.precioPromPorPresentacion[p] !== undefined ? formatoPesos(c.precioPromPorPresentacion[p]) : '—'}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-[11px] text-gray-400 px-3 pb-3">Las columnas por presentación muestran el precio promedio que pagó cada cliente.</p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
