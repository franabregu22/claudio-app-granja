import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TARGET_RPCS } from '../../src/target/db';
import { fechasMensuales, setInstallmentDates } from '../../src/target/fiscal';
import { errorMessage } from '../../src/target/messages';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('0172 — fechas de las cuotas de un impuesto (owner 2026-12-21)', () => {
  it('«mensual desde»: the same day every month, the last day when a month lacks it', () => {
    expect(fechasMensuales('2027-01-16', 12)).toEqual(['2027-01-16', '2027-02-16', '2027-03-16', '2027-04-16', '2027-05-16', '2027-06-16',
      '2027-07-16', '2027-08-16', '2027-09-16', '2027-10-16', '2027-11-16', '2027-12-16']);
    expect(fechasMensuales('2026-11-30', 4)).toEqual(['2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28']);
  });
  it('the RPC call, its whitelist and its messages', async () => {
    const calls: { fn: string; args: unknown }[] = [];
    const client = { rpc: (fn: string, args: unknown) => { calls.push({ fn, args }); return Promise.resolve({ data: { changed: true }, error: null }); } } as never;
    await setInstallmentDates(client, { obligationId: 'o', dates: [{ installment_number: 1, due_date: '2027-01-16' }], reason: ' fechas mal ' });
    expect(calls[0]).toEqual({ fn: 'fiscal_set_installment_dates', args: { p_obligation: 'o', p_dates: [{ installment_number: 1, due_date: '2027-01-16' }], p_reason: 'fechas mal' } });
    expect(TARGET_RPCS as readonly string[]).toContain('fiscal_set_installment_dates');
    expect(errorMessage({ message: 'INSTALLMENT_PAID: 1' })).toBe('Esa cuota ya tiene un pago: su fecha no cambia.');
  });
  it('the screen and the migration', () => {
    const f = src('src/features/fiscal/FiscalApp.tsx');
    expect(f).toContain('function FechasCuotasModal');
    expect(f).toContain('const libres = cuotas.filter((c) => c.pagos.length === 0);');
    const m = src('supabase/target-migrations/0172_fiscal_fechas_de_cuotas.sql');
    expect(m.match(/CREATE (OR REPLACE )?FUNCTION \w+/g)).toEqual(['CREATE FUNCTION fiscal_set_installment_dates',
      'CREATE OR REPLACE FUNCTION feria_cerrar', 'CREATE OR REPLACE FUNCTION feria_reabrir']);
    expect(m).toContain("RAISE EXCEPTION 'INSTALLMENT_PAID: %', v_n;");
    expect(m).toContain("IF current_app_role() IS DISTINCT FROM 'ADMIN' THEN");
    expect(m.replace(/ALTER TABLE feria_cierre_efecto (DROP|ADD) CONSTRAINT (feria_cierre_efecto_tipo_check|chk_feria_cierre_efecto_ref)/g, '')).not.toMatch(/ALTER TABLE|CREATE TABLE|DROP /);
  });
});
