import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { FlockRow, ShedRow } from '../../target/masters';
import { errorMessage } from '../../target/messages';
import { codigoLote } from '../../target/production';
import { useFlocks, useMasterList } from '../admin/useMasters';
import { useAmortizacionMutations, useLotesAmortizados, useLotesDeGastos } from '../admin/useAmortizacion';
import { campo, etiqueta as etiquetaCls, Modal } from './Modal';

export const SIN_LOTE = 'Sin lote';

/** 0178: the flocks an expense can go to — the amortized ones still in recría (plus the one it already has). */
function useLotesElegibles(actual: string) {
  const flocks = useFlocks();
  const sheds = useMasterList<ShedRow>('sheds');
  const am = useLotesAmortizados();
  const nombre = (f: FlockRow) => {
    const shed = sheds.data?.find((s) => s.id === f.shed_id)?.nombre ?? 'Lote';
    return `${shed} · ${codigoLote({ shed_nombre: shed, entry_date: f.entry_date })}`;
  };
  const enRecria = new Set((am.data ?? []).filter((a) => !a.laying_start).map((a) => a.flock_id));
  const lista = (flocks.data ?? []).filter((f) => enRecria.has(f.id) || f.id === actual).map((f) => ({ id: f.id, nombre: nombre(f) }));
  return { lista, nombreDe: (id: string) => { const f = flocks.data?.find((x) => x.id === id); return f ? nombre(f) : SIN_LOTE; } };
}

/** «Lote» of a new expense: only shown while some new flock is in recría. `value` '' = Sin lote. */
export function SelectorLote({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { lista } = useLotesElegibles(value);
  if (lista.length === 0) return null;
  return (
    <label className={etiquetaCls}>Lote (opcional: pollitas, vacunas y otros gastos de la recría)
      <select value={value} onChange={(e) => onChange(e.target.value)} className={campo}>
        <option value="">{SIN_LOTE}</option>
        {lista.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
      </select>
    </label>
  );
}

/** «Lote: X ✎» in the expense detail (nothing when there is no flock to choose and none set). */
export function LoteDelGasto({ purchaseId }: { purchaseId: string }) {
  const deGastos = useLotesDeGastos();
  const actual = deGastos.data?.get(purchaseId) ?? '';
  const { lista, nombreDe } = useLotesElegibles(actual);
  const [editando, setEditando] = useState(false);
  if (lista.length === 0) return null;
  return (
    <>
      <p className="flex items-center gap-1.5">Lote: <b>{actual ? nombreDe(actual) : SIN_LOTE}</b>
        <button type="button" aria-label="Cambiar lote" title="Asignar o quitar el lote" className="text-[#A8552E] hover:text-[#8B4423]" onClick={() => setEditando(true)}>
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </p>
      {editando && <CambiarLoteModal purchaseId={purchaseId} actual={actual} onClose={() => setEditando(false)} />}
    </>
  );
}

function CambiarLoteModal({ purchaseId, actual, onClose }: { purchaseId: string; actual: string; onClose: () => void }) {
  const { asignar } = useAmortizacionMutations();
  const [valor, setValor] = useState(actual);
  return (
    <Modal titulo="Lote del gasto" onClose={onClose} guardando={asignar.isPending} error={asignar.error} puedeGuardar={valor !== actual}
      onSubmit={() => asignar.mutate({ purchaseId, flockId: valor || null }, { onSuccess: onClose })}>
      <SelectorLote value={valor} onChange={setValor} />
      <p className="text-xs text-gray-500">Un gasto del lote es parte de su costo: mientras está en recría va a «Inversiones» y desde que pone se amortiza. Para quitarlo, elegí «{SIN_LOTE}».</p>
      {asignar.error ? <p className="text-xs text-red-700">{errorMessage(asignar.error)}</p> : null}
    </Modal>
  );
}
