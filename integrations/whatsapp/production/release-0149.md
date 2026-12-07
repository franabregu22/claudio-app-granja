# Release 0149 — Vincular MP ±1 día + retiros de socios por WhatsApp

- Migraciones (se aplican juntas, de 0147 a 0149):
  - `0148_vincular_mp_misma_fecha.sql` (`3370cb754b23`)
  - `0149_wa_retiro_socios.sql` (`537154ee8d27`)
- Commit `75ab1f4` (erp-mejoras). El código es `5afbd75` y el perfil `ADR025_POST_0149` se agregó encima.
- Árbol: `granja-deploy-0149`. El perfil anterior se lee desde `granja-deploy-0147` (`4ac1552`).
- Perfil: `ADR025_POST_0149`.

## Qué pasó (owner 2026-12-05)

1. En «Vincular el gasto con su pago de Mercado Pago» aparecían pagos de muchos días antes y después del gasto. El owner decidió mostrar como mucho un día antes o un día después.
2. Por WhatsApp no se podía registrar «Retiro de socios Fran»: el bot pedía la categoría una y otra vez (borrador W-0028). El owner eligió la opción A: el bot registra el retiro igual que el ERP.

## Qué cambia

- **0148 `fin_purchase_mp_link`** (recreada desde la 0142): un egreso de MP es candidato solo si su fecha cae como mucho un día antes o un día después del gasto. Las demás condiciones siguen igual (importe ±$1, pendiente, egreso). `settle_purchase_mp` no cambia.
- **0149 WhatsApp:**
  - **Borrador de retiro:** nuevo tipo `OWNER_WITHDRAWAL`. Pide el socio (los activos de «Retiros de socios»), cómo salió la plata (efectivo o transferencia, nunca MP) y la cuenta.
  - **Al confirmar:** se registra `register_management_event('RETIRO', …, socio)`, igual que «Nuevo gasto → Retiros de socios» en el ERP. No es un gasto, así que no entra en el estado de resultados.
  - **Funciones:** `wa_propose`, `wa_correct`, `wa_confirm`, `wa_context` y `wa.validate_payload` se envuelven otra vez. Sus cuerpos anteriores pasan sin cambios a `wa.*_0106`, `wa.*_0111` y `wa.*_0134`.
  - **Gastos comunes:** no cambian. Los tests 0111/0139/0134 dan los mismos resultados.
- **Impacto en la base:** no escribe datos ni crea tablas. Las funciones DEFINER siguen en 186.
- **Bot (n8n):** `interpreter.js` y `logic.js` entienden y muestran el retiro. La Edge Function no cambia.
- **Frontend (push después de aplicar):** la ventana Vincular muestra Fecha (verde si es la misma, ámbar si es un día antes o después), Nº de operación y Monto.

## Ensayo 2026-12-05

- **Tests SQL:**
  - `vincular_mp_fecha_0148`: 8/8
  - `wa_retiro_socios_0149`: 34/34
  - `wa_invoice_mp_link`: sin cambios
  - `wa_memoria_0134`: 22/22
- **Unit del bot:** `interpreter` + `logic` 54/54. TypeScript y oxlint: PASS.
- **`ADR025_POST_0149`:** 275 OK, 0 MAL. También pasa con `--deployment-check`.
- **Ensayo general sobre `erp_t0149g`:**
  - backup `--at 0147`;
  - restauración en nivel 147 sobre una copia en 0149: PASS. Se descartan los objetos `wa.*` de la 0149; `ADR025_POST_0147` da 244 OK y ningún otro MAL;
  - aplicación: L1, L2, D1–D4 y P1–P4 PASS (P1 275 OK / 0 MAL, P3 sin cambios, P4 NO-OP).
- **`post-0149.sql`:** 72 PASS. La transferencia 9593 da UNKNOWN en local porque es un dato solo de producción.
- **Cambios en las herramientas de la release:**
  - `backup-pre-0101` acepta `--at 0147`;
  - el ensayo de restauración soporta el nivel 147, avanza hasta 0149 con `75ab1f4` y descarta los objetos `wa.*` de la 0149;
  - copias `.bak-0147`;
  - el control 0134 de `post` lee el cuerpo movido a `wa.context_0134`.

## Secuencia (ventana sin carga de datos ni mensajes al bot)

1. **Owner:** `bash ~/granja-private/run-0149-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0149-apply.sh` → escribir `APLICAR 0149` → `APPLY 0149: PASS`.
3. **Owner:** `bash ~/granja-private/run-0149-post.sh` → PASS.
4. **Workflow PROD «PROD - Gastos WhatsApp»** (`n8n/build/PROD_wa_expense_capture.json`, sha256 `8e025d9f…`, más de 300 KB):
   - anotar la versión activa (sirve para el rollback);
   - pegar el JSON por la interfaz de n8n y publicar.
   - El workflow viejo sigue funcionando con la 0149 aplicada, porque los gastos comunes no cambian. Por eso este paso va después.
5. **Owner:** push `75ab1f4:main` (la ventana Vincular).
6. **Prueba:** por WhatsApp, «Retiré 1000 en efectivo, Fran» → elegir la cuenta → Confirmar. En el ERP tiene que aparecer como Retiro de socios.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir. |
| Paso 2 durante la aplicación | Transacción revertida: 147 / 0147 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0148 + 0149 aplicadas, nada escrito | Reportar; corregir hacia adelante. |
| Paso 4 (bot con errores) | Base en 0149 | Volver a la versión anterior del workflow en n8n; el bot viejo funciona con la 0149. |
