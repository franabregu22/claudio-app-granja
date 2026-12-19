import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';
import { previewCierre, type FeriaCalc, type FeriaDetalle, type FeriaSesion } from '../../target/feriaV2';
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
import { useDescuentosEfectivo, useEncargadas, useFeriaDetalle, useFeriaReporte, useFerias, useFeriaV2Mutations } from './useFeriaV2';

export const diferenciaTexto = (d: number) => (d === 0 ? 'sin diferencia' : d < 0 ? `faltante ${formatoPesos(-d)}` : `sobrante ${formatoPesos(d)}`);
const colorDif = (d: number) => (d === 0 ? 'text-green-700' : d < 0 ? 'text-red-700' : 'text-amber-700');
const pct = (x: number) => `${x.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

const CIERRE_ACTIVO = 'feria-cierre-activo';
const leerActivo = () => { try { return localStorage.getItem(CIERRE_ACTIVO); } catch { return null; } };

/** ADMIN: the V2 ferias (0153) — open the day before, follow the loads, close the next day (0155: on its own screen), reopen. */
export function FeriasV2() {
  const desde = shiftDate(getTodayDate(), -120);
  const ferias = useFerias(desde);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [nueva, setNueva] = useState(false);
  const [descuentos, setDescuentos] = useState(false);
  const [cerrando, setCerrandoState] = useState<string | null>(leerActivo);
  const setCerrando = (id: string | null) => {
    try { if (id) localStorage.setItem(CIERRE_ACTIVO, id); else localStorage.removeItem(CIERRE_ACTIVO); } catch { /* sin almacenamiento: solo en memoria */ }
    setCerrandoState(id);
  };
  if (cerrando) return <CierrePantalla id={cerrando} onVolver={() => setCerrando(null)} onTerminado={(id) => { setCerrando(null); setAbierta(id); }} />;
  return (
    <div className="space-y-3">
      <div className="flex justify-end gap-2">
        <button onClick={() => setDescuentos(true)} className="text-sm px-4 py-2 border border-[#A8552E] text-[#A8552E] rounded-lg hover:bg-[#F5EFE3]">Descuento en efectivo</button>
        <button onClick={() => setNueva(true)} className="text-sm px-4 py-2 bg-[#A8552E] text-white rounded-lg hover:bg-[#8B4423]">Nueva feria</button>
      </div>
      {ferias.error ? <p className="text-sm text-red-700">{errorMessage(ferias.error)}</p> : null}
      {ferias.isLoading ? <p className="text-sm text-gray-500">Cargando ferias…</p> : (ferias.data ?? []).length === 0 ? (
        <p className="text-sm text-[#8A7A5C]">No hay ferias cargadas. Usá «Nueva feria» el día anterior.</p>
      ) : (ferias.data ?? []).map((f) => (
        <FeriaCard key={f.id} f={f} abierta={abierta === f.id} onToggle={() => setAbierta(abierta === f.id ? null : f.id)} onCerrar={() => setCerrando(f.id)} />
      ))}
      {nueva && <FeriaCargaModal onClose={() => setNueva(false)} onAbierta={setAbierta} />}
      {descuentos && <DescuentoEfectivoModal onClose={() => setDescuentos(false)} />}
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

function FeriaCard({ f, abierta, onToggle, onCerrar }: { f: FeriaSesion; abierta: boolean; onToggle: () => void; onCerrar: () => void }) {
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
      {abierta && <div className="px-3 pb-3 border-t border-[#E4DCC8] bg-[#FAF6EE] pt-3"><FeriaDetalleAdmin id={f.id} onCerrar={onCerrar} /></div>}
    </div>
  );
}

function FeriaDetalleAdmin({ id, onCerrar }: { id: string; onCerrar: () => void }) {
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
        {abierta && <button onClick={onCerrar} className="text-sm px-3 py-2 rounded-lg bg-[#A8552E] text-white hover:bg-[#8B4423]">Cerrar feria</button>}
        {!abierta && vigente && <button onClick={() => setModal('REABRIR')} className="text-sm px-3 py-2 rounded-lg border border-red-300 text-red-700">Reabrir</button>}
      </div>
      {vigente && (
        <section className="bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2">
          <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Cierre</h3>
          {vigente.cerrado_por && <p className="text-xs text-[#6B5D45]">Cerró: <b>{vigente.cerrado_por}</b> · {fechaHora(vigente.created_at)}</p>}
          <CalcDetalle c={vigente.resumen} />
        </section>
      )}
      <FeriaPlanilla d={d} admin editable={abierta} />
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
export function CalcDetalle({ c }: { c: FeriaCalc }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="text-left text-[#6B5D45]">
            <th className="py-1 pr-2">Presentación</th><th className="pr-2">Cargado</th><th className="pr-2">Devuelto</th><th className="pr-2">Merma</th>
            <th className="pr-2">Clientes</th><th className="pr-2">Público</th><th>En promo</th>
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
      {c.lineas_reales ? <ResumenCierre c={c} /> : (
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

/** 0155: the venta al público — what there should be (teórico) against what there is (efectivo + Mercado Pago), then what gets recorded. */
function ResumenCierre({ c }: { c: FeriaCalc }) {
  const Tarjeta = ({ titulo, valor, color, children }: { titulo: string; valor: string; color?: string; children: ReactNode }) => (
    <div className="rounded-lg border border-[#E4DCC8] bg-white p-3 space-y-1">
      <p className="text-xs font-semibold uppercase text-[#6B5D45]">{titulo}</p>
      <p className={`text-xl font-bold ${color ?? 'text-[#2C2419]'}`}>{valor}</p>
      <div className="text-xs space-y-0.5">{children}</div>
    </div>
  );
  return (
    <div className="space-y-3">
      <p className="text-xs text-[#6B5D45]">Venta al público (lo que no se cargó como venta a cliente):</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <Tarjeta titulo="Debería tener" valor={formatoPesos(c.esperado)}>
          <FilaCalc l="Maples vendidos al público a precio minorista" v={formatoPesos(c.a_precio_de_lista)} />
          {c.descuento_promos !== 0 && <FilaCalc l="Menos descuento de promos" v={`− ${formatoPesos(c.descuento_promos)}`} />}
          {(c.descuento_efectivo ?? 0) !== 0 && (
            <FilaCalc l={`Menos descuento por efectivo (estimado: ${pct(c.pct_efectivo ?? 0)} se pagó en efectivo)`} v={`− ${formatoPesos(c.descuento_efectivo ?? 0)}`} />
          )}
        </Tarjeta>
        <Tarjeta titulo="Tengo" valor={formatoPesos(c.real)}>
          <FilaCalc l="Efectivo contado" v={formatoPesos(c.efectivo_contado)} />
          {(c.cambio ?? 0) !== 0 && <FilaCalc l="Menos el cambio que se llevó" v={`− ${formatoPesos(c.cambio ?? 0)}`} />}
          {c.gastos !== 0 && <FilaCalc l="Más gastos pagados con esa plata" v={`+ ${formatoPesos(c.gastos)}`} />}
          {c.efectivo_clientes !== 0 && <FilaCalc l="Menos efectivo de ventas a clientes" v={`− ${formatoPesos(c.efectivo_clientes)}`} />}
          {(c.cobros_efectivo ?? 0) !== 0 && <FilaCalc l="Menos cobros de cuenta corriente en efectivo" v={`− ${formatoPesos(c.cobros_efectivo ?? 0)}`} />}
          <FilaCalc l="= Efectivo del público" v={formatoPesos(c.efectivo_publico)} fuerte />
          <FilaCalc l={`Mercado Pago de la feria (${formatoPesos(c.mp_ingresos)} del día − ${formatoPesos(c.mp_descontado)} de pedidos y cuentas corrientes)`} v={`+ ${formatoPesos(c.mp_feria)}`} />
        </Tarjeta>
        <Tarjeta titulo="Diferencia" valor={c.diferencia === 0 ? 'Sin diferencia' : `${c.diferencia < 0 ? 'Falta' : 'Sobra'} ${formatoPesos(Math.abs(c.diferencia))}`} color={colorDif(c.diferencia)}>
          <p className="text-[#6B5D45]">Tengo − Debería tener. Es informativa: se registra la plata que hay, no el teórico.</p>
        </Tarjeta>
      </div>
      <div className="rounded-lg border border-[#E4DCC8] bg-white p-3 space-y-0.5">
        <p className="text-xs font-semibold uppercase text-[#6B5D45] pb-1">Lo que se registra al cerrar</p>
        <FilaCalc l={`Pedido «Venta feria» a Consumidor Final (una sola línea, la plata que hay)`} v={formatoPesos(c.total_real ?? 0)} fuerte />
        {(c.ajuste ?? 0) !== 0 && <FilaCalc l="Ajuste de caja" v={formatoPesos(c.ajuste ?? 0)} />}
        <FilaCalc l="Entra a la caja (una sola línea de efectivo: contado − cambio)" v={formatoPesos(c.caja_efectivo ?? 0)} fuerte />
        {c.importe_clientes !== 0 && <FilaCalc l="Ventas a otro precio o a cuenta (cada una a su pedido)" v={formatoPesos(c.importe_clientes)} />}
        {(c.cc_clientes ?? 0) !== 0 && <FilaCalc l="… de esas, a cuenta corriente (quedan debiendo, no entran en caja)" v={formatoPesos(c.cc_clientes ?? 0)} />}
        {((c.cobros_efectivo ?? 0) + (c.cobros_mp ?? 0)) !== 0 && (
          <FilaCalc l="Cobros de cuenta corriente (bajan la deuda de cada cliente)" v={formatoPesos((c.cobros_efectivo ?? 0) + (c.cobros_mp ?? 0))} />
        )}
        {c.gastos !== 0 && <FilaCalc l="Gastos de la feria (en Caja, con su categoría)" v={formatoPesos(c.gastos)} />}
      </div>
    </div>
  );
}

interface Borrador { devueltos: Record<string, string>; contado: string; cambio: string; cuenta: string | null; clave: string }
const claveBorrador = (id: string) => `feria-cierre-borrador:${id}`;
function leerBorrador(id: string): Borrador {
  try {
    const b = JSON.parse(localStorage.getItem(claveBorrador(id)) ?? 'null') as Partial<Borrador> | null;
    if (b && typeof b === 'object') {
      return { devueltos: b.devueltos ?? {}, contado: b.contado ?? '', cambio: b.cambio ?? '', cuenta: b.cuenta ?? null, clave: b.clave ?? `FERIA-CIERRE-${crypto.randomUUID()}` };
    }
  } catch { /* borrador ilegible: se empieza de nuevo */ }
  return { devueltos: {}, contado: '', cambio: '', cuenta: null, clave: `FERIA-CIERRE-${crypto.randomUUID()}` };
}
const borrarBorrador = (id: string) => { try { localStorage.removeItem(claveBorrador(id)); } catch { /* nada */ } };

/**
 * 0155: the closing on its own screen. What is typed is a draft kept in this browser (localStorage) until the feria is closed, so
 * leaving to another tab loses nothing; nothing is written until «Cerrar feria» (one call, idempotent with the draft's key).
 * Every expense needs its category first (the backend refuses the closing otherwise).
 */
function CierrePantalla({ id, onVolver, onTerminado }: { id: string; onVolver: () => void; onTerminado: (id: string) => void }) {
  const det = useFeriaDetalle(id);
  const { cerrar, categoria } = useFeriaV2Mutations();
  const cuentas = useFinancialAccounts();
  const cajas = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH');
  const cajaChica = cajas.find((a) => /caja\s*chica/i.test(a.nombre));
  const [b, setB] = useState<Borrador>(() => leerBorrador(id));
  const [calc, setCalc] = useState<FeriaCalc | null>(null);
  const [calcError, setCalcError] = useState<unknown>(null);
  const [calculando, setCalculando] = useState(false);
  const [cerrado, setCerrado] = useState<FeriaCalc | null>(null);
  useEffect(() => {
    if (cerrado) return;
    try { localStorage.setItem(claveBorrador(id), JSON.stringify(b)); } catch { /* sin almacenamiento */ }
  }, [b, id, cerrado]);

  if (det.isLoading) return <p className="text-sm text-gray-500">Cargando…</p>;
  if (det.error || !det.data) {
    return <div className="space-y-2"><p className="text-sm text-red-700">{errorMessage(det.error)}</p><button onClick={onVolver} className="text-sm underline">Volver a ferias</button></div>;
  }
  const d = det.data;
  const volver = (
    <button onClick={onVolver} className="flex items-center gap-1 text-sm text-[#A8552E] hover:underline"><ArrowLeft className="w-4 h-4" /> Volver a ferias</button>
  );
  if (cerrado) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-bold text-amber-900">Feria cerrada — {d.etiqueta} · {d.lugar}</h2>
        <CalcDetalle c={cerrado} />
        <button onClick={() => onTerminado(id)} className="px-4 py-2 bg-[#A8552E] text-white rounded-lg">Listo</button>
      </div>
    );
  }
  if (d.estado !== 'OPEN') {
    return <div className="space-y-2">{volver}<p className="text-sm text-[#6B5D45]">{d.etiqueta} ya está cerrada.</p></div>;
  }

  const cuentaId = b.cuenta ?? cajaChica?.id ?? '';
  const dev = Object.fromEntries(d.items.map((i) => [i.producto_id, Number(b.devueltos[i.producto_id] || 0)]));
  const datosOk = b.contado.trim() !== '' && Number(b.contado) >= 0 && Number(b.cambio || 0) >= 0 && Object.values(dev).every((x) => Number.isInteger(x) && x >= 0);
  const gastos = d.gastos.filter((g) => !g.anulada);
  const sinCategoria = gastos.filter((g) => !g.expense_category_id);
  const cambiar = (patch: Partial<Borrador>) => { setB({ ...b, ...patch }); setCalc(null); setCalcError(null); };
  const entrada = { sessionId: d.id, devueltos: dev, contado: Number(b.contado), cambio: Number(b.cambio || 0) };
  const calcular = async () => {
    setCalculando(true); setCalcError(null);
    try { setCalc(await previewCierre(supabase, entrada)); } catch (e) { setCalcError(e); } finally { setCalculando(false); }
  };
  const cerrarFeria = () => cerrar.mutate({ ...entrada, cashAccountId: cuentaId, idempotencyKey: b.clave }, {
    onSuccess: (r) => { borrarBorrador(id); setCerrado(r as FeriaCalc); },
  });
  const descartar = () => { borrarBorrador(id); setB(leerBorrador(id)); setCalc(null); setCalcError(null); };
  const seccion = 'bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2';
  const titulo = 'text-sm font-semibold text-[#6B5D45] uppercase';
  const error = cerrar.error ?? calcError ?? cuentas.error ?? categoria.error;

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {volver}
        <button onClick={descartar} className="text-xs text-gray-500 underline">Descartar lo escrito</button>
      </div>
      <div>
        <h2 className="text-lg font-bold text-amber-900">Cerrar {d.etiqueta} · {d.lugar}</h2>
        <p className="text-xs text-[#6B5D45]">Lo que escribas queda guardado en este navegador aunque vayas a otra solapa. No se registra nada hasta «Cerrar feria».</p>
      </div>

      <section className={seccion}>
        <h3 className={titulo}>1. Maples que volvieron sin vender</h3>
        {d.items.map((i) => (
          <div key={i.producto_id} className="flex gap-2 items-center">
            <span className="flex-1 text-sm">{i.nombre} <span className="text-xs text-gray-500">(salieron {i.cargado ?? '—'})</span></span>
            <NumeroInput min="0" inputMode="numeric" aria-label={`Devueltos de ${i.nombre}`} value={b.devueltos[i.producto_id] ?? ''}
              onChange={(e) => cambiar({ devueltos: { ...b.devueltos, [i.producto_id]: e.target.value } })} className="w-24 border border-gray-300 rounded-lg px-2 py-1" />
          </div>
        ))}
      </section>

      <section className={seccion}>
        <h3 className={titulo}>2. La plata</h3>
        <label className={etiqueta}>Efectivo contado (todo lo que volvió en efectivo)<NumeroInput min="0" value={b.contado} onChange={(e) => cambiar({ contado: e.target.value })} className={campo} /></label>
        <label className={etiqueta}>Cambio (lo que se llevó para dar vuelto; se resta del contado)<NumeroInput min="0" value={b.cambio} onChange={(e) => cambiar({ cambio: e.target.value })} className={campo} /></label>
        <label className={etiqueta}>El efectivo entra a
          <select value={cuentaId} onChange={(e) => cambiar({ cuenta: e.target.value })} className={campo}>
            <option value="">Elegir caja…</option>
            {cajas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
          </select>
        </label>
        <p className="text-xs text-gray-500">Mercado Pago: se toma solo — todo lo que entró a Mercado Pago el día de la feria menos los cobros de pedidos y de cuentas corrientes registrados ese día.</p>
      </section>

      <section className={seccion}>
        <h3 className={titulo}>3. Gastos de la feria: categoría</h3>
        {gastos.length === 0 ? <p className="text-xs text-[#8A7A5C]">Sin gastos.</p> : gastos.map((g) => (
          <div key={g.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="flex-1"><b>{formatoPesos(g.importe)}</b> · {g.concepto}{g.por ? <span className="text-xs text-gray-500"> · cargó {g.por}</span> : null}</span>
            <select value={g.expense_category_id ?? ''} disabled={categoria.isPending} aria-label={`Categoría de ${g.concepto}`}
              onChange={(e) => e.target.value && categoria.mutate({ gastoId: g.id, categoryId: e.target.value })}
              className={`text-sm border rounded px-2 py-1 ${g.expense_category_id ? 'border-gray-300' : 'border-amber-500 bg-amber-50'}`}>
              {!g.expense_category_id && <option value="">Elegir categoría…</option>}
              {d.categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </div>
        ))}
        {sinCategoria.length > 0 && <p className="text-xs font-semibold text-amber-800">Falta la categoría de {sinCategoria.length} gasto{sinCategoria.length === 1 ? '' : 's'}: sin eso no se puede cerrar.</p>}
      </section>

      <div className="flex flex-wrap gap-2">
        <button onClick={() => void calcular()} disabled={!datosOk || calculando} className="px-4 py-2 rounded-lg border border-[#A8552E] text-[#A8552E] disabled:opacity-50">
          {calculando ? 'Calculando…' : calc ? 'Volver a calcular' : 'Calcular'}
        </button>
      </div>
      {error ? <div className="bg-red-100 border border-red-300 text-red-800 px-3 py-2 rounded-lg text-sm">{errorMessage(error)}</div> : null}

      {calc && (
        <section className={seccion}>
          <h3 className={titulo}>4. Resumen</h3>
          <CalcDetalle c={calc} />
          <button onClick={cerrarFeria} disabled={cerrar.isPending || cuentaId === '' || sinCategoria.length > 0 || !datosOk}
            className="w-full px-4 py-3 bg-[#A8552E] text-white rounded-lg font-semibold hover:bg-[#8B4423] disabled:opacity-50">
            {cerrar.isPending ? 'Cerrando…' : 'Cerrar feria'}
          </button>
        </section>
      )}
      {!calc && <p className="text-xs text-gray-500">«Calcular» muestra cuánto debería haber, cuánto hay, la diferencia y lo que se registra. Todavía no cierra nada.</p>}
    </div>
  );
}

/** 0170: the cash discount of each presentación (N1 / N2 / XL $500; promos never carry it). Each change is saved on its own. */
function DescuentoEfectivoModal({ onClose }: { onClose: () => void }) {
  const lista = useDescuentosEfectivo();
  const { descuento } = useFeriaV2Mutations();
  const [montos, setMontos] = useState<Record<string, string>>({});
  const filas = lista.data ?? [];
  const cambios = filas.filter((f) => montos[f.producto_id] !== undefined && montos[f.producto_id] !== '' && Number(montos[f.producto_id]) !== f.monto);
  const guardar = async () => {
    for (const f of cambios) await descuento.mutateAsync({ productoId: f.producto_id, monto: Number(montos[f.producto_id]) });
    onClose();
  };
  return (
    <Modal titulo="Descuento por pago en efectivo" onClose={onClose} puedeGuardar={cambios.length > 0 && cambios.every((f) => Number(montos[f.producto_id]) >= 0)}
      guardando={descuento.isPending} error={descuento.error ?? lista.error} onSubmit={() => { void guardar().catch(() => undefined); }}>
      <p className="text-sm text-gray-700">Cuánto menos paga cada presentación en efectivo (0 = sin descuento). Las promos no llevan descuento. Al cerrar la feria, lo que no entró por Mercado Pago se toma como pagado en efectivo y el «debería tener» resta este descuento.</p>
      {lista.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : filas.map((f) => (
        <label key={f.producto_id} className={etiqueta}>
          {f.nombre}{f.precio !== null ? ` (minorista ${formatoPesos(f.precio)})` : ''}
          <NumeroInput min="0" inputMode="numeric" aria-label={`Descuento en efectivo de ${f.nombre}`} value={montos[f.producto_id] ?? f.monto}
            onChange={(e) => setMontos((m) => ({ ...m, [f.producto_id]: e.target.value }))} className={campo} />
        </label>
      ))}
    </Modal>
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
