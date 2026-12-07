# Release 0151 — Ventas en el Dashboard + anular / volver a pendiente un pedido entregado

- Migración (de 0150 a 0151): `0151_ventas_anular_deshacer_entrega.sql` (`277a5afc453f`)
- Commit `4087684` (erp-mejoras): el código es `1fd0d96`, el perfil `ADR025_POST_0151` es `03a55ab` y las correcciones de la revisión son `4087684`.
- Árbol `granja-deploy-0151`. El perfil anterior se lee de `granja-deploy-0150` (`54e85b9`).
- Perfil: `ADR025_POST_0151`.

## Qué pidió el owner (2026-12-06)

1. Ver cuánto se vende y a qué precio por presentación, con IVA incluido (el precio al que vendemos). Los costos quedan para más adelante.
2. Poder anular un pedido ya entregado: los padres cargaron uno duplicado y no pudieron anularlo. Ese pedido no tiene factura.
3. Sumar en la misma migración:
   - ventas con IVA en la base;
   - deshacer una entrega (volver el pedido a Pendientes).

## Qué cambia

- **0151 `report_sales_line`** (se recrea, sigue `security_invoker`): agrega cuatro columnas:
  - `factura_a`;
  - `canal` (`FERIA` / `PEDIDO`);
  - `precio_final` y `subtotal_final`, con el 21 % de IVA sumado cuando el pedido es Factura A.
- **0151 `pedidos.voided_by` / `void_reason`:** columnas nuevas, con FK a `perfiles` y un CHECK de coherencia.
- **0151 `void_delivered_order(pedido, motivo)`** (nueva, DEFINER, solo ADMIN): deja el pedido como CANCELLED y guarda quién lo anuló, cuándo y por qué.
- **0151 `undeliver_order(pedido, motivo)`** (nueva, DEFINER, solo ADMIN): vuelve el pedido a PENDING y borra la fecha y el responsable de la entrega.
- **Lo que hacen las dos funciones:**
  - revierten el cargo en la cuenta corriente;
  - borran la Factura A si todavía no tiene número.
- **Lo que rechazan:**
  - una factura con número de ARCA, o con nota de crédito;
  - un pedido de Feria o ligado a un movimiento de alimento;
  - un mes cerrado;
  - un pedido rectificado (solo al volver a pendiente).
- **0151 `pedidos_numero_entrega_guard`** (se recrea): `delivered_by` solo puede volver a NULL en el paso DELIVERED → PENDING.
- **Impacto en la base:**
  - no escribe datos ni crea tablas;
  - `pedidos` gana dos columnas vacías;
  - las funciones DEFINER pasan de 187 a 189.
- **Frontend (push después de aplicar; `listOrders` usa la FK nueva):**
  - Dashboard → Ventas:
    - período y cuatro tarjetas;
    - tablas por presentación (precio promedio, mínimo y máximo) y por cliente;
    - precio semanal (12 semanas) y unidades por semana (6 semanas).
  - Pedidos: en cada entregado, dos botones (anular y volver a pendiente), con motivo obligatorio.
  - Pedidos: una lista desplegable de anulados.
  - La pestaña Despachos/Pedidos vieja del Dashboard sale.

## Ensayo 2026-12-06

- **Tests SQL:** `pedidos_0151`: 31/31.
- **Unit:** 847/847. TypeScript y oxlint: PASS.
- **`ADR025_POST_0151`** (sobre una copia en 0151, antes y después de un anular y un volver a pendiente): 289 OK, 0 MAL.
- **Ensayo general:**
  - backup `--at 0150` de `erp_t0150g`;
  - restauración con la copia local en 0151: PASS. Se descartan las tres funciones y la FK nueva; `ADR025_POST_0150` sin otro MAL;
  - aplicación sobre `erp_t0151r`: L1, L2, D1–D4 y P1–P4 en PASS (P1 289 OK / 0 MAL, P3 sin cambios en tablas, P4 NO-OP).
- **`post-0151.sql`:** 76 PASS. La transferencia 9593 da UNKNOWN en local porque es un dato solo de producción.
- **Cambios en las herramientas de la release:**
  - `backup-pre-0101` acepta `--at 0150`;
  - el ensayo de restauración soporta el nivel 150, avanza hasta 0151 con `4087684` y descarta lo de la 0151;
  - copias `.bak-0150`.

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0151-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0151-apply.sh` → escribir `APLICAR 0151` → `APPLY 0151: PASS`.
3. **Owner:** `bash ~/granja-private/run-0151-post.sh` → PASS.
4. **Owner:** push `4087684:main`, que publica Ventas y los botones nuevos.
5. **Prueba:**
   - Pedidos → Entregados: anular el pedido duplicado con su motivo. Tiene que aparecer en «Anulados» y bajar de la cuenta corriente del cliente.
   - Dashboard: la sección Ventas muestra los números de la semana.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 150 / 0150 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0151 aplicada, nada escrito | Reportar y corregir hacia adelante. |
| Paso 4 (frontend) | Base en 0151 | Rollback por el panel de Netlify. El frontend viejo lee las mismas columnas de la vista y no usa las funciones nuevas. |
