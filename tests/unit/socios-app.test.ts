/** 0152 — the Socios tab: presentation helpers and its wiring (the project has no DOM renderer: source checks, as the other screens). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claseSaldo, filasTabla, finDeMes, montoVigente, nombreMes, rangoPorDefecto } from '../../src/features/socios/sociosVista';
import { modulesFor } from '../../src/target/roles';
import type { SocioMonthRow } from '../../src/target/socios';

const SRC = (f: string) => readFileSync(resolve(__dirname, '../../src', f), 'utf8');
const R = (period: string, id: string | null, socio: string, o: Partial<SocioMonthRow> = {}): SocioMonthRow => ({
  period, socio_category_id: id, socio, allowance: 0, contributions: 0, withdrawals: 0, net: 0, balance: id ? 0 : null, counted: true, ...o,
});

describe('0152 Socios — vista', () => {
  it('saldo negativo en rojo, positivo en verde, sin saldo gris', () => {
    expect(claseSaldo(-85000)).toBe('text-red-700');
    expect(claseSaldo(420000)).toBe('text-green-700');
    expect(claseSaldo(null)).toBe('text-gray-500');
  });
  it('rango por defecto: los últimos 6 meses hasta el actual', () => {
    expect(rangoPorDefecto('2026-12-07')).toEqual({ desde: '2026-07-01', hasta: '2026-12-01' });
    expect(finDeMes('2027-02-01')).toBe('2027-02-28');
    expect(nombreMes('2026-12-01')).toBe('diciembre 2026');
  });
  it('tabla: mes más nuevo primero, socios por nombre, «Sin socio» al final y solo con movimientos; filtro por socio', () => {
    const rows = [R('2027-01-01', 's', 'Santi'), R('2027-02-01', 'f', 'Fran'), R('2027-02-01', null, 'Sin socio', { contributions: 70000 }),
      R('2027-02-01', 's', 'Santi'), R('2027-01-01', null, 'Sin socio')];
    expect(filasTabla(rows, '').map((r) => `${r.period.slice(5, 7)}:${r.socio}`)).toEqual(['02:Fran', '02:Santi', '02:Sin socio', '01:Santi']);
    expect(filasTabla(rows, 's').map((r) => r.period)).toEqual(['2027-02-01', '2027-01-01']);
    expect(filasTabla(rows, 'SIN').map((r) => r.contributions)).toEqual([70000]);
  });
  it('monto vigente: el último «desde» que no pasa el mes', () => {
    const a = [{ socio_category_id: 's', from_period: '2027-01-01', amount: 600000 }, { socio_category_id: 's', from_period: '2027-03-01', amount: 700000 }];
    expect(montoVigente(a, 's', '2027-02-01')).toEqual({ amount: 600000, desde: '2027-01-01' });
    expect(montoVigente(a, 's', '2027-04-01')).toEqual({ amount: 700000, desde: '2027-03-01' });
    expect(montoVigente(a, 'f', '2027-04-01')).toEqual({ amount: 0, desde: null });
  });
});

describe('0152 Socios — pestaña', () => {
  it('solo ADMIN, después de Finanzas', () => {
    const m = modulesFor('ADMIN');
    expect(m[m.indexOf('finanzas') + 1]).toBe('socios');
    expect(modulesFor('OPERATOR')).not.toContain('socios');
  });
  it('App: entrada «Socios» con HandCoins y la pantalla', () => {
    const app = SRC('App.tsx');
    expect(app).toMatch(/socios: \{ label: 'Socios', icon: HandCoins \}/);
    expect(app).toMatch(/currentTab === 'socios' && <SociosApp/);
  });
  it('pantalla: tarjetas, saldo con color, movimientos al tocar un importe, configurar montos', () => {
    const app = SRC('features/socios/SociosApp.tsx');
    for (const s of ['tarjetasSocios', 'claseSaldo', 'filasTabla', 'MovimientosSocioModal', 'ConfigurarMontosModal', 'Configurar montos', 'Saldo acumulado', 'sin monto']) {
      expect(app).toContain(s);
    }
    const mov = SRC('features/socios/MovimientosSocioModal.tsx');
    expect(mov).toContain('listSocioMovements');
    expect(mov).toContain('setContributionSocio');
    expect(mov).toContain('Asignar socio');
    const conf = SRC('features/socios/ConfigurarMontosModal.tsx');
    expect(conf).toContain('setSocioAllowance');
    expect(conf).toContain('setSocioLedgerStart');
  });
  it('Finanzas: la lista muestra aportes y lleva a Socios', () => {
    const f = SRC('features/finanzas/FinanzasApp.tsx');
    expect(f).toContain('Ver por socio →');
    expect(SRC('features/finanzas/EventoGestionModal.tsx') + f).toMatch(/APORTE: 'Aporte de socio'/);
  });
});
