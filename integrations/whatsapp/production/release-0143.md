# Release 0143 — Facturar los cobros de Mercado Pago (erp-mejoras)

Commit `1e4c118`.
- Migración: `0143_facturar_cobros_mp.sql` (`d7309c11948f`).
- Árbol: `granja-deploy-0143`.
- Perfil: `ADR025_POST_0143`.

## Qué cambia

**Base (0143)**
- `mp_cobro`: los cobros que hay que facturar. Son los cobros y las transferencias recibidas en Mercado Pago, con signo (una devolución
  resta), menos lo reclasificado como transferencia propia.
- `report_mp_facturar_dia` y `report_mp_facturar_mes`, solo ADMIN, con estas columnas:
  - cobrado;
  - facturado con Factura B a consumidor final, por fecha de factura;
  - por mes, lo cobrado a clientes con Factura A ese mes: por cliente, lo menor entre lo asignado y sus Facturas A;
  - pendiente.
- `pnl_line_item` (re-creada desde la 0139): el IVA de cada Factura B emitida sale de `VENTAS_NETAS` en la fecha de la factura.
- `attach_fiscal_document_file`: adjunta el PDF o la foto de un comprobante fiscal subido desde el ERP.
- **No escribe datos.** Funciones con privilegios: 182 → **183**.

**Frontend**
- Fiscal → «Cobros MP a facturar»: por mes y por día, con los botones «Facturar el mes» y «Facturar».
- «Registrar Factura B (consumidor final)»:
  - se carga el total con IVA; el neto es total ÷ 1,21;
  - el cliente «Consumidor final» se crea con la primera factura.
- «Adjuntar PDF» en cada factura de venta.
- Resultados: el renglón informativo «Anticipo de Ganancias (imp. débitos y créditos)».

## Ensayo 2026-11-26

- Tests:
  - unitarios 792/792;
  - SQL `facturar_cobros_mp_0143` 9/9;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0143`: 249 OK / 0 MAL.
- Ensayo general sobre la copia `erp_t0143d` (en 0142):
  - backup local `--at 0142`;
  - restauración en nivel 142: PASS. Antes de restaurar, la base local estaba en 0143. `POST_0142` dio 223 OK y otros MAL 0;
  - aplicación: L1–L2, D1–D4 y P1–P4 PASS (P1 249 OK / 0 MAL);
  - `post-0143.sql`: 58 PASS. La 9593 es un dato de producción.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0142`;
  - el ensayo de restauración soporta el nivel 142: borra las tres vistas y la función si el backup no las tiene. Copias `.bak-0142`.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR).

1. **Owner:** `bash ~/granja-private/run-0143-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0143-apply.sh` → escribir `APLICAR 0143` → `APPLY 0143: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 1e4c118:main`.
4. **Claude:** `post-0143.sql` (solo lectura) y verificación del bundle.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0143` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 142 / 0142 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0143 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 3 / defecto del frontend | Base en 0143 | Volver al deploy anterior desde el panel de Netlify. |

## Aplicación 2026-11-26

1. **Primer intento (15:54):** STOP en D3. Se cargó producción diaria entre el backup y el apply, así que no se aplicó nada. Se
   repitieron el backup y el preflight.
2. **Segundo intento (16:12):** la 0143 quedó aplicada. P1, P3 y P4 dieron PASS; **P2 dio FAIL por una fila de Todas las operaciones**
   (9851 contra 9852 esperadas).
   - **Causa:** el control contaba los gastos «esperando su movimiento de Mercado Pago» con la regla anterior a la 0142, e incluía el
     Gasoil del 17/11 que el owner anuló ese mismo día.
   - La lista lo excluye desde la 0142, que es el comportamiento pedido. La base está bien.
   - Con la regla corregida: 9 pendientes, 9851 filas.
3. **`post-0143.sql` en producción:** dio 58 PASS y 1 FAIL con la misma causa. El control exigía que un gasto anulado no tuviera ningún
   vínculo con Mercado Pago, y desde la 0142 el vínculo se conserva como historial; lo que no puede tener es un movimiento vinculado.
4. **Corrección de las herramientas:**
   - en `apply-0143.sh`, el pendiente de Mercado Pago excluye los gastos anulados;
   - en `post-0143.sql`, el control de anulados mira el movimiento vinculado (la settlement), no el vínculo;
   - copias `.bak-p2` y `.bak-ann`.
5. **Resultado:** `post-0143.sql` corregido en producción, **59/59 PASS**. Las próximas releases parten de estas versiones.
