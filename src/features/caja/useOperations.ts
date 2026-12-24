import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import { listOperations, operationTimeline, payPurchaseInvoice, setOperationNote, setWithdrawalSocio, type OperationFilter } from '../../target/operations';
import { readTable } from '../../target/db';
import { rectifyCollection } from '../../target/commercial';
import { clientCollectionById } from '../../target/customerCollections';
import { listUltimasModificaciones } from '../../target/modificaciones';
import { payPendingExpense } from '../../target/payables';
import { payPlanItem } from '../../target/paymentPlan';
import { setContributionSocio } from '../../target/socios';

/** 0119: one page of Caja → Todas las operaciones (or exactly the row of `focus`). */
export function useOperationList(filter: OperationFilter, page: number, focus: string | null) {
  return useQuery({
    queryKey: ['treasury', 'operation-list', filter, page, focus],
    queryFn: () => listOperations(supabase, filter, page, focus),
    placeholderData: keepPreviousData,
  });
}
/** 0119: the audited chronology of one row. */
export function useOperationTimeline(rowKey: string | null) {
  return useQuery({ queryKey: ['treasury', 'operation-timeline', rowKey], queryFn: () => operationTimeline(supabase, rowKey!), enabled: !!rowKey });
}

/** Paying from the row moves an account, the supplier debt or a payable: every treasury view, P&L and balances refresh. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([['treasury'], ['commercial', 'balances'], ['pnl'], ['expense-audit']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}
/** 0133: the socio of a partner withdrawal, from its row (Todas las operaciones, P&L by socio and the timeline refresh). */
export function useSetWithdrawalSocio() {
  const onSuccess = useRefresh();
  return useMutation({ mutationFn: (p: Parameters<typeof setWithdrawalSocio>[1]) => setWithdrawalSocio(supabase, p), onSuccess });
}
/** 0152: the socio of an aporte de socio, from its row (Socios refreshes too). */
export function useSetContributionSocio() {
  const qc = useQueryClient();
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (p: { operationId: number; socioId: string | null; reason?: string | null }) => setContributionSocio(supabase, p.operationId, p.socioId, p.reason),
    onSuccess: () => Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['socios'] })]),
  });
}
export function usePayFromRow() {
  const onSuccess = useRefresh();
  return {
    pendingExpense: useMutation({ mutationFn: (p: Parameters<typeof payPendingExpense>[1]) => payPendingExpense(supabase, p), onSuccess }),
    invoice: useMutation({ mutationFn: (p: Parameters<typeof payPurchaseInvoice>[1]) => payPurchaseInvoice(supabase, p), onSuccess }),
    // 0166: a cuota row pays THAT cuota (pay_plan_item: never above its open amount)
    planItem: useMutation({ mutationFn: (p: Parameters<typeof payPlanItem>[1]) => payPlanItem(supabase, p), onSuccess }),
  };
}

/** 0175: the comment of a row (audited); the list and «Últimas modificaciones» follow. */
export function useSetOperationNote() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (p: Parameters<typeof setOperationNote>[1]) => setOperationNote(supabase, p),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['treasury'] }) });
}

/** 0175: «Últimas modificaciones» under Todas las operaciones (audit_events, ADMIN). */
export function useUltimasModificaciones() {
  return useQuery({ queryKey: ['treasury', 'ultimas-modificaciones'], queryFn: () => listUltimasModificaciones(supabase) });
}

/** 0175: one manual collection's row, for its cells (fecha / importe / cuenta). */
export function useCobroDeFila(collectionId: string | null) {
  return useQuery({ queryKey: ['commercial', 'customer-collections', 'one', collectionId], queryFn: () => clientCollectionById(supabase, collectionId!), enabled: !!collectionId });
}

/**
 * 0175 (owner 2026-12-24): a cash / bank collection corrected in its row — rectify_collection (0108): the original and its reversal leave the
 * list (0175), the correct one takes its place; the row's comment moves to the new collection's operation.
 */
export function useRectificarCobroEnFila() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: Parameters<typeof rectifyCollection>[1] & { comentario?: string | null }) => {
      const r = await rectifyCollection(supabase, p);
      if (p.comentario && !r.replayed) {
        const ops = await readTable<{ id: number }>(supabase, 'financial_operation', (q) => q.eq('operation_type', 'COLLECTION').eq('source_entity_type', 'collections')
          .eq('source_entity_id', r.replacement_collection_id).limit(1), 'id');
        if (ops[0]) await setOperationNote(supabase, { purchaseRootId: null, operationId: Number(ops[0].id), nota: p.comentario });
      }
      return r;
    },
    onSuccess: () => Promise.all([['treasury'], ['commercial'], ['customer-collections'], ['pnl']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}
