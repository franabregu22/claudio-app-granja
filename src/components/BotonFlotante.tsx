import type { ReactNode } from 'react';

/**
 * The floating action button (owner 2026-12-09: always at hand on the phone). Bottom right, above the iPhone home bar and the
 * Android navigation bar (safe-area inset when the browser reports one), never under the page's own horizontal scroll.
 */
export function BotonFlotante({ onClick, titulo, children }: { onClick: () => void; titulo?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} title={titulo}
      style={{ bottom: 'max(1.5rem, calc(env(safe-area-inset-bottom) + 1rem))', right: 'max(1rem, calc(env(safe-area-inset-right) + 1rem))' }}
      className="fixed md:!right-8 z-40 flex items-center gap-1.5 bg-[#A8552E] text-white font-semibold pl-3 pr-4 py-3 rounded-full shadow-lg hover:bg-[#8B4423]">
      {children}
    </button>
  );
}
