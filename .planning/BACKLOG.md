# Backlog — cambios futuros del ERP

Ideas que el owner aprobó para más adelante, todavía no programadas. Cuando un ítem se hace, se borra de acá y se nombra el commit o la
release en su lugar. Cada ítem dice qué es, de dónde salió y qué hay que tener en cuenta.

## Propuestos por el owner

_Hechos: #2 nombre del insumo y #6 número de cheque en su débito → release 0139 (2026-11-25)._

### 1. Lectura automática de la factura en el formulario del gasto
- **Origen:** owner, 2026-11-25 («es difícil hacer que lo reconozca el sistema con la factura que subo?»). Se decidió dejarlo para más adelante.
- **Qué:** al elegir la foto o el PDF en «Factura o comprobante» del gasto (Nuevo gasto / Editar gasto), el sistema lee la factura y completa
  solos estos campos; el owner revisa y guarda:
  - número;
  - fecha;
  - importe total;
  - tipo (Factura A / otra);
  - neto, IVA (alícuota e importe) y percepciones;
  - proveedor, si reconoce el CUIT.
- **Cómo:** una función del servidor (Edge Function) que llama a la IA con la imagen, con las mismas reglas que ya usa el bot de
  WhatsApp:
  - `integrations/whatsapp/wa-gateway/n8n/receipt.js`;
  - el CUIT del emisor sacado de facturas anteriores;
  - el neto = total − impuestos cuando no cierra.
  Se conecta al bloque de factura de `src/features/caja/Compras.tsx`.
- **Alcance estimado:** sin cambios en la base; función nueva más pantalla. Uno o dos días de trabajo, más el despliegue de la función.
  Cada lectura tiene un costo chico de IA, como el del bot.

## Detectados durante el trabajo (no pedidos todavía)

_Hechos: #3 Factura A en Pedidos y en la cuenta corriente del cliente (commit e6aa25e), #7 filtro por cualquier insumo y #8 fecha del gasto → release 0144 (2026-11-30)._

## Pendientes ya conocidos (decisiones anteriores del owner)

### 4. Cartones: al estado de resultados por consumo, como el alimento
- **Origen:** decisión del owner sobre el alimento (P&L por consumo, 0126): «cartones igual más adelante».

### 5. Nombres de pagadores de Mercado Pago (Lote 5)
- **Origen:** en pausa por el owner. La migración que estaba preparada como 0112 nunca se aplicó y ese número ya lo usa otra
  migración, así que hay que rehacerla con el número que siga.
- **Qué:** tomar `PAYER_NAME` del reporte de movimientos de Mercado Pago.
