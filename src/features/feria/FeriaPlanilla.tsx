import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Info, Plus, Search, Trash2 } from 'lucide-react';
import {
  nombreCliente, PAGO_COBRO_LABEL, PAGO_LABEL, SIN_CLIENTE, unidad, type FeriaDetalle, type FeriaPromo, type PagoCobro, type PagoVenta, type TipoAnulable,
} from '../../target/feriaV2';
import { errorMessage } from '../../target/messages';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { formatoPesos } from '../pedidos/helpers';
import { PromoEditor, promoInput, promoValida, promoVacia, type PromoDraft } from './FeriaCargaModal';
import { useFeriaV2Mutations, useSaldoCliente } from './useFeriaV2';
import { isSelectable, socios } from '../../target/expenseCategories';
import { useAllExpenseSubcategories, useExpenseGroups } from '../caja/useTreasury';

type Form = 'VENTA' | 'COBRO' | 'MERMA' | 'PROMO' | 'GASTO' | 'NOVEDAD';
/** owner 2026-12-18: what goes in each place (0171: behind «¿Qué va en cada botón?», not under every title). */
const AYUDA: Record<Form, string> = {
  VENTA: 'Toda venta que no se cobra en el momento a un cliente ya cargado (queda en su cuenta corriente), o que se vende a otro precio (por ejemplo, mayorista), sea a un cliente o a alguien sin cliente («Sin cliente», se cobra en el momento). Lo demás es venta al público y no se carga.',
  COBRO: 'Un cliente paga lo que debía, de otra feria, de un pedido o de lo que se llevó hoy a cuenta. No es venta.',
  MERMA: 'Lo que no se puede vender (rotos, sucios), con el motivo.',
  PROMO: 'Tocá «+» cada vez que vendés una promo: queda la hora y quién la cargó. Si te pasaste, «−» saca la última. «Nueva promo» arma una promo o carga varias juntas.',
  GASTO: 'Lo que se pagó con la plata de la feria (comida, bolsas, estacionamiento).',
  NOVEDAD: 'Cualquier cosa para avisar: faltantes, reclamos, pedidos de clientes.',
};
const hora = (ts: string) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });
const esConsumidorFinal = (nombre: string) => /consumidor\s*final/i.test(nombre);
/** 0170: the payment buttons of the forms */
const PAGO_CORTO: Record<PagoVenta, string> = { EFECTIVO: 'Efectivo', MP: 'Mercado Pago', CUENTA_CORRIENTE: 'A cuenta corriente' };
const sinAcentos = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** 0171: what was just saved, to undo it for a few seconds */
interface Hecho { tipo: TipoAnulable; id: string | number; texto: string }
type OnGuardado = (h: Hecho) => void;

type Grupo = 'VENTA' | 'COBRO' | 'MERMA' | 'NOVEDAD' | 'GASTO';
const GRUPO_LABEL: Record<Grupo, string> = { VENTA: 'Ventas', COBRO: 'Cobros', MERMA: 'Merma', NOVEDAD: 'Novedades', GASTO: 'Gastos' };
const ACCIONES: [Form, string][] = [['VENTA', 'Venta a cliente'], ['COBRO', 'Cobro'], ['MERMA', 'Merma'], ['NOVEDAD', 'Novedad']];

/**
 * What is loaded during a feria (0153): sales to registered clients, merma, promos, gastos and novedades; 0154: what a client pays for its
 * current account (cobro de cuenta corriente). The encargada («Encargado feria») and the admin share it; the encargada annuls only her own
 * rows and never sees expected money. `admin` adds the gasto category change and annulling anyone's row. `editable` is false once the feria
 * is closed (read only). 0155: the encargada sees no loaded quantities; the admin categorises the expenses.
 * 0171 (owner 2026-12-20, «fácil de usar mientras se vende»): the promos first (big counters), four big buttons (venta, cobro, merma,
 * novedad; the admin also «Gasto»), then everything loaded in ONE list, newest first, with filters; the help behind one button; after each
 * save «Guardado · Deshacer» for a few seconds. The encargada does not see the expenses (the backend does not send them to her).
 */
export function FeriaPlanilla({ d, admin, editable }: { d: FeriaDetalle; admin: boolean; editable: boolean }) {
  const [form, setForm] = useState<Form | null>(null);
  const [anulando, setAnulando] = useState<{ tipo: TipoAnulable; id: string | number; que: string } | null>(null);
  const [verAyuda, setVerAyuda] = useState(false);
  const [filtro, setFiltro] = useState<Grupo | 'TODO'>('TODO');
  const [hecho, setHecho] = useState<Hecho | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { categoria, promo, anular } = useFeriaV2Mutations();
  const puedeAnular = (c: { anulada?: boolean; created_by?: string | null }) => editable && !c.anulada && (admin || (!!c.created_by && c.created_by === d.yo));
  const BotonAnular = ({ tipo, id, que }: { tipo: TipoAnulable; id: string | number; que: string }) => (
    <button onClick={() => setAnulando({ tipo, id, que })} className="text-sm text-red-700 underline px-1 py-1">Anular</button>
  );
  const onGuardado: OnGuardado = (h) => {
    if (timer.current) clearTimeout(timer.current);
    setHecho(h);
    timer.current = setTimeout(() => setHecho(null), 7000);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const deshacer = () => {
    if (!hecho) return;
    anular.mutate({ tipo: hecho.tipo, id: hecho.id });
    if (timer.current) clearTimeout(timer.current);
    setHecho(null);
  };

  const entradas: { key: string; grupo: Grupo; created_at: string; anulada: boolean; pie: string; accion: ReactNode; cuerpo: ReactNode }[] = [
    ...d.ventas.map((v) => ({
      key: `v${v.id}`, grupo: 'VENTA' as const, created_at: v.created_at, anulada: v.anulada, pie: pie(v),
      accion: puedeAnular(v) && <BotonAnular tipo="VENTA" id={v.id} que={`la venta a ${nombreCliente(v.cliente)}`} />,
      cuerpo: (
        <>
          <p className="font-semibold">Venta · {nombreCliente(v.cliente)} · {formatoPesos(v.total)} · <span className="font-normal">{PAGO_LABEL[v.pago]}</span></p>
          {v.lineas.map((l) => <p key={l.producto_id} className="text-xs text-gray-700">{l.cantidad} {l.nombre} a {formatoPesos(l.precio)}</p>)}
          {v.nota && <p className="text-xs text-[#6B5D45] italic">Nota: {v.nota}</p>}
        </>
      ),
    })),
    ...d.cobros.map((k) => ({
      key: `c${k.id}`, grupo: 'COBRO' as const, created_at: k.created_at, anulada: k.anulada, pie: pie(k),
      accion: puedeAnular(k) && <BotonAnular tipo="COBRO" id={k.id} que={`el cobro de ${formatoPesos(k.importe)} a ${k.cliente}`} />,
      cuerpo: <p className="font-semibold">Cobro · {k.cliente} · {formatoPesos(k.importe)} · <span className="font-normal">{PAGO_COBRO_LABEL[k.pago]}</span></p>,
    })),
    ...d.mermas.map((m) => ({
      key: `m${m.id}`, grupo: 'MERMA' as const, created_at: m.created_at, anulada: m.anulada, pie: pie(m),
      accion: puedeAnular(m) && <BotonAnular tipo="MERMA" id={m.id} que={`la merma de ${m.cantidad} ${m.nombre}`} />,
      cuerpo: <p><b>Merma · {m.cantidad} {unidad(m.nombre, m.cantidad)} de {m.nombre}</b> · {m.motivo}</p>,
    })),
    ...d.novedades.map((x) => ({
      key: `n${x.id}`, grupo: 'NOVEDAD' as const, created_at: x.created_at, anulada: !!x.anulada, pie: pie(x),
      accion: puedeAnular(x) && <BotonAnular tipo="NOVEDAD" id={x.id} que="la novedad" />,
      cuerpo: <p className="whitespace-pre-wrap"><b>Novedad</b> · {x.texto}</p>,
    })),
    ...(admin ? d.gastos.map((g) => ({
      key: `g${g.id}`, grupo: 'GASTO' as const, created_at: g.created_at, anulada: g.anulada, pie: pie(g),
      accion: puedeAnular(g) && <BotonAnular tipo="GASTO" id={g.id} que={`el gasto «${g.concepto}»`} />,
      cuerpo: (
        <>
          <p><b>Gasto · {formatoPesos(g.importe)}</b> · {g.concepto}</p>
          {editable && !g.anulada ? (
            <CategoriaGasto actual={g.expense_category_id} categorias={d.categorias} disabled={categoria.isPending}
              onChange={(id) => categoria.mutate({ gastoId: g.id, categoryId: id })} />
          ) : <p className="text-xs text-gray-700">{g.categoria ?? 'Sin categoría'}</p>}
        </>
      ),
    })) : []),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const grupos = (Object.keys(GRUPO_LABEL) as Grupo[]).filter((g) => (g !== 'GASTO' || admin) && entradas.some((e) => e.grupo === g));
  const vistas = entradas.filter((e) => filtro === 'TODO' || e.grupo === filtro);
  const acciones: [Form, string][] = admin ? [...ACCIONES, ['GASTO', 'Gasto']] : ACCIONES;
  const sinVentas = d.promos.filter((p) => !p.anulada && p.usos.every((u) => u.anulada) && (admin || (p.en_feria && p.created_by === d.yo)));

  return (
    <div className="space-y-4">
      <section className="bg-white rounded-lg border border-[#E4DCC8] p-3">
        <h3 className="text-sm font-semibold text-[#6B5D45] uppercase mb-2">{admin ? 'Carga de la feria' : 'Presentaciones de la feria'}</h3>
        <div className="flex flex-wrap gap-2 text-sm">
          {d.items.map((i) => (
            <span key={i.producto_id} className="rounded bg-[#FAF6EE] px-2 py-1">
              <b className="text-[#2C2419]">{i.nombre}</b>{i.cargado !== null && <span className="text-[#6B5D45]"> · {i.cargado} {unidad(i.nombre, i.cargado)}</span>}
            </span>
          ))}
        </div>
      </section>

      {/* owner 2026-12-18: one counter per promo with a big «+» (one sale each tap); 0171: first, it is what is touched the most */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Promos</h3>
          {editable && (
            <button type="button" onClick={() => setForm('PROMO')} className="shrink-0 text-sm px-3 py-1.5 rounded-lg border border-[#A8552E] text-[#A8552E] font-medium">+ Nueva promo</button>
          )}
        </div>
        {d.promos.filter((p) => !p.anulada).length === 0 ? <p className="text-xs text-[#8A7A5C]">No hay promos: armá una con «+ Nueva promo».</p>
          : d.promos.filter((p) => !p.anulada).map((p) => (
            <PromoContador key={p.id} p={p} editable={editable} sumando={promo.isPending || anular.isPending}
              onSumar={() => promo.mutate({ sessionId: d.id, promoId: p.id, promo: null, veces: 1, key: crypto.randomUUID() })}
              onRestar={(u) => (u.veces > 1
                ? setAnulando({ tipo: 'PROMO_USO', id: u.id, que: `${u.veces} × «${p.descripcion}» de las ${hora(u.created_at)}` })
                : anular.mutate({ tipo: 'PROMO_USO', id: u.id }))}
              onAnular={(u) => (puedeAnular(u) ? () => setAnulando({ tipo: 'PROMO_USO', id: u.id, que: `${u.veces > 1 ? `${u.veces} × ` : ''}«${p.descripcion}» de las ${hora(u.created_at)}` }) : null)} />
          ))}
        {editable && sinVentas.length > 0 && (
          <p className="text-xs text-[#6B5D45]">
            Quitar una promo sin ventas:{' '}
            {sinVentas.map((p) => (
              <button key={p.id} onClick={() => setAnulando({ tipo: 'PROMO', id: p.id, que: `la promo «${p.descripcion}»` })} className="mr-2 underline text-red-700">{p.descripcion}</button>
            ))}
          </p>
        )}
      </section>
      {promo.error || anular.error ? <p className="text-sm text-red-700">{errorMessage(promo.error ?? anular.error)}</p> : null}

      {editable && (
        <section className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            {acciones.map(([f, texto]) => (
              <button key={f} type="button" onClick={() => setForm(f)}
                className="flex items-center justify-center gap-1 px-3 py-4 rounded-xl bg-[#A8552E] text-white text-base font-semibold active:bg-[#8B4423] hover:bg-[#8B4423]">
                <Plus className="w-5 h-5" /> {texto}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setVerAyuda(!verAyuda)} className="flex items-center gap-1 text-xs text-[#6B5D45] underline">
            <Info className="w-3.5 h-3.5" /> ¿Qué va en cada botón?
          </button>
          {verAyuda && (
            <ul className="text-xs text-[#6B5D45] space-y-1 bg-white rounded-lg border border-[#E4DCC8] p-2">
              {acciones.map(([f, texto]) => <li key={f}><b>{texto}:</b> {AYUDA[f]}</li>)}
              <li><b>Promos:</b> {AYUDA.PROMO}</li>
            </ul>
          )}
        </section>
      )}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Lo cargado</h3>
        {grupos.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {(['TODO', ...grupos] as (Grupo | 'TODO')[]).map((g) => (
              <button key={g} type="button" onClick={() => setFiltro(g)}
                className={`text-sm px-3 py-1 rounded-full border ${filtro === g ? 'bg-[#A8552E] text-white border-[#A8552E]' : 'bg-white text-[#2C2419] border-[#D8CDB0]'}`}>
                {g === 'TODO' ? 'Todo' : GRUPO_LABEL[g]} ({g === 'TODO' ? entradas.length : entradas.filter((e) => e.grupo === g).length})
              </button>
            ))}
          </div>
        )}
        {vistas.length === 0 ? <p className="text-xs text-[#8A7A5C]">Todavía no se cargó nada.</p>
          : vistas.map((e) => <Fila key={e.key} anulada={e.anulada} pie={e.pie} accion={e.accion}>{e.cuerpo}</Fila>)}
        {categoria.error ? <p className="text-xs text-red-700">{errorMessage(categoria.error)}</p> : null}
      </section>

      {hecho && (
        <div className="fixed bottom-4 inset-x-4 z-50 mx-auto max-w-md flex items-center justify-between gap-3 rounded-xl bg-[#2C2419] text-white px-4 py-3 shadow-lg" role="status">
          <span className="text-sm">Guardado ✓ · {hecho.texto}</span>
          <button type="button" onClick={deshacer} className="shrink-0 font-semibold underline">Deshacer</button>
        </div>
      )}

      {form === 'VENTA' && <VentaModal d={d} onClose={() => setForm(null)} onGuardado={onGuardado} />}
      {form === 'COBRO' && <CobroModal d={d} onClose={() => setForm(null)} onGuardado={onGuardado} />}
      {form === 'MERMA' && <MermaModal d={d} onClose={() => setForm(null)} onGuardado={onGuardado} />}
      {form === 'PROMO' && <PromoModal d={d} onClose={() => setForm(null)} />}
      {form === 'GASTO' && admin && <GastoModal d={d} onClose={() => setForm(null)} />}
      {form === 'NOVEDAD' && <NovedadModal d={d} onClose={() => setForm(null)} onGuardado={onGuardado} />}
      {anulando && <AnularModal {...anulando} onClose={() => setAnulando(null)} />}
    </div>
  );
}

/**
 * The category of a feria expense (ADMIN only; owner 2026-12-21): the subcategories a gasto may use and, apart, the socios of «Retiro de
 * socios» (0172: a client paid into a socio's account → the closing registers that socio's withdrawal from the cash, not an expense).
 * IVA / Ganancias are never offered (the closing refuses them); one already set that is not valid shows in red until changed.
 */
function CategoriaGasto({ actual, categorias, disabled, onChange }: {
  actual: string | null; categorias: FeriaDetalle['categorias']; disabled: boolean; onChange: (id: string) => void;
}) {
  const subs = useAllExpenseSubcategories();
  const grupos = useExpenseGroups();
  const validas = new Set((subs.data ?? []).filter((s) => isSelectable(s, grupos.data ?? [])).map((s) => s.id));
  const deSocio = new Set(socios(grupos.data ?? [], subs.data ?? []).map((s) => s.id));
  const cargado = !!subs.data && !!grupos.data;
  const opciones = cargado ? categorias.filter((c) => validas.has(c.id)) : categorias;
  const retiros = cargado ? categorias.filter((c) => deSocio.has(c.id)) : [];
  const invalida = !!actual && cargado && !validas.has(actual) && !deSocio.has(actual);
  return (
    <>
      <select value={actual ?? ''} disabled={disabled} aria-label="Categoría del gasto"
        onChange={(e) => e.target.value && e.target.value !== actual && onChange(e.target.value)}
        className={`mt-1 text-xs border rounded px-1 py-0.5 ${invalida ? 'border-red-600 bg-red-50' : actual ? 'border-gray-300' : 'border-amber-500 bg-amber-50'}`}>
        {!actual && <option value="">Sin categoría — elegir…</option>}
        {invalida && <option value={actual!}>{categorias.find((c) => c.id === actual)?.nombre ?? '—'} (no sirve para gastos)</option>}
        {retiros.length > 0 ? (
          <>
            <optgroup label="Gastos">{opciones.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}</optgroup>
            <optgroup label="Retiro de socios">{retiros.map((c) => <option key={c.id} value={c.id}>Retiro · {c.nombre}</option>)}</optgroup>
          </>
        ) : opciones.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
      </select>
      {invalida && <p className="text-[11px] text-red-700">Esta categoría no sirve para un gasto de la feria (es un impuesto): elegí otra para poder cerrar.</p>}
      {actual && deSocio.has(actual) && <p className="text-[11px] text-[#8A7A5C]">Al cerrar queda como retiro de ese socio, salido de la caja de la feria (no es un gasto).</p>}
    </>
  );
}

/** «09:12 · cargó Ana Pérez» (owner 2026-12-18: who loaded each thing, by name). */
const pie = (c: { created_at: string; por: string | null }) => `${hora(c.created_at)} · cargó ${c.por ?? '—'}`;
const primerNombre = (por: string | null) => (por ?? '').trim().split(/\s+/)[0] ?? '';
const idDe = (r: unknown) => (r as { id: string | number }).id;

/**
 * 0171: pick a client fast — a search box; the clients already loaded today first; «Sin cliente» when it applies. Once chosen it shows the
 * name with «Cambiar».
 */
function ClientePicker({ d, value, onChange, conSinCliente }: { d: FeriaDetalle; value: string; onChange: (id: string) => void; conSinCliente?: boolean }) {
  const [busca, setBusca] = useState('');
  const clientes = d.clientes.filter((c) => !esConsumidorFinal(c.nombre));
  if (value !== '') {
    const nombre = value === SIN_CLIENTE ? 'Sin cliente' : clientes.find((c) => c.id === value)?.nombre ?? '—';
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-[#A8552E] bg-[#FBF3EC] px-3 py-2">
        <span className="font-semibold text-[#2C2419]">{nombre}</span>
        <button type="button" onClick={() => { onChange(''); setBusca(''); }} className="text-sm text-[#A8552E] underline">Cambiar</button>
      </div>
    );
  }
  const hoy = [...new Set([...d.ventas, ...d.cobros].filter((x) => !x.anulada).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((x) => x.cliente_id))]
    .map((id) => clientes.find((c) => c.id === id)).filter((c): c is { id: string; nombre: string } => !!c);
  const q = sinAcentos(busca.trim());
  const lista = q === '' ? hoy : clientes.filter((c) => sinAcentos(c.nombre).includes(q)).slice(0, 8);
  const Opcion = ({ id, nombre }: { id: string; nombre: string }) => (
    <button type="button" onClick={() => onChange(id)} className="w-full text-left px-3 py-2.5 rounded-lg bg-white border border-[#E4DCC8] text-[#2C2419] hover:border-[#A8552E]">{nombre}</button>
  );
  return (
    <div className="space-y-1">
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar cliente…" aria-label="Buscar cliente"
          className={`${campo} pl-9`} />
      </div>
      {conSinCliente && q === '' && <Opcion id={SIN_CLIENTE} nombre="Sin cliente (paga en el momento)" />}
      {q === '' && hoy.length > 0 && <p className="text-xs text-[#6B5D45] pt-1">Ya cargados hoy:</p>}
      {lista.map((c) => <Opcion key={c.id} id={c.id} nombre={c.nombre} />)}
      {q === '' && hoy.length === 0 && <p className="text-xs text-gray-500">Escribí parte del nombre.</p>}
      {q !== '' && lista.length === 0 && <p className="text-xs text-gray-500">No hay clientes con ese nombre.</p>}
    </div>
  );
}

function BotonesPago<P extends string>({ opciones, etiquetas, value, onChange }: { opciones: P[]; etiquetas: Record<P, string>; value: P | ''; onChange: (p: P) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {opciones.map((p) => (
        <button key={p} type="button" onClick={() => onChange(p)}
          className={`flex-1 px-3 py-3 rounded-lg text-sm font-medium ${value === p ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>
          {etiquetas[p]}
        </button>
      ))}
    </div>
  );
}

function VentaModal({ d, onClose, onGuardado }: { d: FeriaDetalle; onClose: () => void; onGuardado: OnGuardado }) {
  const { venta } = useFeriaV2Mutations();
  const [cliente, setCliente] = useState('');
  const [pago, setPago] = useState<PagoVenta | ''>('');
  const [lineas, setLineas] = useState<{ producto_id: string; nombre: string; cantidad: string; precio: string }[]>([]);
  const [nota, setNota] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const sinCliente = cliente === SIN_CLIENTE;
  const pagos = (Object.keys(PAGO_LABEL) as PagoVenta[]).filter((p) => !sinCliente || p !== 'CUENTA_CORRIENTE');   // 0169: sin cliente, paid on the spot
  const disponibles = d.items.filter((i) => !lineas.some((l) => l.producto_id === i.producto_id));
  const agregarProducto = (id: string) => {
    const i = d.items.find((x) => x.producto_id === id);
    if (!i) return;
    setLineas([...lineas, { producto_id: i.producto_id, nombre: i.nombre, cantidad: '1', precio: '' }]);
  };
  const actualizar = (id: string, cambio: Partial<{ cantidad: string; precio: string }>) =>
    setLineas(lineas.map((l) => (l.producto_id === id ? { ...l, ...cambio } : l)));
  const envio = lineas.map((l) => ({ producto_id: l.producto_id, cantidad: Number(l.cantidad || 0), precio: Number(l.precio || 0) }));
  const total = envio.reduce((s, l) => s + l.cantidad * l.precio, 0);
  const puede = cliente !== '' && pago !== '' && pagos.includes(pago) && envio.length > 0
    && envio.every((l) => Number.isInteger(l.cantidad) && l.cantidad > 0 && l.precio > 0) && nota.length <= 300;
  const nombre = sinCliente ? 'Sin cliente' : d.clientes.find((c) => c.id === cliente)?.nombre ?? '';
  return (
    <Modal titulo="Ventas a otro precio o a cuenta" onClose={onClose} puedeGuardar={puede} guardando={venta.isPending} error={venta.error} textoGuardar="Guardar venta"
      onSubmit={() => pago !== '' && venta.mutate({ sessionId: d.id, clienteId: cliente, pago, lineas: envio, key: clave, nota }, {
        onSuccess: (r) => { onGuardado({ tipo: 'VENTA', id: idDe(r), texto: `venta a ${nombre} ${formatoPesos(total)}` }); onClose(); },
      })}>
      <p className={etiqueta}>Cliente</p>
      <ClientePicker d={d} value={cliente} conSinCliente onChange={(id) => { setCliente(id); if (id === SIN_CLIENTE && pago === 'CUENTA_CORRIENTE') setPago(''); }} />

      <p className={etiqueta}>Productos</p>
      {disponibles.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {disponibles.map((i) => (
            <button key={i.producto_id} type="button" onClick={() => agregarProducto(i.producto_id)}
              className="flex items-center gap-1 px-3 py-2 rounded-lg border border-[#A8552E] text-[#A8552E] text-sm font-medium bg-white">
              <Plus className="w-4 h-4" /> {i.nombre}
            </button>
          ))}
        </div>
      )}
      {lineas.length === 0 ? (
        <div className="bg-[#F5EFE6] border border-[#E4DCC8] rounded-lg p-3 text-center">
          <p className="text-sm text-[#8A7A5C]">Tocá un producto para agregarlo</p>
        </div>
      ) : (
        <div className="space-y-2">
          {lineas.map((l) => {
            const cant = Number(l.cantidad || 0);
            return (
              <div key={l.producto_id} className="bg-white border border-[#E4DCC8] rounded-lg p-3">
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex-1">
                    <p className="font-semibold text-[#2C2419]">{l.nombre}</p>
                    <div className="flex items-center gap-1 mt-1">
                      <span className="text-xs text-[#8A7A5C]">$</span>
                      <NumeroInput min="0" inputMode="decimal" placeholder="Precio" value={l.precio} aria-label={`Precio de ${l.nombre}`}
                        onChange={(e) => actualizar(l.producto_id, { precio: e.target.value })}
                        className="w-28 text-center text-sm font-semibold border border-[#D8CDB0] rounded py-1" />
                      <span className="text-xs text-[#8A7A5C]">por {unidad(l.nombre, 1)}</span>
                    </div>
                  </div>
                  <button type="button" onClick={() => setLineas(lineas.filter((x) => x.producto_id !== l.producto_id))}
                    aria-label={`Quitar ${l.nombre}`} className="p-1.5 text-[#A32D2D] hover:bg-[#FCE4E4] rounded">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => actualizar(l.producto_id, { cantidad: String(Math.max(1, cant - 1)) })}
                    className="w-10 h-10 flex items-center justify-center rounded-full bg-[#A8552E] text-white text-xl" aria-label={`Uno menos de ${l.nombre}`}>−</button>
                  <NumeroInput min="1" inputMode="numeric" value={l.cantidad} aria-label={`Cantidad de ${l.nombre} (${unidad(l.nombre)})`}
                    onChange={(e) => actualizar(l.producto_id, { cantidad: e.target.value })}
                    className="flex-1 min-w-0 text-center font-semibold border border-[#D8CDB0] rounded-md py-2" />
                  <button type="button" onClick={() => actualizar(l.producto_id, { cantidad: String(cant + 1) })}
                    className="w-10 h-10 flex items-center justify-center rounded-full bg-[#A8552E] text-white text-xl" aria-label={`Uno más de ${l.nombre}`}>+</button>
                  <span className="text-right text-sm font-semibold text-[#A8552E] min-w-20">{formatoPesos(cant * Number(l.precio || 0))}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className={etiqueta}>¿Cómo pagó?</p>
      <BotonesPago opciones={pagos} etiquetas={PAGO_CORTO} value={pago} onChange={setPago} />
      <label className={etiqueta}>Nota (opcional)
        <textarea value={nota} maxLength={300} rows={2} onChange={(e) => setNota(e.target.value)} className={campo}
          placeholder="Por ejemplo: pagó $500.000 por Mercado Pago, $170.000 a cuenta de lo que debía" />
      </label>
      {lineas.length > 0 && <p className="text-base font-semibold text-[#2C2419]">Total {formatoPesos(total)}</p>}
    </Modal>
  );
}

/** 0154: a client pays (all or part of) its current account at the feria — the closing takes it out of the feria's money.
 *  The debt shown counts what it took today on account (0154 feria_saldo_cliente); 0171: «Paga todo» fills it in. */
function CobroModal({ d, onClose, onGuardado }: { d: FeriaDetalle; onClose: () => void; onGuardado: OnGuardado }) {
  const { cobro } = useFeriaV2Mutations();
  const [cliente, setCliente] = useState('');
  const [pago, setPago] = useState<PagoCobro | ''>('');
  const [importe, setImporte] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const saldo = useSaldoCliente(d.id, cliente);
  const puede = cliente !== '' && pago !== '' && Number(importe) > 0;
  const debe = saldo.data ? saldo.data.saldo + saldo.data.en_esta_feria : null;
  const nombre = d.clientes.find((c) => c.id === cliente)?.nombre ?? '';
  return (
    <Modal titulo="Cobro de cuenta corriente" onClose={onClose} puedeGuardar={puede} guardando={cobro.isPending} error={cobro.error ?? saldo.error}
      textoGuardar="Guardar cobro"
      onSubmit={() => pago !== '' && cobro.mutate({ sessionId: d.id, clienteId: cliente, pago, importe: Number(importe), key: clave }, {
        onSuccess: (r) => { onGuardado({ tipo: 'COBRO', id: idDe(r), texto: `cobro a ${nombre} ${formatoPesos(Number(importe))}` }); onClose(); },
      })}>
      <p className={etiqueta}>Cliente</p>
      <ClientePicker d={d} value={cliente} onChange={(id) => { setCliente(id); setImporte(''); }} />
      {cliente !== '' && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-[#2C2419]">
            {saldo.isLoading || debe === null ? 'Consultando lo que debe…'
              : debe > 0 ? <>Debe <b>{formatoPesos(debe)}</b>{saldo.data!.en_esta_feria !== 0 ? ' (con lo cargado hoy)' : ''}</>
              : debe < 0 ? <>Tiene a favor <b>{formatoPesos(-debe)}</b></> : 'No debe nada.'}
          </p>
          {debe !== null && debe > 0 && (
            <button type="button" onClick={() => setImporte(String(Math.round(debe * 100) / 100))} className="shrink-0 text-sm px-3 py-1.5 rounded-lg border border-[#A8552E] text-[#A8552E]">Paga todo</button>
          )}
        </div>
      )}
      <p className={etiqueta}>¿Cómo pagó?</p>
      <BotonesPago opciones={Object.keys(PAGO_COBRO_LABEL) as PagoCobro[]} etiquetas={{ EFECTIVO: 'Efectivo', MP: 'Mercado Pago' }} value={pago} onChange={setPago} />
      <label className={etiqueta}>Importe<NumeroInput min="0" inputMode="decimal" value={importe} onChange={(e) => setImporte(e.target.value)} className={campo} /></label>
    </Modal>
  );
}

const MOTIVOS = ['Rotos', 'Sucios'];
/** 0171: the presentación with buttons, the quantity with «−» / «+», a quick motive (Rotos / Sucios) or another one written. */
function MermaModal({ d, onClose, onGuardado }: { d: FeriaDetalle; onClose: () => void; onGuardado: OnGuardado }) {
  const { merma } = useFeriaV2Mutations();
  const [producto, setProducto] = useState(d.items.length === 1 ? d.items[0].producto_id : '');
  const [cantidad, setCantidad] = useState('1');
  const [motivo, setMotivo] = useState('');
  const [otro, setOtro] = useState(false);
  const [clave] = useState(() => crypto.randomUUID());
  const q = Number(cantidad);
  const puede = producto !== '' && Number.isInteger(q) && q > 0 && motivo.trim() !== '';
  const item = d.items.find((i) => i.producto_id === producto);
  return (
    <Modal titulo="Merma" onClose={onClose} puedeGuardar={puede} guardando={merma.isPending} error={merma.error}
      onSubmit={() => merma.mutate({ sessionId: d.id, productoId: producto, cantidad: q, motivo, key: clave }, {
        onSuccess: (r) => { onGuardado({ tipo: 'MERMA', id: idDe(r), texto: `merma ${q} ${item?.nombre ?? ''}` }); onClose(); },
      })}>
      <p className={etiqueta}>Presentación</p>
      <div className="flex flex-wrap gap-2">
        {d.items.map((i) => (
          <button key={i.producto_id} type="button" onClick={() => setProducto(i.producto_id)}
            className={`px-3 py-2 rounded-lg text-sm font-medium ${producto === i.producto_id ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>
            {i.nombre}
          </button>
        ))}
      </div>
      <p className={etiqueta}>¿Cuántos{item ? ` (${unidad(item.nombre)})` : ''}?</p>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setCantidad(String(Math.max(1, q - 1)))} className="w-10 h-10 rounded-full bg-[#A8552E] text-white text-xl" aria-label="Uno menos">−</button>
        <NumeroInput min="1" inputMode="numeric" value={cantidad} onChange={(e) => setCantidad(e.target.value)} aria-label="Cantidad"
          className="flex-1 min-w-0 text-center font-semibold border border-[#D8CDB0] rounded-md py-2" />
        <button type="button" onClick={() => setCantidad(String((Number.isFinite(q) ? q : 0) + 1))} className="w-10 h-10 rounded-full bg-[#A8552E] text-white text-xl" aria-label="Uno más">+</button>
      </div>
      <p className={etiqueta}>Motivo</p>
      <div className="flex flex-wrap gap-2">
        {MOTIVOS.map((m) => (
          <button key={m} type="button" onClick={() => { setMotivo(m); setOtro(false); }}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${!otro && motivo === m ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>{m}</button>
        ))}
        <button type="button" onClick={() => { setOtro(true); setMotivo(''); }}
          className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${otro ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>Otro</button>
      </div>
      {otro && <input type="text" maxLength={200} value={motivo} placeholder="¿Qué pasó?" onChange={(e) => setMotivo(e.target.value)} className={campo} aria-label="Otro motivo" />}
    </Modal>
  );
}

function NovedadModal({ d, onClose, onGuardado }: { d: FeriaDetalle; onClose: () => void; onGuardado: OnGuardado }) {
  const { novedad } = useFeriaV2Mutations();
  const [texto, setTexto] = useState('');
  return (
    <Modal titulo="Novedad" onClose={onClose} puedeGuardar={texto.trim() !== ''} guardando={novedad.isPending} error={novedad.error}
      onSubmit={() => novedad.mutate({ sessionId: d.id, texto }, {
        onSuccess: (r) => { onGuardado({ tipo: 'NOVEDAD', id: idDe(r), texto: 'novedad' }); onClose(); },
      })}>
      <label className={etiqueta}>¿Qué pasó?
        <textarea rows={4} maxLength={500} value={texto} onChange={(e) => setTexto(e.target.value)} className={campo} />
      </label>
    </Modal>
  );
}

function Fila({ anulada, pie, accion, children }: { anulada: boolean; pie: string; accion: ReactNode; children: ReactNode }) {
  return (
    <div className={`bg-white rounded-lg border border-[#E4DCC8] p-2 text-sm flex justify-between gap-2 ${anulada ? 'opacity-50' : ''}`}>
      <div className={anulada ? 'line-through' : ''}>
        {children}
        <p className="text-[11px] text-gray-500 no-underline">{pie}{anulada ? ' · anulada' : ''}</p>
      </div>
      <div className="shrink-0">{accion}</div>
    </div>
  );
}

/** One promo: its counter (sales not annulled), a big «+» that loads ONE sale, and the time + who of each load (tap one to annul it). */
/** owner 2026-12-18: «−» takes back the last one loaded (that this user can annul); a load of several asks first. */
function PromoContador({ p, editable, sumando, onSumar, onRestar, onAnular }: {
  p: FeriaPromo; editable: boolean; sumando: boolean; onSumar: () => void; onRestar: (u: FeriaPromo['usos'][number]) => void;
  onAnular: (u: FeriaPromo['usos'][number]) => (() => void) | null;
}) {
  const vivos = p.usos.filter((u) => !u.anulada).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const total = vivos.reduce((s, u) => s + u.veces, 0);
  const anuladas = p.usos.length - vivos.length;
  const ultima = vivos.find((u) => onAnular(u) !== null) ?? null;
  const REDONDO = 'w-12 h-12 shrink-0 rounded-full text-3xl leading-none disabled:opacity-40';
  return (
    <div className="bg-white rounded-lg border border-[#E4DCC8] p-2 text-sm">
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <p><b>{p.descripcion}</b> · {formatoPesos(p.precio)} c/u
            {p.en_feria && <span className="ml-1 text-xs px-1 rounded bg-amber-100 text-amber-900">armada en la feria</span>}</p>
          <p className="text-xs text-gray-700">{p.items.map((i) => `${i.cantidad} ${i.nombre}`).join(' + ')}</p>
        </div>
        {editable && (
          <button type="button" onClick={() => ultima && onRestar(ultima)} disabled={sumando || !ultima} aria-label={`Sacar la última venta de ${p.descripcion}`}
            title={ultima ? `Saca la de las ${hora(ultima.created_at)}` : 'No hay ventas tuyas para sacar'}
            className={`${REDONDO} border-2 border-[#A8552E] text-[#A8552E] bg-white hover:bg-[#FAF6EE]`}>−</button>
        )}
        <span className="w-10 text-center text-2xl font-bold tabular-nums text-[#2C2419]" aria-label={`${total} vendidas`}>{total}</span>
        {editable && (
          <button type="button" onClick={onSumar} disabled={sumando} aria-label={`Sumar una venta de ${p.descripcion}`}
            className={`${REDONDO} bg-[#A8552E] text-white hover:bg-[#8B4423]`}>+</button>
        )}
      </div>
      {vivos.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {vivos.map((u) => {
            const anular = onAnular(u);
            const texto = `${hora(u.created_at)}${u.veces > 1 ? ` ×${u.veces}` : ''}${u.por ? ` · ${primerNombre(u.por)}` : ''}`;
            return anular
              ? <button key={u.id} type="button" onClick={anular} title={`Cargó ${u.por ?? '—'} · tocá para anular`} className="text-[11px] px-1.5 py-0.5 rounded bg-[#FAF6EE] border border-[#E4DCC8] text-[#3D3424] hover:border-red-400">{texto}</button>
              : <span key={u.id} title={`Cargó ${u.por ?? '—'}`} className="text-[11px] px-1.5 py-0.5 rounded bg-[#FAF6EE] border border-[#E4DCC8] text-[#3D3424]">{texto}</span>;
          })}
        </div>
      )}
      {anuladas > 0 && <p className="text-[11px] text-gray-500 mt-1">{anuladas} anulada{anuladas > 1 ? 's' : ''}</p>}
    </div>
  );
}

function PromoModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { promo } = useFeriaV2Mutations();
  const vigentes = d.promos.filter((p) => !p.anulada);
  const [elegida, setElegida] = useState(vigentes[0]?.id ?? 'NUEVA');
  const [nueva, setNueva] = useState<PromoDraft>(promoVacia);
  const [veces, setVeces] = useState('1');
  const [clave] = useState(() => crypto.randomUUID());
  const v = Number(veces);
  const esNueva = elegida === 'NUEVA';
  const puede = Number.isInteger(v) && v > 0 && (esNueva ? promoValida(nueva) : elegida !== '');
  return (
    <Modal titulo="Promo vendida" onClose={onClose} puedeGuardar={puede} guardando={promo.isPending} error={promo.error}
      onSubmit={() => promo.mutate({ sessionId: d.id, promoId: esNueva ? null : elegida, promo: esNueva ? promoInput(nueva) : null, veces: v, key: clave }, { onSuccess: onClose })}>
      <label className={etiqueta}>Promo
        <select value={elegida} onChange={(e) => setElegida(e.target.value)} className={campo}>
          {vigentes.map((p) => <option key={p.id} value={p.id}>{p.descripcion} — {formatoPesos(p.precio)}</option>)}
          <option value="NUEVA">Armar una promo nueva…</option>
        </select>
      </label>
      {esNueva && (
        <>
          <p className="text-xs text-gray-500">Queda anotada como «armada en la feria».</p>
          <PromoEditor promo={nueva} productos={d.items.map((i) => ({ id: i.producto_id, nombre: i.nombre }))} onChange={setNueva} />
        </>
      )}
      <label className={etiqueta}>¿Cuántas veces se vendió?
        <NumeroInput min="0" inputMode="numeric" value={veces} onChange={(e) => setVeces(e.target.value)} className={campo} />
      </label>
    </Modal>
  );
}

function GastoModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { gasto } = useFeriaV2Mutations();
  const [concepto, setConcepto] = useState('');
  const [importe, setImporte] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const puede = concepto.trim() !== '' && Number(importe) > 0;
  return (
    <Modal titulo="Gasto pagado con la caja de la feria" onClose={onClose} puedeGuardar={puede} guardando={gasto.isPending} error={gasto.error}
      onSubmit={() => gasto.mutate({ sessionId: d.id, categoryId: null, concepto, importe: Number(importe), key: clave }, { onSuccess: onClose })}>
      <label className={etiqueta}>Concepto<input type="text" maxLength={200} value={concepto} placeholder="Ej.: almuerzo" onChange={(e) => setConcepto(e.target.value)} className={campo} /></label>
      <label className={etiqueta}>Importe<NumeroInput min="0" value={importe} onChange={(e) => setImporte(e.target.value)} className={campo} /></label>
    </Modal>
  );
}

function AnularModal({ tipo, id, que, onClose }: { tipo: TipoAnulable; id: string | number; que: string; onClose: () => void }) {
  const { anular } = useFeriaV2Mutations();
  return (
    <Modal titulo="Anular" onClose={onClose} puedeGuardar guardando={anular.isPending} error={anular.error} textoGuardar="Anular"
      onSubmit={() => anular.mutate({ tipo, id }, { onSuccess: onClose })}>
      <p className="text-sm text-gray-700">¿Anular {que}? Queda visible tachada.</p>
    </Modal>
  );
}
