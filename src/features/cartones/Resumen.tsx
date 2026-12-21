import type { CartonMonthRow } from '../../target/cartones';
import { errorMessage } from '../../target/messages';
import { getTodayDate } from '../../utils/dateUtils';
import { formatoPesos, formatoPesosCentavos } from '../pedidos/helpers';
import { Titulo } from '../production/alimento/ui';
import { useCartonMonths } from './useCartones';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesLargo = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
const cant = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
/** The months shown: from December 2026 (the first month with carton cost) to the current one. */
const DESDE = '2026-12-01';

/**
 * Cartones → Resumen (0164): per month and carton type, the cost of the cartons used (what goes to the income statement) and the control
 * of maples classified vs cartons dispatched and bought (a control: it does not touch the result). Every number is carton_month's.
 */
export function Resumen() {
  const hasta = `${getTodayDate().slice(0, 7)}-01`;
  const meses = useCartonMonths(DESDE, hasta < DESDE ? DESDE : hasta);
  const porMes = new Map<string, CartonMonthRow[]>();
  for (const f of meses.data ?? []) porMes.set(f.period, [...(porMes.get(f.period) ?? []), f]);
  const periodos = [...porMes.keys()].sort().reverse();
  return (
    <div className="space-y-3">
      <Titulo info={<><p>Costo de cartones (al estado de resultados) = cartones despachados de cada tipo × su costo por cartón.</p>
        <p>Costo por cartón = (compras + flete) ÷ cartones comprados de ese tipo, de todas las compras desde diciembre 2026 hasta el fin del mes. Con Factura A, sin IVA. Un tipo sin compras desde diciembre toma el precio de su última compra anterior (cargá sus cantidades en Compras).</p>
        <p>Despachados = pedidos entregados + ferias (vendido y merma). Clasificados vs despachados no suma al resultado: la diferencia es stock o roturas.</p></>}>
        Cartones por mes y tipo
      </Titulo>
      {meses.error ? <p className="text-sm text-red-700">{errorMessage(meses.error)}</p> : null}
      {meses.isLoading && <p className="text-sm text-gray-500">Cargando…</p>}
      {periodos.map((p) => <MesCartones key={p} period={p} filas={porMes.get(p) ?? []} />)}
    </div>
  );
}

function MesCartones({ period, filas }: { period: string; filas: CartonMonthRow[] }) {
  const total = filas.reduce((s, f) => s + (f.costo ?? 0), 0);
  const visibles = filas.filter((f) => f.expense_category_id !== null || f.cartones_despachados !== 0);
  const sinRenglones = filas[0]?.compras_sin_renglones ?? 0;
  return (
    <div className="bg-white rounded-lg border border-amber-200 overflow-x-auto">
      <p className="px-3 pt-2 text-sm font-semibold text-amber-900 capitalize">{mesLargo(period)}</p>
      <table className="w-full text-xs md:text-sm">
        <thead className="border-b border-amber-200 text-[#8A6A2E]">
          <tr>
            <th className="px-3 py-1 text-left font-medium">Tipo</th>
            <th className="px-3 py-1 text-right font-medium">Clasificados</th>
            <th className="px-3 py-1 text-right font-medium">Despachados</th>
            <th className="px-3 py-1 text-right font-medium">Diferencia</th>
            <th className="px-3 py-1 text-right font-medium">Comprados</th>
            <th className="px-3 py-1 text-right font-medium">Costo por cartón</th>
            <th className="px-3 py-1 text-right font-medium">Costo</th>
          </tr>
        </thead>
        <tbody>
          {visibles.map((f) => (
            <tr key={f.expense_category_id ?? 'sin'} className={`border-b border-amber-50 ${f.expense_category_id === null ? 'text-red-700' : ''}`}>
              <td className="px-3 py-1">{f.tipo}</td>
              <td className="px-3 py-1 text-right tabular-nums">{f.diferencia === null ? '—' : cant(f.maples_clasificados)}</td>
              <td className="px-3 py-1 text-right tabular-nums">{cant(f.cartones_despachados)}</td>
              <td className={`px-3 py-1 text-right tabular-nums ${f.diferencia !== null && f.diferencia < 0 ? 'text-red-700' : ''}`}>
                {f.diferencia === null ? '—' : cant(f.diferencia)}
              </td>
              <td className="px-3 py-1 text-right tabular-nums">{cant(f.cartones_comprados)}</td>
              <td className="px-3 py-1 text-right tabular-nums">{f.costo_por_carton === null ? '—' : formatoPesosCentavos(f.costo_por_carton)}</td>
              <td className="px-3 py-1 text-right tabular-nums">{f.costo === null ? '—' : formatoPesos(-f.costo)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="px-3 py-1" colSpan={6}>Costo de cartones (al resultado)</td>
            <td className="px-3 py-1 text-right tabular-nums">{formatoPesos(-total)}</td>
          </tr>
        </tbody>
      </table>
      {visibles.some((f) => f.expense_category_id === null) && (
        <p className="px-3 pb-2 text-xs text-red-700">Hay productos despachados sin tipo de cartón: elegilo en Admin → Productos.</p>
      )}
      {sinRenglones > 0 && (
        <p className="px-3 pb-2 text-xs text-orange-700">{sinRenglones === 1 ? 'Hay 1 compra' : `Hay ${sinRenglones} compras`} de cartones sin cantidades: cargalas en la pestaña Compras.</p>
      )}
    </div>
  );
}
