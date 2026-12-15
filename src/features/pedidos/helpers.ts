/** Currency formatting for display (presentation only; amounts always come from the target views / RPCs). */
export function formatoPesos(n: number | null | undefined): string {
  const num = Number(n) || 0;
  if (isNaN(num)) return '$0';
  return num.toLocaleString('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  });
}

/** The same with cents (owner 2026-12-03: cheque and eCheq amounts always show their two decimals, e.g. «$ 423.105,54»). */
export function formatoPesosCentavos(n: number | null | undefined): string {
  return (Number(n) || 0).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Delivery timestamp for a chosen date (owner 2026-12-15): now if it is today; otherwise noon of that day in Argentina (deliver_order takes its local date). */
export function momentoEntrega(fecha: string, hoy: string, ahora = new Date()): string {
  return fecha === hoy ? ahora.toISOString() : `${fecha}T12:00:00-03:00`;
}
