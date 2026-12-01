# Backlog — cambios futuros del ERP

Ideas que el owner aprobó para más adelante, todavía no programadas. Cuando un ítem se hace, se borra de acá y se nombra el commit o la
release en su lugar. Cada ítem dice qué es, de dónde salió y qué hay que tener en cuenta.

## Propuestos por el owner

_Hechos: #2 nombre del insumo y #6 número de cheque en su débito → release 0139 (2026-11-25)._

_Hecho: #1 lectura automática de la factura en Nuevo gasto → Edge Function invoice-read + main b41abdf (2026-12-01)._

## Detectados durante el trabajo (no pedidos todavía)

_Hechos: #3 Factura A en Pedidos y en la cuenta corriente del cliente (commit e6aa25e), #7 filtro por cualquier insumo y #8 fecha del gasto → release 0144 (2026-11-30)._

## Pendientes ya conocidos (decisiones anteriores del owner)

### 4. Cartones: al estado de resultados por consumo, como el alimento
- **Origen:** decisión del owner sobre el alimento (P&L por consumo, 0126): «cartones igual más adelante».

### 5. Nombres de pagadores de Mercado Pago (Lote 5)
- **Origen:** en pausa por el owner. La migración que estaba preparada como 0112 nunca se aplicó y ese número ya lo usa otra
  migración, así que hay que rehacerla con el número que siga.
- **Qué:** tomar `PAYER_NAME` del reporte de movimientos de Mercado Pago.
