-- ============================================================================
-- TARGET V1 — 0158 PAGOS A CUENTA DE UN PROVEEDOR: SE APLICAN SOLOS A SUS FACTURAS, DE LA MÁS VIEJA A LA MÁS NUEVA
--                                                                                     (owner decision 2026-12-14)
--
--   «La deuda de Sergio Rios en la solapa por proveedor aparece casi cancelada con esa transferencia de 399, pero desde Vencimientos no
--   aparece nada. Es medio confuso, no me gusta el sistema así.» A payment, cheque or Mercado Pago payment of a supplier that is not
--   allocated to one invoice lowered the supplier's debt (supplier_ledger) but no invoice: the invoice stayed pending until someone
--   allocated it by hand (allocate_purchase_payment, «Imputar pago registrado»). Owner decision: what the supplier has on account is
--   applied by itself to its open invoices, the OLDEST first; a payment made from one invoice keeps going to that invoice.
--   Computed, never written: nothing is allocated, so an invoice covered this way can still be annulled (annul_expense reads only real
--   allocations) and a later payment, cheque, annulment or rectification moves the result with it.
--   1. fin_purchase_payment_status (same columns, same order; credited appended): per supplier, its debt in force is the supplier
--      ledger's balance (what Cuentas a pagar → Proveedores shows). What its open invoices still owe by their own allocations, above
--      that debt, is on account: it covers those invoices oldest first (economic date, then load order) — credited. other_payments
--      includes it and pending = total − scheduled − debited − other_payments, so the invoices of a supplier add up to its debt
--      (Vencimientos, the supplier's card, the payment calendar and Todas las operaciones follow this view).
--      On account = payments to the supplier not allocated to an invoice, own cheques / eCheqs issued to it without an invoice,
--      Mercado Pago payments waiting for their movement (0156) and any credit in its favour.
--   2. fin_payables_due (same columns): an invoice with a payment plan has what is on account taken from its FIRST open items (the
--      oldest due first); a lower total (rectification) is still taken from the last items, as in 0121.
--   No data is written by this migration; no function, trigger, grant or policy changes.
-- ============================================================================

-- ── 1. invoice status with what the supplier has on account (0124 → 0158; marked changes only) ─────────────────────────────
CREATE OR REPLACE VIEW fin_purchase_payment_status WITH (security_invoker = true) AS
  WITH cur AS (SELECT p.*, purchase_chain_root(p.id) AS root FROM purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL),
  al AS (SELECT a.purchase_root_id,
                coalesce(sum(a.amount) FILTER (WHERE i.estado = 'ISSUED'), 0) AS scheduled,
                coalesce(sum(a.amount) FILTER (WHERE i.estado IN ('DEBITED', 'ENDORSED')), 0) AS debited,   -- 0123: an endorsed client cheque settles it
                coalesce(sum(a.amount) FILTER (WHERE a.financial_operation_id IS NOT NULL), 0) AS other_payments,
                count(*) FILTER (WHERE i.estado IN ('REJECTED', 'CANCELLED')) AS voided_instruments
           FROM purchase_payment_allocation a LEFT JOIN financial_instrument i ON i.id = a.financial_instrument_id GROUP BY a.purchase_root_id),
  inv AS (   -- [0158] the open invoices (annulled out) and what each still owes by its own allocations
    SELECT cur.id AS purchase_id, cur.root, cur.supplier_id, cur.supplier_invoice_number, cur.fiscal_document_id, cur.economic_date, cur.amount_total,
           coalesce(al.scheduled, 0) AS scheduled, coalesce(al.debited, 0) AS debited, coalesce(al.other_payments, 0) AS other_payments,
           coalesce(al.voided_instruments, 0) AS voided_instruments,
           greatest(cur.amount_total - coalesce(al.scheduled, 0) - coalesce(al.debited, 0) - coalesce(al.other_payments, 0), 0) AS owed,
           (SELECT r.created_at FROM purchases r WHERE r.id = cur.root) AS loaded_at
      FROM cur LEFT JOIN al ON al.purchase_root_id = cur.root
     WHERE NOT EXISTS (SELECT 1 FROM purchase_annulment an WHERE an.purchase_root_id = cur.root)
  ), acct AS (   -- [0158] per supplier: what its invoices owe above its debt in force (supplier ledger) is on account
    SELECT inv.supplier_id,
           greatest(sum(inv.owed) - greatest(coalesce((SELECT sum(l.signed_amount) FROM supplier_ledger l WHERE l.supplier_id = inv.supplier_id), 0), 0), 0) AS on_account
      FROM inv GROUP BY inv.supplier_id
  ), fifo AS (   -- [0158] on account covers the oldest invoices first
    SELECT inv.*, least(inv.owed, greatest(acct.on_account - coalesce(sum(inv.owed) OVER (PARTITION BY inv.supplier_id
             ORDER BY inv.economic_date, inv.loaded_at, inv.root ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0))::NUMERIC(15,2) AS credited
      FROM inv JOIN acct ON acct.supplier_id = inv.supplier_id
  )
  SELECT f.purchase_id, f.root AS purchase_root_id, f.supplier_id, s.nombre AS supplier_name, f.supplier_invoice_number,
         f.fiscal_document_id, f.economic_date, f.amount_total,
         f.scheduled, f.debited, f.other_payments + f.credited AS other_payments,
         f.amount_total - f.scheduled - f.debited - f.other_payments - f.credited AS pending,
         f.voided_instruments,
         payment_date_current(f.root, 'DUE') AS due_date, payment_date_current(f.root, 'PLANNED') AS planned_date,
         f.credited
    FROM fifo f JOIN suppliers s ON s.id = f.supplier_id;

-- ── 2. the due list: on account takes the first open items of a plan (0121 → 0158; marked changes only) ───────────────────
CREATE OR REPLACE VIEW fin_payables_due WITH (security_invoker = true) AS
WITH ob AS (   -- the open obligations of the calendar (invoices and pending expenses), own cheques excluded
  SELECT c.purchase_root_id, c.item_kind AS obligation_kind, c.purchase_id, c.supplier_id, c.supplier_name, c.concept, c.document_number,
         c.economic_date, c.amount_total, c.amount AS open_amount, c.due_date, c.planned_date,
         coalesce(st.credited, 0) AS credited   -- [0158] what the supplier has on account applied to this invoice
    FROM fin_payment_calendar c
    LEFT JOIN fin_purchase_payment_status st ON c.item_kind = 'FACTURA' AND st.purchase_root_id = c.purchase_root_id
   WHERE c.item_kind IN ('FACTURA', 'GASTO')
), planned AS (
  SELECT ob.*, payment_plan_current_version(ob.purchase_root_id) AS ver FROM ob
), raw AS (   -- [0158] each item's open amount by its own payments
  SELECT p.purchase_root_id, i.id AS item_id, i.seq, i.due_date AS item_date, i.amount,
         greatest(i.amount - payment_plan_item_covered(i.id), 0) AS raw_open, p.credited
    FROM planned p JOIN payment_plan_item i ON i.purchase_root_id = p.purchase_root_id AND i.plan_version = p.ver
), items AS (   -- [0158] on account covers the first open items
  SELECT r.purchase_root_id, r.item_id, r.seq, r.item_date, r.amount,
         r.raw_open - least(r.raw_open, greatest(r.credited - coalesce(sum(r.raw_open) OVER (PARTITION BY r.purchase_root_id ORDER BY r.seq
           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS item_open,
         count(*) OVER (PARTITION BY r.purchase_root_id) AS n_items
    FROM raw r
), trimmed AS (   -- a lower total (rectification) is taken from the last items; never below zero
  SELECT t.*, sum(item_open) OVER (PARTITION BY purchase_root_id) AS items_open,
         coalesce(sum(item_open) OVER (PARTITION BY purchase_root_id ORDER BY seq DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS open_after
    FROM items t
)
SELECT 'ITEM:' || t.item_id AS row_key, CASE WHEN t.n_items > 1 THEN 'CUOTA' ELSE 'PAGO' END AS row_kind,
       p.obligation_kind, t.purchase_root_id, p.purchase_id, t.item_id, t.seq, t.n_items::int AS n_items, t.item_date AS due_date, NULL::date AS planned_date,
       t.amount AS item_amount,
       t.item_open - least(t.item_open, greatest(t.items_open - p.open_amount - t.open_after, 0)) AS amount,
       p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total,
       NULL::text AS instrument_id, NULL::varchar AS cheque_number, NULL::text AS bank_account_name, NULL::text AS link_status
  FROM trimmed t JOIN planned p ON p.purchase_root_id = t.purchase_root_id
 WHERE t.item_open - least(t.item_open, greatest(t.items_open - p.open_amount - t.open_after, 0)) > 0
UNION ALL   -- a later increase of the total that no item carries yet
SELECT 'DIF:' || p.purchase_root_id, 'DIFERENCIA', p.obligation_kind, p.purchase_root_id, p.purchase_id, NULL, NULL, NULL, NULL, NULL, NULL,
       p.open_amount - x.items_open, p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total, NULL, NULL, NULL, NULL
  FROM planned p JOIN (SELECT purchase_root_id, sum(item_open) AS items_open FROM items GROUP BY purchase_root_id) x ON x.purchase_root_id = p.purchase_root_id
 WHERE p.open_amount - x.items_open > 0
UNION ALL   -- an obligation without plan: one due item (its estimated payment date, else its due date)
SELECT 'OB:' || p.purchase_root_id, 'PAGO', p.obligation_kind, p.purchase_root_id, p.purchase_id, NULL, 1, 1, p.due_date, p.planned_date, p.open_amount,
       p.open_amount, p.supplier_id, p.supplier_name, p.concept, p.document_number, p.economic_date, p.amount_total, NULL, NULL, NULL, NULL
  FROM planned p WHERE p.ver IS NULL
UNION ALL   -- own cheques / eCheqs still to be debited
SELECT 'INS:' || c.item_id, c.item_kind, NULL, c.purchase_root_id, NULL, NULL, NULL, NULL, c.due_date, NULL, c.amount,
       c.amount, c.supplier_id, c.supplier_name, NULL, c.linked_invoice_number, c.economic_date, c.amount_total, c.item_id, c.document_number, c.bank_account_name, c.link_status
  FROM fin_payment_calendar c WHERE c.item_kind IN ('CHEQUE', 'ECHEQ');
