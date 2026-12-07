import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { NumeroInput } from '../../components/NumeroInput';
import { supabase } from '../../lib/supabase';
import type { AccountType } from '../../target/masters';
import { impuestoDebCredSugerido, registerBankCharge } from '../../target/treasury';
import { formatoPesosCentavos as formatoPesos } from '../pedidos/helpers';
import { CLAVES_MOVIMIENTO_SOCIO } from '../socios/sociosVista';
import { campo, etiqueta } from './Modal';

type Ctx = { accountId: string; date: string; reason: string; relatedOperationId?: number | null };
/** Only money that leaves a bank account pays the debits/credits tax here (cash does not; Mercado Pago brings its own). */
export const aplicaImpuestoDebCred = (accountType: AccountType | null | undefined) => accountType === 'BANK_ACCOUNT';

/**
 * Owner 2026-12-07: the debits/credits tax of a bank debit (an own cheque / eCheq debited, a payment by transfer) comes pre-filled —
 * checked, 0.6 % of the amount, editable — and is registered with the payment as a manual bank charge (register_bank_charge DEBCRED,
 * 0152), so the statement line is later recognised as «ya registrado». Two steps: the payment first, then the tax; after a tax error
 * the form remembers the payment and a retry registers only the tax (same idempotency key, one per opened form).
 */
export function useImpuestoDebCred(base: number, accountType: AccountType | null | undefined) {
  const qc = useQueryClient();
  const [activo, setActivo] = useState(true);
  const [editado, setEditado] = useState<string | null>(null);
  const [clave] = useState(() => `DEBCRED-${crypto.randomUUID()}`);
  const aplica = aplicaImpuestoDebCred(accountType);
  const monto = editado ?? (base > 0 ? String(impuestoDebCredSugerido(base)) : '');
  const registrar = useMutation({
    mutationFn: (p: Ctx) =>
      registerBankCharge(supabase, { ...p, kind: 'DEBCRED', amount: Number(monto), idempotencyKey: clave }),
    onSuccess: () => Promise.all(CLAVES_MOVIMIENTO_SOCIO.map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  const seRegistra = aplica && activo;
  // the payment already went through: a retry registers only the tax (the payment is not sent again)
  const [pagado, setPagado] = useState<{ ctx: Ctx; listo: () => void } | null>(null);
  return {
    aplica, activo, setActivo, monto, setMonto: (v: string) => setEditado(v), base,
    /** false while the checked tax has no valid amount (blocks the form) */
    valido: !seRegistra || Number(monto) > 0,
    error: registrar.error, pendiente: registrar.isPending,
    /** true once the payment is registered and only the tax is missing (after a tax error) */
    pagoRegistrado: pagado !== null,
    /** After the payment succeeded: registers the tax when it applies, then calls listo (directly when it does not apply). */
    despues: (ctx: Ctx, listo: () => void) => {
      if (!seRegistra) { listo(); return; }
      setPagado({ ctx, listo });
      registrar.mutate(ctx, { onSuccess: listo });
    },
    /** For a flow whose whole chain replays by its keys (Nuevo gasto): the tax as a promise, nothing when it does not apply. */
    registrarAsync: (ctx: Ctx) => (seRegistra ? registrar.mutateAsync(ctx).then(() => undefined) : Promise.resolve()),
    /** Retry of the tax alone (the payment is already registered). */
    reintentar: () => {
      if (!pagado) return;
      if (!seRegistra) { pagado.listo(); return; }   // unchecked after the error: the tax is left for «Cargo bancario»
      registrar.mutate(pagado.ctx, { onSuccess: pagado.listo });
    },
  };
}
export type ImpuestoDebCred = ReturnType<typeof useImpuestoDebCred>;

/** The checkbox «+ impuesto débitos/créditos» with its pre-filled, editable amount (nothing when the account is not a bank). */
export function ImpuestoDebCredCampo({ imp }: { imp: ImpuestoDebCred }) {
  if (!imp.aplica) return null;
  return (
    <div className="rounded-lg border border-[#E4DCC8] bg-white p-3 space-y-2">
      <label className="flex items-center gap-2 text-sm text-[#2C2419]">
        <input type="checkbox" checked={imp.activo} onChange={(e) => imp.setActivo(e.target.checked)} /> + impuesto débitos/créditos
      </label>
      {imp.pagoRegistrado && imp.error ? (
        <p className="text-xs text-red-700">El pago ya quedó registrado; falta el impuesto. Tocá el botón de nuevo para registrar solo el impuesto, o destildalo y cargalo después con «Cargo bancario».</p>
      ) : null}
      {imp.activo && (
        <label className={etiqueta}>Importe del impuesto
          <NumeroInput min="0" step="0.01" value={imp.monto} onChange={(e) => imp.setMonto(e.target.value)} className={campo} />
          <span className="block text-xs font-normal text-gray-500 mt-1">
            Calculado al 0,6 %{imp.base > 0 ? ` de ${formatoPesos(imp.base)}` : ''}; corregilo si el banco cobró otro importe. Cuando llegue el extracto, la línea del impuesto se reconoce como ya registrada.
          </span>
        </label>
      )}
    </div>
  );
}
