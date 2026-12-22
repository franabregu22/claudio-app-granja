/**
 * 0153 Feria V2 (owner 2026-12-08; spec docs/superpowers/specs/2026-12-08-feria-v2-design.md). Transport only: every number of a closing
 * (público, esperado, MP de la feria, diferencia, merma %) comes from the backend (feria_calc via feria_cierre_preview / feria_cerrar /
 * feria_reporte); React never computes them.
 *   - ADMIN: feria_abrir (the day before), feria_guardar_carga, preview / cerrar / reabrir, reporte, the «Encargado feria» profiles.
 *   - ADMIN or FERIA (the encargada): sesiones, detalle, precios del cliente, merma / promo / gasto / venta a cliente / novedad, anular.
 * 0154 (owner 2026-12-08): the load carries no price (the backend takes the Minorista one); «Cobro de cuenta corriente» (feria_cargar_cobro,
 * feria_saldo_cliente); the closing records the sales at the real money (lineas_reales) with one cash collection; «fondo» is «cambio».
 * 0155 (owner 2026-12-08): the public sale is ONE line «Venta feria d/m»; the encargada loads expenses without category (the admin sets it
 * on the closing screen; the closing refuses one without) and gets no loaded quantities (cargado null); closings say who closed them.
 * 0170 (owner 2026-12-18): cash discount per presentación (feria_descuento_efectivo; N1 / N2 / XL $500) — the teórico subtracts the
 * estimated discount: the share not paid by Mercado Pago × the public units outside promos × their discount (backend only).
 * 0170 (owner 2026-12-19): the closing draft (cambio, efectivo contado, maples que volvieron) lives in feria_cierre_borrador (ADMIN, any
 * device, loaded any time — the cambio before the feria); a sale a otro precio o a cuenta carries an optional note.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { callRpc, readTable } from './db';

export type PagoVenta = 'EFECTIVO' | 'MP' | 'CUENTA_CORRIENTE';
export const PAGO_LABEL: Record<PagoVenta, string> = { EFECTIVO: 'Pagó en efectivo', MP: 'Pagó por Mercado Pago', CUENTA_CORRIENTE: 'No pagó (cuenta corriente)' };
export type TipoAnulable = 'MERMA' | 'PROMO_USO' | 'PROMO' | 'GASTO' | 'VENTA' | 'COBRO' | 'NOVEDAD';
export type PagoCobro = 'EFECTIVO' | 'MP';
export const PAGO_COBRO_LABEL: Record<PagoCobro, string> = { EFECTIVO: 'En efectivo', MP: 'Por Mercado Pago' };

export interface FeriaSesion {
  id: string; fecha: string; lugar: string; estado: 'OPEN' | 'CLOSED'; etiqueta: string;
  items: { producto_id: string; nombre: string; cargado: number | null }[];
  cierre: { id: string; esperado: number; diferencia: number; total_vendido: number; merma_alerta: boolean } | null;
}
interface Carga { anulada: boolean; created_at: string; created_by: string | null; por: string | null }
/** cargado: null for the encargada (0155); 0171: descuento_efectivo = this feria's cash discount (ADMIN only, null / absent otherwise) */
export interface FeriaItem { producto_id: string; nombre: string; cargado: number | null; precio: number; descuento_efectivo?: number | null }
/** 0171 (owner 2026-12-20): the docena is counted in docenas, the rest in maples */
export const esDocena = (nombre: string) => /^docena/i.test(nombre.trim());
export const unidad = (nombre: string, n?: number) => (esDocena(nombre) ? (n === 1 ? 'docena' : 'docenas') : (n === 1 ? 'maple' : 'maples'));
/** Units in words: «257 maples + 4 docenas» (the docena is counted in docenas, the rest in maples). */
export function unidadesTexto(ps: { nombre: string; n: number }[]) {
  const maples = ps.filter((p) => !esDocena(p.nombre)).reduce((t, p) => t + p.n, 0);
  const docenas = ps.filter((p) => esDocena(p.nombre)).reduce((t, p) => t + p.n, 0);
  const partes = [maples > 0 ? `${maples} ${unidad('', maples)}` : '', docenas > 0 ? `${docenas} ${unidad('docena', docenas)}` : ''].filter(Boolean);
  return partes.length > 0 ? partes.join(' + ') : '0 maples';
}

export interface FeriaPromo extends Carga {
  id: string; descripcion: string; precio: number; en_feria: boolean;
  items: { producto_id: string; nombre: string; cantidad: number }[];
  usos: (Carga & { id: number; veces: number })[];
}
export interface FeriaMerma extends Carga { id: number; producto_id: string; nombre: string; cantidad: number; motivo: string }
/** 0155: the category is null until the admin sets it (and always null for the encargada) */
export interface FeriaGasto extends Carga { id: number; expense_category_id: string | null; categoria: string | null; concepto: string; importe: number }
export interface FeriaVenta extends Carga {
  id: string; cliente_id: string; cliente: string; pago: PagoVenta; total: number;
  /** 0170 (absent before) */
  nota?: string | null;
  lineas: { producto_id: string; nombre: string; cantidad: number; precio: number; precio_sugerido: number | null; precio_cambiado: boolean }[];
}
export interface FeriaCobro extends Carga { id: number; cliente_id: string; cliente: string; pago: PagoCobro; importe: number }
/** 0171: annullable (created_by / anulada absent before 0171) */
export interface FeriaNovedad { id: number; texto: string; created_at: string; por: string | null; created_by?: string | null; anulada?: boolean }
export interface FeriaCierreRow {
  id: string; estado: 'VIGENTE' | 'ANULADO'; fecha: string; cash_account_id: string; opening_float: number; counted_cash: number;
  efectivo_clientes: number; gastos: number; mp_ingresos: number; mp_descontado: number; mp_feria: number; esperado: number;
  efectivo_publico: number; diferencia: number; ajuste: number | null; resumen: FeriaCalc; created_at: string; anulado_at: string | null; motivo_anulacion: string | null;
  /** 0155 */
  cerrado_por?: string | null; anulado_por?: string | null;
}
export interface FeriaDetalle {
  id: string; fecha: string; lugar: string; estado: 'OPEN' | 'CLOSED'; etiqueta: string; yo: string;
  items: FeriaItem[]; promos: FeriaPromo[]; mermas: FeriaMerma[]; gastos: FeriaGasto[]; ventas: FeriaVenta[]; cobros: FeriaCobro[]; novedades: FeriaNovedad[];
  clientes: { id: string; nombre: string }[]; categorias: { id: string; nombre: string }[];
  /** ADMIN only (null for the encargada) */
  cierres: FeriaCierreRow[] | null;
}
export interface FeriaCalcProducto {
  producto_id: string; nombre: string; cargado: number; devuelto: number; merma: number; merma_pct: number; merma_alerta: boolean;
  clientes: number; importe_clientes: number; publico: number; en_promo: number; precio: number;
  /** 0170: the cash discount per unit (absent before 0170) */
  descuento_efectivo?: number;
}
export interface FeriaCalc {
  sales_session_id: string; fecha: string; etiqueta: string; productos: FeriaCalcProducto[];
  lineas: { producto_id: string; nombre: string; cantidad: number; precio: number; subtotal: number; promo: string | null }[];
  esperado: number; a_precio_de_lista: number; descuento_promos: number; mp_ingresos: number; mp_descontado: number; mp_feria: number;
  efectivo_contado: number; fondo_inicial: number; gastos: number; efectivo_clientes: number; importe_clientes: number;
  efectivo_publico: number; real: number; diferencia: number; merma_alerta: boolean;
  /** 0154 (absent in a 0153 closing): the public sale at the real money, what clients paid / owe, the one cash collection */
  lineas_reales?: { producto_id: string; nombre: string; cantidad: number; precio: number; subtotal: number; promo: string | null; precio_minorista: number }[];
  total_real?: number; ajuste?: number; caja_efectivo?: number; cambio?: number; mp_clientes?: number; cc_clientes?: number;
  cobros_efectivo?: number; cobros_mp?: number;
  /** 0155: active expenses still without category (the closing refuses them) */
  gastos_sin_categoria?: number;
  /** 0170 (absent before): teórico at list price, share paid in cash (%), the estimated cash discount and its ceiling (all in cash) */
  esperado_lista?: number; pct_efectivo?: number; descuento_efectivo?: number; descuento_efectivo_maximo?: number;
}
/** 0155: importe / precio_promedio are the client sales only (the public sale has no price per presentación) */
export interface FeriaReporteProducto {
  producto_id: string; nombre: string; cargado: number; merma: number; merma_pct: number; merma_alerta: boolean;
  publico: number; clientes: number; vendido: number; importe: number; precio_promedio: number | null;
}
export interface FeriaReporte {
  ferias: { cierre_id: string; sales_session_id: string; fecha: string; etiqueta: string; esperado: number; diferencia: number; mp_feria: number;
    gastos: number; merma_alerta: boolean; productos: FeriaReporteProducto[];
    /** 0155: the money of the public sale (real) and of the client sales */
    total_publico?: number; importe_clientes?: number }[];
  productos: FeriaReporteProducto[]; diferencia_total: number; ferias_cerradas: number;
}
export interface Encargada { id: string; email: string; nombre: string | null; apellido: string | null; activo: boolean }

/** jsonb numbers arrive as numbers; NUMERIC inside jsonb stays a number too — normalized defensively. */
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
function normCalc(c: FeriaCalc): FeriaCalc {
  return {
    ...c,
    productos: (c.productos ?? []).map((p) => ({ ...p, cargado: num(p.cargado), devuelto: num(p.devuelto), merma: num(p.merma), merma_pct: num(p.merma_pct),
      clientes: num(p.clientes), importe_clientes: num(p.importe_clientes), publico: num(p.publico), en_promo: num(p.en_promo), precio: num(p.precio) })),
    lineas: (c.lineas ?? []).map((l) => ({ ...l, cantidad: num(l.cantidad), precio: num(l.precio), subtotal: num(l.subtotal) })),
    esperado: num(c.esperado), a_precio_de_lista: num(c.a_precio_de_lista), descuento_promos: num(c.descuento_promos), mp_ingresos: num(c.mp_ingresos),
    mp_descontado: num(c.mp_descontado), mp_feria: num(c.mp_feria), efectivo_contado: num(c.efectivo_contado), fondo_inicial: num(c.fondo_inicial),
    gastos: num(c.gastos), efectivo_clientes: num(c.efectivo_clientes), importe_clientes: num(c.importe_clientes), efectivo_publico: num(c.efectivo_publico),
    real: num(c.real), diferencia: num(c.diferencia),
    ...(c.lineas_reales ? {
      lineas_reales: c.lineas_reales.map((l) => ({ ...l, cantidad: num(l.cantidad), precio: num(l.precio), subtotal: num(l.subtotal), precio_minorista: num(l.precio_minorista) })),
      total_real: num(c.total_real), ajuste: num(c.ajuste), caja_efectivo: num(c.caja_efectivo), cambio: num(c.cambio), mp_clientes: num(c.mp_clientes),
      cc_clientes: num(c.cc_clientes), cobros_efectivo: num(c.cobros_efectivo), cobros_mp: num(c.cobros_mp),
    } : {}),
    ...(c.gastos_sin_categoria !== undefined ? { gastos_sin_categoria: num(c.gastos_sin_categoria) } : {}),
    ...(c.descuento_efectivo !== undefined ? {
      esperado_lista: num(c.esperado_lista), pct_efectivo: num(c.pct_efectivo), descuento_efectivo: num(c.descuento_efectivo),
      descuento_efectivo_maximo: num(c.descuento_efectivo_maximo),
    } : {}),
  };
}

export const listFerias = (client: SupabaseClient, desde: string | null) =>
  callRpc<FeriaSesion[]>(client, 'feria_sesiones', { p_desde: desde });

export async function feriaDetalle(client: SupabaseClient, sessionId: string): Promise<FeriaDetalle> {
  const d = await callRpc<FeriaDetalle>(client, 'feria_detalle', { p_session: sessionId });
  return {
    ...d,
    items: d.items.map((i) => ({ ...i, cargado: i.cargado === null || i.cargado === undefined ? null : num(i.cargado), precio: num(i.precio),
      descuento_efectivo: i.descuento_efectivo === null || i.descuento_efectivo === undefined ? null : num(i.descuento_efectivo) })),
    promos: d.promos.map((p) => ({ ...p, precio: num(p.precio), items: p.items.map((i) => ({ ...i, cantidad: num(i.cantidad) })) })),
    mermas: d.mermas.map((m) => ({ ...m, cantidad: num(m.cantidad) })),
    gastos: d.gastos.map((g) => ({ ...g, importe: num(g.importe) })),
    cobros: (d.cobros ?? []).map((k) => ({ ...k, importe: num(k.importe) })),
    ventas: d.ventas.map((v) => ({ ...v, total: num(v.total), lineas: v.lineas.map((l) => ({ ...l, cantidad: num(l.cantidad), precio: num(l.precio),
      precio_sugerido: l.precio_sugerido === null ? null : num(l.precio_sugerido) })) })),
    cierres: d.cierres ? d.cierres.map((c) => ({ ...c, resumen: normCalc(c.resumen), esperado: num(c.esperado), diferencia: num(c.diferencia),
      counted_cash: num(c.counted_cash), opening_float: num(c.opening_float), mp_feria: num(c.mp_feria), gastos: num(c.gastos),
      efectivo_clientes: num(c.efectivo_clientes), mp_ingresos: num(c.mp_ingresos), mp_descontado: num(c.mp_descontado), efectivo_publico: num(c.efectivo_publico),
      ajuste: c.ajuste === null || c.ajuste === undefined ? null : num(c.ajuste) })) : null,
  };
}

/** 0169: «Sin cliente» (SIN_CLIENTE) asks with no client: the wholesale price. */
export const SIN_CLIENTE = 'SIN_CLIENTE';
const clienteRpc = (clienteId: string) => (clienteId === SIN_CLIENTE ? null : clienteId);
/** 0169: a sale without client is stored on CONSUMIDOR FINAL: it is shown as «Sin cliente». */
export const nombreCliente = (nombre: string) => (/^consumidor\s*final$/i.test(nombre.trim()) ? 'Sin cliente' : nombre);
export const preciosCliente = (client: SupabaseClient, sessionId: string, clienteId: string) =>
  callRpc<Record<string, number | string>>(client, 'feria_precios_cliente', { p_session: sessionId, p_cliente: clienteRpc(clienteId) });

/** 0154: no price — the backend takes the current Minorista price of each product */
export interface ItemInput { producto_id: string; cargado: number }
export interface PromoInput { descripcion: string; precio: number; items: { producto_id: string; cantidad: number }[] }

export const abrirFeria = (client: SupabaseClient, p: { fecha: string; lugar: string; items: ItemInput[]; promos: PromoInput[]; idempotencyKey: string }) =>
  callRpc<{ replayed: boolean; sales_session_id: string; etiqueta?: string }>(client, 'feria_abrir', {
    p_date: p.fecha, p_location: p.lugar.trim() || null, p_items: p.items, p_promos: p.promos, p_idempotency_key: p.idempotencyKey,
  });
export const guardarCarga = (client: SupabaseClient, p: { sessionId: string; items: ItemInput[]; promos: PromoInput[] }) =>
  callRpc(client, 'feria_guardar_carga', { p_session: p.sessionId, p_items: p.items, p_promos: p.promos.length ? p.promos : null });

export const cargarMerma = (client: SupabaseClient, p: { sessionId: string; productoId: string; cantidad: number; motivo: string; key: string }) =>
  callRpc(client, 'feria_cargar_merma', { p_session: p.sessionId, p_producto: p.productoId, p_cantidad: p.cantidad, p_motivo: p.motivo.trim(), p_client_key: p.key });
export const cargarPromo = (client: SupabaseClient, p: { sessionId: string; promoId: string | null; promo: PromoInput | null; veces: number; key: string }) =>
  callRpc(client, 'feria_cargar_promo', { p_session: p.sessionId, p_promo_id: p.promoId, p_promo: p.promo, p_veces: p.veces, p_client_key: p.key });
export const cargarGasto = (client: SupabaseClient, p: { sessionId: string; categoryId: string | null; concepto: string; importe: number; key: string }) =>
  callRpc(client, 'feria_cargar_gasto', { p_session: p.sessionId, p_category: p.categoryId, p_concepto: p.concepto.trim(), p_importe: p.importe, p_client_key: p.key });
export const cargarVenta = (client: SupabaseClient, p: { sessionId: string; clienteId: string; pago: PagoVenta; lineas: { producto_id: string; cantidad: number; precio: number }[]; key: string; nota?: string }) =>
  callRpc(client, 'feria_cargar_venta', { p_session: p.sessionId, p_cliente: clienteRpc(p.clienteId), p_pago: p.pago, p_lineas: p.lineas, p_client_key: p.key,
    p_nota: p.nota?.trim() || null });
export const cargarCobro = (client: SupabaseClient, p: { sessionId: string; clienteId: string; pago: PagoCobro; importe: number; key: string }) =>
  callRpc(client, 'feria_cargar_cobro', { p_session: p.sessionId, p_cliente: p.clienteId, p_pago: p.pago, p_importe: p.importe, p_client_key: p.key });
export async function saldoCliente(client: SupabaseClient, sessionId: string, clienteId: string) {
  const r = await callRpc<{ saldo: number; en_esta_feria: number }>(client, 'feria_saldo_cliente', { p_session: sessionId, p_cliente: clienteId });
  return { saldo: num(r.saldo), en_esta_feria: num(r.en_esta_feria) };
}
export const cargarNovedad = (client: SupabaseClient, p: { sessionId: string; texto: string }) =>
  callRpc(client, 'feria_cargar_novedad', { p_session: p.sessionId, p_texto: p.texto.trim() });
export const anularCarga = (client: SupabaseClient, p: { tipo: TipoAnulable; id: string | number }) =>
  callRpc(client, 'feria_anular', { p_tipo: p.tipo, p_id: String(p.id) });
export const cambiarCategoriaGasto = (client: SupabaseClient, p: { gastoId: number; categoryId: string }) =>
  callRpc(client, 'feria_cambiar_categoria_gasto', { p_gasto_id: p.gastoId, p_category: p.categoryId });

/** «cambio» (0154 wording): the change money that went to the feria and came back inside the count */
export interface CierreInput { sessionId: string; devueltos: Record<string, number>; contado: number; cambio: number }
export const previewCierre = async (client: SupabaseClient, p: CierreInput) =>
  normCalc(await callRpc<FeriaCalc>(client, 'feria_cierre_preview', { p_session: p.sessionId, p_devueltos: p.devueltos, p_counted: p.contado, p_float: p.cambio }));
export const cerrarFeria = async (client: SupabaseClient, p: CierreInput & { cashAccountId: string; idempotencyKey: string }) =>
  normCalc(await callRpc<FeriaCalc>(client, 'feria_cerrar', {
    p_session: p.sessionId, p_devueltos: p.devueltos, p_counted: p.contado, p_float: p.cambio, p_cash_account_id: p.cashAccountId, p_idempotency_key: p.idempotencyKey,
  }));
/** 0170 (ADMIN): the closing draft of an open feria — null fields are not loaded yet; devueltos keyed by producto_id */
export interface BorradorCierre { cambio: number | null; contado: number | null; devueltos: Record<string, number> }
export async function leerBorradorCierre(client: SupabaseClient, sessionId: string): Promise<BorradorCierre> {
  const rows = await readTable<{ cambio: number | null; contado: number | null; devueltos: Record<string, number> | null }>(client, 'feria_cierre_borrador',
    (q) => q.eq('sales_session_id', sessionId), 'cambio, contado, devueltos');
  const r = rows[0];
  const nul = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return { cambio: nul(r?.cambio), contado: nul(r?.contado), devueltos: Object.fromEntries(Object.entries(r?.devueltos ?? {}).map(([k, v]) => [k, Number(v)])) };
}
export const guardarBorradorCierre = (client: SupabaseClient, p: BorradorCierre & { sessionId: string }) =>
  callRpc(client, 'feria_guardar_borrador_cierre', { p_session: p.sessionId, p_cambio: p.cambio, p_contado: p.contado, p_devueltos: p.devueltos });
export const reabrirFeria = (client: SupabaseClient, p: { sessionId: string; motivo: string }) =>
  callRpc(client, 'feria_reabrir', { p_session: p.sessionId, p_reason: p.motivo.trim() });

export async function feriaReporte(client: SupabaseClient, desde: string, hasta: string): Promise<FeriaReporte> {
  const r = await callRpc<FeriaReporte>(client, 'feria_reporte', { p_from: desde, p_to: hasta });
  const prod = (x: FeriaReporteProducto) => ({ ...x, cargado: num(x.cargado), merma: num(x.merma), merma_pct: num(x.merma_pct), publico: num(x.publico),
    clientes: num(x.clientes), vendido: num(x.vendido), importe: num(x.importe), precio_promedio: x.precio_promedio === null ? null : num(x.precio_promedio) });
  return {
    ferias: r.ferias.map((f) => ({ ...f, esperado: num(f.esperado), diferencia: num(f.diferencia), mp_feria: num(f.mp_feria), gastos: num(f.gastos), productos: (f.productos ?? []).map(prod),
      ...(f.total_publico !== undefined ? { total_publico: num(f.total_publico), importe_clientes: num(f.importe_clientes) } : {}) })),
    productos: r.productos.map(prod), diferencia_total: num(r.diferencia_total), ferias_cerradas: num(r.ferias_cerradas),
  };
}

/** 0170 (ADMIN): the cash discount of each feria presentación (no row = 0) */
export interface DescuentoEfectivo { producto_id: string; nombre: string; precio: number | null; monto: number }
export async function listDescuentosEfectivo(client: SupabaseClient): Promise<DescuentoEfectivo[]> {
  const [prods, precios, desc] = await Promise.all([
    readTable<{ id: string; nombre: string; product_type: string }>(client, 'products', (q) => q.eq('activo', true).eq('is_system', false), 'id, nombre, product_type'),
    readTable<{ producto_id: string; precio: number }>(client, 'price_history', (q) => q.eq('price_list_type', 'MINORISTA').is('effective_to', null), 'producto_id, precio'),
    readTable<{ producto_id: string; monto: number }>(client, 'feria_descuento_efectivo', (q) => q, 'producto_id, monto'),
  ]);
  return prods.filter((p) => p.product_type !== 'INPUT')
    .map((p) => {
      const pr = precios.find((x) => x.producto_id === p.id);
      return { producto_id: p.id, nombre: p.nombre, precio: pr ? num(pr.precio) : null, monto: num(desc.find((d) => d.producto_id === p.id)?.monto) };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}
/** 0171 (ADMIN): the cash discount of a presentación in an open feria; it becomes the default of the next ferias */
export const guardarDescuentoFeria = (client: SupabaseClient, p: { sessionId: string; productoId: string; monto: number }) =>
  callRpc(client, 'feria_guardar_descuento_feria', { p_session: p.sessionId, p_producto: p.productoId, p_monto: p.monto });
export const guardarDescuentoEfectivo = (client: SupabaseClient, p: { productoId: string; monto: number }) =>
  callRpc(client, 'feria_guardar_descuento_efectivo', { p_producto: p.productoId, p_monto: p.monto });

export const listEncargadas = (client: SupabaseClient) => callRpc<Encargada[]>(client, 'feria_encargadas');
export const altaEncargada = (client: SupabaseClient, p: { email: string; nombre: string; apellido: string }) =>
  callRpc(client, 'feria_alta_encargada', { p_email: p.email.trim(), p_nombre: p.nombre.trim() || null, p_apellido: p.apellido.trim() || null });
export const bajaEncargada = (client: SupabaseClient, id: string) => callRpc(client, 'feria_baja_encargada', { p_profile_id: id });
