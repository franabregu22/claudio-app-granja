# Release 0141 — Quitar un flete asignado (erp-mejoras)

Commit `2dce6ee`. Incluye también el frontend acumulado desde `5970c52` que ya está en main (`b41dd79`).
- Migración: `0141_quitar_flete_asignado.sql` (`615f6d9a29a0`).
- Árbol: `granja-deploy-0141`.
- Perfil: `ADR025_POST_0141`.

## Qué cambia

**Base (0141)**
- `unallocate_feed_freight(flete, compra, motivo)`: solo ADMIN, auditada como `UNALLOCATE`, con el monto, quién lo había asignado y el motivo.
  - Quita **una** asignación de flete a una compra, y ese monto vuelve a quedar libre en el flete.
  - El gasto del flete, su pago y la compra no cambian. Solo cambia el costo del alimento: `report_feed_purchase` lee las asignaciones.
- **No escribe datos.** Funciones con privilegios: 181 → **182**.

**Frontend**
- Alimento → Compras e insumos: el importe de la columna Flete abre «Flete» de la compra, con «Quitar» y un motivo opcional.
- Vincular flete:
  - aclara que el monto se reparte entre las compras tildadas, según sus kilos;
  - aclara que a un flete de una sola compra se le asigna el saldo completo;
  - avisa si una parte del flete va a quedar sin asignar.
- `ALREADY_ALLOCATED` explica cómo cambiar el monto.

**Caso que lo motivó (owner, 26/11):** al flete del 13/11 ($ 255.000, todo de la factura Biocontrol 03 + Premix NQN) se le asignaron
$ 60.000. Después de aplicar: «Quitar», y volver a vincularlo por $ 255.000.

## Ensayo 2026-11-26

- Tests:
  - unitarios 773/773;
  - SQL `quitar_flete_0141` 16/16, `insumos_varios_0138` 26/26, `alimento_0126` 31/31;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0141` sobre una copia en 0141: 242 OK / 0 MAL.
- Restauración del backup real de producción de antes de la 0140 (nivel 139): PASS. El chequeo de `POST_0139` dio 215 OK.
- Ensayo general sobre la copia `erp_t0141d` (en 0140):
  - backup local `--at 0140`;
  - restauración en nivel 140: PASS. Antes de restaurar, la base local estaba en 0141, así que también se probó que se borre la
    función nueva. `POST_0140` dio 217 OK y otros MAL 0;
  - aplicación: L1–L2, D1–D4 y P1–P4 PASS (P1 242 OK / 0 MAL);
  - `post-0141.sql`: 55 PASS. La 9593 es un dato de producción.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0140`;
  - el ensayo de restauración soporta el nivel 140: borra `unallocate_feed_freight` si el backup no la tiene, y tolera el texto
    re-escrito de la vista de la 0140 y la ACL de la secuencia de `cash_opening_count`. Copias `.bak-0140`;
  - el P2 ya no exige «nada partido», porque producción tiene facturas con varios insumos desde el 26/11;
  - el post convierte en invariantes los chequeos de «todavía no se escribió nada» de la 0138 y la 0139.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR).

1. **Owner:** `bash ~/granja-private/run-0141-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0141-apply.sh` → escribir `APLICAR 0141` → `APPLY 0141: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 2dce6ee:main`.
4. **Claude:** `post-0141.sql` (solo lectura) y verificación del bundle.
5. **Owner:** Alimento → Compras e insumos → importe del flete de la compra del 13/11 → «Quitar» → Vincular flete por $ 255.000.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0141` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 140 / 0140 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0141 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 3 / defecto del frontend | Base en 0141 | Volver al deploy anterior desde el panel de Netlify. |
