import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dmyAIso, isoADmy, mascaraFecha } from '../../src/components/fechaTexto';

// owner 2026-12-15: «todas las fechas en todo el ERP DD/MM/AAAA, sí o sí»
describe('fechas DD/MM/AAAA', () => {
  it('convierte en los dos sentidos y rechaza fechas que no existen', () => {
    expect(isoADmy('2026-12-05')).toBe('05/12/2026');
    expect(dmyAIso('05/12/2026')).toBe('2026-12-05');
    expect(dmyAIso('5/2/2026')).toBe('2026-02-05');
    expect(dmyAIso('31/02/2026')).toBeNull();
    expect(dmyAIso('12/31/2026')).toBeNull();   // MM/DD no pasa
    expect(dmyAIso('05/12')).toBeNull();
  });
  it('al escribir solo números pone las barras', () => {
    expect(mascaraFecha('1512')).toBe('15/12');
    expect(mascaraFecha('15122026')).toBe('15/12/2026');
    expect(mascaraFecha('15/12/2026x')).toBe('15/12/2026');
  });
  it('ninguna pantalla usa el campo de fecha del navegador directamente', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]);
    const malos = walk('src').filter((f) => f.endsWith('.tsx') && !f.endsWith('FechaInput.tsx'))
      .filter((f) => /<input[^>]*type="date"/.test(readFileSync(f, 'utf8')));
    expect(malos).toEqual([]);
    expect(readFileSync('index.html', 'utf8')).toMatch(/<html lang="es-AR">/);
  });
});
