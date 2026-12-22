import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { orderTotal, roundingFor, tipoPedidoFeria, type ClientBalance, type ClientRoundingRow, type OrderRow } from '../../target/commercial';
import { RESPONSABLE_NO_DISPONIBLE } from '../../target/masters';
import type { CustomerCollectionRow } from '../../target/customerCollections';
import { TablaCobros } from './TablaCobros';
import { TablaRedondeos } from './Redondeos';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useDocumentLinks } from '../caja/useInvoicePayments';
import { Comprobantes } from '../caja/Comprobantes';
import { AdjuntarPdf } from '../fiscal/AdjuntarPdf';

export type Variante = 'deudor' | 'finalizado' | 'credito';
/** "Quién entregó" = the delivery responsible of 0100 (delivered_by, the ADMIN who confirmed it — the same person Pedidos shows as
 * "Entregado por"), by name (0109); "No disponible" without one — never an e-mail, never updated_by / created_by. */
// compact tables: columns as wide as their content
const TH = 'py-0.5 pr-3 text-left font-normal whitespace-nowrap';
const TD = 'py-0.5 pr-3 align-top whitespace-nowrap text-gray-700';
const CABECERA = 'text-[#8A7A5C] border-b border-[#E4DCC8]';
const FILA = 'border-b border-[#EFE8D6] last:border-0';
const TONO: Record<Variante, { nombre: string; monto: string }> = {
  deudor: { nombre: 'text-amber-900', monto: 'text-red-600' },
  finalizado: { nombre: 'text-amber-900', monto: 'text-[#6B7A4E]' },
  credito: { nombre: 'text-green-900', monto: 'text-green-700' },
};

/** Owner 2026-12-21: the client's detail shows the last 5 deliveries / collections; the rest behind «Ver N más». */
const ULTIMOS = 5;
function VerMas({ total, abierto, onClick }: { total: number; abierto: boolean; onClick: () => void }) {
  if (total <= ULTIMOS) return null;
  return (
    <button type="button" onClick={onClick} className="mt-1 text-xs font-medium text-amber-800 underline hover:text-amber-950">
      {abierto ? 'Ver solo los últimos 5' : `Ver ${total - ULTIMOS} más`}
    </button>
  );
}
const FERIA_TAG = 'ml-1.5 text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded';

/** The delivered orders of one client; owner 2026-11-30 (backlog #3): the Factura A of each one — its number and its PDF. */
function TablaEntregas({ pedidos }: { pedidos: OrderRow[] }) {
  const docs = useDocumentLinks('FISCAL_DOCUMENT', pedidos.flatMap((p) => (p.factura ? [p.factura.id] : [])));
  const conFactura = pedidos.some((p) => p.factura_a);
  return (
    <div className="overflow-x-auto">
      <table className="text-xs">
        <thead><tr className={CABECERA}><th className={TH}>Fecha</th><th className={TH}>N.º pedido</th><th className={`${TH} text-right`}>Monto total</th>
          {conFactura && <th className={TH}>Factura A</th>}<th className={TH}>Quién entregó</th></tr></thead>
        <tbody>
          {pedidos.map((p) => (
            <tr key={p.id} className={FILA}>
              <td className={TD}>{p.delivered_date ? formatearFechaLocal(p.delivered_date) : '—'}</td>
              <td className={TD}>{p.numero_pedido ?? '—'}{tipoPedidoFeria(p) !== null && <span className={FERIA_TAG}>{tipoPedidoFeria(p) ? `Feria · ${tipoPedidoFeria(p)}` : 'Feria'}</span>}</td>
              <td className={`${TD} text-right tabular-nums`}>{formatoPesos(orderTotal(p))}</td>
              {conFactura && (
                <td className={TD}>
                  {p.factura ? (
                    <span className="inline-flex items-center gap-1">
                      {p.factura.external_number ? `Nº ${p.factura.external_number}` : <span className="text-gray-400">sin número</span>}
                      <Comprobantes docs={docs.data?.get(p.factura.id)} compacto />
                      {!docs.data?.get(p.factura.id)?.length && <AdjuntarPdf fiscalDocumentId={p.factura.id} />}
                    </span>
                  ) : <span className="text-gray-400">—</span>}
                </td>
              )}
              <td className={`${TD} ${p.entregado_por_nombre ? '' : 'text-gray-400'}`}>{p.entregado_por_nombre ?? RESPONSABLE_NO_DISPONIBLE}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Props {
  variante: Variante;
  clientes: ClientBalance[];
  entregas: OrderRow[];
  cobros: CustomerCollectionRow[];
  onRegistrarPago?: (cliente: ClientBalance) => void;
  /** 0162: the client's roundings and «Redondear saldo» (balance up to the limit). */
  redondeos?: ClientRoundingRow[];
  onRedondear?: (cliente: ClientBalance) => void;
}

/**
 * Client balances (F27-C). The balance is the client-ledger closing balance from report_balance_period; the
 * expandable detail lists the client's delivered orders (date, number, total) and the collections that count for the
 * balance (TablaCobros: date, amount, account, note, Mercado Pago reversals), as read (nothing is recomputed).
 */
export function ListaSaldosClientes({ variante, clientes, entregas, cobros, onRegistrarPago, redondeos = [], onRedondear }: Props) {
  const [expandido, setExpandido] = useState<string | null>(null);
  const [todo, setTodo] = useState<{ entregas: boolean; cobros: boolean }>({ entregas: false, cobros: false });
  if (clientes.length === 0) return <p className="text-sm text-[#8A7A5C] px-5 py-6">No hay clientes en esta situación.</p>;

  return (
    <div className="px-5 py-4 space-y-2">
      {clientes.map((c) => {
        const abierto = expandido === c.cliente_id;
        const pedidos = entregas.filter((p) => p.cliente_id === c.cliente_id);
        const pagos = cobros.filter((p) => p.cliente_id === c.cliente_id);
        const ajustes = redondeos.filter((r) => r.cliente_id === c.cliente_id);
        const monto = variante === 'credito' ? Math.abs(c.balance) : c.balance;
        return (
          <div key={c.cliente_id} className="bg-white rounded-lg border border-[#E4DCC8] overflow-hidden">
            <button onClick={() => { setExpandido(abierto ? null : c.cliente_id); setTodo({ entregas: false, cobros: false }); }} className="w-full flex items-center justify-between gap-2 p-4 text-left">
              <div className="flex items-center gap-2">
                <ChevronDown className={`w-4 h-4 transition ${abierto ? 'rotate-180' : ''}`} />
                <span className={`font-semibold ${TONO[variante].nombre}`}>{c.cliente_nombre}</span>
              </div>
              <span className={`font-bold ${TONO[variante].monto}`}>
                {variante === 'finalizado' ? 'Al día' : `${variante === 'credito' ? 'A favor ' : ''}${formatoPesos(monto)}`}
              </span>
            </button>
            {abierto && (
              <div className="px-4 pb-4 border-t border-[#E4DCC8] bg-[#FAF6EE] space-y-4">
                <div>
                  <p className="text-xs font-semibold text-[#6B5D45] uppercase mt-3 mb-1">Entregas</p>
                  {pedidos.length === 0 ? <p className="text-xs text-gray-500">Sin entregas registradas</p> : <>
                    <TablaEntregas pedidos={todo.entregas ? pedidos : pedidos.slice(0, ULTIMOS)} />
                    <VerMas total={pedidos.length} abierto={todo.entregas} onClick={() => setTodo((t) => ({ ...t, entregas: !t.entregas }))} />
                  </>}
                </div>
                <div>
                  <p className="text-xs font-semibold text-[#6B5D45] uppercase mb-1">Cobros</p>
                  {pagos.length === 0 ? <p className="text-xs text-gray-500">Sin cobros registrados</p> : (
                    <>
                      <TablaCobros cobros={todo.cobros ? pagos : pagos.slice(0, ULTIMOS)} clienteNombre={c.cliente_nombre} />
                      <VerMas total={pagos.length} abierto={todo.cobros} onClick={() => setTodo((t) => ({ ...t, cobros: !t.cobros }))} />
                    </>
                  )}
                </div>
                {ajustes.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-[#6B5D45] uppercase mb-1">Redondeos</p>
                    <TablaRedondeos redondeos={ajustes} />
                  </div>
                )}
                <div className="flex gap-2">
                  {onRegistrarPago && (
                    <button onClick={() => onRegistrarPago(c)} className="flex-1 bg-amber-600 hover:bg-amber-700 text-white font-medium py-2 rounded-lg text-sm">
                      Registrar cobro
                    </button>
                  )}
                  {onRedondear && roundingFor(c.balance) !== null && (
                    <button onClick={() => onRedondear(c)} className="px-3 py-2 rounded-lg text-sm font-medium border border-amber-600 text-amber-800 bg-white hover:bg-amber-50">
                      Redondear saldo
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

