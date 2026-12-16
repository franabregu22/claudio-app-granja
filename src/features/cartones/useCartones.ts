import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import {
  allocateCartonFreight, listCartonFreightAllocations, listCartonFreights, listCartonLineCosts, listCartonMonths, listCartonPurchases,
  setCartonPurchaseLines, unallocateCartonFreight,
} from '../../target/cartones';
import type { ExpenseCategoryRow } from '../../target/masters';
import { useMasterList } from '../admin/useMasters';

/** 0164 Cartones: every query under ['cartones']; a write also refreshes the income statement (['pnl']). */
const CARTONES = ['cartones'];

function useWrite<P>(fn: (c: typeof supabase, p: P) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: P) => fn(supabase, p),
    onSuccess: () => Promise.all([CARTONES, ['pnl']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

export const useCartonMonths = (desde: string, hasta: string) =>
  useQuery({ queryKey: [...CARTONES, 'month', desde, hasta], queryFn: () => listCartonMonths(supabase, desde, hasta) });
export const useCartonPurchases = () => useQuery({ queryKey: [...CARTONES, 'purchase'], queryFn: () => listCartonPurchases(supabase) });
export const useCartonLineCosts = () => useQuery({ queryKey: [...CARTONES, 'line-cost'], queryFn: () => listCartonLineCosts(supabase) });
export const useCartonFreights = () => useQuery({ queryKey: [...CARTONES, 'freight'], queryFn: () => listCartonFreights(supabase) });
export const useCartonFreightAllocations = () =>
  useQuery({ queryKey: [...CARTONES, 'freight-allocation'], queryFn: () => listCartonFreightAllocations(supabase) });
/** The carton types: the expense subcategories marked as carton (Admin → Categorías). */
export function useTiposCarton() {
  const q = useMasterList<ExpenseCategoryRow>('expense_category');
  return { ...q, data: (q.data ?? []).filter((c) => c.is_carton) };
}

export function useCartonMutations() {
  return {
    lines: useWrite(setCartonPurchaseLines),
    freight: useWrite(allocateCartonFreight),
    unfreight: useWrite(unallocateCartonFreight),
  };
}
