import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import {
  annulDebt, annulPayroll, listDebts, listEmployees, listPayrolls, listSalaries, payPayroll, registerAdvance, registerEggs, saveEmployee,
} from '../../target/sueldos';

/** 0176: Sueldos — the employees, their salaries, debts and payments; every write refreshes Sueldos, Caja and the P&L. */
export const useEmployees = () => useQuery({ queryKey: ['sueldos', 'employees'], queryFn: () => listEmployees(supabase) });
export const useSalaries = () => useQuery({ queryKey: ['sueldos', 'salaries'], queryFn: () => listSalaries(supabase) });
export const useDebts = (employeeId: string | null) =>
  useQuery({ queryKey: ['sueldos', 'debts', employeeId], queryFn: () => listDebts(supabase, employeeId!), enabled: !!employeeId });
export const usePayrolls = (employeeId: string | null) =>
  useQuery({ queryKey: ['sueldos', 'payrolls', employeeId], queryFn: () => listPayrolls(supabase, employeeId!), enabled: !!employeeId });

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([['sueldos'], ['operations'], ['treasury'], ['pnl'], ['commercial', 'balances']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}
type Args<F> = F extends (client: never, p: infer P) => unknown ? P : never;
function useWrite<F extends (client: typeof supabase, p: never) => Promise<unknown>>(fn: F) {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (p: Args<F>) => fn(supabase, p as never), onSuccess: () => refresh() });
}
export const useSaveEmployee = () => useWrite(saveEmployee);
export const useRegisterAdvance = () => useWrite(registerAdvance);
export const useRegisterEggs = () => useWrite(registerEggs);
export const useAnnulDebt = () => useWrite(annulDebt);
export const usePayPayroll = () => useWrite(payPayroll);
export const useAnnulPayroll = () => useWrite(annulPayroll);
