import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { momentoEntrega } from '../../src/features/pedidos/helpers';

// owner 2026-12-15: «Entregar» asks for the delivery date (today by default; the sale date of the income statement)
describe('fecha de entrega', () => {
  it('hoy usa el momento actual; otro día, el mediodía de Argentina de ese día', () => {
    const ahora = new Date('2026-12-15T18:00:00Z');
    expect(momentoEntrega('2026-12-15', '2026-12-15', ahora)).toBe('2026-12-15T18:00:00.000Z');
    expect(momentoEntrega('2026-12-12', '2026-12-15', ahora)).toBe('2026-12-12T12:00:00-03:00');
  });
  it('el botón Entregar abre el modal con la fecha y la manda a deliver_order', () => {
    const app = readFileSync('src/features/pedidos/PedidosApp.tsx', 'utf8');
    expect(app).not.toMatch(/m\.deliver\.mutate\(p\.id\)/);
    expect(app).toMatch(/setEntregar\(p\)/);
    const modal = readFileSync('src/features/pedidos/EntregarPedido.tsx', 'utf8');
    expect(modal).toMatch(/useState\(hoy\)/);
    expect(modal).toMatch(/max=\{hoy\}/);
    const hook = readFileSync('src/features/pedidos/useCommercial.ts', 'utf8');
    expect(hook).toMatch(/deliverOrder\(supabase, v\.orderId, v\.deliveredAt\)/);
  });
});
