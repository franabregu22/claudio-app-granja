import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { annulCashPaymentReal, listCashPaymentReal, setCashPaymentReal } from '../../target/cashPaymentReal';
import { readjustCashOpening } from '../../target/cashOpening';

/** 0168: what left the cash for each expense paid in cash (in force and annulled). */
export const useSalioDeCaja = () => useQuery({ queryKey: ['treasury', 'cash-payment-real'], queryFn: () => listCashPaymentReal(supabase) });

/** 0168: set / annul what left the cash, and readjust a cash opening; each refreshes balances, operations and the P&L. */
export function useSalioDeCajaMutations() {
  const qc = useQueryClient();
  const onSettled = () => Promise.all([['treasury'], ['pnl'], ['expense-audit']].map((queryKey) => qc.invalidateQueries({ queryKey })));
  return {
    cargar: useMutation({ mutationFn: (p: Parameters<typeof setCashPaymentReal>[1]) => setCashPaymentReal(supabase, p), onSettled }),
    anular: useMutation({ mutationFn: (p: Parameters<typeof annulCashPaymentReal>[1]) => annulCashPaymentReal(supabase, p), onSettled }),
    reajustar: useMutation({ mutationFn: (p: Parameters<typeof readjustCashOpening>[1]) => readjustCashOpening(supabase, p), onSettled }),
  };
}
