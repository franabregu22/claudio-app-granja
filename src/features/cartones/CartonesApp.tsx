import { useState } from 'react';
import { Compras } from './Compras';
import { Resumen } from './Resumen';

type Vista = 'resumen' | 'compras';
const VISTAS: { id: Vista; label: string }[] = [{ id: 'resumen', label: 'Resumen' }, { id: 'compras', label: 'Compras' }];

/**
 * Cartones (0164, owner 2026-12-16; ADMIN), like Alimento: Resumen — the cost of the cartons used by month and type and the control
 * classified vs dispatched — and Compras — every carton purchase with its quantities, freight and final cost per carton.
 */
export function CartonesApp() {
  const [vista, setVista] = useState<Vista>('resumen');
  return (
    <div className="min-h-screen bg-[#FAF6EE] px-4 md:px-6 pt-6 pb-20 space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Granja Santo Tomás</p>
        <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Cartones</h1>
      </div>
      <nav className="flex gap-2 overflow-x-auto items-center">
        {VISTAS.map((v) => (
          <button key={v.id} onClick={() => setVista(v.id)}
            className={`whitespace-nowrap px-3 py-1.5 rounded-lg text-sm font-medium ${vista === v.id ? 'bg-[#A8552E] text-white' : 'bg-white text-[#6B5D45] border border-[#E4DCC8] hover:bg-stone-50'}`}>{v.label}</button>
        ))}
      </nav>
      {vista === 'resumen' && <Resumen />}
      {vista === 'compras' && <Compras />}
    </div>
  );
}
