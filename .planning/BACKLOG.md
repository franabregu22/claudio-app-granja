# Backlog — cambios futuros del ERP

Ideas que el owner aprobó para más adelante, todavía no programadas. Cuando un ítem se hace, se borra de acá y se nombra el commit o la
release en su lugar. Cada ítem dice qué es, de dónde salió y qué hay que tener en cuenta.

## Propuestos por el owner

_Hechos: #2 nombre del insumo y #6 número de cheque en su débito → release 0139 (2026-11-25)._

_Hecho: #1 lectura automática de la factura en Nuevo gasto → Edge Function invoice-read + main b41abdf (2026-12-01)._

## Detectados durante el trabajo (no pedidos todavía)

_Hechos: #3 Factura A en Pedidos y en la cuenta corriente del cliente (commit e6aa25e), #7 filtro por cualquier insumo y #8 fecha del gasto → release 0144 (2026-11-30)._

### 9. Dos tests SQL viejos desactualizados (detectado 2026-12-03, release 0146)
- `scripts/target-db/fiscal_report.test.mjs` A11 exige que una Factura B no cambie Resultados; desde la 0143 su IVA sale de las
  ventas netas a propósito. Hay que actualizar la expectativa.
- `scripts/target-db/pnl.test.mjs` corta en la limpieza: borra `mp_financial_movement` que referencia
  `mp_payout_transfer_confirmation`. Ninguno de los dos depende de la 0146.

## Pendientes ya conocidos (decisiones anteriores del owner)

### 4. Cartones: al estado de resultados por consumo, como el alimento
- **Origen:** decisión del owner sobre el alimento (P&L por consumo, 0126): «cartones igual más adelante».

### 5. Nombres de pagadores de Mercado Pago (Lote 5)
- **Origen:** en pausa por el owner. La migración que estaba preparada como 0112 nunca se aplicó y ese número ya lo usa otra
  migración, así que hay que rehacerla con el número que siga.
- **Qué:** tomar `PAYER_NAME` del reporte de movimientos de Mercado Pago.

### 6. Tests de flujo del bot de WhatsApp desactualizados (workflow.test.mjs)
- **Origen:** detectado el 2026-12-05 al agregar los retiros de socios (0149), fuera de alcance.
- **Qué:** 11 tests (WF-12 a WF-20, WF-C1, WF-C2, WF-C4) esperan los textos del bot V2 («✏️ Corregí W-…») y fallan contra el
  bot V2.1 / V2.2 publicado («✏️ Anoté …»). Antes pasaban solo porque `n8n/build/` tenía un armado viejo. Actualizar las
  expectativas a los textos actuales.

### 7. ~~WhatsApp: nombres del socio y de la cuenta al confirmar un retiro (0150)~~ — HECHO en 0150 (2026-12-05)
- **Origen:** owner 2026-12-05, tras la 0149: el «✅ Registré el retiro…» mostraba «(ya no disponible)» / «(ya no habilitada)» porque
  la confirmación por botón no trae el catálogo y `wa.confirm_withdrawal` devuelve solo los IDs. El bot ya no muestra eso (omite el
  nombre que no conoce) y usa `socio_name` / `account_name` del resultado en cuanto existan.
- **Qué:** en el próximo release, recrear `wa.confirm_withdrawal` agregando `socio_name` y `account_name` a su resultado.

### 8. Reserva de reposición de gallinas (amortización por etiqueta de recría)
- **Origen:** owner 2026-12-15, diseño aprobado en la maqueta del estado de resultados. Pospuesta porque hoy no hay recrías
  pendientes; no entró en la 0164.
- **Qué:**
  - una etiqueta de gasto por recría (pollitas, vacunas, etc.);
  - en la etiqueta: «Amortizar desde» (fecha a elección), 20 meses y el lote vinculado;
  - cada mes se reserva 1/20, debajo de Reinversión operativa y antes del impuesto;
  - esos gastos salen de Gastos operativos;
  - si el lote sale antes, lo que falta va entero al mes de salida.
- **Alimento de recría:** queda en Costos directos por ahora. Vincularlo más adelante, lo que requiere separar el consumo por
  galpón.

- **Velocidad: permisos que comprueban el rol una vez por consulta** (owner 2026-12-21: «dejemos esa migración para después, agreguemos cosas antes»). Las 185 políticas RLS con `current_app_role()` sin envolver se evalúan por fila (report_flock_day: subconsultas de población × eventos). Envolver en `(SELECT current_app_role())` — mismos permisos. Medido en copia local: report_flock_day 90 días 605 ms → 21 ms. Va en la próxima release con migración, junto con lo que se sume.
