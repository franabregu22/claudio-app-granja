# Release 0147 — Revertir el pago de una cuota

Datos:
- Migración: `0147_revertir_pago_de_cuota.sql` (`985a8ac8feaa`).
- Commit `4ac1552` (erp-mejoras).
- Árbol: `granja-deploy-0147`.
- Perfil: `ADR025_POST_0147`.

## Qué pasó (owner 2026-12-03)

La cuota del «Plan de pago canon de riego» del 27/11 ($ 107.845,97) se registró desde BNA, pero se pagó desde Caja chica. «Revertir pago» rechazaba el pago de una cuota (`PAYMENT_IN_PLAN`) y la pantalla mostraba el mensaje genérico.

## Qué cambia

- **`reverse_expense_payment`** (recreada desde la 0130, sin el rechazo):
  - el pago de una cuota se revierte como cualquier pago de un gasto pendiente;
  - la plata vuelve a su cuenta en la fecha del pago y la cuota vuelve a quedar pendiente;
  - los demás controles no cambian: factura de proveedor, Mercado Pago, conciliado con el banco, período cerrado.
- **`payment_plan_item_covered`** (recreada desde la 0123): un pago revertido deja de cubrir su cuota. Es la misma regla que usa `expense_payable_paid` desde la 0130.
- **Cambiar la fecha de pago (0144)**: funciona también para una cuota.
- **Impacto en la base:** no escribe datos, no crea objetos y las funciones con privilegios siguen en 186.
- **Frontend (push después de aplicar):** mensajes en castellano para cada motivo por el que no se puede revertir. `BANK_MATCHED` ahora dice «movimiento» en lugar de «cobro».

## Ensayo 2026-12-03

- **Test SQL `revertir_cuota_0147`:** 18/18. Cubre:
  - revertir el pago de una cuota;
  - que la cuota vuelva a pendiente;
  - pagarla de nuevo desde Caja chica sin que cuente dos veces;
  - cambiar la fecha de pago de una cuota.
- **Tests SQL que ya existían, con la 0147 aplicada:** sin cambios.
  - 0130: 21/21
  - planes de pago: 41/41
  - fecha de pago 0144: 27/27
  - endoso: 23/23
  - anulación: 31/31
- **Unit:** 824/824. TypeScript y oxlint: PASS.
- **Ensayo general sobre `erp_t0147g`:**
  - backup `--at 0146`;
  - restauración en nivel 146: PASS. `ADR025_POST_0146` dio 240 OK, con otros MAL en 0 una vez que las vistas de la 0146 se agregaron a los «deparsed-text pins»;
  - aplicación: L1, L2, D1–D4 y P1–P4 PASS (P1 269 OK / 0 MAL, P3 sin cambios, P4 NO-OP).
- **`post-0147.sql`:** 67 PASS. La transferencia 9593 da UNKNOWN en local porque es un dato solo de producción.
- **Cambios en las herramientas de la release:**
  - `backup-pre-0101` acepta `--at 0146`;
  - el ensayo de restauración soporta el nivel 146;
  - copias `.bak-0146`.

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0147-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0147-apply.sh` → escribir `APLICAR 0147` → `APPLY 0147: PASS`.
3. **Owner:** `bash ~/granja-private/run-0147-post.sh` → PASS.
4. **Owner:** push `4ac1552:main`.
5. **Owner:** corregir la cuota del canon de riego.
   - En Caja → Todas las operaciones, fila «Plan de pago canon de riego» del 27/11: «Revertir pago». La plata vuelve a BNA y la cuota queda pendiente.
   - Después, «Pagar cuota» (Cuentas a pagar) o «Registrar pago», desde **Caja chica**, con fecha **27/11**.
   - Recién después, fijar el saldo inicial de Caja chica al 30/11.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 146 / 0146 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0147 aplicada, nada escrito | Reportar; corregir hacia adelante. |
