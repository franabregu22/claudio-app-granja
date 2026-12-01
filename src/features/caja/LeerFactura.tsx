import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { mensajeLectura, readInvoice } from '../../target/invoiceRead';
import type { SupplierRow } from '../../target/masters';
import { aplicarLectura, type LecturaAplicada } from './lecturaFactura';

/**
 * Backlog #1 (owner 2026-11-30): «Leer factura» in Nuevo gasto — sends the chosen photo / PDF to the Edge Function `invoice-read` and
 * pre-fills the form (aplicarLectura). Nothing is saved: the owner reviews and registers the expense as always.
 */
export function LeerFactura({ archivos, proveedores, proveedorActual, onAplicar }: {
  archivos: File[]; proveedores: SupplierRow[]; proveedorActual: string; onAplicar: (l: LecturaAplicada) => void;
}) {
  const archivo = archivos[0] ?? null;
  const [avisos, setAvisos] = useState<string[] | null>(null);
  const leer = useMutation({
    mutationFn: (f: File) => readInvoice(supabase, f),
    onSuccess: (r) => { const l = aplicarLectura(r, proveedores, proveedorActual); setAvisos(l.avisos); onAplicar(l); },
  });
  if (!archivo) return null;
  return (
    <div className="space-y-1 rounded-lg border border-[#E4DCC8] bg-[#FAF6EE] px-2 py-1.5">
      <div className="flex items-center gap-2">
        <button type="button" disabled={leer.isPending} onClick={() => { setAvisos(null); leer.mutate(archivo); }}
          className="rounded bg-amber-600 px-2 py-1 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60">
          {leer.isPending ? 'Leyendo la factura…' : 'Leer factura'}
        </button>
        <span className="text-xs text-[#6B5D45]">
          {archivos.length > 1 ? `Lee «${archivo.name}» (el primer archivo). ` : ''}Completa fecha, número, proveedor e importes.
        </span>
      </div>
      {leer.isError && <p className="text-xs text-red-700" role="alert">{mensajeLectura(leer.error)}</p>}
      {avisos && (
        <div className="text-xs text-[#2C2419] space-y-0.5">
          <p className="font-medium">Datos leídos de la factura: revisalos antes de registrar el gasto.</p>
          {avisos.map((a) => <p key={a} className="text-amber-800">⚠ {a}</p>)}
        </div>
      )}
    </div>
  );
}
