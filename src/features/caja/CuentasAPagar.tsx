import { useState } from 'react';
import { errorMessage } from '../../target/messages';
import { ChevronDown } from 'lucide-react';
import type { SupplierRow } from '../../target/masters';
import { classifySuppliers, INSTRUMENT_TYPES, NO_CHEQUES, supplierChequeSummary, supplierState, type SupplierChequeSummary, type SupplierState, SUPPLIER_PAYMENT_METHODS, type InstrumentType, type SupplierAccount, type SupplierPaymentMethod } from '../../target/treasury';
import { getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { campo, etiqueta, Modal } from './Modal';
import { ImpuestoDebCredCampo, useImpuestoDebCred } from './ImpuestoDebCred';
import { BloqueoMp, useEsCuentaMp } from './MovimientoMp';
import { useSupplierPaymentMpMutations } from './useMpActivity';
import { FichaProveedor } from './FichaProveedor';
import { useActiveMaster, useInstruments, useLedgerBalances, useTreasuryMutations } from './useTreasury';
import { NumeroInput } from '../../components/NumeroInput';
import { FechaInput } from '../../components/FechaInput';

const METODO: Record<SupplierPaymentMethod | InstrumentType, string> = {
  CASH: 'Efectivo', TRANSFER: 'Transferencia', MERCADOPAGO: 'MercadoPago', CHEQUE: 'Cheque', ECHEQ: 'eCheq',
};

type Tarjeta = 'DEUDA' | 'AL_DIA' | 'A_FAVOR';
const TONO_ESTADO: Record<SupplierState, string> = {
  DEUDA: 'text-red-600', A_FAVOR: 'text-green-700', CHEQUES_PENDIENTES: 'text-sky-800', AL_DIA: 'text-[#6B7A4E]',
};

/**
 * Cuentas a pagar → Proveedores (F27-D; Lote 3A): selectable cards — suppliers with debt, suppliers up to date, credits in our
 * favour (advances). Only the chosen card's list is shown.
 * The supplier balance is the latest closing balance of the supplier ledger in report_balance_period (purchases + freight −
 * payments − issued / endorsed instruments, all booked by the backend); each supplier opens its ficha (FichaProveedor).
 * Paying is pay_supplier; paying with a cheque or eCheq is issue_supplier_instrument (the contract's only path); paying more than
 * the debt leaves a credit in our favour (an advance — never an expense). Pending expenses keep their own circuit (GastosAPagar, section Gastos pendientes).
 * Own cheques / eCheqs (supplierChequeSummary, from the instruments already listed): each supplier shows its uncovered debt, its
 * cheques pending bank debit and its debited cheques as three separate amounts — pending cheques already lowered the debt and are
 * never added back to it; a supplier with no uncovered debt but pending cheques reads "Cheques pendientes", not "Al día".
 * 0156 (owner 2026-12-09): paying from Mercado Pago is loaded like any other account (amount, date): the debt goes down now
 * (register_supplier_payment_mp) and the payment is linked to its real outflow later, from «Por revisar» (it replaces choosing the
 * movement here, 0091: the report arrives the next day).
 */
export function CuentasAPagar({ inicial = null }: { inicial?: string | null } = {}) {
  const saldos = useLedgerBalances('SUPPLIER');
  const proveedores = useActiveMaster<SupplierRow>('suppliers');
  const instrumentos = useInstruments();
  // owner 2026-11-27: opened from a due item, the supplier's list is chosen and its account is open
  const [elegida, setTarjeta] = useState<Tarjeta | null>(null);
  const [abierto, setAbierto] = useState<string | null>(inicial);
  const [pagando, setPagando] = useState<SupplierAccount | null>(null);

  const cargando = saldos.isLoading || proveedores.isLoading || instrumentos.isLoading;
  const error = saldos.error ?? proveedores.error ?? instrumentos.error;
  if (cargando) return <p className="text-sm text-gray-500">Cargando cuentas a pagar...</p>;
  if (error) return <p className="text-sm text-red-700">{errorMessage(error)}</p>;

  const cuentas = classifySuppliers(saldos.data ?? [], proveedores.data ?? []);
  const chequesPor = supplierChequeSummary(instrumentos.data ?? []);
  const chequesDe = (id: string) => chequesPor.get(id) ?? NO_CHEQUES;
  const de = (s: SupplierAccount['situation']) => cuentas.filter((c) => c.situation === s);
  // owner 2026-11-24: a supplier with own cheques / eCheqs still to be debited is not «al día»: it is listed with the debts
  const conCheques = de('AL_DIA').filter((c) => chequesDe(c.supplier_id).pending > 0);
  const deuda = [...de('DEUDA').sort((a, b) => b.balance - a.balance), ...conCheques];
  const alDia = de('AL_DIA').filter((c) => chequesDe(c.supplier_id).pending <= 0);
  const aFavor = de('A_FAVOR').sort((a, b) => a.balance - b.balance);
  const suma = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
  // owner 2026-12-09: every supplier of the list with cheques to be debited (with or without uncovered debt), in the cheques' color
  const conChequesTodos = deuda.filter((c) => chequesDe(c.supplier_id).pending > 0);
  const chequesTotal = suma(conChequesTodos.map((c) => chequesDe(c.supplier_id).pending));
  const tarjetas: { id: Tarjeta; titulo: string; cantidad: number; detalle: string; tono: string; extra?: string }[] = [
    { id: 'DEUDA', titulo: 'Proveedores con deuda', cantidad: deuda.length,
      detalle: `${formatoPesos(suma(de('DEUDA').map((c) => c.balance)))} a pagar`, tono: 'text-red-600',
      extra: conChequesTodos.length > 0 ? ` · ${formatoPesos(chequesTotal)} en cheques a debitar (${conChequesTodos.length} proveedor${conChequesTodos.length === 1 ? '' : 'es'})` : undefined },
    { id: 'AL_DIA', titulo: 'Proveedores al día', cantidad: alDia.length, detalle: 'Saldo cero, sin cheques pendientes', tono: 'text-[#6B7A4E]' },
    { id: 'A_FAVOR', titulo: 'Saldos a favor / anticipos', cantidad: aFavor.length, detalle: `${formatoPesos(suma(aFavor.map((c) => -c.balance)))} a favor`, tono: 'text-green-700' },
  ];
  const tarjeta: Tarjeta = elegida ?? (inicial && alDia.some((c) => c.supplier_id === inicial) ? 'AL_DIA' : inicial && aFavor.some((c) => c.supplier_id === inicial) ? 'A_FAVOR' : 'DEUDA');
  const lista = tarjeta === 'DEUDA' ? deuda : tarjeta === 'AL_DIA' ? alDia : aFavor;

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Cuentas a pagar" className="grid grid-cols-3 gap-2">
        {tarjetas.map((t) => (
          <button key={t.id} role="tab" aria-selected={tarjeta === t.id} onClick={() => { setTarjeta(t.id); setAbierto(null); }}
            className={`text-left rounded-lg border p-3 transition ${tarjeta === t.id ? 'bg-white border-amber-600 ring-1 ring-amber-600 shadow-sm' : 'bg-white/60 border-[#E4DCC8] hover:border-amber-400'}`}>
            <p className="text-xs sm:text-sm font-semibold text-[#6B5D45] leading-tight">{t.titulo}</p>
            <p className="text-xl sm:text-2xl font-bold text-gray-900 mt-1">{t.cantidad}</p>
            <p className="text-[11px] sm:text-xs truncate"><span className={t.tono}>{t.detalle}</span>{t.extra && <span className="text-sky-800">{t.extra}</span>}</p>
          </button>
        ))}
      </div>

      <div className="space-y-2">
        {lista.length === 0 && <p className="text-sm text-[#8A7A5C]">No hay proveedores en esta situación.</p>}
        {lista.map((c) => {
          const open = abierto === c.supplier_id;
          const ch = chequesDe(c.supplier_id);
          const estado = supplierState(c.balance, ch);
          return (
            <div key={c.supplier_id} className="bg-white rounded-lg border border-[#E4DCC8] overflow-hidden"
              ref={c.supplier_id === inicial ? (el) => { if (el && elegida === null) el.scrollIntoView({ block: 'start' }); } : undefined}>
              <div className="p-3 flex items-center justify-between gap-2">
                <button type="button" onClick={() => setAbierto(open ? null : c.supplier_id)} className="flex items-center gap-2 text-left min-w-0" aria-expanded={open}>
                  <ChevronDown className={`w-4 h-4 shrink-0 transition ${open ? 'rotate-180' : ''}`} />
                  <span className="font-semibold text-amber-900 truncate">{c.nombre}</span>
                </button>
                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                  <span className={`font-bold text-right leading-tight max-w-[6rem] sm:max-w-none ${TONO_ESTADO[estado]}`}>
                    {estado === 'DEUDA' ? formatoPesos(c.balance) : estado === 'A_FAVOR' ? `A favor ${formatoPesos(-c.balance)}` : estado === 'CHEQUES_PENDIENTES' ? 'Cheques pendientes' : 'Al día'}
                  </span>
                  <button onClick={() => setPagando(c)} className="text-sm px-3 py-1.5 bg-amber-600 text-white rounded-lg hover:bg-amber-700">
                    {c.balance > 0 ? 'Pagar' : 'Anticipo'}
                  </button>
                </div>
              </div>
              <ImportesProveedor balance={c.balance} cheques={ch} />
              {open && <FichaProveedor cuenta={c} />}
            </div>
          );
        })}
      </div>
      {pagando && <PagoProveedorModal proveedor={pagando} onClose={() => setPagando(null)} />}
    </div>
  );
}

/** The three amounts of a supplier, apart: uncovered debt, own cheques pending bank debit, own cheques already debited. */
function ImportesProveedor({ balance, cheques }: { balance: number; cheques: SupplierChequeSummary }) {
  const deuda = Math.max(balance, 0);
  const n = (k: number) => (k === 1 ? '1 cheque' : `${k} cheques`);
  return (
    <dl className="px-3 pb-2 -mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] sm:text-xs text-[#6B5D45]">
      <div className="flex gap-1"><dt>Deuda sin cubrir:</dt><dd className={`font-semibold tabular-nums ${deuda > 0 ? 'text-red-600' : 'text-gray-600'}`}>{formatoPesos(deuda)}</dd></div>
      <div className="flex gap-1"><dt>Cheques pendientes de débito:</dt><dd className={`font-semibold tabular-nums ${cheques.pending > 0 ? 'text-sky-800' : 'text-gray-600'}`}>{formatoPesos(cheques.pending)}{cheques.pendingCount > 0 && ` (${n(cheques.pendingCount)})`}</dd></div>
      <div className="flex gap-1"><dt>Cheques debitados:</dt><dd className="font-semibold tabular-nums text-gray-600">{formatoPesos(cheques.debited)}{cheques.debitedCount > 0 && ` (${n(cheques.debitedCount)})`}</dd></div>
    </dl>
  );
}

function PagoProveedorModal({ proveedor, onClose }: { proveedor: SupplierAccount; onClose: () => void }) {
  const cuentas = useFinancialAccounts();
  const { paySupplier, issueInstrument } = useTreasuryMutations();
  const [metodo, setMetodo] = useState<SupplierPaymentMethod | InstrumentType>('TRANSFER');
  const [monto, setMonto] = useState('');
  const [fecha, setFecha] = useState(getTodayDate());
  const [cuentaId, setCuentaId] = useState('');
  const [numero, setNumero] = useState('');
  const [vencimiento, setVencimiento] = useState(getTodayDate());
  const [notas, setNotas] = useState('');
  const [clave] = useState(() => crypto.randomUUID());   // idempotency: one per opened form
  const esInstrumento = (INSTRUMENT_TYPES as readonly string[]).includes(metodo);
  const mutacion = esInstrumento ? issueInstrument : paySupplier;
  const esMp = useEsCuentaMp(cuentaId);
  // 0156 (owner 2026-12-09): with Mercado Pago the payment is loaded now (amount, date) and linked to its movement later, from «Por revisar»
  const { registrar: registrarMp } = useSupplierPaymentMpMutations();
  const mutacionFinal = esMp && !esInstrumento ? registrarMp : mutacion;
  // owner 2026-12-07: money that leaves a bank brings its debits/credits tax pre-filled (a cheque / eCheq pays it when it is debited)
  const imp = useImpuestoDebCred(Number(monto), esInstrumento || esMp ? null : (cuentas.data ?? []).find((a) => a.id === cuentaId)?.account_type);
  const puede = (esMp ? !esInstrumento && Number(monto) > 0 && fecha !== ''
    : Number(monto) > 0 && cuentaId !== '' && fecha !== '' && (!esInstrumento || (numero.trim() !== '' && vencimiento !== ''))) && imp.valido;

  function guardar() {
    if (imp.pagoRegistrado) { imp.reintentar(); return; }
    if (esMp) {
      if (!esInstrumento) registrarMp.mutate({ supplierId: proveedor.supplier_id, amount: Number(monto), date: fecha, idempotencyKey: `PAG-MP-${clave}`, reason: notas }, { onSuccess: onClose });
      return;
    }
    if (esInstrumento) {
      issueInstrument.mutate({
        supplierId: proveedor.supplier_id, type: metodo as InstrumentType, chequeNumber: numero.trim(), amount: Number(monto), maturityDate: vencimiento,
        issuedDate: fecha, bankAccountId: cuentaId, externalRef: `EMI-${clave}`, reason: notas,
      }, { onSuccess: onClose });
    } else {
      paySupplier.mutate({
        supplierId: proveedor.supplier_id, amount: Number(monto), effectiveDate: fecha, method: metodo as SupplierPaymentMethod, accountId: cuentaId,
        externalRef: `PAG-${clave}`, reason: notas,
      }, { onSuccess: (x) => imp.despues({ accountId: cuentaId, date: fecha, reason: `Impuesto débitos y créditos — pago a ${proveedor.nombre}`,
        relatedOperationId: Number(x.financial_operation_id) }, onClose) });
    }
  }

  return (
    <Modal titulo={`${proveedor.balance > 0 ? 'Pagar a' : 'Anticipo a'} ${proveedor.nombre}`} onClose={onClose} onSubmit={guardar} puedeGuardar={puede} guardando={mutacionFinal.isPending || imp.pendiente}
      error={mutacionFinal.error ?? imp.error} textoGuardar={esInstrumento ? 'Emitir' : 'Registrar pago'}>
      <p className="text-sm text-gray-600">
        {proveedor.balance > 0 ? <>Deuda actual: <span className="font-bold text-red-600">{formatoPesos(proveedor.balance)}</span></>
          : proveedor.balance < 0 ? <>Saldo a favor actual: <span className="font-bold text-green-700">{formatoPesos(-proveedor.balance)}</span></> : 'Sin deuda.'}
      </p>
      {Number(monto) > Math.max(proveedor.balance, 0) && (
        <p className="text-xs bg-green-50 border border-green-200 text-green-900 rounded p-2">
          {proveedor.balance > 0 ? `Excede la deuda en ${formatoPesos(Number(monto) - proveedor.balance)}: ese excedente` : 'Todo el importe'} queda como saldo a favor
          (anticipo) del proveedor. No es un gasto: se descuenta de sus próximas compras.
        </p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {[...SUPPLIER_PAYMENT_METHODS, ...INSTRUMENT_TYPES].map((m) => (
          <button key={m} type="button" onClick={() => setMetodo(m)}
            className={`px-2 py-2 rounded-lg text-sm font-medium ${metodo === m ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700 hover:bg-stone-200'}`}>
            {METODO[m]}
          </button>
        ))}
      </div>
      <label className={etiqueta}>{esInstrumento ? 'Cuenta de emisión (se debita al cobrarse)' : 'Cuenta de la que sale el dinero'}
        <select value={cuentaId} onChange={(e) => setCuentaId(e.target.value)} className={campo}>
          <option value="">Elegir cuenta…</option>
          {(cuentas.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
      </label>
      {esMp && esInstrumento && <BloqueoMp />}
      {esMp && !esInstrumento && (
        <p className="text-xs bg-sky-50 border border-sky-200 text-sky-900 rounded p-2">
          La deuda baja ahora. La plata de Mercado Pago se mueve cuando llegue el movimiento: ese día aparece en <b>Por revisar</b> para confirmarlo con un toque.
        </p>
      )}
      {!(esMp && esInstrumento) && <>
      <label className={etiqueta}>Monto
        <NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
      </label>
      <label className={etiqueta}>{esInstrumento ? 'Fecha de emisión' : 'Fecha del pago'}
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      {esInstrumento && (
        <>
          <label className={etiqueta}>Número de {METODO[metodo]}
            <input type="text" value={numero} onChange={(e) => setNumero(e.target.value)} className={campo} />
          </label>
          <label className={etiqueta}>Fecha de pago
            <FechaInput value={vencimiento} onChange={(e) => setVencimiento(e.target.value)} className={campo} />
          </label>
        </>
      )}
      <ImpuestoDebCredCampo imp={imp} />
      </>}
      <label className={etiqueta}>Notas (opcional)
        <input type="text" value={notas} onChange={(e) => setNotas(e.target.value)} className={campo} />
      </label>
    </Modal>
  );
}
