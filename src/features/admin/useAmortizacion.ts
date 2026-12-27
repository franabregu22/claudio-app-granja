import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { listCostoLotes, listLotesAmortizados, listLotesDeGastos, setAmortizacionLote, setLoteGasto } from '../../target/lotes';

/** 0178: amortized flocks, their cost, the flock of each expense; a write refreshes them and the P&L. */
const KEY = ['flock-lote-cost'];
export const useLotesAmortizados = () => useQuery({ queryKey: [...KEY, 'amortizados'], queryFn: () => listLotesAmortizados(supabase) });
export const useCostoLotes = () => useQuery({ queryKey: [...KEY, 'costo'], queryFn: () => listCostoLotes(supabase) });
export const useLotesDeGastos = () => useQuery({ queryKey: [...KEY, 'gastos'], queryFn: () => listLotesDeGastos(supabase) });
export function useAmortizacionMutations() {
  const qc = useQueryClient();
  const refrescar = () => Promise.all([qc.invalidateQueries({ queryKey: KEY }), qc.invalidateQueries({ queryKey: ['pnl'] })]);
  return {
    configurar: useMutation({ mutationFn: (p: { flockId: string; layingStart: string | null; months: number | null }) => setAmortizacionLote(supabase, p), onSuccess: refrescar }),
    asignar: useMutation({ mutationFn: (p: { purchaseId: string; flockId: string | null }) => setLoteGasto(supabase, p), onSuccess: refrescar }),
  };
}
