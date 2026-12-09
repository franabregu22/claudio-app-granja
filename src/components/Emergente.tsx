import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A chip that opens a floating box (owner 2026-12-09: the change history must be readable from the phone). Tap / click toggles it,
 * the mouse opens it on hover; a tap outside, Escape or a scroll closes it. Fixed position: a scrolling table never clips it.
 */
export function Emergente({ etiqueta, titulo, claseEtiqueta, children }: {
  etiqueta: ReactNode; titulo: string; claseEtiqueta: string; children: ReactNode;
}) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [fijo, setFijo] = useState(false);   // opened by a tap / click: hover leaving does not close it
  const raiz = useRef<HTMLSpanElement>(null);
  const abrir = () => {
    const b = raiz.current?.getBoundingClientRect();
    if (b) setPos({ x: Math.max(8, Math.min(b.left, window.innerWidth - 296)), y: b.bottom + 4 });
  };
  const cerrar = () => { setPos(null); setFijo(false); };

  useEffect(() => {
    if (!pos) return;
    const fuera = (e: Event) => { if (raiz.current && !raiz.current.contains(e.target as Node)) cerrar(); };
    const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape') cerrar(); };
    document.addEventListener('pointerdown', fuera);
    document.addEventListener('keydown', tecla);
    window.addEventListener('scroll', cerrar, true);
    return () => { document.removeEventListener('pointerdown', fuera); document.removeEventListener('keydown', tecla); window.removeEventListener('scroll', cerrar, true); };
  }, [pos]);

  return (
    <span ref={raiz} className="ml-1.5 inline-block align-middle">
      <button type="button" aria-expanded={pos !== null} aria-label={`${titulo} (tocá para ver)`}
        onClick={() => { if (fijo) cerrar(); else { abrir(); setFijo(true); } }}
        onMouseEnter={() => { if (!fijo) abrir(); }} onMouseLeave={() => { if (!fijo) setPos(null); }}
        className={`${claseEtiqueta} cursor-pointer`}>
        {etiqueta}
      </button>
      {pos && (
        <span role="dialog" aria-label={titulo} style={{ left: pos.x, top: pos.y }}
          className="fixed z-50 block w-72 max-w-[85vw] max-h-[60vh] overflow-y-auto bg-white border border-[#E4DCC8] rounded-lg shadow p-3 text-xs text-gray-700 space-y-2 text-left font-normal whitespace-normal">
          <span className="block font-semibold text-[#2C2419]">{titulo}</span>
          {children}
        </span>
      )}
    </span>
  );
}
