# Release 0138 — Una factura con varios insumos + bloque de factura visible en el gasto (erp-mejoras)

Commit `90864ed` (después de `32d3745`) · migración `0138_compra_insumos_varios.sql` (`6fd4eaa5e3b8`) · árbol `granja-deploy-0138` ·
perfil `ADR025_POST_0138`.

- **0138** (base): tabla `feed_purchase_part` y `set_feed_purchase_parts` (ADMIN, auditada). Una compra de insumos (un gasto, un pago,
  un IVA) se divide en dos o más insumos; cada uno lleva su categoría de insumo, sus kilos y su importe. Los importes tienen que sumar el
  neto (Factura A) o el total. `report_feed_purchase` pasa a tener una fila por insumo: importe, neto y flete repartidos al centavo
  (`feed_share`). Columnas nuevas al final: `part_position` y `purchase_quantity_kg`. **No escribe datos.** Funciones con privilegios
  **179 → 180**.
- **Frontend:**
  - Nuevo gasto / Editar gasto: bloque de factura visible, con tres opciones: Sin factura / Factura A / Otra.
  - Factura A pide neto, IVA (alícuota + importe) y percepciones. Solo se acepta si neto + impuestos = importe total.
  - Alimento → Compras: una fila por insumo y la opción «Esta factura trae varios insumos».
- El frontend nuevo tolera una base en 0137, porque lee las columnas nuevas como vacías.

## Ensayo 2026-11-25

- Tests:
  - unitarios 758/758;
  - SQL `insumos_varios_0138` 26/26;
  - sobre 0138: `alimento_0125` 55/55, `alimento_0126` 31/31, `alimento_0128` 5/5, `gastos_etiquetas_0127` 20/20,
    `filtro_comprobante_0137` 9/9, `factura_a_0135` 29/29;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0138` sobre una copia de la plantilla `erp_t0137d` en 0138: 233 OK / 0 MAL (con control de despliegue).
- Ensayo general (copia en 0137, `erp_t0138d`):
  - restauración PASS (POST_0137 209 OK; otros MAL 0);
  - preflight 28/28;
  - aplicación: P1 232 OK / 0 MAL, P2–P4 PASS;
  - `post-0138.sql` 46 PASS (9593 es dato de producción).
  - Queda `erp_t0138d` en 0138.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento automático del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR). El paso 1 no tiene que
cruzar esos horarios.

1. **Owner:** `bash ~/granja-private/run-0138-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0138-apply.sh` → escribir `APLICAR 0138` → `APPLY 0138: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 90864ed:main`.
4. **Claude:** `post-0138.sql` (solo lectura) y verificación del bundle publicado.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0138` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 137 / 0137 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0138 aplicada, nada escrito | Reportar; corregir hacia adelante (la tabla nueva está vacía; la vista da los mismos valores por compra). |
| Paso 3 / defecto del frontend | Base en 0138 | Volver al deploy anterior desde el panel de Netlify. |
