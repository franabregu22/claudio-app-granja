# Release 0144 — Fecha de pago editable + Todas las operaciones por fecha del gasto e insumo (erp-mejoras)

Commits:
- `303f52f`: migración 0144 y su frontend. Es el árbol de despliegue.
- `e6aa25e`: Factura A en Pedidos y en la cuenta corriente del cliente (backlog #3). Es solo frontend y es el commit que se publica.

Datos de la migración:
- Migración: `0144_fecha_pago_y_operaciones.sql` (`a2c6069797a4`).
- Árbol: `granja-deploy-0144`.
- Perfil: `ADR025_POST_0144`.

## Qué cambia

**Base (0144)**
- `change_expense_payment_date`: cambia la fecha de un pago de gasto hecho desde el ERP en efectivo o por transferencia.
  - El libro de movimientos es solo de agregar, así que en una sola transacción revierte el pago en su fecha original (`reverse_expense_payment`, 0130) y lo vuelve a pagar en la fecha nueva, desde la misma cuenta.
  - Rige todo lo de «Revertir pago»: no se puede en facturas de proveedor, en Mercado Pago, en pagos conciliados con el extracto ni en pagos dentro de un plan de pagos, y los meses tienen que estar abiertos.
  - La fecha nueva no puede ser posterior a hoy.
- `expense_payment_date_change`: registro inmutable de cada cambio. Además queda una fila `CHANGE_PAYMENT_DATE` en la auditoría.
- `fin_operation_list` (re-creada desde la 0142):
  - el pago reemplazado y su reversión no aparecen como filas;
  - cada fila trae `expense_date`;
  - Desde / Hasta y el orden usan la fecha del gasto (backlog #8);
  - el filtro de Subcategoría / Categoría encuentra una factura con varios insumos por cualquiera de ellos (backlog #7).
- **No escribe datos.** Funciones con privilegios: 183 → **184** (sin contar `rls_auto_enable`).

**Frontend**
- «Fecha pago» se edita con doble clic en las mismas filas donde se puede usar «Revertir pago», si no están conciliadas.
- «Fecha gasto» sale de la fila (`expense_date`).
- Pedidos y saldos de clientes muestran la Factura A con número, PDF y «Adjuntar PDF».

## Ensayo 2026-11-30

- Tests:
  - unitarios 798/798;
  - SQL `fecha_pago_0144` 25/25;
  - SQL relacionados: `anular_esperando_mp_0142` 10/10, `filtro_comprobante_0137` 9/9, `insumos_varios_0138` 26/26, `quitar_flete_0141` 16/16;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0144`: 255 OK / 0 MAL sobre `erp_t0144d`, copia de producción en 0143.
- Ensayo general sobre `erp_t0144d` en 0143:
  - backup local `--at 0143`;
  - restauración en nivel 143: PASS (`ADR025_POST_0143` 225 OK, otros MAL 0);
  - aplicación: L1, L2, D1–D4 y P1–P4 PASS. P1 dio 255 OK / 0 MAL y P3 mostró la tabla nueva vacía;
  - `post-0144.sql`: 61 PASS. La 9593 es un dato de producción.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0143`;
  - el ensayo de restauración soporta el nivel 143: borra la tabla y la función 0144 si el backup no las tiene, y tolera el texto re-deparseado de las vistas 0143;
  - copias `.bak-0143`.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR).

1. **Owner:** `bash ~/granja-private/run-0144-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0144-apply.sh` → escribir `APLICAR 0144` → `APPLY 0144: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin e6aa25e:main`.
4. **Claude:** `post-0144.sql` (solo lectura) y verificación del bundle.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0144` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 143 / 0143 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0144 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 3 / defecto del frontend | Base en 0144 | Volver al deploy anterior desde el panel de Netlify. |
