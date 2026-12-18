import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import {
  annulExpensePaymentMp, claveEsperandoMp, cuotasParaPagarConSalida, esperaMpDeFila, esperaMpDeOperacion, esperandoMpPorFila, etiquetaPagoMp, pagosDeGastoParaSalida,
  registerExpensePaymentMp, settleExpensePaymentMp, type ExpensePaymentMpRow,
} from '../../src/target/expensePayableMp';
import { TARGET_RPCS, TARGET_VIEWS } from '../../src/target/db';
import type { PayableDueRow } from '../../src/target/paymentPlan';
import { errorMessage } from '../../src/target/messages';
import { restaMp } from '../../src/features/caja/TodasLasOperaciones';

// 0167 (owner 2026-12-17): a cuota / pending expense paid with Mercado Pago from «Registrar pago» is loaded (amount + date, no outflow),
// waits «falta vincular» and is linked in Caja → Por revisar, where it takes the real amount (the total follows; the tax apart).
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const pago = (x: Partial<ExpensePaymentMpRow>): ExpensePaymentMpRow => ({
  payment_id: 1, purchase_root_id: 'root-1', payable_id: 'pay-1', item_seq: 2, item_id: 70, n_items: 12, concept: 'Plan de pago canon de riego',
  amount: 128212.89, payment_date: '2026-12-07', reason: null, created_at: '2026-12-07T10:00:00Z', status: 'PENDIENTE_VINCULACION_MP',
  source_id: null, movement_date: null, financial_operation_id: null, paid: null, adjustment: null, linked_at: null, age_days: 0, candidates: [], ...x,
});
const rpcCliente = (calls: { fn: string; args: unknown }[]) => ({ rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: { replayed: false }, error: null }; } });

describe('0167 — RPCs y allowlist', () => {
  it('register / settle / annul call their RPC with the right arguments', async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const c = rpcCliente(calls) as never;
    await registerExpensePaymentMp(c, { purchaseRootId: 'root-1', itemId: 70, amount: 128212.89, date: '2026-12-07', idempotencyKey: 'K1', reason: '  ' });
    await settleExpensePaymentMp(c, { paymentId: 1, sourceId: '192717502123', idempotencyKey: 'K2' });
    await annulExpensePaymentMp(c, { paymentId: 1, reason: ' duplicado ', idempotencyKey: 'K3' });
    expect(calls).toEqual([
      { fn: 'register_expense_payable_mp', args: { p_purchase_root_id: 'root-1', p_item_id: 70, p_amount: 128212.89, p_payment_date: '2026-12-07', p_idempotency_key: 'K1', p_reason: null } },
      { fn: 'settle_expense_payable_mp', args: { p_payment_id: 1, p_source_id: '192717502123', p_idempotency_key: 'K2', p_reason: null } },
      { fn: 'annul_expense_payable_mp', args: { p_payment_id: 1, p_reason: 'duplicado', p_idempotency_key: 'K3' } },
    ]);
    for (const f of ['register_expense_payable_mp', 'settle_expense_payable_mp', 'annul_expense_payable_mp']) expect(TARGET_RPCS).toContain(f);
    expect(TARGET_VIEWS).toContain('fin_expense_payable_mp_link');
  });
  it('the errors say what happened', () => {
    for (const code of ['EXPENSE_PAYMENT_MP_ANNULLED', 'EXPENSE_PAYMENT_MP_LINKED', 'EXPENSE_PAYMENT_MP_ALREADY_LINKED', 'EXPENSE_PAYMENT_MP_NOT_FOUND',
      'MP_AMOUNT_ABOVE_INVOICE', 'PLAN_ITEM_REQUIRED', 'PLAN_ITEM_NOT_FOUND']) {
      expect(errorMessage({ message: `${code}: x` })).not.toMatch(new RegExp(code));
    }
  });
});

describe('0167 — lo que espera a Mercado Pago', () => {
  it('waiting amounts per row: the cuota by seq, the expense without plan; a linked one does not wait', () => {
    const m = esperandoMpPorFila([pago({}), pago({ payment_id: 2, item_seq: null, item_id: null, purchase_root_id: 'root-2', amount: 99 }),
      pago({ payment_id: 3, status: 'VINCULADO' })]);
    expect(m.get(claveEsperandoMp('root-1', 2))).toBe(128212.89);
    expect(m.get(claveEsperandoMp('root-2', null))).toBe(99);
    const fila = { obligation_kind: 'GASTO', supplier_id: null, purchase_root_id: 'root-1', row_kind: 'CUOTA', seq: 2 };
    expect(esperaMpDeFila(m, fila)).toBe(128212.89);
    expect(esperaMpDeFila(m, { ...fila, seq: 3 })).toBe(0);
    expect(esperaMpDeFila(m, { ...fila, supplier_id: 's-1' })).toBe(0);                     // a supplier's debt: not this circuit
    expect(esperaMpDeFila(m, { ...fila, row_kind: 'DIFERENCIA', seq: null })).toBe(0);
    expect(esperaMpDeFila(m, { ...fila, purchase_root_id: 'root-2', row_kind: 'OBLIGACION', seq: null })).toBe(99);
  });
  it('Todas las operaciones: by the current item id; what is left to pay drops (nothing left: no «Registrar pago»)', () => {
    const rows = [pago({}), pago({ payment_id: 2, item_seq: null, item_id: null, purchase_root_id: 'root-2', amount: 99 })];
    expect(esperaMpDeOperacion(rows, 'root-1', 70)).toBe(128212.89);
    expect(esperaMpDeOperacion(rows, 'root-1', 71)).toBe(0);
    expect(esperaMpDeOperacion(rows, 'root-2', null)).toBe(99);
    expect(esperaMpDeOperacion(undefined, 'root-1', 70)).toBe(0);
    expect(restaMp(128212.89, 128212.89)).toBeNull();
    expect(restaMp(1000, 400)).toBe(600);
    expect(restaMp(null, 0)).toBeNull();
  });
  it('an outflow offers the waiting payments it is a candidate of: the suggested first, then by difference', () => {
    const rows = [
      pago({ payment_id: 1, candidates: [{ source_id: 'S', date: '2026-12-07', amount: 130000, difference: 1787.11, suggested: false }] }),
      pago({ payment_id: 2, candidates: [{ source_id: 'S', date: '2026-12-07', amount: 128213, difference: 0.11, suggested: true }] }),
      pago({ payment_id: 3, candidates: [{ source_id: 'OTRA', date: '2026-12-07', amount: 1, difference: 0, suggested: true }] }),
      pago({ payment_id: 4, status: 'VINCULADO', candidates: [{ source_id: 'S', date: '2026-12-07', amount: 1, difference: 0, suggested: true }] }),
    ];
    expect(pagosDeGastoParaSalida(rows, 'S').map((x) => x.pago.payment_id)).toEqual([2, 1]);
    // owner 2026-12-17: farther than 10 % it is another payment (111.189 loaded, an outflow of 62.545 is not offered)
    const lejos = pago({ payment_id: 5, amount: 111189, candidates: [{ source_id: 'S', date: '2026-12-16', amount: 62545, difference: -48644, suggested: false }] });
    const cerca = pago({ payment_id: 6, amount: 111189, candidates: [{ source_id: 'S', date: '2026-12-16', amount: 118000, difference: 6811, suggested: false }] });
    expect(pagosDeGastoParaSalida([lejos, cerca], 'S').map((x) => x.pago.payment_id)).toEqual([6]);
    expect(etiquetaPagoMp(rows[0])).toBe('Cuota 2/12 · Plan de pago canon de riego');
    expect(etiquetaPagoMp(pago({ item_seq: null, concept: 'Gasoil' }))).toBe('Gasoil');
  });
});

describe('0167 — pantallas', () => {
  it('Cuentas a pagar: «Mercado Pago» only for a pending expense without supplier; loads it, no outflow is chosen', () => {
    const s = src('src/features/caja/PendientesPagar.tsx');
    expect(s).toMatch(/const conMp = r\.obligation_kind === 'GASTO' && !r\.supplier_id && g\?\.kind === 'A_PAGAR'/);
    expect(s).toMatch(/\{conMp && <option value="MERCADOPAGO">Mercado Pago<\/option>\}/);
    expect(s).toMatch(/mpm\.registrar\.mutateAsync\(\{ purchaseRootId: r\.purchase_root_id!, itemId: r\.item_id, amount: n, date: fechaPago, idempotencyKey: clave \}\)/);
    expect(s).toMatch(/Pagada con MP · falta vincular/);
    expect(s).not.toMatch(/source_id|sourceId/);
  });
  it('Todas las operaciones: Mercado Pago as the account of a pending expense without supplier; the old hint is gone', () => {
    const s = src('src/features/caja/TodasLasOperaciones.tsx');
    expect(s).toMatch(/\{conMp && <option value=\{MP\}>Mercado Pago/);
    expect(s).toMatch(/mpm\.registrar\.mutate\(\{ purchaseRootId: r\.purchase_root_id!, itemId,/);
    expect(s).not.toMatch(/no lo cargues acá/);
    expect(s).toMatch(/pagosGastoMp\.data \?\? \[\]\)\.filter\(\(x\) => x\.status === 'PENDIENTE_VINCULACION_MP' && \(x\.candidates \?\? \[\]\)\.length === 0\)/);
  });
  it('Por revisar: the cuota is linked from its outflow; the waiting list can annul it with a reason', () => {
    const b = src('src/features/caja/BandejaPendientesMp.tsx');
    expect(b).toMatch(/cuotas=\{pagosDeGastoParaSalida\(pagosGastoMp\.data \?\? \[\], r\.source_id\)\}/);
    expect(b).toMatch(/vincularCuota\.mutateAsync\(\{ paymentId: o\.pago\.payment_id, sourceId: r\.source_id, idempotencyKey: `EXPENSE-MP-\$\{clave\}` \}\)/);
    const e = src('src/features/caja/EsperandoMp.tsx');
    expect(e).toMatch(/puedeGuardar=\{!anular\.isPending && motivo\.trim\(\) !== ''\}/);
  });
});

describe('owner 2026-12-17 — the loaded amount against the movement, also in green', () => {
  it('says whether it matches or by how much it differs (cents)', async () => {
    const { coincide } = await import('../../src/features/caja/BandejaPendientesMp');
    expect(coincide(62545, 62545)).toBe('Coincide con el movimiento');
    expect(coincide(62545.01, 62545)).toMatch(/^Difiere \$\s?0,01 del movimiento \(redondeo\)$/);
    const b = src('src/features/caja/BandejaPendientesMp.tsx');
    expect(b).toMatch(/Es el gasto que ya cargaste: \$\{descripcionGasto\(g\)\} · \$\{formatoPesosCentavos\(g\.amount_total\)\}/);
  });
});

// owner 2026-12-18: «Pago de una cuota» straight from the outflow in Por revisar (loaded and linked in one step)
describe('owner 2026-12-18 — Pago de una cuota desde Por revisar', () => {
  const fila = (x: Partial<PayableDueRow>): PayableDueRow => ({
    row_key: 'k', row_kind: 'CUOTA', obligation_kind: 'GASTO', purchase_root_id: 'root-1', purchase_id: 'p-1', item_id: 70, seq: 2, n_items: 12,
    due_date: '2026-12-17', planned_date: null, item_amount: 100000, amount: 100000, supplier_id: null, supplier_name: null, concept: 'Plan canon',
    document_number: null, economic_date: '2026-11-01', amount_total: 1200000, instrument_id: null, cheque_number: null, bank_account_name: null, link_status: null, ...x,
  });
  it('only open cuotas / pending expenses without supplier; minus what already waits for Mercado Pago; >10 % above is not admitted', () => {
    const filas = [
      fila({ row_key: 'a' }),                                                       // 100.000 open, 105.000 paid: +5 % → admitted, cuota takes it
      fila({ row_key: 'b', seq: 3, item_id: 71 }),                                  // 60.000 waiting → 40.000 open: +162 % → not admitted
      fila({ row_key: 'c', row_kind: 'PAGO', item_id: null, seq: null, purchase_root_id: 'root-2', amount: 200000 }), // partial payment
      fila({ row_key: 'd', supplier_id: 's-1' }), fila({ row_key: 'e', obligation_kind: 'FACTURA' }), fila({ row_key: 'f', row_kind: 'DIFERENCIA' }),
      fila({ row_key: 'g', row_kind: 'CHEQUE' }), fila({ row_key: 'h', purchase_root_id: null }),
    ];
    const l = cuotasParaPagarConSalida(filas, [pago({ item_seq: 3, amount: 60000 })], 105000);
    expect(l.map((x) => x.fila.row_key)).toEqual(['a', 'c', 'b']);
    expect(l[0]).toMatchObject({ abierto: 100000, registrar: 100000, diferencia: 5000, admitida: true });
    expect(l[1]).toMatchObject({ abierto: 200000, registrar: 105000, diferencia: -95000, admitida: true });
    expect(l[2]).toMatchObject({ abierto: 40000, admitida: false });
    expect(cuotasParaPagarConSalida([fila({})], [pago({ amount: 100000 })], 1000)).toEqual([]);   // all of it already waits
  });
  it('Por revisar offers it and pays with register + settle (a failed link is annulled)', () => {
    const t = src('src/features/caja/BandejaPendientesMp.tsx');
    expect(t).toContain("titulo: 'Pago de una cuota o deuda sin proveedor'");
    expect(t).toContain('cuotasParaPagarConSalida(');
    expect(t).toMatch(/registrarCuota\.mutateAsync[\s\S]*vincularCuota\.mutateAsync[\s\S]*anularCuota\.mutateAsync/);
  });
});
