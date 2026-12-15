// Text form of dates in the ERP: always DD/MM/AAAA (owner 2026-12-15).

/** AAAA-MM-DD → DD/MM/AAAA ('' if not an ISO date). */
export function isoADmy(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** DD/MM/AAAA (also D/M/AAAA) → AAAA-MM-DD, or null if it is not a real date. */
export function dmyAIso(texto: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  const [d, mes, a] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const f = new Date(Date.UTC(a, mes - 1, d));
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== mes - 1 || f.getUTCDate() !== d) return null;
  return `${a}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** What is typed: only digits and «/»; with no «/» typed, they are inserted (15122026 → 15/12/2026). */
export function mascaraFecha(raw: string): string {
  const limpio = raw.replace(/[^\d/]/g, '');
  if (limpio.includes('/')) return limpio.slice(0, 10);
  const d = limpio.slice(0, 8);
  return d.length <= 2 ? d : d.length <= 4 ? `${d.slice(0, 2)}/${d.slice(2)}` : `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}
