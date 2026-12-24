/**
 * 0175 (owner 2026-12-24): «Últimas modificaciones» under Todas las operaciones — the latest corrections of what was already recorded (an
 * expense rectified or its paid date / amount changed, a payment reversed or its date changed, a collection rectified or annulled, a tag,
 * a comment), newest first: what changed, when, who, before → after, and the row to go to. Read from audit_events (ADMIN, read-only).
 * The steps of one correction made in one transaction (edit_paid_expense: reverse + rectify + pay) show as that one correction.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readTable } from './db';

export interface AuditoriaEvento {
  id: number; entity_type: string; entity_id: string; action: string;
  before_values: Record<string, unknown> | null; after_values: Record<string, unknown> | null;
  reason: string | null; performed_by: string | null; performed_at: string;
}
export interface CambioCampo { campo: string; clave: string; antes: unknown; despues: unknown }
export interface Modificacion {
  id: number; at: string; by: string | null; accion: string; que: string; cambios: CambioCampo[];
  /** The fin_operation_list focus of the row(s) it changed (COMPRA:<root>, COBRO:<collection>, OP:<id>); null = no row (an annulled collection). */
  foco: string | null;
  nota?: string;
}

/** The corrections shown, by entity: [entity_type, action, label]. */
const ACCIONES: [string, string, string][] = [
  ['purchases', 'RECTIFY_DETAILS', 'Gasto corregido'],
  ['purchases', 'EDIT_PAID_EXPENSE', 'Gasto pagado corregido'],
  ['purchases', 'CHANGE_PAYMENT_DATE', 'Fecha de pago cambiada'],
  ['purchases', 'REVERSE_PAYMENT', 'Pago revertido'],
  ['purchases', 'ANNUL_EXPENSE', 'Gasto anulado'],
  ['purchases', 'SET_PLAN_ITEM_AMOUNT', 'Importe de cuota cambiado'],
  ['purchases', 'SET_NOTE', 'Comentario'],
  ['purchase_tag', 'SET', 'Etiqueta puesta'],
  ['purchase_tag', 'CHANGE', 'Etiqueta cambiada'],
  ['purchase_tag', 'REMOVE', 'Etiqueta quitada'],
  ['collection_reversal', 'RECTIFY_COLLECTION', 'Cobro rectificado'],
  ['collection_reversal', 'ANNUL_COLLECTION', 'Cobro anulado'],
  ['financial_operation', 'SET_NOTE', 'Comentario'],
];
export const ACCIONES_MODIFICACION = [...new Set(ACCIONES.map(([, a]) => a))];
const etiquetaDe = (e: Pick<AuditoriaEvento, 'entity_type' | 'action'>) => ACCIONES.find(([t, a]) => t === e.entity_type && a === e.action)?.[2] ?? null;

/** The fields compared, as the owner reads them. */
const CAMPOS: [string, string][] = [
  ['economic_date', 'Fecha gasto'], ['payment_date', 'Fecha pago'], ['effective_date', 'Fecha pago'], ['amount_total', 'Importe'],
  ['concept', 'Concepto'], ['expense_category_id', 'Subcategoría'], ['nature', 'Naturaleza'], ['supplier_id', 'Proveedor'],
  ['supplier_invoice_number', 'Nº de factura'], ['nota', 'Comentario'], ['amount', 'Importe'],
];

const str = (v: unknown) => (typeof v === 'string' ? v : null);

function cambiosDe(e: AuditoriaEvento): CambioCampo[] {
  const a = e.before_values ?? {}; const d = e.after_values ?? {};
  if (e.action === 'RECTIFY_COLLECTION') {
    const out: CambioCampo[] = [];
    if (Number(d.amount) !== Number(d.new_amount)) out.push({ campo: 'Importe', clave: 'amount', antes: d.amount, despues: d.new_amount });
    if (d.new_effective_date) out.push({ campo: 'Fecha', clave: 'effective_date', antes: null, despues: d.new_effective_date });
    if (d.new_account_id) out.push({ campo: 'Cuenta', clave: 'account_id', antes: null, despues: d.new_account_id });
    return out;
  }
  if (e.action === 'ANNUL_COLLECTION') return d.amount !== undefined ? [{ campo: 'Importe', clave: 'amount', antes: d.amount, despues: null }] : [];
  if (e.entity_type === 'purchase_tag') return [{ campo: 'Etiqueta', clave: 'project_id', antes: a.project_id ?? null, despues: d.project_id ?? null }];
  return CAMPOS.filter(([k]) => k in d && JSON.stringify(a[k] ?? null) !== JSON.stringify(d[k] ?? null))
    .filter(([k], i, xs) => !(k === 'amount' && xs.some(([x]) => x === 'amount_total')))
    .map(([k, campo]) => ({ campo, clave: k, antes: k in a ? a[k] : null, despues: d[k] }));
}

function focoDe(e: AuditoriaEvento): string | null {
  const d = e.after_values ?? {};
  if (e.entity_type === 'purchases' || e.entity_type === 'purchase_tag') return `COMPRA:${str(d.root_id) ?? e.entity_id}`;
  if (e.action === 'RECTIFY_COLLECTION') return str(d.replacement_collection_id) ? `COBRO:${str(d.replacement_collection_id)}` : null;
  if (e.entity_type === 'financial_operation') return `OP:${e.entity_id}`;
  return null;
}

/** Pure: the audited events → the list shown (newest first). One transaction's steps of a paid-expense edit / payment-date change: that one. */
export function resumirModificaciones(eventos: readonly AuditoriaEvento[]): Modificacion[] {
  const tx = (e: AuditoriaEvento) => `${e.performed_at}|${e.performed_by ?? ''}`;
  const principales = new Set(eventos.filter((e) => e.action === 'EDIT_PAID_EXPENSE' || e.action === 'CHANGE_PAYMENT_DATE').map(tx));
  return eventos
    .filter((e) => etiquetaDe(e) !== null)
    .filter((e) => !(principales.has(tx(e)) && (e.action === 'REVERSE_PAYMENT' || e.action === 'RECTIFY_DETAILS')))
    .sort((x, y) => (x.performed_at === y.performed_at ? y.id - x.id : x.performed_at < y.performed_at ? 1 : -1))
    .map((e) => {
      const d = e.after_values ?? {}; const a = e.before_values ?? {};
      const concepto = str(d.concept) ?? str(a.concept);
      const que = e.entity_type === 'collection_reversal' ? 'Cobro' : e.entity_type === 'financial_operation' ? 'Operación' : concepto ?? 'Gasto';
      return { id: e.id, at: e.performed_at, by: e.performed_by, accion: etiquetaDe(e)!, que, cambios: cambiosDe(e), foco: focoDe(e),
        nota: e.reason && e.reason !== 'Edición en la tabla' && e.action !== 'SET_NOTE' ? e.reason : undefined };
    });
}

export async function listUltimasModificaciones(client: SupabaseClient, limite = 30): Promise<Modificacion[]> {
  const rows = await readTable<AuditoriaEvento>(client, 'audit_events',
    (q) => q.in('entity_type', [...new Set(ACCIONES.map(([t]) => t))]).in('action', ACCIONES_MODIFICACION)
      .order('performed_at', { ascending: false }).order('id', { ascending: false }).limit(limite * 3),
    'id, entity_type, entity_id, action, before_values, after_values, reason, performed_by, performed_at');
  return resumirModificaciones(rows.map((r) => ({ ...r, id: Number(r.id) }))).slice(0, limite);
}
