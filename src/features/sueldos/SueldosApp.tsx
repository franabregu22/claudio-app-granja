import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { listOperations, type OperationRow } from '../../target/operations';
import { errorMessage } from '../../target/messages';
import {
  CONCEPTOS_SUELDO, DEUDA_LABEL, sueldoVigente, totalesPago, type ConceptoSueldo, type DebtRow, type EmployeeRow, type Frecuencia, type PayrollRow,
} from '../../target/sueldos';
import { getTodayDate, formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useExpenseCategories, useExpenseGroups } from '../caja/useTreasury';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { FechaInput } from '../../components/FechaInput';
import { empleadosDe, moverPeriodo, periodoDe, resumir, textoResumen, type Empleado, type Modo, type Periodo } from './resumenSueldos';
import {
  useAnnulDebt, useAnnulPayroll, useDebts, useEmployees, usePayPayroll, usePayrolls, useRegisterAdvance, useRegisterEggs, useSalaries, useSaveEmployee,
} from './useSueldos';

/**
 * Sueldos (owner 2026-12-01; 0176 owner 2026-12-27): one card per employee («Sueldo <nombre>» subcategory of «Mano de obra») —
 * how it is paid and its agreed salary from a date, what it owes (advances, eggs), «Pagar sueldo» (concepts, discounts: only the net
 * leaves the cash) and the summary of the week / month to show the employee.
 */
export function SueldosApp() {
  const categorias = useExpenseCategories();
  const grupos = useExpenseGroups();
  const empleados = empleadosDe(categorias.data ?? [], grupos.data ?? []);
  const registros = useEmployees();
  const cargando = categorias.isLoading || grupos.isLoading || registros.isLoading;
  return (
    <div className="p-4 md:p-6 space-y-4 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-[#2C2419]">Sueldos</h1>
        <p className="text-sm text-[#6B5D45]">Cada empleado es una subcategoría «Sueldo …» de Mano de obra. Acá cargás su sueldo acordado, los adelantos y los
          huevos que se lleva (quedan como deuda), y pagás el sueldo descontando lo que debe: el gasto es el sueldo completo y de la caja sale solo lo que le das.</p>
      </div>
      {cargando ? <p className="text-sm text-gray-500">Cargando…</p>
        : empleados.length === 0 ? <p className="text-sm text-gray-500">No hay subcategorías «Sueldo …» en Mano de obra.</p>
          : empleados.map((e) => <TarjetaEmpleado key={e.categoryId} empleado={e} registro={(registros.data ?? []).find((r) => r.expense_category_id === e.categoryId) ?? null} />)}
    </div>
  );
}

const boton = 'px-2 py-1 rounded text-xs font-medium disabled:opacity-50';
const input = 'rounded border border-[#E4DCC8] px-2 py-1 text-sm';
const clave = (p: string) => `${p}-${crypto.randomUUID()}`;
const aNum = (s: string) => { const n = Number(s.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN; };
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

function TarjetaEmpleado({ empleado, registro }: { empleado: Empleado; registro: EmployeeRow | null }) {
  const [ref, setRef] = useState(getTodayDate());
  const modo = modoDe(registro?.pay_frequency);
  const periodo = periodoDe(modo, ref);
  const sueldos = useSalaries();
  const deudas = useDebts(registro?.id ?? null);
  const pagos = usePayrolls(registro?.id ?? null);
  const filas = useQuery({ queryKey: ['operations', 'sueldos', empleado.categoryId, periodo.desde, periodo.hasta], queryFn: () => filasDe(empleado.categoryId, periodo.desde, periodo.hasta) });
  const [panel, setPanel] = useState<null | 'ADELANTO' | 'HUEVOS' | 'PAGAR' | 'SUELDO'>(null);
  const vigente = registro ? sueldoVigente(sueldos.data ?? [], registro.id, periodo.hasta) : null;
  const abiertas = (deudas.data ?? []).filter((d) => d.annulment_id == null && d.open_amount > 0);
  const debe = abiertas.reduce((s, d) => s + d.open_amount, 0);
  const pagosPeriodo = (pagos.data ?? []).filter((p) => p.business_date >= periodo.desde && p.business_date <= periodo.hasta);

  return (
    <section className="bg-white rounded-xl border border-[#E4DCC8] p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <h2 className="text-lg font-semibold text-[#2C2419]">{empleado.nombre}</h2>
        {registro && <span className="text-sm text-[#6B5D45]">
          Cobra {registro.pay_frequency === 'SEMANAL' ? 'por semana' : 'por mes'} · {vigente ? <>sueldo {formatoPesos(vigente.amount)} desde {formatearFechaLocal(vigente.valid_from)}</> : 'sin sueldo cargado'}
          <button type="button" onClick={() => setPanel(panel === 'SUELDO' ? null : 'SUELDO')} className="ml-2 text-amber-700 hover:underline text-xs">Cambiar</button>
        </span>}
      </div>
      {(!registro || panel === 'SUELDO') && (
        <DatosEmpleado empleado={empleado} registro={registro} historial={(sueldos.data ?? []).filter((s) => s.employee_id === registro?.id)} onListo={() => setPanel(null)} />
      )}
      {registro && (
        <>
          <div className="rounded-lg bg-[#FBF8F1] border border-[#EFE8D6] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`text-sm font-semibold ${debe > 0 ? 'text-amber-800' : 'text-[#6B5D45]'}`}>Te debe: {formatoPesos(debe)}</span>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setPanel(panel === 'ADELANTO' ? null : 'ADELANTO')} className={`${boton} bg-stone-100 text-gray-700 hover:bg-stone-200`}><Plus className="inline w-3 h-3" /> Adelanto</button>
                <button type="button" onClick={() => setPanel(panel === 'HUEVOS' ? null : 'HUEVOS')} className={`${boton} bg-stone-100 text-gray-700 hover:bg-stone-200`}><Plus className="inline w-3 h-3" /> Huevos</button>
                <button type="button" onClick={() => setPanel(panel === 'PAGAR' ? null : 'PAGAR')} className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Pagar sueldo</button>
              </div>
            </div>
            {panel === 'ADELANTO' && <FormAdelanto employeeId={registro.id} onListo={() => setPanel(null)} />}
            {panel === 'HUEVOS' && <FormHuevos employeeId={registro.id} onListo={() => setPanel(null)} />}
            {abiertas.length > 0 && <ListaDeudas deudas={abiertas} />}
          </div>
          {panel === 'PAGAR' && (
            <FormPagar empleado={empleado} registro={registro} periodo={periodo} sueldo={vigente?.amount ?? null} abiertas={abiertas} onListo={() => setPanel(null)} />
          )}
        </>
      )}
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Período anterior" onClick={() => setRef(moverPeriodo(modo, ref, -1))} className="p-1 rounded hover:bg-stone-100"><ChevronLeft className="w-4 h-4" /></button>
        <span className="text-sm font-medium text-[#2C2419] capitalize">{periodo.titulo}</span>
        <button type="button" aria-label="Período siguiente" onClick={() => setRef(moverPeriodo(modo, ref, 1))} className="p-1 rounded hover:bg-stone-100"><ChevronRight className="w-4 h-4" /></button>
      </div>
      {filas.isLoading || pagos.isLoading ? <p className="text-sm text-gray-500">Cargando…</p>
        : filas.isError || pagos.isError ? <p className="text-sm text-red-700">No se pudieron leer los sueldos.</p>
          : <Resumen empleado={empleado} periodo={periodo} filas={filas.data ?? []} pagos={pagosPeriodo} debe={debe} />}
    </section>
  );
}

function DatosEmpleado({ empleado, registro, historial, onListo }: { empleado: Empleado; registro: EmployeeRow | null; historial: { amount: number; valid_from: string }[]; onListo: () => void }) {
  const [frecuencia, setFrecuencia] = useState<Frecuencia>(registro?.pay_frequency ?? 'SEMANAL');
  const [monto, setMonto] = useState('');
  const [desde, setDesde] = useState(getTodayDate());
  const guardar = useSaveEmployee();
  const m = monto.trim() === '' ? null : aNum(monto);
  const valido = (m === null && !!registro) || (m !== null && m > 0 && !!desde);
  return (
    <div className="rounded-lg border border-[#EFE8D6] p-3 space-y-2">
      {!registro && <p className="text-xs text-[#6B5D45]">Cargá cómo cobra {empleado.nombre} y su sueldo acordado para poder pagarle y registrar adelantos.</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1" role="radiogroup" aria-label={`Cómo cobra ${empleado.nombre}`}>
          {(['SEMANAL', 'MENSUAL'] as const).map((f) => (
            <button key={f} type="button" role="radio" aria-checked={frecuencia === f} onClick={() => setFrecuencia(f)}
              className={`${boton} ${frecuencia === f ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700'}`}>{f === 'SEMANAL' ? 'Por semana' : 'Por mes'}</button>
          ))}
        </div>
        <label className="text-xs text-[#6B5D45]">Sueldo {frecuencia === 'SEMANAL' ? 'semanal' : 'mensual'}<br />
          <input value={monto} onChange={(e) => setMonto(e.target.value)} inputMode="decimal" placeholder={registro ? 'sin cambio' : '0'} className={`${input} w-32`} /></label>
        <label className="text-xs text-[#6B5D45]">Desde<br /><FechaInput value={desde} onChange={(e) => setDesde(e.target.value)} className={input} /></label>
        <button type="button" disabled={!valido || guardar.isPending}
          onClick={() => guardar.mutate({ categoryId: empleado.categoryId, frequency: frecuencia, salary: m, validFrom: m === null ? null : desde }, { onSuccess: () => { setMonto(''); onListo(); } })}
          className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Guardar</button>
      </div>
      <ErrorTexto e={guardar.error} />
      {historial.length > 0 && (
        <p className="text-xs text-[#8A7A5C]">Historial: {historial.map((h) => `${formatoPesos(h.amount)} desde ${formatearFechaLocal(h.valid_from)}`).join(' · ')}</p>
      )}
    </div>
  );
}

function CuentaSelect({ value, onChange, soloCaja = false }: { value: string; onChange: (v: string) => void; soloCaja?: boolean }) {
  const cuentas = useFinancialAccounts();
  const opciones = (cuentas.data ?? []).filter((a) => a.account_type === 'CASH' || (!soloCaja && a.account_type === 'BANK_ACCOUNT'));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={input}>
      <option value="">Elegí…</option>
      {opciones.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
    </select>
  );
}

function FormAdelanto({ employeeId, onListo }: { employeeId: string; onListo: () => void }) {
  const [fecha, setFecha] = useState(getTodayDate());
  const [monto, setMonto] = useState('');
  const [cuenta, setCuenta] = useState('');
  const [detalle, setDetalle] = useState('');
  const [k] = useState(() => clave('ADELANTO'));
  const alta = useRegisterAdvance();
  const m = aNum(monto);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-[#6B5D45]">Fecha<br /><FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={input} /></label>
        <label className="text-xs text-[#6B5D45]">Importe<br /><input value={monto} onChange={(e) => setMonto(e.target.value)} inputMode="decimal" className={`${input} w-28`} /></label>
        <label className="text-xs text-[#6B5D45]">Sale de<br /><CuentaSelect value={cuenta} onChange={setCuenta} /></label>
        <label className="text-xs text-[#6B5D45] flex-1 min-w-[8rem]">Detalle (opcional)<br /><input value={detalle} onChange={(e) => setDetalle(e.target.value)} maxLength={200} className={`${input} w-full`} /></label>
        <button type="button" disabled={!(m > 0) || !cuenta || alta.isPending}
          onClick={() => alta.mutate({ employeeId, date: fecha, amount: m, accountId: cuenta, description: detalle, key: k }, { onSuccess: onListo })}
          className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Guardar adelanto</button>
      </div>
      <p className="text-xs text-[#8A7A5C]">Sale la plata de la cuenta, pero no es gasto: queda como deuda y se descuenta al pagar el sueldo.</p>
      <ErrorTexto e={alta.error} />
    </div>
  );
}

function FormHuevos({ employeeId, onListo }: { employeeId: string; onListo: () => void }) {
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
    <div className="space-y-1">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-[#6B5D45]">Fecha<br /><FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={input} /></label>
        <label className="text-xs text-[#6B5D45]">Maples<br /><input value={maples} onChange={(e) => setMaples(e.target.value)} inputMode="decimal" className={`${input} w-20`} /></label>
        <label className="text-xs text-[#6B5D45]">Precio por maple<br /><input value={precio} onChange={(e) => setPrecio(e.target.value)} inputMode="decimal" className={`${input} w-28`} /></label>
        <label className="text-xs text-[#6B5D45] flex-1 min-w-[8rem]">Detalle (opcional)<br /><input value={detalle} onChange={(e) => setDetalle(e.target.value)} maxLength={200} className={`${input} w-full`} /></label>
        <button type="button" disabled={total <= 0 || alta.isPending}
          onClick={() => alta.mutate({ employeeId, date: fecha, maples: q, unitPrice: p, description: detalle, key: k }, { onSuccess: onListo })}
          className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Guardar {total > 0 ? formatoPesos(total) : ''}</button>
      </div>
      <p className="text-xs text-[#8A7A5C]">Cuenta como venta en el resultado y queda como deuda del empleado; no mueve plata.</p>
      <ErrorTexto e={alta.error} />
    </div>
  );
}

function ListaDeudas({ deudas }: { deudas: DebtRow[] }) {
  const [anulando, setAnulando] = useState<number | null>(null);
  const [motivo, setMotivo] = useState('');
  const [k, setK] = useState(() => clave('ANULAR-DEUDA'));
  const anular = useAnnulDebt();
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-xs text-[#8A7A5C] border-b border-[#E4DCC8]"><th className="py-1 font-normal">Fecha</th><th className="py-1 font-normal">Qué</th>
        <th className="py-1 font-normal text-right">Importe</th><th className="py-1 font-normal text-right">Debe</th><th /></tr></thead>
      <tbody>
        {deudas.map((d) => (
          <tr key={d.id} className="border-b border-[#EFE8D6] last:border-0 align-top">
            <td className="py-1 whitespace-nowrap">{formatearFechaLocal(d.business_date)}</td>
            <td className="py-1">{DEUDA_LABEL[d.kind]}{d.kind === 'HUEVOS' && d.maples != null && <> · {d.maples} maples × {formatoPesos(d.unit_price ?? 0)}</>}
              {d.description && <span className="text-xs text-[#8A7A5C]"> — {d.description}</span>}
              {anulando === d.id && (
                <div className="flex flex-wrap gap-1 mt-1">
                  <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" className={`${input} flex-1`} />
                  <button type="button" disabled={!motivo.trim() || anular.isPending}
                    onClick={() => anular.mutate({ debtId: d.id, reason: motivo, key: k }, { onSuccess: () => { setAnulando(null); setMotivo(''); setK(clave('ANULAR-DEUDA')); } })}
                    className={`${boton} bg-red-700 text-white`}>Anular</button>
                  <ErrorTexto e={anular.error} />
                </div>
              )}
            </td>
            <td className="py-1 text-right tabular-nums">{formatoPesos(d.amount)}</td>
            <td className="py-1 text-right tabular-nums">{formatoPesos(d.open_amount)}</td>
            <td className="py-1 text-right">
              {d.open_amount === d.amount && (
                <button type="button" aria-label="Anular" title="Anular" onClick={() => { setAnulando(anulando === d.id ? null : d.id); setMotivo(''); anular.reset(); }}
                  className="p-1 text-[#A8552E] hover:bg-stone-100 rounded"><X className="w-3 h-3" /></button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface LineaForm { concept: ConceptoSueldo; monto: string; detalle: string }

function FormPagar({ empleado, registro, periodo, sueldo, abiertas, onListo }: {
  empleado: Empleado; registro: EmployeeRow; periodo: Periodo; sueldo: number | null; abiertas: DebtRow[]; onListo: () => void;
}) {
  const [desde, setDesde] = useState(periodo.desde);
  const [hasta, setHasta] = useState(periodo.hasta);
  const [fecha, setFecha] = useState(getTodayDate());
  const [cuenta, setCuenta] = useState('');
  const [lineas, setLineas] = useState<LineaForm[]>([{ concept: 'SUELDO', monto: sueldo != null ? String(sueldo) : '', detalle: '' }]);
  const [desc, setDesc] = useState<Record<number, string>>(() => Object.fromEntries(abiertas.map((d) => [d.id, String(d.open_amount)])));
  const [k] = useState(() => clave('SUELDO'));
  const pagar = usePayPayroll();
  const lines = lineas.map((l) => ({ concept: l.concept, amount: aNum(l.monto), detail: l.detalle.trim() || null })).filter((l) => l.amount > 0);
  const discounts = abiertas.map((d) => ({ debt_id: d.id, amount: desc[d.id] === undefined ? 0 : aNum(desc[d.id]) })).filter((d) => d.amount > 0);
  const t = totalesPago(lines, discounts);
  const malDescuento = abiertas.some((d) => desc[d.id] !== undefined && desc[d.id].trim() !== '' && !(aNum(desc[d.id]) >= 0 && aNum(desc[d.id]) <= d.open_amount));
  const cuentas = useFinancialAccounts();
  const tipoCuenta = (cuentas.data ?? []).find((a) => a.id === cuenta)?.account_type;
  const cuentaOk = !!cuenta && (t.descuento === 0 || tipoCuenta === 'CASH');
  const valido = lines.length > 0 && cuentaOk && hasta >= desde && t.descuento <= t.bruto && !malDescuento;
  const set = (i: number, p: Partial<LineaForm>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <div className="rounded-lg border-2 border-amber-200 p-3 space-y-3">
      <h3 className="text-sm font-semibold text-[#2C2419]">Pagar sueldo a {empleado.nombre}</h3>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-[#6B5D45]">Período desde<br /><FechaInput value={desde} onChange={(e) => setDesde(e.target.value)} className={input} /></label>
        <label className="text-xs text-[#6B5D45]">hasta<br /><FechaInput value={hasta} onChange={(e) => setHasta(e.target.value)} className={input} /></label>
        <label className="text-xs text-[#6B5D45]">Fecha de pago<br /><FechaInput value={fecha} onChange={(e) => setFecha(e.target.value)} className={input} /></label>
        <label className="text-xs text-[#6B5D45]">Sale de<br /><CuentaSelect value={cuenta} onChange={setCuenta} soloCaja={t.descuento > 0} /></label>
      </div>
      <div className="space-y-1">
        {lineas.map((l, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select value={l.concept} onChange={(e) => set(i, { concept: e.target.value as ConceptoSueldo })} className={input} aria-label="Concepto">
              {CONCEPTOS_SUELDO.map(([v, txt]) => <option key={v} value={v}>{txt}</option>)}
            </select>
            <input value={l.monto} onChange={(e) => set(i, { monto: e.target.value })} inputMode="decimal" placeholder="Importe" aria-label="Importe" className={`${input} w-28`} />
            <input value={l.detalle} onChange={(e) => set(i, { detalle: e.target.value })} maxLength={100} placeholder="Detalle (ej. 25/12, 4 horas)" aria-label="Detalle" className={`${input} flex-1 min-w-[8rem]`} />
            {lineas.length > 1 && <button type="button" aria-label="Quitar" onClick={() => setLineas(lineas.filter((_, j) => j !== i))} className="p-1 text-[#A8552E] hover:bg-stone-100 rounded"><X className="w-3 h-3" /></button>}
          </div>
        ))}
        <button type="button" onClick={() => setLineas([...lineas, { concept: 'HORAS_EXTRA', monto: '', detalle: '' }])} className="text-xs text-amber-700 hover:underline">
          <Plus className="inline w-3 h-3" /> Agregar horas extra, feriado, bono o aguinaldo</button>
        {sueldo == null && <p className="text-xs text-amber-700">No tiene sueldo acordado cargado: poné el importe a mano o cargalo con «Cambiar».</p>}
      </div>
      {abiertas.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#6B5D45]">Descontar (podés descontar una parte y dejar el resto para otro pago)</p>
          {abiertas.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-48">{formatearFechaLocal(d.business_date)} · {DEUDA_LABEL[d.kind]} (debe {formatoPesos(d.open_amount)})</span>
              <input value={desc[d.id] ?? ''} onChange={(e) => setDesc({ ...desc, [d.id]: e.target.value })} inputMode="decimal" aria-label="Descontar" className={`${input} w-28`} />
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 text-sm">
        <span>Sueldo (gasto): <b>{formatoPesos(t.bruto)}</b></span>
        <span>Descuentos: <b>-{formatoPesos(t.descuento)}</b></span>
        <span className="text-[#2C2419]">Le das: <b>{formatoPesos(t.neto)}</b></span>
      </div>
      {t.descuento > t.bruto && <p className="text-xs text-red-700">Los descuentos superan el sueldo.</p>}
      {!!cuenta && !cuentaOk && <p className="text-xs text-red-700">Con descuentos el sueldo se paga desde una caja.</p>}
      {malDescuento && <p className="text-xs text-red-700">Un descuento supera lo que debe de ese adelanto / esos huevos.</p>}
      <div className="flex gap-2">
        <button type="button" disabled={!valido || pagar.isPending}
          onClick={() => pagar.mutate({ employeeId: registro.id, periodFrom: desde, periodTo: hasta, date: fecha, accountId: cuenta, lines, discounts, key: k }, { onSuccess: onListo })}
          className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Pagar {formatoPesos(t.neto)}</button>
        <button type="button" onClick={onListo} className={`${boton} text-[#A8552E] hover:underline`}>Cancelar</button>
      </div>
      <ErrorTexto e={pagar.error} />
    </div>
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
  return (
    <>
      {r.lineas.length === 0 ? <p className="text-sm text-gray-500">Sin sueldos cargados en este período.</p> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-[#8A7A5C] border-b border-[#E4DCC8]"><th className="py-1 font-normal">Fecha</th><th className="py-1 font-normal">Concepto</th><th className="py-1 font-normal text-right">Importe</th><th className="py-1 font-normal text-right">Estado</th></tr></thead>
          <tbody>
            {r.lineas.map((l, i) => (
              <tr key={i} className="border-b border-[#EFE8D6] last:border-0">
                <td className="py-1 whitespace-nowrap">{formatearFechaLocal(l.fecha)}</td>
                <td className="py-1">{l.texto}{l.concepto && !l.texto.startsWith(l.concepto) && <span className="ml-1 text-xs text-[#8A7A5C]">({l.concepto})</span>}</td>
                <td className="py-1 text-right tabular-nums">{formatoPesos(l.importe)}</td>
                <td className={`py-1 text-right text-xs ${l.estado === 'PENDIENTE' ? 'text-amber-700' : 'text-[#6B7A4E]'}`}>{l.estado === 'PENDIENTE' ? 'Pendiente' : 'Pagado'}</td>
              </tr>
            ))}
            {r.descuentos.map((d, i) => (
              <tr key={`d${i}`} className="border-b border-[#EFE8D6] last:border-0 text-[#A8552E]">
                <td className="py-1 whitespace-nowrap">{formatearFechaLocal(d.fecha)}</td><td className="py-1">Descuento: {d.texto}</td>
                <td className="py-1 text-right tabular-nums">-{formatoPesos(d.importe)}</td><td />
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {r.porConcepto.map((c) => <span key={c.concepto} className="text-[#6B5D45]">{c.concepto}: {formatoPesos(c.importe)}</span>)}
      </div>
      <div className="flex flex-wrap gap-x-4 text-sm font-semibold text-[#2C2419]">
        <span>Total: {formatoPesos(r.total)}</span><span className="text-[#6B7A4E]">Pagado: {formatoPesos(r.pagado)}</span>
        {r.descontado > 0 && <span className="text-[#A8552E]">Descontado: {formatoPesos(r.descontado)}</span>}
        {r.descontado > 0 && <span>Cobró: {formatoPesos(r.cobrado)}</span>}
        <span className={r.pendiente > 0 ? 'text-amber-700' : 'text-gray-500'}>Pendiente: {formatoPesos(r.pendiente)}</span>
      </div>
      {vigentes.length > 0 && (
        <div className="text-xs text-[#6B5D45] space-y-1">
          {vigentes.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-2">
              <span>Pago del {formatearFechaLocal(p.business_date)} ({formatearFechaLocal(p.period_from)} al {formatearFechaLocal(p.period_to)}): {formatoPesos(p.gross)}
                {p.discount_total > 0 && <> − {formatoPesos(p.discount_total)} = {formatoPesos(p.net)}</>}</span>
              {anulando === p.id ? (
                <>
                  <input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Motivo" className={`${input} text-xs`} />
                  <button type="button" disabled={!motivo.trim() || anular.isPending}
                    onClick={() => anular.mutate({ payrollId: p.id, reason: motivo, key: k }, { onSuccess: () => { setAnulando(null); setMotivo(''); setK(clave('ANULAR-SUELDO')); } })}
                    className={`${boton} bg-red-700 text-white`}>Anular pago</button>
                  <button type="button" onClick={() => setAnulando(null)} className="text-[#A8552E] hover:underline">Cancelar</button>
                </>
              ) : <button type="button" onClick={() => { setAnulando(p.id); setMotivo(''); anular.reset(); }} className="text-[#A8552E] hover:underline">Anular</button>}
            </div>
          ))}
          <ErrorTexto e={anular.error} />
        </div>
      )}
      {texto === null ? (
        <button type="button" onClick={() => setTexto(textoResumen(empleado.nombre, periodo, r, debe))} className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Resumen para {empleado.nombre}</button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-[#6B5D45]">Podés editar el texto antes de mandarlo. Lo que cambies acá no se guarda.</p>
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={Math.min(20, texto.split('\n').length + 1)}
            className="w-full rounded-lg border border-[#E4DCC8] p-2 text-sm font-mono" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void copiar()} className={`${boton} bg-stone-100 text-gray-700 hover:bg-stone-200`}>{copiado ? 'Copiado' : 'Copiar'}</button>
            <a href={`https://wa.me/?text=${encodeURIComponent(texto)}`} target="_blank" rel="noreferrer" className={`${boton} bg-green-600 text-white hover:bg-green-700`}>Enviar por WhatsApp</a>
            <button type="button" onClick={imprimir} className={`${boton} bg-stone-100 text-gray-700 hover:bg-stone-200`}>Imprimir</button>
            <button type="button" onClick={() => setTexto(null)} className={`${boton} text-[#A8552E] hover:underline`}>Cerrar</button>
          </div>
        </div>
      )}
    </>
  );
}
