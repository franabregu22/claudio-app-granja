# Release 0146 — Comprobantes: duplicados, nota de crédito y anular un registro de venta

Datos:
- Migración: `0146_comprobantes_duplicados_anular_nc.sql` (`8299ff1a6ac8`).
- Commit `d7a0c44` (erp-mejoras).
- Árbol: `granja-deploy-0146`.
- Perfil: `ADR025_POST_0146`.

## Qué pasó (owner 2026-12-03)

La Factura B 68 a consumidor final se registró dos veces: `0001-00000068` (30/11) y `00001-00000068` (03/12). Los índices únicos comparaban el texto del número, así que no avisaron.

## Qué cambia

- **Sin duplicados.** `fiscal_number_key` compara el número como lo identifica ARCA: punto de venta y número, como números (`00001-00000068` = `0001-00000068`). El trigger `trg_fiscal_document_no_duplicate` rechaza:
  - una factura de venta del mismo tipo y número;
  - una factura de compra del mismo proveedor (o del mismo CUIT emisor) y número.
  - El error nombra la factura ya cargada.
  - Las filas que ya existen no se tocan.
- **Nota de crédito.** `register_sale_credit_note` (ADMIN, DEFINER) registra una NC de una factura emitida, por el total o por una parte. El IVA baja en la misma proporción. El vínculo con la factura queda en `fiscal_document.cancels_document_id`.
- **Anular un registro.** `annul_sale_fiscal_document` (ADMIN, DEFINER) quita una factura de venta registrada por error en el ERP. Deja una copia completa en `audit_events`, como hace la 0136. No vale para:
  - la Factura A de un pedido;
  - una factura con NC;
  - un período cerrado.
- **Vistas recreadas.** `report_mp_facturar_dia` / `_mes` y `pnl_line_item`: la NC de una Factura B descuenta lo facturado y devuelve su IVA a las ventas netas; la NC de una Factura A descuenta las Facturas A de ese cliente.
- **Impacto en la base.** No escribe datos. Las funciones con privilegios pasan de 184 a 186 (sin contar `rls_auto_enable`). `fiscal_document` suma una columna NULL y conserva las mismas filas.
- **Frontend (push después de aplicar):**
  - «Registrar Factura B» lee el PDF y avisa / bloquea un duplicado.
  - Libro IVA → Ventas suma «Nota de crédito» y «Anular».

## Ensayo 2026-12-03

- Test SQL `comprobantes_0146`: 38/38. `facturar_cobros_mp_0143`: 9/9.
- Unit: 822/822. TypeScript y oxlint: PASS.
- `ADR025_POST_0146` sobre una copia de producción en la 0145: 265 OK / 0 MAL.
- Ensayo general sobre `erp_t0146g`:
  - backup `--at 0145`;
  - restauración en nivel 145: PASS (`ADR025_POST_0145` 235 OK, otros MAL 0);
  - aplicación: L1, L2, D1–D4 y P1–P4 PASS (P1 265 OK / 0 MAL, P3 sin cambios en ninguna tabla, P4 NO-OP).
- `post-0146.sql` sobre la copia: 65 PASS. El control de la transferencia 9593 da UNKNOWN porque ese dato solo existe en producción.
- Cambios en las herramientas de la release:
  - `backup-pre-0101` acepta `--at 0145`;
  - el ensayo de restauración soporta el nivel 145 y, antes de restaurar, quita los objetos de la 0146 (incluida la clave foránea propia de `cancels_document_id`);
  - copias `.bak-0145`.

## Secuencia (ventana sin carga de datos; evitar las 08:00 y las 11:00 AR)

1. **Owner:** `bash ~/granja-private/run-0146-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0146-apply.sh` → escribir `APLICAR 0146` → `APPLY 0146: PASS`.
3. **Claude:** `post-0146.sql` (solo lectura).
4. **Owner:** push `d7a0c44:main` (las pantallas llaman a las RPC nuevas: el push va después del paso 2).
5. **Owner:** en Libro IVA → Ventas → diciembre, «Anular» la Factura B `00001-00000068` del 03/12 (motivo: registrada dos veces). Queda la del 30/11.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 145 / 0145 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0146 aplicada, nada escrito | Reportar; corregir hacia adelante. |
| Paso 4 antes del 2 | Las pantallas nuevas fallan al usar NC / Anular | Aplicar la 0146, o volver a publicar el bundle anterior desde el panel de Netlify. |
