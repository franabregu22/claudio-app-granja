import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { socios } from '../../target/expenseCategories';
import { errorMessage } from '../../target/messages';
import { setWithdrawalSocio } from '../../target/operations';
import { listSocioMovements, setContributionSocio, type SocioMovement } from '../../target/socios';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { Modal } from '../caja/Modal';
import { useAllExpenseSubcategories, useExpenseGroups } from '../caja/useTreasury';
import { formatoPesos } from '../pedidos/helpers';
import { claseSaldo, nombreMes, SOCIOS_KEY } from './sociosVista';

/**
 * 0152 — the aportes and retiros of one socio in one month (socio_movements), the ones that make up a figure of the table.
 * «Sin socio»: each movement gets its socio here (aporte → set_contribution_socio, retiro → set_withdrawal_socio).
 */
export function MovimientosSocioModal({ socioId, socioNombre, period, onClose }: { socioId: string | null; socioNombre: string; period: string; onClose: () => void }) {
  const movs = useQuery({ queryKey: [...SOCIOS_KEY, 'movements', socioId, period], queryFn: () => listSocioMovements(supabase, socioId, period) });
  const filas = movs.data ?? [];
  return (
    <Modal titulo={`${socioNombre} · ${nombreMes(period)}`} onClose={onClose} onSubmit={onClose} puedeGuardar guardando={false} textoGuardar="Listo">
      {movs.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
        : movs.isError ? <p className="text-sm text-red-700">{errorMessage(movs.error)}</p>
          : filas.length === 0 ? <p className="text-sm text-gray-500">Sin aportes ni retiros en el mes.</p> : (
            <ul className="divide-y divide-[#EFE8D6] text-sm">
              {filas.map((m) => <FilaMovimiento key={m.event_id} m={m} sinSocio={socioId === null} />)}
            </ul>
          )}
    </Modal>
  );
}

function FilaMovimiento({ m, sinSocio }: { m: SocioMovement; sinSocio: boolean }) {
  const qc = useQueryClient();
  const grupos = useExpenseGroups();
  const subs = useAllExpenseSubcategories();
  const lista = socios(grupos.data ?? [], subs.data ?? []);
  const [socio, setSocio] = useState('');
  const asignar = useMutation({
    mutationFn: async (id: string) => {
      if (!m.financial_operation_id) throw new Error('OPERATION_NOT_FOUND');
      return m.event_type === 'APORTE'
        ? setContributionSocio(supabase, m.financial_operation_id, id, 'Socio asignado desde Socios')
        : setWithdrawalSocio(supabase, { operationId: m.financial_operation_id, socioId: id, reason: 'Socio asignado desde Socios' });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: SOCIOS_KEY }); void qc.invalidateQueries({ queryKey: ['operations'] }); },
  });
  return (
    <li className="py-2 space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[#2C2419]">
          {formatearFechaLocal(m.effective_date)} · <b>{m.event_type === 'APORTE' ? 'Aporte' : 'Retiro'}</b>
          {m.is_compensation ? ' (anulación)' : ''}{m.compensated ? ' · anulado' : ''}
        </span>
        <span className={`tabular-nums font-semibold ${claseSaldo(m.amount)}`}>{m.amount > 0 ? '+ ' : '− '}{formatoPesos(Math.abs(m.amount))}</span>
      </div>
      <p className="text-xs text-[#6B5D45]">{[m.account, m.reason].filter(Boolean).join(' · ')}</p>
      {sinSocio && !m.is_compensation && m.financial_operation_id && (
        <div className="flex items-center gap-2">
          <select aria-label="Asignar socio" value={socio} onChange={(e) => setSocio(e.target.value)} className="border border-gray-300 rounded px-2 py-1 text-xs">
            <option value="">Asignar socio…</option>
            {lista.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </select>
          <button type="button" disabled={!socio || asignar.isPending} onClick={() => asignar.mutate(socio)}
            className="px-2 py-1 rounded text-xs font-medium bg-amber-600 text-white disabled:opacity-50">{asignar.isPending ? 'Guardando…' : 'Asignar socio'}</button>
          {asignar.isError && <span className="text-xs text-red-700">{errorMessage(asignar.error)}</span>}
        </div>
      )}
    </li>
  );
}
