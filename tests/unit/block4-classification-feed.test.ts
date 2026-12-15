/**
 * Phase 27 acceptance fixes block 4 (ADR-012 / ADR-013) — pure frontend behaviour.
 *   - Classification lines travel as typed (quantity + unit); React never converts maples to eggs.
 *   - The session detail shows the stored entry and the backend's canonical count.
 *   - Manufacturing offers only the versions effective on the chosen date.
 *   - Formula versions / lines have no direct write path; publication is RPC 48.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { conteoDeLineas, describeLine, gradosDeSesion, huevosDe, lineasDeConteo, rectifyClassification, registerClassification } from '../../src/target/classification';
import { DIRECT_WRITES, TARGET_RPCS, writeTable } from '../../src/target/db';
import { publishFormulaVersion, rectifyFeedManufacturing, userLabel, versionsEffectiveOn, type FormulaVersionRow } from '../../src/target/feed';

function rpcStub() {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client = { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: {}, error: null }; } };
  return { client: client as never, calls };
}

describe('ADR-012 classification entry units', () => {
  it('register sends quantity + unit exactly as typed (no conversion)', async () => {
    const { client, calls } = rpcStub();
    await registerClassification(client, { idempotencyKey: 'k', date: '2026-10-01', lines: [
      { classification_grade_id: 'n1', quantity: 3, unit: 'MAPLE' },
      { classification_grade_id: 'xl', quantity: 2, unit: 'MAPLE' },
      { classification_grade_id: 'sucios', quantity: 3, unit: 'UNIDAD' },
    ] });
    expect(calls[0].fn).toBe('register_classification');
    expect(calls[0].args.p_lines).toEqual([
      { classification_grade_id: 'n1', quantity: 3, unit: 'MAPLE' },
      { classification_grade_id: 'xl', quantity: 2, unit: 'MAPLE' },
      { classification_grade_id: 'sucios', quantity: 3, unit: 'UNIDAD' },
    ]);
  });

  it('rectify sends the whole session, the reason and its own idempotency key', async () => {
    const { client, calls } = rpcStub();
    await rectifyClassification(client, { idempotencyKey: 'r', classificationId: 'c1', reason: 'error', lines: [{ classification_grade_id: 'n1', quantity: 2, unit: 'MAPLE' }] });
    expect(calls[0]).toEqual({ fn: 'rectify_classification', args: {
      p_idempotency_key: 'r', p_classification_id: 'c1', p_reason: 'error', p_lines: [{ classification_grade_id: 'n1', quantity: 2, unit: 'MAPLE' }],
    } });
  });

  it('the detail shows the stored entry; the egg count in parentheses is the stored canonical value', () => {
    expect(describeLine({ entered_quantity: 3, entered_unit: 'MAPLE', quantity: 90 })).toBe('3 maples (90 huevos)');
    expect(describeLine({ entered_quantity: 1, entered_unit: 'MAPLE', quantity: 20 })).toBe('1 maple (20 huevos)');
    expect(describeLine({ entered_quantity: 2, entered_unit: 'UNIDAD', quantity: 2 })).toBe('2 unidades');
    expect(describeLine({ entered_quantity: 1, entered_unit: 'UNIDAD', quantity: 1 })).toBe('1 unidad');
  });

  it('no maple factor lives in the frontend (the conversion is the backend\'s)', () => {
    for (const f of ['src/target/classification.ts', 'src/features/production/ClasificacionApp.tsx']) {
      const src = readFileSync(f, 'utf8');
      expect(src).not.toMatch(/\*\s*(20|30)\b|\b(20|30)\s*\*/);
    }
  });
});

describe('0160 boxes, maples and loose eggs (owner 2026-12-15)', () => {
  it('one line per unit with a quantity, as typed (2 cajas + 1 maple + 3 unidades of N1; Sucios 7; a blank grade is not sent)', () => {
    expect(lineasDeConteo({ n1: { cajas: 2, maples: 1, unidades: 3 }, sucios: { cajas: 0, maples: 0, unidades: 7 }, n2: { cajas: 0, maples: 0, unidades: 0 } })).toEqual([
      { classification_grade_id: 'n1', quantity: 2, unit: 'CAJA' },
      { classification_grade_id: 'n1', quantity: 1, unit: 'MAPLE' },
      { classification_grade_id: 'n1', quantity: 3, unit: 'UNIDAD' },
      { classification_grade_id: 'sucios', quantity: 7, unit: 'UNIDAD' },
    ]);
  });

  it('the running total uses the backend factors (N1 2·180 + 1·30 + 3 = 393; XL 1·120 + 1·20 + 2 = 142)', () => {
    expect(huevosDe({ cajas: 2, maples: 1, unidades: 3 }, { huevos_por_caja: 180, huevos_por_maple: 30 })).toBe(393);
    expect(huevosDe({ cajas: 1, maples: 1, unidades: 2 }, { huevos_por_caja: 120, huevos_por_maple: 20 })).toBe(142);
  });

  it('a stored session comes back as counts for the rectification, and its detail reads box first', () => {
    const lines = [
      { grade_id: 'n1', grade_nombre: 'N1', entered_quantity: 3, entered_unit: 'UNIDAD' as const, quantity: 3 },
      { grade_id: 'n1', grade_nombre: 'N1', entered_quantity: 2, entered_unit: 'CAJA' as const, quantity: 360 },
      { grade_id: 'n1', grade_nombre: 'N1', entered_quantity: 1, entered_unit: 'MAPLE' as const, quantity: 30 },
      { grade_id: 'su', grade_nombre: 'Sucios', entered_quantity: 7, entered_unit: 'UNIDAD' as const, quantity: 7 },
    ];
    expect(conteoDeLineas(lines)).toEqual({ n1: { cajas: 2, maples: 1, unidades: 3 }, su: { cajas: 0, maples: 0, unidades: 7 } });
    expect(gradosDeSesion(lines)).toEqual([
      { grade_id: 'n1', grade_nombre: 'N1', detalle: '2 cajas · 1 maple · 3 unidades = 393 huevos', huevos: 393 },
      { grade_id: 'su', grade_nombre: 'Sucios', detalle: '7 unidades', huevos: 7 },
    ]);
    expect(describeLine({ entered_quantity: 1, entered_unit: 'CAJA', quantity: 120 })).toBe('1 caja (120 huevos)');
  });

  it('the draft is kept per date in this browser until the session is saved', () => {
    const src = readFileSync('src/features/production/ClasificacionApp.tsx', 'utf8');
    expect(src).toMatch(/granja\.clasificacion\.borrador\.\$\{fecha\}/);
    expect(src).toMatch(/useEffect\(\(\) => \{ guardarBorrador\(fecha, borrador\); \}, \[fecha, borrador\]\)/);
    expect(src).toMatch(/onSuccess: \(r\) => \{ setBorrador\(nuevoBorrador\(\)\)/);
  });
});

describe('ADR-013 formula publication and selector', () => {
  const V = (id: string, from: string, to: string | null): FormulaVersionRow => ({ id, feed_type_id: 't', version: Number(id.slice(1)), effective_from: from, effective_to: to });
  const versions = [V('v1', '2026-01-01', '2026-09-30'), V('v2', '2026-10-01', null)];

  it('the manufacturing selector returns only the version effective on the chosen date', () => {
    expect(versionsEffectiveOn(versions, '2026-09-30').map((v) => v.id)).toEqual(['v1']);
    expect(versionsEffectiveOn(versions, '2026-10-01').map((v) => v.id)).toEqual(['v2']);
    expect(versionsEffectiveOn(versions, '2025-12-31')).toEqual([]);
    expect(versionsEffectiveOn(versions, '')).toEqual([]);
  });

  it('publication is one RPC call with the whole composition', async () => {
    const { client, calls } = rpcStub();
    await publishFormulaVersion(client, { feedTypeId: 't', effectiveFrom: '2026-10-02', lines: [{ ingredientId: 'maiz', quantityKg: 60 }, { ingredientId: 'soja', quantityKg: 40 }] });
    expect(calls).toEqual([{ fn: 'publish_feed_formula_version', args: {
      p_feed_type_id: 't', p_effective_from: '2026-10-02', p_reason: null, p_comment: null,   // 0125: section per line (MACRO by default) + comment
      p_lines: [{ ingredient_id: 'maiz', quantity_kg: 60, section: 'MACRO' }, { ingredient_id: 'soja', quantity_kg: 40, section: 'MACRO' }],
    } }]);
  });

  it('formula versions / lines have no direct write path; the two RPCs are authorized', async () => {
    expect(Object.keys(DIRECT_WRITES)).not.toContain('feed_formula_version');
    expect(Object.keys(DIRECT_WRITES)).not.toContain('feed_formula_line');
    expect(TARGET_RPCS).toContain('publish_feed_formula_version');
    expect(TARGET_RPCS).toContain('rectify_classification');
    await expect(writeTable({} as never, 'feed_formula_version' as never, 'insert' as never, {})).rejects.toMatchObject({ code: 'DIRECT_WRITE_NOT_ALLOWED' });
  });
});

describe('ADR-014 manufacturing history and rectification', () => {
  it('author labels stay within the caller\'s permissions', () => {
    const profiles = new Map([['a', 'admin@example.invalid']]);
    expect(userLabel('me', 'me', profiles)).toBe('Vos');
    expect(userLabel('a', 'me', profiles)).toBe('admin@example.invalid');
    expect(userLabel('other', 'me', profiles)).toBe('Otro usuario');
    expect(userLabel(null, 'me', profiles)).toBe('Otro usuario');
    // owner 2026-11-27: the caller's own record shows their name too when the profile has one
    expect(userLabel('me', 'me', new Map([['me', 'Ana Pérez']]))).toBe('Ana Pérez');
  });

  it('rectification is one RPC call with the whole record and the reason (no client-side correction)', async () => {
    const { client, calls } = rpcStub();
    await rectifyFeedManufacturing(client, { idempotencyKey: 'k', manufacturingId: 'm1', quantityKg: 50, reason: 'eran 50', batchNumber: 'L-1' });
    expect(calls).toEqual([{ fn: 'rectify_feed_manufacturing', args: {
      p_idempotency_key: 'k', p_manufacturing_id: 'm1', p_quantity_kg: 50, p_reason: 'eran 50', p_batch_number: 'L-1', p_formula_version_id: null,
      p_notes: null,   // 0125: NULL keeps the comment
    } }]);
    expect(TARGET_RPCS).toContain('rectify_feed_manufacturing');
    expect(Object.keys(DIRECT_WRITES)).not.toContain('feed_manufacturing');
  });
});
