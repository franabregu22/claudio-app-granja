import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { amortizadoHasta } from '../../src/target/lotes';
import { TARGET_READ_TABLES, TARGET_RPCS, TARGET_VIEWS } from '../../src/target/db';

describe('0178 amortización de lotes', () => {
  it('la cuota es costo ÷ meses desde el mes de postura; la última toma el redondeo', () => {
    const p = { total: 1000, laying_start: '2026-12-15', months: 3, exit_date: null };
    expect(amortizadoHasta(p, '2026-11-30')).toMatchObject({ amortizado: 0, resta: 1000, mesesHechos: 0, cuota: 333.33 });
    expect(amortizadoHasta(p, '2026-12-31')).toMatchObject({ amortizado: 333.33, mesesHechos: 1, ultimoMes: '2027-02-01' });
    expect(amortizadoHasta(p, '2027-02-01')).toMatchObject({ amortizado: 1000, resta: 0, mesesHechos: 3 });
    expect(amortizadoHasta(p, '2028-01-01')).toMatchObject({ amortizado: 1000, resta: 0, mesesHechos: 3 });
  });
  it('en recría no se amortiza; si sale antes, lo que falta va en el mes de salida', () => {
    expect(amortizadoHasta({ total: 500, laying_start: null, months: 10, exit_date: null }, '2027-05-01')).toMatchObject({ amortizado: 0, resta: 500 });
    const s = amortizadoHasta({ total: 1200, laying_start: '2027-01-10', months: 12, exit_date: '2027-03-05' }, '2027-06-01');
    expect(s).toMatchObject({ amortizado: 1200, resta: 0, mesesHechos: 3, ultimoMes: '2027-03-01' });
  });
  it('las superficies 0178 están habilitadas y el renglón Amortizaciones está activo', () => {
    expect(TARGET_VIEWS).toEqual(expect.arrayContaining(['flock_lote_cost', 'fin_purchase_flock']));
    expect(TARGET_READ_TABLES).toEqual(expect.arrayContaining(['flock_amortization', 'purchase_flock']));
    expect(TARGET_RPCS).toEqual(expect.arrayContaining(['set_flock_amortization', 'set_purchase_flock']));
    const er = readFileSync('src/features/finanzas/EstadoResultados.tsx', 'utf8');
    expect(er).toMatch(/linea\('amort', 'Amortizaciones', 'amortizaciones', \['AMORTIZACIONES'\]/);
    expect(er).not.toMatch(/próximamente/);
  });
});
