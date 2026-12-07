# Release 0135 — Factura A en pedidos + impuesto débitos y créditos de Mercado Pago (erp-mejoras)

Commit `52debe2` (después de `afd87a7`, el bot V2.1 ya publicado en n8n) · migración `0135_factura_a_y_debcred_mp.sql` (`754ef72d3a2d`) · árbol
`granja-deploy-0135` · perfil `ADR025_POST_0135`.

- **0135** (base, decisiones del owner 2026-11-20):
  - **Factura A:** `pedidos.factura_a` (por defecto falso) y `fiscal_document.pedido_id` (+ CHECK + 2 índices únicos).
  - **Entrega (`deliver_order`):** con Factura A exige CUIT del cliente (11 dígitos); el cliente debe neto + IVA 21 %; se registra la
    Factura A emitida (INVOICE_A / DEBITO + IVA débito).
  - **Corrección (`rectify_delivered_order`):** recalcula el IVA y la factura.
  - **`set_sale_invoice_number`** (nueva, DEFINER): el número de la factura, auditado.
  - **`tax_is_debcred_mp`:** el impuesto de una entrada de Mercado Pago que es exactamente el 0,6 %; `fin_operation_list` lo nombra
    «Imp. débitos y créditos MP» y `report_bank_tax_period` lo suma (junto con el de las salidas MP).
  - **No escribe datos.** Funciones con privilegios 177 → **178**.
- **Frontend:** casilla «Factura A» en el pedido (neto / IVA 21 % / total; número de factura en la lista de entregados); Caja → Pendientes
  de clasificar como bandeja (una tarjeta por pago, «¿Qué fue este pago?», vincular el gasto ya cargado con un clic, más recientes primero);
  el gasto de Mercado Pago que espera su movimiento se edita en la tabla (no fecha ni importe).

## Ensayo 2026-11-20

- Tests: unitarios 744/744, SQL `factura_a_0135` 29/29 (+ `retiro_socio_0133` 16/16 sobre 0135), TypeScript y oxlint sin errores.
- Ensayo general (copia en 0134, `erp_t0134d`): restauración PASS (POST_0134 199 OK; otros MAL 0), preflight 29/29,
  aplicación P1 224 OK / 0 MAL, P2–P4 PASS, `post-0135.sql` 40 PASS (9593 es dato de producción). Queda `erp_t0135d` en 0135.

## Secuencia (ventana sin carga de datos; orden obligatorio: base → frontend)

1. **Owner:** `bash ~/granja-private/run-0135-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0135-apply.sh` → escribir `APLICAR 0135` → `APPLY 0135: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 52debe2:main` (Netlify publica el frontend).
4. **Claude:** `post-0135.sql` (solo lectura) y verifica el bundle publicado.
5. **Owner:** cargar el CUIT de los clientes a los que se les hace Factura A (Admin → Clientes). Hoy ninguno tiene CUIT.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0135` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 134 / 0134 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0135 aplicada, nada escrito | Reportar; corregir hacia adelante (0135 es aditiva: el frontend actual no usa las columnas nuevas). |
| Paso 3 / defecto del frontend | Base en 0135 | Volver al deploy anterior desde el panel de Netlify (la 0135 sigue siendo compatible con el frontend anterior). |
