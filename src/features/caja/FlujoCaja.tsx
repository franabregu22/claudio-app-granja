import { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { construirFlujo, getCashFlow, getCashFlowDetail, inicioPeriodo, moverPeriodo, periodos, type Fila, type FiltroFila, type Grano, type Periodo } from '../../target/cashFlow';
import { errorMessage } from '../../target/messages';

/** Columns shown per view; the last one is the current period (no future period is shown). */
const VENTANA: Record<Grano, number> = { MES: 6, SEMANA: 8 };
const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const importe = (v: number) => (v === 0 ? '—' : pesos.format(v));
const hoyLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/**
 * Caja → Flujo de caja (0122, caja-mejoras-v2; design approved on the prototype): read only, from fin_cash_flow. Periods in columns (months, or Monday–Sunday weeks) up to the current one, concepts in rows: opening balance, collected
 * income, paid outflows by category (each opens into its subcategories), other movements (opening balances, corrections, partner
 * withdrawals) apart, net flow and the cash at the end of each period — the same source as the balance cards.
 */
export function FlujoCaja({ onVerOperacion }: { onVerOperacion?: (clave: string) => void } = {}) {
  const hoy = hoyLocal();
  // its own tab (Caja → Análisis, owner 2026-11-18): always open, nothing to fold
  const [grano, setGrano] = useState<Grano>('MES');
  const inicial = (g: Grano) => moverPeriodo(g, inicioPeriodo(g, hoy), -(VENTANA[g] - 1));
  const [primero, setPrimero] = useState(() => inicial('MES'));
  const [abiertas, setAbiertas] = useState<Set<string>>(() => new Set(['egresos']));
  const n = VENTANA[grano];
  const minimo = moverPeriodo(grano, inicial(grano), grano === 'MES' ? -24 : -104);   // up to two years back
  const maximo = inicial(grano);
  const cols = periodos(grano, primero, n, hoy);
  const datos = useQuery({
    queryKey: ['treasury', 'cash-flow', grano, cols[0].inicio, cols[n - 1].fin],
    queryFn: () => getCashFlow(supabase, cols[0].inicio, cols[n - 1].fin, grano),
  });
  const flujo = construirFlujo(cols, datos.data ?? { opening: 0, net: [], rows: [] });

  const cambiarGrano = (g: Grano) => { setGrano(g); setPrimero(inicial(g)); };
  // 0150: a click on an amount opens the movements that add up to it
  const [celda, setCelda] = useState<{ fila: Fila; periodo: Periodo; valor: number } | null>(null);
  let par = 0;   // zebra striping over the rows actually shown
  const alternar = (id: string) => setAbiertas((s) => new Set(s.has(id) ? [...s].filter((x) => x !== id) : [...s, id]));

  const renglon = (f: Fila, nivel: number): React.ReactNode => {
    const abierta = abiertas.has(f.id);
    const fuerte = f.tipo === 'saldo' || f.tipo === 'neto' || (f.tipo === 'total' && nivel === 0);
    const borde = f.tipo === 'saldo' || f.tipo === 'neto' ? 'border-t border-[#E4DCC8]' : '';
    const color = 'text-[#2C2419]';
    // subtle colors (owner 2026-12-05): balances cream, alternate rows a lighter cream, the current period a warm tint
    const fondo = f.tipo === 'saldo' ? 'bg-[#F6EFE2]' : f.tipo === 'neto' ? 'bg-[#FBF7EF]' : (par++ % 2 === 1 ? 'bg-[#FCFAF6]' : 'bg-white');
    return (
      <Fragment key={f.id}>
        <tr className={`${borde} ${fondo}`}>
          <th scope="row" className={`sticky left-0 z-10 text-left font-normal py-1.5 pr-3 whitespace-nowrap ${fondo} ${color} ${fuerte ? 'font-semibold' : ''}`}
            style={{ paddingLeft: `${0.5 + nivel * 1}rem` }}>
            {f.hijos.length > 0 ? (
              <button type="button" onClick={() => alternar(f.id)} aria-expanded={abierta} className="inline-flex items-center gap-1 hover:underline">
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${abierta ? '' : '-rotate-90'}`} />{f.etiqueta}
              </button>
            ) : <span className={nivel > 0 ? 'pl-[1.125rem]' : ''}>{f.etiqueta}</span>}
          </th>
          {f.valores.map((v, i) => {
            const negativo = (f.tipo === 'saldo' || f.tipo === 'neto') && v < 0;
            const p = flujo.periodos[i];
            return (
              <td key={p.inicio} className={`text-right tabular-nums py-1.5 px-2 whitespace-nowrap ${p.estado === 'ACTUAL' ? 'bg-[#A8552E]/[0.04]' : ''} ${negativo ? 'text-red-700' : color} ${fuerte ? 'font-semibold' : ''} ${nivel > 0 ? 'text-[#6B5D45]' : ''}`}>
                {f.filtro && v !== 0
                  ? <button type="button" onClick={() => setCelda({ fila: f, periodo: p, valor: v })} title="Ver los movimientos"
                      className="tabular-nums rounded px-1 -mx-1 hover:bg-[#A8552E]/10 hover:underline decoration-dotted underline-offset-2">{importe(v)}</button>
                  : importe(v)}
              </td>
            );
          })}
        </tr>
        {abierta && f.hijos.map((h) => renglon(h, nivel + 1))}
      </Fragment>
    );
  };

  return (
    <section aria-label="Flujo de caja" className="bg-white rounded-lg border border-[#E4DCC8] p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-[#2C2419]">Flujo de caja</h2>
        <div className="flex items-center gap-2 text-sm">
          <div className="inline-flex rounded-lg border border-[#E4DCC8] overflow-hidden" role="group" aria-label="Período">
            {(['MES', 'SEMANA'] as Grano[]).map((g) => (
              <button key={g} type="button" onClick={() => cambiarGrano(g)} aria-pressed={grano === g}
                className={`px-3 py-1 ${grano === g ? 'bg-[#A8552E] text-white' : 'bg-white text-[#6B5D45] hover:bg-stone-50'}`}>
                {g === 'MES' ? 'Mensual' : 'Semanal'}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setPrimero(moverPeriodo(grano, primero, -1))} disabled={primero <= minimo}
            aria-label="Período anterior" className="p-1 rounded hover:bg-stone-100 disabled:opacity-30"><ChevronLeft className="w-4 h-4" /></button>
          <button type="button" onClick={() => setPrimero(inicial(grano))} className="px-2 py-1 rounded text-[#A8552E] hover:bg-stone-100">Hoy</button>
          <button type="button" onClick={() => setPrimero(moverPeriodo(grano, primero, 1))} disabled={primero >= maximo}
            aria-label="Período siguiente" className="p-1 rounded hover:bg-stone-100 disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
        </div>
      </div>
      {datos.error ? <p className="text-sm text-red-700">{errorMessage(datos.error)}</p> : datos.isLoading ? <p className="text-sm text-gray-500">Cargando flujo de caja...</p> : (
      <div className="overflow-x-auto -mx-3 sm:mx-0">
        <table className="w-full text-xs sm:text-sm border-collapse">
          <thead>
            <tr className="border-b border-[#E4DCC8]">
              <th className="sticky left-0 z-10 bg-white" />
              {flujo.periodos.map((p) => (
                <th key={p.inicio} scope="col" className={`text-right font-medium px-2 py-1.5 whitespace-nowrap text-[#6B5D45] ${p.estado === 'ACTUAL' ? 'bg-[#A8552E]/[0.04]' : ''}`}>
                  <span className="block">{p.etiqueta}</span>
                  <span className="block text-[10px] font-normal not-italic text-[#8A7A5C]">{p.estado === 'ACTUAL' ? 'en curso' : 'cerrado'}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{flujo.filas.map((f) => renglon(f, 0))}</tbody>
        </table>
      </div>
      )}
      <p className="text-xs text-[#8A7A5C]">
        Dinero cobrado y pagado, sin transferencias entre cuentas propias. Saldo final: caja al cierre de cada período (el período en curso, hasta hoy).
        Tocá un importe para ver los movimientos que lo forman.
      </p>
      {celda && <DetalleCelda fila={celda.fila} periodo={celda.periodo} valor={celda.valor} onClose={() => setCelda(null)}
        onVerOperacion={onVerOperacion ? (c) => { setCelda(null); onVerOperacion(c); } : undefined} />}
    </section>
  );
}

const fechaCorta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const pesos2 = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 0150: the operations of one cell (fin_cash_flow_detail) — they add up exactly to the amount clicked; each opens in Todas las operaciones. */
function DetalleCelda({ fila, periodo, valor, onClose, onVerOperacion }: {
  fila: Fila; periodo: Periodo; valor: number; onClose: () => void; onVerOperacion?: (clave: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const cerrar = () => { ref.current?.close(); onClose(); };
  const filtro = fila.filtro as FiltroFila;
  const signo = fila.signo ?? 1;
  const q = useQuery({
    queryKey: ['treasury', 'cash-flow-detail', periodo.inicio, periodo.fin, filtro.tipo, filtro.grupo ?? null, filtro.sub ?? null],
    queryFn: () => getCashFlowDetail(supabase, periodo.inicio, periodo.fin, filtro),
  });
  const titulo = [filtro.grupo && filtro.sub && filtro.sub !== filtro.grupo ? `${filtro.grupo} › ${filtro.sub}` : fila.etiqueta].join('');
  const total = q.data ? Math.round(signo * q.data.total * 100) / 100 : null;
  return createPortal(
    <dialog ref={ref} onClose={cerrar} className="w-full max-w-3xl p-0 rounded-lg backdrop:bg-black/50">
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[#E4DCC8] bg-[#FAF6EE]">
        <div>
          <h2 className="font-semibold text-[#2C2419]">{titulo}</h2>
          <p className="text-xs text-[#8A7A5C]">{periodo.etiqueta} · del {fechaCorta(periodo.inicio)} al {fechaCorta(periodo.fin)} · {pesos2.format(valor)}</p>
        </div>
        <button type="button" onClick={cerrar} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
      </div>
      <div className="max-h-[65vh] overflow-y-auto">
        {q.error ? <p className="p-5 text-sm text-red-700">{errorMessage(q.error)}</p> : q.isLoading || !q.data ? <p className="p-5 text-sm text-gray-500">Cargando movimientos...</p> : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white">
              <tr className="border-b border-[#E4DCC8] text-xs text-[#8A7A5C]">
                <th className="text-left font-medium px-4 py-2">Fecha de pago</th>
                <th className="text-left font-medium px-2 py-2">Concepto</th>
                <th className="text-left font-medium px-2 py-2">Cuenta</th>
                <th className="text-right font-medium px-4 py-2">Importe</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r, i) => (
                <tr key={r.operation_id} className={i % 2 === 1 ? 'bg-[#FCFAF6]' : ''}>
                  <td className="px-4 py-1.5 whitespace-nowrap tabular-nums">{fechaCorta(r.date)}</td>
                  <td className="px-2 py-1.5">
                    {onVerOperacion
                      ? <button type="button" onClick={() => onVerOperacion(`OP:${r.operation_id}`)} className="text-left text-[#A8552E] hover:underline" title="Ver en Todas las operaciones">{r.concepto ?? '—'}</button>
                      : (r.concepto ?? '—')}
                    {filtro.tipo !== 'EGRESO' || !filtro.sub ? <span className="block text-xs text-[#8A7A5C]">{r.sub && r.sub !== r.grupo ? `${r.grupo} › ${r.sub}` : r.grupo}</span> : null}
                  </td>
                  <td className="px-2 py-1.5 text-[#6B5D45]">{r.cuentas ?? '—'}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums whitespace-nowrap">{pesos2.format(signo * r.amount)}</td>
                </tr>
              ))}
              {q.data.rows.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-[#8A7A5C]">Sin movimientos.</td></tr>}
            </tbody>
            <tfoot>
              <tr className="border-t border-[#E4DCC8] font-semibold bg-[#FAF6EE]">
                <td className="px-4 py-2" colSpan={3}>{q.data.count} movimiento{q.data.count === 1 ? '' : 's'}</td>
                <td className="px-4 py-2 text-right tabular-nums">{total !== null ? pesos2.format(total) : ''}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
