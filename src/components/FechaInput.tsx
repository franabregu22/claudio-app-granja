import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { Calendar } from 'lucide-react';
import { dmyAIso, isoADmy, mascaraFecha } from './fechaTexto';

type Evento = { target: { value: string } };
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'min' | 'max'> & {
  /** ISO date (AAAA-MM-DD) or '' — controlled */
  value?: string | null;
  /** ISO date — uncontrolled (inline editors that save on blur) */
  defaultValue?: string | null;
  /** receives the ISO date (AAAA-MM-DD), or '' when the field is emptied; never a half-typed date */
  onChange?: (e: Evento) => void;
  /** receives the ISO date being shown ('' if empty or not a valid date) */
  onBlur?: (e: Evento) => void;
  min?: string;
  max?: string;
};

/**
 * Date field of the whole ERP (owner 2026-12-15: «todas las fechas DD/MM/AAAA, sí o sí»). The browser's own date field shows
 * MM/DD/AAAA on an English browser; this one always shows DD/MM/AAAA, can be typed, and opens the browser calendar from the
 * button. Callers keep working with ISO dates (AAAA-MM-DD), exactly as with <input type="date">.
 */
export function FechaInput({ value, defaultValue, onChange, onBlur, min, max, className = '', disabled, ...rest }: Props) {
  const controlado = value !== undefined;
  const actual = controlado ? (value ?? '') : (defaultValue ?? '');
  const [texto, setTexto] = useState(isoADmy(actual));
  const nativo = useRef<HTMLInputElement>(null);
  const ultimo = useRef(actual);

  // the parent changed the value (or reset it): show it
  useEffect(() => {
    if (controlado && (value ?? '') !== ultimo.current) { ultimo.current = value ?? ''; setTexto(isoADmy(value)); }
  }, [controlado, value]);

  const emitir = (iso: string) => { ultimo.current = iso; onChange?.({ target: { value: iso } }); };

  const escribir = (raw: string) => {
    const t = mascaraFecha(raw);
    setTexto(t);
    if (t === '') emitir('');
    else { const iso = dmyAIso(t); if (iso) emitir(iso); }
  };

  const salir = () => {
    const iso = texto === '' ? '' : dmyAIso(texto) ?? '';
    // a half-typed date goes back to the last valid one
    if (texto !== '' && !dmyAIso(texto)) setTexto(isoADmy(controlado ? value : ultimo.current));
    onBlur?.({ target: { value: texto !== '' && !dmyAIso(texto) ? (controlado ? (value ?? '') : ultimo.current) : iso } });
  };

  const abrirCalendario = () => {
    const n = nativo.current;
    if (!n) return;
    n.value = dmyAIso(texto) ?? '';
    try { n.showPicker(); } catch { n.focus(); }
  };

  // inline editors that save on blur: no calendar button (clicking it would end the edit)
  const conCalendario = !onBlur;
  return (
    <span className={`relative inline-flex items-center ${/\bw-full\b/.test(className) ? 'w-full' : ''}`}>
      <input {...rest} type="text" inputMode="numeric" autoComplete="off" placeholder={rest.placeholder ?? 'dd/mm/aaaa'} maxLength={10}
        value={texto} disabled={disabled} onChange={(e) => escribir(e.target.value)} onBlur={salir}
        className={`${className} ${conCalendario ? 'pr-8' : ''}`} />
      {conCalendario && (
        <>
          <button type="button" tabIndex={-1} onClick={abrirCalendario} disabled={disabled} aria-label="Abrir calendario"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#8A7A5C] hover:text-[#A8552E] disabled:opacity-40">
            <Calendar className="w-4 h-4" />
          </button>
          <input ref={nativo} type="date" tabIndex={-1} aria-hidden="true" min={min} max={max}
            className="absolute right-0 bottom-0 w-0 h-0 opacity-0 pointer-events-none"
            onChange={(e) => { if (e.target.value) { setTexto(isoADmy(e.target.value)); emitir(e.target.value); } }} />
        </>
      )}
    </span>
  );
}
