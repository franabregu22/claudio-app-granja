# Release 0130 — Revertir pago de gastos sin proveedor + Todas las operaciones (alimento-balanceado-v1)

Commit `be2bcf0` (fast-forward desde `88d1689`) · migración `0130_gastos_revertir_pago.sql` (`ead740857618`) · árbol `granja-deploy-0130` ·
perfil `ADR025_POST_0130`.

- **0130** «Revertir pago» de un gasto **sin proveedor** pagado en efectivo o banco: el gasto vuelve a «pendiente de pago» y el
  dinero vuelve a la cuenta con la fecha del pago (movimiento «Reversión de pago», auditado). Cubre el gasto pagado al cargarlo
  (como «alambre») y el pago posterior de un gasto pendiente. Mercado Pago y facturas de proveedores: no (quedan en su circuito).
  El flujo de caja descuenta la reversión en la misma categoría. Resultados no cambian (el gasto sigue).
- **Frontend** (desde `88d1689`): Flujo de caja plegado; filtros por columna tipo Excel; edición en la celda (Fecha, Concepto,
  Categoría / Subcategoría, Naturaleza, Etiqueta, Importe) con historial; egresos de Mercado Pago clasificados desde la celda;
  sin desplegable por fila (Acciones: pagar, factura, historial, revertir pago, «⋯» detalle completo); fuera el flete viejo.

**La migración no registra nada.** Una tabla nueva (vacía), una función nueva con privilegios (168).

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0130-backup-preflight.sh` → PASS (backup a nivel 0129, restauración local, preflight).
2. **Owner:** `bash ~/granja-private/run-0130-apply.sh` → escribir `APLICAR 0130` → `APPLY 0130: PASS`.
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 4ba0375:main`; **Claude:** confirma el bundle y corre
   `post-0130.sql` (solo lectura).

Publicar el frontend **después** del paso 2 (lee la tabla nueva).

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 antes de `APLICAR 0130` | Producción intacta | Si D3 detectó cambios, repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 129 / 0129 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0130 aplicada, nada registrado | No publicar; reportar; corregir hacia adelante. |
| Paso 3 | 0130 aplicada, frontend anterior | Reintentar. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `88d1689`. |

## Ensayo 2026-11-17

- Copia real local: `gastos_revertir_pago_0130` 21/21 (transacción revertida); tests de gastos / flujo / cheques / etiquetas sin
  cambios; unit 704/704; tipos 0 errores (tsconfig.app.json); probado en el navegador local sin escribir.
- Ensayo general local (clon sintético en 0129): backup, restauración (POST_0129 182 OK; tolerados 10 textos reescritos y 7 ACL
  literales; otros MAL 0 — se sumó el bloque de borrado de los objetos 0130), preflight 28/28, POST_0129 previo 199 OK / 0 MAL y
  aplicación PASS; P1 203 OK / 0 MAL; P2–P4 PASS; `post-0130.sql` todo PASS (9593 es dato de producción).
