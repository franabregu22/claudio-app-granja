import { describe, expect, it } from 'vitest';
import type { SalesLineRow } from '../../src/target/commercial';
import { porCliente, porPresentacion, resumenVentas, serieSemanal, variacionPct } from '../../src/features/pedidos/ventas';

let seq = 0;
const linea = (over: Partial<SalesLineRow>): SalesLineRow => {
  seq += 1;
  const cantidad = over.cantidad ?? 1;
  const precio = over.precio_final ?? over.precio_unitario ?? 1000;
  return {
    business_date: '2026-12-01', period: '2026-12-01', pedido_id: 'A', numero_pedido: 1, cliente_id: 'c1', cliente_nombre: 'Cliente 1',
    pedido_linea_id: `l${seq}`, producto_id: 'n1', producto_nombre: 'N1 - Grande', cantidad, precio_unitario: precio, subtotal: cantidad * precio,
    sales_session_id: null, is_aggregated_retail: false, factura_a: false, canal: 'PEDIDO', precio_final: precio, subtotal_final: cantidad * precio,
    ...over,
  };
};

describe('Ventas — resumen', () => {
  it('facturación con subtotal_final, pedidos distintos y ticket', () => {
    const r = resumenVentas([
      linea({ pedido_id: 'A', cantidad: 3, precio_unitario: 1000, precio_final: 1210, subtotal_final: 3630, factura_a: true }),
      linea({ pedido_id: 'A', cantidad: 1, subtotal_final: 1000 }),
      linea({ pedido_id: 'B', cantidad: 2, subtotal_final: 2000 }),
    ]);
    expect(r).toEqual({ facturacion: 6630, unidades: 6, pedidos: 2, ticket: 3315 });
  });
  it('sin ventas todo en 0 (nunca NaN)', () => {
    expect(resumenVentas([])).toEqual({ facturacion: 0, unidades: 0, pedidos: 0, ticket: 0 });
  });
});

describe('Ventas — por presentación', () => {
  const actual = [linea({ cantidad: 10, precio_final: 1000 }), linea({ cantidad: 30, precio_final: 1200 })];
  it('precio promedio ponderado, mínimo y máximo', () => {
    const [f] = porPresentacion(actual, null);
    expect(f).toMatchObject({ producto: 'N1 - Grande', unidades: 40, facturacion: 46000, precioProm: 1150, precioMin: 1000, precioMax: 1200, variacionPrecio: null });
  });
  it('variación contra el período anterior; presentación nueva sin variación', () => {
    const filas = porPresentacion([...actual, linea({ producto_nombre: 'N2 - Mediano', cantidad: 1, precio_final: 900 })],
      [linea({ cantidad: 10, precio_final: 1000 })]);
    expect(filas.find((f) => f.producto === 'N1 - Grande')?.variacionPrecio).toBe(15);
    expect(filas.find((f) => f.producto === 'N2 - Mediano')?.variacionPrecio).toBeNull();
    expect(filas.map((f) => f.producto)).toEqual(['N1 - Grande', 'N2 - Mediano']);   // facturación desc
  });
});

describe('Ventas — por cliente', () => {
  it('agrupa por cliente con su canal y precio promedio por presentación', () => {
    const filas = porCliente([
      linea({ cliente_nombre: 'Ana', pedido_id: 'A', cantidad: 2, precio_final: 1000 }),
      linea({ cliente_nombre: 'Ana', pedido_id: 'B', cantidad: 2, precio_final: 1200 }),
      linea({ cliente_nombre: 'Feria', cliente_id: 'c2', pedido_id: 'C', cantidad: 1, precio_final: 500, canal: 'FERIA' }),
    ]);
    expect(filas[0]).toMatchObject({ cliente: 'Ana', canal: 'PEDIDO', pedidos: 2, unidades: 4, facturacion: 4400, precioPromPorPresentacion: { 'N1 - Grande': 1100 } });
    expect(filas[1]).toMatchObject({ cliente: 'Feria', canal: 'FERIA', pedidos: 1 });
  });
});

describe('Ventas — series semanales', () => {
  const ls = [linea({ business_date: '2026-11-24', cantidad: 2, precio_final: 1000 }), linea({ business_date: '2026-12-01', producto_nombre: 'N2 - Mediano', cantidad: 3, precio_final: 800 })];
  it('precio: semana sin ventas de un producto → null', () => {
    const s = serieSemanal(ls, '2026-11-23', 2, 'precio');
    expect(s).toEqual([{ semana: '23/11', 'N1 - Grande': 1000, 'N2 - Mediano': null }, { semana: '30/11', 'N1 - Grande': null, 'N2 - Mediano': 800 }]);
  });
  it('unidades: semana sin ventas → 0', () => {
    const s = serieSemanal(ls, '2026-11-23', 2, 'unidades');
    expect(s[1]).toEqual({ semana: '30/11', 'N1 - Grande': 0, 'N2 - Mediano': 3 });
  });
});

describe('Ventas — variación', () => {
  it('null sin base; porcentaje si hay', () => {
    expect(variacionPct(5, 0)).toBeNull();
    expect(variacionPct(8, 2)).toBe(300);
  });
});
