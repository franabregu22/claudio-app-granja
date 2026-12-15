import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NumeroInput } from '../../components/NumeroInput';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import { listCartonMonths, listCartonPurchases, setCartonPurchaseQuantity, type CartonPurchaseRow } from '../../target/pnl';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos, formatoPesosCentavos } from '../pedidos/helpers';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesCorto = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]}-${period.slice(2, 4)}`.toUpperCase();
const maples = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
const PNL = ['pnl'];

/**
 * Cartones (0164, owner 2026-12-15): the control of maples classified vs dispatched (it does not touch the result) and the carton
 * purchases with their maples — the cost per maple is pesos ÷ maples of those purchases. Every number is carton_month / carton_purchase's.
 */
export function CartonesControl({ desde, hasta }: { desde: string; hasta: string }) {
  const meses = useQuery({ queryKey: [...PNL, 'carton-month', desde, hasta], queryFn: () => listCartonMonths(supabase, desde, hasta) });
  const compras = useQuery({ queryKey: [...PNL, 'carton-purchase'], queryFn: () => listCartonPurchases(supabase) });
  const filas = meses.data ?? [];
  const faltan = (compras.data ?? []).filter((c) => c.maples === null).length;
  return (
    <section>
      <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-1">Cartones: clasificado vs despachado</p>
      <p className="text-xs text-[#8A7A5C] mb-3">No suma al resultado. Despachados = pedidos entregados + ferias (vendido y merma). La diferencia es stock o roturas; si se repite mes a mes, algo no se está cargando.</p>
      {meses.error ? <p className="text-sm text-red-700">{errorMessage(meses.error)}</p> : null}
      {filas.length > 0 && (
        <div className="bg-white rounded-lg border border-amber-200 overflow-x-auto">
          <table className="w-full text-xs md:text-sm">
            <thead className="bg-amber-50 border-b border-amber-200 text-amber-900">
              <tr><th className="px-3 py-2 text-left">Maples</th>{filas.map((f) => <th key={f.period} className="px-3 py-2 text-right">{mesCorto(f.period)}</th>)}</tr>
            </thead>
            <tbody>
              <tr className="border-b border-amber-100"><td className="px-3 py-2">Clasificados</td>{filas.map((f) => <td key={f.period} className="px-3 py-2 text-right tabular-nums">{maples(f.maples_clasificados)}</td>)}</tr>
              <tr className="border-b border-amber-100"><td className="px-3 py-2">Despachados</td>{filas.map((f) => <td key={f.period} className="px-3 py-2 text-right tabular-nums">{maples(f.maples_despachados)}</td>)}</tr>
              <tr className="border-b border-amber-100 font-semibold"><td className="px-3 py-2">Diferencia</td>{filas.map((f) => <td key={f.period} className={`px-3 py-2 text-right tabular-nums ${f.diferencia < 0 ? 'text-red-700' : ''}`}>{maples(f.diferencia)}</td>)}</tr>
              <tr className="border-b border-amber-100 text-[#6B5D45]"><td className="px-3 py-2">Costo por maple</td>{filas.map((f) => <td key={f.period} className="px-3 py-2 text-right tabular-nums">{f.costo_por_maple === null ? '—' : formatoPesosCentavos(f.costo_por_maple)}</td>)}</tr>
              <tr className="text-[#6B5D45]"><td className="px-3 py-2">Costo de cartones (al resultado)</td>{filas.map((f) => <td key={f.period} className="px-3 py-2 text-right tabular-nums">{f.costo === null ? '—' : formatoPesos(-f.costo)}</td>)}</tr>
            </tbody>
          </table>
        </div>
      )}
      <details className="mt-3" open={faltan > 0}>
        <summary className="cursor-pointer text-sm text-[#A8552E]">
          Compras de cartones{faltan > 0 ? ` — ${faltan} sin cantidad de maples (sin eso no hay costo por maple)` : ''}
        </summary>
        <p className="mt-2 text-xs text-[#8A7A5C]">Cargá cuántos maples trajo cada compra (por ejemplo 10 mangas × 125 = 1.250). Desde diciembre 2026 las compras de cartones no van como gasto: va el costo de los maples despachados.</p>
        {compras.error ? <p className="text-sm text-red-700">{errorMessage(compras.error)}</p> : null}
        <div className="mt-2 space-y-2">
          {(compras.data ?? []).map((c) => <CompraCarton key={c.purchase_root_id} c={c} />)}
          {compras.data?.length === 0 && <p className="text-sm text-[#8A7A5C]">No hay compras de cartones.</p>}
        </div>
      </details>
    </section>
  );
}

function CompraCarton({ c }: { c: CartonPurchaseRow }) {
  const qc = useQueryClient();
  const [valor, setValor] = useState(c.maples === null ? '' : String(c.maples));
  const guardar = useMutation({
    mutationFn: (n: number) => setCartonPurchaseQuantity(supabase, { purchaseId: c.purchase_id, maples: n }),
    onSuccess: () => qc.invalidateQueries({ queryKey: PNL }),
  });
  const n = Number(valor);
  const valido = Number.isInteger(n) && n > 0 && n !== c.maples;
  return (
    <div className={`bg-white border rounded-lg px-3 py-2 text-sm ${c.maples === null ? 'border-orange-300' : 'border-[#E4DCC8]'}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[#6B5D45]">{formatearFechaLocal(c.economic_date)}</span>
        <span className="font-medium text-[#2C2419]">{c.proveedor ?? c.categoria}</span>
        <span className="tabular-nums">{formatoPesos(c.costo)}</span>
        <span className="ml-auto flex items-center gap-2">
          <NumeroInput inputMode="numeric" min={0} value={valor} onChange={(e) => setValor(e.target.value)} aria-label="Maples de la compra"
            placeholder="maples" className="w-24 border border-[#E4DCC8] rounded px-2 py-1 text-right" />
          <button type="button" disabled={!valido || guardar.isPending} onClick={() => guardar.mutate(n)}
            className="px-2 py-1 rounded bg-[#A8552E] text-white text-xs font-semibold disabled:bg-gray-300">Guardar</button>
          {c.costo_por_maple !== null && <span className="text-xs text-[#6B5D45]">{formatoPesosCentavos(c.costo_por_maple)} / maple</span>}
        </span>
      </div>
      {guardar.error ? <p className="mt-1 text-xs text-red-700">{errorMessage(guardar.error)}</p> : null}
    </div>
  );
}
