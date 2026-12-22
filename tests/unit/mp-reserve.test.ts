/**
 * 0174 — Mercado Pago reserve (owner 2026-12-22): «Pasé plata a la reserva» in Por revisar, «Volvió de la reserva» / «Actualizar saldo»
 * in Caja → Reserva MP, the label of the pass in the activity, the RPC wrappers (identifiers only) and the allowlists.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TARGET_READ_TABLES, TARGET_RPCS } from '../../src/target/db';
import { mpStatusLabel, type MpActivityRow, type MpCoverageStatus } from '../../src/target/mpActivity';
import {
  annulMpReserveYield, depositToMpReserve, isMpReserveAccount, mpReserveReturnCandidates, mpReserveUpdatePreview, mpReserveYieldTotal, returnFromMpReserve,
  updateMpReserveBalance, type MpReserveYield,
} from '../../src/target/mpReserve';

const SRC = (p: string) => readFileSync(resolve(__dirname, '../../src', p), 'utf8');
const fakeClient = () => {
  const rpc = vi.fn().mockResolvedValue({ data: { replayed: false, amount: 1 }, error: null });
  return { client: { rpc } as never, rpc };
};

describe('0174 reserva MP — RPCs and allowlists', () => {
  it('the four entry points are allowlisted and the three tables readable', () => {
    for (const f of ['mp_reserve_deposit_to_reserve', 'mp_reserve_return', 'mp_reserve_update_balance', 'mp_reserve_yield_annul']) expect(TARGET_RPCS).toContain(f);
    for (const t of ['mp_reserve_deposit', 'mp_reserve_yield', 'mp_reserve_yield_annulment']) expect(TARGET_READ_TABLES).toContain(t);
  });
  it('only identifiers / the reported balance are sent', async () => {
    const { client, rpc } = fakeClient();
    await depositToMpReserve(client, '194056393401');
    await returnFromMpReserve(client, '163606899930');
    await updateMpReserveBalance(client, { date: '2026-12-20', balance: 905000, idempotencyKey: 'k1' });
    await annulMpReserveYield(client, { yieldId: 7, reason: 'mal cargado', idempotencyKey: 'k2' });
    expect(rpc.mock.calls).toEqual([
      ['mp_reserve_deposit_to_reserve', { p_source_id: '194056393401' }],
      ['mp_reserve_return', { p_payment_id: '163606899930' }],
      ['mp_reserve_update_balance', { p_date: '2026-12-20', p_balance: 905000, p_idempotency_key: 'k1' }],
      ['mp_reserve_yield_annul', { p_yield_id: 7, p_reason: 'mal cargado', p_idempotency_key: 'k2' }],
    ]);
  });
});

describe('0174 reserva MP — rules on screen', () => {
  it('the reserve account is recognised by its exact name and type', () => {
    expect(isMpReserveAccount({ nombre: 'Mercado Pago – Reserva', account_type: 'EXTERNAL_SERVICE' })).toBe(true);
    expect(isMpReserveAccount({ nombre: 'Mercado Pago', account_type: 'EXTERNAL_SERVICE' })).toBe(false);
  });
  it('the pass to the reserve reads «Transferencia a …»; the return «Transferencia desde …»', () => {
    const base = { coverage_status: 'OWN_TRANSFER' as MpCoverageStatus, counterpart_account_name: 'Mercado Pago – Reserva', description: 'payment' };
    expect(mpStatusLabel({ ...base, net_amount: -900000 })).toBe('Transferencia a Mercado Pago – Reserva');
    expect(mpStatusLabel({ ...base, net_amount: 900500 })).toBe('Transferencia desde Mercado Pago – Reserva');
  });
  it('return candidates: inflows (payment, net > 0) not already an own transfer nor an aporte', () => {
    const r = (source_id: string, net: number, coverage_status: string, description = 'payment') =>
      ({ source_id, net_amount: net, coverage_status, description, business_date: '2026-12-20' }) as unknown as MpActivityRow;
    const rows = [r('1', 900500, 'COVERED'), r('2', -100, 'OUTBOUND'), r('3', 50, 'OWN_TRANSFER'), r('4', 70, 'CLASSIFY_INFLOW'), r('5', 10, 'YIELD', 'asset_management'), r('6', 80, 'COVERED')];
    expect(mpReserveReturnCandidates(rows, new Set(['6'])).map((c) => c.sourceId)).toEqual(['1', '4']);
  });
  it('balance update preview and the yield total (annulled out)', () => {
    expect(mpReserveUpdatePreview(900000, 905000)).toEqual({ tipo: 'RENDIMIENTO', diferencia: 5000 });
    expect(mpReserveUpdatePreview(900000, 900000).tipo).toBe('IGUAL');
    expect(mpReserveUpdatePreview(900000, 899000).tipo).toBe('MENOR');
    const y = (amount: number, annulled: boolean) => ({ amount, annulled }) as MpReserveYield;
    expect(mpReserveYieldTotal([y(5000, false), y(100.1, false), y(300, true)])).toBe(5100.1);
  });
  it('Por revisar offers «Pasé plata a la reserva» only for outbound payments; Caja has the Reserva MP button', () => {
    const s = SRC('features/caja/BandejaPendientesMp.tsx');
    expect(s).toMatch(/r\.kind === 'OUTBOUND' \? \[\{ o: \{ tipo: 'RESERVA' \} as Opcion, titulo: 'Pasé plata a la reserva'/);
    expect(s).toMatch(/accion = \(\) => depositar\.mutateAsync\(r\.source_id\);/);
    const c = SRC('features/caja/CajaApp.tsx');
    expect(c).toMatch(/setModal\('reserva'\)[^>]*>Reserva MP<\/button>/);
    expect(c).toMatch(/modal === 'reserva' && <ReservaMpModal/);
  });
});
