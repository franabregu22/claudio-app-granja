# Release 0116 — Simplificación de Caja y Tesorería

Commit `d42744c` (fast-forward desde `a1e6920`: `9e11f72` + `82b6f07` documentación fiscal + `d42744c`) · migración `0116_caja_movements_transfers.sql` (sha `f344915021ed`) · árbol `granja-deploy-0116` · perfil `ADR025_POST_0116`.
Crea `fin_movement_list` (la lista única de Movimientos, solo lectura), la tabla vacía `fin_transfer_intent` con sus tres RPC, `fin_relate_bank_tax` y la propuesta de cargos que concilia un impuesto ya registrado en lugar de volver a registrarlo.
**No registra nada:** ninguna operación, asiento, conciliación, corte ni saldo cambia. Sin n8n, Edge Functions ni WhatsApp.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00. No importar extractos, conciliar, transferir ni clasificar durante la ventana.
- El preflight fija el estado de hoy (corte BNA 326, 44 conciliaciones, 24 impuestos, 28 cargos, 2 cheques antes del corte, transferencia 9593). Si se concilia o registra algo antes del paso 1, el preflight lo marca y se actualiza.

## Secuencia

Docker Desktop abierto, con el stack local en 0116 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0116-backup-preflight.sh`. Backup a nivel 0115, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0116-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0116`. Debe terminar en `APPLY 0116: PASS`.
3. **Claude, enseguida:** `git push origin d42744c:main` (fast-forward desde `a1e6920`). Netlify publica el frontend.
4. **Claude:** confirma el bundle nuevo (`fin_movement_list`), corre `post-0116.sql` y revisa Caja → Movimientos (tarjetas y Por resolver como filtros, 9593 "Pendiente de vinculación") y Transferencias en el sitio público, solo lectura, limpiando el service worker. No registra nada.

Entre 2 y 3 el frontend publicado sigue usando `fin_movement_history` (0113), que 0116 no toca: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0116` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 115 / 0115 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0116 aplicada, nada registrado | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0116 aplicada, frontend anterior | Reintentar. Caja funciona como hoy. |
| Paso 4, defecto en el frontend | 0116 aplicada, frontend nuevo | Volver en Netlify al deploy anterior (`a1e6920`). La base queda como está. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después. No usarlo para deshacer 0116: no toca datos, corregir hacia adelante es más seguro.

## Controles

- Antes: `preflight-0116.sql` (ledger 115, 0116 ausente, cuerpos 0114 de la propuesta de cargos, corte BNA y sus conciliaciones, transferencia 9593, definers 137).
- Después de aplicar, dentro del script: P1 perfil · P2 cinco RPC definer solo para authenticated, tres helpers sin EXECUTE de API, tabla de intenciones con RLS y vacía, ninguna auditoría nueva, **huella de todas las transferencias idéntica (9593 incluida)**, cargos / impuestos / corte / conciliaciones y totales iguales, propuestas de cargos iguales, `fin_movement_list` = historial + líneas por resolver, filtros Por resolver = indicadores, cada página < 4 s · P3 tablas sin cambios · P4 re-ejecución NO-OP.
- Después de publicar y después de la primera transferencia anticipada o impuesto asociado: `post-0116.sql`.

## Ensayo 2026-11-04

- Ensayo general local (clon devuelto a 0115): backup, restauración, preflight y aplicación PASS; P1 156 OK / 0 MAL; P2, P3, P4 PASS.
- Backup real de producción de la mañana (nivel 0114, 9.579 operaciones) restaurado en una base aislada (PASS) + 0115 + 0116: propuestas de cargos, dinero, impuestos, conciliaciones y las 8 transferencias idénticos antes y después; `fin_movement_list` 9.587 = 9.579 operaciones + 8 líneas; Por resolver 205/205, 425/425, 4.589/4.589, 0/0.
- Tiempos (3 corridas): primera página 150–166 ms · última página 147–242 ms · BNA 21–40 ms · Mercado Pago 132–239 ms · búsqueda 167–329 ms · Pendientes 21 ms · Entradas actuales 33 ms · el historial 0113, 127–154 ms.
