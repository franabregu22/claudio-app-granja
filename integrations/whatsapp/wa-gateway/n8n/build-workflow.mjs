// ADR-025 §18 — builds the importable n8n workflow "STAGING - Gastos WhatsApp" (stage 1: OpenAI text interpreter).
//   node n8n/build-workflow.mjs [--target=staging|production] [--allow-placeholder]
//     → n8n/build/STAGING_wa_expense_capture.json (default) | n8n/build/PROD_wa_expense_capture.json + SHA256
// Inputs: logic.js + interpreter.js (embedded verbatim), interpreter-config.json (model, limits, method → account name),
// staging-catalog.json (phone_number_id, ar_strip_9; written by deploy --catalog).
// SHARED n8n instance: no secret is embedded, no $env and no require() are used (nothing to change in Railway variables).
// Secrets live only in n8n credentials (encrypted by n8n): <P>WA_EDGE_TO_N8N (webhook), <P>WA_N8N_TO_EDGE (Edge
// action calls), <P>META_GRAPH_TOKEN (Graph API), <P>OPENAI_GRANJA (OpenAI, by name); <P> = STAGING_ | PROD_ (never shared).
// Draft state is NEVER kept in n8n: every text first reads public.wa_context (database) through the Edge.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// --target staging (default, unchanged) | production: the SAME nodes, logic and connections; only the identity changes
// (project, webhook path, workflow name, credential names, catalog) and, in production, the simulation wording is removed.
const TARGET = (process.argv.find((a) => a.startsWith('--target=')) || '--target=staging').slice(9);
const TARGETS = {
  staging: { ref: 'aplbsutpzgemexayldct', forbidden: ['ycmkpnunhxluqqtecbyu', 'shdrztqgwpyyxclgfpdg'], webhookPath: 'adr025-staging-gastos-whatsapp',
    name: 'STAGING - Gastos WhatsApp', prefix: 'STAGING_', catalog: 'staging-catalog.json', placeholder: 'staging-catalog.placeholder.json',
    out: 'STAGING_wa_expense_capture.json', catalogHint: 'run deploy --catalog <phone-number-id> first' },
  production: { ref: 'ycmkpnunhxluqqtecbyu', forbidden: ['aplbsutpzgemexayldct', 'shdrztqgwpyyxclgfpdg'], webhookPath: 'adr025-prod-gastos-whatsapp',
    name: 'PROD - Gastos WhatsApp', prefix: 'PROD_', catalog: 'production-catalog.json', placeholder: 'production-catalog.placeholder.json',
    out: 'PROD_wa_expense_capture.json', catalogHint: 'run deploy/wa-gateway-production.sh --catalog <phone-number-id> first' },
};
const T = TARGETS[TARGET];
if (!T) throw new Error(`unknown --target=${TARGET} (staging | production)`);
const REF = T.ref;
const WEBHOOK_PATH = T.webhookPath;   // unique path per target: no collision with existing workflows
const EDGE_ACTION = `https://${REF}.supabase.co/functions/v1/wa-gateway/action`;
const OPENAI = 'https://api.openai.com/v1/responses';
const allowPlaceholder = process.argv.includes('--allow-placeholder');
/** production wording: each simulation phrase of the staging logic is replaced exactly once (any other text is unchanged) */
function productionText(name, src, pairs) {
  let out = src;
  for (const [from, to] of pairs) {
    const n = out.split(from).length - 1;
    if (n !== 1) throw new Error(`${name}: expected exactly one "${from.slice(0, 50)}", found ${n}`);
    out = out.replace(from, to);
  }
  return out;
}
const PROD_LOGIC = [
  ['// ADR-025 §18 — n8n STAGING logic (pure;', '// ADR-025 §18 — n8n logic (PRODUCTION build; pure;'],
  ['`Borrador ${r.short_code} (v${r.version}) — STAGING, simulación\\n', '`Borrador ${r.short_code} (v${r.version})\\n'],
  ["body + ' (simulación STAGING; no afecta la contabilidad real).'", 'body'],
  ['`✅ Registrado ${r.short_code} (simulación STAGING; no afecta la contabilidad real).`', '`✅ Registrado ${r.short_code} en el ERP.`'],
];
const PROD_INTERP = [['// ADR-025 §18 — OpenAI interpreter for the n8n STAGING workflow', '// ADR-025 §18 — OpenAI interpreter for the n8n workflow (PRODUCTION build)']];
const logicSrc = readFileSync(join(HERE, 'logic.js'), 'utf8');
const interpSrc = readFileSync(join(HERE, 'interpreter.js'), 'utf8');
const logic = TARGET === 'production' ? productionText('logic.js', logicSrc, PROD_LOGIC) : logicSrc;
const interp = TARGET === 'production' ? productionText('interpreter.js', interpSrc, PROD_INTERP) : interpSrc;
const receipt = readFileSync(join(HERE, 'receipt.js'), 'utf8');   // stage 4: photo / PDF receipts (same file in both targets)
const conf = JSON.parse(readFileSync(join(HERE, 'interpreter-config.json'), 'utf8'));
const catPath = join(HERE, T.catalog);
const catalog = existsSync(catPath) ? JSON.parse(readFileSync(catPath, 'utf8'))
  : allowPlaceholder ? JSON.parse(readFileSync(join(HERE, T.placeholder), 'utf8')) : null;
if (!catalog) throw new Error(`n8n/${T.catalog} missing — ${T.catalogHint} (or --allow-placeholder for a dry build)`);
if (!allowPlaceholder && !/^[0-9]{6,20}$/.test(String(catalog.phone_number_id))) throw new Error(`${T.catalog}: phone_number_id (Meta number id) missing`);
if (TARGET === 'production' && !allowPlaceholder && typeof catalog.ar_strip_9 !== 'boolean') throw new Error(`${T.catalog}: ar_strip_9 must be decided explicitly (true | false)`);
if (!allowPlaceholder && (!/^[a-z0-9][a-z0-9.\-]{2,60}$/.test(conf.model) || conf.model === 'PENDING_EVAL')) throw new Error('interpreter-config.json: model not chosen yet (run the evaluation)');
const CFG = JSON.stringify({ ar_strip_9: !!catalog.ar_strip_9 });
// Lote 4: the CUIT(s) of Santo Tomás — the receiver of a Factura A whose IVA is computable (public data, not a secret). Empty → every
// Factura A with IVA asks "¿está a nombre de Santo Tomás?" (never assumed computable nor foreign)
const OWN_CUITS = Array.isArray(conf.santo_tomas_cuits) ? conf.santo_tomas_cuits.map(String) : [];
if (OWN_CUITS.some((c) => !/^[0-9]{11}$/.test(c))) throw new Error('interpreter-config.json: santo_tomas_cuits must be 11-digit CUITs');
// owner decision (2026-11-19): an unread issuer CUIT comes from earlier invoices of the same business — seed (gitignored, from the ERP:
// fiscal documents, suppliers, bot drafts) + what the workflow learns (static data, see Compose follow-up); missing seed → empty
const issuersPath = join(HERE, TARGET === 'production' ? 'production-issuers.json' : 'staging-issuers.json');
const ISSUERS = existsSync(issuersPath) ? JSON.parse(readFileSync(issuersPath, 'utf8')) : {};
if (Object.values(ISSUERS).some((c) => !/^[0-9]{11}$/.test(String(c)))) throw new Error('issuers seed: every CUIT must have 11 digits');
const ICONF = JSON.stringify({ model: conf.model, effort: conf.reasoning_effort, maxOutputTokens: conf.max_output_tokens, amountCap: conf.amount_cap,
  perHour: conf.gpt_calls_per_hour_per_sender, rModel: conf.receipt_model || conf.model, rMax: conf.receipt_max_output_tokens || 900, ownCuits: OWN_CUITS, issuers: ISSUERS });   // paying accounts come live from the ERP (wa_context), never from config
const PNID = JSON.stringify(String(catalog.phone_number_id));
const TEXT = `const PNID = ${PNID};
const textMsg = (to, body) => ({ messaging_product: 'whatsapp', to, type: 'text', text: { preview_url: false, body: String(body).slice(0, 4000) } });`;

const GLUE_ROUTE = `
${logic}
${TEXT}
const CFG = ${CFG};
const sd = $getWorkflowStaticData('global'); sd.seen = sd.seen || []; sd.nonces = sd.nonces || {};
const out = [];
for (const item of $input.all()) {
  const v = WA.verify(item.json.body, Math.floor(Date.now() / 1000), sd.nonces);
  if (!v.ok) { console.log(JSON.stringify({ evt: 'n8n_rejected', reason: v.reason })); continue; }
  if (sd.seen.includes(v.event.inbound_id)) { console.log(JSON.stringify({ evt: 'n8n_duplicate', inbound_id: v.event.inbound_id })); continue; }
  sd.seen = [...sd.seen.slice(-299), v.event.inbound_id];
  const r = WA.route(v.event, CFG);
  console.log(JSON.stringify({ evt: 'n8n_routed', inbound_id: v.event.inbound_id, action: r.request ? r.request.action : 'reply' }));
  out.push({ json: { key: WA.sha256Hex(v.event.phone).slice(0, 16), to: r.to, inbound_id: r.inbound_id, text: r.text || null,
    request: r.request || null, pick: r.pick || null, media: r.media || null, graph: r.reply ? textMsg(r.to, r.reply) : null, phone_number_id: PNID } });
}
return out;`;

const prepareGlue = (from) => `
${logic}
const p = WA.prepare($json.request, Math.floor(Date.now() / 1000), WA.nonce());
return { json: { ...$json, ${from === 'follow' ? '' : 'graph: null, '}raw: p.raw, h: p.headers } };`;

const GLUE_AFTER = `
${logic}
${interp}
${receipt}
${TEXT}
const IC = ${ICONF};
const ctx = $('Prepare request').item.json;
const res = $json;
if (ctx.request.action !== 'context') {
  const c = WA.compose(ctx, res.statusCode, res.body, null, WAI.cfgFromContext(null));
  console.log(JSON.stringify({ evt: 'n8n_action', action: ctx.request.action, status: res.statusCode, code: (res.body && res.body.error && res.body.error.code) || null,
    state: (res.body && res.body.result && res.body.result.state) || null }));
  return { json: { mode: 'reply', graph: c.graph, phone_number_id: PNID } };
}
if (res.statusCode !== 200 || !res.body || !res.body.result || res.body.result.ok !== true) {
  console.log(JSON.stringify({ evt: 'context_failed', status: res.statusCode, code: (res.body && res.body.error && res.body.error.code) || null }));
  return { json: { mode: 'reply', graph: textMsg(ctx.to, 'Hubo un problema técnico; probá de nuevo en unos minutos.'), phone_number_id: PNID } };
}
const context = res.body.result;
if (ctx.media) {   // a photo / PDF stored by the Edge: the receipt reader (OpenAI, the signed URL), rate-limited like the text interpreter
  const sdm = $getWorkflowStaticData('global'); sdm.gpt = sdm.gpt || {};
  const nowm = Date.now();
  const used = (sdm.gpt[ctx.key] || []).filter((t) => nowm - t < 3600000);
  if (used.length >= IC.perHour) return { json: { mode: 'reply', graph: textMsg(ctx.to, 'Llegaste al límite de mensajes por hora; probá más tarde.'), phone_number_id: PNID } };
  sdm.gpt[ctx.key] = [...used, nowm];
  // v12: a photo / PDF without caption takes the texts sent with it (just before, or already after it) as its caption
  const own = String(ctx.text || '').trim();
  const caption = own ? ctx.text : WAI.companionCaption(context, nowm);
  const rb = WAR.buildRequest({ caption, today: WA.today(nowm), context, document: ctx.media, model: IC.rModel, effort: IC.effort, maxOutputTokens: IC.rMax });
  console.log(JSON.stringify({ evt: 'receipt_read', inbound_id: ctx.inbound_id, mime: ctx.media.mime, duplicate: ctx.media.duplicate, companion: !own && !!caption }));
  return { json: { mode: 'gpt', receipt: true, to: ctx.to, key: ctx.key, inbound_id: ctx.inbound_id, cap: ctx.request.cap, text: caption, own_text: own, media: ctx.media, context, openai_body: rb.body } };
}
const pre = WAI.preRoute(ctx.text, context, ctx.pick, { ownCuits: IC.ownCuits, amountCap: IC.amountCap });   // pick: a payment-method button (checked against the open draft)
if (pre) {
  console.log(JSON.stringify({ evt: 'command', inbound_id: ctx.inbound_id, action: pre.request ? pre.request.action : 'reply' }));
  return { json: pre.request
    ? { mode: 'action', to: ctx.to, context, changes: pre.changes || null, request: WAI.withSupplier({ ...pre.request, inbound_id: ctx.inbound_id, cap: ctx.request.cap }, context) }
    : { mode: 'reply', graph: textMsg(ctx.to, pre.reply), phone_number_id: PNID } };
}
// v12: a text sent with a photo / PDF (being read, or already received right after it) goes with that photo — it takes the text as
// its caption: no reply here and no GPT
if (!context.open && (WAI.mediaBeingRead(context, Date.now()) || WAI.mediaAfter(context.after, Date.now()))) {
  console.log(JSON.stringify({ evt: 'companion_of_media', inbound_id: ctx.inbound_id, when: WAI.mediaBeingRead(context, Date.now()) ? 'reading' : 'after' }));
  return { json: { mode: 'reply', graph: null, phone_number_id: PNID } };
}
const sd = $getWorkflowStaticData('global'); sd.gpt = sd.gpt || {};
const now = Date.now();
for (const k of Object.keys(sd.gpt)) { sd.gpt[k] = sd.gpt[k].filter((t) => now - t < 3600000); if (!sd.gpt[k].length) delete sd.gpt[k]; }
const calls = sd.gpt[ctx.key] || [];
if (calls.length >= IC.perHour) {
  console.log(JSON.stringify({ evt: 'gpt_rate_limited', inbound_id: ctx.inbound_id }));
  return { json: { mode: 'reply', graph: textMsg(ctx.to, 'Llegaste al límite de mensajes por hora; probá más tarde.'), phone_number_id: PNID } };
}
sd.gpt[ctx.key] = [...calls, now];
const b = WAI.buildRequest({ text: ctx.text, today: WA.today(now), context, model: IC.model, effort: IC.effort, maxOutputTokens: IC.maxOutputTokens });
return { json: { mode: 'gpt', to: ctx.to, key: ctx.key, inbound_id: ctx.inbound_id, cap: ctx.request.cap, text: ctx.text, context, openai_body: b.body } };`;

const GLUE_VALIDATE = `
${logic}
${interp}
${receipt}
${TEXT}
const IC = ${ICONF};
const a = $('After action').item.json;
const oa = $('OpenAI interpret').item.json;
const p = WAI.parseResponse(oa.statusCode, oa.body);
// 0157: the context read again AFTER the receipt was read (only a photo / PDF without caption): "solo crédito fiscal" said meanwhile
let fresh = null;
try { const fr = $('Call Edge recheck').item.json; if (fr && fr.statusCode === 200 && fr.body && fr.body.result && fr.body.result.ok === true) fresh = fr.body.result; } catch (e) { fresh = null; }
const vatHint = a.receipt ? WAI.vatNoted({ ...a.context, after: fresh && Array.isArray(fresh.after) ? fresh.after : [] }, Date.now()) : false;
// v12: a text without a draft followed at once by a photo / PDF (WhatsApp delivered the text first): the photo takes it — no reply
if (!a.receipt && !(a.context && a.context.open) && fresh && WAI.mediaAfter(fresh.after, Date.now()) && (!p.ok || ['new_expense', 'clarify'].includes(p.data.intent))) {
  console.log(JSON.stringify({ evt: 'companion_of_media', inbound_id: a.inbound_id, when: 'after_gpt' }));
  return { json: { mode: 'reply', graph: null, phone_number_id: PNID } };
}
if (!p.ok) {
  console.log(JSON.stringify({ evt: 'gpt_failed', inbound_id: a.inbound_id, reason: p.reason, model: IC.model }));
  return { json: { mode: 'reply', graph: textMsg(a.to, 'No pude interpretar el mensaje ahora; probá de nuevo en un rato.'), phone_number_id: PNID } };
}
const d = a.receipt
  ? WAR.decide({ gpt: p.data, caption: a.own_text ? a.text : WAI.companionCaption(a.context, Date.now(), fresh && Array.isArray(fresh.after) ? fresh.after : []), ctx: a.context, today: WA.today(Date.now()), amountCap: IC.amountCap, document: a.media,
                 saidMethods: WAI.saidMethods, namedAccounts: WAI.namedAccounts, accountOptions: WAI.accountOptions,
                 pendingPayment: WAI.pendingPayment, dueDate: WAI.dueDate, ownCuits: IC.ownCuits,
                 knownIssuers: { ...IC.issuers, ...($getWorkflowStaticData('global').issuers || {}) }, vatHint })
  : WAI.decide({ gpt: p.data, text: a.text, ctx: a.context, today: WA.today(Date.now()), amountCap: IC.amountCap, ownCuits: IC.ownCuits });
console.log(JSON.stringify({ evt: 'gpt', inbound_id: a.inbound_id, model: IC.model, intent: p.data.intent, outcome: d.outcome, changed: d.changed || null,
  tokens_in: p.usage ? p.usage.input : null, tokens_out: p.usage ? p.usage.output : null }));
return { json: d.request
  ? { mode: 'action', to: a.to, context: a.context, changes: d.changes || null, request: WAI.withSupplier({ ...d.request, inbound_id: a.inbound_id, cap: a.cap }, a.context) }
  : { mode: 'reply', graph: textMsg(a.to, d.reply), phone_number_id: PNID } };`;

// 0157: a photo / PDF without caption → the context is read again once the receipt was read (what the sender wrote meanwhile);
// v12: also a text with no draft open, once interpreted (a photo / PDF sent with it may have arrived meanwhile)
const GLUE_PREPARE_RECHECK = `
${logic}
const a = $('After action').item.json;
// 0157: a photo / PDF without caption; v12: also a text with no draft open (a photo sent with it may arrive right after)
if (!(a.receipt === true ? !String(a.own_text || '').trim() : !(a.context && a.context.open))) return { json: { recheck: false } };
const p = WA.prepare({ action: 'context', inbound_id: a.inbound_id, cap: a.cap }, Math.floor(Date.now() / 1000), WA.nonce());
return { json: { recheck: true, raw: p.raw, h: p.headers } };`;

const GLUE_COMPOSE_FOLLOW = `
${logic}
${interp}
${receipt}
const PNID = ${PNID};
const ctx = $('Prepare follow-up').item.json;
const res = $json;
const c = WA.compose(ctx, res.statusCode, res.body, null, WAI.cfgFromContext(ctx.context));
// learns the issuer name → CUIT of a saved draft whose CUIT is known (read, typed by the user, or taken from history); at most 500
const li = res.statusCode === 200 && res.body && res.body.result ? WAR.learnIssuer(res.body.result.payload) : null;
if (li) { const sdi = $getWorkflowStaticData('global'); sdi.issuers = sdi.issuers || {};
  if (sdi.issuers[li[0]] !== li[1]) { delete sdi.issuers[li[0]]; sdi.issuers[li[0]] = li[1]; const ks = Object.keys(sdi.issuers); if (ks.length > 500) delete sdi.issuers[ks[0]]; } }
console.log(JSON.stringify({ evt: 'n8n_action', action: ctx.request.action, status: res.statusCode, code: (res.body && res.body.error && res.body.error.code) || null,
  state: (res.body && res.body.result && res.body.result.state) || null }));
return { json: { graph: c.graph, phone_number_id: PNID } };`;

const GLUE_EXPIRE = `return [{ json: { key: null, to: null, inbound_id: null, text: null, request: { action: 'expire' } } }];`;
// Send WhatsApp keeps neverError (the response is read here); a non-2xx Graph answer FAILS the execution so it is saved and visible.
// Only status / Meta numeric codes / type are reported: never the token, the recipient, the message text or Meta's free-text message.
const GLUE_LOG_SEND = `const r = $json; const e = (r.body && r.body.error) || {};
console.log(JSON.stringify({ evt: 'whatsapp_send', status: r.statusCode, error: e.code || null, subcode: e.error_subcode || null }));
if (!(r.statusCode >= 200 && r.statusCode < 300)) throw new Error('WhatsApp send failed: HTTP ' + r.statusCode + (e.code ? ' code ' + e.code : '')
  + (e.error_subcode ? ' subcode ' + e.error_subcode : '') + (e.type ? ' ' + String(e.type).replace(/[^A-Za-z]/g, '').slice(0, 40) : ''));
return { json: { status: r.statusCode } };`;
// 0134: once WhatsApp accepted the reply, it is stored as the reply of THAT message (public.wa_note_reply through the Edge, with
// that message's capability) — the conversation's short memory lives in the database, never in n8n. Not an action: it creates no
// draft and writes nothing financial; a failure only loses the memory of this turn (logged by status, never the text).
const GLUE_PREPARE_NOTE = `
${logic}
${interp}
let v = null, g = null;
try { v = $('Verify & route').item.json; } catch (e) { v = null; }
try { g = $('Has message?').item.json.graph; } catch (e) { g = null; }
const reply = WAI.replyText(g);
if (!v || !v.inbound_id || !v.request || !v.request.cap || !reply) return { json: { note: false } };
const p = WA.prepare({ action: 'note_reply', inbound_id: v.inbound_id, cap: v.request.cap, reply }, Math.floor(Date.now() / 1000), WA.nonce());
return { json: { note: true, raw: p.raw, h: p.headers } };`;
const GLUE_LOG_NOTE = `const r = $json;
console.log(JSON.stringify({ evt: 'reply_noted', status: r.statusCode, ok: !!(r.body && r.body.ok) }));
return { json: { status: r.statusCode } };`;

let x = 0;
const node = (name, type, typeVersion, parameters, extra = {}) => ({ id: randomUUID(), name, type, typeVersion, position: [220 * x++, 300], parameters, ...extra });
const code = (name, jsCode, mode = 'runOnceForEachItem') => node(name, 'n8n-nodes-base.code', 2, { mode, language: 'javaScript', jsCode });
const ifCond = (name, expr) => node(name, 'n8n-nodes-base.if', 2, { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
  conditions: [{ id: randomUUID(), leftValue: `={{ ${expr} }}`, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} });
const http = (name, url, extraParams, timeout = 15000) => node(name, 'n8n-nodes-base.httpRequest', 4.2, { method: 'POST', url, ...extraParams,
  options: { timeout, response: { response: { fullResponse: true, neverError: true } } } });
const edgeCall = (name) => http(name, EDGE_ACTION, { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', sendHeaders: true,
  specifyHeaders: 'json', jsonHeaders: '={{ JSON.stringify($json.h) }}', sendBody: true, contentType: 'raw', rawContentType: 'application/json', body: '={{ $json.raw }}' });
const cred = (type, name) => ({ [type]: { id: 'SET_ON_IMPORT', name } });

const nodes = [
  node('Edge → n8n', 'n8n-nodes-base.webhook', 2, { httpMethod: 'POST', path: WEBHOOK_PATH, authentication: 'headerAuth', responseMode: 'onReceived', options: {} },
    { webhookId: randomUUID(), credentials: cred('httpHeaderAuth', T.prefix + 'WA_EDGE_TO_N8N') }),
  code('Verify & route', GLUE_ROUTE, 'runOnceForAllItems'),
  ifCond('Has request?', '!!$json.request'),
  code('Prepare request', prepareGlue('first')),
  { ...edgeCall('Call Edge action'), credentials: cred('httpHeaderAuth', T.prefix + 'WA_N8N_TO_EDGE') },
  code('After action', GLUE_AFTER),
  ifCond('Needs GPT?', "$json.mode === 'gpt'"),
  { ...http('OpenAI interpret', OPENAI, { authentication: 'predefinedCredentialType', nodeCredentialType: 'openAiApi',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.openai_body) }}' }, 20000), credentials: cred('openAiApi', T.prefix + 'OPENAI_GRANJA') },
  code('Prepare recheck', GLUE_PREPARE_RECHECK),
  ifCond('Recheck?', '$json.recheck === true'),
  { ...edgeCall('Call Edge recheck'), credentials: cred('httpHeaderAuth', T.prefix + 'WA_N8N_TO_EDGE') },
  code('Validate & map', GLUE_VALIDATE),
  ifCond('Follow-up action?', "$json.mode === 'action'"),
  code('Prepare follow-up', prepareGlue('follow')),
  { ...edgeCall('Call Edge follow-up'), credentials: cred('httpHeaderAuth', T.prefix + 'WA_N8N_TO_EDGE') },
  code('Compose follow-up', GLUE_COMPOSE_FOLLOW),
  ifCond('Has message?', '!!$json.graph'),
  { ...http('Send WhatsApp', '=https://graph.facebook.com/v21.0/{{ $json.phone_number_id }}/messages', { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.graph) }}' }), credentials: cred('httpHeaderAuth', T.prefix + 'META_GRAPH_TOKEN') },
  code('Log send', GLUE_LOG_SEND),
  code('Prepare note', GLUE_PREPARE_NOTE),
  ifCond('Note reply?', '$json.note === true'),
  { ...edgeCall('Call Edge note'), credentials: cred('httpHeaderAuth', T.prefix + 'WA_N8N_TO_EDGE') },
  code('Log note', GLUE_LOG_NOTE),
  node('Every 30 min', 'n8n-nodes-base.scheduleTrigger', 1.2, { rule: { interval: [{ field: 'minutes', minutesInterval: 30 }] } }),
  code('Expire request', GLUE_EXPIRE, 'runOnceForAllItems'),
];
const to = (n, i = 0) => ({ node: n, type: 'main', index: i });
const connections = {
  'Edge → n8n': { main: [[to('Verify & route')]] },
  'Verify & route': { main: [[to('Has request?')]] },
  'Has request?': { main: [[to('Prepare request')], [to('Has message?')]] },
  'Prepare request': { main: [[to('Call Edge action')]] },
  'Call Edge action': { main: [[to('After action')]] },
  'After action': { main: [[to('Needs GPT?')]] },
  'Needs GPT?': { main: [[to('OpenAI interpret')], [to('Follow-up action?')]] },
  'OpenAI interpret': { main: [[to('Prepare recheck')]] },
  'Prepare recheck': { main: [[to('Recheck?')]] },
  'Recheck?': { main: [[to('Call Edge recheck')], [to('Validate & map')]] },
  'Call Edge recheck': { main: [[to('Validate & map')]] },
  'Validate & map': { main: [[to('Follow-up action?')]] },
  'Follow-up action?': { main: [[to('Prepare follow-up')], [to('Has message?')]] },
  'Prepare follow-up': { main: [[to('Call Edge follow-up')]] },
  'Call Edge follow-up': { main: [[to('Compose follow-up')]] },
  'Compose follow-up': { main: [[to('Has message?')]] },
  'Has message?': { main: [[to('Send WhatsApp')], []] },
  'Send WhatsApp': { main: [[to('Log send')]] },
  'Log send': { main: [[to('Prepare note')]] },
  'Prepare note': { main: [[to('Note reply?')]] },
  'Note reply?': { main: [[to('Call Edge note')], []] },
  'Call Edge note': { main: [[to('Log note')]] },
  'Every 30 min': { main: [[to('Expire request')]] },
  'Expire request': { main: [[to('Prepare request')]] },
};
const wf = { name: T.name, nodes, connections, active: false,
  settings: { executionOrder: 'v1', saveManualExecutions: false, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'none', executionTimeout: 90,
              callerPolicy: 'workflowsFromSameOwner' },
  tags: [], pinData: {} };

// mechanical checks: no secret material, only the allowed endpoints, no $env / require, no dangling connections
const text = JSON.stringify(wf);
if (T.forbidden.some((r) => text.includes(r))) throw new Error(`forbidden project reference in the ${TARGET} workflow`);
if (TARGET === 'production' && /STAGING|simulaci|sim\.|aplbsut/i.test(text.replace(/STAGING_|PROD_/g, ''))) throw new Error('staging / simulation wording in the production workflow');
if (TARGET === 'production' && /STAGING_/.test(text)) throw new Error('a STAGING_ credential in the production workflow');
if (/sb_secret_|service_role|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}/.test(text)) throw new Error('key material in the workflow');
if (/\$env|require\(/.test(text)) throw new Error('the workflow must not use $env or require() on the shared instance');
const urls = [...text.matchAll(/https:\/\/[a-z0-9.-]+/g)].map((m) => m[0]);
const allowed = [`https://${REF}.supabase.co`, 'https://graph.facebook.com', 'https://api.openai.com'];
if (!urls.every((u) => allowed.includes(u))) throw new Error('unexpected endpoint ' + [...new Set(urls)].join(','));
for (const [from, c] of Object.entries(connections)) {
  if (!nodes.some((n) => n.name === from)) throw new Error('dangling source ' + from);
  for (const t of c.main.flat()) if (!nodes.some((m) => m.name === t.node)) throw new Error('dangling ' + t.node);
}
mkdirSync(join(HERE, 'build'), { recursive: true });
const out = join(HERE, 'build', T.out);
writeFileSync(out, JSON.stringify(wf, null, 1));
console.log(`workflow: ${out}\nsha256: ${createHash('sha256').update(JSON.stringify(wf, null, 1)).digest('hex')}\nnodes: ${nodes.length}; model: ${conf.model}; endpoints: ${[...new Set(urls)].join(', ')}`
  + (allowPlaceholder ? '\nWARNING: dry build (placeholder catalog / model); not importable for E2E' : ''));
