import { NumeroInput } from '../../components/NumeroInput';
import type { ExpenseCategoryRow } from '../../target/masters';
import { GrillaInsumos, type InsumosGastoForm } from '../production/alimento/Insumos';
import { entero } from './useCartonesGasto';
import { pesos } from '../production/alimento/format';
import { campo, etiqueta } from './Modal';

/**
 * 0164 (owner 2026-12-16): a carton invoice is loaded as an ordinary expense, like a feed one: the subcategory of its carton type and
 * its quantity, or — «Esta factura trae varios cartones» — one row per type with its quantity and importe (with Factura A each row its
 * neto and IVA rate). The same form state as the feed block (InsumosGastoForm: `kg` is the quantity); saved as the purchase's lines.
 */

/** Nuevo gasto, inside «Importe», for a carton type: its quantity, or the rows of «Esta factura trae varios cartones». */
export function BloqueCartonesGasto({ value, onChange, tipos, base, facturaA }: {
  value: InsumosGastoForm; onChange: (v: InsumosGastoForm) => void; tipos: ExpenseCategoryRow[]; base: number | null; facturaA: boolean;
}) {
  const n = Number(value.kg);
  if (value.varios) {
    return base === null ? <p className="text-xs text-[#8A7A5C]">Cargá el importe total para repartirlo entre los tipos de cartón.</p>
      : <GrillaInsumos partes={value.partes} onChange={(partes) => onChange({ ...value, partes })} insumos={tipos} base={base} facturaA={facturaA} conIva={facturaA} cartones />;
  }
  return (
    <div className="space-y-1">
      <label className={etiqueta}>Cantidad de cartones (maples o estuches sueltos)
        <NumeroInput inputMode="numeric" min="0" step="1" value={value.kg} onChange={(e) => onChange({ ...value, kg: e.target.value })} className={campo} />
      </label>
      {n > 0 && !entero(value.kg) && <p className="text-xs text-red-700">La cantidad va sin decimales.</p>}
      {entero(value.kg) && base !== null && base > 0 && <p className="text-xs text-gray-600">Precio por cartón: {pesos(base / n)}{facturaA ? ' (sin IVA)' : ''}</p>}
      {value.kg === '' && <p className="text-xs text-[#8A7A5C]">Si no la sabés ahora, queda para cargar en Cartones → Compras.</p>}
    </div>
  );
}
