/** Owner 2026-12-07 — the debits/credits tax comes pre-filled (0.6 %, editable) with every debit / payment that leaves a bank account. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { impuestoDebCredSugerido, TASA_DEBCRED } from '../../src/target/treasury';

const SRC = (f: string) => readFileSync(resolve(__dirname, '../../src', f), 'utf8');

describe('impuesto débitos/créditos — cálculo', () => {
  it('0,6 % redondeado a centavos', () => {
    expect(TASA_DEBCRED).toBe(0.006);
    expect(impuestoDebCredSugerido(3800000)).toBe(22800);
    expect(impuestoDebCredSugerido(1234.56)).toBe(7.41);
    expect(impuestoDebCredSugerido(0.83)).toBe(0);   // 0.00498 → 0.00
    expect(impuestoDebCredSugerido(1250)).toBe(7.5);
  });
});

describe('impuesto débitos/créditos — componente común', () => {
  const c = SRC('features/caja/ImpuestoDebCred.tsx');
  it('solo cuentas bancarias; tildado por defecto; registra un cargo DEBCRED con clave propia del formulario', () => {
    expect(c).toContain("export const aplicaImpuestoDebCred = (accountType: AccountType | null | undefined) => accountType === 'BANK_ACCOUNT';");
    expect(c).toContain('const [activo, setActivo] = useState(true);');
    expect(c).toMatch(/registerBankCharge\(supabase, \{ \.\.\.p, kind: 'DEBCRED', amount: Number\(monto\), idempotencyKey: clave \}\)/);
    expect(c).toContain('`DEBCRED-${crypto.randomUUID()}`');
  });
  it('después de un error del impuesto, reintentar no vuelve a mandar el pago', () => {
    expect(c).toContain('pagoRegistrado: pagado !== null');
    expect(c).toMatch(/reintentar: \(\) => \{\s*if \(!pagado\) return;/);
    expect(c).toContain('El pago ya quedó registrado; falta el impuesto.');
  });
});

describe('impuesto débitos/créditos — en cada pago que sale del banco', () => {
  const SITIOS: [string, string][] = [
    ['features/caja/Cheques.tsx', 'Marcar debitado (cheque / eCheq)'],
    ['features/caja/TodasLasOperaciones.tsx', 'Registrar pago desde la fila'],
    ['features/caja/GastosAPagar.tsx', 'Pagar gasto pendiente'],
    ['features/caja/PendientesPagar.tsx', 'Pagar vencimiento / cuota / factura'],
    ['features/caja/CuentasAPagar.tsx', 'Pago a proveedor'],
    ['features/fiscal/FiscalApp.tsx', 'Pago de obligación fiscal'],
    ['features/caja/Compras.tsx', 'Nuevo gasto pagado'],
  ];
  it.each(SITIOS)('%s (%s): la casilla y el registro del impuesto', (f) => {
    const s = SRC(f);
    expect(s).toContain('useImpuestoDebCred(');
    expect(s).toContain('<ImpuestoDebCredCampo imp={imp} />');
    expect(s).toMatch(/imp\.(despues|registrarAsync)\(/);
    expect(s).toContain('imp.valido');
  });
  it('el débito usa la cuenta bancaria del cheque; la emisión de un cheque no lleva impuesto (lo paga al debitarse)', () => {
    expect(SRC('features/caja/Cheques.tsx')).toContain("action === 'debit' ? (instrumentos.data ?? []).find((i) => i.id === inst.id)?.bank_account_id ?? null : null");
    expect(SRC('features/caja/PendientesPagar.tsx')).toContain("useImpuestoDebCred(n, medio === 'CHEQUE' || medio === 'MERCADOPAGO' ? null : cuentaPago?.account_type)");
    expect(SRC('features/caja/CuentasAPagar.tsx')).toContain('useImpuestoDebCred(Number(monto), esInstrumento || esMp ? null :');
  });
});
