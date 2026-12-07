# Release 0134 — Bot de WhatsApp conversacional V2 (erp-mejoras)

Commit `d85e7f3` (fast-forward desde `8dfdc47`) · migración `0134_wa_memoria_conversacion.sql` (`eac677c947f6`) · árbol
`granja-deploy-0134` · perfil `ADR025_POST_0134`.

- **0134** (base): `wa.inbound_message.bot_reply / bot_reply_at` (respuesta del bot a cada mensaje, 1–1000 caracteres) + índice
  `wa_inbound_sender_recent`; `wa_note_reply` (gateway, guarda la respuesta una vez; no es una acción, no escribe nada contable);
  `wa_context` recreada con la misma identidad + «history» (últimos 8 mensajes de 24 h con la respuesta del bot). **No escribe
  datos.** Funciones con privilegios 176 → **177**.
- **Edge** `wa-gateway` (build de producción regenerado; solo cambia la identidad del proyecto): acción `note_reply`.
- **Workflow** `PROD - Gastos WhatsApp` (22 nodos): historial y última pregunta a OpenAI, nombres de cuentas con código opaco,
  respuestas naturales sin afirmar lo que el backend no hizo, `preRoute` solo para respuestas cortas, cancelar en lenguaje natural,
  importe = evidencia ("35 lucas", "18 mil"), «¿qué me falta?» lista lo pendiente; **confirmar sigue siendo solo con el botón**.

## Ensayo 2026-11-19

- Tests: n8n 116/116 (+35 sobre el workflow de producción), Edge 17/17 (staging y producción), SQL `wa_memoria_0134` 22/22.
- OpenAI real (`gpt-5.6-luna`, credencial de staging): batería conversacional 20/20, 0 fallas graves.
- Staging (AppGranja): upgrade-006 + Edge v3 + workflow V2 publicados; conversación real por WhatsApp OK (respuestas guardadas).
- Ensayo general (copia en 0133, `erp_t0133d`): restauración (POST_0133 195 OK; otros MAL 0), preflight 28/28, POST_0133 214 OK /
  0 MAL, aplicación P1 218 OK / 0 MAL, P2–P4 PASS, `post-0134.sql` 37 PASS (9593 es dato de producción). Queda `erp_t0134d` en 0134.

## Secuencia (ventana sin carga de datos; orden obligatorio: base → Edge → workflow)

1. **Owner:** `bash ~/granja-private/run-0134-backup-preflight.sh` → PASS.
2. **Owner:** `bash ~/granja-private/run-0134-apply.sh` → escribir `APLICAR 0134` → `APPLY 0134: PASS`.
3. **Owner (Edge):** en `Claudio app Granja/integrations/whatsapp/wa-gateway`: `bash deploy/wa-gateway-production.sh --deploy` →
   escribir `DEPLOY WA-GATEWAY ycmkpnunhxluqqtecbyu`.
4. **Owner (n8n):** abrir `PROD - Gastos WhatsApp` → clic en el lienzo → Ctrl+A → Delete → Ctrl+V (`n8n/build/PROD_v2_paste.json`,
   credenciales `PROD_*` ya asignadas por ID) → Ctrl+S. **Claude:** verifica (22 nodos, credenciales, solo producción) y publica
   la versión guardada.
5. **Owner:** `git -C "C:/Users/Franabregu/Desktop/Claudio app Granja" push origin d85e7f3:main`; **Claude:** `post-0134.sql`
   (solo lectura) y revisa la primera conversación real.

## Recuperación

| Si falla | Estado | Qué hacer |
|---|---|---|
| Paso 1 | Producción intacta | Corregir y repetir (si D3 detecta carga en la ventana, repetir el paso 1). |
| Paso 2 antes de `APLICAR 0134` | Producción intacta | Repetir el paso 1. |
| Paso 2 durante la aplicación | Transacción revertida: 133 / 0133 | Diagnosticar; no reintentar a ciegas. |
| Paso 2, P1–P4 FAIL tras aplicar | 0134 aplicada, nada escrito | Reportar; corregir hacia adelante (0134 es aditiva: el Edge y el workflow actuales la ignoran). |
| Paso 3 | Edge anterior o nuevo | El Edge nuevo funciona con el workflow actual. Volver: `--deploy` desde `granja-deploy-0133/integrations/whatsapp/wa-gateway`. |
| Paso 4 / defecto del bot | — | Republicar en n8n la versión anterior `1f86a9ab` de `PROD - Gastos WhatsApp` (Claude, con OK del owner). |
