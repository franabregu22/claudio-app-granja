/**
 * Backlog #1 — `invoice-read` Supabase Edge Function (verify_jwt = true). The request logic lives in ./handler.ts.
 *
 * Runtime values read here and nowhere else:
 *   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (platform-injected)
 *   OPENAI_API_KEY        (secret set by the owner; without it the function answers READ_NOT_CONFIGURED)
 *   OPENAI_INVOICE_MODEL  (optional; default = the WhatsApp bot's receipt model)
 *
 *   identity  GET  /auth/v1/user                 with the caller's JWT → uid
 *   role      POST /rest/v1/rpc/current_app_role with the caller's JWT → ADMIN required
 *   reads     PostgREST with the service key: suppliers (nombre, fiscal_id), fiscal_document (issuer_name, issuer_tax_id)
 *   AI        POST https://api.openai.com/v1/responses (store = false)
 */
import { handleRead, type AuthResult } from './handler.ts';
import type { KnownIssuer } from '../_shared/invoice-read.ts';

const env = (name: string): string | null => {
  const v = Deno.env.get(name);
  return v !== undefined && v !== '' ? v : null;
};
const supabaseUrl = env('SUPABASE_URL');
const anonKey = env('SUPABASE_ANON_KEY');
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const openaiKey = env('OPENAI_API_KEY');
const model = openaiKey ? env('OPENAI_INVOICE_MODEL') ?? 'gpt-5.6-luna' : null;
const service = { apikey: serviceKey ?? '', authorization: `Bearer ${serviceKey}` };

async function authorize(authorization: string | null): Promise<AuthResult> {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
  if (!m) return { ok: false, status: 401, code: 'NOT_AUTHENTICATED' };
  const user = { apikey: anonKey ?? '', authorization: `Bearer ${m[1]}` };
  const u = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: user });
  if (!u.ok) { await u.body?.cancel(); return { ok: false, status: 401, code: 'NOT_AUTHENTICATED' }; }
  const uid = (await u.json())?.id;
  if (typeof uid !== 'string') return { ok: false, status: 401, code: 'NOT_AUTHENTICATED' };
  const r = await fetch(`${supabaseUrl}/rest/v1/rpc/current_app_role`, {
    method: 'POST', headers: { ...user, 'content-type': 'application/json' }, body: '{}',
  });
  if (!r.ok) { await r.body?.cancel(); return { ok: false, status: 403, code: 'USER_NOT_FOUND_OR_INACTIVE' }; }
  return (await r.json()) === 'ADMIN' ? { ok: true, uid } : { ok: false, status: 403, code: 'ADMIN_REQUIRED' };
}

async function rows<T>(table: string, query: string): Promise<T[]> {
  const res = await fetch(`${supabaseUrl}/rest/v1/${table}?${query}`, { headers: service });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`select ${table}: HTTP ${res.status}`); }
  return await res.json() as T[];
}

async function knownIssuers(): Promise<KnownIssuer[]> {
  const [sup, docs] = await Promise.all([
    rows<{ nombre: string; fiscal_id: string }>('suppliers', 'select=nombre,fiscal_id&fiscal_id=not.is.null'),
    rows<{ issuer_name: string; issuer_tax_id: string }>('fiscal_document',
      'select=issuer_name,issuer_tax_id&issuer_name=not.is.null&issuer_tax_id=not.is.null&order=created_at.desc&limit=1000'),
  ]);
  return [...sup.map((s) => ({ name: s.nombre, cuit: s.fiscal_id })), ...docs.map((d) => ({ name: d.issuer_name, cuit: d.issuer_tax_id }))];
}

async function callAi(body: unknown): Promise<unknown> {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', headers: { authorization: `Bearer ${openaiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`openai: HTTP ${res.status}`); }
  return await res.json();
}

// the Argentine calendar day (UTC−3, no DST)
const today = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

Deno.serve((req) => handleRead(req, {
  authorize, knownIssuers, model, callAi, today,
  log: (e) => console.log(JSON.stringify({ fn: 'invoice-read', ...e })),
  now: () => Date.now(),
}));
