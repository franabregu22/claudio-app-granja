import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../target/messages';
import type { CambioCampo } from '../../target/modificaciones';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';
import { useFinancialAccounts } from '../pedidos/useCommercial';
import { useEtiquetas } from './useEtiquetas';
import { useUltimasModificaciones } from './useOperations';
import { useExpenseCategories, useSuppliers } from './useTreasury';
import { useProfileEmails } from './useUnclassified';

const NATURALEZA: Record<string, string> = { OPERATING: 'Operativo', REINVESTMENT: 'Reinversión operativa', INVESTMENT: 'Inversión' };

/**
 * 0175 (owner 2026-12-24): «Últimas modificaciones» at the bottom of Todas las operaciones — so an expense of 15 days ago edited today is
 * not lost among the rows: when, who, what, before → after, and «Ver» shows its row(s) in the table above.
 */
export function UltimasModificaciones({ onIr }: { onIr: (foco: string) => void }) {
  const [abierto, setAbierto] = useState(true);
  const q = useUltimasModificaciones();
  const emails = useProfileEmails();
  const proveedores = useSuppliers();
  const categorias = useExpenseCategories();
  const cuentas = useFinancialAccounts();
  const etiquetas = useEtiquetas();
  const nombres = new Map<string, string>([
    ...(proveedores.data ?? []).map((x): [string, string] => [x.id, x.nombre]),
    ...(categorias.data ?? []).map((x): [string, string] => [x.id, x.nombre]),
    ...(cuentas.data ?? []).map((x): [string, string] => [x.id, x.nombre]),
    ...(etiquetas.data ?? []).map((x): [string, string] => [x.id, x.nombre]),
  ]);
  const valor = (c: CambioCampo, v: unknown): string => (v === null || v === undefined || v === '' ? '—'
    : /amount/.test(c.clave) && !Number.isNaN(Number(v)) ? formatoPesos(Number(v))
    : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatearFechaLocal(v)
    : c.clave === 'nature' ? NATURALEZA[String(v)] ?? String(v)
    : typeof v === 'string' && nombres.has(v) ? nombres.get(v)!
    : typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? '(registro)' : String(v));
  const filas = q.data ?? [];
  return (
    <section className="bg-white rounded-lg border border-[#E4DCC8]">
      <button type="button" onClick={() => setAbierto(!abierto)} aria-expanded={abierto}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-[#2C2419] hover:bg-amber-50 rounded-t-lg">
        {abierto ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />} Últimas modificaciones
        <span className="font-normal text-xs text-[#8A7A5C]">— lo corregido últimamente, aunque sea de otra fecha</span>
      </button>
      {abierto && (q.isLoading ? <p className="px-3 pb-3 text-xs text-gray-500">Cargando…</p>
        : q.error ? <p className="px-3 pb-3 text-xs text-red-700">{errorMessage(q.error)}</p>
        : filas.length === 0 ? <p className="px-3 pb-3 text-xs text-[#8A7A5C]">Todavía no hay modificaciones.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-[#8A7A5C] border-y border-[#E4DCC8]">
                <th className="px-2 py-1 font-medium">Cuándo</th><th className="px-2 py-1 font-medium">Quién</th><th className="px-2 py-1 font-medium">Qué</th>
                <th className="px-2 py-1 font-medium w-full">Cambio</th><th className="px-2 py-1" />
              </tr></thead>
              <tbody>
                {filas.map((m) => (
                  <tr key={m.id} className="border-b border-[#EFE8D6] align-top">
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs text-[#6B5D45]">{new Date(m.at).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs text-[#6B5D45]">{m.by ? emails.data?.get(m.by) ?? 'usuario' : 'sistema'}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap"><b className="text-[#2C2419]">{m.accion}</b><span className="block text-xs text-[#6B5D45] max-w-[16rem] truncate" title={m.que}>{m.que}</span></td>
                    <td className="px-2 py-1.5 text-xs">
                      {m.cambios.length === 0 ? <span className="text-[#8A7A5C]">—</span> : m.cambios.map((c) => (
                        <span key={c.clave} className="block">{c.campo}: {c.antes !== null && c.antes !== undefined ? <>{valor(c, c.antes)} → </> : null}<b>{valor(c, c.despues)}</b></span>
                      ))}
                      {m.nota && <span className="block text-[#8A7A5C]">Motivo: {m.nota}</span>}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      {m.foco ? <button type="button" onClick={() => onIr(m.foco!)} className="text-xs text-[#A8552E] hover:underline">Ver ›</button>
                        : <span className="text-[11px] text-[#8A7A5C]" title="Un cobro anulado no es una fila: su historial está en Cobros de pedidos">En Cobros de pedidos</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
