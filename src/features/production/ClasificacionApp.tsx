import { useEffect, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import {
  conteoDeLineas, CONTEO_VACIO, gradosDeSesion, huevosDe, lineasDeConteo, type ClassificationSession, type Conteo, type GradeRow,
} from '../../target/classification';
import { errorMessage } from '../../target/messages';
import { shiftDate } from '../../target/production';
import { getTodayDate } from '../../utils/dateUtils';
import { campo, etiqueta, Modal } from '../caja/Modal';
import { useClassificationDays, useClassificationSessions, useGrades, useProfileNames, useRectifyClassification, useRegisterClassification } from './useProduction';
import { NumeroInput } from '../../components/NumeroInput';
import { FechaInput } from '../../components/FechaInput';

const DIAS = 14;
const hora = (ts: string) => new Date(ts).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const fmt = (n: number) => n.toLocaleString('es-AR');

type Conteos = Record<string, Conteo>;

// ── draft kept in this browser per date until the session is saved (owner 2026-12-15) ──────────────────────────────────
interface Borrador { conteos: Conteos; lugar: string; notas: string; clave: string }
const claveBorrador = (fecha: string) => `granja.clasificacion.borrador.${fecha}`;
const nuevoBorrador = (): Borrador => ({ conteos: {}, lugar: '', notas: '', clave: crypto.randomUUID() });
function leerBorrador(fecha: string): Borrador {
  try {
    const b = JSON.parse(localStorage.getItem(claveBorrador(fecha)) ?? 'null') as Partial<Borrador> | null;
    if (b && typeof b === 'object') return { ...nuevoBorrador(), ...b, conteos: b.conteos ?? {} };
  } catch { /* sin almacenamiento o dato roto: empieza vacío */ }
  return nuevoBorrador();
}
const vacio = (b: Borrador) => lineasDeConteo(b.conteos).length === 0 && b.lugar === '' && b.notas === '';
function guardarBorrador(fecha: string, b: Borrador) {
  try { if (vacio(b)) localStorage.removeItem(claveBorrador(fecha)); else localStorage.setItem(claveBorrador(fecha), JSON.stringify(b)); } catch { /* solo en memoria */ }
}

/** − [number] +: big buttons to add one at a time while classifying; the number can also be typed. */
function Contador({ etiqueta: texto, ayuda, valor, onCambio }: { etiqueta: string; ayuda?: string; valor: number; onCambio: (n: number) => void }) {
  const boton = 'w-11 h-11 shrink-0 flex items-center justify-center rounded-lg border border-amber-300 bg-amber-50 text-amber-900 active:bg-amber-200 disabled:opacity-40';
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm text-gray-700 min-w-0">{texto}{ayuda && <span className="block text-xs text-gray-500">{ayuda}</span>}</span>
      <div className="flex items-center gap-1.5">
        <button type="button" aria-label={`Restar ${texto}`} className={boton} disabled={valor <= 0} onClick={() => onCambio(Math.max(0, valor - 1))}><Minus className="w-5 h-5" /></button>
        <NumeroInput inputMode="numeric" min="0" aria-label={texto} value={valor === 0 ? '' : valor} placeholder="0" onFocus={(e) => e.target.select()}
          onChange={(e) => onCambio(Math.max(0, Math.trunc(Number(e.target.value) || 0)))}
          className="w-16 h-11 border border-gray-300 rounded-lg text-center text-lg font-semibold" />
        <button type="button" aria-label={`Sumar ${texto}`} className={boton} onClick={() => onCambio(valor + 1)}><Plus className="w-5 h-5" /></button>
      </div>
    </div>
  );
}

/** One grade: boxes, maples and loose eggs (a weight grade) or eggs only (Descarte / Sucios), with its running total. */
function TarjetaGrado({ g, conteo, onCambio }: { g: GradeRow; conteo: Conteo; onCambio: (c: Conteo) => void }) {
  const total = huevosDe(conteo, g);
  return (
    <div className="bg-white rounded-lg border border-[#E4DCC8] p-3 space-y-2">
      <div className="flex items-baseline justify-between">
        <p className="font-semibold text-amber-900">{g.nombre}</p>
        <p className="text-sm text-gray-700"><span className="text-lg font-bold text-[#2C2419]">{fmt(total)}</span> huevos</p>
      </div>
      {g.con_peso ? (
        <>
          <Contador etiqueta={`Cajas ${g.nombre}`} ayuda={`de ${g.huevos_por_caja}`} valor={conteo.cajas} onCambio={(n) => onCambio({ ...conteo, cajas: n })} />
          <Contador etiqueta={`Maples ${g.nombre}`} ayuda={`de ${g.huevos_por_maple}`} valor={conteo.maples} onCambio={(n) => onCambio({ ...conteo, maples: n })} />
          <Contador etiqueta={`Unidades ${g.nombre}`} valor={conteo.unidades} onCambio={(n) => onCambio({ ...conteo, unidades: n })} />
        </>
      ) : (
        <Contador etiqueta={`Unidades ${g.nombre}`} valor={conteo.unidades} onCambio={(n) => onCambio({ ...conteo, unidades: n })} />
      )}
    </div>
  );
}

/** «Clasificados 393 · Descarte 5 · Sucios 7 · Total 405». */
function Totales({ grados, conteos }: { grados: GradeRow[]; conteos: Conteos }) {
  const de = (g: GradeRow) => huevosDe(conteos[g.id] ?? CONTEO_VACIO, g);
  const clasificados = grados.filter((g) => g.con_peso).reduce((t, g) => t + de(g), 0);
  const sinPeso = grados.filter((g) => !g.con_peso);
  const total = clasificados + sinPeso.reduce((t, g) => t + de(g), 0);
  return (
    <div className="sticky top-0 z-10 bg-amber-900 text-white rounded-lg px-4 py-2.5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm shadow">
      <span>Clasificados <b className="text-lg">{fmt(clasificados)}</b></span>
      {sinPeso.map((g) => <span key={g.id}>{g.nombre} <b>{fmt(de(g))}</b></span>)}
      <span className="ml-auto">Total <b className="text-lg">{fmt(total)}</b></span>
    </div>
  );
}

/** The weight grades first, then the ones without weight (Descarte, Sucios). */
function FormConteo({ grados, conteos, onCambio }: { grados: GradeRow[]; conteos: Conteos; onCambio: (c: Conteos) => void }) {
  const tarjeta = (g: GradeRow) => <TarjetaGrado key={g.id} g={g} conteo={conteos[g.id] ?? CONTEO_VACIO} onCambio={(c) => onCambio({ ...conteos, [g.id]: c })} />;
  const sinPeso = grados.filter((g) => !g.con_peso);
  return (
    <div className="space-y-3">
      <Totales grados={grados} conteos={conteos} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{grados.filter((g) => g.con_peso).map(tarjeta)}</div>
      {sinPeso.length > 0 && (
        <>
          <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide pt-1">Sin categoría de peso</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{sinPeso.map(tarjeta)}</div>
        </>
      )}
    </div>
  );
}

/**
 * Clasificación (F27-E; ADR-012 block 4; 0160; ADMIN and OPERATOR). Each grade is counted in boxes, maples and loose eggs
 * (Descarte / Sucios in eggs) with − / + buttons; the backend converts to eggs. What is typed stays in this browser per date until
 * the session is saved. Each save is one independent session (register_classification, one idempotency key per draft). The day's
 * sessions are listed with their exact entry; a current session can be rectified (rectify_classification, mandatory reason).
 */
export function ClasificacionApp() {
  const hoy = getTodayDate();
  const grados = useGrades();
  const resumen = useClassificationDays(shiftDate(hoy, -DIAS), hoy);
  const registrar = useRegisterClassification();
  const [fecha, setFecha] = useState(hoy);
  const [borrador, setBorrador] = useState<Borrador>(() => leerBorrador(hoy));
  const [ok, setOk] = useState<number | null>(null);
  const [dia, setDia] = useState(hoy);

  useEffect(() => { guardarBorrador(fecha, borrador); }, [fecha, borrador]);

  const activos = (grados.data ?? []).filter((g) => g.activo);
  const lineas = lineasDeConteo(borrador.conteos);
  const puede = fecha !== '' && lineas.length > 0 && !registrar.isPending;
  const cambiar = (b: Partial<Borrador>) => { setBorrador((x) => ({ ...x, ...b })); setOk(null); };

  function cambiarFecha(f: string) { setFecha(f); setBorrador(leerBorrador(f)); setOk(null); }

  function guardar() {
    registrar.mutate({ idempotencyKey: borrador.clave, date: fecha, lines: lineas, location: borrador.lugar, reason: borrador.notas }, {
      onSuccess: (r) => { setBorrador(nuevoBorrador()); setOk((r as { total_quantity: number }).total_quantity); setDia(fecha); },
    });
  }

  const porDia = new Map<string, NonNullable<typeof resumen.data>>();
  for (const r of resumen.data ?? []) porDia.set(r.business_date, [...(porDia.get(r.business_date) ?? []), r]);

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-4 md:px-6 pt-6 pb-20 space-y-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-[#A8552E] uppercase">Granja Santo Tomás</p>
        <h1 className="text-2xl font-bold text-[#2C2419] mt-1">Clasificación</h1>
      </div>

      <div className="bg-[#FFFDF8] p-4 md:p-5 rounded-lg border border-amber-200 space-y-4 max-w-2xl">
        <p className="text-sm font-semibold text-amber-900">Nueva sesión de clasificación</p>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm font-medium text-gray-700">Fecha
            <FechaInput value={fecha} onChange={(e) => cambiarFecha(e.target.value)} className="w-full border border-gray-300 rounded px-3 py-2 mt-1" />
          </label>
          <label className="block text-sm font-medium text-gray-700">Lugar (opcional)
            <input type="text" value={borrador.lugar} onChange={(e) => cambiar({ lugar: e.target.value })} className="w-full border border-gray-300 rounded px-3 py-2 mt-1" />
          </label>
        </div>
        {grados.isLoading ? <p className="text-sm text-gray-500">Cargando clasificaciones…</p> : activos.length === 0 ? (
          <p className="text-sm text-amber-800">No hay clasificaciones activas. Un administrador debe cargarlas.</p>
        ) : (
          <FormConteo grados={activos} conteos={borrador.conteos} onCambio={(conteos) => cambiar({ conteos })} />
        )}
        <label className="block text-sm font-medium text-gray-700">Notas (opcional)
          <input type="text" value={borrador.notas} onChange={(e) => cambiar({ notas: e.target.value })} className="w-full border border-gray-300 rounded px-3 py-2 mt-1" />
        </label>
        {lineas.length > 0 && <p className="text-xs text-gray-500">Lo cargado queda guardado en este dispositivo hasta que toques «Guardar clasificación».</p>}
        {(registrar.error || grados.error) ? <div className="bg-red-100 border border-red-300 text-red-800 px-3 py-2 rounded text-sm">{errorMessage(registrar.error ?? grados.error)}</div> : null}
        {ok !== null && <p className="text-sm text-green-700">Clasificación registrada: {fmt(ok)} huevos.</p>}
        <div className="flex gap-2">
          {lineas.length > 0 && (
            <button type="button" onClick={() => { if (window.confirm('¿Borrar todo lo cargado sin guardar?')) cambiar({ conteos: {} }); }}
              className="px-4 py-2 rounded border border-gray-300 text-gray-700 bg-white">Limpiar</button>
          )}
          <button onClick={guardar} disabled={!puede} className="flex-1 bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded font-medium disabled:opacity-50">
            {registrar.isPending ? 'Guardando...' : 'Guardar clasificación'}
          </button>
        </div>
      </div>

      <SesionesDelDia dia={dia} onDia={setDia} grados={grados.data ?? []} />

      <div>
        <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide mb-2">Últimos {DIAS} días</p>
        {resumen.error ? <p className="text-sm text-red-700">{errorMessage(resumen.error)}</p> : porDia.size === 0 ? (
          <p className="text-sm text-[#8A7A5C]">Sin clasificaciones en el período.</p>
        ) : (
          <div className="space-y-2">
            {[...porDia.entries()].map(([d, rows]) => (
              <button key={d} onClick={() => setDia(d)} className="w-full text-left bg-white rounded-lg border border-[#E4DCC8] p-3 text-sm hover:border-amber-400">
                <p className="font-semibold text-amber-900">{d} · total {fmt(rows[0].day_total)} huevos · {rows[0].day_sessions} sesión(es)</p>
                <p className="text-gray-700">{rows.map((r) => `${r.grade_nombre}: ${fmt(r.quantity)} (${r.share_pct.toFixed(1)}%)`).join(' · ')}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** D-CLS-4: every session of the selected day, collapsed; the detail shows the exact entry and the rectification history. */
function SesionesDelDia({ dia, onDia, grados }: { dia: string; onDia: (d: string) => void; grados: GradeRow[] }) {
  const sesiones = useClassificationSessions(dia);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [rectificando, setRectificando] = useState<ClassificationSession | null>(null);
  const perfiles = useProfileNames();
  const responsable = (id: string | null) => (id && perfiles.data?.get(id)) || '—';
  return (
    <div className="max-w-2xl">
      <div className="flex items-center justify-between mb-2 gap-2">
        <p className="text-xs font-semibold text-[#8A6A2E] uppercase tracking-wide">Sesiones del día</p>
        <FechaInput aria-label="Día de las sesiones" value={dia} onChange={(e) => onDia(e.target.value)} className="border border-gray-300 rounded px-2 py-1 text-sm" />
      </div>
      {sesiones.isLoading ? <p className="text-sm text-gray-500">Cargando sesiones…</p> : sesiones.error ? (
        <p className="text-sm text-red-700">{errorMessage(sesiones.error)}</p>
      ) : (sesiones.data ?? []).length === 0 ? <p className="text-sm text-[#8A7A5C]">No hay sesiones ese día.</p> : (
        <div className="space-y-2">
          {(sesiones.data ?? []).map((s) => (
            <div key={s.current.id} className="bg-white rounded-lg border border-[#E4DCC8]">
              <button onClick={() => setAbierta(abierta === s.current.id ? null : s.current.id)} className="w-full flex items-center justify-between gap-2 p-3 text-left text-sm">
                <span className="flex items-center gap-2">
                  <ChevronDown className={`w-4 h-4 transition ${abierta === s.current.id ? 'rotate-180' : ''}`} />
                  <span>{hora(s.current.created_at)} · {responsable(s.current.created_by)} · Total {fmt(s.current.total)} huevos{s.current.location ? ` · ${s.current.location}` : ''}</span>
                  {s.history.length > 0 && <span className="text-xs bg-blue-100 text-blue-800 px-2 py-0.5 rounded">Rectificada</span>}
                </span>
                <span className="text-xs text-[#A8552E]">{abierta === s.current.id ? 'Ocultar' : 'Ver detalle'}</span>
              </button>
              {abierta === s.current.id && (
                <div className="px-4 pb-3 border-t border-[#E4DCC8] bg-[#FAF6EE] text-sm space-y-1">
                  {gradosDeSesion(s.current.lines).map((g) => <p key={g.grade_id} className="pt-1">{g.grade_nombre} — {g.detalle}</p>)}
                  {s.current.rectification_reason && <p className="text-xs text-gray-600">Motivo de la rectificación: {s.current.rectification_reason}</p>}
                  {s.history.length > 0 && (
                    <details className="text-xs text-gray-600">
                      <summary className="cursor-pointer">Versiones anteriores ({s.history.length})</summary>
                      {s.history.map((h) => (
                        <div key={h.id} className="mt-1 pl-2 border-l border-gray-300">
                          <p>{hora(h.created_at)} · {responsable(h.created_by)} · Total {fmt(h.total)} huevos{h.rectification_reason ? ` · motivo: ${h.rectification_reason}` : ''}</p>
                          {gradosDeSesion(h.lines).map((g) => <p key={g.grade_id}>{g.grade_nombre} — {g.detalle}</p>)}
                        </div>
                      ))}
                    </details>
                  )}
                  <button onClick={() => setRectificando(s)} className="mt-2 text-sm px-3 py-1.5 bg-amber-100 text-amber-900 rounded-lg hover:bg-amber-200">Rectificar</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {rectificando && <RectificarModal sesion={rectificando} grados={grados} onClose={() => setRectificando(null)} />}
    </div>
  );
}

/** ADR-012 RPC 47: the whole current session is replaced; the prior version is kept; the reason is mandatory. */
function RectificarModal({ sesion, grados, onClose }: { sesion: ClassificationSession; grados: GradeRow[]; onClose: () => void }) {
  const rectificar = useRectifyClassification();
  const [conteos, setConteos] = useState<Conteos>(() => conteoDeLineas(sesion.current.lines));
  const [motivo, setMotivo] = useState('');
  const [clave] = useState(() => crypto.randomUUID());   // idempotency: one per opened form
  const lineas = lineasDeConteo(conteos);
  // the active grades plus any grade of the session that is no longer active
  const visibles = grados.filter((g) => g.activo || sesion.current.lines.some((l) => l.grade_id === g.id));
  return (
    <Modal titulo={`Rectificar sesión de las ${hora(sesion.current.created_at)}`} onClose={onClose} textoGuardar="Rectificar"
      puedeGuardar={lineas.length > 0 && motivo.trim() !== ''} guardando={rectificar.isPending} error={rectificar.error}
      onSubmit={() => rectificar.mutate({ idempotencyKey: clave, classificationId: sesion.current.id, lines: lineas, reason: motivo }, { onSuccess: onClose })}>
      <FormConteo grados={visibles} conteos={conteos} onCambio={setConteos} />
      <label className={etiqueta}>Motivo de la rectificación
        <input type="text" value={motivo} onChange={(e) => setMotivo(e.target.value)} className={campo} />
      </label>
      <p className="text-xs text-gray-500">La sesión original queda guardada como versión anterior. Los totales del día usan la versión corregida.</p>
    </Modal>
  );
}
