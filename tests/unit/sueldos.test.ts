import { describe, expect, it } from 'vitest';
import { conceptoDe, empleadosDe, moverPeriodo, periodoDe, resumir, textoResumen } from '../../src/features/sueldos/resumenSueldos';
import type { OperationRow } from '../../src/target/operations';
import type { ExpenseCategoryGroupRow, ExpenseCategoryRow } from '../../src/target/masters';

const G = (id: string, nombre: string) => ({ id, nombre, activo: true, display_order: 1, kind: 'EXPENSE' }) as ExpenseCategoryGroupRow;
const C = (id: string, nombre: string, group_id: string, activo = true) => ({ id, nombre, group_id, activo }) as ExpenseCategoryRow;
const row = (p: Partial<OperationRow>) => ({ concepto: '', amount: 0, estado: 'COMPLETADA', expense_date: '2026-12-02', date: '2026-12-02', pendiente: null, ...p }) as OperationRow;

describe('Sueldos (owner 2026-12-01): resumen de los gastos de cada empleado', () => {
  it('employees = the active «Sueldo <nombre>» subcategories of Mano de obra (not «Sueldos empleados», not other groups)', () => {
    const e = empleadosDe([C('a', 'Sueldo Andrés', 'm'), C('j', 'Sueldo Jose Luis', 'm'), C('s', 'Sueldos empleados', 'm'), C('h', 'Horas extra', 'm'),
      C('x', 'Sueldo Viejo', 'm', false), C('o', 'Sueldo Otro', 'z')], [G('m', 'Mano de obra'), G('z', 'Combustible')]);
    expect(e).toEqual([{ categoryId: 'a', nombre: 'Andrés' }, { categoryId: 'j', nombre: 'Jose Luis' }]);
  });

  it('periods: Monday–Sunday week and calendar month; moving back and forth', () => {
    expect(periodoDe('SEMANA', '2026-12-03')).toMatchObject({ desde: '2026-11-30', hasta: '2026-12-06' });
    expect(periodoDe('SEMANA', '2026-11-30')).toMatchObject({ desde: '2026-11-30', hasta: '2026-12-06' });
    expect(periodoDe('SEMANA', '2026-12-06')).toMatchObject({ desde: '2026-11-30', hasta: '2026-12-06' });
    expect(periodoDe('MES', '2026-12-15')).toEqual({ desde: '2026-12-01', hasta: '2026-12-31', titulo: 'diciembre 2026' });
    expect(periodoDe('MES', '2027-02-10').hasta).toBe('2027-02-28');
    expect(moverPeriodo('MES', '2026-12-31', -1)).toBe('2026-11-01');
    expect(moverPeriodo('SEMANA', '2026-12-03', 1)).toBe('2026-12-10');
  });

  it('concepts: sueldo / horas extra / adelanto / aguinaldo by their words; anything else → null', () => {
    expect(conceptoDe('Sueldo semana 1/12')).toBe('Sueldo');
    expect(conceptoDe('horas extras domingo')).toBe('Horas extra');
    expect(conceptoDe('Adelanto Andrés')).toBe('Adelanto');
    expect(conceptoDe('Anticipo')).toBe('Adelanto');
    expect(conceptoDe('Aguinaldo 2º semestre')).toBe('Aguinaldo');
    expect(conceptoDe('Bono fin de año')).toBeNull();
  });

  it('paid rows count what left (a reversal gives it back), a pending expense what is still owed: total = pagado + pendiente', () => {
    const r = resumir([
      row({ concepto: 'Sueldo semana', amount: -150000, expense_date: '2026-12-05' }),
      row({ concepto: 'Horas extra', amount: -20000, expense_date: '2026-12-04' }),
      row({ concepto: 'Adelanto', amount: -30000, expense_date: '2026-12-02' }),
      row({ concepto: 'Reversión de pago', amount: 5000 }),
      row({ concepto: 'Aguinaldo', amount: -40000, estado: 'PENDIENTE', pendiente: { total: 50000, pagado: 10000, pendiente: 40000, vence: null, estimada: null } }),
    ]);
    expect(r.pagado).toBe(195000);
    expect(r.pendiente).toBe(40000);
    expect(r.total).toBe(235000);
    expect(r.lineas.map((l) => l.fecha)).toEqual(['2026-12-02', '2026-12-02', '2026-12-02', '2026-12-04', '2026-12-05']);
    expect(r.porConcepto.map((c) => c.concepto)).toEqual(['Sueldo', 'Horas extra', 'Aguinaldo', 'Adelanto', 'Reversión de pago']);
  });

  it('the text for the employee: name, period, each line, total / pagado / pendiente', () => {
    const r = resumir([row({ concepto: 'Sueldo', amount: -100000 }), row({ concepto: 'Horas extra', amount: -10000, estado: 'PENDIENTE', pendiente: { total: 10000, pagado: 0, pendiente: 10000, vence: null, estimada: null } })]);
    const t = textoResumen('Andrés', periodoDe('SEMANA', '2026-12-02'), r);
    expect(t.split('\n')[0]).toBe('Andrés — semana del 30/11 al 06/12/2026');
    expect(t).toContain('Total: ');
    expect(t).toContain('(pendiente)');
    expect(t).toContain('Pendiente: ');
    expect(textoResumen('Jose Luis', periodoDe('MES', '2026-12-02'), resumir([]))).toContain('Sin pagos registrados en el período.');
  });
});
