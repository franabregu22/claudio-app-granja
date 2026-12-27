-- ============================================================================
-- TARGET V1 — 0176 SUELDOS DEL PERSONAL (owner 2026-12-27)
--
--   Owner 2026-12-27: «si le pago un bono, no tengo categoria… no tengo un lugar en donde tenga registrado los sueldos de cada uno…
--   no tengo una categoria para feriados… si les adelanto plata y se las descuento por ejemplo en enero, no tengo forma de
--   contabilizar eso… si les doy huevos, no puedo descontarselo». Decisions: eggs «precio que pongo cada vez, como venta»; an advance
--   is an expense «en el mes del sueldo»; the payment «lo que sea más fácil» → «Pagar sueldo» in Sueldos.
--   · employee (one per «Sueldo <nombre>» subcategory of «Mano de obra»: weekly / monthly) + employee_salary (the agreed salary and
--     the date it applies from: a history). employee_save(category, frequency, salary, from) (DEFINER, ADMIN), audited.
--   · employee_debt: what an employee owes — ADELANTO (money left a cash / bank account: an ADJUSTMENT EMPLOYEE-ADVANCE:<id>, never
--     an expense nor the P&L) or HUEVOS (maples × the price set each time: a SALE in the P&L, VENTAS_NETAS, group «Huevos al
--     personal»; no money moves). employee_advance_register / employee_eggs_register / employee_debt_annul (DEFINER, ADMIN): an
--     annulled advance is reversed (EMPLOYEE-ADVANCE-ANNUL:<id>); an annulled debt and its reversal are not rows of Todas las
--     operaciones; a debt discounted in a payroll in force is not annulled (annul the payroll first).
--   · employee_payroll (+ _line: Sueldo / Horas extra / Feriado / Bono / Aguinaldo; + _discount: what is discounted from each debt,
--     partial allowed). employee_payroll_pay (DEFINER, ADMIN): ONE expense of the gross in the employee's subcategory on the payment
--     date (register_casual_purchase, paid from the account) and, when something is discounted, ONE ADJUSTMENT on the same account and
--     date for the discount (EMPLOYEE-PAYROLL-DISCOUNT:<id>): only the net leaves the account. With a discount only from a cash
--     account (a bank statement shows the net alone). employee_payroll_annul (DEFINER, ADMIN): the discount reversed, the payment
--     reverted and the expense annulled (reverse_expense_payment + annul_expense), the debts open again; while a payroll is in force
--     its payment is not reverted nor its expense annulled elsewhere (guards).
--   · views employee_debt_status / employee_payroll_status (security_invoker, ADMIN); pnl_line_item / pnl_line_detail (0174 bodies,
--     [0176] the eggs), fin_movement_class (0174 body, [0176] labels), fin_operation_list (0175 body, [0176] annulled rows out).
--   SECURITY DEFINER set 248 → 254.
-- ============================================================================

-- ── 1. employees and their agreed salary ────────────────────────────────────────────────────────────────────────────────
CREATE TABLE employee (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_category_id UUID NOT NULL UNIQUE REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  pay_frequency       TEXT NOT NULL CHECK (pay_frequency IN ('SEMANAL', 'MENSUAL')),
  created_by          UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE employee OWNER TO postgres;
ALTER TABLE employee ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employee FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee TO authenticated;
CREATE POLICY employee_admin_select ON employee FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE employee_salary (
  id          BIGSERIAL PRIMARY KEY,
  employee_id UUID NOT NULL REFERENCES employee(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount      NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  valid_from  DATE NOT NULL,
  created_by  UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, valid_from)
);
ALTER TABLE employee_salary OWNER TO postgres;
ALTER TABLE employee_salary ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employee_salary FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_salary TO authenticated;
REVOKE ALL ON SEQUENCE employee_salary_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_salary_admin_select ON employee_salary FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

-- the name of an employee: its subcategory without «Sueldo »
CREATE FUNCTION employee_name(p_employee_id UUID) RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT btrim(regexp_replace(ec.nombre, '^\s*sueldo\s+', '', 'i')) FROM employee e JOIN expense_category ec ON ec.id = e.expense_category_id WHERE e.id = p_employee_id
$$;
ALTER FUNCTION employee_name(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION employee_name(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- employee_save: the employee of a «Sueldo <nombre>» subcategory of «Mano de obra» (created the first time), its frequency and,
-- when given, its agreed salary from a date (the same date again replaces that amount); audited
CREATE FUNCTION employee_save(p_category_id UUID, p_frequency TEXT, p_salary NUMERIC, p_valid_from DATE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_emp employee;
  v_old NUMERIC;
  v_new BOOLEAN := false;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_frequency IS NULL OR p_frequency NOT IN ('SEMANAL', 'MENSUAL') THEN RAISE EXCEPTION 'INVALID_FREQUENCY: SEMANAL or MENSUAL'; END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_category ec JOIN expense_category_group g ON g.id = ec.group_id
                  WHERE ec.id = p_category_id AND ec.activo AND lower(btrim(g.nombre)) = 'mano de obra' AND ec.nombre ~* '^\s*sueldo\s+\S') THEN
    RAISE EXCEPTION 'EMPLOYEE_CATEGORY_INVALID: an active «Sueldo <nombre>» subcategory of «Mano de obra» is required';
  END IF;
  IF p_salary IS NOT NULL AND (p_salary <= 0 OR p_salary <> round(p_salary, 2)) THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF p_salary IS NOT NULL AND p_valid_from IS NULL THEN RAISE EXCEPTION 'SALARY_DATE_REQUIRED: the date the salary applies from'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee:' || p_category_id::TEXT, 0));
  SELECT * INTO v_emp FROM employee WHERE expense_category_id = p_category_id;
  IF NOT FOUND THEN
    INSERT INTO employee (expense_category_id, pay_frequency, created_by) VALUES (p_category_id, p_frequency, v_uid) RETURNING * INTO v_emp;
    v_new := true;
  ELSIF v_emp.pay_frequency <> p_frequency THEN
    UPDATE employee SET pay_frequency = p_frequency, updated_at = now() WHERE id = v_emp.id;
  END IF;
  IF p_salary IS NOT NULL THEN
    SELECT amount INTO v_old FROM employee_salary WHERE employee_id = v_emp.id AND valid_from = p_valid_from;
    IF v_old IS NULL THEN
      INSERT INTO employee_salary (employee_id, amount, valid_from, created_by) VALUES (v_emp.id, p_salary, p_valid_from, v_uid);
    ELSIF v_old <> p_salary THEN
      UPDATE employee_salary SET amount = p_salary, created_by = v_uid, created_at = now() WHERE employee_id = v_emp.id AND valid_from = p_valid_from;
    END IF;
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('employee', v_emp.id::TEXT, 'EMPLOYEE_SAVE',
          CASE WHEN v_new THEN NULL ELSE jsonb_build_object('frequency', v_emp.pay_frequency, 'salary_same_date', v_old) END,
          jsonb_build_object('frequency', p_frequency, 'salary', p_salary, 'valid_from', p_valid_from), 'Sueldos: datos del empleado', v_uid);
  RETURN jsonb_build_object('employee_id', v_emp.id, 'created', v_new);
END $$;

-- ── 2. what an employee owes: an advance (money left) or eggs (a sale) ───────────────────────────────────────────────────
CREATE TABLE employee_debt (
  id                     BIGSERIAL PRIMARY KEY,
  employee_id            UUID NOT NULL REFERENCES employee(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind                   TEXT NOT NULL CHECK (kind IN ('ADELANTO', 'HUEVOS')),
  business_date          DATE NOT NULL,
  amount                 NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  maples                 NUMERIC(10,2) CHECK (maples > 0),
  unit_price             NUMERIC(15,2) CHECK (unit_price > 0),
  description            TEXT CHECK (description IS NULL OR (btrim(description) <> '' AND length(description) <= 200)),
  financial_account_id   UUID REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_operation_id BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key        VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  created_by             UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_employee_debt_kind CHECK (
    (kind = 'ADELANTO' AND financial_operation_id IS NOT NULL AND financial_account_id IS NOT NULL AND maples IS NULL AND unit_price IS NULL)
    OR (kind = 'HUEVOS' AND financial_operation_id IS NULL AND financial_account_id IS NULL AND maples IS NOT NULL AND unit_price IS NOT NULL
        AND amount = round(maples * unit_price, 2)))
);
CREATE INDEX idx_employee_debt_employee ON employee_debt(employee_id);
ALTER TABLE employee_debt OWNER TO postgres;
ALTER TABLE employee_debt ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_debt_immutable BEFORE UPDATE OR DELETE ON employee_debt FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_debt FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_debt TO authenticated;
REVOKE ALL ON SEQUENCE employee_debt_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_debt_admin_select ON employee_debt FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE employee_debt_annulment (
  id                    BIGSERIAL PRIMARY KEY,
  debt_id               BIGINT NOT NULL UNIQUE REFERENCES employee_debt(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_operation_id BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                TEXT NOT NULL CHECK (btrim(reason) <> ''),
  idempotency_key       VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  created_by            UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE employee_debt_annulment OWNER TO postgres;
ALTER TABLE employee_debt_annulment ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_debt_annulment_immutable BEFORE UPDATE OR DELETE ON employee_debt_annulment FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_debt_annulment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_debt_annulment TO authenticated;
REVOKE ALL ON SEQUENCE employee_debt_annulment_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_debt_annulment_admin_select ON employee_debt_annulment FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

-- ── 3. the salary payment ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE employee_payroll (
  id                    BIGSERIAL PRIMARY KEY,
  employee_id           UUID NOT NULL REFERENCES employee(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  period_from           DATE NOT NULL,
  period_to             DATE NOT NULL,
  business_date         DATE NOT NULL,
  gross                 NUMERIC(15,2) NOT NULL CHECK (gross > 0),
  discount_total        NUMERIC(15,2) NOT NULL CHECK (discount_total >= 0),
  financial_account_id  UUID NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  purchase_id           UUID NOT NULL UNIQUE REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  payment_operation_id  BIGINT NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  discount_operation_id BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key       VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  created_by            UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_employee_payroll_period CHECK (period_to >= period_from),
  CONSTRAINT chk_employee_payroll_discount CHECK (discount_total <= gross AND (discount_total > 0) = (discount_operation_id IS NOT NULL))
);
CREATE INDEX idx_employee_payroll_employee ON employee_payroll(employee_id);
ALTER TABLE employee_payroll OWNER TO postgres;
ALTER TABLE employee_payroll ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_payroll_immutable BEFORE UPDATE OR DELETE ON employee_payroll FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_payroll FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_payroll TO authenticated;
REVOKE ALL ON SEQUENCE employee_payroll_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_payroll_admin_select ON employee_payroll FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE employee_payroll_line (
  id         BIGSERIAL PRIMARY KEY,
  payroll_id BIGINT NOT NULL REFERENCES employee_payroll(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  concept    TEXT NOT NULL CHECK (concept IN ('SUELDO', 'HORAS_EXTRA', 'FERIADO', 'BONO', 'AGUINALDO')),
  amount     NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  detail     TEXT CHECK (detail IS NULL OR (btrim(detail) <> '' AND length(detail) <= 100))
);
CREATE INDEX idx_employee_payroll_line_payroll ON employee_payroll_line(payroll_id);
ALTER TABLE employee_payroll_line OWNER TO postgres;
ALTER TABLE employee_payroll_line ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_payroll_line_immutable BEFORE UPDATE OR DELETE ON employee_payroll_line FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_payroll_line FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_payroll_line TO authenticated;
REVOKE ALL ON SEQUENCE employee_payroll_line_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_payroll_line_admin_select ON employee_payroll_line FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE employee_payroll_discount (
  id         BIGSERIAL PRIMARY KEY,
  payroll_id BIGINT NOT NULL REFERENCES employee_payroll(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  debt_id    BIGINT NOT NULL REFERENCES employee_debt(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount     NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  UNIQUE (payroll_id, debt_id)
);
CREATE INDEX idx_employee_payroll_discount_debt ON employee_payroll_discount(debt_id);
ALTER TABLE employee_payroll_discount OWNER TO postgres;
ALTER TABLE employee_payroll_discount ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_payroll_discount_immutable BEFORE UPDATE OR DELETE ON employee_payroll_discount FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_payroll_discount FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_payroll_discount TO authenticated;
REVOKE ALL ON SEQUENCE employee_payroll_discount_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_payroll_discount_admin_select ON employee_payroll_discount FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

CREATE TABLE employee_payroll_annulment (
  id                    BIGSERIAL PRIMARY KEY,
  payroll_id            BIGINT NOT NULL UNIQUE REFERENCES employee_payroll(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_operation_id BIGINT UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason                TEXT NOT NULL CHECK (btrim(reason) <> ''),
  idempotency_key       VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
  created_by            UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE employee_payroll_annulment OWNER TO postgres;
ALTER TABLE employee_payroll_annulment ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER trg_employee_payroll_annulment_immutable BEFORE UPDATE OR DELETE ON employee_payroll_annulment FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
REVOKE ALL ON TABLE employee_payroll_annulment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE employee_payroll_annulment TO authenticated;
REVOKE ALL ON SEQUENCE employee_payroll_annulment_id_seq FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY employee_payroll_annulment_admin_select ON employee_payroll_annulment FOR SELECT USING ((SELECT current_app_role()) = 'ADMIN');

-- what is still owed of a debt: its amount minus what payrolls in force discounted (0 when annulled)
CREATE FUNCTION employee_debt_open(p_debt_id BIGINT) RETURNS NUMERIC LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM employee_debt_annulment a WHERE a.debt_id = d.id) THEN 0
              ELSE d.amount - coalesce((SELECT sum(x.amount) FROM employee_payroll_discount x WHERE x.debt_id = d.id
                                          AND NOT EXISTS (SELECT 1 FROM employee_payroll_annulment pa WHERE pa.payroll_id = x.payroll_id)), 0) END
    FROM employee_debt d WHERE d.id = p_debt_id
$$;
ALTER FUNCTION employee_debt_open(BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION employee_debt_open(BIGINT) FROM PUBLIC, anon, authenticated, service_role;

-- an account money of an employee can leave from: an active cash or bank account
CREATE FUNCTION employee_assert_account(p_account_id UUID) RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v_type TEXT;
BEGIN
  SELECT account_type::TEXT INTO v_type FROM financial_account WHERE id = p_account_id AND activo;
  IF v_type IS NULL OR v_type NOT IN ('CASH', 'BANK_ACCOUNT') THEN
    RAISE EXCEPTION 'EMPLOYEE_ACCOUNT_INVALID: an active cash or bank account is required';
  END IF;
  RETURN v_type;
END $$;
ALTER FUNCTION employee_assert_account(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION employee_assert_account(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ── 4. registering / annulling what an employee owes ────────────────────────────────────────────────────────────────────
CREATE FUNCTION employee_advance_register(p_employee_id UUID, p_date DATE, p_amount NUMERIC, p_account_id UUID, p_description TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_desc TEXT := nullif(btrim(p_description), '');
  v_row  employee_debt;
  v_id   BIGINT;
  v_op   BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee_debt:' || p_idempotency_key, 0));
  SELECT * INTO v_row FROM employee_debt WHERE idempotency_key = 'ADV:' || p_idempotency_key;
  IF FOUND THEN RETURN jsonb_build_object('debt_id', v_row.id, 'replayed', true, 'operation_id', v_row.financial_operation_id); END IF;
  IF NOT EXISTS (SELECT 1 FROM employee WHERE id = p_employee_id) THEN RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND'; END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE THEN RAISE EXCEPTION 'INVALID_DATE: a date up to today is required'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF length(v_desc) > 200 THEN RAISE EXCEPTION 'DESCRIPTION_TOO_LONG: up to 200 characters'; END IF;
  PERFORM employee_assert_account(p_account_id);
  PERFORM assert_period_open(p_date);
  v_id := nextval('employee_debt_id_seq');
  INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
  VALUES ('ADJUSTMENT', p_date, 'EMPLOYEE-ADVANCE:' || v_id, 'employee_debt', v_id::TEXT,
          'Adelanto de sueldo · ' || employee_name(p_employee_id) || coalesce(' — ' || v_desc, ''), v_uid)
  RETURNING id INTO v_op;
  INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
  VALUES (v_op, p_account_id, -p_amount, p_date, v_uid);
  INSERT INTO employee_debt (id, employee_id, kind, business_date, amount, description, financial_account_id, financial_operation_id, idempotency_key, created_by)
  VALUES (v_id, p_employee_id, 'ADELANTO', p_date, p_amount, v_desc, p_account_id, v_op, 'ADV:' || p_idempotency_key, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('employee_debt', v_row.id::TEXT, 'EMPLOYEE_ADVANCE',
          jsonb_build_object('employee_id', p_employee_id, 'amount', p_amount, 'date', p_date, 'account_id', p_account_id, 'operation_id', v_op),
          'Adelanto de sueldo', v_uid);
  RETURN jsonb_build_object('debt_id', v_row.id, 'replayed', false, 'operation_id', v_op);
END $$;

CREATE FUNCTION employee_eggs_register(p_employee_id UUID, p_date DATE, p_maples NUMERIC, p_unit_price NUMERIC, p_description TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  UUID := auth.uid();
  v_desc TEXT := nullif(btrim(p_description), '');
  v_row  employee_debt;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee_debt:' || p_idempotency_key, 0));
  SELECT * INTO v_row FROM employee_debt WHERE idempotency_key = 'EGG:' || p_idempotency_key;
  IF FOUND THEN RETURN jsonb_build_object('debt_id', v_row.id, 'replayed', true, 'amount', v_row.amount); END IF;
  IF NOT EXISTS (SELECT 1 FROM employee WHERE id = p_employee_id) THEN RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND'; END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE THEN RAISE EXCEPTION 'INVALID_DATE: a date up to today is required'; END IF;
  IF p_maples IS NULL OR p_maples <= 0 OR p_maples <> round(p_maples, 2) THEN RAISE EXCEPTION 'INVALID_QUANTITY: maples > 0'; END IF;
  IF p_unit_price IS NULL OR p_unit_price <= 0 OR p_unit_price <> round(p_unit_price, 2) THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF length(v_desc) > 200 THEN RAISE EXCEPTION 'DESCRIPTION_TOO_LONG: up to 200 characters'; END IF;
  PERFORM assert_period_open(p_date);
  INSERT INTO employee_debt (employee_id, kind, business_date, amount, maples, unit_price, description, idempotency_key, created_by)
  VALUES (p_employee_id, 'HUEVOS', p_date, round(p_maples * p_unit_price, 2), p_maples, p_unit_price, v_desc, 'EGG:' || p_idempotency_key, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('employee_debt', v_row.id::TEXT, 'EMPLOYEE_EGGS',
          jsonb_build_object('employee_id', p_employee_id, 'maples', p_maples, 'unit_price', p_unit_price, 'amount', v_row.amount, 'date', p_date),
          'Huevos al personal', v_uid);
  RETURN jsonb_build_object('debt_id', v_row.id, 'replayed', false, 'amount', v_row.amount);
END $$;

CREATE FUNCTION employee_debt_annul(p_debt_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_rsn TEXT := nullif(btrim(p_reason), '');
  v_d   employee_debt;
  v_an  employee_debt_annulment;
  v_op  BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_d FROM employee_debt WHERE id = p_debt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EMPLOYEE_DEBT_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee_pay:' || v_d.employee_id::TEXT, 0));
  SELECT * INTO v_an FROM employee_debt_annulment WHERE debt_id = p_debt_id;
  IF FOUND THEN RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', true); END IF;
  IF EXISTS (SELECT 1 FROM employee_payroll_discount x WHERE x.debt_id = p_debt_id
              AND NOT EXISTS (SELECT 1 FROM employee_payroll_annulment pa WHERE pa.payroll_id = x.payroll_id)) THEN
    RAISE EXCEPTION 'EMPLOYEE_DEBT_DISCOUNTED: it was discounted from a salary payment; annul that payment first';
  END IF;
  PERFORM assert_period_open(v_d.business_date);
  IF v_d.kind = 'ADELANTO' THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', v_d.business_date, 'EMPLOYEE-ADVANCE-ANNUL:' || v_d.id, 'employee_debt_annulment', v_d.id::TEXT,
            'Adelanto de sueldo anulado · ' || employee_name(v_d.employee_id) || ' — ' || v_rsn, v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, v_d.financial_account_id, v_d.amount, v_d.business_date, v_uid);
  END IF;
  INSERT INTO employee_debt_annulment (debt_id, reversal_operation_id, reason, idempotency_key, created_by)
  VALUES (v_d.id, v_op, v_rsn, p_idempotency_key, v_uid)
  RETURNING * INTO v_an;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('employee_debt', v_d.id::TEXT, 'EMPLOYEE_DEBT_ANNUL', jsonb_build_object('kind', v_d.kind, 'amount', v_d.amount, 'reversal_operation', v_op), v_rsn, v_uid);
  RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', false);
END $$;

-- ── 5. «Pagar sueldo» and its annulment ─────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION employee_payroll_pay(p_employee_id UUID, p_period_from DATE, p_period_to DATE, p_date DATE, p_account_id UUID,
                                     p_lines JSONB, p_discounts JSONB, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_row     employee_payroll;
  v_emp     employee;
  v_cat     expense_category;
  v_type    TEXT;
  v_l       JSONB;
  v_gross   NUMERIC(15,2) := 0;
  v_disc    NUMERIC(15,2) := 0;
  v_amt     NUMERIC;
  v_debt    employee_debt;
  v_id      BIGINT;
  v_res     JSONB;
  v_op      BIGINT;
  v_concept TEXT;
  v_extra   TEXT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  SELECT * INTO v_emp FROM employee WHERE id = p_employee_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee_pay:' || p_employee_id::TEXT, 0));
  SELECT * INTO v_row FROM employee_payroll WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object('payroll_id', v_row.id, 'replayed', true, 'purchase_id', v_row.purchase_id, 'gross', v_row.gross,
                              'discount', v_row.discount_total, 'net', v_row.gross - v_row.discount_total);
  END IF;
  IF p_period_from IS NULL OR p_period_to IS NULL OR p_period_to < p_period_from THEN RAISE EXCEPTION 'INVALID_PERIOD'; END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE THEN RAISE EXCEPTION 'INVALID_DATE: a date up to today is required'; END IF;
  v_type := employee_assert_account(p_account_id);
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN RAISE EXCEPTION 'PAYROLL_LINES_REQUIRED'; END IF;
  IF p_discounts IS NOT NULL AND jsonb_typeof(p_discounts) <> 'array' THEN RAISE EXCEPTION 'INVALID_DISCOUNTS'; END IF;
  FOR v_l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    IF coalesce(v_l->>'concept', '') NOT IN ('SUELDO', 'HORAS_EXTRA', 'FERIADO', 'BONO', 'AGUINALDO') THEN RAISE EXCEPTION 'INVALID_CONCEPT'; END IF;
    v_amt := (v_l->>'amount')::NUMERIC;
    IF v_amt IS NULL OR v_amt <= 0 OR v_amt <> round(v_amt, 2) THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
    IF length(btrim(v_l->>'detail')) > 100 THEN RAISE EXCEPTION 'DETAIL_TOO_LONG: up to 100 characters'; END IF;
    v_gross := v_gross + v_amt;
  END LOOP;
  IF (SELECT count(*) <> count(DISTINCT x->>'debt_id') FROM jsonb_array_elements(coalesce(p_discounts, '[]')) x) THEN
    RAISE EXCEPTION 'INVALID_DISCOUNTS: a debt appears twice';
  END IF;
  FOR v_l IN SELECT * FROM jsonb_array_elements(coalesce(p_discounts, '[]')) LOOP
    SELECT * INTO v_debt FROM employee_debt WHERE id = (v_l->>'debt_id')::BIGINT;
    IF NOT FOUND OR v_debt.employee_id <> p_employee_id THEN RAISE EXCEPTION 'EMPLOYEE_DEBT_NOT_FOUND'; END IF;
    v_amt := (v_l->>'amount')::NUMERIC;
    IF v_amt IS NULL OR v_amt <= 0 OR v_amt <> round(v_amt, 2) THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
    IF v_amt > employee_debt_open(v_debt.id) THEN
      RAISE EXCEPTION 'EMPLOYEE_DEBT_EXCEEDED: % is owed of that debt', employee_debt_open(v_debt.id);
    END IF;
    v_disc := v_disc + v_amt;
  END LOOP;
  IF v_disc > v_gross THEN RAISE EXCEPTION 'PAYROLL_DISCOUNT_EXCEEDS: the discounts (%) exceed the salary (%)', v_disc, v_gross; END IF;
  IF v_disc > 0 AND v_type <> 'CASH' THEN
    RAISE EXCEPTION 'PAYROLL_DISCOUNT_CASH_ONLY: with a discount the salary is paid from a cash account';
  END IF;
  SELECT * INTO v_cat FROM expense_category WHERE id = v_emp.expense_category_id;
  IF NOT v_cat.activo THEN RAISE EXCEPTION 'CATEGORY_REQUIRED: the employee subcategory is inactive'; END IF;

  v_extra := (SELECT string_agg(DISTINCT CASE x->>'concept' WHEN 'HORAS_EXTRA' THEN 'horas extra' WHEN 'FERIADO' THEN 'feriado'
                                              WHEN 'BONO' THEN 'bono' WHEN 'AGUINALDO' THEN 'aguinaldo' END, ', ')
                FROM jsonb_array_elements(p_lines) x WHERE x->>'concept' <> 'SUELDO');
  v_concept := left('Sueldo ' || CASE WHEN p_period_from = p_period_to THEN to_char(p_period_from, 'DD/MM/YYYY')
                                      ELSE to_char(p_period_from, 'DD/MM') || ' al ' || to_char(p_period_to, 'DD/MM/YYYY') END
                    || coalesce(' + ' || v_extra, ''), 100);
  -- the expense: the gross, in the employee's subcategory, on the payment date, paid from the account
  v_res := register_casual_purchase(p_date, v_gross, v_gross, v_cat.id, v_concept, coalesce(v_cat.default_nature, 'OPERATING'),
                                    p_account_id, CASE WHEN v_type = 'CASH' THEN 'CASH' ELSE 'TRANSFER' END::payment_method,
                                    'PAYROLL:' || p_idempotency_key);
  IF (v_res->>'replayed')::BOOLEAN THEN RAISE EXCEPTION 'PAYROLL_KEY_REUSED'; END IF;
  v_id := nextval('employee_payroll_id_seq');
  -- what is discounted stays in the account: only the net leaves
  IF v_disc > 0 THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', p_date, 'EMPLOYEE-PAYROLL-DISCOUNT:' || v_id, 'employee_payroll', v_id::TEXT,
            'Descuento del sueldo (adelantos / huevos) · ' || employee_name(p_employee_id), v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, p_account_id, v_disc, p_date, v_uid);
  END IF;
  INSERT INTO employee_payroll (id, employee_id, period_from, period_to, business_date, gross, discount_total, financial_account_id, purchase_id,
                                payment_operation_id, discount_operation_id, idempotency_key, created_by)
  VALUES (v_id, p_employee_id, p_period_from, p_period_to, p_date, v_gross, v_disc, p_account_id, (v_res->>'purchase_id')::UUID,
          (v_res->>'payment_operation_id')::BIGINT, v_op, p_idempotency_key, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO employee_payroll_line (payroll_id, concept, amount, detail)
  SELECT v_id, x->>'concept', (x->>'amount')::NUMERIC, nullif(btrim(x->>'detail'), '') FROM jsonb_array_elements(p_lines) x;
  INSERT INTO employee_payroll_discount (payroll_id, debt_id, amount)
  SELECT v_id, (x->>'debt_id')::BIGINT, (x->>'amount')::NUMERIC FROM jsonb_array_elements(coalesce(p_discounts, '[]')) x;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('employee_payroll', v_id::TEXT, 'EMPLOYEE_PAYROLL',
          jsonb_build_object('employee_id', p_employee_id, 'gross', v_gross, 'discount', v_disc, 'net', v_gross - v_disc, 'date', p_date,
                             'account_id', p_account_id, 'purchase_id', v_res->>'purchase_id', 'lines', p_lines, 'discounts', coalesce(p_discounts, '[]')),
          'Pago de sueldo', v_uid);
  RETURN jsonb_build_object('payroll_id', v_id, 'replayed', false, 'purchase_id', v_row.purchase_id, 'gross', v_gross, 'discount', v_disc, 'net', v_gross - v_disc);
END $$;

CREATE FUNCTION employee_payroll_annul(p_payroll_id BIGINT, p_reason TEXT, p_idempotency_key VARCHAR)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_rsn TEXT := nullif(btrim(p_reason), '');
  v_p   employee_payroll;
  v_an  employee_payroll_annulment;
  v_op  BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 OR length(p_idempotency_key) > 80 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 80 characters required';
  END IF;
  IF v_rsn IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_p FROM employee_payroll WHERE id = p_payroll_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EMPLOYEE_PAYROLL_NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee_pay:' || v_p.employee_id::TEXT, 0));
  SELECT * INTO v_an FROM employee_payroll_annulment WHERE payroll_id = p_payroll_id;
  IF FOUND THEN RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', true); END IF;
  PERFORM assert_period_open(v_p.business_date);
  IF v_p.discount_total > 0 THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('ADJUSTMENT', v_p.business_date, 'EMPLOYEE-PAYROLL-DISCOUNT-ANNUL:' || v_p.id, 'employee_payroll_annulment', v_p.id::TEXT,
            'Descuento del sueldo anulado · ' || employee_name(v_p.employee_id) || ' — ' || v_rsn, v_uid)
    RETURNING id INTO v_op;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_op, v_p.financial_account_id, -v_p.discount_total, v_p.business_date, v_uid);
  END IF;
  -- first the annulment (the guards then let the payment be reverted and the expense annulled), the debts open again
  INSERT INTO employee_payroll_annulment (payroll_id, reversal_operation_id, reason, idempotency_key, created_by)
  VALUES (v_p.id, v_op, v_rsn, p_idempotency_key, v_uid)
  RETURNING * INTO v_an;
  PERFORM reverse_expense_payment(v_p.purchase_id, v_p.payment_operation_id, 'Pago de sueldo anulado: ' || v_rsn, 'PAYROLL-ANNUL-REV:' || v_p.id);
  PERFORM annul_expense(v_p.purchase_id, 'Pago de sueldo anulado: ' || v_rsn, 'PAYROLL-ANNUL:' || v_p.id);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('employee_payroll', v_p.id::TEXT, 'EMPLOYEE_PAYROLL_ANNUL',
          jsonb_build_object('gross', v_p.gross, 'discount', v_p.discount_total, 'reversal_operation', v_op, 'purchase_id', v_p.purchase_id), v_rsn, v_uid);
  RETURN jsonb_build_object('annulment_id', v_an.id, 'replayed', false);
END $$;

-- a payroll in force: its payment is not reverted nor its expense annulled outside employee_payroll_annul
CREATE FUNCTION employee_payroll_guard_reversal() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.external_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%'
     AND EXISTS (SELECT 1 FROM employee_payroll p WHERE p.payment_operation_id = substring(NEW.external_ref FROM 'EXPENSE-PAYMENT-REVERSAL:([0-9]+)$')::BIGINT
                  AND NOT EXISTS (SELECT 1 FROM employee_payroll_annulment a WHERE a.payroll_id = p.id)) THEN
    RAISE EXCEPTION 'EMPLOYEE_PAYROLL_ACTIVE: it is a salary payment: annul it in Sueldos';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION employee_payroll_guard_annulment() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM employee_payroll p WHERE purchase_chain_root(p.purchase_id) = NEW.purchase_root_id
              AND NOT EXISTS (SELECT 1 FROM employee_payroll_annulment a WHERE a.payroll_id = p.id)) THEN
    RAISE EXCEPTION 'EMPLOYEE_PAYROLL_ACTIVE: it is a salary payment: annul it in Sueldos';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION employee_payroll_guard_reversal() OWNER TO postgres;
ALTER FUNCTION employee_payroll_guard_annulment() OWNER TO postgres;
REVOKE ALL ON FUNCTION employee_payroll_guard_reversal(), employee_payroll_guard_annulment() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER trg_employee_payroll_guard_reversal BEFORE INSERT ON financial_operation
  FOR EACH ROW WHEN (NEW.operation_type = 'ADJUSTMENT') EXECUTE FUNCTION employee_payroll_guard_reversal();
CREATE TRIGGER trg_employee_payroll_guard_annulment BEFORE INSERT ON purchase_annulment
  FOR EACH ROW EXECUTE FUNCTION employee_payroll_guard_annulment();

-- ── 6. views for Sueldos ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE VIEW employee_debt_status WITH (security_invoker = true) AS
  SELECT d.id, d.employee_id, d.kind, d.business_date, d.amount, d.maples, d.unit_price, d.description, d.financial_account_id,
         d.financial_operation_id, d.created_at,
         CASE WHEN a.id IS NOT NULL THEN 0
              ELSE d.amount - coalesce((SELECT sum(x.amount) FROM employee_payroll_discount x WHERE x.debt_id = d.id
                                          AND NOT EXISTS (SELECT 1 FROM employee_payroll_annulment pa WHERE pa.payroll_id = x.payroll_id)), 0) END AS open_amount,
         a.id AS annulment_id, a.reason AS annulment_reason, a.created_at AS annulled_at
    FROM employee_debt d LEFT JOIN employee_debt_annulment a ON a.debt_id = d.id
   WHERE (SELECT current_app_role()) = 'ADMIN';
ALTER VIEW employee_debt_status OWNER TO postgres;
REVOKE ALL ON employee_debt_status FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON employee_debt_status TO authenticated;

CREATE VIEW employee_payroll_status WITH (security_invoker = true) AS
  SELECT p.id, p.employee_id, p.period_from, p.period_to, p.business_date, p.gross, p.discount_total, p.gross - p.discount_total AS net,
         p.financial_account_id, p.purchase_id, p.payment_operation_id, p.created_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('concept', l.concept, 'amount', l.amount, 'detail', l.detail) ORDER BY l.id)
                     FROM employee_payroll_line l WHERE l.payroll_id = p.id), '[]'::jsonb) AS lines,
         coalesce((SELECT jsonb_agg(jsonb_build_object('debt_id', x.debt_id, 'kind', d.kind, 'date', d.business_date, 'amount', x.amount) ORDER BY x.id)
                     FROM employee_payroll_discount x JOIN employee_debt d ON d.id = x.debt_id WHERE x.payroll_id = p.id), '[]'::jsonb) AS discounts,
         a.id AS annulment_id, a.reason AS annulment_reason, a.created_at AS annulled_at
    FROM employee_payroll p LEFT JOIN employee_payroll_annulment a ON a.payroll_id = p.id
   WHERE (SELECT current_app_role()) = 'ADMIN';
ALTER VIEW employee_payroll_status OWNER TO postgres;
REVOKE ALL ON employee_payroll_status FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON employee_payroll_status TO authenticated;

-- ── 7. P&L: the eggs given to the personnel are a sale (pnl_line_item / pnl_line_detail: the 0174 bodies, [0176] marks the lines) ──
CREATE OR REPLACE VIEW pnl_line_item
WITH (security_invoker = true)
AS
SELECT u.bucket, u.business_date, date_trunc('month', u.business_date)::DATE AS period,
       u.signed_amount, u.source_entity_type, u.source_entity_id,
       u.expense_category_id, u.nature, u.project_id, u.description
FROM (
  SELECT 'VENTAS_NETAS'::TEXT AS bucket, p.delivered_date AS business_date,
         SUM(l.subtotal)::NUMERIC(15,2) AS signed_amount,
         'pedidos'::TEXT AS source_entity_type, p.id::TEXT AS source_entity_id,
         NULL::UUID AS expense_category_id, NULL::purchase_nature AS nature, NULL::UUID AS project_id,
         c.nombre::TEXT AS description
    FROM pedidos p
    JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
    JOIN clients c ON c.id = p.cliente_id
   WHERE p.estado = 'DELIVERED'
   GROUP BY p.id, p.delivered_date, c.nombre

  UNION ALL
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         -- [0158] the month it belongs to (k = 0) and, for an expense spread over n months, the first day of each later month
         CASE WHEN k.k = 0 THEN pu.economic_date ELSE (date_trunc('month', pu.economic_date) + make_interval(months => k.k))::DATE END,
         -- [0158] without the recoverable VAT of its Factura A (IVA and percepción de IVA: crédito fiscal), split evenly; the last part
         -- takes the cents
         -(CASE WHEN k.k < n.n - 1 THEN round((pu.amount_total - iva.recuperable) / n.n, 2)
                ELSE (pu.amount_total - iva.recuperable) - round((pu.amount_total - iva.recuperable) / n.n, 2) * (n.n - 1) END),
         'purchases', pu.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || CASE WHEN n.n > 1 THEN ' (mes ' || (k.k + 1) || ' de ' || n.n || ')' ELSE '' END)::TEXT
    FROM purchases pu
    JOIN expense_category ec ON ec.id = pu.expense_category_id
    CROSS JOIN LATERAL (SELECT coalesce(sum(c.tax_amount), 0) AS recuperable
                          FROM fiscal_document fd
                          JOIN fiscal_document_component c ON c.fiscal_document_id = fd.id AND c.tax_kind IN ('IVA', 'PERCEPTION')
                         WHERE fd.id = pu.fiscal_document_id AND fd.direction = 'CREDITO' AND fd.document_type = 'INVOICE_A') iva
    CROSS JOIN LATERAL (SELECT coalesce((SELECT a.months FROM purchase_accrual a WHERE a.purchase_root_id = purchase_chain_root(pu.id)), 1)::INT AS n) n
    CROSS JOIN LATERAL generate_series(0, n.n - 1) AS k(k)
   WHERE pu.is_current AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(pu.id))
     -- [0126] feed ingredients and feed freight are stock, not expense, from feed_cost_start()
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     -- [0164] carton purchases and their freight are stock from carton_cost_start(): the P&L takes the cartons dispatched × cost
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())

  UNION ALL
  -- [0139] the rounding of a Mercado Pago link (the movement paid up to $1 more / less than the expense): part of THAT expense — same
  -- bucket, category, nature, date and exclusions (owner 2026-11-25: «la diferencia va al gasto», no other category)
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -s.rounding,
         'purchase_mp_rounding', s.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (redondeo del pago Mercado Pago)')::TEXT
    FROM purchase_mp_settlement s
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = s.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE s.rounding <> 0
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = s.purchase_root_id)
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())   -- [0164]

  UNION ALL
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         f.economic_date, -fa.allocated_amount,
         'freight_allocation', fa.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(f.document_ref, 'flete asignado')::TEXT
    FROM freight_allocation fa
    JOIN freight f ON f.id = fa.freight_id AND f.is_current
    JOIN purchases pu ON pu.id = fa.purchase_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   -- [0126] freight allocated to a feed-ingredient purchase follows the purchase
   WHERE NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         f.economic_date,
         -(f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0)),
         'freight', f.id::TEXT, f.expense_category_id, NULL::purchase_nature, NULL::UUID,
         coalesce(f.document_ref, ec.nombre)::TEXT
    FROM freight f
    JOIN expense_category ec ON ec.id = f.expense_category_id
   WHERE f.is_current
     AND f.amount - COALESCE((SELECT SUM(fa.allocated_amount) FROM freight_allocation fa WHERE fa.freight_id = f.id), 0) <> 0
     -- [0126] unallocated freight of a feed-freight category is not expense either
     AND NOT (ec.is_feed_freight AND f.economic_date >= feed_cost_start())

  UNION ALL
  SELECT CASE e.event_type WHEN 'WITHDRAWAL' THEN 'RETIROS'
                           ELSE CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END END,
         e.event_date, -e.amount,
         'sales_session_cash_event', e.id::TEXT, e.expense_category_id, NULL::purchase_nature, NULL::UUID,
         e.reason
    FROM sales_session_cash_event e
    LEFT JOIN expense_category ec ON ec.id = e.expense_category_id
   WHERE e.event_type IN ('EXPENSE', 'WITHDRAWAL')

  UNION ALL
  -- [ADR-016] summarized Feria closing, current version: the aggregate expense, once, by its category class
  SELECT CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END,
         sc.closing_date, -sc.expenses,
         'sales_session_closing', sc.id::TEXT, sc.expense_category_id, NULL::purchase_nature, NULL::UUID,
         'Gastos de Feria'::TEXT
    FROM sales_session_closing sc
    JOIN expense_category ec ON ec.id = sc.expense_category_id
   WHERE sc.is_current AND sc.expenses <> 0

  UNION ALL
  -- [ADR-016] "Diferencia de caja": counted − expected, current version, once (overage > 0, shortage < 0)
  SELECT 'DIFERENCIA_CAJA',
         sc.closing_date, sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses),
         'sales_session_closing', sc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Diferencia de caja (Feria)'::TEXT
    FROM sales_session_closing sc
   WHERE sc.is_current AND sc.counted_cash - (sc.opening_float + sc.cash_sales - sc.expenses) <> 0

  UNION ALL
  -- [0153] Feria V2: «Diferencia de caja» of the current closing ([0154] its ajuste: the sales are the real money; a 0153 closing: real − expected)
  SELECT 'DIFERENCIA_CAJA', fc.fecha, coalesce(fc.ajuste, fc.diferencia),
         'feria_cierre', fc.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('Diferencia de caja (' || feria_etiqueta(fc.fecha) || ')')::TEXT
    FROM feria_cierre fc
   WHERE fc.estado = 'VIGENTE' AND coalesce(fc.ajuste, fc.diferencia) <> 0

  UNION ALL
  SELECT 'COSTOS_INDIRECTOS', m.occurred_date, -abs(m.fee_amount),
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('MP fee ' || m.movement_kind)::TEXT
    FROM mp_financial_movement m
   WHERE m.fee_amount <> 0

  UNION ALL
  SELECT 'OTROS_INGRESOS_FINANCIEROS', m.occurred_date, m.net_amount,
         'mp_financial_movement', m.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'MP yield'::TEXT
    FROM mp_financial_movement m
   WHERE m.movement_kind = 'yield'

  UNION ALL
  -- [0174] the yield of the Mercado Pago reserve (it stays inside the reserve: a balance update or the excess of a withdrawal), not annulled
  SELECT 'OTROS_INGRESOS_FINANCIEROS', y.effective_date, y.amount,
         'mp_reserve_yield', y.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         'Rendimiento de la reserva de Mercado Pago'::TEXT
    FROM mp_reserve_yield y
   WHERE NOT EXISTS (SELECT 1 FROM mp_reserve_yield_annulment an WHERE an.yield_id = y.id)

  UNION ALL
  SELECT CASE me.event_type WHEN 'RETIRO' THEN 'RETIROS' ELSE 'RESERVAS_INTERNAS' END,
         me.effective_date,
         CASE WHEN me.compensates_event_id IS NULL THEN -me.amount ELSE me.amount END,
         'management_event', me.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         me.reason
    FROM management_event me
   WHERE me.event_type::TEXT IN ('RETIRO', 'RESERVA_INTERNA')   -- [0152] an aporte de socio is never in the P&L

  UNION ALL
  -- [0101] a registered expense without a current purchase on its payment: SIN CLASIFICAR (once; the purchase replaces it)
  SELECT 'GASTOS_SIN_CLASIFICAR', ep.economic_date, -ep.amount,
         'expense_pending_classification', ep.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         (ep.concept || ' (sin clasificar)')::TEXT
    FROM expense_pending_classification ep
   WHERE NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = ep.payment_operation_id AND pu.is_current)

  UNION ALL
  -- [0126] the feed consumed in a closed month, at its recipe cost per kg (from feed_cost_start())
  SELECT 'COSTOS_DIRECTOS', (cc.period + INTERVAL '1 month - 1 day')::DATE, -cc.consumption_cost,
         'feed_consumption', (cc.feed_type_id::TEXT || ':' || cc.period::TEXT), NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         ('Alimento consumido — ' || cc.feed_type_nombre)::TEXT
    FROM report_feed_consumption_cost cc
   WHERE cc.period >= feed_cost_start() AND cc.consumption_cost IS NOT NULL AND cc.consumption_cost <> 0

  UNION ALL
  -- [0159] ventas brutas = what the client pays: a Factura A sale is recorded at its net amount, so its invoiced IVA is added back (on
  -- the invoice date); a credit note of a Factura A takes it away again. The IVA itself leaves below, with the collections.
  SELECT 'VENTAS_NETAS', d.document_date, sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA cobrado al cliente (Factura A' || coalesce(' ' || d.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'INVOICE_A'
   GROUP BY d.id, d.document_date, d.external_number

  UNION ALL
  SELECT 'VENTAS_NETAS', d.document_date, -sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de nota de crédito' || coalesce(' ' || d.external_number, '') || ' (Factura A' || coalesce(' ' || o.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document o ON o.id = d.cancels_document_id AND o.document_type = 'INVOICE_A'
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'CREDIT_NOTE'
   GROUP BY d.id, d.document_date, d.external_number, o.external_number

  UNION ALL
  -- [0159] the IVA of the sales (owner 2026-12-14): 21 % included in what is collected through Mercado Pago (the base of «Facturar cobros
  -- MP», mp_cobro) — one line a day, on the day it came in. Cash collections keep their full amount.
  SELECT 'VENTAS_NETAS', mc.business_date, -round(sum(mc.amount) * 21 / 121, 2),
         'mp_cobro', mc.business_date::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de cobros Mercado Pago (' || count(*) || CASE WHEN count(*) = 1 THEN ' cobro' ELSE ' cobros' END || ')')::TEXT
    FROM mp_cobro mc
   WHERE mc.business_date >= feed_cost_start()   -- from November 2026, as the feed consumption: before it the ERP had no sales
   GROUP BY mc.business_date

  UNION ALL
  -- [0159] … and 21 % included in what a client paid by bank transfer or cheque (a collection on a bank account, or by transfer / cheque
  -- outside Mercado Pago), on its date; an annulled collection does not count
  SELECT 'VENTAS_NETAS', co.effective_date, -round(co.amount * 21 / 121, 2),
         'collections', co.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de cobro por ' || CASE co.payment_method::TEXT WHEN 'CHEQUE' THEN 'cheque' ELSE 'banco' END || ' — ' || cl.nombre)::TEXT
    FROM collections co
    JOIN financial_account fa ON fa.id = co.financial_account_id
    JOIN clients cl ON cl.id = co.cliente_id
   WHERE fa.account_type::TEXT <> 'EXTERNAL_SERVICE'
     AND (fa.account_type::TEXT = 'BANK_ACCOUNT' OR co.payment_method::TEXT IN ('TRANSFER', 'CHEQUE'))
     AND NOT EXISTS (SELECT 1 FROM collection_reversal r WHERE r.collection_id = co.id)
     AND co.effective_date >= feed_cost_start()

  UNION ALL
  -- [0164] the cartons used, one line per carton type: cartons dispatched in the month × its cost per carton (carton_month), on the
  -- last day of the month
  SELECT 'COSTOS_DIRECTOS', (cm.period + INTERVAL '1 month - 1 day')::DATE, -cm.costo,
         'carton_consumption', cm.period::TEXT || ':' || cm.expense_category_id::TEXT, NULL::UUID, 'OPERATING'::purchase_nature, NULL::UUID,
         (cm.tipo || ' — ' || trim(to_char(cm.cartones_despachados, 'FM999G999G990')) || ' usados')::TEXT
    FROM carton_month cm
   WHERE cm.costo IS NOT NULL AND cm.costo <> 0

  UNION ALL
  -- [0168] what left the cash for an expense paid in cash differs from what was loaded: the difference is part of THAT expense — same
  -- bucket, category, nature, date and exclusions as 0139's Mercado Pago rounding (owner 2026-12-17: «el gasto real es lo que salió»)
  SELECT CASE pu.nature WHEN 'OPERATING' THEN CASE ec.pnl_cost_class WHEN 'DIRECT' THEN 'COSTOS_DIRECTOS' ELSE 'COSTOS_INDIRECTOS' END
                        WHEN 'REINVESTMENT' THEN 'REINVERSION'
                        WHEN 'INVESTMENT' THEN 'INVERSIONES' END,
         pu.economic_date, -r.difference,
         'cash_payment_real', r.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         (coalesce(pu.subcategory, ec.nombre) || ' (lo que salió de caja)')::TEXT
    FROM cash_payment_real r
    JOIN purchases pu ON pu.is_current AND purchase_chain_root(pu.id) = r.purchase_root_id
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE NOT EXISTS (SELECT 1 FROM cash_payment_real_annulment a WHERE a.cash_payment_real_id = r.id)
     AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = r.purchase_root_id)
     AND NOT (((ec.feed_ingredient_id IS NOT NULL AND EXISTS (SELECT 1 FROM feed_formula_line fl WHERE fl.ingredient_id = ec.feed_ingredient_id)) OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())
     AND NOT ((ec.is_carton OR ec.is_carton_freight) AND pu.economic_date >= carton_cost_start())

  UNION ALL
  -- [0176] eggs given to an employee (owner 2026-12-27: «como venta», at the price set each time): a sale on its date, maples × price;
  -- an annulled one does not count
  SELECT 'VENTAS_NETAS', d.business_date, d.amount,
         'employee_debt', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('Huevos a ' || btrim(regexp_replace(ec.nombre, '^\s*sueldo\s+', '', 'i')))::TEXT
    FROM employee_debt d
    JOIN employee e ON e.id = d.employee_id
    JOIN expense_category ec ON ec.id = e.expense_category_id
   WHERE d.kind = 'HUEVOS' AND NOT EXISTS (SELECT 1 FROM employee_debt_annulment a WHERE a.debt_id = d.id)
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

CREATE OR REPLACE VIEW pnl_line_detail WITH (security_invoker = true) AS
SELECT l.bucket, l.business_date, l.period, l.signed_amount, l.source_entity_type, l.source_entity_id, l.expense_category_id, l.description,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN 'Pedidos entregados'
          WHEN l.source_entity_type = 'employee_debt' THEN 'Huevos al personal'   -- [0176]
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'IVA de ventas'
          WHEN l.source_entity_type = 'carton_consumption' THEN 'Cartones'
          WHEN l.source_entity_type = 'feed_consumption' THEN 'Alimento consumido'
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(g.nombre, 'Sin grupo')
          WHEN l.source_entity_type = 'mp_reserve_yield' THEN 'Rendimientos de la reserva'   -- [0174]
          WHEN l.source_entity_type = 'mp_financial_movement' THEN 'Rendimientos Mercado Pago'
          WHEN l.bucket = 'GASTOS_SIN_CLASIFICAR' THEN 'Sin clasificar'
          WHEN l.bucket = 'DIFERENCIA_CAJA' THEN 'Ferias'
          WHEN l.bucket = 'RETIROS' THEN 'Retiros de socios'
          WHEN l.bucket = 'RESERVAS_INTERNAS' THEN 'Reservas internas'
          ELSE 'Otros' END)::TEXT AS grupo,
       (CASE
          WHEN l.source_entity_type = 'pedidos' THEN l.description
          WHEN l.source_entity_type = 'employee_debt' THEN l.description   -- [0176]
          WHEN l.source_entity_type = 'mp_cobro' THEN 'Cobros Mercado Pago'
          WHEN l.source_entity_type = 'collections' THEN 'Cobros por banco o cheque'
          WHEN l.bucket = 'VENTAS_NETAS' AND l.signed_amount >= 0 THEN 'Facturas A (IVA cobrado al cliente)'
          WHEN l.bucket = 'VENTAS_NETAS' THEN 'Notas de crédito'
          WHEN l.source_entity_type = 'feed_consumption' THEN l.description
          WHEN l.source_entity_type = 'carton_consumption' THEN l.description
          WHEN l.bucket = 'RETIROS' AND soc.nombre IS NOT NULL THEN soc.nombre::TEXT   -- [0164] one row per socio
          WHEN l.expense_category_id IS NOT NULL THEN coalesce(ec.nombre, 'Sin categoría')
          ELSE coalesce(l.description, l.source_entity_type) END)::TEXT AS detalle
  FROM pnl_line_item l
  LEFT JOIN expense_category ec ON ec.id = l.expense_category_id
  LEFT JOIN expense_category_group g ON g.id = ec.group_id
  LEFT JOIN management_event me ON l.source_entity_type = 'management_event' AND me.id::TEXT = l.source_entity_id
  LEFT JOIN expense_category soc ON soc.id = me.socio_category_id;

-- ── 8. fin_movement_class (the 0174 body, [0176] the labels) ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fin_movement_class(p_type TEXT, p_ref TEXT, OUT kind TEXT, OUT label TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'CARGO'   -- [0152] manual fee
      WHEN p_type = 'ADJUSTMENT' AND (p_ref LIKE 'CASH-PAID-REAL:%' OR p_ref LIKE 'CASH-PAID-REAL-ANNUL:%') THEN 'PAGO'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'PAGO'
      WHEN p_ref LIKE 'MP-PENDING%' THEN 'PENDIENTE_MP'
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD%' THEN 'OTRO'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-%' THEN 'OTRO'   -- [0176]
      WHEN p_type = 'TRANSFER' THEN 'TRANSFERENCIA'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'OTRO'
      WHEN p_type IN ('COLLECTION', 'MP_SETTLEMENT', 'CHEQUE_CLEAR') THEN 'COBRO'
      WHEN p_type IN ('SUPPLIER_PAYMENT', 'PURCHASE_PAYMENT', 'FREIGHT_PAYMENT', 'INSTRUMENT_DEBIT', 'FISCAL_PAYMENT') THEN 'PAGO'
      WHEN p_type IN ('BANK_TAX', 'FEE') OR p_ref LIKE 'MP-OUTFLOW-TAX:%' OR (p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%') THEN 'CARGO'
      ELSE 'OTRO'
    END,
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'Cargo bancario'   -- [0152]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'CASH-PAID-REAL-ANNUL:%' THEN 'Salió de caja (anulado)'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'CASH-PAID-REAL:%' THEN 'Salió de caja (diferencia con lo cargado)'   -- [0168]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'Reversión de pago'
      WHEN p_ref LIKE 'MP-PENDING-RELEASE:%' THEN 'Clasificación de salida'
      WHEN p_ref LIKE 'MP-PENDING:%' THEN 'Pendiente de clasificar'
      WHEN p_ref LIKE 'EXPENSE-PENDING:%' THEN 'Gasto (sin clasificar al registrarse)'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'Reclasificación de entrada Mercado Pago'
      WHEN p_ref LIKE 'MP-OUTFLOW-TAX:%' THEN 'Impuesto Débitos/Créditos (Mercado Pago)'
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%' THEN 'Impuesto de Mercado Pago'
      WHEN p_ref LIKE 'COLLECTION-CORRECTION%' THEN 'Corrección de cobro'
      WHEN p_ref LIKE 'PHASE31-OPENING%' THEN 'Saldo inicial'
      WHEN p_ref LIKE 'CASH-OPENING-READJUST:%' THEN 'Reajuste del saldo inicial (conteo de caja)'   -- [0168]
      WHEN p_ref LIKE 'CASH-OPENING:%' THEN 'Saldo inicial (conteo de caja)'   -- [0140]
      WHEN p_ref LIKE 'MP-HIST-OPENING-NEUTRALIZATION:%' THEN 'Neutralización de saldo inicial'
      WHEN p_ref LIKE 'MP-RESERVE-IN:%' THEN 'Pase a la reserva de Mercado Pago'   -- [0174]
      WHEN p_ref LIKE 'MP-RESERVE-OUT:%' THEN 'Vuelta de la reserva de Mercado Pago'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD-ANNUL:%' THEN 'Rendimiento de la reserva (anulado)'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP-RESERVE-YIELD:%' THEN 'Rendimiento de la reserva de Mercado Pago'   -- [0174]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-ADVANCE-ANNUL:%' THEN 'Adelanto de sueldo (anulado)'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-ADVANCE:%' THEN 'Adelanto de sueldo'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-PAYROLL-DISCOUNT-ANNUL:%' THEN 'Descuento del sueldo (anulado)'   -- [0176]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EMPLOYEE-PAYROLL-DISCOUNT:%' THEN 'Descuento del sueldo (adelantos / huevos)'   -- [0176]
      WHEN p_type = 'TRANSFER' THEN 'Transferencia'
      WHEN p_type = 'FEE' THEN 'Comisión'
      WHEN p_type = 'COLLECTION' THEN 'Cobro'
      WHEN p_type = 'CHEQUE_CLEAR' THEN 'Cheque acreditado'
      WHEN p_type = 'CHEQUE_REJECTION' THEN 'Cheque rechazado'
      WHEN p_type = 'SUPPLIER_PAYMENT' THEN 'Pago a proveedor'
      WHEN p_type = 'PURCHASE_PAYMENT' THEN 'Pago de compra'
      WHEN p_type = 'FREIGHT_PAYMENT' THEN 'Pago de flete'
      WHEN p_type = 'INSTRUMENT_DEBIT' THEN 'Cheque debitado'
      WHEN p_type = 'INSTRUMENT_DEBIT_REVERSAL' THEN 'Reversión de cheque debitado'
      WHEN p_type = 'FISCAL_PAYMENT' THEN 'Pago fiscal'
      WHEN p_type = 'SESSION_CASH' THEN 'Efectivo de feria'
      WHEN p_type = 'MP_SETTLEMENT' THEN 'Cobro Mercado Pago'
      WHEN p_type = 'OWNER_WITHDRAWAL' THEN 'Retiro de socios'
      WHEN p_type = 'OWNER_CONTRIBUTION' THEN 'Aporte de socio'   -- [0152]
      WHEN p_type = 'BANK_TAX' THEN 'Impuesto bancario'
      WHEN p_type = 'ADJUSTMENT' THEN 'Ajuste'
      ELSE p_type
    END;
$$;
ALTER  FUNCTION fin_movement_class(TEXT, TEXT) OWNER TO postgres;

-- ── 9. fin_operation_list (the 0175 body, same signature, ACL kept by CREATE OR REPLACE; [0176] marks the lines) ──────────
CREATE OR REPLACE FUNCTION fin_operation_list(
  p_from        DATE    DEFAULT NULL,
  p_to          DATE    DEFAULT NULL,
  p_tipo        TEXT    DEFAULT NULL,
  p_account_id  UUID    DEFAULT NULL,
  p_sin_cuenta  BOOLEAN DEFAULT false,
  p_estado      TEXT    DEFAULT NULL,
  p_group_id    UUID    DEFAULT NULL,
  p_category_id UUID    DEFAULT NULL,
  p_nature      TEXT    DEFAULT NULL,
  p_supplier_id UUID    DEFAULT NULL,
  p_search      TEXT    DEFAULT NULL,
  p_amount      NUMERIC DEFAULT NULL,
  p_order       TEXT    DEFAULT 'FECHA',
  p_focus       TEXT    DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0,
  p_tag_id      UUID    DEFAULT NULL,    -- [0127] only the rows of expenses with this tag
  p_sin_etiqueta BOOLEAN DEFAULT false,  -- [0127] only the rows of expenses WITHOUT a tag
  p_comprobante TEXT    DEFAULT NULL,    -- [0137] 'CON': rows of expenses with an invoice number or a file; 'SIN': rows of expenses with neither
  p_pay_from    DATE    DEFAULT NULL,    -- [0153] «Fecha pago» from: only rows paid / collected / done on or after it
  p_pay_to      DATE    DEFAULT NULL     -- [0153] «Fecha pago» to
) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_search TEXT := nullif(btrim(p_search), '');
  v_like   TEXT;
  v_amount NUMERIC := abs(p_amount);
  v_focus  TEXT := nullif(btrim(p_focus), '');
  v_mp     UUID;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'INVALID_LIMIT: 1 to 100'; END IF;
  IF p_offset IS NULL OR p_offset < 0 THEN RAISE EXCEPTION 'INVALID_OFFSET'; END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;
  IF p_pay_from IS NOT NULL AND p_pay_to IS NOT NULL AND p_pay_from > p_pay_to THEN RAISE EXCEPTION 'INVALID_RANGE: from after to'; END IF;   -- [0153]
  IF p_tipo IS NOT NULL AND p_tipo NOT IN ('INGRESO', 'EGRESO', 'TRANSFERENCIA') THEN RAISE EXCEPTION 'INVALID_TIPO'; END IF;
  IF p_estado IS NOT NULL AND p_estado NOT IN ('PENDIENTE', 'COMPLETADA', 'POR_REVISAR') THEN RAISE EXCEPTION 'INVALID_ESTADO'; END IF;
  IF p_nature IS NOT NULL AND p_nature NOT IN ('OPERATING', 'REINVESTMENT', 'INVESTMENT') THEN RAISE EXCEPTION 'INVALID_NATURE'; END IF;
  IF coalesce(p_order, 'FECHA') NOT IN ('FECHA', 'CARGA') THEN RAISE EXCEPTION 'INVALID_ORDER'; END IF;
  IF p_comprobante IS NOT NULL AND p_comprobante NOT IN ('CON', 'SIN') THEN RAISE EXCEPTION 'INVALID_COMPROBANTE'; END IF;
  IF length(v_search) > 100 OR length(v_focus) > 120 THEN RAISE EXCEPTION 'INVALID_SEARCH: too long'; END IF;
  v_like := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  SELECT id INTO v_mp FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE';

  RETURN (
  WITH cur AS MATERIALIZED (
    -- the current version of every purchase, by chain root (few rows: the chain is resolved once here)
    SELECT pu.id, purchase_chain_root(pu.id) AS root, pu.supplier_id, pu.expense_category_id, pu.nature::TEXT AS nature, pu.subcategory,
           pu.counterparty_name, pu.amount_total, pu.economic_date, pu.created_at, pu.supplier_invoice_number, pu.fiscal_document_id
      FROM purchases pu WHERE pu.is_current
  ), comp AS MATERIALIZED (
    -- [0137] the expenses (by root) with an invoice / receipt: the invoice number or a file (ERP upload or WhatsApp) of the version in
    -- force or of the original one — what the column «Factura / comprobante» shows
    SELECT c.root FROM cur c
     WHERE p_comprobante IS NOT NULL
       AND (nullif(btrim(c.supplier_invoice_number), '') IS NOT NULL
         OR EXISTS (SELECT 1 FROM purchases r WHERE r.id = c.root AND nullif(btrim(r.supplier_invoice_number), '') IS NOT NULL)
         OR EXISTS (SELECT 1 FROM purchase_attachment pa WHERE pa.purchase_id IN (c.id, c.root))
         OR EXISTS (SELECT 1 FROM document_link dl WHERE dl.target_kind = 'PURCHASE' AND dl.target_id IN (c.id::TEXT, c.root::TEXT)))
  ), lk AS MATERIALIZED (
    -- the expense / invoice an operation belongs to, from the recorded links only (first by link kind, then by root)
    SELECT DISTINCT ON (x.op) x.op, x.root FROM (
      SELECT c.paid_operation_id AS op, c.root, 1 AS prio FROM (SELECT p.paid_operation_id, cu.root FROM purchases p JOIN cur cu ON cu.id = p.id WHERE p.paid_operation_id IS NOT NULL) c
      UNION ALL SELECT ep.financial_operation_id, e.purchase_root_id, 2 FROM expense_payable_payment ep JOIN expense_payable e ON e.id = ep.payable_id
      UNION ALL SELECT a.financial_operation_id, a.purchase_root_id, 3 FROM purchase_payment_allocation a WHERE a.financial_operation_id IS NOT NULL
      UNION ALL SELECT ev.financial_operation_id, a.purchase_root_id, 4 FROM financial_instrument_event ev
                  JOIN purchase_payment_allocation a ON a.financial_instrument_id = ev.financial_instrument_id WHERE ev.financial_operation_id IS NOT NULL
      UNION ALL SELECT s.financial_operation_id, s.purchase_root_id, 5 FROM purchase_mp_settlement s WHERE s.financial_operation_id IS NOT NULL
    ) x ORDER BY x.op, x.prio, x.root
  ), rectif AS MATERIALIZED (
    -- [0165] owner 2026-12-17: what was undone is not a row (the list says «Rectificado»; the detail stays in the history) —
    -- a reversed payment of an expense and its reversal; a partner withdrawal / aporte annulled IN FULL and its compensations
    -- (a partial annulment keeps its rows: the money still moved). Balances are untouched: each pair nets to zero.
    SELECT r.payment_operation_id AS op FROM expense_payment_reversal r
    UNION ALL SELECT r.reversal_operation_id FROM expense_payment_reversal r
    UNION ALL SELECT x.financial_operation_id FROM management_event e
                JOIN management_event x ON x.id = e.id OR x.compensates_event_id = e.id
               WHERE e.compensates_event_id IS NULL AND e.financial_operation_id IS NOT NULL AND x.financial_operation_id IS NOT NULL
                 AND e.amount <= (SELECT coalesce(sum(c.amount), 0) FROM management_event c WHERE c.compensates_event_id = e.id)
    -- [0175] owner 2026-12-24: an annulled / rectified cash or bank collection (0108) is not a row — the collection and its reversal
    -- (the history stays in Cobros de pedidos; a rectified collection keeps its replacement, an ordinary collection row)
    UNION ALL SELECT o.id FROM collection_reversal cr
                JOIN financial_operation o ON o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections' AND o.source_entity_id = cr.collection_id::TEXT
    UNION ALL SELECT cr.reversal_operation_id FROM collection_reversal cr
    -- [0176] owner 2026-12-27: an annulled employee advance and its reversal; the discount of an annulled salary payment and its
    -- reversal (the payment itself is a reversed expense payment: [0165])
    UNION ALL SELECT d.financial_operation_id FROM employee_debt d JOIN employee_debt_annulment a ON a.debt_id = d.id WHERE d.financial_operation_id IS NOT NULL
    UNION ALL SELECT a.reversal_operation_id FROM employee_debt_annulment a WHERE a.reversal_operation_id IS NOT NULL
    UNION ALL SELECT p.discount_operation_id FROM employee_payroll p JOIN employee_payroll_annulment a ON a.payroll_id = p.id WHERE p.discount_operation_id IS NOT NULL
    UNION ALL SELECT a.reversal_operation_id FROM employee_payroll_annulment a WHERE a.reversal_operation_id IS NOT NULL
  ), ops AS MATERIALIZED (
    SELECT o.id, o.effective_date, o.created_at, o.operation_type::TEXT AS operation_type, o.external_ref, o.reason, o.source_entity_type,
           o.source_entity_id, c.kind, c.label, pa.total, pa.has_in, pa.has_out,
           CASE WHEN o.operation_type::TEXT = 'TRANSFER' OR (pa.has_in AND pa.has_out AND pa.total = 0) THEN 'TRANSFERENCIA'
                WHEN pa.total > 0 THEN 'INGRESO' ELSE 'EGRESO' END AS tipo,
           lk.root,
           CASE WHEN o.operation_type::TEXT = 'SUPPLIER_PAYMENT' THEN sp.id END AS payee,
           concat_ws(' ', sp.nombre, cl.nombre, pu.subcategory, pu.counterparty_name, ie.nm, al.nm) AS names
      FROM financial_operation o
     CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c
     CROSS JOIN LATERAL (SELECT sum(p.signed_amount) AS total, bool_or(p.signed_amount > 0) AS has_in, bool_or(p.signed_amount < 0) AS has_out
                           FROM financial_posting p WHERE p.financial_operation_id = o.id) pa
      LEFT JOIN lk ON lk.op = o.id
      LEFT JOIN suppliers sp ON o.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND sp.id::TEXT = o.source_entity_id
      LEFT JOIN collections co ON o.source_entity_type = 'collections' AND co.id::TEXT = o.source_entity_id
      LEFT JOIN clients cl ON cl.id = co.cliente_id
      LEFT JOIN LATERAL (SELECT x.subcategory, x.counterparty_name FROM purchases x WHERE x.paid_operation_id = o.id AND x.is_current LIMIT 1) pu ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', i.cheque_number, s2.nombre, c2.nombre), ' ') AS nm FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                           LEFT JOIN suppliers s2 ON s2.id = i.supplier_id LEFT JOIN clients c2 ON c2.id = i.cliente_id WHERE ev.financial_operation_id = o.id) ie ON true
      LEFT JOIN LATERAL (SELECT string_agg(DISTINCT concat_ws(' ', s3.nombre, r.supplier_invoice_number), ' ') AS nm FROM purchase_payment_allocation x
                           JOIN purchases r ON r.id = x.purchase_root_id LEFT JOIN suppliers s3 ON s3.id = r.supplier_id WHERE x.financial_operation_id = o.id) al ON true
     WHERE pa.total IS NOT NULL
       -- [0132] a CLASSIFIED Mercado Pago outflow: its provisional («pendiente de clasificar») and its release («salida clasificada») are
       -- bookkeeping that nets to zero (ADR-021) — only the classified operation (and its tax) is a movement of the list
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = o.id
                          AND EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.pending_id = mpo.id))
       AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution mpr WHERE mpr.reversal_operation_id = o.id)
       -- [0144] a payment date change is not a movement: the replaced payment and its reversal are not rows (the new payment is)
       AND NOT EXISTS (SELECT 1 FROM expense_payment_date_change dc WHERE dc.old_operation_id = o.id OR dc.reversal_operation_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM rectif x WHERE x.op = o.id)   -- [0165]
  ), pend_exp AS MATERIALIZED (
    SELECT e.payable_id, e.purchase_root_id, e.economic_date, e.concept, e.counterparty_name, e.category_name, e.pending, e.amount, e.paid, e.due_date,
           e.planned_date, e.created_at, e.created_by
      FROM fin_expense_payables e WHERE e.pending > 0
  ), pend_cuota AS MATERIALIZED (
    -- [0166] owner 2026-12-17: a pending expense paid in cuotas is one row per open cuota, on its due date (the plan's own rows,
    -- the rule of fin_payables_due, for the pending expenses only: the open cuotas always add up to what is open — a lower total is
    -- taken from the last cuotas, a later increase no cuota carries yet is its DIFERENCIA row)
    WITH it AS (
      SELECT e.purchase_root_id, e.pending, i.id AS item_id, i.seq, i.due_date, greatest(i.amount - payment_plan_item_covered(i.id), 0) AS item_open,
             max(i.seq) OVER (PARTITION BY i.purchase_root_id) AS n_items
        FROM pend_exp e JOIN payment_plan_item i ON i.purchase_root_id = e.purchase_root_id AND i.plan_version = payment_plan_current_version(e.purchase_root_id)
    ), tr AS (
      SELECT it.*, sum(item_open) OVER (PARTITION BY purchase_root_id) AS items_open,
             coalesce(sum(item_open) OVER (PARTITION BY purchase_root_id ORDER BY seq DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS open_after
        FROM it
    )
    SELECT t.purchase_root_id, t.item_id, t.seq, t.n_items, t.due_date,
           t.item_open - least(t.item_open, greatest(t.items_open - t.pending - t.open_after, 0)) AS amount,
           CASE WHEN t.n_items > 1 THEN 'CUOTA' ELSE 'PAGO' END AS row_kind
      FROM tr t WHERE t.item_open - least(t.item_open, greatest(t.items_open - t.pending - t.open_after, 0)) > 0
    UNION ALL
    SELECT DISTINCT t.purchase_root_id, NULL::BIGINT, NULL::INTEGER, NULL::INTEGER, NULL::DATE, t.pending - t.items_open, 'DIFERENCIA'
      FROM tr t WHERE t.pending - t.items_open > 0
  ), pend_inv AS MATERIALIZED (
    SELECT f.purchase_id, f.purchase_root_id, f.supplier_id, f.supplier_name, f.supplier_invoice_number, f.economic_date, f.amount_total, f.scheduled, f.debited,
           f.other_payments, f.amount_total - f.debited - f.other_payments AS unpaid, f.due_date, f.planned_date,
           (SELECT pu.created_at FROM purchases pu WHERE pu.id = f.purchase_root_id) AS created_at,
           (SELECT c.subcategory FROM cur c WHERE c.id = f.purchase_id) AS concept
      FROM fin_purchase_payment_status f WHERE f.amount_total - f.debited - f.other_payments > 0
  ), mp_pend AS MATERIALIZED (
    -- paid with Mercado Pago, its movement not linked yet (no settlement)
    SELECT l.purchase_root_id, l.mp_account_id, l.created_at, c.id AS purchase_id, c.economic_date, c.amount_total, c.subcategory, c.counterparty_name
      FROM purchase_mp_link l JOIN cur c ON c.root = l.purchase_root_id
     WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)
       AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = l.purchase_root_id)   -- [0142] annulled: not waiting
  ), u AS (
    SELECT 'OP:' || o.id AS row_key, 'OP' AS row_kind, o.effective_date AS d, o.created_at AS ca, o.tipo,
           CASE WHEN o.tipo = 'INGRESO' THEN o.total ELSE -abs(CASE WHEN o.tipo = 'TRANSFERENCIA' THEN (SELECT sum(p.signed_amount) FILTER (WHERE p.signed_amount > 0) FROM financial_posting p WHERE p.financial_operation_id = o.id) ELSE o.total END) END AS amount,
           'COMPLETADA' AS estado, NULL::TEXT AS concepto, o.label AS detalle,
           (SELECT array_agg(DISTINCT p.financial_account_id) FROM financial_posting p WHERE p.financial_operation_id = o.id) AS accounts,
           o.id AS op_id, NULL::UUID AS ref_uuid, NULL::BIGINT AS ref_id,
           concat_ws(' ', o.names, o.label, o.reason, o.external_ref) AS hay,
           o.root, coalesce(c.supplier_id, o.payee) AS supplier_id,
           -- [0133] a partner withdrawal: its socio is its subcategory (group «Retiros de socios»)
           coalesce(c.expense_category_id, (SELECT me.socio_category_id FROM management_event me WHERE me.financial_operation_id = o.id LIMIT 1)) AS category_id,
           c.nature, false AS informativo
      FROM ops o LEFT JOIN cur c ON c.root = o.root
    UNION ALL
    SELECT 'GASTO:' || e.payable_id, 'GASTO', e.economic_date, e.created_at, 'EGRESO', -e.pending, 'PENDIENTE', coalesce(e.concept, e.counterparty_name, 'Gasto a pagar'),
           'Gasto pendiente de pago' || CASE WHEN e.paid > 0 THEN ' (resto)' ELSE '' END, NULL::UUID[], NULL::BIGINT, e.payable_id, NULL::BIGINT,
           concat_ws(' ', e.concept, e.counterparty_name, e.category_name),
           e.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_exp e LEFT JOIN cur c ON c.root = e.purchase_root_id
     WHERE NOT EXISTS (SELECT 1 FROM pend_cuota q WHERE q.purchase_root_id = e.purchase_root_id)   -- [0166] in cuotas: its cuotas
    UNION ALL
    -- [0166] each open cuota of a pending expense paid in cuotas: its due date, what is open in it; ref_id = the cuota (payable by itself)
    SELECT 'GASTO:' || e.payable_id || ':' || coalesce(q.item_id::TEXT, 'DIF'), 'GASTO', coalesce(q.due_date, e.economic_date), e.created_at, 'EGRESO', -q.amount, 'PENDIENTE',
           coalesce(e.concept, e.counterparty_name, 'Gasto a pagar')
             || CASE q.row_kind WHEN 'CUOTA' THEN ' · Cuota ' || q.seq || '/' || q.n_items WHEN 'DIFERENCIA' THEN ' · diferencia sin cuota' ELSE '' END,
           CASE q.row_kind WHEN 'DIFERENCIA' THEN 'Aumento del total sin cuota asignada (Ajustar plan)' ELSE 'Cuota pendiente de pago' END,
           NULL::UUID[], NULL::BIGINT, e.payable_id, q.item_id,
           concat_ws(' ', e.concept, e.counterparty_name, e.category_name),
           e.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_cuota q JOIN pend_exp e ON e.purchase_root_id = q.purchase_root_id LEFT JOIN cur c ON c.root = e.purchase_root_id
    UNION ALL
    SELECT 'FACTURA:' || f.purchase_root_id, 'FACTURA', f.economic_date, f.created_at, 'EGRESO', -f.unpaid, 'PENDIENTE',
           coalesce(f.concept, f.supplier_name) || coalesce(' · Factura ' || f.supplier_invoice_number, ''),
           'Factura de proveedor pendiente' || CASE WHEN f.scheduled > 0 THEN ' · con cheques por debitar' ELSE '' END, NULL::UUID[], NULL::BIGINT, f.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', f.supplier_name, f.supplier_invoice_number, f.concept),
           f.purchase_root_id, f.supplier_id, c.expense_category_id, c.nature, false
      FROM pend_inv f LEFT JOIN cur c ON c.root = f.purchase_root_id
    UNION ALL
    SELECT 'CHEQUE:' || i.id, 'CHEQUE', coalesce(i.maturity_date, i.issued_date), i.created_at, 'EGRESO', -i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, ''),
           'Cheque propio por debitar', ARRAY[i.bank_account_id], NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, s.nombre), NULL::UUID, i.supplier_id, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN suppliers s ON s.id = i.supplier_id
     WHERE i.direction::TEXT = 'ISSUED' AND i.estado::TEXT = 'ISSUED'
       AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)
    UNION ALL
    SELECT 'CHEQUE_RECIBIDO:' || i.id, 'CHEQUE_RECIBIDO', coalesce(i.maturity_date, i.received_date), i.created_at, 'INGRESO', i.amount, 'PENDIENTE',
           CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || coalesce(' · ' || cl.nombre, ''),
           CASE i.estado::TEXT WHEN 'DEPOSITED' THEN 'Cheque recibido depositado, por acreditar' ELSE 'Cheque recibido en cartera' END,
           CASE WHEN i.bank_account_id IS NOT NULL THEN ARRAY[i.bank_account_id] END, NULL::BIGINT, i.id, NULL::BIGINT,
           concat_ws(' ', i.cheque_number, cl.nombre), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM financial_instrument i LEFT JOIN clients cl ON cl.id = i.cliente_id
     WHERE i.direction::TEXT = 'RECEIVED' AND i.estado::TEXT IN ('RECEIVED', 'DEPOSITED')
    UNION ALL
    SELECT 'TRANSFERENCIA:' || t.id, 'TRANSFERENCIA', t.effective_date, t.created_at, 'TRANSFERENCIA', -t.amount, 'PENDIENTE',
           fa.nombre || ' → ' || ta.nombre, 'Transferencia anticipada, esperando su movimiento', ARRAY[t.from_account_id, t.to_account_id], NULL::BIGINT, NULL::UUID, t.id,
           concat_ws(' ', fa.nombre, ta.nombre, t.reason), NULL::UUID, NULL::UUID, NULL::UUID, NULL::TEXT, false
      FROM fin_transfer_intent t JOIN financial_account fa ON fa.id = t.from_account_id JOIN financial_account ta ON ta.id = t.to_account_id
     WHERE t.status = 'PENDIENTE'
    UNION ALL
    SELECT 'MP_PENDIENTE:' || m.purchase_root_id, 'MP_PENDIENTE', m.economic_date, m.created_at, 'EGRESO', -m.amount_total, 'COMPLETADA',
           coalesce(m.subcategory, m.counterparty_name, 'Gasto pagado con Mercado Pago'), 'Pagado con Mercado Pago · falta vincular su movimiento',
           ARRAY[m.mp_account_id], NULL::BIGINT, m.purchase_root_id, NULL::BIGINT,
           concat_ws(' ', m.subcategory, m.counterparty_name), m.purchase_root_id, c.supplier_id, c.expense_category_id, c.nature, true
      FROM mp_pend m LEFT JOIN cur c ON c.root = m.purchase_root_id
  ), ud AS (
    -- [0144] backlog #8: the date of the row's expense (its current version); a row of no expense keeps its own date
    -- [0166] a cuota row is dated by its due date (not by the expense date)
    SELECT u.*, CASE WHEN u.row_kind = 'GASTO' AND u.row_key LIKE 'GASTO:%:%' THEN u.d
                     ELSE coalesce((SELECT c.economic_date FROM cur c WHERE c.root = u.root), u.d) END AS fd FROM u
  ), fl AS MATERIALIZED (
    SELECT * FROM ud u
     WHERE (v_focus IS NOT NULL AND (u.row_key = v_focus
              -- [0175] «Últimas modificaciones»: every row of one expense (COMPRA:<root>) / the row of one collection (COBRO:<collection id>)
              OR (v_focus LIKE 'COMPRA:%' AND u.root::TEXT = substr(v_focus, 8))
              OR (v_focus LIKE 'COBRO:%' AND u.row_key = (SELECT 'OP:' || o.id FROM financial_operation o
                                                           WHERE o.operation_type = 'COLLECTION' AND o.source_entity_type = 'collections'
                                                             AND o.source_entity_id = substr(v_focus, 7) LIMIT 1))))
        OR (v_focus IS NULL
            AND (p_from IS NULL OR u.fd >= p_from) AND (p_to IS NULL OR u.fd <= p_to)   -- [0144] by the expense date
            -- [0153] by the payment date: the movement date of a row that is paid / collected / done
            AND (p_pay_from IS NULL OR (u.estado = 'COMPLETADA' AND u.d >= p_pay_from)) AND (p_pay_to IS NULL OR (u.estado = 'COMPLETADA' AND u.d <= p_pay_to))
            AND (p_tipo IS NULL OR u.tipo = p_tipo)
            -- [0127] expense tag: rows linked to an expense (root) with that tag / with none
            AND (p_tag_id IS NULL OR EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root AND t.project_id = p_tag_id))
            AND (NOT coalesce(p_sin_etiqueta, false) OR (u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_tag t WHERE t.purchase_root_id = u.root)))
            -- [0137] invoice / receipt: rows linked to an expense (root) with one / without one (rows of no expense are never «sin comprobante»)
            AND (p_comprobante IS NULL
              OR (p_comprobante = 'CON' AND EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root))
              OR (p_comprobante = 'SIN' AND u.root IS NOT NULL AND NOT EXISTS (SELECT 1 FROM comp k WHERE k.root = u.root)))
            AND (p_estado IS NULL OR u.estado = p_estado
              -- Por revisar: what still needs a classification or its Mercado Pago movement (never money: a filter of the same rows)
              OR (p_estado = 'POR_REVISAR' AND (u.row_kind = 'MP_PENDIENTE'
                    OR EXISTS (SELECT 1 FROM ops o WHERE o.id = u.op_id AND o.kind = 'PENDIENTE_MP')
                    OR EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = u.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)))))
            AND (p_account_id IS NULL OR p_account_id = ANY (u.accounts))
            AND (NOT coalesce(p_sin_cuenta, false) OR u.accounts IS NULL)
            -- [0144] backlog #7: an invoice with several feed ingredients matches by any of them (feed_purchase_part)
            AND (p_category_id IS NULL OR u.category_id = p_category_id
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp WHERE fp.purchase_root_id = u.root AND fp.expense_category_id = p_category_id))
            AND (p_group_id IS NULL OR EXISTS (SELECT 1 FROM expense_category ec WHERE ec.id = u.category_id AND ec.group_id = p_group_id)
                 OR EXISTS (SELECT 1 FROM feed_purchase_part fp JOIN expense_category ec ON ec.id = fp.expense_category_id
                             WHERE fp.purchase_root_id = u.root AND ec.group_id = p_group_id))
            AND (p_nature IS NULL OR u.nature = p_nature)
            AND (p_supplier_id IS NULL OR u.supplier_id = p_supplier_id)
            AND ((v_search IS NULL AND v_amount IS NULL)
              OR (v_search IS NOT NULL AND (u.hay ILIKE v_like OR u.op_id::TEXT = v_search))
              OR (v_amount IS NOT NULL AND (abs(u.amount) = v_amount
                    OR (u.op_id IS NOT NULL AND EXISTS (SELECT 1 FROM financial_posting p WHERE p.financial_operation_id = u.op_id AND abs(p.signed_amount) = v_amount))))))
  ), page AS (
    SELECT * FROM fl
     ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN fl.ca END DESC NULLS LAST, fl.fd DESC NULLS LAST, fl.ca DESC NULLS LAST, fl.row_key DESC   -- [0144] fd
     LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM fl),
    -- the money of the filtered rows, each amount once (an informative Mercado Pago row is already its provisional outflow)
    'importe', (SELECT coalesce(sum(fl.amount) FILTER (WHERE NOT fl.informativo), 0) FROM fl),
    'rows', coalesce((SELECT jsonb_agg(r.j ORDER BY r.n) FROM (
      SELECT row_number() OVER (ORDER BY CASE WHEN coalesce(p_order, 'FECHA') = 'CARGA' THEN pg.ca END DESC NULLS LAST, pg.fd DESC NULLS LAST, pg.ca DESC NULLS LAST, pg.row_key DESC) AS n,
             jsonb_build_object(
               'row_key', pg.row_key, 'row_kind', pg.row_kind, 'date', pg.d, 'expense_date', pg.fd, 'created_at', pg.ca, 'tipo', pg.tipo, 'amount', pg.amount, 'informativo', pg.informativo,   -- [0144] expense_date; [0145] restored tipo / amount / informativo
               'estado', pg.estado,
               'concepto', coalesce(pg.concepto, (SELECT coalesce(
                   -- [0139] the bank debit of an own cheque / eCheq paid for an expense: «eCheq 035 · <expense>» (backlog #6, owner 2026-11-25)
                   (SELECT CASE WHEN o2.operation_type::TEXT = 'INSTRUMENT_DEBIT'
                                THEN coalesce((SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number || ' · ', '')
                                                 FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                                                WHERE ev.financial_operation_id = o2.id LIMIT 1), '')
                                ELSE '' END || coalesce(c.subcategory, c.counterparty_name) FROM cur c WHERE c.root = pg.root),
                   (SELECT CASE i.instrument_type::TEXT WHEN 'ECHEQ' THEN 'eCheq ' ELSE 'Cheque ' END || coalesce(i.cheque_number, '') || ' · ' || coalesce(s.nombre, cl.nombre, '')
                      FROM financial_instrument_event ev JOIN financial_instrument i ON i.id = ev.financial_instrument_id
                      LEFT JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN clients cl ON cl.id = i.cliente_id WHERE ev.financial_operation_id = o2.id LIMIT 1),
                   (SELECT 'Cobro · ' || cl.nombre FROM collections co JOIN clients cl ON cl.id = co.cliente_id
                     WHERE o2.source_entity_type = 'collections' AND co.id::TEXT = o2.source_entity_id),
                   (SELECT 'Pago a ' || s.nombre FROM suppliers s WHERE o2.operation_type::TEXT = 'SUPPLIER_PAYMENT' AND s.id::TEXT = o2.source_entity_id),
                   -- [0132] a Mercado Pago inflow says what it is (its movement kind and payment method; never the payer — 0097) and
                   -- its client when one is allocated
                   (SELECT CASE
                             WHEN m.movement_kind = 'yield' THEN 'Rendimiento MP'
                             WHEN coalesce(r.event_data->>'operation_type', '') IN ('money_transfer', 'account_fund')
                               OR coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'bank_transfer' THEN 'Transferencia recibida MP'
                             WHEN coalesce(r.event_data->>'PAYMENT_METHOD_TYPE', r.event_data->>'payment_type_id', '') = 'credit_card' THEN 'Cobro con tarjeta MP'
                             ELSE 'Cobro MP' END
                           || coalesce(' · ' || (SELECT string_agg(DISTINCT cl.nombre, ', ') FROM mp_client_allocation a JOIN clients cl ON cl.id = a.cliente_id
                                                  WHERE a.mp_financial_movement_id = m.id AND a.reversal_of_id IS NULL
                                                    AND NOT EXISTS (SELECT 1 FROM mp_client_allocation b WHERE b.reversal_of_id = a.id)), '')
                      FROM mp_financial_movement m JOIN mp_source_record r ON r.id = m.mp_source_record_id
                     WHERE o2.operation_type::TEXT = 'MP_SETTLEMENT'
                       AND m.id = CASE WHEN o2.source_entity_type = 'mp_financial_movement' AND o2.source_entity_id ~ '^[0-9]{1,18}$' THEN o2.source_entity_id::BIGINT
                                       ELSE (SELECT rc.mp_financial_movement_id FROM mp_reconciliation rc WHERE rc.financial_operation_id = o2.id ORDER BY rc.id LIMIT 1) END),
                   -- [0132] short concepts: never the internal reference text (ids, ADR notes, statement line numbers)
                   CASE WHEN o2.external_ref LIKE 'MP-PENDING:%' AND o2.effective_date < corte_clasificacion_mp() THEN 'Salida MP sin detalle (antes del corte)'   -- [0140]
                        WHEN o2.external_ref LIKE 'MP-PENDING:%' THEN 'Salida MP sin clasificar'
                        WHEN o2.external_ref LIKE 'MP-OUTFLOW-TAX:%' OR o2.reason ILIKE 'Impuesto débitos y créditos%' OR tax_is_debcred_mp(o2.external_ref)
                          THEN 'Imp. débitos y créditos' || CASE WHEN o2.external_ref LIKE 'MP%' OR o2.reason ILIKE '%Mercado Pago%' THEN ' MP' ELSE '' END
                        WHEN o2.operation_type::TEXT IN ('OWNER_WITHDRAWAL', 'OWNER_CONTRIBUTION') THEN c2.label   -- [0152] aporte
                        WHEN o2.reason ~ '→' THEN initcap(left(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 1))
                                                   || substr(btrim(substring(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', '') FROM '^([^(,]+)')), 2)
                        WHEN o2.reason IS NOT NULL AND o2.reason !~* '^(ADR-?\d|phase\d)'
                          THEN nullif(btrim(regexp_replace(split_part(regexp_replace(o2.reason, '^(Owner|Meta [A-Z])[^:]*:\s*', ''), ' — ', 1), '\s*\([^)]*\)\s*$', '')), '') END,
                   c2.label)
                   FROM financial_operation o2 CROSS JOIN LATERAL fin_movement_class(o2.operation_type::TEXT, o2.external_ref) c2 WHERE o2.id = pg.op_id)),
               'detalle', pg.detalle, 'operation_id', pg.op_id,
               -- [0175] the row's comment (its expense, else its operation) and, on a cobro row, its collection (corrected from the row)
               'comentario', (SELECT n.nota FROM operation_note n WHERE (pg.root IS NOT NULL AND n.purchase_root_id = pg.root)
                                OR (pg.root IS NULL AND pg.op_id IS NOT NULL AND n.operation_id = pg.op_id) LIMIT 1),
               'collection_id', (SELECT o3.source_entity_id FROM financial_operation o3
                                  WHERE o3.id = pg.op_id AND o3.source_entity_type = 'collections' AND o3.operation_type = 'COLLECTION'), 'ref_uuid', pg.ref_uuid, 'ref_id', pg.ref_id,
               -- [0132] the Mercado Pago SOURCE_ID of an outflow still to classify (the cell classifies it; the concept no longer carries it)
               'mp_source_id', (SELECT mpo.source_id FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = pg.op_id),
               -- [0133] a partner withdrawal (not a compensation): its socio can be set from the row
               'retiro', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'RETIRO' AND me.compensates_event_id IS NULL LIMIT 1),
               -- [0152] an aporte de socio (not a compensation): its socio can be set from the row, it can be annulled
               'aporte', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'APORTE' AND me.compensates_event_id IS NULL LIMIT 1),
               'purchase_root_id', pg.root, 'purchase_id', (SELECT c.id FROM cur c WHERE c.root = pg.root),
               -- [0165] a payment of this expense was reversed: the row says «Rectificado»
               'rectificado', (pg.root IS NOT NULL AND EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.purchase_root_id = pg.root)),
               'supplier_id', pg.supplier_id, 'supplier', (SELECT s.nombre FROM suppliers s WHERE s.id = pg.supplier_id),
               'category_id', pg.category_id, 'subcategory', (SELECT ec.nombre FROM expense_category ec WHERE ec.id = pg.category_id),
               'group_id', (SELECT ec.group_id FROM expense_category ec WHERE ec.id = pg.category_id),
               'category', (SELECT g.nombre FROM expense_category ec JOIN expense_category_group g ON g.id = ec.group_id WHERE ec.id = pg.category_id),
               'nature', pg.nature,
               'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('account_id', a.id, 'account_name', a.nombre, 'signed_amount',
                                  (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id))
                                  ORDER BY (SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id = a.id) NULLS FIRST, a.nombre)
                                FROM financial_account a WHERE a.id = ANY (pg.accounts)), '[]'::jsonb),
               'conciliacion', CASE WHEN pg.op_id IS NULL THEN NULL ELSE (
                   SELECT CASE WHEN count(*) FILTER (WHERE q.needs) = 0 THEN CASE WHEN EXISTS (SELECT 1 FROM mp_reconciliation rr WHERE rr.financial_operation_id = pg.op_id) THEN 'MERCADO_PAGO' END
                               WHEN count(*) FILTER (WHERE q.needs AND q.matched) >= count(*) FILTER (WHERE q.needs) THEN 'CONCILIADA' ELSE 'SIN_CONCILIAR' END
                     FROM (SELECT (cut.anchor_date IS NOT NULL AND p.effective_date > cut.anchor_date) OR sm.id IS NOT NULL AS needs, sm.id IS NOT NULL AS matched
                             FROM financial_posting p
                             LEFT JOIN LATERAL (SELECT al.value_date AS anchor_date FROM fin_statement_cutover c JOIN fin_statement_line al ON al.id = c.cutoff_statement_line_id
                                                 WHERE c.financial_account_id = p.financial_account_id AND c.superseded_at IS NULL) cut ON true
                             LEFT JOIN fin_statement_match sm ON sm.financial_posting_id = p.id AND sm.reversed_at IS NULL
                            WHERE p.financial_operation_id = pg.op_id AND p.financial_account_id IS DISTINCT FROM v_mp) q) END,
               'clasificacion', CASE
                   WHEN pg.row_kind = 'MP_PENDIENTE' THEN 'MP_SIN_VINCULAR'
                   WHEN pg.op_id IS NULL THEN NULL
                   -- [0140] before the cutover (01/12/2026) a pending Mercado Pago outflow is closed without detail: nothing to review
                   WHEN pg.d >= corte_clasificacion_mp() AND (SELECT c.kind FROM financial_operation o CROSS JOIN LATERAL fin_movement_class(o.operation_type::TEXT, o.external_ref) c WHERE o.id = pg.op_id) = 'PENDIENTE_MP' THEN 'MP_SIN_CLASIFICAR'
                   WHEN EXISTS (SELECT 1 FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current)) THEN 'GASTO_SIN_CLASIFICAR' END,
               'pending_class_id', CASE WHEN pg.op_id IS NOT NULL THEN (SELECT e.id FROM expense_pending_classification e WHERE e.payment_operation_id = pg.op_id
                                 AND NOT EXISTS (SELECT 1 FROM purchases pu WHERE pu.paid_operation_id = e.payment_operation_id AND pu.is_current) LIMIT 1) END,
               'pendiente', CASE pg.row_kind
                   -- [0166] a cuota row: what is open in THAT cuota, its due date and the cuota (item_id) it pays
                   WHEN 'GASTO' THEN (SELECT jsonb_build_object('total', e.amount, 'pagado', e.paid,
                                         'pendiente', CASE WHEN pg.row_key LIKE 'GASTO:%:%' THEN -pg.amount ELSE e.pending END,
                                         'vence', CASE WHEN pg.row_key LIKE 'GASTO:%:%' THEN pg.d ELSE e.due_date END, 'estimada', e.planned_date,
                                         'item_id', pg.ref_id) FROM pend_exp e WHERE e.payable_id = pg.ref_uuid)
                   WHEN 'FACTURA' THEN (SELECT jsonb_build_object('purchase_id', f.purchase_id, 'total', f.amount_total, 'pagado', f.debited + f.other_payments, 'cheques_por_debitar', f.scheduled,
                                         'sin_cubrir', f.amount_total - f.debited - f.other_payments - f.scheduled, 'pendiente', f.unpaid, 'vence', f.due_date, 'estimada', f.planned_date)
                                          FROM pend_inv f WHERE f.purchase_root_id = pg.ref_uuid) END
             ) AS j
        FROM page pg) r), '[]'::jsonb))
  );
END $$;

-- ── privileges: API entry points DEFINER, owner postgres, EXECUTE authenticated only ──
DO $p$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT unnest(ARRAY['public.employee_save(uuid,text,numeric,date)',
                               'public.employee_advance_register(uuid,date,numeric,uuid,text,character varying)',
                               'public.employee_eggs_register(uuid,date,numeric,numeric,text,character varying)',
                               'public.employee_debt_annul(bigint,text,character varying)',
                               'public.employee_payroll_pay(uuid,date,date,date,uuid,jsonb,jsonb,character varying)',
                               'public.employee_payroll_annul(bigint,text,character varying)']::regprocedure[]) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $p$;
