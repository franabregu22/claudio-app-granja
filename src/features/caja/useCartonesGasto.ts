import { useAuth } from '../../auth/useAuth';
import { estadoPartes, partesInput } from '../../target/alimento';
import type { ExpenseCategoryRow } from '../../target/masters';
import { useMasterList } from '../admin/useMasters';
import { useCartonMutations } from '../cartones/useCartones';
import type { InsumosGastoForm } from '../production/alimento/Insumos';

/** 0164 (owner 2026-12-16): the carton invoice in Caja → Nuevo gasto — validity and saving of its quantities (BloqueCartonesGasto). */
export const entero = (v: string) => Number.isInteger(Number(v)) && Number(v) > 0;

/** Whether the carton block lets the expense be saved: the split complete with whole quantities, or one quantity empty or whole. */
export function cartonesGastoValido(f: InsumosGastoForm, base: number | null): boolean {
  if (f.varios) return base !== null && estadoPartes(f.partes, base).ok && f.partes.every((p) => entero(p.kg));
  return f.kg === '' || entero(f.kg);
}

/** ADMIN and a carton subcategory chosen — or, before the subcategory, a category that has carton types. */
export function useCartonesDelGasto(categoriaId: string, grupoId: string) {
  const { rol } = useAuth();
  const categorias = useMasterList<ExpenseCategoryRow>('expense_category');
  const m = useCartonMutations();
  const lista = categorias.data ?? [];
  const activo = rol === 'ADMIN' && (categoriaId !== ''
    ? lista.some((c) => c.id === categoriaId && !!c.is_carton)
    : grupoId !== '' && lista.some((c) => c.group_id === grupoId && !!c.is_carton && c.activo));
  const tipos = lista.filter((c) => c.is_carton && c.activo);
  /** After the expense is registered: its lines (nothing typed → as before, the quantities later in Cartones → Compras). */
  const guardar = async (purchaseId: string, f: InsumosGastoForm, base: number | null, categoriaId: string) => {
    if (!activo || base === null || base <= 0) return;
    if (f.varios) {
      await m.lines.mutateAsync({ purchaseId, lines: partesInput(f.partes, base).map((p) => ({ expense_category_id: p.categoryId, cantidad: p.kg, importe: p.amount })) });
    } else if (entero(f.kg)) {
      await m.lines.mutateAsync({ purchaseId, lines: [{ expense_category_id: categoriaId, cantidad: Number(f.kg), importe: base }] });
    }
  };
  return { activo, tipos, guardar, guardando: m.lines.isPending, error: m.lines.error ?? null };
}
