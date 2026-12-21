import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { TARGET_READ_TABLES, TARGET_RPCS } from '../../src/target/db';
import { listOperations } from '../../src/target/operations';
import { abrirFeria, anularCarga, guardarDescuentoFeria, unidad, cargarCobro, cargarGasto, cargarVenta, cerrarFeria, feriaDetalle, feriaReporte, guardarBorradorCierre, guardarDescuentoEfectivo, leerBorradorCierre, listDescuentosEfectivo, nombreCliente, previewCierre, preciosCliente, saldoCliente, SIN_CLIENTE } from '../../src/target/feriaV2';
import { modulesFor, parseAppRole, ROLE_LABEL } from '../../src/target/roles';
import { FILTROS_VACIOS, filtroServidor } from '../../src/features/caja/TodasLasOperaciones';
import { errorMessage } from '../../src/target/messages';

/** rpc stub recording the calls; answers `data` */
function cliente(data: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return { calls, client: { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data, error: null }; } } as never };
}
const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('Feria V2 (0153)', () => {
  it('the «Encargado feria» role only reaches the feria module', () => {
    expect(parseAppRole('FERIA')).toBe('FERIA');
    expect(modulesFor('FERIA')).toEqual(['feria']);
    expect(ROLE_LABEL.FERIA).toBe('Encargado feria');
  });

  it('every feria RPC is in the allowlist', () => {
    for (const fn of ['feria_abrir', 'feria_guardar_carga', 'feria_cambiar_categoria_gasto', 'feria_cierre_preview', 'feria_cerrar', 'feria_reabrir', 'feria_reporte',
      'feria_alta_encargada', 'feria_baja_encargada', 'feria_encargadas', 'feria_sesiones', 'feria_detalle', 'feria_precios_cliente', 'feria_cargar_merma',
      'feria_cargar_promo', 'feria_cargar_gasto', 'feria_cargar_venta', 'feria_cargar_novedad', 'feria_anular']) {
      expect(TARGET_RPCS as readonly string[]).toContain(fn);
    }
  });

  it('a sale to a client sends its lines and the client key; the closing sends devueltos, contado, cambio and the cash account', async () => {
    const v = cliente({ id: 'x' });
    await cargarVenta(v.client, { sessionId: 's', clienteId: 'c', pago: 'MP', lineas: [{ producto_id: 'p', cantidad: 2, precio: 5000 }], key: 'k' });
    expect(v.calls[0]).toEqual({ fn: 'feria_cargar_venta', args: { p_session: 's', p_cliente: 'c', p_pago: 'MP', p_lineas: [{ producto_id: 'p', cantidad: 2, precio: 5000 }], p_client_key: 'k', p_nota: null } });
    const c = cliente({ esperado: '212000', diferencia: '-9000', productos: [{ producto_id: 'p', merma_pct: '5', publico: '10' }], lineas: [] });
    const r = await cerrarFeria(c.client, { sessionId: 's', devueltos: { p: 3 }, contado: 110000, cambio: 0, cashAccountId: 'cc', idempotencyKey: 'K' });
    expect(c.calls[0]).toEqual({ fn: 'feria_cerrar', args: { p_session: 's', p_devueltos: { p: 3 }, p_counted: 110000, p_float: 0, p_cash_account_id: 'cc', p_idempotency_key: 'K' } });
    expect(r.esperado).toBe(212000);
    expect(r.diferencia).toBe(-9000);
    expect(r.productos[0].merma_pct).toBe(5);
  });

  it('the encargada gets no closings (cierres null) and numbers arrive normalized', async () => {
    const c = cliente({ id: 's', items: [{ producto_id: 'p', cargado: '40', precio: '6000' }], promos: [], mermas: [], gastos: [{ id: 1, importe: '1500' }],
      ventas: [], novedades: [], clientes: [], categorias: [], cierres: null });
    const d = await feriaDetalle(c.client, 's');
    expect(d.items[0]).toMatchObject({ cargado: 40, precio: 6000 });
    expect(d.gastos[0].importe).toBe(1500);
    expect(d.cierres).toBeNull();
  });

  it('stock and promo errors carry the product numbers', () => {
    expect(errorMessage({ message: 'FERIA_STOCK_NEGATIVO: Grande: 40 cargados' })).toContain('Grande: 40 cargados');
  });

  it('the screens: the encargada view has no closing; old sessions list excludes V2; Pedidos opens a feria', () => {
    const app = src('src/features/feria/FeriaApp.tsx');
    expect(app).toContain("if (rol === 'FERIA') return <FeriaEncargada />");
    expect(app).not.toMatch(/function FeriaEncargada[\s\S]*CierreV2Modal/);
    expect(src('src/target/feria.ts')).toContain(".eq('feria_v2', false)");
    expect(src('src/features/pedidos/PedidosApp.tsx')).toContain('<FeriaCargaModal');
    expect(src('src/features/pedidos/DashboardVentas.tsx')).toContain("['FERIA', 'Solo feria']");
  });
});

describe('Feria cierre real (0154)', () => {
  it('the new RPCs are in the allowlist', () => {
    for (const fn of ['feria_cargar_cobro', 'feria_saldo_cliente']) expect(TARGET_RPCS as readonly string[]).toContain(fn);
  });

  it('opening sends items without price (the backend uses the Minorista price)', async () => {
    const a = cliente({ replayed: false, sales_session_id: 's' });
    await abrirFeria(a.client, { fecha: '2026-12-09', lugar: '', items: [{ producto_id: 'p', cargado: 40 }], promos: [], idempotencyKey: 'K' });
    expect(a.calls[0].args.p_items).toEqual([{ producto_id: 'p', cargado: 40 }]);
  });

  it('a cobro de cuenta corriente sends cliente, pago, importe and key; the balance arrives as numbers', async () => {
    const a = cliente({ id: 1 });
    await cargarCobro(a.client, { sessionId: 's', clienteId: 'c', pago: 'EFECTIVO', importe: 5000, key: 'k' });
    expect(a.calls[0]).toEqual({ fn: 'feria_cargar_cobro', args: { p_session: 's', p_cliente: 'c', p_pago: 'EFECTIVO', p_importe: 5000, p_client_key: 'k' } });
    const b = cliente({ saldo: '12000.50', en_esta_feria: '-3000' });
    expect(await saldoCliente(b.client, 's', 'c')).toEqual({ saldo: 12000.5, en_esta_feria: -3000 });
    expect(b.calls[0]).toEqual({ fn: 'feria_saldo_cliente', args: { p_session: 's', p_cliente: 'c' } });
  });

  it('the closing result carries the real lines, the single cash line and the cambio', async () => {
    const c = cliente({ esperado: '212000', real: '203000', diferencia: '-9000', productos: [], lineas: [],
      lineas_reales: [{ producto_id: 'p', nombre: 'A', cantidad: '30', precio: '5745', subtotal: '172350', promo: null, precio_minorista: '6000' }],
      total_real: '203000', ajuste: '0', caja_efectivo: '118000', cambio: '10000', mp_clientes: '0', cc_clientes: '11000', cobros_efectivo: '5000', cobros_mp: '2000' });
    const r = await cerrarFeria(c.client, { sessionId: 's', devueltos: {}, contado: 125000, cambio: 10000, cashAccountId: 'cc', idempotencyKey: 'K' });
    expect(c.calls[0].args.p_float).toBe(10000);
    expect(r.lineas_reales?.[0]).toMatchObject({ cantidad: 30, precio: 5745, precio_minorista: 6000 });
    expect(r).toMatchObject({ total_real: 203000, caja_efectivo: 118000, cambio: 10000, cc_clientes: 11000, cobros_efectivo: 5000, cobros_mp: 2000 });
  });

  it('a product without Minorista price is named in the error; the opening modal shows the Minorista price and blocks without it', () => {
    expect(errorMessage({ message: 'PRECIO_MINORISTA_FALTANTE: N1 - Grande has no Minorista price' })).toBe('Falta el precio minorista de N1 - Grande: cargalo en Productos y volvé a intentar.');
    const modal = src('src/features/feria/FeriaCargaModal.tsx');
    expect(modal).toContain("currentPrice(catalogo.prices, id, 'MINORISTA')");
    expect(modal).toContain('sinPrecio.length === 0');
    expect(modal).toContain('Precio total de la promo');
  });

  it('the screens: «Cambio» instead of «Fondo»; the encargada loads cobros; the opening modal has no price', () => {
    const admin = src('src/features/feria/FeriaAdminV2.tsx');
    expect(admin).toContain('<h3 className={tituloSeccion}>Antes de empezar</h3>');
    expect(admin).not.toContain('Fondo inicial (cambio');
    expect(src('src/features/feria/FeriaPlanilla.tsx')).toContain('Cobro de cuenta corriente');
    expect(src('src/features/feria/FeriaCargaModal.tsx')).not.toMatch(/precio de feria/i);
  });
});

describe('Feria: una línea, gastos sin categoría, encargada sin cantidades (0155)', () => {
  it('a gasto of the encargada goes without category', async () => {
    const a = cliente({ id: 1 });
    await cargarGasto(a.client, { sessionId: 's', categoryId: null, concepto: ' comida ', importe: 3000, key: 'K' });
    expect(a.calls[0].args).toMatchObject({ p_category: null, p_concepto: 'comida', p_importe: 3000 });
  });

  it('cargado stays null for the encargada; who closed arrives; gastos_sin_categoria and total_publico are numbers', async () => {
    const d = await feriaDetalle(cliente({ id: 's', fecha: '2026-12-09', lugar: 'Feria', estado: 'OPEN', etiqueta: 'Feria 9/12', yo: 'u',
      items: [{ producto_id: 'p', nombre: 'N1', cargado: null, precio: '6000' }], promos: [], mermas: [], gastos: [], ventas: [], cobros: [], novedades: [],
      clientes: [], categorias: [], cierres: null }).client, 's');
    expect(d.items[0]).toMatchObject({ cargado: null, precio: 6000 });
    const c = cliente({ sales_session_id: 's', productos: [], lineas: [], lineas_reales: [{ producto_id: 'sys', nombre: 'Venta feria 9/12', cantidad: '1', precio: '94000', subtotal: '94000', promo: null, precio_minorista: '100000' }],
      esperado: '100000', real: '94000', diferencia: '-6000', total_real: '94000', ajuste: '0', gastos_sin_categoria: '1' });
    const r = await cerrarFeria(c.client, { sessionId: 's', devueltos: {}, contado: 1, cambio: 0, cashAccountId: 'cc', idempotencyKey: 'K' });
    expect(r.gastos_sin_categoria).toBe(1);
    expect(r.lineas_reales).toHaveLength(1);
    const rep = await feriaReporte(cliente({ ferias: [{ cierre_id: 'c', esperado: '1', diferencia: '0', mp_feria: '0', gastos: '0', productos: [], total_publico: '94000', importe_clientes: '30000' }],
      productos: [], diferencia_total: '0', ferias_cerradas: 1 }).client, '2026-12-01', '2026-12-31');
    expect(rep.ferias[0]).toMatchObject({ total_publico: 94000, importe_clientes: 30000 });
  });

  it('the closing (0170: at the bottom of the feria, draft in the database), categories per gasto and «Debería tener / Tengo»; the encargada modal has no category', () => {
    const admin = src('src/features/feria/FeriaAdminV2.tsx');
    expect(admin).toContain('function CierreSeccion');
    expect(admin).not.toContain('CierreV2Modal');
    expect(admin).toContain('useGuardarBorrador(sessionId)');
    expect(admin).toContain('Debería tener');
    expect(admin).toContain('titulo="Tengo"');
    expect(admin).toContain('sinCategoria.length > 0');
    const planilla = src('src/features/feria/FeriaPlanilla.tsx');
    expect(planilla).toContain('categoryId: null');
    expect(planilla).toContain('i.cargado !== null');
    expect(errorMessage({ message: 'FERIA_GASTO_SIN_CATEGORIA: comida, bolsas' })).toBe('Falta la categoría de estos gastos: comida, bolsas. Elegila en cada uno y volvé a cerrar.');
  });
});

describe('Todas las operaciones — filtro «Fecha pago» (0153)', () => {
  it('the filter maps to payFrom / payTo', () => {
    expect(filtroServidor({ ...FILTROS_VACIOS, pagoDesde: '2026-12-01', pagoHasta: '2026-12-07' }, false)).toMatchObject({ payFrom: '2026-12-01', payTo: '2026-12-07' });
    expect(filtroServidor(FILTROS_VACIOS, false).payFrom).toBeUndefined();
  });

  it('p_pay_from / p_pay_to are sent only when set', async () => {
    const a = cliente({ total: 0, importe: 0, rows: [] });
    await listOperations(a.client, {});
    expect(a.calls[0].args).not.toHaveProperty('p_pay_from');
    expect(a.calls[0].args).not.toHaveProperty('p_pay_to');
    const b = cliente({ total: 0, importe: 0, rows: [] });
    await listOperations(b.client, { payFrom: '2026-12-01', payTo: '2026-12-07' });
    expect(b.calls[0].args).toMatchObject({ p_pay_from: '2026-12-01', p_pay_to: '2026-12-07' });
  });
});

describe('Feria planilla — owner 2026-12-18', () => {
  it('«+ Agregar» beside each title with what goes in it; a «+» counter per promo with the time of each sale; who loaded each thing', () => {
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p).toContain('{acciones.map(([f, texto]) => <li key={f}><b>{texto}:</b> {AYUDA[f]}</li>)}');
    expect(p).toContain("VENTA: 'Toda venta que no se cobra en el momento a un cliente ya cargado");
    expect(p).toContain('promo.mutate({ sessionId: d.id, promoId: p.id, promo: null, veces: 1, key: crypto.randomUUID() })');
    expect(p).toContain('function PromoContador');
    expect(p).toContain("anular.mutate({ tipo: 'PROMO_USO', id: u.id })");
    expect(p).toContain('aria-label={`Sacar la última venta de ${p.descripcion}`}');
    expect(p).toContain('· cargó ${c.por ??');
  });
});

describe('0169 — venta a otro precio sin cliente (owner 2026-12-18)', () => {
  it('«Sin cliente» goes as p_cliente null (sale and suggested prices); it is shown as «Sin cliente»', async () => {
    const v = cliente({ id: 'x' });
    await cargarVenta(v.client, { sessionId: 's', clienteId: SIN_CLIENTE, pago: 'EFECTIVO', lineas: [{ producto_id: 'p', cantidad: 1, precio: 30000 }], key: 'k' });
    expect(v.calls[0].args).toMatchObject({ p_cliente: null, p_pago: 'EFECTIVO' });
    const p = cliente({});
    await preciosCliente(p.client, 's', SIN_CLIENTE);
    expect(p.calls[0].args).toEqual({ p_session: 's', p_cliente: null });
    expect(nombreCliente('CONSUMIDOR FINAL')).toBe('Sin cliente');
    expect(nombreCliente('Juan Pérez')).toBe('Juan Pérez');
    expect(errorMessage({ message: 'FERIA_SIN_CLIENTE_CUENTA_CORRIENTE: x' })).toBe('Una venta sin cliente se cobra en el momento: elegí efectivo o Mercado Pago.');
  });
  it('the screen: new title, «Sin cliente» option without cuenta corriente', () => {
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p).toContain('titulo="Ventas a otro precio o a cuenta"');
    expect(p).toContain('<Opcion id={SIN_CLIENTE} nombre="Sin cliente (paga en el momento)" />');
    expect(p).toContain("filter((p) => !sinCliente || p !== 'CUENTA_CORRIENTE')");
  });
  it('the migration: only feria_cargar_venta re-created (same identity); without client → CONSUMIDOR FINAL, on the spot only', () => {
    const m = src('supabase/target-migrations/0169_feria_venta_sin_cliente.sql');
    expect(m.match(/CREATE (OR REPLACE )?FUNCTION/g)).toEqual(['CREATE OR REPLACE FUNCTION']);
    expect(m).toContain('CREATE OR REPLACE FUNCTION feria_cargar_venta(p_session UUID, p_cliente UUID, p_pago TEXT, p_lineas JSONB, p_client_key TEXT DEFAULT NULL)');
    expect(m).toContain("RAISE EXCEPTION 'FERIA_SIN_CLIENTE_CUENTA_CORRIENTE");
    expect(m).toContain("ELSIF NOT EXISTS (SELECT 1 FROM clients WHERE id = p_cliente AND activo AND nombre <> 'CONSUMIDOR FINAL')");
    expect(m).not.toMatch(/ALTER TABLE|CREATE TABLE|GRANT|INSERT INTO (?!feria_venta)/);
  });
});

describe('0170 — descuento por pago en efectivo (owner 2026-12-18)', () => {
  it('the preview carries the estimated cash discount; saving a discount sends product and amount', async () => {
    const c = cliente({ esperado: '646956.52', esperado_lista: '690000', pct_efectivo: '95.7', descuento_efectivo: '43043.48', descuento_efectivo_maximo: '45000',
      diferencia: '-256956.52', productos: [], lineas: [] });
    const r = await previewCierre(c.client, { sessionId: 's', devueltos: {}, contado: 390000, cambio: 0 });
    expect(r).toMatchObject({ esperado: 646956.52, esperado_lista: 690000, pct_efectivo: 95.7, descuento_efectivo: 43043.48, descuento_efectivo_maximo: 45000 });
    const g = cliente({ replayed: false });
    await guardarDescuentoEfectivo(g.client, { productoId: 'p', monto: 500 });
    expect(g.calls[0]).toEqual({ fn: 'feria_guardar_descuento_efectivo', args: { p_producto: 'p', p_monto: 500 } });
    expect(TARGET_RPCS as readonly string[]).toContain('feria_guardar_descuento_efectivo');
    expect(TARGET_READ_TABLES as readonly string[]).toContain('feria_descuento_efectivo');
    expect(errorMessage({ message: 'FERIA_DESCUENTO_EXCEDE_PRECIO' })).toBe('El descuento en efectivo tiene que ser menor que el precio minorista.');
  });
  it('the list: sale presentaciones (no inputs), with their minorista price and discount (none = 0)', async () => {
    const tablas: Record<string, unknown[]> = {
      products: [{ id: 'n1', nombre: 'N1 - Grande', product_type: 'EGG' }, { id: 'doc', nombre: 'Docena', product_type: 'EGG' }, { id: 'maiz', nombre: 'Maíz', product_type: 'INPUT' }],
      price_history: [{ producto_id: 'n1', precio: '7500' }],
      feria_descuento_efectivo: [{ producto_id: 'n1', monto: '500' }],
    };
    const q = (t: string) => { const o = { eq: () => o, is: () => o, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: tablas[t], error: null }).then(f) }; return o; };
    const client = { from: (t: string) => ({ select: () => q(t) }) } as never;
    expect(await listDescuentosEfectivo(client)).toEqual([
      { producto_id: 'doc', nombre: 'Docena', precio: null, monto: 0 },
      { producto_id: 'n1', nombre: 'N1 - Grande', precio: 7500, monto: 500 },
    ]);
  });
  it('the screens: «Descuento en efectivo» editor and the closing line', () => {
    const a = src('src/features/feria/FeriaAdminV2.tsx');
    expect(a).not.toContain('function DescuentoEfectivoModal');   // 0171: per feria, in «Antes de empezar»
    expect(a).toContain('Menos descuento por efectivo (estimado: ');
  });
  it('the migration: table seeded N1 / N2 / XL at 500, ADMIN setter, feria_calc re-created with the estimate', () => {
    const m = src('supabase/target-migrations/0170_feria_descuento_efectivo.sql');
    expect(m.match(/CREATE (OR REPLACE )?FUNCTION \w+/g)).toEqual(['CREATE FUNCTION feria_guardar_descuento_efectivo', 'CREATE OR REPLACE FUNCTION feria_calc',
      'CREATE FUNCTION feria_guardar_borrador_cierre', 'CREATE FUNCTION feria_cargar_venta', 'CREATE OR REPLACE FUNCTION feria_detalle']);
    expect(m).toContain("WHERE p.nombre IN ('N1 - Grande', 'N2 - Mediano', 'XL - Extra grande')");
    expect(m).toContain('v_pct_ef := greatest(0, least(1, (v_lista_esp - v_mp) / v_lista_esp));');
    expect(m).toContain('v_desc_base := v_desc_base + v_normal * least(r.descuento, r.precio);');
    expect(m).toContain('v_esperado := v_lista_esp - v_desc;');
    expect(m).not.toContain('feria_cerrar(');
  });
  it('0170 one screen: the closing draft is read / saved per feria (ADMIN); a sale carries its note (trimmed, empty = null)', async () => {
    const g = cliente({ sales_session_id: 's' });
    await guardarBorradorCierre(g.client, { sessionId: 's', cambio: 20000, contado: null, devueltos: { p: 3 } });
    expect(g.calls[0]).toEqual({ fn: 'feria_guardar_borrador_cierre', args: { p_session: 's', p_cambio: 20000, p_contado: null, p_devueltos: { p: 3 } } });
    const tablas: Record<string, unknown[]> = { feria_cierre_borrador: [{ cambio: '20000.00', contado: null, devueltos: { p: 3 } }] };
    const q = (t: string) => { const o = { eq: () => o, is: () => o, then: (f: (v: unknown) => unknown) => Promise.resolve({ data: tablas[t], error: null }).then(f) }; return o; };
    expect(await leerBorradorCierre({ from: (t: string) => ({ select: () => q(t) }) } as never, 's')).toEqual({ cambio: 20000, contado: null, devueltos: { p: 3 } });
    tablas.feria_cierre_borrador = [];
    expect(await leerBorradorCierre({ from: (t: string) => ({ select: () => q(t) }) } as never, 's')).toEqual({ cambio: null, contado: null, devueltos: {} });
    const v = cliente({ replayed: false });
    await cargarVenta(v.client, { sessionId: 's', clienteId: 'c', pago: 'CUENTA_CORRIENTE', lineas: [{ producto_id: 'p', cantidad: 60, precio: 5500 }], key: 'k', nota: '  pagó 500 mil  ' });
    expect(v.calls[0].args).toMatchObject({ p_pago: 'CUENTA_CORRIENTE', p_nota: 'pagó 500 mil' });
    expect(TARGET_RPCS as readonly string[]).toContain('feria_guardar_borrador_cierre');
    expect(TARGET_READ_TABLES as readonly string[]).toContain('feria_cierre_borrador');
    expect(errorMessage({ message: 'FERIA_NOTA_LARGA: at most 300 characters' })).toBe('La nota puede tener hasta 300 letras.');
  });
  it('0170 one screen: cambio on top, the closing at the bottom (no separate screen); the sale form like Pedidos, without preloaded prices', () => {
    const a = src('src/features/feria/FeriaAdminV2.tsx');
    expect(a).not.toContain('function CierrePantalla');
    expect(a).not.toContain('feria-cierre-activo');
    expect(a.indexOf('<CambioSeccion d={d} />')).toBeLessThan(a.indexOf('<FeriaPlanilla d={d} admin editable={abierta} />'));
    expect(a.indexOf('<FeriaPlanilla d={d} admin editable={abierta} />')).toBeLessThan(a.indexOf('<CierreSeccion d={d} />'));
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p).not.toContain('usePreciosCliente');
    expect(p).toContain("{ producto_id: i.producto_id, nombre: i.nombre, cantidad: '1', precio: '' }");
    expect(p).toContain('<Plus className="w-4 h-4" /> {i.nombre}');
    expect(p).toContain('¿Cómo pagó?');
    expect(p).toContain('Nota (opcional)');
    expect(p).toContain('Nota: {v.nota}');
  });
  it('0170 migration: closing draft table + ADMIN setter, feria_venta.nota, feria_cargar_venta with p_nota (old identity dropped)', () => {
    const m = src('supabase/target-migrations/0170_feria_descuento_efectivo.sql');
    expect(m).toContain('CREATE TABLE feria_cierre_borrador (');
    expect(m).toContain("CREATE POLICY feria_cierre_borrador_admin_select ON feria_cierre_borrador FOR SELECT TO authenticated USING (current_app_role() = 'ADMIN');");
    expect(m).toContain('DROP FUNCTION feria_cargar_venta(uuid, uuid, text, jsonb, text);');
    expect(m).toContain('p_client_key TEXT DEFAULT NULL, p_nota TEXT DEFAULT NULL)');
    expect(m).toContain("ALTER TABLE feria_venta ADD COLUMN nota TEXT CHECK (nota IS NULL OR (btrim(nota) <> '' AND length(nota) <= 300));");
    expect(m).toContain("'pago', v.pago, 'nota', v.nota,");
  });
});

describe('0171 — descuento por feria, docenas, novedades anulables, modo feria (owner 2026-12-20)', () => {
  it('the per-feria discount goes to feria_guardar_descuento_feria; the item carries it; NOVEDAD can be annulled', async () => {
    const g = cliente({ replayed: false, monto: 800 });
    await guardarDescuentoFeria(g.client, { sessionId: 's', productoId: 'p', monto: 800 });
    expect(g.calls[0]).toEqual({ fn: 'feria_guardar_descuento_feria', args: { p_session: 's', p_producto: 'p', p_monto: 800 } });
    expect(TARGET_RPCS as readonly string[]).toContain('feria_guardar_descuento_feria');
    const d = await feriaDetalle(cliente({ id: 's', fecha: '2026-12-20', lugar: 'Feria', estado: 'OPEN', etiqueta: 'Feria', yo: 'u',
      items: [{ producto_id: 'p', nombre: 'N1', cargado: 5, precio: '7500', descuento_efectivo: '800' }], promos: [], mermas: [], gastos: [], ventas: [], cobros: [],
      novedades: [], clientes: [], categorias: [], cierres: null }).client, 's');
    expect(d.items[0].descuento_efectivo).toBe(800);
    const a = cliente({ ok: true });
    await anularCarga(a.client, { tipo: 'NOVEDAD', id: 7 });
    expect(a.calls[0].args).toEqual({ p_tipo: 'NOVEDAD', p_id: '7' });
  });
  it('the docena counts in docenas, the rest in maples', () => {
    expect(unidad('Docena')).toBe('docenas');
    expect(unidad('Docena', 1)).toBe('docena');
    expect(unidad('N1 - Grande', 2)).toBe('maples');
    expect(unidad('N1 - Grande', 1)).toBe('maple');
    expect(src('src/features/feria/FeriaCargaModal.tsx')).toContain('{unidad(l.nombre)}');
  });
  it('the screen: promos first, big buttons (gasto only admin), one list with filters, undo, quick forms', () => {
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p.indexOf('<h3 className="text-sm font-semibold text-[#6B5D45] uppercase">Promos</h3>')).toBeLessThan(p.indexOf('{acciones.map(([f, texto]) => ('));
    expect(p).toContain("const acciones: [Form, string][] = admin ? [...ACCIONES, ['GASTO', 'Gasto']] : ACCIONES;");
    expect(p).toContain("...(admin ? d.gastos.map((g) => ({");
    expect(p).toContain("{form === 'GASTO' && admin && <GastoModal");
    expect(p).toContain('.sort((a, b) => b.created_at.localeCompare(a.created_at));');
    expect(p).toContain('<BotonAnular tipo="NOVEDAD" id={x.id} que="la novedad" />');
    expect(p).toContain('Guardado ✓ · {hecho.texto}');
    expect(p).toContain('anular.mutate({ tipo: hecho.tipo, id: hecho.id });');
    expect(p).toContain('function ClientePicker');
    expect(p).toContain('Paga todo');
    expect(p).toContain("const MOTIVOS = ['Rotos', 'Sucios'];");
    const a = src('src/features/feria/FeriaAdminV2.tsx');
    expect(a).toContain('descuentoFeria.mutate(');
    expect(a).not.toContain('useDescuentosEfectivo');
  });
  it('the migration: per-feria column, novedad annul columns, ADMIN setter, gastos only for ADMIN in feria_detalle', () => {
    const m = src('supabase/target-migrations/0171_feria_descuento_por_feria_novedades.sql');
    expect(m.match(/CREATE (OR REPLACE )?FUNCTION \w+/g)).toEqual(['CREATE FUNCTION feria_guardar_descuento_feria', 'CREATE OR REPLACE FUNCTION feria_calc',
      'CREATE OR REPLACE FUNCTION feria_anular', 'CREATE OR REPLACE FUNCTION feria_detalle']);
    expect(m).toContain('ADD COLUMN descuento_efectivo NUMERIC(15,2)');
    expect(m).toContain('coalesce(i.descuento_efectivo, de.monto, 0)');
    expect(m).toContain('CHECK ((anulada_at IS NULL) = (anulada_by IS NULL))');
    expect(m).toMatch(/'gastos', CASE WHEN v_role = 'ADMIN' THEN/);
  });
});

describe('feria — categoría de un gasto (owner 2026-12-21)', () => {
  it('only the subcategories a gasto may use; one set that is not valid shows in red', () => {
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p).toContain('function CategoriaGasto');
    expect(p).toContain('.filter((s) => isSelectable(s, grupos.data ?? []))');
    expect(p).toContain('(no sirve para gastos)');
  });
  it('0172: the socios of «Retiro de socios» are offered apart; the closing turns that row into the socio\'s withdrawal', () => {
    const p = src('src/features/feria/FeriaPlanilla.tsx');
    expect(p).toContain('socios(grupos.data ?? [], subs.data ?? [])');
    expect(p).toContain('<optgroup label="Retiro de socios">');
    const m = src('supabase/target-migrations/0172_fiscal_fechas_de_cuotas.sql');
    expect(m).toContain("SELECT gr.kind::TEXT = 'OWNER_WITHDRAWAL' INTO v_retiro");
    expect(m).toContain("p_event_type => 'RETIRO'");
    expect(m).toContain("VALUES (v_id, 'RETIRO', (v_r->>'management_event_id')::UUID");
    expect(m).toContain("WHEN 'RETIRO' THEN ref_uuid IS NOT NULL AND ref_op IS NOT NULL AND monto IS NOT NULL");
    expect(m).toContain('p_compensates_event_id => e.ref_uuid');
  });
});
