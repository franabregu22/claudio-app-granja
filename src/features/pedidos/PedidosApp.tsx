import { Fragment, useEffect, useState } from 'react';
import { Ban, Check, ChevronDown, ChevronUp, Package, Pencil, Plus, Undo2, X } from 'lucide-react';
import { useAuth } from '../../auth/useAuth';
import { orderIva, orderNet, orderTotal, tipoPedidoFeria, type LineChange, type OrderRow } from '../../target/commercial';
import { RESPONSABLE_NO_DISPONIBLE } from '../../target/masters';
import { errorMessage } from '../../target/messages';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { FormPedido } from './FormPedido';
import { EntregarPedidoModal } from './EntregarPedido';
import { ListaAnulados, ModalAccionEntregado, type AccionEntregado } from './AnularPedido';
import { formatoPesos } from './helpers';
import { useOrderMutations, useOrders } from './useCommercial';
import { useDocumentLinks } from '../caja/useInvoicePayments';
import { Comprobantes } from '../caja/Comprobantes';
import { AdjuntarPdf } from '../fiscal/AdjuntarPdf';
import { FeriaCargaModal } from '../feria/FeriaCargaModal';
import { FeriaResumenLinea } from '../feria/FeriaAdminV2';
import { useFerias } from '../feria/useFeriaV2';

type Vista = 'lista' | 'nuevo' | 'editar' | 'rectificar';
const ITEMS_POR_PAGINA = 15;

/** Display reference of an order: its correlative number (0100), at least 4 digits (0001 … 9999, then 10000 …);
 * a short id only for a row read before the number exists. */
export function refPedido(p: Pick<OrderRow, 'id' | 'numero_pedido'>): string {
  return p.numero_pedido !== null && p.numero_pedido !== undefined ? String(p.numero_pedido).padStart(4, '0') : p.id.slice(0, 8);
}
/** Who confirmed the delivery: never inferred (updated_by / created_by are not the responsible). */
/** The delivery responsible (0100 delivered_by) by name (0109); "No disponible" without a name — never the e-mail. */
const entregadoPor = (p: Pick<OrderRow, 'entregado_por_nombre'>) => p.entregado_por_nombre ?? RESPONSABLE_NO_DISPONIBLE;

/** Small "Rectificado" tag (display only; the rectification flow is unchanged). With onToggle it opens the history. */
function EtiquetaRectificado({ seq, abierto, onToggle }: { seq: number; abierto?: boolean; onToggle?: () => void }) {
  if (seq <= 0) return null;
  const texto = <>Rectificado{seq > 1 ? ` ×${seq}` : ''}</>;
  const clase = 'inline-flex items-center gap-0.5 align-middle text-[9px] font-semibold uppercase tracking-wide bg-[#FCE4E4] text-[#A32D2D] px-1 py-px rounded';
  if (!onToggle) return <span className={clase}>{texto}</span>;
  const Icono = abierto ? ChevronUp : ChevronDown;
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onToggle(); }} aria-expanded={abierto} title="Ver historial de rectificaciones" className={`${clase} hover:bg-[#F7D0D0]`}>
      {texto}<Icono className="w-2.5 h-2.5" />
    </button>
  );
}

const fechaHora = (iso: string | null) => (iso
  ? new Date(iso).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : 'fecha no disponible');
const cant = (n: number | null) => (n === null ? '—' : n.toLocaleString('es-AR'));

function TextoCambio({ c }: { c: LineChange }) {
  const precio = c.precio_antes !== null && c.precio_despues !== null ? ` · precio ${formatoPesos(c.precio_antes)} → ${formatoPesos(c.precio_despues)}` : '';
  if (c.tipo === 'AGREGADO') return <>Agregado: {c.producto_nombre} {cant(c.cantidad_despues)}{c.precio_despues !== null ? ` a ${formatoPesos(c.precio_despues)}` : ''}</>;
  if (c.tipo === 'ELIMINADO') return <>Eliminado: {c.producto_nombre} (antes {cant(c.cantidad_antes)})</>;
  return <>{c.producto_nombre}: {c.cantidad_antes === c.cantidad_despues ? cant(c.cantidad_despues) : `${cant(c.cantidad_antes)} → ${cant(c.cantidad_despues)}`}{precio}</>;
}

/** Rectification history of a delivered order: each version against the previous one, oldest first. Who rectified
 * is the author of the new line version — not who delivered the order. */
function HistorialRectificaciones({ p }: { p: OrderRow }) {
  if (p.rectificaciones.length === 0) return <p className="text-xs text-gray-500">Sin detalle de versiones anteriores disponible.</p>;
  return (
    <ol className="space-y-2">
      {p.rectificaciones.map((r) => (
        <li key={r.version} className="text-xs text-gray-700 border-l-2 border-[#E4B0B0] pl-2">
          <p className="font-semibold text-[#2C2419]">
            Rectificación {r.version} · {fechaHora(r.at)} · <span className="font-normal text-gray-500">rectificó {r.by_name ?? RESPONSABLE_NO_DISPONIBLE}</span>
          </p>
          {r.cambios.length === 0 ? (
            <p className="text-gray-500">Sin cambios de productos, cantidades ni precios.</p>
          ) : (
            <ul className="mt-0.5 space-y-0.5">
              {r.cambios.map((c) => <li key={`${c.tipo}-${c.producto_id}`} className="break-words"><TextoCambio c={c} /></li>)}
            </ul>
          )}
          {r.total_antes !== r.total_despues && (
            <p className="mt-0.5 font-medium">Total: {formatoPesos(r.total_antes)} → {formatoPesos(r.total_despues)}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * 0135 — the Factura A of an order: a chip; once delivered, its number as issued in ARCA, typed in place (set_sale_invoice_number,
 * ADMIN, audited; Fiscal shows the same document). Nothing else of the order changes here.
 */
function FacturaA({ p }: { p: OrderRow }) {
  const m = useOrderMutations();
  const [editando, setEditando] = useState(false);
  const [numero, setNumero] = useState(p.factura?.external_number ?? '');
  // owner 2026-11-30 (backlog #3): the PDF of the issued Factura A, seen and attached from the order
  const docs = useDocumentLinks('FISCAL_DOCUMENT', p.estado === 'DELIVERED' && p.factura ? [p.factura.id] : []);
  if (!p.factura_a) return null;
  const chip = 'inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide bg-sky-100 text-sky-900 px-1.5 py-0.5 rounded';
  if (p.estado !== 'DELIVERED' || !p.factura) return <span className={chip} title="Precios sin IVA; se suma el IVA 21 %">Factura A</span>;
  const guardar = () => m.invoiceNumber.mutate({ orderId: p.id, number: numero.trim() || null }, { onSuccess: () => setEditando(false) });
  const archivos = docs.data?.get(p.factura.id);
  if (!editando) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => { setNumero(p.factura?.external_number ?? ''); setEditando(true); }} className={chip}
          title="Número de la Factura A (como la emitiste en ARCA)">
          Factura A {p.factura.external_number ? `Nº ${p.factura.external_number}` : '· cargar número'} <Pencil className="w-3 h-3" aria-hidden />
        </button>
        <Comprobantes docs={archivos} compacto />
        <AdjuntarPdf fiscalDocumentId={p.factura.id} texto={archivos?.length ? 'Otro PDF' : 'Adjuntar PDF'} />
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <input autoFocus value={numero} maxLength={30} placeholder="00001-00000123" aria-label="Número de la Factura A"
        onChange={(e) => setNumero(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') guardar(); if (e.key === 'Escape') setEditando(false); }}
        className="w-36 text-xs border border-sky-300 rounded px-1.5 py-0.5" />
      <button type="button" onClick={guardar} disabled={m.invoiceNumber.isPending} aria-label="Guardar número" className="p-1 text-sky-900 disabled:opacity-50"><Check className="w-4 h-4" /></button>
      <button type="button" onClick={() => setEditando(false)} aria-label="Cancelar" className="p-1 text-[#8A7A5C]"><X className="w-4 h-4" /></button>
      {m.invoiceNumber.error && <span className="w-full text-[11px] text-red-700">{errorMessage(m.invoiceNumber.error)}</span>}
    </span>
  );
}

/** 0151: «Volver a pendiente» (not on a rectified order: the database refuses it) and «Anular» on a delivered order. */
function AccionesEntregado({ p, onAccion }: { p: OrderRow; onAccion: (a: AccionEntregado) => void }) {
  return (
    <>
      {p.rectification_seq === 0 && (
        <button onClick={(e) => { e.stopPropagation(); onAccion('pendiente'); }} className="text-amber-600 hover:text-amber-900 p-2 -m-1"
          title="Volver a pendiente" aria-label="Volver a pendiente">
          <Undo2 className="w-4 h-4" />
        </button>
      )}
      <button onClick={(e) => { e.stopPropagation(); onAccion('anular'); }} className="text-[#A32D2D] hover:text-[#7A1F1F] p-2 -m-1"
        title="Anular pedido" aria-label="Anular pedido">
        <Ban className="w-4 h-4" />
      </button>
    </>
  );
}

const ESTADO_LABEL: Record<OrderRow['estado'], string> = { PENDING: 'Pendiente', DELIVERED: 'Entregado', CANCELLED: 'Cancelado' };

/** Mobile detail of a delivered order (display only: the same OrderRow data, the same rectification history). */
function DetallePedido({ p, onClose }: { p: OrderRow; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const fila = (label: string, valor: string, extra = '') => (
    <div className="flex justify-between gap-3 py-1.5 border-b border-amber-100 last:border-0">
      <dt className="text-xs text-gray-500 shrink-0">{label}</dt>
      <dd className={`text-sm text-right text-[#2C2419] min-w-0 break-words ${extra}`}>{valor}</dd>
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Pedido #${refPedido(p)}`} onClick={(e) => e.stopPropagation()}
        className="w-full max-h-[85vh] overflow-y-auto bg-[#FAF6EE] rounded-t-2xl shadow-xl">
        <div className="sticky top-0 flex items-center justify-between px-4 py-3 border-b border-[#E4DCC8] bg-[#FAF6EE]">
          <h2 className="text-base font-bold text-[#2C2419]">Pedido #{refPedido(p)}</h2>
          <button type="button" onClick={onClose} aria-label="Cerrar detalle" className="p-2 -mr-2 text-[#8A7A5C] hover:text-[#2C2419]"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-4 py-3 space-y-4">
          <dl>
            {fila('Cliente', p.cliente_nombre || 'No disponible')}
            {fila('Estado', ESTADO_LABEL[p.estado] ?? p.estado)}
            {fila('Entrega', p.delivered_at ? fechaHora(p.delivered_at) : 'No disponible')}
            {fila('Entregado por', entregadoPor(p), p.entregado_por_nombre ? '' : 'text-gray-400')}
          </dl>
          <div>
            <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1">Productos</p>
            {p.lineas.length === 0 ? <p className="text-sm text-gray-500">No disponible</p> : (
              <ul className="divide-y divide-amber-100 bg-white rounded-lg border border-amber-200">
                {p.lineas.map((l) => (
                  <li key={l.id} className="px-3 py-2 text-sm">
                    <p className="font-medium text-[#2C2419] break-words">{l.producto_nombre}</p>
                    <p className="text-xs text-gray-600 flex justify-between gap-2">
                      <span>{cant(l.cantidad)} × {formatoPesos(l.precio_unitario)}</span>
                      <span className="font-semibold text-amber-900">{formatoPesos(l.subtotal)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {p.factura_a && (
              <div className="mt-2 text-sm text-gray-700 space-y-0.5">
                <p className="flex justify-between"><span>Neto (sin IVA)</span><span>{formatoPesos(orderNet(p))}</span></p>
                <p className="flex justify-between"><span>IVA 21 %</span><span>{formatoPesos(orderIva(p))}</span></p>
              </div>
            )}
            <p className="flex justify-between mt-2 text-sm font-bold text-amber-900"><span>{p.factura_a ? 'Total con IVA' : 'Total'}</span><span>{formatoPesos(orderTotal(p))}</span></p>
            {p.factura_a && <div className="mt-2"><FacturaA p={p} /></div>}
          </div>
          {p.rectification_seq > 0 && (
            <div>
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide mb-1">Historial de rectificaciones</p>
              <HistorialRectificaciones p={p} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Pedidos (F27-C, ADMIN). PENDING orders are created / edited directly; delivery, cancellation and the correction
 * of a delivered order go through RPCs 1–3. The visibility check is UX only: RLS makes orders ADMIN-only.
 */
export function PedidosApp() {
  const { rol } = useAuth();
  const [vista, setVista] = useState<Vista>('lista');
  const [pedidoSel, setPedidoSel] = useState<OrderRow | null>(null);
  const [pagina, setPagina] = useState(0);
  const [historialAbierto, setHistorialAbierto] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<OrderRow | null>(null);
  const [accion, setAccion] = useState<{ p: OrderRow; accion: AccionEntregado } | null>(null);   // 0151
  const [entregar, setEntregar] = useState<OrderRow | null>(null);   // owner 2026-12-15: fecha de entrega
  const pendientes = useOrders(['PENDING']);
  const entregados = useOrders(['DELIVERED']);
  const m = useOrderMutations();
  const ferias = useFerias(null);   // 0153: the V2 ferias, next to the orders
  const [nuevaFeria, setNuevaFeria] = useState(false);

  if (rol !== 'ADMIN') {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg text-center max-w-sm mx-4">
          <p className="text-lg font-semibold text-gray-800">Acceso restringido</p>
          <p className="text-gray-600 mt-2">Solo un administrador puede gestionar pedidos.</p>
        </div>
      </div>
    );
  }

  const abrir = (v: Vista, p: OrderRow | null = null) => {
    m.create.reset(); m.updatePending.reset(); m.rectify.reset();
    setPedidoSel(p);
    setVista(v);
  };
  const cancelar = (p: OrderRow) => {
    const motivo = window.prompt(`Cancelar el pedido #${refPedido(p)} de ${p.cliente_nombre}. Motivo (opcional):`);
    if (motivo === null) return;
    m.cancel.mutate({ orderId: p.id, reason: motivo.trim() || null });
  };
  const accionError = m.cancel.error;
  const cerrarAccion = () => setAccion(null);
  const historial = entregados.data ?? [];
  const totalPaginas = Math.max(1, Math.ceil(historial.length / ITEMS_POR_PAGINA));
  const paginados = historial.slice(pagina * ITEMS_POR_PAGINA, (pagina + 1) * ITEMS_POR_PAGINA);
  const toggleHistorial = (id: string) => setHistorialAbierto((actual) => (actual === id ? null : id));
  const etiquetaFeria = new Map((ferias.data ?? []).map((f) => [f.id, f.etiqueta]));
  /** 0153: an order of a V2 feria is corrected by reopening the feria, never on its own. */
  const deFeria = (p: OrderRow) => (p.sales_session_id ? etiquetaFeria.get(p.sales_session_id) ?? null : null);
  const BadgeFeria = ({ p }: { p: OrderRow }) => (deFeria(p)
    ? <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded bg-[#F3E3C3] text-[#7A4A1E] font-semibold" title="Se corrige reabriendo la feria">{deFeria(p)}{tipoPedidoFeria(p) ? ` · ${tipoPedidoFeria(p)}` : ''}</span> : null);
  const feriasRecientes = (ferias.data ?? []).filter((f) => f.estado === 'OPEN' || f.fecha >= new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10));

  return (
    <div className="min-h-screen bg-stone-100 flex justify-center relative">
      <div className="w-full max-w-7xl bg-[#FAF6EE] min-h-screen flex flex-col relative">
        <div className="flex-1 min-h-screen overflow-y-auto overflow-x-hidden px-4 md:px-6 py-6 space-y-8 relative">
          <header className="border-b border-[#E4DCC8] pb-4">
            <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Granja Santo Tomás</p>
            <div className="flex items-center justify-between mt-2">
              <h1 className="text-2xl font-bold text-[#2C2419]">Despachos / Pedidos</h1>
              <button onClick={() => abrir('nuevo')}
                className="hidden md:flex items-center gap-2 bg-[#A8552E] text-white font-semibold px-4 py-2 rounded-lg hover:bg-[#8B4423] transition-colors">
                <Plus className="w-4 h-4" /> Nuevo
              </button>
            </div>
            <button onClick={() => setNuevaFeria(true)} className="mt-2 text-sm px-3 py-1.5 rounded-lg border border-[#A8552E] text-[#A8552E] hover:bg-[#F3E3C3]">
              Nueva feria
            </button>
          </header>

          <div className="md:hidden fixed bottom-6 right-4 z-40">
            <button onClick={() => abrir('nuevo')} className="bg-[#A8552E] text-white rounded-full p-3 shadow-lg hover:bg-[#8B4423]" title="Nuevo pedido">
              <Plus className="w-6 h-6" />
            </button>
          </div>

          {accionError && (
            <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-4 py-3 rounded-lg">{errorMessage(accionError)}</div>
          )}

          {pendientes.isLoading ? (
            <div className="flex justify-center items-center py-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[#A8552E]"></div>
            </div>
          ) : pendientes.error ? (
            <div className="bg-[#FCE4E4] border border-[#E4B0B0] text-[#A32D2D] text-sm px-4 py-3 rounded-lg flex items-center justify-between">
              <span>{errorMessage(pendientes.error)}</span>
              <button onClick={() => pendientes.refetch()} className="underline">Reintentar</button>
            </div>
          ) : (
            <div className="border-t-2 border-[#D8CDB0] pt-6">
              <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-3">
                Pendientes de reparto — {(pendientes.data ?? []).length}
              </p>
              {(pendientes.data ?? []).length === 0 ? (
                <div className="border border-dashed border-[#D8CDB0] rounded-xl py-6 px-4 text-center">
                  <Package className="w-6 h-6 text-[#B3A484] mx-auto mb-2" />
                  <p className="text-sm text-[#8A7A5C]">No hay pedidos pendientes.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {(pendientes.data ?? []).map((p) => (
                    <div key={p.id} className="bg-white rounded-lg border border-[#E4DCC8] p-3 shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 truncate font-semibold text-[#2C2419] text-sm" title={`#${refPedido(p)} · ${p.cliente_nombre}`}>
                          <span className="text-[#8A7A5C] font-medium">#{refPedido(p)}</span> · {p.cliente_nombre}
                        </p>
                        <span className="shrink-0 text-sm font-bold text-[#A8552E]">{formatoPesos(orderTotal(p))}</span>
                      </div>
                      {p.lineas.length > 0 && (
                        <p className="text-xs text-[#8A7A5C] mt-1 break-words">{p.lineas.map((l) => `${l.cantidad} ${l.producto_nombre}`).join(', ')}</p>
                      )}
                      {p.factura_a && <div className="mt-1"><FacturaA p={p} /></div>}
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-[#A89878]">Cargado: {formatearFechaLocal(p.created_at)}</p>
                        <div className="flex items-center gap-2 ml-auto">
                          <button onClick={() => { m.deliver.reset(); setEntregar(p); }} disabled={m.deliver.isPending}
                            className="h-9 flex items-center justify-center gap-1 bg-[#3B6D11] disabled:bg-[#B0C85E] text-white text-xs font-semibold px-3 rounded">
                            <Check className="w-3.5 h-3.5" /> Entregar
                          </button>
                          <button onClick={() => abrir('editar', p)} aria-label="Editar pedido" title="Editar pedido"
                            className="w-9 h-9 flex items-center justify-center bg-[#A8552E] rounded text-white hover:bg-[#8B4423]">
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button onClick={() => cancelar(p)} disabled={m.cancel.isPending} aria-label="Cancelar pedido" title="Cancelar pedido"
                            className="w-9 h-9 flex items-center justify-center bg-[#A8552E] rounded text-white hover:bg-[#8B4423]">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {feriasRecientes.length > 0 && (
            <div className="border-t-2 border-[#D8CDB0] pt-6 space-y-2">
              <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Ferias</p>
              {feriasRecientes.map((f) => (
                <div key={f.id} className="bg-white rounded-lg border border-[#E4DCC8] p-3 shadow-sm text-sm flex flex-wrap justify-between gap-2">
                  <span className="font-semibold text-[#2C2419]">{f.etiqueta} · {f.lugar}
                    <span className={`ml-2 text-xs px-2 py-0.5 rounded ${f.estado === 'OPEN' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}>{f.estado === 'OPEN' ? 'Abierta' : 'Cerrada'}</span>
                  </span>
                  <FeriaResumenLinea f={f} />
                </div>
              ))}
              <p className="text-xs text-[#A89878]">La carga, el cierre y la reapertura se hacen en Feria.</p>
            </div>
          )}

          <div className="border-t-2 border-[#D8CDB0] pt-6 space-y-3">
            <h3 className="text-sm font-bold text-amber-900 uppercase tracking-wide">Histórico de entregas</h3>
            {entregados.error ? (
              <div className="text-sm text-[#A32D2D]">{errorMessage(entregados.error)}</div>
            ) : (
              <>
              {/* mobile: compact cards, no horizontal scroll (1 order = 1 delivery) */}
              <div className="md:hidden space-y-2">
                {paginados.length === 0 ? (
                  <div className="bg-white rounded-lg border border-amber-200 px-4 py-4 text-center text-sm text-gray-500">Sin entregas</div>
                ) : paginados.map((p) => (
                  <div key={p.id} role="button" tabIndex={0} aria-label={`Ver detalle del pedido #${refPedido(p)}`}
                    onClick={() => setDetalle(p)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetalle(p); } }}
                    className="bg-white rounded-lg border border-amber-200 p-3 cursor-pointer active:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A8552E]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-[#2C2419] truncate">
                          <span className="text-gray-500 font-medium">#{refPedido(p)}</span> · {p.cliente_nombre}<BadgeFeria p={p} />
                        </p>
                        <p className="text-xs text-gray-500 mt-0.5">Entregado {p.delivered_date ? formatearFechaLocal(p.delivered_date) : '—'}</p>
                        <p className="text-xs text-gray-500 break-all">Entregado por: {entregadoPor(p)}</p>
                        {p.factura_a && <div className="mt-1"><FacturaA p={p} /></div>}
                      </div>
                      <div className="shrink-0 flex items-center gap-2">
                        <span className="text-sm font-semibold text-amber-900">{formatoPesos(orderTotal(p))}</span>
                        {!deFeria(p) && (
                          <>
                            <button onClick={(e) => { e.stopPropagation(); abrir('rectificar', p); }} className="text-amber-600 hover:text-amber-900 p-2 -m-1" title="Rectificar" aria-label="Rectificar pedido">
                              <Pencil className="w-4 h-4" />
                            </button>
                            <AccionesEntregado p={p} onAccion={(a) => setAccion({ p, accion: a })} />
                          </>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-gray-700 mt-1.5 break-words">
                      {p.lineas.map((l) => `${l.cantidad} ${l.producto_nombre}`).join(' · ') || '—'}
                    </p>
                    {p.rectification_seq > 0 && (
                      <div className="mt-1.5">
                        <EtiquetaRectificado seq={p.rectification_seq} abierto={historialAbierto === p.id} onToggle={() => toggleHistorial(p.id)} />
                        {historialAbierto === p.id && <div className="mt-2" onClick={(e) => e.stopPropagation()}><HistorialRectificaciones p={p} /></div>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="hidden md:block bg-white rounded-lg border border-amber-200 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-amber-50 border-b border-amber-200">
                    <tr>
                      <th className="px-4 py-2 text-left font-semibold text-amber-900">Pedido</th>
                      <th className="px-4 py-2 text-left font-semibold text-amber-900">Cliente</th>
                      <th className="hidden md:table-cell px-4 py-2 text-left font-semibold text-amber-900">Contenido</th>
                      <th className="px-4 py-2 text-right font-semibold text-amber-900">Monto</th>
                      <th className="hidden md:table-cell px-4 py-2 text-left font-semibold text-amber-900">Fecha entrega</th>
                      <th className="hidden md:table-cell px-4 py-2 text-left font-semibold text-amber-900">Entregado por</th>
                      <th className="px-4 py-2 text-center font-semibold text-amber-900">Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginados.length === 0 ? (
                      <tr><td colSpan={7} className="px-4 py-4 text-center text-gray-500">Sin entregas</td></tr>
                    ) : paginados.map((p) => (
                      <Fragment key={p.id}>
                      <tr className="border-b border-amber-100 hover:bg-amber-50">
                        <td className="px-4 py-2 text-gray-700 font-medium">
                          #{refPedido(p)}
                          {p.rectification_seq > 0 && (
                            <span className="ml-1.5"><EtiquetaRectificado seq={p.rectification_seq} abierto={historialAbierto === p.id} onToggle={() => toggleHistorial(p.id)} /></span>
                          )}
                        </td>
                        <td className="px-4 py-2 text-gray-700 font-medium">{p.cliente_nombre}<BadgeFeria p={p} />{p.factura_a && <div className="mt-0.5"><FacturaA p={p} /></div>}</td>
                        <td className="hidden md:table-cell px-4 py-2 text-gray-700 text-xs">
                          {p.lineas.map((l) => `${l.producto_nombre}: ${l.cantidad}`).join(' | ') || '—'}
                        </td>
                        <td className="px-4 py-2 text-right font-semibold text-amber-900">{formatoPesos(orderTotal(p))}</td>
                        <td className="hidden md:table-cell px-4 py-2 text-gray-700">{p.delivered_date ? formatearFechaLocal(p.delivered_date) : '—'}</td>
                        <td className={`hidden md:table-cell px-4 py-2 text-xs break-all ${p.entregado_por_nombre ? 'text-gray-700' : 'text-gray-400'}`}>{entregadoPor(p)}</td>
                        <td className="px-4 py-2 text-center">
                          {deFeria(p) ? <span className="text-xs text-gray-400">desde Feria</span> : (
                            <div className="inline-flex items-center gap-3">
                              <button onClick={() => abrir('rectificar', p)} className="text-amber-600 hover:text-amber-900 inline-flex items-center gap-1" title="Rectificar" aria-label="Rectificar pedido">
                                <Pencil className="w-4 h-4" />
                              </button>
                              <AccionesEntregado p={p} onAccion={(a) => setAccion({ p, accion: a })} />
                            </div>
                          )}
                        </td>
                      </tr>
                      {historialAbierto === p.id && (
                        <tr className="border-b border-amber-100 bg-[#FFF8F6]">
                          <td colSpan={7} className="px-4 py-3"><HistorialRectificaciones p={p} /></td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
            {totalPaginas > 1 && (
              <div className="flex items-center justify-center gap-2 text-sm">
                <button onClick={() => setPagina(Math.max(0, pagina - 1))} disabled={pagina === 0} className="px-2 py-1 border border-amber-200 rounded disabled:opacity-50">←</button>
                <span>{pagina + 1} / {totalPaginas}</span>
                <button onClick={() => setPagina(Math.min(totalPaginas - 1, pagina + 1))} disabled={pagina === totalPaginas - 1}
                  className="px-2 py-1 border border-amber-200 rounded disabled:opacity-50">→</button>
              </div>
            )}
          </div>

          <ListaAnulados />
        </div>

        {detalle && <DetallePedido p={detalle} onClose={() => setDetalle(null)} />}
        {accion && <ModalAccionEntregado p={accion.p} accion={accion.accion} onClose={cerrarAccion} />}
        {nuevaFeria && <FeriaCargaModal onClose={() => setNuevaFeria(false)} />}
        {entregar && (
          <EntregarPedidoModal p={entregar} pending={m.deliver.isPending} error={m.deliver.error} onClose={() => setEntregar(null)}
            onConfirm={(deliveredAt) => m.deliver.mutate({ orderId: entregar.id, deliveredAt }, { onSuccess: () => setEntregar(null) })} />
        )}

        {vista !== 'lista' && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-[#FAF6EE] rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto">
              <div className="sticky top-0 flex items-center justify-between px-6 py-4 border-b border-[#E4DCC8] bg-[#FAF6EE]">
                <h2 className="text-lg font-bold text-[#2C2419]">
                  {vista === 'nuevo' ? 'Nuevo pedido' : vista === 'editar' ? `Editar pedido #${refPedido(pedidoSel!)}` : `Rectificar pedido entregado #${refPedido(pedidoSel!)}`}
                </h2>
                <button onClick={() => setVista('lista')} className="text-[#8A7A5C] hover:text-[#2C2419]"><X className="w-6 h-6" /></button>
              </div>
              <div className="px-6 py-6">
                <FormPedido modo={vista} pedido={pedidoSel} onDone={() => setVista('lista')} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
