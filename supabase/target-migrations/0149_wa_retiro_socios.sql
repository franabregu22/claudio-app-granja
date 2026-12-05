-- ============================================================================
-- TARGET V1 — 0149 WHATSAPP: RETIRO DE SOCIOS (owner decision 2026-12-05, opción A)
--
--   «Gasté 18 mil. Retiro de socios Fran» could not be recorded: the bot only knew expense subcategories (a partner withdrawal is
--   not an expense — ADR-024, 0096) and asked for the category again and again. Now a WhatsApp draft can be a partner withdrawal,
--   recorded exactly as the ERP does from «Nuevo gasto → Retiros de socios → <socio>» (Compras.tsx): register_management_event
--   RETIRO with its socio and the account the money left — out of the expenses of the P&L, cash / bank only (a Mercado Pago
--   withdrawal is classified from its movement, never a second one).
--   1. wa.draft type OWNER_WITHDRAWAL; payload {date, total, concept, category_id = the socio (an active subcategory of an active
--      OWNER_WITHDRAWAL group) or category_pending + category_options (socios only), method CASH | TRANSFER (or pending),
--      account_id (or pending), withdrawal: true}. No invoice, no receipt file, no «a pagar», no Mercado Pago.
--   2. wa.validate_payload (wraps 0111): the withdrawal rules when payload.withdrawal; the expense rules otherwise (unchanged).
--   3. wa_propose / wa_correct (wrap 0106 / 0111): the draft type follows payload.withdrawal (an expense draft becomes a withdrawal
--      when its «categoría» is a socio, and back).
--   4. wa_confirm (wraps 0111): a withdrawal is confirmed by its own path (same guards as an expense: explicit CONFIRM button of
--      that version, owner, fresh, every datum chosen, socio and account re-checked locked, delegated ADMIN identity, failure kept on
--      the draft) → register_management_event('RETIRO', …, socio). Every other draft: the 0111 path, unchanged.
--   5. wa_context (wraps 0134): the catalog also lists the socios (kind OWNER_WITHDRAWAL, appended after the expense subcategories
--      so their codes S1…Sn do not move).
--   No data is written by this migration.
-- ============================================================================

-- ── 1. draft type ───────────────────────────────────────────────────────────
ALTER TABLE wa.draft DROP CONSTRAINT draft_type_check;
ALTER TABLE wa.draft ADD CONSTRAINT draft_type_check CHECK (type IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE', 'SUPPLIER_CREDIT_PURCHASE',
  'SUPPLIER_PURCHASE_WITH_INVOICE', 'VAT_ONLY_DOCUMENT', 'PENDING_EXPENSE', 'OWNER_WITHDRAWAL'));

-- the socios the bot may record a withdrawal for, read live from the ERP catalog (as wa.selectable_categories for expenses)
CREATE FUNCTION wa.selectable_socios() RETURNS TABLE (id UUID, nombre TEXT, grupo_id UUID, grupo TEXT)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT c.id, c.nombre::text, g.id, g.nombre::text FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
   WHERE c.activo AND g.kind::text = 'OWNER_WITHDRAWAL' AND g.activo
$$;
-- why a subcategory is not a selectable socio right now (NULL = it is); p_lock: FOR SHARE until the confirming transaction ends
CREATE FUNCTION wa.socio_check(p_id UUID, p_lock BOOLEAN) RETURNS TEXT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v RECORD;
BEGIN
  IF p_id IS NULL THEN RETURN 'socio required'; END IF;
  IF p_lock THEN
    SELECT c.nombre, c.activo, g.nombre AS grupo, g.kind::text AS kind, g.activo AS grupo_activo INTO v
      FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE c.id = p_id FOR SHARE OF c, g;
  ELSE
    SELECT c.nombre, c.activo, g.nombre AS grupo, g.kind::text AS kind, g.activo AS grupo_activo INTO v
      FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id WHERE c.id = p_id;
  END IF;
  IF NOT FOUND THEN RETURN 'unknown socio'; END IF;
  IF v.kind <> 'OWNER_WITHDRAWAL' THEN RETURN 'subcategory ' || v.nombre || ' is not a socio'; END IF;
  IF NOT v.activo THEN RETURN 'socio ' || v.nombre || ' is inactive'; END IF;
  IF NOT v.grupo_activo THEN RETURN 'category ' || v.grupo || ' is inactive'; END IF;
  RETURN NULL;
END $$;

-- ── 2. payload rules ────────────────────────────────────────────────────────
ALTER FUNCTION wa.validate_payload(TEXT, JSONB) RENAME TO validate_payload_0111;
CREATE FUNCTION wa.validate_payload(p_type TEXT, p_payload JSONB) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE p JSONB := p_payload; v_why TEXT; v_opt TEXT; v_today DATE := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
        v_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_type = 'OWNER_WITHDRAWAL' AND NOT (jsonb_typeof(p) = 'object' AND coalesce((p ->> 'withdrawal')::boolean, false)) THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a partner withdrawal is marked withdrawal';
  END IF;
  IF NOT (jsonb_typeof(p) = 'object' AND coalesce((p ->> 'withdrawal')::boolean, false)) THEN
    RETURN wa.validate_payload_0111(p_type, p);
  END IF;
  IF p_type NOT IN ('OWNER_WITHDRAWAL', 'CASUAL_EXPENSE') THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: only an expense draft can become a withdrawal'; END IF;
  IF p ?| ARRAY['fiscal', 'fiscal_pending', 'issuer_cuit_pending', 'vat_receiver_pending', 'vat_only', 'pending_payment', 'due_date', 'mp_source_id',
                'document_file_id', 'receipt', 'supplier_id', 'lines', 'attachments'] THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a partner withdrawal has no invoice, receipt, due date or Mercado Pago outflow';
  END IF;
  p := p || jsonb_build_object('date', coalesce(p ->> 'date', v_today::text));
  IF (p ->> 'date')::date > v_today + 1 THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: date in the future'; END IF;
  IF (p ->> 'total')::numeric IS NULL OR (p ->> 'total')::numeric <= 0 THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: total > 0 required'; END IF;
  IF length(coalesce(p ->> 'concept', '')) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: concept 1–100'; END IF;
  -- the socio: chosen, or still to choose among the socios offered (every one selectable right now)
  IF p ->> 'category_id' IS NULL THEN
    IF jsonb_typeof(coalesce(p -> 'category_options', '[]'::jsonb)) <> 'array' OR jsonb_array_length(coalesce(p -> 'category_options', '[]'::jsonb)) > 20 THEN
      RAISE EXCEPTION 'WA_INVALID_PAYLOAD: category_options';
    END IF;
    FOR v_opt IN SELECT jsonb_array_elements_text(coalesce(p -> 'category_options', '[]'::jsonb)) LOOP
      IF v_opt !~ v_uuid THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: category_options'; END IF;
      v_why := wa.socio_check(v_opt::uuid, false);
      IF v_why IS NOT NULL THEN RAISE EXCEPTION '%: %', CASE WHEN v_why LIKE '%inactive' THEN 'WA_CATEGORY_NOT_SELECTABLE' ELSE 'WA_INVALID_PAYLOAD' END, v_why; END IF;
    END LOOP;
    p := p || jsonb_build_object('category_pending', true, 'category_options',
               CASE WHEN jsonb_array_length(coalesce(p -> 'category_options', '[]'::jsonb)) > 0 THEN p -> 'category_options'
                    ELSE (SELECT coalesce(jsonb_agg(s.id ORDER BY s.nombre), '[]'::jsonb) FROM wa.selectable_socios() s) END);
  ELSE
    IF (p ->> 'category_id') !~ v_uuid THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: category_id'; END IF;
    v_why := wa.socio_check((p ->> 'category_id')::uuid, false);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION '%: %', CASE WHEN v_why LIKE '%inactive' THEN 'WA_CATEGORY_NOT_SELECTABLE' ELSE 'WA_INVALID_PAYLOAD' END, v_why; END IF;
    p := p - 'category_pending' - 'category_options';
  END IF;
  -- where the money left: cash or bank only, never presumed (as an expense)
  IF p ->> 'method' IS NULL THEN
    IF p ->> 'account_id' IS NOT NULL THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: an account without its method'; END IF;
    p := (p - 'method' - 'account_id') || jsonb_build_object('method_pending', true, 'account_pending', true);
  ELSIF (p ->> 'method') NOT IN ('CASH', 'TRANSFER') THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a partner withdrawal leaves cash or a bank account (a Mercado Pago one is classified from its movement)';
  ELSIF p ->> 'account_id' IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM wa.selectable_accounts() s WHERE s.method = p ->> 'method') THEN
      RAISE EXCEPTION 'WA_ACCOUNT_NOT_SELECTABLE: no enabled account for %', p ->> 'method';
    END IF;
    p := (p - 'method_pending') || jsonb_build_object('account_pending', true);
  ELSE
    IF (p ->> 'account_id') !~ v_uuid THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: account_id'; END IF;
    v_why := wa.account_check((p ->> 'account_id')::uuid, p ->> 'method', false);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION 'WA_ACCOUNT_NOT_SELECTABLE: %', v_why; END IF;
    p := p - 'account_pending' - 'method_pending';
  END IF;
  RETURN (p - 'nature' - 'net' - 'counterparty' - 'mp_link_pending') || jsonb_build_object('withdrawal', true, 'needs_mp', false);
END $$;

-- ── 3. the draft type follows payload.withdrawal ────────────────────────────
ALTER FUNCTION public.wa_propose(BIGINT, TEXT, JSONB) SET SCHEMA wa;
ALTER FUNCTION wa.wa_propose(BIGINT, TEXT, JSONB) RENAME TO propose_0106;
REVOKE ALL ON FUNCTION wa.propose_0106(BIGINT, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_propose(p_inbound_id BIGINT, p_type TEXT, p_payload JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_w BOOLEAN := p_type = 'OWNER_WITHDRAWAL' OR (jsonb_typeof(p_payload) = 'object' AND coalesce((p_payload ->> 'withdrawal')::boolean, false));
        r JSONB;
BEGIN
  PERFORM wa.gate();
  IF v_w AND p_type NOT IN ('OWNER_WITHDRAWAL', 'CASUAL_EXPENSE') THEN RAISE EXCEPTION 'WA_INVALID_TYPE: %', p_type; END IF;
  IF p_type = 'OWNER_WITHDRAWAL' AND NOT coalesce((p_payload ->> 'withdrawal')::boolean, false) THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a partner withdrawal is marked withdrawal';
  END IF;
  -- the 0102 chain knows expense types only: the draft is created as CASUAL_EXPENSE (validated by the withdrawal rules above), then typed
  r := wa.propose_0106(p_inbound_id, CASE WHEN v_w THEN 'CASUAL_EXPENSE' ELSE p_type END,
                       CASE WHEN v_w THEN p_payload || jsonb_build_object('withdrawal', true) ELSE p_payload END);
  IF v_w AND coalesce((r ->> 'ok')::boolean, false) AND r ? 'draft_id' THEN
    UPDATE wa.draft SET type = 'OWNER_WITHDRAWAL' WHERE id = (r ->> 'draft_id')::uuid AND type = 'CASUAL_EXPENSE';
    r := (r - 'possible_duplicates' - 'duplicates') || jsonb_build_object('type', 'OWNER_WITHDRAWAL', 'possible_duplicates', 0, 'duplicates', '[]'::jsonb);
  END IF;
  RETURN r;
END $$;

ALTER FUNCTION public.wa_correct(BIGINT, UUID, INTEGER, JSONB) SET SCHEMA wa;
ALTER FUNCTION wa.wa_correct(BIGINT, UUID, INTEGER, JSONB) RENAME TO correct_0111;
REVOKE ALL ON FUNCTION wa.correct_0111(BIGINT, UUID, INTEGER, JSONB) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_correct(p_inbound_id BIGINT, p_draft_id UUID, p_expected_version INTEGER, p_payload JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_w BOOLEAN := jsonb_typeof(p_payload) = 'object' AND coalesce((p_payload ->> 'withdrawal')::boolean, false); r JSONB;
BEGIN
  PERFORM wa.gate();
  -- expense ⇄ withdrawal: the type follows the corrected payload (the correction re-checks owner, state and version; a refusal rolls
  -- this back with it). Back to an expense it is CASUAL_EXPENSE; the 0106 / 0111 wrappers then set PENDING / WITH_INVOICE if due.
  UPDATE wa.draft SET type = CASE WHEN v_w THEN 'OWNER_WITHDRAWAL' ELSE 'CASUAL_EXPENSE' END
   WHERE id = p_draft_id AND state IN ('DRAFT', 'FAILED') AND type IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE', 'PENDING_EXPENSE', 'OWNER_WITHDRAWAL')
     AND (type = 'OWNER_WITHDRAWAL') <> v_w;
  r := wa.correct_0111(p_inbound_id, p_draft_id, p_expected_version, p_payload);
  IF v_w AND coalesce((r ->> 'ok')::boolean, false) THEN
    r := (r - 'possible_duplicates' - 'duplicates') || jsonb_build_object('type', 'OWNER_WITHDRAWAL', 'possible_duplicates', 0, 'duplicates', '[]'::jsonb);
  END IF;
  RETURN r;
END $$;

-- ── 4. confirmation of a withdrawal ─────────────────────────────────────────
CREATE FUNCTION wa.confirm_withdrawal(p_inbound_id BIGINT, p_draft_id UUID, p_expected_version INTEGER) RETURNS JSONB
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE ci RECORD; d wa.draft; v_key TEXT; v_old_sub TEXT; v_old_claims TEXT; v_res JSONB; v_err TEXT; v_why TEXT; r JSONB;
BEGIN
  SELECT * INTO ci FROM wa.claim_inbound(p_inbound_id, 'CONFIRM', p_draft_id);
  IF ci.replay IS NOT NULL THEN RETURN ci.replay; END IF;
  d := wa.lock_owned_draft(ci.msg, p_draft_id, p_expected_version);
  IF d.state = 'CONFIRMED' THEN
    r := (SELECT jsonb_build_object('ok', true, 'already_confirmed', true, 'draft_id', d.id, 'short_code', d.short_code, 'result', x.result)
            FROM wa.confirmation x WHERE x.draft_id = d.id);
    PERFORM wa.audit('CONFIRM', 'ALREADY_CONFIRMED', d.owner_perfil_id, p_inbound_id, d.id, d.version, NULL);
    RETURN wa.use_inbound(p_inbound_id, 'CONFIRM', d.id, r);
  END IF;
  IF wa.expire_if_due(d) THEN RETURN wa.use_inbound(p_inbound_id, 'CONFIRM', d.id, jsonb_build_object('ok', false, 'error', 'WA_DRAFT_EXPIRED')); END IF;
  IF d.state <> 'DRAFT' THEN RAISE EXCEPTION 'WA_DRAFT_NOT_CONFIRMABLE: %', d.state; END IF;
  IF (ci.msg).button_payload IS DISTINCT FROM 'CONFIRM:' || d.id || ':' || d.version THEN
    IF (ci.msg).button_payload = 'UNCLASSIFIED:' || d.id || ':' || d.version THEN
      RAISE EXCEPTION 'WA_UNCLASSIFIED_NOT_ALLOWED: a partner withdrawal always names its socio';
    END IF;
    RAISE EXCEPTION 'WA_CONFIRMATION_NOT_EXPLICIT: the confirm button of version % is required', d.version;
  END IF;
  IF (ci.msg).meta_ts < d.version_at - interval '5 seconds' THEN RAISE EXCEPTION 'WA_CONFIRMATION_STALE'; END IF;
  IF NOT coalesce((d.payload ->> 'withdrawal')::boolean, false) THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: the draft type and its payload differ'; END IF;
  IF d.payload ->> 'method' IS NULL OR d.payload ? 'method_pending' THEN RAISE EXCEPTION 'WA_METHOD_REQUIRED: say how the money left first'; END IF;
  IF d.payload ->> 'category_id' IS NULL THEN RAISE EXCEPTION 'WA_CATEGORY_REQUIRED: choose the socio first'; END IF;
  IF d.payload ->> 'account_id' IS NULL THEN RAISE EXCEPTION 'WA_ACCOUNT_REQUIRED: choose the account first'; END IF;
  UPDATE wa.draft SET state = 'CONFIRMING', updated_at = now() WHERE id = d.id;
  v_key := 'WA:' || d.id || ':v' || d.version;
  BEGIN   -- subtransaction: an accounting refusal rolls back only the accounting part; the draft records the failure
    v_why := wa.socio_check((d.payload ->> 'category_id')::uuid, true);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION 'WA_CATEGORY_NOT_SELECTABLE: %', v_why; END IF;
    IF d.payload ->> 'method' NOT IN ('CASH', 'TRANSFER') THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: cash or bank only'; END IF;
    v_why := wa.account_check((d.payload ->> 'account_id')::uuid, d.payload ->> 'method', true);
    IF v_why IS NOT NULL THEN RAISE EXCEPTION 'WA_ACCOUNT_NOT_SELECTABLE: %', v_why; END IF;
    v_old_sub := current_setting('request.jwt.claim.sub', true);
    v_old_claims := current_setting('request.jwt.claims', true);
    PERFORM set_config('request.jwt.claim.sub', d.owner_perfil_id::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', d.owner_perfil_id, 'role', 'authenticated')::text, true);
    IF auth.uid() IS DISTINCT FROM d.owner_perfil_id OR current_app_role() <> 'ADMIN' THEN RAISE EXCEPTION 'WA_DELEGATION_MISMATCH'; END IF;
    v_res := register_management_event(
      p_event_type := 'RETIRO', p_effective_date := (d.payload ->> 'date')::date, p_amount := (d.payload ->> 'total')::numeric,
      p_idempotency_key := v_key, p_reason := left(d.payload ->> 'concept', 100) || ' (WhatsApp ' || d.short_code || ')',
      p_financial_account_id := (d.payload ->> 'account_id')::uuid, p_compensates_event_id := NULL,
      p_socio_category_id := (d.payload ->> 'category_id')::uuid)
      || jsonb_build_object('withdrawal', true, 'amount', (d.payload ->> 'total')::numeric, 'socio_id', d.payload ->> 'category_id',
                            'account_id', d.payload ->> 'account_id', 'financial_effect', 'PAYMENT_POSTED');
    IF auth.uid() IS DISTINCT FROM d.owner_perfil_id THEN RAISE EXCEPTION 'WA_DELEGATION_DRIFT'; END IF;
    PERFORM set_config('request.jwt.claim.sub', coalesce(v_old_sub, ''), true);
    PERFORM set_config('request.jwt.claims', coalesce(v_old_claims, ''), true);
  EXCEPTION WHEN others THEN
    v_err := SQLERRM;
    UPDATE wa.draft SET state = 'FAILED', error_code = left(v_err, 200), updated_at = now() WHERE id = d.id;
    PERFORM wa.audit('CONFIRM', 'FAILED', d.owner_perfil_id, p_inbound_id, d.id, d.version, jsonb_build_object('error', left(v_err, 200)));
    RETURN wa.use_inbound(p_inbound_id, 'CONFIRM', d.id, jsonb_build_object('ok', false, 'draft_id', d.id, 'short_code', d.short_code, 'error', left(v_err, 200)));
  END;
  UPDATE wa.draft SET state = 'CONFIRMED', result = v_res, updated_at = now() WHERE id = d.id;
  INSERT INTO wa.confirmation (draft_id, version, perfil_id, inbound_id, payload_sha256, idempotency_key, result)
  VALUES (d.id, d.version, d.owner_perfil_id, p_inbound_id, encode(extensions.digest(convert_to(d.payload::text, 'UTF8'), 'sha256'), 'hex'), v_key, v_res);
  PERFORM wa.audit('CONFIRM', 'CONFIRMED', d.owner_perfil_id, p_inbound_id, d.id, d.version, jsonb_build_object('idempotency_key', v_key, 'mode', 'WITHDRAWAL'));
  r := jsonb_build_object('ok', true, 'draft_id', d.id, 'short_code', d.short_code, 'state', 'CONFIRMED', 'unclassified', false, 'result', v_res);
  RETURN wa.use_inbound(p_inbound_id, 'CONFIRM', d.id, r);
END $$;

ALTER FUNCTION public.wa_confirm(BIGINT, UUID, INTEGER) SET SCHEMA wa;
ALTER FUNCTION wa.wa_confirm(BIGINT, UUID, INTEGER) RENAME TO confirm_0111;
REVOKE ALL ON FUNCTION wa.confirm_0111(BIGINT, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_confirm(p_inbound_id BIGINT, p_draft_id UUID, p_expected_version INTEGER) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM wa.gate();
  IF EXISTS (SELECT 1 FROM wa.draft d WHERE d.id = p_draft_id AND d.type = 'OWNER_WITHDRAWAL') THEN
    RETURN wa.confirm_withdrawal(p_inbound_id, p_draft_id, p_expected_version);
  END IF;
  IF EXISTS (SELECT 1 FROM wa.draft d WHERE d.id = p_draft_id AND d.state = 'DRAFT' AND coalesce((d.payload ->> 'withdrawal')::boolean, false)) THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: the draft type and its payload differ';
  END IF;
  RETURN wa.confirm_0111(p_inbound_id, p_draft_id, p_expected_version);
END $$;

-- ── 5. context: the socios in the catalog ───────────────────────────────────
ALTER FUNCTION public.wa_context(BIGINT) SET SCHEMA wa;
ALTER FUNCTION wa.wa_context(BIGINT) RENAME TO context_0134;
REVOKE ALL ON FUNCTION wa.context_0134(BIGINT) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_context(p_inbound_id BIGINT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r JSONB; v_soc JSONB;
BEGIN
  PERFORM wa.gate();
  r := wa.context_0134(p_inbound_id);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'nombre', s.nombre, 'grupo_id', s.grupo_id, 'grupo', s.grupo, 'kind', 'OWNER_WITHDRAWAL')
                            ORDER BY s.grupo, s.nombre), '[]'::jsonb)
    INTO v_soc FROM wa.selectable_socios() s;
  RETURN jsonb_set(r, '{catalog,categories}', coalesce(r #> '{catalog,categories}', '[]'::jsonb) || v_soc);
END $$;

-- ── privileges: API entry points DEFINER, owner postgres, EXECUTE authenticated only; internals closed ──
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.wa_propose(bigint,text,jsonb)', 'public.wa_correct(bigint,uuid,integer,jsonb)',
                               'public.wa_confirm(bigint,uuid,integer)', 'public.wa_context(bigint)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOR f IN SELECT unnest(ARRAY['wa.selectable_socios()', 'wa.socio_check(uuid,boolean)', 'wa.validate_payload(text,jsonb)',
                               'wa.validate_payload_0111(text,jsonb)', 'wa.confirm_withdrawal(bigint,uuid,integer)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $p$;
