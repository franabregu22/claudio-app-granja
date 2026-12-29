import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cambioDeReceta, historialPorInsumo, type HistorialInsumo } from '../../../target/alimento';
import { getTodayDate } from '../../../utils/dateUtils';
import { Evolucion } from './Evolucion';
import { etiquetaMes, fechaDMA, kgTxt, mesDe, meses, pesos } from './format';
import { Tabla, Titulo, td, tdR, thL, thR } from './ui';
import { useAllFeedTypes, useComposition, useFeedPurchases, useIngredientCosts, useRecipeCosts } from './useAlimento';

const DESDE = '2026-11-01';   // first month with recipe costs shown (as in Resumen)
const conSigno = (v: number) => `${v > 0.005 ? '+' : v < -0.005 ? '−' : ''}${pesos(Math.abs(v))}`;
const fmt = (v: number) => `$ ${v.toLocaleString('es-AR', { maximumFractionDigits: 0 })}`;

/** Up is worse here: red when the price rises, green when it falls. */
function Variacion({ v }: { v: number | null }) {
  if (v === null) return <span className="text-xs text-gray-500">primera compra</span>;
  const color = Math.abs(v) < 0.05 ? 'text-gray-600' : v > 0 ? 'text-red-700' : 'text-green-700';
  return <span className={`text-xs font-semibold ${color}`}>{v > 0.05 ? '▲' : v < -0.05 ? '▼' : '='} {Math.abs(v).toLocaleString('es-AR', { maximumFractionDigits: 1 })} %</span>;
}

/**
 * Precios (ADMIN, owner 2026-12-29): how the feed got more or less expensive. By recipe, month against month, what each ingredient added
 * to or took from its cost per kg; by ingredient, every purchase with its price, freight and change against the one before.
 */
export function Precios() {
  return <div className="space-y-6"><PorReceta /><PorInsumo /></div>;
}

function PorReceta() {
  const hoy = getTodayDate();
  const lista = meses(DESDE < mesDe(hoy) ? DESDE : mesDe(hoy), hoy);
  const tipos = useAllFeedTypes();
  const costos = useRecipeCosts();
  const insumos = useIngredientCosts();
  const [mesElegido, setMes] = useState('');
  const [recetaElegida, setReceta] = useState('');
  const conCosto = (tipos.data ?? []).filter((t) => t.activo && (costos.data ?? []).some((c) => c.feed_type_id === t.id && lista.includes(c.period))).sort((a, b) => a.nombre.localeCompare(b.nombre));
  const receta = conCosto.some((t) => t.id === recetaElegida) ? recetaElegida : conCosto[0]?.id ?? '';
  const mes = lista.slice(1).includes(mesElegido) ? mesElegido : lista[lista.length - 1];
  const previo = lista[lista.indexOf(mes) - 1];
  const de = (m: string | undefined) => (costos.data ?? []).find((c) => c.feed_type_id === receta && c.period === m);
  const ahora = de(mes); const antes = de(previo);
  const composicion = useComposition([...new Set([ahora?.formula_version_id, antes?.formula_version_id].filter((x): x is string => !!x))].sort());
  const lineas = (v?: string) => (composicion.data ?? []).filter((l) => l.formula_version_id === v);
  const cambios = ahora && antes ? cambioDeReceta(lineas(antes.formula_version_id), lineas(ahora.formula_version_id), insumos.data ?? [], antes.period, ahora.period) : null;
  const select = 'border border-[#E4DCC8] rounded-lg px-2 py-1.5 text-sm bg-white';
  const error = tipos.error ?? costos.error ?? insumos.error ?? composicion.error;
  if (error) return <p className="text-sm text-red-700">No se pudieron cargar los costos de las recetas.</p>;
  if (tipos.isLoading || costos.isLoading || insumos.isLoading) return <p className="text-sm text-gray-500">Cargando costos…</p>;
  if (!receta) return null;
  return (
    <section>
      <Titulo info={<><p>El costo por kg de cada mes usa el promedio de las compras de ese mes según los kilos, flete incluido y sin IVA en las Facturas A. Si un insumo no se compró en el mes, sigue el último precio.</p>
        <p>Cada fila es lo que ese insumo suma al costo de 1 kg de alimento. Las diferencias suman el cambio total de la receta.</p><p>* = hay compras con flete pendiente.</p></>}>
        Por qué cambió el costo de cada receta
      </Titulo>
      <div className="flex flex-wrap gap-2 mb-2">
        <select aria-label="Receta" className={select} value={receta} onChange={(e) => setReceta(e.target.value)}>{conCosto.map((t) => <option key={t.id} value={t.id}>{t.nombre}</option>)}</select>
        {lista.length > 2 && <select aria-label="Mes" className={select} value={mes} onChange={(e) => setMes(e.target.value)}>{lista.slice(1).map((m) => <option key={m} value={m}>{etiquetaMes(m)}</option>)}</select>}
      </div>
      {!previo || !antes || !ahora ? <p className="text-sm text-[#8A7A5C]">Todavía no hay dos meses para comparar.</p> : composicion.isLoading ? <p className="text-sm text-gray-500">Cargando receta…</p>
        : !cambios ? <p className="text-sm text-red-700">Falta el precio de algún insumo: no se puede comparar.</p> : (
          <Tabla cabecera={<><th className={thL}>Insumo</th><th className={thR}>{etiquetaMes(previo)}</th><th className={thR}>{etiquetaMes(mes)}</th><th className={thR}>Diferencia por kg</th></>}>
            {cambios.map((c) => (
              <tr key={c.id}>
                <td className={td}>{c.nombre}{c.cambioReceta && <span className="ml-1 text-[11px] text-gray-500">(cambió la cantidad en la receta)</span>}</td>
                <td className={tdR}>{pesos(c.antes)}</td><td className={tdR}>{pesos(c.ahora)}</td>
                <td className={`${tdR} font-semibold ${c.diferencia > 0.005 ? 'text-red-700' : c.diferencia < -0.005 ? 'text-green-700' : 'text-gray-500'}`}>{conSigno(c.diferencia)}</td>
              </tr>
            ))}
            <tr className="font-semibold bg-amber-50">
              <td className={td}>Costo por kg</td><td className={tdR}>{pesos(antes.cost_per_kg)}{antes.estimated ? '*' : ''}</td><td className={tdR}>{pesos(ahora.cost_per_kg)}{ahora.estimated ? '*' : ''}</td>
              <td className={tdR}>{antes.cost_per_kg !== null && ahora.cost_per_kg !== null && <>{conSigno(ahora.cost_per_kg - antes.cost_per_kg)}{' '}
                <Variacion v={antes.cost_per_kg > 0 ? ((ahora.cost_per_kg - antes.cost_per_kg) / antes.cost_per_kg) * 100 : null} /></>}</td>
            </tr>
          </Tabla>
        )}
    </section>
  );
}

function PorInsumo() {
  const compras = useFeedPurchases();
  const [abierto, setAbierto] = useState<string | null>(null);
  if (compras.isLoading) return <p className="text-sm text-gray-500">Cargando compras…</p>;
  if (compras.error) return <p className="text-sm text-red-700">No se pudieron cargar las compras.</p>;
  const historial = historialPorInsumo(compras.data ?? []);
  return (
    <section>
      <Titulo info={<p>Precio final por kg = (importe + flete) ÷ kg, sin IVA en las Facturas A. La variación compara cada compra con la anterior del mismo insumo. Tocá un insumo para ver todas sus compras.</p>}>
        Precio de cada insumo, compra por compra
      </Titulo>
      {historial.length === 0 ? <p className="text-sm text-[#8A7A5C]">No hay compras con kilos cargados.</p> : (
        <Tabla cabecera={<><th className={thL}>Insumo</th><th className={thL}>Última compra</th><th className={thR}>Anterior $/kg</th><th className={thR}>Última $/kg</th><th className={thR}>Variación</th></>}>
          {historial.map((h) => {
            const u = h.compras[0]; const abre = abierto === h.id;
            return [
              <tr key={h.id}>
                <td className={td}><button type="button" aria-expanded={abre} onClick={() => setAbierto(abre ? null : h.id)} className="inline-flex items-center gap-1 text-left hover:text-[#A8552E]">
                  {abre ? <ChevronDown className="w-4 h-4 shrink-0" aria-hidden /> : <ChevronRight className="w-4 h-4 shrink-0" aria-hidden />}{h.nombre}</button></td>
                <td className={td}>{fechaDMA(u.compra.economic_date)}</td>
                <td className={tdR}>{pesos(u.anterior?.cost_per_kg ?? null)}</td>
                <td className={`${tdR} font-semibold`}>{pesos(u.compra.cost_per_kg)}{u.compra.freight_status === 'PENDIENTE' ? '*' : ''}</td>
                <td className={tdR}><Variacion v={u.variacion} /></td>
              </tr>,
              abre && <tr key={`${h.id}-d`} className="bg-stone-50"><td colSpan={5} className="p-3"><Detalle h={h} /></td></tr>,
            ];
          })}
        </Tabla>
      )}
    </section>
  );
}

function Detalle({ h }: { h: HistorialInsumo }) {
  const orden = [...h.compras].reverse();
  return (
    <div className="space-y-2">
      {orden.length > 1 && <Evolucion meses={orden.map((c) => c.compra.economic_date)} etiqueta={fechaDMA} formato={fmt} series={[{ id: h.id, nombre: h.nombre, colorIndex: 0, valores: orden.map((c) => c.compra.cost_per_kg) }]} />}
      <Tabla cabecera={<><th className={thL}>Fecha</th><th className={thL}>Proveedor</th><th className={thR}>Kg</th><th className={thR}>Precio/kg</th><th className={thR}>Flete/kg</th><th className={thR}>Final/kg</th><th className={thR}>Variación</th></>}>
        {h.compras.map(({ compra: c, variacion }) => (
          <tr key={`${c.purchase_root_id}:${c.part_position ?? 0}`}>
            <td className={td}>{fechaDMA(c.economic_date)}</td><td className={td}>{c.supplier_name ?? '—'}</td><td className={tdR}>{kgTxt(c.quantity_kg)}</td><td className={tdR}>{pesos(c.price_per_kg)}</td>
            <td className={tdR}>{c.freight_status === 'PENDIENTE' ? 'pendiente' : c.quantity_kg && c.freight_cost > 0 ? pesos(c.freight_cost / c.quantity_kg) : '—'}</td>
            <td className={`${tdR} font-semibold`}>{pesos(c.cost_per_kg)}</td><td className={tdR}><Variacion v={variacion} /></td>
          </tr>
        ))}
      </Tabla>
    </div>
  );
}
