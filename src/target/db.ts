/**
 * Phase 27 (F27-A) — thin typed primitives over the target schema.
 *
 * These are transport helpers only: they read views and authorized tables, call authorized RPCs, and
 * normalize database errors. They compute no balance, status, accounting effect or domain state; that
 * authority stays in the FROZEN backend (views and RPCs).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** Read surfaces: reporting views (Phase 25 / ADR-006 Step 10). */
export const TARGET_VIEWS = [
  'report_sales_line', 'report_balance_period', 'report_mp_movement_status', 'report_feria_session_cash', 'report_flock_day',
  'report_feed_consumption_interval', 'report_classification_day', 'classification_unit_factor', 'pnl_summary', 'pnl_line_item', 'feed_formula_line_safe',
  'report_mp_receipt_status', 'report_mp_delivery_health', 'report_mp_report_exceptions',
  'report_bank_tax_period',   // ADR-011
  'report_fiscal_period',   // ADR-015
  'report_feria_closing',   // ADR-016
  'fin_statement_line_status',   // ADR-018 (0076)
  'fin_mp_report_activity',   // ADR-018 §15 (0079)
  'fin_customer_collections',   // Meta A (0092): Cuentas corrientes → Cobros
  'fin_mp_pending_classification', 'fin_mp_technical_review', 'fin_mp_report_day_status',   // ADR-021 (0093)
  'fin_purchase_mp_link',   // Lote 4 (0111): purchases paid with Mercado Pago, pending / linked to their movement
  'fin_supplier_payment_mp_link',   // 0156: supplier payments with Mercado Pago, waiting for / linked to their movement
  'fin_expense_payable_mp_link',   // 0167: a pending expense / cuota paid with Mercado Pago, waiting for / linked to its movement
  'fin_cash_payment_real',   // 0168: what left the cash for an expense paid in cash (in force and annulled)
  'fin_mp_unlinked_inflows', 'fin_mp_pending_summary',   // ADR-023 (0095)
  'report_mp_facturar_dia', 'report_mp_facturar_mes',   // 0143: Mercado Pago collections to invoice (ADMIN)
  'pnl_line_detail', 'pnl_breakdown', 'pnl_sales_vat',   // 0159: apertura of the P&L and the IVA of the collections vs invoiced (ADMIN)
  'carton_month', 'carton_purchase', 'carton_purchase_line_cost', 'carton_freight',   // 0164 (ADMIN): cartons by type — month control and cost, purchases and their lines, freight
  'fin_expense_pending_classification',   // ADR-025 stage 3 (0101): Caja → Gastos sin clasificar (ADMIN)
  'fin_mp_whatsapp_notes',   // ADR-025 stage 3 (0102): the WhatsApp concept of a pending MP outflow (ADMIN, read-only)
  'fin_document_links',   // ADR-025 stage 4 (0103): receipts / PDFs linked to purchases, fiscal documents, pending expenses, instruments (ADMIN)
  'fin_purchase_payment_status', 'fin_purchase_payment_detail', 'fin_scheduled_payments',   // ADR-025 stage 4 (0104): invoice payments / maturities
  'fin_expense_payables', 'fin_expense_payable_payments',   // ADR-026 (0106): pending expenses and their payments
  'fin_supplier_unallocated_payments',   // Lote 3B (0110): supplier payments still free to allocate (advances), shown apart
  'fin_payment_calendar',   // Lote 3B (0110): every future commitment once (invoices, pending expenses, own cheques / eCheqs)
  'fin_purchase_audit',   // 0117 (ADMIN): the history of one expense across its versions (creation, rectifications)
  'fin_payables_due',   // 0121 (ADMIN): every open due item once — plan instalments, obligations without plan, own cheques to be debited
  'fin_expense_annulments',   // 0124 (ADMIN): the annulled expenses (who, when, why), shown struck through
  'report_feed_month', 'report_feed_recipe_change',   // 0125 (ADMIN): monthly feed stock / consumption; recipe change history
  'report_feed_purchase', 'report_feed_freight', 'report_feed_ingredient_cost_month', 'report_feed_recipe_cost_month',
  'report_feed_consumption_cost',   // 0126 (ADMIN): feed purchases (kg, freight), cost per kg, cost of the feed consumed
  'fin_purchase_tag', 'fin_expense_tag_total',   // 0127 (ADMIN): the tag of each expense; total spent per tag
  'employee_debt_status', 'employee_payroll_status',   // 0176 (ADMIN): Sueldos — what each employee owes; the salary payments
  'flock_lote_cost', 'fin_purchase_flock',   // 0178 (ADMIN): the cost of each amortized flock (its expenses + its rearing feed); the flock of each expense
] as const;
export type TargetView = (typeof TARGET_VIEWS)[number];

/**
 * Tables the frontend may read directly (RLS decides the rows). The three MP tables are the Step-14
 * identifier lookups (L-C3 / L-C7 / L-S7) only.
 */
export const TARGET_READ_TABLES = [
  'perfiles', 'clients', 'products', 'price_history', 'expense_category', 'financial_account', 'sheds', 'flocks', 'suppliers', 'projects',
  'operator_assignments', 'classification_grade', 'feed_type', 'feed_ingredient', 'feed_formula_version', 'genetics_consumption_curve',
  'pedidos', 'pedido_lineas', 'daily_production', 'population_events', 'management_period', 'purchases', 'purchase_line', 'purchase_attachment',
  'expense_payment_reversal',   // 0130 (ADMIN, read): which expense payments were reversed
  'freight', 'financial_instrument', 'sales_session', 'sales_session_movement', 'classification', 'classification_line', 'feed_manufacturing',
  'feed_movement', 'feed_inventory_count', 'flock_feed_assignment', 'fiscal_document', 'fiscal_obligation', 'fiscal_obligation_installment',
  'mp_client_allocation', 'mp_payer_client_map', 'mp_webhook_delivery',
  'collections', 'management_event', 'fiscal_payment',
  'client_rounding',   // 0162 (ADMIN, read): roundings of client balances
  'supplier_contact',   // 0163 (ADMIN): the contacts of each supplier
  'financial_operation', 'financial_posting', 'bank_tax_charge',   // Phase 27 acceptance fixes: transfer history (D-WALK-2) + ADR-011
  'fin_statement_account_config', 'fin_import_run',   // ADR-018 bank statement import (ADMIN policy; config read as account ids only)
  'fin_statement_match', 'fin_statement_cutover',   // ADR-018 reconciliation / cut (ADMIN policy)
  'expense_category_group',   // ADR-024 (0096): the parent expense category (ADMIN policy)
  'supplier_ledger',   // Lote 3A: supplier current-account movements, read-only (ADMIN policy, 0017)
  'purchase_payment_date',   // Lote 3B (0110): due / estimated payment date history, append-only (ADMIN policy)
  'fin_transfer_intent',   // 0116: transfers between Mercado Pago and a bank registered before the movement (ADMIN policy, read-only)
  'audit_events',   // 0118: the payment-date corrections of a cheque (ADMIN policy, read-only)
  'payment_plan_item',   // 0121: the payment plans (instalments) of an obligation, versioned, append-only (ADMIN policy)
  'feed_stock_period',   // 0125: closed / reopened feed stock months (ADMIN and OPERATOR read)
  'flock_day_note',   // 0131: the note of a production day (ADMIN and OPERATOR read)
  'cash_opening_correction', 'cash_count',   // 0179 (ADMIN policy, read-only): the opening amount corrected; the counts of a cash account
  'cash_opening_count',   // 0140: the opening balance of a cash account by a physical count (ADMIN policy, read-only)
  'feed_freight_allocation',   // 0126 / 0141: which feed freight was allocated to which purchase, to remove one (ADMIN policy, read-only)
  'socio_allowance', 'socio_ledger_start', 'fin_manual_bank_charge', 'mp_inbound_contribution',   // 0152 (ADMIN policy, read-only)
  'carton_freight_allocation',   // 0164 (ADMIN, read): the carton freight allocated to each carton purchase
  'purchase_accrual', 'pnl_setting',   // 0158 (ADMIN policy, read-only): an expense spread over several months; the income-tax rate
  'feria_descuento_efectivo', 'feria_cierre_borrador',   // 0170 (ADMIN policy, read-only): the cash discount of each feria presentación
  'mp_reserve_deposit', 'mp_reserve_yield', 'mp_reserve_yield_annulment',   // 0174 (ADMIN policy, read-only): the Mercado Pago reserve
  'employee', 'employee_salary',   // 0176 (ADMIN policy, read-only): Sueldos — the employees and their agreed salary from a date
  'flock_amortization', 'purchase_flock',   // 0178 (ADMIN policy, read-only): the amortized flocks; the expenses assigned to one
] as const;
export type TargetReadTable = (typeof TARGET_READ_TABLES)[number];

/** The only direct writes the target grants to `authenticated` (masters + PENDING orders); everything else is an RPC. */
export const DIRECT_WRITES = {
  clients: ['insert', 'update'],
  products: ['insert', 'update'],
  price_history: ['insert', 'update'],
  expense_category: ['insert', 'update'],
  expense_category_group: ['insert', 'update'],   // ADR-024 (0096), audited by trigger
  financial_account: ['insert', 'update'],
  sheds: ['insert', 'update'],
  suppliers: ['insert', 'update'],
  supplier_contact: ['insert', 'update', 'delete'],   // 0163 (ADMIN RLS; every change audited by trigger)
  projects: ['insert', 'update'],
  operator_assignments: ['insert', 'update'],
  classification_grade: ['insert', 'update'],
  feed_type: ['insert', 'update'],
  feed_ingredient: ['insert', 'update'],
  genetics_consumption_curve: ['insert', 'update'],
  purchase_attachment: ['insert', 'update'],
  pedidos: ['insert', 'update'],
  pedido_lineas: ['insert', 'delete'],
} as const;
export type DirectWriteTable = keyof typeof DIRECT_WRITES;
export type DirectWriteOp<T extends DirectWriteTable> = (typeof DIRECT_WRITES)[T][number];

/** RPCs executable by `authenticated` (ADMIN / OPERATOR; the in-body checks decide). */
export const TARGET_RPCS = [
  'current_app_role', 'assert_period_open',
  'cancel_order', 'deliver_order', 'rectify_delivered_order', 'register_collection',
  'transfer_between_accounts', 'pay_supplier', 'register_purchase', 'rectify_purchase', 'register_freight', 'assign_freight_to_purchase',
  'receive_cheque', 'deposit_cheque', 'endorse_cheque', 'clear_cheque', 'reject_cheque',
  'issue_supplier_instrument', 'mark_supplier_instrument_debited', 'cancel_supplier_instrument', 'reject_supplier_instrument',
  'register_daily_production', 'rectify_daily_production', 'register_mortality', 'rectify_mortality', 'register_management_event',
  'register_flock', 'close_flock',
  'register_classification', 'register_feed_manufacturing', 'register_feed_movement', 'register_feed_inventory_count',
  'register_count_adjustment', 'assign_flock_feed',
  'register_production_day', 'edit_production_day', 'list_production_day_edits', 'list_production_days', 'register_bird_count', 'void_bird_count', 'list_bird_counts',   // 0131
  'open_sales_session', 'close_sales_session', 'register_session_movement', 'register_session_cash_event',
  'register_fiscal_document', 'register_fiscal_obligation', 'pay_fiscal_obligation',
  'fiscal_set_installment_dates',   // 0172 (ADMIN): the due dates of the cuotas without payments of a tax obligation
  'mp_reconcile_movement', 'mp_allocate_to_client', 'mp_reverse_client_allocation', 'mp_flag_for_attribution', 'mp_clear_attribution_flag',
  'mp_map_payer_to_client', 'mp_unmap_payer', 'mp_resolve_match', 'mp_normalize_report_fallback', 'mp_requeue_config_blocked',
  'mp_request_refetch', 'mp_resolve_chargeback_signal',
  'register_bank_tax',   // ADR-011 (RPC 46)
  'rectify_classification', 'publish_feed_formula_version',   // ADR-012 (RPC 47) / ADR-013 (RPC 48)
  'rectify_feed_manufacturing',   // ADR-014 (RPC 49)
  'register_purchase_with_fiscal_document',   // ADR-015 (RPC 50)
  'close_feria_summary', 'rectify_feria_closing',   // ADR-016 (RPC 51 / 52)
  'fin_match_statement_line', 'fin_reverse_statement_match', 'fin_resolve_statement_cutover',   // ADR-018 (0075)
  'fin_mp_payout_matches',   // ADR-018 (0084): read-only payout destination proposal (ADMIN)
  'fin_movement_history',
  'fin_statement_charge_proposals', 'fin_book_statement_charges',   // 0114: bank charges from the statement (ADMIN; proposals read-only, batch booking)   // 0113: Caja → Movimientos, the unified paginated history (ADMIN, read-only)
  'mp_confirm_payout_transfer',   // 0087: confirm an OWN_ACCOUNT_EXACT payout as an internal transfer (ADMIN; SOURCE_ID only)
  'mp_classify_payout_outflow', 'mp_classify_inflow_as_collection',   // 0088: classify MP outflows / DEBIN inflows (ADMIN)
  'mp_reclassify_inbound_own_transfer',   // 0086: an inflow from an own account (ADMIN)
  'mp_post_pending_outflow',   // ADR-021 (0093): recovery of an outflow whose provisional could not be posted (ADMIN)
  'classify_pending_expense',   // ADR-025 stage 3 (0101): classify an expense already paid (no new movement; ADMIN)
  'issue_purchase_instruments', 'allocate_purchase_payment', 'attach_instrument_document', 'register_erp_document',   // ADR-025 stage 4 (0104, ADMIN)
  'register_pending_expense', 'pay_pending_expense',   // ADR-026 (0106, ADMIN): the expense now, the money when paid
  'register_client_rounding', 'reverse_client_rounding',   // 0162 (ADMIN): rounding of a client balance, no money
  'register_declared_collection', 'reverse_declared_collection', 'rectify_declared_collection',   // ADR-027 (0112, ADMIN): Mercado Pago collection declared, no money
  'reverse_collection', 'rectify_collection',   // Lote 1E (0108, ADMIN): annul / rectify a cash or bank collection, append-only
  'set_profile_name',   // Lote 2A (0109, ADMIN): first / last name of a profile, audited
  'set_withdrawal_socio',   // 0133 (ADMIN): the socio of a partner withdrawal, from Todas las operaciones
  'set_sale_invoice_number',   // 0135 (ADMIN): the number of an order's Factura A
  'set_order_invoice_a',   // 0136 (ADMIN): Factura A ticked / unticked on a delivered order
  'void_delivered_order', 'undeliver_order',   // 0151 (ADMIN): annul a delivered order / back to pending (ledger reversed, unnumbered Factura A removed)
  'assign_payable_to_supplier', 'set_payment_date',   // Lote 3B (0110, ADMIN): pending expense → supplier; due / estimated payment date
  'settle_purchase_mp',   // Lote 4 (0111, ADMIN, ADR-021 §2.3(c)): a purchase paid with Mercado Pago, linked to its real outflow
  'fin_instrument_precut_candidates', 'fin_mark_instrument_debited_precut',   // 0115 (ADMIN): an own cheque debited before the bank cut, no money moves
  'fin_movement_list',   // 0116 (ADMIN, read): Caja → Movimientos — operations, state, evidence, bank lines to resolve, Por resolver filters
  'fin_register_transfer_intent', 'fin_link_transfer_intent', 'fin_cancel_transfer_intent',   // 0116 (ADMIN): anticipated transfer, linked to its one transfer
  'fin_relate_bank_tax',   // 0116 (ADMIN): a recorded debits/credits tax associated to its transfer (never recorded twice)
  'register_casual_purchase', 'register_casual_purchase_mp_pending',   // 0088 / 0111 (ADMIN): Nuevo gasto without supplier, paid / paid by Mercado Pago (linked later)
  'register_paid_supplier_purchase', 'rectify_purchase_details',   // 0117 (ADMIN): Nuevo gasto paid to a supplier; audited rectification of an expense
  'purchase_chain_root',   // 0104 (authenticated, read): the first version of a purchase — the key of its history
  'reschedule_issued_instrument',   // 0118 (ADMIN): audited payment-date correction of an own cheque / eCheq before its debit
  'fin_operation_list', 'fin_operation_timeline',   // 0119 (ADMIN, read): Caja → Todas las operaciones and the audited history of one row
  'pay_purchase_invoice',   // 0119 (ADMIN): a supplier invoice paid from its row (cash / transfer), one movement + its allocation
  'fin_cash_flow',   // 0122 (ADMIN, read): Caja → Flujo de caja, money by month / week (income, outflows by category, other movements, net)
  'fin_cash_flow_detail',   // 0150 (ADMIN, read): the operations that add up to one cell of Flujo de caja
  'endorse_cheque_to_payable',   // 0123 (ADMIN): a client cheque endorsed against ONE invoice / plan item (excess stays as supplier credit)
  'annul_expense',   // 0124 (ADMIN): annul an expense with nothing paid (P&L / IVA / supplier debt reversed; audited)
  'set_operation_note', 'edit_paid_expense',   // 0175 (ADMIN): a comment on any row; date / amount of a paid expense (reversed, rectified, paid again)
  'reverse_expense_payment',   // 0130 (ADMIN): an expense without supplier back to «pendiente de pago»; the money back on the original date
  'set_plan_item_amount',     // 0166 (ADMIN): ONE cuota of a pending expense without supplier / invoice changes, its total follows (audited)
  'pay_pending_expense_mp',   // 0165 (ADMIN): a pending expense / ONE plan item paid by a real Mercado Pago outflow (never above what is pending)
  'set_payment_plan', 'pay_plan_item', 'issue_plan_item_instruments',   // 0121 (ADMIN): instalments of an obligation; pay / issue cheques for ONE item
  'set_feed_formula_comment', 'set_feed_type_standard_batch', 'set_feed_type_active',   // 0125 (ADMIN): recipe comment, standard batch, (de)activation
  'close_feed_month', 'reopen_feed_month',   // 0125 (ADMIN): monthly feed stock close / reopen
  'set_expense_category_feed', 'set_feed_purchase_quantity', 'allocate_feed_freight',   // 0126 (ADMIN): feed categories, purchase kg, freight split
  'unallocate_feed_freight',   // 0141 (ADMIN): remove one freight allocation (audited) so it can be allocated anew
  'attach_fiscal_document_file',   // 0143 (ADMIN): the PDF / photo of a sales invoice uploaded from the ERP
  'register_sale_credit_note',     // 0146 (ADMIN): a Nota de crédito of an issued invoice
  'annul_sale_fiscal_document',    // 0146 (ADMIN): remove a sales invoice registered by mistake (snapshot in the audit)
  'change_expense_payment_date',   // 0144 (ADMIN): move an expense payment to another date (reversal + new payment, one transaction)
  'set_purchase_tag',   // 0127 (ADMIN): the tag of an expense (NULL = «Sin etiqueta»), audited
  'register_cash_opening', 'fin_account_balance_on',   // 0140 (ADMIN): the cash opening by count; the ERP balance of an account at a date
  'set_feed_purchase_parts',   // 0138 (ADMIN): one invoice with several ingredients (category, kg and amount of each), audited
  'register_owner_contribution', 'set_contribution_socio', 'annul_owner_contribution',   // 0152 (ADMIN): aporte de socio (+ its line, + its debits/credits tax)
  'mp_classify_inflow_as_contribution',   // 0152 (ADMIN): a Mercado Pago inflow (account_fund) that is an aporte de socio
  'register_bank_charge',   // 0152 (ADMIN): debits/credits tax, bank fee or fee IVA registered by hand, recognised later in the statement
  'set_socio_allowance', 'set_socio_ledger_start', 'socio_monthly_summary', 'socio_movements',   // 0152 (ADMIN): Socios — monthly amount, balance, movements
  // 0153 Feria V2 — ADMIN: open / load, closing preview / close / reopen, report, the «Encargado feria» profiles
  'feria_abrir', 'feria_guardar_carga', 'feria_cambiar_categoria_gasto', 'feria_cierre_preview', 'feria_cerrar', 'feria_reabrir', 'feria_reporte',
  'feria_alta_encargada', 'feria_baja_encargada', 'feria_encargadas',
  // 0153 Feria V2 — ADMIN or FERIA (the encargada): what she loads, annuls and reads
  'feria_sesiones', 'feria_detalle', 'feria_precios_cliente', 'feria_cargar_merma', 'feria_cargar_promo', 'feria_cargar_gasto', 'feria_cargar_venta',
  'feria_cargar_novedad', 'feria_anular',
  'feria_cargar_cobro', 'feria_saldo_cliente',   // 0154 (ADMIN or FERIA): a client pays its current account at the feria; what it owes
  'feria_guardar_descuento_efectivo', 'feria_guardar_borrador_cierre', 'feria_guardar_descuento_feria',   // 0170 (ADMIN): the cash discount of a feria presentación
  'register_supplier_payment_mp', 'settle_supplier_payment_mp', 'annul_supplier_payment_mp',   // 0156 (ADMIN): supplier paid with MP, linked later
  'register_expense_payable_mp', 'settle_expense_payable_mp', 'annul_expense_payable_mp',   // 0167 (ADMIN): a pending expense / cuota paid with MP, linked later
  'correct_cash_opening', 'register_cash_count',   // 0179 (ADMIN): the opening amount corrected; «Contar caja»
  'readjust_cash_opening', 'cash_payment_real_set', 'cash_payment_real_annul',   // 0168 (ADMIN): opening readjusted; what left the cash
  'set_carton_purchase_lines', 'allocate_carton_freight', 'unallocate_carton_freight',   // 0164 (ADMIN): the lines of a carton purchase; its freight
  'set_purchase_accrual', 'set_income_tax_rate',   // 0158 (ADMIN): the months an expense belongs to in the P&L; the Ganancias rate
  // 0174 (ADMIN): the Mercado Pago reserve — pass to it, money back, balance update (yield), annul an update
  'mp_reserve_deposit_to_reserve', 'mp_reserve_return', 'mp_reserve_update_balance', 'mp_reserve_yield_annul',
  // 0176 (ADMIN): Sueldos — the employee and its salary; an advance / eggs (and their annulment); «Pagar sueldo» (and its annulment)
  'employee_save', 'employee_advance_register', 'employee_eggs_register', 'employee_debt_annul', 'employee_payroll_pay', 'employee_payroll_annul',
  'set_flock_amortization', 'set_purchase_flock',   // 0178 (ADMIN): a new flock's laying start and months; the flock of an expense
] as const;
export type TargetRpc = (typeof TARGET_RPCS)[number];

/** A normalized database / RPC error: `code` is the contractual code (e.g. PERIOD_CLOSED, FORBIDDEN). */
export class TargetDbError extends Error {
  readonly code: string;
  readonly detail: string;
  constructor(code: string, detail: string) {
    super(`${code}${detail ? `: ${detail}` : ''}`);
    this.name = 'TargetDbError';
    this.code = code;
    this.detail = detail;
  }
}

/** Contract errors are raised as `CODE: detail` / `CODE`; permission / RLS failures get a stable code. */
export function normalizeDbError(err: unknown): TargetDbError {
  if (err instanceof TargetDbError) return err;
  const e = (err ?? {}) as { message?: string; code?: string };
  const message = String(e.message ?? err ?? '');
  const m = /^([A-Z][A-Z0-9_]{2,})(?::\s*(.*))?$/s.exec(message.trim());
  if (m) return new TargetDbError(m[1], m[2] ?? '');
  if (e.code === '42501' || /permission denied/i.test(message)) return new TargetDbError('PERMISSION_DENIED', message);
  if (/row-level security/i.test(message)) return new TargetDbError('RLS_DENIED', message);
  // declarative constraints (unique names, CHECK ranges, restricted references)
  if (e.code === '23505') return new TargetDbError('DUPLICATE', message);
  if (e.code === '23514') return new TargetDbError('CHECK_VIOLATION', message);
  if (e.code === '23503') return new TargetDbError('FK_VIOLATION', message);
  if (e.code === '23502') return new TargetDbError('MISSING_VALUE', message);
  return new TargetDbError('DB_ERROR', message);
}

/** Read a reporting view; `build` may add filters / ordering (presentation only). */
export async function readView<Row>(client: SupabaseClient, view: TargetView,
  build: (q: any) => any = (q) => q, columns = '*'): Promise<Row[]> {
  const { data, error } = await build(client.from(view).select(columns));
  if (error) throw normalizeDbError(error);
  return (data ?? []) as Row[];
}

/**
 * One page of a view with the server's exact row count (PostgREST `range` + `count=exact`): long lists are never
 * downloaded whole, and the 1000-row response cap can never hide rows. The ordering must be deterministic.
 */
export async function readViewPage<Row>(client: SupabaseClient, view: TargetView, build: (q: any) => any, columns: string,
  page: number, pageSize: number): Promise<{ rows: Row[]; total: number }> {
  const from = Math.max(0, Math.floor(page)) * pageSize;
  const { data, error, count } = await build(client.from(view).select(columns, { count: 'exact' })).range(from, from + pageSize - 1);
  if (error) throw normalizeDbError(error);
  return { rows: (data ?? []) as Row[], total: count ?? 0 };
}

/** Read an authorized table (RLS decides the rows). */
export async function readTable<Row>(client: SupabaseClient, table: TargetReadTable,
  build: (q: any) => any = (q) => q, columns = '*'): Promise<Row[]> {
  const { data, error } = await build(client.from(table).select(columns));
  if (error) throw normalizeDbError(error);
  return (data ?? []) as Row[];
}

/** Call an authorized RPC; the backend is the only authority for its effects. */
export async function callRpc<Result>(client: SupabaseClient, rpc: TargetRpc, args: Record<string, unknown> = {}): Promise<Result> {
  const { data, error } = await client.rpc(rpc, args);
  if (error) throw normalizeDbError(error);
  return data as Result;
}

/** A direct write on one of the authorized master / PENDING-order tables. */
export async function writeTable<T extends DirectWriteTable>(client: SupabaseClient, table: T, op: DirectWriteOp<T>,
  payload: Record<string, unknown> | Record<string, unknown>[] | null, match: Record<string, unknown> = {}): Promise<unknown[]> {
  // a table outside DIRECT_WRITES (only reachable through an unchecked cast) is refused the same way
  const allowed = (DIRECT_WRITES as Record<string, readonly string[]>)[table] ?? [];
  if (!allowed.includes(op)) throw new TargetDbError('DIRECT_WRITE_NOT_ALLOWED', `${op} on ${table}`);
  const q = client.from(table);
  const r = op === 'insert' ? await q.insert(payload as never).select()
    : op === 'update' ? await q.update(payload as never).match(match).select()
      : await q.delete().match(match).select();
  if (r.error) throw normalizeDbError(r.error);
  return (r.data ?? []) as unknown[];
}
