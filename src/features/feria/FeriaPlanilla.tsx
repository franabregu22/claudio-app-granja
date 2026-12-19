import { useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { nombreCliente, PAGO_COBRO_LABEL, PAGO_LABEL, SIN_CLIENTE, type FeriaDetalle, type FeriaPromo, type PagoCobro, type PagoVenta, type TipoAnulable } from '../../target/feriaV2';
import { errorMessage } from '../../target/messages';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { formatoPesos } from '../pedidos/helpers';
import { PromoEditor, promoInput, promoValida, promoVacia, type PromoDraft } from './FeriaCargaModal';
import { useFeriaV2Mutations, useSaldoCliente } from './useFeriaV2';

type Form = 'VENTA' | 'COBRO' | 'MERMA' | 'PROMO' | 'GASTO' | 'NOVEDAD';
/** owner 2026-12-18: what goes in each section, under its title. */
const AYUDA: Record<Form, string> = {
  VENTA: 'Toda venta que no se cobra en el momento a un cliente ya cargado (queda en su cuenta corriente), o que se vende a otro precio (por ejemplo, mayorista), sea a un cliente o a alguien sin cliente («Sin cliente», se cobra en el momento). Lo demás es venta al público y no se carga.',
  COBRO: 'Un cliente paga lo que debía, de otra feria o de un pedido. No es venta de hoy.',
  MERMA: 'Maples que no se pueden vender (rotos, sucios), con el motivo.',
  PROMO: 'Tocá «+» cada vez que vendés una promo: queda la hora y quién la cargó. Si te pasaste, «−» saca la última. Con «+ Agregar» armás una promo nueva o cargás varias juntas.',
  GASTO: 'Lo que se pagó con la plata de la feria (comida, bolsas, estacionamiento).',
  NOVEDAD: 'Cualquier cosa para avisar: faltantes, reclamos, pedidos de clientes.',
};
const hora = (ts: string) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' });
const esConsumidorFinal = (nombre: string) => /consumidor\s*final/i.test(nombre);
/** 0170: the payment buttons of the sale form */
const PAGO_CORTO: Record<PagoVenta, string> = { EFECTIVO: 'Efectivo', MP: 'Mercado Pago', CUENTA_CORRIENTE: 'A cuenta corriente' };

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
  const { categoria, promo, anular } = useFeriaV2Mutations();
  const agregar = (f: Form) => (editable ? () => setForm(f) : null);
  const puedeAnular = (c: { anulada: boolean; created_by: string | null }) => editable && !c.anulada && (admin || c.created_by === d.yo);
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

      <Lista titulo="Ventas a otro precio o a cuenta" ayuda={AYUDA.VENTA} vacio="Sin ventas a otro precio ni a cuenta." agregar={agregar('VENTA')}>
        {d.ventas.map((v) => (
          <Fila key={v.id} anulada={v.anulada} pie={pie(v)} accion={puedeAnular(v) && <BotonAnular tipo="VENTA" id={v.id} que={`la venta a ${nombreCliente(v.cliente)}`} />}>
            <p className="font-semibold">{nombreCliente(v.cliente)} · {formatoPesos(v.total)} · <span className="font-normal">{PAGO_LABEL[v.pago]}</span></p>
            {v.lineas.map((l) => (
              <p key={l.producto_id} className="text-xs text-gray-700">{l.cantidad} {l.nombre} a {formatoPesos(l.precio)}</p>
            ))}
            {v.nota && <p className="text-xs text-[#6B5D45] italic">Nota: {v.nota}</p>}
          </Fila>
        ))}
      </Lista>

      <Lista titulo="Cobros de cuenta corriente" ayuda={AYUDA.COBRO} vacio="Sin cobros de cuenta corriente." agregar={agregar('COBRO')}>
        {d.cobros.map((k) => (
          <Fila key={k.id} anulada={k.anulada} pie={pie(k)}
            accion={puedeAnular(k) && <BotonAnular tipo="COBRO" id={k.id} que={`el cobro de ${formatoPesos(k.importe)} a ${k.cliente}`} />}>
            <p className="font-semibold">{k.cliente} · {formatoPesos(k.importe)} · <span className="font-normal">{PAGO_COBRO_LABEL[k.pago]}</span></p>
          </Fila>
        ))}
      </Lista>

      <Lista titulo="Merma" ayuda={AYUDA.MERMA} vacio="Sin merma." agregar={agregar('MERMA')}>
        {d.mermas.map((m) => (
          <Fila key={m.id} anulada={m.anulada} pie={pie(m)} accion={puedeAnular(m) && <BotonAnular tipo="MERMA" id={m.id} que={`la merma de ${m.cantidad} ${m.nombre}`} />}>
            <p><b>{m.cantidad} {m.nombre}</b> · {m.motivo}</p>
          </Fila>
        ))}
      </Lista>

      {/* owner 2026-12-18: one counter per promo with a big «+» (one sale each tap) and the time of each one, instead of a long list */}
      <Lista titulo="Promos vendidas" ayuda={AYUDA.PROMO} vacio="No hay promos: armá una con «+ Agregar»." agregar={agregar('PROMO')}>
        {d.promos.filter((p) => !p.anulada).map((p) => (
          <PromoContador key={p.id} p={p} editable={editable} sumando={promo.isPending || anular.isPending}
            onSumar={() => promo.mutate({ sessionId: d.id, promoId: p.id, promo: null, veces: 1, key: crypto.randomUUID() })}
            onRestar={(u) => (u.veces > 1
              ? setAnulando({ tipo: 'PROMO_USO', id: u.id, que: `${u.veces} × «${p.descripcion}» de las ${hora(u.created_at)}` })
              : anular.mutate({ tipo: 'PROMO_USO', id: u.id }))}
            onAnular={(u) => (puedeAnular(u) ? () => setAnulando({ tipo: 'PROMO_USO', id: u.id, que: `${u.veces > 1 ? `${u.veces} × ` : ''}«${p.descripcion}» de las ${hora(u.created_at)}` }) : null)} />
        ))}
      </Lista>
      {promo.error || anular.error ? <p className="text-xs text-red-700">{errorMessage(promo.error ?? anular.error)}</p> : null}
      {editable && d.promos.some((p) => !p.anulada && p.usos.every((u) => u.anulada) && (admin || (p.en_feria && p.created_by === d.yo))) && (
        <p className="text-xs text-[#6B5D45]">
          Quitar una promo sin ventas:{' '}
          {d.promos.filter((p) => !p.anulada && p.usos.every((u) => u.anulada) && (admin || (p.en_feria && p.created_by === d.yo))).map((p) => (
            <button key={p.id} onClick={() => setAnulando({ tipo: 'PROMO', id: p.id, que: `la promo «${p.descripcion}»` })} className="mr-2 underline text-red-700">{p.descripcion}</button>
          ))}
        </p>
      )}

      <Lista titulo="Gastos" ayuda={AYUDA.GASTO} vacio="Sin gastos." agregar={agregar('GASTO')}>
        {d.gastos.map((g) => (
          <Fila key={g.id} anulada={g.anulada} pie={pie(g)} accion={puedeAnular(g) && <BotonAnular tipo="GASTO" id={g.id} que={`el gasto «${g.concepto}»`} />}>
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

      <Lista titulo="Novedades" ayuda={AYUDA.NOVEDAD} vacio="Sin novedades." agregar={agregar('NOVEDAD')}>
        {d.novedades.map((x) => (
          <Fila key={x.id} anulada={false} pie={pie(x)} accion={null}><p className="whitespace-pre-wrap">{x.texto}</p></Fila>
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

/** «09:12 · cargó Ana Pérez» (owner 2026-12-18: who loaded each thing, by name). */
const pie = (c: { created_at: string; por: string | null }) => `${hora(c.created_at)} · cargó ${c.por ?? '—'}`;
const primerNombre = (por: string | null) => (por ?? '').trim().split(/\s+/)[0] ?? '';

/** A section: its title with «+ Agregar» beside it (while the feria is open) and what goes in it. */
function Lista({ titulo, ayuda, vacio, agregar, children }: { titulo: string; ayuda: string; vacio: string; agregar: (() => void) | null; children: ReactNode[] }) {
  return (
    <section className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[#6B5D45] uppercase">{titulo}</h3>
        {agregar && (
          <button type="button" onClick={agregar} aria-label={`Agregar: ${titulo}`}
            className="shrink-0 text-sm px-3 py-1.5 rounded-lg bg-[#A8552E] text-white font-medium hover:bg-[#8B4423]">+ Agregar</button>
        )}
      </div>
      <p className="text-xs text-[#8A7A5C]">{ayuda}</p>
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

function VentaModal({ d, onClose }: { d: FeriaDetalle; onClose: () => void }) {
  const { venta } = useFeriaV2Mutations();
  const [cliente, setCliente] = useState('');
  const [pago, setPago] = useState<PagoVenta | ''>('');
  const [elegido, setElegido] = useState('');
  const [lineas, setLineas] = useState<{ producto_id: string; nombre: string; cantidad: string; precio: string }[]>([]);
  const [nota, setNota] = useState('');
  const [clave] = useState(() => crypto.randomUUID());
  const sinCliente = cliente === SIN_CLIENTE;
  const pagos = (Object.keys(PAGO_LABEL) as PagoVenta[]).filter((p) => !sinCliente || p !== 'CUENTA_CORRIENTE');   // 0169: sin cliente, paid on the spot
  const clientes = d.clientes.filter((c) => !esConsumidorFinal(c.nombre));
  const disponibles = d.items.filter((i) => !lineas.some((l) => l.producto_id === i.producto_id));
  const agregarProducto = () => {
    const i = d.items.find((x) => x.producto_id === elegido);
    if (!i) return;
    setLineas([...lineas, { producto_id: i.producto_id, nombre: i.nombre, cantidad: '1', precio: '' }]);
    setElegido('');
  };
  const actualizar = (id: string, cambio: Partial<{ cantidad: string; precio: string }>) =>
    setLineas(lineas.map((l) => (l.producto_id === id ? { ...l, ...cambio } : l)));
  const envio = lineas.map((l) => ({ producto_id: l.producto_id, cantidad: Number(l.cantidad || 0), precio: Number(l.precio || 0) }));
  const total = envio.reduce((s, l) => s + l.cantidad * l.precio, 0);
  const puede = cliente !== '' && pago !== '' && pagos.includes(pago) && envio.length > 0
    && envio.every((l) => Number.isInteger(l.cantidad) && l.cantidad > 0 && l.precio > 0) && nota.length <= 300;
  return (
    <Modal titulo="Venta a otro precio o a cuenta" onClose={onClose} puedeGuardar={puede} guardando={venta.isPending} error={venta.error} textoGuardar="Guardar venta"
      onSubmit={() => pago !== '' && venta.mutate({ sessionId: d.id, clienteId: cliente, pago, lineas: envio, key: clave, nota }, { onSuccess: onClose })}>
      <p className="text-xs text-gray-500">{AYUDA.VENTA}</p>
      <label className={etiqueta}>Cliente
        <select value={cliente} onChange={(e) => { setCliente(e.target.value); if (e.target.value === SIN_CLIENTE && pago === 'CUENTA_CORRIENTE') setPago(''); }} className={campo}>
          <option value="">Elegir cliente…</option>
          <option value={SIN_CLIENTE}>Sin cliente (no es cliente cargado; paga en el momento)</option>
          {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </label>

      <p className={etiqueta}>Productos</p>
      <div className="flex gap-2">
        <select value={elegido} onChange={(e) => setElegido(e.target.value)} aria-label="Producto para agregar" className={`flex-1 ${campo}`}>
          <option value="">Elegir producto…</option>
          {disponibles.map((i) => <option key={i.producto_id} value={i.producto_id}>{i.nombre}</option>)}
        </select>
        <button type="button" onClick={agregarProducto} disabled={!elegido}
          className="px-4 py-2 bg-[#A8552E] text-white rounded-lg disabled:bg-[#D8CDB0] disabled:text-[#A89878] font-medium flex items-center gap-1">
          <Plus className="w-4 h-4" /> Agregar
        </button>
      </div>
      {lineas.length === 0 ? (
        <div className="bg-[#F5EFE6] border border-[#E4DCC8] rounded-lg p-3 text-center">
          <p className="text-sm text-[#8A7A5C]">No hay productos agregados aún</p>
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
                        className="w-28 text-center text-sm font-semibold border border-[#D8CDB0] rounded py-0.5" />
                      <span className="text-xs text-[#8A7A5C]">por maple</span>
                    </div>
                  </div>
                  <button type="button" onClick={() => setLineas(lineas.filter((x) => x.producto_id !== l.producto_id))}
                    aria-label={`Quitar ${l.nombre}`} className="p-1.5 text-[#A32D2D] hover:bg-[#FCE4E4] rounded">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => actualizar(l.producto_id, { cantidad: String(Math.max(1, cant - 1)) })}
                    className="w-8 h-8 flex items-center justify-center rounded-full bg-[#A8552E] text-white" aria-label={`Uno menos de ${l.nombre}`}>−</button>
                  <NumeroInput min="1" inputMode="numeric" value={l.cantidad} aria-label={`Maples de ${l.nombre}`}
                    onChange={(e) => actualizar(l.producto_id, { cantidad: e.target.value })}
                    className="flex-1 min-w-0 text-center font-semibold border border-[#D8CDB0] rounded-md py-1" />
                  <button type="button" onClick={() => actualizar(l.producto_id, { cantidad: String(cant + 1) })}
                    className="w-8 h-8 flex items-center justify-center rounded-full bg-[#A8552E] text-white" aria-label={`Uno más de ${l.nombre}`}>+</button>
                  <span className="text-right text-sm font-semibold text-[#A8552E] min-w-20">{formatoPesos(cant * Number(l.precio || 0))}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <p className={etiqueta}>¿Cómo pagó?</p>
      <div className="flex flex-wrap gap-2">
        {pagos.map((p) => (
          <button key={p} type="button" onClick={() => setPago(p)}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${pago === p ? 'bg-[#A8552E] text-white' : 'bg-white border border-[#D8CDB0] text-[#2C2419]'}`}>
            {PAGO_CORTO[p]}
          </button>
        ))}
      </div>
      <label className={etiqueta}>Nota (opcional)
        <textarea value={nota} maxLength={300} rows={2} onChange={(e) => setNota(e.target.value)} className={campo}
          placeholder="Por ejemplo: pagó $500.000 por Mercado Pago, $170.000 a cuenta de lo que debía" />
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
