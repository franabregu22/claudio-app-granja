/** 0152 — where an aporte / a manual bank charge is entered: Conciliación, Caja, Todas las operaciones, Mercado Pago. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aporteAnulable, aporteAnulado, type OperationRow } from '../../src/target/operations';
import { mpAporteCandidates } from '../../src/target/socios';
import type { MpActivityRow } from '../../src/target/mpActivity';

const SRC = (f: string) => readFileSync(resolve(__dirname, '../../src', f), 'utf8');
const fila = (o: Partial<OperationRow>): OperationRow => ({
  row_key: 'OP:1', row_kind: 'OPERATION', tipo: 'INGRESO', date: '2026-12-05', amount: 3800000, estado: 'COMPLETADA', concepto: 'Aporte de socio', detalle: '',
  operation_id: 1, ref_uuid: null, ref_id: null, accounts: [{ account_id: 'bna', account_name: 'BNA', amount: 3800000 }], conciliacion: 'SIN_CONCILIAR',
  clasificacion: null, ...o,
} as unknown as OperationRow);
const CUENTAS = [{ id: 'bna', account_type: 'BANK_ACCOUNT' }, { id: 'mp', account_type: 'EXTERNAL_SERVICE' }];

describe('0152 — fila de aporte', () => {
  const ap = fila({ aporte: { event_id: 'e1', socio_id: null } });
  it('socio editable desde la fila (como el retiro)', () => {
    expect(SRC('features/caja/EdicionEnFila.tsx')).toContain('export const socioEditableEnFila = (r: OperationRow) => (!!r.retiro || !!r.aporte) && r.operation_id !== null;');
  });
  it('anulable sin conciliar en banco / efectivo; no conciliado, no de Mercado Pago, no ya anulado', () => {
    expect(aporteAnulable(ap, CUENTAS, new Map())).toBe(true);
    expect(aporteAnulable({ ...ap, conciliacion: 'CONCILIADA' } as OperationRow, CUENTAS, new Map())).toBe(false);
    expect(aporteAnulable(fila({ aporte: ap.aporte, accounts: [{ account_id: 'mp', account_name: 'Mercado Pago', amount: 1 }] } as Partial<OperationRow>), CUENTAS, new Map())).toBe(false);
    expect(aporteAnulado(ap, new Map([['e1', 3800000]]))).toBe(true);
    expect(aporteAnulable(ap, CUENTAS, new Map([['e1', 3800000]]))).toBe(false);
  });
  it('Todas las operaciones: categoría «Aportes de socios», «Sin socio», «Aporte anulado», anular con annulOwnerContribution', () => {
    const t = SRC('features/caja/TodasLasOperaciones.tsx');
    for (const s of ['Aportes de socios', 'Aporte anulado', 'annulOwnerContribution', 'aporteAnulable']) expect(t).toContain(s);
    expect(SRC('features/caja/EdicionEnFila.tsx')).toContain('useSetContributionSocio');
    expect(SRC('features/caja/useOperations.ts')).toContain('setContributionSocio(supabase, p.operationId');
  });
});

describe('0152 — entradas', () => {
  it('desde una línea del extracto: manda la línea, su importe y su fecha; botón en líneas positivas sin conciliar', () => {
    const m = SRC('features/caja/AporteSocioModal.tsx');
    expect(m).toMatch(/statementLineId: linea\?\.statement_line_id/);
    expect(m).toMatch(/useState\(linea \? String\(linea\.signed_amount\)/);
    expect(m).toMatch(/useState\(linea\?\.value_date/);
    expect(SRC('features/caja/Conciliacion.tsx')).toMatch(/canMatch\(l\) && l\.signed_amount > 0 && <button onClick=\{\(\) => onAporte\(l\)\}/);
  });
  it('cargo bancario: los tres tipos, FEE incluido; solo cuentas bancarias', () => {
    const c = SRC('features/caja/CargoBancarioModal.tsx');
    expect(c).toContain("const TIPOS: BankChargeKind[] = ['DEBCRED', 'FEE', 'IVA'];");
    expect(c).toContain("a.account_type === 'BANK_ACCOUNT'");
    expect(c).toMatch(/registerBankCharge\(supabase, \{ accountId: cuentaId, kind: tipo/);
  });
  it('Caja: botones «Aporte de socio» y «Cargo bancario»', () => {
    const c = SRC('features/caja/CajaApp.tsx');
    expect(c).toContain('>Aporte de socio</button>');
    expect(c).toContain('>Cargo bancario</button>');
  });
  it('Mercado Pago: ingresos por transferencia, aplicados o no, que todavía no son aporte', () => {
    const R = (sid: string, o: Partial<MpActivityRow> = {}): MpActivityRow => ({ run_id: 'r', row_number: 1, occurred_at: null, business_date: '2026-12-05', description: 'payment',
      source_id: sid, net_amount: 1000, gross_amount: 1000, payment_method: 'debin_transfer', payment_method_type: 'bank_transfer', coverage_status: 'COVERED', financial_operation_id: 1, ...o });
    const rows = [R('1'), R('2', { payment_method: 'cvu', payment_method_type: null, coverage_status: 'CLASSIFY_INFLOW' }), R('3', { payment_method: 'visa', payment_method_type: 'credit_card' }),
      R('4', { net_amount: -50 }), R('5'), R('6', { coverage_status: 'OWN_TRANSFER' })];
    expect(mpAporteCandidates(rows, new Set(['5'])).map((c) => c.sourceId)).toEqual(['1', '2']);
    expect(SRC('features/caja/AporteSocioModal.tsx')).toContain('classifyMpInflowAsContribution(supabase, movimientoMp, motivo');
  });
});
