# Release 0119 — Caja: Todas las operaciones

Commit `9a250f2` (fast-forward desde `fe5585c`: `44b9719` lista de mejoras + `4f51b72` Todas las operaciones + `9a250f2` perfil `ADR025_POST_0119`) · migración `0119_todas_las_operaciones.sql` (sha `3030214a6b42`) · árbol `granja-deploy-0119` · perfil `ADR025_POST_0119`.
Crea `fin_operation_list` (la lista única, solo lectura), `pay_purchase_invoice` (pago de una factura desde su fila: `pay_supplier` + `allocate_purchase_payment`, auditado) y `fin_operation_timeline` (historial auditado, solo lectura). **No registra nada:** ninguna operación, asiento, imputación ni saldo cambia. Sin n8n, Edge Functions ni WhatsApp.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0119, cron locales activos con Vault vacío) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0119-backup-preflight.sh` → PASS (backup a nivel 0118, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0119-apply.sh` → escribir `APLICAR 0119` → `APPLY 0119: PASS`.
3. **Claude:** `git push origin 9a250f2:main`; confirmar el bundle nuevo; `post-0119.sql` (solo lectura).
4. **Owner:** prueba Todas las operaciones en producción; **Claude:** `post-0119.sql` otra vez tras el primer pago de factura desde su fila.

Entre 2 y 3 el frontend publicado no llama a 0119: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0119` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 117 / 0118 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0119 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0119 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `fe5585c`. |

El backup es el último recurso, con decisión explícita del owner; no se usa para deshacer 0119.

## Ensayo 2026-11-06

- Ensayo general local (clon sintético en 0118 + `rls_auto_enable` de plataforma): backup, restauración (POST_0118 153 OK, otros MAL 0), preflight y aplicación PASS; P1 170 OK / 0 MAL; P2–P4 PASS (lista = operaciones con dinero + filas pendientes, 32 ms / 17 ms); `post-0119.sql` 7/7 (9593 es dato de producción).
- Copia real local (backup 06/11 10:35) + 0119: 13/13 pruebas focalizadas PASS (transacción revertida); lista 9.613 filas en ~0,4 s; el owner probó el recorrido completo en local.
- Preflight de producción en solo lectura por la CLI: 31/32 PASS (el restante, sesión read-only, solo pasa por psql).
