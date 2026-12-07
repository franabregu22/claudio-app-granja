# Release 0142 — Anular un gasto que espera su movimiento de Mercado Pago (erp-mejoras)

Commit `4d2b796`.
- Migración: `0142_anular_gasto_esperando_mp.sql` (`74404160901b`).
- Árbol: `granja-deploy-0142`.
- Perfil: `ADR025_POST_0142`.

## Qué cambia

**Caso que lo motivó:** el Gasoil del 17/11 quedó cargado dos veces.
- 18/11: la salida de Mercado Pago de $ 93.027,00 se clasificó en Caja como gasto.
- 20/11: la misma factura entró por WhatsApp como «pagado con Mercado Pago» ($ 93.026,93).
- El gasto del 20/11 espera un movimiento que ya está usado, y `annul_expense` no permitía anularlo.

**Base (0142)**
- `annul_expense` (re-creada desde la 0124): un gasto pagado con Mercado Pago **sin** movimiento vinculado se puede anular. Si ya está
  vinculado, sigue pagado. La auditoría guarda `mp_pending`.
- `fin_purchase_mp_link` (0139) y `fin_operation_list` (0140) re-creadas: un gasto anulado ya no espera su movimiento.
- Trigger `trg_pms_annulled_guard`: un gasto anulado nunca se vincula a un movimiento.
- La fila del vínculo se conserva como historial. **No escribe datos.** Funciones con privilegios: 182, sin cambios.

**Frontend**
- Todas las operaciones → «Por revisar» muestra cada gasto que espera su movimiento y no tiene ninguna salida que coincida, con dos
  acciones: «Ver» y «Anular (duplicado)» (motivo opcional).

## Ensayo 2026-11-26

- Tests:
  - unitarios 774/774;
  - SQL `anular_esperando_mp_0142` 10/10;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0142`: 246 OK / 0 MAL.
- Ensayo general sobre la copia `erp_t0142d` (en 0141):
  - backup local `--at 0141`;
  - restauración en nivel 141: PASS. Antes de restaurar, la base local estaba en 0142, así que también se probó que se borre el guard.
    `POST_0141` dio 219 OK y otros MAL 0;
  - aplicación: L1–L2, D1–D4 y P1–P4 PASS (P1 246 OK / 0 MAL);
  - `post-0142.sql`: 57 PASS. La 9593 es un dato de producción.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0141`;
  - el ensayo de restauración soporta el nivel 141 (borra el guard si el backup no lo tiene) y tolera el texto re-escrito de
    `fin_purchase_mp_link`. Copias `.bak-0141`;
  - el P2 excluye de los pendientes de Mercado Pago a los gastos anulados.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR).

1. **Owner:** `bash ~/granja-private/run-0142-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0142-apply.sh` → escribir `APLICAR 0142` → `APPLY 0142: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 4d2b796:main`.
4. **Claude:** `post-0142.sql` (solo lectura) y verificación del bundle.
5. **Owner:** Caja → Todas las operaciones → «Por revisar» → Gasoil 17/11 $ 93.026,93 → «Anular (duplicado)».

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0142` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 141 / 0141 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0142 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 3 / defecto del frontend | Base en 0142 | Volver al deploy anterior desde el panel de Netlify. |
