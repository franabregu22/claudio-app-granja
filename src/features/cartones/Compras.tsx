import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { NumeroInput } from '../../components/NumeroInput';
import { splitByKg } from '../../target/alimento';
import type { CartonFreightRow, CartonPurchaseRow } from '../../target/cartones';
import { TOPE_REDONDEO_FACTURA } from '../../target/expenses';
import { errorMessage } from '../../target/messages';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { fechaCorta, fechaDMA, pesos } from '../production/alimento/format';
import { botonPrimario, Tabla, Titulo, td, tdR, thL, thR } from '../production/alimento/ui';
import { useCartonFreightAllocations, useCartonFreights, useCartonLineCosts, useCartonMutations, useCartonPurchases, useTiposCarton } from './useCartones';

/** From this date the carton purchases are stock (carton_cost_start() of 0164); an older one was already an expense. */
export const INICIO_COSTO = '2026-12-01';
const cant = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 0 });
type Filtro = 'TODAS' | 'SIN_CANTIDAD' | 'SIN_FLETE';

/**
 * Cartones → Compras (0164, owner 2026-12-16), like Alimento → Compras e insumos: the carton purchases (loaded in Caja as an ordinary
 * expense, one carton subcategory or one line per type), each line with its quantity, price per carton, freight and final cost per
 * carton; «Vincular flete» splits a carton-freight expense over the purchases ticked (by cartons or by hand). Every cost is the backend's.
 */
export function Compras() {
  const compras = useCartonPurchases();
  const lineas = useCartonLineCosts();
  const fletes = useCartonFreights();
  const m = useCartonMutations();
  const [filtro, setFiltro] = useState<Filtro>('TODAS');
  const [elegidas, setElegidas] = useState<string[]>([]);
  const [cantidadesDe, setCantidadesDe] = useState<CartonPurchaseRow | null>(null);
  const [fleteDe, setFleteDe] = useState<CartonPurchaseRow | null>(null);
  const [vinculando, setVinculando] = useState(false);
  const todas = compras.data ?? [];
  const sinCantidad = todas.filter((c) => c.lineas.length === 0);
  const sinFlete = todas.filter((c) => c.lineas.length > 0 && c.flete === 0 && c.economic_date >= INICIO_COSTO);
  const lista = filtro === 'SIN_CANTIDAD' ? sinCantidad : filtro === 'SIN_FLETE' ? sinFlete : todas;
  const alternar = (id: string) => setElegidas((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const paraFlete = todas.filter((c) => elegidas.includes(c.purchase_root_id));
  const tab = (id: Filtro, label: string) => (
    <button onClick={() => setFiltro(id)} className={`text-sm px-3 py-1.5 rounded-lg ${filtro === id ? 'bg-amber-600 text-white' : 'bg-amber-100 text-amber-900 hover:bg-amber-200'}`}>{label}</button>
  );
  if (compras.isLoading) return <p className="text-sm text-gray-500">Cargando compras…</p>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-2 flex-wrap">{tab('TODAS', 'Todas')}{tab('SIN_CANTIDAD', `Sin cantidades (${sinCantidad.length})`)}{tab('SIN_FLETE', `Sin flete (${sinFlete.length})`)}</div>
        <button className={botonPrimario} disabled={elegidas.length === 0} onClick={() => setVinculando(true)}>
          Vincular flete a {elegidas.length || ''} compra{elegidas.length === 1 ? '' : 's'}
        </button>
      </div>
      <Titulo info={<><p>Costo final por cartón = (importe + flete) ÷ cantidad. Con Factura A se toma el importe sin IVA (también el del flete); el resto, el total.</p>
        <p>Las compras se cargan en Caja → Nuevo gasto con la subcategoría del tipo de cartón y la cantidad; si la factura trae varios tipos, «Esta factura trae varios cartones». El flete se carga en Caja con la subcategoría de flete de cartones y se vincula acá.</p>
        <p>Desde diciembre 2026 las compras de cartones y su flete no van al estado de resultados: va el costo de los cartones despachados.</p></>}>
        Compras de cartones
      </Titulo>
      {compras.error || lineas.error ? <p className="text-sm text-red-700">{errorMessage(compras.error ?? lineas.error)}</p> : null}
      {todas.length === 0 ? <p className="text-sm text-[#8A7A5C]">No hay compras de cartones. Cargalas en Caja → Nuevo gasto con la subcategoría del tipo de cartón.</p> : (
        <Tabla cabecera={<><th className={thL} /><th className={thL}>Fecha</th><th className={thL}>Tipo</th><th className={thR}>Cantidad</th>
          <th className={`${thL} hidden md:table-cell`}>Proveedor</th><th className={thR}>Precio/cartón</th><th className={thR}>Flete</th>
          <th className={thR}>Costo final/cartón</th><th className={thL}>Estado</th></>}>
          {lista.flatMap((c) => {
            const filas = (lineas.data ?? []).filter((l) => l.purchase_root_id === c.purchase_root_id);
            const anterior = c.economic_date < INICIO_COSTO;
            const elegible = c.lineas.length > 0;
            const estado = c.lineas.length === 0 ? <span className="text-xs px-2 py-0.5 rounded bg-red-100 text-red-800">Faltan cantidades</span>
              : anterior ? <span className="text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-700">Antes de dic. 2026</span>
                : c.flete === 0 ? <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900">Sin flete</span>
                  : <span className="text-xs px-2 py-0.5 rounded bg-green-100 text-green-800">Completa</span>;
            const check = elegible && <input type="checkbox" aria-label="Elegir para el flete" checked={elegidas.includes(c.purchase_root_id)} onChange={() => alternar(c.purchase_root_id)} />;
            const fleteBtn = (monto: number) => (c.flete > 0
              ? <button className="text-[#A8552E] hover:underline" title="Ver o quitar el flete asignado" onClick={() => setFleteDe(c)}>{pesos(monto)}</button> : '—');
            if (filas.length === 0) {
              return [(
                <tr key={c.purchase_root_id}>
                  <td className={td}>{check}</td>
                  <td className={td}>{fechaDMA(c.economic_date)}</td>
                  <td className={td}>{c.categoria}</td>
                  <td className={tdR}><button className="text-[#A8552E] hover:underline" onClick={() => setCantidadesDe(c)}>cargar</button></td>
                  <td className={`${td} hidden md:table-cell`}>{c.proveedor ?? '—'}</td>
                  <td className={tdR}>—</td><td className={tdR}>{fleteBtn(c.flete_costo)}</td><td className={tdR}>—</td>
                  <td className={td}>{estado}</td>
                </tr>
              )];
            }
            return filas.map((l, i) => (
              <tr key={`${c.purchase_root_id}:${l.expense_category_id}`} className={i > 0 ? 'border-t-0' : undefined}>
                <td className={td}>{i === 0 && check}</td>
                <td className={td}>{i === 0 && fechaDMA(c.economic_date)}</td>
                <td className={td}>{l.tipo}{filas.length > 1 && <span className="ml-1 text-[10px] bg-amber-100 text-amber-900 px-1 rounded" title="Una sola factura con varios tipos: el importe y el flete se reparten, no se duplican">{i + 1}/{filas.length} de la factura</span>}</td>
                <td className={tdR}><button className="text-[#A8552E] hover:underline" onClick={() => setCantidadesDe(c)}>{cant(l.cantidad)}</button></td>
                <td className={`${td} hidden md:table-cell`}>{i === 0 && (c.proveedor ?? '—')}</td>
                <td className={tdR}>{pesos(l.precio_por_carton)}</td>
                <td className={tdR}>{fleteBtn(l.flete)}</td>
                <td className={tdR}>{pesos(l.costo_por_carton)}</td>
                <td className={td}>{i === 0 && estado}</td>
              </tr>
            ));
          })}
        </Tabla>
      )}
      {cantidadesDe && <CantidadesModal compra={cantidadesDe} onClose={() => setCantidadesDe(null)} />}
      {fleteDe && <QuitarFleteModal compra={fleteDe} fletes={fletes.data ?? []} onClose={() => setFleteDe(null)} />}
      {vinculando && <FleteModal compras={paraFlete} fletes={(fletes.data ?? []).filter((f) => f.remaining > 0)}
        onClose={() => setVinculando(false)} onListo={() => { setVinculando(false); setElegidas([]); }} guardando={m.freight.isPending} error={m.freight.error}
        onGuardar={(freightPurchaseId, allocations, listo) => m.freight.mutate({ freightPurchaseId, allocations }, { onSuccess: listo })} />}
    </div>
  );
}

interface Renglon { cat: string; cantidad: string; importe: string }

/** The lines of a carton purchase: type, quantity and importe (the neto with Factura A, otherwise the total), adding up to its cost. */
export function CantidadesModal({ compra, onClose }: { compra: CartonPurchaseRow; onClose: () => void }) {
  const m = useCartonMutations();
  const tipos = useTiposCarton();
  const opciones = (tipos.data ?? []).filter((t) => t.activo || compra.lineas.some((l) => l.expense_category_id === t.id));
  const propia = (tipos.data ?? []).find((t) => t.nombre === compra.categoria && t.activo);
  const [renglones, setRenglones] = useState<Renglon[]>(compra.lineas.length > 0
    ? compra.lineas.map((l) => ({ cat: l.expense_category_id, cantidad: String(l.cantidad), importe: String(l.importe) }))
    : [{ cat: propia?.id ?? '', cantidad: '', importe: String(compra.costo) }]);
  const cambiar = (i: number, k: keyof Renglon, v: string) => setRenglones((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const suma = Math.round(renglones.reduce((s, r) => s + (Number(r.importe) || 0), 0) * 100) / 100;
  const cats = renglones.map((r) => r.cat);
  const resta = Math.round((compra.costo - suma) * 100) / 100;
  // owner 2026-12-21: with Factura A the lines are the invoice's netos; a paid amount that differs from the invoice (a rounding, up to
  // TOPE_REDONDEO_FACTURA, as in Editar gasto) makes them differ from the cost — accepted: the cost is spread over the lines in proportion
  // to their importe (carton_purchase_line_cost), so the purchase's cost does not change.
  const conFacturaA = compra.costo < compra.amount_total;
  const redondeo = Math.abs(resta) > 1 && conFacturaA && Math.abs(resta) <= TOPE_REDONDEO_FACTURA;
  const valido = renglones.length > 0 && renglones.every((r) => r.cat !== '' && Number.isInteger(Number(r.cantidad)) && Number(r.cantidad) > 0 && Number(r.importe) > 0)
    && new Set(cats).size === cats.length && (Math.abs(resta) <= 1 || redondeo);
  return (
    <Modal titulo={`Cantidades — ${compra.proveedor ?? compra.categoria} ${fechaDMA(compra.economic_date)}`} onClose={onClose} guardando={m.lines.isPending}
      error={m.lines.error ?? tipos.error} puedeGuardar={valido}
      onSubmit={() => m.lines.mutate({ purchaseId: compra.purchase_id, lines: renglones.map((r) => ({ expense_category_id: r.cat, cantidad: Number(r.cantidad), importe: Number(r.importe) })) },
        { onSuccess: onClose })}>
      <p className="text-sm text-gray-700">{pesos(compra.costo)} {compra.costo < compra.amount_total ? 'sin IVA (Factura A)' : 'total (el gasto no tiene Factura A cargada)'} · cargá cada tipo de cartón con su cantidad (maples o estuches sueltos) y su importe, como en la factura.</p>
      {renglones.map((r, i) => (
        <div key={i} className="grid grid-cols-[1.4fr_0.8fr_1fr_auto] gap-2 items-end">
          <label className="text-xs text-gray-600">Tipo de cartón
            <select value={r.cat} onChange={(e) => cambiar(i, 'cat', e.target.value)} className={campo}>
              <option value="">Elegir…</option>
              {opciones.map((t) => <option key={t.id} value={t.id} disabled={t.id !== r.cat && cats.includes(t.id)}>{t.nombre}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-600">Cantidad<NumeroInput inputMode="numeric" min="0" step="1" value={r.cantidad} onChange={(e) => cambiar(i, 'cantidad', e.target.value)} className={campo} /></label>
          <label className="text-xs text-gray-600">Importe<NumeroInput min="0" step="0.01" value={r.importe} onChange={(e) => cambiar(i, 'importe', e.target.value)} className={campo} /></label>
          <button type="button" aria-label="Quitar renglón" disabled={renglones.length <= 1} onClick={() => setRenglones((rs) => rs.filter((_, j) => j !== i))}
            className="mb-2 text-gray-400 hover:text-red-700 disabled:invisible"><X size={16} /></button>
        </div>
      ))}
      <button type="button" onClick={() => setRenglones((rs) => [...rs, { cat: '', cantidad: '', importe: '' }])}
        className="flex items-center gap-1 text-xs text-[#A8552E] font-semibold"><Plus size={14} /> Otro tipo de cartón</button>
      <p className={`text-xs ${Math.abs(resta) <= 1 ? 'text-green-700' : redondeo ? 'text-amber-700' : 'text-red-700'}`}>
        {resta === 0 ? `Los importes suman ${pesos(compra.costo)}.`
          : redondeo ? `Los importes suman ${pesos(suma)}: ${pesos(Math.abs(resta))} de diferencia con el costo (${pesos(compra.costo)}) — es el redondeo entre la factura y lo pagado: se acepta y el costo se reparte en proporción a cada importe.`
          : `${resta > 0 ? 'Faltan' : 'Sobran'} ${pesos(Math.abs(resta))} para llegar a ${pesos(compra.costo)}${Math.abs(resta) <= 1 ? ' (redondeo: se acepta)' : ''}.`}
      </p>
    </Modal>
  );
}

function FleteModal({ compras, fletes, guardando, error, onClose, onListo, onGuardar }: {
  compras: CartonPurchaseRow[]; fletes: CartonFreightRow[]; guardando: boolean; error: unknown; onClose: () => void; onListo: () => void;
  onGuardar: (freightPurchaseId: string, allocations: { purchaseId: string; amount: number }[], listo: () => void) => void;
}) {
  const [fleteId, setFleteId] = useState(fletes[0]?.purchase_id ?? '');
  const elegido = fletes.find((f) => f.purchase_id === fleteId);
  const [monto, setMonto] = useState<string | null>(null);
  const [modo, setModo] = useState<'CANTIDAD' | 'MANUAL'>('CANTIDAD');
  const [manual, setManual] = useState<Record<string, string>>({});
  const saldo = elegido?.remaining ?? 0;
  const total = modo === 'CANTIDAD' ? (monto === null ? saldo : Number(monto)) : compras.reduce((s, c) => s + (Number(manual[c.purchase_root_id]) || 0), 0);
  const partes = modo === 'CANTIDAD' ? splitByKg(total, compras.map((c) => ({ id: c.purchase_root_id, kg: c.cartones })))
    : Object.fromEntries(compras.map((c) => [c.purchase_root_id, Number(manual[c.purchase_root_id]) || 0]));
  const valido = !!elegido && total > 0 && total <= saldo + 0.001 && compras.every((c) => (partes[c.purchase_root_id] ?? 0) > 0);
  return (
    <Modal titulo="Vincular flete de cartones" onClose={onClose} guardando={guardando} error={error} puedeGuardar={valido} textoGuardar="Vincular"
      onSubmit={() => onGuardar(fleteId, compras.map((c) => ({ purchaseId: c.purchase_id, amount: Math.round(partes[c.purchase_root_id] * 100) / 100 })), onListo)}>
      {fletes.length === 0 ? <p className="text-sm text-amber-800">No hay fletes de cartones con saldo. Cargá el flete en Caja con una subcategoría marcada como «flete de cartones».</p> : (
        <label className={etiqueta}>Flete (gasto de Caja)
          <select value={fleteId} onChange={(e) => { setFleteId(e.target.value); setMonto(null); }} className={campo}>
            {fletes.map((f) => <option key={f.purchase_id} value={f.purchase_id}>{fechaCorta(f.economic_date)} · {f.supplier_name ?? '—'}{f.supplier_invoice_number ? ` · ${f.supplier_invoice_number}` : ''} · {pesos(f.amount_total)}{f.remaining < f.amount_total ? ` · saldo ${pesos(f.remaining)}` : ''}</option>)}
          </select>
        </label>
      )}
      {elegido && <p className="text-xs text-gray-600">Saldo sin asignar: <b>{pesos(saldo)}</b></p>}
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-1"><input type="radio" checked={modo === 'CANTIDAD'} onChange={() => setModo('CANTIDAD')} /> Proporcional por cantidad de cartones</label>
        <label className="flex items-center gap-1"><input type="radio" checked={modo === 'MANUAL'} onChange={() => setModo('MANUAL')} /> Manual</label>
      </div>
      {modo === 'CANTIDAD' && elegido && <label className={etiqueta}>Monto a repartir ($)<NumeroInput min="0" max={saldo} step="0.01" value={monto ?? String(saldo)} onChange={(e) => setMonto(e.target.value)} className={campo} /></label>}
      <div className="space-y-1 text-sm">
        {compras.map((c) => (
          <div key={c.purchase_root_id} className="grid grid-cols-[1fr_8rem] gap-2 items-center">
            <span>{c.proveedor ?? c.categoria} · {fechaCorta(c.economic_date)} · {cant(c.cartones)} cartones</span>
            {modo === 'CANTIDAD' ? <span className="text-right">{pesos(partes[c.purchase_root_id] ?? 0)}</span> : (
              <NumeroInput min="0" step="0.01" aria-label={`Flete ${c.proveedor ?? c.categoria}`} value={manual[c.purchase_root_id] ?? ''}
                onChange={(e) => setManual((x) => ({ ...x, [c.purchase_root_id]: e.target.value }))} className="border border-gray-300 rounded px-2 py-1 text-right" />
            )}
          </div>
        ))}
      </div>
      <p className={`text-xs ${total <= saldo + 0.001 ? 'text-gray-600' : 'text-red-700'}`}>Asignado {pesos(total)} · queda {pesos(Math.round((saldo - total) * 100) / 100)} del flete{total > saldo + 0.001 ? ' — supera el saldo' : ''}</p>
      <p className="text-xs text-[#6B5D45]">Dentro de cada compra, el flete se reparte entre sus tipos de cartón según el importe de cada uno.</p>
    </Modal>
  );
}

function QuitarFleteModal({ compra, fletes, onClose }: { compra: CartonPurchaseRow; fletes: CartonFreightRow[]; onClose: () => void }) {
  const m = useCartonMutations();
  const asignaciones = useCartonFreightAllocations();
  const [quitando, setQuitando] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [hecho, setHecho] = useState<string | null>(null);
  const deEsta = (asignaciones.data ?? []).filter((a) => a.purchase_root_id === compra.purchase_root_id);
  const flete = (id: string) => fletes.find((f) => f.freight_purchase_root_id === id);
  const quitar = (freightId: string) => m.unfreight.mutate({ freightPurchaseId: freightId, purchaseId: compra.purchase_root_id, reason: motivo.trim() || 'Flete mal asignado' }, {
    onSuccess: (r) => { setQuitando(null); setMotivo(''); setHecho(`Se quitó el flete: ${pesos(Number((r as { released?: number }).released ?? 0))} vuelven a quedar libres en ese flete.`); },
  });
  return (
    <Modal titulo={`Flete — ${compra.proveedor ?? compra.categoria} ${fechaDMA(compra.economic_date)}`} onClose={onClose} guardando={m.unfreight.isPending}
      error={m.unfreight.error ?? asignaciones.error} puedeGuardar textoGuardar="Cerrar" onSubmit={onClose}>
      {hecho && <p className="text-sm text-green-800 bg-green-50 border border-green-200 rounded px-2 py-1">{hecho}</p>}
      {asignaciones.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : deEsta.length === 0 ? <p className="text-sm text-gray-600">Esta compra no tiene flete asignado.</p> : (
        <div className="space-y-2">
          {deEsta.map((a) => {
            const f = flete(a.freight_purchase_root_id);
            return (
              <div key={a.freight_purchase_root_id} className="rounded border border-[#E4DCC8] p-2 space-y-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span>Flete {f ? `${fechaCorta(f.economic_date)} · ${f.supplier_name ?? '—'} · total ${pesos(f.amount_total)}` : ''}: <b>{pesos(a.amount)}</b> asignados a esta compra</span>
                  {quitando !== a.freight_purchase_root_id && (
                    <button type="button" onClick={() => { setQuitando(a.freight_purchase_root_id); setHecho(null); }} className="text-xs px-2 py-1 rounded bg-amber-100 text-amber-900 hover:bg-amber-200">Quitar</button>
                  )}
                </div>
                {quitando === a.freight_purchase_root_id && (
                  <div className="space-y-2">
                    <label className={etiqueta}>Motivo (opcional)
                      <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} placeholder="Ej.: monto mal puesto" className={campo} />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" disabled={m.unfreight.isPending} onClick={() => quitar(a.freight_purchase_root_id)} className="text-sm px-3 py-1.5 rounded bg-amber-600 text-white disabled:opacity-50">Quitar flete</button>
                      <button type="button" onClick={() => setQuitando(null)} className="text-sm px-3 py-1.5 rounded text-gray-700">Cancelar</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

