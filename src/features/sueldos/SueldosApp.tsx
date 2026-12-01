import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { listOperations, type OperationRow } from '../../target/operations';
import { getTodayDate, formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useExpenseCategories, useExpenseGroups } from '../caja/useTreasury';
import { empleadosDe, moverPeriodo, periodoDe, resumir, textoResumen, type Empleado, type Modo } from './resumenSueldos';

/**
 * Sueldos (owner 2026-12-01): one card per employee («Sueldo <nombre>» subcategory of «Mano de obra»). The salary expenses are loaded as
 * any expense; this only reads them (week or month, chosen per employee and changeable) and gives a short summary to show the employee.
 */
export function SueldosApp() {
  const categorias = useExpenseCategories();
  const grupos = useExpenseGroups();
  const empleados = empleadosDe(categorias.data ?? [], grupos.data ?? []);
  const cargando = categorias.isLoading || grupos.isLoading;
  return (
    <div className="p-4 md:p-6 space-y-4 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-[#2C2419]">Sueldos</h1>
        <p className="text-sm text-[#6B5D45]">Los sueldos se cargan como cualquier gasto (WhatsApp o Nuevo gasto) en la subcategoría de cada empleado
          («Sueldo …», en Mano de obra). Para que el resumen los separe, escribí en el concepto si es sueldo, horas extra, adelanto o aguinaldo.</p>
      </div>
      {cargando ? <p className="text-sm text-gray-500">Cargando…</p>
        : empleados.length === 0 ? <p className="text-sm text-gray-500">No hay subcategorías «Sueldo …» en Mano de obra.</p>
          : empleados.map((e) => <TarjetaEmpleado key={e.categoryId} empleado={e} />)}
    </div>
  );
}

const leerModo = (id: string): Modo => { try { return localStorage.getItem(`sueldos.modo.${id}`) === 'SEMANA' ? 'SEMANA' : 'MES'; } catch { return 'MES'; } };
const guardarModo = (id: string, m: Modo) => { try { localStorage.setItem(`sueldos.modo.${id}`, m); } catch { /* per-viewer convenience only */ } };

async function filasDe(categoryId: string, desde: string, hasta: string): Promise<OperationRow[]> {
  const out: OperationRow[] = [];
  for (let page = 0; page < 10; page++) {
    const r = await listOperations(supabase, { categoryId, from: desde, to: hasta }, page, null, 100);
    out.push(...r.rows);
    if (out.length >= r.total || r.rows.length === 0) break;
  }
  return out;
}

function TarjetaEmpleado({ empleado }: { empleado: Empleado }) {
  const [modo, setModo] = useState<Modo>(() => leerModo(empleado.categoryId));
  const [ref, setRef] = useState(getTodayDate());
  const [texto, setTexto] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const periodo = periodoDe(modo, ref);
  const filas = useQuery({ queryKey: ['operations', 'sueldos', empleado.categoryId, periodo.desde, periodo.hasta], queryFn: () => filasDe(empleado.categoryId, periodo.desde, periodo.hasta) });
  const r = resumir(filas.data ?? []);
  const cambiarModo = (m: Modo) => { setModo(m); guardarModo(empleado.categoryId, m); setTexto(null); };
  const mover = (p: -1 | 1) => { setRef(moverPeriodo(modo, ref, p)); setTexto(null); };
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
  const boton = 'px-2 py-1 rounded text-xs font-medium';
  return (
    <section className="bg-white rounded-xl border border-[#E4DCC8] p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <h2 className="text-lg font-semibold text-[#2C2419]">{empleado.nombre}</h2>
        <div className="flex items-center gap-1" role="radiogroup" aria-label={`Cómo cobra ${empleado.nombre}`}>
          {(['SEMANA', 'MES'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={modo === m} onClick={() => cambiarModo(m)}
              className={`${boton} ${modo === m ? 'bg-amber-600 text-white' : 'bg-stone-100 text-gray-700'}`}>{m === 'SEMANA' ? 'Por semana' : 'Por mes'}</button>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" aria-label="Período anterior" onClick={() => mover(-1)} className="p-1 rounded hover:bg-stone-100"><ChevronLeft className="w-4 h-4" /></button>
        <span className="text-sm font-medium text-[#2C2419] capitalize">{periodo.titulo}</span>
        <button type="button" aria-label="Período siguiente" onClick={() => mover(1)} className="p-1 rounded hover:bg-stone-100"><ChevronRight className="w-4 h-4" /></button>
      </div>
      {filas.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : filas.isError ? <p className="text-sm text-red-700">No se pudieron leer los gastos.</p> : (
        <>
          {r.lineas.length === 0 ? <p className="text-sm text-gray-500">Sin gastos cargados en este período.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-[#8A7A5C] border-b border-[#E4DCC8]"><th className="py-1 font-normal">Fecha</th><th className="py-1 font-normal">Concepto</th><th className="py-1 font-normal text-right">Importe</th><th className="py-1 font-normal text-right">Estado</th></tr></thead>
              <tbody>
                {r.lineas.map((l, i) => (
                  <tr key={i} className="border-b border-[#EFE8D6] last:border-0">
                    <td className="py-1 whitespace-nowrap">{formatearFechaLocal(l.fecha)}</td>
                    <td className="py-1">{l.texto}{l.concepto && l.concepto !== l.texto && <span className="ml-1 text-xs text-[#8A7A5C]">({l.concepto})</span>}</td>
                    <td className="py-1 text-right tabular-nums">{formatoPesos(l.importe)}</td>
                    <td className={`py-1 text-right text-xs ${l.estado === 'PENDIENTE' ? 'text-amber-700' : 'text-[#6B7A4E]'}`}>{l.estado === 'PENDIENTE' ? 'Pendiente' : 'Pagado'}</td>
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
            <span className={r.pendiente > 0 ? 'text-amber-700' : 'text-gray-500'}>Pendiente: {formatoPesos(r.pendiente)}</span>
          </div>
          {texto === null ? (
            <button type="button" onClick={() => setTexto(textoResumen(empleado.nombre, periodo, r))} className={`${boton} bg-amber-600 text-white hover:bg-amber-700`}>Resumen para {empleado.nombre}</button>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-[#6B5D45]">Podés editar el texto antes de mandarlo (por ejemplo, para agregar un descuento). Lo que cambies acá no se guarda.</p>
              <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={Math.min(16, texto.split('\n').length + 1)}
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
      )}
    </section>
  );
}
