/**
 * Sueldos (owner 2026-12-01): a read-only summary of the salary expenses — they are loaded as any expense (bot / Nuevo gasto) in the
 * employee's own subcategory («Sueldo <nombre>» under «Mano de obra»), extras / advances / aguinaldo too, told apart by their concept.
 * Nothing here writes; the rows are those of Todas las operaciones (fin_operation_list) filtered by the subcategory and the expense date.
 */
import type { OperationRow } from '../../target/operations';
import type { ExpenseCategoryGroupRow, ExpenseCategoryRow } from '../../target/masters';
import { formatearFechaLocal } from '../../utils/dateUtils';
import { formatoPesos } from '../pedidos/helpers';

export interface Empleado { categoryId: string; nombre: string }
export type Modo = 'SEMANA' | 'MES';
export interface Periodo { desde: string; hasta: string; titulo: string }
export type Concepto = 'Sueldo' | 'Horas extra' | 'Adelanto' | 'Aguinaldo';
export interface Linea { fecha: string; texto: string; concepto: Concepto | null; importe: number; estado: 'PAGADO' | 'PENDIENTE' }
export interface Resumen { lineas: Linea[]; porConcepto: { concepto: string; importe: number }[]; total: number; pagado: number; pendiente: number }

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** The employees: every active «Sueldo <nombre>» subcategory of «Mano de obra» («Sueldos empleados» is not one). */
export function empleadosDe(categorias: ExpenseCategoryRow[], grupos: ExpenseCategoryGroupRow[]): Empleado[] {
  const mano = new Set(grupos.filter((g) => norm(g.nombre).trim() === 'mano de obra').map((g) => g.id));
  return categorias
    .filter((c) => c.activo && mano.has(c.group_id) && /^sueldo\s+\S/i.test(c.nombre.trim()))
    .map((c) => ({ categoryId: c.id, nombre: c.nombre.trim().replace(/^sueldo\s+/i, '') }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

const iso = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const utc = (s: string) => new Date(`${s}T12:00:00Z`);
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const corta = (s: string) => `${Number(s.slice(8, 10))}/${Number(s.slice(5, 7))}`;

/** The week (Monday to Sunday) or the month that contains `ref` (YYYY-MM-DD). */
export function periodoDe(modo: Modo, ref: string): Periodo {
  const d = utc(ref);
  if (modo === 'MES') {
    const desde = iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12)));
    const hasta = iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12)));
    return { desde, hasta, titulo: `${MESES[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
  }
  const lunes = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000);
  const domingo = new Date(lunes.getTime() + 6 * 86400000);
  return { desde: iso(lunes), hasta: iso(domingo), titulo: `semana del ${corta(iso(lunes))} al ${formatearFechaLocal(iso(domingo))}` };
}
/** The previous / next period. */
export function moverPeriodo(modo: Modo, ref: string, paso: -1 | 1): string {
  const d = utc(ref);
  if (modo === 'MES') return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + paso, 1, 12)));
  return iso(new Date(d.getTime() + paso * 7 * 86400000));
}

/** What a concept says: horas extra / adelanto / aguinaldo / sueldo; anything else → null (shown with its own text). */
export function conceptoDe(texto: string): Concepto | null {
  const t = norm(texto);
  if (/\bhoras?\s*extras?\b|\bh\.?\s*extras?\b|\bextras?\b/.test(t)) return 'Horas extra';
  if (/\badelanto|\banticipo/.test(t)) return 'Adelanto';
  if (/\baguinaldo|\bs\.?a\.?c\.?\b/.test(t)) return 'Aguinaldo';
  if (/\bsueldo|\bsalario|\bsemana|\bquincena|\bmensual|\bjornal/.test(t)) return 'Sueldo';
  return null;
}

/**
 * The summary of one employee and period from the rows of its subcategory. A paid row (movement) counts what left (a payment reversal
 * gives it back); a pending expense counts what is still owed — so total = pagado + pendiente = the expenses of the period.
 */
export function resumir(rows: OperationRow[]): Resumen {
  const lineas: Linea[] = [];
  for (const r of rows) {
    const fecha = r.expense_date ?? r.date ?? '';
    if (r.estado === 'PENDIENTE') {
      const p = r.pendiente?.pendiente ?? Math.abs(r.amount);
      if (p > 0) lineas.push({ fecha, texto: r.concepto, concepto: conceptoDe(r.concepto), importe: p, estado: 'PENDIENTE' });
    } else if (r.amount !== 0) {
      lineas.push({ fecha, texto: r.concepto, concepto: conceptoDe(r.concepto), importe: -r.amount, estado: 'PAGADO' });
    }
  }
  lineas.sort((a, b) => a.fecha.localeCompare(b.fecha));
  const c2 = (v: number) => Math.round(v * 100) / 100;
  const pagado = c2(lineas.filter((l) => l.estado === 'PAGADO').reduce((s, l) => s + l.importe, 0));
  const pendiente = c2(lineas.filter((l) => l.estado === 'PENDIENTE').reduce((s, l) => s + l.importe, 0));
  const grupos = new Map<string, number>();
  for (const l of lineas) { const k = l.concepto ?? l.texto; grupos.set(k, c2((grupos.get(k) ?? 0) + l.importe)); }
  const orden = ['Sueldo', 'Horas extra', 'Aguinaldo', 'Adelanto'];
  const porConcepto = [...grupos].map(([concepto, importe]) => ({ concepto, importe })).filter((x) => x.importe !== 0)
    .sort((a, b) => (orden.indexOf(a.concepto) + 1 || 9) - (orden.indexOf(b.concepto) + 1 || 9));
  return { lineas, porConcepto, total: c2(pagado + pendiente), pagado, pendiente };
}

/** The short text for the employee (WhatsApp / print). */
export function textoResumen(nombre: string, periodo: Periodo, r: Resumen): string {
  const lineas = r.lineas.length === 0 ? ['Sin pagos registrados en el período.']
    : r.lineas.map((l) => `${formatearFechaLocal(l.fecha)} · ${l.concepto && l.concepto !== l.texto ? `${l.concepto} — ${l.texto}` : l.texto}: ${formatoPesos(l.importe)}${l.estado === 'PENDIENTE' ? ' (pendiente)' : ''}`);
  return [
    `${nombre} — ${periodo.titulo}`,
    '',
    ...lineas,
    '',
    `Total: ${formatoPesos(r.total)}`,
    `Pagado: ${formatoPesos(r.pagado)}`,
    ...(r.pendiente > 0 ? [`Pendiente: ${formatoPesos(r.pendiente)}`] : []),
  ].join('\n');
}
