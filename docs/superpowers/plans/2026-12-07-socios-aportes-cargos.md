# Socios (aportes, monto mensual, saldo) + Cargo bancario manual — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Registrar aportes de socio (BNA con conciliación en un paso, Mercado Pago), cargar a mano impuestos / comisiones bancarias reconocibles al conciliar, y una pestaña «Socios» con monto mensual por socio y saldo acumulado.

**Architecture:** Una migración 0152. El aporte es el espejo del retiro: `management_event` `APORTE` + operación `OWNER_CONTRIBUTION` (posting +), creado por `register_management_event` ampliada y envuelto por RPCs de entrada (BNA con línea, MP). Montos mensuales en `socio_allowance`; el saldo lo calcula una RPC de lectura. Cargos manuales en `fin_manual_bank_charge`, reconocidos como `RECORDED` por la propuesta de cargos del extracto. Frontend: capa `src/target/socios.ts` + pestaña nueva `features/socios`. Release encadenado sobre `ADR025_POST_0151`.

**Tech Stack:** React + TanStack Query + Tailwind; Supabase/Postgres (plpgsql SECURITY DEFINER); Vitest (`tests/unit`); tests de base `scripts/target-db/*.test.mjs` (Docker local, transacción con rollback).

**Spec:** `docs/superpowers/specs/2026-12-07-socios-aportes-design.md`

## Global Constraints

- Aporte y cargos DEBCRED / IVA **fuera del P&L** (ADR-011). La comisión manual sí va al P&L (categoría de la regla `BANK_FEE` de 0114, «Gastos bancarios»), igual que la conciliada.
- Socios = subcategorías activas de un grupo `kind = 'OWNER_WITHDRAWAL'` (hoy Santi / Fran / Padres). Socio del aporte opcional.
- Saldo por socio, acumulado desde `socio_ledger_start`: `Σ asignado mensual + Σ aportes netos − Σ retiros netos` (neto = original − compensaciones). Cambiar un monto vale desde su `from_period` en adelante.
- Todas las RPC: ADMIN (`FORBIDDEN: ADMIN required`), SECURITY DEFINER, `SET search_path = public, pg_temp`, OWNER postgres, `REVOKE ALL … FROM PUBLIC, anon, service_role; GRANT EXECUTE … TO authenticated`, auditadas en `audit_events`, idempotentes por clave.
- `assert_period_open(fecha)` en toda escritura con fecha.
- Textos en español; paleta existente (`#A8552E`, `#2C2419`, `#8A6A2E`, `#E4DCC8`, fondo `#FAF6EE`); saldo ≥ 0 verde (`text-green-700`), < 0 rojo (`text-red-700`).
- Verificación: `npx vitest run <archivo>`, `npx tsc --noEmit -p tsconfig.app.json`, `npx oxlint src`. **Nunca** `tsc -p .`.
- Commits solo cuando el owner lo pida; apply en producción y push a main los corre el owner.

## Review Focus

- Aporte con línea de extracto de otro importe / otra cuenta / negativa / ya conciliada: falla sin crear nada (`LINE_*`) — test Task 1 A4.
- Anular un aporte cuya línea está conciliada: falla `CONTRIBUTION_RECONCILED` hasta revertir la conciliación — test Task 1 A6.
- Cargo manual de comisión y luego extracto con la misma comisión: la propuesta queda `RECORDED`, no `PROPOSED` (sin doble descuento) — test Task 2 C3.
- Mes sin monto configurado para un socio con retiros: asignado 0, saldo negativo, sin `NULL` — test Task 3 S3.
- Retiros anteriores a `socio_ledger_start`: no cuentan en el saldo pero sí aparecen en el detalle — test Task 3 S4.

---

### Task 1: 0152 — aporte de socio (BNA) + anular + socio editable

**Files:**
- Create: `supabase/target-migrations/0152_socios_aportes_cargos.sql` (Tasks 1–4 escriben en este mismo archivo, en secciones `-- ── 1. …`)
- Create: `scripts/target-db/socios_0152.test.mjs` (esqueleto de `flujo_detalle_0150.test.mjs`: Docker, `assertSafeDestructiveTarget`, aplica 0152 dentro de la transacción si no está en el ledger, `ROLLBACK`)
- Modify: `src/target/db.ts` (registrar las RPC nuevas, comentario `// 0152`)

**Interfaces (SQL):**
- `ALTER TYPE financial_operation_type ADD VALUE 'OWNER_CONTRIBUTION'`; `ALTER TYPE management_event_type ADD VALUE 'APORTE'` (fuera de transacción explícita, como 0062).
- `chk_management_event_treasury` recreado: `APORTE` como `RETIRO` (cuenta y operación obligatorias).
- `register_management_event` (misma firma de 0096): `APORTE` → operación `OWNER_CONTRIBUTION`, signo **+** (compensación −); `p_socio_category_id` permitido para `RETIRO` y `APORTE`; `ACCOUNT_REQUIRED` también para `APORTE`.
- `register_owner_contribution(p_account_id UUID, p_amount NUMERIC, p_date DATE, p_reason TEXT, p_idempotency_key VARCHAR, p_socio_category_id UUID DEFAULT NULL, p_statement_line_id BIGINT DEFAULT NULL, p_debcred_amount NUMERIC DEFAULT NULL) RETURNS JSONB` → `{ event_id, financial_operation_id, posting_id, match_id, debcred_operation_id, replayed }`.
  - Llama `register_management_event('APORTE', …)`; replay por clave devuelve lo original con `replayed: true`.
  - Con línea: exige `signed_amount = p_amount`, `> 0`, misma cuenta, sin match activo (`LINE_AMOUNT_MISMATCH`, `LINE_NOT_CREDIT`, `LINE_NOT_IN_ACCOUNT`, `LINE_ALREADY_MATCHED`), `p_date = value_date`; concilia con `fin_match_statement_line(line, posting, reason)`.
  - `p_debcred_amount > 0` → `register_bank_charge(p_account_id, 'DEBCRED', p_debcred_amount, p_date, reason, op_aporte, key || ':IDC')` (Task 2; en Task 1 el parámetro existe y se valida > 0, la llamada se agrega en Task 2).
- `set_contribution_socio(p_operation_id BIGINT, p_socio_category_id UUID, p_reason TEXT DEFAULT NULL) RETURNS JSONB` — copia de `set_withdrawal_socio` (0133) para `event_type = 'APORTE'`.
- `annul_owner_contribution(p_event_id UUID, p_reason TEXT) RETURNS JSONB` → compensación total vía `register_management_event('APORTE', …, p_compensates_event_id)`; si la operación tiene match activo → `CONTRIBUTION_RECONCILED: revertí primero la conciliación`.
- `fin_movement_class`: `OWNER_CONTRIBUTION` → kind `'OTRO'`, label `'Aporte de socio'`.
- `pnl_line_item` (vista, cuerpo de 0146 verbatim) + `WHERE me.event_type IN ('RETIRO', 'RESERVA_INTERNA')` en la rama `management_event`.
- `fin_operation_list` (cuerpo de 0145 verbatim): en las dos ramas que nombran `OWNER_WITHDRAWAL` / `'RETIRO'`, tratar igual `OWNER_CONTRIBUTION` / `'APORTE'` (socio editable, «Sin socio», anulable); la fila expone `aporte` con la misma forma que `retiro`.

- [ ] **Step 1: Escribir los tests de base** en `socios_0152.test.mjs`, como bloques `\echo` + `SELECT … AS ok` que fallan con `RAISE` si no se cumple:
  - A1 aporte sin línea: posting `+3800000` en BNA; `management_event` APORTE sin socio; no aparece en `pnl_line_item`.
  - A2 replay misma clave → `replayed = true`, un solo evento.
  - A3 con línea positiva de 3.800.000 (insertada en la transacción con `fin_statement_line`) → match activo, `fin_statement_charge_proposal` de la línea = `MATCHED`.
  - A4 línea de 3.799.999 / línea negativa / otra cuenta / ya conciliada → los cuatro códigos, sin evento creado.
  - A5 `set_contribution_socio` a «Padres» → `socio_category_id` cambiado; a una subcategoría que no es socio → `INVALID_SOCIO`.
  - A6 anular con match → `CONTRIBUTION_RECONCILED`; sin match → posting compensación `−3800000`, saldo de la cuenta igual al previo.
  - A7 `fin_movement_class('OWNER_CONTRIBUTION', '')` = `('OTRO', 'Aporte de socio')`; un `RETIRO` existente sigue en `pnl_line_item` con bucket `RETIROS`.
- [ ] **Step 2:** Run `TEST_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" node scripts/target-db/socios_0152.test.mjs` → FAIL (falta 0152).
- [ ] **Step 3:** Implementar la sección 1 de `0152_socios_aportes_cargos.sql` según Interfaces.
- [ ] **Step 4:** Re-run → A1–A7 PASS. Re-run de `scripts/target-db/wa_retiro_socios_0149.test.mjs` y `flujo_detalle_0150.test.mjs` → PASS (retiros y flujo sin cambios).

### Task 2: 0152 — cargo bancario manual reconocido al conciliar

**Files:**
- Modify: `supabase/target-migrations/0152_socios_aportes_cargos.sql` (sección 2)
- Modify: `scripts/target-db/socios_0152.test.mjs` (bloques C*)
- Modify: `src/target/db.ts`

**Interfaces (SQL):**
- Tabla `fin_manual_bank_charge (id BIGSERIAL PK, financial_operation_id BIGINT UNIQUE NOT NULL REFERENCES financial_operation, financial_account_id UUID NOT NULL, kind TEXT CHECK (kind IN ('DEBCRED','FEE','IVA')), amount NUMERIC(15,2) CHECK (amount > 0), purchase_id UUID NULL, idempotency_key VARCHAR(120) UNIQUE NOT NULL, created_at, created_by)`; trigger `fin_evidence_immutable_guard`; RLS select ADMIN.
- `register_bank_charge(p_account_id UUID, p_kind TEXT, p_amount NUMERIC, p_date DATE, p_reason TEXT, p_related_operation_id BIGINT DEFAULT NULL, p_idempotency_key VARCHAR) RETURNS JSONB` → `{ financial_operation_id, purchase_id, replayed }`.
  - Cuenta MP → `MP_ACCOUNT_NOT_ALLOWED`. DEBCRED → `register_bank_tax(…, 'DEBITOS_CREDITOS', key, related, reason)`; IVA → `fin_statement_bank_iva(account, amount, date, key, reason)`; FEE → `register_casual_purchase` con los mismos argumentos que la rama BANK_FEE de `fin_book_statement_charges` (0114) usando la categoría de la regla `BANK_FEE` activa de la cuenta (sin regla → `FEE_CATEGORY_MISSING`).
- `fin_statement_recorded_charges(p_line_id, p_kind)` (cuerpo de 0116) + rama `BANK_FEE`: postings de operaciones en `fin_manual_bank_charge` kind `FEE`, misma cuenta, mismo importe, ±3 días, sin match activo.
- `fin_statement_charge_proposal`: `RECORDED` también para `kind = 'BANK_FEE'`.
- `register_owner_contribution`: con `p_debcred_amount > 0` llama `register_bank_charge` (ver Task 1).

- [ ] **Step 1: Tests** C1 DEBCRED manual: posting `−importe`, `bank_tax_charge` DEBITOS_CREDITOS, fuera del P&L. C2 FEE manual: gasto en «Gastos bancarios», aparece en `pnl_line_item`. C3 línea de extracto «COMISION …» con el mismo importe ±3 días → `fin_statement_charge_proposal` = `RECORDED` y `fin_statement_recorded_charges` devuelve el posting; con 4 días → `PROPOSED`. C4 cuenta MP → `MP_ACCOUNT_NOT_ALLOWED`. C5 aporte con `p_debcred_amount = 22800` → dos operaciones, la del impuesto con `related_operation_id` = aporte.
- [ ] **Step 2:** Run → C* FAIL.
- [ ] **Step 3:** Implementar la sección 2.
- [ ] **Step 4:** Run → A* y C* PASS; `node scripts/target-db/treasury.test.mjs` PASS.

### Task 3: 0152 — monto mensual y resumen por socio

**Files:**
- Modify: `supabase/target-migrations/0152_socios_aportes_cargos.sql` (sección 3)
- Modify: `scripts/target-db/socios_0152.test.mjs` (bloques S*)
- Modify: `src/target/db.ts`

**Interfaces (SQL):**
- `socio_allowance (id BIGSERIAL PK, socio_category_id UUID NOT NULL REFERENCES expense_category, from_period DATE NOT NULL CHECK (from_period = date_trunc('month', from_period)), amount NUMERIC(15,2) NOT NULL CHECK (amount >= 0), created_at, created_by, UNIQUE (socio_category_id, from_period))`; RLS select ADMIN.
- `socio_ledger_start (id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id), start_period DATE NOT NULL CHECK (start_period = date_trunc('month', start_period)), updated_at, updated_by)`.
- `set_socio_allowance(p_socio_category_id UUID, p_from_period DATE, p_amount NUMERIC, p_reason TEXT DEFAULT NULL) RETURNS JSONB` — upsert por (socio, mes); si no existe `socio_ledger_start`, lo crea con `p_from_period`.
- `set_socio_ledger_start(p_start_period DATE, p_reason TEXT DEFAULT NULL) RETURNS JSONB`.
- `socio_monthly_summary(p_from DATE, p_to DATE) RETURNS TABLE (period DATE, socio_category_id UUID, socio TEXT, allowance NUMERIC, contributions NUMERIC, withdrawals NUMERIC, net NUMERIC, balance NUMERIC, counted BOOLEAN)` — una fila por mes × socio activo (+ `socio_category_id NULL`, `socio = 'Sin socio'` cuando hay aportes / retiros sin socio en el mes). `allowance` = monto vigente (mayor `from_period ≤ period`, 0 si no hay); `contributions` / `withdrawals` = neto de compensaciones por `effective_date` del evento original y de la compensación; `net = allowance + contributions − withdrawals`; `balance` = acumulado de `net` desde `start_period` (meses anteriores: `counted = false`, `balance` NULL). «Sin socio» nunca suma saldo (`allowance` 0, `balance` NULL).
- `socio_movements(p_socio_category_id UUID, p_period DATE) RETURNS TABLE (event_id UUID, event_type TEXT, effective_date DATE, amount NUMERIC, account TEXT, reason TEXT, compensated BOOLEAN, financial_operation_id BIGINT)` — `p_socio_category_id NULL` = sin socio.

- [ ] **Step 1: Tests** S1 Santi 600.000 desde 2026-10, retiros 500.000 en oct y 800.000 en nov → oct balance 100.000, nov −100.000. S2 monto 700.000 desde 2026-12 → dic allowance 700.000, oct y nov sin cambios. S3 Fran sin monto y retiro 50.000 → allowance 0, balance −50.000. S4 retiro de Santi en 2026-09 con start 2026-10 → fila sept `counted = false`, no afecta oct. S5 aporte 3.800.000 de Padres → `contributions` 3.800.000 y suma al balance; aporte anulado → 0. S6 aporte sin socio → fila «Sin socio», ningún balance cambia; `socio_movements(NULL, mes)` lo lista.
- [ ] **Step 2:** Run → S* FAIL.
- [ ] **Step 3:** Implementar la sección 3.
- [ ] **Step 4:** Run → A*, C*, S* PASS.

### Task 4: 0152 — aporte desde un ingreso de Mercado Pago

**Files:**
- Modify: `supabase/target-migrations/0152_socios_aportes_cargos.sql` (sección 4)
- Modify: `scripts/target-db/socios_0152.test.mjs` (bloques M*)
- Modify: `src/target/db.ts`

**Interfaces (SQL):**
- `mp_inflow_classification.classification` CHECK + `'CONTRIBUTION'`; columna `management_event_id UUID NULL REFERENCES management_event`.
- `mp_classify_inflow_as_contribution(p_payment_id TEXT, p_reason TEXT, p_socio_category_id UUID DEFAULT NULL) RETURNS JSONB` → `{ classification_id, event_id, replayed, amount }`. Mismas validaciones, lock y plan A1 que `mp_classify_inflow_as_collection` (0089), salvo el bruto: en vez de la operación `MP_SETTLEMENT` crea el evento con `register_management_event('APORTE', occurred_date, gross, 'MP-INFLOW-APORTE:' || payment_id, reason, cuenta MP, NULL, socio)` y registra su operación en `mp_reconciliation` con la clave `MPA:<tid>:SETTLE`. FEE / TAX igual que 0089.

- [ ] **Step 1: Tests** M1 ingreso DEBIN de prueba (mismo fixture que el test de 0089) → evento APORTE, `mp_source_record.processing_status = 'RECONCILED'`, no aparece como cobro ni en `pnl_line_item`. M2 replay → `replayed`. M3 ingreso ya clasificado como cobro → `ALREADY_CLASSIFIED`.
- [ ] **Step 2:** Run → M* FAIL. **Step 3:** implementar sección 4. **Step 4:** Run → todo PASS; `node scripts/target-db/fin_mp_classify.test.mjs` PASS.

### Task 5: Capa de datos del frontend

**Files:**
- Create: `src/target/socios.ts`
- Modify: `src/target/treasury.ts` (`registerBankCharge`)
- Create: `tests/unit/socios-0152.test.ts`

**Interfaces (TS):**
- `registerOwnerContribution(client, p: { accountId: string; amount: number; date: string; reason: string; idempotencyKey: string; socioId?: string | null; statementLineId?: number | null; debcredAmount?: number | null }): Promise<{ event_id: string; financial_operation_id: number; match_id: number | null; replayed: boolean }>`
- `setContributionSocio(client, operationId: number, socioId: string, reason?: string)`, `annulOwnerContribution(client, eventId: string, reason: string)`, `classifyMpInflowAsContribution(client, paymentId: string, reason: string, socioId?: string | null)`
- `setSocioAllowance(client, socioId: string, fromPeriod: string, amount: number)`, `setSocioLedgerStart(client, period: string)`
- `listSocioMonthlySummary(client, from: string, to: string): Promise<SocioMonthRow[]>`, `listSocioMovements(client, socioId: string | null, period: string)`
- `registerBankCharge(client, p: { accountId: string; kind: 'DEBCRED' | 'FEE' | 'IVA'; amount: number; date: string; reason: string; idempotencyKey: string; relatedOperationId?: number | null })`
- Puras: `saldoActual(rows: SocioMonthRow[], socioId: string): number | null` (balance del último mes `counted`), `tarjetasSocios(rows): { socioId: string | null; nombre: string; disponible: number | null; montoMensual: number; pendientes: number }[]` (orden: socios por nombre, «Sin socio» al final solo si tiene movimientos).

- [ ] **Step 1:** Tests de las funciones puras: saldo del último mes contado; socio sin filas → `null`; «Sin socio» solo si hay movimientos; las RPC llaman `callRpc` con los nombres y parámetros `p_*` exactos (mock de `client.rpc`, como `tests/unit/bank-charges.test.ts`).
- [ ] **Step 2:** `npx vitest run tests/unit/socios-0152.test.ts` → FAIL. **Step 3:** implementar. **Step 4:** PASS + `npx tsc --noEmit -p tsconfig.app.json`.

### Task 6: Pestaña «Socios»

**Files:**
- Create: `src/features/socios/SociosApp.tsx`, `src/features/socios/ConfigurarMontosModal.tsx`, `src/features/socios/MovimientosSocioModal.tsx`
- Modify: `src/App.tsx` (`MODULE_META.socios = { label: 'Socios', icon: HandCoins }`, ruta), `src/target/roles.ts` (`modulesFor`: `socios` solo ADMIN, después de `finanzas`)
- Modify: `src/features/finanzas/FinanzasApp.tsx` (la lista de retiros muestra aportes y un enlace «Ver por socio →» que lleva a la pestaña)
- Create: `tests/unit/socios-app.test.tsx`

Pantalla según el boceto del spec: tarjetas grandes por socio (disponible hoy en verde / rojo, monto mensual, «sin monto» si 0) + tarjeta «Sin socio» naranja con cantidad de aportes a asignar; selector de rango de meses (por defecto los últimos 6 hasta el actual); tabla Mes | Socio | Asignado | Aportes | Retiros | Neto del mes | Saldo acumulado, filtro por socio; cada importe de aportes / retiros abre `MovimientosSocioModal` (lista de `listSocioMovements`, con «Asignar socio» en los sin socio vía `setContributionSocio`). Botón «Configurar montos» → modal: por socio, monto y «desde» (mes), y el «mes de inicio del saldo».

- [ ] **Step 1:** Test de render con datos mock: tres tarjetas + «Sin socio»; saldo negativo con clase `text-red-700`; clic en retiros abre el modal. **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + tsc + `npx oxlint src`.

### Task 7: Entradas: Conciliación BNA, Caja, Movimientos y Mercado Pago

**Files:**
- Create: `src/features/caja/AporteSocioModal.tsx` (cuenta, importe, fecha, socio opcional, motivo, casilla «+ impuesto débitos/créditos» con importe; con `statementLineId` la cuenta, importe y fecha vienen fijos de la línea)
- Create: `src/features/caja/CargoBancarioModal.tsx` (cuenta no-MP, tipo Impuesto débitos/créditos | Comisión | IVA de comisión, fecha, importe, motivo)
- Modify: `src/features/caja/Conciliacion.tsx` (en líneas positivas sin conciliar: botón «Aporte de socio» junto a «Conciliar»)
- Modify: `src/features/caja/CajaApp.tsx` (botones «Aporte de socio» y «Cargo bancario»)
- Modify: `src/features/caja/TodasLasOperaciones.tsx` (filas `aporte`: categoría «Aportes de socios», socio editable / «Sin socio», «Aporte anulado», acción anular)
- Modify: `src/features/caja/BandejaPendientesMp.tsx` (ingreso sin clasificar: opción «Aporte de socio»)
- Modify: `tests/unit/` de los archivos tocados (agregar casos)

- [ ] **Step 1:** Tests: el modal desde una línea manda `statementLineId`, importe y fecha de la línea; el cargo FEE manda `kind: 'FEE'`; la fila de aporte muestra «Sin socio» y el doble clic llama `setContributionSocio`. **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS + tsc + oxlint.
- [ ] **Step 5:** Playwright local (solo lectura de pantallas + un aporte de prueba en la base local): pestaña Socios, conciliar una línea positiva como aporte, cargo bancario manual, saldo BNA del ERP.

### Task 8: Release 0152

**Files (fuera del repo principal, como 0151):** árbol `C:/Users/Franabregu/granja-releases/granja-deploy-0152`, `granja-adr025-integration/integrations/whatsapp/production/{apply,preflight,post}-0152.*` + `release-0152.md`, perfil `ADR025_POST_0152`, backup `--at 0151`, caso de restore-rehearsal 151, lanzadores `~/granja-private/run-0152-*.sh`.

- [ ] **Step 1:** Perfil `ADR025_POST_0152` sobre `POST_0151`: traducir `register_management_event`, `fin_movement_class`, `fin_operation_list`, `pnl_line_item`, `fin_statement_recorded_charges`, `fin_statement_charge_proposal` y los enums nuevos.
- [ ] **Step 2:** Ensayo local completo (restore del dump, preflight, apply P1–P4, post) → PASS.
- [ ] **Step 3:** Owner: backup + preflight, apply, post en producción; push de main. Commit de los scripts en `adr025-erp-integration`.
- [ ] **Step 4:** Owner concilia la línea de $ 3.800.000 como aporte y confirma el impuesto; el saldo BNA del ERP = banco.
