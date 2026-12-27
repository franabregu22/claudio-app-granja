import { useState } from 'react';
import type { FlockRow } from '../../target/masters';
import { AMORTIZACION_DESDE, amortizadoHasta, type CostoLote, type LoteAmortizacion } from '../../target/lotes';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { NumeroInput } from '../../components/NumeroInput';
import { FechaInput } from '../../components/FechaInput';
import { useAmortizacionMutations } from './useAmortizacion';

const MES = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

/**
 * 0178 (owner 2026-12-27): the amortization block of a NEW flock (entered from 2026-12-01; the earlier ones are not amortized).
 * While in recría its cost (expenses assigned with «Lote» + the recría feed) is an investment; from the laying start, cost ÷ months
 * goes to «Amortizaciones» every month. The figures are the views'; the monthly progress is shown with the same rule.
 */
export function AmortizacionLote({ f, am, costo }: { f: FlockRow; am?: LoteAmortizacion; costo?: CostoLote }) {
  const [editando, setEditando] = useState(false);
  if (f.entry_date < AMORTIZACION_DESDE) return null;
  const total = costo?.total ?? 0;
  const prog = am ? amortizadoHasta({ total, laying_start: am.laying_start, months: am.months, exit_date: f.exit_date }, getTodayDate()) : null;
  return (
    <div className="mt-3 border-t border-amber-100 pt-3 text-sm">
      {!am ? (
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-gray-600">Amortización: <b>no configurada</b>. Elegí en cuántos meses se reparte el costo del lote.</p>
          <button onClick={() => setEditando(true)} className="bg-amber-600 text-white px-3 py-1.5 rounded text-sm font-medium hover:bg-amber-700">Amortizar este lote</button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="font-semibold text-amber-900">
              Amortización · {am.laying_start ? `pone desde ${formatearFechaLocal(am.laying_start)}` : 'en recría'} · {am.months} meses
            </p>
            <button onClick={() => setEditando(true)} className="text-[#A8552E] hover:underline text-sm">Cambiar</button>
          </div>
          <table className="text-sm">
            <tbody>
              <tr><td className="pr-4 text-gray-600">Pollitas y gastos del lote ({costo?.expenses ?? 0})</td><td className="text-right tabular-nums">{formatoPesos(costo?.gastos ?? 0)}</td></tr>
              <tr><td className="pr-4 text-gray-600">Alimento de recría</td><td className="text-right tabular-nums">{formatoPesos(costo?.alimento ?? 0)}</td></tr>
              <tr className="font-semibold"><td className="pr-4">Costo del lote</td><td className="text-right tabular-nums">{formatoPesos(total)}</td></tr>
            </tbody>
          </table>
          {!am.laying_start ? (
            <p className="text-xs text-gray-600">Mientras está en recría el costo va a «Inversiones» (no baja el resultado). Cuando empiece a poner, cargá la fecha: desde ese mes se amortiza {formatoPesos(Math.round((total / am.months) * 100) / 100)} por mes (con el costo de hoy).</p>
          ) : prog && (
            <p className="text-xs text-gray-700">
              Cuota {formatoPesos(prog.cuota)} por mes · amortizado {formatoPesos(prog.amortizado)} ({prog.mesesHechos} de {am.months} meses) · falta {formatoPesos(prog.resta)}
              {prog.ultimoMes ? ` · termina en ${MES(prog.ultimoMes)}` : ''}
            </p>
          )}
          <p className="text-xs text-gray-500">Los gastos del lote (pollitas, vacunas, etc.) se asignan con el campo «Lote» al cargar o al abrir el gasto en Caja. El alimento de las recetas marcadas «de recría» se suma solo, repartido por aves si hay más de un lote en recría.</p>
        </div>
      )}
      {editando && <ConfigurarModal f={f} am={am} costo={costo} onClose={() => setEditando(false)} />}
    </div>
  );
}

function ConfigurarModal({ f, am, costo, onClose }: { f: FlockRow; am?: LoteAmortizacion; costo?: CostoLote; onClose: () => void }) {
  const { configurar } = useAmortizacionMutations();
  const [meses, setMeses] = useState(am ? String(am.months) : '');
  const [postura, setPostura] = useState(am?.laying_start ?? '');
  const n = Number(meses);
  const valido = Number.isInteger(n) && n >= 1 && n <= 60 && (postura === '' || postura >= f.entry_date);
  const cambio = !am || n !== am.months || (postura || null) !== am.laying_start;
  const puedeQuitar = !!am && (costo?.expenses ?? 0) === 0;
  return (
    <Modal titulo="Amortización del lote" onClose={onClose} guardando={configurar.isPending} error={configurar.error} puedeGuardar={valido && cambio}
      onSubmit={() => configurar.mutate({ flockId: f.id, layingStart: postura || null, months: n }, { onSuccess: onClose })}>
      <label className={etiqueta}>Meses en que se reparte el costo
        <NumeroInput min="1" max="60" step="1" value={meses} onChange={(e) => setMeses(e.target.value)} placeholder="Ej: 14" className={campo} />
      </label>
      <label className={etiqueta}>Inicio de postura (vacío = todavía en recría)
        <FechaInput value={postura} min={f.entry_date} onChange={(e) => setPostura(e.target.value)} className={campo} />
      </label>
      <p className="text-xs text-gray-600">Desde el mes del inicio de postura, el costo del lote (pollitas + recría) se reparte en partes iguales en esos meses, en «Amortizaciones» del Estado de resultados. Si el lote sale antes, lo que falta va en el mes de la salida. Las gallinas de descarte se venden como una venta normal.</p>
      {puedeQuitar && (
        <button type="button" disabled={configurar.isPending} className="text-xs text-red-700 hover:underline"
          onClick={() => configurar.mutate({ flockId: f.id, layingStart: null, months: null }, { onSuccess: onClose })}>Dejar de amortizar este lote</button>
      )}
    </Modal>
  );
}
