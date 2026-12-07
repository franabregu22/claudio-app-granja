# Release 0145 — Todas las operaciones: importe, tipo e informativo (corrige la 0144)

Datos:
- Migración: `0145_operaciones_importe.sql` (`d1ae568defbf`).
- Commit `6fa8017` (erp-mejoras).
- Árbol: `granja-deploy-0145`.
- Perfil: `ADR025_POST_0145`.

## Qué pasó

La 0144 volvió a crear `fin_operation_list` con un comentario `-- [0144]` en medio de la línea del `jsonb_build_object`. Lo que seguía en esa línea quedó comentado: `'tipo'`, `'amount'` e `'informativo'`. Por eso, desde la aplicación de la 0144 (30/11), cada fila de Todas las operaciones mostró «+ $ 0» y el tipo vacío.

Fue un defecto solo de lectura: no se escribió ni se cambió ningún dato.

## Qué cambia

- `fin_operation_list` se vuelve a crear desde el cuerpo de la 0144 con esa línea restaurada. No hay otro cambio.
- No escribe datos ni crea objetos. Las funciones con privilegios siguen siendo 184 (sin contar `rls_auto_enable`).
- No hay cambios en el frontend.

## Ensayo 2026-12-01

- Test SQL `fecha_pago_0144` (aplica 0144 + 0145): 27/27.
  - Los controles nuevos C3 y C4 exigen que cada fila traiga `amount`, `tipo` e `informativo`.
  - Los dos fallaban con la 0144 sola.
- Copia de producción `erp_t0144d`:
  - con la 0144, 65/65 filas sin importe;
  - con la 0145, 0/65 sin importe.
- Perfil `ADR025_POST_0145`: 259 OK / 0 MAL.
- Ensayo general sobre `erp_t0145g`, copia de producción en 0144:
  - backup `--at 0144`;
  - restauración en nivel 144: PASS (`ADR025_POST_0144` 231 OK, otros MAL 0);
  - aplicación: L1, L2, D1–D4 y P1–P4 PASS (P1 259 OK / 0 MAL, P3 sin cambios en ninguna tabla, P4 NO-OP).
- `post-0145.sql` sobre la copia: 62 PASS.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0144`;
  - el ensayo de restauración soporta el nivel 144;
  - copias `.bak-0144`.

## Secuencia (ventana sin carga de datos; evitar las 08:00 y las 11:00 AR)

1. **Owner:** `bash ~/granja-private/run-0145-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0145-apply.sh` → escribir `APLICAR 0145` → `APPLY 0145: PASS`.
3. **Claude:** `post-0145.sql` (solo lectura).

No hace falta push: el frontend ya lee `amount`.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 144 / 0144 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0145 aplicada, nada escrito | Reportar; corregir hacia adelante. |
