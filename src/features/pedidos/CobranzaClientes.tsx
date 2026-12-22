import { errorMessage } from '../../target/messages';
import { cobranzaPorCliente, diasPromedioTotal } from './cobranza';
import { formatoPesos } from './helpers';
import { useClientBalances, useClientCollections, useClientRoundings, useOrders } from './useCommercial';

const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600 uppercase tracking-wide whitespace-nowrap';
const thNum = `${th} text-right`;
const td = 'px-3 py-2 text-sm text-[#2C2419] whitespace-nowrap';
const tdNum = `${td} text-right tabular-nums`;
const diasTexto = (d: number | null) => (d === null ? '—' : `${d.toLocaleString('es-AR', { maximumFractionDigits: 1 })} días`);
/** the oldest debt: amber from 15 days, red from 30 */
const colorVieja = (d: number | null) => (d === null ? 'text-gray-400' : d >= 30 ? 'text-red-600 font-semibold' : d >= 15 ? 'text-amber-700' : 'text-[#2C2419]');

/**
 * Dashboard → Ventas → Cobranza (owner 2026-12-22): per client, the average days from delivery to payment of what was delivered in the
 * period (cobranza.ts: FIFO, weighted by amount), what they owe today and how old their oldest unpaid order is. Same data as Cuentas
 * corrientes (balances, delivered orders, collections, roundings).
 */
export function CobranzaClientes({ desde, hasta, hoy, periodo }: { desde: string; hasta: string; hoy: string; periodo: string }) {
  const saldos = useClientBalances();
  const cobros = useClientCollections();
  const entregas = useOrders(['DELIVERED']);
  const redondeos = useClientRoundings();
  const error = saldos.error ?? cobros.error ?? entregas.error ?? redondeos.error;
  const cargando = saldos.isLoading || cobros.isLoading || entregas.isLoading || redondeos.isLoading;
  const filas = cargando || error ? [] : cobranzaPorCliente({
    saldos: saldos.data ?? [], entregas: entregas.data ?? [], cobros: cobros.data ?? [], redondeos: redondeos.data ?? [], desde, hasta, hoy,
  });
  const promedio = diasPromedioTotal(filas);
  const deuda = filas.reduce((t, f) => t + Math.max(0, f.debeHoy), 0);
  return (
    <div className="bg-white rounded-lg border border-amber-200">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 pt-3">
        <p className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Cobranza por cliente</p>
        {!cargando && !error && (
          <p className="text-sm text-[#2C2419]">Promedio general <b>{diasTexto(promedio)}</b> · a cobrar hoy <b>{formatoPesos(deuda)}</b></p>
        )}
      </div>
      {error ? <p className="text-sm text-red-700 px-3 py-4">{errorMessage(error)}</p>
        : cargando ? <p className="text-sm text-gray-500 px-3 py-4">Cargando…</p>
        : filas.length === 0 ? <p className="text-sm text-gray-500 px-3 py-4">Sin cobros ni deudas de clientes en el período.</p> : (
          <div className="overflow-x-auto">
            <table className="min-w-full">
              <thead><tr className="border-b border-amber-100">
                <th className={th}>Cliente</th><th className={thNum}>Días promedio de cobro</th><th className={thNum}>Cobrado (entregado en el período)</th>
                <th className={thNum}>Debe hoy</th><th className={thNum}>Deuda más vieja</th>
              </tr></thead>
              <tbody>
                {filas.map((f) => (
                  <tr key={f.cliente_id} className="border-b border-amber-50 last:border-0">
                    <td className={td}>{f.cliente}</td>
                    <td className={`${tdNum} font-semibold`}>{diasTexto(f.diasPromedio)}</td>
                    <td className={tdNum}>{f.cobrado === 0 ? '—' : formatoPesos(f.cobrado)}</td>
                    <td className={tdNum}>{f.debeHoy > 0 ? formatoPesos(f.debeHoy) : f.debeHoy < 0 ? `a favor ${formatoPesos(-f.debeHoy)}` : 'al día'}</td>
                    <td className={`${tdNum} ${colorVieja(f.deudaMasVieja)}`}>{f.deudaMasVieja === null ? '—' : `${f.deudaMasVieja} días`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-gray-400 px-3 pb-3">
              Días promedio de cobro: de lo entregado {periodo} que ya está pagado, cuántos días pasaron desde la entrega hasta el pago. Cada pago
              cancela primero los pedidos más viejos; pesa más un pedido grande que uno chico; lo pagado en el momento cuenta 0 días; los redondeos
              cuentan como pago. Lo que todavía no se pagó no entra en el promedio: para eso está «Deuda más vieja» (días desde la entrega del pedido
              impago más antiguo, hasta hoy; ámbar desde 15 días, rojo desde 30). Sin Consumidor Final.
            </p>
          </div>
        )}
    </div>
  );
}
