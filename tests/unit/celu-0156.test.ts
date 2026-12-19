/** owner 2026-12-09 (0156): history readable from the phone, full tables, floating buttons above the phone's bars. Frontend only. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = (f: string) => readFileSync(resolve(__dirname, '../../src', f), 'utf8');

describe('celu (0156)', () => {
  it('the change history opens with a tap (not only hover / title) in Producción and Fabricaciones', () => {
    const em = SRC('components/Emergente.tsx');
    expect(em).toContain("onClick={() => { if (fijo) cerrar(); else { abrir(); setFijo(true); } }}");
    expect(em).toContain("document.addEventListener('pointerdown', fuera)");
    const prod = SRC('features/production/ProductionApp.tsx');
    expect(prod).toContain('<Emergente titulo="Historial de cambios"');
    expect(prod).not.toMatch(/title=\{cambios\.map/);
    expect(SRC('features/production/alimento/Fabricaciones.tsx')).toContain('<Emergente titulo="Historial de cambios"');
  });
  it('Fabricaciones shows every column on the phone and «Nueva fabricación» floats', () => {
    const f = SRC('features/production/alimento/Fabricaciones.tsx');
    expect(f).not.toContain('hidden md:table-cell');
    expect(f).toContain('<BotonFlotante onClick={() => setForm(\'nueva\')}>');
  });
  it('Fabricaciones: the date range wraps with narrow fields, so the page never gets wider than the phone (the floating button stays on screen)', () => {
    const f = SRC('features/production/alimento/Fabricaciones.tsx');
    expect(f).toContain('<span className="flex flex-wrap items-center gap-2 text-sm min-w-0">');
    expect(f.match(/className="w-32 border border-gray-300 rounded px-2 py-1"/g)).toHaveLength(2);
  });
  it('Fabricaciones: the edit button is the first cell of the row (owner 2026-12-19: at the end it needed a swipe on the phone)', () => {
    const f = SRC('features/production/alimento/Fabricaciones.tsx');
    const fila = f.slice(f.indexOf('<tr key={r.current.id}>'));
    expect(fila.indexOf('aria-label="Editar"')).toBeGreaterThan(0);
    expect(fila.indexOf('aria-label="Editar"')).toBeLessThan(fila.indexOf('fechaDMA(r.current.manufacturing_date)'));
  });
  it('the floating button stays above the iPhone home bar / Android navigation bar', () => {
    expect(SRC('components/BotonFlotante.tsx')).toContain("bottom: 'max(1.5rem, calc(env(safe-area-inset-bottom) + 1rem))'");
  });
  it('Cuentas a pagar → Pendientes slides sideways on the phone instead of cutting names and amounts', () => {
    const p = SRC('features/caja/PendientesPagar.tsx');
    expect(p).toContain('divide-y divide-[#F0EADC] overflow-x-auto');
    expect(p).toContain('<li key={r.row_key} className="min-w-[46rem] md:min-w-0">');
  });
});
