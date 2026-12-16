import { Fragment, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import {
  PNL_FIRST_RELIABLE, getIncomeTaxRate, listPnlBreakdownRange, setIncomeTaxRate, type PnlBreakdownRow, type PnlColumn, type PnlSummaryRow,
} from '../../target/pnl';
import { formatoPesos } from '../pedidos/helpers';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesCorto = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]}-${period.slice(2, 4)}`.toUpperCase();
const PNL = ['pnl'];

/** The feed consumed and the cartons used: the only direct costs of the owner's statement (0164); every other expense is operativo. */
const GRUPOS_DIRECTOS = ['Alimento consumido', 'Cartones'];
const BUCKETS_OPERATIVOS = ['COSTOS_DIRECTOS', 'COSTOS_INDIRECTOS', 'DIFERENCIA_CAJA', 'GASTOS_SIN_CLASIFICAR'];
const esDirecto = (r: PnlBreakdownRow) => r.bucket === 'COSTOS_DIRECTOS' && GRUPOS_DIRECTOS.includes(r.grupo);

/** A row of the statement: its value per month comes from pnl_summary (a column) or from the breakdown rows it covers. */
interface Fila {
  key: string; label: string; valor: (period: string) => number; nota?: string;
  hijos?: Fila[]; buckets?: readonly string[];
}

/**
 * Estado de resultados (0164, owner 2026-12-15). Every total is pnl_summary's; every group / concept is pnl_breakdown's (the view
 * already sums each detail). Groups open in place (▸); an amount opens its apertura (each movement).
 */
export function EstadoResultados({ filas, anticipoDe, onAbrir }: {
  filas: PnlSummaryRow[]; anticipoDe: (period: string) => number;
  onAbrir: (titulo: string, buckets: readonly string[], period: string) => void;
}) {
  const desde = filas[0]?.period ?? PNL_FIRST_RELIABLE;
  const hasta = filas[filas.length - 1]?.period ?? PNL_FIRST_RELIABLE;
  const bd = useQuery({ queryKey: [...PNL, 'breakdown-range', desde, hasta], queryFn: () => listPnlBreakdownRange(supabase, desde, hasta) });
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const alternar = (k: string) => setAbiertos((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));

  const rows = bd.data ?? [];
  const col = (c: PnlColumn) => (period: string) => filas.find((f) => f.period === period)?.[c] ?? 0;
  const suma = (pred: (r: PnlBreakdownRow) => boolean) => (period: string) => rows.filter((r) => r.period === period && pred(r)).reduce((s, r) => s + r.total, 0);

  /** groups (grupo) of the rows matching pred, each opening its details; sorted by size over the range */
  const grupos = (prefijo: string, pred: (r: PnlBreakdownRow) => boolean, buckets: readonly string[]): Fila[] => {
    const sel = rows.filter(pred);
    const peso = (f: (r: PnlBreakdownRow) => boolean) => sel.filter(f).reduce((s, r) => s + Math.abs(r.total), 0);
    const nombres = [...new Set(sel.map((r) => r.grupo))].sort((a, b) => peso((r) => r.grupo === b) - peso((r) => r.grupo === a));
    return nombres.map((g) => {
      const detalles = [...new Set(sel.filter((r) => r.grupo === g).map((r) => r.detalle))]
        .sort((a, b) => peso((r) => r.grupo === g && r.detalle === b) - peso((r) => r.grupo === g && r.detalle === a));
      return {
        key: `${prefijo}/${g}`, label: g, buckets, valor: suma((r) => pred(r) && r.grupo === g),
        hijos: detalles.length > 1 || detalles[0] !== g
          ? detalles.map((d) => ({ key: `${prefijo}/${g}/${d}`, label: d, buckets, valor: suma((r) => pred(r) && r.grupo === g && r.detalle === d) }))
          : undefined,
      };
    });
  };
  const detallesPlanos = (prefijo: string, pred: (r: PnlBreakdownRow) => boolean, buckets: readonly string[]): Fila[] =>
    [...new Set(rows.filter(pred).map((r) => r.detalle))].map((d) => ({ key: `${prefijo}/${d}`, label: d, buckets, valor: suma((r) => pred(r) && r.detalle === d) }));

  const hay = (c: PnlColumn) => filas.some((f) => f[c] !== 0);

  const ventas: Fila = {
    key: 'ventas', label: 'Ventas', valor: col('ventas_netas_devengadas'), buckets: ['VENTAS_NETAS'],
    nota: 'Pedidos entregados en el mes (por fecha de entrega), sin el IVA de lo cobrado por Mercado Pago y banco.',
    hijos: [
      { key: 'ventas/f', label: 'Facturadas (sin IVA)', valor: col('ventas_facturadas'), buckets: ['VENTAS_NETAS'],
        nota: 'Lo que entró por Mercado Pago y banco en el mes, sin IVA (se calcula aunque todavía no esté facturado). A fin de mes coincide con lo facturado en Fiscal.' },
      { key: 'ventas/n', label: 'No facturadas', valor: col('ventas_no_facturadas'), buckets: ['VENTAS_NETAS'],
        nota: 'El resto de lo vendido (efectivo), tal cual.' },
    ],
  };
  const directos: Fila = {
    key: 'directos', label: 'Costos directos', valor: col('costos_alimento_cartones'), buckets: ['COSTOS_DIRECTOS'],
    nota: 'Alimento consumido (receta × costo por kg) y cartones usados (despachados de cada tipo × su costo por cartón con flete; detalle en el módulo Cartones).',
    hijos: grupos('directos', esDirecto, ['COSTOS_DIRECTOS']),
  };
  const operativos: Fila = {
    key: 'operativos', label: 'Gastos operativos', valor: col('gastos_operativos'), buckets: BUCKETS_OPERATIVOS,
    nota: 'Todos los gastos del mes (por fecha de gasto), salvo alimento de receta y cartones.',
    hijos: grupos('operativos', (r) => BUCKETS_OPERATIVOS.includes(r.bucket) && !esDirecto(r), BUCKETS_OPERATIVOS),
  };
  const rendimientos: Fila = { key: 'rend', label: 'Rendimientos financieros', valor: col('otros_ingresos_financieros'), buckets: ['OTROS_INGRESOS_FINANCIEROS'] };
  const reinversion: Fila = {
    key: 'reinv', label: 'Reinversión operativa', valor: col('reinversion'), buckets: ['REINVERSION'],
    hijos: grupos('reinv', (r) => r.bucket === 'REINVERSION', ['REINVERSION']),
  };
  const inversiones: Fila = {
    key: 'inv', label: 'Inversiones', valor: col('inversiones'), buckets: ['INVERSIONES'],
    hijos: grupos('inv', (r) => r.bucket === 'INVERSIONES', ['INVERSIONES']),
  };
  const retiros: Fila = {
    key: 'ret', label: 'Retiros de socios', valor: col('retiros'), buckets: ['RETIROS'],
    hijos: detallesPlanos('ret', (r) => r.bucket === 'RETIROS', ['RETIROS']),
  };
  const reservas: Fila = { key: 'res', label: 'Reservas internas', valor: col('reservas_internas'), buckets: ['RESERVAS_INTERNAS'] };

  const noComparable = (period: string) => period < PNL_FIRST_RELIABLE;
  const celda = (v: number, period: string, extra = '') =>
    `px-3 py-2 text-right whitespace-nowrap tabular-nums ${noComparable(period) ? 'text-gray-400' : v < 0 && extra.includes('total') ? 'text-red-700' : ''} ${extra}`;

  const filaNodo = (f: Fila, nivel = 0): ReactNode => {
    const abierto = abiertos.has(f.key);
    return (
      <Fragment key={f.key}>
        <tr className={`border-b border-amber-100 ${nivel === 0 ? 'font-semibold text-[#2C2419]' : 'text-[#4A3F2E]'}`}>
          <td className="px-3 py-2 text-left whitespace-nowrap" style={{ paddingLeft: 12 + nivel * 18 }} title={f.nota}>
            {f.hijos && f.hijos.length > 0 ? (
              <button type="button" onClick={() => alternar(f.key)} className="text-left" aria-expanded={abierto}>
                <span className="inline-block w-4 text-[#A8552E]">{abierto ? '▾' : '▸'}</span>{f.label}
              </button>
            ) : <span className={nivel > 0 ? 'ml-4' : ''}>{f.label}</span>}
            {f.nota && <span className="ml-1 text-[10px] text-[#A8552E] cursor-help">ⓘ</span>}
          </td>
          {filas.map((m) => {
            const v = f.valor(m.period);
            return (
              <td key={m.period} className={celda(v, m.period)}>
                {f.buckets && v !== 0 ? (
                  <button type="button" onClick={() => onAbrir(f.label, f.buckets!, m.period)} className="underline decoration-dotted underline-offset-2" title="Ver cada movimiento">{formatoPesos(v)}</button>
                ) : formatoPesos(v)}
              </td>
            );
          })}
        </tr>
        {abierto && f.hijos?.map((h) => filaNodo(h, nivel + 1))}
      </Fragment>
    );
  };

  const filaTotal = (label: string, c: PnlColumn, fuerte = false) => (
    <tr key={c} className={`${fuerte ? 'bg-amber-100' : 'bg-amber-50'} border-y border-amber-200 font-bold text-[#2C2419]`}>
      <td className="px-3 py-2 text-left whitespace-nowrap">{label}</td>
      {filas.map((m) => <td key={m.period} className={celda(m[c], m.period, 'total')}>{formatoPesos(m[c])}</td>)}
    </tr>
  );

  return (
    <>
      <div className="bg-white rounded-lg border border-amber-200 overflow-x-auto">
        <table className="w-full text-xs md:text-sm">
          <thead className="bg-amber-50 border-b border-amber-200 text-amber-900">
            <tr>
              <th className="px-3 py-2 text-left">Concepto</th>
              {filas.map((f) => (
                <th key={f.period} className={`px-3 py-2 text-right ${noComparable(f.period) ? 'text-gray-400' : ''}`}>{mesCorto(f.period)}{noComparable(f.period) ? '*' : ''}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filaNodo(ventas)}
            {filaNodo(directos)}
            {filaTotal('Margen bruto', 'margen_bruto_alimento_cartones')}
            {filaNodo(operativos)}
            {filaTotal('Resultado operativo', 'resultado_operativo')}
            {hay('otros_ingresos_financieros') && filaNodo(rendimientos)}
            {filaNodo(reinversion)}
            {filaTotal('Resultado antes de impuestos', 'resultado_antes_impuestos')}
            <FilaGanancias filas={filas} />
            <tr className="text-[#6B5D45] italic border-b border-amber-100" title="No resta del resultado: como PyME, el impuesto a los débitos y créditos se computa al 100 % como pago a cuenta de Ganancias.">
              <td className="px-3 py-2 text-left whitespace-nowrap">Anticipo de Ganancias (imp. débitos y créditos)</td>
              {filas.map((f) => <td key={f.period} className="px-3 py-2 text-right whitespace-nowrap">{formatoPesos(anticipoDe(f.period))}</td>)}
            </tr>
            {filaTotal('Resultado después de impuestos', 'resultado_despues_impuestos')}
            {filaNodo(inversiones)}
            {filaTotal('Flujo libre (antes de retiros)', 'flujo_libre')}
            <tr className="bg-stone-50">
              <td colSpan={filas.length + 1} className="px-3 pt-3 pb-1 text-left text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Distribución a socios</td>
            </tr>
            {filaNodo(retiros)}
            {hay('reservas_internas') && filaNodo(reservas)}
            {filaTotal('Resultado retenido', 'resultado_retenido', true)}
          </tbody>
        </table>
      </div>
      {bd.error ? <p className="mt-2 text-sm text-red-700">{errorMessage(bd.error)}</p> : null}
      <p className="mt-2 text-xs text-[#8A7A5C]">Tocá ▸ para abrir un grupo y un importe para ver cada movimiento. Pasá el mouse por ⓘ para ver de dónde sale.</p>
      {filas.some((f) => noComparable(f.period)) && (
        <p className="mt-1 text-xs text-[#8A7A5C]">* Antes de diciembre 2026 los meses mezclan reglas: no son comparables.</p>
      )}
    </>
  );
}

const pct = (rate: number) => `${(rate * 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`;

/** The Ganancias reserve: the editable rate over the result before taxes, when positive (pnl_summary computes it). */
function FilaGanancias({ filas }: { filas: PnlSummaryRow[] }) {
  const qc = useQueryClient();
  const tasa = useQuery({ queryKey: [...PNL, 'income-tax-rate'], queryFn: () => getIncomeTaxRate(supabase) });
  const [editar, setEditar] = useState<string | null>(null);
  const guardar = useMutation({
    mutationFn: (rate: number) => setIncomeTaxRate(supabase, rate),
    onSuccess: () => { setEditar(null); return qc.invalidateQueries({ queryKey: PNL }); },
  });
  const nueva = editar === null ? NaN : Number(editar.replace(',', '.')) / 100;
  return (
    <tr className="border-b border-amber-100 font-semibold text-[#2C2419]">
      <td className="px-3 py-2 text-left whitespace-nowrap" title="No es un pago: se aparta para cuando haya que pagar Ganancias.">
        Reserva impuesto a las ganancias
        {editar === null ? (
          <>
            {tasa.data !== undefined && ` (${pct(tasa.data)})`}
            <button type="button" onClick={() => setEditar(String((tasa.data ?? 0) * 100))} className="ml-2 text-xs font-normal text-[#A8552E] hover:underline">cambiar</button>
          </>
        ) : (
          <span className="ml-2 inline-flex items-center gap-1 font-normal">
            <input value={editar} onChange={(e) => setEditar(e.target.value)} inputMode="decimal" className="w-14 border border-[#E4DCC8] rounded px-1 py-0.5 text-right" aria-label="Tasa de Ganancias (%)" />%
            <button type="button" disabled={!(nueva >= 0 && nueva <= 0.6) || guardar.isPending} onClick={() => guardar.mutate(nueva)}
              className="text-xs text-[#A8552E] hover:underline disabled:text-gray-400">guardar</button>
            <button type="button" onClick={() => setEditar(null)} className="text-xs text-gray-500 hover:underline">cancelar</button>
          </span>
        )}
        {guardar.error ? <span className="block text-xs font-normal text-red-700">{errorMessage(guardar.error)}</span> : null}
      </td>
      {filas.map((f) => <td key={f.period} className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{formatoPesos(f.reserva_ganancias)}</td>)}
    </tr>
  );
}
