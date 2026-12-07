# Release 0150 — Detalle del flujo de caja + nombres en el retiro por WhatsApp

- Migración (de 0149 a 0150): `0150_flujo_detalle_y_retiro_nombres.sql` (`1ec1c81fa766`)
- Commit `54e85b9` (erp-mejoras): el código es `fb95fbd` y el perfil `ADR025_POST_0150` va encima.
- Árbol `granja-deploy-0150`. El perfil anterior se lee de `granja-deploy-0149` (`75ab1f4`).
- Perfil: `ADR025_POST_0150`.

## Qué pidió el owner (2026-12-05)

1. Caja → Análisis → Flujo de caja:
   - dos colores sutiles para leer mejor;
   - cada importe abre los movimientos que lo forman (opción B).
2. El retiro por WhatsApp muestra el socio y la cuenta en la confirmación. Es el ítem #7 del backlog: en el camino del botón, n8n no conoce los nombres.

## Qué cambia

- **0150 `fin_cash_flow_detail(desde, hasta, tipo, grupo, sub)`** (nueva, DEFINER, solo ADMIN):
  - devuelve las operaciones de una celda;
  - usa la misma regla que `fin_cash_flow` (0130, que no cambia): la suma del detalle es exactamente la celda;
  - cada fila trae fecha de pago, concepto, cuentas e importe.
- **0150 `wa.confirm_withdrawal`** (se recrea): agrega `socio_name` y `account_name` a su resultado. El bot v8 ya los usa, así que el workflow no cambia.
- **Impacto en la base:**
  - no escribe datos ni crea tablas;
  - las funciones DEFINER pasan de 186 a 187.
- **Frontend (push después de aplicar):**
  - filas alternadas y la columna actual con un tono suave;
  - cada importe abre una ventana con los movimientos; cada movimiento abre Todas las operaciones.

## Ensayo 2026-12-05

- **Tests SQL:**
  - `flujo_detalle_0150`: 9/9. Toda celda mensual (141) y semanal (197) es igual a la suma de su detalle.
  - `wa_retiro_socios_0149`: 35/35.
- **Unit:** 834/834. TypeScript y oxlint: PASS.
- **`ADR025_POST_0150`:** 280 OK, 0 MAL.
- **Ensayo general sobre `erp_t0150g`:**
  - backup `--at 0149`;
  - restauración en el nivel 149 sobre una copia en 0150: PASS. Se descarta `fin_cash_flow_detail`; `ADR025_POST_0149` sin otro MAL;
  - aplicación: L1, L2, D1–D4 y P1–P4 en PASS (P1 280 OK / 0 MAL, P3 sin cambios en tablas, P4 NO-OP).
- **`post-0150.sql`:** 72 PASS. La transferencia 9593 da UNKNOWN en local porque es un dato solo de producción.
- **Cambios en las herramientas de la release:**
  - `backup-pre-0101` acepta `--at 0149`;
  - el ensayo de restauración soporta el nivel 149, avanza hasta 0150 con `54e85b9` y descarta `fin_cash_flow_detail`;
  - copias `.bak-0149`.

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0150-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0150-apply.sh` → escribir `APLICAR 0150` → `APPLY 0150: PASS`.
3. **Owner:** `bash ~/granja-private/run-0150-post.sh` → PASS.
4. **Owner:** push `54e85b9:main`, que publica el Flujo de caja nuevo.
5. **Prueba:**
   - Caja → Análisis: tocar un importe y comprobar que el total de la ventana es igual a la celda.
   - Por WhatsApp, un retiro: la confirmación muestra el socio y la cuenta.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 149 / 0149 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0150 aplicada, nada escrito | Reportar y corregir hacia adelante. |
| Paso 4 (frontend) | Base en 0150 | Rollback por el panel de Netlify. El frontend viejo no usa la función nueva. |
