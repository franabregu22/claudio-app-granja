import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { NumeroInput } from '../../components/NumeroInput';
import { setSocioAllowance, setSocioLedgerStart, type SocioAllowanceRow } from '../../target/socios';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { montoVigente, SOCIOS_KEY } from './sociosVista';

interface Fila { id: string; nombre: string; monto: string; desde: string; monto0: number; desde0: string | null }

/**
 * 0152 — the monthly amount of each socio from a month on (a change applies from its «desde» month; earlier months keep theirs)
 * and the first month that counts for the balance.
 */
export function ConfigurarMontosModal({ lista, allowances, inicio, mesActual, onClose }: {
  lista: readonly { id: string; nombre: string }[]; allowances: readonly SocioAllowanceRow[]; inicio: string | null; mesActual: string; onClose: () => void;
}) {
  const qc = useQueryClient();
  const [filas, setFilas] = useState<Fila[]>(() => lista.map((s) => {
    const v = montoVigente(allowances, s.id, mesActual);
    return { id: s.id, nombre: s.nombre, monto: v.amount ? String(v.amount) : '', desde: (v.desde ?? mesActual).slice(0, 7), monto0: v.amount, desde0: v.desde };
  }));
  const [mesInicio, setMesInicio] = useState((inicio ?? mesActual).slice(0, 7));
  const cambia = (i: number, k: 'monto' | 'desde', v: string) => setFilas((f) => f.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const cambiadas = filas.filter((f) => Number(f.monto || 0) !== f.monto0 || (f.desde0 !== null && `${f.desde}-01` !== f.desde0));
  const inicioCambia = `${mesInicio}-01` !== inicio;
  const valido = filas.every((f) => Number(f.monto || 0) >= 0 && /^\d{4}-\d{2}$/.test(f.desde)) && /^\d{4}-\d{2}$/.test(mesInicio);
  const guardar = useMutation({
    mutationFn: async () => {
      if (inicioCambia) await setSocioLedgerStart(supabase, `${mesInicio}-01`, 'Mes de inicio del saldo');
      for (const f of cambiadas) await setSocioAllowance(supabase, f.id, `${f.desde}-01`, Number(f.monto || 0), 'Monto mensual del socio');
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: SOCIOS_KEY }); onClose(); },
  });
  return (
    <Modal titulo="Configurar montos" onClose={onClose} onSubmit={() => guardar.mutate()} guardando={guardar.isPending} error={guardar.error}
      puedeGuardar={valido && (cambiadas.length > 0 || inicioCambia)}>
      <p className="text-sm text-[#6B5D45]">El monto de cada mes se suma al saldo del socio y sus retiros lo descuentan. Un cambio vale desde el mes que elijas; los meses anteriores conservan el monto que tenían.</p>
      {filas.map((f, i) => (
        <div key={f.id} className="grid grid-cols-2 gap-2">
          <label className={etiqueta}>{f.nombre} · monto por mes
            <NumeroInput value={f.monto} onChange={(e) => cambia(i, 'monto', e.target.value)} className={campo} placeholder="0" />
          </label>
          <label className={etiqueta}>Desde
            <input type="month" value={f.desde} onChange={(e) => cambia(i, 'desde', e.target.value)} className={campo} />
          </label>
        </div>
      ))}
      <label className={etiqueta}>Mes de inicio del saldo
        <input type="month" value={mesInicio} onChange={(e) => setMesInicio(e.target.value)} className={campo} />
        <span className="block text-xs font-normal text-gray-500 mt-1">Los retiros y aportes anteriores se ven en su mes pero no cuentan para el saldo.</span>
      </label>
    </Modal>
  );
}
