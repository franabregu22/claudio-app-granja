import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../auth/useAuth';
import { attachFiscalDocumentFile } from '../../target/fiscalLibro';
import { errorMessage } from '../../target/messages';

/** 0143: the PDF / photo of a sales invoice (as issued in ARCA). Used by Fiscal and, owner 2026-11-30 (backlog #3), by Pedidos. */
export function AdjuntarPdf({ fiscalDocumentId, texto = 'Adjuntar PDF' }: { fiscalDocumentId: string; texto?: string }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const subir = useMutation({
    mutationFn: (file: File) => attachFiscalDocumentFile(supabase, { userId: user!.id, fiscalDocumentId, file }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['fiscal'] }), qc.invalidateQueries({ queryKey: ['documents'] })]),
  });
  return (
    <span className="ml-2" onClick={(e) => e.stopPropagation()}>
      <input ref={input} type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) subir.mutate(f); e.target.value = ''; }} />
      <button type="button" disabled={subir.isPending} onClick={() => input.current?.click()} className="text-[11px] text-[#A8552E] hover:underline disabled:opacity-50">
        {subir.isPending ? 'Subiendo…' : subir.isSuccess ? 'PDF adjunto ✓' : texto}</button>
      {subir.error ? <span className="ml-1 text-[11px] text-red-700">{errorMessage(subir.error)}</span> : null}
    </span>
  );
}
