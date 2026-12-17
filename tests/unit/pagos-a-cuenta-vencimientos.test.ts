import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { aCuentaDe, descuentoACuenta, pagosACuenta, totales, type PayableDueRow } from '../../src/target/paymentPlan';

const fila = (k: string, sup: string | null, amount: number, due: string | null, kind: PayableDueRow['row_kind'] = 'PAGO'): PayableDueRow => ({
  row_key: k, row_kind: kind, supplier_id: sup, supplier_name: sup, amount, due_date: due, planned_date: null,
} as unknown as PayableDueRow);
const HOY = '2026-12-14';

describe('owner 2026-12-14 — payments on account: invoices keep their amount, the cards show debt minus payments', () => {
  it('on account = open items above the debt in force (a balance in favour covers them all)', () => {
    expect(aCuentaDe(400000, 1000)).toBe(399000);
    expect(aCuentaDe(1961859.19, 858515.09)).toBe(1103344.1);
    expect(aCuentaDe(5000, 5000)).toBe(0);
    expect(aCuentaDe(5000, 9000)).toBe(0);
    expect(aCuentaDe(5000, -200)).toBe(5000);
  });
  it('per supplier with a known balance only; cheques do not count as debt', () => {
    const rows = [fila('a', 'S', 400000, '2026-12-20'), fila('c', 'S', 50000, '2026-12-30', 'CHEQUE'), fila('b', 'T', 100, '2026-12-20'), fila('x', 'U', 10, null)];
    const m = pagosACuenta(rows, new Map([['S', 1000], ['T', 100]]));
    expect([...m.entries()]).toEqual([['S', 399000]]);
  });
  it('taken overdue first, then by date, without date last; the cards add up to the real debt', () => {
    const rows = [fila('late', 'S', 300, '2027-03-01'), fila('old', 'S', 500, '2026-12-01'), fila('soon', 'S', 400, '2026-12-20'), fila('nd', 'S', 100, null),
      fila('ch', 'S', 70, '2026-12-25', 'CHEQUE'), fila('o', 'T', 50, '2026-12-10')];
    const aCuenta = pagosACuenta(rows, new Map([['S', 600], ['T', 50]]));   // S: 1300 open, debt 600 → 700 on account
    expect(aCuenta.get('S')).toBe(700);
    const d = descuentoACuenta(rows, aCuenta, HOY);
    expect(Object.fromEntries(d)).toEqual({ old: 500, soon: 200 });
    const t = totales(rows, HOY, d);
    expect(t.VENCIDO).toBe(50);              // S's overdue 500 covered; T's 50 remains
    expect(t.PROX30).toBe(270);              // soon 400 − 200 + cheque 70
    expect(t.MAS60).toBe(300);
    expect(t.SIN_FECHA).toBe(100);
    expect(t.TOTAL).toBe(600 + 70 + 50);    // S's debt + its cheque + T
    expect(totales(rows, HOY).TOTAL).toBe(1420);   // without on account: the full items
  });
  it('Vencimientos: each row what is still to pay (its payments on account inside the row)', () => {
    const src = readFileSync('src/features/caja/PendientesPagar.tsx', 'utf8');
    expect(src).toMatch(/pagosACuenta\(todas, new Map\(saldos\.data\.map/);
    expect(src).toMatch(/totales\(filtradas, hoy, resta\)/);
    // owner 2026-12-14 (2nd): each row shows what is still to pay, a covered row is not listed, no separate «pagos a cuenta» line
    expect(src).not.toMatch(/pagos a cuenta \(sin factura\): se descuentan de su deuda|cuentaGrupo/);
    expect(src).toMatch(/if \(falta\(r\) <= 0 && mp\(r\) <= 0\) return false;/);   // 0167: a row paid with MP stays (falta vincular)
    expect(src).toMatch(/whitespace-nowrap">\{formatoPesos\(falta\(r\)\)\}<\/span>/);
    expect(src).toMatch(/pagado a cuenta \$\{formatoPesos\(descuento\.get\(r\.row_key\)!\)\}/);
    expect(src).toMatch(/aPagar=\{falta\(pagando\)\}/);
  });
  it('Calendario shows the same totals: debt minus payments on account', () => {
    const cal = readFileSync('src/features/caja/CalendarioPagos.tsx', 'utf8');
    expect(cal).toMatch(/descuentoACuenta\(planes\.data \?\? \[\], aCuenta, hoy\)/);
    expect(cal).toMatch(/formatoPesos\(m\.totalSinFecha - menos\.sinFecha\)/);
    expect(cal).toMatch(/formatoPesos\(suma\(m\.enMes\) - menos\.mes\)/);
  });
});
