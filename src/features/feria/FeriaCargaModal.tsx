import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { currentPrice } from '../../target/commercial';
import type { FeriaDetalle, PromoInput } from '../../target/feriaV2';
import { shiftDate } from '../../target/production';
import { getTodayDate } from '../../utils/dateUtils';
import { NumeroInput } from '../../components/NumeroInput';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { formatoPesos } from '../pedidos/helpers';
import { useOrderCatalog } from '../pedidos/useCommercial';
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
      <div className="flex gap-2 items-end">
        <label className={`${etiqueta} flex-1`}>Descripción
          <input type="text" maxLength={120} value={promo.descripcion} placeholder="Ej.: 2 chicos por 10.000"
            onChange={(e) => onChange({ ...promo, descripcion: e.target.value })} className={campo} />
        </label>
        {onQuitar && <button type="button" onClick={onQuitar} className="p-2 text-red-700" aria-label="Quitar promo"><Trash2 size={18} /></button>}
      </div>
      <label className={etiqueta}>Precio de la promo
        <NumeroInput min="0" value={promo.precio} onChange={(e) => onChange({ ...promo, precio: e.target.value })} className={campo} />
      </label>
      {promo.items.map((i, k) => (
        <div key={k} className="flex gap-2 items-end">
          <label className={`${etiqueta} flex-1`}>Producto
            <select value={i.producto_id} onChange={(e) => setItem(k, { producto_id: e.target.value })} className={campo}>
              <option value="">Elegir…</option>
              {productos.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
          </label>
          <label className={`${etiqueta} w-24`}>Maples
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
 * «Nueva feria» (the day before: maples per presentación, feria price precargado from the MINORISTA list, optional promos) and, with
 * `sesion`, «Editar carga» of an open feria (quantities / prices; new promos are added, existing ones are annulled from the feria).
 */
export function FeriaCargaModal({ sesion, onClose, onAbierta }: { sesion?: FeriaDetalle; onClose: () => void; onAbierta?: (id: string) => void }) {
  const catalogo = useOrderCatalog();
  const { abrir, guardarCarga } = useFeriaV2Mutations();
  const [fecha, setFecha] = useState(() => shiftDate(getTodayDate(), 1));
  const [lugar, setLugar] = useState('Feria');
  const [cant, setCant] = useState<Record<string, string>>(() => Object.fromEntries((sesion?.items ?? []).map((i) => [i.producto_id, String(i.cargado)])));
  const [precio, setPrecio] = useState<Record<string, string>>(() => Object.fromEntries((sesion?.items ?? []).map((i) => [i.producto_id, String(i.precio)])));
  const [promos, setPromos] = useState<PromoDraft[]>([]);
  const [clave] = useState(() => `FERIA-V2-${crypto.randomUUID()}`);
  const productos = [
    ...(sesion?.items ?? []).map((i) => ({ id: i.producto_id, nombre: i.nombre })),
    ...catalogo.products.filter((p) => !(sesion?.items ?? []).some((i) => i.producto_id === p.id)).map((p) => ({ id: p.id, nombre: p.nombre })),
  ];
  const precioDe = (id: string) => precio[id] ?? String(currentPrice(catalogo.prices, id, 'MINORISTA') ?? '');
  const enEdicion = new Set((sesion?.items ?? []).map((i) => i.producto_id));
  const elegidos = productos.filter((p) => enEdicion.has(p.id) || (cant[p.id] ?? '').trim() !== '');
  const items = elegidos.map((p) => ({ producto_id: p.id, cargado: Number(cant[p.id] || 0), precio: Number(precioDe(p.id) || 0) }));
  const itemsOk = items.length > 0 && items.every((i) => Number.isInteger(i.cargado) && i.cargado >= 0 && i.precio >= 0) && items.some((i) => i.cargado > 0);
  const puede = itemsOk && promos.every(promoValida) && (Boolean(sesion) || fecha !== '');
  const mutation = sesion ? guardarCarga : abrir;

  const enviar = () => {
    if (sesion) guardarCarga.mutate({ sessionId: sesion.id, items, promos: promos.map(promoInput) }, { onSuccess: onClose });
    else abrir.mutate({ fecha, lugar, items, promos: promos.map(promoInput), idempotencyKey: clave }, {
      onSuccess: (r) => { onAbierta?.((r as { sales_session_id: string }).sales_session_id); onClose(); },
    });
  };

  return (
    <Modal titulo={sesion ? `Editar carga — ${sesion.etiqueta}` : 'Nueva feria'} onClose={onClose} puedeGuardar={puede} guardando={mutation.isPending}
      error={mutation.error ?? catalogo.error} textoGuardar={sesion ? 'Guardar carga' : 'Abrir feria'} onSubmit={enviar}>
      {!sesion && (
        <div className="flex gap-2">
          <label className={`${etiqueta} flex-1`}>Día de la feria<input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} /></label>
          <label className={`${etiqueta} flex-1`}>Lugar<input type="text" maxLength={100} value={lugar} onChange={(e) => setLugar(e.target.value)} className={campo} /></label>
        </div>
      )}
      <p className="text-xs text-gray-500">Maples que salen a la feria y precio de feria de cada uno (se precarga el minorista; podés cambiarlo).</p>
      {catalogo.isLoading ? <p className="text-sm text-gray-500">Cargando productos…</p> : (
        <div className="space-y-1">
          {productos.map((p) => (
            <div key={p.id} className="flex gap-2 items-center">
              <span className="flex-1 text-sm text-gray-800">{p.nombre}</span>
              <NumeroInput min="0" inputMode="numeric" placeholder="Maples" aria-label={`Maples de ${p.nombre}`} value={cant[p.id] ?? ''}
                onChange={(e) => setCant({ ...cant, [p.id]: e.target.value })} className="w-20 border border-gray-300 rounded-lg px-2 py-1" />
              <NumeroInput min="0" placeholder="Precio" aria-label={`Precio de ${p.nombre}`} value={precioDe(p.id)}
                onChange={(e) => setPrecio({ ...precio, [p.id]: e.target.value })} className="w-24 border border-gray-300 rounded-lg px-2 py-1" />
            </div>
          ))}
        </div>
      )}
      {items.length > 0 && (
        <p className="text-xs text-gray-600">
          {items.reduce((s, i) => s + i.cargado, 0)} maples · a precio de feria {formatoPesos(items.reduce((s, i) => s + i.cargado * i.precio, 0))}
        </p>
      )}
      {sesion && sesion.promos.filter((p) => !p.anulada && !p.en_feria).length > 0 && (
        <p className="text-xs text-gray-600">Promos ya cargadas: {sesion.promos.filter((p) => !p.anulada && !p.en_feria).map((p) => p.descripcion).join(' · ')}</p>
      )}
      {promos.map((p, k) => (
        <PromoEditor key={k} promo={p} productos={elegidos} onChange={(x) => setPromos(promos.map((y, j) => (j === k ? x : y)))}
          onQuitar={() => setPromos(promos.filter((_, j) => j !== k))} />
      ))}
      <button type="button" onClick={() => setPromos([...promos, promoVacia()])} className="flex items-center gap-1 text-sm text-amber-900">
        <Plus size={16} /> Agregar promo
      </button>
    </Modal>
  );
}
