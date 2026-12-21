import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { errorMessage } from '../../target/messages';
import type { ProductRow } from '../../target/masters';
import { agregarDiasAFecha, formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { useMasterList } from '../admin/useMasters';
import { CalendarioRango } from '../production/CalendarioRango';
import { formatoPesos } from './helpers';
import { inicioSemana, rangosPeriodo, type Periodo } from './periodos';
import { useSalesLines } from './useCommercial';
import {
  huevosPorUnidad, porCliente, porFeria, porPresentacion, porTipo, precioMapleSemanal, preciosHuevo, resumenVentas, serieSemanal, tiposPorPedido,
  variacionPct, ventasSemanales, type Huevos, type TipoVenta,
} from './ventas';

const COLORES = ['#A8552E', '#D4A574', '#8A6A2E', '#6B7A4E', '#C9A27E', '#5C4A32', '#E8D4C0', '#F5E6D3'];
const SEMANAS = 12;

const entero = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
const pct = (v: number | null) => (v === null ? '—' : `${v > 0 ? '↑' : v < 0 ? '↓' : ''} ${Math.abs(v).toFixed(1)}%`);
const colorPct = (v: number | null) => (v === null || v === 0 ? 'text-gray-400' : v > 0 ? 'text-green-600' : 'text-red-600');

type Canal = 'TODO' | 'PEDIDOS' | 'FERIA';
const CANALES: [Canal, string][] = [['TODO', 'Todo'], ['PEDIDOS', 'Pedidos'], ['FERIA', 'Feria']];
type Tipo = 'TODO' | TipoVenta;
const TIPOS: [Tipo, string][] = [['TODO', 'Mayorista y minorista'], ['MAYORISTA', 'Mayorista'], ['MINORISTA', 'Minorista']];
const TIPO_LABEL: Record<TipoVenta, string> = { MAYORISTA: 'Mayorista', MINORISTA: 'Minorista' };

/**
 * Dashboard → Ventas (owner 2026-12-06; v2 2026-12-21): what is sold, to whom and at what price — delivered orders and ferias, by delivery
 * date, every amount the price the client pays (IVA included: report_sales_line, 0151). Filters as Producción (this week / this month /
 * a range, against the previous one) plus channel, wholesale / retail (ventas.ts tiposPorPedido) and presentation. No costs here.
 */
export function DashboardVentas() {
  const hoy = getTodayDate();
  const ayer = agregarDiasAFecha(hoy, -1);
  const [periodo, setPeriodo] = useState<Periodo>('semana');
  const [rangoP, setRangoP] = useState({ desde: agregarDiasAFecha(ayer, -6), hasta: ayer });
  const [eligiendo, setEligiendo] = useState(false);
  const [canal, setCanal] = useState<Canal>('TODO');
  const [tipo, setTipo] = useState<Tipo>('TODO');
  const [producto, setProducto] = useState('');   // '' = every presentation

  const { actual: rActual, anterior: rAnterior } = rangosPeriodo(periodo, hoy, rangoP.desde, rangoP.hasta);
  const rango = (r: { desde: string; hasta: string }) => `${formatearFechaLocal(r.desde)} – ${formatearFechaLocal(r.hasta)}`;
  const desdeSemanas = agregarDiasAFecha(inicioSemana(hoy), -7 * (SEMANAS - 1));

  const actual = useSalesLines(rActual.desde, rActual.hasta);
  const comparacion = useSalesLines(rAnterior?.desde ?? rActual.desde, rAnterior?.hasta ?? rActual.hasta, rAnterior !== null);
  const semanas = useSalesLines(desdeSemanas, hoy);
  const productos = useMasterList<ProductRow>('products');
  const error = actual.error ?? comparacion.error ?? semanas.error ?? productos.error;

  const huevos: Huevos = new Map((productos.data ?? []).map((p) => [p.id, huevosPorUnidad(p)]));
  const conHuevos = (productos.data ?? []).filter((p) => huevosPorUnidad(p) > 0).sort((x, y) => x.nombre.localeCompare(y.nombre));
  // wholesale / retail is decided on the WHOLE order (every line), before the presentation filter
  const filtrar = (ls: typeof actual.data) => {
    const todas = ls ?? [];
    const tipos = tiposPorPedido(todas, huevos);
    const lineas = todas.filter((l) => (canal === 'TODO' || l.canal === (canal === 'FERIA' ? 'FERIA' : 'PEDIDO'))
      && (tipo === 'TODO' || tipos.get(l.pedido_id) === tipo) && (producto === '' || l.producto_id === producto));
    return { lineas, tipos };
  };
  const A = filtrar(actual.data);
  const B = rAnterior ? filtrar(comparacion.data) : null;
  const S = filtrar(semanas.data);
  const a = resumenVentas(A.lineas);
  const b = B ? resumenVentas(B.lineas) : null;
  const ha = preciosHuevo(A.lineas, huevos);
  const hb = B ? preciosHuevo(B.lineas, huevos) : null;
  const presentaciones = porPresentacion(A.lineas, B?.lineas ?? null);
  const clientes = porCliente(A.lineas);
  const tiposFilas = porTipo(A.lineas, huevos, A.tipos);
  const ferias = porFeria(A.lineas, huevos);
  const nombres = [...new Set(S.lineas.map((l) => l.producto_nombre))].sort();
  const color = (p: string) => COLORES[nombres.indexOf(p) % COLORES.length];
  const precios = serieSemanal(S.lineas, desdeSemanas, SEMANAS, 'precio');
  const valorizadas = ventasSemanales(S.lineas, desdeSemanas, SEMANAS);
  const porMayorista = precioMapleSemanal(S.lineas, huevos, desdeSemanas, SEMANAS, (l) => TIPO_LABEL[S.tipos.get(l.pedido_id) ?? 'MINORISTA'], ['Mayorista', 'Minorista']);
  const presentacionesCliente = presentaciones.map((p) => p.producto);

  const Tarjeta = ({ label, valor, anterior, x, y, nota }: { label: string; valor: string; anterior: string; x: number; y: number | null; nota?: string }) => {
    const v = y === null || y === 0 ? null : variacionPct(x, y);
    return (
      <div className="bg-white rounded-lg p-4 border border-amber-200">
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-2">{label}</p>
        <p className="text-2xl md:text-3xl font-bold text-amber-900 break-words">{valor}</p>
        <p className="text-xs text-gray-500 mt-1">{y === null ? 'Sin comparación' : `vs ${anterior}`}</p>
        {v !== null && v !== 0 && <p className={`text-sm font-semibold mt-2 ${colorPct(v)}`}>{pct(v)}</p>}
        {nota && <p className="text-[11px] text-gray-400 mt-1">{nota}</p>}
      </div>
    );
  };
  const botonClase = (activo: boolean) => `px-4 py-2 text-sm font-medium rounded transition ${activo ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`;
  const chip = (activo: boolean) => `px-3 py-1.5 text-xs font-medium rounded-full transition ${activo ? 'bg-[#2C2419] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`;
  const esRango = periodo === 'personalizado';
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap';
  const thNum = `${th} text-right`;
  const td = 'px-3 py-2 text-sm text-[#2C2419] whitespace-nowrap';
  const tdNum = `${td} text-right tabular-nums`;
  const caja = 'bg-white rounded-lg border border-amber-200';
  const titulo = 'text-xs font-semibold text-gray-600 uppercase tracking-wide';

  return (
    <div className="px-4 md:px-6 pt-6 pb-10 space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Dashboard</p>
        <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Ventas</h1>
        <p className="text-xs text-gray-500 mt-1">Precios con IVA (lo que paga el cliente). Pedidos entregados y ferias, por fecha de entrega.</p>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Período de ventas">
          <button type="button" onClick={() => setPeriodo('semana')} aria-pressed={periodo === 'semana'} className={botonClase(periodo === 'semana')}>Esta semana</button>
          <button type="button" onClick={() => setPeriodo('mes')} aria-pressed={periodo === 'mes'} className={botonClase(periodo === 'mes')}>Este mes</button>
          <button type="button" onClick={() => { setPeriodo('personalizado'); setEligiendo(true); }} aria-pressed={esRango} className={botonClase(esRango)}>
            {esRango ? `${rango(rActual)} ▾` : 'Período personalizado'}
          </button>
        </div>
        {esRango && eligiendo && (
          <CalendarioRango desde={rangoP.desde} hasta={rangoP.hasta} max={hoy} onAplicar={(desde, hasta) => { setRangoP({ desde, hasta }); setEligiendo(false); }} />
        )}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Canal de venta">
          {CANALES.map(([c, label]) => <button key={c} type="button" onClick={() => setCanal(c)} aria-pressed={canal === c} className={chip(canal === c)}>{label}</button>)}
          <span className="w-px bg-[#D8CDB0] mx-1" />
          {TIPOS.map(([t, label]) => <button key={t} type="button" onClick={() => setTipo(t)} aria-pressed={tipo === t} className={chip(tipo === t)}>{label}</button>)}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Presentación">
          <button type="button" onClick={() => setProducto('')} aria-pressed={producto === ''} className={chip(producto === '')}>Todas las presentaciones</button>
          {conHuevos.map((p) => <button key={p.id} type="button" onClick={() => setProducto(p.id)} aria-pressed={producto === p.id} className={chip(producto === p.id)}>{p.nombre}</button>)}
        </div>
        <p className="text-[11px] text-gray-400">{rango(rActual)}{rAnterior ? ` · vs ${rango(rAnterior)}` : ''} · Mayorista: venta de feria a un cliente, o un pedido de 180 huevos o más (6 maples); minorista: el público de la feria y los pedidos chicos.</p>
      </div>

      {error ? (
        <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-4 py-3 rounded-lg">{errorMessage(error)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            <Tarjeta label="Facturación" valor={formatoPesos(a.facturacion)} anterior={formatoPesos(b?.facturacion)} x={a.facturacion} y={b?.facturacion ?? null} />
            <Tarjeta label="Maples vendidos" valor={entero(ha.maples)} anterior={entero(hb?.maples ?? 0)} x={ha.maples} y={hb?.maples ?? null} nota="la docena cuenta 12 huevos" />
            <Tarjeta label="Precio prom. maple" valor={formatoPesos(ha.precioMaple)} anterior={formatoPesos(hb?.precioMaple)} x={ha.precioMaple} y={hb?.precioMaple ?? null} />
            <Tarjeta label="Precio prom. caja 180" valor={formatoPesos(ha.precioCaja)} anterior={formatoPesos(hb?.precioCaja)} x={ha.precioCaja} y={hb?.precioCaja ?? null} nota="precio por huevo × 180" />
            <Tarjeta label="Pedidos entregados" valor={entero(a.pedidos)} anterior={entero(b?.pedidos ?? 0)} x={a.pedidos} y={b?.pedidos ?? null} />
            <Tarjeta label="Ticket promedio" valor={formatoPesos(a.ticket)} anterior={formatoPesos(b?.ticket)} x={a.ticket} y={b?.ticket ?? null} />
          </div>

          <div className={caja}>
            <p className={`${titulo} px-3 pt-3`}>Mayorista y minorista</p>
            {tiposFilas.length === 0 ? <p className="text-sm text-gray-500 px-3 py-4">Sin ventas en el período.</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead><tr className="border-b border-amber-100">
                    <th className={th}>Tipo</th><th className={th}>Canal</th><th className={thNum}>Pedidos</th><th className={thNum}>Facturación</th>
                    <th className={thNum}>% fact.</th><th className={thNum}>Maples</th><th className={thNum}>Precio maple</th><th className={thNum}>Precio caja 180</th>
                  </tr></thead>
                  <tbody>
                    {tiposFilas.map((f) => (
                      <tr key={`${f.tipo}-${f.canal}`} className="border-b border-amber-50 last:border-0">
                        <td className={td}>{TIPO_LABEL[f.tipo]}</td><td className={td}>{f.canal === 'FERIA' ? 'Feria' : 'Pedidos'}</td>
                        <td className={tdNum}>{entero(f.pedidos)}</td><td className={tdNum}>{formatoPesos(f.facturacion)}</td>
                        <td className={tdNum}>{a.facturacion === 0 ? '—' : `${((f.facturacion / a.facturacion) * 100).toFixed(1)}%`}</td>
                        <td className={tdNum}>{entero(f.maples)}</td>
                        <td className={`${tdNum} font-semibold`}>{f.precioMaple === 0 ? '—' : formatoPesos(f.precioMaple)}</td>
                        <td className={tdNum}>{f.precioCaja === 0 ? '—' : formatoPesos(f.precioCaja)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="bg-white rounded-lg p-3 border border-amber-200">
              <p className={`${titulo} mb-3`}>Ventas por semana — pedidos y feria (últimas {SEMANAS})</p>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={valorizadas} margin={{ top: 5, right: 5, left: 10, bottom: 5 }}>
                  <CartesianGrid stroke="#F1EADB" vertical={false} />
                  <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={80} tickFormatter={(v) => formatoPesos(Number(v))} />
                  <Tooltip formatter={(v) => formatoPesos(Number(v ?? 0))} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Pedidos" stackId="v" fill="#A8552E" />
                  <Bar dataKey="Feria" stackId="v" fill="#D4A574" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="bg-white rounded-lg p-3 border border-amber-200">
              <p className={`${titulo} mb-3`}>Precio prom. del maple por semana — mayorista y minorista</p>
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={porMayorista} margin={{ top: 5, right: 10, left: 10, bottom: 5 }}>
                  <CartesianGrid stroke="#F1EADB" vertical={false} />
                  <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={70} tickFormatter={(v) => formatoPesos(Number(v))} domain={['auto', 'auto']} />
                  <Tooltip formatter={(v) => (v === null || v === undefined ? '—' : formatoPesos(Number(v)))} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line dataKey="Mayorista" stroke="#8A6A2E" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
                  <Line dataKey="Minorista" stroke="#A8552E" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className={caja}>
            <p className={`${titulo} px-3 pt-3`}>Por presentación</p>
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

          <div className="bg-white rounded-lg p-3 border border-amber-200">
            <p className={`${titulo} mb-3`}>Precio promedio por presentación y semana (últimas {SEMANAS})</p>
            {nombres.length === 0 ? <p className="text-sm text-gray-500">Sin ventas en ese lapso.</p> : (
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={precios} margin={{ top: 5, right: 10, left: 10, bottom: 5 }}>
                  <CartesianGrid stroke="#F1EADB" vertical={false} />
                  <XAxis dataKey="semana" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={70} tickFormatter={(v) => formatoPesos(Number(v))} domain={['auto', 'auto']} />
                  <Tooltip formatter={(v) => (v === null || v === undefined ? '—' : formatoPesos(Number(v)))} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {nombres.map((p) => <Line key={p} dataKey={p} stroke={color(p)} strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />)}
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>

          {canal !== 'PEDIDOS' && (
            <div className={caja}>
              <p className={`${titulo} px-3 pt-3`}>Ferias</p>
              {ferias.length === 0 ? <p className="text-sm text-gray-500 px-3 py-4">Sin ferias cerradas en el período.</p> : (
                <div className="overflow-x-auto">
                  <table className="min-w-full">
                    <thead><tr className="border-b border-amber-100">
                      <th className={th}>Feria</th><th className={thNum}>Venta</th><th className={thNum}>Público</th><th className={thNum}>Clientes</th>
                      <th className={thNum}>Maples</th><th className={thNum}>Precio maple</th><th className={thNum}>Precio caja 180</th>
                    </tr></thead>
                    <tbody>
                      {ferias.map((f) => (
                        <tr key={f.sesion} className="border-b border-amber-50 last:border-0">
                          <td className={td}>{formatearFechaLocal(f.fecha)}</td>
                          <td className={`${tdNum} font-semibold`}>{formatoPesos(f.facturacion)}</td>
                          <td className={tdNum}>{formatoPesos(f.publico)}</td><td className={tdNum}>{formatoPesos(f.clientes)}</td>
                          <td className={tdNum}>{entero(f.maples)}</td>
                          <td className={tdNum}>{f.precioMaple === 0 ? '—' : formatoPesos(f.precioMaple)}</td>
                          <td className={tdNum}>{f.precioCaja === 0 ? '—' : formatoPesos(f.precioCaja)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className={caja}>
            <p className={`${titulo} px-3 pt-3`}>Por cliente</p>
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
