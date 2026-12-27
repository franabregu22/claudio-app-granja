import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { listOperations, type OperationRow } from '../../target/operations';
import { errorMessage } from '../../target/messages';
import { cuentaAdmitida, MEDIO_PAGO_LABEL } from '../../target/expenses';
import {
  CONCEPTOS_SUELDO, DEUDA_LABEL, sueldoVigente, totalesPago, type ConceptoSueldo, type DebtRow, type EmployeeRow, type Frecuencia, type PayrollRow,
} from '../../target/sueldos';
import { getTodayDate, formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useExpenseCategories, useExpenseGroups } from '../caja/useTreasury';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { FechaInput } from '../../components/FechaInput';
import { NumeroInput } from '../../components/NumeroInput';
import { empleadosDe, moverPeriodo, periodoDe, resumir, textoResumen, type Empleado, type Modo, type Periodo } from './resumenSueldos';
import {
  useAnnulDebt, useAnnulPayroll, useDebts, useEmployees, usePayPayroll, usePayrolls, useRegisterAdvance, useRegisterEggs, useSalaries, useSaveEmployee,
} from './useSueldos';

/**
 * Sueldos (owner 2026-12-01; 0176 owner 2026-12-27): one card per employee («Sueldo <nombre>» subcategory of «Mano de obra»).
 * The loads — Pagar sueldo (several concepts in one payment, minus what the employee owes: only the net leaves the cash), Adelanto,
 * Huevos and the agreed salary — open in the same dialog as Caja's «Nuevo gasto» (owner 2026-12-27: «que no sea muy distinto del
 * resto», «que no sea muy cargada la vista»). Every payment lands in Caja by itself.
 */
export function SueldosApp() {
  const categorias = useExpenseCategories();
  const grupos = useExpenseGroups();
  const empleados = empleadosDe(categorias.data ?? [], grupos.data ?? []);
  const registros = useEmployees();
  const cargando = categorias.isLoading || grupos.isLoading || registros.isLoading;
  return (
    <div className="p-4 md:p-6 space-y-4 max-w-3xl">
      <div>
        <h1 className="text-xl font-bold text-[#2C2419]">Sueldos</h1>
        <p className="text-sm text-[#6B5D45]">Lo que le pagás a cada uno queda solo en Caja. Los adelantos y los huevos quedan como «te debe» y se descuentan al pagar el sueldo.</p>
      </div>
      {cargando ? <p className="text-sm text-gray-500">Cargando…</p>
        : empleados.length === 0 ? <p className="text-sm text-gray-500">No hay subcategorías «Sueldo …» en Mano de obra.</p>
          : empleados.map((e) => <TarjetaEmpleado key={e.categoryId} empleado={e} registro={(registros.data ?? []).find((r) => r.expense_category_id === e.categoryId) ?? null} />)}
    </div>
  );
}

const boton = 'px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50';
const chico = 'px-2 py-1 rounded text-xs font-medium disabled:opacity-50';
const input = 'rounded border border-[#E4DCC8] px-2 py-1 text-sm';
const clave = (p: string) => `${p}-${crypto.randomUUID()}`;
const aNum = (s: string) => { const n = Number(s); return s.trim() !== '' && Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
const modoDe = (f: Frecuencia | undefined): Modo => (f === 'SEMANAL' ? 'SEMANA' : 'MES');

async function filasDe(categoryId: string, desde: string, hasta: string): Promise<OperationRow[]> {
  const out: OperationRow[] = [];
  for (let page = 0; page < 10; page++) {
    const r = await listOperations(supabase, { categoryId, from: desde, to: hasta }, page, null, 100);
    out.push(...r.rows);
    if (out.length >= r.total || r.rows.length === 0) break;
  }
  return out;
}

function ErrorTexto({ e }: { e: unknown }) {
  return e ? <p className="text-xs text-red-700">{errorMessage(e)}</p> : null;
}

type Ventana = null | 'SUELDO' | 'PAGAR' | 'ADELANTO' | 'HUEVOS';

function TarjetaEmpleado({ empleado, registro }: { empleado: Empleado; registro: EmployeeRow | null }) {
  const [ref, setRef] = useState(getTodayDate());
  const modo = modoDe(registro?.pay_frequency);
  const periodo = periodoDe(modo, ref);
  const sueldos = useSalaries();
  const deudas = useDebts(registro?.id ?? null);
  const pagos = usePayrolls(registro?.id ?? null);
  const filas = useQuery({ queryKey: ['operations', 'sueldos', empleado.categoryId, periodo.desde, periodo.hasta], queryFn: () => filasDe(empleado.categoryId, periodo.desde, periodo.hasta) });
  const [ventana, setVentana] = useState<Ventana>(null);
  const historial = (sueldos.data ?? []).filter((s) => s.employee_id === registro?.id);
  const vigente = registro ? sueldoVigente(sueldos.data ?? [], registro.id, periodo.hasta) : null;
  const hoy = registro ? sueldoVigente(sueldos.data ?? [], registro.id, getTodayDate()) : null;
  const abiertas = (deudas.data ?? []).filter((d) => d.annulment_id == null && d.open_amount > 0);
  const debe = abiertas.reduce((s, d) => s + d.open_amount, 0);
  const pagosPeriodo = (pagos.data ?? []).filter((p) => p.business_date >= periodo.desde && p.business_date <= periodo.hasta);
  const cerrar = () => setVentana(null);

  return (
    <section className="bg-white rounded-xl border border-[#E4DCC8] p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-[#2C2419]">{empleado.nombre}</h2>
        {registro ? (
          <span className="text-sm text-[#6B5D45]">
            {registro.pay_frequency === 'SEMANAL' ? 'Por semana' : 'Por mes'} · {hoy ? formatoPesos(hoy.amount) : 'sin sueldo cargado'}
            <button type="button" onClick={() => setVentana('SUELDO')} className="ml-2 text-amber-700 hover:underline text-xs">Cambiar</button>
          </span>
        ) : (
          <button type="button" onClick={() => setVentana('SUELDO')} className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Cargar sueldo acordado</button>
        )}
      </div>

      {registro && (
        <>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setVentana('PAGAR')} className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Pagar sueldo</button>
            <button type="button" onClick={() => setVentana('ADELANTO')} className={`${boton} border border-gray-300 text-gray-700 hover:bg-gray-50`}><Plus className="inline w-4 h-4 -mt-0.5" /> Adelanto</button>
            <button type="button" onClick={() => setVentana('HUEVOS')} className={`${boton} border border-gray-300 text-gray-700 hover:bg-gray-50`}><Plus className="inline w-4 h-4 -mt-0.5" /> Huevos</button>
          </div>
          {abiertas.length > 0 && <TeDebe deudas={abiertas} total={debe} />}
        </>
      )}

      {registro && (
        <div className="border-t border-[#EFE8D6] pt-3 space-y-2">
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Período anterior" onClick={() => setRef(moverPeriodo(modo, ref, -1))} className="p-1 rounded hover:bg-stone-100"><ChevronLeft className="w-4 h-4" /></button>
            <span className="text-sm font-medium text-[#2C2419] capitalize">{periodo.titulo}</span>
            <button type="button" aria-label="Período siguiente" onClick={() => setRef(moverPeriodo(modo, ref, 1))} className="p-1 rounded hover:bg-stone-100"><ChevronRight className="w-4 h-4" /></button>
          </div>
          {filas.isLoading || pagos.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
            : filas.isError || pagos.isError ? <p className="text-sm text-red-700">No se pudieron leer los sueldos.</p>
              : <Resumen empleado={empleado} periodo={periodo} filas={filas.data ?? []} pagos={pagosPeriodo} debe={debe} />}
        </div>
      )}

      {ventana === 'SUELDO' && <VentanaSueldo empleado={empleado} registro={registro} historial={historial} onClose={cerrar} />}
      {ventana === 'PAGAR' && registro && (
        <VentanaPagar empleado={empleado} registro={registro} periodoInicial={periodo} sueldo={vigente?.amount ?? hoy?.amount ?? null} abiertas={abiertas} onClose={cerrar} />
      )}
      {ventana === 'ADELANTO' && registro && <VentanaAdelanto empleado={empleado} employeeId={registro.id} onClose={cerrar} />}
      {ventana === 'HUEVOS' && registro && <VentanaHuevos empleado={empleado} employeeId={registro.id} onClose={cerrar} />}
    </section>
  );
}

/** What the employee owes: one compact line per open advance / eggs, each with «Anular» (only if nothing of it was discounted). */
function TeDebe({ deudas, total }: { deudas: DebtRow[]; total: number }) {
  const [anulando, setAnulando] = useState<number | null>(null);
  const [motivo, setMotivo] = useState('');
  const [k, setK] = useState(() => clave('ANULAR-DEUDA'));
  const anular = useAnnulDebt();
  return (
    <div className="rounded-lg bg-[#FBF8F1] border border-[#EFE8D6] px-3 py-2 text-sm">
      <p className="font-semibold text-amber-800">Te debe {formatoPesos(total)} <span className="font-normal text-xs text-[#8A7A5C]">— se descuenta al pagar el sueldo</span></p>
      <ul className="mt-1 space-y-0.5">
        {deudas.map((d) => (
          <li key={d.id}>
            <div className="flex items-center gap-2">
              <span className="text-[#8A7A5C] w-12 shrink-0">{formatearFechaLocal(d.business_date).slice(0, 5)}</span>
              <span className="flex-1 text-[#2C2419]">{DEUDA_LABEL[d.kind]}
                {d.kind === 'HUEVOS' && d.maples != null && <span className="text-[#8A7A5C]"> · {d.maples} maples × {formatoPesos(d.unit_price ?? 0)}</span>}
                {d.description && <span className="text-[#8A7A5C]"> · {d.description}</span>}</span>
              <span className="tabular-nums">{formatoPesos(d.open_amount)}{d.open_amount !== d.amount && <span className="text-xs text-[#8A7A5C]"> de {formatoPesos(d.amount)}</span>}</span>
              {d.open_amount === d.amount ? (
                <button type="button" aria-label="Anular" title="Anular" onClick={() => { setAnulando(anulando === d.id ? null : d.id); setMotivo(''); anular.reset(); }}
                  className="p-1 text-[#A8552E] hover:bg-stone-100 rounded"><X className="w-3 h-3" /></button>
              ) : <span className="w-5" />}
            </div>
            {anulando === d.id && (
              <div className="flex flex-wrap items-center gap-1 my-1 ml-14">
                <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" className={`${input} flex-1`} autoFocus />
                <button type="button" disabled={!motivo.trim() || anular.isPending}
                  onClick={() => anular.mutate({ debtId: d.id, reason: motivo, key: k }, { onSuccess: () => { setAnulando(null); setMotivo(''); setK(clave('ANULAR-DEUDA')); } })}
                  className={`${chico} bg-red-700 text-white`}>Anular</button>
                <ErrorTexto e={anular.error} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Efectivo / Transferencia + the account, as in «Nuevo gasto». */
function MedioYCuenta({ medio, onMedio, cuenta, onCuenta, soloEfectivo = false }: {
  medio: 'CASH' | 'TRANSFER'; onMedio: (m: 'CASH' | 'TRANSFER') => void; cuenta: string; onCuenta: (c: string) => void; soloEfectivo?: boolean;
}) {
  const cuentas = useFinancialAccounts();
  const opciones = (cuentas.data ?? []).filter((a) => cuentaAdmitida(medio, a.account_type));
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Medio de pago">
        {(['CASH', 'TRANSFER'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={medio === m} disabled={soloEfectivo && m === 'TRANSFER'}
            onClick={() => { onMedio(m); onCuenta(''); }}
            className={`py-1.5 rounded text-xs font-medium disabled:opacity-40 ${medio === m ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700'}`}>{MEDIO_PAGO_LABEL[m]}</button>
        ))}
      </div>
      <label className={etiqueta}>Cuenta
        <select value={cuenta} onChange={(e) => onCuenta(e.target.value)} className={campo}>
          <option value="">Elegir…</option>
          {opciones.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
        </select>
      </label>
    </div>
  );
}

function VentanaSueldo({ empleado, registro, historial, onClose }: { empleado: Empleado; registro: EmployeeRow | null; historial: { amount: number; valid_from: string }[]; onClose: () => void }) {
  const [frecuencia, setFrecuencia] = useState<Frecuencia>(registro?.pay_frequency ?? 'SEMANAL');
  const [monto, setMonto] = useState('');
  const [desde, setDesde] = useState(getTodayDate());
  const guardar = useSaveEmployee();
  const m = monto.trim() === '' ? null : aNum(monto);
  const valido = (m === null && !!registro) || (m !== null && m > 0 && !!desde);
  return (
    <Modal titulo={`Sueldo de ${empleado.nombre}`} onClose={onClose} puedeGuardar={valido} guardando={guardar.isPending} error={guardar.error}
      onSubmit={() => guardar.mutate({ categoryId: empleado.categoryId, frequency: frecuencia, salary: m, validFrom: m === null ? null : desde }, { onSuccess: onClose })}>
      <fieldset className="space-y-1">
        <legend className={etiqueta}>Cobra</legend>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={`Cómo cobra ${empleado.nombre}`}>
          {(['SEMANAL', 'MENSUAL'] as const).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={frecuencia === f} onClick={() => setFrecuencia(f)}
              className={`py-2 rounded-lg text-sm font-medium border ${frecuencia === f ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-gray-700 border-gray-300'}`}>{f === 'SEMANAL' ? 'Por semana' : 'Por mes'}</button>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Sueldo {frecuencia === 'SEMANAL' ? 'semanal' : 'mensual'}
          <NumeroInput min="0" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder={registro ? 'sin cambio' : ''} className={campo} autoFocus />
        </label>
        <label className={etiqueta}>Desde
          <FechaInput value={desde} onChange={(e) => setDesde(e.target.value)} className={campo} />
        </label>
      </div>
      {historial.length > 0 && (
        <p className="text-xs text-[#8A7A5C]">Antes: {historial.map((h) => `${formatoPesos(h.amount)} desde ${formatearFechaLocal(h.valid_from)}`).join(' · ')}</p>
      )}
    </Modal>
  );
}

interface LineaForm { concept: ConceptoSueldo; monto: string; detalle: string }

function VentanaPagar({ empleado, registro, periodoInicial, sueldo, abiertas, onClose }: {
  empleado: Empleado; registro: EmployeeRow; periodoInicial: Periodo; sueldo: number | null; abiertas: DebtRow[]; onClose: () => void;
}) {
  const modo = modoDe(registro.pay_frequency);
  const [fecha, setFecha] = useState(getTodayDate());
  const [refPeriodo, setRefPeriodo] = useState(periodoInicial.desde);
  const periodo = periodoDe(modo, refPeriodo);
  const [lineas, setLineas] = useState<LineaForm[]>([{ concept: 'SUELDO', monto: sueldo != null ? String(sueldo) : '', detalle: '' }]);
  const [medio, setMedio] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [cuenta, setCuenta] = useState('');
  const [descontar, setDescontar] = useState(abiertas.length > 0);
  const [editarDesc, setEditarDesc] = useState(false);
  const [desc, setDesc] = useState<Record<number, string>>(() => Object.fromEntries(abiertas.map((d) => [d.id, String(d.open_amount)])));
  const [k] = useState(() => clave('SUELDO'));
  const pagar = usePayPayroll();

  const conDescuento = descontar && medio === 'CASH';
  const lines = lineas.map((l) => ({ concept: l.concept, amount: aNum(l.monto), detail: l.detalle.trim() || null })).filter((l) => l.amount > 0);
  const discounts = conDescuento ? abiertas.map((d) => ({ debt_id: d.id, amount: aNum(desc[d.id] ?? '') })).filter((d) => d.amount > 0) : [];
  const t = totalesPago(lines, discounts);
  const malDescuento = conDescuento && abiertas.some((d) => (desc[d.id] ?? '').trim() !== '' && !(aNum(desc[d.id]) >= 0 && aNum(desc[d.id]) <= d.open_amount));
  const malLinea = lineas.some((l) => l.monto.trim() !== '' && !(aNum(l.monto) > 0));
  const valido = lines.length > 0 && !malLinea && !!cuenta && !!fecha && t.descuento <= t.bruto && !malDescuento;
  const set = (i: number, p: Partial<LineaForm>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));

  return (
    <Modal titulo={`Pagar sueldo a ${empleado.nombre}`} onClose={onClose} puedeGuardar={valido} guardando={pagar.isPending} error={pagar.error}
      textoGuardar={`Pagar ${formatoPesos(t.neto)}`}
      onSubmit={() => pagar.mutate({ employeeId: registro.id, periodFrom: periodo.desde, periodTo: periodo.hasta, date: fecha, accountId: cuenta, lines, discounts, key: k }, { onSuccess: onClose })}>
      <label className={etiqueta}>Fecha
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      <div className="flex items-center gap-1 text-sm text-[#6B5D45]">
        <span>Corresponde a</span>
        <button type="button" aria-label="Período anterior" onClick={() => setRefPeriodo(moverPeriodo(modo, refPeriodo, -1))} className="p-0.5 rounded hover:bg-stone-100"><ChevronLeft className="w-4 h-4" /></button>
        <span className="font-medium text-[#2C2419]">{periodo.titulo}</span>
        <button type="button" aria-label="Período siguiente" onClick={() => setRefPeriodo(moverPeriodo(modo, refPeriodo, 1))} className="p-0.5 rounded hover:bg-stone-100"><ChevronRight className="w-4 h-4" /></button>
      </div>

      <fieldset className="space-y-2 border border-[#E4DCC8] rounded-lg p-2">
        <legend className={etiqueta}>Conceptos</legend>
        {lineas.map((l, i) => (
          <div key={i} className="space-y-1">
            <div className="grid grid-cols-[1fr_8rem_auto] gap-2 items-center">
              <select value={l.concept} onChange={(e) => set(i, { concept: e.target.value as ConceptoSueldo })} aria-label="Concepto" className={`${campo} mt-0`}>
                {CONCEPTOS_SUELDO.map(([v, txt]) => <option key={v} value={v}>{txt}</option>)}
              </select>
              <NumeroInput min="0" value={l.monto} onChange={(e) => set(i, { monto: e.target.value })} placeholder="Importe" aria-label="Importe" className={`${campo} mt-0`} />
              <button type="button" aria-label="Quitar" disabled={lineas.length === 1} onClick={() => setLineas(lineas.filter((_, j) => j !== i))}
                className="p-1 text-[#A8552E] hover:bg-stone-100 rounded disabled:invisible"><X className="w-4 h-4" /></button>
            </div>
            {l.concept !== 'SUELDO' && (
              <input value={l.detalle} onChange={(e) => set(i, { detalle: e.target.value })} maxLength={100} aria-label="Detalle"
                placeholder={l.concept === 'FERIADO' ? 'Qué feriado (opcional, ej. 25/12)' : l.concept === 'HORAS_EXTRA' ? 'Cuántas horas (opcional)' : 'Detalle (opcional)'}
                className="w-full border border-gray-200 rounded px-2 py-1 text-xs" />
            )}
          </div>
        ))}
        <button type="button" onClick={() => setLineas([...lineas, { concept: lineas.some((l) => l.concept === 'SUELDO') ? 'HORAS_EXTRA' : 'SUELDO', monto: '', detalle: '' }])}
          className="text-xs text-amber-700 hover:underline"><Plus className="inline w-3 h-3" /> Agregar concepto (horas extra, feriado, bono, aguinaldo)</button>
        {sueldo == null && <p className="text-xs text-amber-700">No tiene sueldo acordado: poné el importe a mano.</p>}
      </fieldset>

      <MedioYCuenta medio={medio} onMedio={setMedio} cuenta={cuenta} onCuenta={setCuenta} />

      {abiertas.length > 0 && (
        medio === 'CASH' ? (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={descontar} onChange={(e) => setDescontar(e.target.checked)} />
                Descontar lo que debe ({formatoPesos(abiertas.reduce((s, d) => s + d.open_amount, 0))})
              </label>
              {descontar && <button type="button" onClick={() => setEditarDesc(!editarDesc)} className="ml-auto text-xs text-amber-700 hover:underline">{editarDesc ? 'Listo' : 'Descontar menos'}</button>}
            </div>
            {descontar && editarDesc && abiertas.map((d) => (
              <div key={d.id} className="grid grid-cols-[1fr_8rem] gap-2 items-center text-sm pl-6">
                <span className="text-[#6B5D45]">{formatearFechaLocal(d.business_date).slice(0, 5)} · {DEUDA_LABEL[d.kind]} (debe {formatoPesos(d.open_amount)})</span>
                <NumeroInput min="0" value={desc[d.id] ?? ''} onChange={(e) => setDesc({ ...desc, [d.id]: e.target.value })} aria-label="Descontar" className="border border-gray-300 rounded px-2 py-1 text-sm" />
              </div>
            ))}
          </div>
        ) : <p className="text-xs text-[#8A7A5C]">Lo que debe ({formatoPesos(abiertas.reduce((s, d) => s + d.open_amount, 0))}) solo se descuenta si le pagás en efectivo.</p>
      )}

      <div className="rounded-lg bg-[#FBF8F1] border border-[#EFE8D6] px-3 py-2 text-sm space-y-0.5">
        <div className="flex justify-between"><span>Sueldo (gasto)</span><span className="tabular-nums">{formatoPesos(t.bruto)}</span></div>
        {t.descuento > 0 && <div className="flex justify-between text-[#A8552E]"><span>Descuenta lo que debe</span><span className="tabular-nums">−{formatoPesos(t.descuento)}</span></div>}
        <div className="flex justify-between font-semibold text-[#2C2419]"><span>Le das</span><span className="tabular-nums">{formatoPesos(t.neto)}</span></div>
      </div>
      {t.descuento > t.bruto && <p className="text-xs text-red-700">Lo que descontás supera el sueldo: descontá menos.</p>}
      {malDescuento && <p className="text-xs text-red-700">Un descuento supera lo que debe de ese adelanto / esos huevos.</p>}
    </Modal>
  );
}

function VentanaAdelanto({ empleado, employeeId, onClose }: { empleado: Empleado; employeeId: string; onClose: () => void }) {
  const [fecha, setFecha] = useState(getTodayDate());
  const [monto, setMonto] = useState('');
  const [medio, setMedio] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [cuenta, setCuenta] = useState('');
  const [detalle, setDetalle] = useState('');
  const [k] = useState(() => clave('ADELANTO'));
  const alta = useRegisterAdvance();
  const m = aNum(monto);
  return (
    <Modal titulo={`Adelanto a ${empleado.nombre}`} onClose={onClose} puedeGuardar={m > 0 && !!cuenta && !!fecha} guardando={alta.isPending} error={alta.error}
      textoGuardar="Registrar adelanto"
      onSubmit={() => alta.mutate({ employeeId, date: fecha, amount: m, accountId: cuenta, description: detalle, key: k }, { onSuccess: onClose })}>
      <label className={etiqueta}>Fecha
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      <label className={etiqueta}>Importe
        <NumeroInput min="0" value={monto} onChange={(e) => setMonto(e.target.value)} className={campo} autoFocus />
      </label>
      <MedioYCuenta medio={medio} onMedio={setMedio} cuenta={cuenta} onCuenta={setCuenta} />
      <label className={etiqueta}>Detalle (opcional)
        <input value={detalle} onChange={(e) => setDetalle(e.target.value)} maxLength={200} className={campo} />
      </label>
      <p className="text-xs text-[#6B5D45]">Sale la plata de la cuenta pero no es gasto: queda en «te debe» y se descuenta al pagarle el sueldo.</p>
    </Modal>
  );
}

function VentanaHuevos({ empleado, employeeId, onClose }: { empleado: Empleado; employeeId: string; onClose: () => void }) {
  const [fecha, setFecha] = useState(getTodayDate());
  const [maples, setMaples] = useState('');
  const [precio, setPrecio] = useState('');
  const [detalle, setDetalle] = useState('');
  const [k] = useState(() => clave('HUEVOS'));
  const alta = useRegisterEggs();
  const q = aNum(maples);
  const p = aNum(precio);
  const total = q > 0 && p > 0 ? Math.round(q * p * 100) / 100 : 0;
  return (
    <Modal titulo={`Huevos para ${empleado.nombre}`} onClose={onClose} puedeGuardar={total > 0 && !!fecha} guardando={alta.isPending} error={alta.error}
      textoGuardar={total > 0 ? `Registrar ${formatoPesos(total)}` : 'Registrar'}
      onSubmit={() => alta.mutate({ employeeId, date: fecha, maples: q, unitPrice: p, description: detalle, key: k }, { onSuccess: onClose })}>
      <label className={etiqueta}>Fecha
        <FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={campo} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>Maples
          <NumeroInput min="0" value={maples} onChange={(e) => setMaples(e.target.value)} className={campo} autoFocus />
        </label>
        <label className={etiqueta}>Precio por maple
          <NumeroInput min="0" value={precio} onChange={(e) => setPrecio(e.target.value)} className={campo} />
        </label>
      </div>
      <label className={etiqueta}>Detalle (opcional)
        <input value={detalle} onChange={(e) => setDetalle(e.target.value)} maxLength={200} className={campo} />
      </label>
      <p className="text-xs text-[#6B5D45]">No mueve plata: queda en «te debe» y se descuenta al pagarle el sueldo. En el resultado cuenta como venta de huevos.</p>
    </Modal>
  );
}

function Resumen({ empleado, periodo, filas, pagos, debe }: { empleado: Empleado; periodo: Periodo; filas: OperationRow[]; pagos: PayrollRow[]; debe: number }) {
  const [texto, setTexto] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [anulando, setAnulando] = useState<number | null>(null);
  const [motivo, setMotivo] = useState('');
  const [k, setK] = useState(() => clave('ANULAR-SUELDO'));
  const anular = useAnnulPayroll();
  const r = resumir(filas, pagos);
  const copiar = async () => { try { await navigator.clipboard.writeText(texto ?? ''); setCopiado(true); setTimeout(() => setCopiado(false), 2000); } catch { setCopiado(false); } };
  const imprimir = () => {
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) return;
    const pre = w.document.createElement('pre');
    pre.textContent = texto ?? '';
    pre.style.cssText = 'font: 14px/1.5 system-ui, sans-serif; white-space: pre-wrap; margin: 24px;';
    w.document.title = `Sueldo ${empleado.nombre} — ${periodo.titulo}`;
    w.document.body.appendChild(pre);
    w.print();
  };
  const vigentes = pagos.filter((p) => p.annulment_id == null);
  if (r.lineas.length === 0 && vigentes.length === 0) return <p className="text-sm text-gray-500">Sin pagos en este período.</p>;
  return (
    <>
      <table className="w-full text-sm">
        <tbody>
          {r.lineas.map((l, i) => (
            <tr key={i} className="border-b border-[#EFE8D6] last:border-0">
              <td className="py-1 w-12 text-[#8A7A5C]">{formatearFechaLocal(l.fecha).slice(0, 5)}</td>
              <td className="py-1">{l.texto}{l.estado === 'PENDIENTE' && <span className="ml-1 text-xs text-amber-700">(pendiente)</span>}</td>
              <td className="py-1 text-right tabular-nums">{formatoPesos(l.importe)}</td>
            </tr>
          ))}
          {r.descuentos.map((d, i) => (
            <tr key={`d${i}`} className="border-b border-[#EFE8D6] last:border-0 text-[#A8552E]">
              <td className="py-1 w-12">{formatearFechaLocal(d.fecha).slice(0, 5)}</td><td className="py-1">Descuento: {d.texto}</td>
              <td className="py-1 text-right tabular-nums">−{formatoPesos(d.importe)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap gap-x-4 text-sm font-semibold text-[#2C2419]">
        <span>Total {formatoPesos(r.total)}</span>
        {r.descontado > 0 && <span className="text-[#A8552E]">Descontado {formatoPesos(r.descontado)}</span>}
        <span className="text-[#6B7A4E]">Cobró {formatoPesos(r.descontado > 0 ? r.cobrado : r.pagado)}</span>
        {r.pendiente > 0 && <span className="text-amber-700">Pendiente {formatoPesos(r.pendiente)}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {texto === null && <button type="button" onClick={() => setTexto(textoResumen(empleado.nombre, periodo, r, debe))} className={`${chico} bg-amber-600 text-white hover:bg-amber-700`}>Resumen para {empleado.nombre}</button>}
        {vigentes.map((p) => (anulando === p.id ? (
          <span key={p.id} className="flex flex-wrap items-center gap-1">
            <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" className={`${input} text-xs`} autoFocus />
            <button type="button" disabled={!motivo.trim() || anular.isPending}
              onClick={() => anular.mutate({ payrollId: p.id, reason: motivo, key: k }, { onSuccess: () => { setAnulando(null); setMotivo(''); setK(clave('ANULAR-SUELDO')); } })}
              className={`${chico} bg-red-700 text-white`}>Anular pago</button>
            <button type="button" onClick={() => setAnulando(null)} className="text-[#A8552E] hover:underline">Cancelar</button>
          </span>
        ) : (
          <button key={p.id} type="button" onClick={() => { setAnulando(p.id); setMotivo(''); anular.reset(); }} className="text-[#A8552E] hover:underline">
            Anular el pago del {formatearFechaLocal(p.business_date).slice(0, 5)}</button>
        )))}
      </div>
      <ErrorTexto e={anular.error} />
      {texto !== null && (
        <div className="space-y-2">
          <p className="text-xs text-[#6B5D45]">Podés editar el texto antes de mandarlo. Lo que cambies acá no se guarda.</p>
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={Math.min(20, texto.split('\n').length + 1)}
            className="w-full rounded-lg border border-[#E4DCC8] p-2 text-sm font-mono" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void copiar()} className={`${chico} bg-stone-100 text-gray-700 hover:bg-stone-200`}>{copiado ? 'Copiado' : 'Copiar'}</button>
            <a href={`https://wa.me/?text=${encodeURIComponent(texto)}`} target="_blank" rel="noreferrer" className={`${chico} bg-green-600 text-white hover:bg-green-700`}>Enviar por WhatsApp</a>
            <button type="button" onClick={imprimir} className={`${chico} bg-stone-100 text-gray-700 hover:bg-stone-200`}>Imprimir</button>
            <button type="button" onClick={() => setTexto(null)} className={`${chico} text-[#A8552E] hover:underline`}>Cerrar</button>
          </div>
        </div>
      )}
    </>
  );
}
