-- ============================================================================
-- TARGET V1 — 0151 VENTAS CON IVA + ANULAR UN PEDIDO ENTREGADO + VOLVER A PENDIENTE (owner 2026-12-06)
--
--   1. report_sales_line re-created with four more columns at the end (the existing ones unchanged, same order): factura_a, canal
--      ('FERIA' when the order belongs to a Feria session or is an aggregated retail sale, else 'PEDIDO'), precio_final and
--      subtotal_final — the price the client pays: on a Factura A order the line is the net, so × 1.21 rounded per line (owner: «todos
--      los precios con impuestos incluidos, el precio al que vendemos»). The per-line rounding may differ by cents from the order's IVA
--      (rounded on the order net): accepted. Same security_invoker, same ADMIN predicate, same grants.
--   2. pedidos.voided_by / void_reason: who annulled a DELIVERED order and why (only on CANCELLED orders that had been delivered).
--   3. pedido_revert_delivery(order, reason) — internal (no DEFINER, no EXECUTE for any API role): undoes the effects of a delivery,
--      used by the two RPCs below. Refuses a Feria / aggregated retail order and an order referenced by a feed EXTERNAL_SALE (ORDER_LINKED:
--      their own module corrects them); asserts the delivery period is open; a numbered Factura A refuses (SALE_INVOICE_ISSUED, as
--      0136); an unnumbered one is removed (document + components + the ids of its attached PDFs kept in the audit row; one with a credit
--      note refuses: FISCAL_DOCUMENT_HAS_CREDIT_NOTE, as 0146); the client ledger of the order
--      (source 'pedido') is reversed with ONE REVERSAL on the delivered date — nothing is deleted, collections stay (credit balance).
--   4. void_delivered_order(order, reason) — ADMIN, reason required: DELIVERED → CANCELLED, voided_by / void_reason set; delivered_*
--      and delivered_by kept (history). Audit VOID_DELIVERED_ORDER. (owner: a duplicated delivered order could not be annulled)
--   5. undeliver_order(order, reason) — ADMIN, reason required: DELIVERED → PENDING (marked delivered by mistake, still alive);
--      delivered_at / delivered_date / delivered_by back to NULL; factura_a kept (a new invoice is created on the next delivery).
--      A rectified order refuses (ORDER_RECTIFIED: annul it and load it again). Audit UNDELIVER_ORDER.
--   6. pedidos_numero_entrega_guard (0100) re-created: delivered_by may also go back to NULL, only DELIVERED → PENDING.
--   cancel_order and deliver_order are not touched. SECURITY DEFINER set +2.
-- ============================================================================

-- ── 1. delivered sales at line level, with the final price ─────────────────
CREATE OR REPLACE VIEW report_sales_line
WITH (security_invoker = true)
AS
SELECT p.delivered_date                                AS business_date,
       date_trunc('month', p.delivered_date)::DATE     AS period,
       p.id                                            AS pedido_id,
       p.numero_pedido,
       p.cliente_id,
       c.nombre                                        AS cliente_nombre,
       l.id                                            AS pedido_linea_id,
       l.producto_id,
       l.producto_nombre,
       l.cantidad,
       l.precio_unitario,
       l.subtotal,
       p.sales_session_id,
       p.is_aggregated_retail,
       p.factura_a,
       CASE WHEN p.sales_session_id IS NOT NULL OR p.is_aggregated_retail THEN 'FERIA' ELSE 'PEDIDO' END::TEXT AS canal,
       CASE WHEN p.factura_a THEN round(l.precio_unitario * 1.21, 2) ELSE l.precio_unitario END AS precio_final,
       CASE WHEN p.factura_a THEN round(l.subtotal * 1.21, 2) ELSE l.subtotal END               AS subtotal_final
  FROM pedidos p
  JOIN pedido_lineas l ON l.pedido_id = p.id AND l.is_current
  JOIN clients c       ON c.id = p.cliente_id
 WHERE p.estado = 'DELIVERED'
   AND (SELECT current_app_role()) = 'ADMIN';

-- ── 2. who annulled a delivered order, and why ─────────────────────────────
ALTER TABLE pedidos ADD COLUMN voided_by UUID;
ALTER TABLE pedidos ADD CONSTRAINT pedidos_voided_by_fkey FOREIGN KEY (voided_by) REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE pedidos ADD COLUMN void_reason TEXT;
ALTER TABLE pedidos ADD CONSTRAINT chk_pedidos_void_coherent CHECK (
  (voided_by IS NULL AND void_reason IS NULL)
  OR (estado = 'CANCELLED' AND delivered_date IS NOT NULL AND void_reason IS NOT NULL));

-- ── 3. undo the effects of a delivery (internal) ───────────────────────────
CREATE FUNCTION pedido_revert_delivery(p_order pedidos, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_uid         UUID := auth.uid();
  v_doc         fiscal_document;
  v_has_doc     BOOLEAN := false;
  v_comp        JSONB := '[]'::jsonb;
  v_links       JSONB := '[]'::jsonb;
  v_total       NUMERIC(15,2);
  v_client_name TEXT;
BEGIN
  IF p_order.sales_session_id IS NOT NULL OR p_order.is_aggregated_retail
     OR EXISTS (SELECT 1 FROM feed_movement WHERE pedido_id = p_order.id) THEN
    RAISE EXCEPTION 'ORDER_LINKED: this order is corrected from Feria / Alimento';
  END IF;
  PERFORM assert_period_open(p_order.delivered_date);

  SELECT * INTO v_doc FROM fiscal_document WHERE pedido_id = p_order.id FOR UPDATE;
  IF FOUND THEN
    IF v_doc.external_number IS NOT NULL THEN
      RAISE EXCEPTION 'SALE_INVOICE_ISSUED: the Factura A already has its number (issued in ARCA): correct it with a credit note in Fiscal';
    END IF;
    IF EXISTS (SELECT 1 FROM fiscal_document WHERE cancels_document_id = v_doc.id) THEN
      RAISE EXCEPTION 'FISCAL_DOCUMENT_HAS_CREDIT_NOTE: annul its credit note first';
    END IF;
    v_has_doc := true;
    SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id), '[]'::jsonb) INTO v_comp FROM fiscal_document_component c WHERE c.fiscal_document_id = v_doc.id;
    -- the attached PDFs stay (document_link is immutable evidence, as 0146): their ids go to the audit row
    SELECT coalesce(jsonb_agg(jsonb_build_object('document_file_id', l.document_file_id, 'linked_at', l.linked_at) ORDER BY l.id), '[]'::jsonb)
      INTO v_links FROM document_link l WHERE l.target_kind = 'FISCAL_DOCUMENT' AND l.target_id = v_doc.id::TEXT;
    DELETE FROM fiscal_document_component WHERE fiscal_document_id = v_doc.id;
    DELETE FROM fiscal_document WHERE id = v_doc.id;
  END IF;

  SELECT coalesce(sum(signed_amount), 0) INTO v_total
    FROM client_ledger WHERE source_entity_type = 'pedido' AND source_entity_id = p_order.id::TEXT;
  IF v_total <> 0 THEN
    SELECT nombre INTO v_client_name FROM clients WHERE id = p_order.cliente_id;
    INSERT INTO client_ledger (cliente_id, movement_type, signed_amount, effective_date,
           ledger_client_name, source_entity_type, source_entity_id, reason, created_by)
    VALUES (p_order.cliente_id, 'REVERSAL', -v_total, p_order.delivered_date,
            v_client_name, 'pedido', p_order.id::TEXT, btrim(p_reason), v_uid);
  END IF;

  RETURN jsonb_build_object('reversed', v_total, 'fiscal_document_removed', v_has_doc,
                            'fiscal_document', CASE WHEN v_has_doc THEN to_jsonb(v_doc) END, 'components', v_comp, 'files', v_links);
END $$;
ALTER FUNCTION pedido_revert_delivery(pedidos, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION pedido_revert_delivery(pedidos, TEXT) FROM PUBLIC, anon, authenticated, service_role;

-- ── 4. annul a delivered order ─────────────────────────────────────────────
CREATE FUNCTION void_delivered_order(p_order_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_order pedidos;
  v_rev   JSONB;
  v_now   TIMESTAMPTZ := now();
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_order FROM pedidos WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.estado <> 'DELIVERED' THEN
    RAISE EXCEPTION 'ORDER_NOT_DELIVERED: current state is %', v_order.estado;
  END IF;

  v_rev := pedido_revert_delivery(v_order, p_reason);

  UPDATE pedidos
     SET estado = 'CANCELLED', cancelled_at = v_now, cancelled_date = (v_now AT TIME ZONE 'America/Argentina/Buenos_Aires')::DATE,
         voided_by = v_uid, void_reason = btrim(p_reason), updated_at = v_now, updated_by = v_uid
   WHERE id = p_order_id;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('pedido', p_order_id::TEXT, 'VOID_DELIVERED_ORDER',
          jsonb_build_object('estado', 'DELIVERED', 'delivered_date', v_order.delivered_date, 'total', v_rev -> 'reversed',
                             'fiscal_document', v_rev -> 'fiscal_document', 'components', v_rev -> 'components', 'files', v_rev -> 'files'),
          jsonb_build_object('estado', 'CANCELLED', 'reversed', v_rev -> 'reversed'),
          btrim(p_reason), v_uid);

  RETURN jsonb_build_object('id', p_order_id, 'estado', 'CANCELLED', 'reversed', v_rev -> 'reversed',
                            'fiscal_document_removed', v_rev -> 'fiscal_document_removed');
END $$;
ALTER FUNCTION void_delivered_order(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION void_delivered_order(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION void_delivered_order(UUID, TEXT) TO authenticated;

-- ── 5. a delivered order back to pending ───────────────────────────────────
CREATE FUNCTION undeliver_order(p_order_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_order pedidos;
  v_rev   JSONB;
BEGIN
  IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'FORBIDDEN: ADMIN required';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;
  SELECT * INTO v_order FROM pedidos WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.estado <> 'DELIVERED' THEN
    RAISE EXCEPTION 'ORDER_NOT_DELIVERED: current state is %', v_order.estado;
  END IF;
  IF v_order.rectification_seq > 0 THEN
    RAISE EXCEPTION 'ORDER_RECTIFIED: a rectified order cannot go back to pending: annul it and load it again';
  END IF;

  v_rev := pedido_revert_delivery(v_order, p_reason);

  UPDATE pedidos
     SET estado = 'PENDING', delivered_at = NULL, delivered_date = NULL, delivered_by = NULL, updated_at = now(), updated_by = v_uid
   WHERE id = p_order_id;

  INSERT INTO audit_events (entity_type, entity_id, action, before_values, after_values, reason, performed_by)
  VALUES ('pedido', p_order_id::TEXT, 'UNDELIVER_ORDER',
          jsonb_build_object('estado', 'DELIVERED', 'delivered_at', v_order.delivered_at, 'delivered_date', v_order.delivered_date,
                             'delivered_by', v_order.delivered_by, 'total', v_rev -> 'reversed',
                             'fiscal_document', v_rev -> 'fiscal_document', 'components', v_rev -> 'components', 'files', v_rev -> 'files'),
          jsonb_build_object('estado', 'PENDING', 'reversed', v_rev -> 'reversed'),
          btrim(p_reason), v_uid);

  RETURN jsonb_build_object('id', p_order_id, 'estado', 'PENDING', 'reversed', v_rev -> 'reversed',
                            'fiscal_document_removed', v_rev -> 'fiscal_document_removed');
END $$;
ALTER FUNCTION undeliver_order(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION undeliver_order(UUID, TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION undeliver_order(UUID, TEXT) TO authenticated;

-- ── 6. guard: the delivery responsible may also go back to NULL on DELIVERED → PENDING ──
CREATE OR REPLACE FUNCTION pedidos_numero_entrega_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.numero_pedido IS NOT NULL THEN
      RAISE EXCEPTION 'ORDER_NUMBER_ASSIGNED_BY_SYSTEM: an order number cannot be supplied';
    END IF;
    IF NEW.delivered_by IS NOT NULL THEN
      RAISE EXCEPTION 'DELIVERED_BY_SET_ON_DELIVERY_ONLY: the delivery responsible is recorded by deliver_order';
    END IF;
    -- serialize numbering (released at commit / rollback); then the next number above every existing one
    PERFORM pg_advisory_xact_lock(7410100);
    SELECT coalesce(max(numero_pedido), 0) + 1 INTO NEW.numero_pedido FROM pedidos;
    RETURN NEW;
  END IF;
  IF NEW.numero_pedido IS DISTINCT FROM OLD.numero_pedido THEN
    RAISE EXCEPTION 'ORDER_NUMBER_IMMUTABLE: order % keeps number %', OLD.id, OLD.numero_pedido;
  END IF;
  IF NEW.delivered_by IS DISTINCT FROM OLD.delivered_by
     AND NOT (OLD.delivered_by IS NULL AND OLD.estado = 'PENDING' AND NEW.estado = 'DELIVERED' AND NEW.delivered_by = auth.uid())
     AND NOT (NEW.delivered_by IS NULL AND OLD.estado = 'DELIVERED' AND NEW.estado = 'PENDING') THEN   -- [0151] undeliver_order
    RAISE EXCEPTION 'DELIVERED_BY_IMMUTABLE: the delivery responsible is recorded once, by the confirming ADMIN';
  END IF;
  RETURN NEW;
END;
$$;

-- ── 7. gate ─────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE proname IN ('void_delivered_order', 'undeliver_order') AND prosecdef) <> 2 THEN
    RAISE EXCEPTION '0151_GATE: the two RPCs are missing';
  END IF;
  IF has_function_privilege('authenticated', 'pedido_revert_delivery(pedidos, text)', 'EXECUTE') THEN
    RAISE EXCEPTION '0151_GATE: pedido_revert_delivery must not be callable through the API';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_name = 'report_sales_line'
        AND column_name IN ('factura_a', 'canal', 'precio_final', 'subtotal_final')) <> 4 THEN
    RAISE EXCEPTION '0151_GATE: report_sales_line columns missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pedidos WHERE voided_by IS NOT NULL OR void_reason IS NOT NULL) THEN
    RAISE EXCEPTION '0151_GATE: no order is annulled by the migration';
  END IF;
END $$;
