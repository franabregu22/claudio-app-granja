import { Lock } from 'lucide-react';
import { useRef, useState } from 'react';
import { defaultNatureOf, selectableGroups, selectableSubcategories, socios } from '../../target/expenseCategories';
import { useSetContributionSocio, useSetWithdrawalSocio } from './useOperations';
import { reglasDeCompra, type VinculosGasto } from '../../target/expenses';
import { errorMessage } from '../../target/messages';
import type { OperationRow } from '../../target/operations';
import type { MovementRow } from '../../target/movementHistory';
import type { PurchaseRow } from '../../target/treasury';
import { NumeroInput } from '../../components/NumeroInput';
import { MP_CORTE } from '../../target/cashOpening';
import { NATURALEZA_LABEL, type OperationNature } from '../../target/operations';
import { useClassifyMp, useConfirmPayoutTransfer, useMpPayoutMatches, usePayPendingExpenseMp } from './useMpActivity';
import { usePayablesDue } from './usePaymentPlan';
import type { PayableDueRow } from '../../target/paymentPlan';
import { formatoPesos } from '../pedidos/helpers';
import { useGastoItems, vinculosDe } from './Gastos';
import { useEtiquetaMutations, useEtiquetas, useEtiquetasDeGastos } from './useEtiquetas';
import { useCambiarFechaPago, useEditarGastoPagado, useRectifyExpense } from './useExpenses';
import { useCobroDeFila, useRectificarCobroEnFila, useSetOperationNote } from './useOperations';
import { porQueNoRectificable } from '../../target/customerCollections';
import { claveComentario } from '../../target/operations';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { getTodayDate } from '../../utils/dateUtils';
import { useExpenseCategories, useExpenseGroups, useLedgerBalances, useMovementList, usePurchase, useSuppliers } from './useTreasury';
import { FechaInput } from '../../components/FechaInput';

/**
 * Owner 2026-11-17: an expense is corrected right in its row of Todas las operaciones, like a spreadsheet — a double click on a cell
 * opens it. Each change is the same audited rectification as «Editar» (rectify_purchase_details: a new version, the old one and every
 * field before / after in the history) or the audited tag change (set_purchase_tag). No reason is typed: the backend's required reason
 * is recorded as MOTIVO_TABLA. The same locks as «Editar» apply (paid, linked to Mercado Pago, cheques assigned, fiscal document).
 */
export type CampoFila = 'fecha' | 'fechaPago' | 'concepto' | 'categoria' | 'naturaleza' | 'etiqueta' | 'importe' | 'cuenta' | 'comentario';
export const MOTIVO_TABLA = 'Edición en la tabla';
/** Only an expense row is edited in place; income, transfers, cheques and the automatic Mercado Pago / bank rows are not. */
export const editableEnFila = (r: OperationRow) => r.purchase_id !== null && r.tipo === 'EGRESO' && r.row_kind !== 'CHEQUE';
/** Owner 2026-11-20: a Mercado Pago expense still waiting for its movement (informativo) is edited in its row too — concept, category,
 * nature and tag; its date and amount stay, because they are what its movement is matched by (it is linked in Pendientes de clasificar). */
export const campoEditableEnFila = (r: OperationRow, campo: CampoFila) => editableEnFila(r) && !(r.informativo && (campo === 'fecha' || campo === 'importe'));
/** Owner 2026-11-17: a Mercado Pago outflow still unclassified is classified from its Categoría / Subcategoría cell (a gasto without
 * supplier in the chosen subcategory), a transfer to an own account, a supplier debt payment or a partner withdrawal — one choice. */
export const clasificableEnFila = (r: OperationRow) => r.operation_id !== null && r.tipo === 'EGRESO'
  && (r.clasificacion === 'MP_SIN_CLASIFICAR' || salidaMpAntesDelCorte(r));
/** Owner 2026-11-27: a pending Mercado Pago outflow before the cutover (0140, «Salida MP sin detalle (antes del corte)») is not
 * «Por revisar», but it can still be classified from its row if wanted (the backend never refused it). Its key: the pending
 * outflow's source (mp_source_id, only on a still-provisional outflow) dated before the cutover. */
const salidaMpAntesDelCorte = (r: OperationRow) => !!r.mp_source_id && r.clasificacion === null && r.date !== null && r.date < MP_CORTE;

const SIN_VINCULOS: VinculosGasto = { pendienteSinProveedor: false, mpVinculado: false, asignado: 0, estadoPago: '', comoPagar: '' };
const INPUT = 'w-full min-w-[7rem] border border-amber-500 rounded px-1.5 py-0.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-amber-600';

/** 0133: a partner withdrawal's socio is chosen from its Categoría / Subcategoría cell (0152: an aporte's too). */
export const socioEditableEnFila = (r: OperationRow) => (!!r.retiro || !!r.aporte) && r.operation_id !== null;

/** 0175: a cash / bank collection row is corrected in its Fecha pago / Importe / Cuenta cells (rectify_collection, 0108). */
export const cobroEditableEnFila = (r: OperationRow, campo: CampoFila) => !!r.collection_id && r.tipo === 'INGRESO' && r.estado === 'COMPLETADA'
  && (campo === 'fechaPago' || campo === 'importe' || campo === 'cuenta');
/** 0175: every row with an expense or an operation takes a comment. */
export const comentableEnFila = (r: OperationRow) => claveComentario(r) !== null;

export function EditorCelda({ r, campo, onFin, pagado = false, inicial }: {
  r: OperationRow; campo: CampoFila; onFin: () => void;
  /** 0175: the row is the single cash / bank payment of an expense without supplier: its date / amount go through edit_paid_expense */
  pagado?: boolean;
  /** 0175: the key typed on the selected cell (it replaces the value, like a spreadsheet) */
  inicial?: string;
}) {
  if (campo === 'comentario') return <ComentarioCelda r={r} inicial={inicial} onFin={onFin} />;
  if (cobroEditableEnFila(r, campo)) return <CobroCelda r={r} campo={campo} inicial={inicial} onFin={onFin} />;
  if (campo === 'fechaPago') return <FechaPagoCelda r={r} onFin={onFin} />;
  if (clasificableEnFila(r)) return <ClasificarMpCelda r={r} onFin={onFin} />;
  if (socioEditableEnFila(r) && campo === 'categoria') return <SocioCelda r={r} onFin={onFin} />;
  return <EditorGasto r={r} campo={campo} onFin={onFin} pagado={pagado} inicial={inicial} />;
}

/**
 * 0144 (owner 2026-11-30): «Fecha pago» of an expense paid from the ERP in cash or by transfer, edited in its cell. The backend reverses the
 * payment on its date and pays it again on the new one (append-only ledger), with the guards of «Revertir pago»; never after today.
 */
function FechaPagoCelda({ r, onFin }: { r: OperationRow; onFin: () => void }) {
  const cambiar = useCambiarFechaPago();
  const hecho = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const hoy = getTodayDate();
  if (error) return <Aviso texto={errorMessage(error)} onFin={onFin} />;
  if (cambiar.isPending) return <span className="text-xs text-gray-500">Guardando…</span>;
  const guardar = async (v: string) => {
    if (hecho.current) return;
    hecho.current = true;
    if (v === '' || v === r.date || v > hoy || !r.purchase_id || r.operation_id === null) { onFin(); return; }
    try {
      await cambiar.mutateAsync({ purchaseId: r.purchase_id, operationId: r.operation_id, fecha: v, reason: MOTIVO_TABLA, idempotencyKey: crypto.randomUUID() });
      onFin();
    } catch (e) { hecho.current = false; setError(e); }
  };
  return (
    <FechaInput defaultValue={r.date ?? ''} max={hoy} autoFocus aria-label="Fecha de pago" className={INPUT}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { hecho.current = true; onFin(); } }}
      onBlur={(e) => { void guardar(e.target.value); }} />
  );
}

function EditorGasto({ r, campo, onFin, pagado, inicial }: { r: OperationRow; campo: CampoFila; onFin: () => void; pagado: boolean; inicial?: string }) {
  const compra = usePurchase(r.purchase_id);
  const { todos } = useGastoItems();
  const c = compra.data;
  if (compra.error) return <Aviso texto={errorMessage(compra.error)} onFin={onFin} />;
  if (!c) return <span className="text-xs text-gray-500">Abriendo…</span>;
  const it = todos.find((x) => x.purchaseId === c.id);
  return <Editor r={r} c={c} vinculos={it ? vinculosDe(it, c) : SIN_VINCULOS} campo={campo} onFin={onFin} pagado={pagado} inicial={inicial} />;
}

function Aviso({ texto, onFin, bloqueo = false }: { texto: string; onFin: () => void; bloqueo?: boolean }) {
  return (
    <span className={`inline-flex items-start gap-1 text-xs ${bloqueo ? 'text-[#8A7A5C]' : 'text-red-700'}`}>
      {bloqueo && <Lock className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />}{texto}
      <button type="button" onClick={onFin} className="ml-1 underline">Cerrar</button>
    </span>
  );
}

function Editor({ r, c, vinculos, campo, onFin, pagado, inicial }: {
  r: OperationRow; c: PurchaseRow; vinculos: VinculosGasto; campo: CampoFila; onFin: () => void; pagado: boolean; inicial?: string;
}) {
  const reglas = reglasDeCompra(c, vinculos);
  // 0175 (owner 2026-12-24): a paid expense without supplier (one cash / bank payment from the ERP): its date and amount change too —
  // the payment is reversed and made again from the same account (edit_paid_expense); an invoice's amount still goes through Fiscal
  const viaPago = pagado && !c.supplier_id && !vinculos.mpVinculado;
  const fechaLibre = reglas.fecha || viaPago;
  const importeLibre = reglas.importe || (viaPago && !c.fiscal_document_id);
  const editarPagado = useEditarGastoPagado();
  const rectificar = useRectifyExpense();
  const etiquetas = useEtiquetas();
  const tagsDe = useEtiquetasDeGastos();
  const tag = useEtiquetaMutations();
  const grupos = useExpenseGroups();
  const subs = useExpenseCategories();
  const hecho = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [importe, setImporte] = useState(campo === 'importe' && inicial !== undefined ? inicial : String(c.amount_total));   // dot-decimal, shown with a comma by NumeroInput
  const concepto = c.subcategory ?? c.lineas[0]?.descripcion ?? r.concepto;

  const rectificarCon = async (cambio: { concept?: string; categoryId?: string; fecha?: string; amountTotal?: number; nature?: OperationNature }) => {
    const importe = cambio.amountTotal ?? c.amount_total;
    if (viaPago && ((cambio.fecha !== undefined && !reglas.fecha) || (cambio.amountTotal !== undefined && !reglas.importe))) {
      await editarPagado.mutateAsync({ purchaseId: c.id, fecha: cambio.fecha ?? c.economic_date, amount: importe, reason: MOTIVO_TABLA, idempotencyKey: crypto.randomUUID() });
      return;
    }
    const categoryId = cambio.categoryId ?? c.expense_category_id;
    await rectificar.mutateAsync({
      purchaseId: c.id, concept: (cambio.concept ?? concepto).trim(), categoryId,
      nature: cambio.nature ?? (cambio.categoryId ? defaultNatureOf(subs.data ?? [], categoryId) : c.nature),
      fecha: cambio.fecha ?? c.economic_date, supplierId: c.supplier_id, invoiceNumber: c.supplier_invoice_number,
      amountTotal: importe, amountNet: importe === c.amount_total ? c.amount_net : importe, reason: MOTIVO_TABLA, fiscal: null,
    });
  };
  /** One save per opened cell (Enter and then blur do not save twice); nothing is saved when the value did not change. */
  const guardar = async (cambiado: boolean, accion: () => Promise<unknown>) => {
    if (hecho.current) return;
    hecho.current = true;
    if (!cambiado) { onFin(); return; }
    try { await accion(); onFin(); } catch (e) { hecho.current = false; setError(e); }
  };
  const teclas = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
    if (e.key === 'Escape') { hecho.current = true; onFin(); }
  };
  const ocupado = rectificar.isPending || tag.asignar.isPending || editarPagado.isPending;

  let editor: React.ReactNode;
  if (campo === 'fecha' && !fechaLibre) return <Aviso bloqueo texto={reglas.porque.fecha ?? 'La fecha no se puede cambiar.'} onFin={onFin} />;
  if (campo === 'importe' && !importeLibre) return <Aviso bloqueo texto={reglas.porque.importe ?? 'El importe no se puede cambiar.'} onFin={onFin} />;
  if (campo === 'concepto') {
    editor = <input type="text" defaultValue={inicial ?? concepto} maxLength={100} autoFocus onKeyDown={teclas} aria-label="Concepto" className={INPUT}
      onBlur={(e) => { const v = e.target.value.trim(); void guardar(v !== '' && v !== concepto.trim(), () => rectificarCon({ concept: v })); }} />;
  } else if (campo === 'fecha') {
    editor = <FechaInput defaultValue={c.economic_date} autoFocus onKeyDown={teclas} aria-label="Fecha" className={INPUT}
      onBlur={(e) => { const v = e.target.value; void guardar(v !== '' && v !== c.economic_date, () => rectificarCon({ fecha: v })); }} />;
  } else if (campo === 'importe') {
    editor = <NumeroInput value={importe} onChange={(e) => setImporte(e.target.value)} min="0" step="0.01" autoFocus onKeyDown={teclas} aria-label="Importe" className={`${INPUT} text-right`}
      onBlur={() => { const v = Number(importe); void guardar(v > 0 && v !== c.amount_total, () => rectificarCon({ amountTotal: v })); }} />;
  } else if (campo === 'cuenta' || campo === 'comentario' || campo === 'fechaPago') {
    return <Aviso bloqueo texto="Esta celda no se edita en la tabla." onFin={onFin} />;
  } else if (campo === 'naturaleza') {
    editor = (
      <select defaultValue={c.nature} autoFocus aria-label="Naturaleza" className={INPUT}
        onChange={(e) => { const v = e.target.value as OperationNature; void guardar(v !== c.nature, () => rectificarCon({ nature: v })); }}
        onBlur={() => { if (!hecho.current) { hecho.current = true; onFin(); } }} onKeyDown={(e) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } }}>
        {(Object.keys(NATURALEZA_LABEL) as OperationNature[]).map((n) => <option key={n} value={n}>{NATURALEZA_LABEL[n]}</option>)}
      </select>
    );
  } else if (campo === 'categoria') {
    const g = grupos.data ?? []; const s = subs.data ?? [];
    editor = (
      <select defaultValue={c.expense_category_id} autoFocus aria-label="Subcategoría" className={INPUT}
        onChange={(e) => { const v = e.target.value; void guardar(v !== c.expense_category_id, () => rectificarCon({ categoryId: v })); }}
        onBlur={() => { if (!hecho.current) { hecho.current = true; onFin(); } }} onKeyDown={(e) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } }}>
        {s.some((x) => x.id === c.expense_category_id) ? null : <option value={c.expense_category_id}>{c.categoria_nombre}</option>}
        {selectableGroups(g, s).map((grupo) => (
          <optgroup key={grupo.id} label={grupo.nombre}>
            {selectableSubcategories(g, s, grupo.id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </optgroup>
        ))}
      </select>
    );
  } else {
    const actual = tagsDe.data?.get(c.id)?.id ?? '';
    editor = (
      <select defaultValue={actual} autoFocus aria-label="Etiqueta" className={INPUT}
        onChange={(e) => { const v = e.target.value; void guardar(v !== actual, () => tag.asignar.mutateAsync({ purchaseId: c.id, etiquetaId: v || null })); }}
        onBlur={() => { if (!hecho.current) { hecho.current = true; onFin(); } }} onKeyDown={(e) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } }}>
        <option value="">Sin etiqueta</option>
        {(etiquetas.data ?? []).filter((x) => x.status === 'ACTIVE' || x.id === actual).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
      </select>
    );
  }
  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      {editor}
      {ocupado && <span className="block text-[11px] text-[#8A7A5C]">Guardando…</span>}
      {error ? <Aviso texto={errorMessage(error)} onFin={onFin} /> : null}
    </span>
  );
}

/**
 * 0165: what a Mercado Pago outflow can pay — the open due items of pending expenses WITHOUT supplier (a cuota of a plan, or the
 * expense itself when it has no plan); a supplier's debt is paid with «Pago a proveedor». Value «GASTO:<root>:<item id or empty>».
 */
export function cuotasPagablesConMp(rows: readonly PayableDueRow[]): { valor: string; texto: string }[] {
  return rows.filter((d) => d.obligation_kind === 'GASTO' && !d.supplier_id && d.purchase_root_id && (d.row_kind === 'CUOTA' || d.row_kind === 'PAGO'))
    .map((d) => ({
      valor: `GASTO:${d.purchase_root_id}:${d.row_kind === 'CUOTA' && d.item_id !== null ? d.item_id : ''}`,
      texto: `${d.concept ?? 'Gasto a pagar'}${d.row_kind === 'CUOTA' && d.seq !== null ? ` · cuota ${d.seq}${d.n_items ? `/${d.n_items}` : ''}` : ''} · falta ${formatoPesos(d.amount)}`,
    }));
}

/** An unclassified Mercado Pago outflow, classified from its row (owner 2026-11-17: no separate form). ONE choice:
 *  · a gasto without supplier in a subcategory (its concept = the subcategory name, editable afterwards; nature = the default);
 *  · a transfer to an own account — only a payout whose destination IS that account (0084 OWN_ACCOUNT_EXACT → mp_confirm_payout_transfer);
 *  · the payment of a supplier's debt (SUPPLIER_PAYMENT, suppliers with a balance);
 *  · a partner withdrawal (OWNER_WITHDRAWAL);
 *  · 0165 (owner 2026-12-17): the payment of a pending expense without supplier, or of ONE cuota of its plan (pay_pending_expense_mp).
 * The movement's source is read from its operation (the Por resolver key). */
function ClasificarMpCelda({ r, onFin }: { r: OperationRow; onFin: () => void }) {
  const mov = useMovementList({ search: String(r.operation_id), pending: 'MP_CLASIFICAR' }, 0);   // the Por resolver key carries the MP source
  const cuentaMp = r.accounts[0]?.account_id ?? '';
  const coincidencias = useMpPayoutMatches(cuentaMp);
  const grupos = useExpenseGroups();
  const subs = useExpenseCategories();
  const proveedores = useSuppliers();
  const saldos = useLedgerBalances('SUPPLIER');
  const { outflow } = useClassifyMp();
  const transferir = useConfirmPayoutTransfer();
  const setSocio = useSetWithdrawalSocio();
  const pagarGasto = usePayPendingExpenseMp();
  const vencimientos = usePayablesDue();
  const [clave] = useState(() => `MPGASTO-${crypto.randomUUID()}`);   // idempotency: one per opened cell
  const hecho = useRef(false);
  const fila = (mov.data?.rows ?? []).find((x): x is MovementRow => x.row_type === 'OP' && x.operation_id === r.operation_id);
  // the Mercado Pago movement id: the row's own key (0132 mp_source_id; the concept is short now), else the old long concept
  // («… pendiente de clasificar (<id>)» / «(<id>, histórico …)»); the list lookup is the last fallback (it only sees the current pending ones)
  const delConcepto = r.mp_source_id ?? /\((\d{6,20})[,)]/.exec(r.concepto)?.[1] ?? null;
  const fuente = delConcepto ?? (fila?.pending?.type === 'MP_CLASIFICAR' ? fila.pending.source_id : null) ?? fila?.mp.find((m) => m.source_id)?.source_id ?? null;
  if (!delConcepto && mov.isLoading) return <span className="text-xs text-gray-500">Abriendo…</span>;
  if (!fuente) return <Aviso texto="No encontré el movimiento de Mercado Pago." onFin={onFin} />;
  const g = grupos.data ?? []; const s = subs.data ?? [];
  const destino = coincidencias.data?.get(fuente);
  const propia = destino?.match_status === 'OWN_ACCOUNT_EXACT' ? destino : null;
  const conDeuda = (proveedores.data ?? []).filter((p) => ((saldos.data ?? []).find((x) => x.entity_id === p.id)?.balance ?? 0) > 0);
  const gastosPendientes = cuotasPagablesConMp(vencimientos.data ?? []);
  const elegir = async (v: string) => {
    if (hecho.current || !v) return;
    hecho.current = true;
    try {
      if (v === 'TRANSFERENCIA') await transferir.mutateAsync(fuente);
      else if (v.startsWith('GASTO:')) {
        const [, root, item] = v.split(':');
        await pagarGasto.mutateAsync({ purchaseRootId: root, sourceId: fuente, itemId: item ? Number(item) : null, idempotencyKey: clave });
      }
      else if (v.startsWith('RETIRO:')) {
        // 0133: the withdrawal, then its socio (two calls: if the second fails the withdrawal stays and its socio is set from the row)
        const res = await outflow.mutateAsync({ sourceId: fuente, classification: 'OWNER_WITHDRAWAL' });
        await setSocio.mutateAsync({ operationId: res.financial_operation_id, socioId: v.slice(7) });
      }
      else if (v.startsWith('PROV:')) await outflow.mutateAsync({ sourceId: fuente, classification: 'SUPPLIER_PAYMENT', supplierId: v.slice(5) });
      else {
        const sub = s.find((x) => x.id === v);
        await outflow.mutateAsync({ sourceId: fuente, classification: 'CASUAL_PURCHASE', expenseCategoryId: v, nature: defaultNatureOf(s, v),
          concept: (sub?.nombre ?? 'Gasto').slice(0, 100), counterpartyName: null });
      }
      onFin();
    } catch { hecho.current = false; }
  };
  const error = outflow.error ?? transferir.error ?? setSocio.error ?? pagarGasto.error;
  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      <select defaultValue="" autoFocus aria-label="Clasificar el egreso" className={INPUT} onChange={(e) => { void elegir(e.target.value); }}
        onBlur={() => { if (!hecho.current) onFin(); }} onKeyDown={(e) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } }}>
        <option value="">¿Qué fue?…</option>
        {propia && <optgroup label="Transferencia entre cuentas"><option value="TRANSFERENCIA">Transferencia a {propia.matched_account_name ?? 'cuenta propia'}</option></optgroup>}
        {socios(g, s).length > 0 && (
          <optgroup label="Retiro de socios">
            {socios(g, s).map((x) => <option key={x.id} value={`RETIRO:${x.id}`}>Retiro · {x.nombre}</option>)}
          </optgroup>
        )}
        {gastosPendientes.length > 0 && (
          <optgroup label="Pago de un gasto pendiente / cuota">
            {gastosPendientes.map((g) => <option key={g.valor} value={g.valor}>{g.texto}</option>)}
          </optgroup>
        )}
        {conDeuda.length > 0 && (
          <optgroup label="Pago a proveedor (cancela su deuda)">
            {conDeuda.map((p) => <option key={p.id} value={`PROV:${p.id}`}>{p.nombre}</option>)}
          </optgroup>
        )}
        {selectableGroups(g, s).map((grupo) => (
          <optgroup key={grupo.id} label={`Gasto · ${grupo.nombre}`}>
            {selectableSubcategories(g, s, grupo.id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </optgroup>
        ))}
      </select>
      {(outflow.isPending || transferir.isPending || setSocio.isPending || pagarGasto.isPending) && <span className="block text-[11px] text-[#8A7A5C]">Clasificando…</span>}
      {error ? <Aviso texto={errorMessage(error)} onFin={onFin} /> : null}
    </span>
  );
}

/** 0133: the socio of a partner withdrawal, chosen in its Categoría / Subcategoría cell (audited; «Sin socio» clears it). */
function SocioCelda({ r, onFin }: { r: OperationRow; onFin: () => void }) {
  const grupos = useExpenseGroups();
  const subs = useExpenseCategories();
  const setSocioRetiro = useSetWithdrawalSocio();
  const setSocioAporte = useSetContributionSocio();   // 0152: an aporte de socio
  const setSocio = r.aporte ? setSocioAporte : setSocioRetiro;
  const hecho = useRef(false);
  const lista = socios(grupos.data ?? [], subs.data ?? []);
  const elegir = async (v: string) => {
    if (hecho.current || r.operation_id === null) return;
    hecho.current = true;
    try { await setSocio.mutateAsync({ operationId: r.operation_id, socioId: v === '' ? null : v, reason: MOTIVO_TABLA }); onFin(); } catch { hecho.current = false; }
  };
  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      <select defaultValue={(r.aporte ?? r.retiro)?.socio_id ?? ''} autoFocus aria-label={r.aporte ? 'Socio del aporte' : 'Socio del retiro'} className={INPUT} onChange={(e) => { void elegir(e.target.value); }}
        onBlur={() => { if (!hecho.current) onFin(); }} onKeyDown={(e) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } }}>
        <option value="">Sin socio</option>
        {lista.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
      </select>
      {setSocio.isPending && <span className="block text-[11px] text-[#8A7A5C]">Guardando…</span>}
      {setSocio.error ? <Aviso texto={errorMessage(setSocio.error)} onFin={onFin} /> : null}
    </span>
  );
}

/** 0175 (owner 2026-12-24): the comment of any row, typed in its cell (an empty text deletes it; audited). */
function ComentarioCelda({ r, inicial, onFin }: { r: OperationRow; inicial?: string; onFin: () => void }) {
  const guardarNota = useSetOperationNote();
  const hecho = useRef(false);
  const clave = claveComentario(r);
  if (!clave) return <Aviso bloqueo texto="Esta fila no admite comentario." onFin={onFin} />;
  const actual = r.comentario ?? '';
  const guardar = async (v: string) => {
    if (hecho.current) return;
    hecho.current = true;
    if (v.trim() === actual.trim()) { onFin(); return; }
    try { await guardarNota.mutateAsync({ ...clave, nota: v.trim() }); onFin(); } catch { hecho.current = false; }
  };
  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      <input type="text" defaultValue={inicial ?? actual} maxLength={500} autoFocus aria-label="Comentario" className={INPUT}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { hecho.current = true; onFin(); } }}
        onBlur={(e) => { void guardar(e.target.value); }} />
      {guardarNota.isPending && <span className="block text-[11px] text-[#8A7A5C]">Guardando…</span>}
      {guardarNota.error ? <Aviso texto={errorMessage(guardarNota.error)} onFin={onFin} /> : null}
    </span>
  );
}

/**
 * 0175 (owner 2026-12-24): a cash / bank collection corrected in its cell — fecha, importe or cuenta. rectify_collection (0108) reverses the
 * original and records the correct one in one transaction; with 0175 neither the original nor its reversal is a row, so the row reads as
 * edited in place (the history stays in Cobros de pedidos). The same guards as «Rectificar cobro»: cash / bank, not reconciled, not feria.
 */
function CobroCelda({ r, campo, inicial, onFin }: { r: OperationRow; campo: CampoFila; inicial?: string; onFin: () => void }) {
  const cobro = useCobroDeFila(r.collection_id ?? null);
  const cuentas = useFinancialAccounts();
  const rectificar = useRectificarCobroEnFila();
  const hecho = useRef(false);
  const [importe, setImporte] = useState<string | null>(campo === 'importe' && inicial !== undefined ? inicial : null);
  const hoy = getTodayDate();
  if (cobro.isLoading || cuentas.isLoading) return <span className="text-xs text-gray-500">Abriendo…</span>;
  const c = cobro.data ?? null;
  const motivo = cobro.error ? errorMessage(cobro.error) : porQueNoRectificable(c);
  if (motivo || !c) return <Aviso bloqueo texto={motivo ?? 'No encontré el cobro.'} onFin={onFin} />;
  const destinos = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH' || a.account_type === 'BANK_ACCOUNT');
  const cuentaActual = destinos.find((a) => a.nombre === c.account_name)?.id ?? '';
  const guardar = async (cambio: { fecha?: string; amount?: number; accountId?: string }) => {
    if (hecho.current) return;
    hecho.current = true;
    const fecha = cambio.fecha ?? c.business_date; const amount = cambio.amount ?? c.amount; const accountId = cambio.accountId ?? cuentaActual;
    if (!accountId || fecha === '' || fecha > hoy || !(amount > 0) || (fecha === c.business_date && amount === c.amount && accountId === cuentaActual)) { onFin(); return; }
    try {
      await rectificar.mutateAsync({ collectionId: r.collection_id!, clienteId: c.cliente_id, amount, accountId, effectiveDate: fecha, reason: MOTIVO_TABLA,
        idempotencyKey: crypto.randomUUID(), comentario: r.comentario ?? null });
      onFin();
    } catch { hecho.current = false; }
  };
  const salir = (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Escape') { hecho.current = true; onFin(); } };
  let editor: React.ReactNode;
  if (campo === 'fechaPago') {
    editor = <FechaInput defaultValue={c.business_date} max={hoy} autoFocus aria-label="Fecha del cobro" className={INPUT}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); salir(e); }} onBlur={(e) => { void guardar({ fecha: e.target.value }); }} />;
  } else if (campo === 'importe') {
    editor = <NumeroInput value={importe ?? String(c.amount)} onChange={(e) => setImporte(e.target.value)} min="0" step="0.01" autoFocus aria-label="Importe del cobro"
      className={`${INPUT} text-right`} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); salir(e); }}
      onBlur={() => { void guardar({ amount: Number(importe ?? c.amount) }); }} />;
  } else {
    editor = (
      <select defaultValue={cuentaActual} autoFocus aria-label="Cuenta del cobro" className={INPUT}
        onChange={(e) => { void guardar({ accountId: e.target.value }); }} onBlur={() => { if (!hecho.current) { hecho.current = true; onFin(); } }} onKeyDown={salir}>
        {destinos.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
      </select>
    );
  }
  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      {editor}
      {rectificar.isPending && <span className="block text-[11px] text-[#8A7A5C]">Guardando…</span>}
      {rectificar.error ? <Aviso texto={errorMessage(rectificar.error)} onFin={onFin} /> : null}
    </span>
  );
}
