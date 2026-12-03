import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatoPesosCentavos } from '../../src/features/pedidos/helpers';

describe('cheque amounts with cents (owner 2026-12-03)', () => {
  it('shows two decimals', () => {
    expect(formatoPesosCentavos(423105.54).replace(/\s/g, ' ')).toMatch(/423\.105,54$/);
    expect(formatoPesosCentavos(300000).replace(/\s/g, ' ')).toMatch(/300\.000,00$/);
  });
  it('the cheque screens use it', () => {
    for (const f of ['Cheques.tsx', 'CarteraCheques.tsx', 'FechaPagoCheque.tsx']) {
      expect(readFileSync(`src/features/caja/${f}`, 'utf8')).toContain('formatoPesosCentavos as formatoPesos');
    }
  });
});
