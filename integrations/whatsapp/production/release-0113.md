# Release 0113 — Historial financiero unificado de Caja

Commit `1529a30` · migración `0113_fin_movement_history.sql` (sha `35d49491fbcd`) · árbol `granja-deploy-0113` · perfil `ADR025_POST_0113`.
Solo lectura: dos funciones nuevas, ninguna tabla, fila, asiento ni saldo cambia. Sin n8n, Edge Functions ni WhatsApp.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00.

## Secuencia

Docker Desktop abierto, con el stack local en 0113 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0113-backup-preflight.sh`. Backup a nivel 0112, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0113-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0113`. Debe terminar en `APPLY 0113: PASS`.
3. **Claude, enseguida:** `git push origin 1529a30:main` (fast-forward desde `a9a97c9`). Netlify publica el frontend.
4. **Claude:** confirma el bundle nuevo, corre `post-0113.sql` y revisa Caja → Movimientos en el sitio público (solo lectura, limpiando el service worker).

Entre 2 y 3 no hay efecto visible: el frontend actual no usa las funciones nuevas.

## Recuperación

Ninguna etapa revierte sola una migración aplicada.

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0113` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 112 / 0112 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0113 aplicada | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0113 aplicada, frontend anterior | Reintentar. Caja sigue funcionando sin el historial. |
| Paso 4, defecto en el frontend | 0113 aplicada, frontend nuevo | Volver en Netlify al deploy anterior si hace falta. La base queda como está. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después y nunca se ejecutó sobre producción. No usarlo para deshacer 0113: la migración no toca filas, así que corregir hacia adelante siempre es más seguro.

## Controles

- Antes: `preflight-0113.sql` (ledger 112, 0113 ausente, guards de 0112 activos, columnas que lee la función, fecha de cada asiento = la de su operación, cobros declarados íntegros, definers 132).
- Después de aplicar, dentro del script: P1 perfil · P2 la función (definer, estable, solo `authenticated`) y el clasificador (sin EXECUTE de API), definers 133, totales idénticos, el historial como ADMIN con total = operaciones con asiento y una página profunda por debajo de 4 s · P3 tablas sin cambios, ninguna nueva · P4 re-ejecución NO-OP.
- Después de publicar: `post-0113.sql` (estado, permisos, cada tipo de operación con su nombre, saldos por cuenta).
