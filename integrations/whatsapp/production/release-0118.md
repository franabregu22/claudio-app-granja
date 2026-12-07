# Release 0118 — Cheques: fecha de pago corregible y auditada

Commit `fe5585c` (fast-forward desde `e6c03eb`: mejoras acumuladas de Caja 8ff1947…6c3fdbb + perfil `ADR025_POST_0118`) · migración `0118_issued_instrument_payment_date.sql` (sha `2e7acfc50612`) · árbol `granja-deploy-0118` · perfil `ADR025_POST_0118`.
Crea `reschedule_issued_instrument`: corrige la fecha de pago de un cheque / eCheq propio todavía emitido, con motivo y auditoría (`audit_events` RESCHEDULE_PAYMENT_DATE). **No registra nada:** ningún cheque, pago, asiento ni saldo cambia. Sin n8n, Edge Functions ni WhatsApp.
Frontend: "Cambiar fecha de pago" (Cheques, Calendario, detalle de factura), fechas corregidas visibles, "Fecha de pago" en cheques, "Rechazar" en "Más acciones".

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0118, cron locales activos con Vault vacío) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0118-backup-preflight.sh` → PASS (backup a nivel 0117, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0118-apply.sh` → escribir `APLICAR 0118` → `APPLY 0118: PASS`.
3. **Claude:** `git push origin fe5585c:main`; confirmar el bundle nuevo; `post-0118.sql` (solo lectura).
4. **Owner:** corrige el eCheq 039 desde Cheques; **Claude:** `post-0118.sql` otra vez.

Entre 2 y 3 el frontend publicado no llama a 0118: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0118` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 117 / 0117 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0118 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0118 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `e6c03eb`. |

El backup es el último recurso, con decisión explícita del owner; no se usa para deshacer 0118.

## Ensayo 2026-11-06

- Ensayo general local (clon sintético en 0117 + `rls_auto_enable` de plataforma, como en producción): backup, restauración (POST_0117 149 OK, otros MAL 0), preflight y aplicación PASS; P1 166 OK / 0 MAL; P2–P4 PASS; `post-0118.sql` 8/8 (9593 es dato de producción).
- Copia real local (backup 06/11 10:35) + 0118: 11/11 pruebas focalizadas PASS (transacción revertida).
- Preflight de producción en solo lectura por la CLI: 31/32 PASS (el restante, sesión read-only, solo pasa por psql). eCheq 039: emitido 06/11, fecha de pago 06/11, 423.105,50 — corregible.
