# Release 0117 — Gastos: Nuevo gasto simplificado y rectificaciones auditadas

Commit `e6c03eb` (fast-forward desde `67d05c7`: `87ae414` gastos + `e6c03eb` perfil `ADR025_POST_0117`) · migración `0117_expense_paid_supplier_rectify.sql` (sha `2fbae4f143aa`) · árbol `granja-deploy-0117` · perfil `ADR025_POST_0117`.
Crea `register_paid_supplier_purchase` (gasto con proveedor ya pagado: compra + UN pago + su imputación), `rectify_purchase_details` (nueva versión auditada de una compra), la vista `fin_purchase_audit` y el trigger `trg_purchases_allocation_cover` (ninguna versión vigente por debajo de lo imputado).
**No registra nada:** ninguna compra, pago, imputación, documento fiscal ni saldo cambia; nada se recalcula. Sin n8n, Edge Functions ni WhatsApp.

## Ventana

Una sola tanda, sin carga de datos entre el backup y la aplicación: si algo cambia, D3 frena sin escribir y hay que repetir el paso 1.

- Evitar: 07:00–08:15 (reporte MP), 11:00 (reporte de respaldo), 08–12 y 19–22 (cuentas corrientes), 12–15 (producción diaria).
- Recomendada: **16:30–18:00**, o después de las 22:00. No cargar gastos, compras, pagos ni cobros durante la ventana.
- El preflight fija el estado del 2026-11-06 (corte BNA 326, 44 conciliaciones, **25 impuestos**, 28 cargos, 2 cheques antes del corte, transferencia 9593, definers 142). Si se concilia o registra un impuesto antes del paso 1, el preflight lo marca y se actualiza el pin.

## Secuencia

Docker Desktop abierto, con el stack local en 0117 (la restauración lo usa como plantilla).

1. **Owner, en Git Bash:** `bash ~/granja-private/run-0117-backup-preflight.sh`. Backup a nivel 0116, restauración local y preflight. Pide la contraseña de la base dos veces. Debe terminar en PASS.
2. **Owner:** `bash ~/granja-private/run-0117-apply.sh`. Repite los controles, pide la contraseña y escribir `APLICAR 0117`. Debe terminar en `APPLY 0117: PASS`.
3. **Claude, enseguida:** `git push origin e6c03eb:main` (fast-forward desde `67d05c7`). Netlify publica el frontend.
4. **Claude:** confirma el bundle nuevo (`register_paid_supplier_purchase` / `rectify_purchase_details`), corre `post-0117.sql` (solo lectura) y revisa Caja → Cuentas a pagar → Nuevo gasto y Editar / Rectificar en el sitio público sin guardar nada, limpiando el service worker.
5. **Después del primer gasto pagado y la primera rectificación reales (owner):** `post-0117.sql` otra vez.

Entre 2 y 3 el frontend publicado no llama a nada de 0117 y 0117 no cambia nada de lo que usa: nada se rompe.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir la causa y repetir. |
| Paso 2, antes de `APLICAR 0117` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2, durante la aplicación | La transacción se revierte entera: sigue en 116 / 0116 | Verificar el ledger y diagnosticar. No reintentar a ciegas. |
| Paso 2, P1–P4 en FAIL tras aplicar | 0117 aplicada, nada registrado | Parar, no publicar el frontend y reportar. Corregir hacia adelante. |
| Paso 3 o build de Netlify | 0117 aplicada, frontend anterior | Reintentar. Gastos funciona como hoy. |
| Paso 4, defecto en el frontend | 0117 aplicada, frontend nuevo | Volver en Netlify al deploy anterior (`67d05c7`). La base queda como está. |

**El backup es el último recurso, con decisión explícita del owner:** restaurarlo pierde todo lo cargado después. No usarlo para deshacer 0117: no toca datos, corregir hacia adelante es más seguro.

## Controles

- Antes: `preflight-0117.sql` (ledger 116, 0117 ausente, firmas que 0117 llama, ninguna factura por debajo de lo imputado, corte BNA y sus conciliaciones, transferencia 9593, definers 142).
- Después de aplicar, dentro del script: P1 perfil `ADR025_POST_0117` · P2 dos RPC definer solo para authenticated, la función del trigger sin EXECUTE de API y el trigger habilitado, la vista security_invoker solo para authenticated y = las filas de auditoría como ADMIN, definers 145, ninguna rectificación / gasto pagado / auditoría nueva, **saldo de cada cuenta idéntico**, **huellas de compras, líneas, adjuntos, imputaciones, cuenta corriente de proveedores, gastos pendientes, vínculos MP, cheques y documentos fiscales idénticas**, transferencias, cargos, impuestos, corte y conciliaciones como antes, historial y `fin_movement_list` como antes · P3 todas las tablas sin cambios · P4 re-ejecución NO-OP.
- Después de publicar y después del primer uso real: `post-0117.sql` (cada gasto pagado = una operación, un asiento en caja o banco, una imputación completa, sin obligación pendiente; cada rectificación con versión retirada, motivo, usuario y antes / después; facturas fiscales sin cambios de importe, número ni proveedor; ninguna factura por debajo de lo imputado).

## Ensayo 2026-11-06

- Ensayo general local (clon devuelto a 0116): backup, restauración, preflight y aplicación PASS; P1 162 OK / 0 MAL; P2, P3, P4 PASS; `post-0117.sql` 16/16 (9593 es dato de producción).
- Preflight de producción en solo lectura por la CLI: 33/34 PASS; el restante (sesión read-only) solo pasa por psql, como en releases anteriores.
- Backup real de producción del 2026-11-04 (nivel 0115) restaurado aislado (PASS) + 0116 + 0117: saldos de las 4 cuentas y huellas de 20 tablas (compras, imputaciones, documentos fiscales, operaciones, asientos, conciliaciones, impuestos, cuentas corrientes, auditoría) idénticos antes y después de 0117.
- Pruebas focalizadas sobre esa copia (una transacción revertida, como ADMIN real): 19/19 PASS — gasto pagado en efectivo y por transferencia con Factura A = una operación y un asiento cada uno, réplica sin duplicar, Mercado Pago y cuentas incorrectas rechazados; gasto pendiente sin asiento y con importe bloqueado; factura real pagada (1.200.000 imputados) no baja de lo imputado ni cambia de proveedor, corrección de concepto con auditoría completa; el trigger rechaza una versión por debajo de lo imputado; factura fiscal real: importe y número rechazados, concepto corregido con su documento intacto; todos los documentos fiscales e imputaciones existentes idénticos byte a byte; gasto pagado sin proveedor y gasto vinculado a MP con importe / fecha bloqueados; alta de factura nueva por `register_purchase` (camino de Compras / WhatsApp) no bloqueada.
- Dato real: 5 de las 6 facturas de proveedor vigentes no tienen concepto; para rectificarlas el formulario exige escribir uno (regla de 0117, el botón no se habilita sin concepto).
