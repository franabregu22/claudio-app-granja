import { useState, type ReactNode } from 'react';
import { PAGO_COBRO_LABEL, PAGO_LABEL, type FeriaDetalle, type PagoCobro, type PagoVenta, type TipoAnulable } from '../../target/feriaV2';
import { errorMessage } from '../../target/messages';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { formatoPesos } from '../pedidos/helpers';
import { PromoEditor, promoInput, promoValida, promoVacia, type PromoDraft } from './FeriaCargaModal';
import { useFeriaV2Mutations, usePreciosCliente, useSaldoCliente } from './useFeriaV2';

type Form = 'VENTA' | 'COBRO' | 'MERMA' | 'PROMO' | 'GASTO' | 'NOVEDAD';
const BOTONES: [Form, string][] = [['VENTA', 'Venta a cliente'], ['COBRO', 'Cobro de cuenta corriente'], ['MERMA', 'Merma'], ['PROMO', 'Promo'],
  ['GASTO', 'Gasto'], ['NOVEDAD', 'Novedad']];
const hora = (ts: string) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });
const esConsumidorFinal = (nombre: string) => /consumidor\s*final/i.test(nombre);

/**
 * What is loaded during a feria (0153): sales to registered clients, merma, promos, gastos and novedades; 0154: what a client pays for its
 * current account (cobro de cuenta corriente). The encargada («Encargado
 * feria») and the admin share it; the encargada annuls only her own rows and never sees expected money. `admin` adds the gasto category
 * change and annulling anyone's row. `editable` is false once the feria is closed (read only).
 * 0155: the encargada sees no loaded quantities and loads expenses with concept + amount only; the admin categorises them.
 */
export function FeriaPlanilla({ d, admin, editable }: { d: FeriaDetalle; admin: boolean; editable: boolean }) {
  const [form, setForm] = useState<Form | null>(null);
  const [anulando, setAnulando] = useState<{ tipo: TipoAnulable; id: string | number; que: string } | null>(null);
  const { categoria } = useFeriaV2Mutations();
  const puedeAnular = (c: { anulada: boolean; created_by: string | null }) => editable && !c.anulada && (admin || c.created_by === d.yo);
  const usos = d.promos.flatMap((p) => p.usos.map((u) => ({ ...u, promo: p })));
  const BotonAnular = ({ tipo, id, que }: { tipo: TipoAnulable; id: string | number; que: string }) => (
    <button onClick={() => setAnulando({ tipo, id, que })} className="text-xs text-red-700 underline">Anular</button>
  );

  return (
    <div className="space-y-4">
      <section className="bg-white rounded-lg border border-[#E4DCC8] p-3">
        <h3 className="text-sm font-semibold text-[#6B5D45] uppercase mb-2">{admin ? 'Carga de la feria' : 'Presentaciones de la feria'}</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
          {d.items.map((i) => (
            <div key={i.producto_id} className="rounded bg-[#FAF6EE] px-2 py-1">
              <p className="font-semibold text-[#2C2419]">{i.nombre}</p>
              {i.cargado !== null && <p className="text-xs text-[#6B5D45]">{i.cargado} maples</p>}
            </div>
          ))}
        </div>
        {d.promos.some((p) => !p.anulada) && (
          <p className="text-xs text-[#6B5D45] mt-2">Promos: {d.promos.filter((p) => !p.anulada).map((p) => `${p.descripcion} (${formatoPesos(p.precio)})${p.en_feria ? ' — armada en la feria' : ''}`).join(' · ')}</p>
        )}
      </section>

      {editable && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {BOTONES.map(([f, texto]) => (
            <button key={f} onClick={() => setForm(f)} className="px-3 py-3 rounded-lg bg-[#A8552E] text-white font-medium hover:bg-[#8B4423]">{texto}</button>
          ))}
        </div>
      )}

      <Lista titulo="Ventas a clientes" vacio="Sin ventas a clientes.">
        {d.ventas.map((v) => (
          <Fila key={v.id} anulada={v.anulada} pie={`${hora(v.created_at)}${v.por ? ` · ${v.por}` : ''}`} accion={puedeAnular(v) && <BotonAnular tipo="VENTA" id={v.id} que={`la venta a ${v.cliente}`} />}>
            <p className="font-semibold">{v.cliente} · {formatoPesos(v.total)} · <span className="font-normal">{PAGO_LABEL[v.pago]}</span></p>
            {v.lineas.map((l) => (
              <p key={l.producto_id} className="text-xs text-gray-700">
                {l.cantidad} {l.nombre} a {formatoPesos(l.precio)}
                {l.precio_cambiado && <span className="ml-1 px-1 rounded bg-amber-100 text-amber-900">precio cambiado{l.precio_sugerido !== null ? ` (sugerido ${formatoPesos(l.precio_sugerido)})` : ''}</span>}
              </p>
            ))}
          </Fila>
        ))}
      </Lista>

      <Lista titulo="Cobros de cuenta corriente" vacio="Sin cobros de cuenta corriente.">
        {d.cobros.map((k) => (
          <Fila key={k.id} anulada={k.anulada} pie={`${hora(k.created_at)}${k.por ? ` · ${k.por}` : ''}`}
            accion={puedeAnular(k) && <BotonAnular tipo="COBRO" id={k.id} que={`el cobro de ${formatoPesos(k.importe)} a ${k.cliente}`} />}>
            <p className="font-semibold">{k.cliente} · {formatoPesos(k.importe)} · <span className="font-normal">{PAGO_COBRO_LABEL[k.pago]}</span></p>
          </Fila>
        ))}
      </Lista>

      <Lista titulo="Merma" vacio="Sin merma.">
        {d.mermas.map((m) => (
          <Fila key={m.id} anulada={m.anulada} pie={`${hora(m.created_at)}${m.por ? ` · ${m.por}` : ''}`} accion={puedeAnular(m) && <BotonAnular tipo="MERMA" id={m.id} que={`la merma de ${m.cantidad} ${m.nombre}`} />}>
            <p><b>{m.cantidad} {m.nombre}</b> · {m.motivo}</p>
          </Fila>
        ))}
      </Lista>

      <Lista titulo="Promos vendidas" vacio="Sin promos vendidas.">
        {usos.map((u) => (
          <Fila key={u.id} anulada={u.anulada || u.promo.anulada} pie={`${hora(u.created_at)}${u.por ? ` · ${u.por}` : ''}`}
            accion={puedeAnular(u) && !u.promo.anulada && <BotonAnular tipo="PROMO_USO" id={u.id} que={`${u.veces} × ${u.promo.descripcion}`} />}>
            <p><b>{u.veces} × {u.promo.descripcion}</b> · {formatoPesos(u.promo.precio)} c/u
              {u.promo.en_feria && <span className="ml-1 text-xs px-1 rounded bg-amber-100 text-amber-900">armada en la feria</span>}</p>
            <p className="text-xs text-gray-700">{u.promo.items.map((i) => `${i.cantidad} ${i.nombre}`).join(' + ')}</p>
          </Fila>
        ))}
      </Lista>
      {editable && d.promos.some((p) => !p.anulada && p.usos.every((u) => u.anulada) && (admin || (p.en_feria && p.created_by === d.yo))) && (
        <p className="text-xs text-[#6B5D45]">
          Quitar una promo sin ventas:{' '}
          {d.promos.filter((p) => !p.anulada && p.usos.every((u) => u.anulada) && (admin || (p.en_feria && p.created_by === d.yo))).map((p) => (
            <button key={p.id} onClick={() => setAnulando({ tipo: 'PROMO', id: p.id, que: `la promo «${p.descripcion}»` })} className="mr-2 underline text-red-700">{p.descripcion}</button>
          ))}
        </p>
      )}

      <Lista titulo="Gastos" vacio="Sin gastos.">
        {d.gastos.map((g) => (
          <Fila key={g.id} anulada={g.anulada} pie={`${hora(g.created_at)}${g.por ? ` · ${g.por}` : ''}`} accion={puedeAnular(g) && <BotonAnular tipo="GASTO" id={g.id} que={`el gasto «${g.concepto}»`} />}>
            <p><b>{formatoPesos(g.importe)}</b> · {g.concepto}</p>
            {admin && editable && !g.anulada ? (
              <select value={g.expense_category_id ?? ''} disabled={categoria.isPending} aria-label="Categoría del gasto"
                onChange={(e) => e.target.value && categoria.mutate({ gastoId: g.id, categoryId: e.target.value })}
                className={`mt-1 text-xs border rounded px-1 py-0.5 ${g.expense_category_id ? 'border-gray-300' : 'border-amber-500 bg-amber-50'}`}>
                {!g.expense_category_id && <option value="">Sin categoría — elegir…</option>}
                {d.categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            ) : admin ? <p className="text-xs text-gray-700">{g.categoria ?? 'Sin categoría'}</p> : null}
          </Fila>
        ))}
      </Lista>
      {categoria.error ? <p className="text-xs text-red-700">{errorMessage(categoria.error)}</p> : null}

      <Lista titulo="Novedades" vacio="Sin novedades.">
        {d.novedades.map((x) => (
          <Fila key={x.id} anulada={false} pie={`${hora(x.created_at)}${x.por ? ` · ${x.por}` : ''}`} accion={null}><p className="whitespace-pre-wrap">{x.texto}</p></Fila>
        ))}
      </Lista>

      {form === 'VENTA' && <VentaModal d={d} onClose={() => setForm(null)} />}
      {form === 'COBRO' && <CobroModal d={d} onClose={() => setForm(null)} />}
      {form === 'MERMA' && <MermaModal d={d} onClose={() => setForm(null)} />}
      {form === 'PROMO' && <PromoModal d={d} onClose={() => setForm(null)} />}
      {form === 'GASTO' && <GastoModal d={d} onClose={() => setForm(null)} />}
      {form === 'NOVEDAD' && <NovedadModal d={d} onClose={() => setForm(null)} />}
      {anulando && <AnularModal {...anulando} onClose={() => setAnulando(null)} />}
    </div>
  );
}

function Lista({ titulo, vacio, children }: { titulo: string; vacio: string; children: ReactNode[] }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">{titulo}</h3>
      {children.length === 0 ? <p className="text-xs text-[#8A7A5C]">{vacio}</p> : children}
    </section>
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

function VentaModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { venta } = useFeriaV2Mutations();
  const [cliente, setCliente] = useState('');
  const [pago, setPago] = useState<PagoVenta | ''>('');
  const [cant, setCant] = useState<Record<string, string>>({});
  const [precio, setPrecio] = useState<Record<string, string>>({});
  const [clave] = useState(() => crypto.randomUUID());
  const sugeridos = usePreciosCliente(d.id, cliente);
  const sugerido = (id: string) => {
    const v = sugeridos.data?.[id];
    return v === undefined || v === null ? null : Number(v);
  };
  const precioDe = (id: string) => precio[id] ?? (sugerido(id) === null ? '' : String(sugerido(id)));
  const lineas = d.items.filter((i) => Number(cant[i.producto_id] || 0) > 0)
    .map((i) => ({ producto_id: i.producto_id, cantidad: Number(cant[i.producto_id]), precio: Number(precioDe(i.producto_id) || 0) }));
  const total = lineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
  const puede = cliente !== '' && pago !== '' && lineas.length > 0 && lineas.every((l) => Number.isInteger(l.cantidad) && l.precio > 0) && !sugeridos.isFetching;
  const clientes = d.clientes.filter((c) => !esConsumidorFinal(c.nombre));
  return (
    <Modal titulo="Venta a cliente" onClose={onClose} puedeGuardar={puede} guardando={venta.isPending} error={venta.error ?? sugeridos.error} textoGuardar="Guardar venta"
      onSubmit={() => pago !== '' && venta.mutate({ sessionId: d.id, clienteId: cliente, pago, lineas, key: clave }, { onSuccess: onClose })}>
      <p className="text-xs text-gray-500">Solo ventas a clientes registrados que no pagan en el momento o que llevan a otro precio. Lo demás es venta al público.</p>
      <label className={etiqueta}>Cliente
        <select value={cliente} onChange={(e) => { setCliente(e.target.value); setPrecio({}); }} className={campo}>
          <option value="">Elegir cliente…</option>
          {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </label>
      {cliente !== '' && d.items.map((i) => {
        const s = sugerido(i.producto_id);
        const cambiado = s !== null && precio[i.producto_id] !== undefined && Number(precio[i.producto_id]) !== s;
        return (
          <div key={i.producto_id} className="flex gap-2 items-center">
            <span className="flex-1 text-sm">{i.nombre}</span>
            <NumeroInput min="0" inputMode="numeric" placeholder="Maples" aria-label={`Maples de ${i.nombre}`} value={cant[i.producto_id] ?? ''}
              onChange={(e) => setCant({ ...cant, [i.producto_id]: e.target.value })} className="w-20 border border-gray-300 rounded-lg px-2 py-1" />
            <NumeroInput min="0" placeholder="Precio" aria-label={`Precio de ${i.nombre}`} value={precioDe(i.producto_id)}
              onChange={(e) => setPrecio({ ...precio, [i.producto_id]: e.target.value })}
              className={`w-24 border rounded-lg px-2 py-1 ${cambiado ? 'border-amber-500 bg-amber-50' : 'border-gray-300'}`} />
          </div>
        );
      })}
      {cliente !== '' && <p className="text-xs text-gray-500">El precio viene del último que pagó el cliente (si no, el mayorista; si no, el minorista). Si lo cambiás queda marcado.</p>}
      <label className={etiqueta}>¿Cómo pagó?
        <select value={pago} onChange={(e) => setPago(e.target.value as PagoVenta | '')} className={campo}>
          <option value="">Elegir…</option>
          {(Object.keys(PAGO_LABEL) as PagoVenta[]).map((p) => <option key={p} value={p}>{PAGO_LABEL[p]}</option>)}
        </select>
      </label>
      {lineas.length > 0 && <p className="text-sm font-semibold text-[#2C2419]">Total {formatoPesos(total)}</p>}
    </Modal>
  );
}

/** 0154: a client pays (all or part of) its current account at the feria — the closing takes it out of the feria's money */
function CobroModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { cobro } = useFeriaV2Mutations();
  const [cliente, setCliente] = useState('');
  const [pago, setPago] = useState<PagoCobro | ''>('');
  const [importe, setImporte] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const saldo = useSaldoCliente(d.id, cliente);
  const clientes = d.clientes.filter((c) => !esConsumidorFinal(c.nombre));
  const puede = cliente !== '' && pago !== '' && Number(importe) > 0;
  const debe = saldo.data ? saldo.data.saldo + saldo.data.en_esta_feria : null;
  return (
    <Modal titulo="Cobro de cuenta corriente" onClose={onClose} puedeGuardar={puede} guardando={cobro.isPending} error={cobro.error ?? saldo.error}
      textoGuardar="Guardar cobro"
      onSubmit={() => pago !== '' && cobro.mutate({ sessionId: d.id, clienteId: cliente, pago, importe: Number(importe), key: clave }, { onSuccess: onClose })}>
      <p className="text-xs text-gray-500">Un cliente paga lo que debía (de otra feria o de un pedido). No es venta de hoy: al cerrar se descuenta del efectivo o del MP de la feria.</p>
      <label className={etiqueta}>Cliente
        <select value={cliente} onChange={(e) => setCliente(e.target.value)} className={campo}>
          <option value="">Elegir cliente…</option>
          {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </label>
      {cliente !== '' && (
        <p className="text-sm text-[#2C2419]">
          {saldo.isLoading || debe === null ? 'Consultando lo que debe…'
            : debe > 0 ? <>Debe <b>{formatoPesos(debe)}</b>{saldo.data!.en_esta_feria !== 0 ? ' (con lo cargado hoy)' : ''}</>
            : debe < 0 ? <>Tiene a favor <b>{formatoPesos(-debe)}</b></> : 'No debe nada.'}
        </p>
      )}
      <label className={etiqueta}>¿Cómo pagó?
        <select value={pago} onChange={(e) => setPago(e.target.value as PagoCobro | '')} className={campo}>
          <option value="">Elegir…</option>
          {(Object.keys(PAGO_COBRO_LABEL) as PagoCobro[]).map((p) => <option key={p} value={p}>{PAGO_COBRO_LABEL[p]}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Importe<NumeroInput min="0" value={importe} onChange={(e) => setImporte(e.target.value)} className={campo} /></label>
    </Modal>
  );
}

function MermaModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { merma } = useFeriaV2Mutations();
  const [producto, setProducto] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const q = Number(cantidad);
  const puede = producto !== '' && Number.isInteger(q) && q > 0 && motivo.trim() !== '';
  return (
    <Modal titulo="Merma" onClose={onClose} puedeGuardar={puede} guardando={merma.isPending} error={merma.error}
      onSubmit={() => merma.mutate({ sessionId: d.id, productoId: producto, cantidad: q, motivo, key: clave }, { onSuccess: onClose })}>
      <label className={etiqueta}>Presentación
        <select value={producto} onChange={(e) => setProducto(e.target.value)} className={campo}>
          <option value="">Elegir…</option>
          {d.items.map((i) => <option key={i.producto_id} value={i.producto_id}>{i.nombre}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Maples que no se pueden vender
        <NumeroInput min="0" inputMode="numeric" value={cantidad} onChange={(e) => setCantidad(e.target.value)} className={campo} />
      </label>
      <label className={etiqueta}>Motivo<input type="text" maxLength={200} value={motivo} placeholder="Ej.: huevo roto" onChange={(e) => setMotivo(e.target.value)} className={campo} /></label>
    </Modal>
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

function NovedadModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { novedad } = useFeriaV2Mutations();
  const [texto, setTexto] = useState('');
  return (
    <Modal titulo="Novedad" onClose={onClose} puedeGuardar={texto.trim() !== ''} guardando={novedad.isPending} error={novedad.error}
      onSubmit={() => novedad.mutate({ sessionId: d.id, texto }, { onSuccess: onClose })}>
      <label className={etiqueta}>¿Qué pasó?
        <textarea rows={4} maxLength={500} value={texto} onChange={(e) => setTexto(e.target.value)} className={campo} />
      </label>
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
