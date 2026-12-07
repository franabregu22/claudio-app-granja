# Release 0112 — Cobros declarados de Mercado Pago (ADR-027)

Commit `5145001` · migración `0112_declared_collections.sql` (sha `628b71edc333`) · árbol `granja-deploy-0112` · perfil `ADR025_POST_0112`.
Sin n8n, Edge Functions ni WhatsApp. El Lote 5 de nombres de pagadores no forma parte.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00.

## Secuencia

Docker Desktop abierto, con el stack local en 0112 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0112-backup-preflight.sh`. Backup a nivel 0111, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0112-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0112`. Debe terminar en `APPLY 0112: PASS`.
3. **Claude, enseguida:** `git push origin 5145001:main` (fast-forward desde `7c73f78`). Netlify publica el frontend.
4. **Claude:** confirma el deploy en Ready, corre `post-0112.sql` y revisa Cuentas corrientes y Caja, limpiando el service worker (si no, sirve el bundle viejo).
5. **Owner:** primer cobro declarado real, cuando corresponda. Claude repite `post-0112.sql`.

Entre 2 y 3 el frontend anterior no puede asignar Mercado Pago: la base lo rechaza con un mensaje de error genérico y no escribe nada. Efectivo, banco y el resto siguen normales.

## Recuperación

Ninguna etapa revierte sola una migración aplicada.

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0112` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 111 / 0111 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0112 aplicada | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0112 aplicada, frontend anterior | Reintentar. Solo sigue bloqueado asignar Mercado Pago. |
| Paso 4, defecto en el frontend | 0112 aplicada, frontend nuevo | Volver en Netlify al deploy anterior si hace falta. La base queda como está. Los declarados siguen siendo válidos y siguen descontando. |
| Hay que reabrir una ruta bloqueada | Cualquiera | Migración nueva con GO del owner. Nunca `DISABLE TRIGGER` en producción. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después y nunca se ejecutó sobre producción. No usarlo para deshacer 0112: la migración no toca filas existentes, así que corregir hacia adelante siempre es más seguro.

## Controles

- Antes: `preflight-0112.sql` (ledger 111, 0112 ausente, vista como la dejó 0109, 0 mapeos, integridad de cobros y asignaciones, huérfanos).
- Después de aplicar, dentro del script: P1 perfil · P2 totales idénticos · P3 tablas sin cambios · P4 re-ejecución NO-OP.
- Después de publicar: `post-0112.sql` (guards, sin mapeos, sin asignaciones manuales nuevas, cada declarado con su asiento de cuenta corriente, ninguna operación financiera, historia intacta, posibles duplicados).
