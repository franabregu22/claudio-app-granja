import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import {
  cancelOrder, createPendingOrder, deliverOrder, undeliverOrder, voidDeliveredOrder, listClientBalances, listClientRoundings, listOrders, registerClientRounding, reverseClientRounding, listSalesLines,
  rectifyCollection, rectifyDeclaredCollection, rectifyDeliveredOrder, registerCollection, registerDeclaredCollection, reverseCollection, reverseDeclaredCollection, updatePendingOrder, setOrderInvoiceA, setSaleInvoiceNumber, type LineInput, type OrderEstado,
} from '../../target/commercial';
import { listClientCollections } from '../../target/customerCollections';
import { feriaDetalle } from '../../target/feriaV2';
import { listCurrentPrices, listMaster, listProfileDisplayNames, type ClientRow, type FinancialAccountRow, type ProductRow } from '../../target/masters';

const ORDERS = ['commercial', 'orders'];
const BALANCES = ['commercial', 'balances'];
const ROUNDINGS = ['commercial', 'roundings'];   // 0162
const SALES = ['commercial', 'sales'];
const CUSTOMER_COLLECTIONS = ['customer-collections'];   // also invalidated by the Mercado Pago allocation (MovimientoMp)

export function useOrders(estados: OrderEstado[]) {
  return useQuery({ queryKey: [...ORDERS, ...estados], queryFn: () => listOrders(supabase, estados) });
}

/** Active clients and sellable products from the target masters (F27-B), current prices from price_history. */
export function useOrderCatalog() {
  const clients = useQuery({ queryKey: ['master', 'clients'], queryFn: () => listMaster<ClientRow>(supabase, 'clients') });
  const products = useQuery({ queryKey: ['master', 'products'], queryFn: () => listMaster<ProductRow>(supabase, 'products') });
  const prices = useQuery({ queryKey: ['master', 'price_history'], queryFn: () => listCurrentPrices(supabase) });
  return {
    clients: (clients.data ?? []).filter((c) => c.activo),
    products: (products.data ?? []).filter((p) => p.activo && p.product_type !== 'INPUT'),
    prices: prices.data ?? [],
    isLoading: clients.isLoading || products.isLoading || prices.isLoading,
    error: clients.error ?? products.error ?? prices.error,
  };
}

export function useOrderMutations() {
  const qc = useQueryClient();
  // 0135: a delivered / rectified Factura A writes its fiscal document too
  const refresh = () => Promise.all([ORDERS, BALANCES, SALES, ['fiscal']].map((queryKey) => qc.invalidateQueries({ queryKey })));
  return {
    create: useMutation({
      mutationFn: (p: { clienteId: string; lines: LineInput[]; userId: string | null; facturaA?: boolean }) => createPendingOrder(supabase, p), onSuccess: refresh,
    }),
    updatePending: useMutation({
      mutationFn: (p: { orderId: string; clienteId: string; lines: LineInput[]; previousLineIds: string[]; userId: string | null; facturaA?: boolean }) =>
        updatePendingOrder(supabase, p),
      onSuccess: refresh,
    }),
    deliver: useMutation({ mutationFn: (v: { orderId: string; deliveredAt: string }) => deliverOrder(supabase, v.orderId, v.deliveredAt), onSuccess: refresh }),
    cancel: useMutation({ mutationFn: (p: { orderId: string; reason: string | null }) => cancelOrder(supabase, p.orderId, p.reason), onSuccess: refresh }),
    rectify: useMutation({
      // 0136: the lines first (when they changed), then the Factura A box (when it changed) — the IVA is computed on the corrected net
      mutationFn: async (p: { orderId: string; lines: LineInput[]; reason: string; linesChanged?: boolean; facturaA?: boolean }) => {
        if (p.linesChanged !== false) await rectifyDeliveredOrder(supabase, p.orderId, p.lines, p.reason);
        if (p.facturaA !== undefined) await setOrderInvoiceA(supabase, p.orderId, p.facturaA, p.reason);
      },
      onSettled: refresh,
    }),
    // 0151: annul a delivered order / back to pending — the client balance, sales and fiscal views change too
    void: useMutation({ mutationFn: (p: { orderId: string; reason: string }) => voidDeliveredOrder(supabase, p.orderId, p.reason), onSuccess: refresh }),
    undeliver: useMutation({ mutationFn: (p: { orderId: string; reason: string }) => undeliverOrder(supabase, p.orderId, p.reason), onSuccess: refresh }),
    // 0135: the number of the order's Factura A (Fiscal reads the same document)
    invoiceNumber: useMutation({
      mutationFn: (p: { orderId: string; number: string | null }) => setSaleInvoiceNumber(supabase, p.orderId, p.number),
      onSuccess: refresh,
    }),
  };
}

/** 0162: roundings of client balances (ADMIN). */
export function useClientRoundings() {
  return useQuery({ queryKey: ROUNDINGS, queryFn: () => listClientRoundings(supabase) });
}

/** 0162: a rounding / its annulment touches only the client: balances and roundings are refreshed. */
export function useClientRoundingMutations() {
  const qc = useQueryClient();
  const refresh = () => Promise.all([BALANCES, ROUNDINGS].map((queryKey) => qc.invalidateQueries({ queryKey })));
  return {
    registrar: useMutation({ mutationFn: (p: Parameters<typeof registerClientRounding>[1]) => registerClientRounding(supabase, p), onSuccess: refresh }),
    anular: useMutation({ mutationFn: (p: Parameters<typeof reverseClientRounding>[1]) => reverseClientRounding(supabase, p), onSuccess: refresh }),
  };
}

export function useClientBalances() {
  return useQuery({ queryKey: BALANCES, queryFn: () => listClientBalances(supabase) });
}

/** Collections that count for each client's balance (fin_customer_collections); refreshed with every customer-collection change. */
export function useClientCollections() {
  return useQuery({ queryKey: [...CUSTOMER_COLLECTIONS, 'balance-detail'], queryFn: () => listClientCollections(supabase) });
}

/** id → "Nombre Apellido" of the profiles with a name (0109): who registered / annulled a collection. Never e-mails. */
export function useProfileDisplayNames() {
  return useQuery({ queryKey: ['master', 'perfiles', 'nombres'], queryFn: () => listProfileDisplayNames(supabase) });
}

/** Active clients (master), for the rectification form; same cache as useOrderCatalog. */
export function useActiveClients() {
  return useQuery({ queryKey: ['master', 'clients'], queryFn: () => listMaster<ClientRow>(supabase, 'clients'), select: (rows) => rows.filter((c) => c.activo) });
}

export function useFinancialAccounts() {
  return useQuery({
    queryKey: ['master', 'financial_account'],
    queryFn: () => listMaster<FinancialAccountRow>(supabase, 'financial_account'),
    select: (rows) => rows.filter((a) => a.activo),
  });
}

export function useRegisterCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Parameters<typeof registerCollection>[1]) => registerCollection(supabase, p),
    onSuccess: () => Promise.all([BALANCES, CUSTOMER_COLLECTIONS].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

/** ADR-027 (0112): a declared Mercado Pago collection touches only the client: balances and collections are refreshed. */
export function useRegisterDeclaredCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Parameters<typeof registerDeclaredCollection>[1]) => registerDeclaredCollection(supabase, p),
    onSuccess: () => Promise.all([BALANCES, CUSTOMER_COLLECTIONS].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

/** ADR-027 (0112): annul / rectify a declared collection. */
export function useDeclaredCollectionReversal() {
  const qc = useQueryClient();
  const refresh = () => Promise.all([BALANCES, CUSTOMER_COLLECTIONS].map((queryKey) => qc.invalidateQueries({ queryKey })));
  return {
    annul: useMutation({ mutationFn: (p: Parameters<typeof reverseDeclaredCollection>[1]) => reverseDeclaredCollection(supabase, p), onSuccess: refresh }),
    rectify: useMutation({ mutationFn: (p: Parameters<typeof rectifyDeclaredCollection>[1]) => rectifyDeclaredCollection(supabase, p), onSuccess: refresh }),
  };
}

export function useSalesLines(from: string, to: string, enabled = true) {
  return useQuery({ queryKey: [...SALES, from, to], queryFn: () => listSalesLines(supabase, from, to), enabled });
}

/** Owner 2026-12-21 (ADMIN): the public sale of each closed feria by presentación — the vigente closing's lines (feria_detalle). */
export function useFeriaPublico(sessionIds: string[]) {
  const ids = [...new Set(sessionIds)].sort();
  return useQuery({
    queryKey: [...SALES, 'feria-publico', ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      // a feria without detail (an old one) keeps its single line: its error does not break the dashboard
      const det = await Promise.all(ids.map((id) => feriaDetalle(supabase, id).catch(() => null)));
      return new Map(det.flatMap((d) => {
        const c = (d?.cierres ?? []).find((x) => x.estado === 'VIGENTE');
        if (!d || !c) return [];
        return [[d.id, (c.resumen?.lineas ?? []).map((l) => ({ producto_id: l.producto_id, nombre: l.nombre, cantidad: Number(l.cantidad), subtotal: Number(l.subtotal) }))] as const];
      }));
    },
  });
}

/** Lote 1E: annul / rectify a cash or bank collection (0108); refreshes balances, collections and treasury. */
export function useCollectionReversal() {
  const qc = useQueryClient();
  const refresh = () => Promise.all([BALANCES, CUSTOMER_COLLECTIONS, ['treasury']].map((queryKey) => qc.invalidateQueries({ queryKey })));
  return {
    annul: useMutation({ mutationFn: (p: Parameters<typeof reverseCollection>[1]) => reverseCollection(supabase, p), onSuccess: refresh }),
    rectify: useMutation({ mutationFn: (p: Parameters<typeof rectifyCollection>[1]) => rectifyCollection(supabase, p), onSuccess: refresh }),
  };
}
