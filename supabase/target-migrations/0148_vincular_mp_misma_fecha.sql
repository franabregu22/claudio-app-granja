-- ============================================================================
-- TARGET V1 — 0148 VINCULAR CON MERCADO PAGO: SOLO PAGOS DEL MISMO DÍA ±1 (owner decision 2026-12-05)
--
--   «Vincular el gasto con su pago de Mercado Pago» listed every pending Mercado Pago outflow of the same amount (up to $1, 0139)
--   whatever its date: the WhatsApp W-0029 Gasoil of 01/12 offered payments of 23/08, 29/08, 27/10 and 02/11. The ticket says the
--   date, so a candidate is now an outflow of the same amount whose business date is at most ONE day before or after the expense's
--   economic date. Ordering unchanged (amount difference, then date distance).
--   * fin_purchase_mp_link (re-created from 0142, same columns; [0148] marks the line). settle_purchase_mp is unchanged.
--   No data is written by this migration; no new object; DEFINER count unchanged.
-- ============================================================================

CREATE OR REPLACE VIEW fin_purchase_mp_link WITH (security_invoker = true) AS
  SELECT l.purchase_root_id, cur.id AS purchase_id, cur.economic_date, cur.amount_total, cur.subcategory AS concept, cur.counterparty_name,
         ec.nombre AS category_name, cur.fiscal_document_id, l.origin, l.origin_ref ->> 'short_code' AS origin_code, l.created_at,
         CASE WHEN s.id IS NULL THEN 'PENDIENTE_VINCULACION_MP' ELSE 'VINCULADO' END AS status,
         s.source_id, s.movement_date, s.financial_operation_id, s.created_at AS linked_at,
         (CURRENT_DATE - cur.economic_date) AS age_days,
         CASE WHEN s.id IS NULL THEN
           (SELECT coalesce(jsonb_agg(jsonb_build_object('source_id', v.source_id, 'date', v.business_date, 'amount', v.economic_amount,
                                                         'difference', v.economic_amount - cur.amount_total)
                                      ORDER BY abs(v.economic_amount - cur.amount_total), abs(v.business_date - cur.economic_date), v.source_id), '[]'::jsonb)
              FROM fin_mp_pending_classification v
             WHERE v.direction = 'OUT' AND v.status = 'PENDING' AND abs(v.economic_amount - cur.amount_total) <= 1.00   -- [0139] up to $1 of rounding
               AND abs(v.business_date - cur.economic_date) <= 1)   -- [0148] the same day, one day before or after
         END AS candidates
    FROM purchase_mp_link l
    JOIN purchases cur ON cur.is_current AND purchase_chain_root(cur.id) = l.purchase_root_id
    LEFT JOIN expense_category ec ON ec.id = cur.expense_category_id
    LEFT JOIN purchase_mp_settlement s ON s.purchase_root_id = l.purchase_root_id
   WHERE NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = l.purchase_root_id);   -- [0142] an annulled expense waits for nothing
