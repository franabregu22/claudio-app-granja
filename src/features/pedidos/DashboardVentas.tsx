import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { errorMessage } from '../../target/messages';
import type { ProductRow } from '../../target/masters';
import { agregarDiasAFecha, getTodayDate } from '../../utils/dateUtils';
import { useMasterList } from '../admin/useMasters';
import { CalendarioRango } from '../production/CalendarioRango';
import { CobranzaClientes } from './CobranzaClientes';
import { formatoPesos } from './helpers';
import { inicioSemana, rangosPeriodo, type Periodo } from './periodos';
import { useFeriaPublico, useSalesLines } from './useCommercial';
import {
  abrirFeriaPublico, huevosPorUnidad, mapleEstimado, marcarSinDetalle, mixPresentacion, SIN_DETALLE, porCliente, porFeria, precioMapleSemanal, preciosHuevo, resumenVentas, serieSemanal, tiposPorPedido,
  variacionPct, ventasSemanales, type Huevos, type TipoVenta,
} from './ventas';

const COLORES = ['#A8552E', '#D4A574', '#8A6A2E', '#6B7A4E', '#C9A27E', '#5C4A32', '#E8D4C0', '#F5E6D3'];
const SEMANAS = 12;

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** «1 dic» (owner 2026-12-21) */
const fechaCorta = (iso: string) => `${Number(iso.slice(8, 10))} ${MESES[Number(iso.slice(5, 7)) - 1]}`;
type Clave = 'fact' | 'maples' | 'maple' | 'caja' | 'pedidos' | 'ticket';
const entero = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
const pct = (v: number | null) => (v === null ? '—' : `${v > 0 ? '↑' : v < 0 ? '↓' : ''} ${Math.abs(v).toFixed(1)}%`);
const colorPct = (v: number | null) => (v === null || v === 0 ? 'text-gray-400' : v > 0 ? 'text-green-600' : 'text-red-600');

type Canal = 'TODO' | 'PEDIDOS' | 'FERIA';
const CANALES: [Canal, string][] = [['TODO', 'Total'], ['PEDIDOS', 'Pedidos'], ['FERIA', 'Feria']];
type Seccion = 'TOTAL' | TipoVenta;
const SECCIONES: [Seccion, string][] = [['TOTAL', 'Total'], ['MAYORISTA', 'Mayorista'], ['MINORISTA', 'Minorista']];
const TIPO_LABEL: Record<TipoVenta, string> = { MAYORISTA: 'Mayorista', MINORISTA: 'Minorista' };

/**
 * Dashboard → Ventas (owner 2026-12-06; v2 2026-12-21): what is sold, to whom and at what price — delivered orders and ferias, by delivery
 * date, every amount the price the client pays (IVA included: report_sales_line, 0151). Filters as Producción (this week / this month /
 * a range, against the previous one) plus channel (Total / Pedidos / Feria); one table in three sections — Total, Mayorista, Minorista
 * (ventas.ts tiposPorPedido) — with the sales mix by presentation in each (owner 2026-12-21: tables instead of many filters). No costs.
 */
export function DashboardVentas() {
  const hoy = getTodayDate();
  const ayer = agregarDiasAFecha(hoy, -1);
  const [periodo, setPeriodo] = useState<Periodo>('semana');
  const [rangoP, setRangoP] = useState({ desde: agregarDiasAFecha(ayer, -6), hasta: ayer });
  const [eligiendo, setEligiendo] = useState(false);
  const [canal, setCanal] = useState<Canal>('TODO');
  const [explicar, setExplicar] = useState<Clave | null>(null);

  const { actual: rActual, anterior: rAnterior } = rangosPeriodo(periodo, hoy, rangoP.desde, rangoP.hasta);
  const rango = (r: { desde: string; hasta: string }) => `${fechaCorta(r.desde)} – ${fechaCorta(r.hasta)}`;
  const desdeSemanas = agregarDiasAFecha(inicioSemana(hoy), -7 * (SEMANAS - 1));

  const actual = useSalesLines(rActual.desde, rActual.hasta);
  const comparacion = useSalesLines(rAnterior?.desde ?? rActual.desde, rAnterior?.hasta ?? rActual.hasta, rAnterior !== null);
  const semanas = useSalesLines(desdeSemanas, hoy);
  const productos = useMasterList<ProductRow>('products');
  // the public sale of each feria, opened by presentación (ventas.ts abrirFeriaPublico)
  const sesiones = [actual.data, comparacion.data, semanas.data].flatMap((ls) => (ls ?? []).filter((l) => l.is_aggregated_retail && l.sales_session_id).map((l) => l.sales_session_id as string));
  const feriaPublico = useFeriaPublico(sesiones);
  const error = actual.error ?? comparacion.error ?? semanas.error ?? productos.error ?? feriaPublico.error;

  const huevos: Huevos = new Map((productos.data ?? []).map((p) => [p.id, huevosPorUnidad(p)]));
  // wholesale / retail is decided on the WHOLE order (every line)
  const filtrar = (ls: typeof actual.data) => {
    const todas = marcarSinDetalle(abrirFeriaPublico(ls ?? [], feriaPublico.data ?? new Map()), huevos);
    const tipos = tiposPorPedido(todas, huevos);
    const lineas = todas.filter((l) => canal === 'TODO' || l.canal === (canal === 'FERIA' ? 'FERIA' : 'PEDIDO'));
    return { lineas, tipos };
  };
  const deSeccion = (x: { lineas: typeof A.lineas; tipos: typeof A.tipos }, sec: Seccion) => sec === 'TOTAL' ? x.lineas : x.lineas.filter((l) => x.tipos.get(l.pedido_id) === sec);
  const A = filtrar(actual.data);
  const B = rAnterior ? filtrar(comparacion.data) : null;
  const S = filtrar(semanas.data);
  const a = resumenVentas(A.lineas);
  const b = B ? resumenVentas(B.lineas) : null;
  const ha = preciosHuevo(A.lineas, huevos);
  const haEst = mapleEstimado(A.lineas, huevos);
  const aprox = (est: boolean, v: string) => (est ? `≈ ${v}` : v);
  const hb = B ? preciosHuevo(B.lineas, huevos) : null;
  const secciones = SECCIONES.map(([sec, label]) => {
    const ls = deSeccion(A, sec);
    const prev = B ? deSeccion(B, sec) : null;
    return { sec, label, est: mapleEstimado(ls, huevos), r: resumenVentas(ls), h: preciosHuevo(ls, huevos), hPrev: prev ? preciosHuevo(prev, huevos) : null, filas: mixPresentacion(ls, prev, huevos) };
  }).filter((x) => x.filas.length > 0);
  const clientes = porCliente(A.lineas);
  const ferias = porFeria(A.lineas, huevos);
  const nombres = [...new Set(S.lineas.map((l) => l.producto_nombre))].sort();
  const todosNombres = [...new Set([...nombres, ...A.lineas.map((l) => l.producto_nombre)])].sort();
  const color = (p: string) => COLORES[Math.max(0, todosNombres.indexOf(p)) % COLORES.length];
  const precios = serieSemanal(S.lineas, desdeSemanas, SEMANAS, 'precio');
  const valorizadas = ventasSemanales(S.lineas, desdeSemanas, SEMANAS);
  const porMayorista = precioMapleSemanal(S.lineas, huevos, desdeSemanas, SEMANAS, (l) => TIPO_LABEL[S.tipos.get(l.pedido_id) ?? 'MINORISTA'], ['Mayorista', 'Minorista']);
  const presentacionesCliente = (secciones[0]?.filas ?? []).map((p) => p.producto).filter((p) => p !== SIN_DETALLE);
  // where each card comes from (owner 2026-12-21: tap a card to see it)
  const suma = (ls: typeof A.lineas) => ls.reduce((t, l) => t + l.subtotal_final, 0);
  const deHuevo = A.lineas.filter((l) => (huevos.get(l.producto_id) ?? 0) > 0);
  const deMaple = deHuevo.filter((l) => (huevos.get(l.producto_id) ?? 0) % 30 === 0);
  const maplesDeMaple = deMaple.reduce((t, l) => t + (l.cantidad * (huevos.get(l.producto_id) ?? 0)) / 30, 0);
  const pedidosDe = (c: 'PEDIDO' | 'FERIA', publico: boolean) => new Set(A.lineas.filter((l) => l.canal === c && l.is_aggregated_retail === publico).map((l) => l.pedido_id)).size;
  const sinDetalle = A.lineas.filter((l) => l.producto_nombre === SIN_DETALLE);
  // owner 2026-12-22: by channel, the feria split into its public sale and its wholesale sales (to clients / without client)
  const porCanal = ([
    ['Pedidos', A.lineas.filter((l) => l.canal === 'PEDIDO')],
    ['Feria · venta al público', A.lineas.filter((l) => l.canal === 'FERIA' && l.is_aggregated_retail)],
    ['Feria · mayorista', A.lineas.filter((l) => l.canal === 'FERIA' && !l.is_aggregated_retail)],
  ] as [string, typeof A.lineas][]).map(([label, ls]) => ({ label, fact: suma(ls), maples: preciosHuevo(ls, huevos).maples })).filter((x) => x.fact !== 0);
  const EXPLICACION: Record<Clave, { titulo: string; lineas: string[] }> = {
    fact: { titulo: 'Facturación', lineas: [
      `Pedidos entregados: ${formatoPesos(suma(A.lineas.filter((l) => l.canal === 'PEDIDO')))}`,
      `Ferias: ${formatoPesos(suma(A.lineas.filter((l) => l.canal === 'FERIA')))} (público ${formatoPesos(suma(A.lineas.filter((l) => l.is_aggregated_retail)))} + clientes ${formatoPesos(suma(A.lineas.filter((l) => l.canal === 'FERIA' && !l.is_aggregated_retail)))})`,
      'Lo que paga el cliente, con IVA (en Factura A, el precio × 1,21). Incluye lo que no es huevo (guano, etc.).',
      ...(sinDetalle.length > 0 ? [`Incluye ${formatoPesos(suma(sinDetalle))} de ferias viejas sin cantidades cargadas (${[...new Set(sinDetalle.map((l) => fechaCorta(l.business_date)))].join(', ')}): no entran en la tabla, el mix ni los precios.`] : [])] },
    maples: { titulo: 'Maples vendidos', lineas: [
      ...(secciones[0]?.filas ?? []).filter((f) => f.huevos > 0).map((f) => `${f.producto}: ${entero(f.unidades)}${f.huevos === f.unidades * 30 ? '' : ` (= ${entero(f.huevos / 30)} maples)`}`),
      `Total: ${entero(ha.huevos)} huevos ÷ 30 = ${entero(ha.maples)} maples. Una docena son 12 huevos (0,4 maple).`] },
    maple: { titulo: 'Precio promedio del maple', lineas: [
      `Lo facturado en maples (N1, N2, N3, XL): ${formatoPesos(suma(deMaple))}`,
      `÷ maples vendidos: ${entero(maplesDeMaple)} = ${formatoPesos(ha.precioMaple)} por maple. Las docenas no entran.`,
      ...(haEst ? ['≈ Estimado: en la venta al público de la feria, la plata de maples y docenas se separa según la lista. El precio de la caja de 180 es exacto.'] : [])] },
    caja: { titulo: 'Precio promedio de la caja de 180', lineas: [
      `Lo facturado en huevos (maples y docenas): ${formatoPesos(suma(deHuevo))} ÷ ${entero(ha.huevos)} huevos = ${formatoPesos(ha.precioHuevo)} por huevo`,
      `× 180 huevos = ${formatoPesos(ha.precioCaja)} por caja.`] },
    pedidos: { titulo: 'Pedidos entregados', lineas: [
      `Pedidos: ${entero(pedidosDe('PEDIDO', false))} · ventas a clientes en la feria: ${entero(pedidosDe('FERIA', false))} · venta al público de cada feria (cuenta 1 por feria): ${entero(pedidosDe('FERIA', true))}`] },
    ticket: { titulo: 'Ticket promedio', lineas: [`Facturación ${formatoPesos(a.facturacion)} ÷ ${entero(a.pedidos)} pedidos = ${formatoPesos(a.ticket)}`] },
  };

  const Tarjeta = ({ clave, label, valor, anterior, x, y }: { clave: Clave; label: string; valor: string; anterior: string; x: number; y: number | null }) => {
    const v = y === null || y === 0 ? null : variacionPct(x, y);
    const activa = explicar === clave;
    return (
      <button type="button" onClick={() => setExplicar(activa ? null : clave)} aria-expanded={activa}
        className={`text-left bg-white rounded-lg p-4 border transition hover:border-[#A8552E] ${activa ? 'border-[#A8552E] ring-1 ring-[#A8552E]' : 'border-amber-200'}`}>
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-2">{label}</p>
        <p className="text-xl md:text-2xl font-bold text-amber-900 whitespace-nowrap tabular-nums">{valor}</p>
        <p className="text-xs text-gray-500 mt-1">{y === null ? 'Sin comparación' : `vs ${anterior}`}</p>
        {v !== null && v !== 0 && <p className={`text-sm font-semibold mt-2 ${colorPct(v)}`}>{pct(v)}</p>}
        <p className="text-[11px] text-gray-400 mt-1">{activa ? 'Ocultar detalle' : 'Ver de dónde sale'}</p>
      </button>
    );
  };
  const botonClase = (activo: boolean) => `px-4 py-2 text-sm font-medium rounded transition ${activo ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`;
  const chip = (activo: boolean) => `px-4 py-1.5 text-sm font-medium transition ${activo ? 'bg-[#2C2419] text-white' : 'bg-white text-[#2C2419]'}`;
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
        <div className="inline-flex rounded-lg border border-[#D8CDB0] overflow-hidden divide-x divide-[#D8CDB0]" role="group" aria-label="Canal de venta">
          {CANALES.map(([c, label]) => <button key={c} type="button" onClick={() => setCanal(c)} aria-pressed={canal === c} className={chip(canal === c)}>{label}</button>)}
        </div>
        <p className="text-[11px] text-gray-400">{rango(rActual)}{rAnterior ? ` · vs ${rango(rAnterior)}` : ''} · Mayorista: venta de feria a un cliente, o un pedido de 180 huevos o más (6 maples); minorista: el público de la feria y los pedidos chicos.</p>
      </div>

      {error ? (
        <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-4 py-3 rounded-lg">{errorMessage(error)}</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
            <Tarjeta clave="fact" label="Facturación" valor={formatoPesos(a.facturacion)} anterior={formatoPesos(b?.facturacion)} x={a.facturacion} y={b?.facturacion ?? null} />
            <Tarjeta clave="maples" label="Maples vendidos" valor={entero(ha.maples)} anterior={entero(hb?.maples ?? 0)} x={ha.maples} y={hb?.maples ?? null} />
            <Tarjeta clave="maple" label="Precio prom. maple" valor={aprox(haEst, formatoPesos(ha.precioMaple))} anterior={formatoPesos(hb?.precioMaple)} x={ha.precioMaple} y={hb?.precioMaple ?? null} />
            <Tarjeta clave="caja" label="Precio prom. caja 180" valor={formatoPesos(ha.precioCaja)} anterior={formatoPesos(hb?.precioCaja)} x={ha.precioCaja} y={hb?.precioCaja ?? null} />
            <Tarjeta clave="pedidos" label="Pedidos entregados" valor={entero(a.pedidos)} anterior={entero(b?.pedidos ?? 0)} x={a.pedidos} y={b?.pedidos ?? null} />
            <Tarjeta clave="ticket" label="Ticket promedio" valor={formatoPesos(a.ticket)} anterior={formatoPesos(b?.ticket)} x={a.ticket} y={b?.ticket ?? null} />
          </div>
          {explicar && (
            <div className="bg-[#FBF7EF] border border-[#E4D3B0] rounded-lg px-4 py-3">
              <p className="text-sm font-semibold text-[#2C2419]">{EXPLICACION[explicar].titulo} · {rango(rActual)}</p>
              <ul className="mt-1 space-y-0.5 text-sm text-[#2C2419]">{EXPLICACION[explicar].lineas.map((t) => <li key={t}>{t}</li>)}</ul>
            </div>
          )}

          {porCanal.length > 0 && (
            <div className={caja}>
              <p className={`${titulo} px-3 pt-3`}>Por canal</p>
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead><tr className="border-b border-amber-100">
                    <th className={th}>Canal</th><th className={thNum}>Facturación</th><th className={thNum}>% del total</th><th className={thNum}>Maples</th>
                  </tr></thead>
                  <tbody>
                    {porCanal.map((x) => (
                      <tr key={x.label} className="border-b border-amber-50">
                        <td className={td}>{x.label}</td><td className={`${tdNum} font-semibold`}>{formatoPesos(x.fact)}</td>
                        <td className={tdNum}>{a.facturacion > 0 ? `${((x.fact / a.facturacion) * 100).toFixed(1)}%` : '—'}</td><td className={tdNum}>{entero(x.maples)}</td>
                      </tr>
                    ))}
                    <tr className="bg-amber-50 font-semibold">
                      <td className={td}>Total</td><td className={tdNum}>{formatoPesos(a.facturacion)}</td><td className={tdNum}>100%</td><td className={tdNum}>{entero(ha.maples)}</td>
                    </tr>
                  </tbody>
                </table>
                <p className="text-[11px] text-gray-400 px-3 pb-3">Feria · mayorista: las ventas de la feria a clientes y las mayoristas sin cliente (cada una con su pedido). Feria · venta al público: lo que no se vendió a mayoristas.</p>
              </div>
            </div>
          )}

          <div className={caja}>
            <p className={`${titulo} px-3 pt-3`}>Ventas por presentación — total, mayorista y minorista</p>
            {a.facturacion === 0 ? <p className="text-sm text-gray-500 px-3 py-4">Sin ventas en el período.</p> : (
              <div className="overflow-x-auto">
                <table className="min-w-full">
                  <thead><tr className="border-b border-amber-100">
                    <th className={th}>Presentación</th><th className={thNum}>Unidades</th><th className={thNum}>Mix</th><th className={thNum}>Facturación</th>
                    <th className={thNum}>Precio prom.</th><th className={thNum}>Var. precio</th>
                  </tr></thead>
                  {secciones.map(({ sec, label, est, r, h, hPrev, filas }) => (
                    <tbody key={sec} className="border-t-2 border-amber-200">
                      {sec === 'TOTAL' ? (
                        <tr className="bg-amber-50"><td className="px-3 py-2 text-sm font-bold uppercase tracking-wide text-[#A8552E]" colSpan={6}>{label}</td></tr>
                      ) : (
                      <tr className="bg-amber-50">
                        <td className="px-3 py-2" colSpan={6}>
                          <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                            <span className="text-sm font-bold uppercase tracking-wide text-[#A8552E]">{label}</span>
                            <span className="text-sm font-semibold text-[#2C2419]">{formatoPesos(r.facturacion)}
                              {a.facturacion > 0 && <span className="text-xs font-normal text-gray-500"> · {((r.facturacion / a.facturacion) * 100).toFixed(1)}% del total</span>}</span>
                            <span className="text-xs text-gray-600">{entero(h.maples)} maples · {entero(r.pedidos)} pedidos</span>
                            <span className="text-xs text-gray-600">Maple <b className="text-[#2C2419]">{h.precioMaple === 0 ? '—' : aprox(est, formatoPesos(h.precioMaple))}</b>
                              {hPrev && hPrev.precioMaple > 0 && h.precioMaple > 0 && <span className={`ml-1 ${colorPct(variacionPct(h.precioMaple, hPrev.precioMaple))}`}>{pct(variacionPct(h.precioMaple, hPrev.precioMaple))}</span>}</span>
                            <span className="text-xs text-gray-600">Caja 180 <b className="text-[#2C2419]">{h.precioCaja === 0 ? '—' : formatoPesos(h.precioCaja)}</b>
                              {hPrev && hPrev.precioCaja > 0 && h.precioCaja > 0 && <span className={`ml-1 ${colorPct(variacionPct(h.precioCaja, hPrev.precioCaja))}`}>{pct(variacionPct(h.precioCaja, hPrev.precioCaja))}</span>}</span>
                          </div>
                        </td>
                      </tr>
                      )}
                      {filas.filter((f) => f.producto !== SIN_DETALLE).map((f) => (
                        <tr key={f.producto} className="border-b border-amber-50 last:border-0">
                          <td className={`${td} pl-6`}><span className="inline-block w-2.5 h-2.5 rounded-sm mr-2 align-middle" style={{ background: color(f.producto) }} />{f.producto}</td>
                          <td className={tdNum}>{entero(f.unidades)}</td>
                          <td className={tdNum}>{f.mix === null ? '—' : (
                            <span className="inline-flex items-center gap-2 justify-end">
                              <span className="hidden sm:inline-block w-16 h-1.5 bg-amber-100 rounded"><span className="block h-1.5 rounded bg-[#A8552E]" style={{ width: `${f.mix}%` }} /></span>
                              {f.mix.toFixed(1)}%
                            </span>
                          )}</td>
                          <td className={tdNum}>{formatoPesos(f.facturacion)}</td>
                          <td className={`${tdNum} font-semibold`} title={f.estimado ? 'Incluye la venta al público de la feria, repartida según la lista' : undefined}>{aprox(f.estimado, formatoPesos(f.precioProm))}</td>
                          <td className={`${tdNum} ${colorPct(f.variacionPrecio)}`}>{pct(f.variacionPrecio)}</td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
                <p className="text-[11px] text-gray-400 px-3 pb-3">Mix: parte de los huevos vendidos de la sección (la docena cuenta 12, el maple 30). Var. precio: contra el período anterior. ≈ estimado: incluye la venta al público de la feria, que se cobra toda junta y se reparte entre presentaciones según la lista; el precio de la caja de 180 siempre es exacto.</p>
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
                      <th className={th}>Feria</th><th className={thNum}>Venta</th><th className={thNum}>Público</th><th className={thNum}>Mayorista</th>
                      <th className={thNum}>Vendidos (maples)</th><th className={thNum}>Precio prom. feria</th><th className={thNum}>Precio caja 180</th>
                    </tr></thead>
                    <tbody>
                      {ferias.map((f) => (
                        <tr key={f.sesion} className="border-b border-amber-50 last:border-0">
                          <td className={td}>{fechaCorta(f.fecha)}</td>
                          <td className={`${tdNum} font-semibold`}>{formatoPesos(f.facturacion)}</td>
                          <td className={tdNum}>{formatoPesos(f.publico)}</td><td className={tdNum}>{formatoPesos(f.clientes)}</td>
                          <td className={tdNum}>{entero(f.maples)}</td>
                          <td className={`${tdNum} font-semibold`}>{f.precioPromedio === 0 ? '—' : formatoPesos(f.precioPromedio)}</td>
                          <td className={tdNum}>{f.precioCaja === 0 ? '—' : formatoPesos(f.precioCaja)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="text-[11px] text-gray-400 px-3 pb-3">Precio prom. feria: lo facturado ÷ lo vendido (llevado − devuelto − merma), en maples; la docena cuenta 0,4 maple. Exacto.</p>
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

          <CobranzaClientes desde={rActual.desde} hasta={rActual.hasta} hoy={hoy} periodo={`entre el ${fechaCorta(rActual.desde)} y el ${fechaCorta(rActual.hasta)}`} />
        </>
      )}
    </div>
  );
}
