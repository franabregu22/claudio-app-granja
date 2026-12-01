import { describe, expect, it } from 'vitest';
import { aplicarLectura } from '../../src/features/caja/lecturaFactura';
import type { InvoiceRead } from '../../src/target/invoiceRead';
import type { SupplierRow } from '../../src/target/masters';

const ISSUER = '30500010912';
const base: InvoiceRead = {
  document_type: 'INVOICE_A', number: '0003-00012345', date: '2026-11-20', issuer_name: 'Agro Norte S.A.', issuer_cuit: ISSUER,
  issuer_cuit_source: 'READ', receiver_cuit: '30719089891', receiver_status: 'OWN', total: 1210, net: 1000,
  iva: [{ rate: 21, amount: 210 }], other_taxes: [], issues: [],
};
const PROV: SupplierRow[] = [
  { id: 'p1', nombre: 'Agro Norte', fiscal_id: '30-50001091-2', contacto: null, activo: true },
  { id: 'p2', nombre: 'Otro', fiscal_id: null, contacto: null, activo: true },
];

describe('lectura de factura → Nuevo gasto (backlog #1)', () => {
  it('Factura A a Santo Tomás de un proveedor cargado: proveedor, fecha, número, neto y alícuota; el total lo calcula el form', () => {
    const l = aplicarLectura(base, PROV, '');
    expect(l.proveedorId).toBe('p1');
    expect(l.fecha).toBe('2026-11-20');
    expect(l.comprobante.fiscal.tipo).toBe('INVOICE_A');
    expect(l.comprobante.numero).toBe('0003-00012345');
    expect(l.comprobante.cuitEmisor).toBe('');
    expect(l.facturaA).toEqual({ neto: '1000.00', alicuota: '21', otros: [] });
    expect(l.total).toBeNull();
    expect(l.avisos).toEqual([]);
  });

  it('percepciones como otros impuestos; el total calculado distinto del impreso → aviso', () => {
    const l = aplicarLectura({ ...base, total: 1260, other_taxes: [{ kind: 'PERCEPTION_IIBB', amount: 30 }, { kind: 'PERCEPTION_IVA', amount: 20 }] }, PROV, '');
    expect(l.facturaA?.otros.map((o) => [o.tax_kind, o.importe])).toEqual([['IIBB', '30.00'], ['PERCEPTION', '20.00']]);
    expect(l.avisos).toEqual([]);
    const m = aplicarLectura({ ...base, iva: [{ rate: 21, amount: 211 }], total: 1211 }, PROV, '');
    expect(m.avisos.some((a) => a.includes('no coincide'))).toBe(true);
  });

  it('emisor sin proveedor: Sin proveedor con CUIT y razón social; un proveedor ya elegido se mantiene', () => {
    const l = aplicarLectura({ ...base, issuer_cuit: '20123456786' }, PROV, '');
    expect(l.proveedorId).toBeNull();
    expect(l.comprobante.cuitEmisor).toBe('20-12345678-6');
    expect(l.comprobante.nombreEmisor).toBe('Agro Norte S.A.');
    const k = aplicarLectura({ ...base, issuer_cuit: '20123456786' }, PROV, 'p2');
    expect(k.proveedorId).toBeNull();
    expect(k.comprobante.cuitEmisor).toBe('');
    expect(k.avisos[0]).toContain('no es de ningún proveedor');
  });

  it('Factura A a otro CUIT → «Otro» con el total, sin IVA', () => {
    const l = aplicarLectura({ ...base, receiver_cuit: '20123456786', receiver_status: 'OTHER' }, PROV, '');
    expect(l.comprobante.fiscal.tipo).toBe('OTHER');
    expect(l.facturaA).toBeNull();
    expect(l.total).toBe('1210.00');
    expect(l.avisos[0]).toContain('otro CUIT');
  });

  it('varias alícuotas o receptor ilegible → Factura A con avisos, neto a mano', () => {
    const l = aplicarLectura({ ...base, receiver_status: 'UNKNOWN', receiver_cuit: null, iva: [{ rate: 21, amount: 100 }, { rate: 10.5, amount: 50 }] }, PROV, '');
    expect(l.comprobante.fiscal.tipo).toBe('INVOICE_A');
    expect(l.facturaA?.neto).toBe('');
    expect(l.avisos).toHaveLength(2);
  });

  it('Factura B → su tipo y el total; ticket sin CUIT y sin proveedor → Sin factura con el total', () => {
    const b = aplicarLectura({ ...base, document_type: 'INVOICE_B', net: null, iva: [] }, PROV, '');
    expect([b.comprobante.fiscal.tipo, b.total, b.proveedorId]).toEqual(['INVOICE_B', '1210.00', 'p1']);
    const t = aplicarLectura({ ...base, document_type: 'TICKET', issuer_cuit: null, number: '123', net: null, iva: [] }, PROV, '');
    expect([t.comprobante.fiscal.tipo, t.comprobante.numero, t.total]).toEqual(['', '', '1210.00']);
  });

  it('avisos de la lectura: neto ajustado, CUIT de facturas anteriores, fecha descartada', () => {
    const l = aplicarLectura({ ...base, date: null, issuer_cuit_source: 'HISTORY', issues: ['NETO_AJUSTADO', 'FECHA_DESCARTADA', 'sello ilegible'] }, PROV, '');
    expect(l.fecha).toBeNull();
    expect(l.avisos).toHaveLength(4);
    expect(l.avisos[3]).toBe('Duda de la lectura: sello ilegible');
  });
});
