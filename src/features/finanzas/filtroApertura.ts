import type { PnlBreakdownRow, PnlFiltro } from '../../target/pnl';

/** 0179: the rows of the group / concept touched. With one concept, its group's header is worth that concept only (not the whole group). */
export function filtrarBreakdown(rows: readonly PnlBreakdownRow[], filtro?: PnlFiltro): PnlBreakdownRow[] {
  const sel = rows.filter((r) => (filtro?.grupo === undefined || r.grupo === filtro.grupo) && (filtro?.detalle === undefined || r.detalle === filtro.detalle));
  if (filtro?.detalle === undefined) return sel;
  const clave = (r: PnlBreakdownRow) => `${r.bucket}|${r.grupo}|${r.renglon}`;
  return sel.map((r) => ({ ...r, total_grupo: Math.round(sel.filter((x) => clave(x) === clave(r)).reduce((s, x) => s + x.total, 0) * 100) / 100 }));
}
