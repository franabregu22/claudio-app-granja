# Release 0133 — Retiro de socios: socio desde la tabla, alta desde «Nuevo gasto», anular retiro (erp-mejoras)

Commit `8dfdc47` (fast-forward desde `b49fc3a`) · migración `0133_retiro_socio_desde_tabla.sql` (`2ff7988b107e`) · árbol
`granja-deploy-0133` · perfil `ADR025_POST_0133`.

- **0133** (base): `set_withdrawal_socio` (ADMIN, auditada, período abierto; las devoluciones del retiro toman el mismo socio) y
  `fin_operation_list` recreada con la misma identidad: un retiro muestra Categoría «Retiros de socios» y el socio como Subcategoría
  (los filtros por categoría lo encuentran). **No escribe nada.** Funciones con privilegios 175 → **176**.
- **Frontend** (desde `b49fc3a`):
  - clasificar una salida de Mercado Pago ofrece «Retiro · Fran / Santi / Padres»; el socio de un retiro se elige con doble clic;
  - un retiro de efectivo / banco se carga desde «Nuevo gasto» → Retiros de socios → socio (no es un gasto: en Resultados va aparte);
  - «Anular retiro» desde la fila (devolución por el total en la misma cuenta y fecha; queda «Retiro anulado»);
  - sin el menú «Más acciones».

## Ensayo 2026-11-18

- Copia local real: `retiro_socio_0133` 16/16; unit 732/732; tipos 0 errores; «Nuevo gasto» → Retiros de socios visto en el navegador.
- Ensayo general (copia en 0132): restauración (POST_0132 193 OK; otros MAL 0), preflight 28/28, POST_0132 212 OK / 0 MAL, aplicación
  P1 214 OK / 0 MAL, P2–P4 PASS, `post-0133.sql` todo PASS (9593 es dato de producción).

## Secuencia (ventana sin carga de datos)

1. **Owner:** `bash ~/granja-private/run-0133-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0133-apply.sh` → escribir `APLICAR 0133` → `APPLY 0133: PASS` (enseguida después del paso 1).
3. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin 8dfdc47:main`; **Claude:** confirma el bundle y corre
   `post-0133.sql` (solo lectura).

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0133` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 132 / 0132 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0133 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Defecto en el frontend | — | Volver en Netlify al deploy de `b49fc3a`. |
