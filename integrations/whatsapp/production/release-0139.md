# Release 0139 — Redondeo en la vinculación Mercado Pago, Nº de cheque en su débito, nombre del insumo (erp-mejoras)

Commit `edbaba6`. Incluye además los commits de pantalla ya publicados o por publicar: `1dc2007` (repartir cheques al centavo), entre
otros.
- Migración: `0139_redondeo_mp_cheque_insumo.sql` (`72749a4d276f`).
- Árbol: `granja-deploy-0139`.
- Perfil: `ADR025_POST_0139`.

## Qué cambia

**Base (0139)**
- **Redondeo de hasta $1 entre un gasto pagado con Mercado Pago y su pago** (owner 2026-11-25):
  - un gasto cargado como pagado con Mercado Pago y su salida real son el mismo pago si difieren en hasta $1;
  - la vinculación registra lo que pagó el movimiento;
  - la diferencia queda como redondeo (`purchase_mp_settlement.rounding`) y entra en el estado de resultados dentro del mismo gasto, con
    su misma categoría.
- **Nº de cheque en su débito:** en Todas las operaciones el débito de un cheque o eCheq pagado por un gasto se lee «eCheq 035 · <gasto>»
  (backlog #6).
- **Nombre del insumo:** al renombrar una subcategoría de insumo se renombra su ingrediente (backlog #2).
- **No escribe datos.** Funciones con privilegios: **180** (sin cambio).

**Frontend**
- «Vincular con salida ›» y «Vincular con gasto ›» en las dos filas del par, con la diferencia de redondeo a la vista.
- Aviso «Por revisar» arriba de la lista, con «Resolver ›».

## Ensayo 2026-11-25

- Tests:
  - unitarios 762/762;
  - SQL `redondeo_mp_0139`: 76 PASS. Fallan B-7, B-14 y B-14b, que también fallan en el test 0111 sin la 0139 por datos viejos de la
    base local;
  - con 0139 aplicada: `alimento_0126` 31/31, `insumos_varios_0138` 26/26, `filtro_comprobante_0137` 9/9,
    `operaciones_sin_par_mp_0132` 12/12, `retiro_socio_0133` 16/16, `factura_a_0135` 29/29, `fin_payables_supplier_link` 67/67,
    `gastos_revertir_pago_0130` 21/21, `fin_expense_annul` 31/31;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0139` sobre una copia en 0139: 237 OK / 0 MAL (con control de despliegue).
- Ensayo general (copia en 0138, `erp_t0139d`):
  - restauración PASS: POST_0138 212 OK; otros MAL 0;
  - preflight 28/28;
  - aplicación: P1 236 OK / 0 MAL, P2–P4 PASS;
  - `post-0139.sql`: 50 PASS (la 9593 es un dato de producción).
- Cambios en las herramientas de la release:
  - el ensayo de restauración tolera el permiso «solo el dueño» de la secuencia de `feed_purchase_part`, que vuelve como NULL;
  - la huella de `purchase_mp_settlement` en el apply deja afuera la columna nueva.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR). El paso 1 no tiene que cruzar esos
horarios.

1. **Owner:** `bash ~/granja-private/run-0139-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0139-apply.sh` → escribir `APLICAR 0139` → `APPLY 0139: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin edbaba6:main`.
4. **Claude:** `post-0139.sql` (solo lectura) y verificación del bundle publicado.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0139` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 138 / 0138 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0139 aplicada, nada escrito | Reportar; corregir hacia adelante (sin redondeos registrados, las vinculaciones exactas siguen igual). |
| Paso 3 / defecto del frontend | Base en 0139 | Volver al deploy anterior desde el panel de Netlify. |
