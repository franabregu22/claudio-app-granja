import { FechaInput } from '../../components/FechaInput';
import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { esDocena, unidad, type FeriaDetalle, type PromoInput } from '../../target/feriaV2';
import { shiftDate } from '../../target/production';
import { getTodayDate } from '../../utils/dateUtils';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta } from '../caja/Modal';
import { errorMessage } from '../../target/messages';
import { useOrderCatalog } from '../pedidos/useCommercial';
import { currentPrice } from '../../target/commercial';
import { formatoPesos } from '../pedidos/helpers';
import { useFeriaV2Mutations } from './useFeriaV2';

export interface PromoDraft { descripcion: string; precio: string; items: { producto_id: string; cantidad: string }[] }
export const promoVacia = (): PromoDraft => ({ descripcion: '', precio: '', items: [{ producto_id: '', cantidad: '' }] });
const n = (v: string) => Number(v);
export const promoValida = (p: PromoDraft) =>
  p.descripcion.trim() !== '' && n(p.precio) > 0 && p.items.length > 0 && p.items.every((i) => i.producto_id !== '' && Number.isInteger(n(i.cantidad)) && n(i.cantidad) > 0);
export const promoInput = (p: PromoDraft): PromoInput =>
  ({ descripcion: p.descripcion.trim(), precio: n(p.precio), items: p.items.map((i) => ({ producto_id: i.producto_id, cantidad: n(i.cantidad) })) });

/** One promo: «2 Chico por $ 10.000» = description, price of the whole promo and its products. */
export function PromoEditor({ promo, productos, onChange, onQuitar }: {
  promo: PromoDraft; productos: { id: string; nombre: string }[]; onChange: (p: PromoDraft) => void; onQuitar?: () => void;
}) {
  const setItem = (k: number, cambio: Partial<PromoDraft['items'][number]>) =>
    onChange({ ...promo, items: promo.items.map((i, j) => (j === k ? { ...i, ...cambio } : i)) });
  return (
    <div className="border border-amber-200 rounded-lg p-2 space-y-2 bg-amber-50">
      <p className="text-xs text-amber-900">Una promo es un combo con precio especial. Ej.: «2 maples de Chico por $ 10.000» → nombre «2 Chico x 10.000»,
        precio total 10.000, producto N3 - Chico, 2 maples por promo. En la feria la encargada anota cuántas promos vendió.</p>
      <div className="flex gap-2 items-end">
        <label className={`${etiqueta} flex-1`}>Nombre de la promo
          <input type="text" maxLength={120} value={promo.descripcion} placeholder="Ej.: 2 Chico x 10.000"
            onChange={(e) => onChange({ ...promo, descripcion: e.target.value })} className={campo} />
        </label>
        {onQuitar && <button type="button" onClick={onQuitar} className="p-2 text-red-700" aria-label="Quitar promo"><Trash2 size={18} /></button>}
      </div>
      <label className={etiqueta}>Precio total de la promo (todo el combo)
        <NumeroInput min="0" value={promo.precio} onChange={(e) => onChange({ ...promo, precio: e.target.value })} className={campo} />
      </label>
      {promo.items.map((i, k) => (
        <div key={k} className="flex gap-2 items-end">
          <label className={`${etiqueta} flex-1`}>Producto que incluye
            <select value={i.producto_id} onChange={(e) => setItem(k, { producto_id: e.target.value })} className={campo}>
              <option value="">Elegir…</option>
              {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
          </label>
          <label className={`${etiqueta} w-28`}>Maples por promo
            <NumeroInput min="0" inputMode="numeric" value={i.cantidad} onChange={(e) => setItem(k, { cantidad: e.target.value })} className={campo} />
          </label>
          {promo.items.length > 1 && (
            <button type="button" onClick={() => onChange({ ...promo, items: promo.items.filter((_, j) => j !== k) })} className="p-2 text-red-700" aria-label="Quitar producto">
              <Trash2 size={16} />
            </button>
          )}
        </div>
      ))}
      <button type="button" onClick={() => onChange({ ...promo, items: [...promo.items, { producto_id: '', cantidad: '' }] })} className="text-xs text-amber-900 underline">
        + otro producto en la promo
      </button>
    </div>
  );
}

/**
 * «Nueva feria» (the day before) and, with `sesion`, «Editar carga» of an open feria — laid out like «Nuevo pedido» (owner 2026-12-08):
 * the day, the products added one by one with their maples, optional promos. No price: the backend takes the current Minorista price of
 * each product as the reference of the closing (0154). Editing: a product already loaded is set to 0 maples instead of removed.
 */
export function FeriaCargaModal({ sesion, onClose, onAbierta }: { sesion?: FeriaDetalle; onClose: () => void; onAbierta?: (id: string) => void }) {
  const catalogo = useOrderCatalog();
  const { abrir, guardarCarga } = useFeriaV2Mutations();
  const [fecha, setFecha] = useState(() => shiftDate(getTodayDate(), 1));
  const [lugar, setLugar] = useState('Feria');
  const [lineas, setLineas] = useState<{ producto_id: string; nombre: string; cargado: number; previo: boolean }[]>(
    () => (sesion?.items ?? []).map((i) => ({ producto_id: i.producto_id, nombre: i.nombre, cargado: i.cargado ?? 0, previo: true })));
  const [productoSel, setProductoSel] = useState('');
  const [promos, setPromos] = useState<PromoDraft[]>([]);
  const [clave] = useState(() => `FERIA-V2-${crypto.randomUUID()}`);
  const mutation = sesion ? guardarCarga : abrir;
  const ocupado = mutation.isPending;

  const items = lineas.map((l) => ({ producto_id: l.producto_id, cargado: l.cargado }));
  const itemsOk = items.length > 0 && items.every((i) => Number.isInteger(i.cargado) && i.cargado >= 0) && items.some((i) => i.cargado > 0);
  // 0171: the docena is counted in docenas, apart from the maples
  const totalMaples = lineas.filter((l) => !esDocena(l.nombre)).reduce((s, l) => s + l.cargado, 0);
  const totalDocenas = lineas.filter((l) => esDocena(l.nombre)).reduce((s, l) => s + l.cargado, 0);
  const elegidos = lineas.map((l) => ({ id: l.producto_id, nombre: l.nombre }));
  // 0154: the closing values each line at the current Minorista price; a product without one cannot be loaded
  const minorista = (id: string) => currentPrice(catalogo.prices, id, 'MINORISTA');
  const sinPrecio = catalogo.isLoading ? [] : lineas.filter((l) => l.cargado > 0 && minorista(l.producto_id) === null).map((l) => l.nombre);
  const puede = itemsOk && sinPrecio.length === 0 && promos.every(promoValida) && (Boolean(sesion) || fecha !== '') && !ocupado;

  function agregar() {
    const p = catalogo.products.find((x) => x.id === productoSel);
    if (p && !lineas.some((l) => l.producto_id === p.id)) setLineas([...lineas, { producto_id: p.id, nombre: p.nombre, cargado: 1, previo: false }]);
    setProductoSel('');
  }
  const cambiar = (id: string, cargado: number) => setLineas(lineas.map((l) => (l.producto_id === id ? { ...l, cargado: Math.max(0, cargado) } : l)));

  const enviar = () => {
    if (!puede) return;
    if (sesion) guardarCarga.mutate({ sessionId: sesion.id, items, promos: promos.map(promoInput) }, { onSuccess: onClose });
    else abrir.mutate({ fecha, lugar, items, promos: promos.map(promoInput), idempotencyKey: clave }, {
      onSuccess: (r) => { onAbierta?.((r as { sales_session_id: string }).sales_session_id); onClose(); },
    });
  };

  const campoP = 'w-full border border-[#D8CDB0] rounded-lg px-3 py-2.5 bg-white text-[#2C2419] disabled:opacity-50';
  const etiquetaP = 'block text-xs font-semibold text-[#6B5D45] uppercase tracking-wide mb-1.5';
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-[#FAF6EE] rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto" role="dialog" aria-label={sesion ? 'Editar carga' : 'Nueva feria'}>
        <div className="sticky top-0 flex items-center justify-between px-6 py-4 border-b border-[#E4DCC8] bg-[#FAF6EE]">
          <h2 className="text-lg font-bold text-[#2C2419]">{sesion ? `Editar carga — ${sesion.etiqueta}` : 'Nueva feria'}</h2>
          <button onClick={onClose} className="text-[#8A7A5C] hover:text-[#2C2419]" aria-label="Cerrar"><X className="w-6 h-6" /></button>
        </div>
        <div className="px-6 py-6 flex flex-col">
          {(mutation.error ?? catalogo.error) && (
            <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-3 py-2 rounded-lg mb-4">{errorMessage(mutation.error ?? catalogo.error)}</div>
          )}
          {!sesion && (
            <div className="flex gap-2 mb-5">
              <label className="flex-1"><span className={etiquetaP}>Día de la feria</span>
                <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} disabled={ocupado} className={campoP} /></label>
              <label className="flex-1"><span className={etiquetaP}>Lugar</span>
                <input type="text" maxLength={100} value={lugar} onChange={(e) => setLugar(e.target.value)} disabled={ocupado} className={campoP} /></label>
            </div>
          )}

          <span className={etiquetaP}>Productos</span>
          <div className="mb-4 flex gap-2">
            <select value={productoSel} onChange={(e) => setProductoSel(e.target.value)} disabled={ocupado || catalogo.isLoading} className={`flex-1 ${campoP}`}
              aria-label="Elegir producto">
              <option value="">{catalogo.isLoading ? 'Cargando productos…' : 'Elegir producto…'}</option>
              {catalogo.products.filter((p) => !lineas.some((l) => l.producto_id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
            <button type="button" onClick={agregar} disabled={!productoSel || ocupado}
              className="px-4 py-2.5 bg-[#A8552E] text-white rounded-lg disabled:bg-[#D8CDB0] disabled:text-[#A89878] font-medium flex items-center gap-1">
              <Plus className="w-4 h-4" /> Agregar
            </button>
          </div>

          {lineas.length === 0 ? (
            <div className="bg-[#F5EFE6] border border-[#E4DCC8] rounded-lg p-4 text-center mb-5">
              <p className="text-sm text-[#8A7A5C]">No hay productos agregados aún</p>
            </div>
          ) : (
            <div className="space-y-3 mb-5">
              {lineas.map((l) => (
                <div key={l.producto_id} className="bg-white border border-[#E4DCC8] rounded-lg p-3">
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <p className="flex-1 font-semibold text-[#2C2419]">{l.nombre}
                      <span className={`block text-xs font-normal ${minorista(l.producto_id) === null && !catalogo.isLoading ? 'text-[#A32D2D]' : 'text-[#8A7A5C]'}`}>
                        {catalogo.isLoading ? '' : minorista(l.producto_id) === null ? 'Sin precio minorista: cargalo en Productos' : `Minorista ${formatoPesos(minorista(l.producto_id) ?? 0)}`}
                      </span></p>
                    {!l.previo && (
                      <button type="button" onClick={() => setLineas(lineas.filter((x) => x.producto_id !== l.producto_id))} disabled={ocupado}
                        aria-label={`Quitar ${l.nombre}`} className="p-1.5 text-[#A32D2D] hover:bg-[#FCE4E4] rounded">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => cambiar(l.producto_id, l.cargado - 1)} disabled={ocupado}
                      className="w-8 h-8 flex items-center justify-center rounded-full bg-[#A8552E] text-white" aria-label={`Una unidad menos de ${l.nombre}`}>−</button>
                    <NumeroInput inputMode="numeric" min={0} value={l.cargado} aria-label={`${esDocena(l.nombre) ? 'Docenas' : 'Maples'} de ${l.nombre}`}
                      onFocus={(e) => e.target.select()} onChange={(e) => cambiar(l.producto_id, Math.trunc(Number(e.target.value) || 0))}
                      disabled={ocupado} className="flex-1 text-center font-semibold border border-[#D8CDB0] rounded-md py-1" />
                    <button type="button" onClick={() => cambiar(l.producto_id, l.cargado + 1)} disabled={ocupado}
                      className="w-8 h-8 flex items-center justify-center rounded-full bg-[#A8552E] text-white" aria-label={`Una unidad más de ${l.nombre}`}>+</button>
                    <span className="text-right text-sm text-[#6B5D45] min-w-16">{unidad(l.nombre)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {sesion && sesion.promos.filter((p) => !p.anulada && !p.en_feria).length > 0 && (
            <p className="text-xs text-[#6B5D45] mb-2">Promos ya cargadas: {sesion.promos.filter((p) => !p.anulada && !p.en_feria).map((p) => p.descripcion).join(' · ')}</p>
          )}
          <div className="space-y-2 mb-3">
            {promos.map((p, k) => (
              <PromoEditor key={k} promo={p} productos={elegidos} onChange={(x) => setPromos(promos.map((y, j) => (j === k ? x : y)))}
                onQuitar={() => setPromos(promos.filter((_, j) => j !== k))} />
            ))}
          </div>
          <button type="button" onClick={() => setPromos([...promos, promoVacia()])} disabled={ocupado} className="flex items-center gap-1 text-sm text-[#A8552E] mb-5">
            <Plus size={16} /> Agregar promo
          </button>

          {sinPrecio.length > 0 && (
            <p className="text-sm text-[#A32D2D] mb-3">Falta el precio minorista de {sinPrecio.join(', ')}. La feria se valoriza a precio minorista: cargalo en Productos y volvé a intentar.</p>
          )}
          <div className="flex items-center justify-between px-1 mb-4">
            <span className="text-sm text-[#6B5D45]">Total de maples{totalDocenas > 0 ? ' · docenas' : ''}</span>
            <span className="text-2xl font-bold text-[#A8552E] tabular-nums">{totalMaples}{totalDocenas > 0 ? ` · ${totalDocenas}` : ''}</span>
          </div>
          <button type="button" onClick={enviar} disabled={!puede}
            className="w-full bg-[#A8552E] disabled:bg-[#D8CDB0] disabled:text-[#A89878] text-white font-semibold py-3.5 rounded-lg">
            {ocupado ? 'Guardando...' : sesion ? 'Guardar carga' : 'Abrir feria'}
          </button>
        </div>
      </div>
    </div>
  );
}
