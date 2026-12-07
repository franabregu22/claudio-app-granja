# Release 0120 — Caja: rediseño y simplificación

Commit `6443d81` (fast-forward desde `9a250f2`: `0d1240a` lista + `7994c7c` rediseño + `6443d81` perfil `ADR025_POST_0120`) · migración `0120_todas_las_operaciones_detalle.sql` (sha `86cc0811e43e`) · árbol `granja-deploy-0120` · perfil `ADR025_POST_0120`.
Re-crea `fin_operation_list` (solo lectura) con categoría, subcategoría, naturaleza, proveedor, Por revisar, total filtrado y gastos de Mercado Pago por vincular. **No registra nada.** Frontend: Todas las operaciones centraliza Caja; Transferencias y Gastos pasan a su desplegable; Cuentas a pagar = Proveedores + Cheques. Sin n8n, Edge Functions ni WhatsApp.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0120, cron locales activos con Vault vacío) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0120-backup-preflight.sh` → PASS (backup a nivel 0119, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0120-apply.sh` → escribir `APLICAR 0120` → `APPLY 0120: PASS`.
3. **Claude:** `git push origin 6443d81:main`; confirmar el bundle nuevo; `post-0120.sql` (solo lectura).
4. **Owner:** prueba la nueva Caja en producción (Todas las operaciones, Cuentas a pagar = Proveedores + Cheques); **Claude:** `post-0120.sql` otra vez si hace falta.

Entre 2 y 3 el frontend publicado no llama a 0120: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0120` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 117 / 0119 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0120 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0120 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `9a250f2`. |

El backup es el último recurso, con decisión explícita del owner; no se usa para deshacer 0120.

## Ensayo 2026-11-06

- Ensayo general local (clon sintético en 0119 + `rls_auto_enable` de plataforma): backup, restauración (POST_0119 157 OK, otros MAL 0), preflight y aplicación PASS; P1 173 OK / 0 MAL; P2–P4 PASS; `post-0120.sql` 8/8 (9593 es dato de producción).
- Copia real local + 0120: 14/14 pruebas focalizadas PASS (transacción revertida) + 13/13 de 0119; paridad: 28/28 compras y 9.611/9.611 operaciones alcanzables desde una fila; lista ~0,3 s; el owner probó la nueva estructura en local.
- Preflight de producción en solo lectura por la CLI: 30/31 PASS (el restante, sesión read-only, solo pasa por psql).
