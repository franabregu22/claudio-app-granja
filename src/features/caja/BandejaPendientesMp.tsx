import { useState } from 'react';
import { Check } from 'lucide-react';
import { defaultNatureOf, selectableGroups, selectableSubcategories, socios } from '../../target/expenseCategories';
import { errorMessage } from '../../target/messages';
import { isMercadoPagoAccount, type MpPayoutMatch } from '../../target/mpActivity';
import { NATURALEZA_LABEL, type OperationNature } from '../../target/operations';
import { mandatoryPending, PENDING_KIND_LABEL, type MpWhatsappNote, type PendingRow } from '../../target/pendingClassification';
import { gastosParaSalida, type PurchaseMpLinkRow } from '../../target/purchaseMpLink';
import { pagosQueCoinciden, type SupplierPaymentMpRow } from '../../target/supplierPaymentMp';
import { EsperandoMovimiento } from './EsperandoMp';
import { cuotasParaPagarConSalida, etiquetaPagoMp, pagosDeGastoParaSalida, type ExpensePaymentMpCandidate, type ExpensePaymentMpRow } from '../../target/expensePayableMp';
import { etiquetaFila } from '../../target/paymentPlan';
import { usePayablesDue } from './usePaymentPlan';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos, formatoPesosCentavos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { Comprobantes } from './Comprobantes';
import { Paginador, RevisionTecnicaMp } from './PendientesClasificar';
import { useDocumentLinks } from './useInvoicePayments';
import {
  useClassifyMp, useConfirmPayoutTransfer, useMpPayoutMatches, useMpWhatsappNotes, usePendingPage, usePendingSummary, usePurchaseMpLinks, useSettlePurchaseMp,
  useExpensePaymentMpMutations, useExpensePaymentsMp, useMpReserveMutations, useSupplierPaymentMpMutations, useSupplierPaymentsMp,
} from './useMpActivity';
import { useSetWithdrawalSocio } from './useOperations';
import { useExpenseCategories, useExpenseGroups, useLedgerBalances, useSuppliers } from './useTreasury';

/**
 * Owner 2026-11-20 — Caja → Movimientos → Por resolver → Pendientes de clasificar, as a tray: ONE card per Mercado Pago outflow still to
 * classify, and ONE question, «¿Qué fue este pago?». The options are only the ones that apply to that payment:
 *   · «Es un gasto ya cargado» — an expense recorded as paid with Mercado Pago (e.g. from WhatsApp) for this same amount: one click links it
 *     (settle_purchase_mp: only the payment side, no second expense); it is listed first, never chosen automatically;
 *   · «Un gasto nuevo» — subcategory, concept, nature and an optional supplier (EXPENSE / CASUAL_PURCHASE); when an expense of this amount is
 *     already recorded the button itself says it is ANOTHER expense (the explicit confirmation of Lote 4: warn, never block);
 *   · «Pago de deuda a un proveedor» (suppliers with a balance), «Retiro de un socio» (0133), «Transferencia a <cuenta propia>» (0087, a
 *     payout whose destination IS that account — then it is the only option).
 *   · 0156 «Es el pago que ya cargaste a <proveedor>» — a supplier payment loaded with Mercado Pago whose candidates include this
 *     outflow: one click confirms it (settle_supplier_payment_mp: only the money side, the debt already went down).
 *   · 0167 «Es el pago que ya cargaste: Cuota n/N · <gasto>» — a pending expense / cuota paid with Mercado Pago from «Registrar pago»
 *     whose candidates include this outflow (its date ±1 day): suggested in green when it is up to $1 apart; the others are listed with
 *     their difference. Linking pays it with this outflow (settle_expense_payable_mp): the cuota takes the real amount and the total
 *     moves with it; the debits/credits tax and the fees are booked apart.
 *   · 0174 «Pasé plata a la reserva» — an outbound payment that moved money to the Mercado Pago reserve: a transfer Mercado Pago →
 *     «Mercado Pago – Reserva», not an expense (mp_reserve_deposit_to_reserve).
 *   · owner 2026-12-18 «Pago de una cuota» — an open cuota / pending expense without supplier that was NOT loaded before: chosen from the
 *     list of what is pending, it is loaded and linked to this outflow in one step (register + settle of 0167; same rules).
 * Owner 2026-12-09 («Por revisar» única): plain words (no clasificar / vincular / conciliar); what waits for its movement — expenses and
 * supplier payments — is one folded list whose only action is «Anular, era un duplicado» (EsperandoMp).
 * Nothing here moves money: the outflow is already in the balance; amount, date and account are resolved by the server.
 * Historical outflows (before the cutover) have no action yet; they are only counted.
 */
type Opcion = { tipo: 'VINCULAR'; gasto: PurchaseMpLinkRow } | { tipo: 'PAGO'; pago: SupplierPaymentMpRow } | { tipo: 'NUEVO' } | { tipo: 'PROVEEDOR' }
  | { tipo: 'RETIRO' } | { tipo: 'RESERVA' } | { tipo: 'TRANSFERENCIA' } | { tipo: 'CUOTA_NUEVA' } | { tipo: 'CUOTA'; pago: ExpensePaymentMpRow; candidato: ExpensePaymentMpCandidate };
const claveOpcion = (o: Opcion) => (o.tipo === 'VINCULAR' ? `V:${o.gasto.purchase_root_id}` : o.tipo === 'PAGO' || o.tipo === 'CUOTA' ? `${o.tipo === 'PAGO' ? 'P' : 'C'}:${o.pago.payment_id}` : o.tipo);

const CAMPO = 'w-full border border-[#E4DCC8] rounded-md px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-500';
const ETIQUETA = 'block text-xs font-medium text-[#6B5D45] mb-1';
const hora = (ts: string | null) => (ts ? new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Argentina/Buenos_Aires' }) : '');

export function BandejaPendientesMp() {
  const [pagina, setPagina] = useState(0);
  const q = usePendingPage('current', pagina);
  const resumen = usePendingSummary();
  const filas = q.data?.rows ?? [];
  const ids = filas.map((r) => r.source_id);
  const notas = useMpWhatsappNotes(ids);
  const docs = useDocumentLinks('MP_PENDING_OUTFLOW', ids);
  const gastosMp = usePurchaseMpLinks();
  const cuentas = useFinancialAccounts();
  const mpId = (cuentas.data ?? []).find((a) => isMercadoPagoAccount(a))?.id ?? '';
  const coincidencias = useMpPayoutMatches(filas.some((r) => r.kind === 'PAYOUT') ? mpId : '');
  const historicos = resumen.data ? mandatoryPending(resumen.data).historical : 0;
  const pagosMp = useSupplierPaymentsMp();
  const esperando = (gastosMp.data ?? []).filter((g) => g.status === 'PENDIENTE_VINCULACION_MP' && (g.candidates ?? []).length === 0);
  const pagosEsperando = (pagosMp.data ?? []).filter((p) => p.status === 'PENDIENTE_VINCULACION_MP' && (p.candidates ?? []).length === 0);
  // 0167: a pending expense / cuota paid with Mercado Pago: waiting while no outflow of its date is the same amount (the others are offered with their difference)
  const pagosGastoMp = useExpensePaymentsMp();
  const cuotasEsperando = (pagosGastoMp.data ?? []).filter((p) => p.status === 'PENDIENTE_VINCULACION_MP' && !(p.candidates ?? []).some((c) => c.suggested));
  return (
    <section className="space-y-3" aria-label="Salidas de Mercado Pago por revisar">
      <div>
        <p className="text-base font-semibold text-[#2C2419]">Salió plata de Mercado Pago: ¿qué fue?{q.data ? ` (${q.data.total})` : ''}</p>
        <p className="text-sm text-[#6B5D45]">Para cada salida, tocá lo que fue. La plata ya está descontada del saldo: esto solo dice en qué se usó.
          Si ya lo habías cargado, aparece primero en verde.</p>
      </div>
      {q.isLoading ? <p className="text-sm text-gray-500">Cargando salidas...</p>
        : q.error ? <p className="text-sm text-red-700">{errorMessage(q.error)}</p>
          : filas.length === 0 ? <p className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg p-3">No hay nada por revisar en Mercado Pago.</p> : (
            <ul className="space-y-3">
              {filas.map((r) => (
                <TarjetaPagoMp key={r.pending_key} r={r} nota={notas.data?.get(r.source_id)} docs={docs.data?.get(r.source_id)}
                  gastos={gastosParaSalida(gastosMp.data ?? [], r.source_id)} pagos={pagosQueCoinciden(pagosMp.data ?? [], r.source_id)}
                  cuotas={pagosDeGastoParaSalida(pagosGastoMp.data ?? [], r.source_id)}
                  destino={coincidencias.data?.get(r.source_id)} buscandoDestino={coincidencias.isLoading} />
              ))}
            </ul>
          )}
      {q.data && q.data.total > q.data.pageSize && <Paginador pagina={pagina} paginas={Math.ceil(q.data.total / q.data.pageSize)} total={q.data.total} onCambiar={setPagina} />}
      <EsperandoMovimiento gastos={esperando} pagos={pagosEsperando} cuotas={cuotasEsperando} />
      {historicos > 0 && <p className="text-xs text-[#8A7A5C]">Además hay {historicos} salida(s) anteriores al corte del 01/12: no hace falta revisarlas (si querés, doble clic en su fila de Todas las operaciones).</p>}
      <RevisionTecnicaMp />
    </section>
  );
}

/** Owner 2026-12-17: the amount loaded is shown against the movement's, also when it matches (green), with the rounding if any. */
export const coincide = (cargado: number, movimiento: number) => {
  const d = Math.round((cargado - movimiento) * 100) / 100;
  return Math.abs(d) < 0.005 ? 'Coincide con el movimiento' : `Difiere ${formatoPesosCentavos(Math.abs(d))} del movimiento (redondeo)`;
};
const descripcionGasto = (g: PurchaseMpLinkRow) => [g.origin_code, g.concept ?? 'Gasto', g.category_name, formatearFechaLocal(g.economic_date)].filter(Boolean).join(' · ');

function TarjetaPagoMp({ r, nota, docs, gastos, pagos, cuotas, destino, buscandoDestino }: {
  r: PendingRow; nota: MpWhatsappNote | undefined; docs: Parameters<typeof Comprobantes>[0]['docs']; gastos: PurchaseMpLinkRow[]; pagos: SupplierPaymentMpRow[];
  cuotas: { pago: ExpensePaymentMpRow; candidato: ExpensePaymentMpCandidate }[];
  destino: MpPayoutMatch | undefined; buscandoDestino: boolean;
}) {
  const [elegida, setElegida] = useState<string | null>(null);
  const propia = r.kind === 'PAYOUT' && destino?.match_status === 'OWN_ACCOUNT_EXACT' && destino.matched_account_name ? destino.matched_account_name : null;
  const clasificable = r.kind === 'OUTBOUND' || (r.kind === 'PAYOUT' && destino?.match_status === 'NO_OWN_ACCOUNT_MATCH');
  const opciones: { o: Opcion; titulo: string; detalle?: string; sugerida?: boolean }[] = propia
    ? [{ o: { tipo: 'TRANSFERENCIA' }, titulo: `Transferencia a ${propia}`, detalle: 'El destino es esa cuenta propia', sugerida: true }]
    : clasificable ? [
      ...gastos.map((g) => ({ o: { tipo: 'VINCULAR', gasto: g } as Opcion, titulo: `Es el gasto que ya cargaste: ${descripcionGasto(g)} · ${formatoPesosCentavos(g.amount_total)}`,
        detalle: `${coincide(g.amount_total, Math.abs(r.economic_amount))} · no se carga otro gasto`, sugerida: true })),
      ...pagos.map((p) => ({ o: { tipo: 'PAGO', pago: p } as Opcion, titulo: `Es el pago que ya cargaste a ${p.supplier_name} · ${formatearFechaLocal(p.payment_date)} · ${formatoPesosCentavos(p.amount)}`,
        detalle: `${coincide(p.amount, Math.abs(r.economic_amount))} · la deuda ya bajó: solo se confirma`, sugerida: true })),
      ...cuotas.map(({ pago, candidato }) => ({ o: { tipo: 'CUOTA', pago, candidato } as Opcion,
        titulo: `Es el pago que ya cargaste: ${etiquetaPagoMp(pago)} · ${formatearFechaLocal(pago.payment_date)} · ${formatoPesosCentavos(pago.amount)}`,
        detalle: candidato.suggested ? `${coincide(pago.amount, Math.abs(r.economic_amount))} · se vincula, no se carga otro gasto`
          : `Diferencia ${candidato.difference > 0 ? '+' : '−'} ${formatoPesos(Math.abs(candidato.difference))}: ${pago.item_seq !== null ? 'la cuota' : 'el gasto'} toma el importe real`,
        sugerida: candidato.suggested })),
      { o: { tipo: 'NUEVO' }, titulo: gastos.length || pagos.length || cuotas.some((c) => c.candidato.suggested) ? 'Es otro gasto, nuevo' : 'Un gasto' },
      { o: { tipo: 'CUOTA_NUEVA' }, titulo: 'Pago de una cuota o deuda sin proveedor', detalle: 'Plan de pagos o gasto a pagar' },
      { o: { tipo: 'PROVEEDOR' }, titulo: 'Pago de deuda a un proveedor' },
      { o: { tipo: 'RETIRO' }, titulo: 'Retiro de un socio' },
      ...(r.kind === 'OUTBOUND' ? [{ o: { tipo: 'RESERVA' } as Opcion, titulo: 'Pasé plata a la reserva', detalle: 'Queda en «Mercado Pago – Reserva»: no es un gasto' }] : []),
    ] : [];
  const actual = opciones.find((x) => claveOpcion(x.o) === elegida)?.o ?? null;
  return (
    <li className="bg-white rounded-xl border border-[#E4DCC8] shadow-sm overflow-hidden">
      <div className="px-4 py-3 flex flex-wrap items-start justify-between gap-2 border-b border-[#EFE8D6]">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#2C2419]">{PENDING_KIND_LABEL[r.kind]} de Mercado Pago</p>
          <p className="text-xs text-[#8A7A5C]">{formatearFechaLocal(r.business_date)} {hora(r.occurred_at)} · Nº {r.source_id}</p>
          {nota && <p className="text-xs text-[#2C5E3A] mt-0.5">Dicho por WhatsApp ({nota.draft_short_code}): {nota.concept}</p>}
          {docs && docs.length > 0 && <div className="mt-1"><Comprobantes docs={docs} compacto /></div>}
        </div>
        <div className="text-right">
          <p className="text-lg font-bold text-red-800">− {formatoPesos(Math.abs(r.amount))}</p>
          {r.charges_amount !== 0 && <p className="text-xs text-[#8A7A5C]">{formatoPesos(r.economic_amount)} + {formatoPesos(Math.abs(r.charges_amount))} de impuesto</p>}
        </div>
      </div>
      <div className="px-4 py-3 space-y-3">
        {opciones.length === 0 ? (
          <p className="text-sm text-[#8A7A5C]">{buscandoDestino ? 'Buscando el destino del retiro…' : 'El reporte informó destinos distintos para este retiro: hay que revisarlo antes de clasificarlo.'}</p>
        ) : (
          <>
            <p className="text-sm font-medium text-[#3D3424]">¿Qué fue este pago?</p>
            <div role="radiogroup" aria-label={`Qué fue el pago ${r.source_id}`} className="grid gap-2 sm:grid-cols-2">
              {opciones.map(({ o, titulo, detalle, sugerida }) => {
                const k = claveOpcion(o); const si = k === elegida;
                return (
                  <button key={k} type="button" role="radio" aria-checked={si} onClick={() => setElegida(si ? null : k)}
                    className={`text-left rounded-lg border px-3 py-2 text-sm transition flex gap-2 items-start ${si ? 'border-amber-600 ring-1 ring-amber-600 bg-amber-50'
                      : sugerida ? 'border-emerald-300 bg-emerald-50/60 hover:border-emerald-500' : 'border-[#E4DCC8] hover:border-amber-400'} ${sugerida ? 'sm:col-span-2' : ''}`}>
                    <span className={`mt-0.5 w-4 h-4 shrink-0 rounded-full border flex items-center justify-center ${si ? 'bg-amber-600 border-amber-600 text-white' : 'border-[#BFB39A] bg-white'}`}>
                      {si && <Check className="w-3 h-3" aria-hidden />}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-medium text-[#2C2419]">{titulo}</span>
                      {detalle && <span className="block text-xs text-[#6B5D45]">{detalle}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            {actual && <Formulario key={elegida ?? ''} r={r} o={actual} conceptoInicial={nota?.concept ?? ''} hayGastoCargado={gastos.length + pagos.length + cuotas.filter((c) => c.candidato.suggested).length > 0} />}
          </>
        )}
      </div>
    </li>
  );
}

const BOTON = 'text-sm px-4 py-1.5 rounded-lg bg-[#A8552E] text-white font-medium hover:bg-[#8F4626] disabled:opacity-50';

/** The few fields of the chosen option and its one button. */
function Formulario({ r, o, conceptoInicial, hayGastoCargado }: { r: PendingRow; o: Opcion; conceptoInicial: string; hayGastoCargado: boolean }) {
  const grupos = useExpenseGroups();
  const subs = useExpenseCategories();
  const proveedores = useSuppliers();
  const saldos = useLedgerBalances('SUPPLIER');
  const { outflow } = useClassifyMp();
  const vincular = useSettlePurchaseMp();
  const { vincular: vincularPago } = useSupplierPaymentMpMutations();
  const { vincular: vincularCuota, registrar: registrarCuota, anular: anularCuota } = useExpensePaymentMpMutations();
  const pendientes = usePayablesDue();
  const pagosGastoMp = useExpensePaymentsMp();
  const [cuotaElegida, setCuotaElegida] = useState('');
  const [intento, setIntento] = useState(0);   // a failed link is annulled: the retry is a new payment
  const transferir = useConfirmPayoutTransfer();
  const { depositar } = useMpReserveMutations();
  const setSocio = useSetWithdrawalSocio();
  const [clave] = useState(() => `PURCHASE-MP-${crypto.randomUUID()}`);   // idempotency of the link: one per opened form
  const [sub, setSub] = useState('');
  const [concepto, setConcepto] = useState(conceptoInicial);
  const [naturaleza, setNaturaleza] = useState<OperationNature>('OPERATING');
  const [proveedor, setProveedor] = useState('');
  const [comercio, setComercio] = useState('');
  const [socio, setSocio_] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [ocupado, setOcupado] = useState(false);
  const g = grupos.data ?? []; const s = subs.data ?? [];
  const saldo = (id: string) => (saldos.data ?? []).find((x) => x.entity_id === id)?.balance ?? 0;
  const conDeuda = (proveedores.data ?? []).filter((p) => saldo(p.id) > 0);

  const correr = async (accion: () => Promise<unknown>) => {
    setOcupado(true); setError(null);
    try { await accion(); } catch (e) { setError(e); } finally { setOcupado(false); }
  };
  let campos: React.ReactNode = null;
  let listo = true;
  let texto = 'Guardar';
  let accion: () => Promise<unknown> = async () => undefined;

  if (o.tipo === 'VINCULAR') {
    texto = 'Vincular';
    const fechaPago = r.business_date;
    campos = (
      <p className="text-xs text-[#6B5D45]">
        El gasto ya figura en resultados{o.gasto.fiscal_document_id ? ' (con su factura e IVA)' : ''}: vincularlo solo registra que se pagó con este movimiento.
        {o.gasto.economic_date !== fechaPago ? ` El gasto conserva su fecha (${formatearFechaLocal(o.gasto.economic_date)}); el pago queda con la del movimiento (${formatearFechaLocal(fechaPago)}).` : ''}
      </p>
    );
    accion = () => vincular.mutateAsync({ purchaseId: o.gasto.purchase_id, sourceId: r.source_id, idempotencyKey: clave, reason: 'Vinculación desde Pendientes de clasificar' });
  } else if (o.tipo === 'PAGO') {
    texto = 'Confirmar pago';
    campos = (
      <p className="text-xs text-[#6B5D45]">
        La deuda con {o.pago.supplier_name} ya bajó cuando cargaste el pago: confirmarlo solo registra que salió de Mercado Pago con este movimiento
        {o.pago.payment_date !== r.business_date ? ` (el pago queda con la fecha del movimiento, ${formatearFechaLocal(r.business_date)})` : ''}.
      </p>
    );
    accion = () => vincularPago.mutateAsync({ paymentId: o.pago.payment_id, sourceId: r.source_id, idempotencyKey: `SUPPLIER-MP-${clave}` });
  } else if (o.tipo === 'CUOTA') {
    texto = 'Vincular';
    const d = o.candidato.difference;
    const que = o.pago.item_seq !== null ? `la cuota ${o.pago.item_seq}` : 'el gasto';
    campos = (
      <p className="text-xs text-[#6B5D45]">
        {Math.abs(d) < 0.005
          ? `Vincularlo registra que ${que} se pagó con este movimiento.`
          : `El movimiento es de ${formatoPesos(Math.abs(r.economic_amount))} y cargaste ${formatoPesos(o.pago.amount)}: ${que} pasa a ${formatoPesos(Math.abs(r.economic_amount))} y el total del gasto ${d > 0 ? 'sube' : 'baja'} ${formatoPesos(Math.abs(d))} (las demás cuotas no cambian).`}
        {r.charges_amount !== 0 ? ` El impuesto al débito y crédito (${formatoPesos(Math.abs(r.charges_amount))}) se registra aparte.` : ''}
        {o.pago.payment_date !== r.business_date ? ` El pago queda con la fecha del movimiento (${formatearFechaLocal(r.business_date)}).` : ''}
      </p>
    );
    accion = () => vincularCuota.mutateAsync({ paymentId: o.pago.payment_id, sourceId: r.source_id, idempotencyKey: `EXPENSE-MP-${clave}` });
  } else if (o.tipo === 'CUOTA_NUEVA') {
    texto = 'Pagar con este movimiento';
    const monto = Math.abs(r.economic_amount);
    const lista = cuotasParaPagarConSalida(pendientes.data ?? [], pagosGastoMp.data ?? [], monto);
    const c = lista.find((x) => x.fila.row_key === cuotaElegida) ?? null;
    listo = !!c && c.admitida;
    const que = c?.fila.row_kind === 'CUOTA' ? `la cuota ${c.fila.seq}` : 'el gasto';
    campos = pendientes.isLoading || pagosGastoMp.isLoading ? <p className="text-xs text-[#8A7A5C]">Cargando lo pendiente…</p>
      : lista.length === 0 ? <p className="text-xs text-[#8A7A5C]">No hay cuotas ni gastos sin proveedor pendientes de pago. Si es una deuda con un proveedor, elegí «Pago de deuda a un proveedor».</p> : (
        <div className="space-y-2">
          <label className="block max-w-xl"><span className={ETIQUETA}>¿Qué cuota o gasto pagó?</span>
            <select className={CAMPO} value={cuotaElegida} aria-label="Cuota o gasto pagado" onChange={(e) => setCuotaElegida(e.target.value)}>
              <option value="">Elegí…</option>
              {lista.map((x) => (
                <option key={x.fila.row_key} value={x.fila.row_key} disabled={!x.admitida}>
                  {[x.fila.concept ?? 'Gasto', etiquetaFila(x.fila), x.fila.due_date ? `vence ${formatearFechaLocal(x.fila.due_date)}` : null, `falta ${formatoPesos(x.abierto)}`].filter(Boolean).join(' · ')}
                  {!x.admitida ? ' (el pago la supera en más del 10 %)' : Math.abs(x.diferencia) < 0.005 ? ' · coincide' : ''}
                </option>
              ))}
            </select>
          </label>
          {c && (
            <p className="text-xs text-[#6B5D45]">
              {Math.abs(c.diferencia) < 0.005 ? `Se registra que ${que} se pagó con este movimiento.`
                : c.diferencia > 0 ? `El movimiento es de ${formatoPesos(monto)} y faltaban ${formatoPesos(c.abierto)}: ${que} pasa a ${formatoPesos(monto)} y el total del gasto sube ${formatoPesos(c.diferencia)} (las demás cuotas no cambian).`
                  : `Pago parcial: el movimiento es de ${formatoPesos(monto)} y faltaban ${formatoPesos(c.abierto)}; en ${que} quedan ${formatoPesos(-c.diferencia)} por pagar.`}
              {r.charges_amount !== 0 ? ` El impuesto al débito y crédito (${formatoPesos(Math.abs(r.charges_amount))}) se registra aparte.` : ''}
              {' '}El pago queda con la fecha del movimiento ({formatearFechaLocal(r.business_date)}).
            </p>
          )}
          {lista.some((x) => !x.admitida) && <p className="text-xs text-[#8A7A5C]">Las que el pago supera en más del 10 % no se pueden elegir: si la cuota tenía otro importe, corregila primero con el lápiz en Cuentas a pagar.</p>}
        </div>
      );
    // load the payment for what this outflow covers (at most what is open) and link it now; a retry replays both by their keys
    accion = async () => {
      if (!c) return;
      const reg = await registrarCuota.mutateAsync({ purchaseRootId: c.fila.purchase_root_id!, itemId: c.fila.row_kind === 'CUOTA' ? c.fila.item_id : null,
        amount: c.registrar, date: r.business_date, idempotencyKey: `EXPENSE-MP-REG-${intento}-${clave}`, reason: `Pagado desde Por revisar (operación ${r.source_id})` });
      try {
        await vincularCuota.mutateAsync({ paymentId: reg.payment_id, sourceId: r.source_id, idempotencyKey: `EXPENSE-MP-${intento}-${clave}` });
      } catch (e) {   // not linked: the payment just loaded does not stay waiting (if it did link after all, the annulment is refused)
        await anularCuota.mutateAsync({ paymentId: reg.payment_id, reason: 'No se pudo vincular desde Por revisar', idempotencyKey: `EXPENSE-MP-ANUL-${intento}-${clave}` }).catch(() => undefined);
        setIntento((i) => i + 1);
        throw e;
      }
    };
  } else if (o.tipo === 'NUEVO') {
    texto = hayGastoCargado ? 'Registrar como otro gasto' : 'Registrar gasto';
    listo = sub !== '' && concepto.trim() !== '';
    campos = (
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0"><span className={ETIQUETA}>Categoría</span>
          <select className={CAMPO} value={sub} aria-label="Categoría del gasto" onChange={(e) => {
            const v = e.target.value; setSub(v);
            if (v) { setNaturaleza(defaultNatureOf(s, v)); if (concepto.trim() === '') setConcepto(s.find((x) => x.id === v)?.nombre ?? ''); }
          }}>
            <option value="">Elegí…</option>
            {selectableGroups(g, s).map((grupo) => (
              <optgroup key={grupo.id} label={grupo.nombre}>
                {selectableSubcategories(g, s, grupo.id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="min-w-0"><span className={ETIQUETA}>Concepto</span>
          <input className={CAMPO} value={concepto} maxLength={100} placeholder="Ej.: flete de alimento" onChange={(e) => setConcepto(e.target.value)} />
        </label>
        <label className="min-w-0"><span className={ETIQUETA}>Proveedor (opcional)</span>
          <select className={CAMPO} value={proveedor} onChange={(e) => setProveedor(e.target.value)}>
            <option value="">Sin proveedor</option>
            {(proveedores.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </select>
        </label>
        {proveedor === '' && (
          <label className="min-w-0"><span className={ETIQUETA}>Comercio (opcional)</span>
            <input className={CAMPO} value={comercio} maxLength={120} placeholder="Ej.: estación de servicio" aria-label="Comercio / nombre (opcional)" onChange={(e) => setComercio(e.target.value)} />
          </label>
        )}
        <label className="min-w-0"><span className={ETIQUETA}>Naturaleza</span>
          <select className={CAMPO} value={naturaleza} onChange={(e) => setNaturaleza(e.target.value as OperationNature)}>
            {(Object.keys(NATURALEZA_LABEL) as OperationNature[]).map((n) => <option key={n} value={n}>{NATURALEZA_LABEL[n]}</option>)}
          </select>
        </label>
        {hayGastoCargado && <p className="sm:col-span-2 text-xs text-amber-800">Ya hay un gasto cargado por este importe (arriba). Elegí esta opción solo si es un gasto distinto.</p>}
      </div>
    );
    accion = () => outflow.mutateAsync(proveedor
      ? { sourceId: r.source_id, classification: 'EXPENSE', supplierId: proveedor, expenseCategoryId: sub, nature: naturaleza, concept: concepto.trim() }
      : { sourceId: r.source_id, classification: 'CASUAL_PURCHASE', expenseCategoryId: sub, nature: naturaleza, concept: concepto.trim(), counterpartyName: comercio.trim() || null });
  } else if (o.tipo === 'PROVEEDOR') {
    texto = 'Registrar pago';
    listo = proveedor !== '';
    campos = conDeuda.length === 0 ? <p className="text-xs text-[#8A7A5C]">Ningún proveedor tiene deuda pendiente. Si es una compra, elegí «Un gasto».</p> : (
      <label className="block max-w-md"><span className={ETIQUETA}>Proveedor</span>
        <select className={CAMPO} value={proveedor} onChange={(e) => setProveedor(e.target.value)}>
          <option value="">Elegí…</option>
          {conDeuda.map((p) => <option key={p.id} value={p.id}>{p.nombre} · debe {formatoPesos(saldo(p.id))}</option>)}
        </select>
      </label>
    );
    accion = () => outflow.mutateAsync({ sourceId: r.source_id, classification: 'SUPPLIER_PAYMENT', supplierId: proveedor });
  } else if (o.tipo === 'RETIRO') {
    texto = 'Registrar retiro';
    campos = (
      <label className="block max-w-md"><span className={ETIQUETA}>Socio</span>
        <select className={CAMPO} value={socio} onChange={(e) => setSocio_(e.target.value)}>
          <option value="">Sin socio (se elige después)</option>
          {socios(g, s).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
        </select>
      </label>
    );
    // 0133: the withdrawal, then its socio (if the second call fails the withdrawal stays and its socio is chosen from its row)
    accion = async () => {
      const res = await outflow.mutateAsync({ sourceId: r.source_id, classification: 'OWNER_WITHDRAWAL' });
      if (socio) await setSocio.mutateAsync({ operationId: res.financial_operation_id, socioId: socio });
    };
  } else if (o.tipo === 'RESERVA') {
    texto = 'Pasar a la reserva';
    campos = (
      <p className="text-xs text-[#6B5D45]">
        Se registra como una transferencia de Mercado Pago a «Mercado Pago – Reserva»: no es un gasto. Cuando la plata vuelva,
        registralo en Caja → Reserva MP → «Volvió de la reserva»; lo que vuelva de más es el rendimiento.
      </p>
    );
    accion = () => depositar.mutateAsync(r.source_id);
  } else {
    texto = 'Confirmar transferencia';
    campos = <p className="text-xs text-[#6B5D45]">Se registra como una transferencia entre tus cuentas: no es un gasto.</p>;
    accion = () => transferir.mutateAsync(r.source_id);
  }
  return (
    <div className="rounded-lg bg-[#FAF6EE] border border-[#EFE8D6] p-3 space-y-3">
      {campos}
      <div className="flex items-center gap-3">
        <button type="button" className={BOTON} disabled={!listo || ocupado} onClick={() => { void correr(accion); }}>{ocupado ? 'Guardando…' : texto}</button>
        {error ? <p className="text-xs text-red-700">{errorMessage(error)}</p> : null}
      </div>
    </div>
  );
}
