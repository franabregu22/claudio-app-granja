import { Fragment, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import {
  PNL_FIRST_RELIABLE, getIncomeTaxRate, listPnlBreakdownRange, nombreConcepto, setIncomeTaxRate, type PnlBreakdownRow, type PnlColumn, type PnlFiltro, type PnlRenglon, type PnlSummaryRow,
} from '../../target/pnl';
import { listConsumptionCosts } from '../../target/alimento';
import { getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesCorto = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]}-${period.slice(2, 4)}`.toUpperCase();
const mesLargo = (period: string) => `${MESES_LARGOS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
const PNL = ['pnl'];

/** Every bucket a line of the statement can hold: a line opens by its renglón (0177), the buckets only narrow the query. */
const TODOS = ['VENTAS_NETAS', 'COSTOS_DIRECTOS', 'COSTOS_INDIRECTOS', 'DIFERENCIA_CAJA', 'GASTOS_SIN_CLASIFICAR', 'OTROS_INGRESOS_FINANCIEROS',
  'REINVERSION', 'INVERSIONES', 'RETIROS', 'RESERVAS_INTERNAS'] as const;

type Tipo = 'normal' | 'total' | 'fuerte' | 'final' | 'gris' | 'alerta' | 'extra' | 'nota';
/** A row of the statement: its value per month comes from pnl_summary (a column); its children from pnl_breakdown (by renglón). */
interface Fila {
  key: string; label: ReactNode; valor: (period: string) => number; nota?: string; tipo?: Tipo;
  hijos?: Fila[]; renglones?: readonly PnlRenglon[];
  /** [0179] what its amount opens inside the line: only this group / concept */
  filtro?: PnlFiltro;
  /** false: no % of sales (it is not a result line: the Ganancias advance, what was done with the money) */
  pct?: boolean;
}

/**
 * Estado de resultados (0177, owner 2026-12-27; on the 0164 statement; names, provisional feed and per-group apertura of 0179): «¿el negocio ganó o perdió plata este mes?» on top, then the
 * lines of a professional statement — ventas con IVA − IVA = ventas netas − costo de producción = margen bruto − costos variables =
 * margen de contribución − gastos fijos − amortizaciones = resultado operativo (mes normal) − extraordinarios + rendimientos − cuotas de
 * créditos = antes de Ganancias − reserva = RESULTADO DEL MES; apart, what was done with the money. Every total is pnl_summary's;
 * every group / concept is pnl_breakdown's (by renglón). Groups open in place (▸); an amount opens its apertura (each movement).
 */
export function EstadoResultados({ filas, anticipoDe, onAbrir }: {
  filas: PnlSummaryRow[]; anticipoDe: (period: string) => number;
  onAbrir: (titulo: string, buckets: readonly string[], period: string, renglones?: readonly PnlRenglon[], filtro?: PnlFiltro) => void;
}) {
  const desde = filas[0]?.period ?? PNL_FIRST_RELIABLE;
  const hasta = filas[filas.length - 1]?.period ?? PNL_FIRST_RELIABLE;
  const bd = useQuery({ queryKey: [...PNL, 'breakdown-range', desde, hasta], queryFn: () => listPnlBreakdownRange(supabase, desde, hasta) });
  // [0179] the months whose feed is provisional (stock of the month not closed: closing stock supposed 0) and the recipes without a cost
  const alimento = useQuery({ queryKey: [...PNL, 'alimento-consumido'], queryFn: () => listConsumptionCosts(supabase) });
  const provisorio = (period: string) => (alimento.data ?? []).some((c) => c.period === period && c.provisional);
  const sinCosto = (alimento.data ?? []).filter((c) => c.consumption_cost === null && filas.some((f) => f.period === c.period));
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const [conPct, setConPct] = useState(true);
  const alternar = (k: string) => setAbiertos((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));

  const rows = bd.data ?? [];
  const col = (c: PnlColumn) => (period: string) => filas.find((f) => f.period === period)?.[c] ?? 0;
  const suma = (pred: (r: PnlBreakdownRow) => boolean) => (period: string) => rows.filter((r) => r.period === period && pred(r)).reduce((s, r) => s + r.total, 0);
  const deRenglon = (rs: readonly PnlRenglon[]) => (r: PnlBreakdownRow) => rs.includes(r.renglon);
  const peso = (sel: PnlBreakdownRow[], f: (r: PnlBreakdownRow) => boolean) => sel.filter(f).reduce((s, r) => s + Math.abs(r.total), 0);

  /** the groups (grupo) of the line's rows, each opening its concepts; by size over the range */
  const grupos = (prefijo: string, rs: readonly PnlRenglon[]): Fila[] => {
    const pred = deRenglon(rs);
    const sel = rows.filter(pred);
    const nombres = [...new Set(sel.map((r) => r.grupo))].sort((a, b) => peso(sel, (r) => r.grupo === b) - peso(sel, (r) => r.grupo === a));
    return nombres.map((g) => {
      const detalles = [...new Set(sel.filter((r) => r.grupo === g).map((r) => r.detalle))]
        .sort((a, b) => peso(sel, (r) => r.grupo === g && r.detalle === b) - peso(sel, (r) => r.grupo === g && r.detalle === a));
      return {
        key: `${prefijo}/${g}`, label: g, renglones: rs, filtro: { grupo: g }, valor: suma((r) => pred(r) && r.grupo === g),
        hijos: detalles.length > 1 || detalles[0] !== g
          ? detalles.map((d) => ({ key: `${prefijo}/${g}/${d}`, label: nombreConcepto(d), renglones: rs, filtro: { grupo: g, detalle: d }, valor: suma((r) => pred(r) && r.grupo === g && r.detalle === d) }))
          : undefined,
      };
    });
  };
  /** the concepts (subcategories) of the line, flat; by size over the range */
  const conceptos = (prefijo: string, rs: readonly PnlRenglon[]): Fila[] => {
    const pred = deRenglon(rs);
    const sel = rows.filter(pred);
    return [...new Set(sel.map((r) => r.detalle))].sort((a, b) => peso(sel, (r) => r.detalle === b) - peso(sel, (r) => r.detalle === a))
      .map((d) => ({ key: `${prefijo}/${d}`, label: nombreConcepto(d), renglones: rs, filtro: { detalle: d }, valor: suma((r) => pred(r) && r.detalle === d) }));
  };
  const linea = (key: string, label: string, c: PnlColumn, rs: readonly PnlRenglon[], hijos: 'grupos' | 'conceptos', extra: Partial<Fila> = {}): Fila =>
    ({ key, label, valor: col(c), renglones: rs, hijos: hijos === 'grupos' ? grupos(key, rs) : conceptos(key, rs), ...extra });
  const total = (key: string, label: ReactNode, c: PnlColumn, tipo: Tipo = 'total', extra: Partial<Fila> = {}): Fila => ({ key, label, valor: col(c), tipo, ...extra });
  const hay = (c: PnlColumn) => filas.some((f) => f[c] !== 0);

  const cuerpo: Fila[] = [
    linea('ventas', 'Ventas del mes (con IVA)', 'ventas_con_iva', ['VENTAS'], 'grupos',
      { nota: 'Pedidos entregados en el mes (por fecha de entrega), huevos al personal y el IVA de las Facturas A: lo que paga el cliente, esté cobrado o no.' }),
    linea('iva', 'IVA 21 % de lo cobrado por Mercado Pago y banco', 'iva_ventas', ['IVA_VENTAS'], 'grupos',
      { pct: false, nota: 'El 21 % que ya viene incluido en lo cobrado por Mercado Pago y banco en el mes (de cada $ 121, $ 21). No es venta: es plata de ARCA. Lo cobrado en efectivo queda entero.' }),
    total('netas', 'Ventas netas', 'ventas_netas_devengadas', 'total', {
      hijos: [
        { key: 'netas/f', label: 'Facturadas (sin IVA)', valor: col('ventas_facturadas'), nota: 'Lo que entró por Mercado Pago y banco en el mes, sin IVA (se calcula aunque todavía no esté facturado). A fin de mes coincide con lo facturado en Fiscal.' },
        { key: 'netas/n', label: 'Resto: efectivo y todavía sin cobrar', valor: col('ventas_no_facturadas'), nota: 'Lo vendido en el mes que no entró por Mercado Pago ni banco, tal cual.' },
      ],
    }),
    linea('cmv', 'Costo de producción', 'costo_vendido', ['COSTO_VENDIDO'], 'grupos',
      { nota: 'Lo que se consumió en el mes para producir: alimento (kg consumidos × costo por kg de la receta; hasta cargar el stock final del mes se supone 0), cartones usados (despachados × costo por cartón con flete) y los insumos de producción (medicamentos).' }),
    total('mb', 'Margen bruto', 'margen_bruto_cmv'),
    linea('var', 'Costos variables', 'costos_variables', ['VARIABLES'], 'grupos',
      { nota: 'Lo que sube y baja con lo que se vende: comisiones de cobro (Mercado Pago, banco), gastos de Feria y su diferencia de caja, combustible y fletes.' }),
    total('mc', 'Margen de contribución', 'margen_contribucion'),
    linea('per', 'Personal', 'personal', ['PERSONAL'], 'conceptos'),
    linea('ser', 'Servicios', 'servicios', ['SERVICIOS'], 'conceptos'),
    linea('man', 'Mantenimiento', 'mantenimiento', ['MANTENIMIENTO'], 'conceptos',
      { nota: 'Arreglos y repuestos de todos los meses (naturaleza Operativa). Lo marcado como Reinversión va abajo, en Gastos extraordinarios.' }),
    linea('imp', 'Impuestos', 'impuestos_tasas', ['IMPUESTOS'], 'conceptos'),
    linea('otr', 'Otros gastos', 'otros_gastos', ['OTROS'], 'conceptos'),
    ...(hay('sin_ubicar') ? [linea('sin', 'Sin ubicar', 'sin_ubicar', ['SIN_UBICAR'], 'conceptos',
      { tipo: 'alerta' as const, nota: 'Gastos sin clasificar o de una subcategoría sin renglón: elegí su renglón en Admin → Categorías (o clasificalos en Caja).' })] : []),
    linea('amort', 'Amortizaciones', 'amortizaciones', ['AMORTIZACIONES'], 'conceptos',
      { nota: 'La cuota del mes de cada lote nuevo: su costo (pollitas + recría) repartido en partes iguales en los meses que eligiste, desde que empieza a poner (Admin → Lotes).' }),
    total('ro', 'Resultado operativo (mes normal)', 'resultado_operativo_recurrente', 'fuerte',
      { nota: 'Lo que deja el negocio en un mes normal, sin gastos extraordinarios, rendimientos ni créditos.' }),
    linea('ext', 'Gastos extraordinarios (reinversión)', 'extraordinarios', ['EXTRAORDINARIOS'], 'grupos',
      { tipo: 'extra', nota: 'Los gastos marcados como Reinversión (arreglos grandes, repuestos importantes): cuentan en el resultado, pero aparte del mes normal.' }),
    ...(hay('otros_ingresos_financieros') ? [linea('ren', 'Rendimientos financieros', 'otros_ingresos_financieros', ['RENDIMIENTOS'], 'grupos')] : []),
    ...(hay('cuotas_creditos') ? [linea('cre', 'Cuotas de créditos', 'cuotas_creditos', ['CREDITOS'], 'conceptos',
      { nota: 'La cuota entera (interés y capital juntos: no están separados).' })] : []),
    total('ag', 'Resultado antes de Ganancias', 'resultado_antes_impuestos'),
  ];
  const aparte: Fila[] = [
    linea('inv', 'Inversiones', 'inversiones', ['INVERSIONES'], 'grupos',
      { pct: false, nota: 'Lo marcado como Inversión (obras, equipos) y el costo de los lotes nuevos en recría (gastos asignados al lote y alimento de recría): no es gasto del mes. La parte de cada mes de un lote va arriba, en Amortizaciones.' }),
    linea('ret', 'Retiros de socios', 'retiros', ['RETIROS'], 'conceptos', { pct: false }),
    ...(hay('reservas_internas') ? [linea('res', 'Reservas internas', 'reservas_internas', ['RESERVAS'], 'conceptos', { pct: false })] : []),
    total('queda', 'Queda en el negocio', 'resultado_retenido', 'fuerte', { pct: false, nota: 'El resultado del mes menos lo invertido y lo retirado.' }),
  ];

  const noComparable = (period: string) => period < PNL_FIRST_RELIABLE;
  const ventasDe = col('ventas_netas_devengadas');
  const pctDe = (v: number, period: string) => {
    const vn = ventasDe(period);
    return vn > 0 && v !== 0 ? `${Math.abs((v / vn) * 100).toLocaleString('es-AR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} %` : '';
  };
  const ESTILO: Record<Tipo, string> = {
    normal: 'border-b border-amber-100 font-semibold text-[#2C2419]',
    total: 'bg-amber-50 border-y border-amber-200 font-bold text-[#2C2419]',
    fuerte: 'bg-amber-100 border-y border-amber-200 font-bold text-[#2C2419]',
    final: 'bg-emerald-100 border-y-2 border-emerald-300 font-extrabold text-emerald-900 text-sm md:text-base',
    gris: 'border-b border-amber-100 italic text-stone-400',
    alerta: 'border-b border-red-200 bg-red-50 font-semibold text-red-800',
    extra: 'border-b border-amber-100 font-semibold text-orange-800',
    nota: 'border-b border-amber-100 italic text-[#6B5D45]',
  };

  const filaNodo = (f: Fila, nivel = 0): ReactNode => {
    const abierto = abiertos.has(f.key);
    const tipo = f.tipo ?? 'normal';
    const esTotal = tipo === 'total' || tipo === 'fuerte' || tipo === 'final';
    const clase = nivel === 0 ? ESTILO[tipo] : 'border-b border-amber-100 text-[#4A3F2E] text-xs md:text-[13px]';
    return (
      <Fragment key={f.key}>
        <tr className={clase}>
          <td className="px-3 py-2 text-left whitespace-nowrap" style={{ paddingLeft: 12 + nivel * 18 }} title={f.nota}>
            {f.hijos && f.hijos.length > 0 ? (
              <button type="button" onClick={() => alternar(f.key)} className="text-left" aria-expanded={abierto}>
                <span className="inline-block w-4 text-[#A8552E]">{abierto ? '▾' : '▸'}</span>{f.label}
              </button>
            ) : <span className={nivel > 0 || !esTotal ? 'ml-4' : ''}>{f.label}</span>}
            {f.nota && <span className="ml-1 text-[10px] text-[#A8552E] cursor-help not-italic">ⓘ</span>}
          </td>
          {filas.map((m) => {
            const v = f.valor(m.period);
            const rojo = v < 0 && esTotal;
            return (
              <td key={m.period} className={`px-3 py-2 text-right whitespace-nowrap tabular-nums ${noComparable(m.period) ? 'text-gray-400' : rojo ? 'text-red-700' : ''}`}>
                {f.renglones && v !== 0 ? (
                  <button type="button" onClick={() => onAbrir(typeof f.label === 'string' ? f.label : 'Detalle', TODOS, m.period, f.renglones, f.filtro)}
                    className="underline decoration-dotted underline-offset-2" title="Ver cada movimiento">{formatoPesos(v)}</button>
                ) : formatoPesos(v)}
                {f.key === 'cmv' && provisorio(m.period) && <span className="block text-[10px] font-normal text-orange-800" title="Falta cargar el stock final de alimento de este mes (Alimento → Stock): se supone 0.">provisorio</span>}
                {conPct && f.pct !== false && tipo !== 'gris' && (
                  <span className="ml-2 inline-block w-11 text-right text-[11px] font-normal text-[#8A7A5C]">{pctDe(v, m.period)}</span>
                )}
              </td>
            );
          })}
        </tr>
        {abierto && f.hijos?.map((h) => filaNodo({ ...h, pct: f.pct }, nivel + 1))}
      </Fragment>
    );
  };

  const ultimo = filas[filas.length - 1];
  const sinUbicar = filas.some((f) => f.sin_ubicar !== 0);

  return (
    <>
      {ultimo && <Titular fila={ultimo} />}
      {filas.filter((f) => provisorio(f.period)).map((f) => (
        <p key={f.period} className="mb-2 rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-xs text-orange-900">
          <b>{mesLargo(f.period)} es provisorio:</b> falta cargar el stock final de alimento, así que se cuenta como consumido todo lo fabricado (stock final 0). Al cerrar el mes en Alimento → Stock queda el costo definitivo.
        </p>
      ))}
      {sinCosto.map((c) => (
        <p key={`${c.period}-${c.feed_type_id}`} className="mb-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
          Falta el costo de {c.feed_type_nombre} en {mesLargo(c.period)}: hay insumos sin precio y ese alimento no está en el resultado.
        </p>
      ))}
      <div className="flex justify-end mb-1">
        <label className="flex items-center gap-1.5 text-xs text-[#6B5D45]">
          <input type="checkbox" checked={conPct} onChange={(e) => setConPct(e.target.checked)} /> % de ventas
        </label>
      </div>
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
            {cuerpo.map((f) => filaNodo(f))}
            <FilaGanancias filas={filas} conPct={conPct} pctDe={pctDe} />
            {filaNodo({ key: 'anticipo', label: 'Anticipo de Ganancias (imp. débitos y créditos)', valor: anticipoDe, tipo: 'nota', pct: false,
              nota: 'No resta del resultado: como PyME, el impuesto a los débitos y créditos se computa al 100 % como pago a cuenta de Ganancias.' })}
            {filaNodo(total('final', 'RESULTADO DEL MES', 'resultado_despues_impuestos', 'final',
              { nota: 'Lo que ganó (o perdió) el negocio en el mes, después de apartar Ganancias.' }))}
            <tr className="bg-stone-50">
              <td colSpan={filas.length + 1} className="px-3 pt-3 pb-1 text-left text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Aparte: no es resultado, es qué se hizo con la plata</td>
            </tr>
            {aparte.map((f) => filaNodo(f))}
          </tbody>
        </table>
      </div>
      {bd.error ? <p className="mt-2 text-sm text-red-700">{errorMessage(bd.error)}</p> : null}
      {sinUbicar
        ? <p className="mt-2 text-xs text-red-700">Hay gastos «Sin ubicar»: elegí su renglón en Admin → Categorías (o clasificalos en Caja) para que queden en su lugar.</p>
        : <p className="mt-2 text-xs text-emerald-700">✓ Todos los gastos están ubicados en un renglón.</p>}
      <p className="mt-1 text-xs text-[#8A7A5C]">Tocá ▸ para abrir un grupo y un importe para ver cada movimiento. Pasá el mouse por ⓘ para ver de dónde sale.</p>
      {filas.some((f) => noComparable(f.period)) && (
        <p className="mt-1 text-xs text-[#8A7A5C]">* Antes de diciembre 2026 los meses mezclan reglas: no son comparables.</p>
      )}
    </>
  );
}

/** «¿El negocio ganó o perdió plata?» — the last month of the range, with the month's key ratios (every amount the view's). */
function Titular({ fila }: { fila: PnlSummaryRow }) {
  const r = fila.resultado_despues_impuestos;
  const gano = r >= 0;
  const enCurso = fila.period === `${getTodayDate().slice(0, 7)}-01`;
  const vn = fila.ventas_netas_devengadas;
  const pct = (v: number) => (vn > 0 ? `${((v / vn) * 100).toLocaleString('es-AR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} %` : '—');
  const sinExtra = fila.resultado_sin_extraordinarios;
  return (
    <div className={`mb-3 rounded-xl border px-4 py-3 md:px-5 md:py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3 ${gano ? 'bg-emerald-50 border-emerald-300' : 'bg-red-50 border-red-300'}`}>
      <div>
        <p className={`text-xs md:text-sm ${gano ? 'text-emerald-800' : 'text-red-800'}`}>
          ¿El negocio ganó o perdió plata {enCurso ? `en lo que va de ${mesLargo(fila.period)}` : `en ${mesLargo(fila.period)}`}?
        </p>
        <p className={`text-2xl md:text-3xl font-extrabold ${gano ? 'text-emerald-700' : 'text-red-700'}`}>{gano ? 'Ganó' : 'Perdió'} {formatoPesos(Math.abs(r))}</p>
        {fila.extraordinarios !== 0 && (
          <p className={`text-xs ${gano ? 'text-emerald-700' : 'text-red-700'}`}>
            Sin los gastos extraordinarios del mes habría {sinExtra >= 0 ? 'ganado' : 'perdido'} {formatoPesos(Math.abs(sinExtra))}.
          </p>
        )}
        {fila.period < PNL_FIRST_RELIABLE && <p className="text-xs text-gray-500">Mes anterior a diciembre 2026: mezcla reglas, no es comparable.</p>}
      </div>
      <div className="flex gap-2">
        {([['Ventas netas', formatoPesos(vn), ''], ['Margen bruto', pct(fila.margen_bruto_cmv), 'de ventas'], ['Resultado operativo', pct(fila.resultado_operativo_recurrente), 'de ventas']] as const)
          .map(([t, v, s]) => (
            <div key={t} className="bg-white rounded-lg border border-amber-100 px-3 py-2 min-w-[6.5rem]">
              <p className="text-[11px] text-[#6B5D45]">{t}</p>
              <p className="text-sm md:text-base font-bold text-[#2C2419] whitespace-nowrap">{v}{s && <span className="ml-1 text-[10px] font-normal text-[#8A7A5C]">{s}</span>}</p>
            </div>
          ))}
      </div>
    </div>
  );
}

const pctTasa = (rate: number) => `${(rate * 100).toLocaleString('es-AR', { maximumFractionDigits: 2 })} %`;

/** The Ganancias reserve: the editable rate over the result before taxes, when positive (pnl_summary computes it). */
function FilaGanancias({ filas, conPct, pctDe }: { filas: PnlSummaryRow[]; conPct: boolean; pctDe: (v: number, period: string) => string }) {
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
        <span className="ml-4">Reserva impuesto a las ganancias</span>
        {editar === null ? (
          <>
            {tasa.data !== undefined && ` (${pctTasa(tasa.data)})`}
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
      {filas.map((f) => (
        <td key={f.period} className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
          {formatoPesos(f.reserva_ganancias)}
          {conPct && <span className="ml-2 inline-block w-11 text-right text-[11px] font-normal text-[#8A7A5C]">{pctDe(f.reserva_ganancias, f.period)}</span>}
        </td>
      ))}
    </tr>
  );
}
