#!/usr/bin/env node
/**
 * 0157 — WhatsApp: an invoice left to pay whose issuer CUIT is a supplier's goes to that supplier's account (assign_payable_to_supplier);
 * «solo crédito fiscal» after the photo turns the open expense draft into a VAT-only document; wa_context lists the suppliers with CUIT.
 * LOCAL TEST DATABASE ONLY; one transaction, rolled back. If 0157 is not yet in the ledger it is applied inside that transaction.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/wa_factura_proveedor_0157.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafeDestructiveTarget } from '../test-env/guard.mjs';

function resolveDockerBin() {
  if (process.env.DOCKER_BIN) return process.env.DOCKER_BIN;
  const onPath = spawnSync('docker', ['--version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) return 'docker';
  const c = resolve(process.env.LOCALAPPDATA ?? '', 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe');
  return existsSync(c) ? c : 'docker';
}
const DOCKER = resolveDockerBin();
const dockerRun = (args, input) => {
  const r = spawnSync(DOCKER, args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`docker: ${r.error.message}`);
  return r;
};

const FILE = '0157_wa_factura_proveedor_y_solo_credito.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0157-0000-0000-00000000000a';
const GW = 'aaaaaaaa-0157-0000-0000-0000000000ff';
const PHONE = '+5491100000157';
const CAT = 'cccccccc-0157-0000-0000-0000000000c1';
const SUP = 'dddddddd-0157-0000-0000-0000000000d1';
const SUP_OFF = 'dddddddd-0157-0000-0000-0000000000d2';
const SUP_NOCUIT = 'dddddddd-0157-0000-0000-0000000000d3';
const CUIT = '30715550157';
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const PERIOD = `${TODAY.slice(0, 8)}01`;
const CASH = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo ORDER BY nombre LIMIT 1)`;
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const GWC = (call, key) => as('authenticated', GW, call, key);
const MSG = (k, button = null) => `(SELECT pg_temp.msg(${lit(k)}, ${button === null ? 'NULL' : button}))`;
const BTN = (draftKey, v, kind = 'CONFIRM') => `'${kind}:' || ${RES(draftKey, 'draft_id')} || ':${v}'`;
const J = (o) => `${lit(JSON.stringify(o))}::jsonb`;
const propose = (k, type, payload, key) => GWC(`SELECT wa_propose(${P(MSG(k))}::bigint, ${lit(type)}, ${payload})::text`, key);
const correct = (k, draftKey, v, payload, key) => GWC(`SELECT wa_correct(${P(MSG(k))}::bigint, ${P(RES(draftKey, 'draft_id'))}::uuid, ${v}, ${payload})::text`, key);
const confirm = (k, draftKey, v, key = null) => GWC(`SELECT wa_confirm(${P(MSG(k, BTN(draftKey, v)))}::bigint, ${P(RES(draftKey, 'draft_id'))}::uuid, ${v})::text`, key);
const STATE = (draftKey) => `(SELECT d.type || ':' || d.state FROM wa.draft d WHERE d.id = ${RES(draftKey, 'draft_id')}::uuid)`;
const FISCAL = (n, issuer = CUIT) => ({ document_type: 'INVOICE_A', document_date: TODAY, fiscal_period: PERIOD, net_amount: 1000, total_amount: 1210,
  external_number: `0001-0000${n}`, issuer_tax_id: issuer, issuer_name: 'Biotecnicas 0157',
  components: [{ tax_kind: 'IVA', direction: 'CREDITO', base_amount: 1000, rate_applied: 21, tax_amount: 210 }] });
const PEND = (n, extra = {}) => ({ date: TODAY, total: 1210, net: 1000, concept: 'Premix', category_id: CAT, nature: 'OPERATING', pending_payment: true, fiscal: FISCAL(n), ...extra });
const SUPBAL = `(SELECT coalesce(sum(signed_amount), 0) FROM supplier_ledger WHERE supplier_id = '${SUP}')`;

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0157')) AS has_0157 \\gset
\\if :has_0157
\\else
\\i /tmp/${FILE}
\\endif
CREATE TEMP TABLE res (k TEXT PRIMARY KEY, v JSONB);
CREATE TEMP TABLE msg (k TEXT PRIMARY KEY, id BIGINT);
CREATE FUNCTION pg_temp.run_as(p_role TEXT, p_uid TEXT, p_sql TEXT, p_key TEXT) RETURNS TEXT LANGUAGE plpgsql AS $f$
DECLARE v TEXT; m TEXT; ok BOOLEAN := false; e TEXT; val TEXT;
BEGIN
  LOOP
    e := substring(p_sql FROM '\\{\\{(.+?)\\}\\}');
    EXIT WHEN e IS NULL;
    EXECUTE 'SELECT (' || e || ')::text' INTO val;
    p_sql := replace(p_sql, '{{' || e || '}}', quote_nullable(val));
  END LOOP;
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN json_build_object('role', p_role)::text
                                                  ELSE json_build_object('sub', p_uid, 'role', p_role)::text END, true);
    PERFORM set_config('request.jwt.claim.sub', coalesce(p_uid, ''), true);
    EXECUTE p_sql INTO v;
    ok := true;
    RESET ROLE;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS m = MESSAGE_TEXT;
    RESET ROLE;
  END;
  IF ok AND p_key IS NOT NULL THEN INSERT INTO res VALUES (p_key, v::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v; END IF;
  RETURN CASE WHEN ok THEN 'OK:' || coalesce(v, 'null') ELSE 'ERR:' || m END;
END $f$;
CREATE FUNCTION pg_temp.expect(p_name TEXT, p_got TEXT, p_like TEXT) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
  IF p_got IS NULL OR p_got NOT LIKE p_like THEN RAISE NOTICE 'FAIL % :: got [%] expected like [%]', p_name, left(p_got, 400), p_like;
  ELSE RAISE NOTICE 'PASS %', p_name; END IF;
END $f$;
CREATE FUNCTION pg_temp.msg(p_key TEXT, p_button TEXT) RETURNS BIGINT LANGUAGE plpgsql AS $f$
DECLARE v BIGINT;
BEGIN
  INSERT INTO wa.inbound_message (wamid, phone_e164, sender_perfil_id, meta_ts, kind, text_body, button_payload, raw_sha256, outcome)
  VALUES ('T0157-' || p_key, '${PHONE}', '${ADMIN}', now(), CASE WHEN p_button IS NULL THEN 'text' ELSE 'interactive' END,
          CASE WHEN p_button IS NULL THEN 'mensaje ' || p_key END, p_button, md5(p_key), 'ACCEPTED') RETURNING id INTO v;
  INSERT INTO msg VALUES (p_key, v);
  RETURN v;
END $f$;
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'wa-0157-admin@test.local', 'ADMIN');
INSERT INTO wa.config (singleton, gateway_user_id, enabled) VALUES (true, '${GW}', true)
  ON CONFLICT (singleton) DO UPDATE SET gateway_user_id = EXCLUDED.gateway_user_id, enabled = true;
INSERT INTO wa.sender (phone_e164, perfil_id) VALUES ('${PHONE}', '${ADMIN}');
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES ('${CAT}', 'Premix 0157', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));
INSERT INTO suppliers (id, nombre, fiscal_id, activo) VALUES ('${SUP}', 'Biotecnicas 0157', '30-71555015-7', true),
  ('${SUP_OFF}', 'Baja 0157', '30-71555015-8', false), ('${SUP_NOCUIT}', 'Sin CUIT 0157', NULL, true);
INSERT INTO management_period (periodo_fecha, status) VALUES ('${PERIOD}', 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';`);

// ── A. the catalog lists the suppliers with a valid CUIT ────────────────────
expect('A-1 wa_context lists the active suppliers with CUIT (11 digits)',
  GWC(`SELECT (SELECT string_agg((s ->> 'nombre') || '=' || (s ->> 'cuit'), ',' ORDER BY s ->> 'nombre') FROM jsonb_array_elements(wa_context(${P(MSG('ctx'))}::bigint) #> '{catalog,suppliers}') s WHERE s ->> 'nombre' LIKE '%0157')`),
  `OK:Biotecnicas 0157=${CUIT}`);
expect('A-2 … the expense categories are still there',
  GWC(`SELECT jsonb_array_length(wa_context(${P(MSG('ctx2'))}::bigint) #> '{catalog,categories}') > 0`), 'OK:true');
// the messages AFTER this one (≤ 10 min after it): «solo crédito fiscal» written while a photo was being read
const MID = (k) => `(SELECT id FROM msg WHERE k = '${k}')`;
expect('A-3 three messages: a photo, a note 1 min later, another 11 min later',
  `SELECT pg_temp.msg('ph', NULL) > 0 AND pg_temp.msg('nt', NULL) > 0 AND pg_temp.msg('late', NULL) > 0`, 'true');
add(`UPDATE wa.inbound_message SET received_at = received_at + interval '1 minute' WHERE id = ${MID('nt')};
UPDATE wa.inbound_message SET received_at = received_at + interval '11 minutes' WHERE id = ${MID('late')};`);
expect('A-4 wa_context.after: only what came after, within 10 minutes (text and action)',
  GWC(`SELECT string_agg((a ->> 'text') || '|' || coalesce(a ->> 'action', '-'), ',') FROM jsonb_array_elements(wa_context(${P(MID('ph'))}::bigint) -> 'after') a`),
  'OK:mensaje nt|-');
expect('A-5 … the last message has nothing after it; history unchanged (still only before)',
  GWC(`SELECT (wa_context(${P(MID('late'))}::bigint) -> 'after')::text || ' ' || (SELECT count(*) FROM jsonb_array_elements(wa_context(${P(MID('ph'))}::bigint) -> 'history') h WHERE h ->> 'text' IN ('mensaje nt', 'mensaje late'))`),
  'OK:[] 0');

// ── B. payload rules ────────────────────────────────────────────────────────
expect('B-1 a supplier on an expense paid now is refused',
  propose('b1', 'CASUAL_WITH_INVOICE', `${J({ ...PEND(1), pending_payment: undefined, method: 'CASH', supplier_id: SUP })} || jsonb_build_object('account_id', ${P(CASH)}::uuid)`), 'ERR:WA_INVALID_PAYLOAD: a supplier only on an invoice left to pay%');
expect('B-2 a supplier whose CUIT is not the issuer\'s is refused', propose('b2', 'CASUAL_WITH_INVOICE', J(PEND(2, { supplier_id: SUP, fiscal: FISCAL(2, '30709998885') }))), 'ERR:WA_SUPPLIER_CUIT_MISMATCH%');
expect('B-3 an inactive supplier is refused', propose('b3', 'CASUAL_WITH_INVOICE', J(PEND(3, { supplier_id: SUP_OFF, fiscal: FISCAL(3, '30715550158') }))), 'ERR:WA_INVALID_PAYLOAD: unknown or inactive supplier%');
expect('B-4 a supplier without CUIT is refused', propose('b4', 'CASUAL_WITH_INVOICE', J(PEND(4, { supplier_id: SUP_NOCUIT }))), 'ERR:WA_SUPPLIER_CUIT_MISMATCH%');
expect('B-5 a supplier without the invoice is refused', propose('b5', 'CASUAL_EXPENSE', J({ ...PEND(5), fiscal: undefined, supplier_id: SUP })), 'ERR:WA_INVALID_PAYLOAD: a supplier only with its invoice%');

// ── C. an invoice left to pay of a known supplier: to its account ───────────
add(`CREATE TEMP TABLE c0 AS SELECT ${SUPBAL} AS bal, (SELECT coalesce(sum(signed_amount), 0) FROM financial_posting) AS money;`);
expect('C-1 proposed: PENDING_EXPENSE with the supplier and its name from the DB',
  propose('c1', 'CASUAL_WITH_INVOICE', J(PEND(6, { supplier_id: SUP, supplier_name: 'otro nombre' })), 'C1'), 'OK:%"type": "PENDING_EXPENSE"%');
expect('C-1b … payload supplier_name from the DB', `(SELECT (v -> 'payload' ->> 'supplier_name') || '|' || (v -> 'payload' ->> 'supplier_id') FROM res WHERE k = 'C1')`, `Biotecnicas 0157|${SUP}`);
expect('C-2 confirmed: the result carries the supplier link', confirm('c2', 'C1', 1, 'C2'), 'OK:%"state": "CONFIRMED"%"supplier_link"%');
expect('C-3 the supplier\'s account grows by the invoice', `(SELECT (${SUPBAL} - bal) FROM c0)`, '1210.00');
expect('C-4 no money moved', `(SELECT ((SELECT coalesce(sum(signed_amount), 0) FROM financial_posting) - money) FROM c0)`, '0%');
expect('C-5 the current purchase belongs to the supplier, with the invoice number',
  `(SELECT (p.supplier_id = '${SUP}') || '|' || p.supplier_invoice_number FROM purchases p JOIN expense_payable_supplier_link l ON l.to_purchase_id = p.id
      WHERE l.supplier_id = '${SUP}' AND p.is_current)`, 'true|0001-00006');
expect('C-6 the confirmation result names the supplier', `(SELECT v -> 'result' ->> 'supplier_name' FROM res WHERE k = 'C2')`, 'Biotecnicas 0157');
expect('C-7 an invoice left to pay without supplier still works as before', propose('c7', 'CASUAL_WITH_INVOICE', J(PEND(7, { fiscal: FISCAL(7, '30709998885') })), 'C7'), 'OK:%"type": "PENDING_EXPENSE"%');
expect('C-7a … confirmed: a payable', confirm('c7b', 'C7', 1, 'C7R'), 'OK:%"payable_id"%');
expect('C-7b … and no supplier link', `(SELECT (v -> 'result' ? 'supplier_link')::text FROM res WHERE k = 'C7R')`, 'false');
expect('C-8 the same invoice number for the same supplier again: proposed', propose('c8', 'CASUAL_WITH_INVOICE', J(PEND(6, { supplier_id: SUP })), 'C8'), 'OK:%');
expect('C-8b … the confirmation fails (duplicate invoice), nothing recorded', confirm('c8b', 'C8', 1), 'OK:%"ok": false%DUPLICATE_%');
expect('C-8c … the supplier account unchanged', `(SELECT (${SUPBAL} - bal) FROM c0)`, '1210.00');

// ── D. «solo crédito fiscal» after the photo: the open draft becomes VAT-only ─
expect('D-1 an expense draft with its invoice', propose('d1', 'CASUAL_WITH_INVOICE', J(PEND(9, { fiscal: FISCAL(9, '30709998885') })), 'D1'), 'OK:%"type": "PENDING_EXPENSE"%');
expect('D-2 corrected with vat_only: VAT_ONLY_DOCUMENT',
  correct('d2', 'D1', 1, J({ date: TODAY, total: 1210, vat_only: true, fiscal: FISCAL(9, '30709998885') }), 'D2'), 'OK:%"type": "VAT_ONLY_DOCUMENT"%');
expect('D-2b … stored as such', STATE('D1'), 'VAT_ONLY_DOCUMENT:DRAFT');
add(`CREATE TEMP TABLE d0 AS SELECT (SELECT count(*) FROM purchases) AS purch, (SELECT count(*) FROM fiscal_document) AS fd;`);
expect('D-3 confirmed', confirm('d3', 'D1', 2), 'OK:%"state": "CONFIRMED"%"fiscal_document_id"%');
expect('D-3b … a fiscal document only, no purchase', `(SELECT ((SELECT count(*) FROM purchases) - purch) || ',' || ((SELECT count(*) FROM fiscal_document) - fd) FROM d0)`, '0,1');
expect('D-4 a VAT-only draft', propose('d4', 'VAT_ONLY_DOCUMENT', J({ date: TODAY, total: 1210, vat_only: true, fiscal: FISCAL(10, '30709998885') }), 'D4'), 'OK:%');
expect('D-4b … corrected without vat_only: an expense again', correct('d4b', 'D4', 1, J(PEND(10, { fiscal: FISCAL(10, '30709998885') }))), 'OK:%');
expect('D-4c … stored as such', STATE('D4'), 'PENDING_EXPENSE:DRAFT');

// ── E. privileges ─────────────────────────────────────────────────────────────
expect('E-1 wa_correct / wa_context: DEFINER, owner postgres, EXECUTE for authenticated only',
  `(SELECT string_agg(p.proname || '=' || p.prosecdef || pg_get_userbyid(p.proowner) || has_function_privilege('authenticated', p.oid, 'EXECUTE') || has_function_privilege('anon', p.oid, 'EXECUTE') || has_function_privilege('service_role', p.oid, 'EXECUTE'), ',' ORDER BY p.proname)
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('wa_correct', 'wa_context'))`,
  'wa_context=truepostgrestruefalsefalse,wa_correct=truepostgrestruefalsefalse');
expect('E-2 the internals are closed to authenticated',
  `(SELECT bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text FROM pg_proc p WHERE p.pronamespace = 'wa'::regnamespace
      AND p.proname IN ('validate_payload', 'validate_payload_0149', 'dispatch', 'dispatch_0111', 'correct_0149', 'context_0149'))`, 'false');

add('ROLLBACK;');
const target = assertSafeDestructiveTarget(process.env.TEST_DATABASE_URL);
const containers = (dockerRun(['ps', '--filter', 'name=supabase_db', '--format', '{{.Names}}']).stdout || '').trim().split('\n').filter(Boolean);
const container = containers.find((c) => (dockerRun(['port', c, '5432/tcp']).stdout || '').includes(`:${target.port}`));
if (!container) { console.error(`  no running supabase_db container mapped to the guarded port ${target.port}. Run \`supabase start\`.`); process.exit(1); }
console.log(`  container: ${container}`);
for (const f of [FILE]) {
  const cp = dockerRun(['exec', '-i', container, 'sh', '-c', `cat > /tmp/${f}`], readFileSync(resolve(import.meta.dirname, '../../supabase/target-migrations', f), 'utf8'));
  if (cp.status !== 0) { console.error(`  could not copy ${f} into the container`); process.exit(1); }
}
const r = dockerRun(['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], sql.join('\n'));
const lines = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.replace(/^.*NOTICE:\s*/, '')).filter((l) => /^(PASS|FAIL) /.test(l));
for (const l of lines) console.log(`    ${l.startsWith('PASS') ? 'OK ' : 'MAL'}  ${l.slice(5)}`);
const pass = lines.filter((l) => l.startsWith('PASS')).length;
const fail = lines.length - pass;
if (r.status !== 0) {
  console.log(`    MAL  psql aborted: ${(`${r.stdout}\n${r.stderr}`.split('\n').find((l) => /ERROR/.test(l)) || '').slice(0, 300)}`);
  process.exit(1);
}
console.log(`\n  ${pass} PASS, ${fail} FAIL`);
process.exit(fail === 0 && pass > 0 ? 0 : 1);
