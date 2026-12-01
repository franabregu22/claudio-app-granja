/**
 * Backlog #1 (owner 2026-11-30): what an invoice reading fills in «Nuevo gasto». Pure (unit-tested). The owner reviews everything
 * before saving; whatever does not fit the form exactly is left for the owner, with a notice, never guessed.
 *   * date, invoice number;
 *   * supplier: the one whose CUIT is the issuer's; none → «Sin proveedor» with the issuer CUIT and name (a supplier already chosen
 *     is kept);
 *   * Factura A addressed to Santo Tomás (or receiver unread, with a notice) with ONE IVA rate and its neto → neto + rate + other
 *     taxes (the form computes the total; a difference with the printed total is shown); several rates → Factura A, neto by hand;
 *   * a Factura A to another CUIT → «Otro» (its IVA is not Santo Tomás's); B / C / recibo → that type and the total; a ticket or
 *     another document without an issuer CUIT → «Sin factura» and the total (a document type needs the issuer's CUIT).
 */
import type { ComprobanteForm } from '../../target/expenses';
import { ALICUOTAS_IVA, facturaADesdeLineas, FISCAL_VACIO, type ComponenteForm, type FiscalDocumentType, totalFacturaA, type TaxKind } from '../../target/fiscal';
import type { InvoiceRead, ReadTaxKind } from '../../target/invoiceRead';
import type { SupplierRow } from '../../target/masters';
import { formatoPesos } from '../pedidos/helpers';

export interface LecturaAplicada {
  fecha: string | null;
  /** the supplier to select; null = keep the current choice */
  proveedorId: string | null;
  comprobante: Pick<ComprobanteForm, 'numero' | 'fiscal' | 'cuitEmisor' | 'nombreEmisor'>;
  /** Factura A: the neto and its rate, and the other taxes (the total is computed by the form) */
  facturaA: { neto: string; alicuota: string; otros: ComponenteForm[] } | null;
  /** the typed total (any other document) */
  total: string | null;
  avisos: string[];
}

const digitos = (v: string | null | undefined) => (v ?? '').replace(/[^0-9]/g, '');
const fmtCuit = (c: string) => `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`;
const OTRO: Record<ReadTaxKind, TaxKind> = { PERCEPTION_IVA: 'PERCEPTION', PERCEPTION_IIBB: 'IIBB', IIBB: 'IIBB', OTHER: 'OTHER' };
const OTRA_CLASE: Partial<Record<InvoiceRead['document_type'], FiscalDocumentType>> = { INVOICE_B: 'INVOICE_B', INVOICE_C: 'INVOICE_C', RECEIPT: 'RECEIPT' };
const ISSUES: Record<string, string> = {
  NETO_AJUSTADO: 'El neto que leí no cerraba con el total: lo tomé como total − impuestos. Revisalo.',
  NETO_NO_CIERRA: 'Los impuestos leídos no cierran con el total: revisá los importes.',
  FECHA_DESCARTADA: 'La fecha leída no es válida (futura o de hace más de dos años): revisala.',
};

export function aplicarLectura(r: InvoiceRead, proveedores: SupplierRow[], proveedorActual: string): LecturaAplicada {
  const avisos: string[] = [];
  const conCuit = (proveedores.filter((p) => p.activo && r.issuer_cuit && digitos(p.fiscal_id) === r.issuer_cuit));
  const prov = conCuit.length === 1 ? conCuit[0] : null;
  const sinProveedor = !prov && proveedorActual === '';
  if (r.issuer_cuit_source === 'HISTORY') avisos.push('El CUIT del emisor no se leía: lo tomé de facturas anteriores de ese comercio.');
  if (!prov && r.issuer_cuit && proveedorActual !== '') avisos.push(`El CUIT del emisor (${fmtCuit(r.issuer_cuit)}) no es de ningún proveedor cargado: dejé el proveedor que elegiste.`);
  const cuitEmisor = sinProveedor && r.issuer_cuit ? fmtCuit(r.issuer_cuit) : '';
  const nombreEmisor = sinProveedor ? r.issuer_name ?? '' : '';

  let fiscal = { ...FISCAL_VACIO };
  let facturaA: LecturaAplicada['facturaA'] = null;
  let total: string | null = r.total.toFixed(2);
  const esA = r.document_type === 'INVOICE_A';
  if (esA && r.receiver_status === 'OTHER') {
    fiscal = { ...FISCAL_VACIO, tipo: 'OTHER' };
    avisos.push(`La Factura A está a nombre de otro CUIT (${fmtCuit(r.receiver_cuit ?? '')}): la cargué como «Otro», sin IVA computable.`);
  } else if (esA) {
    fiscal = { ...FISCAL_VACIO, tipo: 'INVOICE_A' };
    total = null;
    if (r.receiver_status === 'UNKNOWN') avisos.push('No pude leer el CUIT del receptor: revisá que la factura esté a nombre de Santo Tomás.');
    const otros: ComponenteForm[] = r.other_taxes.map((t) => ({ tax_kind: OTRO[t.kind], base: '', alicuota: '', importe: t.amount.toFixed(2) }));
    const tasa = r.iva.length === 1 ? ALICUOTAS_IVA.find((a) => Number(a) === r.iva[0].rate) : undefined;
    if (r.net !== null && tasa) {
      facturaA = { neto: r.net.toFixed(2), alicuota: tasa, otros };
      const calculado = totalFacturaA(facturaADesdeLineas([{ neto: facturaA.neto, alicuota: tasa }], otros));
      if (calculado !== null && Math.abs(calculado - r.total) >= 0.01) {
        avisos.push(`El total calculado (${formatoPesos(calculado)}) no coincide con el de la factura (${formatoPesos(r.total)}): revisá el neto y los impuestos.`);
      }
    } else {
      facturaA = { neto: '', alicuota: ALICUOTAS_IVA[0], otros };
      avisos.push(r.iva.length > 1
        ? `La factura tiene varias alícuotas de IVA: cargá el neto a mano (total de la factura ${formatoPesos(r.total)}).`
        : `No pude leer el neto y el IVA discriminados: cargalos a mano (total de la factura ${formatoPesos(r.total)}).`);
    }
  } else if (OTRA_CLASE[r.document_type] || r.issuer_cuit || !sinProveedor) {
    fiscal = { ...FISCAL_VACIO, tipo: OTRA_CLASE[r.document_type] ?? 'OTHER' };
    if (r.document_type === 'INVOICE_M') avisos.push('Es una Factura M: la cargué como «Otro». Si corresponde computar su IVA, cargala como Factura A.');
    if (sinProveedor && !r.issuer_cuit) avisos.push('No pude leer el CUIT del emisor: completalo o elegí el proveedor.');
  }
  for (const i of r.issues) avisos.push(ISSUES[i] ?? `Duda de la lectura: ${i}`);
  return {
    fecha: r.date, proveedorId: prov ? prov.id : null,
    comprobante: { numero: fiscal.tipo === '' ? '' : r.number ?? '', fiscal, cuitEmisor, nombreEmisor },
    facturaA, total, avisos,
  };
}
