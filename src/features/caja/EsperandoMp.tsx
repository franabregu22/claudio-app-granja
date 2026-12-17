import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PurchaseMpLinkRow } from '../../target/purchaseMpLink';
import type { SupplierPaymentMpRow } from '../../target/supplierPaymentMp';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { campo, etiqueta, Modal } from './Modal';
import { useAnnulExpense } from './useExpenses';
import { useExpensePaymentMpMutations, useSupplierPaymentMpMutations } from './useMpActivity';
import { candidatoCercano, etiquetaPagoMp, type ExpensePaymentMpRow } from '../../target/expensePayableMp';

/**
 * Owner 2026-12-09 («Por revisar» única): what was loaded as paid with Mercado Pago and waits for its movement — expenses (0111) and
 * supplier payments (0156) in ONE folded list. Nothing to do: when the movement arrives it shows up above, to confirm with one tap.
 * The only action is «Anular, era un duplicado» (0142 / 0156). 0167: also a pending expense / cuota paid with Mercado Pago from
 * «Registrar pago» (annulled: it is open again).
 */
export function EsperandoMovimiento({ gastos, pagos, cuotas = [] }: { gastos: PurchaseMpLinkRow[]; pagos: SupplierPaymentMpRow[]; cuotas?: ExpensePaymentMpRow[] }) {
  const [anularGasto, setAnularGasto] = useState<PurchaseMpLinkRow | null>(null);
  const [anularPago, setAnularPago] = useState<SupplierPaymentMpRow | null>(null);
  const [anularCuota, setAnularCuota] = useState<ExpensePaymentMpRow | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const total = gastos.length + pagos.length + cuotas.length;
  if (total === 0 && !aviso) return null;
  return (
    <>
      {aviso && <p role="status" className="text-sm bg-green-50 border border-green-200 text-green-900 rounded-lg p-2">{aviso}</p>}
      {total > 0 && (
        <details className="bg-white rounded-lg border border-[#E4DCC8] p-3 text-sm">
          <summary className="cursor-pointer font-medium text-[#3D3424]">Cargados como pagados con Mercado Pago, esperando su movimiento ({total}) · no hace falta hacer nada</summary>
          <p className="text-xs text-[#8A7A5C] mt-1">Todavía no llegó la salida de Mercado Pago de estos pagos. Cuando llegue, aparece arriba para confirmarla con un toque.
            Si uno lo cargaste dos veces, anulalo.</p>
          <ul className="mt-2 divide-y divide-[#F0EADC]">
            {gastos.map((g) => (
              <li key={g.purchase_root_id} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex-1 min-w-[12rem]">Gasto <b>{g.concept ?? 'Gasto'}</b> · {formatearFechaLocal(g.economic_date)}
                  <span className="text-xs text-[#8A7A5C]"> · cargado {g.origin === 'WHATSAPP' ? 'por WhatsApp' : 'en el ERP'}</span></span>
                <span className="font-semibold tabular-nums">{formatoPesos(g.amount_total)}</span>
                <button type="button" onClick={() => setAnularGasto(g)} className="text-xs px-2 py-1 rounded border border-[#E4DCC8] hover:bg-stone-50">Anular, era un duplicado</button>
              </li>
            ))}
            {pagos.map((p) => (
              <li key={p.payment_id} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex-1 min-w-[12rem]">Pago a <b>{p.supplier_name}</b> · {formatearFechaLocal(p.payment_date)}
                  <span className="text-xs text-[#8A7A5C]"> · la deuda ya bajó</span></span>
                <span className="font-semibold tabular-nums">{formatoPesos(p.amount)}</span>
                <button type="button" onClick={() => setAnularPago(p)} className="text-xs px-2 py-1 rounded border border-[#E4DCC8] hover:bg-stone-50">Anular, era un duplicado</button>
              </li>
            ))}
            {cuotas.map((p) => (
              <li key={`C:${p.payment_id}`} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex-1 min-w-[12rem]">Pago de <b>{etiquetaPagoMp(p)}</b> · {formatearFechaLocal(p.payment_date)}
                  <span className="text-xs text-[#8A7A5C]"> · {(p.candidates ?? []).some((c) => candidatoCercano(p, c)) ? 'hay salidas de esa fecha con otro importe (arriba, con su diferencia)' : 'falta vincular'}</span></span>
                <span className="font-semibold tabular-nums">{formatoPesos(p.amount)}</span>
                <button type="button" onClick={() => setAnularCuota(p)} className="text-xs px-2 py-1 rounded border border-[#E4DCC8] hover:bg-stone-50">Anular, no se pagó así</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {anularGasto && <AnularEsperandoMpModal g={anularGasto} onClose={() => setAnularGasto(null)} onListo={(t) => { setAnularGasto(null); setAviso(t); }} />}
      {anularCuota && <AnularCuotaMpModal p={anularCuota} onClose={() => setAnularCuota(null)} onListo={(t) => { setAnularCuota(null); setAviso(t); }} />}
      {anularPago && <AnularPagoMpModal p={anularPago} onClose={() => setAnularPago(null)} onListo={(t) => { setAnularPago(null); setAviso(t); }} />}
    </>
  );
}

/** 0142: an expense paid with Mercado Pago whose movement never came (a duplicate of an outflow already classified) is annulled. */
export function AnularEsperandoMpModal({ g, onClose, onListo }: { g: PurchaseMpLinkRow; onClose: () => void; onListo: (texto: string) => void }) {
  const anular = useAnnulExpense();
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `ANUL-MP-${crypto.randomUUID()}`);
  return (
    <Modal titulo={`Anular gasto — ${g.concept ?? 'Gasto'}`} onClose={onClose} puedeGuardar={!anular.isPending} guardando={anular.isPending} error={anular.error}
      textoGuardar="Anular gasto"
      onSubmit={() => anular.mutate({ purchaseId: g.purchase_id, reason: motivo.trim() || 'Duplicado: la salida de Mercado Pago ya se clasificó como gasto', idempotencyKey: clave },
        { onSuccess: () => { void qc.invalidateQueries(); onListo(`Gasto «${g.concept ?? ''}» de ${formatoPesos(g.amount_total)} anulado: sale de los gastos y deja de esperar su movimiento.`); } })}>
      <p className="text-sm text-[#2C2419]">{g.concept ?? 'Gasto'} · {formatearFechaLocal(g.economic_date)} · <b>{formatoPesos(g.amount_total)}</b> · pagado con Mercado Pago, sin movimiento vinculado.</p>
      <p className="text-xs text-[#6B5D45]">Anulalo solo si la salida de Mercado Pago de este pago ya está clasificada como otro gasto (si no, quedaría sin registrar). Sale de los gastos y de resultados; no se borra nada y queda en el historial. Si tenía un comprobante, podés adjuntarlo al otro gasto.</p>
      <label className={etiqueta}>Motivo (opcional)
        <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} placeholder="Duplicado: la salida de Mercado Pago ya se clasificó como gasto" className={campo} />
      </label>
    </Modal>
  );
}

/** 0156: a supplier payment with Mercado Pago loaded twice is annulled while it waits: the supplier's debt goes back up. */
function AnularPagoMpModal({ p, onClose, onListo }: { p: SupplierPaymentMpRow; onClose: () => void; onListo: (texto: string) => void }) {
  const { anular } = useSupplierPaymentMpMutations();
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `ANUL-PAGO-MP-${crypto.randomUUID()}`);
  return (
    <Modal titulo={`Anular pago a ${p.supplier_name}`} onClose={onClose} puedeGuardar={!anular.isPending} guardando={anular.isPending} error={anular.error}
      textoGuardar="Anular pago"
      onSubmit={() => anular.mutate({ paymentId: p.payment_id, reason: motivo.trim() || 'Duplicado: el pago ya estaba cargado', idempotencyKey: clave },
        { onSuccess: () => onListo(`Pago a ${p.supplier_name} de ${formatoPesos(p.amount)} anulado: la deuda vuelve a subir y deja de esperar su movimiento.`) })}>
      <p className="text-sm text-[#2C2419]">Pago a {p.supplier_name} · {formatearFechaLocal(p.payment_date)} · <b>{formatoPesos(p.amount)}</b> · con Mercado Pago, sin movimiento vinculado.</p>
      <p className="text-xs text-[#6B5D45]">Anulalo solo si lo cargaste dos veces o no lo hiciste: la deuda con el proveedor vuelve a subir. No se borra nada: queda en el historial.</p>
      <label className={etiqueta}>Motivo (opcional)
        <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} placeholder="Duplicado: el pago ya estaba cargado" className={campo} />
      </label>
    </Modal>
  );
}

/** 0167: a pending expense / cuota loaded as paid with Mercado Pago whose movement never came (or was another thing): annulled, it is open again. */
function AnularCuotaMpModal({ p, onClose, onListo }: { p: ExpensePaymentMpRow; onClose: () => void; onListo: (texto: string) => void }) {
  const { anular } = useExpensePaymentMpMutations();
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => `ANUL-CUOTA-MP-${crypto.randomUUID()}`);
  return (
    <Modal titulo={`Anular pago con Mercado Pago — ${etiquetaPagoMp(p)}`} onClose={onClose} puedeGuardar={!anular.isPending && motivo.trim() !== ''} guardando={anular.isPending}
      error={anular.error} textoGuardar="Anular pago"
      onSubmit={() => anular.mutate({ paymentId: p.payment_id, reason: motivo, idempotencyKey: clave },
        { onSuccess: () => onListo(`Pago de ${etiquetaPagoMp(p)} por ${formatoPesos(p.amount)} anulado: vuelve a estar pendiente de pago.`) })}>
      <p className="text-sm text-[#2C2419]">{etiquetaPagoMp(p)} · {formatearFechaLocal(p.payment_date)} · <b>{formatoPesos(p.amount)}</b> · cargado como pagado con Mercado Pago, sin movimiento vinculado.</p>
      <p className="text-xs text-[#6B5D45]">Anulalo si lo cargaste dos veces o si no se pagó con Mercado Pago: {p.item_seq !== null ? 'la cuota' : 'el gasto'} vuelve a estar pendiente de pago. No se borra nada: queda en el historial.</p>
      <label className={etiqueta}>Motivo
        <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} placeholder="Ej.: lo cargué dos veces" className={campo} />
      </label>
    </Modal>
  );
}
