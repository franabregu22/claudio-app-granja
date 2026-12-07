# Release 0124 — Gastos: anular y editar (caja-mejoras-v2)

Commit `e779af5` (fast-forward desde `736edda`: `eefe0d3` editor de forma de pago · `9abbe66` 0124 · `5ccb8ea` lápiz único + anular + anulados · `e779af5` perfil `ADR025_POST_0124`) · migración `0124_gastos_anular_y_editar.sql` (`29c7e0876269`) · árbol `granja-deploy-0124` · perfil `ADR025_POST_0124`.

- Anular un gasto **sin pagos, cheques, vínculo con Mercado Pago ni flete**: sale de pendientes, del estado de resultados y del IVA (si el período no está declarado); la deuda del proveedor se revierte (REVERSAL). Queda tachado, con quién, cuándo y por qué.
- El importe de un gasto pendiente **sin proveedor** se corrige mientras no tenga pagos.
- Un guardia impide pagar / imputar / endosar contra un gasto anulado.

**La migración no registra nada.** Frontend: lápiz «Editar» único (proveedor elegible en un pendiente sin proveedor), «Anular», «Anulados» al pie de Pendientes; el formulario de cuotas / cheques muestra siempre las cuotas y la opción de cheques.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0124) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0124-backup-preflight.sh` → PASS (backup a nivel 0123, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0124-apply.sh` → escribir `APLICAR 0124` → `APPLY 0124: PASS`.
3. **Owner** (el push está bloqueado para Claude): `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin e779af5:main`; **Claude:** confirma el bundle y corre `post-0124.sql` (solo lectura).
4. **Owner:** anula el gasto de prueba; **Claude:** `post-0124.sql` otra vez.

Entre 2 y 3 el frontend publicado no llama a 0124: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0124` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 123 / 0123 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0124 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0124 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `736edda`. |

## Ensayo 2026-11-13

- Copia real local: 0124 31/31 (transacción revertida); sin anulaciones, estado de resultados, IVA, pendientes, facturas y calendario idénticos; regresión rectificación 47/47 (R-26 sigue la decisión del owner), vinculación 67/67, cuotas 41/41, endoso 23/23; unit 675/675.
- Perfil `ADR025_POST_0124` sobre clon sintético en 0124: 184 OK (el MAL restante es la fila de wa.config que solo tiene producción).
- `post-0124.sql` sobre el clon: 17/17 (9593 es dato de producción).
- Ensayo general local (clon sintético en 0123): backup, restauración (POST_0123 165 OK, otros MAL 0 — la restauración vuelve como NULL el permiso "solo dueño" de las secuencias 0121 / 0124: agregado a los artefactos tolerados), preflight 28/28 y aplicación PASS; P1 185 OK / 0 MAL; P2–P4 PASS; `post-0124.sql` 17/17.
