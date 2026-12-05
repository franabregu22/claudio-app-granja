-- ============================================================================
-- TARGET V1 — 0150 FLUJO DE CAJA: LOS MOVIMIENTOS DE CADA CELDA + NOMBRES EN EL RETIRO POR WHATSAPP (owner 2026-12-05)
--
--   1. fin_cash_flow_detail(from, to, tipo, grupo, sub): the operations that add up to one cell of Caja → Flujo de caja (owner chose
--      «B»: the exact movements, not the operations list with filters — that one filters by expense date, the flow by payment date).
--      The classification is fin_cash_flow's (0130) copied verbatim: same operations, same tipo, same group / subcategory, same
--      amount; AJUSTE «Transferencias con diferencia» = the transfers whose sides do not net to zero (fin_cash_flow's gap). p_tipo:
--      INGRESO | EGRESO | OTROS (OTRO + AJUSTE, the «Otros movimientos» row); p_grupo / p_sub narrow it (NULL = all). ADMIN only.
--      Each row: operation id, date, tipo, group, subcategory, amount (signed as stored), a short concept and the accounts it moved.
--   2. wa.confirm_withdrawal (0149) re-created: its result also carries socio_name and account_name, so the bot's «✅ Registré el
--      retiro…» names them (a button press has no catalog). Nothing else changes.
--   No data is written; fin_cash_flow is not touched.
-- ============================================================================

-- ── 1. the movements of one cell ────────────────────────────────────────────
CREATE FUNCTION fin_cash_flow_detail(p_from DATE, p_to DATE, p_tipo TEXT, p_grupo TEXT DEFAULT NULL, p_sub TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_unit TEXT := 'day';   -- the cell is its own range: no period grouping
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;
  IF p_to - p_from > 800 THEN RAISE EXCEPTION 'INVALID_RANGE: at most 800 days'; END IF;
  IF p_tipo IS NULL OR p_tipo NOT IN ('INGRESO', 'EGRESO', 'OTROS') THEN RAISE EXCEPTION 'INVALID_TIPO: INGRESO, EGRESO or OTROS'; END IF;

  RETURN (
  WITH o AS MATERIALIZED (
    SELECT op.id, date_trunc(v_unit, op.effective_date)::date AS period, c.kind, c.label, pa.total,
           CASE WHEN op.operation_type::TEXT = 'TRANSFER' OR (pa.has_in AND pa.has_out AND pa.total = 0) THEN 'TRANSFERENCIA'
                WHEN c.kind = 'OTRO' THEN 'OTRO'
                WHEN c.kind = 'COBRO' THEN 'INGRESO'                               -- a collection correction subtracts from income
                WHEN c.label = 'Clasificación de salida' THEN 'EGRESO'             -- reverses a provisional Mercado Pago outflow
                WHEN c.label = 'Reversión de pago' THEN 'EGRESO'                   -- 0130: gives back an expense payment (nets in its category)
                WHEN pa.total > 0 THEN 'INGRESO' ELSE 'EGRESO' END AS tipo
      FROM financial_operation op
     CROSS JOIN LATERAL fin_movement_class(op.operation_type::TEXT, op.external_ref) c
     CROSS JOIN LATERAL (SELECT sum(p.signed_amount) AS total, bool_or(p.signed_amount > 0) AS has_in, bool_or(p.signed_amount < 0) AS has_out
                           FROM financial_posting p WHERE p.financial_operation_id = op.id) pa
     WHERE op.effective_date BETWEEN p_from AND p_to AND pa.total IS NOT NULL
  ), lk AS MATERIALIZED (   -- the expense an EGRESO belongs to (the 0120 link priority), only for the operations of the range
    SELECT DISTINCT ON (x.op) x.op, x.root FROM (
      SELECT r.reversal_operation_id AS op, r.purchase_root_id AS root, 0 AS prio FROM expense_payment_reversal r   -- 0130
       WHERE r.reversal_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
      UNION ALL
      SELECT p.paid_operation_id AS op, purchase_chain_root(p.id) AS root, 1 AS prio FROM purchases p
       WHERE p.paid_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
      UNION ALL SELECT ep.financial_operation_id, e.purchase_root_id, 2 FROM expense_payable_payment ep JOIN expense_payable e ON e.id = ep.payable_id
       WHERE ep.financial_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
      UNION ALL SELECT a.financial_operation_id, a.purchase_root_id, 3 FROM purchase_payment_allocation a
       WHERE a.financial_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
      UNION ALL SELECT ev.financial_operation_id, a.purchase_root_id, 4 FROM financial_instrument_event ev
        JOIN purchase_payment_allocation a ON a.financial_instrument_id = ev.financial_instrument_id
       WHERE ev.financial_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
      UNION ALL SELECT s.financial_operation_id, s.purchase_root_id, 5 FROM purchase_mp_settlement s
       WHERE s.financial_operation_id IN (SELECT id FROM o WHERE tipo = 'EGRESO')
    ) x ORDER BY x.op, x.prio, x.root
  ), cat AS (   -- the current version of that expense → its subcategory (expense category) and group
    SELECT lk.op, g.nombre AS grupo, ec.nombre AS sub
      FROM lk JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = lk.root
      LEFT JOIN expense_category ec ON ec.id = pu.expense_category_id
      LEFT JOIN expense_category_group g ON g.id = ec.group_id
  ), filas AS (
    SELECT o.id, o.period, o.tipo,
           CASE o.tipo WHEN 'EGRESO' THEN coalesce(cat.grupo, 'Sin categoría') ELSE o.label END AS grupo,
           CASE o.tipo WHEN 'EGRESO' THEN coalesce(cat.sub, o.label) ELSE NULL END AS sub,
           o.total AS amount
      FROM o LEFT JOIN cat ON cat.op = o.id
     WHERE o.tipo <> 'TRANSFERENCIA'
    UNION ALL   -- AJUSTE «Transferencias con diferencia»: a transfer whose sides do not net to zero
    SELECT o.id, o.period, 'AJUSTE', 'Transferencias con diferencia', NULL, o.total FROM o WHERE o.tipo = 'TRANSFERENCIA' AND o.total <> 0
  ), sel AS (
    SELECT f.* FROM filas f
     WHERE (CASE p_tipo WHEN 'OTROS' THEN f.tipo IN ('OTRO', 'AJUSTE') ELSE f.tipo = p_tipo END)
       AND (p_grupo IS NULL OR f.grupo = p_grupo)
       AND (p_sub IS NULL OR coalesce(f.sub, f.grupo) = p_sub) AND f.amount <> 0
  )
  SELECT jsonb_build_object(
    'total', (SELECT coalesce(sum(amount), 0) FROM sel), 'count', (SELECT count(*) FROM sel),
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'operation_id', s.id, 'date', op.effective_date, 'tipo', s.tipo, 'grupo', s.grupo, 'sub', s.sub, 'amount', s.amount,
        'concepto', coalesce(
            (SELECT coalesce(pu.subcategory, pu.counterparty_name, sp.nombre) FROM lk JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = lk.root
               LEFT JOIN suppliers sp ON sp.id = pu.supplier_id WHERE lk.op = s.id LIMIT 1),
            (SELECT 'Cobro · ' || cl.nombre FROM collections co JOIN clients cl ON cl.id = co.cliente_id
              WHERE op.source_entity_type = 'collections' AND co.id::TEXT = op.source_entity_id),
            (SELECT 'Pago a ' || sp.nombre FROM suppliers sp WHERE op.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND sp.id::TEXT = op.source_entity_id),
            nullif(op.reason, ''),
            (SELECT c.label FROM fin_movement_class(op.operation_type::TEXT, op.external_ref) c)),
        'cuentas', (SELECT string_agg(a.nombre, ' → ' ORDER BY p.signed_amount, a.nombre) FROM financial_posting p
                      JOIN financial_account a ON a.id = p.financial_account_id WHERE p.financial_operation_id = s.id))
        ORDER BY op.effective_date, s.id) FROM sel s JOIN financial_operation op ON op.id = s.id), '[]'::jsonb)
  ));
END $$;
ALTER FUNCTION fin_cash_flow_detail(DATE, DATE, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION fin_cash_flow_detail(DATE, DATE, TEXT, TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION fin_cash_flow_detail(DATE, DATE, TEXT, TEXT, TEXT) TO authenticated;

-- ── 2. the withdrawal confirmation names the socio and the account ─────────
CREATE OR REPLACE FUNCTION wa.confirm_withdrawal(p_inbound_id BIGINT, p_draft_id UUID, p_expected_version INTEGER) RETURNS JSONB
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
                            'account_id', d.payload ->> 'account_id', 'financial_effect', 'PAYMENT_POSTED',   -- [0150] the names, for the reply
                            'socio_name', (SELECT c.nombre FROM expense_category c WHERE c.id = (d.payload ->> 'category_id')::uuid),
                            'account_name', (SELECT a.nombre FROM financial_account a WHERE a.id = (d.payload ->> 'account_id')::uuid));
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
