import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { NumeroInput } from '../../components/NumeroInput';
import type { FinancialAccountRow } from '../../target/masters';
import { BANK_CHARGE_LABEL, registerBankCharge, type BankChargeKind } from '../../target/treasury';
import { getTodayDate } from '../../utils/dateUtils';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { CLAVES_MOVIMIENTO_SOCIO } from '../socios/sociosVista';
import { campo, etiqueta, Modal } from './Modal';
import { FechaInput } from '../../components/FechaInput';

const TIPOS: BankChargeKind[] = ['DEBCRED', 'FEE', 'IVA'];

/**
 * 0152 — a bank charge registered by hand the day it happens, so the balance shows it before the statement arrives: debits/credits tax
 * (not an expense), a bank fee (expense in the category of the account's fee rule) or the IVA of a fee. When the statement line
 * arrives, Conciliación recognises it as «ya registrado» and only matches it. Bank accounts only (Mercado Pago brings its own charges).
 */
export function CargoBancarioModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const cuentas = useFinancialAccounts();
  const bancos = (cuentas.data ?? []).filter((a: FinancialAccountRow) => a.account_type === 'BANK_ACCOUNT');
  const [cuentaId, setCuentaId] = useState('');
  const [tipo, setTipo] = useState<BankChargeKind>('DEBCRED');
  const [fecha, setFecha] = useState(getTodayDate());
  const [monto, setMonto] = useState('');
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `CARGO-${crypto.randomUUID()}`);   // idempotency: one per opened form (≤ 70 characters)
  const registrar = useMutation({
    mutationFn: () => registerBankCharge(supabase, { accountId: cuentaId, kind: tipo, amount: Number(monto), date: fecha, reason: motivo, idempotencyKey: clave }),
    onSuccess: () => { void Promise.all(CLAVES_MOVIMIENTO_SOCIO.map((queryKey) => qc.invalidateQueries({ queryKey }))); onClose(); },
  });
  const puede = cuentaId !== '' && Number(monto) > 0 && fecha !== '';
  return (
    <Modal titulo="Cargo bancario" onClose={onClose} onSubmit={() => registrar.mutate()} puedeGuardar={puede} guardando={registrar.isPending}
      error={registrar.error ?? cuentas.error} textoGuardar="Registrar">
      <p className="text-sm text-[#6B5D45]">Para ver hoy el saldo con el cargo descontado. Cuando llegue el extracto, la línea se reconoce como ya registrada y no se descuenta dos veces.</p>
      <label className={etiqueta}>Cuenta
        <select value={cuentaId} onChange={(e) => setCuentaId(e.target.value)} className={campo}>
          <option value="">Elegí la cuenta…</option>
          {bancos.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Tipo
        <select value={tipo} onChange={(e) => setTipo(e.target.value as BankChargeKind)} className={campo}>
          {TIPOS.map((t) => <option key={t} value={t}>{BANK_CHARGE_LABEL[t]}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Importe
          <NumeroInput value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
        </label>
        <label className={etiqueta}>Fecha
          <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
        </label>
      </div>
      <label className={etiqueta}>Motivo (opcional)
        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} placeholder={BANK_CHARGE_LABEL[tipo]} />
      </label>
    </Modal>
  );
}
