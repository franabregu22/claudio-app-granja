-- ============================================================================
-- TARGET V1 — 0157 WHATSAPP: LA FACTURA «A PAGAR» DE UN PROVEEDOR VA A SU CUENTA; «SOLO CRÉDITO FISCAL» DESPUÉS DE LA FOTO
--                                                                                     (owner decision 2026-12-09)
--
--   A WhatsApp invoice left to pay whose issuer CUIT is an existing supplier's became a pending expense WITHOUT supplier: the debt did
--   not add to what was already owed to that supplier. And «solo crédito fiscal» said in a separate message, after the photo, could
--   not turn the open expense draft into a VAT-only document.
--   1. wa.validate_payload (wraps 0149): an expense draft left to pay may carry supplier_id — only with its invoice (fiscal), the
--      supplier active and its CUIT (suppliers.fiscal_id, 11 digits) equal to the invoice issuer's. supplier_name is set from the DB.
--      A supplier on anything else (paid now, no invoice, another CUIT) is refused.
--   2. wa.dispatch (wraps 0111): a PENDING_EXPENSE with supplier_id is recorded as before (register_pending_expense) and in the same
--      transaction moved to the supplier's account with assign_payable_to_supplier (0110, as «Asignar a proveedor» in Cuentas a pagar):
--      the supplier's debt grows by the invoice, no money moves. The supplier and its CUIT are re-checked at confirmation.
--   3. wa_correct (wraps 0149): the draft type follows payload.vat_only (an expense draft becomes VAT_ONLY_DOCUMENT, and back).
--   4. wa_context (wraps 0149): catalog.suppliers = the active suppliers with a valid CUIT {id, nombre, cuit}; after = the sender's
--      accepted messages AFTER this one, received within 10 minutes of it (≤ 4, oldest first: at, kind, text, action) — the bot reads
--      the context again once a photo was read, so «solo crédito fiscal» written while it was being read is not lost.
--   No data is written by this migration.
-- ============================================================================

-- ── 1. payload rules: a supplier on an invoice left to pay ───────────────────
ALTER FUNCTION wa.validate_payload(TEXT, JSONB) RENAME TO validate_payload_0149;
CREATE FUNCTION wa.validate_payload(p_type TEXT, p_payload JSONB) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE p JSONB := p_payload; v_sup suppliers; v_issuer TEXT; r JSONB;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ? 'supplier_id' OR coalesce((p ->> 'withdrawal')::boolean, false)
     OR p_type NOT IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE', 'PENDING_EXPENSE') THEN
    RETURN wa.validate_payload_0149(p_type, p - 'supplier_name');
  END IF;
  IF NOT (p_type = 'PENDING_EXPENSE' OR coalesce((p ->> 'pending_payment')::boolean, false)) THEN
    RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a supplier only on an invoice left to pay';
  END IF;
  IF jsonb_typeof(p -> 'fiscal') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: a supplier only with its invoice'; END IF;
  IF coalesce(p ->> 'supplier_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: supplier_id'; END IF;
  SELECT * INTO v_sup FROM suppliers WHERE id = (p ->> 'supplier_id')::uuid;
  IF NOT FOUND OR NOT v_sup.activo THEN RAISE EXCEPTION 'WA_INVALID_PAYLOAD: unknown or inactive supplier'; END IF;
  v_issuer := p -> 'fiscal' ->> 'issuer_tax_id';
  IF client_cuit(v_sup.fiscal_id) IS NULL OR client_cuit(v_sup.fiscal_id) IS DISTINCT FROM v_issuer THEN
    RAISE EXCEPTION 'WA_SUPPLIER_CUIT_MISMATCH: the invoice issuer is not that supplier';
  END IF;
  r := wa.validate_payload_0149(p_type, p - 'supplier_id' - 'supplier_name');
  RETURN r || jsonb_build_object('supplier_id', v_sup.id, 'supplier_name', v_sup.nombre);
END $$;

-- ── 2. recording: the pending expense goes to the supplier's account ─────────
ALTER FUNCTION wa.dispatch(wa.draft, TEXT) RENAME TO dispatch_0111;
CREATE FUNCTION wa.dispatch(d wa.draft, p_key TEXT) RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r JSONB; v_sup suppliers; v_link JSONB;
BEGIN
  r := wa.dispatch_0111(d, p_key);
  IF d.type = 'PENDING_EXPENSE' AND d.payload ? 'supplier_id' THEN
    SELECT * INTO v_sup FROM suppliers WHERE id = (d.payload ->> 'supplier_id')::uuid FOR SHARE;
    IF NOT FOUND OR NOT v_sup.activo THEN RAISE EXCEPTION 'WA_SUPPLIER_NOT_SELECTABLE: unknown or inactive supplier'; END IF;
    IF client_cuit(v_sup.fiscal_id) IS DISTINCT FROM d.payload -> 'fiscal' ->> 'issuer_tax_id' THEN
      RAISE EXCEPTION 'WA_SUPPLIER_CUIT_MISMATCH: the invoice issuer is not that supplier';
    END IF;
    IF r ->> 'payable_id' IS NULL THEN RAISE EXCEPTION 'WA_SUPPLIER_LINK: the pending expense returned no obligation'; END IF;
    v_link := assign_payable_to_supplier((r ->> 'payable_id')::uuid, v_sup.id,
                                         'WhatsApp ' || d.short_code || ': factura de ' || v_sup.nombre,
                                         left(p_key, 90) || ':SUP', d.payload -> 'fiscal' ->> 'external_number');
    r := r || jsonb_build_object('supplier_link', v_link, 'supplier_id', v_sup.id, 'supplier_name', v_sup.nombre);
  END IF;
  RETURN r;
END $$;

-- ── 3. correction: the draft type follows payload.vat_only ───────────────────
ALTER FUNCTION public.wa_correct(BIGINT, UUID, INTEGER, JSONB) SET SCHEMA wa;
ALTER FUNCTION wa.wa_correct(BIGINT, UUID, INTEGER, JSONB) RENAME TO correct_0149;
REVOKE ALL ON FUNCTION wa.correct_0149(BIGINT, UUID, INTEGER, JSONB) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_correct(p_inbound_id BIGINT, p_draft_id UUID, p_expected_version INTEGER, p_payload JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_vat BOOLEAN := jsonb_typeof(p_payload) = 'object' AND coalesce((p_payload ->> 'vat_only')::boolean, false); r JSONB;
BEGIN
  PERFORM wa.gate();
  -- expense ⇄ VAT-only document (the correction re-checks owner, state and version; a refusal rolls this back with it). Back to an
  -- expense it is CASUAL_EXPENSE; the 0106 / 0111 wrappers then set PENDING / WITH_INVOICE if due.
  UPDATE wa.draft SET type = CASE WHEN v_vat THEN 'VAT_ONLY_DOCUMENT' ELSE 'CASUAL_EXPENSE' END
   WHERE id = p_draft_id AND state IN ('DRAFT', 'FAILED') AND type IN ('CASUAL_EXPENSE', 'CASUAL_WITH_INVOICE', 'PENDING_EXPENSE', 'VAT_ONLY_DOCUMENT')
     AND (type = 'VAT_ONLY_DOCUMENT') <> v_vat;
  r := wa.correct_0149(p_inbound_id, p_draft_id, p_expected_version, p_payload);
  IF v_vat AND coalesce((r ->> 'ok')::boolean, false) THEN r := r || jsonb_build_object('type', 'VAT_ONLY_DOCUMENT'); END IF;
  RETURN r;
END $$;

-- ── 4. context: the suppliers the bot can recognise by CUIT ─────────────────
ALTER FUNCTION public.wa_context(BIGINT) SET SCHEMA wa;
ALTER FUNCTION wa.wa_context(BIGINT) RENAME TO context_0149;
REVOKE ALL ON FUNCTION wa.context_0149(BIGINT) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.wa_context(p_inbound_id BIGINT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r JSONB; v_sup JSONB; v_after JSONB;
BEGIN
  PERFORM wa.gate();
  r := wa.context_0149(p_inbound_id);
  IF NOT coalesce((r ->> 'ok')::boolean, false) OR jsonb_typeof(r -> 'catalog') IS DISTINCT FROM 'object' THEN RETURN r; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'nombre', s.nombre, 'cuit', client_cuit(s.fiscal_id)) ORDER BY s.nombre), '[]'::jsonb)
    INTO v_sup FROM suppliers s WHERE s.activo AND client_cuit(s.fiscal_id) IS NOT NULL;
  -- the same sender, the same acceptance rule as 0134's history; only what came after this message, within 10 minutes of it
  SELECT coalesce(jsonb_agg(jsonb_build_object('at', a.received_at, 'kind', a.kind, 'text', left(a.text_body, 1000), 'action', a.used_action) ORDER BY a.id), '[]'::jsonb)
    INTO v_after
    FROM (SELECT i.* FROM wa.inbound_message m JOIN wa.inbound_message i
            ON i.sender_perfil_id = m.sender_perfil_id AND i.outcome = 'ACCEPTED' AND i.id > m.id AND i.received_at <= m.received_at + interval '10 minutes'
           WHERE m.id = p_inbound_id
           ORDER BY i.id LIMIT 4) a;
  RETURN jsonb_set(r, '{catalog,suppliers}', v_sup) || jsonb_build_object('after', v_after);
END $$;

-- ── privileges: API entry points DEFINER, owner postgres, EXECUTE authenticated only; internals closed ──
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.wa_correct(bigint,uuid,integer,jsonb)', 'public.wa_context(bigint)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOR f IN SELECT unnest(ARRAY['wa.validate_payload(text,jsonb)', 'wa.validate_payload_0149(text,jsonb)', 'wa.dispatch(wa.draft,text)',
                               'wa.dispatch_0111(wa.draft,text)', 'wa.correct_0149(bigint,uuid,integer,jsonb)', 'wa.context_0149(bigint)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $p$;
