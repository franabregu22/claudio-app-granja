-- ============================================================================
-- TARGET V1 — 0160 CLASIFICACIÓN EN CAJAS, MAPLES Y UNIDADES                                (owner decisions 2026-12-15)
--
--   «Que se pueda sumar la cantidad de clasificados por caja, maple y unidad: hoy clasifiqué de N1 2 cajas (360), 1 maple (30) y
--   3 unidades = 393. Para los XL es lo mismo pero en maples de 20 unidades y cajas de 120.» Descarte (huevos rotos completamente)
--   and Sucios (huevos que no se pueden limpiar) have no weight grade and are counted in units.
--   1. A line's unit may be CAJA: classification_line.entered_unit becomes TEXT checked to UNIDAD | MAPLE | CAJA (the 0063 enum
--      classification_entry_unit is dropped; the values stay as they were). ADR-012 stays: the BACKEND converts to eggs. classification_unit_eggs(grade, unit) is the
--      one conversion: UNIDAD = 1; MAPLE = 20 for XL, 30 for every other grade (0063, unchanged); CAJA = 6 maples (120 XL, 180 other).
--   2. A session may carry the same grade once per unit (2 CAJA + 1 MAPLE + 3 UNIDAD of N1): the line key becomes
--      (classification, grade, unit). Each line keeps its typed quantity and unit and the canonical egg count; report_classification_day
--      already sums the eggs by grade (unchanged).
--   3. register_classification / rectify_classification (0063 bodies): accept CAJA, convert through classification_unit_eggs, and
--      reject the same grade twice in the SAME unit (DUPLICATE_GRADE_IN_SESSION).
--   4. classification_unit_factor (new view): per grade, the eggs of a maple and of a box and whether it is a weight grade (Descarte,
--      Sucios and Rotos are not), so the screen shows the running total from reference data, never from its own constants.
--   Nothing is rewritten: the existing lines keep their unit (UNIDAD / MAPLE) and count.
-- ============================================================================

-- ── 0. the unit: UNIDAD | MAPLE | CAJA ───────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE classification_line DROP CONSTRAINT chk_classification_line_unidad;
ALTER TABLE classification_line ALTER COLUMN entered_unit TYPE TEXT USING entered_unit::TEXT;
ALTER TABLE classification_line
  ADD CONSTRAINT chk_classification_line_unit   CHECK (entered_unit IN ('UNIDAD', 'MAPLE', 'CAJA')),
  ADD CONSTRAINT chk_classification_line_unidad CHECK (entered_unit <> 'UNIDAD' OR quantity = entered_quantity);
DROP TYPE classification_entry_unit;

-- ── 1. the one conversion (ADR-012 / D-CLS-1; [0160] CAJA = 6 maples) ───────────────────────────────────────────────────────
CREATE FUNCTION classification_unit_eggs(p_grade_name TEXT, p_unit TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_unit
           WHEN 'UNIDAD' THEN 1
           WHEN 'MAPLE'  THEN CASE WHEN p_grade_name = 'XL' THEN 20 ELSE 30 END
           WHEN 'CAJA'   THEN 6 * CASE WHEN p_grade_name = 'XL' THEN 20 ELSE 30 END
         END
$$;
ALTER  FUNCTION classification_unit_eggs(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL     ON FUNCTION classification_unit_eggs(TEXT, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION classification_unit_eggs(TEXT, TEXT) TO authenticated;

-- ── 2. one line per grade and unit ──────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE classification_line DROP CONSTRAINT classification_line_classification_id_classification_grade__key;
ALTER TABLE classification_line
  ADD CONSTRAINT classification_line_classification_grade_unit_key UNIQUE (classification_id, classification_grade_id, entered_unit);

-- ── 3a. RPC 25 register_classification (0063 body; [0160] CAJA, one line per grade and unit) ─────────────────────────────────
CREATE OR REPLACE FUNCTION register_classification(
  p_idempotency_key     UUID,
  p_classification_date DATE,
  p_lines               JSONB,
  p_location            VARCHAR DEFAULT NULL,
  p_reason              TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid               UUID := auth.uid();
  v_role              TEXT;
  v_line              JSONB;
  v_qty               BIGINT;
  v_unit              TEXT;
  v_grade             UUID;
  v_grade_name        TEXT;
  v_canonical         BIGINT;
  v_seen              TEXT[] := '{}';
  v_rows              JSONB := '[]'::JSONB;
  v_classification_id UUID;
  v_line_count        INTEGER := 0;
  v_total             BIGINT := 0;
BEGIN
  v_role := current_app_role();                    -- raises if the user is unknown or inactive
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'EMPTY_LINE_SET';
  END IF;

  IF EXISTS (SELECT 1 FROM classification WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'DUPLICATE_CLASSIFICATION';
  END IF;

  PERFORM assert_period_open(p_classification_date);

  -- validate and convert the complete line set before any write
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_qty   := (v_line->>'quantity')::BIGINT;
    v_unit  := COALESCE(v_line->>'unit', 'UNIDAD');
    v_grade := (v_line->>'classification_grade_id')::UUID;
    IF v_qty IS NULL OR v_qty < 0 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
    IF v_unit NOT IN ('UNIDAD', 'MAPLE', 'CAJA') THEN
      RAISE EXCEPTION 'INVALID_UNIT: %', v_unit;
    END IF;
    SELECT nombre INTO v_grade_name FROM classification_grade WHERE id = v_grade AND activo = true;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GRADE_NOT_FOUND: %', v_grade;
    END IF;
    IF (v_grade::TEXT || '|' || v_unit) = ANY (v_seen) THEN
      RAISE EXCEPTION 'DUPLICATE_GRADE_IN_SESSION: grade % appears more than once in %', v_grade, v_unit;
    END IF;
    v_seen := v_seen || (v_grade::TEXT || '|' || v_unit);
    v_canonical := v_qty * classification_unit_eggs(v_grade_name, v_unit);
    IF v_canonical > 2147483647 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
    v_rows := v_rows || jsonb_build_object('grade', v_grade, 'entered_quantity', v_qty, 'entered_unit', v_unit, 'quantity', v_canonical);
  END LOOP;

  BEGIN
    INSERT INTO classification (idempotency_key, classification_date, location, created_by)
    VALUES (p_idempotency_key, p_classification_date, p_location, v_uid)
    RETURNING id INTO v_classification_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'DUPLICATE_CLASSIFICATION';
  END;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_rows) LOOP
    INSERT INTO classification_line (classification_id, classification_grade_id, quantity, entered_quantity, entered_unit)
    VALUES (v_classification_id, (v_line->>'grade')::UUID, (v_line->>'quantity')::INTEGER,
            (v_line->>'entered_quantity')::INTEGER, v_line->>'entered_unit');
    v_line_count := v_line_count + 1;
    v_total := v_total + (v_line->>'quantity')::BIGINT;
  END LOOP;

  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('classification', v_classification_id::TEXT, 'CREATE',
          jsonb_build_object('classification_date', p_classification_date,
                             'line_count', jsonb_array_length(p_lines),
                             'total_quantity', v_total),
          p_reason, v_uid);

  RETURN jsonb_build_object('classification_id', v_classification_id, 'line_count', v_line_count,
                            'total_quantity', v_total);
END;
$$;

-- ── 3b. RPC 47 rectify_classification (0063 body; [0160] CAJA, one line per grade and unit) ──────────────────────────────────
CREATE OR REPLACE FUNCTION rectify_classification(
  p_idempotency_key   UUID,
  p_classification_id UUID,
  p_lines             JSONB,
  p_reason            TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid        UUID := auth.uid();
  v_role       TEXT;
  v_old        classification;
  v_line       JSONB;
  v_qty        BIGINT;
  v_unit       TEXT;
  v_grade      UUID;
  v_grade_name TEXT;
  v_canonical  BIGINT;
  v_seen       TEXT[] := '{}';
  v_rows       JSONB := '[]'::JSONB;
  v_new_id     UUID;
  v_old_total  BIGINT;
  v_total      BIGINT := 0;
BEGIN
  v_role := current_app_role();                    -- raises if the user is unknown or inactive
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'EMPTY_LINE_SET';
  END IF;
  IF EXISTS (SELECT 1 FROM classification WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'DUPLICATE_CLASSIFICATION';
  END IF;

  SELECT * INTO v_old FROM classification WHERE id = p_classification_id FOR UPDATE;
  IF NOT FOUND OR (v_role <> 'ADMIN' AND v_old.created_by IS DISTINCT FROM v_uid) THEN
    RAISE EXCEPTION 'CLASSIFICATION_NOT_FOUND';
  END IF;
  IF NOT v_old.is_current THEN
    RAISE EXCEPTION 'CLASSIFICATION_SUPERSEDED';
  END IF;

  PERFORM assert_period_open(v_old.classification_date);

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_qty   := (v_line->>'quantity')::BIGINT;
    v_unit  := COALESCE(v_line->>'unit', 'UNIDAD');
    v_grade := (v_line->>'classification_grade_id')::UUID;
    IF v_qty IS NULL OR v_qty < 0 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
    IF v_unit NOT IN ('UNIDAD', 'MAPLE', 'CAJA') THEN
      RAISE EXCEPTION 'INVALID_UNIT: %', v_unit;
    END IF;
    SELECT nombre INTO v_grade_name FROM classification_grade WHERE id = v_grade AND activo = true;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'GRADE_NOT_FOUND: %', v_grade;
    END IF;
    IF (v_grade::TEXT || '|' || v_unit) = ANY (v_seen) THEN
      RAISE EXCEPTION 'DUPLICATE_GRADE_IN_SESSION: grade % appears more than once in %', v_grade, v_unit;
    END IF;
    v_seen := v_seen || (v_grade::TEXT || '|' || v_unit);
    v_canonical := v_qty * classification_unit_eggs(v_grade_name, v_unit);
    IF v_canonical > 2147483647 THEN
      RAISE EXCEPTION 'INVALID_QUANTITY';
    END IF;
    v_rows := v_rows || jsonb_build_object('grade', v_grade, 'entered_quantity', v_qty, 'entered_unit', v_unit, 'quantity', v_canonical);
  END LOOP;

  SELECT COALESCE(SUM(quantity), 0) INTO v_old_total FROM classification_line WHERE classification_id = v_old.id;

  -- (a) the prior version stops being current, (b) the new version is inserted
  UPDATE classification SET is_current = false WHERE id = v_old.id;
  BEGIN
    INSERT INTO classification (idempotency_key, classification_date, location, created_by,
                                version_seq, is_current, supersedes_id, rectification_reason)
    VALUES (p_idempotency_key, v_old.classification_date, v_old.location, v_uid,
            v_old.version_seq + 1, true, v_old.id, btrim(p_reason))
    RETURNING id INTO v_new_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'DUPLICATE_CLASSIFICATION';
  END;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_rows) LOOP
    INSERT INTO classification_line (classification_id, classification_grade_id, quantity, entered_quantity, entered_unit)
    VALUES (v_new_id, (v_line->>'grade')::UUID, (v_line->>'quantity')::INTEGER,
            (v_line->>'entered_quantity')::INTEGER, v_line->>'entered_unit');
    v_total := v_total + (v_line->>'quantity')::BIGINT;
  END LOOP;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('classification', v_new_id::TEXT, 'RECTIFY',
          jsonb_build_object('classification_id', v_old.id, 'version_seq', v_old.version_seq, 'total_quantity', v_old_total),
          jsonb_build_object('classification_id', v_new_id, 'version_seq', v_old.version_seq + 1, 'total_quantity', v_total),
          btrim(p_reason), v_uid);

  RETURN jsonb_build_object('classification_id', v_new_id, 'superseded_id', v_old.id,
                            'version_seq', v_old.version_seq + 1, 'total_quantity', v_total);
END;
$$;

-- ── 4. what a maple and a box hold, per grade (reference data for the screen) ─────────────────────────────────────────────
CREATE VIEW classification_unit_factor
WITH (security_invoker = true)
AS
SELECT g.id                                           AS classification_grade_id,
       g.nombre,
       g.activo,
       g.nombre NOT IN ('Descarte', 'Sucios', 'Rotos') AS con_peso,
       classification_unit_eggs(g.nombre, 'MAPLE')    AS huevos_por_maple,
       classification_unit_eggs(g.nombre, 'CAJA')     AS huevos_por_caja
  FROM classification_grade g;

ALTER VIEW classification_unit_factor OWNER TO postgres;
REVOKE ALL ON classification_unit_factor FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON classification_unit_factor TO authenticated;
