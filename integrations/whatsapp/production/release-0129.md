# Release 0129 — Producción sin asignaciones de lotes (alimento-balanceado-v1)

Commit `88d1689` (fast-forward desde `4ed2f9a`) · migración `0129_produccion_sin_asignaciones.sql` (`38d990005d6c`) · árbol
`granja-deploy-0129` · perfil `ADR025_POST_0129`.

- **0129** el operario carga producción, mortandad y ajustes de conteo en **cualquier** lote activo y ve todos los lotes: las cuatro
  RPC de producción se recrean sin el control `FLOCK_NOT_ASSIGNED` (se mantiene: un operario solo rectifica lo que cargó él; no se
  carga después de la salida del lote) y las cuatro políticas de lectura del operario pasan a «rol operario». La tabla
  `operator_assignments` queda como historial; nada la consulta salvo `close_flock`, que desactiva sus filas al cerrar un lote.
- **Frontend** se quita la solapa «Asignaciones» del Panel Admin; «Galpones y lotes» muestra primero los Lotes y debajo, separada,
  la sección Galpones.

**La migración no registra nada.** Ninguna tabla nueva, ninguna columna nueva.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0129-backup-preflight.sh` → PASS (backup a nivel 0128, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0129-apply.sh` → escribir `APLICAR 0129` → `APPLY 0129: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 88d1689:main`; **Claude:** confirma el bundle y corre
   `post-0129.sql` (solo lectura).

Entre 2 y 3 el frontend publicado sigue mostrando la solapa Asignaciones (sin efecto): nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0129` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 128 / 0128 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0129 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0129 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `4ed2f9a`. |

## Ensayo 2026-11-16

- Copia real local: `produccion_0129` 11/11 (transacción revertida); unit 701/701; tsc y oxlint sin errores.
- Ensayo general local (clon sintético en 0128): backup, restauración (POST_0128 178 OK; tolerados 10 textos reescritos y 7 ACL
  literales; otros MAL 0), preflight 28/28, POST_0128 previo 195 OK / 0 MAL y aplicación PASS; P1 199 OK / 0 MAL; P2–P4 PASS;
  `post-0129.sql` 28 PASS (9593 es dato de producción).
