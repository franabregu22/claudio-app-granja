/**
 * Backlog #1 (owner 2026-11-30) — `invoice-read` request logic, runtime-agnostic (index.ts wires Deno; the Deno tests inject fakes).
 *
 *   POST multipart: one `file` (PDF / JPG / PNG / WebP, up to 10 MB) → 200 { read } | 422 { error: 'UNREADABLE' }
 *   ADMIN only (the gateway verifies the JWT; the role is re-checked here). Nothing is written or stored: the file goes inline to
 *   the AI (store = false) and the validated reading only pre-fills «Nuevo gasto».
 *
 * Errors are HTTP status + {"error": CODE}: NOT_AUTHENTICATED 401 · ADMIN_REQUIRED / USER_NOT_FOUND_OR_INACTIVE 403 ·
 * METHOD_NOT_ALLOWED 405 · FILE_REQUIRED / EMPTY_FILE 400 · FILE_TOO_LARGE 413 · UNSUPPORTED_MEDIA_TYPE 415 · UNREADABLE 422 ·
 * READ_NOT_CONFIGURED 503 · READ_FAILED 502.
 */
import { buildRequest, type KnownIssuer, MIME_TYPES, outputText, validateRead } from '../_shared/invoice-read.ts';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
};

export type AuthResult = { ok: true; uid: string } | { ok: false; status: 401 | 403; code: string };
export interface LogEntry { event: string; code?: string; status?: number; ms?: number; mime?: string; bytes?: number }
export interface ReadDeps {
  authorize(authorization: string | null): Promise<AuthResult>;
  /** suppliers' and earlier invoices' issuer names → CUIT (for an unread issuer CUIT) */
  knownIssuers(): Promise<KnownIssuer[]>;
  /** null when the AI key is not configured */
  model: string | null;
  /** POST the Responses request; returns the parsed JSON body, or throws */
  callAi(body: unknown): Promise<unknown>;
  today(): string;
  log(entry: LogEntry): void;
  now(): number;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'content-type': 'application/json' } });
class Fail extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }

function mimeOf(file: File): string | null {
  const t = (file.type || '').toLowerCase();
  if ((MIME_TYPES as readonly string[]).includes(t)) return t;
  if (t === '' || t === 'application/octet-stream') {
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
    return ext === 'pdf' ? 'application/pdf' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : null;
  }
  return null;
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function handleRead(req: Request, deps: ReadDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  const t0 = deps.now();
  try {
    if (req.method !== 'POST') throw new Fail(405, 'METHOD_NOT_ALLOWED');
    const auth = await deps.authorize(req.headers.get('authorization'));
    if (!auth.ok) throw new Fail(auth.status, auth.code);
    const form = await req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) throw new Fail(400, 'FILE_REQUIRED');
    if (file.size <= 0) throw new Fail(400, 'EMPTY_FILE');
    if (file.size > MAX_FILE_BYTES) throw new Fail(413, 'FILE_TOO_LARGE');
    const mime = mimeOf(file);
    if (!mime) throw new Fail(415, 'UNSUPPORTED_MEDIA_TYPE');
    if (!deps.model) throw new Fail(503, 'READ_NOT_CONFIGURED');
    const today = deps.today();
    const [known, resp] = await Promise.all([
      deps.knownIssuers().catch(() => [] as KnownIssuer[]),   // only a fallback for an unread CUIT
      deps.callAi(buildRequest({ mime, base64: base64(new Uint8Array(await file.arrayBuffer())), fileName: file.name, today, model: deps.model }))
        .catch(() => { throw new Fail(502, 'READ_FAILED'); }),
    ]);
    const text = outputText(resp);
    let raw: unknown = null;
    try { raw = text ? JSON.parse(text) : null; } catch { raw = null; }
    if (raw === null) throw new Fail(502, 'READ_FAILED');
    const out = validateRead(raw, { today, knownIssuers: known });
    if (!out.ok) throw new Fail(422, out.code);
    deps.log({ event: 'read', status: 200, ms: deps.now() - t0, mime, bytes: file.size });
    return json(200, { read: out.read });
  } catch (e) {
    if (e instanceof Fail) {
      deps.log({ event: 'fail', code: e.code, status: e.status, ms: deps.now() - t0 });
      return json(e.status, { error: e.code });
    }
    deps.log({ event: 'error', status: 500, ms: deps.now() - t0 });
    return json(500, { error: 'READ_FAILED' });
  }
}
