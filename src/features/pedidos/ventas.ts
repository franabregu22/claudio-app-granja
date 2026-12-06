import type { SalesLineRow } from '../../target/commercial';
import { agregarDiasAFecha } from '../../utils/dateUtils';

/**
 * Ventas (owner 2026-12-06): presentation-only sums over report_sales_line rows (delivered orders, business date = delivery date).
 * Every amount is the price the client pays — precio_final / subtotal_final from the view (IVA included on Factura A, 0151).
 * Average price = facturación ÷ unidades (weighted), never a plain average of prices.
 */

const round2 = (x: number) => Math.round(x * 100) / 100;

export interface ResumenVentas { facturacion: number; unidades: number; pedidos: number; ticket: number }
export interface FilaPresentacion {
  producto: string; unidades: number; facturacion: number; precioProm: number; precioMin: number; precioMax: number; variacionPrecio: number | null;
}
export interface FilaCliente {
  cliente: string; canal: 'PEDIDO' | 'FERIA'; pedidos: number; unidades: number; facturacion: number; precioPromPorPresentacion: Record<string, number>;
}

/** Percentage change of x against y; null when there is no base (y = 0). */
export function variacionPct(x: number, y: number): number | null {
  return y === 0 ? null : ((x - y) / y) * 100;
}

const promedio = (facturacion: number, unidades: number) => (unidades === 0 ? 0 : round2(facturacion / unidades));

export function resumenVentas(ls: SalesLineRow[]): ResumenVentas {
  const facturacion = round2(ls.reduce((s, l) => s + l.subtotal_final, 0));
  const unidades = ls.reduce((s, l) => s + l.cantidad, 0);
  const pedidos = new Set(ls.map((l) => l.pedido_id)).size;
  return { facturacion, unidades, pedidos, ticket: pedidos === 0 ? 0 : round2(facturacion / pedidos) };
}

function porProducto(ls: SalesLineRow[]) {
  const m = new Map<string, { unidades: number; facturacion: number; min: number; max: number }>();
  for (const l of ls) {
    const a = m.get(l.producto_nombre) ?? { unidades: 0, facturacion: 0, min: Infinity, max: -Infinity };
    a.unidades += l.cantidad;
    a.facturacion += l.subtotal_final;
    a.min = Math.min(a.min, l.precio_final);
    a.max = Math.max(a.max, l.precio_final);
    m.set(l.producto_nombre, a);
  }
  return m;
}

/** One row per presentation, highest facturación first; the price change against the previous period when it sold there too. */
export function porPresentacion(actual: SalesLineRow[], anterior: SalesLineRow[] | null): FilaPresentacion[] {
  const prev = anterior ? porProducto(anterior) : null;
  return [...porProducto(actual)].map(([producto, a]) => {
    const precioProm = promedio(a.facturacion, a.unidades);
    const p = prev?.get(producto);
    return {
      producto, unidades: a.unidades, facturacion: round2(a.facturacion), precioProm, precioMin: a.min, precioMax: a.max,
      variacionPrecio: p ? variacionPct(precioProm, promedio(p.facturacion, p.unidades)) : null,
    };
  }).sort((x, y) => y.facturacion - x.facturacion);
}

/** One row per client, highest facturación first. */
export function porCliente(ls: SalesLineRow[]): FilaCliente[] {
  const m = new Map<string, { fila: FilaCliente; pedidos: Set<string>; prod: Map<string, { u: number; f: number }> }>();
  for (const l of ls) {
    const e = m.get(l.cliente_id) ?? {
      fila: { cliente: l.cliente_nombre, canal: l.canal, pedidos: 0, unidades: 0, facturacion: 0, precioPromPorPresentacion: {} },
      pedidos: new Set<string>(), prod: new Map(),
    };
    e.pedidos.add(l.pedido_id);
    e.fila.unidades += l.cantidad;
    e.fila.facturacion += l.subtotal_final;
    if (l.canal === 'FERIA') e.fila.canal = 'FERIA';
    const p = e.prod.get(l.producto_nombre) ?? { u: 0, f: 0 };
    p.u += l.cantidad;
    p.f += l.subtotal_final;
    e.prod.set(l.producto_nombre, p);
    m.set(l.cliente_id, e);
  }
  return [...m.values()].map(({ fila, pedidos, prod }) => ({
    ...fila, pedidos: pedidos.size, facturacion: round2(fila.facturacion),
    precioPromPorPresentacion: Object.fromEntries([...prod].map(([k, v]) => [k, promedio(v.f, v.u)])),
  })).sort((x, y) => y.facturacion - x.facturacion);
}

/**
 * Weekly series from a Monday: `semanas` rows { semana: 'dd/mm', [presentación]: value }. 'precio' = weighted average price
 * (null in a week without sales of that presentation, so the line breaks); 'unidades' = units (0 without sales).
 */
export function serieSemanal(ls: SalesLineRow[], desdeLunes: string, semanas: number, valor: 'precio' | 'unidades'): Array<Record<string, string | number | null>> {
  const productos = [...new Set(ls.map((l) => l.producto_nombre))];
  return Array.from({ length: semanas }, (_, i) => {
    const ini = agregarDiasAFecha(desdeLunes, i * 7);
    const fin = agregarDiasAFecha(ini, 6);
    const enSemana = ls.filter((l) => l.business_date >= ini && l.business_date <= fin);
    const fila: Record<string, string | number | null> = { semana: `${ini.slice(8, 10)}/${ini.slice(5, 7)}` };
    for (const p of productos) {
      const del = enSemana.filter((l) => l.producto_nombre === p);
      const unidades = del.reduce((s, l) => s + l.cantidad, 0);
      fila[p] = valor === 'unidades' ? unidades : unidades === 0 ? null : promedio(del.reduce((s, l) => s + l.subtotal_final, 0), unidades);
    }
    return fila;
  });
}
