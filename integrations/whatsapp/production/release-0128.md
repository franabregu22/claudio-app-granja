# Release 0128 — Un ingrediente por sección + coma decimal (alimento-balanceado-v1)

Commit `0b67366` (fast-forward desde `9688aff`: `2ca1600` 0128 + coma decimal · `0b67366` perfil `ADR025_POST_0128`) · migración
`0128_alimento_ingrediente_por_seccion.sql` (`d9cf0e7bf151`) · árbol `granja-deploy-0128` · perfil `ADR025_POST_0128`.

- **0128** una receta puede llevar el mismo ingrediente en Premezcla **y** en Macronutrientes (p. ej. carbonato): la clave de
  `feed_formula_line` pasa a (versión, ingrediente, sección) y `publish_feed_formula_version` controla repetidos por sección.
- **Frontend** todos los campos numéricos del ERP (62) aceptan y muestran coma decimal («0,290»); el punto es separador de miles.

**La migración no registra nada.** Ninguna tabla nueva, ninguna columna nueva.

## Secuencia (ventana sin carga de datos)

Docker Desktop abierto; el stack local (copia real, 0128) es la plantilla de la restauración.

1. **Owner:** `bash ~/granja-private/run-0128-backup-preflight.sh` → PASS (backup a nivel 0127, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0128-apply.sh` → escribir `APLICAR 0128` → `APPLY 0128: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 0b67366:main`; **Claude:** confirma el bundle y corre
   `post-0128.sql` (solo lectura).

Entre 2 y 3 el frontend publicado no envía ingredientes repetidos: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0128` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 127 / 0127 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0128 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0128 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `9688aff`. |

## Ensayo 2026-11-16

- Copia real local: 0128 5/5 (transacción revertida); unit 703/703 (coma decimal: 0 campos `type="number"` restantes); build OK.
- Perfil `ADR025_POST_0128` sobre clon sintético: 194 OK (el MAL restante es la fila de wa.config que solo tiene producción).
- Ensayo general local (clon sintético en 0127): backup, restauración (POST_0127 175 OK; tolerados: 10 textos reescritos por la
  restauración — se sumó «0125–0127 views» solo para `pnl_line_item` / `report_feed_recipe_change` con dueño, opciones y permisos
  exactos — y 7 ACL literales; otros MAL 0), preflight 28/28, POST_0127 previo 192 OK / 0 MAL y aplicación PASS; P1 195 OK / 0 MAL;
  P2–P4 PASS; `post-0128.sql` 25 PASS (9593 es dato de producción).
