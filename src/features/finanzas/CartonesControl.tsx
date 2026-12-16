import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { NumeroInput } from '../../components/NumeroInput';
import { supabase } from '../../lib/supabase';
import { listMaster } from '../../target/masters';
import { errorMessage } from '../../target/messages';
import { listCartonMonths, listCartonPurchases, setCartonPurchaseLines, type CartonMonthRow, type CartonPurchaseRow } from '../../target/pnl';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos, formatoPesosCentavos } from '../pedidos/helpers';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesLargo = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
const cant = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
const PNL = ['pnl'];
/** From this date the carton purchases are stock (carton_cost_start() of 0164); an older one was already an expense. */
const INICIO_COSTO = '2026-12-01';

interface CartonType { id: string; nombre: string; activo: boolean }

/**
 * Cartones (0164, owner 2026-12-15/16), by carton type: per month, maples classified vs cartons dispatched and bought (a control: it
 * does not touch the result) and the cost of the cartons used; the carton purchases with their lines (type, quantity, importe, as on
 * the invoice). Every number is carton_month / carton_purchase's.
 */
export function CartonesControl({ desde, hasta }: { desde: string; hasta: string }) {
  const meses = useQuery({ queryKey: [...PNL, 'carton-month', desde, hasta], queryFn: () => listCartonMonths(supabase, desde, hasta) });
  const compras = useQuery({ queryKey: [...PNL, 'carton-purchase'], queryFn: () => listCartonPurchases(supabase) });
  const tipos = useQuery({ queryKey: [...PNL, 'carton-type'], queryFn: () => listMaster<CartonType>(supabase, 'carton_type') });
  const porMes = new Map<string, CartonMonthRow[]>();
  for (const f of meses.data ?? []) porMes.set(f.period, [...(porMes.get(f.period) ?? []), f]);
  const periodos = [...porMes.keys()].sort().reverse();
  const faltan = (compras.data ?? []).filter((c) => c.lineas.length === 0 && c.economic_date >= INICIO_COSTO).length;
  return (
    <section>
      <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-1">Cartones por tipo</p>
      <p className="text-xs text-[#8A7A5C] mb-3">
        Clasificados vs despachados no suma al resultado: despachados = pedidos entregados + ferias (vendido y merma); la diferencia es stock
        o roturas. El costo (al resultado) = cartones despachados × costo por cartón de su tipo.
      </p>
      {meses.error ? <p className="text-sm text-red-700">{errorMessage(meses.error)}</p> : null}
      <div className="space-y-3">
        {periodos.map((p) => <MesCartones key={p} period={p} filas={porMes.get(p) ?? []} />)}
      </div>
      <details className="mt-3" open={faltan > 0}>
        <summary className="cursor-pointer text-sm text-[#A8552E]">
          Compras de cartones{faltan > 0 ? ` — ${faltan} sin renglones (sin eso no hay costo por cartón)` : ''}
        </summary>
        <p className="mt-2 text-xs text-[#8A7A5C]">
          Cargá cada renglón de la factura: tipo de cartón, cantidad (maples o estuches sueltos) e importe sin IVA. Desde diciembre 2026 las
          compras de cartones no van como gasto: va el costo de los cartones despachados.
        </p>
        {compras.error ? <p className="text-sm text-red-700">{errorMessage(compras.error)}</p> : null}
        <div className="mt-2 space-y-2">
          {(compras.data ?? []).map((c) => <CompraCarton key={c.purchase_root_id} c={c} tipos={(tipos.data ?? []).filter((t) => t.activo)} />)}
          {compras.data?.length === 0 && <p className="text-sm text-[#8A7A5C]">No hay compras de cartones.</p>}
        </div>
      </details>
    </section>
  );
}

function MesCartones({ period, filas }: { period: string; filas: CartonMonthRow[] }) {
  const total = filas.reduce((s, f) => s + (f.costo ?? 0), 0);
  const visibles = filas.filter((f) => f.carton_type_id !== null || f.cartones_despachados !== 0);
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
            <tr key={f.carton_type_id ?? 'sin'} className={`border-b border-amber-50 ${f.carton_type_id === null ? 'text-red-700' : ''}`}>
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
      {visibles.some((f) => f.carton_type_id === null) && (
        <p className="px-3 pb-2 text-xs text-red-700">Hay productos despachados sin tipo de cartón: elegilo en Admin → Productos.</p>
      )}
    </div>
  );
}

interface Renglon { carton_type_id: string; cantidad: string; importe: string }

function CompraCarton({ c, tipos }: { c: CartonPurchaseRow; tipos: CartonType[] }) {
  const qc = useQueryClient();
  const [editando, setEditando] = useState(false);
  const inicial = (): Renglon[] => (c.lineas.length > 0
    ? c.lineas.map((l) => ({ carton_type_id: l.carton_type_id, cantidad: String(l.cantidad), importe: String(l.importe) }))
    : [{ carton_type_id: '', cantidad: '', importe: '' }]);
  const [renglones, setRenglones] = useState<Renglon[]>(inicial);
  const guardar = useMutation({
    mutationFn: () => setCartonPurchaseLines(supabase, { purchaseId: c.purchase_id,
      lines: renglones.map((r) => ({ carton_type_id: r.carton_type_id, cantidad: Number(r.cantidad), importe: Number(r.importe) })) }),
    onSuccess: () => { setEditando(false); void qc.invalidateQueries({ queryKey: PNL }); },
  });
  const cambiar = (i: number, k: keyof Renglon, v: string) => setRenglones((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const suma = renglones.reduce((s, r) => s + (Number(r.importe) || 0), 0);
  const tiposUsados = renglones.map((r) => r.carton_type_id);
  const validos = renglones.length > 0 && renglones.every((r) => r.carton_type_id !== '' && Number.isInteger(Number(r.cantidad)) && Number(r.cantidad) > 0
    && Number(r.importe) > 0) && new Set(tiposUsados).size === tiposUsados.length;
  const difiere = Math.abs(suma - c.costo) > 1;
  const anterior = c.economic_date < INICIO_COSTO;
  return (
    <div className={`bg-white border rounded-lg px-3 py-2 text-sm ${c.lineas.length === 0 && !anterior ? 'border-orange-300' : 'border-[#E4DCC8]'}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[#6B5D45]">{formatearFechaLocal(c.economic_date)}</span>
        <span className="font-medium text-[#2C2419]">{c.proveedor ?? c.categoria}</span>
        <span className="tabular-nums">{formatoPesos(c.costo)} sin IVA</span>
        {!editando && (
          <button type="button" onClick={() => { setRenglones(inicial()); guardar.reset(); setEditando(true); }}
            className="ml-auto px-2 py-1 rounded border border-[#A8552E] text-[#A8552E] text-xs font-semibold">
            {c.lineas.length === 0 ? 'Cargar renglones' : 'Editar renglones'}
          </button>
        )}
      </div>
      {anterior && <p className="mt-1 text-xs text-[#8A7A5C]">Anterior a diciembre 2026: ya se contó como gasto; no entra en el costo por cartón.</p>}
      {!editando && c.lineas.length > 0 && (
        <ul className="mt-1 text-xs text-[#6B5D45] space-y-0.5">
          {c.lineas.map((l) => (
            <li key={l.carton_type_id}>
              {l.tipo}: {cant(l.cantidad)} × {formatoPesosCentavos(l.importe / l.cantidad)} = {formatoPesos(l.importe)}
            </li>
          ))}
        </ul>
      )}
      {editando && (
        <div className="mt-2 space-y-2">
          {renglones.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select value={r.carton_type_id} onChange={(e) => cambiar(i, 'carton_type_id', e.target.value)} aria-label="Tipo de cartón"
                className="border border-[#E4DCC8] rounded px-2 py-1 text-sm">
                <option value="">Tipo de cartón…</option>
                {tipos.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}
              </select>
              <NumeroInput inputMode="numeric" min={0} value={r.cantidad} onChange={(e) => cambiar(i, 'cantidad', e.target.value)}
                aria-label="Cantidad" placeholder="cantidad" className="w-24 border border-[#E4DCC8] rounded px-2 py-1 text-right" />
              <NumeroInput min={0} value={r.importe} onChange={(e) => cambiar(i, 'importe', e.target.value)}
                aria-label="Importe sin IVA" placeholder="importe sin IVA" className="w-32 border border-[#E4DCC8] rounded px-2 py-1 text-right" />
              <button type="button" onClick={() => setRenglones((rs) => rs.filter((_, j) => j !== i))} aria-label="Quitar renglón"
                className="text-gray-400 hover:text-red-700"><X size={16} /></button>
            </div>
          ))}
          <button type="button" onClick={() => setRenglones((rs) => [...rs, { carton_type_id: '', cantidad: '', importe: '' }])}
            className="flex items-center gap-1 text-xs text-[#A8552E] font-semibold"><Plus size={14} /> Agregar renglón</button>
          <p className={`text-xs ${difiere ? 'text-orange-700' : 'text-[#6B5D45]'}`}>
            Suma de renglones {formatoPesos(suma)} — neto de la compra {formatoPesos(c.costo)}
            {difiere ? '. No coinciden: revisá los importes (si se guarda así, el neto se reparte en proporción a cada renglón).' : ''}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setEditando(false)} className="px-3 py-1 rounded border border-gray-300 text-xs">Cancelar</button>
            <button type="button" disabled={!validos || guardar.isPending} onClick={() => guardar.mutate()}
              className="px-3 py-1 rounded bg-[#A8552E] text-white text-xs font-semibold disabled:bg-gray-300">
              {guardar.isPending ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
          {guardar.error ? <p className="text-xs text-red-700">{errorMessage(guardar.error)}</p> : null}
        </div>
      )}
    </div>
  );
}
