import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import {
  abrirFeria, altaEncargada, anularCarga, bajaEncargada, cambiarCategoriaGasto, cargarCobro, cargarGasto, cargarMerma, cargarNovedad, cargarPromo, cargarVenta,
  cerrarFeria, feriaDetalle, feriaReporte, guardarBorradorCierre, guardarCarga, guardarDescuentoEfectivo, guardarDescuentoFeria, leerBorradorCierre, listDescuentosEfectivo, listEncargadas,
  listFerias, preciosCliente, reabrirFeria, saldoCliente, type BorradorCierre,
} from '../../target/feriaV2';

/** 0153 Feria V2. Every write can move pedidos, client balances, caja and the P&L: refresh them all together. */
const FERIA = ['feria'];
type Args<F> = F extends (client: never, p: infer A) => unknown ? A : never;

function useWrite<F extends (client: never, p: never) => Promise<unknown>>(fn: F) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Args<F>) => (fn as unknown as (c: typeof supabase, p: Args<F>) => Promise<unknown>)(supabase, p),
    onSettled: () => Promise.all([FERIA, ['treasury'], ['commercial'], ['customer-collections'], ['dashboard']].map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}

export const useFerias = (desde: string | null) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'sesiones', desde], queryFn: () => listFerias(supabase, desde) });
export const useFeriaDetalle = (sessionId: string | null) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'detalle', sessionId], queryFn: () => feriaDetalle(supabase, sessionId!), enabled: Boolean(sessionId) });
export const usePreciosCliente = (sessionId: string, clienteId: string) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'precios', sessionId, clienteId], queryFn: () => preciosCliente(supabase, sessionId, clienteId), enabled: clienteId !== '' });
export const useSaldoCliente = (sessionId: string, clienteId: string) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'saldo', sessionId, clienteId], queryFn: () => saldoCliente(supabase, sessionId, clienteId), enabled: clienteId !== '' });
export const useFeriaReporte = (desde: string, hasta: string) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'reporte', desde, hasta], queryFn: () => feriaReporte(supabase, desde, hasta) });
export const useDescuentosEfectivo = () => useQuery({ queryKey: [...FERIA, 'v2', 'descuentos-efectivo'], queryFn: () => listDescuentosEfectivo(supabase) });
/** 0170 (ADMIN): the closing draft of an open feria, and saving it (refreshes only the draft) */
export const useBorradorCierre = (sessionId: string) =>
  useQuery({ queryKey: [...FERIA, 'v2', 'borrador', sessionId], queryFn: () => leerBorradorCierre(supabase, sessionId) });
export function useGuardarBorrador(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: BorradorCierre) => guardarBorradorCierre(supabase, { ...b, sessionId }),
    onSuccess: (_r, b) => qc.setQueryData([...FERIA, 'v2', 'borrador', sessionId], b),
  });
}
export const useEncargadas = () => useQuery({ queryKey: [...FERIA, 'v2', 'encargadas'], queryFn: () => listEncargadas(supabase) });

export function useFeriaV2Mutations() {
  return {
    abrir: useWrite(abrirFeria),
    guardarCarga: useWrite(guardarCarga),
    merma: useWrite(cargarMerma),
    promo: useWrite(cargarPromo),
    gasto: useWrite(cargarGasto),
    venta: useWrite(cargarVenta),
    cobro: useWrite(cargarCobro),
    novedad: useWrite(cargarNovedad),
    anular: useWrite(anularCarga),
    categoria: useWrite(cambiarCategoriaGasto),
    cerrar: useWrite(cerrarFeria),
    reabrir: useWrite(reabrirFeria),
    alta: useWrite(altaEncargada),
    baja: useWrite(bajaEncargada),
    descuento: useWrite(guardarDescuentoEfectivo),
    descuentoFeria: useWrite(guardarDescuentoFeria),
  };
}
