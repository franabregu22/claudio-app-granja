# Release 0115 — Cheques debitados antes del corte bancario

Commit `a1e6920` (fast-forward desde `7a1355a`: `e2e55d7` + `a1e6920`) · migración `0115_fin_instrument_precut_debit.sql` (sha `8b2f162a38e8`) · árbol `granja-deploy-0115` · perfil `ADR025_POST_0115`.
Crea la tabla de evidencia inmutable `fin_instrument_precut_debit` (vacía), las RPC ADMIN `fin_instrument_precut_candidates` / `fin_mark_instrument_debited_precut`, el control interno y el trigger que mantiene en DEBITED un cheque debitado antes del corte. En el frontend: botón "Debitado antes del corte" en Caja → Cuentas a pagar → Cheques.
**No marca ningún cheque ni mueve dinero:** producción tiene hoy 0 instrumentos; los eCheq 29 y 31 (líneas 321 y 45 de BNA) se registran y marcan después, con datos reales y decisión del owner. Sin n8n, Edge Functions ni WhatsApp.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00. No importar extractos, conciliar ni registrar cheques durante la ventana.

## Secuencia

Docker Desktop abierto, con el stack local en 0115 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0115-backup-preflight.sh`. Backup a nivel 0114, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0115-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0115`. Debe terminar en `APPLY 0115: PASS`.
3. **Claude, enseguida:** `git push origin a1e6920:main` (fast-forward desde `7a1355a`). Netlify publica el frontend.
4. **Claude:** confirma el bundle nuevo, corre `post-0115.sql` y revisa Cheques y Conciliación en el sitio público, solo lectura, limpiando el service worker. No registra ni marca ningún cheque.
5. **Owner, cuando lo decida:** registrar los eCheq reales y usar "Debitado antes del corte" (29 → línea 321, 31 → línea 45). Claude repite `post-0115.sql`.

Entre 2 y 3 no hay efecto visible: el frontend actual no usa las funciones nuevas.

## Recuperación

Ninguna etapa revierte sola una migración aplicada.

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0115` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 114 / 0114 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0115 aplicada, nada marcado | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0115 aplicada, frontend anterior | Reintentar. Cheques funciona sin el botón nuevo. |
| Paso 4, defecto en el frontend | 0115 aplicada, frontend nuevo | Volver en Netlify al deploy anterior si hace falta. La base queda como está. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después y nunca se ejecutó sobre producción. No usarlo para deshacer 0115: la migración no toca operaciones, asientos, instrumentos ni saldos, así que corregir hacia adelante siempre es más seguro.

## Controles

- Antes: `preflight-0115.sql` (ledger 114, 0115 ausente, lo que 0115 reutiliza presente, corte BNA en la línea 326 con 36 conciliaciones, 24 impuestos bancarios y 28 cargos registrados, definers 135).
- Después de aplicar, dentro del script: P1 perfil `ADR025_POST_0115` · P2 RPC definer solo para authenticated, control y guard sin EXECUTE de API, trigger activo, evidencia con RLS y vacía, ninguna fila de auditoría nueva, cargos / impuestos / corte / conciliaciones como antes, definers 137, totales idénticos, historial, propuestas de cargos (iguales) y candidatos de cheques como ADMIN · P3 tablas sin cambios, la nueva vacía · P4 re-ejecución NO-OP.
- Después de publicar y después de cada cheque marcado: `post-0115.sql`.
