import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { NumeroInput } from '../../components/NumeroInput';
import type { StatementLine } from '../../target/bankReconciliation';
import { socios } from '../../target/expenseCategories';
import type { FinancialAccountRow } from '../../target/masters';
import { isMercadoPagoAccount } from '../../target/mpActivity';
import { classifyMpInflowAsContribution, listMpContributionPaymentIds, mpAporteCandidates, registerOwnerContribution } from '../../target/socios';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { CLAVES_MOVIMIENTO_SOCIO } from '../socios/sociosVista';
import { campo, etiqueta, Modal } from './Modal';
import { SelectorMovimientoMp, useActividadMp } from './MovimientoMp';
import { useAllExpenseSubcategories, useExpenseGroups } from './useTreasury';
import { FechaInput } from '../../components/FechaInput';

/**
 * 0152 — Aporte de socio: money that comes in and is not a sale (register_owner_contribution). The socio is optional (it can be set
 * later). From a statement line (Conciliación) the account, amount and date are the line's and it is reconciled in the same step.
 * «+ impuesto débitos/créditos»: the tax the bank charged for that credit, registered with it (manual charge, recognised later in the
 * statement). Mercado Pago (Meta A): the aporte is the inflow chosen here (money put into the account by bank transfer); amount and date
 * are the movement's and its collection, if it was applied as one, is reversed (mp_classify_inflow_as_contribution).
 */
export function AporteSocioModal({ linea, onClose }: { linea?: StatementLine; onClose: () => void }) {
  const qc = useQueryClient();
  const cuentas = useFinancialAccounts();
  const opciones = (cuentas.data ?? []).filter((a: FinancialAccountRow) => !linea || !isMercadoPagoAccount(a));
  const grupos = useExpenseGroups();
  const subs = useAllExpenseSubcategories();
  const listaSocios = socios(grupos.data ?? [], subs.data ?? []);
  const [cuentaId, setCuentaId] = useState(linea?.financial_account_id ?? '');
  const [monto, setMonto] = useState(linea ? String(linea.signed_amount) : '');
  const [fecha, setFecha] = useState(linea?.value_date ?? getTodayDate());
  const [socioId, setSocioId] = useState('');
  const [motivo, setMotivo] = useState('');
  const [conImpuesto, setConImpuesto] = useState(false);
  const [impuesto, setImpuesto] = useState('');
  const [clave] = useState(() => `APORTE-${crypto.randomUUID()}`);   // idempotency: one per opened form
  const elegida = opciones.find((a) => a.id === cuentaId);
  const esBanco = elegida?.account_type === 'BANK_ACCOUNT';
  const esMp = !!elegida && isMercadoPagoAccount(elegida);
  const actividadMp = useActividadMp(cuentaId, esMp);
  const usados = useQuery({ queryKey: ['socios', 'mp-aportes'], queryFn: () => listMpContributionPaymentIds(supabase), enabled: esMp });
  const candidatosMp = mpAporteCandidates(actividadMp.rows, usados.data ?? new Set());
  const [movimientoMp, setMovimientoMp] = useState('');
  const registrar = useMutation({
    mutationFn: async () => (esMp
      ? classifyMpInflowAsContribution(supabase, movimientoMp, motivo, socioId || null)
      : registerOwnerContribution(supabase, {
        accountId: cuentaId, amount: Number(monto), date: fecha, reason: motivo, idempotencyKey: clave, socioId: socioId || null,
        statementLineId: linea?.statement_line_id ?? null, debcredAmount: esBanco && conImpuesto ? Number(impuesto) : null,
      })),
    onSuccess: () => { void Promise.all(CLAVES_MOVIMIENTO_SOCIO.map((queryKey) => qc.invalidateQueries({ queryKey }))); onClose(); },
  });
  const puede = motivo.trim() !== '' && (esMp ? candidatosMp.some((c) => c.sourceId === movimientoMp)
    : cuentaId !== '' && Number(monto) > 0 && fecha !== '' && (!conImpuesto || !esBanco || Number(impuesto) > 0));
  return (
    <Modal titulo="Aporte de socio" onClose={onClose} onSubmit={() => registrar.mutate()} puedeGuardar={puede} guardando={registrar.isPending}
      error={registrar.error ?? cuentas.error ?? (esMp ? actividadMp.error ?? usados.error : null)} textoGuardar={linea ? 'Registrar y conciliar' : 'Registrar'}>
      <p className="text-sm text-[#6B5D45]">Dinero que entra y no es venta: suma al saldo de la cuenta y al saldo del socio. No va al resultado.</p>
      {linea ? (
        <div className="rounded-lg bg-stone-50 border border-[#E4DCC8] p-3 text-sm">
          <p className="font-medium text-[#2C2419]">{linea.description_raw}</p>
          <p className="text-[#8A7A5C]">{formatearFechaLocal(linea.value_date)} · <b>{formatoPesos(linea.signed_amount)}</b> · se concilia con esta línea</p>
        </div>
      ) : (
        <>
          <label className={etiqueta}>Cuenta a la que entró
            <select value={cuentaId} onChange={(e) => setCuentaId(e.target.value)} className={campo}>
              <option value="">Elegí la cuenta…</option>
              {opciones.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
            </select>
          </label>
          {esMp ? (
            <SelectorMovimientoMp titulo="Ingreso de Mercado Pago" candidatos={candidatosMp} cargando={actividadMp.cargando || usados.isLoading}
              value={movimientoMp} onChange={setMovimientoMp} />
          ) : (
          <div className="grid grid-cols-2 gap-2">
            <label className={etiqueta}>Importe
              <NumeroInput value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
            </label>
            <label className={etiqueta}>Fecha
              <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
            </label>
          </div>
          )}
        </>
      )}
      <label className={etiqueta}>Socio (opcional: se puede asignar después)
        <select value={socioId} onChange={(e) => setSocioId(e.target.value)} className={campo}>
          <option value="">Sin socio por ahora</option>
          {listaSocios.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Motivo
        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} placeholder="Ej.: crédito tomado por fuera de la granja" />
      </label>
      {esBanco && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={conImpuesto} onChange={(e) => setConImpuesto(e.target.checked)} /> + impuesto débitos/créditos de este ingreso
          </label>
          {conImpuesto && (
            <label className={etiqueta}>Importe del impuesto
              <NumeroInput value={impuesto} onChange={(e) => setImpuesto(e.target.value)} className={campo} />
              <span className="block text-xs font-normal text-gray-500 mt-1">Se descuenta hoy del saldo; cuando llegue el extracto, la línea del impuesto se reconoce como ya registrada.</span>
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}
