-- 0151 (erp-mejoras: ventas con IVA; anular un pedido entregado; volver a pendiente) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0150 check.
-- (0150 header:) 0150 (erp-mejoras: detalle del flujo de caja; nombres en el retiro por WhatsApp) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0149 check.
-- (0149 header:) 0148 + 0149 (erp-mejoras: vincular MP ±1 día; retiros de socios por WhatsApp) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0147 check
-- (the 0134 «wa_context returns the history» check reads the 0134 body, moved by 0149 to wa.context_0134).
-- (0147 header:) 0147 (erp-mejoras: revertir el pago de una cuota) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0146 check.
-- (0146 header:) 0146 (erp-mejoras: comprobantes sin duplicados, nota de crédito de venta, anular un registro de venta) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0145 check.
-- (0145 header:) 0145 (erp-mejoras: Todas las operaciones vuelve a traer importe / tipo / informativo — fix of 0144) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0144 check.
-- (0144 header:) 0144 (erp-mejoras: fecha de pago editable; operaciones por fecha del gasto e insumo) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0143 check.
-- (0143 header:) 0143 (erp-mejoras: facturar los cobros de Mercado Pago) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0142 check.
-- (0142 header:) 0142 (erp-mejoras: anular un gasto que espera su movimiento de Mercado Pago) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0141 check.
-- (0141 header:) 0141 (erp-mejoras: quitar un flete asignado) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0140 check (the
-- «nothing written yet» checks of 0138 / 0139 turned into invariants: the owner has split invoices and linked roundings since).
-- (0140 header:) 0140 (erp-mejoras: corte Mercado Pago, saldo inicial de caja) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0139 check.
-- (0139 header:) 0139 (erp-mejoras: redondeo MP, Nº de cheque, nombre del insumo) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0138 check.
-- (0138 header:) 0138 (erp-mejoras: una factura con varios insumos) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0137 check.
-- (0137 header:) 0137 (erp-mejoras: filtro «Factura / comprobante» en Todas las operaciones) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0136 check.
-- (0136 header:) 0136 (erp-mejoras: Factura A en un pedido entregado) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0135 check.
-- (0135 header:) 0135 (erp-mejoras: Factura A en pedidos + impuesto débitos y créditos de Mercado Pago) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0134 check.
-- (0134 header:) 0134 (erp-mejoras: memoria del bot de WhatsApp) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0133 check.
-- (0133 header:) 0133 (erp-mejoras: socio del retiro desde la tabla) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0132 check.
-- (0132 header:) 0132 (erp-mejoras: todas las operaciones sin el par interno de Mercado Pago) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0131 check.
-- (0131 header:) 0131 (erp-mejoras: producción — edición, notas, hora, conteos) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0130 check.
-- (0130 header:) 0130 (alimento-balanceado-v1: revertir pago de gastos sin proveedor) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0129 check.
-- (0129 header:) 0129 (alimento-balanceado-v1: producción sin asignaciones) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0128 check.
-- (0128 header:) 0128 (alimento-balanceado-v1: un ingrediente por sección) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Includes every 0127 check.
-- (0127 header:) 0125–0127 (alimento-balanceado-v1) — PRODUCTION post-release checks, STRICTLY READ-ONLY. Run after the frontend is published and again
-- after the first feed category, purchase kg, freight split, monthly close or tag. Includes every 0124 check. The due list and the cash flow need an ADMIN session (the screens and apply-0123.sh P2 read them).
-- Output: check|GROUP|PASS/FAIL|label[ :: got …]  and  info|label|value.  No supplier name, e-mail, phone or bank identifier is printed.
WITH ann AS (SELECT a.*, (SELECT c.id FROM purchases c WHERE c.is_current AND purchase_chain_root(c.id) = a.purchase_root_id) AS cur FROM purchase_annulment a),
ends AS (SELECT a.financial_instrument_id AS ins, a.purchase_root_id AS root, a.amount FROM purchase_payment_allocation a JOIN financial_instrument i ON i.id = a.financial_instrument_id WHERE i.direction::text = 'RECEIVED'),
pi AS (SELECT a.entity_id::uuid AS root, (a.after_values ->> 'operation')::bigint AS op, (a.after_values ->> 'amount')::numeric AS amount FROM audit_events a WHERE a.action = 'PAY_INVOICE'),
c(grp, name, got, expected) AS (VALUES
  ('1_ESTADO', 'ledger 151 rows, last 0151', (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied), '151|0151'),
  ('1_ESTADO', '0151 ledger row = repository file (name + sha256[0..12]); void_delivered_order / undeliver_order definer, EXECUTE authenticated only; pedido_revert_delivery internal (no API EXECUTE)',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0151') || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.void_delivered_order(uuid,text)')) || '|' || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.undeliver_order(uuid,text)')) || '|' || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.pedido_revert_delivery(pedidos,text)')),
     '0151_ventas_anular_deshacer_entrega.sql:277a5afc453f|truefalsetruefalse|truefalsetruefalse|falsefalsefalsefalse'),
  ('1_ESTADO', '0151 report_sales_line: 18 columns (+ factura_a, canal, precio_final, subtotal_final), security_invoker, SELECT authenticated not anon; precio_final adds the 21 % IVA on Factura A (the view reads behind current_app_role: definition checked, not rows)',
     (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'report_sales_line')::text || '|'
       || (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'report_sales_line' AND column_name IN ('factura_a', 'canal', 'precio_final', 'subtotal_final'))::text || '|'
       || coalesce((SELECT array_to_string(reloptions, ',') FROM pg_class WHERE oid = 'public.report_sales_line'::regclass), '') || '|'
       || has_table_privilege('authenticated', 'public.report_sales_line', 'SELECT')::text || has_table_privilege('anon', 'public.report_sales_line', 'SELECT')::text || '|'
       || (position('1.21' IN pg_get_viewdef('public.report_sales_line'::regclass)) > 0)::text,
     '18|4|security_invoker=true|truefalse|true'),
  ('1_ESTADO', '0151 pedidos.voided_by (FK to perfiles) / void_reason; chk_pedidos_void_coherent; the guard lets delivered_by go back to NULL only on DELIVERED → PENDING',
     (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pedidos' AND column_name IN ('voided_by', 'void_reason'))::text || '|'
       || (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.pedidos'::regclass AND conname IN ('pedidos_voided_by_fkey', 'chk_pedidos_void_coherent'))::text || '|'
       || (SELECT (position('NEW.delivered_by IS NULL' IN p.prosrc) > 0)::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'pedidos_numero_entrega_guard'),
     '2|2|true'),
  ('1_ESTADO', '0151 annulled / un-delivered orders are consistent: every delivered order (outside the Feria) is charged its total; every annulled delivered order nets 0 in the client ledger and has no Factura A left; every pending order nets 0',
     (SELECT count(*) FROM pedidos p WHERE p.estado = 'DELIVERED' AND p.sales_session_id IS NULL AND NOT p.is_aggregated_retail AND coalesce((SELECT sum(l.signed_amount) FROM client_ledger l WHERE l.source_entity_type = 'pedido' AND l.source_entity_id = p.id::text), 0) <> (SELECT sum(x.subtotal) FROM pedido_lineas x WHERE x.pedido_id = p.id AND x.is_current) + CASE WHEN p.factura_a THEN round((SELECT sum(x.subtotal) FROM pedido_lineas x WHERE x.pedido_id = p.id AND x.is_current) * 0.21, 2) ELSE 0 END)::text || '|'
       || (SELECT count(*) FROM pedidos p WHERE p.voided_by IS NOT NULL AND (p.estado <> 'CANCELLED' OR coalesce((SELECT sum(l.signed_amount) FROM client_ledger l WHERE l.source_entity_type = 'pedido' AND l.source_entity_id = p.id::text), 0) <> 0 OR EXISTS (SELECT 1 FROM fiscal_document d WHERE d.pedido_id = p.id)))::text || '|'
       || (SELECT count(*) FROM pedidos p WHERE p.estado = 'PENDING' AND (coalesce((SELECT sum(l.signed_amount) FROM client_ledger l WHERE l.source_entity_type = 'pedido' AND l.source_entity_id = p.id::text), 0) <> 0 OR p.delivered_by IS NOT NULL OR p.delivered_date IS NOT NULL))::text,
     '0|0|0'),
  ('1_ESTADO', '0150 ledger row = repository file (name + sha256[0..12]); fin_cash_flow_detail definer, EXECUTE authenticated only; wa.confirm_withdrawal names the socio and the account, still internal',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0150') || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.fin_cash_flow_detail(date,date,text,text,text)')) || '|'
       || (SELECT (position('''socio_name''' IN p.prosrc) > 0 AND position('''account_name''' IN p.prosrc) > 0 AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))::text
             FROM pg_proc p WHERE p.oid = to_regprocedure('wa.confirm_withdrawal(bigint,uuid,integer)')),
     '0150_flujo_detalle_y_retiro_nombres.sql:1ec1c81fa766|truefalsetruefalse|true'),
  ('1_ESTADO', '0148 ledger row = repository file (name + sha256[0..12]); fin_purchase_mp_link offers only Mercado Pago outflows within one day of the expense date (security_invoker, SELECT authenticated only)',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0148') || '|'
       || (position('(abs((v.business_date - cur.economic_date)) <= 1)' IN pg_get_viewdef('public.fin_purchase_mp_link'::regclass)) > 0)::text || '|'
       || (SELECT coalesce(c.reloptions::text, '-') || ':' || coalesce(c.relacl::text, 'NULL') FROM pg_class c WHERE c.oid = 'public.fin_purchase_mp_link'::regclass),
     '0148_vincular_mp_misma_fecha.sql:3370cb754b23|true|{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'),
  ('1_ESTADO', '0149 ledger row = repository file (name + sha256[0..12]); wa_propose / wa_correct / wa_confirm / wa_context definer, EXECUTE authenticated only; the moved bodies and the new helpers without API EXECUTE',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0149') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('wa_propose', 'wa_correct', 'wa_confirm', 'wa_context')) || '|'
       || (SELECT count(*) || ':' || count(*) FILTER (WHERE has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE'))
             FROM pg_proc p WHERE p.pronamespace = 'wa'::regnamespace AND p.proname IN ('propose_0106', 'correct_0111', 'confirm_0111', 'context_0134', 'validate_payload_0111', 'selectable_socios', 'socio_check', 'confirm_withdrawal')),
     '0149_wa_retiro_socios.sql:537154ee8d27|wa_confirm:truefalsetruefalse,wa_context:truefalsetruefalse,wa_correct:truefalsetruefalse,wa_propose:truefalsetruefalse|8:0'),
  ('1_ESTADO', '0149 wa.draft accepts OWNER_WITHDRAWAL; every withdrawal draft is marked withdrawal, without invoice, receipt or Mercado Pago',
     (SELECT count(*) FROM pg_constraint WHERE conrelid = 'wa.draft'::regclass AND conname = 'draft_type_check' AND position('''OWNER_WITHDRAWAL''' IN pg_get_constraintdef(oid)) > 0) || '|'
       || (SELECT count(*) FROM wa.draft d WHERE d.type = 'OWNER_WITHDRAWAL' AND (NOT coalesce((d.payload ->> 'withdrawal')::boolean, false) OR d.payload ? 'fiscal' OR d.payload ? 'mp_source_id'
             OR coalesce(d.payload ->> 'method', '') = 'MERCADOPAGO')),
     '1|0'),
  ('1_ESTADO', '0149 every confirmed WhatsApp withdrawal is one RETIRO management event of its amount (out of the P&L expenses)',
     (SELECT count(*) FROM wa.draft d WHERE d.type = 'OWNER_WITHDRAWAL' AND d.state = 'CONFIRMED'
        AND NOT EXISTS (SELECT 1 FROM management_event e WHERE e.event_type::text = 'RETIRO' AND e.reason LIKE '%(WhatsApp ' || d.short_code || ')%'))::text, '0'),
  ('1_ESTADO', '0147 ledger row = repository file (name + sha256[0..12]); reverse_expense_payment definer without PAYMENT_IN_PLAN; payment_plan_item_covered leaves reversed payments out; both EXECUTE authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0147') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (position('PAYMENT_IN_PLAN:' IN p.prosrc) = 0)::text || (position('expense_payment_reversal' IN p.prosrc) > 0)::text, ',' ORDER BY p.proname)
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('reverse_expense_payment', 'payment_plan_item_covered')),
     '0147_revertir_pago_de_cuota.sql:985a8ac8feaa|payment_plan_item_covered:falsefalsetruefalse:truetrue,reverse_expense_payment:truefalsetruefalse:truetrue'),
  ('1_ESTADO', '0147 no cuota covered above its amount; every reversed cuota payment counts nothing for its cuota',
     (SELECT count(*) FROM payment_plan_item i WHERE payment_plan_item_covered(i.id) > i.amount)::text || '|'
       || (SELECT count(*) FROM expense_payment_reversal r JOIN payment_plan_item_link l ON l.financial_operation_id = r.payment_operation_id
            WHERE payment_plan_item_covered(l.item_id) > (SELECT i.amount FROM payment_plan_item i WHERE i.id = l.item_id))::text, '0|0'),
  ('1_ESTADO', '0146 ledger row = repository file (name + sha256[0..12]); register_sale_credit_note / annul_sale_fiscal_document definer, EXECUTE authenticated only; fiscal_number_key / fiscal_document_label / fiscal_document_no_duplicate internal; the trigger on fiscal_document; cancels_document_id; the three views read it, security_invoker, SELECT authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0146') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('register_sale_credit_note', 'annul_sale_fiscal_document', 'fiscal_number_key', 'fiscal_document_label', 'fiscal_document_no_duplicate')) || '|'
       || (SELECT string_agg(tgname || ':' || tgenabled::text, ',') FROM pg_trigger WHERE tgrelid = 'public.fiscal_document'::regclass AND NOT tgisinternal) || '|'
       || (SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = 'public.fiscal_document'::regclass AND attname = 'cancels_document_id' AND NOT attisdropped) || '|'
       || (SELECT string_agg(c.relname || ':' || (pg_get_viewdef(c.oid) LIKE '%cancels_document_id%')::text || ':' || coalesce(c.reloptions::text, '-') || ':' || coalesce(c.relacl::text, 'NULL'), ',' ORDER BY c.relname)
             FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('pnl_line_item', 'report_mp_facturar_dia', 'report_mp_facturar_mes')),
     '0146_comprobantes_duplicados_anular_nc.sql:8299ff1a6ac8|annul_sale_fiscal_document:truefalsetruefalse,fiscal_document_label:falsefalsefalsefalse,fiscal_document_no_duplicate:falsefalsefalsefalse,fiscal_number_key:falsefalsefalsefalse,register_sale_credit_note:truefalsetruefalse|trg_fiscal_document_no_duplicate:O|uuid|pnl_line_item:true:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres},report_mp_facturar_dia:true:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres},report_mp_facturar_mes:true:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'),
  ('1_ESTADO', '0146 every credit note with an invoice cancels an issued Factura A / B / C of the same client, dated on or after it; no invoice cancelled above its total',
     (SELECT count(*) FROM fiscal_document n JOIN fiscal_document o ON o.id = n.cancels_document_id
       WHERE n.document_type <> 'CREDIT_NOTE' OR n.direction <> 'DEBITO' OR o.direction <> 'DEBITO' OR o.document_type NOT IN ('INVOICE_A', 'INVOICE_B', 'INVOICE_C')
          OR n.cliente_id IS DISTINCT FROM o.cliente_id OR n.document_date < o.document_date)::text || '|'
       || (SELECT count(*) FROM fiscal_document o WHERE (SELECT coalesce(sum(n.total_amount), 0) FROM fiscal_document n WHERE n.cancels_document_id = o.id) > o.total_amount)::text, '0|0'),
  ('1_ESTADO', '0146 every annulled sales registration is gone (document and components) and its audit row holds its snapshot',
     (SELECT count(*) FROM audit_events a WHERE a.action = 'ANNUL_SALE_FISCAL_DOCUMENT'
       AND (EXISTS (SELECT 1 FROM fiscal_document d WHERE d.id::text = a.entity_id) OR EXISTS (SELECT 1 FROM fiscal_document_component c WHERE c.fiscal_document_id::text = a.entity_id)
            OR a.before_values -> 'fiscal_document' ->> 'id' IS DISTINCT FROM a.entity_id))::text, '0'),
  ('1_ESTADO', '0145 ledger row = repository file (name + sha256[0..12]); fin_operation_list (one overload) definer, EXECUTE authenticated only, its row carries tipo / amount / informativo again ([0145])',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0145') || '|'
       || (SELECT string_agg(p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (position('''tipo'', pg.tipo, ''amount'', pg.amount, ''informativo'', pg.informativo,' IN p.prosrc) > 0)::text
             || ':' || (p.prosrc LIKE '%[0145]%')::text, ',')
           FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fin_operation_list'),
     '0145_operaciones_importe.sql:d1ae568defbf|truefalsetruefalse:true:true'),
  ('1_ESTADO', '0144 ledger row = repository file (name + sha256[0..12]); change_expense_payment_date / fin_operation_list definer, EXECUTE authenticated only, the [0144] changes in the list body; expense_payment_date_change RLS on, SELECT authenticated only, its immutable trigger enabled',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0144') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (p.prosrc LIKE '%[0144]%')::text, ',' ORDER BY p.proname)
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('change_expense_payment_date', 'fin_operation_list')) || '|'
       || (SELECT c.relrowsecurity::text || ':' || coalesce(c.relacl::text, 'NULL') FROM pg_class c WHERE c.oid = to_regclass('public.expense_payment_date_change')) || '|'
       || (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',') FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.expense_payment_date_change') AND NOT t.tgisinternal),
     '0144_fecha_pago_y_operaciones.sql:a2c6069797a4|change_expense_payment_date:truefalsetruefalse:false,fin_operation_list:truefalsetruefalse:true|true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}|trg_expense_payment_date_change_immutable:O'),
  ('2_FECHA_PAGO', 'every payment date change: the old payment reversed by ITS reversal (same root, operation and amount), the new payment a payment of the same expense on the new date, same account and amount, and the old / new dates are those of the operations',
     (SELECT count(*) FROM expense_payment_date_change d
       WHERE NOT EXISTS (SELECT 1 FROM expense_payment_reversal r WHERE r.id = d.reversal_id AND r.payment_operation_id = d.old_operation_id
                           AND r.reversal_operation_id = d.reversal_operation_id AND r.purchase_root_id = d.purchase_root_id AND r.amount = d.amount AND r.effective_date = d.old_date)
          OR NOT EXISTS (SELECT 1 FROM expense_payable_payment ep JOIN expense_payable e ON e.id = ep.payable_id
                          WHERE ep.financial_operation_id = d.new_operation_id AND e.purchase_root_id = d.purchase_root_id AND ep.amount = d.amount AND ep.effective_date = d.new_date)
          OR (SELECT string_agg(p.financial_account_id::text || ':' || p.signed_amount || ':' || p.effective_date, ',') FROM financial_posting p WHERE p.financial_operation_id = d.new_operation_id)
               IS DISTINCT FROM d.financial_account_id::text || ':' || (-d.amount)::numeric(15,2) || ':' || d.new_date
          OR (SELECT effective_date FROM financial_operation WHERE id = d.old_operation_id) IS DISTINCT FROM d.old_date
          OR d.new_date > (d.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::text, '0'),
  ('2_FECHA_PAGO', 'every payment date change has its audit row (CHANGE_PAYMENT_DATE with the change id)',
     (SELECT count(*) FROM expense_payment_date_change d WHERE NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.action = 'CHANGE_PAYMENT_DATE'
        AND a.entity_id = d.purchase_root_id::text AND (a.after_values ->> 'change_id')::bigint = d.id))::text, '0'),
  ('1_ESTADO', '0143 ledger row = repository file (name + sha256[0..12]); attach_fiscal_document_file definer, EXECUTE authenticated only; the three views security_invoker, SELECT authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0143') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'attach_fiscal_document_file') || '|'
       || (SELECT string_agg(c.relname || ':' || coalesce(c.reloptions::text, '-') || ':' || coalesce(c.relacl::text, 'NULL'), ',' ORDER BY c.relname) FROM pg_class c
             WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('mp_cobro', 'report_mp_facturar_dia', 'report_mp_facturar_mes')),
     '0143_facturar_cobros_mp.sql:d7309c11948f|attach_fiscal_document_file:truefalsetruefalse|mp_cobro:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres},report_mp_facturar_dia:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres},report_mp_facturar_mes:{security_invoker=true}:{postgres=arwdDxtm/postgres,authenticated=r/postgres}'),
  ('1_ESTADO', '0142 ledger row = repository file (name + sha256[0..12]); annul_expense / fin_operation_list definer, EXECUTE authenticated only, the [0142] change in their bodies; the guard invoker without API EXECUTE, its trigger enabled',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0142') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (p.prosrc LIKE '%[0142]%')::text, ',' ORDER BY p.proname)
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('annul_expense', 'fin_operation_list', 'fin_annulled_mp_settlement_guard')) || '|'
       || (SELECT string_agg(t.tgname || ':' || t.tgenabled::text, ',') FROM pg_trigger t WHERE t.tgname = 'trg_pms_annulled_guard'),
     '0142_anular_gasto_esperando_mp.sql:74404160901b|annul_expense:truefalsetruefalse:true,fin_annulled_mp_settlement_guard:falsefalsefalsefalse:false,fin_operation_list:truefalsetruefalse:true|trg_pms_annulled_guard:O'),
  ('1_ESTADO', '0142: no annulled expense is linked to a Mercado Pago movement, and none waits for one',
     (SELECT count(*) FROM purchase_mp_settlement s WHERE EXISTS (SELECT 1 FROM purchase_annulment a WHERE a.purchase_root_id = s.purchase_root_id))::text || '|'
       || (SELECT count(*) FROM fin_purchase_mp_link v WHERE EXISTS (SELECT 1 FROM purchase_annulment a WHERE a.purchase_root_id = v.purchase_root_id))::text, '0|0'),
  ('1_ESTADO', '0141 ledger row = repository file (name + sha256[0..12]); unallocate_feed_freight definer, EXECUTE authenticated only, pinned search_path',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0141') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || array_to_string(p.proconfig, ','), ',')
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'unallocate_feed_freight'),
     '0141_quitar_flete_asignado.sql:615f6d9a29a0|unallocate_feed_freight:truefalsetruefalse:search_path=public, pg_temp'),
  ('1_ESTADO', '0141: no feed freight allocated above its total',
     (SELECT count(*) FROM (SELECT a.freight_purchase_root_id FROM feed_freight_allocation a GROUP BY 1
        HAVING sum(a.amount) > (SELECT p.amount_total FROM purchases p WHERE p.is_current AND purchase_chain_root(p.id) = a.freight_purchase_root_id)) q)::text, '0'),
  ('1_ESTADO', '0140 ledger row = repository file (name + sha256[0..12]); register_cash_opening definer, the cutover / balance helpers, EXECUTE authenticated only; the cutover is 2026-12-01',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0140') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('corte_clasificacion_mp', 'register_cash_opening', 'fin_account_balance_on')) || '|'
       || corte_clasificacion_mp()::text,
     '0140_corte_mp_y_saldo_inicial_caja.sql:af46424168ca|corte_clasificacion_mp:falsefalsetruefalse,fin_account_balance_on:falsefalsetruefalse,register_cash_opening:truefalsetruefalse|2026-12-01'),
  ('1_ESTADO', '0140 cash_opening_count: RLS on, SELECT authenticated only, the ADMIN policy; empty (nothing written)',
     (SELECT c.relrowsecurity::text || ':' || coalesce(c.relacl::text, 'NULL') FROM pg_class c WHERE c.oid = to_regclass('public.cash_opening_count')) || '|'
       || (SELECT string_agg(policyname || ':' || cmd, ',') FROM pg_policies WHERE schemaname = 'public' AND tablename = 'cash_opening_count') || '|'
       || (SELECT count(*) FROM cash_opening_count)::text,
     'true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}|cash_opening_count_admin_select:SELECT|0'),
  ('1_ESTADO', '0140 the cutover in force: no pending outflow before 01/12/2026 is current or counted by the month close; their provisional postings untouched',
     (SELECT count(*) FROM mp_pending_outflow p WHERE p.kind IN ('PAYOUT', 'OUTBOUND') AND p.occurred_date < DATE '2026-12-01'
        AND NOT EXISTS (SELECT 1 FROM mp_pending_outflow_resolution r WHERE r.pending_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM financial_posting fp WHERE fp.financial_operation_id = p.provisional_operation_id))::text || '|'
       || (SELECT pending_count FROM mp_pending_classification_totals('2026-01-01', '2026-11-30'))::text,
     '0|0'),
  ('1_ESTADO', '0139 ledger row = repository file (name + sha256[0..12]); settle_purchase_mp / fin_operation_list definer, EXECUTE authenticated only, the [0139] changes in their bodies; the rename trigger without API EXECUTE',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0139') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (p.prosrc LIKE '%[0139]%')::text, ',' ORDER BY p.proname)
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('settle_purchase_mp', 'fin_operation_list', 'expense_category_feed_rename')),
     '0139_redondeo_mp_cheque_insumo.sql:72749a4d276f|expense_category_feed_rename:falsefalsefalsefalse:false,fin_operation_list:truefalsetruefalse:true,settle_purchase_mp:truefalsetruefalse:true'),
  ('1_ESTADO', '0139 purchase_mp_settlement.rounding (|x| <= 1, default 0), the rename trigger on expense_category; the rounding line in pnl_line_item',
     (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.purchase_mp_settlement') AND a.attname = 'rounding') || '|'
       || (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'chk_purchase_mp_settlement_rounding') || '|'
       || (SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_expense_category_feed_rename' AND tgenabled = 'O')::text || '|'
       || (pg_get_viewdef('public.pnl_line_item'::regclass) LIKE '%purchase_mp_rounding%')::text,
     'numeric(15,2)|CHECK ((abs(rounding) <= 1.00))|1|true'),
  ('1_ESTADO', '0139: every recorded rounding within $1', (SELECT count(*) FROM purchase_mp_settlement WHERE abs(rounding) > 1)::text, '0'),
  ('1_ESTADO', '0139: every linked Mercado Pago payment posts its purchase amount + its rounding (exact links: rounding 0)',
     (SELECT count(*) FROM purchase_mp_settlement s JOIN financial_posting p ON p.financial_operation_id = s.financial_operation_id WHERE -p.signed_amount <> s.amount + s.rounding)::text, '0'),
  ('1_ESTADO', '0138 ledger row = repository file (name + sha256[0..12]); set_feed_purchase_parts definer, feed_share invoker, both EXECUTE authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0138') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_feed_purchase_parts', 'feed_share')),
     '0138_compra_insumos_varios.sql:6fd4eaa5e3b8|feed_share:falsefalsetruefalse,set_feed_purchase_parts:truefalsetruefalse'),
  ('1_ESTADO', '0138 feed_purchase_part: RLS on, SELECT authenticated only, the ADMIN policy; report_feed_purchase with part_position / purchase_quantity_kg at the end',
     (SELECT c.relrowsecurity::text || ':' || coalesce(c.relacl::text, 'NULL') FROM pg_class c WHERE c.oid = to_regclass('public.feed_purchase_part')) || '|'
       || (SELECT string_agg(policyname || ':' || cmd, ',') FROM pg_policies WHERE schemaname = 'public' AND tablename = 'feed_purchase_part') || '|'
       || (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = to_regclass('public.report_feed_purchase') AND attnum > 18 AND NOT attisdropped),
     'true:{postgres=arwdDxtm/postgres,authenticated=r/postgres}|feed_purchase_part_admin_select:SELECT|part_position,purchase_quantity_kg'),
  ('1_ESTADO', '0138: every split invoice has two or more ingredients', (SELECT count(*) FROM (SELECT purchase_root_id FROM feed_purchase_part GROUP BY 1 HAVING count(*) < 2) q)::text, '0'),
  ('1_ESTADO', '0138: the kg of every split purchase = the sum of its ingredients',
     (SELECT count(*) FROM feed_purchase_quantity q WHERE EXISTS (SELECT 1 FROM feed_purchase_part p WHERE p.purchase_root_id = q.purchase_root_id)
        AND q.quantity_kg <> (SELECT sum(p.quantity_kg) FROM feed_purchase_part p WHERE p.purchase_root_id = q.purchase_root_id))::text, '0'),
  ('1_ESTADO', '0137 ledger row = repository file (name + sha256[0..12]); fin_operation_list: one overload, + p_comprobante, definer, EXECUTE authenticated only, the [0137] filter in its body',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0137') || '|'
       || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fin_operation_list')::text || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (p.prosrc LIKE '%[0137]%')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text)')),
     '0137_filtro_comprobante_operaciones.sql:ef985654cf6c|1|truefalsetruefalse:true'),
  ('1_ESTADO', '0136 ledger row = repository file (name + sha256[0..12]); set_order_invoice_a definer, EXECUTE authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0136') || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_order_invoice_a(uuid,boolean,text)')),
     '0136_factura_a_pedido_entregado.sql:fc54bbe59b0b|truefalsetruefalse'),
  ('1_ESTADO', '0135 ledger row = repository file (name + sha256[0..12]); set_sale_invoice_number definer, client_cuit / tax_is_debcred_mp invoker, EXECUTE authenticated only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0135') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('client_cuit', 'set_sale_invoice_number', 'tax_is_debcred_mp')),
     '0135_factura_a_y_debcred_mp.sql:754ef72d3a2d|client_cuit:falsefalsetruefalse,set_sale_invoice_number:truefalsetruefalse,tax_is_debcred_mp:falsefalsetruefalse'),
  ('1_ESTADO', 'Factura A: every delivered Factura A order has exactly one issued INVOICE_A of its client with its IVA 21 % débito; the client ledger of the order = its invoice total',
     (SELECT count(*) FROM pedidos p WHERE p.factura_a AND p.estado = 'DELIVERED' AND (
        (SELECT count(*) FROM fiscal_document d WHERE d.pedido_id = p.id AND d.document_type = 'INVOICE_A' AND d.direction = 'DEBITO' AND d.cliente_id = p.cliente_id) <> 1
        OR (SELECT d.total_amount - d.net_amount FROM fiscal_document d WHERE d.pedido_id = p.id) IS DISTINCT FROM
           (SELECT sum(c.tax_amount) FROM fiscal_document_component c JOIN fiscal_document d ON d.id = c.fiscal_document_id WHERE d.pedido_id = p.id AND c.tax_kind = 'IVA' AND c.direction = 'DEBITO' AND c.rate_applied = 21)
        OR (SELECT d.net_amount FROM fiscal_document d WHERE d.pedido_id = p.id) IS DISTINCT FROM (SELECT sum(l.subtotal) FROM pedido_lineas l WHERE l.pedido_id = p.id AND l.is_current)
        OR (SELECT d.total_amount FROM fiscal_document d WHERE d.pedido_id = p.id) IS DISTINCT FROM
           (SELECT sum(signed_amount) FROM client_ledger l WHERE l.source_entity_type = 'pedido' AND l.source_entity_id = p.id::text)))::text
       || '|' || (SELECT count(*) FROM fiscal_document d WHERE d.pedido_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pedidos p WHERE p.id = d.pedido_id AND p.factura_a AND p.estado = 'DELIVERED'))::text,
     '0|0'),
  ('1_ESTADO', 'Mercado Pago débitos y créditos: every inflow tax of the report sync is the 0.6 % one (named «Imp. débitos y créditos MP», in the period report)',
     (SELECT count(*) FILTER (WHERE NOT tax_is_debcred_mp(external_ref)) FROM financial_operation WHERE external_ref LIKE 'MP:MPA:%:TAX')::text, '0'),
  ('1_ESTADO', '0134 ledger row = repository file (name + sha256[0..12]); wa_note_reply / wa_context definer, EXECUTE authenticated only; wa_context returns the history',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0134') || '|'
       || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('wa_context', 'wa_note_reply')) || '|'
       || (SELECT (prosrc LIKE '%''history''%')::text FROM pg_proc WHERE oid = coalesce(to_regprocedure('wa.context_0134(bigint)'), to_regprocedure('public.wa_context(bigint)'))),
     '0134_wa_memoria_conversacion.sql:eac677c947f6|wa_context:truefalsetruefalse,wa_note_reply:truefalsetruefalse|true'),
  ('6_WHATSAPP', 'bot replies only on accepted messages, 1–1000 characters, each with its time',
     (SELECT count(*)::text FROM wa.inbound_message WHERE bot_reply IS NOT NULL AND (outcome <> 'ACCEPTED' OR bot_reply_at IS NULL OR length(bot_reply) NOT BETWEEN 1 AND 1000)), '0'),
  ('1_ESTADO', '0133 ledger row = repository file (name + sha256[0..12]); set_withdrawal_socio definer, EXECUTE authenticated only; fin_operation_list carries the socio',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0133') || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_withdrawal_socio(bigint,uuid,text)')) || '|'
       || (SELECT (prosrc LIKE '%[0133]%')::text FROM pg_proc WHERE oid = to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text)')),
     '0133_retiro_socio_desde_tabla.sql:2ff7988b107e|truefalsetruefalse|true'),
  ('5_RETIROS', 'every withdrawal socio is a Retiros de socios subcategory, and a compensation carries the socio of its withdrawal',
     (SELECT count(*)::text FROM management_event e
       WHERE (e.socio_category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM expense_category c JOIN expense_category_group g ON g.id = c.group_id
                                                              WHERE c.id = e.socio_category_id AND g.kind = 'OWNER_WITHDRAWAL'))
          OR (e.compensates_event_id IS NOT NULL AND e.socio_category_id IS DISTINCT FROM (SELECT o.socio_category_id FROM management_event o WHERE o.id = e.compensates_event_id))),
     '0'),
  ('1_ESTADO', '0132 ledger row = repository file (name + sha256[0..12]); fin_operation_list: one signature, definer, EXECUTE authenticated only, the MP pair filter in its body',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0132') || '|'
       || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fin_operation_list')::text || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text || ':' || (p.prosrc LIKE '%[0132]%')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text)')),
     '0132_operaciones_sin_par_mp.sql:891cc12ad227|1|truefalsetruefalse:true'),
  ('4_MP', 'every classified Mercado Pago outflow: its provisional + release net to zero (left out of Todas las operaciones without changing any total)',
     (SELECT count(*)::text FROM mp_pending_outflow p JOIN mp_pending_outflow_resolution r ON r.pending_id = p.id
       WHERE (SELECT sum(signed_amount) FROM financial_posting WHERE financial_operation_id IN (p.provisional_operation_id, r.reversal_operation_id)) <> 0),
     '0'),
  ('1_ESTADO', '0131 ledger row = repository file (name + sha256[0..12]); its seven RPCs definer, EXECUTE authenticated only; the two tables RLS, SELECT only',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0131') || '|'
       || (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('edit_production_day', 'list_bird_counts', 'list_production_day_edits', 'list_production_days', 'register_bird_count', 'register_production_day', 'void_bird_count') AND p.prosecdef
             AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
             AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE'))::text || '|'
       || (SELECT string_agg(relname || ':' || relrowsecurity || ':' || has_table_privilege('authenticated', oid, 'SELECT') || has_table_privilege('authenticated', oid, 'INSERT')
             || has_table_privilege('authenticated', oid, 'UPDATE') || has_table_privilege('authenticated', oid, 'DELETE'), ',' ORDER BY relname)
             FROM pg_class WHERE oid IN (to_regclass('public.bird_count'), to_regclass('public.flock_day_note'))),
     '0131_produccion_edicion_y_conteos.sql:59aa9785da1f|7|bird_count:true:truefalsefalsefalse,flock_day_note:true:truefalsefalsefalse'),
  ('3_PRODUCCION', 'bird counts and their adjustments agree: a valid count with a difference has its adjustment in force with the same difference; a deleted count has none',
     (SELECT count(*)::text FROM public.bird_count b LEFT JOIN public.population_events pe ON pe.id = b.population_event_id
       WHERE b.population_event_id IS NOT NULL
         AND ((b.voided_at IS NULL AND (pe.id IS NULL OR NOT pe.is_current OR b.counted - b.computed <> pe.delta))
           OR (b.voided_at IS NOT NULL AND pe.is_current))),
     '0'),
  ('3_PRODUCCION', 'every valid count adjustment has its count (an adjustment written outside the ERP would break «only the last count»)',
     (SELECT count(*)::text FROM population_events pe WHERE pe.event_type = 'COUNT_ADJUSTMENT' AND pe.is_current AND NOT EXISTS (SELECT 1 FROM bird_count b WHERE b.population_event_id = pe.id)),
     '0'),
  ('1_ESTADO', '0130 ledger row = repository file (name + sha256[0..12]); the RPC definer, EXECUTE authenticated only; the classifier labels the reversal',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0130') || '|'
       || (SELECT p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text
             || has_function_privilege('service_role', p.oid, 'EXECUTE')::text FROM pg_proc p WHERE p.oid = to_regprocedure('public.reverse_expense_payment(uuid,bigint,text,character varying)'))
       || '|' || (SELECT kind || ':' || label FROM fin_movement_class('ADJUSTMENT', 'EXPENSE-PAYMENT-REVERSAL:1')),
     '0130_gastos_revertir_pago.sql:ead740857618|truefalsetruefalse|PAGO:Reversión de pago'),
  ('2_REVERSIONES', 'every reversal: an expense without supplier, its reversal operation on the original date and account for the same amount, the expense pending again',
     (SELECT count(*)::text FROM expense_payment_reversal r
        LEFT JOIN financial_posting p ON p.financial_operation_id = r.reversal_operation_id
       WHERE p.id IS NULL OR p.financial_account_id <> r.financial_account_id OR p.signed_amount <> r.amount OR p.effective_date <> r.effective_date
          OR EXISTS (SELECT 1 FROM purchases c WHERE c.is_current AND purchase_chain_root(c.id) = r.purchase_root_id AND (c.supplier_id IS NOT NULL OR c.paid_operation_id IS NOT NULL))),
     '0'),
  ('1_ESTADO', '0129 ledger row = repository file (name + sha256[0..12]); only close_flock reads operator_assignments; no policy reads it',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0129') || '|'
       || (SELECT string_agg(p.proname, ',' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc LIKE '%operator_assignments%') || '|'
       || (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND (coalesce(qual, '') LIKE '%operator_assignments%' OR coalesce(with_check, '') LIKE '%operator_assignments%')),
     '0129_produccion_sin_asignaciones.sql:38d990005d6c|close_flock|0'),
  ('1_ESTADO', '0129 the four operator SELECT policies are role-only',
     (SELECT string_agg(policyname || '=' || qual, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND policyname IN ('flocks_operator_assigned',
        'daily_production_operator_select', 'population_events_operator_select', 'flock_feed_assignment_operator_select')),
     'daily_production_operator_select=(current_app_role() = ''OPERATOR''::text),flock_feed_assignment_operator_select=(current_app_role() = ''OPERATOR''::text),flocks_operator_assigned=(current_app_role() = ''OPERATOR''::text),population_events_operator_select=(current_app_role() = ''OPERATOR''::text)'),
  ('1_ESTADO', '0128 ledger row = repository file (name + sha256[0..12]); the composition key is (version, ingredient, section)',
     (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0128') || '|'
       || (SELECT coalesce(string_agg(conname, ',' ORDER BY conname), '-') FROM pg_constraint WHERE conrelid = 'public.feed_formula_line'::regclass AND contype = 'u'),
     '0128_alimento_ingrediente_por_seccion.sql:d9cf0e7bf151|feed_formula_line_version_ingredient_section_key'),
  ('1_ESTADO', '0125 / 0126 / 0127 ledger rows = repository files (name + sha256[0..12])',
     (SELECT string_agg(version || ':' || filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0125', '0126', '0127')),
     '0125:0125_alimento_recetas_fabricaciones_cierre.sql:ef7e02441be9,0126:0126_alimento_costo_y_resultados.sql:8064aebf7cab,0127:0127_gastos_etiquetas.sql:a01a1d17c4ba'),
  ('1_ESTADO', 'the 0125–0127 RPCs: definer, EXECUTE authenticated only; the cost start is 2026-11-01',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('allocate_feed_freight', 'close_feed_month', 'reopen_feed_month', 'set_expense_category_feed', 'set_feed_formula_comment',
          'set_feed_purchase_quantity', 'set_feed_type_active', 'set_feed_type_standard_batch', 'set_purchase_tag')) || '|' || feed_cost_start()::text,
     'allocate_feed_freight:truefalsetruefalse,close_feed_month:truefalsetruefalse,reopen_feed_month:truefalsetruefalse,set_expense_category_feed:truefalsetruefalse,set_feed_formula_comment:truefalsetruefalse,set_feed_purchase_quantity:truefalsetruefalse,set_feed_type_active:truefalsetruefalse,set_feed_type_standard_batch:truefalsetruefalse,set_purchase_tag:truefalsetruefalse|2026-11-01'),
  ('2_ALIMENTO', 'every freight split goes from a current feed-freight expense to current feed-ingredient purchases with kg, never above the freight',
     (SELECT count(*) FROM (SELECT fa.freight_purchase_root_id, sum(fa.amount) AS s FROM feed_freight_allocation fa GROUP BY 1) a
        WHERE a.s > (SELECT pu.amount_total FROM purchases pu WHERE pu.is_current AND purchase_chain_root(pu.id) = a.freight_purchase_root_id)
           OR NOT EXISTS (SELECT 1 FROM purchases pu JOIN expense_category ec ON ec.id = pu.expense_category_id WHERE pu.is_current AND purchase_chain_root(pu.id) = a.freight_purchase_root_id AND ec.is_feed_freight))::text
       || '|' || (SELECT count(*) FROM feed_freight_allocation fa WHERE NOT EXISTS (SELECT 1 FROM feed_purchase_quantity q WHERE q.purchase_root_id = fa.purchase_root_id AND NOT q.no_freight))::text,
     '0|0'),
  ('2_ALIMENTO', 'feed stock months: closed in order (no closed month after an open gap), each closed month counted at its month end',
     (SELECT count(*) FROM feed_stock_period p WHERE p.status = 'CLOSED' AND NOT EXISTS (SELECT 1 FROM feed_inventory_count c WHERE c.count_date = (p.period + interval '1 month - 1 day')::date))::text
       || '|' || (SELECT count(*) FROM feed_stock_period p WHERE p.period > (SELECT min(period) FROM feed_stock_period)
                    AND NOT EXISTS (SELECT 1 FROM feed_stock_period q WHERE q.period = (p.period - interval '1 month')::date))::text,
     '0|0'),
  ('2_ALIMENTO', 'no manufacturing registered in a closed feed month after it was closed',
     (SELECT count(*) FROM feed_manufacturing m JOIN feed_stock_period p ON p.period = date_trunc('month', m.manufacturing_date)::date
       WHERE p.status = 'CLOSED' AND m.created_at > p.closed_at)::text, '0'),
  ('2_ETIQUETAS', 'every tag is on an existing purchase chain root and an existing tag',
     (SELECT count(*) FROM purchase_tag t WHERE purchase_chain_root(t.purchase_root_id) <> t.purchase_root_id OR NOT EXISTS (SELECT 1 FROM projects pr WHERE pr.id = t.project_id))::text, '0'),
  ('1_ESTADO', 'fin_operation_list: only the 0137 signature (tag + comprobante filters)', (to_regprocedure('public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text)') IS NOT NULL)::text
       || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fin_operation_list')::text, 'true|1'),
  ('1_ESTADO', '0124 ledger row = repository file (name + sha256[0..12])', (SELECT filename || ':' || left(sha256, 12) FROM migration_ledger.applied WHERE version = '0124'), '0124_gastos_anular_y_editar.sql:29c7e0876269'),
  ('1_ESTADO', 'annul_expense: definer, EXECUTE authenticated only; the payment guard no API EXECUTE',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('annul_expense', 'fin_annulled_payment_guard')),
     'annul_expense:truefalsetruefalse,fin_annulled_payment_guard:truefalsefalsefalse'),
  ('2_ANULACIONES', 'every annulled expense has nothing paid, allocated or linked to a Mercado Pago movement (0142: a waiting link stays as history), and its current version is the one annulled',
     (SELECT count(*) FROM ann a WHERE a.cur IS DISTINCT FROM a.purchase_id OR purchase_allocated_amount(a.purchase_root_id) > 0
        OR EXISTS (SELECT 1 FROM expense_payable e WHERE e.purchase_root_id = a.purchase_root_id AND expense_payable_paid(e.id) > 0)
        OR EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = a.purchase_root_id))::text, '0'),
  ('2_ANULACIONES', 'every annulled supplier expense has its REVERSAL (−total) in the supplier ledger; none without supplier has one',
     (SELECT count(*) FROM ann a WHERE (a.supplier_id IS NOT NULL) <> (a.supplier_ledger_id IS NOT NULL)
        OR (a.supplier_ledger_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM supplier_ledger s WHERE s.id = a.supplier_ledger_id AND s.movement_type::text = 'REVERSAL' AND s.signed_amount = -a.amount_total)))::text, '0'),
  ('2_ANULACIONES', 'an annulled expense is in no read model: pending, invoices, calendar',
     ((SELECT count(*) FROM fin_expense_payables WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann))
       + (SELECT count(*) FROM fin_purchase_payment_status WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann))
       + (SELECT count(*) FROM fin_payment_calendar WHERE purchase_root_id IN (SELECT purchase_root_id FROM ann)))::text, '0'),   -- P&L: an ADMIN view, covered by fin_expense_annul B-6
  ('2_ANULACIONES', 'no pending expense paid above its amount in force (current version)', (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > expense_payable_amount(e.id))::text, '0'),
  ('1_ESTADO', '0121 / 0122 / 0123 ledger rows = repository files (name + sha256[0..12])',
     (SELECT string_agg(filename || ':' || left(sha256, 12), ',' ORDER BY version) FROM migration_ledger.applied WHERE version IN ('0121', '0122', '0123')),
     '0121_cuentas_a_pagar_plan_pagos.sql:dfc3c04ab3d7,0122_caja_flujo_de_caja.sql:2c6f9ec55c65,0123_cartera_cheques_endoso.sql:8c16fba1cdce'),
  ('1_ESTADO', 'the five new RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('set_payment_plan', 'pay_plan_item', 'issue_plan_item_instruments', 'fin_cash_flow', 'endorse_cheque_to_payable')),
     'endorse_cheque_to_payable:truefalsetruefalse,fin_cash_flow:truefalsetruefalse,issue_plan_item_instruments:truefalsetruefalse,pay_plan_item:truefalsetruefalse,set_payment_plan:truefalsetruefalse'),
  ('1_ESTADO', 'the three RPCs: definer, EXECUTE authenticated only',
     (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_operation_list', 'fin_operation_timeline', 'pay_purchase_invoice')),
     'fin_operation_list:truefalsetruefalse,fin_operation_timeline:truefalsetruefalse,pay_purchase_invoice:truefalsetruefalse'),
  ('1_ESTADO', 'application SECURITY DEFINER set = 189 (+ attach_fiscal_document_file in 0143, + change_expense_payment_date in 0144, + register_sale_credit_note and annul_sale_fiscal_document in 0146, + fin_cash_flow_detail in 0150, + void_delivered_order and undeliver_order in 0151)', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable'), '189'),
  ('2_PLANES', 'every plan in force adds up to at most what its obligation had when it was set; no item covered above its amount',
     (SELECT count(*) FROM payment_plan_item i WHERE payment_plan_item_covered(i.id) > i.amount)::text, '0'),
  ('2_PLANES', 'every endorsement against an invoice is ONE allocation of an ENDORSED client cheque to that supplier, never above the cheque',
     (SELECT count(*) FROM ends e JOIN financial_instrument i ON i.id = e.ins JOIN purchases p ON p.id = e.root
       WHERE i.estado::text NOT IN ('ENDORSED', 'REJECTED') OR e.amount > i.amount OR i.endorsed_to_supplier_id IS DISTINCT FROM (SELECT c.supplier_id FROM purchases c WHERE c.is_current AND purchase_chain_root(c.id) = e.root))::text, '0'),
  ('2_PAGOS', 'every invoice paid from its row is ONE supplier payment, ONE posting on a cash or bank account (never Mercado Pago) and ONE allocation of the same amount to that invoice',
     (SELECT count(*)::text FROM pi WHERE (SELECT o.operation_type::text FROM financial_operation o WHERE o.id = pi.op) IS DISTINCT FROM 'SUPPLIER_PAYMENT'
        OR (SELECT count(*) FROM financial_posting p WHERE p.financial_operation_id = pi.op) <> 1
        OR EXISTS (SELECT 1 FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id WHERE p.financial_operation_id = pi.op AND (a.account_type::text NOT IN ('CASH', 'BANK_ACCOUNT') OR p.signed_amount <> -pi.amount))
        OR (SELECT count(*) || ':' || sum(x.amount) FROM purchase_payment_allocation x WHERE x.financial_operation_id = pi.op AND x.purchase_root_id = pi.root) <> ('1:' || pi.amount)), '0'),
  ('2_PAGOS', 'no current supplier invoice below what is allocated to it; no supplier payment allocated above what it paid; no pending expense paid above its amount',
     ((SELECT count(*) FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total)
       + (SELECT count(*) FROM financial_operation o WHERE o.operation_type::text = 'SUPPLIER_PAYMENT'
            AND coalesce((SELECT sum(a.amount) FROM purchase_payment_allocation a WHERE a.financial_operation_id = o.id), 0) > coalesce((SELECT -sum(p.signed_amount) FROM financial_posting p WHERE p.financial_operation_id = o.id), 0))
       + (SELECT count(*) FROM expense_payable e WHERE expense_payable_paid(e.id) > e.amount))::text, '0'),
  ('3_INTEGRIDAD', 'the transfer 9593 (payout 186516120301, Mercado Pago → BNA, 3,200,000.00) as recorded',
     (SELECT o.operation_type || ':' || o.external_ref || ':' || string_agg(a.nombre || '=' || p.signed_amount, ',' ORDER BY p.signed_amount)
        FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id JOIN financial_account a ON a.id = p.financial_account_id WHERE o.id = 9593 GROUP BY o.operation_type, o.external_ref),
     'TRANSFER:MP-PAYOUT-TRANSFER:186516120301:Mercado Pago=-3200000.00,BNA=3200000.00'),
  ('3_INTEGRIDAD', 'no Mercado Pago posting since the 0091 invariant without its movement or an audited exception',
     (SELECT count(*) FROM financial_posting p JOIN financial_account a ON a.id = p.financial_account_id
       WHERE a.nombre = 'Mercado Pago' AND a.account_type = 'EXTERNAL_SERVICE' AND p.created_at > (SELECT applied_at FROM migration_ledger.applied WHERE version = '0091')
         AND NOT EXISTS (SELECT 1 FROM mp_reconciliation r WHERE r.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM mp_source_exception e WHERE e.financial_operation_id = p.financial_operation_id)
         AND NOT EXISTS (SELECT 1 FROM financial_operation o WHERE o.id = p.financial_operation_id AND o.source_entity_type = 'phase31_opening'))::text, '0'))
SELECT 'check|' || grp || '|' || CASE WHEN got IS NULL THEN 'UNKNOWN' WHEN got = expected THEN 'PASS' ELSE 'FAIL' END || '|' || name
       || CASE WHEN got IS DISTINCT FROM expected THEN ' :: got ' || coalesce(got, 'NULL') ELSE '' END FROM c
UNION ALL SELECT 'info|0146 issued documents with the same number as ARCA identifies it (expected none after the owner annulled Factura B 68 of 03/12)|'
       || coalesce((SELECT string_agg(document_type || ' ' || external_number || ' ' || document_date, '; ' ORDER BY document_type, document_date) FROM fiscal_document d
            WHERE d.direction = 'DEBITO' AND EXISTS (SELECT 1 FROM fiscal_document o WHERE o.direction = 'DEBITO' AND o.document_type = d.document_type AND o.id <> d.id
              AND fiscal_number_key(o.external_number) = fiscal_number_key(d.external_number))), 'none')
       || ' · annulled registrations: ' || (SELECT count(*) FROM audit_events WHERE action = 'ANNUL_SALE_FISCAL_DOCUMENT')
UNION ALL SELECT 'info|feed: categories marked (ingredient · freight) · purchases with kg · freight splits · closed months · tagged expenses|'
  || (SELECT count(*) FILTER (WHERE feed_ingredient_id IS NOT NULL) || ' · ' || count(*) FILTER (WHERE is_feed_freight) FROM expense_category) || ' · ' || (SELECT count(*) FROM feed_purchase_quantity)
  || ' · ' || (SELECT count(*) FROM feed_freight_allocation) || ' · ' || (SELECT count(*) FROM feed_stock_period WHERE status = 'CLOSED') || ' · ' || (SELECT count(*) FROM purchase_tag)
UNION ALL SELECT 'info|orders (delivered · pending · cancelled · annulled after delivery · sent back to pending)|' || (SELECT count(*) FILTER (WHERE estado = 'DELIVERED') || ' · ' || count(*) FILTER (WHERE estado = 'PENDING') || ' · ' || count(*) FILTER (WHERE estado = 'CANCELLED') || ' · ' || count(*) FILTER (WHERE voided_by IS NOT NULL) FROM pedidos) || ' · ' || (SELECT count(*) FROM audit_events WHERE action = 'UNDELIVER_ORDER')
UNION ALL SELECT 'info|payment date changes (rows · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM expense_payment_date_change)
UNION ALL SELECT 'info|annulled expenses (rows · amount · with supplier)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount_total), 0) || ' · ' || count(*) FILTER (WHERE supplier_id IS NOT NULL) FROM ann)
UNION ALL SELECT 'info|invoices paid from their row (rows · amount)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM pi)
UNION ALL SELECT 'info|payment plans (obligations · items in force · links chosen / oldest first)|' || (SELECT count(DISTINCT purchase_root_id) || ' · ' || count(*) FILTER (WHERE plan_version = payment_plan_current_version(purchase_root_id)) FROM payment_plan_item)
       || ' · ' || (SELECT count(*) FILTER (WHERE chosen) || ' / ' || count(*) FILTER (WHERE NOT chosen) FROM payment_plan_item_link)
UNION ALL SELECT 'info|client cheques endorsed against an invoice (rows · allocated)|' || (SELECT count(*) || ' · ' || coalesce(sum(amount), 0) FROM ends)
UNION ALL SELECT 'info|pending rows (expenses · invoices · own cheques without invoice · client cheques · anticipated transfers)|'
       || (SELECT count(*) FROM fin_expense_payables WHERE pending > 0) || ' · ' || (SELECT count(*) FROM fin_purchase_payment_status WHERE amount_total - debited - other_payments > 0) || ' · '
       || (SELECT count(*) FROM financial_instrument i WHERE i.direction::text = 'ISSUED' AND i.estado::text = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM purchase_payment_allocation a WHERE a.financial_instrument_id = i.id)) || ' · '
       || (SELECT count(*) FROM financial_instrument WHERE direction::text = 'RECEIVED' AND estado::text IN ('RECEIVED', 'DEPOSITED')) || ' · ' || (SELECT count(*) FROM fin_transfer_intent WHERE status = 'PENDIENTE')
       || ' · Mercado Pago expenses to link ' || (SELECT count(*) FROM purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id))
UNION ALL SELECT 'info|balances by account|' || (SELECT string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM financial_posting p WHERE p.financial_account_id = a.id), 0), ', ' ORDER BY a.nombre) FROM financial_account a WHERE a.activo)
UNION ALL SELECT 'info|Factura A: clients with an 11-digit CUIT · orders with Factura A (pending / delivered) · issued invoices with a number|' || (SELECT count(*) FROM clients WHERE activo AND client_cuit(fiscal_id) IS NOT NULL) || ' · '
       || (SELECT count(*) FILTER (WHERE estado = 'PENDING') || ' / ' || count(*) FILTER (WHERE estado = 'DELIVERED') FROM pedidos WHERE factura_a) || ' · ' || (SELECT count(*) FILTER (WHERE external_number IS NOT NULL) || ' of ' || count(*) FROM fiscal_document WHERE pedido_id IS NOT NULL)
UNION ALL SELECT 'info|Mercado Pago débitos y créditos (inflow taxes recognised · outflow taxes · total amount)|' || (SELECT count(*) FILTER (WHERE tax_is_debcred_mp(external_ref)) FROM financial_operation WHERE external_ref LIKE 'MP:MPA:%:TAX') || ' · '
       || (SELECT count(*) FROM financial_operation WHERE external_ref LIKE 'MP-OUTFLOW-TAX:%') || ' · '
       || (SELECT coalesce(sum(-p.signed_amount), 0) FROM financial_operation o JOIN financial_posting p ON p.financial_operation_id = o.id AND p.signed_amount < 0
            WHERE o.operation_type::text = 'ADJUSTMENT' AND (o.external_ref LIKE 'MP-OUTFLOW-TAX:%' OR (o.external_ref LIKE 'MP:MPA:%:TAX' AND tax_is_debcred_mp(o.external_ref))))
UNION ALL SELECT 'info|WhatsApp messages / with a stored bot reply (0134 memory)|' || (SELECT count(*) || ' / ' || count(*) FILTER (WHERE bot_reply IS NOT NULL) FROM wa.inbound_message)
UNION ALL SELECT 'info|expenses with an invoice number or a file (current purchases · with number · with a file)|' || (SELECT count(*) || ' · ' || count(*) FILTER (WHERE nullif(btrim(supplier_invoice_number), '') IS NOT NULL) || ' · ' || count(*) FILTER (WHERE EXISTS (SELECT 1 FROM purchase_attachment pa WHERE pa.purchase_id = purchases.id)) FROM purchases WHERE is_current)
UNION ALL SELECT 'info|financial operations / postings · sum · allocations|' || (SELECT count(*) FROM financial_operation) || ' / ' || (SELECT count(*) || ' · ' || coalesce(sum(signed_amount), 0) FROM financial_posting) || ' · ' || (SELECT count(*) FROM purchase_payment_allocation);
