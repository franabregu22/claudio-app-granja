/**
 * Backlog #1 — invoice-read tests (Deno, no network): the validation rules (shared with the WhatsApp bot) and the handler with fakes
 * for auth, the known issuers and the AI.
 *
 *   deno test --node-modules-dir=none scripts/invoice-read/invoice-read.test.ts
 */
// deno-lint-ignore no-import-prefix -- pinned test-only dependency (no deno.json in this repository)
import { assert, assertEquals } from 'jsr:@std/assert@1.0.13';
import { buildRequest, cuitValid, knownIssuerCuit, NET_ADJUSTED, outputText, receiverStatus, validateRead } from '../../supabase/functions/_shared/invoice-read.ts';
import { type AuthResult, handleRead, MAX_FILE_BYTES, type ReadDeps } from '../../supabase/functions/invoice-read/handler.ts';

const TODAY = '2026-11-30';
const ST = '30719089891';            // Santo Tomás
const ISSUER = '30500010912';        // a valid CUIT (mod 11)
const base = {
  readable: true, document_type: 'INVOICE_A', issuer_name: 'Agro Norte S.A.', issuer_cuit: ISSUER, receiver_name: 'Santo Tomás', receiver_cuit: ST,
  number: '0003-00012345', date: '2026-11-20', total: 1210, net: 1000, iva: [{ rate: 21, base: 1000, amount: 210 }], other_taxes: [], issues: [],
};
const ok = (raw: unknown, known = [] as { name: string; cuit: string }[]) => {
  const r = validateRead(raw, { today: TODAY, knownIssuers: known });
  if (!r.ok) throw new Error('expected ok');
  return r.read;
};

Deno.test('CUIT check digit: Santo Tomás and the test issuer are valid; a wrong digit is not', () => {
  assertEquals(cuitValid('30-71908989-1'), ST);
  assertEquals(cuitValid(ISSUER), ISSUER);
  assertEquals(cuitValid('30719089892'), null);
  assertEquals(receiverStatus(ST), 'OWN');
  assertEquals(receiverStatus(ISSUER), 'OTHER');
  assertEquals(receiverStatus(null), 'UNKNOWN');
});

Deno.test('a Factura A read as printed', () => {
  const r = ok(base);
  assertEquals([r.document_type, r.number, r.date, r.issuer_cuit, r.issuer_cuit_source, r.receiver_status, r.total, r.net], ['INVOICE_A', '0003-00012345', '2026-11-20', ISSUER, 'READ', 'OWN', 1210, 1000]);
  assertEquals(r.iva, [{ rate: 21, amount: 210 }]);
  assertEquals(r.issues, []);
});

Deno.test('unreadable total → UNREADABLE', () => {
  assertEquals(validateRead({ ...base, readable: false }, { today: TODAY }), { ok: false, code: 'UNREADABLE' });
  assertEquals(validateRead({ ...base, total: -5 }, { today: TODAY }), { ok: false, code: 'UNREADABLE' });
  assertEquals(validateRead(null, { today: TODAY }), { ok: false, code: 'UNREADABLE' });
});

Deno.test('the net misread → total − taxes, flagged; taxes above the total → no net', () => {
  const r = ok({ ...base, net: 100 });
  assertEquals(r.net, 1000);
  assert(r.issues.includes(NET_ADJUSTED));
  const s = ok({ ...base, total: 100, net: 50, iva: [{ rate: 21, base: null, amount: 210 }] });
  assertEquals(s.net, null);
  assert(s.issues.includes('NETO_NO_CIERRA'));
});

Deno.test('swapped parties: Santo Tomás read as issuer → receiver, issuer unknown', () => {
  const r = ok({ ...base, issuer_cuit: ST, receiver_cuit: null });
  assertEquals([r.issuer_cuit, r.receiver_cuit, r.receiver_status], [null, ST, 'OWN']);
});

Deno.test('unread issuer CUIT → from an earlier invoice of the same business (one CUIT only)', () => {
  const r = ok({ ...base, issuer_cuit: null }, [{ name: 'AGRO NORTE SA', cuit: ISSUER }]);
  assertEquals([r.issuer_cuit, r.issuer_cuit_source], [ISSUER, 'HISTORY']);
  assertEquals(knownIssuerCuit('Agro Norte S.A.', [{ name: 'Agro Norte', cuit: ISSUER }, { name: 'Agro Norte SRL', cuit: '20123456786' }]), null);
  assertEquals(ok({ ...base, issuer_cuit: null }).issuer_cuit, null);
});

Deno.test('dates: future or older than two years are dropped and flagged; invalid number / taxes filtered', () => {
  const f = ok({ ...base, date: '2026-12-05' });
  assertEquals(f.date, null);
  assert(f.issues.includes('FECHA_DESCARTADA'));
  assertEquals(ok({ ...base, date: '2024-01-01' }).date, null);
  assertEquals(ok({ ...base, number: 'x'.repeat(50) }).number, null);
  const t = ok({ ...base, iva: [{ rate: 40, base: null, amount: 10 }], other_taxes: [{ kind: 'PERCEPTION_IIBB', amount: 30 }, { kind: 'XX', amount: 1 }] });
  assertEquals(t.iva, []);
  assertEquals(t.other_taxes, [{ kind: 'PERCEPTION_IIBB', amount: 30 }]);
  assertEquals(ok({ ...base, document_type: 'FACTURA' }).document_type, 'OTHER');
});

Deno.test('request: PDF inline as input_file, image as input_image; nothing stored; strict schema', () => {
  const p = buildRequest({ mime: 'application/pdf', base64: 'QUJD', fileName: 'f.pdf', today: TODAY, model: 'm' }) as Record<string, any>;
  assertEquals(p.store, false);
  assertEquals(p.input[1].content[1], { type: 'input_file', filename: 'f.pdf', file_data: 'data:application/pdf;base64,QUJD' });
  assertEquals(p.text.format.strict, true);
  const i = buildRequest({ mime: 'image/png', base64: 'QUJD', fileName: 'f.png', today: TODAY, model: 'm' }) as Record<string, any>;
  assertEquals(i.input[1].content[1].type, 'input_image');
  assertEquals(outputText({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"a":1}' }] }] }), '{"a":1}');
});

// ---- handler ----
function deps(over: Partial<ReadDeps> = {}): ReadDeps & { calls: unknown[]; logs: unknown[] } {
  const calls: unknown[] = [], logs: unknown[] = [];
  const tokens: Record<string, AuthResult> = { 'Bearer admin': { ok: true, uid: 'u1' }, 'Bearer op': { ok: false, status: 403, code: 'ADMIN_REQUIRED' } };
  return {
    calls, logs,
    authorize: (a) => Promise.resolve(tokens[a ?? ''] ?? { ok: false, status: 401, code: 'NOT_AUTHENTICATED' }),
    knownIssuers: () => Promise.resolve([]),
    model: 'm',
    callAi: (b) => { calls.push(b); return Promise.resolve({ output_text: JSON.stringify(base) }); },
    today: () => TODAY, log: (e) => logs.push(e), now: () => 0,
    ...over,
  };
}
function req(auth: string | null, file?: File) {
  const fd = new FormData();
  if (file) fd.append('file', file);
  return new Request('http://local/functions/v1/invoice-read', { method: 'POST', body: fd, headers: auth ? { authorization: auth } : {} });
}
const pdf = new File([new Uint8Array([37, 80, 68, 70])], 'f.pdf', { type: 'application/pdf' });

Deno.test('handler: ADMIN + PDF → 200 with the validated read; the AI called once', async () => {
  const d = deps();
  const res = await handleRead(req('Bearer admin', pdf), d);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.read.total, 1210);
  assertEquals(d.calls.length, 1);
});

Deno.test('handler: auth, file and configuration errors before any AI call', async () => {
  const cases: [Request, Partial<ReadDeps>, number, string][] = [
    [req(null, pdf), {}, 401, 'NOT_AUTHENTICATED'],
    [req('Bearer op', pdf), {}, 403, 'ADMIN_REQUIRED'],
    [req('Bearer admin'), {}, 400, 'FILE_REQUIRED'],
    [req('Bearer admin', new File([], 'e.pdf', { type: 'application/pdf' })), {}, 400, 'EMPTY_FILE'],
    [req('Bearer admin', new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'b.pdf', { type: 'application/pdf' })), {}, 413, 'FILE_TOO_LARGE'],
    [req('Bearer admin', new File(['x'], 'a.txt', { type: 'text/plain' })), {}, 415, 'UNSUPPORTED_MEDIA_TYPE'],
    [req('Bearer admin', pdf), { model: null }, 503, 'READ_NOT_CONFIGURED'],
  ];
  for (const [r, over, status, code] of cases) {
    const d = deps(over);
    const res = await handleRead(r, d);
    assertEquals([res.status, (await res.json()).error], [status, code]);
    assertEquals(d.calls.length, 0);
  }
});

Deno.test('handler: AI failure → 502 READ_FAILED; unreadable → 422; the known issuers failing is not fatal', async () => {
  let res = await handleRead(req('Bearer admin', pdf), deps({ callAi: () => Promise.reject(new Error('x')) }));
  assertEquals([res.status, (await res.json()).error], [502, 'READ_FAILED']);
  res = await handleRead(req('Bearer admin', pdf), deps({ callAi: () => Promise.resolve({ output_text: 'no json' }) }));
  assertEquals([res.status, (await res.json()).error], [502, 'READ_FAILED']);
  res = await handleRead(req('Bearer admin', pdf), deps({ callAi: () => Promise.resolve({ output_text: JSON.stringify({ ...base, readable: false }) }) }));
  assertEquals([res.status, (await res.json()).error], [422, 'UNREADABLE']);
  res = await handleRead(req('Bearer admin', pdf), deps({ knownIssuers: () => Promise.reject(new Error('db')) }));
  assertEquals(res.status, 200);
});

Deno.test('handler: an image without type is recognised by its extension', async () => {
  const d = deps();
  const res = await handleRead(req('Bearer admin', new File([new Uint8Array([1, 2])], 'foto.JPG', { type: '' })), d);
  assertEquals(res.status, 200);
  assertEquals((d.calls[0] as any).input[1].content[1].type, 'input_image');
});
