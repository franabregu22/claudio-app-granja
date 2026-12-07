# Release 0136 — Factura A en un pedido ya entregado (erp-mejoras)

Commit `ebe0f70` (después de `52debe2`) · migración `0136_factura_a_pedido_entregado.sql` (`fc54bbe59b0b`) · árbol `granja-deploy-0136` ·
perfil `ADR025_POST_0136`.

- **0136** (base): `set_order_invoice_a(p_order_id, p_factura_a, p_reason)` — DEFINER, ADMIN, motivo obligatorio, pedido entregado con
  su período abierto. Tildar: exige CUIT del cliente, registra la Factura A emitida (como `deliver_order`); destildar: solo si la factura no
  tiene número (si ya se emitió en ARCA → nota de crédito en Fiscal), la borra y la guarda completa en la auditoría. La cuenta corriente se
  re-asienta como en una rectificación (REVERSAL + SALE_DELIVERY en la fecha de entrega). **No escribe datos.** Funciones con privilegios
  178 → **179**.
- **Frontend:** en la corrección de un pedido entregado la casilla «Factura A» queda habilitada; primero se guardan las líneas (si
  cambiaron) y después la casilla, así el IVA se calcula sobre el precio corregido.

## Ensayo 2026-11-20

- Tests: unitarios 746/746, SQL `factura_a_entregado_0136` 16/16 y `factura_a_0135` 29/29 sobre 0136, TypeScript y oxlint sin errores.
- Ensayo general (copia en 0135, `erp_t0135d`): restauración PASS (POST_0135 205 OK; otros MAL 0), preflight 28/28, aplicación P1 226 OK /
  0 MAL, P2–P4 PASS, `post-0136.sql` 41 PASS (9593 es dato de producción). Queda `erp_t0136d` en 0136.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

1. **Owner:** `bash ~/granja-private/run-0136-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0136-apply.sh` → escribir `APLICAR 0136` → `APPLY 0136: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin ebe0f70:main`.
4. **Claude:** `post-0136.sql` (solo lectura) y verifica el bundle publicado.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0136` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 135 / 0135 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0136 aplicada, nada escrito | Reportar; corregir hacia adelante (0136 solo agrega una función que el frontend actual no usa). |
| Paso 3 / defecto del frontend | Base en 0136 | Volver al deploy anterior desde el panel de Netlify. |
