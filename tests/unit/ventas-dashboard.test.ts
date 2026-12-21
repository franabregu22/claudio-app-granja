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

describe('Ventas v2 — huevos, mayorista / minorista, maple y caja (owner 2026-12-21)', () => {
  const huevos = new Map([['n1', 30], ['doc', 12], ['guano', 0]]);
  it('huevos por unidad: maple 30, docena 12, otros 0', async () => {
    const { huevosPorUnidad } = await import('../../src/features/pedidos/ventas');
    expect(huevosPorUnidad({ nombre: 'N1 - Grande', unit_type: 'CARTON', maples_por_unidad: 1 })).toBe(30);
    expect(huevosPorUnidad({ nombre: 'Docena', unit_type: 'UNIT', maples_por_unidad: 1 })).toBe(12);
    expect(huevosPorUnidad({ nombre: 'Guano', unit_type: 'KG' })).toBe(0);
  });
  it('público de feria minorista; feria a cliente mayorista; pedidos y feria sin cliente: mayorista desde 180 huevos', async () => {
    const { tiposPorPedido } = await import('../../src/features/pedidos/ventas');
    const t = tiposPorPedido([
      linea({ pedido_id: 'PUB', canal: 'FERIA', is_aggregated_retail: true, cliente_nombre: 'CONSUMIDOR FINAL', cantidad: 50 }),
      linea({ pedido_id: 'FC', canal: 'FERIA', cliente_nombre: 'Fredy', cantidad: 1 }),
      linea({ pedido_id: 'FSC', canal: 'FERIA', cliente_nombre: 'CONSUMIDOR FINAL', cantidad: 6 }),
      linea({ pedido_id: 'FSC2', canal: 'FERIA', cliente_nombre: 'CONSUMIDOR FINAL', cantidad: 5 }),
      linea({ pedido_id: 'P6', cantidad: 5 }), linea({ pedido_id: 'P6', producto_id: 'doc', cantidad: 3 }),
      linea({ pedido_id: 'P5', cantidad: 5 }),
    ], huevos);
    expect(Object.fromEntries(t)).toEqual({ PUB: 'MINORISTA', FC: 'MAYORISTA', FSC: 'MAYORISTA', FSC2: 'MINORISTA', P6: 'MAYORISTA', P5: 'MINORISTA' });
  });
  it('precio por maple (solo maples), por huevo (todo huevo) y caja de 180', async () => {
    const { preciosHuevo } = await import('../../src/features/pedidos/ventas');
    const p = preciosHuevo([
      linea({ cantidad: 10, subtotal_final: 70000 }),
      linea({ producto_id: 'doc', cantidad: 5, subtotal_final: 15000 }),
      linea({ producto_id: 'guano', cantidad: 3, subtotal_final: 9000 }),
    ], huevos);
    expect(p).toEqual({ huevos: 360, maples: 12, precioMaple: 7000, precioHuevo: 236.11, precioCaja: 42500 });
  });
  it('ventas por semana por canal', async () => {
    const { ventasSemanales } = await import('../../src/features/pedidos/ventas');
    const s = ventasSemanales([linea({ business_date: '2026-12-01', subtotal_final: 100 }), linea({ business_date: '2026-12-02', canal: 'FERIA', subtotal_final: 50 }),
      linea({ business_date: '2026-12-08', subtotal_final: 10 })], '2026-11-30', 2);
    expect(s).toEqual([{ semana: '30/11', Pedidos: 100, Feria: 50 }, { semana: '07/12', Pedidos: 10, Feria: 0 }]);
  });
});

describe('Dashboard con solapas (owner 2026-12-21)', () => {
  it('Producción y Ventas en solapas; App muestra DashboardApp', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const app = readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8');
    expect(app).toContain("{currentTab === 'dashboard_produccion' && <DashboardApp />}");
    const d = readFileSync(resolve(__dirname, '../../src/features/dashboard/DashboardApp.tsx'), 'utf8');
    expect(d).toContain("{ id: 'produccion', label: 'Producción' }, { id: 'ventas', label: 'Ventas' }");
  });
});

describe('Ventas — mix por presentación (owner 2026-12-21)', () => {
  it('cada presentación con su parte de los huevos vendidos; lo que no es huevo sin mix', async () => {
    const { mixPresentacion } = await import('../../src/features/pedidos/ventas');
    const huevos = new Map([['n1', 30], ['doc', 12], ['guano', 0]]);
    const m = mixPresentacion([
      linea({ producto_nombre: 'N1', cantidad: 10, subtotal_final: 70000 }),
      linea({ producto_id: 'doc', producto_nombre: 'Docena', cantidad: 5, subtotal_final: 15000 }),
      linea({ producto_id: 'guano', producto_nombre: 'Guano', cantidad: 3, subtotal_final: 9000 }),
    ], null, huevos);
    expect(m.map((f) => [f.producto, f.mix])).toEqual([['N1', 83.3], ['Docena', 16.7], ['Guano', null]]);
  });
  it('la pantalla: Total / Pedidos / Feria y secciones Total, Mayorista, Minorista; sin filtros por tipo ni presentación', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const d = readFileSync(resolve(__dirname, '../../src/features/pedidos/DashboardVentas.tsx'), 'utf8');
    expect(d).toContain("[['TODO', 'Total'], ['PEDIDOS', 'Pedidos'], ['FERIA', 'Feria']]");
    expect(d).toContain("[['TOTAL', 'Total'], ['MAYORISTA', 'Mayorista'], ['MINORISTA', 'Minorista']]");
    expect(d).not.toContain('setProducto');
    expect(d).not.toContain('setTipo');
  });
});

describe('Ventas — la venta al público de la feria abierta por presentación (owner 2026-12-21)', () => {
  it('reparte la plata real según el valor de lista de cada presentación; promos suman a su presentación; sin detalle queda igual', async () => {
    const { abrirFeriaPublico } = await import('../../src/features/pedidos/ventas');
    const pub = linea({ pedido_id: 'PUB', canal: 'FERIA', is_aggregated_retail: true, sales_session_id: 'S1', producto_id: 'resumen', producto_nombre: 'Venta feria 19/12', cantidad: 1, subtotal_final: 90000 });
    const otra = linea({ pedido_id: 'PUB2', canal: 'FERIA', is_aggregated_retail: true, sales_session_id: 'S2', producto_id: 'resumen', cantidad: 1, subtotal_final: 500 });
    const det = new Map([['S1', [
      { producto_id: 'n1', nombre: 'N1 - Grande', cantidad: 10, subtotal: 70000 },
      { producto_id: 'n1', nombre: 'N1 - Grande (promo 2x)', cantidad: 2, subtotal: 10000 },
      { producto_id: 'doc', nombre: 'Docena', cantidad: 5, subtotal: 20000 },
    ]]]);
    const r = abrirFeriaPublico([pub, otra], det);
    expect(r.map((l) => [l.producto_nombre, l.cantidad, l.subtotal_final])).toEqual([['N1 - Grande', 12, 72000], ['Docena', 5, 18000], ['Venta feria', 1, 500]].map((x, i) => i === 2 ? [otra.producto_nombre, 1, 500] : x));
    expect(r.slice(0, 2).every((l) => l.is_aggregated_retail && l.pedido_id === 'PUB')).toBe(true);
  });
});

describe('Ventas — exacto y estimado (owner 2026-12-21)', () => {
  const huevos = new Map([['n1', 30], ['doc', 12]]);
  const pub = (over: Partial<SalesLineRow>) => linea({ canal: 'FERIA', is_aggregated_retail: true, sales_session_id: 'S1', pedido_id: 'PUB', ...over });
  it('precio del maple estimado solo si el público de la feria mezcla maples y docenas; el mix marca lo que incluye al público', async () => {
    const { mapleEstimado, mixPresentacion } = await import('../../src/features/pedidos/ventas');
    expect(mapleEstimado([pub({ cantidad: 10 }), linea({ producto_id: 'doc', cantidad: 2 })], huevos)).toBe(false);
    expect(mapleEstimado([pub({ cantidad: 10 }), pub({ producto_id: 'doc', producto_nombre: 'Docena', cantidad: 2 })], huevos)).toBe(true);
    const m = mixPresentacion([pub({ producto_nombre: 'N1', cantidad: 10, subtotal_final: 70000 }), linea({ producto_id: 'doc', producto_nombre: 'Docena', cantidad: 5, subtotal_final: 15000 })], null, huevos);
    expect(m.map((f) => [f.producto, f.estimado])).toEqual([['N1', true], ['Docena', false]]);
  });
  it('precio promedio de la feria: lo facturado en huevos ÷ lo vendido en maples', async () => {
    const { porFeria } = await import('../../src/features/pedidos/ventas');
    const [f] = porFeria([pub({ cantidad: 10, subtotal_final: 60000 }), pub({ producto_id: 'doc', cantidad: 5, subtotal_final: 12000 }),
      linea({ canal: 'FERIA', sales_session_id: 'S1', pedido_id: 'C1', cantidad: 2, subtotal_final: 12000 })], huevos);
    expect(f.maples).toBe(14);
    expect(f.precioPromedio).toBe(6000);
  });
});

describe('Ventas — ferias sin detalle fuera de las presentaciones (owner 2026-12-21)', () => {
  it('la venta al público sin detalle va a un solo renglón «Ferias sin detalle», último y sin mix', async () => {
    const { marcarSinDetalle, mixPresentacion, SIN_DETALLE } = await import('../../src/features/pedidos/ventas');
    const huevos = new Map([['n1', 30], ['resumen', 0]]);
    const ls = marcarSinDetalle([
      linea({ canal: 'FERIA', is_aggregated_retail: true, producto_id: 'resumen', producto_nombre: 'Venta Feria (resumen)', cantidad: 1, subtotal_final: 900000 }),
      linea({ canal: 'FERIA', is_aggregated_retail: true, producto_id: 'resumen', producto_nombre: 'Venta feria 5/12', cantidad: 1, subtotal_final: 700000 }),
      linea({ producto_nombre: 'N1', cantidad: 10, subtotal_final: 70000 }),
    ], huevos);
    expect(mixPresentacion(ls, null, huevos).map((f) => [f.producto, f.facturacion, f.mix])).toEqual([['N1', 70000, 100], [SIN_DETALLE, 1600000, null]]);
  });
});
