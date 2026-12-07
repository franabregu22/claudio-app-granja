# Release 0127 — Alimento Balanceado, costo y resultados, etiquetas (alimento-balanceado-v1)

Commit `e4359c2` (fast-forward desde `e779af5`: `99afcf4` prototipo · `c8a2cc3` 0125–0127 + perfil `ADR025_POST_0127` · `e4359c2` frontend) ·
migraciones `0125_alimento_recetas_fabricaciones_cierre.sql` (`ef7e02441be9`), `0126_alimento_costo_y_resultados.sql` (`8064aebf7cab`),
`0127_gastos_etiquetas.sql` (`a01a1d17c4ba`) · árbol `granja-deploy-0127` · perfil `ADR025_POST_0127`.

- **0125** recetas con Premezcla / Macronutrientes, comentario por versión, batch estándar, fecha de desactivación; comentario en
  fabricaciones; cierre mensual de stock (un mes cerrado no admite fabricaciones); historial de recetas.
- **0126** categorías de gasto «insumo» / «flete de insumos», kilos por compra, reparto de flete, costo por kg (Factura A sin IVA). Desde
  el 01/11/2026 las compras de insumos y su flete salen del estado de resultados y entra el alimento consumido (meses cerrados).
  **Nada cambia hasta que el owner marque una categoría.** Los saldos de caja no cambian nunca.
- **0127** etiquetas de gasto (catálogo `projects`), total por etiqueta, filtro por etiqueta en Todas las operaciones.

**Las migraciones no registran nada.** Cinco tablas ganan columnas (`expense_category`, `feed_type`, `feed_formula_version`,
`feed_formula_line`, `feed_manufacturing`): mismas filas. Frontend: módulo Alimento real, etiquetas, Categorías de gasto rehecha,
Exportar CSV en Producción.

Numeración: Alimento usa 0125–0127 (sin huecos en el registro). «Revertir pago» de Caja (en pausa) pasa a 0128.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0127) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0127-backup-preflight.sh` → PASS (backup a nivel 0124, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0127-apply.sh` → escribir `APLICAR 0127` → `APPLY 0127: PASS`.
3. **Owner** (el push está bloqueado para Claude): `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin e4359c2:main`;
   **Claude:** confirma el bundle (`index-DIA6D7tZ.js`) y corre `post-0127.sql` (solo lectura).
4. **Owner:** carga recetas y marca categorías; **Claude:** carga inicial (stock 0 al 31/10 y las 183 fabricaciones) y `post-0127.sql` otra vez.

Entre 2 y 3 el frontend publicado sigue llamando a las firmas viejas por nombre: las nuevas aceptan esas llamadas; nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0127` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida por migración: 124 / 0124 (o la última aplicada) | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0125–0127 aplicadas, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0127 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `e779af5`. |

## Ensayo 2026-11-16

- Copia real local: 0125 55/55, 0126 31/31, 0127 20/20 (transacción revertida); recetas 29/29; estado de resultados idéntico sin
  categorías marcadas (0 diferencias); unit 698/698; build OK.
- Perfil `ADR025_POST_0127` sobre clon sintético en 0127: 192 OK (el MAL restante es la fila de wa.config que solo tiene producción).
- Ensayo general local (clon sintético en 0124): backup, restauración (POST_0124 169 OK; tolerados: 9 textos reescritos por la
  restauración — se sumó `pnl_line_item` en «0124 views», las otras cuatro vistas exactas — y 7 ACL literales; otros MAL 0),
  preflight 28/28, POST_0124 previo 185 OK / 0 MAL y aplicación PASS; P1 192 OK / 0 MAL; P2–P4 PASS (saldos, huellas y totales
  idénticos); `post-0127.sql` 23 PASS (9593 es dato de producción).
- Restauración a nivel 0124 desde un estado 0127: se agregaron al bloque de borrado los objetos 0125–0127 y las columnas de
  `expense_category` (su FK depende de `feed_ingredient`).
