/**
 * Dashboard → Ventas → Cobranza (owner 2026-12-22): how long each client takes to pay. Collections are not per order, so the rule is
 * FIFO — every payment cancels the oldest delivered orders first. Each part of an order that gets paid weighs its amount × the days from
 * the delivery to that payment (a payment before the delivery, a credit, counts 0 days); the average is weighted by amount. Roundings
 * count as payments. What the ledger owes beyond the orders and payments listed (debt from before the ERP) is taken as delivered on the
 * client's first movement. CONSUMIDOR FINAL is left out. Pure: the hook passes the rows.
 */
import { orderTotal, type ClientBalance, type ClientRoundingRow, type OrderRow } from '../../target/commercial';
import type { CustomerCollectionRow } from '../../target/customerCollections';

export interface FilaCobranza {
  cliente_id: string; cliente: string;
  /** weighted average days from delivery to payment of what was delivered in the period and is already paid; null = nothing paid yet */
  diasPromedio: number | null;
  /** amount of that delivered-in-period part that is paid (the weight of the average) */
  cobrado: number;
  /** the client's balance today (positive = debe) */
  debeHoy: number;
  /** days since the delivery of the oldest order not fully paid (today); null = owes nothing */
  deudaMasVieja: number | null;
}

const dias = (desde: string, hasta: string) => Math.max(0, Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86400000));
const r2 = (n: number) => Math.round(n * 100) / 100;

interface Mov { fecha: string; monto: number }

/** FIFO of one client: the paid parts ({fecha de entrega, monto, días}) and what is still owed (oldest first). */
export function fifoCliente(deudas: Mov[], pagos: Mov[]) {
  const pendientes = [...deudas].sort((a, b) => a.fecha.localeCompare(b.fecha)).map((d) => ({ ...d, resta: d.monto }));
  const ordenPagos = [...pagos].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const partes: { entrega: string; monto: number; dias: number }[] = [];
  const credito: Mov[] = [];
  // a payment applies to the orders delivered up to its date; what is left is a credit for the next orders (0 days)
  const aplicar = (monto: number, fecha: string, hastaFecha: string | null) => {
    let resto = monto;
    for (const d of pendientes) {
      if (resto <= 0.005) break;
      if (d.resta <= 0.005 || (hastaFecha !== null && d.fecha > hastaFecha)) continue;
      const parte = Math.min(d.resta, resto);
      d.resta = r2(d.resta - parte);
      resto = r2(resto - parte);
      partes.push({ entrega: d.fecha, monto: parte, dias: dias(d.fecha, fecha) });
    }
    return resto;
  };
  for (const p of ordenPagos) {
    const resto = aplicar(p.monto, p.fecha, p.fecha);
    if (resto > 0.005) credito.push({ fecha: p.fecha, monto: resto });
  }
  // credits (paid before the delivery) cancel the later orders at 0 days
  const creditoTotal = credito.reduce((t, c) => t + c.monto, 0);
  if (creditoTotal > 0.005) {
    let resto = creditoTotal;
    for (const d of pendientes) {
      if (resto <= 0.005) break;
      if (d.resta <= 0.005) continue;
      const parte = Math.min(d.resta, resto);
      d.resta = r2(d.resta - parte);
      resto = r2(resto - parte);
      partes.push({ entrega: d.fecha, monto: parte, dias: 0 });
    }
  }
  return { partes, pendientes: pendientes.filter((d) => d.resta > 0.005) };
}

export function cobranzaPorCliente(p: {
  saldos: ClientBalance[]; entregas: OrderRow[]; cobros: CustomerCollectionRow[]; redondeos: ClientRoundingRow[];
  desde: string; hasta: string; hoy: string;
}): FilaCobranza[] {
  const filas: FilaCobranza[] = [];
  for (const s of p.saldos) {
    if (s.cliente_nombre.trim().toUpperCase() === 'CONSUMIDOR FINAL') continue;
    const deudas: Mov[] = p.entregas
      .filter((o) => o.cliente_id === s.cliente_id && o.delivered_date)
      .map((o) => ({ fecha: o.delivered_date as string, monto: orderTotal(o) }))
      .filter((d) => d.monto > 0);
    const pagos: Mov[] = [];
    for (const c of p.cobros) {
      if (c.cliente_id !== s.cliente_id || !c.counts_for_customer || c.reversal_kind !== null) continue;
      if (c.amount > 0) pagos.push({ fecha: c.business_date, monto: c.amount });
    }
    for (const r of p.redondeos) {
      if (r.cliente_id !== s.cliente_id || r.reversed_at !== null) continue;
      // amount = the ledger adjustment: negative lowers the debt (a payment), positive raises it (a debt)
      if (r.amount < 0) pagos.push({ fecha: r.effective_date, monto: -r.amount });
      else if (r.amount > 0) deudas.push({ fecha: r.effective_date, monto: r.amount });
    }
    if (deudas.length === 0 && pagos.length === 0 && s.balance === 0) continue;
    // what the ledger says beyond these movements (debt / credit from before the ERP): on the first movement
    const primera = [...deudas, ...pagos].map((m) => m.fecha).sort()[0] ?? p.hoy;
    const previo = r2(s.balance - (deudas.reduce((t, d) => t + d.monto, 0) - pagos.reduce((t, x) => t + x.monto, 0)));
    if (previo > 0.005) deudas.push({ fecha: primera, monto: previo });
    else if (previo < -0.005) pagos.push({ fecha: primera, monto: -previo });
    const { partes, pendientes } = fifoCliente(deudas, pagos);
    const enPeriodo = partes.filter((x) => x.entrega >= p.desde && x.entrega <= p.hasta);
    const cobrado = r2(enPeriodo.reduce((t, x) => t + x.monto, 0));
    const ponderado = enPeriodo.reduce((t, x) => t + x.monto * x.dias, 0);
    const vieja = pendientes[0]?.fecha ?? null;
    const debeHoy = r2(s.balance);
    if (cobrado === 0 && debeHoy <= 0) continue;
    filas.push({
      cliente_id: s.cliente_id, cliente: s.cliente_nombre,
      diasPromedio: cobrado > 0 ? Math.round((ponderado / cobrado) * 10) / 10 : null, cobrado,
      debeHoy, deudaMasVieja: debeHoy > 0 && vieja !== null ? dias(vieja, p.hoy) : null,
    });
  }
  return filas.sort((a, b) => (b.deudaMasVieja ?? -1) - (a.deudaMasVieja ?? -1) || b.debeHoy - a.debeHoy);
}

/** The average of all clients, weighted by what was paid. */
export function diasPromedioTotal(filas: FilaCobranza[]): number | null {
  const peso = filas.reduce((t, f) => t + (f.diasPromedio === null ? 0 : f.cobrado), 0);
  return peso > 0 ? Math.round((filas.reduce((t, f) => t + (f.diasPromedio ?? 0) * f.cobrado, 0) / peso) * 10) / 10 : null;
}
