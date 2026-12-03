/** 0146 (owner 2026-12-03): the number as ARCA identifies it, the reading of an issued invoice, the duplicate message, the screens. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { avisoDuplicado, claveNumero, lecturaVenta, mensajeComprobante, partirNumero, registrarNotaCredito, anularRegistroVenta } from '../../src/target/fiscalLibro';
import { errorMessage } from '../../src/target/messages';
import { TargetDbError } from '../../src/target/db';

describe('the number as ARCA identifies it (same rule as the SQL fiscal_number_key)', () => {
  it('00001-00000068 = 0001-00000068 = 1-68; other text trimmed and upper-cased; empty → null', () => {
    expect(claveNumero('00001-00000068')).toBe('1-68');
    expect(claveNumero(' 0001 - 00000068 ')).toBe('1-68');
    expect(claveNumero('b-12')).toBe('B-12');
    expect(claveNumero('  ')).toBeNull();
    expect(claveNumero(null)).toBeNull();
    const sql = readFileSync(resolve(__dirname, '../../supabase/target-migrations/0146_comprobantes_duplicados_anular_nc.sql'), 'utf8');
    expect(sql).toContain("~ '^[0-9]{1,9}-[0-9]{1,15}$'");
  });
  it('a printed number splits into punto de venta and número', () => {
    expect(partirNumero('00001-00000068')).toEqual({ puntoVenta: '00001', numero: '00000068' });
    expect(partirNumero('123')).toEqual({ puntoVenta: '', numero: '123' });
    expect(partirNumero(null)).toEqual({ puntoVenta: '', numero: '' });
  });
});

describe('reading the PDF of an issued Factura B / credit note', () => {
  it('fills date (→ period), number and total; warns what to review', () => {
    const l = lecturaVenta({ document_type: 'INVOICE_B', number: '00001-00000068', date: '2026-11-30', total: 3344999.85, issues: [] }, 'INVOICE_B');
    expect(l).toEqual({ fecha: '2026-11-30', puntoVenta: '00001', numero: '00000068', total: 3344999.85, avisos: [] });
    const m = lecturaVenta({ document_type: 'INVOICE_A', number: null, date: null, total: 0, issues: ['x'] }, 'INVOICE_B');
    expect(m.total).toBeNull();
    expect(m.avisos).toEqual(['El archivo no parece una Factura B (se leyó «INVOICE_A»).', 'No se leyó la fecha: completala.', 'No se leyó el número: completalo.', 'x']);
  });
});

describe('the duplicate alert names the one already registered', () => {
  it('client pre-check text and the database error (DUPLICATE_FISCAL_DOCUMENT with its detail)', () => {
    expect(avisoDuplicado({ id: 'd', numero: '0001-00000068', fecha: '2026-11-30', tipo: 'Factura B' }))
      .toBe('Ya está cargada: Factura B 0001-00000068 del 30/11/2026. No se puede registrar de nuevo.');
    expect(errorMessage({ message: 'DUPLICATE_FISCAL_DOCUMENT: Ya está cargada: Factura A 0003-00000010 del 03/12/2030' }))
      .toBe('Ya está cargada: Factura A 0003-00000010 del 03/12/2030. No se puede registrar de nuevo.');
    expect(errorMessage({ message: 'DUPLICATE_FISCAL_DOCUMENT' })).toBe('Ese comprobante ya está registrado para ese proveedor o emisor.');
    expect(mensajeComprobante(new TargetDbError('CREDIT_NOTE_EXCEEDS_INVOICE', '10'), errorMessage)).toBe('La nota de crédito supera lo que queda de la factura.');
    expect(mensajeComprobante(new TargetDbError('PERIOD_CLOSED', ''), errorMessage)).toBe('El período está cerrado.');
  });
});

describe('the RPC calls', () => {
  it('credit note: number formatted as ARCA, period first of month; annulment with its reason', async () => {
    const calls: [string, unknown][] = [];
    const client = { rpc: (fn: string, args: unknown) => { calls.push([fn, args]); return Promise.resolve({ data: { fiscal_document_id: 'n' }, error: null }); } };
    await registrarNotaCredito(client as never, { facturaId: 'f', fecha: '2026-12-03', periodo: '2026-12-01', puntoVenta: '1', numero: '5', total: 100, reason: ' ' });
    await anularRegistroVenta(client as never, 'f', 'Registrada dos veces');
    expect(calls).toEqual([
      ['register_sale_credit_note', { p_fiscal_document_id: 'f', p_document_date: '2026-12-03', p_fiscal_period: '2026-12-01', p_external_number: '0001-00000005', p_total_amount: 100, p_reason: null }],
      ['annul_sale_fiscal_document', { p_fiscal_document_id: 'f', p_reason: 'Registrada dos veces' }],
    ]);
  });
});

describe('the screens (Libro IVA Ventas, Registrar Factura B)', () => {
  const s = readFileSync(resolve(__dirname, '../../src/features/fiscal/Solapas.tsx'), 'utf8');
  it('Factura B: «Leer factura», the duplicate blocks saving', () => {
    expect(s).toContain("const duplicada = useDuplicado('INVOICE_B', pv, numero);");
    expect(s).toContain('!clientes.isLoading && !duplicada}');
    expect(s).toContain('<ArchivoConLectura archivo={archivo} onArchivo={setArchivo} leer={leer} avisos={avisos} que="Factura B" />');
  });
  it('each sales invoice: «Nota de crédito»; «Anular» only without order and without credit note', () => {
    expect(s).toContain('<AccionesVenta d={porId.get(f.id)} conNota={cancelados.has(f.id)} onNota={setNotaDe} onAnular={setAnularDe} />');
    expect(s).toContain("{!d.pedido_id && !conNota && <button type=\"button\" onClick={() => onAnular(d)}");
    expect(s).toContain("const duplicada = useDuplicado('CREDIT_NOTE', pv, numero);");
  });
});
