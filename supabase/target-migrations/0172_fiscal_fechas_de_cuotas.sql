-- ============================================================================
-- TARGET V1 — 0172 FISCAL: CORREGIR LAS FECHAS DE LAS CUOTAS DE UN IMPUESTO (owner 2026-12-21)
--
--   · The cuotas of a tax obligation (fiscal_obligation_installment) had no way to be corrected once loaded. fiscal_set_installment_dates
--     (ADMIN, audited, with a reason) changes the due date of cuotas WITHOUT payments; amounts, payments and the obligation stay as they
--     are. A cuota with a payment registered for it keeps its date; an obligation with a payment not tied to a cuota (it covers the oldest
--     ones) is refused as a whole. Nothing else is written.
-- ============================================================================

CREATE FUNCTION fiscal_set_installment_dates(p_obligation UUID, p_dates JSONB, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ob  fiscal_obligation;
  v_x   JSONB;
  v_n   INT;
  v_d   DATE;
  v_bef JSONB;
  v_aft JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_ob FROM fiscal_obligation WHERE id = p_obligation FOR UPDATE;
  IF NOT FOUND OR v_ob.status::TEXT = 'CANCELLED' THEN
    RAISE EXCEPTION 'OBLIGATION_NOT_FOUND';
  END IF;
  IF p_dates IS NULL OR jsonb_typeof(p_dates) <> 'array' OR jsonb_array_length(p_dates) = 0 THEN
    RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES';
  END IF;
  IF EXISTS (SELECT 1 FROM fiscal_payment WHERE fiscal_obligation_id = p_obligation AND installment_id IS NULL) THEN
    RAISE EXCEPTION 'INSTALLMENT_DATES_LOCKED: the obligation has a payment not tied to a cuota';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('n', installment_number, 'due_date', due_date) ORDER BY installment_number) INTO v_bef
    FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation;
  FOR v_x IN SELECT * FROM jsonb_array_elements(p_dates) LOOP
    IF jsonb_typeof(v_x) <> 'object' OR jsonb_typeof(v_x -> 'installment_number') <> 'number' OR jsonb_typeof(v_x -> 'due_date') <> 'string'
       OR (v_x ->> 'due_date') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES';
    END IF;
    v_n := (v_x ->> 'installment_number')::INT;
    v_d := (v_x ->> 'due_date')::DATE;
    IF NOT EXISTS (SELECT 1 FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation AND installment_number = v_n) THEN
      RAISE EXCEPTION 'INSTALLMENT_NOT_FOUND: %', v_n;
    END IF;
    IF EXISTS (SELECT 1 FROM fiscal_payment fp JOIN fiscal_obligation_installment i ON i.id = fp.installment_id
                WHERE i.fiscal_obligation_id = p_obligation AND i.installment_number = v_n) THEN
      RAISE EXCEPTION 'INSTALLMENT_PAID: %', v_n;
    END IF;
    UPDATE fiscal_obligation_installment SET due_date = v_d WHERE fiscal_obligation_id = p_obligation AND installment_number = v_n;
  END LOOP;
  IF (SELECT count(DISTINCT (e ->> 'installment_number')) FROM jsonb_array_elements(p_dates) e) <> jsonb_array_length(p_dates) THEN
    RAISE EXCEPTION 'INVALID_INSTALLMENT_DATES: a cuota appears twice';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('n', installment_number, 'due_date', due_date) ORDER BY installment_number) INTO v_aft
    FROM fiscal_obligation_installment WHERE fiscal_obligation_id = p_obligation;
  IF v_aft = v_bef THEN
    RETURN jsonb_build_object('changed', false);
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('fiscal_obligation', p_obligation::TEXT, 'INSTALLMENT_DATES', jsonb_build_object('cuotas', v_bef), jsonb_build_object('cuotas', v_aft),
          btrim(p_reason), auth.uid());
  RETURN jsonb_build_object('changed', true);
END $$;
ALTER FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION fiscal_set_installment_dates(uuid, jsonb, text) TO authenticated;
