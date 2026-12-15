import { describe, expect, it } from 'vitest';
import { contactChanges, describeSupplierEvent, whatsappUrl, type SupplierContactRow } from '../../src/target/suppliers';
import { DIRECT_WRITES, TARGET_READ_TABLES } from '../../src/target/db';

const stored: SupplierContactRow[] = [
  { id: 'a', supplier_id: 's', nombre: 'Juan', rol: 'Vendedor', telefono: '351 555 1234' },
  { id: 'b', supplier_id: 's', nombre: 'Ana', rol: null, telefono: null },
];

describe('0163 proveedores', () => {
  it('contactChanges: new, changed and removed contacts; blank rows and unchanged ones ignored', () => {
    const r = contactChanges(stored, [
      { id: 'a', nombre: 'Juan', rol: 'Vendedor', telefono: '351 999 0000' },
      { id: null, nombre: 'Pedro', rol: 'Técnico', telefono: '' },
      { id: null, nombre: '  ', rol: '', telefono: '' },
    ]);
    expect(r.insert.map((c) => c.nombre)).toEqual(['Pedro']);
    expect(r.update.map((c) => c.id)).toEqual(['a']);
    expect(r.remove.map((c) => c.id)).toEqual(['b']);
    expect(contactChanges(stored, [{ id: 'a', nombre: ' Juan ', rol: 'Vendedor', telefono: '351 555 1234' }, { id: 'b', nombre: 'Ana', rol: '', telefono: '' }]))
      .toEqual({ insert: [], update: [], remove: [] });
  });
  it('whatsappUrl: Argentine mobile with 549; 54 kept; leading 0 dropped; too short → null', () => {
    expect(whatsappUrl('351 555-1234')).toBe('https://wa.me/5493515551234');
    expect(whatsappUrl('0351 5551234')).toBe('https://wa.me/5493515551234');
    expect(whatsappUrl('+54 9 351 555 1234')).toBe('https://wa.me/5493515551234');
    expect(whatsappUrl('123')).toBeNull();
    expect(whatsappUrl(null)).toBeNull();
  });
  it('describeSupplierEvent: what changed, in words', () => {
    expect(describeSupplierEvent({ entity_type: 'suppliers', action: 'UPDATE', before_values: { fiscal_id: null, rubro: 'A', activo: true }, after_values: { fiscal_id: '30-1', rubro: 'A', activo: false } }))
      .toEqual(['CUIT: — → 30-1', 'Desactivado']);
    expect(describeSupplierEvent({ entity_type: 'supplier_contact', action: 'CREATE', before_values: null, after_values: { nombre: 'Juan', rol: 'Vendedor', telefono: '351' } }))
      .toEqual(['Agregó contacto Juan · Vendedor · 351']);
    expect(describeSupplierEvent({ entity_type: 'supplier_contact', action: 'UPDATE', before_values: { nombre: 'Juan', telefono: '1' }, after_values: { nombre: 'Juan', telefono: '2' } }))
      .toEqual(['Contacto Juan: teléfono 1 → 2']);
    expect(describeSupplierEvent({ entity_type: 'supplier_contact', action: 'DELETE', before_values: { nombre: 'Ana' }, after_values: null })).toEqual(['Quitó contacto Ana']);
  });
  it('supplier_contact is readable and writable (insert / update / delete) only through the allowlists', () => {
    expect(TARGET_READ_TABLES).toContain('supplier_contact');
    expect(DIRECT_WRITES.supplier_contact).toEqual(['insert', 'update', 'delete']);
  });
});
