import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { errorMessage } from '../../target/messages';
import { getPnlSalesVat, listPnlBreakdown, listPnlDetailLines, type PnlBreakdownRow } from '../../target/pnl';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesCorto = (period: string) => `${MESES[Number(period.slice(5, 7)) - 1]}-${period.slice(2, 4)}`;
const BUCKET: Record<string, string> = {
  COSTOS_INDIRECTOS: 'Costos indirectos', DIFERENCIA_CAJA: 'Diferencia de caja', GASTOS_SIN_CLASIFICAR: 'Gastos sin clasificar',
};
const KEY = ['pnl', 'apertura'];

/**
 * 0159 (owner 2026-12-14): the apertura of one line of the estado de resultados — groups → details → each line, for one month.
 * A bottom sheet on mobile, a centred panel on desktop. Every amount is a view's: pnl_breakdown gives each detail's total and its
 * group's total; pnl_line_detail gives the lines; pnl_sales_vat the IVA control of the sales. Nothing is added up here.
 */
export function AperturaResultados({ titulo, buckets, periodos, inicial, onClose }: {
  titulo: string; buckets: readonly string[]; periodos: string[]; inicial: string; onClose: () => void;
}) {
  const [period, setPeriod] = useState(inicial);
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const filas = useQuery({ queryKey: [...KEY, period, ...buckets], queryFn: () => listPnlBreakdown(supabase, period, buckets) });
  const ventas = buckets.includes('VENTAS_NETAS');
  const iva = useQuery({ queryKey: [...KEY, 'iva', period], queryFn: () => getPnlSalesVat(supabase, period), enabled: ventas });

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', esc);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = overflow; };
  }, [onClose]);

  const cambiarMes = (p: string) => { setPeriod(p); setAbiertos(new Set()); };
  const alternar = (k: string) => setAbiertos((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));

  // groups in order of size (the view's group totals); each group keeps its details in order of size too
  const rows = filas.data ?? [];
  const grupoKey = (r: PnlBreakdownRow) => `${r.bucket}|${r.grupo}`;
  const grupos = [...new Map(rows.map((r) => [grupoKey(r), r])).values()].sort((a, b) => Math.abs(b.total_grupo) - Math.abs(a.total_grupo));
  const detallesDe = (g: PnlBreakdownRow) => rows.filter((r) => grupoKey(r) === grupoKey(g)).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  const variosBuckets = buckets.length > 1;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center">
      <button type="button" aria-label="Cerrar" onClick={onClose} className="absolute inset-0 bg-black/40" />
      <div role="dialog" aria-modal="true" aria-label={`${titulo} — ${mesCorto(period)}`}
        className="relative w-full md:max-w-xl bg-[#FAF6EE] rounded-t-2xl md:rounded-2xl shadow-xl max-h-[88vh] flex flex-col">
        <div className="md:hidden mx-auto mt-2 h-1.5 w-10 rounded-full bg-[#D9CDB4]" />
        <div className="px-4 pt-3 pb-2 border-b border-[#E4DCC8]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-[#2C2419]">{titulo}</h2>
            <button type="button" onClick={onClose} className="p-1 text-[#8A7A5C] hover:text-[#2C2419]" aria-label="Cerrar"><X size={22} /></button>
          </div>
          {periodos.length > 1 && (
            <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
              {periodos.map((p) => (
                <button key={p} type="button" onClick={() => cambiarMes(p)}
                  className={`shrink-0 rounded-full px-3 py-1 text-sm border ${p === period ? 'bg-[#A8552E] border-[#A8552E] text-white' : 'bg-white border-[#E4DCC8] text-[#6B5D45]'}`}>
                  {mesCorto(p)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="overflow-y-auto px-4 py-3 space-y-3">
          {ventas && <ControlIva data={iva.data ?? null} loading={iva.isLoading} />}
          {filas.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : filas.error ? (
            <p className="text-sm text-red-700">{errorMessage(filas.error)}</p>
          ) : grupos.length === 0 ? <p className="text-sm text-[#8A7A5C]">Sin movimientos en {mesCorto(period)}.</p> : (
            <ul className="bg-white rounded-xl border border-[#E4DCC8] divide-y divide-[#EFE7D6]">
              {grupos.map((g) => {
                const k = grupoKey(g);
                const abierto = abiertos.has(k);
                const detalles = detallesDe(g);
                return (
                  <li key={k}>
                    <button type="button" onClick={() => alternar(k)} className="w-full flex items-center gap-2 px-3 py-3 text-left active:bg-amber-50">
                      {abierto ? <ChevronDown size={18} className="shrink-0 text-[#A8552E]" /> : <ChevronRight size={18} className="shrink-0 text-[#A8552E]" />}
                      <span className="flex-1 min-w-0">
                        <span className="block font-semibold text-[#2C2419] truncate">{g.grupo}</span>
                        <span className="block text-xs text-[#8A7A5C]">
                          {variosBuckets ? `${BUCKET[g.bucket] ?? g.bucket} · ` : ''}{detalles.length} {detalles.length === 1 ? 'concepto' : 'conceptos'}
                        </span>
                      </span>
                      <span className={`shrink-0 font-semibold tabular-nums ${g.total_grupo < 0 ? 'text-[#2C2419]' : 'text-green-800'}`}>{formatoPesos(g.total_grupo)}</span>
                    </button>
                    {abierto && (
                      <ul className="pb-2">
                        {detalles.map((d) => <Detalle key={`${k}|${d.detalle}`} fila={d} />)}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-[#8A7A5C] pb-2">Tocá un grupo para ver sus conceptos y un concepto para ver cada movimiento.</p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Detalle({ fila }: { fila: PnlBreakdownRow }) {
  const [abierto, setAbierto] = useState(false);
  const lineas = useQuery({
    queryKey: [...KEY, 'lineas', fila.period, fila.bucket, fila.grupo, fila.detalle],
    queryFn: () => listPnlDetailLines(supabase, fila), enabled: abierto,
  });
  return (
    <li>
      <button type="button" onClick={() => setAbierto(!abierto)} className="w-full flex items-center gap-2 pl-9 pr-3 py-2 text-left text-sm active:bg-amber-50">
        <span className="flex-1 min-w-0">
          <span className="block text-[#2C2419] truncate">{fila.detalle}</span>
          <span className="block text-xs text-[#8A7A5C]">{fila.lines} {fila.lines === 1 ? 'movimiento' : 'movimientos'}</span>
        </span>
        <span className="shrink-0 tabular-nums text-[#2C2419]">{formatoPesos(fila.total)}</span>
      </button>
      {abierto && (
        <div className="ml-9 mr-3 mb-2 rounded-lg bg-[#FAF6EE] border border-[#EFE7D6]">
          {lineas.isLoading ? <p className="px-3 py-2 text-xs text-gray-500">Cargando…</p> : lineas.error ? (
            <p className="px-3 py-2 text-xs text-red-700">{errorMessage(lineas.error)}</p>
          ) : (lineas.data ?? []).map((l, i) => (
            <div key={`${l.source_entity_type}-${l.source_entity_id}-${l.business_date}-${i}`} className="flex items-start gap-2 px-3 py-1.5 text-xs border-b last:border-b-0 border-[#EFE7D6]">
              <span className="shrink-0 w-12 text-[#8A7A5C]">{formatearFechaLocal(l.business_date).slice(0, 5)}</span>
              <span className="flex-1 min-w-0 text-[#4A3F2E] break-words">{l.description ?? '—'}</span>
              <span className="shrink-0 tabular-nums">{formatoPesos(l.signed_amount)}</span>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

/** 0159: the IVA of what came in by Mercado Pago and the banks (21/121) against the IVA of the sales invoices of the month. */
function ControlIva({ data, loading }: { data: { cobrado_mp: number; cobrado_banco: number; iva_cobros: number; iva_facturado: number; iva_sin_facturar: number } | null; loading: boolean }) {
  if (loading) return null;
  if (!data) return <p className="text-xs text-[#8A7A5C]">Sin cobros por Mercado Pago o banco en el mes: no se descuenta IVA.</p>;
  const dif = data.iva_sin_facturar;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
      <p className="font-semibold text-amber-900">IVA de las ventas</p>
      <p className="text-xs text-[#6B5D45] mb-1">Lo cobrado por Mercado Pago y por banco incluye 21 % de IVA, que no es venta. El efectivo se cuenta completo.</p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-[#2C2419]">
        <dt>Cobrado por Mercado Pago</dt><dd className="text-right tabular-nums">{formatoPesos(data.cobrado_mp)}</dd>
        <dt>Cobrado por banco</dt><dd className="text-right tabular-nums">{formatoPesos(data.cobrado_banco)}</dd>
        <dt className="font-medium">IVA de esos cobros</dt><dd className="text-right tabular-nums font-medium">{formatoPesos(data.iva_cobros)}</dd>
        <dt>IVA de las facturas emitidas</dt><dd className="text-right tabular-nums">{formatoPesos(data.iva_facturado)}</dd>
        <dt className={dif === 0 ? 'text-green-800' : 'text-orange-800 font-medium'}>{dif === 0 ? 'Coinciden' : dif > 0 ? 'Falta facturar (IVA)' : 'Facturado de más (IVA)'}</dt>
        <dd className={`text-right tabular-nums ${dif === 0 ? 'text-green-800' : 'text-orange-800 font-medium'}`}>{formatoPesos(Math.abs(dif))}</dd>
      </dl>
    </div>
  );
}
