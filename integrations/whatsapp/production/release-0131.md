# Release 0131 — Producción: edición del día, notas, hora, responsable, conteos de aves + Dashboard de producción (erp-mejoras)

Commit `c111469` (fast-forward desde `4ba0375`) · migración `0131_produccion_edicion_y_conteos.sql` (`59aa9785da1f`) · árbol
`granja-deploy-0131` · perfil `ADR025_POST_0131`.

- **0131** Producción:
  - el día se carga en una sola llamada (producción, mortandad y nota juntas) y se modifica desde el lápiz con motivo obligatorio
    (cualquier usuario, cualquier registro); la mortandad puede pasar a 0 o desde 0; cada cambio queda en el historial
    («Modificado»: quién, qué y por qué);
  - nota del día (`flock_day_note`), hora del registro (`daily_production.recorded_time`, editable) y quién lo cargó;
  - conteo de aves por el **total contado** (`bird_count`): el sistema guarda lo que calculaba y la diferencia; historial con
    responsable; solo se puede borrar el último conteo de cada lote (la población vuelve a la anterior).
- **Datos que escribe la migración (solo relleno, sin auditoría):** la hora de los días cargados en el ERP (125 de 941; los importados
  quedan sin hora) y el único ajuste de conteo existente pasa a ser un conteo (16/11: el sistema calculaba 2.327, contadas 2.304,
  −23). Notas: ninguna (los textos de mortandad que hay son motivos de rectificación, no notas). No cambia ningún saldo, ninguna
  población ni ningún movimiento de dinero. (Lectura de producción 2026-11-17, nivel 130 / 0130, definers 168.)

## Ensayo 2026-11-17

- Copia local real: `produccion_0131` 41/41 (transacción revertida); unit 726/726; tipos 0 errores (tsconfig.app.json); probado en el
  navegador local (lápiz con motivo y «Modificado», conteo y borrado, hora, responsable, lote, Dashboard con selectores).
- Ensayo general local (clon sintético en 0130): backup, restauración (POST_0130 185 OK; tolerados 10 textos reescritos y 8 ACL
  literales — se sumó la secuencia de 0130 a la lista; otros MAL 0 — se sumó el bloque de borrado de los objetos 0131), preflight
  28/28, POST_0130 previo 203 OK / 0 MAL y aplicación PASS; P1 210 OK / 0 MAL; P2–P4 PASS; `post-0131.sql` todo PASS (9593 es dato
  de producción). El primer ensayo detectó que POST_0131 no sacaba `list_production_days` de la lista de definers de los perfiles
  anteriores: corregido en `c111469`.
- **Frontend** (desde `4ba0375`): tabla de Producción compacta a todo el ancho (Fecha, Hora, Responsable, Galpón, Lote G03-2501,
  Huevos, Rotos, % Rotos, % Postura, Mortandad, Aves, Notas), filtros por columna, sin «Sucios» ni «% Esperado», 30 filas por página,
  CSV con la tabla completa; Dashboard → Producción nuevo (selector de período y de galpón; huevos sanos, rotos, % postura y
  mortandad contra los mismos días cerrados; evolutivos de huevos por día y % de postura total y por galpón).

Funciones con privilegios: 168 → **175** (+7).

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0131-backup-preflight.sh` → PASS (backup a nivel 0130, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0131-apply.sh` → escribir `APLICAR 0131` → `APPLY 0131: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin c111469:main`; **Claude:** confirma el bundle y corre
   `post-0131.sql` (solo lectura).

Publicar el frontend **después** del paso 2 (usa las funciones y tablas nuevas).

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0131` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 130 / 0130 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0131 aplicada, solo el relleno escrito | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0131 aplicada, frontend anterior | Reintentar (el frontend anterior sigue funcionando: no usa nada de 0131). |
| Defecto en el frontend | — | Volver en Netlify al deploy de `4ba0375`. |
