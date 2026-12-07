# Release 0137 — Filtro «Factura / comprobante» en Todas las operaciones + mejoras de Caja y Fiscal (erp-mejoras)

Commit `32d3745` (después de `3e9a287`) · migración `0137_filtro_comprobante_operaciones.sql` (`ef985654cf6c`) · árbol `granja-deploy-0137` ·
perfil `ADR025_POST_0137`.

- **0137** (base): `fin_operation_list` recreada con `p_comprobante` ('CON' | 'SIN'): filtro del servidor como el de Etiqueta (total,
  importe y páginas lo siguen). Un gasto tiene comprobante si su versión vigente o la original tiene número de factura o un archivo
  (`purchase_attachment` — ERP y WhatsApp — o `document_link` PURCHASE). La identidad pasa de 18 a 19 argumentos (la vieja se borra);
  mismos permisos. **No escribe datos.** Funciones con privilegios **179** (sin cambio).
- **Frontend:** columna «Factura / comprobante» (número + archivos) con su filtro; los filtros de la lista se conservan al cambiar de
  solapa o sección; Cuentas a pagar sin «Ver también» (Proveedores y Cheques emitidos son tarjetas); un proveedor con cheques propios por
  debitar figura con deuda; cuotas de obligaciones fiscales con decimales, repartir el total o sumar las cuotas.
- El frontend nuevo manda `p_comprobante` solo al elegir el filtro: la lista sigue andando contra una base en 0136.

## Ensayo 2026-11-24

- Tests: unitarios 751/751, SQL `filtro_comprobante_0137` 9/9, `gastos_etiquetas_0127` 20/20, `operaciones_sin_par_mp_0132` 12/12,
  `retiro_socio_0133` 16/16, `factura_a_0135` 29/29 sobre 0137; TypeScript y oxlint sin errores.
- Ensayo general (copia en 0136, `erp_t0136d`): restauración PASS (POST_0136 207 OK; otros MAL 0), preflight 28/28, aplicación P1 228 OK /
  0 MAL, P2–P4 PASS, `post-0137.sql` 42 PASS (9593 es dato de producción). Queda `erp_t0137d` en 0137.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

1. **Owner:** `bash ~/granja-private/run-0137-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0137-apply.sh` → escribir `APLICAR 0137` → `APPLY 0137: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 32d3745:main`.
4. **Claude:** `post-0137.sql` (solo lectura) y verifica el bundle publicado.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0137` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 136 / 0136 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0137 aplicada, nada escrito | Reportar; corregir hacia adelante (el frontend actual llama a la función sin `p_comprobante` y sigue andando). |
| Paso 3 / defecto del frontend | Base en 0137 | Volver al deploy anterior desde el panel de Netlify. |

## Aplicación 2026-11-24

- Paso 1: primer intento STOP en D3 (`fin_mp_report_schedule_log` escrito por el reintento automático del reporte MP de las 11:00); repetido
  11:06 → PASS.
- Paso 2 (11:11): P1 PASS (228 OK / 0 MAL), P3 PASS, P4 PASS (NO-OP). **P2 FAIL por el control, no por la base:** el total de Todas las
  operaciones coincidió (9827 = esperado); la cuenta de «pendientes» esperaba 6 porque sumaba el gasto de Mercado Pago por vincular
  (1 en producción), que la lista muestra como «Pagado» (0120). Saldos, huellas, totales y auditoría idénticos; filtro CON 10 / SIN 33 en
  0,5 s. Corregido en `apply-0137.sh` (`PEND0 − MPLINK`; copia `.bak-p2`) para las próximas.
- `post-0137.sql` en producción (lectura): 43/43 PASS (pendientes 2 + 3 + MP por vincular 1).
