import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/lib/supabase', () => ({ supabase: {} }));
import { TARGET_RPCS } from '../../src/target/db';
import { errorMessage } from '../../src/target/messages';
import { claveComentario, setOperationNote, type OperationRow } from '../../src/target/operations';
import { editarGastoPagado } from '../../src/target/expenses';
import { porQueNoRectificable, type CustomerCollectionRow } from '../../src/target/customerCollections';
import { resumirModificaciones, type AuditoriaEvento } from '../../src/target/modificaciones';
import { columnasDe, motivoBloqueo, moverSeleccion, vistaDe } from '../../src/features/caja/TodasLasOperaciones';
import { cobroEditableEnFila } from '../../src/features/caja/EdicionEnFila';

// 0175 (owner 2026-12-24): Todas las operaciones como su Excel — vista Ingresos / Egresos, edición tipo planilla, cobros y gastos pagados
// editables, comentario por fila, «Últimas modificaciones», menú lateral compacto
const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const row = (x: Partial<OperationRow>): OperationRow => ({
  row_key: 'OP:1', row_kind: 'OP', date: '2026-12-20', created_at: null, tipo: 'EGRESO', amount: -300000, estado: 'COMPLETADA', concepto: 'Pago a Jose',
  detalle: '', operation_id: 1, ref_uuid: null, ref_id: null, accounts: [{ account_id: 'caja', account_name: 'Caja chica', signed_amount: -300000 }],
  conciliacion: null, clasificacion: null, pendiente: null, purchase_id: 'p1', purchase_root_id: 'root1', supplier_id: null, supplier: null, group_id: null,
  category: 'Sueldos', category_id: 'c1', subcategory: 'Jose', nature: 'OPERATING', pending_class_id: null, informativo: false, ...x,
});
const ev = (x: Partial<AuditoriaEvento>): AuditoriaEvento => ({
  id: 1, entity_type: 'purchases', entity_id: 'root1', action: 'RECTIFY_DETAILS', before_values: null, after_values: null, reason: null,
  performed_by: 'u1', performed_at: '2026-12-24T10:00:00+00:00', ...x,
});
const cobro = (x: Partial<CustomerCollectionRow>): CustomerCollectionRow => ({
  row_id: 'C:3f1e2c40-1111-4a4a-8888-000000000001', business_date: '2026-12-20', created_at: '', cliente_id: 'cl1', client_name: 'Ana', amount: 100,
  account_name: 'Caja chica', account_type: 'CASH', payment_method: 'CASH', notes: null, financial_operation_id: 5, counts_for_customer: true,
  correction_id: null, reversal_kind: null, sales_session_id: null, status: 'CASH', ...x,
} as CustomerCollectionRow);

describe('0175 — vista Todo | Ingresos | Egresos', () => {
  it('each view shows its columns (Ingresos without the expense ones, Egresos without Tipo); Comentario always', () => {
    expect(vistaDe('')).toBe('TODO'); expect(vistaDe('INGRESO')).toBe('INGRESOS'); expect(vistaDe('EGRESO')).toBe('EGRESOS'); expect(vistaDe('TRANSFERENCIA')).toBe('TODO');
    expect(columnasDe('TODO')).toHaveLength(13);
    expect(columnasDe('INGRESOS')).toEqual(['fechaPago', 'concepto', 'cuenta', 'importe', 'estado', 'comentario']);
    expect(columnasDe('EGRESOS')).not.toContain('tipo');
    expect(columnasDe('EGRESOS')).toContain('comentario');
  });
});

describe('0175 — edición tipo planilla', () => {
  const filas = ['A', 'B', 'C']; const cols = columnasDe('EGRESOS');
  it('arrows move and stop at the edges; Tab wraps to the next row', () => {
    expect(moverSeleccion({ fila: 'A', col: 'concepto' }, 'abajo', filas, cols)).toEqual({ fila: 'B', col: 'concepto' });
    expect(moverSeleccion({ fila: 'A', col: 'concepto' }, 'arriba', filas, cols)).toEqual({ fila: 'A', col: 'concepto' });
    expect(moverSeleccion({ fila: 'C', col: 'concepto' }, 'abajo', filas, cols)).toEqual({ fila: 'C', col: 'concepto' });
    expect(moverSeleccion({ fila: 'A', col: 'comentario' }, 'der', filas, cols)).toEqual({ fila: 'B', col: 'fecha' });
    expect(moverSeleccion({ fila: 'B', col: 'fecha' }, 'izq', filas, cols)).toEqual({ fila: 'A', col: 'comentario' });
    expect(moverSeleccion({ fila: 'A', col: 'fecha' }, 'izq', filas, cols)).toEqual({ fila: 'A', col: 'fecha' });
  });
  it('a locked cell says why (padlock); an editable one says nothing', () => {
    const r = row({});
    expect(motivoBloqueo(r, 'concepto', true)).toBeNull();
    expect(motivoBloqueo(r, 'fechaPago', true)).toBeNull();                 // 0144 change_expense_payment_date
    expect(motivoBloqueo(r, 'comentario', false)).toBeNull();
    expect(motivoBloqueo(r, 'cuenta', true)).toContain('Pagar de nuevo');
    expect(motivoBloqueo(row({ conciliacion: 'CONCILIADA' }), 'fechaPago', false)).toContain('conciliado');
    expect(motivoBloqueo(row({ estado: 'PENDIENTE', row_kind: 'GASTO' }), 'fechaPago', false)).toContain('Registrar pago');
    expect(motivoBloqueo(row({ tipo: 'TRANSFERENCIA', row_kind: 'OP', purchase_id: null, purchase_root_id: null }), 'concepto', false)).toContain('transferencia');
    expect(motivoBloqueo(row({ informativo: true }), 'importe', false)).toContain('Mercado Pago');
    expect(motivoBloqueo(row({ operation_id: null, purchase_root_id: null, purchase_id: null, row_kind: 'CHEQUE' }), 'comentario', false)).not.toBeNull();
  });
  it('a cash / bank collection is edited in its Fecha pago / Importe / Cuenta cells; an MP income is not', () => {
    const c = row({ tipo: 'INGRESO', amount: 100, purchase_id: null, purchase_root_id: null, collection_id: 'col-1', concepto: 'Cobro Ana' });
    for (const campo of ['fechaPago', 'importe', 'cuenta'] as const) {
      expect(cobroEditableEnFila(c, campo)).toBe(true);
      expect(motivoBloqueo(c, campo, false)).toBeNull();
    }
    expect(motivoBloqueo(c, 'concepto', false)).toContain('fecha de pago, el importe y la cuenta');
    const mp = row({ tipo: 'INGRESO', amount: 100, purchase_id: null, purchase_root_id: null, collection_id: null, conciliacion: 'MERCADO_PAGO' });
    expect(cobroEditableEnFila(mp, 'importe')).toBe(false);
    expect(motivoBloqueo(mp, 'importe', false)).toContain('origen');
  });
  it('a collection that cannot be rectified says why (0108 rules)', () => {
    expect(porQueNoRectificable(cobro({}))).toBeNull();
    expect(porQueNoRectificable(cobro({ status: 'CONCILIATED' }))).toContain('conciliado');
    expect(porQueNoRectificable(cobro({ account_type: 'EXTERNAL_SERVICE' }))).toContain('Mercado Pago');
    expect(porQueNoRectificable(cobro({ sales_session_id: 's1' }))).toContain('feria');
    expect(porQueNoRectificable(cobro({ reversal_kind: 'RECTIFY' }))).toContain('anulado o rectificado');
    expect(porQueNoRectificable(null)).toContain('No encontré');
  });
  it('the table handles the keys of a spreadsheet', () => {
    const t = src('src/features/caja/TodasLasOperaciones.tsx');
    expect(t).toContain('onKeyDownCapture={tecladoEditando}');
    for (const k of ["'Tab'", "'Enter'", "'Escape'", "'F2'", 'ArrowDown']) expect(t).toContain(k);
    expect(t).toContain('<Lock');
  });
});

describe('0175 — comentario y gasto pagado', () => {
  it('a comment goes to the expense root, else to the operation; set_operation_note', async () => {
    expect(claveComentario(row({}))).toEqual({ purchaseRootId: 'root1', operationId: null });
    expect(claveComentario(row({ purchase_root_id: null, purchase_id: null }))).toEqual({ purchaseRootId: null, operationId: 1 });
    expect(claveComentario(row({ purchase_root_id: null, purchase_id: null, operation_id: null }))).toBeNull();
    const calls: { fn: string; args: unknown }[] = [];
    const client = { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: { changed: true, nota: 'x' }, error: null }; } };
    await setOperationNote(client as never, { purchaseRootId: null, operationId: 9, nota: 'x' });
    expect(calls).toEqual([{ fn: 'set_operation_note', args: { p_purchase_root_id: null, p_operation_id: 9, p_nota: 'x' } }]);
  });
  it('a paid expense: edit_paid_expense with the new date and amount', async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const client = { rpc: async (fn: string, args: unknown) => { calls.push({ fn, args }); return { data: { replayed: false, edit_id: 1, new_operation_id: 2 }, error: null }; } };
    await editarGastoPagado(client as never, { purchaseId: 'p1', fecha: '2026-12-18', amount: 310000, reason: ' Edición en la tabla ', idempotencyKey: 'K' });
    expect(calls).toEqual([{ fn: 'edit_paid_expense', args: { p_purchase_id: 'p1', p_economic_date: '2026-12-18', p_amount: 310000, p_reason: 'Edición en la tabla', p_idempotency_key: 'K' } }]);
    expect(TARGET_RPCS).toEqual(expect.arrayContaining(['edit_paid_expense', 'set_operation_note', 'rectify_collection']));
    expect(errorMessage(new Error('PAID_EXPENSE_EDIT_NOT_APPLICABLE: x'))).toContain('revirtiendo el pago');
    expect(errorMessage(new Error('NOTE_TOO_LONG: x'))).toContain('500');
  });
});

describe('0175 — Últimas modificaciones', () => {
  it('newest first, before → after, the row to go to; one paid-expense edit shows once', () => {
    const t = '2026-12-24T12:00:00+00:00';
    const m = resumirModificaciones([
      ev({ id: 1, before_values: { concept: 'Botas', economic_date: '2026-12-01' }, after_values: { concept: 'Botas', economic_date: '2026-12-02', root_id: 'root9' }, entity_id: 'v1' }),
      ev({ id: 2, performed_at: t, action: 'REVERSE_PAYMENT', after_values: { root_id: 'root1' } }),
      ev({ id: 3, performed_at: t, action: 'RECTIFY_DETAILS', after_values: { root_id: 'root1', amount_total: 310000 }, before_values: { amount_total: 300000 } }),
      ev({ id: 4, performed_at: t, action: 'EDIT_PAID_EXPENSE', before_values: { economic_date: '2026-12-20', amount_total: 300000 }, after_values: { economic_date: '2026-12-18', amount_total: 310000 } }),
      ev({ id: 5, performed_at: '2026-12-24T13:00:00+00:00', entity_type: 'collection_reversal', entity_id: '7', action: 'RECTIFY_COLLECTION',
        after_values: { amount: 10000, new_amount: 100000, new_effective_date: '2026-11-07', replacement_collection_id: 'col-2' }, reason: 'eran 100' }),
      ev({ id: 6, performed_at: '2026-12-24T14:00:00+00:00', entity_type: 'collection_reversal', entity_id: '8', action: 'ANNUL_COLLECTION', after_values: { amount: 5 } }),
      ev({ id: 7, performed_at: '2026-12-24T15:00:00+00:00', entity_type: 'financial_operation', entity_id: '44', action: 'SET_NOTE', before_values: { nota: null }, after_values: { nota: 'ojo' } }),
      ev({ id: 8, entity_type: 'mp_source_record', action: 'NORMALIZE' }),
    ]);
    expect(m.map((x) => x.id)).toEqual([7, 6, 5, 4, 1]);
    expect(m[0]).toMatchObject({ accion: 'Comentario', foco: 'OP:44', cambios: [{ campo: 'Comentario', antes: null, despues: 'ojo' }] });
    expect(m[1]).toMatchObject({ accion: 'Cobro anulado', foco: null });
    expect(m[2]).toMatchObject({ accion: 'Cobro rectificado', foco: 'COBRO:col-2', nota: 'eran 100' });
    expect(m[2].cambios.map((c) => c.campo)).toEqual(['Importe', 'Fecha']);
    expect(m[3]).toMatchObject({ accion: 'Gasto pagado corregido', foco: 'COMPRA:root1' });
    expect(m[3].cambios.map((c) => `${c.campo}:${String(c.antes)}→${String(c.despues)}`)).toEqual(['Fecha gasto:2026-12-20→2026-12-18', 'Importe:300000→310000']);
    expect(m[4]).toMatchObject({ accion: 'Gasto corregido', que: 'Botas', foco: 'COMPRA:root9' });
  });
  it('the list can open every row of one expense / the row of one collection (0175 focus)', () => {
    const sql = src('supabase/target-migrations/0175_cobros_anulados_fuera_de_operaciones.sql');
    expect(sql).toContain("v_focus LIKE 'COMPRA:%'");
    expect(sql).toContain("v_focus LIKE 'COBRO:%'");
  });
});

describe('0175 — menú lateral compacto', () => {
  it('shrinks to its icons after choosing a section (computer), a button opens it again', () => {
    const a = src('src/App.tsx');
    expect(a).toContain('else setCompacto(true);');
    expect(a).toContain("chico ? 'w-16' : 'w-64'");
    expect(a).toContain('Mostrar el menú completo');
  });
});
