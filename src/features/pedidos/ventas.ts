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

// ── Dashboard → Ventas v2 (owner 2026-12-21): eggs, wholesale / retail, price per maple and per box of 180, weekly sales by channel ──

/** Eggs in one unit of a product: a maple (unit CARTON) = 30 × its maples, a docena = 12; anything else (guano, feed…) = 0. */
export function huevosPorUnidad(p: { nombre: string; unit_type: string; maples_por_unidad?: number }): number {
  if (p.unit_type === 'CARTON') return 30 * (p.maples_por_unidad ?? 1);
  return /docena/i.test(p.nombre) ? 12 : 0;
}
export type Huevos = Map<string, number>;   // producto_id → eggs per unit
export type TipoVenta = 'MAYORISTA' | 'MINORISTA';
export const CAJA_HUEVOS = 180;

/**
 * Wholesale or retail, per order (owner 2026-12-21): the feria's public sale is retail; a feria sale to a registered client is wholesale;
 * any other order (pedidos, a feria sale without client) is wholesale from one box (180 eggs = 6 maples) up, retail below.
 */
export function tiposPorPedido(ls: SalesLineRow[], huevos: Huevos): Map<string, TipoVenta> {
  const h = new Map<string, number>();
  for (const l of ls) h.set(l.pedido_id, (h.get(l.pedido_id) ?? 0) + l.cantidad * (huevos.get(l.producto_id) ?? 0));
  const out = new Map<string, TipoVenta>();
  for (const l of ls) {
    if (out.has(l.pedido_id)) continue;
    const tipo: TipoVenta = l.is_aggregated_retail ? 'MINORISTA'
      : l.canal === 'FERIA' && l.cliente_nombre.trim().toUpperCase() !== 'CONSUMIDOR FINAL' ? 'MAYORISTA'
      : (h.get(l.pedido_id) ?? 0) >= CAJA_HUEVOS ? 'MAYORISTA' : 'MINORISTA';
    out.set(l.pedido_id, tipo);
  }
  return out;
}

export interface PreciosHuevo { huevos: number; maples: number; precioMaple: number; precioHuevo: number; precioCaja: number }
/**
 * Prices of the eggs sold (the price the client pays): per maple = facturación of the maples ÷ maples (only maple presentations); per egg =
 * facturación of every egg presentation ÷ eggs; per box of 180 = per egg × 180. Maples = eggs ÷ 30 (a docena counts 12 eggs).
 */
export function preciosHuevo(ls: SalesLineRow[], huevos: Huevos): PreciosHuevo {
  let hv = 0; let fh = 0; let mp = 0; let fm = 0;
  for (const l of ls) {
    const e = huevos.get(l.producto_id) ?? 0;
    if (e === 0) continue;
    hv += l.cantidad * e; fh += l.subtotal_final;
    if (e % 30 === 0) { mp += (l.cantidad * e) / 30; fm += l.subtotal_final; }
  }
  const precioHuevo = hv === 0 ? 0 : fh / hv;
  return { huevos: hv, maples: Math.round((hv / 30) * 10) / 10, precioMaple: mp === 0 ? 0 : round2(fm / mp), precioHuevo: round2(precioHuevo), precioCaja: round2(precioHuevo * CAJA_HUEVOS) };
}

/** Weekly facturación from a Monday, split by channel: { semana, Pedidos, Feria }. */
export function ventasSemanales(ls: SalesLineRow[], desdeLunes: string, semanas: number): Array<{ semana: string; Pedidos: number; Feria: number }> {
  return Array.from({ length: semanas }, (_, i) => {
    const ini = agregarDiasAFecha(desdeLunes, i * 7);
    const fin = agregarDiasAFecha(ini, 6);
    const en = ls.filter((l) => l.business_date >= ini && l.business_date <= fin);
    const suma = (c: 'PEDIDO' | 'FERIA') => round2(en.filter((l) => l.canal === c).reduce((s, l) => s + l.subtotal_final, 0));
    return { semana: `${ini.slice(8, 10)}/${ini.slice(5, 7)}`, Pedidos: suma('PEDIDO'), Feria: suma('FERIA') };
  });
}

/** Weekly price per maple from a Monday, one key per series (e.g. Mayorista / Minorista); null in a week without maples. */
export function precioMapleSemanal(ls: SalesLineRow[], huevos: Huevos, desdeLunes: string, semanas: number, serie: (l: SalesLineRow) => string, series: string[]): Array<Record<string, string | number | null>> {
  return Array.from({ length: semanas }, (_, i) => {
    const ini = agregarDiasAFecha(desdeLunes, i * 7);
    const fin = agregarDiasAFecha(ini, 6);
    const en = ls.filter((l) => l.business_date >= ini && l.business_date <= fin);
    const fila: Record<string, string | number | null> = { semana: `${ini.slice(8, 10)}/${ini.slice(5, 7)}` };
    for (const s of series) {
      const p = preciosHuevo(en.filter((l) => serie(l) === s), huevos);
      fila[s] = p.precioMaple === 0 ? null : p.precioMaple;
    }
    return fila;
  });
}

export interface FilaTipo { tipo: TipoVenta; canal: 'PEDIDO' | 'FERIA'; pedidos: number; facturacion: number; maples: number; precioMaple: number; precioCaja: number }
/** One row per wholesale / retail × channel that sold in the period. */
export function porTipo(ls: SalesLineRow[], huevos: Huevos, tipos: Map<string, TipoVenta>): FilaTipo[] {
  const out: FilaTipo[] = [];
  for (const tipo of ['MAYORISTA', 'MINORISTA'] as TipoVenta[]) {
    for (const canal of ['PEDIDO', 'FERIA'] as const) {
      const del = ls.filter((l) => l.canal === canal && tipos.get(l.pedido_id) === tipo);
      if (del.length === 0) continue;
      const p = preciosHuevo(del, huevos);
      out.push({ tipo, canal, pedidos: new Set(del.map((l) => l.pedido_id)).size, facturacion: round2(del.reduce((s, l) => s + l.subtotal_final, 0)),
        maples: p.maples, precioMaple: p.precioMaple, precioCaja: p.precioCaja });
    }
  }
  return out;
}

/** precioPromedio (owner 2026-12-21): lo facturado en huevos ÷ lo vendido (llevado − devuelto − merma) en maples (la docena 0,4) — exact */
export interface FilaFeria { sesion: string; fecha: string; facturacion: number; publico: number; clientes: number; maples: number; precioMaple: number; precioCaja: number; precioPromedio: number }
/** One row per feria (its delivered orders: the public sale and the sales to clients), newest first. */
export function porFeria(ls: SalesLineRow[], huevos: Huevos): FilaFeria[] {
  const m = new Map<string, SalesLineRow[]>();
  for (const l of ls) if (l.canal === 'FERIA' && l.sales_session_id) m.set(l.sales_session_id, [...(m.get(l.sales_session_id) ?? []), l]);
  return [...m].map(([sesion, del]) => {
    const p = preciosHuevo(del, huevos);
    const suma = (f: (l: SalesLineRow) => boolean) => round2(del.filter(f).reduce((s, l) => s + l.subtotal_final, 0));
    return { sesion, fecha: del.reduce((x, l) => (l.business_date < x ? l.business_date : x), del[0].business_date),
      facturacion: suma(() => true), publico: suma((l) => l.is_aggregated_retail), clientes: suma((l) => !l.is_aggregated_retail),
      maples: p.maples, precioMaple: p.precioMaple, precioCaja: p.precioCaja, precioPromedio: round2(p.precioHuevo * 30) };
  }).sort((x, y) => y.fecha.localeCompare(x.fecha));
}

/** estimado (owner 2026-12-21): its price includes the feria's public sale, split by list value (abrirFeriaPublico) — not exact */
export interface FilaMix extends FilaPresentacion { huevos: number; mix: number | null; estimado: boolean }
/** Sales mix by presentation (owner 2026-12-21): porPresentacion plus each one's share of the eggs sold (null for non-egg products). */
export function mixPresentacion(actual: SalesLineRow[], anterior: SalesLineRow[] | null, huevos: Huevos): FilaMix[] {
  const h = new Map<string, number>();
  for (const l of actual) h.set(l.producto_nombre, (h.get(l.producto_nombre) ?? 0) + l.cantidad * (huevos.get(l.producto_id) ?? 0));
  const total = [...h.values()].reduce((s, x) => s + x, 0);
  return porPresentacion(actual, anterior).sort((x, y) => Number(x.producto === SIN_DETALLE) - Number(y.producto === SIN_DETALLE)).map((f) => {
    const e = h.get(f.producto) ?? 0;
    return { ...f, huevos: e, mix: e > 0 && total > 0 ? Math.round((e / total) * 1000) / 10 : null,
      estimado: actual.some((l) => l.producto_nombre === f.producto && l.is_aggregated_retail) };
  });
}

/** The public sale of a closed feria by presentación: the closing's theoretical lines (resumen.lineas, at list price, promos included). */
export type DetalleFeria = Map<string, { producto_id: string; nombre: string; cantidad: number; subtotal: number }[]>;
/**
 * Owner 2026-12-21: since 0155 the public sale of a feria is ONE line («Venta feria d/m») at the real money. For the dashboard it is
 * opened by presentación: the units sold to the public of each one (the closing's summary) and the real money split in proportion to
 * each one's list value (the last one takes the rounding). A feria without detail keeps its single line.
 */
export function abrirFeriaPublico(ls: SalesLineRow[], detalle: DetalleFeria): SalesLineRow[] {
  return ls.flatMap((l) => {
    const d = l.is_aggregated_retail && l.sales_session_id ? detalle.get(l.sales_session_id) : undefined;
    if (!d) return [l];
    const m = new Map<string, { nombre: string; cantidad: number; subtotal: number }>();
    for (const x of d) {
      const e = m.get(x.producto_id) ?? { nombre: x.nombre.replace(/\s*\(promo .*\)$/i, ''), cantidad: 0, subtotal: 0 };
      e.cantidad += x.cantidad; e.subtotal += x.subtotal;
      m.set(x.producto_id, e);
    }
    const base = [...m.values()].reduce((s, x) => s + x.subtotal, 0);
    if (base <= 0) return [l];
    let resto = l.subtotal_final;
    const filas = [...m.entries()].filter(([, x]) => x.cantidad > 0);
    return filas.map(([producto_id, x], i) => {
      const sub = i === filas.length - 1 ? round2(resto) : round2((l.subtotal_final * x.subtotal) / base);
      resto -= sub;
      return { ...l, pedido_linea_id: `${l.pedido_linea_id}:${producto_id}`, producto_id, producto_nombre: x.nombre, cantidad: x.cantidad,
        precio_unitario: x.cantidad ? round2(sub / x.cantidad) : 0, subtotal: sub, precio_final: x.cantidad ? round2(sub / x.cantidad) : 0, subtotal_final: sub };
    });
  });
}

/**
 * Owner 2026-12-21: the price per maple is an estimate when a feria's public sale mixes maples with other egg presentations (docenas):
 * its money is split between them by list value. The price per egg (caja 180) is always exact.
 */
export function mapleEstimado(ls: SalesLineRow[], huevos: Huevos): boolean {
  const pub = ls.filter((l) => l.is_aggregated_retail && (huevos.get(l.producto_id) ?? 0) > 0);
  return pub.some((l) => (huevos.get(l.producto_id) ?? 0) % 30 === 0) && pub.some((l) => (huevos.get(l.producto_id) ?? 0) % 30 !== 0);
}

/**
 * Owner 2026-12-21: a feria public sale with no detail by presentación (an old summarized closing — «Venta Feria (resumen)» — or a
 * feria without loaded quantities) is not a presentación: its lines go under one «Ferias sin detalle» row, last.
 */
export const SIN_DETALLE = 'Ferias sin detalle';
export function marcarSinDetalle(ls: SalesLineRow[], huevos: Huevos): SalesLineRow[] {
  return ls.map((l) => (l.is_aggregated_retail && (huevos.get(l.producto_id) ?? 0) === 0 ? { ...l, producto_nombre: SIN_DETALLE } : l));
}
