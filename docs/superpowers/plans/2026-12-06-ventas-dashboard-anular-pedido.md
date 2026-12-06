# Ventas en el Dashboard + Anular / deshacer entrega — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sección "Ventas" en el Dashboard con precio de venta por presentación (IVA incluido), y en Pedidos poder anular un pedido entregado o volverlo a pendiente.

**Architecture:** Una migración 0151: `report_sales_line` gana columnas de precio final y canal; dos RPC nuevas (`void_delivered_order`, `undeliver_order`) comparten un helper interno que revierte la entrega (ledger + Factura A sin número). El frontend agrega en funciones puras (`ventas.ts`) y muestra la sección en el Dashboard. Release de base encadenado sobre `ADR025_POST_0150`.

**Tech Stack:** React + TanStack Query + Recharts + Tailwind; Supabase/Postgres (plpgsql SECURITY DEFINER); Vitest (`tests/unit`); tests de base `scripts/target-db/*.test.mjs` (Docker local, transacción con rollback).

**Spec:** `docs/superpowers/specs/2026-12-06-ventas-dashboard-design.md`

## Global Constraints

- Precios del análisis **con IVA incluido**: `precio_final = round(precio_unitario × 1.21, 2)` y `subtotal_final = round(subtotal × 1.21, 2)` si el pedido es Factura A; si no, iguales a los originales. Lo calcula la vista; el frontend no recalcula.
- Precio promedio = facturación ÷ unidades (ponderado).
- Solo pedidos entregados; fecha = `business_date` (entrega). Rangos: `rangosPeriodo` de `src/features/pedidos/periodos.ts` (sin cambios).
- Nada de costos ni márgenes.
- Textos en español; paleta existente (`#A8552E`, `#2C2419`, `#D8CDB0`, `COLORES` de `DashboardPedidos.tsx`).
- Verificación: `npx vitest run <archivo>`, `npx tsc --noEmit -p tsconfig.app.json`, `npx oxlint src`. **Nunca** `tsc -p .`.
- Anular / deshacer: solo ADMIN, motivo obligatorio, período de entrega abierto, nada se borra del `client_ledger`.
- Factura A con `external_number` → `SALE_INVOICE_ISSUED` (texto de 0136); sin número → se quitan documento + componentes, contenido guardado en `audit_events`.
- `cancel_order` y `deliver_order` NO se modifican.
- Commits solo cuando el owner lo pida; apply en producción y push a main los corre el owner.

## Review Focus

- Período (o período anterior) sin ventas: tarjetas en 0, sin `NaN` / `Infinity`, variación "Sin comparación" — test en Task 2.
- Presentación presente en un período y no en el otro: variación vacía, no 0 % — test en Task 2.
- Pedido rectificado: la reversión usa el total vigente (Task 1 B3); el análisis usa solo líneas vigentes (lo da la vista).
- Pedido con cobros previos: el cobro queda, saldo del cliente a favor — Task 1 B2.
- Doble click / doble llamada: la segunda falla con `ORDER_NOT_DELIVERED` y no hay un segundo `REVERSAL` — Task 1 D1.
- Volver a pendiente y entregar de nuevo con Factura A: se crea una factura nueva, el ledger queda con el total una sola vez — Task 1 U3.

---

### Task 1: Migración 0151 + test de base

**Files:**
- Create: `supabase/target-migrations/0151_ventas_anular_deshacer_entrega.sql`
- Create: `scripts/target-db/pedidos_0151.test.mjs` (esqueleto de `flujo_detalle_0150.test.mjs`: Docker, `assertSafeDestructiveTarget`, aplica 0151 dentro de la transacción si no está en el ledger, `ROLLBACK`)
- Modify: `src/target/db.ts` (registrar `'void_delivered_order'` y `'undeliver_order'`, comentario `// 0151`)

**Interfaces (SQL):**
- `report_sales_line`: `CREATE OR REPLACE VIEW` con las columnas actuales en el mismo orden + al final `factura_a BOOLEAN`, `canal TEXT` (`'FERIA'` si `sales_session_id IS NOT NULL OR is_aggregated_retail`, si no `'PEDIDO'`), `precio_final NUMERIC`, `subtotal_final NUMERIC`. Mismo `WITH (security_invoker = true)`, mismo filtro ADMIN, OWNER postgres, grants iguales.
- Columnas: `pedidos.voided_by UUID REFERENCES perfiles(id) ON DELETE RESTRICT ON UPDATE CASCADE`, `pedidos.void_reason TEXT`, `CHECK ((voided_by IS NULL AND void_reason IS NULL) OR (estado = 'CANCELLED' AND delivered_date IS NOT NULL AND void_reason IS NOT NULL))`.
- `_revert_order_delivery(p_order pedidos, p_reason TEXT) RETURNS JSONB` — interno (no DEFINER, `REVOKE ALL … FROM PUBLIC, anon, authenticated, service_role`), llamado por las dos RPC. Hace los pasos 3–6 de abajo y devuelve `{ total, reversed, fiscal_document, components }`.
- `void_delivered_order(p_order_id UUID, p_reason TEXT) RETURNS JSONB` → `{ id, estado: 'CANCELLED', reversed, fiscal_document_removed }`.
- `undeliver_order(p_order_id UUID, p_reason TEXT) RETURNS JSONB` → `{ id, estado: 'PENDING', reversed, fiscal_document_removed }`.
- Ambas: SECURITY DEFINER, `SET search_path = public, pg_temp`, OWNER postgres, `REVOKE ALL … FROM PUBLIC, anon, service_role; GRANT EXECUTE … TO authenticated`.
- `pedidos_numero_entrega_guard()` recreada: igual que 0100 + permitir `delivered_by` → NULL solo cuando `OLD.estado = 'DELIVERED' AND NEW.estado = 'PENDING'`.

Reglas, en orden (códigos exactos):
1. No ADMIN → `FORBIDDEN: ADMIN required`; motivo vacío → `REASON_REQUIRED`.
2. `SELECT … FOR UPDATE`; no existe → `ORDER_NOT_FOUND`; `estado <> 'DELIVERED'` → `ORDER_NOT_DELIVERED: current state is %`.
   Solo `undeliver_order`: `rectification_seq > 0` → `ORDER_RECTIFIED: anulalo y cargalo de nuevo`.
3. Pedido de Feria (`sales_session_id IS NOT NULL OR is_aggregated_retail`) o referenciado por la tabla de alimento de 0029 (`pedido_id`, venta externa) → `ORDER_LINKED: se corrige desde Feria / Alimento`.
4. `assert_period_open(delivered_date)`.
5. Factura A: documento con `pedido_id` y `external_number IS NOT NULL` → `SALE_INVOICE_ISSUED: the Factura A already has its number (issued in ARCA): correct it with a credit note in Fiscal`; sin número → guardar JSONB y borrar componentes + documento (como la rama OFF de 0136).
6. `reversed = SUM(signed_amount)` de `client_ledger` con `source_entity_type = 'pedido' AND source_entity_id = id::TEXT`; si ≠ 0, un `REVERSAL` por `-reversed`, `effective_date = delivered_date`, mismos campos que 0136.
7. `void_delivered_order`: `estado = 'CANCELLED'`, `cancelled_at = now()`, `cancelled_date` = fecha AR de now, `voided_by = auth.uid()`, `void_reason = btrim(p_reason)`; `delivered_*` y `delivered_by` sin tocar. Audit `VOID_DELIVERED_ORDER`.
   `undeliver_order`: `estado = 'PENDING'`, `delivered_at = delivered_date = delivered_by = NULL`; `factura_a` sin tocar. Audit `UNDELIVER_ORDER` (before con `delivered_at`, `delivered_by`, total, documento).
8. Gate final `DO $$` (funciones, CHECK y columnas de la vista presentes) e `INSERT INTO migration_ledger.applied` copiando el cierre de 0150.

- [ ] **Step 1: Write the failing test** — `pedidos_0151.test.mjs` (patrón `chk`, datos creados dentro de la transacción con `deliver_order`):
  - V1 `report_sales_line` de un pedido Factura A con línea 1000 × 3 → `precio_final = 1210`, `subtotal_final = 3630`, `factura_a = true`, `canal = 'PEDIDO'`; pedido normal → final = original; venta de Feria → `canal = 'FERIA'`. V2 las columnas previas de la vista no cambian (mismo nombre, orden y tipo).
  - A1 OPERATOR → `FORBIDDEN` (ambas RPC); A2 motivo `'  '` → `REASON_REQUIRED`; A3 pedido PENDING → `ORDER_NOT_DELIVERED`.
  - B1 anular sin Factura A: `CANCELLED`, `void_reason` / `voided_by` cargados, `delivered_by` igual, ledger del pedido suma 0, fuera de `report_sales_line` y `pnl_line_item`.
  - B2 con un cobro previo (`register_collection`): cobro intacto, saldo del cliente = −cobro.
  - B3 rectificado con `rectify_delivered_order`: `reversed` = total vigente.
  - C1 Factura A sin número: documento borrado, audit lo guarda. C2 con número (`set_sale_invoice_number`) → `SALE_INVOICE_ISSUED`, nada cambia.
  - D1 segunda anulación → `ORDER_NOT_DELIVERED`, un solo `REVERSAL`. D2 período cerrado → error de `assert_period_open`. D3 pedido de Feria → `ORDER_LINKED`.
  - U1 `undeliver_order`: `PENDING`, `delivered_*` y `delivered_by` NULL, ledger del pedido suma 0, audit `UNDELIVER_ORDER`. U2 rectificado → `ORDER_RECTIFIED`. U3 Factura A sin número → deshacer → `deliver_order` de nuevo: un `fiscal_document` nuevo, ledger del pedido = total con IVA (una vez). U4 tras deshacer, `update` directo de `delivered_by` a otro usuario sigue fallando con `DELIVERED_BY_IMMUTABLE`.
  - E1 `cancel_order` sobre entregado → `ONLY_PENDING_CAN_CANCEL`.
- [ ] **Step 2:** `TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/erp_t0150g" node scripts/target-db/pedidos_0151.test.mjs` → falla (no existe la migración).
- [ ] **Step 3:** Escribir la migración.
- [ ] **Step 4:** Test → todo PASS; `commercial.test.mjs` y `fiscal.test.mjs` sobre la misma base → PASS.

### Task 2: Cálculos de ventas (funciones puras) y lectura

**Files:**
- Create: `src/features/pedidos/ventas.ts`
- Modify: `src/target/commercial.ts` (`SalesLineRow` ~L82 gana `factura_a: boolean; canal: 'PEDIDO' | 'FERIA'; precio_final: number; subtotal_final: number`; `listSalesLines` ~L212 los convierte con `num`)
- Modify: `src/features/pedidos/useCommercial.ts` (sin hook nuevo: `useSalesLines` ya devuelve las columnas)
- Test: `tests/unit/ventas-dashboard.test.ts`

**Interfaces (produces):**
- `resumenVentas(ls: SalesLineRow[]): { facturacion: number; unidades: number; pedidos: number; ticket: number }` — facturación con `subtotal_final`; `ticket = 0` sin pedidos.
- `porPresentacion(actual: SalesLineRow[], anterior: SalesLineRow[] | null): FilaPresentacion[]`, `FilaPresentacion = { producto: string; unidades: number; facturacion: number; precioProm: number; precioMin: number; precioMax: number; variacionPrecio: number | null }`, orden facturación desc; min / max sobre `precio_final`.
- `porCliente(ls: SalesLineRow[]): FilaCliente[]`, `FilaCliente = { cliente: string; canal: 'PEDIDO' | 'FERIA'; pedidos: number; unidades: number; facturacion: number; precioPromPorPresentacion: Record<string, number> }`, orden facturación desc.
- `serieSemanal(ls: SalesLineRow[], desdeLunes: string, semanas: number, valor: 'precio' | 'unidades'): Array<Record<string, string | number | null>>` — `{ semana: 'dd/mm', [producto]: n }`; precio sin ventas → `null`, unidades sin ventas → `0`.
- `variacionPct(x: number, y: number): number | null` — null si `y === 0`.

- [ ] **Step 1: Write the failing tests** (helper `linea(over)` que arma un `SalesLineRow`):
  - `resumenVentas`: 2 líneas del pedido A (`subtotal_final` 3630 y 1000) + 1 del B (2000) → `facturacion 6630`, `pedidos 2`, `ticket 3315`; `[]` → todo 0.
  - `porPresentacion`: N1 `precio_final` 1000 × 10 y 1200 × 30 → `precioProm 1150`, `precioMin 1000`, `precioMax 1200`; anterior N1 1000 × 10 → `variacionPrecio 15`; presentación nueva → `null`; `anterior === null` → todas `null`.
  - `serieSemanal`: semana sin N2 → precio `null`, unidades `0`.
  - `variacionPct(5, 0) === null`; `variacionPct(8, 2) === 300`.
- [ ] **Step 2:** `npx vitest run tests/unit/ventas-dashboard.test.ts` → FAIL.
- [ ] **Step 3:** Implementar `ventas.ts` y los cambios de `commercial.ts`.
- [ ] **Step 4:** Test → PASS; `npx tsc --noEmit -p tsconfig.app.json` → 0 errores.

### Task 3: Sección Ventas en el Dashboard; Pedidos queda operativo

**Files:**
- Create: `src/features/pedidos/DashboardVentas.tsx`
- Modify: `src/App.tsx:190` (debajo de `<ProductionDashboard />`, título de sección "Ventas" + `<DashboardVentas />`)
- Modify: `src/features/pedidos/PedidosApp.tsx:249` (quitar `<DashboardPedidos />` e import)
- Delete: `src/features/pedidos/DashboardPedidos.tsx`

**Interfaces:**
- Consumes: `useSalesLines` (existente), funciones de Task 2, `rangosPeriodo` / `inicioSemana`.
- Produces: `export function DashboardVentas(): JSX.Element`.

Contenido: selector Semana / Mes / Período personalizado (igual al actual); 4 tarjetas (Facturación, Unidades, Pedidos entregados, Ticket promedio) con variación; tabla "Por presentación" (Unidades, Facturación, Precio prom., Mín., Máx., Var. precio); líneas "Precio promedio por semana" (12 semanas, `connectNulls={false}`); barras apiladas "Unidades por semana" (6 semanas, el gráfico actual); tabla "Por cliente" con chip "Feria". Montos con `formatoPesos`. Nota: "Precios con IVA incluido. Solo pedidos entregados, por fecha de entrega." Tablas con scroll horizontal en mobile.

- [ ] **Step 1:** Implementar; borrar `DashboardPedidos.tsx`.
- [ ] **Step 2:** `tsc -p tsconfig.app.json`, `oxlint src`, `npm test` → PASS; `grep -rn "DashboardPedidos" src` → vacío.
- [ ] **Step 3:** Playwright de lectura, ERP local contra base local con 0151 (`erp_t0150g` + apply local): semana 30/11–06/12 → 8 pedidos / 183 unidades (captura del owner); suma de la tabla por presentación = tarjeta Facturación. Pedidos sin tarjetas ni gráfico. Capturas escritorio y mobile.

### Task 4: Botones "Anular pedido" y "Volver a pendiente" + lista de anulados

**Files:**
- Modify: `src/target/commercial.ts` (`voidDeliveredOrder`, `undeliverOrder`; `OrderRow` gana `voided_by`, `void_reason`, `anulado_por_nombre`; `listOrders` trae `anulo:perfiles!pedidos_voided_by_fkey(nombre, apellido)`)
- Modify: `src/target/messages.ts` (textos para `ORDER_LINKED`, `ORDER_RECTIFIED`, `ORDER_NOT_DELIVERED`, `SALE_INVOICE_ISSUED` si falta)
- Modify: `src/features/pedidos/useCommercial.ts` (`m.void`, `m.undeliver` en `useOrderMutations`; invalidan ORDERS, BALANCES, SALES, CUSTOMER_COLLECTIONS)
- Modify: `src/features/pedidos/PedidosApp.tsx`
- Test: `tests/unit/f27c-commercial.test.ts`

**Interfaces:**
- Consumes: RPC de Task 1.
- Produces: `voidDeliveredOrder(client, orderId: string, reason: string)` y `undeliverOrder(client, orderId: string, reason: string)`, ambas `Promise<{ id: string; estado: 'CANCELLED' | 'PENDING'; reversed: number; fiscal_document_removed: boolean }>`.

UI: en la fila / detalle mobile de cada entregado, "Volver a pendiente" y "Anular pedido"; un modal con motivo obligatorio (botón deshabilitado si vacío) y texto: anular → "El pedido #0123 de <cliente> por $ X deja de contar como venta y se descuenta de su cuenta corriente."; volver a pendiente → "El pedido #0123 vuelve a Pendientes; su importe se descuenta de la cuenta corriente hasta que lo entregues de nuevo." Sección plegable "Anulados" = `useOrders(['CANCELLED'])` con `delivered_date !== null`: número, cliente, total, "anuló <nombre> · <fecha> · <motivo>".

- [ ] **Step 1:** Tests de los wrappers (cliente mock: llaman `void_delivered_order` / `undeliver_order` con `{ p_order_id, p_reason }`) → FAIL; implementar → PASS.
- [ ] **Step 2:** UI; `tsc -p tsconfig.app.json`, `oxlint src`, `npm test` → PASS.
- [ ] **Step 3:** Playwright sobre la base local con 0151 (nunca producción): anular un pedido de prueba → en "Anulados", fuera de Entregados y del Dashboard; volver otro a pendiente → aparece en Pendientes y se puede entregar de nuevo.

### Task 5: Perfil POST_0151 y paquete de release

**Files:**
- Create: `scripts/target-db/verify-profiles/adr025-post-0151.mjs` (encadena `adr025-post-0150.mjs` como 0150 encadena 0149)
- Modify: `scripts/target-db/apply-incremental.mjs` (registrar `ADR025_POST_0151`)
- Untracked, como releases previas: árbol `granja-deploy-0151`, `~/granja-private/run-0151-*.sh`, `release-0151.md`, `preflight-0151.sql`, backup `--at 0150`, caso de restore-rehearsal 150.

POST_0151 traduce antes de evaluar POST_0150: DEFINER 187 → 189 (`void_delivered_order(uuid,text)`, `undeliver_order(uuid,text)`); definición de `report_sales_line` (md5 / columnas); cuerpo de `pedidos_numero_entrega_guard`; columnas, CHECK y FK nuevos de `pedidos`; el check `by_on_not_delivered` de `adr018-post-0100.mjs` pasa a contar `delivered_by` en no entregados solo con `voided_by IS NULL` (si no, falla al primer pedido anulado). Verifica exacto lo nuevo, incluido que `_revert_order_delivery` no tenga EXECUTE para `authenticated`.

- [ ] **Step 1:** Escribir el perfil y registrarlo.
- [ ] **Step 2:** Ensayo local completo (backup `--at 0150` → restore → apply 0151 → post-0151) → PASS; anular y deshacer un pedido en la copia, volver a correr post-0151 → PASS.
- [ ] **Step 3:** Commits (código + `chore(release): perfil de verificación ADR025_POST_0151`) cuando el owner apruebe; el owner corre backup-preflight → apply → post y push a main. Actualizar memoria del release y borrar del backlog lo hecho.
