# Release 0114 — Cargos bancarios desde el extracto (ADR-018 §23)

Commit `7a1355a` · migración `0114_fin_statement_charges.sql` (sha `c7e915310f95`) · árbol `granja-deploy-0114` · perfil `ADR025_POST_0114`.
Crea las reglas de reconocimiento, la tabla de registros, las dos funciones ADMIN, la categoría "Gastos bancarios" (dentro de Servicios) y el nombre "Cargo bancario" en el historial.
**No registra ningún cargo:** las 28 líneas de BNA quedan propuestas hasta que un ADMIN las confirme, después del release. Sin n8n, Edge Functions ni WhatsApp.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00. No importar extractos ni conciliar durante la ventana.

## Secuencia

Docker Desktop abierto, con el stack local en 0114 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0114-backup-preflight.sh`. Backup a nivel 0113, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0114-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0114`. Debe terminar en `APPLY 0114: PASS`.
3. **Claude, enseguida:** `git push origin 7a1355a:main` (fast-forward desde `1529a30`). Netlify publica el frontend.
4. **Claude:** confirma el bundle nuevo, corre `post-0114.sql` y revisa Conciliación (propuestas) y Movimientos en el sitio público, solo lectura, limpiando el service worker. No confirma ningún cargo.
5. **Owner, cuando lo decida:** confirmar las propuestas en Caja → Extractos → Conciliación. Claude repite `post-0114.sql`.

Entre 2 y 3 no hay efecto visible: el frontend actual no usa las funciones nuevas.

## Recuperación

Ninguna etapa revierte sola una migración aplicada.

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0114` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 113 / 0113 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0114 aplicada, nada registrado | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0114 aplicada, frontend anterior | Reintentar. Caja funciona sin las propuestas. |
| Paso 4, defecto en el frontend | 0114 aplicada, frontend nuevo | Volver en Netlify al deploy anterior si hace falta. La base queda como está. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después y nunca se ejecutó sobre producción. No usarlo para deshacer 0114: la migración no toca operaciones, asientos ni saldos, así que corregir hacia adelante siempre es más seguro.

## Incidente 2026-11-03 — P3 FAIL tras una aplicación correcta

La aplicación en producción (log `run-0114-apply-20261103-150735.log`) terminó con P1, P2 y P4 en PASS y P3 en FAIL por `public.audit_events`. Causa: al crear "Gastos bancarios", `trg_expense_category_audit` (0096) escribe un evento `CREATE` en la misma transacción de la migración (fila 3775, `xmin` igual al de la fila 0114 del ledger). El ensayo no lo mostró porque en el clon la categoría ya existía. No hubo actividad concurrente ni cambios inesperados: sin la fila nueva, `audit_events` y `expense_category` coinciden con el backup.

Corrección, solo del script: `audit_events` pasa a `WIDENED` y P2 exige que los eventos nuevos sean exactamente ese `CREATE` (o ninguno si la categoría ya existía). Ensayado en el camino de creación: PASS. La verificación posterior se repitió en producción sin reaplicar (`run-0114-verify-*.log`): P1 144 OK / 0 MAL, nada registrado, P3 PASS. La migración y su hash no cambiaron.

## Controles

- Antes: `preflight-0114.sql` (ledger 113, 0114 ausente, clasificador del historial como lo dejó 0113, "Gastos bancarios" ausente o reutilizable, funciones reutilizadas presentes, corte BNA en la línea 326 con sus 8 conciliaciones, ningún impuesto bancario todavía, definers 133).
- Después de aplicar, dentro del script: P1 perfil · P2 funciones y permisos, categoría bajo Servicios, 5 reglas, **0 registros y 0 lotes**, impuestos bancarios, corte y conciliaciones como antes, totales idénticos, historial y propuestas como ADMIN sin cheques, cuotas fiscales ni transferencias propuestas · P3 tablas sin cambios salvo la categoría y las dos nuevas (0 / 5 filas) · P4 re-ejecución NO-OP.
- Después de publicar y después de cada lote confirmado: `post-0114.sql`.
