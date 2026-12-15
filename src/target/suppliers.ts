/**
 * 0163 (owner 2026-12-15) — Proveedores: rubro («proveedor de qué», texto libre), varios contactos (nombre, rol, teléfono) e
 * historial. Supplier and contact rows are written directly (ADMIN RLS, like every master); the database trigger supplier_audit()
 * records every real change in audit_events, which is what «Historial» reads (nothing is recorded by the screen).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readTable, writeTable } from './db';

export interface SupplierContactRow { id: string; supplier_id: string; nombre: string; rol: string | null; telefono: string | null }
/** A contact being edited: id null = new. */
export interface ContactDraft { id: string | null; nombre: string; rol: string; telefono: string }

/** The roles offered (owner: «lista con Otro libre»); any other text is kept as typed. */
export const CONTACT_ROLES = ['Vendedor', 'Administración / Cobranzas', 'Logística / Entregas', 'Técnico', 'Propietario / Gerente'] as const;

const t = (s: string | null | undefined) => (s ?? '').trim();
const orNull = (s: string | null | undefined) => (t(s) === '' ? null : t(s));

export function listSupplierContacts(client: SupabaseClient): Promise<SupplierContactRow[]> {
  return readTable<SupplierContactRow>(client, 'supplier_contact', (q) => q.order('nombre'), 'id, supplier_id, nombre, rol, telefono');
}

/** What saving `drafts` does to the stored contacts of one supplier: new ones, changed ones, removed ones (blank rows ignored). */
export function contactChanges(stored: readonly SupplierContactRow[], drafts: readonly ContactDraft[]) {
  const kept = drafts.filter((d) => t(d.nombre) !== '');
  const byId = new Map(stored.map((c) => [c.id, c]));
  const insert = kept.filter((d) => d.id === null || !byId.has(d.id));
  const update = kept.filter((d) => {
    const c = d.id ? byId.get(d.id) : undefined;
    return c !== undefined && (t(c.nombre) !== t(d.nombre) || orNull(c.rol) !== orNull(d.rol) || orNull(c.telefono) !== orNull(d.telefono));
  });
  const keptIds = new Set(kept.map((d) => d.id));
  const remove = stored.filter((c) => !keptIds.has(c.id));
  return { insert, update, remove };
}

/** Applies contactChanges (each write audited by the database). */
export async function saveSupplierContacts(client: SupabaseClient, supplierId: string, stored: readonly SupplierContactRow[], drafts: readonly ContactDraft[]) {
  const { insert, update, remove } = contactChanges(stored, drafts);
  const values = (d: ContactDraft) => ({ nombre: t(d.nombre), rol: orNull(d.rol), telefono: orNull(d.telefono) });
  for (const c of remove) await writeTable(client, 'supplier_contact', 'delete', null, { id: c.id });
  for (const d of update) await writeTable(client, 'supplier_contact', 'update', { ...values(d), updated_at: new Date().toISOString() }, { id: d.id as string });
  if (insert.length > 0) await writeTable(client, 'supplier_contact', 'insert', insert.map((d) => ({ supplier_id: supplierId, ...values(d) })));
}

/** WhatsApp link of an Argentine phone: digits; with 54 kept, else the leading 0 dropped and 549 (mobile) added. null without digits. */
export function whatsappUrl(telefono: string | null | undefined): string | null {
  const d = (telefono ?? '').replace(/\D/g, '');
  if (d.length < 6) return null;
  return `https://wa.me/${d.startsWith('54') ? d : `549${d.replace(/^0/, '')}`}`;
}

// ── history ──────────────────────────────────────────────────────────────────

interface AuditRow {
  id: number; entity_type: 'suppliers' | 'supplier_contact'; action: 'CREATE' | 'UPDATE' | 'DELETE';
  before_values: Record<string, unknown> | null; after_values: Record<string, unknown> | null; performed_by: string | null; performed_at: string;
}
export interface SupplierHistoryItem { id: number; at: string; by: string | null; lines: string[] }

const SUPPLIER_FIELDS: [string, string][] = [['nombre', 'Nombre'], ['fiscal_id', 'CUIT'], ['rubro', 'Rubro'], ['contacto', 'Contacto']];
const CONTACT_FIELDS: [string, string][] = [['nombre', 'nombre'], ['rol', 'rol'], ['telefono', 'teléfono']];
const val = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));
const contactText = (v: Record<string, unknown> | null) => [v?.nombre, v?.rol, v?.telefono].filter((x) => x !== null && x !== undefined && x !== '').join(' · ');

/** One audit row in words («CUIT: — → 30-…», «Agregó contacto Juan · Vendedor · 351…»). */
export function describeSupplierEvent(e: Pick<AuditRow, 'entity_type' | 'action' | 'before_values' | 'after_values'>): string[] {
  const b = e.before_values ?? {}; const a = e.after_values ?? {};
  if (e.entity_type === 'suppliers') {
    if (e.action === 'CREATE') return [`Alta del proveedor${a.rubro ? ` · rubro ${val(a.rubro)}` : ''}${a.fiscal_id ? ` · CUIT ${val(a.fiscal_id)}` : ''}`];
    const lines = SUPPLIER_FIELDS.filter(([k]) => val(b[k]) !== val(a[k])).map(([k, l]) => `${l}: ${val(b[k])} → ${val(a[k])}`);
    if (b.activo !== a.activo) lines.push(a.activo ? 'Activado' : 'Desactivado');
    return lines.length > 0 ? lines : ['Actualizado'];
  }
  if (e.action === 'CREATE') return [`Agregó contacto ${contactText(e.after_values)}`];
  if (e.action === 'DELETE') return [`Quitó contacto ${contactText(e.before_values)}`];
  const cambios = CONTACT_FIELDS.filter(([k]) => val(b[k]) !== val(a[k])).map(([k, l]) => `${l} ${val(b[k])} → ${val(a[k])}`);
  return [`Contacto ${val(b.nombre)}: ${cambios.join(', ') || 'actualizado'}`];
}

/** Every recorded change of one supplier and of its contacts, newest first. */
export async function listSupplierHistory(client: SupabaseClient, supplierId: string): Promise<SupplierHistoryItem[]> {
  const cols = 'id, entity_type, action, before_values, after_values, performed_by, performed_at';
  const [own, contacts] = await Promise.all([
    readTable<AuditRow>(client, 'audit_events', (q) => q.eq('entity_type', 'suppliers').eq('entity_id', supplierId), cols),
    readTable<AuditRow>(client, 'audit_events', (q) => q.eq('entity_type', 'supplier_contact')
      .or(`after_values->>supplier_id.eq.${supplierId},before_values->>supplier_id.eq.${supplierId}`), cols),
  ]);
  return [...own, ...contacts].sort((x, y) => y.id - x.id)
    .map((e) => ({ id: e.id, at: e.performed_at, by: e.performed_by, lines: describeSupplierEvent(e) }));
}
