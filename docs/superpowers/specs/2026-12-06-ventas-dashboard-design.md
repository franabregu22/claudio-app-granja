# Ventas en el Dashboard — diseño corto (2026-12-06)

## Intención
El owner quiere tener a mano los números de despachos y de venta: cuánto se vende, de qué presentación y a qué
precio. Es la base para un estudio de costos futuro. **Costos quedan fuera** (owner 2026-12-06: "costos vamos a armar más adelante").

## Decisiones del owner
- Solo lado ventas / precio de venta. Nada de costo ni margen.
- Todos los precios **con impuestos incluidos** (precio al que se vende): los pedidos con Factura A guardan el
  precio de la línea sin IVA (0135), así que en el análisis se muestran × 1,21. El resto se muestra tal cual.
- Va en la solapa **Dashboard**, sección propia de ventas.

## Enfoque elegido: A — sección "Ventas" en el Dashboard, solo frontend (la anulación, abajo, sí lleva migración)
- Lee `report_sales_line` (pedidos entregados, fecha de negocio = fecha de entrega; ADMIN-only por RLS), que con la 0151
  ya trae el precio final (ver "Sumado a la 0151").
- Descartados: B (ampliar el resumen dentro de Pedidos — mezcla operación y análisis, y el owner lo quiere en
  Dashboard); C (vistas SQL nuevas — innecesario con el volumen actual; queda para cuando lleguen los costos).

## Qué se ve (Dashboard → sección Ventas)
- Selector de período: Semana / Mes / Personalizado (mismo criterio de rangos que hoy, `pedidos/periodos.ts`),
  comparando contra el período anterior.
- Tarjetas: Facturación (con IVA), Unidades, Pedidos entregados, Ticket promedio — con variación %.
- Tabla por presentación: unidades, facturación, precio promedio ponderado (facturación ÷ unidades), precio
  mínimo y máximo del período, variación del precio promedio vs período anterior.
- Gráfico: evolución semanal del precio promedio por presentación (últimas ~12 semanas).
- Gráfico de unidades por semana por presentación (el que hoy está en Pedidos, movido acá).
- Tabla por cliente: pedidos, unidades, facturación, precio promedio por presentación.
- Canal: Feria (`sales_session_id` / `is_aggregated_retail`) se distingue de los pedidos comunes en las tablas
  (filtro o columna) — decisión del builder la forma, sin cambiar números.

## Pantalla Pedidos
- El resumen de arriba (tarjetas + gráfico) sale de Pedidos; queda la parte operativa (cargar, entregar, listado).

## Anular un pedido entregado (owner 2026-12-06) — migración 0151
Hoy `cancel_order` solo acepta PENDING (`ONLY_PENDING_CAN_CANCEL`); un duplicado entregado no se puede sacar.
- RPC nueva (ADMIN, motivo obligatorio): pedido DELIVERED → CANCELLED (anulado), auditado.
- Cuenta corriente: se agrega un movimiento que revierte la deuda vigente del pedido (no se borra nada); si ya
  había cobros, quedan como saldo a favor.
- Factura A **con número** cargado → se rechaza: "primero emití la nota de crédito en ARCA" (owner: opción 1).
  Factura A **sin número** → el comprobante se quita, como hace hoy `set_order_invoice_a` al destildar.
- Período cerrado → se rechaza (`assert_period_open`, misma regla que rectificar).
- Pantalla: botón "Anular pedido" en entregados; el pedido queda visible como "Anulado" con quién y motivo;
  sale de `report_sales_line` (filtra DELIVERED) y por lo tanto del Dashboard.
- Release de base encadenado POST_0150 con su perfil de verificación.

## Sumado a la 0151 (owner 2026-12-06)
### Ventas con IVA en la base
- `report_sales_line` agrega al final: `factura_a`, `canal` ('PEDIDO' | 'FERIA'), `precio_final`, `subtotal_final`
  (× 1,21 si Factura A, redondeo a 2 decimales por línea). El Dashboard lee esas columnas en vez de calcularlas.
- La suma por líneas puede diferir en centavos del IVA del pedido (que se redondea sobre el neto total): aceptado.

### Deshacer una entrega
- RPC (ADMIN, motivo obligatorio): un pedido DELIVERED vuelve a PENDING (se marcó entregado por error y sigue vivo).
- Mismas reglas que anular: período abierto, Feria / alimento rechazado, Factura A con número rechazada, sin número se quita
  (se vuelve a crear al entregar de nuevo, `factura_a` queda tildado), cuenta corriente revertida con un movimiento.
- `delivered_at`, `delivered_date`, `delivered_by` vuelven a NULL (el trigger de 0100 se ajusta para permitir solo esta
  transición). Un pedido rectificado no se puede deshacer (`ORDER_RECTIFIED`: anularlo y cargarlo de nuevo) — decisión del
  builder, para no mezclar versiones de líneas con la edición de pendientes.
- Pantalla: botón "Volver a pendiente" junto a "Anular pedido".

## Fuera de alcance
- Costos, márgenes, costo por maple. Cambios en carga/entrega de pedidos.

## Verificación
- Test focalizado del cálculo (precio final con Factura A × 1,21, promedios ponderados, rangos).
- `tsc -p tsconfig.app.json` + oxlint. Playwright de lectura contra los datos reales (ERP local).
