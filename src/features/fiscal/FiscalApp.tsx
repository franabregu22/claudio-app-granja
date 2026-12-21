import { useState } from 'react';
import { useAuth } from '../../auth/useAuth';
import {
  cuitOrNull, documentNumber, FISCAL_DIRECTIONS, FISCAL_DOCUMENT_TYPES, SOLO_IVA_NOTE, TAX_KINDS, firstOfMonth, type ComponentInput, type FiscalDirection, type FiscalDocumentType,
  estadoCuotas, fechasMensuales, type CuotaEstado, type InstallmentInput, type ObligationRow, type TaxKind,
} from '../../target/fiscal';
import { errorMessage } from '../../target/messages';
import { getTodayDate } from '../../utils/dateUtils';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { BloqueoMp, useEsCuentaMp } from '../caja/MovimientoMp';
import { ImpuestoDebCredCampo, useImpuestoDebCred } from '../caja/ImpuestoDebCred';
import { useClients, useSuppliers } from '../caja/useTreasury';
import { formatoPesos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { useFiscalDocuments, useFiscalMutations, useFiscalPayments, useFiscalPeriods, useObligations } from '../feria/useFeriaFiscal';
import { NumeroInput } from '../../components/NumeroInput';
import { repartirEnCuotas, sumarCuotas } from './cuotas';
import { CobrosMpFacturar, DebitosCreditos, LibroIva, PosicionIva } from './Solapas';
import { FechaInput } from '../../components/FechaInput';

type Solapa = 'POSICION' | 'FACTURAR' | 'DEBCRED' | 'LIBRO' | 'OBLIGACIONES';
const SOLAPAS: [Solapa, string][] = [['POSICION', 'Posición IVA'], ['FACTURAR', 'Cobros MP a facturar'], ['DEBCRED', 'Débitos y créditos'], ['LIBRO', 'Libro IVA'], ['OBLIGACIONES', 'Obligaciones y pagos']];

const TIPO: Record<FiscalDocumentType, string> = {
  INVOICE_A: 'Factura A', INVOICE_B: 'Factura B', INVOICE_C: 'Factura C', CREDIT_NOTE: 'Nota de crédito', DEBIT_NOTE: 'Nota de débito', RECEIPT: 'Recibo', OTHER: 'Otro',
};
const DIRECCION: Record<FiscalDirection, string> = { DEBITO: 'Débito fiscal (venta)', CREDITO: 'Crédito fiscal (compra)' };
const ESTADO: Record<ObligationRow['status'], string> = { PENDING: 'Pendiente', PARTIALLY_PAID: 'Pago parcial', PAID: 'Pagada', CANCELLED: 'Anulada' };

/**
 * Fiscal (F27-F, ADMIN; ADR-015 report-first). First the consolidated position (report_fiscal_period as reported:
 * loaded debit / credit, credit notes already reversed, the backend's informational "Diferencia del período"), then
 * obligations, payments and the documents. Purchase documents are entered from Nueva compra; "Registrar comprobante
 * manual" is the secondary path for sales and standalone documents (sales linkage deferred). The target does not issue documents to
 * AFIP / ARCA: nothing here contacts an external fiscal service. Periods, duplicates, installment totals,
 * overpayment and statuses are the backend's rules.
 */
export function FiscalApp() {
  const { rol } = useAuth();
  const docs = useFiscalDocuments();
  const obligaciones = useObligations();
  const periodos = useFiscalPeriods();
  const pagos = useFiscalPayments();
  const [modal, setModal] = useState<'documento' | 'obligacion' | { o: ObligationRow; cuota?: CuotaEstado } | null>(null);
  const [fechasDe, setFechasDe] = useState<ObligationRow | null>(null);   // 0172
  // owner 2026-11-26: four tabs; the Libro IVA opens on the current month (or the month tapped in Posición IVA)
  const [solapa, setSolapa] = useState<Solapa>('POSICION');
  const [periodoLibro, setPeriodoLibro] = useState(() => `${getTodayDate().slice(0, 7)}-01`);
  const [filtroObl, setFiltroObl] = useState('');   // YYYY-MM; '' = every period

  if (rol !== 'ADMIN') {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center">
        <div className="bg-white p-8 rounded-lg text-center max-w-sm mx-4">
          <p className="text-lg font-semibold text-gray-800">Acceso restringido</p>
          <p className="text-gray-600 mt-2">Solo un administrador puede gestionar la información fiscal.</p>
        </div>
      </div>
    );
  }
  const error = docs.error ?? obligaciones.error ?? periodos.error ?? pagos.error;

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-4 md:px-6 pt-6 pb-20 space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Granja Santo Tomás</p>
        <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Fiscal</h1>
        <p className="text-xs text-[#8A7A5C] mt-1">Posición fiscal consolidada a partir de lo cargado. Las facturas de compra se cargan en Caja → Cuentas a pagar → Compras y fletes. La aplicación no emite comprobantes ante AFIP / ARCA.</p>
      </div>
      {error ? <div className="bg-red-100 border border-red-300 text-red-800 px-3 py-2 rounded text-sm">{errorMessage(error)}</div> : null}

      <div className="flex flex-wrap gap-1 border-b border-[#E4DCC8]" role="tablist" aria-label="Fiscal">
        {SOLAPAS.map(([k, t]) => (
          <button key={k} type="button" role="tab" aria-selected={solapa === k} onClick={() => setSolapa(k)}
            className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 ${solapa === k ? 'border-[#A8552E] text-[#A8552E]' : 'border-transparent text-[#6B5D45] hover:text-[#2C2419]'}`}>{t}</button>
        ))}
      </div>

      {solapa === 'POSICION' && (periodos.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
        : <PosicionIva periodos={periodos.data ?? []} obligaciones={obligaciones.data ?? []} onVerMes={(p) => { setPeriodoLibro(p); setSolapa('LIBRO'); }} />)}
      {solapa === 'FACTURAR' && <CobrosMpFacturar />}
      {solapa === 'DEBCRED' && <DebitosCreditos />}
      {solapa === 'LIBRO' && (
        <>
          <LibroIva periodo={periodoLibro} onPeriodo={setPeriodoLibro} />
          <button onClick={() => setModal('documento')} className="text-xs text-[#A8552E] hover:underline">Registrar comprobante manual</button>
        </>
      )}

      {solapa === 'OBLIGACIONES' && <>
      <section>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Obligaciones</p>
          <span className="flex items-center gap-2">
            <label className="text-xs text-gray-600 flex items-center gap-1">Período
              <input type="month" value={filtroObl} onChange={(e) => setFiltroObl(e.target.value)} className="border border-[#D8CDB0] rounded px-2 py-1 text-xs" />
              {filtroObl && <button type="button" onClick={() => setFiltroObl('')} className="text-[#A8552E] hover:underline">todos</button>}
            </label>
            <button onClick={() => setModal('obligacion')} className="text-sm px-3 py-1.5 bg-amber-600 text-white rounded-lg hover:bg-amber-700">Registrar obligación</button>
          </span>
        </div>
        {(obligaciones.data ?? []).length === 0 ? <p className="text-sm text-[#8A7A5C]">Sin obligaciones.</p> : (
          <div className="space-y-2">
            {(obligaciones.data ?? []).filter((o) => !filtroObl || o.fiscal_period.startsWith(filtroObl)).map((o) => (
              <div key={o.id} className="bg-white rounded-lg border border-[#E4DCC8] p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span>
                  <b className="text-amber-900">{o.tax_kind}</b> · período {o.fiscal_period.slice(0, 7)} · {formatoPesos(o.amount)}
                  {o.due_date && <> · vence {o.due_date}</>}
                  {o.installments.length > 0 && <span className="text-[#8A7A5C]"> · {o.installments.length} cuotas</span>}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-xs px-2 py-0.5 rounded bg-stone-100">{ESTADO[o.status]}</span>
                  {(o.status === 'PENDING' || o.status === 'PARTIALLY_PAID') && (
                    <button onClick={() => setModal({ o })} className="text-xs px-2 py-1 rounded bg-amber-100 text-amber-900 hover:bg-amber-200">Pagar</button>
                  )}
                </span>
              </div>
              {o.installments.length > 0 && (
                <Cuotas cuotas={estadoCuotas(o, pagos.data ?? [])} pagable={o.status === 'PENDING' || o.status === 'PARTIALLY_PAID'}
                  onPagar={(cuota) => setModal({ o, cuota })} onFechas={() => setFechasDe(o)} />
              )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-2">Pagos</p>
        {(pagos.data ?? []).length === 0 ? <p className="text-sm text-[#8A7A5C]">Sin pagos.</p> : (
          <div className="space-y-1 text-sm">
            {(pagos.data ?? []).filter((p) => !filtroObl || (p.fiscal_period ?? '').startsWith(filtroObl)).map((p) => (
              <p key={p.id} className="text-gray-700">{p.effective_date} · {p.tax_kind ?? '—'} {p.fiscal_period?.slice(0, 7) ?? ''} · {formatoPesos(p.amount)}{p.cuenta ? ` · ${p.cuenta}` : ''}</p>
            ))}
          </div>
        )}
      </section>

      <p className="text-xs text-gray-500">Al pagar una obligación elegís la cuenta: el pago sale de esa cuenta y queda en Caja. El IVA no es un gasto, así que no va a Resultados.</p>
      </>}

      {modal === 'documento' && <DocumentoModal onClose={() => setModal(null)} />}
      {modal === 'obligacion' && <ObligacionModal onClose={() => setModal(null)} />}
      {modal && typeof modal === 'object' && <PagoModal obligacion={modal.o} cuota={modal.cuota} onClose={() => setModal(null)} />}
      {fechasDe && <FechasCuotasModal obligacion={fechasDe} cuotas={estadoCuotas(fechasDe, pagos.data ?? [])}
        conPagoSinCuota={(pagos.data ?? []).some((p) => p.fiscal_obligation_id === fechasDe.id && !p.installment_id)} onClose={() => setFechasDe(null)} />}
    </div>
  );
}

function DocumentoModal({ onClose }: { onClose: () => void }) {
  const { document: registrarDoc } = useFiscalMutations();
  const proveedores = useSuppliers();
  const clientes = useClients();
  const [tipo, setTipo] = useState<FiscalDocumentType>('INVOICE_A');
  const [direccion, setDireccion] = useState<FiscalDirection>('CREDITO');
  const [fecha, setFecha] = useState(getTodayDate());
  const [periodo, setPeriodo] = useState(getTodayDate().slice(0, 7));
  const [contraparteId, setContraparteId] = useState('');
  const [numero, setNumero] = useState('');
  const [puntoVenta, setPuntoVenta] = useState('');
  const [emisorPorCuit, setEmisorPorCuit] = useState(false);   // ADR-024: issuer by CUIT, no registered supplier
  const [cuit, setCuit] = useState('');
  const [razonSocial, setRazonSocial] = useState('');
  const [neto, setNeto] = useState('');
  const [total, setTotal] = useState('');
  const [componentes, setComponentes] = useState<ComponentInput[]>([]);
  const setComp = (i: number, patch: Partial<ComponentInput>) => setComponentes((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const lista = direccion === 'CREDITO' ? proveedores.data ?? [] : clientes.data ?? [];
  const porCuit = direccion === 'CREDITO' && emisorPorCuit;
  const contraparteOk = porCuit ? cuitOrNull(cuit) !== null : contraparteId !== '';
  const puede = fecha !== '' && periodo !== '' && contraparteOk && neto !== '' && Number(total) > 0;
  const soloIva = () => {   // the fiscal-only VAT credit: a received document with its IVA, nothing else
    setDireccion('CREDITO');
    setComponentes((cs) => (cs.some((c) => c.tax_kind === 'IVA') ? cs : [...cs, { tax_kind: 'IVA', direction: 'CREDITO', base_amount: Number(neto) || 0, rate_applied: 21, tax_amount: 0 }]));
  };

  return (
    <Modal titulo="Registrar comprobante manual" onClose={onClose} puedeGuardar={puede} guardando={registrarDoc.isPending}
      error={registrarDoc.error ?? proveedores.error ?? clientes.error} textoGuardar="Registrar"
      onSubmit={() => registrarDoc.mutate({
        type: tipo, direction: direccion, date: fecha, fiscalPeriod: firstOfMonth(`${periodo}-01`), netAmount: Number(neto), totalAmount: Number(total),
        components: componentes.map((c) => ({ ...c, direction: direccion })),
        supplierId: direccion === 'CREDITO' && !porCuit ? contraparteId : null, clienteId: direccion === 'DEBITO' ? contraparteId : null,
        externalNumber: documentNumber(puntoVenta, numero), issuerTaxId: porCuit ? cuitOrNull(cuit) : null, issuerName: porCuit ? razonSocial.trim() || null : null,
      }, { onSuccess: onClose })}>
      <div className="bg-amber-50 border border-amber-200 rounded p-2 text-xs text-amber-900 space-y-1">
        <p>{SOLO_IVA_NOTE}</p>
        <button type="button" onClick={soloIva} className="underline">Cargar como «Solo crédito fiscal IVA»</button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Tipo
          <select value={tipo} onChange={(e) => setTipo(e.target.value as FiscalDocumentType)} className={campo}>
            {FISCAL_DOCUMENT_TYPES.map((t) => <option key={t} value={t}>{TIPO[t]}</option>)}
          </select>
        </label>
        <label className={etiqueta}>Dirección
          <select value={direccion} onChange={(e) => { setDireccion(e.target.value as FiscalDirection); setContraparteId(''); }} className={campo}>
            {FISCAL_DIRECTIONS.map((d) => <option key={d} value={d}>{DIRECCION[d]}</option>)}
          </select>
        </label>
      </div>
      {direccion === 'CREDITO' && (
        <label className="text-xs text-gray-600 flex items-center gap-1">
          <input type="checkbox" checked={emisorPorCuit} onChange={(e) => setEmisorPorCuit(e.target.checked)} />
          El emisor no es un proveedor registrado (identificarlo por CUIT)
        </label>
      )}
      {porCuit ? (
        <div className="grid grid-cols-2 gap-2">
          <label className={etiqueta}>CUIT del emisor<input type="text" inputMode="numeric" value={cuit} onChange={(e) => setCuit(e.target.value)} placeholder="20-12345678-6" className={campo} /></label>
          <label className={etiqueta}>Razón social (opcional)<input type="text" maxLength={120} value={razonSocial} onChange={(e) => setRazonSocial(e.target.value)} className={campo} /></label>
        </div>
      ) : (
        <label className={etiqueta}>{direccion === 'CREDITO' ? 'Proveedor' : 'Cliente'}
          <select value={contraparteId} onChange={(e) => setContraparteId(e.target.value)} className={campo}>
            <option value="">Elegir…</option>
            {lista.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select>
        </label>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Fecha<FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} /></label>
        <label className={etiqueta}>Período fiscal<input type="month" value={periodo} onChange={(e) => setPeriodo(e.target.value)} className={campo} /></label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Punto de venta (opcional)<input type="text" inputMode="numeric" value={puntoVenta} onChange={(e) => setPuntoVenta(e.target.value)} placeholder="0001" className={campo} /></label>
        <label className={etiqueta}>Número (opcional)<input type="text" inputMode="numeric" value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="00004321" className={campo} /></label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Neto<NumeroInput min="0" step="0.01" value={neto} onChange={(e) => setNeto(e.target.value)} className={campo} /></label>
        <label className={etiqueta}>Total<NumeroInput min="0" step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} className={campo} /></label>
      </div>
      <div>
        <div className="flex items-center justify-between">
          <p className={etiqueta}>Impuestos del comprobante</p>
          <button type="button" onClick={() => setComponentes((cs) => [...cs, { tax_kind: 'IVA', direction: direccion, base_amount: 0, rate_applied: 21, tax_amount: 0 }])}
            className="text-xs text-[#A8552E] hover:underline">+ Agregar impuesto</button>
        </div>
        {componentes.map((c, i) => (
          <div key={i} className="grid grid-cols-4 gap-2 mt-2 items-end">
            <select value={c.tax_kind} onChange={(e) => setComp(i, { tax_kind: e.target.value as TaxKind })} className={campo}>
              {TAX_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
            <label className="text-xs text-gray-600">Base<NumeroInput min="0" step="0.01" value={c.base_amount} onChange={(e) => setComp(i, { base_amount: Number(e.target.value) })} className={campo} /></label>
            <label className="text-xs text-gray-600">Alícuota %<NumeroInput min="0" step="0.01" value={c.rate_applied} onChange={(e) => setComp(i, { rate_applied: Number(e.target.value) })} className={campo} /></label>
            <label className="text-xs text-gray-600">Impuesto<NumeroInput min="0" step="0.01" value={c.tax_amount} onChange={(e) => setComp(i, { tax_amount: Number(e.target.value) })} className={campo} /></label>
          </div>
        ))}
        <p className="text-xs text-gray-500 mt-1">Cargá el impuesto tal como figura en el comprobante.</p>
      </div>
    </Modal>
  );
}

function ObligacionModal({ onClose }: { onClose: () => void }) {
  const { obligation } = useFiscalMutations();
  const [impuesto, setImpuesto] = useState<TaxKind>('IVA');
  const [periodo, setPeriodo] = useState(getTodayDate().slice(0, 7));
  const [montoEscrito, setMonto] = useState('');
  const [vence, setVence] = useState('');
  // owner 2026-11-24: the amount of each instalment as typed (a string: «85550,25» keeps its comma while typing)
  const [cuotas, setCuotas] = useState<{ monto: string; due_date: string }[]>([]);
  // REPARTIR: the total split into equal instalments; SUMAR: the instalments typed one by one make the total
  const [modo, setModo] = useState<'REPARTIR' | 'SUMAR'>('REPARTIR');
  const setCuota = (i: number, patch: Partial<{ monto: string; due_date: string }>) => setCuotas((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const conCuotas = cuotas.length > 0;
  const montosCuotas = !conCuotas ? [] : modo === 'REPARTIR' ? repartirEnCuotas(Number(montoEscrito), cuotas.length) : cuotas.map((c) => Number(c.monto) || 0);
  const monto = conCuotas && modo === 'SUMAR' ? sumarCuotas(montosCuotas) : Number(montoEscrito);
  const instalments: InstallmentInput[] = cuotas.map((c, i) => ({ installment_number: i + 1, amount: montosCuotas[i], due_date: c.due_date || null }));
  const puede = periodo !== '' && monto > 0 && instalments.every((c) => c.amount > 0 && !!c.due_date);
  // switching mode keeps the amounts on screen: into SUMAR the split parts become editable; into REPARTIR the sum becomes the total
  const cambiarModo = (m: 'REPARTIR' | 'SUMAR') => {
    if (m === modo) return;
    if (m === 'SUMAR') setCuotas((cs) => cs.map((c, i) => ({ ...c, monto: montosCuotas[i] ? String(montosCuotas[i]) : '' })));
    else if (monto > 0) setMonto(String(monto));
    setModo(m);
  };
  return (
    <Modal titulo="Registrar obligación fiscal" onClose={onClose} puedeGuardar={puede} guardando={obligation.isPending} error={obligation.error} textoGuardar="Registrar"
      onSubmit={() => obligation.mutate({ taxKind: impuesto, fiscalPeriod: firstOfMonth(`${periodo}-01`), amount: monto, dueDate: vence || null, installments: instalments },
        { onSuccess: onClose })}>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Impuesto
          <select value={impuesto} onChange={(e) => setImpuesto(e.target.value as TaxKind)} className={campo}>
            {TAX_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        <label className={etiqueta}>Período<input type="month" value={periodo} onChange={(e) => setPeriodo(e.target.value)} className={campo} /></label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>{conCuotas && modo === 'SUMAR' ? 'Monto (suma de las cuotas)' : 'Monto'}
          {conCuotas && modo === 'SUMAR'
            ? <input type="text" readOnly value={formatoPesos(monto)} className={`${campo} bg-stone-100`} aria-label="Monto total" />
            : <NumeroInput min="0" step="0.01" value={montoEscrito} onChange={(e) => setMonto(e.target.value)} className={campo} />}
        </label>
        <label className={etiqueta}>Vencimiento (opcional)<FechaInput value={vence} onChange={(e) => setVence(e.target.value)} className={campo} /></label>
      </div>
      <div>
        <div className="flex items-center justify-between">
          <p className={etiqueta}>Cuotas (opcional)</p>
          <span className="flex items-center gap-3">
            {conCuotas && <button type="button" onClick={() => setCuotas((cs) => cs.slice(0, -1))} className="text-xs text-[#8A7A5C] hover:underline">− Quitar cuota</button>}
            <button type="button" onClick={() => setCuotas((cs) => [...cs, { monto: '', due_date: getTodayDate() }])}
              className="text-xs text-[#A8552E] hover:underline">+ Agregar cuota</button>
          </span>
        </div>
        {conCuotas && (
          <div className="flex gap-1 mt-2" role="group" aria-label="Cómo se cargan las cuotas">
            {([['REPARTIR', 'Repartir el monto en cuotas iguales'], ['SUMAR', 'Cargar cada cuota y sumarlas']] as const).map(([m, t]) => (
              <button key={m} type="button" aria-pressed={modo === m} onClick={() => cambiarModo(m)}
                className={`flex-1 text-xs px-2 py-1.5 rounded border ${modo === m ? 'bg-[#3D3424] text-white border-[#3D3424]' : 'bg-white border-[#E4DCC8] text-[#6B5D45]'}`}>{t}</button>
            ))}
          </div>
        )}
        {cuotas.map((c, i) => (
          <div key={i} className="grid grid-cols-3 gap-2 mt-2 items-end">
            <p className="text-sm text-gray-700 pb-2">Cuota {i + 1}</p>
            <label className="text-xs text-gray-600">Monto
              {modo === 'REPARTIR'
                ? <input type="text" readOnly value={montosCuotas[i] > 0 ? formatoPesos(montosCuotas[i]) : ''} className={`${campo} bg-stone-100`} />
                : <NumeroInput min="0" step="0.01" value={c.monto} onChange={(e) => setCuota(i, { monto: e.target.value })} className={campo} />}
            </label>
            <label className="text-xs text-gray-600">Vence<FechaInput value={c.due_date} onChange={(e) => setCuota(i, { due_date: e.target.value })} className={campo} /></label>
          </div>
        ))}
        {conCuotas && (
          <p className="text-xs text-gray-500 mt-1">
            {modo === 'REPARTIR' ? 'El monto se reparte en partes iguales; los centavos que sobran van a la última cuota.' : 'El monto total es la suma de las cuotas.'}
          </p>
        )}
      </div>
    </Modal>
  );
}

const fechaCorta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const CHIP: Record<CuotaEstado['estado'], [string, string]> = {
  PAGADA: ['Pagada', 'bg-green-100 text-green-800'], PARCIAL: ['Pago parcial', 'bg-amber-100 text-amber-900'], PENDIENTE: ['Por pagar', 'bg-stone-100 text-stone-700'],
};

/** Owner 2026-12-03: every cuota of the obligation, paid (date, account) and pending (with its own «Pagar»). */
function Cuotas({ cuotas, pagable, onPagar, onFechas }: { cuotas: CuotaEstado[]; pagable: boolean; onPagar: (c: CuotaEstado) => void; onFechas: () => void }) {
  const pagadas = cuotas.filter((c) => c.estado === 'PAGADA').length;
  return (
    <div className="mt-2 border-t border-[#EFE8D8] pt-2">
      <div className="flex items-center justify-between gap-2 mb-1">
        <p className="text-xs text-[#8A7A5C]">Cuotas: {pagadas} pagadas · {cuotas.length - pagadas} por pagar</p>
        {pagable && <button type="button" onClick={onFechas} className="text-xs text-[#A8552E] hover:underline">Editar fechas</button>}
      </div>
      <ul className="space-y-1">
        {cuotas.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#2C2419]">
              Cuota {c.installment_number} · {formatoPesos(c.amount)}{c.due_date ? ` · vence ${fechaCorta(c.due_date)}` : ''}
              {c.pagos.length > 0 && (
                <span className="text-[#8A7A5C]"> · pagada {c.pagos.map((p) => `${fechaCorta(p.fecha)}${p.cuenta ? ` desde ${p.cuenta}` : ''}`).join(', ')}</span>
              )}
              {c.estado === 'PARCIAL' && <span className="text-[#8A7A5C]"> · falta {formatoPesos(c.pendiente)}</span>}
            </span>
            <span className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded ${CHIP[c.estado][1]}`}>{CHIP[c.estado][0]}</span>
              {pagable && c.estado !== 'PAGADA' && (
                <button type="button" onClick={() => onPagar(c)} className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 hover:bg-amber-200">Pagar</button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Also opened from Caja → Cuentas a pagar (owner 2026-12-14: the tax obligations are there too). */
/**
 * 0172 (owner 2026-12-21): correct the due dates of the cuotas without payments — one by one, or «mensual desde» (the same day every month
 * from the first cuota to change). The backend refuses a cuota with a payment and an obligation with a payment not tied to a cuota.
 */
function FechasCuotasModal({ obligacion, cuotas, conPagoSinCuota, onClose }: { obligacion: ObligationRow; cuotas: CuotaEstado[]; conPagoSinCuota: boolean; onClose: () => void }) {
  const { fechas } = useFiscalMutations();
  const libres = cuotas.filter((c) => c.pagos.length === 0);
  const [valores, setValores] = useState<Record<number, string>>(() => Object.fromEntries(libres.map((c) => [c.installment_number, c.due_date ?? ''])));
  const [desde, setDesde] = useState('');
  const [motivo, setMotivo] = useState('');
  const cambios = libres.filter((c) => valores[c.installment_number] && valores[c.installment_number] !== c.due_date)
    .map((c) => ({ installment_number: c.installment_number, due_date: valores[c.installment_number] }));
  const puede = !conPagoSinCuota && cambios.length > 0 && libres.every((c) => valores[c.installment_number] !== '') && motivo.trim() !== '';
  const aplicarMensual = () => {
    if (!desde) return;
    const f = fechasMensuales(desde, libres.length);
    setValores(Object.fromEntries(libres.map((c, i) => [c.installment_number, f[i]])));
  };
  return (
    <Modal titulo={`Fechas de las cuotas — ${obligacion.tax_kind} ${obligacion.fiscal_period.slice(0, 7)}`} onClose={onClose} puedeGuardar={puede}
      guardando={fechas.isPending} error={fechas.error} textoGuardar="Guardar fechas"
      onSubmit={() => fechas.mutate({ obligationId: obligacion.id, dates: cambios, reason: motivo }, { onSuccess: onClose })}>
      {conPagoSinCuota ? <p className="text-sm text-red-700">Este impuesto tiene un pago que no es de una cuota: las fechas no se pueden cambiar.</p> : <>
        <p className="text-xs text-gray-600">Solo cambian las fechas de las cuotas sin pagos. Los montos y los pagos quedan igual.</p>
        <div className="flex items-end gap-2">
          <label className="text-xs text-gray-600 flex-1">Mensual desde<FechaInput value={desde} onChange={(e) => setDesde(e.target.value)} className={campo} /></label>
          <button type="button" onClick={aplicarMensual} disabled={!desde} className="mb-1 text-xs px-3 py-2 rounded bg-amber-100 text-amber-900 hover:bg-amber-200 disabled:opacity-50">Completar</button>
        </div>
        <p className="text-[11px] text-gray-500">Pone la primera fecha en la cuota {libres[0]?.installment_number ?? '—'} y las demás el mismo día de cada mes.</p>
        {libres.map((c) => (
          <label key={c.id} className="grid grid-cols-[1fr_1.4fr] gap-2 items-center text-sm text-gray-700">
            <span>Cuota {c.installment_number} · {formatoPesos(c.amount)}</span>
            <FechaInput value={valores[c.installment_number] ?? ''} onChange={(e) => setValores((v) => ({ ...v, [c.installment_number]: e.target.value }))} className={campo} />
          </label>
        ))}
        {libres.length < cuotas.length && <p className="text-xs text-[#8A7A5C]">{cuotas.length - libres.length} cuota(s) con pagos: conservan su fecha.</p>}
        <label className={etiqueta}>Motivo
          <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} placeholder="Ej.: las fechas se cargaron mal" className={campo} />
        </label>
      </>}
    </Modal>
  );
}

export function PagoModal({ obligacion, cuota, onClose }: { obligacion: ObligationRow; cuota?: CuotaEstado; onClose: () => void }) {
  const { pay } = useFiscalMutations();
  const cuentas = useFinancialAccounts();
  // a cuota chosen from its row: its pending amount and its due date (both editable)
  const [monto, setMonto] = useState(cuota ? String(cuota.pendiente) : '');
  const [fecha, setFecha] = useState(cuota?.due_date ?? getTodayDate());
  const [cuentaId, setCuentaId] = useState('');
  const [cuotaId, setCuotaId] = useState(cuota?.id ?? '');
  const [clave] = useState(() => `FISC-${crypto.randomUUID()}`);   // idempotency: one per opened form
  const esMp = useEsCuentaMp(cuentaId);   // Meta A (0091): a tax payment from Mercado Pago is not a manual route
  // owner 2026-12-07: a payment from a bank brings its debits/credits tax pre-filled (uncheck it when the bank did not charge it)
  const imp = useImpuestoDebCred(Number(monto), (cuentas.data ?? []).find((a) => a.id === cuentaId)?.account_type);
  const titulo = `${obligacion.tax_kind} ${obligacion.fiscal_period.slice(0, 7)}`;
  return (
    <Modal titulo={`Pagar ${titulo}`} onClose={onClose}
      puedeGuardar={Number(monto) > 0 && cuentaId !== '' && fecha !== '' && !esMp && imp.valido} guardando={pay.isPending || imp.pendiente}
      error={pay.error ?? imp.error ?? cuentas.error} textoGuardar="Registrar pago"
      onSubmit={() => (imp.pagoRegistrado ? imp.reintentar() : pay.mutate({ obligationId: obligacion.id, date: fecha, amount: Number(monto), accountId: cuentaId, idempotencyKey: clave, installmentId: cuotaId || null },
        { onSuccess: (x) => imp.despues({ accountId: cuentaId, date: fecha, reason: `Impuesto débitos y créditos — pago ${titulo}`, relatedOperationId: Number((x as { financial_operation_id?: number }).financial_operation_id) || null }, onClose) }))}>
      <p className="text-sm text-gray-600">Obligación {formatoPesos(obligacion.amount)} · {ESTADO[obligacion.status]}</p>
      {obligacion.installments.length > 0 && (
        <label className={etiqueta}>Cuota (opcional)
          <select value={cuotaId} onChange={(e) => setCuotaId(e.target.value)} className={campo}>
            <option value="">Sin cuota específica</option>
            {obligacion.installments.map((c) => <option key={c.id} value={c.id}>Cuota {c.installment_number} · {formatoPesos(c.amount)}{c.due_date ? ` · vence ${c.due_date}` : ''}</option>)}
          </select>
        </label>
      )}
      <label className={etiqueta}>Monto<NumeroInput min="0" step="0.01" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} /></label>
      <label className={etiqueta}>Fecha del pago<FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} /></label>
      <label className={etiqueta}>Cuenta de la que sale el dinero
        <select value={cuentaId} onChange={(e) => setCuentaId(e.target.value)} className={campo}>
          <option value="">Elegir cuenta…</option>
          {(cuentas.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
      </label>
      {esMp && <BloqueoMp />}
      {!esMp && <ImpuestoDebCredCampo imp={imp} />}
    </Modal>
  );
}
