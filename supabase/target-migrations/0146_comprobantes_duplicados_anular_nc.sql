-- ============================================================================
-- TARGET V1 — 0146 COMPROBANTES: DUPLICADOS, ANULAR UN REGISTRO DE VENTA Y NOTA DE CRÉDITO (owner decisions 2026-12-03)
--
--   «Registré dos veces la misma factura consumidor final y no me tiró ninguna alerta» — 0001-00000068 and 00001-00000068 were two
--   different texts for the existing unique indexes.
--   * fiscal_number_key(text): the number as ARCA identifies it — «punto de venta-número» compared as numbers (00001-00000068 =
--     0001-00000068 = 1-68); any other text, trimmed and upper-cased.
--   * trg_fiscal_document_no_duplicate (BEFORE INSERT / UPDATE OF the number): an issued document (DEBITO) with the same type and key,
--     or a received one (CREDITO) of the same supplier — or the same issuer CUIT without supplier — with the same key, is rejected:
--     DUPLICATE_FISCAL_DOCUMENT: «Ya está cargada: <tipo> <número> del <fecha>». Every path (Factura B, Factura A of a delivered order,
--     purchases with invoice, manual fiscal document) goes through it. Rows already stored are not touched (a trigger, not an index:
--     the duplicate the owner reported is annulled from the ERP after this release).
--   * fiscal_document.cancels_document_id: the issued invoice a credit note cancels (wholly or partly).
--   * register_sale_credit_note (ADMIN, DEFINER): a Nota de crédito issued in ARCA for an issued invoice — its date and period, its
--     number, its total (≤ what is left of the invoice); the components are the invoice's, in the same proportion. Libro IVA and the
--     IVA position already subtract a CREDIT_NOTE.
--   * annul_sale_fiscal_document (ADMIN, DEFINER): a sales invoice REGISTERED by mistake in the ERP (twice, wrong data) — not issued
--     wrongly in ARCA, that is a credit note — is removed, with its full snapshot (document, components, attached files) in
--     audit_events, as 0136 does when an order loses its Factura A. Not for the Factura A of an order (that is the order's checkbox),
--     nor for an invoice with a credit note, nor in a closed period. The attached files stay (document_link is immutable evidence).
--   * report_mp_facturar_dia / pnl_line_item (re-created from 0143, [0146] marks the lines): a credit note of a Factura B subtracts
--     from what was invoiced to consumidor final and gives back its IVA to the net sales; report_mp_facturar_mes: a credit note of a
--     Factura A subtracts from that client's Facturas A.
--   No data is written by this migration; DEFINER count 185 → 187.
-- ============================================================================

-- ── 1. El número como lo identifica ARCA ────────────────────────────────────
CREATE FUNCTION fiscal_number_key(p_number TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_number IS NULL OR btrim(p_number) = '' THEN NULL
    WHEN regexp_replace(p_number, '\s', '', 'g') ~ '^[0-9]{1,9}-[0-9]{1,15}$'
      THEN split_part(regexp_replace(p_number, '\s', '', 'g'), '-', 1)::BIGINT::TEXT || '-'
        || split_part(regexp_replace(p_number, '\s', '', 'g'), '-', 2)::BIGINT::TEXT
    ELSE upper(btrim(p_number))
  END
$$;
ALTER  FUNCTION fiscal_number_key(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION fiscal_number_key(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION fiscal_document_label(p_type fiscal_document_type) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public, pg_temp AS $$
  SELECT CASE p_type WHEN 'INVOICE_A' THEN 'Factura A' WHEN 'INVOICE_B' THEN 'Factura B' WHEN 'INVOICE_C' THEN 'Factura C'
                     WHEN 'CREDIT_NOTE' THEN 'Nota de crédito' WHEN 'DEBIT_NOTE' THEN 'Nota de débito' WHEN 'RECEIPT' THEN 'Recibo'
                     ELSE 'Comprobante' END
$$;
ALTER  FUNCTION fiscal_document_label(fiscal_document_type) OWNER TO postgres;
REVOKE ALL ON FUNCTION fiscal_document_label(fiscal_document_type) FROM PUBLIC, anon, authenticated, service_role;

-- ── 2. Sin duplicados ───────────────────────────────────────────────────────
CREATE FUNCTION fiscal_document_no_duplicate() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_key TEXT := fiscal_number_key(NEW.external_number); v_other fiscal_document;
BEGIN
  IF v_key IS NULL THEN RETURN NEW; END IF;
  IF NEW.direction = 'DEBITO' THEN
    SELECT * INTO v_other FROM fiscal_document d
     WHERE d.direction = 'DEBITO' AND d.document_type = NEW.document_type AND d.id <> NEW.id
       AND fiscal_number_key(d.external_number) = v_key
     ORDER BY d.document_date LIMIT 1;
  ELSIF NEW.supplier_id IS NOT NULL THEN
    SELECT * INTO v_other FROM fiscal_document d
     WHERE d.supplier_id = NEW.supplier_id AND d.id <> NEW.id AND fiscal_number_key(d.external_number) = v_key
     ORDER BY d.document_date LIMIT 1;
  ELSIF NEW.issuer_tax_id IS NOT NULL THEN
    SELECT * INTO v_other FROM fiscal_document d
     WHERE d.supplier_id IS NULL AND d.issuer_tax_id = NEW.issuer_tax_id AND d.id <> NEW.id AND fiscal_number_key(d.external_number) = v_key
     ORDER BY d.document_date LIMIT 1;
  END IF;
  IF v_other.id IS NOT NULL THEN
    RAISE EXCEPTION 'DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: % % del %', fiscal_document_label(v_other.document_type),
      v_other.external_number, to_char(v_other.document_date, 'DD/MM/YYYY');
  END IF;
  RETURN NEW;
END $$;
ALTER  FUNCTION fiscal_document_no_duplicate() OWNER TO postgres;
REVOKE ALL ON FUNCTION fiscal_document_no_duplicate() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER trg_fiscal_document_no_duplicate BEFORE INSERT OR UPDATE OF external_number, document_type, direction, supplier_id, issuer_tax_id
  ON fiscal_document FOR EACH ROW EXECUTE FUNCTION fiscal_document_no_duplicate();

-- ── 3. La factura que cancela una nota de crédito ───────────────────────────
ALTER TABLE fiscal_document ADD COLUMN cancels_document_id UUID REFERENCES fiscal_document(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE fiscal_document ADD CONSTRAINT chk_fiscal_document_cancels
  CHECK (cancels_document_id IS NULL OR (document_type = 'CREDIT_NOTE' AND cancels_document_id <> id));
CREATE INDEX idx_fiscal_document_cancels ON fiscal_document(cancels_document_id) WHERE cancels_document_id IS NOT NULL;

-- ── 4. Nota de crédito de una factura emitida ───────────────────────────────
CREATE FUNCTION register_sale_credit_note(
  p_fiscal_document_id UUID,
  p_document_date      DATE,
  p_fiscal_period      DATE,
  p_external_number    VARCHAR,
  p_total_amount       NUMERIC,
  p_reason             TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_doc   fiscal_document;
  v_prev  NUMERIC;
  v_left  NUMERIC;
  v_ratio NUMERIC;
  v_comps JSONB := '[]'::jsonb;
  v_taxes NUMERIC := 0;
  v_c     fiscal_document_component;
  v_tax   NUMERIC;
  v_res   JSONB;
  v_id    UUID;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  SELECT * INTO v_doc FROM fiscal_document WHERE id = p_fiscal_document_id FOR UPDATE;
  IF v_doc.id IS NULL THEN RAISE EXCEPTION 'FISCAL_DOCUMENT_NOT_FOUND'; END IF;
  IF v_doc.direction <> 'DEBITO' OR v_doc.document_type NOT IN ('INVOICE_A', 'INVOICE_B', 'INVOICE_C') THEN
    RAISE EXCEPTION 'NOT_A_SALES_INVOICE: a credit note cancels an issued invoice';
  END IF;
  IF nullif(btrim(p_external_number), '') IS NULL THEN RAISE EXCEPTION 'CREDIT_NOTE_NUMBER_REQUIRED: the credit note number (as issued in ARCA)'; END IF;
  IF p_document_date IS NULL OR p_document_date < v_doc.document_date THEN
    RAISE EXCEPTION 'CREDIT_NOTE_BEFORE_INVOICE: a credit note cannot be dated before its invoice';
  END IF;
  IF p_total_amount IS NULL OR p_total_amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT: the total must be positive'; END IF;
  SELECT coalesce(sum(total_amount), 0) INTO v_prev FROM fiscal_document WHERE cancels_document_id = v_doc.id;
  v_left := v_doc.total_amount - v_prev;
  IF round(p_total_amount, 2) > v_left THEN
    RAISE EXCEPTION 'CREDIT_NOTE_EXCEEDS_INVOICE: % left to cancel on this invoice', v_left;
  END IF;

  -- the invoice's components in the same proportion (the whole invoice: exactly its components)
  v_ratio := round(p_total_amount, 2) / v_doc.total_amount;
  FOR v_c IN SELECT * FROM fiscal_document_component WHERE fiscal_document_id = v_doc.id ORDER BY id LOOP
    v_tax := round(v_c.tax_amount * v_ratio, 2);
    v_taxes := v_taxes + v_tax;
    v_comps := v_comps || jsonb_build_array(jsonb_build_object('tax_kind', v_c.tax_kind, 'direction', v_c.direction,
                 'base_amount', round(v_c.base_amount * v_ratio, 2), 'rate_applied', v_c.rate_applied, 'tax_amount', v_tax));
  END LOOP;

  v_res := fiscal_document_insert('CREDIT_NOTE', 'DEBITO', p_document_date,
             coalesce(p_fiscal_period, date_trunc('month', p_document_date)::DATE),
             round(p_total_amount, 2) - v_taxes, round(p_total_amount, 2), v_comps, NULL, v_doc.cliente_id, btrim(p_external_number),
             NULL, NULL, coalesce(nullif(btrim(p_reason), ''), 'Nota de crédito de ' || fiscal_document_label(v_doc.document_type)
                                                               || coalesce(' ' || v_doc.external_number, '')));
  v_id := (v_res ->> 'fiscal_document_id')::UUID;
  UPDATE fiscal_document SET cancels_document_id = v_doc.id WHERE id = v_id;
  INSERT INTO audit_events (entity_type, entity_id, action, after_values, reason, performed_by)
  VALUES ('fiscal_document', v_id::TEXT, 'REGISTER_SALE_CREDIT_NOTE',
          jsonb_build_object('cancels_document_id', v_doc.id, 'cancels_number', v_doc.external_number, 'total_amount', round(p_total_amount, 2),
                             'left_before', v_left),
          nullif(btrim(p_reason), ''), auth.uid());
  RETURN v_res || jsonb_build_object('cancels_document_id', v_doc.id);
END $$;
ALTER  FUNCTION register_sale_credit_note(UUID, DATE, DATE, VARCHAR, NUMERIC, TEXT) OWNER TO postgres;
REVOKE ALL     ON FUNCTION register_sale_credit_note(UUID, DATE, DATE, VARCHAR, NUMERIC, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION register_sale_credit_note(UUID, DATE, DATE, VARCHAR, NUMERIC, TEXT) TO authenticated;

-- ── 5. Anular un registro de venta cargado por error ────────────────────────
CREATE FUNCTION annul_sale_fiscal_document(p_fiscal_document_id UUID, p_reason TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_doc fiscal_document; v_comp JSONB; v_links JSONB;
BEGIN
  IF current_app_role() <> 'ADMIN' THEN RAISE EXCEPTION 'FORBIDDEN: ADMIN required'; END IF;
  IF nullif(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO v_doc FROM fiscal_document WHERE id = p_fiscal_document_id FOR UPDATE;
  IF v_doc.id IS NULL THEN RAISE EXCEPTION 'FISCAL_DOCUMENT_NOT_FOUND'; END IF;
  IF v_doc.direction <> 'DEBITO' THEN RAISE EXCEPTION 'NOT_A_SALES_DOCUMENT: a purchase invoice is annulled with its expense'; END IF;
  IF v_doc.pedido_id IS NOT NULL THEN RAISE EXCEPTION 'FISCAL_DOCUMENT_OF_ORDER: the Factura A of an order is removed from the order'; END IF;
  IF EXISTS (SELECT 1 FROM fiscal_document WHERE cancels_document_id = v_doc.id) THEN
    RAISE EXCEPTION 'FISCAL_DOCUMENT_HAS_CREDIT_NOTE: annul its credit note first';
  END IF;
  PERFORM assert_period_open(v_doc.document_date);

  SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id), '[]'::jsonb) INTO v_comp FROM fiscal_document_component c WHERE c.fiscal_document_id = v_doc.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('document_file_id', l.document_file_id, 'linked_at', l.linked_at) ORDER BY l.id), '[]'::jsonb)
    INTO v_links FROM document_link l WHERE l.target_kind = 'FISCAL_DOCUMENT' AND l.target_id = v_doc.id::TEXT;
  DELETE FROM fiscal_document_component WHERE fiscal_document_id = v_doc.id;
  DELETE FROM fiscal_document WHERE id = v_doc.id;
  INSERT INTO audit_events (entity_type, entity_id, action, before_values, reason, performed_by)
  VALUES ('fiscal_document', v_doc.id::TEXT, 'ANNUL_SALE_FISCAL_DOCUMENT',
          jsonb_build_object('fiscal_document', to_jsonb(v_doc), 'components', v_comp, 'files', v_links), btrim(p_reason), auth.uid());
  RETURN jsonb_build_object('fiscal_document_id', v_doc.id, 'document_type', v_doc.document_type, 'external_number', v_doc.external_number);
END $$;
ALTER  FUNCTION annul_sale_fiscal_document(UUID, TEXT) OWNER TO postgres;
REVOKE ALL     ON FUNCTION annul_sale_fiscal_document(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT  EXECUTE ON FUNCTION annul_sale_fiscal_document(UUID, TEXT) TO authenticated;

-- ── 6. Lo facturado y Resultados, con las notas de crédito ──────────────────
-- report_mp_facturar_dia (0143 body; [0146] marks the changed line): a credit note of a Factura B subtracts on its date
CREATE OR REPLACE VIEW report_mp_facturar_dia WITH (security_invoker = true) AS
WITH c AS (SELECT business_date AS d, sum(amount) AS cobrado, count(*) AS cobros FROM mp_cobro GROUP BY 1),
     b AS (SELECT d.document_date AS d,
                  sum(CASE WHEN d.document_type = 'INVOICE_B' THEN d.total_amount ELSE -d.total_amount END) AS facturado,   -- [0146]
                  count(*) FILTER (WHERE d.document_type = 'INVOICE_B') AS facturas
             FROM fiscal_document d
            WHERE d.direction = 'DEBITO' AND (d.document_type = 'INVOICE_B'
                  OR (d.document_type = 'CREDIT_NOTE' AND EXISTS (SELECT 1 FROM fiscal_document o WHERE o.id = d.cancels_document_id AND o.document_type = 'INVOICE_B')))
            GROUP BY 1)
SELECT coalesce(c.d, b.d) AS business_date, date_trunc('month', coalesce(c.d, b.d))::DATE AS period,
       coalesce(c.cobrado, 0)::NUMERIC(15,2) AS cobrado, coalesce(c.cobros, 0) AS cobros,
       coalesce(b.facturado, 0)::NUMERIC(15,2) AS facturado_b, coalesce(b.facturas, 0) AS facturas_b
  FROM c FULL JOIN b ON b.d = c.d
 WHERE (SELECT current_app_role()) = 'ADMIN';

-- report_mp_facturar_mes (0143 body; [0146]): a credit note of a Factura A subtracts from that client's Facturas A of its month
CREATE OR REPLACE VIEW report_mp_facturar_mes WITH (security_invoker = true) AS
WITH dia AS (SELECT period, sum(cobrado) AS cobrado, sum(cobros) AS cobros, sum(facturado_b) AS facturado_b, sum(facturas_b) AS facturas_b
               FROM report_mp_facturar_dia GROUP BY period),
     fa AS (SELECT date_trunc('month', d.document_date)::DATE AS period, d.cliente_id,
                   sum(CASE WHEN d.document_type = 'INVOICE_A' THEN d.total_amount ELSE -d.total_amount END) AS total   -- [0146]
              FROM fiscal_document d
             WHERE d.direction = 'DEBITO' AND d.cliente_id IS NOT NULL AND (d.document_type = 'INVOICE_A'
                   OR (d.document_type = 'CREDIT_NOTE' AND EXISTS (SELECT 1 FROM fiscal_document o WHERE o.id = d.cancels_document_id AND o.document_type = 'INVOICE_A')))
             GROUP BY 1, 2),
     al AS (SELECT date_trunc('month', effective_date)::DATE AS period, cliente_id, sum(amount) AS total FROM mp_client_allocation GROUP BY 1, 2),
     fa_mp AS (SELECT fa.period, sum(least(greatest(fa.total, 0), greatest(coalesce(al.total, 0), 0))) AS total
                 FROM fa LEFT JOIN al ON al.period = fa.period AND al.cliente_id = fa.cliente_id GROUP BY fa.period)
SELECT dia.period, dia.cobrado::NUMERIC(15,2), dia.cobros, dia.facturado_b::NUMERIC(15,2), dia.facturas_b,
       coalesce(fa_mp.total, 0)::NUMERIC(15,2) AS cobrado_factura_a,
       (dia.cobrado - dia.facturado_b - coalesce(fa_mp.total, 0))::NUMERIC(15,2) AS pendiente
  FROM dia LEFT JOIN fa_mp ON fa_mp.period = dia.period
 WHERE (SELECT current_app_role()) = 'ADMIN';

-- pnl_line_item (0143 body; [0146] adds the last line)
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
