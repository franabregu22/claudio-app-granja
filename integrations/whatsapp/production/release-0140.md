# Release 0140 — Corte de clasificación Mercado Pago (01/12/2026) y saldo inicial de caja por conteo (erp-mejoras)

Commit `5970c52`. Incluye también `334a0ee` (sin la tarjeta «Entradas sin vincular»).
- Migración: `0140_corte_mp_y_saldo_inicial_caja.sql` (`af46424168ca`).
- Árbol: `granja-deploy-0140`.
- Perfil: `ADR025_POST_0140`.

## Qué cambia

**Base (0140)**
- **Corte de clasificación Mercado Pago:** `corte_clasificacion_mp()` = 01/12/2026. Lo pendiente de antes del corte queda cerrado sin
  detalle:
  - sigue en el saldo y fuera de resultados;
  - sale de la bandeja y de los avisos;
  - el cierre de mes ya no lo cuenta;
  - en la lista se lee «Salida MP sin detalle (antes del corte)».
- **Saldo inicial de caja por conteo:**
  - `cash_opening_count`, más `register_cash_opening` (ADMIN, auditado, una vez por caja) y `fin_account_balance_on`;
  - la diferencia entre lo contado y el ERP se registra como «Saldo inicial (conteo de caja)», fuera de resultados.
- **No escribe datos.** Funciones con privilegios: 180 → **181**.

**Frontend**
- Resultados: «Faltan clasificar N salidas de Mercado Pago: no aparecen en este estado de resultados · Clasificalas en Caja ›», más una
  nota sobre las salidas cerradas por el corte.
- Caja: en la tarjeta de la caja de efectivo, «Registrar conteo (saldo inicial)».
- Por resolver sin la tarjeta «Entradas sin vincular».

## Ensayo 2026-11-25

- Tests:
  - unitarios 766/766;
  - SQL `corte_mp_caja_0140`: 97 PASS. Fallan B-7, B-14 y B-14b por datos viejos de la base local, igual que en los tests 0111 y 0139;
  - con 0140 aplicada: `operaciones_sin_par_mp_0132` 12/12 (el test adelanta el corte antes de sus datos), `redondeo_mp_0139` 76 PASS
    con las mismas 3 fallas, `filtro_comprobante_0137` 9/9, más alimento, Factura A, gastos y proveedores;
  - TypeScript y oxlint sin errores.
- Perfil `ADR025_POST_0140` sobre una copia en 0140: 241 OK / 0 MAL.
- Ensayo general (copia en 0139, `erp_t0140d`):
  - restauración PASS (POST_0139 215 OK; otros MAL 0);
  - preflight 28/28;
  - aplicación: P1 240 OK / 0 MAL, P2–P4 PASS;
  - `post-0140.sql`: 53 PASS (la 9593 es un dato de producción).
- Cambio en las herramientas de la release: el ensayo de restauración tolera el texto re-escrito de las vistas de la 0139.

## Secuencia (ventana sin carga de datos; orden: base → frontend)

**Ojo (D3):** el reintento del reporte de Mercado Pago escribe a las 08:00 y a las 11:00 (hora AR).

1. **Owner:** `bash ~/granja-private/run-0140-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0140-apply.sh` → escribir `APLICAR 0140` → `APPLY 0140: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" -c pack.threads=1 -c pack.windowMemory=32m push origin 5970c52:main`.
4. **Claude:** `post-0140.sql` (solo lectura) y verificación del bundle.

**Después**
- 30/11/2026 a última hora: contar el efectivo.
- Con todo el efectivo de noviembre ya cargado: Caja → Movimientos → tarjeta de la caja → «Registrar conteo (saldo inicial)», con fecha
  30/11.
- El corte de Mercado Pago no requiere ninguna acción.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0140` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 139 / 0139 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0140 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 3 / defecto del frontend | Base en 0140 | Volver al deploy anterior desde el panel de Netlify. |
