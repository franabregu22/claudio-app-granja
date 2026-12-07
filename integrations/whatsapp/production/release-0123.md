# Release 0123 — caja-mejoras-v2: Cuentas a pagar, Flujo de caja, Cartera de cheques

Commit `736edda` (fast-forward desde `6443d81`: `b5f39af` prototipos aprobados · `30dad31` 0121 · `d1e2560` plan en Nuevo gasto + candados · `7d3949d` 0122 · `bcbbd62` 0123 · `736edda` perfil `ADR025_POST_0123`) · migraciones `0121_cuentas_a_pagar_plan_pagos.sql` (`dfc3c04ab3d7`), `0122_caja_flujo_de_caja.sql` (`2c6f9ec55c65`), `0123_cartera_cheques_endoso.sql` (`8c16fba1cdce`) · árbol `granja-deploy-0123` · perfil `ADR025_POST_0123`.

- **0121** plan de pagos (cuotas) por gasto, pago de UNA cuota con las RPC de pago existentes, lista `fin_payables_due`.
- **0122** `fin_cash_flow` (solo lectura).
- **0123** endoso de un cheque de cliente contra un vencimiento; un cheque endosado cuenta como pagado.

**No registra nada.** Frontend: Caja → Movimientos con Flujo de caja; Cuentas a pagar = Pendientes; solapa Cartera de cheques; Calendario simplificado; Nuevo gasto con cuotas; cobro con cheque desde Cuentas corrientes. Sin n8n, Edge Functions ni WhatsApp.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0123) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0123-backup-preflight.sh` → PASS (backup a nivel 0120, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0123-apply.sh` → escribir `APLICAR 0123` → `APPLY 0123: PASS`.
3. **Owner** (el push está bloqueado para Claude por permisos): `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 736edda:main`; **Claude:** confirma el bundle nuevo y corre `post-0123.sql` (solo lectura).
4. **Owner:** prueba en producción; **Claude:** `post-0123.sql` otra vez después del primer plan, pago de cuota o endoso.

Entre 2 y 3 el frontend publicado no llama a 0121–0123: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0123` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 120 / 0120 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0121–0123 aplicadas, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | Migraciones aplicadas, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `6443d81`. |

El backup es el último recurso, con decisión explícita del owner; no se usa para deshacer 0121–0123.

## Ensayo 2026-11-13

- Copia real local: 0121 41/41, 0122 15/15, 0123 23/23 (transacciones revertidas) + 0110 67/67 y precorte 55/55 sobre la base con 0123; lista de pendientes 12 ms; flujo de 6 meses ~0,2 s; el owner aprobó el diseño sobre prototipos y probó Cuentas a pagar en local.
- Ensayo general local (clon sintético en 0120): backup, restauración (POST_0120 160 OK, otros MAL 0), preflight 29/29 y aplicación PASS; P1 179 OK / 0 MAL; P2–P4 PASS; `post-0123.sql` 11/11 (9593 es dato de producción).
- Corte del BNA: pasa a línea informativa del preflight (el owner corrige el BNA; sus cifras pueden haber cambiado desde el 06/11).
