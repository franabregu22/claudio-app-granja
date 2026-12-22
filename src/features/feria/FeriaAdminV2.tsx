import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { previewCierre, unidad, unidadesTexto, type BorradorCierre, type FeriaCalc, type FeriaDetalle, type FeriaSesion } from '../../target/feriaV2';
import { errorMessage } from '../../target/messages';
import { shiftDate } from '../../target/production';
import { getTodayDate } from '../../utils/dateUtils';
import { supabase } from '../../lib/supabase';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { formatoPesos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { FeriaCargaModal } from './FeriaCargaModal';
import { FeriaPlanilla } from './FeriaPlanilla';
import { useBorradorCierre, useEncargadas, useFeriaDetalle, useFeriaReporte, useFerias, useFeriaV2Mutations, useGuardarBorrador } from './useFeriaV2';

export const diferenciaTexto = (d: number) => (d === 0 ? 'sin diferencia' : d < 0 ? `faltante ${formatoPesos(-d)}` : `sobrante ${formatoPesos(d)}`);
const colorDif = (d: number) => (d === 0 ? 'text-green-700' : d < 0 ? 'text-red-700' : 'text-amber-700');
const pct = (x: number) => `${x.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

/** ADMIN: the V2 ferias (0153) — open the day before, follow the loads, close the next day, reopen. 0170 (owner 2026-12-19): the closing is
 * no separate screen any more — the open feria is ONE page: cambio on top, what is loaded during the day, the closing at the bottom. */
export function FeriasV2() {
  const desde = shiftDate(getTodayDate(), -120);
  const ferias = useFerias(desde);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [nueva, setNueva] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex justify-end gap-2">
        <button onClick={() => setNueva(true)} className="text-sm px-4 py-2 bg-[#A8552E] text-white rounded-lg hover:bg-[#8B4423]">Nueva feria</button>
      </div>
      {ferias.error ? <p className="text-sm text-red-700">{errorMessage(ferias.error)}</p> : null}
      {ferias.isLoading ? <p className="text-sm text-gray-500">Cargando ferias…</p> : (ferias.data ?? []).length === 0 ? (
        <p className="text-sm text-[#8A7A5C]">No hay ferias cargadas. Usá «Nueva feria» el día anterior.</p>
      ) : (ferias.data ?? []).map((f) => (
        <FeriaCard key={f.id} f={f} abierta={abierta === f.id} onToggle={() => setAbierta(abierta === f.id ? null : f.id)} />
      ))}
      {nueva && <FeriaCargaModal onClose={() => setNueva(false)} onAbierta={setAbierta} />}
    </div>
  );
}

export function FeriaResumenLinea({ f }: { f: FeriaSesion }) {
  return f.cierre ? (
    <span className="text-[#6B5D45]">
      Vendido {formatoPesos(f.cierre.total_vendido)} · <span className={colorDif(f.cierre.diferencia)}>{diferenciaTexto(f.cierre.diferencia)}</span>
      {f.cierre.merma_alerta && <span className="ml-1 text-red-700 font-semibold">· merma alta</span>}
    </span>
  ) : (
    <span className="text-[#6B5D45]">{f.estado === 'OPEN' ? 'Abierta · ' : ''}{f.items.map((i) => (i.cargado === null ? i.nombre : `${i.cargado} ${i.nombre}`)).join(' · ')}</span>
  );
}

function FeriaCard({ f, abierta, onToggle }: { f: FeriaSesion; abierta: boolean; onToggle: () => void }) {
  return (
    <div className="bg-white rounded-lg border border-[#E4DCC8]">
      <button onClick={onToggle} className="w-full flex flex-wrap items-center justify-between gap-2 p-3 text-left text-sm">
        <span className="flex items-center gap-2">
          <ChevronDown className={`w-4 h-4 transition ${abierta ? 'rotate-180' : ''}`} />
          <span className="font-semibold text-amber-900">{f.etiqueta} · {f.lugar}</span>
          <span className={`text-xs px-2 py-0.5 rounded ${f.estado === 'OPEN' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}>{f.estado === 'OPEN' ? 'Abierta' : 'Cerrada'}</span>
        </span>
        <FeriaResumenLinea f={f} />
      </button>
      {abierta && <div className="px-3 pb-3 border-t border-[#E4DCC8] bg-[#FAF6EE] pt-3"><FeriaDetalleAdmin id={f.id} /></div>}
    </div>
  );
}

function FeriaDetalleAdmin({ id }: { id: string }) {
  const det = useFeriaDetalle(id);
  const [modal, setModal] = useState<'CARGA' | 'REABRIR' | null>(null);
  if (det.isLoading) return <p className="text-sm text-gray-500">Cargando…</p>;
  if (det.error || !det.data) return <p className="text-sm text-red-700">{errorMessage(det.error)}</p>;
  const d = det.data;
  const abierta = d.estado === 'OPEN';
  const vigente = (d.cierres ?? []).find((c) => c.estado === 'VIGENTE');
  const anulados = (d.cierres ?? []).filter((c) => c.estado === 'ANULADO');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {abierta && <button onClick={() => setModal('CARGA')} className="text-sm px-3 py-2 rounded-lg border border-[#A8552E] text-[#A8552E]">Editar carga</button>}
        {abierta && (
          <button onClick={() => document.getElementById(`cierre-${d.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="text-sm px-3 py-2 rounded-lg bg-[#A8552E] text-white hover:bg-[#8B4423]">Ir al cierre ↓</button>
        )}
        {!abierta && vigente && <button onClick={() => setModal('REABRIR')} className="text-sm px-3 py-2 rounded-lg border border-red-300 text-red-700">Reabrir</button>}
      </div>
      {vigente && (
        <section className="bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2">
          <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Cierre</h3>
          {vigente.cerrado_por && <p className="text-xs text-[#6B5D45]">Cerró: <b>{vigente.cerrado_por}</b> · {fechaHora(vigente.created_at)}</p>}
          <CalcDetalle c={vigente.resumen} d={d} />
        </section>
      )}
      {abierta && <CambioSeccion d={d} />}
      <FeriaPlanilla d={d} admin editable={abierta} />
      {abierta && <CierreSeccion d={d} />}
      {anulados.length > 0 && (
        <section className="text-xs text-gray-600 space-y-1">
          <p className="font-semibold uppercase">Cierres anulados (reabierta)</p>
          {anulados.map((c) => (
            <p key={c.id}>{c.created_at.slice(0, 10)}{c.cerrado_por ? ` (cerró ${c.cerrado_por})` : ''}: debería tener {formatoPesos(c.esperado)} · {diferenciaTexto(c.diferencia)}
              {c.anulado_por ? ` · reabrió ${c.anulado_por}` : ''}{c.motivo_anulacion ? ` · motivo: ${c.motivo_anulacion}` : ''}</p>
          ))}
        </section>
      )}
      {modal === 'CARGA' && <FeriaCargaModal sesion={d} onClose={() => setModal(null)} />}
      {modal === 'REABRIR' && <ReabrirModal d={d} onClose={() => setModal(null)} />}
    </div>
  );
}

const fechaHora = (ts: string) => new Date(ts).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });

function FilaCalc({ l, v, fuerte, color }: { l: string; v: string; fuerte?: boolean; color?: string }) {
  return <div className={`flex justify-between gap-2 ${fuerte ? 'font-semibold text-[#2C2419]' : 'text-[#6B5D45]'}`}><span>{l}</span><span className={`shrink-0 ${color ?? ''}`}>{v}</span></div>;
}

/** Every number comes from feria_calc (preview / closing): React only shows it. */
export function CalcDetalle({ c, d }: { c: FeriaCalc; d?: FeriaDetalle }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="text-left text-[#6B5D45]">
            <th className="py-1 pr-2">Presentación</th><th className="pr-2">Cargado</th><th className="pr-2">Devuelto</th><th className="pr-2">Merma</th>
            <th className="pr-2">Mayorista</th><th className="pr-2">Público</th><th>En promo</th>
          </tr></thead>
          <tbody>
            {c.productos.map((p) => (
              <tr key={p.producto_id} className="border-t border-[#E4DCC8]">
                <td className="py-1 pr-2 font-semibold">{p.nombre}</td><td className="pr-2">{p.cargado}</td><td className="pr-2">{p.devuelto}</td>
                <td className={`pr-2 ${p.merma_alerta ? 'text-red-700 font-semibold' : ''}`}>{p.merma} ({pct(p.merma_pct)})</td>
                <td className="pr-2">{p.clientes}</td><td className="pr-2">{p.publico}</td><td>{p.en_promo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.merma_alerta && <p className="text-xs font-semibold text-red-700">Merma por encima del 3 % en alguna presentación.</p>}
      {c.lineas_reales ? <ResumenCierre c={c} d={d} /> : (
        <div className="space-y-0.5">
          <FilaCalc l="Venta al público a precio de feria" v={formatoPesos(c.a_precio_de_lista)} />
          {c.descuento_promos !== 0 && <FilaCalc l="Descuento por promos" v={`− ${formatoPesos(c.descuento_promos)}`} />}
          <FilaCalc l="Esperado de la venta al público" v={formatoPesos(c.esperado)} fuerte />
          <FilaCalc l={`Mercado Pago del día (${formatoPesos(c.mp_ingresos)}) menos cobros de pedidos (${formatoPesos(c.mp_descontado)})`} v={formatoPesos(c.mp_feria)} />
          <FilaCalc l="Efectivo contado" v={formatoPesos(c.efectivo_contado)} />
          {c.fondo_inicial !== 0 && <FilaCalc l="Fondo inicial" v={`− ${formatoPesos(c.fondo_inicial)}`} />}
          {c.gastos !== 0 && <FilaCalc l="Gastos pagados con la caja" v={`+ ${formatoPesos(c.gastos)}`} />}
          {c.efectivo_clientes !== 0 && <FilaCalc l="Efectivo de ventas a clientes" v={`− ${formatoPesos(c.efectivo_clientes)}`} />}
          <FilaCalc l="Efectivo de la venta al público" v={formatoPesos(c.efectivo_publico)} />
          <FilaCalc l="Real (Mercado Pago + efectivo)" v={formatoPesos(c.real)} fuerte />
          <FilaCalc l="Diferencia" v={`${formatoPesos(c.diferencia)} (${diferenciaTexto(c.diferencia)})`} fuerte color={colorDif(c.diferencia)} />
          {c.importe_clientes !== 0 && <FilaCalc l="Ventas a otro precio o a cuenta (van a sus pedidos)" v={formatoPesos(c.importe_clientes)} />}
        </div>
      )}
    </div>
  );
}

/** One line of the closing that unfolds who it is («▸ ver detalle»): client and amount. */
function FilaDesplegable({ l, v, detalle }: { l: string; v: string; detalle: { cliente: string; importe: number }[] }) {
  const [ver, setVer] = useState(false);
  return (
    <div>
      <div className="flex justify-between gap-2 text-[#6B5D45]">
        <span>{l}{detalle.length > 0 && (
          <button type="button" onClick={() => setVer(!ver)} className="ml-1 text-[#A8552E] hover:underline">{ver ? '▾ ocultar' : '▸ ver detalle'}</button>
        )}</span>
        <span className="shrink-0">{v}</span>
      </div>
      {ver && (
        <div className="ml-3 border-l border-[#E4DCC8] pl-2">
          {detalle.map((x, i) => <div key={i} className="flex justify-between gap-2 text-gray-500"><span>{x.cliente}</span><span>{formatoPesos(x.importe)}</span></div>)}
        </div>
      )}
    </div>
  );
}

/**
 * The venta al público — what there should be (teórico) against what there is (efectivo + Mercado Pago), then a summary of the whole feria.
 * Owner 2026-12-22: each line says what it is (units, not «maples» next to money), the client payments that are not the public's money are
 * split (ventas mayoristas / cobros de cuenta corriente / other Mercado Pago collections of the day) and unfold per client; the old
 * «what gets recorded» table becomes Vendí / Cómo se pagó / Cobros de deudas anteriores / Gastos.
 */
function ResumenCierre({ c, d }: { c: FeriaCalc; d?: FeriaDetalle }) {
  const Tarjeta = ({ titulo, valor, color, children }: { titulo: string; valor: string; color?: string; children: ReactNode }) => (
    <div className="rounded-lg border border-[#E4DCC8] bg-white p-3 space-y-1">
      <p className="text-xs font-semibold uppercase text-[#6B5D45]">{titulo}</p>
      <p className={`text-xl font-bold ${color ?? 'text-[#2C2419]'}`}>{valor}</p>
      <div className="text-xs space-y-0.5">{children}</div>
    </div>
  );
  const Sub = ({ t }: { t: string }) => <p className="pt-1 font-semibold text-[#2C2419]">{t}</p>;
  const ventas = (pago: string) => (d?.ventas ?? []).filter((v) => !v.anulada && v.pago === pago).map((v) => ({ cliente: v.cliente === 'CONSUMIDOR FINAL' ? 'Sin cliente' : v.cliente, importe: v.total }));
  const cobros = (pago: string) => (d?.cobros ?? []).filter((k) => !k.anulada && k.pago === pago).map((k) => ({ cliente: k.cliente, importe: k.importe }));
  const cliMp = c.mp_clientes ?? 0;
  const cobEf = c.cobros_efectivo ?? 0;
  const cobMp = c.cobros_mp ?? 0;
  const otrosMp = Math.round((c.mp_descontado - cliMp - cobMp) * 100) / 100;
  const cajaEf = c.caja_efectivo ?? c.efectivo_contado - (c.cambio ?? 0) + c.gastos;
  const publicoTexto = unidadesTexto(c.productos.map((p) => ({ nombre: p.nombre, n: p.publico })));
  const menos = (v: number) => `− ${formatoPesos(v)}`;
  const total = c.real + c.importe_clientes;
  const Bloque = ({ titulo, children }: { titulo: string; children: ReactNode }) => (
    <div className="grid gap-1 sm:grid-cols-[12rem_1fr] py-1.5 border-t border-[#E4DCC8] first:border-t-0">
      <p className="text-xs font-semibold uppercase text-[#6B5D45]">{titulo}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-0.5 text-sm">{children}</div>
    </div>
  );
  const Dato = ({ l, v, fuerte }: { l: string; v: number; fuerte?: boolean }) => (
    <span className={fuerte ? 'font-semibold text-[#2C2419]' : 'text-[#6B5D45]'}>{l} <b className="text-[#2C2419]">{formatoPesos(v)}</b></span>
  );
  return (
    <div className="space-y-3">
      <p className="text-xs text-[#6B5D45]">Venta al público (lo que no se vendió a mayoristas):</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <Tarjeta titulo="Debería tener" valor={formatoPesos(c.esperado)}>
          <FilaCalc l={`Venta al público: ${publicoTexto} a precio minorista`} v={formatoPesos(c.a_precio_de_lista)} />
          {c.descuento_promos !== 0 && <FilaCalc l="− Descuento de promos" v={menos(c.descuento_promos)} />}
          {(c.descuento_efectivo ?? 0) !== 0 && (
            <FilaCalc l={`− Descuento por efectivo (estimado: ${pct(c.pct_efectivo ?? 0)} se pagó en efectivo)`} v={menos(c.descuento_efectivo ?? 0)} />
          )}
        </Tarjeta>
        <Tarjeta titulo="Tengo" valor={formatoPesos(c.real)}>
          <Sub t="Efectivo" />
          <FilaCalc l="Contado al final" v={formatoPesos(c.efectivo_contado)} />
          {(c.cambio ?? 0) !== 0 && <FilaCalc l="− Cambio que se llevó" v={menos(c.cambio ?? 0)} />}
          {c.gastos !== 0 && <FilaCalc l="+ Gastos pagados con efectivo" v={`+ ${formatoPesos(c.gastos)}`} />}
          <FilaCalc l="= Efectivo que entró en la feria" v={formatoPesos(cajaEf)} />
          {c.efectivo_clientes !== 0 && <FilaDesplegable l="− Ventas mayoristas pagadas en efectivo" v={menos(c.efectivo_clientes)} detalle={ventas('EFECTIVO')} />}
          {cobEf !== 0 && <FilaDesplegable l="− Cobros de cuenta corriente en efectivo" v={menos(cobEf)} detalle={cobros('EFECTIVO')} />}
          <FilaCalc l="= Efectivo de la venta al público" v={formatoPesos(c.efectivo_publico)} fuerte />
          <Sub t="Mercado Pago" />
          <FilaCalc l="Cobrado en el día" v={formatoPesos(c.mp_ingresos)} />
          {cliMp !== 0 && <FilaDesplegable l="− Ventas mayoristas pagadas por Mercado Pago" v={menos(cliMp)} detalle={ventas('MP')} />}
          {cobMp !== 0 && <FilaDesplegable l="− Cobros de cuenta corriente por Mercado Pago" v={menos(cobMp)} detalle={cobros('MP')} />}
          {otrosMp !== 0 && <FilaCalc l="− Otros cobros de ese día por Mercado Pago (fuera de la feria)" v={menos(otrosMp)} />}
          <FilaCalc l="= Mercado Pago de la venta al público" v={formatoPesos(c.mp_feria)} fuerte />
        </Tarjeta>
        <Tarjeta titulo="Diferencia" valor={c.diferencia === 0 ? 'Sin diferencia' : `${c.diferencia < 0 ? 'Falta' : 'Sobra'} ${formatoPesos(Math.abs(c.diferencia))}`} color={colorDif(c.diferencia)}>
          <p className="text-[#6B5D45]">Tengo − Debería tener. Es informativa: se registra la plata que hay, no el teórico.</p>
        </Tarjeta>
      </div>
      <div className="rounded-lg border border-[#E4DCC8] bg-white p-3">
        <p className="text-xs font-semibold uppercase text-[#6B5D45] pb-1">Resumen de la feria</p>
        <Bloque titulo="Vendí">
          <Dato l="Al público" v={c.real} /><Dato l="Mayorista" v={c.importe_clientes} /><Dato l="Total" v={total} fuerte />
        </Bloque>
        <Bloque titulo="Cómo se pagó lo vendido">
          <Dato l="Efectivo" v={c.efectivo_publico + c.efectivo_clientes} /><Dato l="Mercado Pago" v={c.mp_feria + cliMp} />
          {(c.cc_clientes ?? 0) !== 0 && <Dato l="Quedó a cuenta corriente" v={c.cc_clientes ?? 0} />}
        </Bloque>
        {cobEf + cobMp !== 0 && (
          <Bloque titulo="Cobros de deudas anteriores">
            {cobEf !== 0 && <Dato l="Efectivo" v={cobEf} />}{cobMp !== 0 && <Dato l="Mercado Pago" v={cobMp} />}<Dato l="Total" v={cobEf + cobMp} fuerte />
          </Bloque>
        )}
        {c.gastos !== 0 && <Bloque titulo="Gastos"><Dato l="Pagados con efectivo de la feria" v={c.gastos} /></Bloque>}
      </div>
    </div>
  );
}

const seccion = 'bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2';
const tituloSeccion = 'text-sm font-semibold text-[#6B5D45] uppercase';
const aTexto = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));

/**
 * 0170: one amount of the closing draft, saved in the database when the field is left (any device sees it). Empty = not loaded yet.
 * The draft is only a draft: nothing is recorded until «Cerrar feria».
 */
function CampoBorrador({ etiquetaTexto, valor, onGuardar, entero, ancho }: {
  etiquetaTexto: ReactNode; valor: number | null; onGuardar: (v: number | null) => void; entero?: boolean; ancho?: string;
}) {
  const [texto, setTexto] = useState(aTexto(valor));
  const [enfocado, setEnfocado] = useState(false);
  useEffect(() => { if (!enfocado) setTexto(aTexto(valor)); }, [valor, enfocado]);
  const salir = () => {
    setEnfocado(false);
    const v = texto.trim() === '' ? null : Number(texto);
    if (v !== null && (!Number.isFinite(v) || v < 0 || (entero && !Number.isInteger(v)))) { setTexto(aTexto(valor)); return; }
    if (v !== valor) onGuardar(v);
  };
  return (
    <label className={ancho ? 'flex gap-2 items-center' : etiqueta}>
      {etiquetaTexto}
      <NumeroInput min="0" inputMode={entero ? 'numeric' : 'decimal'} value={texto} onFocus={() => setEnfocado(true)} onBlur={salir}
        onChange={(e) => setTexto(e.target.value)} className={ancho ?? campo} />
    </label>
  );
}

/** 0170: the draft of a feria (shared by the cambio and the closing sections): what is saved, and a save that keeps the other fields. */
function useBorrador(sessionId: string) {
  const q = useBorradorCierre(sessionId);
  const guardar = useGuardarBorrador(sessionId);
  const b: BorradorCierre = q.data ?? { cambio: null, contado: null, devueltos: {} };
  const cambiar = (patch: Partial<BorradorCierre>) => guardar.mutate({ ...b, ...patch });
  const estado = guardar.isPending ? 'Guardando…' : guardar.isSuccess ? 'Guardado' : '';
  return { b, cargando: q.isLoading, error: q.error ?? guardar.error, cambiar, estado };
}

/**
 * 0170 (owner 2026-12-19): the cambio is loaded before the feria starts (ADMIN). 0171 (owner 2026-12-20): the cash discount is decided per
 * feria, here, for the presentaciones of its load; it comes with the last one used and what is set becomes the default of the next ferias.
 */
function CambioSeccion({ d }: { d: FeriaDetalle }) {
  const { b, cargando, error, cambiar, estado } = useBorrador(d.id);
  const { descuentoFeria } = useFeriaV2Mutations();
  return (
    <section className={seccion}>
      <div className="flex items-center justify-between gap-2">
        <h3 className={tituloSeccion}>Antes de empezar</h3>
        {(estado || descuentoFeria.isPending) && <span className="text-xs text-gray-500">{descuentoFeria.isPending ? 'Guardando…' : estado}</span>}
      </div>
      {cargando ? <p className="text-sm text-gray-500">Cargando…</p> : (
        <CampoBorrador etiquetaTexto="Cambio: plata que se lleva para dar vuelto (al cerrar se resta del efectivo contado)" valor={b.cambio}
          onGuardar={(v) => cambiar({ cambio: v })} />
      )}
      <div className="space-y-1">
        <p className="text-sm font-medium text-[#2C2419]">Descuento por pago en efectivo en esta feria</p>
        <p className="text-xs text-gray-500">Cuánto menos paga cada presentación en efectivo (0 = sin descuento). Las promos no llevan. Viene con el que usaste la última vez.</p>
        {d.items.map((i) => (
          <CampoBorrador key={i.producto_id} ancho="w-28 border border-gray-300 rounded-lg px-2 py-1"
            etiquetaTexto={<span className="flex-1 text-sm">{i.nombre} <span className="text-xs text-gray-500">(minorista {formatoPesos(i.precio)} por {unidad(i.nombre, 1)})</span></span>}
            valor={i.descuento_efectivo ?? 0}
            onGuardar={(v) => descuentoFeria.mutate({ sessionId: d.id, productoId: i.producto_id, monto: v ?? 0 })} />
        ))}
      </div>
      {error ?? descuentoFeria.error ? <p className="text-sm text-red-700">{errorMessage(error ?? descuentoFeria.error)}</p> : null}
    </section>
  );
}

/**
 * 0170 (owner 2026-12-19): the closing at the bottom of the open feria — maples que volvieron and efectivo contado (saved as a draft in the
 * database), the summary computed by the backend (feria_cierre_preview) from what is saved, then «Cerrar feria» (one call, idempotent).
 * Every expense needs its category first (set it in «Lo cargado», above; the backend refuses the closing otherwise).
 */
function CierreSeccion({ d }: { d: FeriaDetalle }) {
  const { b, cargando, error: errorBorrador, cambiar, estado } = useBorrador(d.id);
  const { cerrar } = useFeriaV2Mutations();
  const cuentas = useFinancialAccounts();
  const cajas = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH');
  const cajaChica = cajas.find((a) => /caja\s*chica/i.test(a.nombre));
  const [cuenta, setCuenta] = useState<string | null>(null);
  const [clave] = useState(() => `FERIA-CIERRE-${crypto.randomUUID()}`);
  const det = useFeriaDetalle(d.id);
  const devueltos = Object.fromEntries(d.items.map((i) => [i.producto_id, b.devueltos[i.producto_id] ?? 0]));
  const entrada = { sessionId: d.id, devueltos, contado: b.contado ?? 0, cambio: b.cambio ?? 0 };
  const listo = !cargando && b.contado !== null;
  const preview = useQuery({
    queryKey: ['feria', 'v2', 'preview', d.id, entrada, det.dataUpdatedAt],
    queryFn: () => previewCierre(supabase, entrada),
    enabled: listo,
  });
  const cuentaId = cuenta ?? cajaChica?.id ?? '';
  const sinCategoria = d.gastos.filter((g) => !g.anulada && !g.expense_category_id);
  const error = cerrar.error ?? preview.error ?? errorBorrador ?? cuentas.error;
  return (
    <section id={`cierre-${d.id}`} className="rounded-lg border-2 border-[#A8552E] bg-[#FBF3EC] p-3 space-y-3 scroll-mt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-bold text-amber-900">Cierre de la feria</h3>
        {estado && <span className="text-xs text-gray-500">{estado}</span>}
      </div>
      <p className="text-xs text-[#6B5D45]">Lo que escribas queda guardado (lo ves desde cualquier celular). No se registra nada hasta «Cerrar feria».</p>
      {cargando ? <p className="text-sm text-gray-500">Cargando…</p> : (
        <>
          <div className={seccion}>
            <h4 className={tituloSeccion}>Lo que volvió sin vender</h4>
            {d.items.map((i) => (
              <CampoBorrador key={i.producto_id} entero ancho="w-24 border border-gray-300 rounded-lg px-2 py-1"
                etiquetaTexto={<span className="flex-1 text-sm">{i.nombre} <span className="text-xs text-gray-500">(salieron {i.cargado ?? '—'} {unidad(i.nombre, i.cargado ?? 0)})</span></span>}
                valor={b.devueltos[i.producto_id] ?? null}
                onGuardar={(v) => {
                  const dev = { ...b.devueltos };
                  if (v === null) delete dev[i.producto_id]; else dev[i.producto_id] = v;
                  cambiar({ devueltos: dev });
                }} />
            ))}
          </div>
          <div className={seccion}>
            <h4 className={tituloSeccion}>La plata</h4>
            <CampoBorrador etiquetaTexto="Efectivo contado (todo lo que volvió en efectivo)" valor={b.contado} onGuardar={(v) => cambiar({ contado: v })} />
            <p className="text-xs text-gray-500">Cambio cargado arriba: {b.cambio === null ? 'sin cargar' : formatoPesos(b.cambio)}.</p>
            <label className={etiqueta}>El efectivo entra a
              <select value={cuentaId} onChange={(e) => setCuenta(e.target.value)} className={campo}>
                <option value="">Elegir caja…</option>
                {cajas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
              </select>
            </label>
            <p className="text-xs text-gray-500">Mercado Pago: se toma solo — todo lo que entró a Mercado Pago el día de la feria menos los cobros de pedidos y de cuentas corrientes registrados ese día.</p>
          </div>
        </>
      )}
      {sinCategoria.length > 0 && (
        <p className="text-xs font-semibold text-amber-800">Falta la categoría de {sinCategoria.length} gasto{sinCategoria.length === 1 ? '' : 's'} (en «Lo cargado», arriba, filtro «Gastos»): sin eso no se puede cerrar.</p>
      )}
      {error ? <div className="bg-red-100 border border-red-300 text-red-800 px-3 py-2 rounded-lg text-sm">{errorMessage(error)}</div> : null}
      {!listo && !cargando && <p className="text-xs text-gray-500">Cargá el efectivo contado para ver cuánto debería haber, cuánto hay y la diferencia.</p>}
      {listo && preview.isLoading && <p className="text-sm text-gray-500">Calculando…</p>}
      {listo && preview.data && (
        <div className={seccion}>
          <h4 className={tituloSeccion}>Resumen</h4>
          <CalcDetalle c={preview.data} d={d} />
          <button onClick={() => cerrar.mutate({ ...entrada, cashAccountId: cuentaId, idempotencyKey: clave })}
            disabled={cerrar.isPending || preview.isFetching || cuentaId === '' || sinCategoria.length > 0}
            className="w-full px-4 py-3 bg-[#A8552E] text-white rounded-lg font-semibold hover:bg-[#8B4423] disabled:opacity-50">
            {cerrar.isPending ? 'Cerrando…' : 'Cerrar feria'}
          </button>
        </div>
      )}
    </section>
  );
}

function ReabrirModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { reabrir } = useFeriaV2Mutations();
  const [motivo, setMotivo] = useState('');
  return (
    <Modal titulo={`Reabrir ${d.etiqueta}`} onClose={onClose} puedeGuardar={motivo.trim() !== ''} guardando={reabrir.isPending} error={reabrir.error} textoGuardar="Reabrir"
      onSubmit={() => reabrir.mutate({ sessionId: d.id, motivo }, { onSuccess: onClose })}>
      <p className="text-sm text-gray-700">Se deshacen el cierre y todo lo que generó (pedidos, cobros, cobros de cuenta corriente, gastos en Caja y el redondeo). La feria vuelve a quedar abierta para corregirla y cerrarla de nuevo.</p>
      <label className={etiqueta}>Motivo<input type="text" maxLength={200} value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} /></label>
    </Modal>
  );
}

const mesActual = () => getTodayDate().slice(0, 7);
const finDeMes = (mes: string) => {
  const [y, m] = mes.split('-').map(Number);
  return `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
};

/** Units per presentación, merma % (red above 3 %), importe / precio promedio of the client sales (0155), total público per feria — from feria_reporte. */
export function FeriaResumen() {
  const [mes, setMes] = useState(mesActual());
  const rep = useFeriaReporte(`${mes}-01`, finDeMes(mes));
  const r = rep.data;
  return (
    <div className="space-y-3">
      <label className="text-sm text-[#6B5D45]">Mes <input type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} className="ml-2 border border-gray-300 rounded px-2 py-1" /></label>
      {rep.error ? <p className="text-sm text-red-700">{errorMessage(rep.error)}</p> : null}
      {rep.isLoading || !r ? <p className="text-sm text-gray-500">Cargando…</p> : r.ferias_cerradas === 0 ? <p className="text-sm text-[#8A7A5C]">No hay ferias cerradas en el mes.</p> : (
        <>
          <p className="text-sm text-[#2C2419]">{r.ferias_cerradas} feria{r.ferias_cerradas === 1 ? '' : 's'} cerrada{r.ferias_cerradas === 1 ? '' : 's'} ·
            {' '}<span className={colorDif(r.diferencia_total)}>{diferenciaTexto(r.diferencia_total)}</span> en el mes</p>
          <div className="overflow-x-auto bg-white rounded-lg border border-[#E4DCC8]">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-[#6B5D45]">
                <th className="p-2">Presentación</th><th className="p-2">Cargado</th><th className="p-2">Vendido</th><th className="p-2">Público / clientes</th>
                <th className="p-2">Merma</th><th className="p-2">Importe a clientes</th><th className="p-2">Precio promedio a clientes</th>
              </tr></thead>
              <tbody>
                {r.productos.map((p) => (
                  <tr key={p.producto_id} className="border-t border-[#E4DCC8]">
                    <td className="p-2 font-semibold">{p.nombre}</td><td className="p-2">{p.cargado}</td><td className="p-2">{p.vendido}</td>
                    <td className="p-2">{p.publico} / {p.clientes}</td>
                    <td className={`p-2 ${p.merma_alerta ? 'text-red-700 font-semibold' : ''}`}>{p.merma} ({pct(p.merma_pct)})</td>
                    <td className="p-2">{formatoPesos(p.importe)}</td><td className="p-2">{p.precio_promedio === null ? '—' : formatoPesos(p.precio_promedio)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="space-y-1">
            {r.ferias.map((f) => (
              <p key={f.cierre_id} className="text-xs text-[#6B5D45]">
                <b className="text-[#2C2419]">{f.etiqueta}</b>{f.total_publico !== undefined ? <> · venta al público {formatoPesos(f.total_publico)}</> : null} · teórico {formatoPesos(f.esperado)} · MP {formatoPesos(f.mp_feria)} · gastos {formatoPesos(f.gastos)} ·{' '}
                <span className={colorDif(f.diferencia)}>{diferenciaTexto(f.diferencia)}</span>{f.merma_alerta && <span className="text-red-700 font-semibold"> · merma alta</span>}
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** The «Encargado feria» profiles: an existing login (e-mail) gets the role; baja deactivates it. */
export function FeriaEncargadas() {
  const enc = useEncargadas();
  const { alta, baja } = useFeriaV2Mutations();
  const [email, setEmail] = useState('');
  const [nombre, setNombre] = useState('');
  const [apellido, setApellido] = useState('');
  const [bajando, setBajando] = useState<{ id: string; nombre: string } | null>(null);
  return (
    <div className="space-y-3">
      <p className="text-xs text-[#6B5D45]">La encargada entra con su usuario y solo ve la pantalla de la feria abierta: carga ventas a clientes, cobros de cuenta corriente (ve el saldo del cliente), merma, promos, gastos y novedades. No ve el teórico ni el faltante / sobrante.</p>
      {enc.error ? <p className="text-sm text-red-700">{errorMessage(enc.error)}</p> : null}
      {(enc.data ?? []).map((e) => (
        <div key={e.id} className={`bg-white rounded-lg border border-[#E4DCC8] p-2 text-sm flex justify-between items-center ${e.activo ? '' : 'opacity-50'}`}>
          <span><b>{[e.nombre, e.apellido].filter(Boolean).join(' ') || e.email}</b> · {e.email}{e.activo ? '' : ' · dada de baja'}</span>
          {e.activo && <button onClick={() => setBajando({ id: e.id, nombre: e.nombre ?? e.email })} className="text-xs text-red-700 underline">Dar de baja</button>}
        </div>
      ))}
      <form onSubmit={(ev) => { ev.preventDefault(); alta.mutate({ email, nombre, apellido }, { onSuccess: () => { setEmail(''); setNombre(''); setApellido(''); } }); }}
        className="bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2">
        <p className="text-sm font-semibold text-[#2C2419]">Nueva encargada</p>
        <p className="text-xs text-gray-500">Primero tiene que existir su usuario (el e-mail con el que entra a la app).</p>
        <label className={etiqueta}>E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={campo} /></label>
        <div className="flex gap-2">
          <label className={`${etiqueta} flex-1`}>Nombre<input type="text" value={nombre} onChange={(e) => setNombre(e.target.value)} className={campo} /></label>
          <label className={`${etiqueta} flex-1`}>Apellido<input type="text" value={apellido} onChange={(e) => setApellido(e.target.value)} className={campo} /></label>
        </div>
        {alta.error ? <p className="text-xs text-red-700">{errorMessage(alta.error)}</p> : null}
        <button type="submit" disabled={email.trim() === '' || alta.isPending} className="px-4 py-2 bg-[#A8552E] text-white rounded-lg disabled:opacity-50">
          {alta.isPending ? 'Guardando…' : 'Dar de alta'}
        </button>
      </form>
      {bajando && (
        <Modal titulo="Dar de baja" onClose={() => setBajando(null)} puedeGuardar guardando={baja.isPending} error={baja.error} textoGuardar="Dar de baja"
          onSubmit={() => baja.mutate(bajando.id, { onSuccess: () => setBajando(null) })}>
          <p className="text-sm text-gray-700">¿Dar de baja a {bajando.nombre}? Ya no va a poder cargar en la feria.</p>
        </Modal>
      )}
    </div>
  );
}
