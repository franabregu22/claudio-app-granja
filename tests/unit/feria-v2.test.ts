import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { TARGET_RPCS } from '../../src/target/db';
import { listOperations } from '../../src/target/operations';
import { cargarVenta, cerrarFeria, feriaDetalle } from '../../src/target/feriaV2';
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

  it('a sale to a client sends its lines and the client key; the closing sends devueltos, contado, fondo and the cash account', async () => {
    const v = cliente({ id: 'x' });
    await cargarVenta(v.client, { sessionId: 's', clienteId: 'c', pago: 'MP', lineas: [{ producto_id: 'p', cantidad: 2, precio: 5000 }], key: 'k' });
    expect(v.calls[0]).toEqual({ fn: 'feria_cargar_venta', args: { p_session: 's', p_cliente: 'c', p_pago: 'MP', p_lineas: [{ producto_id: 'p', cantidad: 2, precio: 5000 }], p_client_key: 'k' } });
    const c = cliente({ esperado: '212000', diferencia: '-9000', productos: [{ producto_id: 'p', merma_pct: '5', publico: '10' }], lineas: [] });
    const r = await cerrarFeria(c.client, { sessionId: 's', devueltos: { p: 3 }, contado: 110000, fondo: 0, cashAccountId: 'cc', idempotencyKey: 'K' });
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
