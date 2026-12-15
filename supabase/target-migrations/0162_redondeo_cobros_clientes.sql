-- 0162 — Redondeo de la cuenta corriente de un cliente (owner 2026-12-15)
--
-- Owner: «podriamos agregar redondeo o bonificacion a favor tanto de el o mio … del kerosenero cobre 261.500. en realidad tenia
-- que cobrar 261.360. me quedaron a favor 140». Decisiones: desde «Registrar cobro» (casilla) y desde el cliente (botón
-- «Redondear saldo»); tope $5.000 en cualquiera de los dos sentidos; NO toca el estado de resultados ni ninguna cuenta de dinero.
--
-- Un redondeo deja el saldo del cliente en cero con un movimiento ADJUSTMENT de client_ledger (signed_amount = −saldo):
--   · saldo a favor del cliente (−140)  → +140, «a favor tuyo» (el cliente pagó de más y no se le dio vuelto);
--   · deuda chica del cliente (+350)     → −350, «a favor del cliente» (se le perdona la diferencia).
-- No hay financial_operation ni posting: el dinero cobrado ya está registrado tal cual (el estado de resultados cuenta lo cobrado).
-- Se puede anular con motivo (REVERSAL del mismo importe, misma fecha). ADMIN solamente; idempotente por clave.

CREATE TABLE client_rounding (
  id                  UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key     VARCHAR(120)  NOT NULL UNIQUE,
  cliente_id          UUID          NOT NULL REFERENCES clients(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  amount              NUMERIC(15,2) NOT NULL CHECK (amount <> 0 AND abs(amount) <= 5000),
  effective_date      DATE          NOT NULL,
  client_ledger_id    BIGINT        NOT NULL UNIQUE REFERENCES client_ledger(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  note                TEXT,
  created_by          UUID          REFERENCES perfiles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  reversed_at         TIMESTAMPTZ,
  reversed_by         UUID          REFERENCES perfiles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  reversal_reason     TEXT,
  reversal_ledger_id  BIGINT        UNIQUE REFERENCES client_ledger(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT client_rounding_reversal_complete CHECK (
    (reversed_at IS NULL AND reversed_by IS NULL AND reversal_reason IS NULL AND reversal_ledger_id IS NULL)
    OR (reversed_at IS NOT NULL AND reversal_reason IS NOT NULL AND reversal_ledger_id IS NOT NULL))
);
CREATE INDEX idx_client_rounding_cliente ON client_rounding (cliente_id, effective_date);

ALTER TABLE client_rounding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE client_rounding FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE client_rounding TO authenticated;
CREATE POLICY client_rounding_admin_select ON client_rounding FOR SELECT USING (current_app_role() = 'ADMIN');

-- p_expected_amount: the adjustment the screen showed (−saldo); NULL = whatever the balance is now. A different balance
-- (someone registered something meanwhile) is refused, so the user never rounds an amount they did not see.
CREATE FUNCTION register_client_rounding(
  p_idempotency_key  VARCHAR,
  p_cliente_id       UUID,
  p_effective_date   DATE,
  p_expected_amount  NUMERIC DEFAULT NULL,
  p_note             TEXT DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_row     client_rounding%ROWTYPE;
  v_name    TEXT;
  v_balance NUMERIC(15,2);
  v_amount  NUMERIC(15,2);
  v_ledger  BIGINT;
  v_note    TEXT := NULLIF(btrim(p_note), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY';
  END IF;
  SELECT * INTO v_row FROM client_rounding WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_row.cliente_id <> p_cliente_id THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    RETURN jsonb_build_object('replayed', true, 'rounding_id', v_row.id, 'amount', v_row.amount, 'client_ledger_id', v_row.client_ledger_id);
  END IF;
  IF p_effective_date IS NULL THEN RAISE EXCEPTION 'DATE_REQUIRED'; END IF;

  -- one rounding at a time per client: the balance read below cannot change under us
  SELECT nombre INTO v_name FROM clients WHERE id = p_cliente_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLIENT_NOT_FOUND_OR_INACTIVE'; END IF;
  PERFORM assert_period_open(p_effective_date);

  SELECT COALESCE(sum(signed_amount), 0) INTO v_balance FROM client_ledger WHERE cliente_id = p_cliente_id;
  IF v_balance = 0 THEN RAISE EXCEPTION 'NOTHING_TO_ROUND'; END IF;
  v_amount := -v_balance;
  IF p_expected_amount IS NOT NULL AND round(p_expected_amount, 2) <> v_amount THEN
    RAISE EXCEPTION 'ROUNDING_BALANCE_CHANGED: the adjustment would be %, not %', v_amount, p_expected_amount;
  END IF;
  IF abs(v_amount) > 5000 THEN RAISE EXCEPTION 'ROUNDING_TOO_LARGE: %', v_amount; END IF;

  INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name,
                             source_entity_type, source_entity_id, reason, created_by)
  VALUES (p_cliente_id, 'ADJUSTMENT', v_amount, p_effective_date, v_name,
          'client_rounding', p_idempotency_key, COALESCE(v_note, 'Redondeo'), v_uid)
  RETURNING id INTO v_ledger;
  INSERT INTO client_rounding (idempotency_key, cliente_id, amount, effective_date, client_ledger_id, note, created_by)
  VALUES (p_idempotency_key, p_cliente_id, v_amount, p_effective_date, v_ledger, v_note, v_uid)
  RETURNING * INTO v_row;
  UPDATE client_ledger SET source_entity_id = v_row.id::TEXT WHERE id = v_ledger;

  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('client_rounding', v_row.id::TEXT, 'CREATE',
          jsonb_build_object('cliente_id', p_cliente_id, 'amount', v_amount, 'effective_date', p_effective_date), v_note, v_uid);

  RETURN jsonb_build_object('replayed', false, 'rounding_id', v_row.id, 'amount', v_amount, 'client_ledger_id', v_ledger);
END;
$$;

CREATE FUNCTION reverse_client_rounding(p_rounding_id UUID, p_reason TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_row    client_rounding%ROWTYPE;
  v_name   TEXT;
  v_ledger BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_row FROM client_rounding WHERE id = p_rounding_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ROUNDING_NOT_FOUND'; END IF;
  IF v_row.reversed_at IS NOT NULL THEN RAISE EXCEPTION 'ROUNDING_ALREADY_REVERSED'; END IF;
  PERFORM assert_period_open(v_row.effective_date);
  SELECT nombre INTO v_name FROM clients WHERE id = v_row.cliente_id;

  INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date, ledger_client_name,
                             source_entity_type, source_entity_id, reversal_of_id, reason, created_by)
  VALUES (v_row.cliente_id, 'REVERSAL', -v_row.amount, v_row.effective_date, v_name,
          'client_rounding', v_row.id::TEXT, v_row.client_ledger_id, btrim(p_reason), v_uid)
  RETURNING id INTO v_ledger;
  UPDATE client_rounding SET reversed_at = now(), reversed_by = v_uid, reversal_reason = btrim(p_reason), reversal_ledger_id = v_ledger
   WHERE id = v_row.id;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, reason, performed_by)
  VALUES ('client_rounding', v_row.id::TEXT, 'REVERSE',
          jsonb_build_object('cliente_id', v_row.cliente_id, 'amount', v_row.amount, 'effective_date', v_row.effective_date), btrim(p_reason), v_uid);

  RETURN jsonb_build_object('rounding_id', v_row.id, 'reversal_ledger_id', v_ledger);
END;
$$;

REVOKE ALL     ON FUNCTION register_client_rounding(VARCHAR, UUID, DATE, NUMERIC, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION register_client_rounding(VARCHAR, UUID, DATE, NUMERIC, TEXT) TO authenticated;
REVOKE ALL     ON FUNCTION reverse_client_rounding(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION reverse_client_rounding(UUID, TEXT) TO authenticated;
