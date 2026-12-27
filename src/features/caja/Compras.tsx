import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../auth/useAuth';
import { supabase } from '../../lib/supabase';
import { ATTACHMENT_TYPES, validateAttachments } from '../../target/attachments';
import { defaultNatureOf, socios } from '../../target/expenseCategories';
import { registerManagementEvent } from '../../target/pnl';
import { COMPROBANTE_VACIO, cuentaAdmitida, MEDIO_PAGO_LABEL, NATURALEZA_GASTO, rutaGasto, type ComprobanteForm, type EstadoPago, type MedioPago } from '../../target/expenses';
import { claveDeRegistro } from '../../target/operations';
import { ALICUOTAS_IVA, cuitOrNull, diferenciaFacturaA, editarFacturaA, facturaADesdeLineas, FISCAL_VACIO, fiscalDeGasto, OTROS_IMPUESTOS, recalcularFacturaA, type ComponenteForm, type FiscalDocumentType, type FiscalForm, type TaxKind, totalFacturaA } from '../../target/fiscal';
import { errorMessage } from '../../target/messages';
import { type FreightRow, type PurchaseLineInput, type PurchaseNature, type PurchaseRow } from '../../target/treasury';
import { formatearFechaLocal, getTodayDate } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { campo, etiqueta, Modal } from './Modal';
import { ImpuestoDebCredCampo, useImpuestoDebCred } from './ImpuestoDebCred';
import { SelectorCategoria } from './SelectorCategoria';
import { useExpenseCategories, useExpenseGroups, useFreight, useSuppliers, useTreasuryMutations } from './useTreasury';
import { useInvoicePaymentStatus } from './useInvoicePayments';
import { useRegisterExpense } from './useExpenses';
import { difiere, validarSalioDeCaja } from '../../target/cashPaymentReal';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { facturaRepetida, posibleDuplicado } from '../../target/expenseHub';
import { usePlanPago } from './EditorPlanPago';
import { SelectorEtiqueta } from './Etiquetas';
import { SelectorLote } from './LoteDelGasto';
import { useAmortizacionMutations } from '../admin/useAmortizacion';
import { useEtiquetaMutations } from './useEtiquetas';
import { usePaymentPlanMutations } from './usePaymentPlan';
import { NumeroInput } from '../../components/NumeroInput';
import { sumaPartes } from '../../target/alimento';
import { LeerFactura } from './LeerFactura';
import type { LecturaAplicada } from './lecturaFactura';
import { alternarVarios, BloqueInsumosGasto, INSUMOS_GASTO_VACIO, insumosGastoValido, useInsumosDelGasto, type InsumosGastoForm } from '../production/alimento/Insumos';
import { FechaInput } from '../../components/FechaInput';
import { BloqueCartonesGasto } from './CartonesGasto';
import { cartonesGastoValido, useCartonesDelGasto } from './useCartonesGasto';

/**
 * Compras y fletes (F27-D; Phase 27 acceptance fixes D-WALK-3/4/5/6). The forms of a purchase and of freight; the list of purchases is
 * Cuentas a pagar → Gastos (Gastos.tsx). A new purchase (the "Nuevo gasto" form, opened from the floating button of Caja) optionally
 * uploads its receipt to the private bucket and then calls register_purchase (ADR-008 / ADR-010: no file → direct call; compensation on
 * failure); rectification is rectify_purchase; freight is register_freight / assign_freight_to_purchase. The supplier debt they create
 * is booked by the backend.
 */
export function Fletes() {
  const fletes = useFreight();
  const [nuevoFlete, setNuevoFlete] = useState(false);
  return (
    <details className="bg-white rounded-lg border border-[#E4DCC8] p-3">
      <summary className="cursor-pointer text-sm font-semibold text-[#8A6A2E]">Fletes registrados{fletes.data ? ` (${fletes.data.length})` : ''}</summary>
      <div className="mt-2 space-y-2">
        <div className="flex justify-end">
          <button type="button" onClick={() => setNuevoFlete(true)} className="text-sm px-3 py-1.5 bg-amber-100 text-amber-900 rounded-lg hover:bg-amber-200">Registrar flete</button>
        </div>
        {fletes.isLoading ? <p className="text-sm text-gray-500">Cargando fletes...</p>
          : fletes.error ? <p className="text-sm text-red-700">{errorMessage(fletes.error)}</p>
            : (fletes.data ?? []).length === 0 ? <p className="text-sm text-[#8A7A5C]">No hay fletes registrados.</p>
              : (fletes.data ?? []).map((f) => (
                <div key={f.id} className="rounded border border-[#E4DCC8] p-2 flex items-center justify-between gap-2 text-sm">
                  <span>{formatearFechaLocal(f.economic_date)} · {f.supplier_nombre ?? 'Sin proveedor'}{f.document_ref ? ` · ${f.document_ref}` : ''}</span>
                  <span className="font-bold">{formatoPesos(f.amount)}</span>
                </div>
              ))}
      </div>
      {nuevoFlete && <FleteModal onClose={() => setNuevoFlete(false)} />}
    </details>
  );
}

const LINEA_VACIA: PurchaseLineInput = { producto_id: null, feed_ingredient_id: null, descripcion: '', cantidad: 1, unit_type: 'UNIT', precio_unitario: 0 };

/**
 * Nuevo gasto (Caja's floating button), in the owner's order: concept, supplier (or "Sin proveedor"), amount and date, category,
 * nature, payment state, receipt / invoice (optional). Each combination goes to the existing RPC of src/target/expenses.ts — the
 * same the WhatsApp bot uses, so the same duplicate controls (invoice number per supplier, fiscal document per issuer). "Pendiente de
 * pago" moves no money; "Pagado" records ONE payment on its account and real date, and a Mercado Pago payment waits for its movement
 * (never a second one). One idempotency key per opened form.
 */
export function NuevaCompraModal({ onClose, onRegistrado }: { onClose: () => void; onRegistrado?: (clave: string | null, texto: string) => void }) {
  const { user } = useAuth();
  const facturas = useInvoicePaymentStatus(false, 500);   // the same list as Cuentas a pagar → Gastos (shared cache)
  const registrar = useRegisterExpense();
  const proveedores = useSuppliers();
  const categorias = useExpenseCategories();
  const cuentas = useFinancialAccounts();
  const [concepto, setConcepto] = useState('');
  const [proveedorId, setProveedorId] = useState('');   // '' = Sin proveedor
  const [total, setTotal] = useState('');
  const [fecha, setFecha] = useState(getTodayDate());
  const [categoriaId, setCategoriaId] = useState('');
  const [naturaleza, setNaturaleza] = useState<PurchaseNature>('OPERATING');
  const [estado, setEstado] = useState<EstadoPago>('PENDIENTE');
  const [medio, setMedio] = useState<MedioPago>('TRANSFER');
  const [cuentaId, setCuentaId] = useState('');
  const [fechaPago, setFechaPago] = useState(getTodayDate());
  const [salioTxt, setSalioTxt] = useState('');   // 0168: paid in cash, what really left the cash (empty = the total)
  const [comprobante, setComprobante] = useState<ComprobanteForm>(COMPROBANTE_VACIO);
  const [etiquetaId, setEtiquetaId] = useState('');   // 0127: '' = Sin etiqueta
  const [loteId, setLoteId] = useState('');   // 0178: '' = Sin lote
  // owner 2026-11-26: a feed ingredient (Alimento balanceado only) takes its kg — or the split of an invoice with several ingredients —
  // right here, so no ingredient goes unnoticed; the expense, its payment and its IVA stay one
  const [insumosForm, setInsumosForm] = useState<InsumosGastoForm>(INSUMOS_GASTO_VACIO);
  // owner 2026-11-26: a Factura A is loaded below the category — one neto and its IVA rate (or one per ingredient), plus other taxes
  const [netoA, setNetoA] = useState('');
  const [alicuotaA, setAlicuotaA] = useState<string>(ALICUOTAS_IVA[0]);
  const [otrosA, setOtrosA] = useState<ComponenteForm[]>([]);
  const [grupoElegido, setGrupoElegido] = useState('');   // the category chosen before its subcategory
  const grupoActual = (categorias.data ?? []).find((c) => c.id === categoriaId)?.group_id ?? grupoElegido;
  const insumos = useInsumosDelGasto(categoriaId, grupoActual);
  const cartones = useCartonesDelGasto(categoriaId, grupoActual);   // 0164: a carton invoice, like a feed one
  const conPartes = insumos.activo || cartones.activo;
  const etiquetas = useEtiquetaMutations();
  const lotes = useAmortizacionMutations();
  const [clave] = useState(() => `GASTO-${crypto.randomUUID()}`);   // idempotency: one per opened form
  // owner 2026-11-18: «Retiros de socios → <socio>» in the same form records a partner withdrawal (management_event RETIRO): it moves
  // the money but stays OUT of the expenses in the P&L (below the operating result). Cash / bank only: a Mercado Pago withdrawal is
  // classified from its movement (never a second one).
  const grupos = useExpenseGroups();
  const esRetiro = socios(grupos.data ?? [], categorias.data ?? []).some((x) => x.id === categoriaId);
  const [cuentaRetiro, setCuentaRetiro] = useState('');
  const cuentasRetiro = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH' || a.account_type === 'BANK_ACCOUNT');
  const qc = useQueryClient();
  const retiro = useMutation({
    mutationFn: (p: Parameters<typeof registerManagementEvent>[1]) => registerManagementEvent(supabase, p),
    onSuccess: () => Promise.all([['pnl'], ['treasury']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
  const conProveedor = proveedorId !== '';
  // owner 2026-11-26: Factura A → the total is computed (neto + IVA per rate + other taxes), never typed; several feed ingredients →
  // each row its neto and IVA rate; otherwise one neto and one rate. Without Factura A the total is typed.
  const facturaA = !esRetiro && comprobante.fiscal.tipo === 'INVOICE_A';
  const variosInsumos = conPartes && insumosForm.varios;
  const lineasA = variosInsumos ? insumosForm.partes.map((p) => ({ neto: p.monto, alicuota: p.iva ?? ALICUOTAS_IVA[0] })) : [{ neto: netoA, alicuota: alicuotaA }];
  const fiscalForm = facturaA ? facturaADesdeLineas(lineasA, otrosA) : comprobante.fiscal;
  const totalNum = facturaA ? totalFacturaA(fiscalForm) ?? 0 : Number(total);
  // caja-mejoras-v2 (0121): a pending expense can be split into instalments or paid with own cheques right here (cheques: supplier only)
  const plan = usePlanPago(totalNum, { cheques: conProveedor ? 'SI' : 'REQUIERE_PROVEEDOR' });
  const planes = usePaymentPlanMutations();
  const fiscalDatos = fiscalDeGasto(fiscalForm, totalNum, fecha);
  const cuitEmisor = cuitOrNull(comprobante.cuitEmisor);
  const cuentasMedio = (cuentas.data ?? []).filter((a) => cuentaAdmitida(medio, a.account_type));
  const cuentaElegida = estado === 'PAGADO' ? (medio === 'MERCADOPAGO' ? cuentasMedio[0]?.id ?? '' : cuentaId) : '';
  const ruta = rutaGasto({ supplierId: proveedorId || null, estado, medio: estado === 'PAGADO' ? medio : null, fecha, fechaPago });
  const repetida = conProveedor && facturaRepetida(facturas.data ?? [], proveedorId, comprobante.numero);
  const parecido = !repetida && posibleDuplicado(facturas.data ?? [], proveedorId, fecha, totalNum);
  const baseInsumos = facturaA ? (variosInsumos ? sumaPartes(insumosForm.partes) : fiscalDatos ? fiscalDatos.netAmount : null) : (totalNum > 0 ? totalNum : null);
  const insumosOk = (!insumos.activo || insumosGastoValido(insumosForm, baseInsumos)) && (!cartones.activo || cartonesGastoValido(insumosForm, baseInsumos));
  const fiscalOk = comprobante.fiscal.tipo === '' || (fiscalDatos !== null && (conProveedor || cuitEmisor !== null));
  // 0168 (owner 2026-12-17): an expense without supplier paid in cash — what left the cash is its real cost (the invoice does not change)
  const conSalio = estado === 'PAGADO' && medio === 'CASH' && (ruta === 'SIN_PROVEEDOR_PAGADO' || ruta === 'SIN_PROVEEDOR_PAGADO_DESPUES');
  const salio = salioTxt === '' ? totalNum : Number(salioTxt);
  const errorSalio = conSalio && totalNum > 0 ? validarSalioDeCaja(totalNum, salio) : null;
  const pagoOk = estado === 'PENDIENTE'
    || (ruta !== 'PROVEEDOR_MP_NO_PERMITIDO' && cuentaElegida !== '' && (medio === 'MERCADOPAGO' || (fechaPago !== '' && fechaPago >= fecha)) && errorSalio === null);
  const basico = !!user && concepto.trim() !== '' && concepto.trim().length <= 100 && totalNum > 0 && fecha !== '' && categoriaId !== '';
  // owner 2026-12-07: an expense paid by transfer from a bank brings its debits/credits tax pre-filled (0.6 %, editable)
  const imp = useImpuestoDebCred(totalNum, !esRetiro && estado === 'PAGADO' && medio !== 'MERCADOPAGO' ? (cuentas.data ?? []).find((a) => a.id === cuentaElegida)?.account_type : null);
  const puede = esRetiro ? basico && cuentaRetiro !== ''
    : basico && !comprobante.errorArchivo && fiscalOk && pagoOk && !repetida && insumosOk && (estado === 'PAGADO' || plan.valido) && imp.valido;
  const guardando = registrar.isPending || planes.plan.isPending || planes.chequesObligation.isPending || retiro.isPending || insumos.guardando || cartones.guardando || imp.pendiente;
  const registrarRetiro = () => retiro.mutateAsync({
    type: 'RETIRO', effectiveDate: fecha, amount: Number(total), idempotencyKey: clave, reason: concepto.trim(),
    accountId: cuentaRetiro, compensatesEventId: null, socioCategoryId: categoriaId,
  }).then(() => {
    if (!onRegistrado) { onClose(); return; }
    onRegistrado(null, `Retiro de socios «${concepto.trim()}» registrado (fecha ${formatearFechaLocal(fecha)}).`);
  }).catch(() => {});
  // backlog #1 (owner 2026-11-30): «Leer factura» pre-fills the form; the number field appears once a reading filled it
  const [leida, setLeida] = useState(false);
  const aplicarLectura = (l: LecturaAplicada) => {
    if (l.fecha) setFecha(l.fecha);
    if (l.proveedorId) setProveedorId(l.proveedorId);
    setComprobante((c) => ({ ...c, ...l.comprobante }));
    if (l.facturaA) { setNetoA(l.facturaA.neto); setAlicuotaA(l.facturaA.alicuota); setOtrosA(l.facturaA.otros); }
    if (l.total !== null) setTotal(l.total);
    setLeida(true);
  };
  const elegirSub = (id: string) => { setCategoriaId(id); if (id) setNaturaleza(defaultNatureOf(categorias.data ?? [], id)); };
  // owner 2026-11-26: with several ingredients the expense's subcategory is the first ingredient of the grid (never one left above)
  const cambiarInsumos = (v: InsumosGastoForm) => {
    setInsumosForm(v);
    const primero = v.varios ? v.partes[0]?.cat : '';
    if (primero && primero !== categoriaId) elegirSub(primero);
  };

  return (
    <Modal titulo={esRetiro ? 'Nuevo retiro de socios' : 'Nuevo gasto'} onClose={onClose} puedeGuardar={puede} guardando={guardando}
      error={esRetiro ? retiro.error ?? cuentas.error
        : comprobante.errorArchivo ?? registrar.error ?? imp.error ?? insumos.error ?? cartones.error ?? etiquetas.asignar.error ?? lotes.asignar.error ?? planes.plan.error ?? planes.chequesObligation.error ?? proveedores.error ?? categorias.error ?? cuentas.error}
      textoGuardar={esRetiro ? 'Registrar retiro' : 'Registrar gasto'}
      onSubmit={() => { if (esRetiro) { void registrarRetiro(); return; } registrar.mutateAsync({
        userId: user!.id, files: comprobante.archivos, concept: concepto, supplierId: proveedorId || null, amountTotal: totalNum, fecha,
        categoryId: categoriaId, nature: naturaleza, estado, medio: estado === 'PAGADO' ? medio : null, accountId: cuentaElegida || null,
        fechaPago: medio === 'MERCADOPAGO' ? fecha : fechaPago, invoiceNumber: comprobante.numero.trim() || null, fiscal: fiscalDatos,
        cuitEmisor: conProveedor ? null : cuitEmisor, nombreEmisor: conProveedor ? null : comprobante.nombreEmisor, idempotencyKey: clave,
        salioDeCaja: conSalio ? salio : null,
      }).then(async (r) => {
        // the debits/credits tax of a payment from a bank (a retry replays the expense by its key and the tax by its own)
        if (estado === 'PAGADO') await imp.registrarAsync({ accountId: cuentaElegida, date: medio === 'MERCADOPAGO' ? fecha : fechaPago, reason: `Impuesto débitos y créditos — ${concepto.trim()}` });
        // the plan / cheques of a pending expense: same keys on a retry (the expense replays by its key, the plan by its own)
        const purchaseId = (r as { purchase_id?: string } | null)?.purchase_id;
        if (estado === 'PENDIENTE' && purchaseId && plan.forma === 'CHEQUES') await planes.chequesObligation.mutateAsync({ purchaseId, instruments: plan.cheques, idempotencyKey: `${clave}:CH` });
        else if (estado === 'PENDIENTE' && purchaseId && plan.items.length > 0) await planes.plan.mutateAsync({ purchaseId, items: plan.items, idempotencyKey: `${clave}:PLAN` });
        // 0127: the tag (a retry that finds it already set is fine: NO_CHANGES is ignored)
        if (etiquetaId && purchaseId) await etiquetas.asignar.mutateAsync({ purchaseId, etiquetaId }).catch((e: unknown) => { if (!String(e).includes('NO_CHANGES')) throw e; });
        // 0178: the flock in recría the expense belongs to (same: NO_CHANGES on a retry is fine)
        if (loteId && purchaseId) await lotes.asignar.mutateAsync({ purchaseId, flockId: loteId }).catch((e: unknown) => { if (!String(e).includes('NO_CHANGES')) throw e; });
        // the kg / ingredients (a retry replays the expense by its key and sets them again: same values, no duplicate)
        if (purchaseId) await insumos.guardar(purchaseId, insumosForm, baseInsumos);
        // 0164: the carton quantities (a retry sets the same lines again: no change)
        if (purchaseId) await cartones.guardar(purchaseId, insumosForm, baseInsumos, categoriaId);
        if (!onRegistrado) { onClose(); return; }
        const fechaTxt = estado === 'PAGADO' && medio !== 'MERCADOPAGO' ? fechaPago : fecha;
        const forma = estado === 'PENDIENTE' && plan.forma === 'CUOTAS' ? ` en ${plan.items.length} cuotas` : estado === 'PENDIENTE' && plan.forma === 'CHEQUES' ? ` con ${plan.cheques.length} cheque(s)` : '';
        onRegistrado(claveDeRegistro(ruta, r), `Gasto «${concepto.trim()}» registrado${estado === 'PENDIENTE' ? ` como pendiente de pago${forma}` : ' y pagado'} (fecha ${formatearFechaLocal(fechaTxt)}).`);
      }).catch(() => {}); }}>
      {/* owner 2026-11-27: the date first */}
      <label className={etiqueta}>Fecha
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      <label className={etiqueta}>{esRetiro ? 'Concepto' : 'Concepto del gasto'}
        <input type="text" value={concepto} onChange={(e) => setConcepto(e.target.value)} maxLength={100}
          placeholder={esRetiro ? 'Ej.: retiro mensual' : 'Ej.: maíz, gasoil, reparación de la bomba'} className={`${campo} text-base`} autoFocus />
      </label>
      {!esRetiro && <>
        <label className={etiqueta}>Proveedor (opcional)
          <select value={proveedorId} onChange={(e) => setProveedorId(e.target.value)} className={campo}>
            <option value="">Sin proveedor</option>
            {(proveedores.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </select>
        </label>
        {!conProveedor && <p className="text-xs text-[#8A7A5C]">Sin proveedor: para pagarlo después con cheque o eCheq habrá que vincularlo a un proveedor.</p>}
        {/* owner 2026-11-26: under the supplier, only the kind of document and its file; the amounts are loaded in «Importe» */}
        <BloqueComprobante value={comprobante} onChange={setComprobante} conProveedor={conProveedor} conArchivos conNumero={leida} total={String(totalNum)} sinImportes />
        <LeerFactura archivos={comprobante.errorArchivo ? [] : comprobante.archivos} proveedores={proveedores.data ?? []} proveedorActual={proveedorId} onAplicar={aplicarLectura} />
        {repetida && <p className="text-xs text-red-700" role="alert">Ese proveedor ya tiene una factura con ese número: buscala en Movimientos → Todas las operaciones en lugar de cargarla de nuevo.</p>}
      </>}
      {!esRetiro && parecido && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">Ya hay un gasto de ese proveedor con la misma fecha y el mismo total. Revisá que no esté cargado (por ejemplo, desde WhatsApp).</p>}
      <SelectorCategoria subcategoriaId={categoriaId} onSubcategoria={elegirSub} campo={campo} etiqueta={etiqueta}
        onGrupo={setGrupoElegido} subcategoriaFija={variosInsumos ? (cartones.activo ? 'Los cartones de la factura, abajo (el gasto queda con el primero).' : 'Los insumos de la factura, abajo (el gasto queda con el primero).') : undefined} sinEmpleados conRetiros />
      {esRetiro ? (
        <div className="space-y-1 border border-[#E4DCC8] rounded-lg p-2">
          <label className={etiqueta}>Importe
            <NumeroInput min="0" step="0.01" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} className={campo} />
          </label>
          <label className={etiqueta}>Cuenta de la que sale el dinero
            <select value={cuentaRetiro} onChange={(e) => setCuentaRetiro(e.target.value)} className={campo}>
              <option value="">Elegir…</option>
              {cuentasRetiro.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
            </select>
          </label>
          <p className="text-xs text-[#6B5D45]">Es un retiro de socios: mueve el dinero pero no es un gasto (en Resultados va aparte, debajo del resultado operativo).
            Si salió por Mercado Pago, clasificá su movimiento en la tabla: doble clic → «Retiro · socio».</p>
        </div>
      ) : <>
      <fieldset className="space-y-2 border border-[#E4DCC8] rounded-lg p-2">
        <legend className={etiqueta}>Importe</legend>
        {conPartes && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={insumosForm.varios} onChange={(e) => cambiarInsumos(alternarVarios(insumosForm, categoriaId, e.target.checked))} />
            {cartones.activo ? 'Esta factura trae varios tipos de cartón' : 'Esta factura trae varios insumos'}</label>
        )}
        {!facturaA ? (
          <label className={etiqueta}>Importe total (con IVA: el total de la factura)
            <NumeroInput min="0" step="0.01" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} className={campo} />
          </label>
        ) : !variosInsumos && (
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <label className={etiqueta}>Importe neto (sin IVA)
              <NumeroInput min="0" step="0.01" inputMode="decimal" value={netoA} onChange={(e) => setNetoA(e.target.value)} className={campo} />
            </label>
            <label className={etiqueta}>IVA
              <select value={alicuotaA} onChange={(e) => setAlicuotaA(e.target.value)} className={campo}>
                {ALICUOTAS_IVA.map((a) => <option key={a} value={a}>{a.replace('.', ',')} %</option>)}
              </select>
            </label>
          </div>
        )}
        {insumos.activo && <BloqueInsumosGasto value={insumosForm} onChange={cambiarInsumos} insumos={insumos.insumos} base={baseInsumos} facturaA={facturaA} />}
        {cartones.activo && <BloqueCartonesGasto value={insumosForm} onChange={cambiarInsumos} tipos={cartones.tipos} base={baseInsumos} facturaA={facturaA} />}
        {facturaA && <TotalFacturaA fiscal={fiscalForm} total={totalNum} otros={otrosA} onOtros={setOtrosA} />}
      </fieldset>
      <SelectorNaturaleza value={naturaleza} onChange={setNaturaleza} />
      <SelectorEtiqueta value={etiquetaId} onChange={setEtiquetaId} />
      {!esRetiro && <SelectorLote value={loteId} onChange={setLoteId} />}
      <fieldset className="space-y-2">
        <legend className={etiqueta}>Estado del pago</legend>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Estado del pago">
          {(['PENDIENTE', 'PAGADO'] as const).map((e) => (
            <button key={e} type="button" role="radio" aria-checked={estado === e} onClick={() => setEstado(e)}
              className={`py-2 rounded-lg text-sm font-medium border ${estado === e ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-gray-700 border-gray-300'}`}>
              {e === 'PENDIENTE' ? 'Pendiente de pago' : 'Pagado'}
            </button>
          ))}
        </div>
        {estado === 'PENDIENTE' ? (
          <div className="space-y-1 border border-[#E4DCC8] rounded-lg p-2">
            {plan.editor}
            <p className="text-xs text-[#6B5D45]">No mueve dinero ahora: queda en Cuentas a pagar{plan.forma === 'CHEQUES' ? '; los cheques salen del banco en su fecha' : ''}.</p>
          </div>
        ) : (
          <div className="space-y-2 border border-[#E4DCC8] rounded-lg p-2">
            <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Medio de pago">
              {(['CASH', 'TRANSFER', 'MERCADOPAGO'] as const).map((m) => (
                <button key={m} type="button" role="radio" aria-checked={medio === m} onClick={() => { setMedio(m); setCuentaId(''); }}
                  className={`py-1.5 rounded text-xs font-medium ${medio === m ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700'}`}>{MEDIO_PAGO_LABEL[m]}</button>
              ))}
            </div>
            {ruta === 'PROVEEDOR_MP_NO_PERMITIDO' ? (
              <p className="text-xs text-red-700" role="alert">Un pago a proveedor con Mercado Pago se registra al clasificar su movimiento (Movimientos → Por resolver), para no duplicarlo. Elegí «Pendiente de pago».</p>
            ) : medio === 'MERCADOPAGO' ? (
              <p className="text-xs text-[#6B5D45]">Queda registrado como pagado con Mercado Pago y se vincula a su movimiento cuando llegue: no se crea otro movimiento.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <label className={etiqueta}>Cuenta
                  <select value={cuentaId} onChange={(e) => setCuentaId(e.target.value)} className={campo}>
                    <option value="">Elegir…</option>
                    {cuentasMedio.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                  </select>
                </label>
                <label className={etiqueta}>Fecha real del pago
                  <FechaInput value={fechaPago} min={fecha} onChange={(e) => setFechaPago(e.target.value)} className={campo} />
                </label>
              </div>
            )}
            {medio !== 'MERCADOPAGO' && fechaPago !== '' && fechaPago < fecha && <p className="text-xs text-red-700">El pago no puede ser anterior a la fecha del gasto.</p>}
            {conSalio && (
              <label className={etiqueta}>Salió de caja
                <NumeroInput min="0" step="0.01" value={salioTxt === '' ? (totalNum > 0 ? String(totalNum) : '') : salioTxt} onChange={(e) => setSalioTxt(e.target.value)} className={campo} />
                <span className="block text-[11px] text-[#8A7A5C]">{errorSalio ? <span className="text-red-700">{errorSalio}</span>
                  : difiere(totalNum, salio) ? <>La factura queda por {formatoPesos(totalNum)}; el gasto real es lo que salió de caja ({formatoPesos(salio)}).</>
                  : 'Si salió otro importe (redondeo, descuento), cambialo: ese es el gasto real.'}</span>
              </label>
            )}
            <ImpuestoDebCredCampo imp={imp} />
          </div>
        )}
      </fieldset>
      </>}
    </Modal>
  );
}

/**
 * Nuevo gasto with Factura A (owner 2026-11-26): the other taxes (perceptions) as printed, and the total computed — neto + the IVA of
 * each rate + the other taxes. Nothing to type twice.
 */
function TotalFacturaA({ fiscal, total, otros, onOtros }: { fiscal: FiscalForm; total: number; otros: ComponenteForm[]; onOtros: (o: ComponenteForm[]) => void }) {
  const setOtro = (i: number, p: Partial<ComponenteForm>) => onOtros(otros.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const ivas = fiscal.componentes.filter((c) => c.tax_kind === 'IVA');
  return (
    <div className="space-y-2">
      {otros.map((c, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
          <label className="text-xs text-gray-600">Impuesto
            <select value={c.tax_kind} onChange={(e) => setOtro(i, { tax_kind: e.target.value as TaxKind })} className={campo}>
              {OTROS_IMPUESTOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-600">Importe del impuesto
            <NumeroInput min="0" step="0.01" value={c.importe} onChange={(e) => setOtro(i, { importe: e.target.value })} className={campo} />
          </label>
          <button type="button" aria-label="Quitar impuesto" onClick={() => onOtros(otros.filter((_, j) => j !== i))} className="mb-1 text-xs text-[#A8552E] hover:underline">Quitar</button>
        </div>
      ))}
      <button type="button" onClick={() => onOtros([...otros, { tax_kind: 'PERCEPTION', base: '', alicuota: '', importe: '' }])}
        className="text-xs text-[#A8552E] hover:underline">+ Percepción u otro impuesto (opcional)</button>
      <div className="rounded-lg bg-stone-100 px-3 py-2 text-sm text-[#2C2419] space-y-0.5">
        <p>Neto: {fiscal.neto === '' ? '—' : formatoPesos(Number(fiscal.neto))}</p>
        {fiscal.neto !== '' && ivas.map((c) => <p key={c.alicuota}>IVA {c.alicuota.replace('.', ',')} %: {formatoPesos(Number(c.importe))}</p>)}
        <p className="font-semibold">Importe total (con IVA): {formatoPesos(total)} <span className="text-xs font-normal text-gray-500">— calculado</span></p>
      </div>
    </div>
  );
}

/** The three natures, on the existing internal values. */
export function SelectorNaturaleza({ value, onChange }: { value: PurchaseNature; onChange: (n: PurchaseNature) => void }) {
  return (
    <label className={etiqueta}>Naturaleza
      <select value={value} onChange={(e) => onChange(e.target.value as PurchaseNature)} className={campo}>
        {NATURALEZA_GASTO.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}


/**
 * Factura (owner 2026-11-25): visible, not folded. Three choices — sin factura, Factura A, otra (B, C, recibo) — plus the file and the
 * number. A Factura A asks for the neto, the IVA (rate + amount) and any other tax as printed, and is accepted only when they add up
 * to the expense total to the cent (fiscalDeGasto): its neto is the cost basis of a feed ingredient and the IVA crédito of the month.
 * Another document records the type only (neto = total). Without supplier the invoice identifies its issuer by CUIT (backend rule).
 */
export function BloqueComprobante({ value, onChange, conProveedor, conArchivos, conNumero = true, total, sinImportes = false }: {
  value: ComprobanteForm; onChange: (v: ComprobanteForm) => void; conProveedor: boolean; conArchivos: boolean; conNumero?: boolean; total: string;
  /** Nuevo gasto (owner 2026-11-26): only the kind of document and its file here; the amounts (neto, IVA) are loaded below. */
  sinImportes?: boolean;
}) {
  const set = (p: Partial<ComprobanteForm>) => onChange({ ...value, ...p });
  const f = value.fiscal;
  const setF = (p: Partial<FiscalForm>) => set({ fiscal: { ...f, ...p } });
  const setComp = (i: number, p: Partial<ComponenteForm>) => setF({ componentes: f.componentes.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  const clase: '' | 'A' | 'OTRA' = f.tipo === '' ? '' : f.tipo === 'INVOICE_A' ? 'A' : 'OTRA';
  // owner 2026-11-25: neto and IVA complete each other from the total (the one not typed is computed and recomputed)
  const editar = (campo: 'NETO' | number, valor: string) => setF(editarFacturaA(f, Number(total), campo, valor));
  useEffect(() => { if (sinImportes) return; const g = recalcularFacturaA(f, Number(total)); if (g !== f) onChange({ ...value, fiscal: g }); }, [total]);   // eslint-disable-line react-hooks/exhaustive-deps
  function elegirClase(c: '' | 'A' | 'OTRA') {
    if (c === '') set({ fiscal: { ...FISCAL_VACIO }, numero: '' });   // owner 2026-11-25: «Sin factura» has no invoice number
    else if (c === 'A') setF({ ...FISCAL_VACIO, tipo: 'INVOICE_A', componentes: [{ tax_kind: 'IVA', base: '', alicuota: ALICUOTAS_IVA[0], importe: '' }] });
    else setF({ ...FISCAL_VACIO, tipo: 'INVOICE_B' });
  }
  function elegirArchivos(lista: FileList | null) {
    const files = Array.from(lista ?? []);
    let error: unknown = null;
    try { validateAttachments(files); } catch (e) { error = files.length ? e : null; }
    set({ archivos: files, errorArchivo: error });
  }
  const dif = clase === 'A' ? diferenciaFacturaA(f, Number(total)) : null;
  return (
    <fieldset className="border border-[#E4DCC8] rounded-lg p-2 space-y-2">
      <legend className="text-sm text-[#8A6A2E] px-1">Factura o comprobante (opcional)</legend>
      <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Factura">
        {([['', 'Sin factura'], ['A', 'Factura A'], ['OTRA', 'Otra (B, C, recibo)']] as const).map(([c, l]) => (
          <button key={c} type="button" role="radio" aria-checked={clase === c} onClick={() => elegirClase(c)}
            className={`py-1.5 rounded text-xs font-medium ${clase === c ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700'}`}>{l}</button>
        ))}
      </div>
      {clase === 'OTRA' && (
        <label className={etiqueta}>Tipo de comprobante
          <select value={f.tipo} onChange={(e) => setF({ tipo: e.target.value as FiscalDocumentType })} className={campo}>
            {TIPO_OTRA.map(([t, l]) => <option key={t} value={t}>{l}</option>)}
          </select>
        </label>
      )}
      {conNumero && clase !== '' && (
        <label className={etiqueta}>Nº de factura (opcional)
          <input type="text" value={value.numero} onChange={(e) => set({ numero: e.target.value })} maxLength={100} placeholder="0001-00001234" className={campo} />
        </label>
      )}
      {clase === 'A' && !sinImportes && (
        <div className="space-y-2">
          <label className={etiqueta}>Neto gravado (sin IVA){f.auto === 'NETO' && <span className="ml-1 text-[11px] font-normal text-gray-500">(calculado)</span>}
            <NumeroInput min="0" step="0.01" value={f.neto} onChange={(e) => editar('NETO', e.target.value)} className={campo} />
          </label>
          {f.componentes.map((c, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
              {c.tax_kind === 'IVA' ? (
                <label className="text-xs text-gray-600">IVA
                  <select value={c.alicuota} onChange={(e) => setComp(i, { alicuota: e.target.value })} className={campo}>
                    {ALICUOTAS_IVA.map((a) => <option key={a} value={a}>{a.replace('.', ',')} %</option>)}
                  </select>
                </label>
              ) : (
                <label className="text-xs text-gray-600">Impuesto
                  <select value={c.tax_kind} onChange={(e) => setComp(i, { tax_kind: e.target.value as TaxKind })} className={campo}>
                    {OTROS_IMPUESTOS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
              )}
              <label className="text-xs text-gray-600">Importe del impuesto{i === 0 && f.auto === 'IVA' && <span className="ml-1 text-[11px] text-gray-500">(calculado)</span>}
                <NumeroInput min="0" step="0.01" value={c.importe} onChange={(e) => editar(i, e.target.value)} className={campo} />
              </label>
              <button type="button" aria-label="Quitar impuesto" disabled={i === 0} onClick={() => setF(recalcularFacturaA({ ...f, componentes: f.componentes.filter((_, j) => j !== i) }, Number(total)))}
                className="mb-1 text-xs text-[#A8552E] hover:underline disabled:invisible">Quitar</button>
            </div>
          ))}
          <div className="flex gap-3">
            <button type="button" onClick={() => setF({ componentes: [...f.componentes, { tax_kind: 'IVA', base: '', alicuota: ALICUOTAS_IVA[1], importe: '' }] })}
              className="text-xs text-[#A8552E] hover:underline">+ Otra alícuota de IVA</button>
            <button type="button" onClick={() => setF({ componentes: [...f.componentes, { tax_kind: 'PERCEPTION', base: '', alicuota: '', importe: '' }] })}
              className="text-xs text-[#A8552E] hover:underline">+ Percepción u otro impuesto</button>
          </div>
          {dif === null ? <p className="text-xs text-gray-500">Cargá el neto y los impuestos tal como figuran en la factura: tienen que sumar el importe total.</p>
            : dif === 0 ? <p className="text-xs text-green-700">Neto + impuestos = importe total {formatoPesos(Number(total))}.</p>
              : <p className="text-xs text-red-700" role="alert">Neto + impuestos no da el importe total: {dif > 0 ? 'faltan' : 'sobran'} {formatoPesos(Math.abs(dif) / 100)}.</p>}
        </div>
      )}
      {!conProveedor && clase !== '' && (
        <div className="grid grid-cols-2 gap-2">
          <label className={etiqueta}>CUIT del emisor
            <input type="text" inputMode="numeric" value={value.cuitEmisor} onChange={(e) => set({ cuitEmisor: e.target.value })} placeholder="30-12345678-9" className={campo} />
          </label>
          <label className={etiqueta}>Razón social (opcional)
            <input type="text" value={value.nombreEmisor} onChange={(e) => set({ nombreEmisor: e.target.value })} maxLength={120} className={campo} />
          </label>
          {value.cuitEmisor !== '' && cuitOrNull(value.cuitEmisor) === null && <p className="col-span-2 text-xs text-red-700">El CUIT tiene 11 dígitos.</p>}
        </div>
      )}
      {conArchivos && (
        <label className={etiqueta}>{clase === '' ? 'Foto del ticket o comprobante (opcional)' : 'Foto o PDF de la factura (opcional)'}
          <input type="file" multiple accept={Object.keys(ATTACHMENT_TYPES).join(',')} onChange={(e) => elegirArchivos(e.target.files)} className={campo} />
          <span className="block text-xs text-gray-500">PDF, JPG, PNG o WebP; hasta 10 MB.</span>
        </label>
      )}
    </fieldset>
  );
}

export function RectificarCompraModal({ compra, onClose }: { compra: PurchaseRow; onClose: () => void }) {
  const { rectifyPurchase } = useTreasuryMutations();
  const [neto, setNeto] = useState(compra.amount_net === compra.amount_total ? '' : String(compra.amount_net));   // empty = same as total
  const [total, setTotal] = useState(String(compra.amount_total));
  const sinLineas = compra.lineas.length === 0;
  const [lineas, setLineas] = useState<PurchaseLineInput[]>(compra.lineas.map((l) => ({
    producto_id: l.producto_id, feed_ingredient_id: l.feed_ingredient_id, descripcion: l.descripcion, cantidad: l.cantidad,
    unit_type: l.unit_type, precio_unitario: l.precio_unitario,
  })));
  const [motivo, setMotivo] = useState('');
  const set = (i: number, k: 'cantidad' | 'precio_unitario', v: string) =>
    setLineas((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: Number(v) } : l)));
  const puede = Number(total) > 0 && motivo.trim() !== '' && (sinLineas || lineas.length > 0);
  // D-WALK-4: rectify_purchase needs lines; a purchase recorded without items is rectified with one default line
  const lineasEnvio = (): PurchaseLineInput[] => (sinLineas ? [{ ...LINEA_VACIA, descripcion: 'Compra', cantidad: 1, precio_unitario: Number(total) }] : lineas);

  return (
    <Modal titulo={`Rectificar compra — ${compra.supplier_nombre}`} onClose={onClose} puedeGuardar={puede} guardando={rectifyPurchase.isPending}
      error={rectifyPurchase.error} textoGuardar="Rectificar"
      onSubmit={() => rectifyPurchase.mutate({ purchaseId: compra.id, amountNet: neto === '' ? Number(total) : Number(neto), amountTotal: Number(total), lines: lineasEnvio(), reason: motivo },
        { onSuccess: onClose })}>
      <label className={etiqueta}>Total
        <NumeroInput min="0" step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} className={campo} />
      </label>
      <details className="border border-[#E4DCC8] rounded-lg p-2">
        <summary className="text-sm text-[#8A6A2E] cursor-pointer">Más datos</summary>
        <label className={etiqueta}>Neto (si es distinto del total)
          <NumeroInput min="0" step="0.01" value={neto} placeholder={total} onChange={(e) => setNeto(e.target.value)} className={campo} />
        </label>
      </details>
      {sinLineas && <p className="text-xs text-gray-500">La compra no tiene ítems: se registra como un único ítem "Compra" por el total.</p>}
      {lineas.map((l, i) => (
        <div key={i} className="border border-[#E4DCC8] rounded-lg p-2">
          <p className="text-xs font-medium text-gray-700">{l.descripcion} ({l.unit_type})</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-gray-600">Cantidad
              <NumeroInput min="0" step="0.0001" value={l.cantidad} onChange={(e) => set(i, 'cantidad', e.target.value)} className={campo} />
            </label>
            <label className="text-xs text-gray-600">Precio unitario
              <NumeroInput min="0" step="0.01" value={l.precio_unitario} onChange={(e) => set(i, 'precio_unitario', e.target.value)} className={campo} />
            </label>
          </div>
        </div>
      ))}
      <label className={etiqueta}>Motivo de la rectificación
        <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} />
      </label>
      <p className="text-xs text-gray-500">Los comprobantes adjuntos pasan a la nueva versión. La deuda con el proveedor la ajusta el sistema.</p>
    </Modal>
  );
}

export function FleteModal({ onClose }: { onClose: () => void }) {
  const { registerFreight } = useTreasuryMutations();
  const proveedores = useSuppliers();
  const categorias = useExpenseCategories();
  const [fecha, setFecha] = useState(getTodayDate());
  const [monto, setMonto] = useState('');
  const [categoriaId, setCategoriaId] = useState('');
  const [proveedorId, setProveedorId] = useState('');
  const [documento, setDocumento] = useState('');
  const [clave] = useState(() => `FLT-${crypto.randomUUID()}`);   // idempotency: one per opened form
  const puede = fecha !== '' && Number(monto) > 0 && categoriaId !== '';

  return (
    <Modal titulo="Registrar flete" onClose={onClose} puedeGuardar={puede} guardando={registerFreight.isPending} error={registerFreight.error ?? proveedores.error ?? categorias.error}
      onSubmit={() => registerFreight.mutate({
        economicDate: fecha, amount: Number(monto), categoryId: categoriaId, idempotencyKey: clave, supplierId: proveedorId || null, documentRef: documento,
      }, { onSuccess: onClose })}>
      <label className={etiqueta}>Fecha
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      <label className={etiqueta}>Monto
        <NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
      </label>
      <SelectorCategoria subcategoriaId={categoriaId} onSubcategoria={setCategoriaId} campo={campo} etiqueta={etiqueta} />
      <label className={etiqueta}>Transportista (opcional)
        <select value={proveedorId} onChange={(e) => setProveedorId(e.target.value)} className={campo}>
          <option value="">Sin proveedor</option>
          {(proveedores.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Comprobante (opcional)
        <input type="text" value={documento} onChange={(e) => setDocumento(e.target.value)} className={campo} />
      </label>
    </Modal>
  );
}

export function AsignarFleteModal({ purchaseId, fletes, onClose }: { purchaseId: string; fletes: FreightRow[]; onClose: () => void }) {
  const { assignFreight } = useTreasuryMutations();
  const [fleteId, setFleteId] = useState('');
  const [monto, setMonto] = useState('');
  const puede = fleteId !== '' && Number(monto) > 0;

  return (
    <Modal titulo="Asignar flete a la compra" onClose={onClose} puedeGuardar={puede} guardando={assignFreight.isPending} error={assignFreight.error}
      textoGuardar="Asignar"
      onSubmit={() => assignFreight.mutate({ freightId: fleteId, purchaseId, amount: Number(monto) }, { onSuccess: onClose })}>
      {fletes.length === 0 && <p className="text-sm text-[#8A7A5C]">No hay fletes registrados. Usá "Registrar flete" primero.</p>}
      <label className={etiqueta}>Flete
        <select value={fleteId} onChange={(e) => setFleteId(e.target.value)} className={campo}>
          <option value="">Elegir flete…</option>
          {fletes.map((f) => <option key={f.id} value={f.id}>{formatearFechaLocal(f.economic_date)} · {f.supplier_nombre ?? 'Sin proveedor'} · {formatoPesos(f.amount)}</option>)}
        </select>
      </label>
      <label className={etiqueta}>Monto a asignar
        <NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} />
      </label>
    </Modal>
  );
}

// ── D-FISCAL-4 / D-FISCAL-5: fiscal data of a purchase (ADR-015) — the document types of «Otra (B, C, recibo)» ───────────────────────
const TIPO_OTRA: [FiscalDocumentType, string][] = [['INVOICE_B', 'Factura B'], ['INVOICE_C', 'Factura C'], ['RECEIPT', 'Recibo'], ['OTHER', 'Otro']];
