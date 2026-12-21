import { useState } from 'react';
import { DashboardVentas } from '../pedidos/DashboardVentas';
import { ProductionDashboard } from '../production/ProductionDashboard';

type Vista = 'produccion' | 'ventas';
const VISTAS: { id: Vista; label: string }[] = [{ id: 'produccion', label: 'Producción' }, { id: 'ventas', label: 'Ventas' }];

/** Dashboard (owner 2026-12-21): one tab per section — Producción and Ventas (more later, e.g. costos). */
export function DashboardApp() {
  const [vista, setVista] = useState<Vista>('produccion');
  return (
    <div>
      <nav className="flex gap-2 overflow-x-auto items-center px-4 md:px-6 pt-4" aria-label="Secciones del dashboard">
        {VISTAS.map((v) => (
          <button key={v.id} type="button" onClick={() => setVista(v.id)} aria-pressed={vista === v.id}
            className={`whitespace-nowrap px-3 py-1.5 rounded-lg text-sm font-medium ${vista === v.id ? 'bg-[#A8552E] text-white' : 'bg-white text-[#6B5D45] border border-[#E4DCC8] hover:bg-stone-50'}`}>{v.label}</button>
        ))}
      </nav>
      {vista === 'produccion' && <ProductionDashboard />}
      {vista === 'ventas' && <DashboardVentas />}
    </div>
  );
}
