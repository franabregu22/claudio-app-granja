import { useState } from 'react';
import { ChevronDown, History, MessageCircle, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import type { SupplierRow } from '../../target/masters';
import { errorMessage } from '../../target/messages';
import {
  CONTACT_ROLES, listSupplierContacts, listSupplierHistory, saveSupplierContacts, whatsappUrl, type ContactDraft, type SupplierContactRow,
} from '../../target/suppliers';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { useMasterList, useMasterMutations } from './useMasters';
import { useProfileDisplayNames } from '../pedidos/useCommercial';
import { RESPONSABLE_NO_DISPONIBLE } from '../../target/masters';

/**
 * Proveedores (0163, owner 2026-12-15): CUIT, rubro («proveedor de qué», with the rubros already used as suggestions) and several
 * contacts (nombre, rol, teléfono — call / WhatsApp). Search and rubro filter. Every change is recorded by the database
 * (supplier_audit → audit_events) and shown in «Historial». Suppliers are never deleted: «Desactivar».
 */
const CONTACTS_KEY = ['master', 'supplier_contact'];
const OTRO = '__otro__';
const fechaHora = (iso: string) => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function useContacts() {
  return useQuery({ queryKey: CONTACTS_KEY, queryFn: () => listSupplierContacts(supabase) });
}

type Form = { nombre: string; fiscal_id: string; rubro: string; contactos: ContactDraft[] };

function RolInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const enLista = value === '' || (CONTACT_ROLES as readonly string[]).includes(value);
  const [otro, setOtro] = useState(!enLista);
  return (
    <div className="flex gap-1">
      <select aria-label="Rol" value={otro ? OTRO : value} className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full"
        onChange={(e) => { if (e.target.value === OTRO) { setOtro(true); onChange(''); } else { setOtro(false); onChange(e.target.value); } }}>
        <option value="">Rol…</option>
        {CONTACT_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        <option value={OTRO}>Otro…</option>
      </select>
      {otro && <input aria-label="Otro rol" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Rol" className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full" />}
    </div>
  );
}

function ProveedorModal({ proveedor, contactos, rubros, onClose }: {
  proveedor: SupplierRow | null; contactos: SupplierContactRow[]; rubros: string[]; onClose: () => void;
}) {
  const qc = useQueryClient();
  const { create, update } = useMasterMutations('suppliers');
  const [form, setForm] = useState<Form>(() => ({
    nombre: proveedor?.nombre ?? '', fiscal_id: proveedor?.fiscal_id ?? '', rubro: proveedor?.rubro ?? '',
    contactos: contactos.length > 0 ? contactos.map((c) => ({ id: c.id, nombre: c.nombre, rol: c.rol ?? '', telefono: c.telefono ?? '' }))
      : [{ id: null, nombre: '', rol: '', telefono: '' }],
  }));
  const guardar = useMutation({
    mutationFn: async () => {
      const values = { nombre: form.nombre, fiscal_id: form.fiscal_id, rubro: form.rubro };
      const row = proveedor
        ? await update.mutateAsync({ id: proveedor.id, values })
        : await create.mutateAsync(values);
      await saveSupplierContacts(supabase, proveedor?.id ?? (row as SupplierRow).id, contactos, form.contactos);
    },
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: CONTACTS_KEY }), qc.invalidateQueries({ queryKey: ['master', 'suppliers'] }),
      qc.invalidateQueries({ queryKey: ['supplier-history'] })]),
    onSuccess: onClose,
  });
  const setContacto = (i: number, cambio: Partial<ContactDraft>) =>
    setForm({ ...form, contactos: form.contactos.map((c, j) => (j === i ? { ...c, ...cambio } : c)) });

  return (
    <Modal titulo={proveedor ? `Editar — ${proveedor.nombre}` : 'Nuevo proveedor'} onClose={onClose} textoGuardar="Guardar"
      puedeGuardar={form.nombre.trim() !== ''} guardando={guardar.isPending} error={guardar.error} onSubmit={() => guardar.mutate()}>
      <label className={etiqueta}>Nombre<input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} className={campo} /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className={etiqueta}>CUIT<input value={form.fiscal_id} onChange={(e) => setForm({ ...form, fiscal_id: e.target.value })} placeholder="30-12345678-9" className={campo} /></label>
        <label className={etiqueta}>Rubro (proveedor de qué)
          <input list="rubros-proveedores" value={form.rubro} onChange={(e) => setForm({ ...form, rubro: e.target.value })} placeholder="Ej. Alimento" className={campo} />
        </label>
        <datalist id="rubros-proveedores">{rubros.map((r) => <option key={r} value={r} />)}</datalist>
      </div>
      <div>
        <p className={etiqueta}>Contactos</p>
        <div className="space-y-2 mt-1">
          {form.contactos.map((c, i) => (
            <div key={c.id ?? `n${i}`} className="border border-[#E4DCC8] rounded-lg p-2 space-y-1 bg-stone-50">
              <div className="flex gap-1">
                <input aria-label="Nombre del contacto" value={c.nombre} onChange={(e) => setContacto(i, { nombre: e.target.value })} placeholder="Nombre" className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full" />
                <button type="button" title="Quitar contacto" onClick={() => setForm({ ...form, contactos: form.contactos.filter((_, j) => j !== i) })} className="text-gray-400 hover:text-red-600 px-1"><Trash2 size={16} /></button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <RolInput value={c.rol} onChange={(v) => setContacto(i, { rol: v })} />
                <input aria-label="Teléfono" inputMode="tel" value={c.telefono} onChange={(e) => setContacto(i, { telefono: e.target.value })} placeholder="Teléfono" className="border border-gray-300 rounded px-2 py-1.5 text-sm w-full" />
              </div>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setForm({ ...form, contactos: [...form.contactos, { id: null, nombre: '', rol: '', telefono: '' }] })}
          className="mt-2 text-sm text-amber-800 flex items-center gap-1"><Plus size={14} /> Agregar contacto</button>
        <p className="text-xs text-gray-500 mt-1">Teléfono con característica, sin 0 ni 15 (ej. 351 555 1234), para que funcione WhatsApp.</p>
      </div>
    </Modal>
  );
}

function Historial({ proveedor, onClose }: { proveedor: SupplierRow; onClose: () => void }) {
  const h = useQuery({ queryKey: ['supplier-history', proveedor.id], queryFn: () => listSupplierHistory(supabase, proveedor.id) });
  const nombres = useProfileDisplayNames().data ?? new Map<string, string>();
  return (
    <Modal titulo={`Historial — ${proveedor.nombre}`} onClose={onClose} textoGuardar="Cerrar" puedeGuardar guardando={false} onSubmit={onClose}>
      {h.isLoading ? <p className="text-sm text-gray-500">Cargando…</p> : h.error ? <p className="text-sm text-red-700">{errorMessage(h.error)}</p>
        : (h.data ?? []).length === 0 ? <p className="text-sm text-gray-500">Sin cambios registrados todavía (se registran desde esta versión).</p> : (
          <ul className="space-y-2 max-h-96 overflow-y-auto">
            {(h.data ?? []).map((e) => (
              <li key={e.id} className="text-sm border-b border-[#EFE8D6] pb-1">
                <p className="text-xs text-[#8A7A5C]">{fechaHora(e.at)} · {(e.by && nombres.get(e.by)) || RESPONSABLE_NO_DISPONIBLE}</p>
                {e.lines.map((l) => <p key={l} className="text-gray-800">{l}</p>)}
              </li>
            ))}
          </ul>
        )}
    </Modal>
  );
}

function Contactos({ contactos }: { contactos: SupplierContactRow[] }) {
  if (contactos.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {contactos.map((c) => {
        const wa = whatsappUrl(c.telefono);
        return (
          <li key={c.id} className="text-xs text-gray-700 flex flex-wrap items-center gap-x-2">
            <span className="font-medium">{c.nombre}</span>
            {c.rol && <span className="text-gray-500">{c.rol}</span>}
            {c.telefono && <a href={`tel:${c.telefono.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-0.5 text-amber-800 hover:underline"><Phone size={12} />{c.telefono}</a>}
            {wa && <a href={wa} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-green-700 hover:underline"><MessageCircle size={12} />WhatsApp</a>}
          </li>
        );
      })}
    </ul>
  );
}

export function ProveedoresAdmin() {
  const lista = useMasterList<SupplierRow>('suppliers');
  const contactos = useContacts();
  const { update } = useMasterMutations('suppliers');
  const [buscar, setBuscar] = useState('');
  const [rubro, setRubro] = useState('');
  const [editando, setEditando] = useState<SupplierRow | 'nuevo' | null>(null);
  const [historial, setHistorial] = useState<SupplierRow | null>(null);
  const [open, setOpen] = useState({ active: true, inactive: false });

  if (lista.isLoading || contactos.isLoading) return <p className="p-6 text-gray-500">Cargando proveedores…</p>;
  const error = lista.error ?? contactos.error;
  if (error) return <div className="m-6 p-4 bg-red-50 border border-red-200 rounded text-sm text-red-700">{errorMessage(error)}</div>;

  const todos = lista.data ?? [];
  const porProveedor = (id: string) => (contactos.data ?? []).filter((c) => c.supplier_id === id);
  const rubros = [...new Set(todos.map((p) => p.rubro?.trim()).filter((r): r is string => !!r))].sort((a, b) => a.localeCompare(b));
  const q = buscar.trim().toLowerCase();
  const visibles = todos.filter((p) => (rubro === '' || p.rubro === rubro)
    && (q === '' || [p.nombre, p.fiscal_id, p.rubro, ...porProveedor(p.id).flatMap((c) => [c.nombre, c.rol, c.telefono])]
      .some((x) => (x ?? '').toLowerCase().includes(q))));
  const grupos = [
    { id: 'active' as const, label: 'Activos', rows: visibles.filter((p) => p.activo), tone: 'bg-green-100 hover:bg-green-200 text-green-900' },
    { id: 'inactive' as const, label: 'Inactivos', rows: visibles.filter((p) => !p.activo), tone: 'bg-gray-100 hover:bg-gray-200 text-gray-900' },
  ];

  return (
    <div className="p-6 space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <input aria-label="Buscar proveedor" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar por nombre, CUIT, rubro o contacto"
          className="border border-gray-300 rounded px-3 py-2 text-sm flex-1 min-w-[12rem]" />
        <select aria-label="Rubro" value={rubro} onChange={(e) => setRubro(e.target.value)} className="border border-gray-300 rounded px-2 py-2 text-sm">
          <option value="">Todos los rubros</option>
          {rubros.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button onClick={() => setEditando('nuevo')} className="bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded font-medium text-sm flex items-center gap-1">
          <Plus size={16} /> Nuevo proveedor
        </button>
      </div>
      {update.error && <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700">{errorMessage(update.error)}</div>}

      {grupos.map((g) => (
        <div key={g.id}>
          <button onClick={() => setOpen({ ...open, [g.id]: !open[g.id] })} className={`w-full flex items-center gap-2 p-4 rounded-lg font-semibold transition ${g.tone}`}>
            <ChevronDown size={20} className={`transition ${open[g.id] ? 'rotate-180' : ''}`} />
            {g.label} ({g.rows.length})
          </button>
          {open[g.id] && (
            <div className="mt-2 space-y-2">
              {g.rows.length === 0 ? <p className="text-gray-500 text-sm p-4">Sin proveedores</p> : g.rows.map((p) => (
                <div key={p.id} className={`bg-white rounded border border-gray-200 p-4 flex items-start justify-between gap-2 ${p.activo ? '' : 'opacity-75'}`}>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-800">
                      {p.nombre}
                      {p.rubro && <span className="ml-2 text-xs font-normal bg-amber-50 border border-amber-200 text-amber-900 px-2 py-0.5 rounded">{p.rubro}</span>}
                    </p>
                    {p.fiscal_id && <p className="text-xs text-gray-500">CUIT {p.fiscal_id}</p>}
                    <Contactos contactos={porProveedor(p.id)} />
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => setHistorial(p)} className="text-gray-500 hover:text-gray-700 p-1" title="Historial"><History size={16} /></button>
                    <button onClick={() => setEditando(p)} className="text-gray-500 hover:text-gray-700 p-1" title="Editar"><Pencil size={16} /></button>
                    <button onClick={() => update.mutate({ id: p.id, values: { activo: !p.activo } })} disabled={update.isPending}
                      className={`font-medium text-sm px-2 py-1 ${p.activo ? 'text-red-500 hover:text-red-700' : 'text-green-600 hover:text-green-700'}`}>
                      {p.activo ? 'Desactivar' : 'Activar'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {editando && (
        <ProveedorModal proveedor={editando === 'nuevo' ? null : editando} rubros={rubros}
          contactos={editando === 'nuevo' ? [] : porProveedor(editando.id)} onClose={() => setEditando(null)} />
      )}
      {historial && <Historial proveedor={historial} onClose={() => setHistorial(null)} />}
    </div>
  );
}
