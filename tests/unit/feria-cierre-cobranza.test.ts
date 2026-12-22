import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tipoPedidoFeria, type ClientBalance, type OrderRow } from '../../src/target/commercial';
import type { CustomerCollectionRow } from '../../src/target/customerCollections';
import { unidadesTexto } from '../../src/target/feriaV2';
import { cobranzaPorCliente, diasPromedioTotal, fifoCliente } from '../../src/features/pedidos/cobranza';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// owner 2026-12-22: the feria closing explained line by line, the feria orders told apart, and Cobranza in the sales dashboard
describe('Cierre de feria — textos claros', () => {
  it('unidades en palabras: maples y docenas', () => {
    expect(unidadesTexto([{ nombre: 'N1 - Grande', n: 76 }, { nombre: 'XL', n: 100 }, { nombre: 'Docena', n: 4 }])).toBe('176 maples + 4 docenas');
    expect(unidadesTexto([{ nombre: 'N3', n: 1 }])).toBe('1 maple');
    expect(unidadesTexto([])).toBe('0 maples');
  });
  it('columna Mayorista, Tengo separado y el resumen en lugar de «Lo que se registra al cerrar»', () => {
    const s = src('src/features/feria/FeriaAdminV2.tsx');
    expect(s).toContain('<th className="pr-2">Mayorista</th>');
    expect(s).not.toContain('<th className="pr-2">Clientes</th>');
    expect(s).toContain('− Ventas mayoristas pagadas en efectivo');
    expect(s).toContain('− Cobros de cuenta corriente por Mercado Pago');
    expect(s).toContain('− Otros cobros de ese día por Mercado Pago (fuera de la feria)');
    expect(s).toContain('= Efectivo de la venta al público');
    expect(s).toContain('Resumen de la feria');
    expect(s).not.toContain('Lo que se registra al cerrar');
    expect(s).not.toContain('Maples vendidos al público a precio minorista');
  });
});

const pedido = (over: Partial<OrderRow>): OrderRow => ({
  id: 'p', numero_pedido: 1, cliente_id: 'c1', estado: 'DELIVERED', delivered_at: null, delivered_date: '2026-12-01', cancelled_date: null,
  rectification_seq: 0, created_at: '2026-12-01', delivered_by: null, entregado_por_nombre: null, voided_by: null, void_reason: null,
  anulado_por_nombre: null, cancelled_at: null, cliente_nombre: 'Cliente 1', sales_session_id: null, factura_a: false,
  lineas: [{ id: 'l', pedido_id: 'p', producto_id: 'n1', producto_nombre: 'N1 - Grande', cantidad: 10, precio_unitario: 1000, subtotal: 10000, version_seq: 1, is_current: true }],
  ...over,
} as OrderRow);

describe('Historial — tipo de pedido de feria', () => {
  it('venta al público, mayorista sin cliente, cliente registrado, pedido normal', () => {
    const publico = pedido({ sales_session_id: 's', cliente_nombre: 'CONSUMIDOR FINAL',
      lineas: [{ ...pedido({}).lineas[0], producto_nombre: 'Venta feria 21/12' }] });
    expect(tipoPedidoFeria(publico)).toBe('venta al público');
    expect(tipoPedidoFeria(pedido({ sales_session_id: 's', cliente_nombre: 'CONSUMIDOR FINAL' }))).toBe('mayorista sin cliente');
    expect(tipoPedidoFeria(pedido({ sales_session_id: 's' }))).toBe('');
    expect(tipoPedidoFeria(pedido({}))).toBeNull();
    expect(src('src/features/cobros/ListaSaldosClientes.tsx')).toContain('tipoPedidoFeria(p)');
    expect(src('src/features/pedidos/PedidosApp.tsx')).toContain('tipoPedidoFeria(p)');
  });
});

describe('Cobranza — FIFO ponderado por importe', () => {
  it('cada pago cancela primero lo más viejo; días desde la entrega', () => {
    const { partes, pendientes } = fifoCliente(
      [{ fecha: '2026-12-01', monto: 100 }, { fecha: '2026-12-05', monto: 200 }],
      [{ fecha: '2026-12-11', monto: 150 }],
    );
    expect(partes).toEqual([{ entrega: '2026-12-01', monto: 100, dias: 10 }, { entrega: '2026-12-05', monto: 50, dias: 6 }]);
    expect(pendientes).toEqual([{ fecha: '2026-12-05', monto: 200, resta: 150 }]);
  });
  it('un pago antes de la entrega (crédito) cuenta 0 días', () => {
    const { partes } = fifoCliente([{ fecha: '2026-12-10', monto: 100 }], [{ fecha: '2026-12-01', monto: 100 }]);
    expect(partes).toEqual([{ entrega: '2026-12-10', monto: 100, dias: 0 }]);
  });
  it('por cliente: promedio del período, debe hoy, deuda más vieja; sin Consumidor Final', () => {
    const saldos: ClientBalance[] = [
      { cliente_id: 'c1', cliente_nombre: 'Cliente 1', balance: 5000, period: '' },
      { cliente_id: 'cf', cliente_nombre: 'CONSUMIDOR FINAL', balance: 0, period: '' },
    ];
    const entregas = [
      pedido({ id: 'a', delivered_date: '2026-12-01' }), // 10.000
      pedido({ id: 'b', delivered_date: '2026-12-10', lineas: [{ ...pedido({}).lineas[0], cantidad: 5, subtotal: 5000 }] }), // 5.000
      pedido({ id: 'x', cliente_id: 'cf', cliente_nombre: 'CONSUMIDOR FINAL' }),
    ];
    const cobro = { cliente_id: 'c1', amount: 10000, business_date: '2026-12-21', counts_for_customer: true, reversal_kind: null } as CustomerCollectionRow;
    const anulado = { ...cobro, amount: 999, reversal_kind: 'ANNUL' } as CustomerCollectionRow;
    const filas = cobranzaPorCliente({ saldos, entregas, cobros: [cobro, anulado], redondeos: [], desde: '2026-12-01', hasta: '2026-12-31', hoy: '2026-12-22' });
    expect(filas).toEqual([{ cliente_id: 'c1', cliente: 'Cliente 1', diasPromedio: 20, cobrado: 10000, debeHoy: 5000, deudaMasVieja: 12 }]);
    expect(diasPromedioTotal(filas)).toBe(20);
  });
  it('la deuda de antes del ERP se toma en el primer movimiento; el redondeo cuenta como pago', () => {
    const saldos: ClientBalance[] = [{ cliente_id: 'c1', cliente_nombre: 'Cliente 1', balance: 0, period: '' }];
    const entregas = [pedido({ delivered_date: '2026-12-05' })]; // 10.000
    const cobro = { cliente_id: 'c1', amount: 12000, business_date: '2026-12-15', counts_for_customer: true, reversal_kind: null } as CustomerCollectionRow;
    const redondeo = { id: 'r', cliente_id: 'c1', amount: -500, effective_date: '2026-12-15', note: null, created_by: null, created_at: '', reversed_at: null, reversed_by: null, reversal_reason: null };
    // previa = 0 − (10.000 − 12.500) = 2.500, dated 05/12 → both paid on 15/12: 10 days
    const filas = cobranzaPorCliente({ saldos, entregas, cobros: [cobro], redondeos: [redondeo], desde: '2026-12-01', hasta: '2026-12-31', hoy: '2026-12-22' });
    expect(filas).toEqual([{ cliente_id: 'c1', cliente: 'Cliente 1', diasPromedio: 10, cobrado: 12500, debeHoy: 0, deudaMasVieja: null }]);
  });
  it('el dashboard muestra Por canal (feria público / mayorista), Mayorista en Ferias y la Cobranza', () => {
    const s = src('src/features/pedidos/DashboardVentas.tsx');
    expect(s).toContain("'Feria · venta al público'");
    expect(s).toContain("'Feria · mayorista'");
    expect(s).toContain('<th className={thNum}>Público</th><th className={thNum}>Mayorista</th>');
    expect(s).toContain('<CobranzaClientes ');
  });
});
