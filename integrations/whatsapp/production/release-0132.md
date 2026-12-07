# Release 0132 — Todas las operaciones sin el par interno de Mercado Pago (erp-mejoras)

Commit `c688b8a` (fast-forward desde `90ed5af`) · migración `0132_operaciones_sin_par_mp.sql` (`891cc12ad227`) · árbol
`granja-deploy-0132` · perfil `ADR025_POST_0132`.

- **Problema (owner 2026-11-18):** al clasificar una salida de Mercado Pago, el historial (Caja → Todas las operaciones) mostraba,
  además del gasto, el egreso provisorio «pendiente de clasificar» y su anulación «salida clasificada» (ingreso). Es contabilidad
  interna de ADR-021 que se compensa a cero: parecía un movimiento repetido.
- **0132:** `fin_operation_list` (mismo nombre, firma, dueño y permisos; cuerpo de 0127 + un filtro) deja afuera ese par **solo
  cuando la salida ya está clasificada**. Queda el movimiento real (gasto, pago a proveedor, retiro o transferencia) y su impuesto.
  Una salida todavía sin clasificar sigue en la lista (se clasifica desde la celda).
- **Conceptos cortos (owner: «abreviá los conceptos; "Cobro Mercado Pago" no me dice nada»):** un ingreso de Mercado Pago dice qué
  es — «Rendimiento MP» (122 en producción), «Transferencia recibida MP» (527), «Cobro con tarjeta MP» (56), «Cobro MP» (3.594: pagos
  con dinero en cuenta; MP no da más que el pagador, que no se muestra — 0097) — más su cliente cuando está asignado; una salida a
  clasificar dice «Salida MP sin clasificar» (su número viaja en la clave nueva `mp_source_id` y sigue buscable); el impuesto
  «Imp. débitos y créditos MP»; los demás motivos internos pierden «Owner …:», «Meta X:», lo que sigue a « — » y el paréntesis final.
- **No escribe nada.** El libro no cambia (sigue siendo append-only): ningún saldo, total ni importe se mueve, porque cada par suma
  cero (10 pares en producción al 2026-11-18, todos en cero).
- **Frontend** (desde `90ed5af`; el push lleva también `b49fc3a`: Caja → solapa Análisis con el flujo de caja, Etiqueta antes de Acciones, tabla compacta a todo el ancho): la celda «¿Qué fue?» toma el número de la salida de `mp_source_id` (y si no está, del concepto
  viejo): publicar **después** del paso 2.

## Ensayo 2026-11-18

- Copia local real: `operaciones_sin_par_mp_0132` 12/12 (las 9 salidas clasificadas de la copia sin su par; ningún «Cobro Mercado Pago» ni referencia interna en los conceptos; las sin clasificar
  siguen con «Salida MP sin clasificar» y su número en mp_source_id; identidad y permisos iguales); unit 728/728; visto en el navegador local.
- Ensayo general (clon sintético en 0131): backup, restauración (POST_0131 191 OK; otros MAL 0), preflight 28/28, POST_0131 210 OK /
  0 MAL, aplicación P1 212 OK / 0 MAL, P2–P4 PASS (P2 espera ahora el total de Todas las operaciones = operaciones − 2 × pares
  clasificados + pendientes: 65 en el clon), `post-0132.sql` todo PASS (9593 es dato de producción).

Funciones con privilegios: 175 (sin cambios).

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0132-backup-preflight.sh` → PASS (backup a nivel 0131, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0132-apply.sh` → escribir `APLICAR 0132` → `APPLY 0132: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin b49fc3a:main` ;
   **Claude:** corre `post-0132.sql` (solo lectura).

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0132` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 131 / 0131 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0132 aplicada, nada escrito | Reportar; corregir hacia adelante. |
