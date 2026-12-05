#!/usr/bin/env node
/**
 * 0149 — WhatsApp: a partner withdrawal (Retiro de socios) recorded from the bot exactly as the ERP does (register_management_event
 * RETIRO with its socio and account; cash / bank only; out of the expenses). Expense drafts unchanged. LOCAL TEST DATABASE ONLY;
 * one transaction, rolled back. If 0149 is not yet in the ledger it is applied inside that transaction.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/wa_retiro_socios_0149.test.mjs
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

const FILE = '0149_wa_retiro_socios.sql';
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const ADMIN = 'aaaaaaaa-0149-0000-0000-00000000000a';
const GW = 'aaaaaaaa-0149-0000-0000-0000000000ff';
const PHONE = '+5491100000149';
const G_SOC = 'bbbbbbbb-0149-0000-0000-0000000000b1';
const S_FRAN = 'cccccccc-0149-0000-0000-0000000000f1';
const S_SANTI = 'cccccccc-0149-0000-0000-0000000000f2';
const C_GAS = 'cccccccc-0149-0000-0000-0000000000c1';
const CASH = `(SELECT id FROM financial_account WHERE account_type = 'CASH' AND activo ORDER BY nombre LIMIT 1)`;
const BANK = `(SELECT id FROM financial_account WHERE account_type = 'BANK_ACCOUNT' AND activo ORDER BY nombre LIMIT 1)`;
const RES = (key, path) => `(SELECT v ->> '${path}' FROM res WHERE k = '${key}')`;
const P = (expr) => `{{${expr}}}`;

const sql = [];
const add = (s) => sql.push(s);
const expect = (name, got, like) => add(`SELECT pg_temp.expect(${lit(name)}, (${got})::text, ${lit(like)});`);
const as = (role, uid, call, key = null) => `pg_temp.run_as(${lit(role)}, ${lit(uid)}, ${lit(call)}, ${lit(key)})`;
const GWC = (call, key) => as('authenticated', GW, call, key);
/** a fresh accepted message (text, or a button whose payload is a SQL expression) → its id */
const MSG = (k, button = null) => `(SELECT pg_temp.msg(${lit(k)}, ${button === null ? 'NULL' : button}))`;
const BTN = (draftKey, v, kind = 'CONFIRM') => `'${kind}:' || ${RES(draftKey, 'draft_id')} || ':${v}'`;
const J = (o) => `${lit(JSON.stringify(o))}::jsonb`;
const propose = (k, type, payload, key) => GWC(`SELECT wa_propose(${P(MSG(k))}::bigint, ${lit(type)}, ${payload})::text`, key);
const correct = (k, draftKey, v, payload, key) => GWC(`SELECT wa_correct(${P(MSG(k))}::bigint, ${P(RES(draftKey, 'draft_id'))}::uuid, ${v}, ${payload})::text`, key);
const confirm = (k, draftKey, v, kind = 'CONFIRM', key = null) => GWC(`SELECT wa_confirm(${P(MSG(k, BTN(draftKey, v, kind)))}::bigint, ${P(RES(draftKey, 'draft_id'))}::uuid, ${v})::text`, key);
const cancel = (k, draftKey, v) => GWC(`SELECT wa_cancel(${P(MSG(k))}::bigint, ${P(RES(draftKey, 'draft_id'))}::uuid, ${v})::text`);
const TYPE = (draftKey) => `(SELECT d.type || ':' || d.state FROM wa.draft d WHERE d.id = ${RES(draftKey, 'draft_id')}::uuid)`;
const TODAY = `(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`;
const withAcc = (o, acc) => `${J(o)} || jsonb_build_object('account_id', ${P(acc)}::uuid)`;

add(`\\set ON_ERROR_STOP 1
BEGIN;
SELECT (EXISTS (SELECT 1 FROM migration_ledger.applied WHERE version = '0149')) AS has_0149 \\gset
\\if :has_0149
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
  VALUES ('T0149-' || p_key, '${PHONE}', '${ADMIN}', now(), CASE WHEN p_button IS NULL THEN 'text' ELSE 'interactive' END,
          CASE WHEN p_button IS NULL THEN 'mensaje ' || p_key END, p_button, md5(p_key), 'ACCEPTED') RETURNING id INTO v;
  INSERT INTO msg VALUES (p_key, v);
  RETURN v;
END $f$;
INSERT INTO perfiles (id, email, rol_type) VALUES ('${ADMIN}', 'wa-0149-admin@test.local', 'ADMIN');
INSERT INTO wa.config (singleton, gateway_user_id, enabled) VALUES (true, '${GW}', true)
  ON CONFLICT (singleton) DO UPDATE SET gateway_user_id = EXCLUDED.gateway_user_id, enabled = true;
INSERT INTO wa.sender (phone_e164, perfil_id) VALUES ('${PHONE}', '${ADMIN}');
INSERT INTO expense_category_group (id, nombre, kind, display_order) VALUES ('${G_SOC}', 'Retiros 0149', 'OWNER_WITHDRAWAL', 99);
INSERT INTO expense_category (id, nombre, pnl_cost_class, group_id) VALUES
  ('${S_FRAN}', 'Fran 0149', 'INDIRECT', '${G_SOC}'), ('${S_SANTI}', 'Santi 0149', 'INDIRECT', '${G_SOC}'),
  ('${C_GAS}', 'Gasoil 0149', 'INDIRECT', (SELECT id FROM expense_category_group WHERE nombre = 'Otros'));
INSERT INTO management_period (periodo_fecha, status) VALUES (date_trunc('month', ${TODAY})::date, 'OPEN') ON CONFLICT (periodo_fecha) DO UPDATE SET status = 'OPEN';
CREATE TEMP TABLE c0 AS SELECT (SELECT count(*) FROM purchases) AS purch, (SELECT count(*) FROM management_event) AS ev,
  (SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE financial_account_id = ${CASH}) AS cash;`);

// ── A. the catalog lists the socios after the expense subcategories ─────────
const CAT = GWC(`SELECT (wa_context(${P(MSG('ctx'))}::bigint) -> 'catalog' -> 'categories')::text`, 'CTX');
expect('A-1 wa_context still answers', CAT, 'OK:[%');
expect('A-2 the socios are listed with kind OWNER_WITHDRAWAL',
  `(SELECT string_agg(c ->> 'nombre', ',' ORDER BY c ->> 'nombre') FROM jsonb_array_elements((SELECT v FROM res WHERE k = 'CTX')) c WHERE c ->> 'kind' = 'OWNER_WITHDRAWAL' AND c ->> 'nombre' LIKE '%0149')`, 'Fran 0149,Santi 0149');
expect('A-3 … after every expense subcategory (the codes S1…Sn of the expenses do not move)',
  `(SELECT (max(i) FILTER (WHERE c ->> 'kind' IS NULL) < min(i) FILTER (WHERE c ->> 'kind' = 'OWNER_WITHDRAWAL'))::text FROM jsonb_array_elements((SELECT v FROM res WHERE k = 'CTX')) WITH ORDINALITY t(c, i))`, 'true');

// ── B. a withdrawal: proposed, confirmed, recorded as the ERP does ──────────
const W = { total: 18000, concept: 'Retiro de socios Fran', category_id: S_FRAN, method: 'CASH', withdrawal: true };
expect('B-1 proposed: a DRAFT of type OWNER_WITHDRAWAL', propose('b1', 'OWNER_WITHDRAWAL', withAcc(W, CASH), 'B1'), 'OK:%"type": "OWNER_WITHDRAWAL"%');
expect('B-1b … stored as such', TYPE('B1'), 'OWNER_WITHDRAWAL:DRAFT');
expect('B-1c … no duplicate warning from expenses', `(SELECT (v ->> 'possible_duplicates') FROM res WHERE k = 'B1')`, '0');
expect('B-2 «Registrar sin clasif» is refused', confirm('b2', 'B1', 1, 'UNCLASSIFIED'), 'ERR:WA_UNCLASSIFIED_NOT_ALLOWED%');
expect('B-3 confirmed with its button', confirm('b3', 'B1', 1, 'CONFIRM', 'B3'), 'OK:%"state": "CONFIRMED"%"withdrawal": true%');
// [0150] the result names the socio and the account (for the bot's reply); before 0150 the check is not applicable
expect('B-3b [0150] the result carries socio_name and account_name',
  `(SELECT CASE WHEN position('''socio_name''' IN p.prosrc) = 0 THEN 'Fran 0149|true' ELSE (${RES('B3', 'result')}::jsonb ->> 'socio_name') || '|'
      || ((${RES('B3', 'result')}::jsonb ->> 'account_name') = (SELECT nombre FROM financial_account WHERE id = ${CASH})) END
      FROM pg_proc p WHERE p.oid = 'wa.confirm_withdrawal(bigint,uuid,integer)'::regprocedure)`, 'Fran 0149|true');
expect('B-4 one management event RETIRO with the socio, the account and the amount',
  `(SELECT me.event_type || '|' || me.amount || '|' || (me.socio_category_id = '${S_FRAN}') || '|' || (me.financial_account_id = ${CASH}) || '|' || me.reason
      FROM management_event me WHERE me.id = (${RES('B3', 'result')}::jsonb ->> 'management_event_id')::uuid)`, 'RETIRO|18000.00|true|true|Retiro de socios Fran (WhatsApp W-%)');
expect('B-5 the money left the cash (one posting of −18.000), no purchase / expense',
  `(SELECT ((SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE financial_account_id = ${CASH}) - c0.cash) || '|' || ((SELECT count(*) FROM purchases) - c0.purch) FROM c0)`, '-18000.00|0');
expect('B-6 a second confirmation: already confirmed, nothing new', confirm('b6', 'B1', 1), 'OK:%"already_confirmed": true%');
expect('B-6b … still one event', `(SELECT (SELECT count(*) FROM management_event) - c0.ev FROM c0)`, '1');

// ── C. refusals (nothing written) ─────────────────────────────────────────────
expect('C-1 a withdrawal with Mercado Pago is refused', propose('c1', 'OWNER_WITHDRAWAL', `${J({ ...W, method: 'MERCADOPAGO' })} || jsonb_build_object('account_id', ${P(`(SELECT id FROM financial_account WHERE nombre = 'Mercado Pago')`)}::uuid)`), 'ERR:WA_INVALID_PAYLOAD%cash or a bank%');
expect('C-2 a withdrawal for an expense subcategory is refused', propose('c2', 'OWNER_WITHDRAWAL', withAcc({ ...W, category_id: C_GAS }, CASH)), 'ERR:WA_INVALID_PAYLOAD%not a socio%');
expect('C-3 an expense in a socio is still refused (expense rules unchanged)', propose('c3', 'CASUAL_EXPENSE', withAcc({ total: 100, concept: 'x', category_id: S_FRAN, nature: 'OPERATING', method: 'CASH' }, CASH)), 'ERR:WA_INVALID_PAYLOAD%not selectable for expenses%');
expect('C-4 a withdrawal with an invoice is refused', propose('c4', 'OWNER_WITHDRAWAL', withAcc({ ...W, fiscal: { document_type: 'INVOICE_B' } }, CASH)), 'ERR:WA_INVALID_PAYLOAD%no invoice%');
expect('C-5 OWNER_WITHDRAWAL without the withdrawal mark is refused', propose('c5', 'OWNER_WITHDRAWAL', withAcc({ ...W, withdrawal: false }, CASH)), 'ERR:WA_INVALID_PAYLOAD%');
expect('C-6 an expense type cannot carry the mark', propose('c6', 'VAT_ONLY_DOCUMENT', J(W)), 'ERR:WA_INVALID_TYPE%');

// ── D. the owner's case: an expense draft whose «categoría» is Retiro de socios ──
const G = { total: 18000, concept: 'Retiro de socios Fran', category_id: C_GAS, nature: 'OPERATING' };
expect('D-1 proposed as an expense (method pending)', propose('d1', 'CASUAL_EXPENSE', J(G), 'D1'), 'OK:%"state": "DRAFT"%');
expect('D-2 corrected to a withdrawal with the socio still to choose', correct('d2', 'D1', 1, J({ total: 18000, concept: 'Retiro de socios Fran', withdrawal: true }), 'D2'), 'OK:%"version": 2%');
expect('D-2b … the draft is now OWNER_WITHDRAWAL', TYPE('D1'), 'OWNER_WITHDRAWAL:DRAFT');
expect('D-2c … every socio offered, method and account pending',
  `(SELECT (p ? 'category_pending')::text || '|' || (p -> 'category_options' @> '["${S_FRAN}", "${S_SANTI}"]'::jsonb)::text || '|' || (p ? 'method_pending')::text || '|' || (NOT p ? 'nature')::text
      FROM (SELECT v -> 'payload' AS p FROM res WHERE k = 'D2') x)`, 'true|true|true|true');
expect('D-3 not confirmable while the socio / method is pending', confirm('d3', 'D1', 2), 'ERR:WA_METHOD_REQUIRED%');
expect('D-4 the socio, by transfer, from a bank', correct('d4', 'D1', 2, withAcc({ total: 18000, concept: 'Retiro de socios Fran', category_id: S_SANTI, method: 'TRANSFER', withdrawal: true }, BANK)), 'OK:%"version": 3%');
expect('D-5 a cash account for a transfer is refused', correct('d5', 'D1', 3, withAcc({ total: 18000, concept: 'x', category_id: S_SANTI, method: 'TRANSFER', withdrawal: true }, CASH)), 'ERR:WA_ACCOUNT_NOT_SELECTABLE%');
expect('D-6 confirmed: RETIRO from the bank for Santi', confirm('d6', 'D1', 3, 'CONFIRM', 'D6'), 'OK:%"state": "CONFIRMED"%');
expect('D-6b … the event', `(SELECT (me.socio_category_id = '${S_SANTI}') || '|' || (me.financial_account_id = ${BANK}) FROM management_event me WHERE me.id = (${RES('D6', 'result')}::jsonb ->> 'management_event_id')::uuid)`, 'true|true');

// ── E. back to an expense ─────────────────────────────────────────────────────
expect('E-1 a withdrawal proposed', propose('e1', 'OWNER_WITHDRAWAL', J({ total: 500, concept: 'Retiro', withdrawal: true }), 'E1'), 'OK:%OWNER_WITHDRAWAL%');
expect('E-2 corrected to an expense (Gasoil)', correct('e2', 'E1', 1, J({ total: 500, concept: 'Gasoil', category_id: C_GAS, nature: 'OPERATING' })), 'OK:%"version": 2%');
expect('E-2b … CASUAL_EXPENSE again', TYPE('E1'), 'CASUAL_EXPENSE:DRAFT');
expect('E-3 cancelled', cancel('e3', 'E1', 2), 'OK:%"state": "CANCELLED"%');

// ── F. privileges ─────────────────────────────────────────────────────────────
expect('F-1 the four API functions: DEFINER, owner postgres, EXECUTE for authenticated only',
  `(SELECT string_agg(p.proname || '=' || p.prosecdef || pg_get_userbyid(p.proowner) || has_function_privilege('authenticated', p.oid, 'EXECUTE') || has_function_privilege('anon', p.oid, 'EXECUTE') || has_function_privilege('service_role', p.oid, 'EXECUTE'), ',' ORDER BY p.proname)
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('wa_propose', 'wa_correct', 'wa_confirm', 'wa_context'))`,
  'wa_confirm=truepostgrestruefalsefalse,wa_context=truepostgrestruefalsefalse,wa_correct=truepostgrestruefalsefalse,wa_propose=truepostgrestruefalsefalse');
expect('F-2 the internals are closed to authenticated',
  `(SELECT bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text FROM pg_proc p WHERE p.pronamespace = 'wa'::regnamespace
      AND p.proname IN ('selectable_socios', 'socio_check', 'validate_payload', 'confirm_withdrawal', 'propose_0106', 'correct_0111', 'confirm_0111', 'context_0134'))`, 'false');
expect('F-3 an ERP ADMIN (not the gateway) cannot call wa_confirm', as('authenticated', ADMIN, `SELECT wa_confirm(1, '${S_FRAN}'::uuid, 1)::text`), 'ERR:FORBIDDEN%');

add('ROLLBACK;');
// ── run (rolled back) on the container behind the guarded local URL ─────────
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
