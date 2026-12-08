import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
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
import { useEncargadas, useFeriaDetalle, useFeriaReporte, useFerias, useFeriaV2Mutations } from './useFeriaV2';

export const diferenciaTexto = (d: number) => (d === 0 ? 'sin diferencia' : d < 0 ? `faltante ${formatoPesos(-d)}` : `sobrante ${formatoPesos(d)}`);
const colorDif = (d: number) => (d === 0 ? 'text-green-700' : d < 0 ? 'text-red-700' : 'text-amber-700');
const pct = (x: number) => `${x.toLocaleString('es-AR', { maximumFractionDigits: 1 })} %`;

/** ADMIN: the V2 ferias (0153) — open the day before, follow the loads, close the next day, reopen. */
export function FeriasV2() {
  const desde = shiftDate(getTodayDate(), -120);
  const ferias = useFerias(desde);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [nueva, setNueva] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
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
    <span className="text-[#6B5D45]">{f.estado === 'OPEN' ? 'Abierta · ' : ''}{f.items.map((i) => `${i.cargado} ${i.nombre}`).join(' · ')}</span>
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
  const [modal, setModal] = useState<'CARGA' | 'CIERRE' | 'REABRIR' | null>(null);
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
        {abierta && <button onClick={() => setModal('CIERRE')} className="text-sm px-3 py-2 rounded-lg bg-[#A8552E] text-white hover:bg-[#8B4423]">Cerrar feria</button>}
        {!abierta && vigente && <button onClick={() => setModal('REABRIR')} className="text-sm px-3 py-2 rounded-lg border border-red-300 text-red-700">Reabrir</button>}
      </div>
      {vigente && (
        <section className="bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2">
          <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Cierre</h3>
          <CalcDetalle c={vigente.resumen} />
        </section>
      )}
      <FeriaPlanilla d={d} admin editable={abierta} />
      {anulados.length > 0 && (
        <section className="text-xs text-gray-600 space-y-1">
          <p className="font-semibold uppercase">Cierres anulados (reabierta)</p>
          {anulados.map((c) => (
            <p key={c.id}>{c.created_at.slice(0, 10)}: esperado {formatoPesos(c.esperado)} · {diferenciaTexto(c.diferencia)}{c.motivo_anulacion ? ` · motivo: ${c.motivo_anulacion}` : ''}</p>
          ))}
        </section>
      )}
      {modal === 'CARGA' && <FeriaCargaModal sesion={d} onClose={() => setModal(null)} />}
      {modal === 'CIERRE' && <CierreV2Modal d={d} onClose={() => setModal(null)} />}
      {modal === 'REABRIR' && <ReabrirModal d={d} onClose={() => setModal(null)} />}
    </div>
  );
}

/** Every number comes from feria_calc (preview / closing): React only shows it. */
export function CalcDetalle({ c }: { c: FeriaCalc }) {
  const Fila = ({ l, v, fuerte, color }: { l: string; v: string; fuerte?: boolean; color?: string }) => (
    <div className={`flex justify-between gap-2 ${fuerte ? 'font-semibold text-[#2C2419]' : 'text-[#6B5D45]'}`}><span>{l}</span><span className={color}>{v}</span></div>
  );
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
      {c.lineas_reales ? (
        <div className="space-y-0.5">
          <Fila l="Venta al público a precio minorista (teórico)" v={formatoPesos(c.a_precio_de_lista)} />
          {c.descuento_promos !== 0 && <Fila l="Descuento por promos" v={`− ${formatoPesos(c.descuento_promos)}`} />}
          <Fila l="Teórico de la venta al público" v={formatoPesos(c.esperado)} fuerte />
          <p className="pt-1 text-xs font-semibold text-[#6B5D45] uppercase">Plata real</p>
          <Fila l="Efectivo contado" v={formatoPesos(c.efectivo_contado)} />
          {(c.cambio ?? 0) !== 0 && <Fila l="Cambio" v={`− ${formatoPesos(c.cambio ?? 0)}`} />}
          {c.gastos !== 0 && <Fila l="Gastos pagados con la caja" v={`+ ${formatoPesos(c.gastos)}`} />}
          {c.efectivo_clientes !== 0 && <Fila l="Efectivo de ventas a clientes" v={`− ${formatoPesos(c.efectivo_clientes)}`} />}
          {(c.cobros_efectivo ?? 0) !== 0 && <Fila l="Cobros de cuenta corriente en efectivo" v={`− ${formatoPesos(c.cobros_efectivo ?? 0)}`} />}
          <Fila l="Efectivo de la venta al público" v={formatoPesos(c.efectivo_publico)} />
          <Fila l={`Mercado Pago del día (${formatoPesos(c.mp_ingresos)}) menos cobros de pedidos y cuentas corrientes (${formatoPesos(c.mp_descontado)})`} v={formatoPesos(c.mp_feria)} />
          <Fila l="Venta al público (plata real: efectivo + Mercado Pago)" v={formatoPesos(c.real)} fuerte />
          <Fila l="Faltante / sobrante contra el teórico (informativo)" v={`${formatoPesos(c.diferencia)} (${diferenciaTexto(c.diferencia)})`} color={colorDif(c.diferencia)} />
          <p className="pt-1 text-xs font-semibold text-[#6B5D45] uppercase">Lo que se registra</p>
          {(c.lineas_reales ?? []).map((l) => (
            <Fila key={`${l.producto_id}-${l.promo ?? ''}`} l={`${l.nombre}${l.promo ? ` (${l.promo})` : ''}: ${l.cantidad} × ${formatoPesos(l.precio)} (minorista ${formatoPesos(l.precio_minorista)})`} v={formatoPesos(l.subtotal)} />
          ))}
          <Fila l="Pedido de la venta al público" v={formatoPesos(c.total_real ?? 0)} fuerte />
          {(c.ajuste ?? 0) !== 0 && <Fila l="Redondeo" v={formatoPesos(c.ajuste ?? 0)} />}
          <Fila l="Entra a la caja (una sola línea de efectivo)" v={formatoPesos(c.caja_efectivo ?? 0)} fuerte />
          {c.importe_clientes !== 0 && <Fila l="Ventas a clientes (van a sus pedidos)" v={formatoPesos(c.importe_clientes)} />}
          {(c.cc_clientes ?? 0) !== 0 && <Fila l="… de esas, a cuenta corriente (no entran en caja)" v={formatoPesos(c.cc_clientes ?? 0)} />}
          {(c.cobros_mp ?? 0) !== 0 && <Fila l="Cobros de cuenta corriente por Mercado Pago" v={formatoPesos(c.cobros_mp ?? 0)} />}
        </div>
      ) : (
        <div className="space-y-0.5">
          <Fila l="Venta al público a precio de feria" v={formatoPesos(c.a_precio_de_lista)} />
          {c.descuento_promos !== 0 && <Fila l="Descuento por promos" v={`− ${formatoPesos(c.descuento_promos)}`} />}
          <Fila l="Esperado de la venta al público" v={formatoPesos(c.esperado)} fuerte />
          <Fila l={`Mercado Pago del día (${formatoPesos(c.mp_ingresos)}) menos cobros de pedidos (${formatoPesos(c.mp_descontado)})`} v={formatoPesos(c.mp_feria)} />
          <Fila l="Efectivo contado" v={formatoPesos(c.efectivo_contado)} />
          {c.fondo_inicial !== 0 && <Fila l="Fondo inicial" v={`− ${formatoPesos(c.fondo_inicial)}`} />}
          {c.gastos !== 0 && <Fila l="Gastos pagados con la caja" v={`+ ${formatoPesos(c.gastos)}`} />}
          {c.efectivo_clientes !== 0 && <Fila l="Efectivo de ventas a clientes" v={`− ${formatoPesos(c.efectivo_clientes)}`} />}
          <Fila l="Efectivo de la venta al público" v={formatoPesos(c.efectivo_publico)} />
          <Fila l="Real (Mercado Pago + efectivo)" v={formatoPesos(c.real)} fuerte />
          <Fila l="Diferencia" v={`${formatoPesos(c.diferencia)} (${diferenciaTexto(c.diferencia)})`} fuerte color={colorDif(c.diferencia)} />
          {c.importe_clientes !== 0 && <Fila l="Ventas a clientes (van a sus pedidos)" v={formatoPesos(c.importe_clientes)} />}
        </div>
      )}
    </div>
  );
}

function CierreV2Modal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { cerrar } = useFeriaV2Mutations();
  const cuentas = useFinancialAccounts();
  const cajas = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH');
  const cajaChica = cajas.find((a) => /caja\s*chica/i.test(a.nombre));
  const [devueltos, setDevueltos] = useState<Record<string, string>>({});
  const [contado, setContado] = useState('');
  const [cambio, setCambio] = useState('');
  const [cuentaElegida, setCuentaElegida] = useState<string | null>(null);
  const [clave] = useState(() => `FERIA-CIERRE-${crypto.randomUUID()}`);
  const [calc, setCalc] = useState<FeriaCalc | null>(null);
  const [calcError, setCalcError] = useState<unknown>(null);
  const [calculando, setCalculando] = useState(false);
  const [cerrado, setCerrado] = useState<FeriaCalc | null>(null);
  const cuentaId = cuentaElegida ?? cajaChica?.id ?? '';
  const dev = Object.fromEntries(d.items.map((i) => [i.producto_id, Number(devueltos[i.producto_id] || 0)]));
  const datosOk = contado.trim() !== '' && Number(contado) >= 0 && Number(cambio || 0) >= 0 && Object.values(dev).every((x) => Number.isInteger(x) && x >= 0);
  const cambiar = (f: () => void) => { f(); setCalc(null); setCalcError(null); };
  const entrada = { sessionId: d.id, devueltos: dev, contado: Number(contado), cambio: Number(cambio || 0) };

  const calcular = async () => {
    setCalculando(true); setCalcError(null);
    try { setCalc(await previewCierre(supabase, entrada)); } catch (e) { setCalcError(e); } finally { setCalculando(false); }
  };
  if (cerrado) {
    return (
      <Modal titulo={`Feria cerrada — ${d.etiqueta}`} onClose={onClose} puedeGuardar guardando={false} textoGuardar="Listo" onSubmit={onClose}>
        <CalcDetalle c={cerrado} />
      </Modal>
    );
  }
  return (
    <Modal titulo={`Cerrar ${d.etiqueta}`} onClose={onClose} puedeGuardar={datosOk && cuentaId !== ''} guardando={calculando || cerrar.isPending}
      error={cerrar.error ?? calcError ?? cuentas.error} textoGuardar={calc ? 'Cerrar feria' : 'Calcular'}
      onSubmit={() => (calc ? cerrar.mutate({ ...entrada, cashAccountId: cuentaId, idempotencyKey: clave }, { onSuccess: (r) => setCerrado(r as FeriaCalc) }) : void calcular())}>
      <p className="text-xs text-gray-500">Maples que volvieron sin vender, por presentación.</p>
      {d.items.map((i) => (
        <div key={i.producto_id} className="flex gap-2 items-center">
          <span className="flex-1 text-sm">{i.nombre} <span className="text-xs text-gray-500">(salieron {i.cargado})</span></span>
          <NumeroInput min="0" inputMode="numeric" aria-label={`Devueltos de ${i.nombre}`} value={devueltos[i.producto_id] ?? ''}
            onChange={(e) => cambiar(() => setDevueltos({ ...devueltos, [i.producto_id]: e.target.value }))} className="w-20 border border-gray-300 rounded-lg px-2 py-1" />
        </div>
      ))}
      <label className={etiqueta}>Efectivo contado<NumeroInput min="0" value={contado} onChange={(e) => cambiar(() => setContado(e.target.value))} className={campo} /></label>
      <label className={etiqueta}>Cambio (lo que se llevó para dar vuelto; se resta del contado)<NumeroInput min="0" value={cambio} onChange={(e) => cambiar(() => setCambio(e.target.value))} className={campo} /></label>
      <label className={etiqueta}>El efectivo entra a
        <select value={cuentaId} onChange={(e) => setCuentaElegida(e.target.value)} className={campo}>
          <option value="">Elegir caja…</option>
          {cajas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
      </label>
      {calc && <div className="border-t pt-2"><CalcDetalle c={calc} /></div>}
      {!calc && <p className="text-xs text-gray-500">«Calcular» muestra el teórico, la plata real (efectivo + Mercado Pago), el faltante / sobrante y lo que entra a la caja antes de cerrar.</p>}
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

/** Units per presentación, average real price, merma % (red above 3 %), faltante / sobrante — from feria_reporte. */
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
                <th className="p-2">Merma</th><th className="p-2">Importe</th><th className="p-2">Precio promedio</th>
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
                <b className="text-[#2C2419]">{f.etiqueta}</b> · teórico {formatoPesos(f.esperado)} · MP {formatoPesos(f.mp_feria)} · gastos {formatoPesos(f.gastos)} ·{' '}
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
