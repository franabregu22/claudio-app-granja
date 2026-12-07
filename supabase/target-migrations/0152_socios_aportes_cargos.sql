-- ============================================================================
-- TARGET V1 — 0152 SOCIOS: APORTES, MONTO MENSUAL Y SALDO + CARGO BANCARIO MANUAL (owner 2026-12-07)
--
--   Spec docs/superpowers/specs/2026-12-07-socios-aportes-design.md.
--   1. Aporte de socio — the mirror of a partner withdrawal: management_event APORTE + financial_operation OWNER_CONTRIBUTION with a
--      POSITIVE posting on the account (a compensation, negative). Never in the P&L (pnl_line_item keeps RETIRO / RESERVA_INTERNA only).
--      register_management_event (0096 body): APORTE handled like RETIRO, sign +, socio allowed on both.
--      register_owner_contribution(account, amount, date, reason, key, socio, statement_line, debcred) — ADMIN: the aporte and, given a
--      statement line (positive, same account, same amount, not matched), its reconciliation in the same transaction.
--      set_contribution_socio / annul_owner_contribution (refused while its line is reconciled: CONTRIBUTION_RECONCILED).
--      fin_movement_class: OWNER_CONTRIBUTION → ('OTRO', 'Aporte de socio'). fin_operation_list (0145 body): the concept of an aporte is
--      «Aporte de socio» and the row carries «aporte» {event_id, socio_id} like «retiro».
--   2. Cargo bancario manual (see section 2).
--   3. Monto mensual por socio y saldo acumulado (see section 3).
--   4. Aporte desde un ingreso de Mercado Pago (see section 4).
--   New enum values are compared as text everywhere in this file: Postgres refuses to use them in the transaction that adds them.
-- ============================================================================

ALTER TYPE financial_operation_type ADD VALUE 'OWNER_CONTRIBUTION';
ALTER TYPE management_event_type ADD VALUE 'APORTE';

-- ── 1. Aporte de socio ──────────────────────────────────────────────────────
ALTER TABLE management_event DROP CONSTRAINT chk_management_event_treasury;
ALTER TABLE management_event ADD CONSTRAINT chk_management_event_treasury CHECK (
  (event_type::TEXT IN ('RETIRO', 'APORTE') AND financial_account_id IS NOT NULL AND financial_operation_id IS NOT NULL)
  OR (event_type::TEXT = 'RESERVA_INTERNA' AND financial_account_id IS NULL AND financial_operation_id IS NULL));

-- (0096 body; [0152] APORTE like RETIRO with sign +, socio allowed on both)
CREATE OR REPLACE FUNCTION register_management_event(
  p_event_type           management_event_type,
  p_effective_date       DATE,
  p_amount               NUMERIC,
  p_idempotency_key      VARCHAR,
  p_reason               TEXT,
  p_financial_account_id UUID DEFAULT NULL,
  p_compensates_event_id UUID DEFAULT NULL,
  p_socio_category_id    UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid          UUID := auth.uid();
  v_event_id     UUID := gen_random_uuid();
  v_original     management_event;
  v_compensated  NUMERIC(15,2);
  v_account      UUID := p_financial_account_id;
  v_operation_id BIGINT := NULL;
  v_type         TEXT := p_event_type::TEXT;
  v_treasury     BOOLEAN := p_event_type::TEXT IN ('RETIRO', 'APORTE');   -- [0152] APORTE moves money like RETIRO
  v_sign         INTEGER := CASE WHEN p_event_type::TEXT = 'APORTE' THEN 1 ELSE -1 END;   -- [0152] an aporte comes in
  v_socio        UUID := p_socio_category_id;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_event_type IS NULL THEN
    RAISE EXCEPTION 'INVALID_EVENT_TYPE';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) = 0 OR length(p_idempotency_key) > 95 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 95 characters required';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'REASON_REQUIRED: a management decision must be explained';
  END IF;
  IF EXISTS (SELECT 1 FROM management_event WHERE idempotency_key = p_idempotency_key) THEN
    RAISE EXCEPTION 'DUPLICATE_MANAGEMENT_EVENT';
  END IF;
  -- the socio is a RETIRO / APORTE dimension only, one of the OWNER_WITHDRAWAL subcategories
  IF v_socio IS NOT NULL THEN
    IF NOT v_treasury THEN
      RAISE EXCEPTION 'SOCIO_NOT_ALLOWED: only a Retiro or an Aporte de socios carries a socio';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
                    WHERE c.id = v_socio AND g.kind = 'OWNER_WITHDRAWAL') THEN
      RAISE EXCEPTION 'INVALID_SOCIO: not a Retiro de socios subcategory';
    END IF;
  END IF;

  IF p_compensates_event_id IS NOT NULL THEN
    SELECT * INTO v_original FROM management_event WHERE id = p_compensates_event_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'EVENT_NOT_FOUND';
    END IF;
    IF v_original.compensates_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_COMPENSATION_TARGET: a compensation cannot itself be compensated';
    END IF;
    IF v_original.event_type::TEXT <> v_type THEN
      RAISE EXCEPTION 'COMPENSATION_TYPE_MISMATCH';
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_compensated
      FROM management_event WHERE compensates_event_id = p_compensates_event_id;
    IF v_compensated + p_amount > v_original.amount THEN
      RAISE EXCEPTION 'COMPENSATION_EXCEEDS_ORIGINAL: compensating % exceeds the outstanding % of the original',
        p_amount, v_original.amount - v_compensated;
    END IF;
    IF v_treasury THEN
      IF v_account IS NULL THEN
        v_account := v_original.financial_account_id;
      ELSIF v_account <> v_original.financial_account_id THEN
        RAISE EXCEPTION 'ACCOUNT_MISMATCH: a compensation moves money on the original account';
      END IF;
    END IF;
    v_socio := coalesce(v_socio, v_original.socio_category_id);   -- a compensation belongs to the same socio
    v_sign := -v_sign;
  END IF;

  IF v_treasury AND v_account IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_REQUIRED: a % moves money on a financial account', v_type;
  END IF;
  IF v_type = 'RESERVA_INTERNA' AND v_account IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_NOT_ALLOWED: a RESERVA_INTERNA moves no money';
  END IF;

  PERFORM assert_period_open(p_effective_date);

  IF v_treasury THEN
    BEGIN
      INSERT INTO financial_operation (operation_type, effective_date, external_ref,
                                       source_entity_type, source_entity_id, reason, created_by)
      VALUES ((CASE v_type WHEN 'APORTE' THEN 'OWNER_CONTRIBUTION' ELSE 'OWNER_WITHDRAWAL' END)::financial_operation_type,
              p_effective_date, 'MGMT:' || p_idempotency_key, 'management_event', v_event_id::TEXT, p_reason, v_uid)
      RETURNING id INTO v_operation_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'DUPLICATE_MANAGEMENT_EVENT';
    END;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount,
                                   effective_date, created_by)
    VALUES (v_operation_id, v_account, v_sign * p_amount, p_effective_date, v_uid);
  END IF;

  BEGIN
    INSERT INTO management_event (id, event_type, effective_date, amount, compensates_event_id,
                                  financial_account_id, financial_operation_id, idempotency_key,
                                  reason, created_by, socio_category_id)
    VALUES (v_event_id, p_event_type, p_effective_date, p_amount, p_compensates_event_id,
            v_account, v_operation_id, p_idempotency_key, p_reason, v_uid, v_socio);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'DUPLICATE_MANAGEMENT_EVENT';
  END;

  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('management_event', v_event_id::TEXT,
          CASE WHEN p_compensates_event_id IS NULL THEN 'CREATE' ELSE 'COMPENSATE' END,
          jsonb_build_object('event_type', p_event_type, 'effective_date', p_effective_date,
                             'amount', p_amount, 'compensates_event_id', p_compensates_event_id,
                             'financial_account_id', v_account, 'financial_operation_id', v_operation_id,
                             'socio_category_id', v_socio),
          p_reason, v_uid);

  RETURN jsonb_build_object('management_event_id', v_event_id, 'financial_operation_id', v_operation_id);
END;
$$;
ALTER  FUNCTION register_management_event(management_event_type, DATE, NUMERIC, VARCHAR, TEXT, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL     ON FUNCTION register_management_event(management_event_type, DATE, NUMERIC, VARCHAR, TEXT, UUID, UUID, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION register_management_event(management_event_type, DATE, NUMERIC, VARCHAR, TEXT, UUID, UUID, UUID) TO authenticated;

-- register_owner_contribution: the aporte (+ its reconciliation when a statement line is given, + its debits / credits tax)
CREATE FUNCTION register_owner_contribution(
  p_account_id        UUID,
  p_amount            NUMERIC,
  p_date              DATE,
  p_reason            TEXT,
  p_idempotency_key   VARCHAR,
  p_socio_category_id UUID    DEFAULT NULL,
  p_statement_line_id BIGINT  DEFAULT NULL,
  p_debcred_amount    NUMERIC DEFAULT NULL
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ev    management_event;
  v_line  fin_statement_line;
  v_res   JSONB;
  v_op    BIGINT;
  v_post  BIGINT;
  v_match BIGINT;
  v_tax   BIGINT;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_debcred_amount IS NOT NULL AND p_debcred_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_DEBCRED_AMOUNT';
  END IF;
  -- replay: the same key returns what it created
  SELECT * INTO v_ev FROM management_event WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_ev.event_type::TEXT <> 'APORTE' OR v_ev.amount <> p_amount OR v_ev.financial_account_id <> p_account_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key belongs to another movement';
    END IF;
    SELECT id INTO v_post FROM financial_posting WHERE financial_operation_id = v_ev.financial_operation_id ORDER BY id LIMIT 1;
    RETURN jsonb_build_object('event_id', v_ev.id, 'financial_operation_id', v_ev.financial_operation_id, 'posting_id', v_post,
      'match_id', (SELECT m.id FROM fin_statement_match m WHERE m.financial_posting_id = v_post AND m.reversed_at IS NULL),
      'debcred_operation_id', (SELECT mc.financial_operation_id FROM fin_manual_bank_charge mc WHERE mc.related_operation_id = v_ev.financial_operation_id AND mc.kind = 'DEBCRED' LIMIT 1),
      'replayed', true);
  END IF;

  IF p_statement_line_id IS NOT NULL THEN
    SELECT * INTO v_line FROM fin_statement_line WHERE id = p_statement_line_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'LINE_NOT_FOUND'; END IF;
    IF v_line.financial_account_id <> p_account_id THEN RAISE EXCEPTION 'LINE_NOT_IN_ACCOUNT: the line is of another account'; END IF;
    IF v_line.signed_amount <= 0 THEN RAISE EXCEPTION 'LINE_NOT_CREDIT: an aporte is money coming in'; END IF;
    IF v_line.signed_amount <> p_amount THEN
      RAISE EXCEPTION 'LINE_AMOUNT_MISMATCH: the line is % and the aporte %', v_line.signed_amount, p_amount;
    END IF;
    IF EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = v_line.id AND m.reversed_at IS NULL) THEN
      RAISE EXCEPTION 'LINE_ALREADY_MATCHED';
    END IF;
    IF p_date <> v_line.value_date THEN
      RAISE EXCEPTION 'LINE_DATE_MISMATCH: the aporte takes the date of its line (%)', v_line.value_date;
    END IF;
  END IF;

  v_res := register_management_event('APORTE'::TEXT::management_event_type, p_date, p_amount, p_idempotency_key, p_reason,
                                     p_account_id, NULL, p_socio_category_id);
  v_op := (v_res ->> 'financial_operation_id')::BIGINT;
  SELECT id INTO v_post FROM financial_posting WHERE financial_operation_id = v_op;

  IF p_statement_line_id IS NOT NULL THEN
    v_res := fin_match_statement_line(p_statement_line_id, v_post, 'Aporte de socio: ' || p_reason);
    v_match := (v_res ->> 'match_id')::BIGINT;
  END IF;
  IF p_debcred_amount IS NOT NULL THEN
    v_res := register_bank_charge(p_account_id, 'DEBCRED', p_debcred_amount, p_date, 'Impuesto débitos y créditos del aporte: ' || p_reason,
                                  v_op, p_idempotency_key || ':IDC');
    v_tax := (v_res ->> 'financial_operation_id')::BIGINT;
  END IF;

  RETURN jsonb_build_object('event_id', (SELECT id FROM management_event WHERE idempotency_key = p_idempotency_key),
    'financial_operation_id', v_op, 'posting_id', v_post, 'match_id', v_match, 'debcred_operation_id', v_tax, 'replayed', false);
END $$;

-- set_contribution_socio: the socio of an aporte (0133 set_withdrawal_socio for APORTE)
CREATE FUNCTION set_contribution_socio(p_operation_id BIGINT, p_socio_category_id UUID, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_ev  management_event;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  SELECT * INTO v_ev FROM management_event
   WHERE financial_operation_id = p_operation_id AND event_type::TEXT = 'APORTE' AND compensates_event_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONTRIBUTION_NOT_FOUND: the operation is not an aporte de socio';
  END IF;
  IF p_socio_category_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
        WHERE c.id = p_socio_category_id AND g.kind = 'OWNER_WITHDRAWAL') THEN
    RAISE EXCEPTION 'INVALID_SOCIO: not a Retiro de socios subcategory';
  END IF;
  IF v_ev.socio_category_id IS NOT DISTINCT FROM p_socio_category_id THEN
    RETURN jsonb_build_object('event_id', v_ev.id, 'socio_id', p_socio_category_id, 'changed', false);
  END IF;
  PERFORM assert_period_open(v_ev.effective_date);
  UPDATE management_event SET socio_category_id = p_socio_category_id
   WHERE id = v_ev.id OR compensates_event_id = v_ev.id;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('management_event', v_ev.id::TEXT, 'SET_CONTRIBUTION_SOCIO',
          jsonb_build_object('socio_category_id', v_ev.socio_category_id), jsonb_build_object('socio_category_id', p_socio_category_id),
          coalesce(nullif(btrim(p_reason), ''), 'Socio del aporte'), v_uid);
  RETURN jsonb_build_object('event_id', v_ev.id, 'socio_id', p_socio_category_id, 'changed', true);
END $$;

-- annul_owner_contribution: the whole outstanding aporte back out of the account (compensation), never while it is reconciled
CREATE FUNCTION annul_owner_contribution(p_event_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ev   management_event;
  v_left NUMERIC;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  SELECT * INTO v_ev FROM management_event WHERE id = p_event_id AND event_type::TEXT = 'APORTE' AND compensates_event_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTRIBUTION_NOT_FOUND'; END IF;
  -- an aporte that came in through Mercado Pago is that payment: the money is in the account (section 4)
  IF EXISTS (SELECT 1 FROM mp_inbound_contribution WHERE management_event_id = v_ev.id) THEN
    RAISE EXCEPTION 'CONTRIBUTION_FROM_MP: el aporte es un ingreso de Mercado Pago; cambiá el socio si hace falta';
  END IF;
  IF EXISTS (SELECT 1 FROM financial_posting p JOIN fin_statement_match m ON m.financial_posting_id = p.id AND m.reversed_at IS NULL
              WHERE p.financial_operation_id = v_ev.financial_operation_id) THEN
    RAISE EXCEPTION 'CONTRIBUTION_RECONCILED: revertí primero la conciliación de la línea del extracto';
  END IF;
  v_left := v_ev.amount - (SELECT coalesce(sum(amount), 0) FROM management_event WHERE compensates_event_id = v_ev.id);
  IF v_left <= 0 THEN RAISE EXCEPTION 'CONTRIBUTION_ALREADY_ANNULLED'; END IF;
  RETURN register_management_event('APORTE'::TEXT::management_event_type, v_ev.effective_date, v_left, 'ANUL:' || v_ev.id::TEXT,
                                   coalesce(nullif(btrim(p_reason), ''), 'Aporte anulado'), v_ev.financial_account_id, v_ev.id, NULL);
END $$;

DO $$ DECLARE f TEXT; BEGIN
  FOREACH f IN ARRAY ARRAY['register_owner_contribution(uuid,numeric,date,text,varchar,uuid,bigint,numeric)',
                           'set_contribution_socio(bigint,uuid,text)', 'annul_owner_contribution(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

-- fin_movement_class (0140 body; [0152] the aporte label)
CREATE OR REPLACE FUNCTION fin_movement_class(p_type TEXT, p_ref TEXT, OUT kind TEXT, OUT label TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'CARGO'   -- [0152] manual fee
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'PAGO'
      WHEN p_ref LIKE 'MP-PENDING%' THEN 'PENDIENTE_MP'
      WHEN p_type = 'TRANSFER' THEN 'TRANSFERENCIA'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'OTRO'
      WHEN p_type IN ('COLLECTION', 'MP_SETTLEMENT', 'CHEQUE_CLEAR') THEN 'COBRO'
      WHEN p_type IN ('SUPPLIER_PAYMENT', 'PURCHASE_PAYMENT', 'FREIGHT_PAYMENT', 'INSTRUMENT_DEBIT', 'FISCAL_PAYMENT') THEN 'PAGO'
      WHEN p_type IN ('BANK_TAX', 'FEE') OR p_ref LIKE 'MP-OUTFLOW-TAX:%' OR (p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%') THEN 'CARGO'
      ELSE 'OTRO'
    END,
    CASE
      WHEN p_ref LIKE 'PURCHASE-PAY:STMT-LINE:%' OR p_ref LIKE 'PURCHASE-PAY:MANUAL-CHARGE:%' THEN 'Cargo bancario'   -- [0152]
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'EXPENSE-PAYMENT-REVERSAL:%' THEN 'Reversión de pago'
      WHEN p_ref LIKE 'MP-PENDING-RELEASE:%' THEN 'Clasificación de salida'
      WHEN p_ref LIKE 'MP-PENDING:%' THEN 'Pendiente de clasificar'
      WHEN p_ref LIKE 'EXPENSE-PENDING:%' THEN 'Gasto (sin clasificar al registrarse)'
      WHEN p_ref LIKE 'MP-INBOUND-RECLASS:%' THEN 'Reclasificación de entrada Mercado Pago'
      WHEN p_ref LIKE 'MP-OUTFLOW-TAX:%' THEN 'Impuesto Débitos/Créditos (Mercado Pago)'
      WHEN p_type = 'ADJUSTMENT' AND p_ref LIKE 'MP:%' THEN 'Impuesto de Mercado Pago'
      WHEN p_ref LIKE 'COLLECTION-CORRECTION%' THEN 'Corrección de cobro'
      WHEN p_ref LIKE 'PHASE31-OPENING%' THEN 'Saldo inicial'
      WHEN p_ref LIKE 'CASH-OPENING:%' THEN 'Saldo inicial (conteo de caja)'   -- [0140]
      WHEN p_ref LIKE 'MP-HIST-OPENING-NEUTRALIZATION:%' THEN 'Neutralización de saldo inicial'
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

-- fin_operation_list (0145 body; [0152] marks the two changes)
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
  p_comprobante TEXT    DEFAULT NULL     -- [0137] 'CON': rows of expenses with an invoice number or a file; 'SIN': rows of expenses with neither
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
  ), pend_exp AS MATERIALIZED (
    SELECT e.payable_id, e.purchase_root_id, e.economic_date, e.concept, e.counterparty_name, e.category_name, e.pending, e.amount, e.paid, e.due_date,
           e.planned_date, e.created_at, e.created_by
      FROM fin_expense_payables e WHERE e.pending > 0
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
    SELECT u.*, coalesce((SELECT c.economic_date FROM cur c WHERE c.root = u.root), u.d) AS fd FROM u
  ), fl AS MATERIALIZED (
    SELECT * FROM ud u
     WHERE (v_focus IS NOT NULL AND u.row_key = v_focus)
        OR (v_focus IS NULL
            AND (p_from IS NULL OR u.fd >= p_from) AND (p_to IS NULL OR u.fd <= p_to)   -- [0144] by the expense date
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
               'detalle', pg.detalle, 'operation_id', pg.op_id, 'ref_uuid', pg.ref_uuid, 'ref_id', pg.ref_id,
               -- [0132] the Mercado Pago SOURCE_ID of an outflow still to classify (the cell classifies it; the concept no longer carries it)
               'mp_source_id', (SELECT mpo.source_id FROM mp_pending_outflow mpo WHERE mpo.provisional_operation_id = pg.op_id),
               -- [0133] a partner withdrawal (not a compensation): its socio can be set from the row
               'retiro', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'RETIRO' AND me.compensates_event_id IS NULL LIMIT 1),
               -- [0152] an aporte de socio (not a compensation): its socio can be set from the row, it can be annulled
               'aporte', (SELECT jsonb_build_object('event_id', me.id, 'socio_id', me.socio_category_id) FROM management_event me
                           WHERE me.financial_operation_id = pg.op_id AND me.event_type::TEXT = 'APORTE' AND me.compensates_event_id IS NULL LIMIT 1),
               'purchase_root_id', pg.root, 'purchase_id', (SELECT c.id FROM cur c WHERE c.root = pg.root),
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
                   WHEN 'GASTO' THEN (SELECT jsonb_build_object('total', e.amount, 'pagado', e.paid, 'pendiente', e.pending, 'vence', e.due_date, 'estimada', e.planned_date) FROM pend_exp e WHERE e.payable_id = pg.ref_uuid)
                   WHEN 'FACTURA' THEN (SELECT jsonb_build_object('purchase_id', f.purchase_id, 'total', f.amount_total, 'pagado', f.debited + f.other_payments, 'cheques_por_debitar', f.scheduled,
                                         'sin_cubrir', f.amount_total - f.debited - f.other_payments - f.scheduled, 'pendiente', f.unpaid, 'vence', f.due_date, 'estimada', f.planned_date)
                                          FROM pend_inv f WHERE f.purchase_root_id = pg.ref_uuid) END
             ) AS j
        FROM page pg) r), '[]'::jsonb))
  );
END $$;

-- pnl_line_item (0146 body; [0152] marks the filter)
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
         pu.economic_date, -pu.amount_total,
         'purchases', pu.id::TEXT, pu.expense_category_id, pu.nature, pu.project_id,
         coalesce(pu.subcategory, ec.nombre)::TEXT
    FROM purchases pu
    JOIN expense_category ec ON ec.id = pu.expense_category_id
   WHERE pu.is_current AND NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = purchase_chain_root(pu.id))
     -- [0126] feed ingredients and feed freight are stock, not expense, from feed_cost_start()
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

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
     AND NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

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
   WHERE NOT ((ec.feed_ingredient_id IS NOT NULL OR ec.is_feed_freight) AND pu.economic_date >= feed_cost_start())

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
  -- [0143] the IVA included in what was invoiced to consumidor final (Factura B issued): the sales are recorded WITH IVA, so the
  -- invoiced part's IVA leaves the net sales (owner 2026-11-26). Only issued Facturas B; on the invoice date.
  SELECT 'VENTAS_NETAS', d.document_date, -sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA de ventas facturadas (Factura B' || coalesce(' ' || d.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'INVOICE_B'
   GROUP BY d.id, d.document_date, d.external_number

  UNION ALL
  -- [0146] a credit note of a Factura B gives back its IVA to the net sales, on the credit note's date (the inverse of the line above)
  SELECT 'VENTAS_NETAS', d.document_date, sum(c.tax_amount),
         'fiscal_document', d.id::TEXT, NULL::UUID, NULL::purchase_nature, NULL::UUID,
         ('IVA devuelto por nota de crédito' || coalesce(' ' || d.external_number, '') || ' (Factura B' || coalesce(' ' || o.external_number, '') || ')')::TEXT
    FROM fiscal_document d
    JOIN fiscal_document o ON o.id = d.cancels_document_id AND o.document_type = 'INVOICE_B'
    JOIN fiscal_document_component c ON c.fiscal_document_id = d.id AND c.tax_kind = 'IVA'
   WHERE d.direction = 'DEBITO' AND d.document_type = 'CREDIT_NOTE'
   GROUP BY d.id, d.document_date, d.external_number, o.external_number
) u
WHERE (SELECT current_app_role()) = 'ADMIN';

-- ── 2. Cargo bancario manual ────────────────────────────────────────────────
--   The debits / credits tax, a bank fee or the IVA of a fee, registered by hand the day it happens so the balance shows it before the
--   statement arrives. DEBCRED → register_bank_tax (DEBITOS_CREDITOS, never in the P&L); IVA → fin_statement_bank_iva (no fiscal
--   credit); FEE → an expense paid from the account in the category of the account's BANK_FEE rule (in the P&L, like a booked fee).
--   When the statement line arrives, fin_statement_charge_proposal says RECORDED (now also for BANK_FEE) and the line is only matched.
CREATE TABLE fin_manual_bank_charge (
  id                     BIGSERIAL PRIMARY KEY,
  financial_operation_id BIGINT        NOT NULL UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  financial_account_id   UUID          NOT NULL REFERENCES financial_account(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind                   TEXT          NOT NULL CHECK (kind IN ('DEBCRED', 'FEE', 'IVA')),
  amount                 NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  purchase_id            UUID          REFERENCES purchases(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  related_operation_id   BIGINT        REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  idempotency_key        VARCHAR(120)  NOT NULL UNIQUE,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by             UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT chk_fmbc_purchase CHECK ((kind = 'FEE') = (purchase_id IS NOT NULL))
);
CREATE INDEX idx_fmbc_account ON fin_manual_bank_charge (financial_account_id, kind);
CREATE TRIGGER trg_fin_manual_bank_charge_immutable BEFORE UPDATE OR DELETE ON fin_manual_bank_charge FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE fin_manual_bank_charge ENABLE ROW LEVEL SECURITY;
ALTER TABLE fin_manual_bank_charge OWNER TO postgres;
REVOKE ALL ON TABLE fin_manual_bank_charge FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE fin_manual_bank_charge_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE fin_manual_bank_charge TO authenticated;
CREATE POLICY fin_manual_bank_charge_admin_select ON fin_manual_bank_charge FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE FUNCTION register_bank_charge(
  p_account_id           UUID,
  p_kind                 TEXT,
  p_amount               NUMERIC,
  p_date                 DATE,
  p_reason               TEXT,
  p_related_operation_id BIGINT,
  p_idempotency_key      VARCHAR
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_row   fin_manual_bank_charge;
  v_acc   financial_account;
  v_rule  RECORD;
  v_res   JSONB;
  v_op    BIGINT;
  v_purch UUID;
  v_why   TEXT := nullif(btrim(p_reason), '');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('DEBCRED', 'FEE', 'IVA') THEN RAISE EXCEPTION 'INVALID_KIND: DEBCRED, FEE or IVA'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;
  IF p_date IS NULL THEN RAISE EXCEPTION 'INVALID_DATE'; END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 1 AND 70 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY: 1 to 70 characters required';
  END IF;
  SELECT * INTO v_row FROM fin_manual_bank_charge WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_row.financial_account_id <> p_account_id OR v_row.kind <> p_kind OR v_row.amount <> p_amount THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: the key belongs to another charge';
    END IF;
    RETURN jsonb_build_object('financial_operation_id', v_row.financial_operation_id, 'purchase_id', v_row.purchase_id, 'replayed', true);
  END IF;
  SELECT * INTO v_acc FROM financial_account WHERE id = p_account_id AND activo;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
  IF v_acc.nombre = 'Mercado Pago' AND v_acc.account_type::TEXT = 'EXTERNAL_SERVICE' THEN
    RAISE EXCEPTION 'MP_ACCOUNT_NOT_ALLOWED: Mercado Pago charges come with its movements';
  END IF;
  PERFORM assert_period_open(p_date);

  IF p_kind = 'DEBCRED' THEN
    v_why := coalesce(v_why, 'Impuesto débitos y créditos');
    -- register_bank_tax relates a tax only to a transfer; any other relation (an aporte) is kept in fin_manual_bank_charge
    v_res := register_bank_tax(p_account_id, p_amount, p_date, 'DEBITOS_CREDITOS'::TEXT::tax_kind, 'MANUAL-CHARGE:' || p_idempotency_key,
                               (SELECT o.id FROM financial_operation o WHERE o.id = p_related_operation_id AND o.operation_type::TEXT = 'TRANSFER'), v_why);
    v_op := (v_res ->> 'financial_operation_id')::BIGINT;
  ELSIF p_kind = 'IVA' THEN
    v_why := coalesce(v_why, 'IVA de comisión bancaria');
    v_op := fin_statement_bank_iva(p_account_id, p_amount, p_date, 'MANUAL-CHARGE:' || p_idempotency_key, v_why);
  ELSE
    SELECT r.expense_category_id, r.label INTO v_rule
      FROM fin_statement_charge_rule r JOIN fin_statement_account_config cfg ON cfg.format_code = r.format_code AND cfg.activo
     WHERE cfg.financial_account_id = p_account_id AND r.activo AND r.kind = 'BANK_FEE' AND r.expense_category_id IS NOT NULL
     ORDER BY r.id LIMIT 1;
    IF v_rule.expense_category_id IS NULL OR NOT EXISTS (SELECT 1 FROM expense_category c WHERE c.id = v_rule.expense_category_id AND c.activo) THEN
      RAISE EXCEPTION 'FEE_CATEGORY_MISSING: the account has no active bank fee rule with a category';
    END IF;
    v_why := coalesce(v_why, 'Comisión bancaria');
    v_res := register_casual_purchase(p_date, p_amount, p_amount, v_rule.expense_category_id, left(v_why, 100), 'OPERATING', p_account_id,
                                      'TRANSFER', 'MANUAL-CHARGE:' || p_idempotency_key, v_acc.nombre, '[]'::jsonb, '[]'::jsonb,
                                      NULL, NULL, NULL, NULL, v_why);
    v_op    := (v_res ->> 'payment_operation_id')::BIGINT;
    v_purch := (v_res ->> 'purchase_id')::UUID;
  END IF;

  INSERT INTO fin_manual_bank_charge (financial_operation_id, financial_account_id, kind, amount, purchase_id, related_operation_id, idempotency_key, created_by)
  VALUES (v_op, p_account_id, p_kind, p_amount, v_purch, p_related_operation_id, p_idempotency_key, v_uid);
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('financial_operation', v_op::TEXT, 'REGISTER_MANUAL_BANK_CHARGE',
          jsonb_build_object('kind', p_kind, 'account_id', p_account_id, 'amount', p_amount, 'date', p_date, 'purchase_id', v_purch,
                             'related_operation_id', p_related_operation_id), v_why, v_uid);
  RETURN jsonb_build_object('financial_operation_id', v_op, 'purchase_id', v_purch, 'replayed', false);
END $$;
ALTER  FUNCTION register_bank_charge(UUID, TEXT, NUMERIC, DATE, TEXT, BIGINT, VARCHAR) OWNER TO postgres;
REVOKE ALL     ON FUNCTION register_bank_charge(UUID, TEXT, NUMERIC, DATE, TEXT, BIGINT, VARCHAR) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION register_bank_charge(UUID, TEXT, NUMERIC, DATE, TEXT, BIGINT, VARCHAR) TO authenticated;

-- fin_statement_recorded_charges (0116 body; [0152] + manual fees)
CREATE OR REPLACE FUNCTION fin_statement_recorded_charges(p_line_id BIGINT, p_kind TEXT) RETURNS SETOF BIGINT
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT x.id FROM (
    SELECT p.id, p.effective_date
      FROM fin_statement_line l
      JOIN bank_tax_charge t ON t.financial_account_id = l.financial_account_id
                            AND t.tax_kind::TEXT = CASE p_kind WHEN 'BANK_TAX_DEBCRED' THEN 'DEBITOS_CREDITOS' WHEN 'BANK_IVA' THEN 'IVA' END
      JOIN financial_posting p ON p.financial_operation_id = t.financial_operation_id AND p.financial_account_id = l.financial_account_id
     WHERE l.id = p_line_id
    UNION ALL
    -- [0152] a bank fee registered by hand (register_bank_charge FEE)
    SELECT p.id, p.effective_date
      FROM fin_statement_line l
      JOIN fin_manual_bank_charge mc ON mc.financial_account_id = l.financial_account_id AND mc.kind = 'FEE' AND p_kind = 'BANK_FEE'
      JOIN financial_posting p ON p.financial_operation_id = mc.financial_operation_id AND p.financial_account_id = l.financial_account_id
     WHERE l.id = p_line_id
  ) x
  JOIN fin_statement_line l ON l.id = p_line_id
  JOIN financial_posting p ON p.id = x.id
 WHERE p.signed_amount = l.signed_amount
   AND x.effective_date BETWEEN l.value_date - 3 AND l.value_date + 3
   AND NOT EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.financial_posting_id = x.id AND m.reversed_at IS NULL)
 ORDER BY abs(x.effective_date - l.value_date), x.id
$$;
ALTER FUNCTION fin_statement_recorded_charges(BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION fin_statement_recorded_charges(BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- fin_statement_charge_proposal (0116 body; [0152] RECORDED also for BANK_FEE)
CREATE OR REPLACE FUNCTION fin_statement_charge_proposal(p_line_id BIGINT,
  OUT status TEXT, OUT kind TEXT, OUT rule_id BIGINT, OUT label TEXT, OUT expense_category_id UUID)
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_line  fin_statement_line;
  v_kinds INTEGER;
BEGIN
  SELECT * INTO v_line FROM fin_statement_line WHERE id = p_line_id;
  IF NOT FOUND THEN status := 'NOT_FOUND'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM fin_statement_charge_booking b WHERE b.statement_line_id = p_line_id) THEN status := 'BOOKED'; RETURN; END IF;
  IF EXISTS (SELECT 1 FROM fin_statement_match m WHERE m.statement_line_id = p_line_id AND m.reversed_at IS NULL) THEN status := 'MATCHED'; RETURN; END IF;
  IF fin_statement_line_cut_class(p_line_id) IS DISTINCT FROM 'POST_CUTOVER' THEN status := 'NOT_POST_CUTOVER'; RETURN; END IF;
  SELECT count(DISTINCT r.kind) INTO v_kinds
    FROM fin_statement_charge_rule r JOIN fin_statement_account_config cfg ON cfg.format_code = r.format_code AND cfg.activo
   WHERE cfg.financial_account_id = v_line.financial_account_id AND r.activo AND v_line.description_norm ~* r.pattern;
  IF v_kinds = 0 THEN status := 'NO_RULE'; RETURN; END IF;
  IF v_kinds > 1 THEN status := 'AMBIGUOUS'; RETURN; END IF;
  SELECT r.kind, r.id, r.label, r.expense_category_id INTO kind, rule_id, label, expense_category_id
    FROM fin_statement_charge_rule r JOIN fin_statement_account_config cfg ON cfg.format_code = r.format_code AND cfg.activo
   WHERE cfg.financial_account_id = v_line.financial_account_id AND r.activo AND v_line.description_norm ~* r.pattern
   ORDER BY r.id LIMIT 1;
  IF v_line.signed_amount > 0 THEN status := 'CREDIT'; RETURN; END IF;
  -- [0152] a fee registered by hand is recognised too
  IF kind IN ('BANK_TAX_DEBCRED', 'BANK_IVA', 'BANK_FEE') AND EXISTS (SELECT 1 FROM fin_statement_recorded_charges(p_line_id, kind)) THEN
    status := 'RECORDED'; RETURN;   -- recorded before the statement (e.g. with its transfer): matched, never booked again
  END IF;
  IF kind = 'BANK_FEE' AND NOT EXISTS (SELECT 1 FROM expense_category c WHERE c.id = expense_category_id AND c.activo) THEN
    status := 'CATEGORY_MISSING'; RETURN;
  END IF;
  status := 'PROPOSED';
END $$;
ALTER FUNCTION fin_statement_charge_proposal(BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION fin_statement_charge_proposal(BIGINT) FROM PUBLIC, anon, authenticated, service_role;

-- ── 3. Monto mensual por socio y saldo acumulado ────────────────────────────
--   socio_allowance: the monthly amount of a socio from a month on (the amount in force in a month = the row with the latest
--   from_period ≤ month; none = 0). socio_ledger_start: the month the balance starts counting (created with the first amount set).
--   balance(month) = Σ from the start month to that month of (allowance + aportes − retiros), compensations netted on their own dates.
--   A movement without socio is listed («Sin socio») and counts in no balance until it gets one.
CREATE TABLE socio_allowance (
  id                BIGSERIAL PRIMARY KEY,
  socio_category_id UUID          NOT NULL REFERENCES expense_category(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  from_period       DATE          NOT NULL CHECK (from_period = date_trunc('month', from_period)::DATE),
  amount            NUMERIC(15,2) NOT NULL CHECK (amount >= 0),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_by        UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  updated_at        TIMESTAMPTZ,
  updated_by        UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  UNIQUE (socio_category_id, from_period)
);
ALTER TABLE socio_allowance ENABLE ROW LEVEL SECURITY;
ALTER TABLE socio_allowance OWNER TO postgres;
REVOKE ALL ON TABLE socio_allowance FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE socio_allowance_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE socio_allowance TO authenticated;
CREATE POLICY socio_allowance_admin_select ON socio_allowance FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE TABLE socio_ledger_start (
  id           BOOLEAN     PRIMARY KEY DEFAULT true CHECK (id),
  start_period DATE        NOT NULL CHECK (start_period = date_trunc('month', start_period)::DATE),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   UUID        REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE socio_ledger_start ENABLE ROW LEVEL SECURITY;
ALTER TABLE socio_ledger_start OWNER TO postgres;
REVOKE ALL ON TABLE socio_ledger_start FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE socio_ledger_start TO authenticated;
CREATE POLICY socio_ledger_start_admin_select ON socio_ledger_start FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE FUNCTION fin_assert_socio(p_socio_category_id UUID) RETURNS VOID LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_socio_category_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
        WHERE c.id = p_socio_category_id AND g.kind = 'OWNER_WITHDRAWAL') THEN
    RAISE EXCEPTION 'INVALID_SOCIO: not a Retiro de socios subcategory';
  END IF;
END $$;
ALTER FUNCTION fin_assert_socio(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION fin_assert_socio(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION set_socio_allowance(p_socio_category_id UUID, p_from_period DATE, p_amount NUMERIC, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_from   DATE := date_trunc('month', p_from_period)::DATE;
  v_before NUMERIC;
  v_start  BOOLEAN := false;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  PERFORM fin_assert_socio(p_socio_category_id);
  IF v_from IS NULL THEN RAISE EXCEPTION 'INVALID_PERIOD'; END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT: 0 or more'; END IF;
  SELECT amount INTO v_before FROM socio_allowance WHERE socio_category_id = p_socio_category_id AND from_period = v_from;
  INSERT INTO socio_allowance (socio_category_id, from_period, amount, created_by)
  VALUES (p_socio_category_id, v_from, p_amount, v_uid)
  ON CONFLICT (socio_category_id, from_period) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now(), updated_by = v_uid;
  IF NOT EXISTS (SELECT 1 FROM socio_ledger_start) THEN
    INSERT INTO socio_ledger_start (start_period, updated_by) VALUES (v_from, v_uid);
    v_start := true;
  END IF;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('socio_allowance', p_socio_category_id::TEXT || ':' || v_from, 'SET_SOCIO_ALLOWANCE',
          jsonb_build_object('amount', v_before), jsonb_build_object('amount', p_amount, 'from_period', v_from, 'ledger_start_created', v_start),
          coalesce(nullif(btrim(p_reason), ''), 'Monto mensual del socio'), v_uid);
  RETURN jsonb_build_object('socio_id', p_socio_category_id, 'from_period', v_from, 'amount', p_amount, 'ledger_start_created', v_start);
END $$;

CREATE FUNCTION set_socio_ledger_start(p_start_period DATE, p_reason TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_start  DATE := date_trunc('month', p_start_period)::DATE;
  v_before DATE;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF v_start IS NULL THEN RAISE EXCEPTION 'INVALID_PERIOD'; END IF;
  SELECT start_period INTO v_before FROM socio_ledger_start;
  INSERT INTO socio_ledger_start (start_period, updated_by) VALUES (v_start, v_uid)
  ON CONFLICT (id) DO UPDATE SET start_period = EXCLUDED.start_period, updated_at = now(), updated_by = v_uid;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('socio_ledger_start', 'socios', 'SET_SOCIO_LEDGER_START', jsonb_build_object('start_period', v_before),
          jsonb_build_object('start_period', v_start), coalesce(nullif(btrim(p_reason), ''), 'Mes de inicio del saldo de socios'), v_uid);
  RETURN jsonb_build_object('start_period', v_start);
END $$;

CREATE FUNCTION socio_monthly_summary(p_from DATE, p_to DATE)
RETURNS TABLE (period DATE, socio_category_id UUID, socio TEXT, allowance NUMERIC, contributions NUMERIC, withdrawals NUMERIC,
               net NUMERIC, balance NUMERIC, counted BOOLEAN)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_from  DATE := date_trunc('month', p_from)::DATE;
  v_to    DATE := date_trunc('month', p_to)::DATE;
  v_start DATE;
  v_first DATE;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF v_from IS NULL OR v_to IS NULL OR v_from > v_to THEN RAISE EXCEPTION 'INVALID_RANGE'; END IF;
  IF v_to > v_from + INTERVAL '10 years' THEN RAISE EXCEPTION 'INVALID_RANGE: 10 years at most'; END IF;
  SELECT s.start_period INTO v_start FROM socio_ledger_start s;
  -- the balance of the first month asked needs every counted month before it
  v_first := least(v_from, coalesce(v_start, (SELECT date_trunc('month', min(me.effective_date))::DATE FROM management_event me
                                              WHERE me.event_type::TEXT IN ('RETIRO', 'APORTE')), v_from));
  RETURN QUERY
  WITH months AS (
    SELECT g::DATE AS m FROM generate_series(v_first, v_to, INTERVAL '1 month') g
  ), socios AS (
    SELECT c.id, c.nombre::TEXT AS nombre FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
     WHERE g.kind = 'OWNER_WITHDRAWAL' AND c.activo
  ), ev AS (
    SELECT date_trunc('month', me.effective_date)::DATE AS m, me.socio_category_id AS s, me.event_type::TEXT AS t,
           CASE WHEN me.compensates_event_id IS NULL THEN me.amount ELSE -me.amount END AS a
      FROM management_event me WHERE me.event_type::TEXT IN ('RETIRO', 'APORTE')
  ), grid AS (
    SELECT mo.m, so.id, so.nombre FROM months mo CROSS JOIN socios so
    UNION ALL
    SELECT DISTINCT ev.m, NULL::UUID, 'Sin socio' FROM ev WHERE ev.s IS NULL AND ev.m BETWEEN v_first AND v_to
  ), calc AS (
    SELECT gr.m, gr.id, gr.nombre,
           CASE WHEN gr.id IS NULL THEN 0::NUMERIC ELSE coalesce((SELECT a.amount FROM socio_allowance a
                 WHERE a.socio_category_id = gr.id AND a.from_period <= gr.m ORDER BY a.from_period DESC LIMIT 1), 0) END AS al,
           coalesce((SELECT sum(ev.a) FROM ev WHERE ev.m = gr.m AND ev.s IS NOT DISTINCT FROM gr.id AND ev.t = 'APORTE'), 0) AS co,
           coalesce((SELECT sum(ev.a) FROM ev WHERE ev.m = gr.m AND ev.s IS NOT DISTINCT FROM gr.id AND ev.t = 'RETIRO'), 0) AS wi,
           (v_start IS NULL OR gr.m >= v_start) AS ct
      FROM grid gr
  ), acc AS (
    SELECT ca.*, ca.al + ca.co - ca.wi AS nt,
           sum(CASE WHEN ca.ct THEN ca.al + ca.co - ca.wi ELSE 0 END) OVER (PARTITION BY ca.id ORDER BY ca.m) AS run
      FROM calc ca
  )
  SELECT acc.m, acc.id, acc.nombre, acc.al, acc.co, acc.wi, acc.nt,
         CASE WHEN acc.id IS NULL OR NOT acc.ct THEN NULL ELSE acc.run END, acc.ct
    FROM acc
   WHERE acc.m >= v_from
   ORDER BY acc.m, acc.id IS NULL, acc.nombre;
END $$;

CREATE FUNCTION socio_movements(p_socio_category_id UUID, p_period DATE)
RETURNS TABLE (event_id UUID, event_type TEXT, effective_date DATE, amount NUMERIC, account TEXT, reason TEXT,
               is_compensation BOOLEAN, compensated BOOLEAN, financial_operation_id BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_m DATE := date_trunc('month', p_period)::DATE;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF v_m IS NULL THEN RAISE EXCEPTION 'INVALID_PERIOD'; END IF;
  RETURN QUERY
  SELECT me.id, me.event_type::TEXT, me.effective_date,
         -- what it does to the socio's balance: an aporte adds, a retiro subtracts; a compensation the other way
         (CASE WHEN me.event_type::TEXT = 'APORTE' THEN 1 ELSE -1 END) * (CASE WHEN me.compensates_event_id IS NULL THEN 1 ELSE -1 END) * me.amount,
         fa.nombre::TEXT, me.reason, me.compensates_event_id IS NOT NULL,
         me.compensates_event_id IS NULL AND EXISTS (SELECT 1 FROM management_event x WHERE x.compensates_event_id = me.id),
         me.financial_operation_id
    FROM management_event me LEFT JOIN financial_account fa ON fa.id = me.financial_account_id
   WHERE me.event_type::TEXT IN ('RETIRO', 'APORTE')
     AND me.socio_category_id IS NOT DISTINCT FROM p_socio_category_id
     AND date_trunc('month', me.effective_date)::DATE = v_m
   ORDER BY me.effective_date, me.created_at;
END $$;

DO $$ DECLARE f TEXT; BEGIN
  FOREACH f IN ARRAY ARRAY['set_socio_allowance(uuid,date,numeric,text)', 'set_socio_ledger_start(date,text)',
                           'socio_monthly_summary(date,date)', 'socio_movements(uuid,date)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

-- ── 4. Aporte desde un ingreso de Mercado Pago ──────────────────────────────
--   An approved inbound account_fund payment (money put into the MP account) that is an aporte de socio, not a collection.
--   Since 0095 such a payment is applied at once as a collection (MP_SETTLEMENT): like the own-account transfer of 0086, the
--   reclassification reverses that settlement (MP_SETTLEMENT −net, 'MP-INBOUND-RECLASS:<id>', the same explicit reversal 0086
--   writes; a payment is either an own transfer or an aporte, never both) and books the aporte (+net) in its place. A legacy
--   payment still unapplied gets only the aporte, under the A1 settlement key so a later apply can never book it twice.
--   MP balance: unchanged when it had been applied, +net when it had not. Never in the P&L.
CREATE TABLE mp_inbound_contribution (
  id                       BIGSERIAL PRIMARY KEY,
  payment_id               VARCHAR(30)   NOT NULL UNIQUE,
  mp_financial_movement_id BIGINT        NOT NULL UNIQUE REFERENCES mp_financial_movement(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  settlement_operation_id  BIGINT        REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reversal_operation_id    BIGINT        UNIQUE REFERENCES financial_operation(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  management_event_id      UUID          NOT NULL UNIQUE REFERENCES management_event(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount                   NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  reason                   TEXT,
  created_by               UUID          REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_mibc_reversal CHECK ((settlement_operation_id IS NULL) = (reversal_operation_id IS NULL))
);
CREATE TRIGGER trg_mp_inbound_contribution_immutable BEFORE UPDATE OR DELETE ON mp_inbound_contribution FOR EACH ROW EXECUTE FUNCTION fin_evidence_immutable_guard();
ALTER TABLE mp_inbound_contribution ENABLE ROW LEVEL SECURITY;
ALTER TABLE mp_inbound_contribution OWNER TO postgres;
REVOKE ALL ON TABLE mp_inbound_contribution FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE mp_inbound_contribution_id_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE mp_inbound_contribution TO authenticated;
CREATE POLICY mp_inbound_contribution_admin_select ON mp_inbound_contribution FOR SELECT USING (current_app_role() = 'ADMIN');

CREATE FUNCTION mp_classify_inflow_as_contribution(p_payment_id TEXT, p_reason TEXT, p_socio_category_id UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid    UUID := auth.uid();
  v_row    mp_inbound_contribution;
  v_mp     UUID;
  v_tid    BIGINT;
  v_mv     mp_financial_movement;
  v_src    mp_source_record;
  v_others INTEGER;
  v_settle BIGINT;
  v_rev    BIGINT;
  v_op     BIGINT;
  v_ev     UUID;
  v_res    JSONB;
  v_why    TEXT := coalesce(nullif(btrim(p_reason), ''), 'Aporte de socio por Mercado Pago (pago ' || p_payment_id || ')');
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_payment_id IS NULL OR p_payment_id !~ '^[0-9]{1,20}$' THEN
    RAISE EXCEPTION 'INVALID_PAYMENT_ID';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mp_inbound_reclassification:' || p_payment_id, 0));   -- same lock as 0086 / 0089

  SELECT * INTO v_row FROM mp_inbound_contribution WHERE payment_id = p_payment_id;
  IF FOUND THEN
    RETURN jsonb_build_object('classification_id', v_row.id, 'event_id', v_row.management_event_id, 'replayed', true, 'amount', v_row.amount);
  END IF;
  IF EXISTS (SELECT 1 FROM mp_inbound_reclassification WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_CLASSIFIED: payment % is an own-account transfer', p_payment_id;
  END IF;
  IF EXISTS (SELECT 1 FROM mp_inflow_classification WHERE payment_id = p_payment_id) THEN
    RAISE EXCEPTION 'ALREADY_CLASSIFIED: payment % is already classified as a collection', p_payment_id;
  END IF;
  IF p_socio_category_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
        WHERE c.id = p_socio_category_id AND g.kind = 'OWNER_WITHDRAWAL') THEN
    RAISE EXCEPTION 'INVALID_SOCIO: not a Retiro de socios subcategory';
  END IF;

  SELECT id INTO v_mp FROM financial_account WHERE nombre = 'Mercado Pago' AND account_type = 'EXTERNAL_SERVICE' AND activo;
  IF v_mp IS NULL THEN
    RAISE EXCEPTION 'MP_ACCOUNT_MISSING';
  END IF;
  SELECT t.id INTO v_tid FROM mp_transition_identity t
   WHERE t.resource_type = 'payment' AND t.resource_id = p_payment_id AND t.transition = 'APPROVAL' AND t.transition_ref = '';
  SELECT m.* INTO v_mv FROM mp_transition_identity t JOIN mp_financial_movement m ON m.id = t.mp_financial_movement_id
   WHERE t.id = v_tid FOR UPDATE OF m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYMENT_NOT_FOUND: no approved inbound payment %', p_payment_id;
  END IF;
  IF v_mv.movement_kind <> 'payment' OR v_mv.net_amount <= 0 THEN
    RAISE EXCEPTION 'NOT_AN_INBOUND_PAYMENT';
  END IF;
  SELECT * INTO v_src FROM mp_source_record WHERE id = v_mv.mp_source_record_id FOR UPDATE;
  IF v_src.event_data ->> 'operation_type' IS DISTINCT FROM 'account_fund' THEN
    RAISE EXCEPTION 'NOT_ACCOUNT_FUND: only money put into the account (account_fund) can be an aporte';
  END IF;
  IF v_src.processing_status IN ('ERROR', 'IGNORED') THEN
    RAISE EXCEPTION 'SOURCE_NOT_APPLICABLE: source is %', v_src.processing_status;
  END IF;
  IF EXISTS (SELECT 1 FROM mp_client_allocation WHERE mp_financial_movement_id = v_mv.id) THEN
    RAISE EXCEPTION 'CLIENT_ALLOCATION_EXISTS: reverse the client allocation first';
  END IF;

  -- the current application: nothing, or exactly the A1 MP_SETTLEMENT of the full net (0086's rule)
  SELECT count(*) FILTER (WHERE o.operation_type <> 'MP_SETTLEMENT' OR r.assigned_amount <> v_mv.net_amount),
         min(o.id) FILTER (WHERE o.operation_type = 'MP_SETTLEMENT' AND r.assigned_amount = v_mv.net_amount)
    INTO v_others, v_settle
    FROM mp_reconciliation r JOIN financial_operation o ON o.id = r.financial_operation_id
   WHERE r.mp_financial_movement_id = v_mv.id;
  IF v_others > 0 THEN
    RAISE EXCEPTION 'UNSUPPORTED_APPLICATION: the movement carries other operations (fee / tax / partial)';
  END IF;

  PERFORM assert_period_open(v_mv.occurred_date);
  IF v_settle IS NOT NULL THEN
    INSERT INTO financial_operation (operation_type, effective_date, external_ref, source_entity_type, source_entity_id, reason, created_by)
    VALUES ('MP_SETTLEMENT', v_mv.occurred_date, 'MP-INBOUND-RECLASS:' || p_payment_id, 'mp_inbound_contribution', p_payment_id,
            'Reclasificación: aporte de socio, no es cobro', v_uid)
    RETURNING id INTO v_rev;
    INSERT INTO financial_posting (financial_operation_id, financial_account_id, signed_amount, effective_date, created_by)
    VALUES (v_rev, v_mp, -v_mv.net_amount, v_mv.occurred_date, v_uid);
    INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
    VALUES (v_mv.id, v_rev, v_mp, -v_mv.net_amount, 'MP-INBOUND-RECLASS:' || p_payment_id, NOW(), v_uid);
  END IF;

  v_res := register_management_event('APORTE'::TEXT::management_event_type, v_mv.occurred_date, v_mv.net_amount,
                                     'MP-INFLOW-APORTE:' || p_payment_id, v_why, v_mp, NULL, p_socio_category_id);
  v_op := (v_res ->> 'financial_operation_id')::BIGINT;
  SELECT id INTO v_ev FROM management_event WHERE idempotency_key = 'MP-INFLOW-APORTE:' || p_payment_id;
  INSERT INTO mp_reconciliation (mp_financial_movement_id, financial_operation_id, financial_account_id, assigned_amount, idempotency_key, reconciled_at, reconciled_by)
  VALUES (v_mv.id, v_op, v_mp, v_mv.net_amount,
          CASE WHEN v_settle IS NULL THEN format('MPA:%s:SETTLE', v_tid) ELSE 'MP-INFLOW-APORTE:' || p_payment_id END, NOW(), v_uid);
  UPDATE mp_source_record SET processing_status = 'RECONCILED', processed_at = NOW()
   WHERE id = v_mv.mp_source_record_id AND processing_status <> 'RECONCILED'
     AND NOT EXISTS (SELECT 1 FROM mp_financial_movement m WHERE m.mp_source_record_id = v_mv.mp_source_record_id
                      AND m.net_amount <> coalesce((SELECT sum(r.assigned_amount) FROM mp_reconciliation r WHERE r.mp_financial_movement_id = m.id), 0));

  INSERT INTO mp_inbound_contribution (payment_id, mp_financial_movement_id, settlement_operation_id, reversal_operation_id,
         management_event_id, amount, reason, created_by)
  VALUES (p_payment_id, v_mv.id, v_settle, v_rev, v_ev, v_mv.net_amount, v_why, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('mp_inbound_contribution', v_row.id::TEXT, 'CLASSIFY_MP_INFLOW',
          jsonb_build_object('payment_id', p_payment_id, 'classification', 'CONTRIBUTION', 'net', v_mv.net_amount, 'socio_category_id', p_socio_category_id,
                             'settlement_operation', v_settle, 'reversal_operation', v_rev, 'event_id', v_ev), v_why, v_uid);
  RETURN jsonb_build_object('classification_id', v_row.id, 'event_id', v_ev, 'replayed', false, 'amount', v_mv.net_amount);
END $$;
ALTER  FUNCTION mp_classify_inflow_as_contribution(TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL     ON FUNCTION mp_classify_inflow_as_contribution(TEXT, TEXT, UUID) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION mp_classify_inflow_as_contribution(TEXT, TEXT, UUID) TO authenticated;

