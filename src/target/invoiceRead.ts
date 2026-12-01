/**
 * Backlog #1 (owner 2026-11-30) — invoice auto-read for «Nuevo gasto». Transport only: the Edge Function `invoice-read` reads the
 * file with the AI and validates it (supabase/functions/_shared/invoice-read.ts); nothing is written. The reading only pre-fills the
 * form, which the owner reviews and saves as always.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { TargetDbError } from './db';

export const READ_FUNCTION = 'invoice-read';
export const READ_MAX_BYTES = 10 * 1024 * 1024;

export type ReadDocType = 'INVOICE_A' | 'INVOICE_B' | 'INVOICE_C' | 'INVOICE_M' | 'TICKET' | 'RECEIPT' | 'OTHER';
export type ReadTaxKind = 'PERCEPTION_IVA' | 'PERCEPTION_IIBB' | 'IIBB' | 'OTHER';
/** The validated reading (the Edge Function's `read`). */
export interface InvoiceRead {
  document_type: ReadDocType;
  number: string | null;
  date: string | null;
  issuer_name: string | null;
  issuer_cuit: string | null;
  issuer_cuit_source: 'READ' | 'HISTORY' | null;
  receiver_cuit: string | null;
  receiver_status: 'OWN' | 'OTHER' | 'UNKNOWN';
  total: number;
  net: number | null;
  iva: { rate: number; amount: number }[];
  other_taxes: { kind: ReadTaxKind; amount: number }[];
  issues: string[];
}

const MENSAJES: Record<string, string> = {
  UNREADABLE: 'No pude leer el importe total de la factura. Probá con una foto más nítida o el PDF, o cargala a mano.',
  READ_NOT_CONFIGURED: 'La lectura automática todavía no está configurada (falta la clave de OpenAI en Supabase).',
  READ_FAILED: 'No se pudo leer la factura en este momento. Probá de nuevo o cargala a mano.',
  READ_UNREACHABLE: 'No se pudo conectar con la lectura de facturas. Revisá la conexión y probá de nuevo.',
  ADMIN_REQUIRED: 'Solo un administrador puede usar la lectura automática.',
  USER_NOT_FOUND_OR_INACTIVE: 'Tu usuario no está activo.',
  NOT_AUTHENTICATED: 'Tu sesión venció: volvé a ingresar.',
  FILE_TOO_LARGE: 'El archivo supera los 10 MB.',
  EMPTY_FILE: 'El archivo está vacío.',
  UNSUPPORTED_MEDIA_TYPE: 'Solo se leen PDF, JPG, PNG o WebP.',
  FILE_REQUIRED: 'Elegí la foto o el PDF de la factura.',
};
export const mensajeLectura = (e: unknown) =>
  MENSAJES[e instanceof TargetDbError ? e.code : ''] ?? MENSAJES.READ_FAILED;

/** Sends ONE file; returns the validated reading or throws TargetDbError(code). */
export async function readInvoice(client: SupabaseClient, file: File): Promise<InvoiceRead> {
  if (file.size > READ_MAX_BYTES) throw new TargetDbError('FILE_TOO_LARGE', '');
  const form = new FormData();
  form.append('file', file, file.name);
  const { data, error } = await client.functions.invoke<{ read?: InvoiceRead }>(READ_FUNCTION, { method: 'POST', body: form });
  if (!error) {
    if (!data?.read || typeof data.read.total !== 'number') throw new TargetDbError('READ_FAILED', 'unexpected response');
    return data.read;
  }
  const response = (error as { context?: unknown }).context;
  if (response instanceof Response) {
    const payload = await response.clone().json().catch(() => null) as { error?: unknown } | null;
    const code = typeof payload?.error === 'string' && /^[A-Z][A-Z0-9_]{2,}$/.test(payload.error) ? payload.error : null;
    throw new TargetDbError(code ?? (response.status === 401 ? 'NOT_AUTHENTICATED' : 'READ_FAILED'), `HTTP ${response.status}`);
  }
  throw new TargetDbError('READ_UNREACHABLE', '');
}
