/** 0156 (owner 2026-12-09): a supplier paid with Mercado Pago — loaded now, linked from «Por revisar»; «Por revisar» in plain words. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pagosEsperando, pagosQueCoinciden, type SupplierPaymentMpRow } from '../../src/target/supplierPaymentMp';
import { TARGET_RPCS, TARGET_VIEWS } from '../../src/target/db';

const SRC = (f: string) => readFileSync(resolve(__dirname, '../../src', f), 'utf8');
const P = (o: Partial<SupplierPaymentMpRow>): SupplierPaymentMpRow => ({
  payment_id: 1, supplier_id: 's', supplier_name: 'S', amount: 100, payment_date: '2026-12-09', reason: null, created_at: '', supplier_ledger_id: 9,
  status: 'PENDIENTE_VINCULACION_MP', source_id: null, movement_date: null, linked_at: null, age_days: 0, candidates: [], ...o,
});

describe('pago a proveedor con Mercado Pago (0156)', () => {
  it('an outflow suggests only the waiting payments that list it as a candidate', () => {
    const rows = [P({ payment_id: 1, candidates: [{ source_id: '111', date: '2026-12-09', amount: 100 }] }), P({ payment_id: 2, candidates: [] }),
      P({ payment_id: 3, status: 'VINCULADO', candidates: [{ source_id: '111', date: '2026-12-09', amount: 100 }] })];
    expect(pagosQueCoinciden(rows, '111').map((r) => r.payment_id)).toEqual([1]);
    expect(pagosQueCoinciden(rows, '222')).toEqual([]);
    expect([...pagosEsperando(rows)]).toEqual(['1', '2']);
  });
  it('the RPCs and the view are allowed', () => {
    for (const r of ['register_supplier_payment_mp', 'settle_supplier_payment_mp', 'annul_supplier_payment_mp']) expect(TARGET_RPCS).toContain(r);
    expect(TARGET_VIEWS).toContain('fin_supplier_payment_mp_link');
  });
  it('«Pagar a proveedor» with Mercado Pago asks amount and date, never a movement', () => {
    const c = SRC('features/caja/CuentasAPagar.tsx');
    expect(c).toContain("const puede = (esMp ? !esInstrumento && Number(monto) > 0 && fecha !== ''");
    expect(c).toContain('{!(esMp && esInstrumento) && <>');
    expect(c).toContain('La deuda baja ahora.');
  });
  it('«Por revisar» offers «Es el pago que ya cargaste a …» and confirms it with settle_supplier_payment_mp', () => {
    const b = SRC('features/caja/BandejaPendientesMp.tsx');
    expect(b).toContain('pagos={pagosQueCoinciden(pagosMp.data ?? [], r.source_id)}');
    expect(b).toContain('titulo: `Es el pago que ya cargaste a ${p.supplier_name}');
    expect(b).toContain("accion = () => vincularPago.mutateAsync({ paymentId: o.pago.payment_id, sourceId: r.source_id, idempotencyKey: `SUPPLIER-MP-${clave}` });");
    expect(SRC('features/caja/EsperandoMp.tsx')).toContain('anular.mutate({ paymentId: p.payment_id');
  });
  it('the supplier account marks a payment still waiting for its movement', () => {
    expect(SRC('features/caja/FichaProveedor.tsx')).toContain("m.source_entity_type === 'supplier_payment_mp' && m.source_entity_id && esperando.has(m.source_entity_id)");
  });
  it('plain words: no «clasificar» in the titles of «Por revisar»', () => {
    const pr = SRC('features/caja/PorResolver.tsx');
    expect(pr).toContain('>Por revisar</p>');
    expect(pr).not.toMatch(/titulo: '[^']*clasificar/i);
    expect(SRC('features/caja/BandejaPendientesMp.tsx')).toContain('Salió plata de Mercado Pago: ¿qué fue?');
  });
});
