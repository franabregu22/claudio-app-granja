import { describe, expect, it } from 'vitest';
import { ROUNDING_LIMIT, roundingFor } from '../../src/target/commercial';
import { textoRedondeo } from '../../src/features/cobros/textoRedondeo';

describe('0162 redondeo de la cuenta corriente', () => {
  it('saldo a favor del cliente (pagó de más) → ajuste positivo, a favor tuyo', () => {
    expect(roundingFor(-140)).toBe(140);
    expect(textoRedondeo(140)).toMatch(/140.*a favor tuyo$/);
  });
  it('deuda chica (se le perdona) → ajuste negativo, a favor del cliente', () => {
    expect(roundingFor(350)).toBe(-350);
    expect(textoRedondeo(-350)).toMatch(/350.*a favor del cliente$/);
  });
  it('sin saldo o por encima del tope no se ofrece', () => {
    expect(roundingFor(0)).toBeNull();
    expect(roundingFor(0.004)).toBeNull();
    expect(roundingFor(ROUNDING_LIMIT)).toBe(-5000);
    expect(roundingFor(-ROUNDING_LIMIT - 0.01)).toBeNull();
  });
  it('redondea a centavos', () => {
    expect(roundingFor(-140.004)).toBe(140);
  });
});
