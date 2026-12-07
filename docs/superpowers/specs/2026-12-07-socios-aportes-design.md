# Socios: aportes, monto mensual y saldo acumulado — diseño

Fecha: 2026-12-07 · Owner: aprobado enfoque A · Migración prevista: 0152

## Por qué

- Entraron $ 3.800.000 a BNA desde una cuenta ajena a la sociedad (no se devuelven). Hoy el ERP no tiene cómo registrarlo:
  la línea del extracto queda sin conciliar y el saldo de BNA del ERP no coincide con el banco.
- El owner quiere llevar la cuenta de los retiros de cada socio: un monto mensual por socio que se va consumiendo con los
  retiros, con saldo que se acumula de mes a mes, y una sección visible para eso.

## Objetivos

1. Registrar un **aporte de socio**: entrada de dinero en BNA (o Mercado Pago) que no es venta ni ingreso del estado de
   resultados. Socio opcional y editable después (se define con el contador).
2. Pestaña **Socios** en el menú principal: saldo disponible por socio y detalle mes a mes.
3. **Monto mensual por socio**, configurable, con vigencia "desde mes"; el saldo se **acumula**:
   saldo = Σ montos mensuales + Σ aportes − Σ retiros (desde el mes de inicio).

4. **Cargo bancario manual** (owner 2026-12-07): cargar a mano, el mismo día, el impuesto a los débitos y créditos, una
   comisión o el IVA de una comisión, para que el saldo de la cuenta lo refleje sin esperar al extracto. Al conciliar, la
   línea del extracto se reconoce como «ya registrado» (hoy solo impuesto e IVA; se amplía a comisiones) y no se descuenta
   dos veces.

## No objetivos

- No se factura ni se registra como ingreso. No toca el estado de resultados (igual que los retiros, ADR-011).
- No es un préstamo: no hay deuda ni cuotas de devolución.
- No se cambian las reglas que reconocen cargos en el extracto (0114) ni los cargos de Mercado Pago (0135).
- No hay liquidación ni recibos para los socios.

## Anti-objetivos

- Que el aporte aparezca como ingreso o como «Saldo inicial».
- Que cambiar el monto mensual reescriba meses pasados.
- Que un aporte sin socio bloquee la conciliación.

## Enfoque elegido (A) y descartados

- **A (elegido):** el aporte es el espejo del retiro — `management_event` tipo `APORTE` + operación `OWNER_CONTRIBUTION`
  (posting positivo en la cuenta), socio = subcategoría del grupo «Retiros de socios» (Santi / Fran / Padres), opcional.
  Pestaña propia «Socios».
- **B (descartado):** aporte como ingreso con categoría → inflaría el resultado del mes.
- **C (descartado):** vista dentro de Finanzas → queda escondida, contra lo pedido.

## Diseño

### Datos (migración 0152)

- `financial_operation_type` + `OWNER_CONTRIBUTION`; `management_event_type` + `APORTE`
  (`chk_management_event_treasury` admite APORTE con cuenta y operación, como RETIRO).
- `socio_allowance` (monto mensual): `socio_category_id`, `from_period` (primer día del mes), `amount ≥ 0`,
  único por (socio, mes); auditado; RLS ADMIN. El monto vigente en un mes = la fila con mayor `from_period ≤ mes`.
- `socio_ledger_start` (una fila): mes desde el que cuenta el saldo. Retiros / aportes anteriores no suman al saldo
  (se ven igual en el historial).

### Funciones (todas ADMIN, SECURITY DEFINER, idempotentes, auditadas)

- `register_owner_contribution(cuenta, importe, fecha, socio NULL, motivo, statement_line_id NULL, idempotency_key)`:
  crea evento + operación + posting (+); si viene `statement_line_id`, concilia esa línea en la misma transacción
  (importe exacto, línea positiva, cuenta de la línea, misma regla de corte que el resto de la conciliación).
- `mp_classify_inflow_as_contribution(movimiento MP, socio NULL, motivo)`: igual, para un ingreso MP sin clasificar.
- `set_contribution_socio(operación, socio, motivo)`: completar / cambiar el socio (como `set_withdrawal_socio`).
- Anular aporte: evento de compensación, como «Anular retiro» (no si la línea está conciliada: primero se revierte
  la conciliación).
- `set_socio_allowance(socio, desde_mes, monto)` y `set_socio_ledger_start(mes)`.
- `register_bank_charge(cuenta, tipo DEBCRED | FEE | IVA, importe, fecha, motivo, operación relacionada NULL,
  idempotency_key)`: DEBCRED → `register_bank_tax` (DEBITOS_CREDITOS, fuera del P&L); IVA → el mismo camino que
  `fin_statement_bank_iva` (sin crédito fiscal); FEE → gasto pagado desde la cuenta en la categoría «Gastos bancarios»
  (en el P&L, igual que la comisión conciliada). Cuentas no-MP (MP tiene sus propios cargos).
- `fin_statement_recorded_charges` / `fin_statement_charge_proposal`: `RECORDED` también para `BANK_FEE` (comisión
  cargada a mano con el mismo importe y cuenta, sin conciliar, dentro de la ventana de fechas que ya usan impuesto e IVA).
- `socio_monthly_summary(desde, hasta)` (lectura): por socio y mes — asignado, aportes, retiros, neto del mes,
  saldo acumulado; más una fila «Sin socio» para lo no asignado (no entra en ningún saldo hasta asignarlo).

### Pantallas

- **Socios** (pestaña nueva, ADMIN, junto a Finanzas):
  ```
  ┌ Santi ──────────┐ ┌ Fran ───────────┐ ┌ Padres ─────────┐ ┌ Sin socio ───────┐
  │ Disponible hoy  │ │ Disponible hoy  │ │ Disponible hoy  │ │ $ 3.800.000      │
  │ $ 420.000       │ │ − $ 85.000 (rojo)│ │ $ 3.800.000     │ │ 1 aporte a asignar│
  │ $ 600.000 / mes │ │ $ 600.000 / mes │ │ sin monto        │ └──────────────────┘
  └─────────────────┘ └─────────────────┘ └─────────────────┘
  Mes ▸  | Socio | Asignado | Aportes | Retiros | Neto del mes | Saldo acumulado
  (cada importe abre los movimientos que lo forman; filtro por socio y rango de meses)
  [Configurar montos]  → por socio: monto y desde qué mes · mes de inicio del saldo
  ```
  Saldo negativo en rojo (retiró de más), positivo en verde.
- **Conciliación BNA**: en una línea positiva sin conciliar, acción «Aporte de socio» (socio opcional, motivo) → registra
  y concilia en un paso.
- **Mercado Pago**: en un ingreso sin clasificar, opción «Aporte de socio».
- **Caja → Movimientos**: el aporte aparece como «Aporte de socio» (socio editable con doble clic, «Sin socio» en naranja,
  acción Anular), igual que los retiros.
- **Caja**: botón «Cargo bancario» (cuenta, tipo, fecha, importe, motivo). En «Aporte de socio», casilla opcional
  «+ impuesto débitos/créditos» con su importe, registrado en el mismo paso y relacionado al aporte.
- Finanzas: la lista «Retiros de socios y reservas internas» muestra también los aportes y enlaza a la pestaña Socios.

## Decisiones del builder (marcadas como propuesta, el owner puede corregir)

- Mes de inicio del saldo: por defecto el mes del primer monto configurado; editable en «Configurar montos».
- Un retiro / aporte cuenta en el mes de su fecha efectiva.
- Montos mensuales en $ sin ajuste por inflación.
- Solo ADMIN ve y opera la pestaña.

## Verificación

- Tests SQL focalizados: aporte con y sin línea, idempotencia, anulación, socio editable, resumen acumulado con cambio
  de monto a mitad de año, «Sin socio», nada en P&L, saldo BNA = banco tras conciliar.
- Typecheck (`tsconfig.app.json`) + oxlint + tests de la pantalla; revisión con Playwright en local.
- Release 0152 encadenado sobre POST_0151 (backup, ensayo, apply, post, push por el owner).
