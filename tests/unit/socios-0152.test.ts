/** 0152 — Socios (aportes, monthly amount, balance) and manual bank charges: data layer. */
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { TARGET_RPCS } from '../../src/target/db';
import {
  annulOwnerContribution, classifyMpInflowAsContribution, listSocioMonthlySummary, listSocioMovements, registerOwnerContribution,
  saldoActual, setContributionSocio, setSocioAllowance, setSocioLedgerStart, type SocioMonthRow, tarjetasSocios,
} from '../../src/target/socios';
import { errorMessage } from '../../src/target/messages';
import { registerBankCharge } from '../../src/target/treasury';

function stub(body: unknown) {
  const seen: { url: string; args: Record<string, unknown> }[] = [];
  const client = createClient('http://127.0.0.1:54321', 'anon-key', { auth: { persistSession: false }, global: { fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), args: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch } });
  return { client, seen };
}
const R = (period: string, id: string | null, socio: string, o: Partial<SocioMonthRow> = {}): SocioMonthRow => ({
  period, socio_category_id: id, socio, allowance: 0, contributions: 0, withdrawals: 0, net: 0, balance: id ? 0 : null, counted: true, ...o,
});

describe('0152 — saldo y tarjetas', () => {
  const rows = [
    R('2027-01-01', 's', 'Santi', { allowance: 600000, withdrawals: 500000, balance: 100000 }),
    R('2027-02-01', 's', 'Santi', { allowance: 600000, withdrawals: 800000, balance: -100000 }),
    R('2027-03-01', 's', 'Santi', { allowance: 700000, balance: null, counted: false }),
    R('2027-01-01', 'p', 'Padres', { contributions: 3800000, balance: 3800000 }),
    R('2027-01-01', 'f', 'Fran', { withdrawals: 50000, balance: -50000 }),
    R('2027-02-01', null, 'Sin socio', { contributions: 70000 }),
  ];
  it('saldo actual = balance del último mes contado; sin filas → null', () => {
    expect(saldoActual(rows, 's')).toBe(-100000);
    expect(saldoActual(rows, 'p')).toBe(3800000);
    expect(saldoActual(rows, 'x')).toBeNull();
  });
  it('tarjetas: socios por nombre, monto del último mes, «Sin socio» al final con lo pendiente de asignar', () => {
    expect(tarjetasSocios(rows)).toEqual([
      { socioId: 'f', nombre: 'Fran', disponible: -50000, montoMensual: 0, pendientes: 0 },
      { socioId: 'p', nombre: 'Padres', disponible: 3800000, montoMensual: 0, pendientes: 0 },
      { socioId: 's', nombre: 'Santi', disponible: -100000, montoMensual: 700000, pendientes: 0 },
      { socioId: null, nombre: 'Sin socio', disponible: null, montoMensual: 0, pendientes: 70000 },
    ]);
  });
  it('«Sin socio» sin movimientos no aparece', () => {
    expect(tarjetasSocios([R('2027-01-01', 's', 'Santi'), R('2027-01-01', null, 'Sin socio')]).map((t) => t.nombre)).toEqual(['Santi']);
  });
});

describe('0152 — RPC con nombres y parámetros exactos', () => {
  it('registradas en TARGET_RPCS', () => {
    for (const n of ['register_owner_contribution', 'set_contribution_socio', 'annul_owner_contribution', 'mp_classify_inflow_as_contribution',
      'register_bank_charge', 'set_socio_allowance', 'set_socio_ledger_start', 'socio_monthly_summary', 'socio_movements']) {
      expect(TARGET_RPCS as readonly string[]).toContain(n);
    }
  });
  it('register_owner_contribution', async () => {
    const { client, seen } = stub({ event_id: 'e', financial_operation_id: 1, match_id: null, replayed: false });
    await registerOwnerContribution(client, { accountId: 'a', amount: 3800000, date: '2026-12-05', reason: ' Crédito ', idempotencyKey: 'k', debcredAmount: 22800 });
    expect(seen[0].url).toMatch(/rpc\/register_owner_contribution$/);
    expect(seen[0].args).toEqual({ p_account_id: 'a', p_amount: 3800000, p_date: '2026-12-05', p_reason: 'Crédito', p_idempotency_key: 'k',
      p_socio_category_id: null, p_statement_line_id: null, p_debcred_amount: 22800 });
  });
  it('socio, anular, aporte MP, monto mensual, inicio', async () => {
    const { client, seen } = stub({});
    await setContributionSocio(client, 7, 's', '');
    await annulOwnerContribution(client, 'e', 'Error');
    await classifyMpInflowAsContribution(client, '123', 'Aporte', 'p');
    await setSocioAllowance(client, 's', '2027-01-01', 600000);
    await setSocioLedgerStart(client, '2027-01-01');
    expect(seen.map((s) => [s.url.split('/rpc/')[1], s.args])).toEqual([
      ['set_contribution_socio', { p_operation_id: 7, p_socio_category_id: 's', p_reason: null }],
      ['annul_owner_contribution', { p_event_id: 'e', p_reason: 'Error' }],
      ['mp_classify_inflow_as_contribution', { p_payment_id: '123', p_reason: 'Aporte', p_socio_category_id: 'p' }],
      ['set_socio_allowance', { p_socio_category_id: 's', p_from_period: '2027-01-01', p_amount: 600000, p_reason: null }],
      ['set_socio_ledger_start', { p_start_period: '2027-01-01', p_reason: null }],
    ]);
  });
  it('lecturas: resumen y movimientos (números)', async () => {
    const { client, seen } = stub([{ period: '2027-01-01', socio_category_id: null, socio: 'Sin socio', allowance: '0', contributions: '70000.00', withdrawals: '0', net: '70000', balance: null, counted: true }]);
    const r = await listSocioMonthlySummary(client, '2027-01-01', '2027-03-31');
    expect(r[0].contributions).toBe(70000);
    expect(r[0].balance).toBeNull();
    await listSocioMovements(client, null, '2027-02-01');
    expect(seen.map((s) => s.args)).toEqual([{ p_from: '2027-01-01', p_to: '2027-03-31' }, { p_socio_category_id: null, p_period: '2027-02-01' }]);
  });
  it('register_bank_charge', async () => {
    const { client, seen } = stub({ financial_operation_id: 1, purchase_id: null, replayed: false });
    await registerBankCharge(client, { accountId: 'a', kind: 'DEBCRED', amount: 22800, date: '2026-12-05', reason: '', idempotencyKey: 'k' });
    expect(seen[0].url).toMatch(/rpc\/register_bank_charge$/);
    expect(seen[0].args).toEqual({ p_account_id: 'a', p_kind: 'DEBCRED', p_amount: 22800, p_date: '2026-12-05', p_reason: null,
      p_related_operation_id: null, p_idempotency_key: 'k' });
  });
  it('mensajes de error en castellano', () => {
    expect(errorMessage({ code: 'P0001', message: 'CONTRIBUTION_RECONCILED: x' })).toMatch(/revertí primero la conciliación/);
    expect(errorMessage({ code: 'P0001', message: 'LINE_AMOUNT_MISMATCH: the line is 1 and the aporte 2' })).toMatch(/no coincide/);
  });
});
