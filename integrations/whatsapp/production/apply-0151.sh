#!/usr/bin/env bash
# 0151 — PRODUCTION apply of migration 0151 ONLY (0150 → 0151; granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), from the clean deployment
# tree of commit 4087684 (erp-mejoras). 0151: report_sales_line re-created (+ factura_a, canal, precio_final, subtotal_final); pedidos +
# voided_by / void_reason (FK, CHECK); void_delivered_order and undeliver_order (new DEFINER) over the internal pedido_revert_delivery;
# pedidos_numero_entrega_guard re-created. Nothing is written; no new table; pedidos widened (same rows); DEFINER 187 → 189.
#
#   bash integrations/whatsapp/production/apply-0151.sh preflight --backup <post-0150 file.dump>   READ-ONLY: every control, then STOP
#   bash integrations/whatsapp/production/apply-0151.sh apply     --backup <post-0150 file.dump>   the same controls, a typed confirmation,
#                                                     then the runner applies 0151 with ADR025_POST_0151
#   the backup: backup-pre-0101.sh --at 0150 + its PASS receipt from restore-rehearsal-0101.sh
#
# Controls: L1 trees (granja-deploy-0151 at 4087684; granja-deploy-0150 at 54e85b9 for the POST_0150 profile) · L2 rehearsed recovery
# point at 150 / 0150 · C · D1 · D2 preflight-0151.sql · D2b ADR025_POST_0150 · D3 nothing changed since the backup (wa.* excepted: live
# bot) · D4 dry-run 0150 → 0151. After: P1 applied once + ADR025_POST_0151 · P2 ledger 151 / 0151, definers 189, no audit row, every
# balance and the fingerprints identical · P3 every table unchanged (pedidos: same rows), no new table · P4 re-run NO-OP.
set -u
export MSYS_NO_PATHCONV=1
MODE="${1:-}"; LOCAL_DB=""; BACKUP=""
case "$MODE" in preflight|apply) ;; *) echo "usage: $0 preflight|apply --backup <file.dump> [--local-test <db>]"; exit 2;; esac
shift || true
while [ $# -gt 0 ]; do case "$1" in
  --backup) BACKUP="${2:-}"; shift 2;;
  --local-test) LOCAL_DB="${2:-}"; [[ "$LOCAL_DB" =~ ^[a-z0-9_]+$ ]] || { echo "usage: --local-test <db>"; exit 2; }; shift 2;;
  *) echo "usage: $0 preflight|apply --backup <file.dump> [--local-test <db>]"; exit 2;;
esac; done
[ -n "$BACKUP" ] || { echo "STOP: --backup <post-0115 recovery point .dump> is required (backup-pre-0101.sh --at 0115, then restore-rehearsal-0101.sh)"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
DEPLOY="$(cd "$REPO/../granja-deploy-0151" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0151 not found next to $REPO"; exit 2; }
DEPLOY2="$(cd "$REPO/../granja-deploy-0150" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0150 not found next to $REPO"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
COMMIT=4087684e979c4c1485d765e744795217f67976d1
COMMIT2=54e85b9f2423803d68b4f20f49e9de37b33c59df
SHA_0042=c98b9ef24aeba4fe83dcd5f28f56ad8f3705b5ff6a6c9141ff1de7a95438278b
SHA_0046=0fee172d057b0d6b267e1006517fe8bff8b3028614619aa4e90af407d279b6ba
SHA_0101=0b525fd0b3659114ae9116e1ba411d01365be1727cea76db9d6fec51460f58da
SHA_0102=b51c8dc21d72aff0a6dc19e9ed7b55345ca1f42cb22c05ea992099776ba84b5f
SHA_0103=967661e6d4808c9b2999f54a5bdefd1335baf6b0505c029687bc60bae5d46e07
SHA_0104=5fbdeea2eaec4f7b0898e305aae234f7884ff9c716f4d0efd5155eb6098054fb
SHA_0105=1413356eae309869ef7df0d4e89cf4c41b227bd4ef4cb36d6c39a62910a052ba
SHA_0106=1d13e307f13c42ecb57039d9acbaa1635b04a4b7a3b875202c4fee0caac10b2b
SHA_0107=9ab323a859103c73ac768e29b83a0161ee063113f82233b710ad2842058c7f8c
SHA_0108=7152210b670071541fb5405e77e400e753c89aa51dc87e71707c5f60b8a97548
SHA_0109=9cf417aac1ff6b49f7dca7c6f78e09420f54a0197b6c397046e5d08e360fbf69
SHA_0110=c4bd54663971890e4bf12ccc4bc33a371fac8e742f59ef2790ffbaf16a1a6590
SHA_0111=6c0eef7f8028f5b185b1258606cac0a4a1e6c43acb46c4f75e4346a659452b50
SHA_0112=628b71edc3334bde682f5dec65473fcdfef480b6c56629aeec876fd19f577a6c
SHA_0113=35d49491fbcd36772054cdbb826a2f80ea7e000b8ee3770f7873e5d3844087b5
SHA_0114=c7e915310f9523847c58049108a396fe15e6c23707fa501f4a0fcf3d96640c58
SHA_0115=8b2f162a38e8cfab69feb25fd07e3cd8cc514128ea3dfd26b820d97ca4774520
SHA_0116=f344915021edb32da92cf1be9abdfdd860a2c604a251e222e86996add2c064dc
SHA_0117=2fbae4f143aa6a11dc9c7ed3766b05a5390b8b9774b2616cd8cbc4b466861c79
SHA_0118=2e7acfc50612945912ca97710ae44a3e80a48f0386284d2cf9d3375143b84db2
SHA_0119=3030214a6b420ca1dd0b7207e332c1cecb4711220702dfcf754772175bdcdc13
SHA_0120=86cc0811e43e1b12c2d62797a00aedf3e39003d1b120230ec933fc56a7572506
SHA_0121=dfc3c04ab3d7bb11e46528ca9d5b9331d0312691e34152d918cfaebbaa24dfe5
SHA_0122=2c6f9ec55c6547dda3321849a65908232dbbbe6d65a78414a3a1286a86ccc0d6
SHA_0123=8c16fba1cdce034e1e9a3d4836e8def697dedbb6453b3b234e1ef2ad372f3d41
SHA_0124=29c7e0876269b047788888795a61aa07dfdeeacd15125cbfb3693eb95f8eefca
SHA_0125=ef7e02441be9ed1478a0b2621696ba3b1b2d5571ba7c6a97242452dd5374a928
SHA_0126=8064aebf7cab2504e6cf8d5b04bfb91712612c2aa1f0bedeb21c0b0a8bfc4f8e
SHA_0127=a01a1d17c4baa04a40ace091f1dd2030d542a477354aa09ddbb5c7e56a7fa461
SHA_0128=d9cf0e7bf1516d6b26888f7cbe9128aa125e97ce9fc97a240720c74143f5b652
SHA_0129=38d990005d6cf3bb042b3a3e53470bfc446d6b8f3348a726a6f62c1c4a15e265
SHA_0130=ead740857618bc979d0ac9651faddafc4ffe6ffb9400540f810438fdd26eb287
SHA_0131=59aa9785da1fdf6760c77aa1d4aed8bbeb45368b94788866a4cb8d28c2e39d8b
SHA_0132=891cc12ad2274e6579233b7bb9f81f7f2587733c52d350965a0a075f646a3f89
SHA_0133=2ff7988b107ebaafce5c8e670ad56247aa01a242cc5beabd1f5f24b39ea64eeb
SHA_0134=eac677c947f6ee09dc138dd75f44e44fdb6aca1c2f0f050713b23dfe10b65484
SHA_0135=754ef72d3a2d5addf03f2ee40855ea3d83b9a5aea619b53a14bf15f44979da03
SHA_0136=fc54bbe59b0b4ffa6a5a563282dd2f66b7460e018206bdc4d881f0b24b52c865
SHA_0137=ef985654cf6c37b394b39056c71828b84a07ba1dd2c2425cd201c07b3dca811c
SHA_0138=6fd4eaa5e3b812d023f85e080322ccfedb1ca9db8b98e6515ec212c515e31b81
SHA_0139=72749a4d276f6134c530b1aa38eec76808a4e9311fa9e6f0d29f7d3abe3fa5d0
SHA_0140=af46424168caf61c02cec9f2a403f674a254f2c4fbab570ef8c84925c2d1cf82
SHA_0141=615f6d9a29a055b45913564c8d1f84e81c00a3c901fd99c94bf2fddd574a58de
SHA_0142=74404160901bcc3b82d5a42d4ab2c16af4a042074c9b21e2ac42d8385608d642
SHA_0143=d7309c11948fe1d95ccec627da799e391e9eba35f46547f73bddd16721dfaf51
SHA_0144=a2c6069797a49c9da5818ed47fbdc986e9cd0c8cb489fce6628db67fb5a46a62
SHA_0145=d1ae568defbf77d99963a8553309c4cfc2098b15de0609c75fd67c8d4a917721
SHA_0146=8299ff1a6ac81d2ba5ab9e1d84e04a20a80a43ad1d140f6c85ace66462000d9a
SHA_0147=985a8ac8feaa11109ff9865c7224326d98610daa05294f0032bc38626c9f9a8d
SHA_0148=3370cb754b23b9ec489ddd69338201bc258751c80b10da11c9e134dc3e367756
SHA_0149=537154ee8d27f0bdf91490668a3a6bdedcbd4579a42d6984164eb988650237cd
SHA_0150=1ec1c81fa7661d2cadbfc4d5e442da4408462811a8de880aa76a2ba0763c1463
SHA_0151=277a5afc453f51b40e12588e60ba5d56bad92968f568b27403f4da1c5472a8cf
NEW_TABLES=""   # 0151 creates no table
WIDENED="public.pedidos"   # 0151 adds pedidos.voided_by / void_reason (NULL): its content digest changes, its rows must not
MANF="${BACKUP%.dump}.manifest"
OUTF="$HERE/apply-0151-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## $(date '+%Y-%m-%d %H:%M:%S') — apply 0151 (ventas con IVA; anular un pedido entregado; volver a pendiente) — mode $MODE${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
T="$(mktemp -d)"
stop() { echo "STOP: $*"; unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"; echo "== done (STOPPED — nothing written by this run${APPLIED:+ after the apply})"; exit 2; }
ok() { echo "PASS  $*"; }

# ── L1 deployment trees ─────────────────────────────────────────────────────────────────────────────────────────────────────
tree_ok() {   # <tree> <commit>
  [ "$(git -C "$1" rev-parse HEAD)" = "$2" ] || stop "L1 $1 HEAD is not ${2:0:7}"
  local st; st=$(git -C "$1" status --porcelain | tr -d '\r')
  [ "$st" = " M supabase/target-migrations/0042_mp_contract_hardening.sql
 M supabase/target-migrations/0046_reporting_views.sql" ] || stop "L1 $1 is not clean except 0042 / 0046: $st"
  [ -z "$(git -C "$1" diff --ignore-cr-at-eol)" ] || stop "L1 $1: 0042 / 0046 differ by more than line endings"
  [ "$(sha256sum "$1/supabase/target-migrations/0042_mp_contract_hardening.sql" | cut -c1-64)" = $SHA_0042 ] \
    && [ "$(sha256sum "$1/supabase/target-migrations/0046_reporting_views.sql" | cut -c1-64)" = $SHA_0046 ] \
    && [ "$(sha256sum "$1/supabase/target-migrations/0101_unclassified_expenses.sql" | cut -c1-64)" = $SHA_0101 ] \
    && [ "$(sha256sum "$1/supabase/target-migrations/0102_wa_whatsapp_gateway.sql" | cut -c1-64)" = $SHA_0102 ] || stop "L1 $1: sha256 of 0042 / 0046 / 0101 / 0102 differ"
}
tree_ok "$DEPLOY" $COMMIT
MIG="$DEPLOY/supabase/target-migrations"
[ "$(ls "$MIG" | wc -l | tr -d ' ')" = 151 ] && [ "$(ls "$MIG" | tail -1)" = 0151_ventas_anular_deshacer_entrega.sql ] \
  && [ "$(ls "$MIG" | awk -F_ '{printf "%04d\n", NR}' | paste -sd,)" = "$(ls "$MIG" | cut -c1-4 | paste -sd,)" ] || stop "L1 the 0151 tree must hold exactly 0001…0151, contiguous"
[ "$(sha256sum "$MIG/0103_documents_whatsapp_receipts.sql" | cut -c1-64)" = $SHA_0103 ] && [ "$(sha256sum "$MIG/0104_purchase_payments_instruments.sql" | cut -c1-64)" = $SHA_0104 ] \
  && [ "$(sha256sum "$MIG/0105_mp_pending_classification_performance.sql" | cut -c1-64)" = $SHA_0105 ] && [ "$(sha256sum "$MIG/0106_pending_expenses.sql" | cut -c1-64)" = $SHA_0106 ] && [ "$(sha256sum "$MIG/0107_pending_expense_commit_check.sql" | cut -c1-64)" = $SHA_0107 ] \
  && [ "$(sha256sum "$MIG/0108_collection_reversal.sql" | cut -c1-64)" = $SHA_0108 ] && [ "$(sha256sum "$MIG/0109_profile_names.sql" | cut -c1-64)" = $SHA_0109 ] \
  && [ "$(sha256sum "$MIG/0110_payables_supplier_link_calendar.sql" | cut -c1-64)" = $SHA_0110 ] \
  && [ "$(sha256sum "$MIG/0111_wa_invoice_receiver_mp_link.sql" | cut -c1-64)" = $SHA_0111 ] && [ "$(sha256sum "$MIG/0112_declared_collections.sql" | cut -c1-64)" = $SHA_0112 ] && [ "$(sha256sum "$MIG/0113_fin_movement_history.sql" | cut -c1-64)" = $SHA_0113 ] && [ "$(sha256sum "$MIG/0114_fin_statement_charges.sql" | cut -c1-64)" = $SHA_0114 ] && [ "$(sha256sum "$MIG/0115_fin_instrument_precut_debit.sql" | cut -c1-64)" = $SHA_0115 ] && [ "$(sha256sum "$MIG/0116_caja_movements_transfers.sql" | cut -c1-64)" = $SHA_0116 ] && [ "$(sha256sum "$MIG/0117_expense_paid_supplier_rectify.sql" | cut -c1-64)" = $SHA_0117 ] && [ "$(sha256sum "$MIG/0118_issued_instrument_payment_date.sql" | cut -c1-64)" = $SHA_0118 ] && [ "$(sha256sum "$MIG/0119_todas_las_operaciones.sql" | cut -c1-64)" = $SHA_0119 ] && [ "$(sha256sum "$MIG/0120_todas_las_operaciones_detalle.sql" | cut -c1-64)" = $SHA_0120 ] && [ "$(sha256sum "$MIG/0121_cuentas_a_pagar_plan_pagos.sql" | cut -c1-64)" = $SHA_0121 ] && [ "$(sha256sum "$MIG/0122_caja_flujo_de_caja.sql" | cut -c1-64)" = $SHA_0122 ] && [ "$(sha256sum "$MIG/0123_cartera_cheques_endoso.sql" | cut -c1-64)" = $SHA_0123 ] && [ "$(sha256sum "$MIG/0124_gastos_anular_y_editar.sql" | cut -c1-64)" = $SHA_0124 ] && [ "$(sha256sum "$MIG/0125_alimento_recetas_fabricaciones_cierre.sql" | cut -c1-64)" = $SHA_0125 ] && [ "$(sha256sum "$MIG/0126_alimento_costo_y_resultados.sql" | cut -c1-64)" = $SHA_0126 ] && [ "$(sha256sum "$MIG/0127_gastos_etiquetas.sql" | cut -c1-64)" = $SHA_0127 ] && [ "$(sha256sum "$MIG/0128_alimento_ingrediente_por_seccion.sql" | cut -c1-64)" = $SHA_0128 ] && [ "$(sha256sum "$MIG/0129_produccion_sin_asignaciones.sql" | cut -c1-64)" = $SHA_0129 ] && [ "$(sha256sum "$MIG/0130_gastos_revertir_pago.sql" | cut -c1-64)" = $SHA_0130 ] && [ "$(sha256sum "$MIG/0131_produccion_edicion_y_conteos.sql" | cut -c1-64)" = $SHA_0131 ] && [ "$(sha256sum "$MIG/0132_operaciones_sin_par_mp.sql" | cut -c1-64)" = $SHA_0132 ] && [ "$(sha256sum "$MIG/0133_retiro_socio_desde_tabla.sql" | cut -c1-64)" = $SHA_0133 ] && [ "$(sha256sum "$MIG/0134_wa_memoria_conversacion.sql" | cut -c1-64)" = $SHA_0134 ] && [ "$(sha256sum "$MIG/0135_factura_a_y_debcred_mp.sql" | cut -c1-64)" = $SHA_0135 ] && [ "$(sha256sum "$MIG/0136_factura_a_pedido_entregado.sql" | cut -c1-64)" = $SHA_0136 ] && [ "$(sha256sum "$MIG/0137_filtro_comprobante_operaciones.sql" | cut -c1-64)" = $SHA_0137 ] && [ "$(sha256sum "$MIG/0138_compra_insumos_varios.sql" | cut -c1-64)" = $SHA_0138 ] && [ "$(sha256sum "$MIG/0139_redondeo_mp_cheque_insumo.sql" | cut -c1-64)" = $SHA_0139 ] && [ "$(sha256sum "$MIG/0140_corte_mp_y_saldo_inicial_caja.sql" | cut -c1-64)" = $SHA_0140 ] && [ "$(sha256sum "$MIG/0141_quitar_flete_asignado.sql" | cut -c1-64)" = $SHA_0141 ] && [ "$(sha256sum "$MIG/0142_anular_gasto_esperando_mp.sql" | cut -c1-64)" = $SHA_0142 ] && [ "$(sha256sum "$MIG/0143_facturar_cobros_mp.sql" | cut -c1-64)" = $SHA_0143 ] && [ "$(sha256sum "$MIG/0144_fecha_pago_y_operaciones.sql" | cut -c1-64)" = $SHA_0144 ] && [ "$(sha256sum "$MIG/0145_operaciones_importe.sql" | cut -c1-64)" = $SHA_0145 ] && [ "$(sha256sum "$MIG/0146_comprobantes_duplicados_anular_nc.sql" | cut -c1-64)" = $SHA_0146 ] && [ "$(sha256sum "$MIG/0147_revertir_pago_de_cuota.sql" | cut -c1-64)" = $SHA_0147 ] && [ "$(sha256sum "$MIG/0148_vincular_mp_misma_fecha.sql" | cut -c1-64)" = $SHA_0148 ] && [ "$(sha256sum "$MIG/0149_wa_retiro_socios.sql" | cut -c1-64)" = $SHA_0149 ] && [ "$(sha256sum "$MIG/0150_flujo_detalle_y_retiro_nombres.sql" | cut -c1-64)" = $SHA_0150 ] && [ "$(sha256sum "$MIG/0151_ventas_anular_deshacer_entrega.sql" | cut -c1-64)" = $SHA_0151 ] \
  || stop "L1 sha256 of 0103 / 0104 / 0105 / 0106 / 0107 / 0108 / 0110 / 0111 / 0112 / 0113 / 0114 / 0115 / 0116 / 0117 / 0118 / 0119 / 0120 / 0121 / 0122 / 0123 / 0124 / 0125 / 0126 / 0127 / 0128 / 0129 / 0130 / 0131 / 0132 / 0133 / 0134 / 0135 / 0136 / 0137 / 0138 / 0139 / 0140 / 0141 / 0142 / 0143 / 0144 / 0145 / 0146 / 0147 / 0148 / 0149 / 0150 / 0151 differ from the approved ones"
tree_ok "$DEPLOY2" $COMMIT2
[ "$(ls "$DEPLOY2/supabase/target-migrations" | wc -l | tr -d ' ')" = 150 ] || stop "L1 the 0150 tree must hold exactly 0001…0150"
ok "L1 deployment trees: 0151 tree at ${COMMIT:0:7} (0001…0151; 0150 ${SHA_0150:0:12}, 0151 ${SHA_0151:0:12}) · 0150 tree at 54e85b9 (profile) · 0042 c98b9ef24aeb / 0046 0fee172d057b"

# ── L2 recovery point (post-0102) ───────────────────────────────────────────────────────────────────────────────────────────
RCPT="${BACKUP%.dump}.rehearsal"
[ -f "$BACKUP" ] && [ -f "$MANF" ] || stop "L2 backup or manifest missing ($BACKUP)"
[ -f "$RCPT" ] && grep -qx 'result=PASS' "$RCPT" || stop "L2 no PASS rehearsal receipt for $(basename "$BACKUP"): run restore-rehearsal-0101.sh on it first"
SHA_BACKUP=$(sha256sum "$BACKUP" | cut -c1-64); SHA_MANIFEST=$(sha256sum "$MANF" | cut -c1-64)
grep -qx "dump_sha256=$SHA_BACKUP" "$RCPT" || stop "L2 the backup is not the rehearsed file (sha256 differs from the receipt)"
grep -qx "manifest_sha256=$SHA_MANIFEST" "$RCPT" || stop "L2 the manifest is not the rehearsed one (sha256 differs from the receipt)"
grep -qx 'ledger|150|0150' "$MANF" && grep -q '^fkorphan|0|' "$MANF" || stop "L2 the manifest is not at 150 / 0150 (take it with backup-pre-0101.sh --at 0150) or has foreign-key orphans"
ok "L2 recovery point $(basename "$BACKUP") sha256 ${SHA_BACKUP:0:16} at 150 / 0150 (rehearsal receipt PASS $(sed -n 's/^at=//p' "$RCPT")) + manifest ${SHA_MANIFEST:0:16}"

# ── C / D connection ────────────────────────────────────────────────────────────────────────────────────────────────────────
edge_wa() { supabase functions list --project-ref "$REF" -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const a=JSON.parse(d.slice(d.search(/[\[{]/)));const f=(Array.isArray(a)?a:a.functions).map(x=>x.slug);console.log(f.includes('wa-gateway')?'DEPLOYED':'absent')}catch{console.log('unavailable')}})"; }
if [ -z "$LOCAL_DB" ]; then
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "C control plane: $REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY (${LINE:-not found})"
  EW=$(edge_wa)
  ok "C control plane $LINE · Edge function wa-gateway $EW (not touched by 0151)"
  echo "Pegá la contraseña de la BASE de PRODUCCIÓN con Shift+Insert (no se ve) y Enter:"
  read -rs PGPASSWORD; echo; PGPASSWORD=$(printf '%s' "$PGPASSWORD" | tr -d '\r\n'); [ -n "$PGPASSWORD" ] || stop "empty password"
  export PGPASSWORD PGHOST="$HOST" PGPORT=5432 PGUSER="postgres.$REF" PGDATABASE=postgres PGSSLMODE=require
  psqlc() { docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE "$CLIENT" psql -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://$PGUSER:$(node -e 'process.stdout.write(encodeURIComponent(process.env.PGPASSWORD))')@$PGHOST:$PGPORT/$PGDATABASE?sslmode=require"
  PROD=(--production --expected-project-ref "$REF" --forbidden-refs "$LEGACY_REFS" --confirm-project "$REF")
else
  EW=n/a
  psqlc() { docker exec -i "$CLIENT" psql -U postgres -d "$LOCAL_DB" -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://postgres:postgres@127.0.0.1:5432/$LOCAL_DB"
  PROD=()
fi
# step 0150 → 0151 from the 4087684 tree; the POST_0150 profile from the 54e85b9 tree (the runner refuses files beyond --to)
INC()  { (cd "$DEPLOY"  && node scripts/target-db/apply-incremental.mjs --from 0150 --to 0151 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0150 --confirm-to 0151} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
INC2() { (cd "$DEPLOY2" && node scripts/target-db/apply-incremental.mjs --from 0149 --to 0150 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0149 --confirm-to 0150} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
FP=$(psqlc -c "SELECT (to_regclass('migration_ledger.applied') IS NOT NULL) || '|' || (to_regclass('public.perfiles') IS NOT NULL) || '|' || (to_regclass('public.purchases') IS NOT NULL) || '|' || (to_regnamespace('sim') IS NULL)" | grep '|')
[ "$FP" = "true|true|true|true" ] || stop "D1 not the production ERP database (or authentication failed)"
ok "D1 database fingerprint $FP"
manifest() { { echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | psqlc -v ON_ERROR_STOP=1 -f -; }
# money / instrument totals and the pending view timing as ADMIN (read-only)
widened() { psqlc -c "SELECT 'w|perfiles|' || count(*) || '|' || coalesce(md5(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text)), 'empty') FROM public.perfiles t
  UNION ALL SELECT 'w|money|' || (SELECT count(*) FROM public.financial_operation) || '|' || (SELECT count(*) FROM public.financial_posting) || '|' || (SELECT coalesce(sum(signed_amount), 0) FROM public.financial_posting)
  UNION ALL SELECT 'w|instruments|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) || '|' || coalesce(sum(amount) FILTER (WHERE direction = 'ISSUED' AND estado = 'ISSUED'), 0) FROM public.financial_instrument)
  UNION ALL SELECT 'w|supplier_ledger|' || (SELECT count(*) || '|' || coalesce(sum(signed_amount), 0) FROM public.supplier_ledger)
  UNION ALL SELECT 'w|expense_payable|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) FROM public.expense_payable) || '|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) FROM public.expense_payable_payment)
  UNION ALL SELECT 'w|allocations|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) FROM public.purchase_payment_allocation)
  UNION ALL SELECT 'w|purchases|' || (SELECT count(*) || '|' || count(*) FILTER (WHERE is_current) || '|' || coalesce(sum(amount_total) FILTER (WHERE is_current), 0) FROM public.purchases)
  UNION ALL SELECT 'w|fiscal|' || (SELECT count(*) FROM public.fiscal_document) || '|' || (SELECT coalesce(sum(tax_amount), 0) FROM public.fiscal_document_component)
  UNION ALL SELECT 'w|collections|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) FROM public.collections)
  UNION ALL SELECT 'w|client_ledger|' || (SELECT count(*) || '|' || coalesce(sum(signed_amount), 0) FROM public.client_ledger)
  UNION ALL SELECT 'w|mp_allocation|' || (SELECT count(*) || '|' || coalesce(sum(amount), 0) FROM public.mp_client_allocation)
  UNION ALL SELECT 'w|mp_payer_map|' || (SELECT count(*) || '|' || count(*) FILTER (WHERE activo) FROM public.mp_payer_client_map)
  UNION ALL SELECT 'w|mp_movements|' || (SELECT count(*) FROM public.mp_financial_movement) || '|' || (SELECT count(*) FROM public.mp_reconciliation)" | grep '^w|'; }
# fin_customer_collections as ADMIN (read-only): the one re-created object — before and after must be the same rows and the same money
calendar() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '60s';" \
  -c "SELECT 'cal|' || count(*) || '|' || coalesce(sum(amount) FILTER (WHERE counts_for_customer), 0) || '|' || count(*) FILTER (WHERE counts_for_customer) || '|declared=' || count(*) FILTER (WHERE origin = 'DECLARED_MP') || '|' || md5(coalesce(string_agg(row_id || ':' || amount || ':' || status, ',' ORDER BY row_id), '')) FROM fin_customer_collections" -c "ROLLBACK;" | grep '^cal|'; }
history() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '8s';" \
  -c "SELECT 'hist|' || (r ->> 'total') || '|' || jsonb_array_length(r -> 'rows') FROM (SELECT fin_movement_history() AS r) x" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_movement_history(NULL, NULL, NULL, NULL, 'mercado', NULL, 50, 9000);" -c "ROLLBACK;" \
  | sed -n -e 's/^\(hist|.*\)$/\1/p' -e 's/^Execution Time: \([0-9.]*\) ms$/ms|\1/p' | paste -sd'|'; }
charges() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" \
  -c "SELECT 'chg|' || a.nombre || '|' || coalesce(string_agg(p.status || ':' || coalesce(p.kind, '-') || '=' || p.n || '/' || p.s, ',' ORDER BY p.status, p.kind), 'none') || '|wrong=' || coalesce(sum(p.wrong), 0)
        FROM (SELECT id, nombre FROM financial_account WHERE account_type = 'BANK_ACCOUNT' AND activo) a
        LEFT JOIN LATERAL (SELECT x.status, x.kind, count(*) AS n, sum(x.signed_amount) AS s,
               count(*) FILTER (WHERE x.status = 'PROPOSED' AND x.description_raw ~* '^(48HS|DEBITO|DEBIN|DB |DEB\\.|TRANSF|CR |INTERESES|VARIOS)') AS wrong
          FROM fin_statement_charge_proposals(a.id) x GROUP BY x.status, x.kind) p ON true GROUP BY a.nombre ORDER BY a.nombre;" -c "ROLLBACK;" | grep '^chg|'; }
precut() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" \
  -c "SELECT 'pc|' || count(*) || '|' || coalesce(sum((SELECT count(*) FROM fin_instrument_precut_candidates(i.id))), 0) FROM financial_instrument i WHERE i.direction = 'ISSUED' AND i.estado = 'ISSUED'" \
  -c "SELECT * FROM fin_instrument_precut_candidates('00000000-0000-0000-0000-000000000000')" -c "ROLLBACK;" \
  | sed -n -e 's/^\(pc|.*\)$/\1/p' -e 's/.*\(INSTRUMENT_NOT_FOUND\).*/nf/p' | paste -sd'|'; }
transfers() { psqlc -c "SELECT 'trf|' || count(DISTINCT o.id) || '|' || md5(coalesce(string_agg(o.id || ':' || p.financial_account_id || ':' || p.signed_amount || ':' || p.effective_date, ',' ORDER BY o.id, p.id), '')) FROM public.financial_operation o JOIN public.financial_posting p ON p.financial_operation_id = o.id WHERE o.operation_type::text = 'TRANSFER'" | grep '^trf|'; }
movlist() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" \
  -c "SELECT 'ml|' || (r ->> 'total') || '|' || (r ->> 'lines_total') || '|' || jsonb_array_length(r -> 'rows') FROM (SELECT fin_movement_list() r) x" \
  -c "SELECT 'mp|' || (fin_movement_list(p_pending => 'MP_CLASIFICAR') ->> 'total') || '|' || (SELECT sum(item_count) FROM fin_mp_pending_summary WHERE bucket LIKE 'PENDING_%')" \
  -c "SELECT 'in|' || (fin_movement_list(p_pending => 'ENTRADA_SIN_VINCULAR', p_scope => 'CURRENT') ->> 'total') || '|' || (SELECT item_count FROM fin_mp_pending_summary WHERE bucket = 'UNLINKED_CURRENT')" \
  -c "SELECT 'ex|' || (fin_movement_list(p_pending => 'GASTO_SIN_CLASIFICAR') ->> 'total') || '|' || (SELECT count(*) FROM fin_expense_pending_classification WHERE status = 'SIN_CLASIFICAR')" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_movement_list();" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_movement_list(p_offset => 9000);" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_movement_list(p_pending => 'ENTRADA_SIN_VINCULAR', p_scope => 'CURRENT');" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_movement_list(p_pending => 'MP_CLASIFICAR');" -c "ROLLBACK;" \
  | sed -n -e 's/^\(\(ml\|mp\|in\|ex\)|.*\)$/\1/p' -e 's/^Execution Time: \([0-9.]*\) ms$/ms|\1/p' | paste -sd' '; }
feedreport() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated;" \
  -c "SELECT 'feed|' || (SELECT count(*) || '|' || coalesce(sum(cost_amount), 0) || '|' || coalesce(sum(freight_cost), 0) || '|parts=' || (count(*) - count(DISTINCT purchase_root_id)) FROM public.report_feed_purchase)
        || '|' || (SELECT coalesce(md5(string_agg(feed_ingredient_id || ':' || period || ':' || cost_per_kg, ',' ORDER BY feed_ingredient_id, period)), 'none') FROM public.report_feed_ingredient_cost_month)" -c "ROLLBACK;" \
  | grep '^feed|'; }
viewms() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '60s';" -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT bucket, item_count, amount FROM fin_mp_pending_summary;" -c "ROLLBACK;" \
  | sed -n 's/^Execution Time: \([0-9.]*\) ms$/\1/p'; }

# every account balance (sum of its postings) — 0120 must not move any
balances() { psqlc -c "SELECT 'bal|' || string_agg(a.nombre || '=' || coalesce((SELECT sum(p.signed_amount) FROM public.financial_posting p WHERE p.financial_account_id = a.id), 0), ',' ORDER BY a.nombre, a.id) FROM public.financial_account a" | grep '^bal|'; }
# row fingerprints of what 0117 / 0120 write to when used: purchases and their lines / attachments, allocations, supplier ledger, pending
# expenses, Mercado Pago links, instruments, fiscal documents and components (the received invoices stay intact)
# 0140: purchase_mp_settlement gains rounding (default 0), 0146: fiscal_document gains cancels_document_id (NULL): the fingerprint leaves those new columns out (their rows must not change)
fingerprints() { psqlc -c "$(for x in purchases purchase_line purchase_attachment purchase_payment_allocation supplier_ledger expense_payable expense_payable_payment purchase_mp_link purchase_mp_settlement freight_allocation financial_instrument fiscal_document fiscal_document_component; do
    printf "SELECT 'fp|%s|' || count(*) || '|' || coalesce(md5(string_agg((to_jsonb(t) - 'pedido_id' - 'rounding' - 'cancels_document_id')::text, E'\\n' ORDER BY (to_jsonb(t) - 'pedido_id' - 'rounding' - 'cancels_document_id')::text)), 'empty') FROM public.%s t UNION ALL " "$x" "$x"; done | sed 's/ UNION ALL $//')" | grep '^fp|'; }
# fin_purchase_audit as ADMIN (read-only): its rows = the purchase audit rows
paudit() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SELECT 'pa|' || (SELECT count(*) FROM public.audit_events WHERE entity_type = 'purchases' AND entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" -c "SELECT 'pa|' || count(*) FROM fin_purchase_audit" -c "ROLLBACK;" | grep '^pa|' | cut -d'|' -f2 | paste -sd'|' | sed 's/^/pa|/'; }

# 0119: the new list as ADMIN (read-only): total, the pending rows, and two timed calls
oplist() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" \
  -c "SELECT 'opl|' || (fin_operation_list() ->> 'total') || '|' || (fin_operation_list(p_estado => 'PENDIENTE') ->> 'total') || '|' || (fin_operation_list(p_tipo => 'TRANSFERENCIA', p_estado => 'COMPLETADA') ->> 'total')" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_operation_list();" -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_operation_list(p_search => 'pago');" -c "ROLLBACK;" \
  | sed -n -e 's/^\(opl|.*\)$/\1/p' -e 's/^Execution Time: \([0-9.]*\) ms$/ms|\1/p' | paste -sd' '; }

# 0121 / 0122 as ADMIN (read-only): the due list adds up to the calendar; the cash flow (six months to today) closes on every posting; timed
newread() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '30s';" \
  -c "SELECT 'due|' || (SELECT count(*) FROM fin_payables_due) || '|' || ((SELECT coalesce(sum(amount), 0) FROM fin_payables_due) = (SELECT coalesce(sum(amount), 0) FROM fin_payment_calendar))" \
  -c "SELECT 'cf|' || ((j ->> 'opening')::numeric + (SELECT coalesce(sum((x ->> 'net')::numeric), 0) FROM jsonb_array_elements(j -> 'net') x) = (SELECT coalesce(sum(signed_amount), 0) FROM financial_posting WHERE effective_date <= current_date)) FROM (SELECT fin_cash_flow((date_trunc('month', current_date) - interval '5 months')::date, current_date, 'MONTH') AS j) q" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT * FROM fin_payables_due;" \
  -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT fin_cash_flow((date_trunc('month', current_date) - interval '5 months')::date, current_date, 'MONTH');" -c "ROLLBACK;" \
  | sed -n -e 's/^\(\(due\|cf\)|.*\)$/\1/p' -e 's/^Execution Time: \([0-9.]*\) ms$/ms|\1/p' | paste -sd' '; }

controls() {
  PRE=$(psqlc -v ON_ERROR_STOP=1 -f - < "$HERE/preflight-0151.sql")
  [ -n "$LOCAL_DB" ] && PRE=$(echo "$PRE" | grep -v '^check|1_IDENTIDAD|FAIL|database postgres.*:: got '"$LOCAL_DB"'|truetruetruetrue$' | grep -vE '^check\|4_ESTADO\|(FAIL|UNKNOWN)\|the transfer 9593')   # a local copy has its own cut and transfers: production facts
  echo "$PRE" | grep -q '^check|' || stop "D2 preflight query failed: $(echo "$PRE" | head -2)"
  BAD=$(echo "$PRE" | grep '^check|' | grep -v '|PASS|')
  [ -z "$BAD" ] || { echo "$BAD"; stop "D2 read-only preflight has failing checks"; }
  ok "D2 read-only preflight: $(echo "$PRE" | grep -c '^check|.*|PASS|') checks PASS (ledger 150 / 0150, digests, locks, 0151 not applied yet (no void / undeliver RPCs, pedidos without voided_by, the 14-column sales view, the 0100 guard), what it uses present, the 0100 responsible invariant, every delivered order charged its total, definers 187, no foreign-key orphan)"
  echo "$PRE" | grep '^info|' | grep -E 'bot|operations|pending|supplier|instruments|profiles|BNA cut|client cheques|issued documents' | sed 's/^/      /'
  P0=$(INC2 --verify-profile ADR025_POST_0150 --verify-only)
  # the 0102 install-time "BOT OFF" check is the only one tolerated, and only as "enabled by the owner" (one config row, ≥1 sender)
  P0M=$(echo "$P0" | grep ' MAL ' | grep -vE '^    MAL  0102 BOT OFF: .* :: config=1\|sender=[1-9][0-9]*$')
  echo "$P0" | grep -q 'RESULT: \(NO-OP\|ABORTED (VERIFY)\)' && [ -z "$P0M" ] || { echo "$P0" | grep -E ' MAL |✗'; stop "D2b ADR025_POST_0150 is not fully PASS"; }
  ok "D2b ADR025_POST_0150 --verify-only: $(echo "$P0" | grep -c '^    OK ') OK, 0 MAL (bot state: $(echo "$P0" | sed -n 's/^    MAL  0102 BOT OFF: .* :: //p' | head -1 | sed 's/^$/off/') — enabled by the owner)"
  NOW=$(manifest); echo "$NOW" | grep -qE '^(ERROR|psql:)' && stop "D3 manifest query failed: $(echo "$NOW" | grep -m1 -E '^(ERROR|psql:)')"
  echo "$NOW" > "$T/now.manifest"
  CH=$(diff <(grep -E '^(table|ledger|objects|acl|defs)\|' "$MANF" | grep -v '^table|wa\.' | sort) <(grep -E '^(table|ledger|objects|acl|defs)\|' "$T/now.manifest" | grep -v '^table|wa\.' | sort) | grep '^[<>]' | cut -c3- | cut -d'|' -f1-2 | sort -u)
  [ -z "$CH" ] || stop "D3 the database changed since the backup ($(echo "$CH" | wc -l | tr -d ' ') item(s): $(echo "$CH" | head -8 | tr '\n' ' ')): a restore to that point would LOSE these changes — take a new backup (backup-pre-0101.sh --at 0149), rehearse it, and pass it with --backup"
  ok "D3 no change since the backup: $(grep -c '^table|' "$T/now.manifest") tables (rows + content; wa.* excepted: live bot), ledger, objects, privileges and structure identical"
  V0=$(viewms); echo "      fin_mp_pending_summary as ADMIN before: ${V0:-n/a} ms"
  FEED0=$(feedreport); echo "      feed purchases as ADMIN before (feed|rows|cost|freight|parts|cost per ingredient md5): ${FEED0:-n/a}"
  CAL0=$(calendar); echo "$CAL0" | grep -q '^cal|' || stop "D3c cannot read fin_customer_collections as ADMIN"
  echo "      fin_customer_collections as ADMIN: $(echo "$CAL0" | cut -d'|' -f2-5)"
  psqlc -c "SELECT '|cut=' || (SELECT count(*) FROM public.fin_statement_cutover WHERE superseded_at IS NULL) || '|matches=' || (SELECT count(*) FROM public.fin_statement_match WHERE reversed_at IS NULL) || '|'" > "$T/before.cut"
  BANKTAX0=$(psqlc -c "SELECT count(*) FROM public.bank_tax_charge" | tr -d ' ')
  BOOKED0=$(psqlc -c "SELECT count(*) FROM public.fin_statement_charge_booking" | tr -d ' ')
  CHG0=$(charges); echo "$CHG0" | grep -q '^chg|' || stop "D3c cannot read the charge proposals as ADMIN"
  TRF0=$(transfers); echo "$TRF0" | grep -q '^trf|' || stop "D3c cannot read the transfers"
  AUD0=$(psqlc -c "SELECT coalesce(max(id), 0) FROM public.audit_events" | tr -d ' ')   # P2: the audit rows written from here on
  BAL0=$(balances); echo "$BAL0" | grep -q '^bal|' || stop "D3c cannot read the account balances"
  FP0=$(fingerprints); [ "$(echo "$FP0" | grep -c '^fp|')" = 13 ] || stop "D3c cannot read the purchase / allocation / fiscal fingerprints: $(echo "$FP0" | head -2)"
  echo "      fiscal documents: $(echo "$FP0" | grep '^fp|fiscal_document|' | cut -d'|' -f3) · purchases: $(echo "$FP0" | grep '^fp|purchases|' | cut -d'|' -f3) · allocations: $(echo "$FP0" | grep '^fp|purchase_payment_allocation|' | cut -d'|' -f3)"
  PINV0=$(psqlc -c "SELECT count(*) FROM public.audit_events WHERE action = 'PAY_INVOICE'" | tr -d ' ')
  PEND0=$(psqlc -c "SELECT (SELECT count(*) FROM public.fin_expense_payables WHERE pending > 0) + (SELECT count(*) FROM public.fin_purchase_payment_status WHERE amount_total - debited - other_payments > 0)
     + (SELECT count(*) FROM public.financial_instrument i WHERE i.direction::text = 'ISSUED' AND i.estado::text = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM public.purchase_payment_allocation a WHERE a.financial_instrument_id = i.id))
     + (SELECT count(*) FROM public.financial_instrument WHERE direction::text = 'RECEIVED' AND estado::text IN ('RECEIVED', 'DEPOSITED')) + (SELECT count(*) FROM public.fin_transfer_intent WHERE status = 'PENDIENTE')
     + (SELECT count(*) FROM public.purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM public.purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id)
          AND NOT EXISTS (SELECT 1 FROM public.purchase_annulment a WHERE a.purchase_root_id = l.purchase_root_id))" | tr -d ' ')   # 0143: an annulled one is not a row
  W0=$(widened); [ "$(echo "$W0" | grep -c '^w|')" = 13 ] || stop "D3b cannot read the profile / money / instrument / supplier-ledger / pending-expense / allocation / purchase / fiscal / collection / client-ledger / MP totals: $W0"
  echo "$W0" > "$T/before.w"
  DRY=$(INC --dry-run); echo "$DRY" | grep -vE 'RESULT|DRY-RUN' | sed 's/^/      /'
  echo "$DRY" | grep -q 'state AT_FROM; pending 0151$' && echo "$DRY" | grep -q "0151  ${SHA_0151:0:12}  PENDING" \
    && echo "$DRY" | grep -q 'RESULT: DRY-RUN OK' || stop "D4 runner dry-run did not report exactly: 150 rows verified, 0151 pending"
  ok "D4 runner dry-run 0150 → 0151: 150 rows verified (full sha256), 0151 ${SHA_0151:0:12} PENDING, nothing written"
}
controls

if [ "$MODE" = preflight ]; then
  unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
  echo "APPLY PREFLIGHT 0151: PASS — nothing was written. To apply: bash integrations/whatsapp/production/apply-0151.sh apply --backup $BACKUP"
  exit 0
fi

# ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
echo "Every control PASS. To apply 0151 to ${LOCAL_DB:-granja-santo-tomas-v1} (ventas con IVA; anular un pedido entregado; volver a pendiente; nothing is written) type exactly:  APLICAR 0151"
# typed at the terminal; only a local test may pass it as APPLY_CONFIRM
if [ -n "$LOCAL_DB" ] && [ -n "${APPLY_CONFIRM:-}" ]; then CONFIRM=$APPLY_CONFIRM; else read -r CONFIRM < /dev/tty; fi
CONFIRM=$(printf '%s' "$CONFIRM" | tr -d '\r')
[ "$CONFIRM" = "APLICAR 0151" ] || stop "confirmation not given"
APPLIED=1
OUT=$(INC --verify-profile ADR025_POST_0151); echo "$OUT" | grep -v '^    OK '
echo "$OUT" | grep -q "0151  ${SHA_0151:0:12}  APPLIED" \
  && echo "$OUT" | grep -q 'starting ledger: 150 · ending ledger: 151' && echo "$OUT" | grep -q 'RESULT: APPLIED 0150→0151' && ! echo "$OUT" | grep -q ' MAL ' && P1=PASS || P1=FAIL
echo "$P1  P1 0151 applied once, ledger 150 → 151, ADR025_POST_0151: $(echo "$OUT" | grep -c '^    OK ') OK, $(echo "$OUT" | grep -c ' MAL ') MAL"
P2V=$(psqlc -c "SELECT (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied) || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version = '0151')
   || '|rpcs=' || (SELECT string_agg(p.proname || ':' || p.prosecdef::text || has_function_privilege('anon', p.oid, 'EXECUTE')::text || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text || has_function_privilege('service_role', p.oid, 'EXECUTE')::text, ',' ORDER BY p.proname)
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('fin_operation_list', 'fin_operation_timeline', 'pay_purchase_invoice', 'set_payment_plan', 'pay_plan_item', 'issue_plan_item_instruments', 'fin_cash_flow', 'endorse_cheque_to_payable', 'annul_expense', 'close_feed_month', 'allocate_feed_freight', 'set_purchase_tag', 'set_feed_purchase_parts', 'register_cash_opening', 'unallocate_feed_freight', 'attach_fiscal_document_file', 'change_expense_payment_date', 'register_sale_credit_note', 'annul_sale_fiscal_document'))
   || '|invoice_payments=' || (SELECT count(*) FROM public.audit_events WHERE action = 'PAY_INVOICE')
   || '|overalloc=' || (SELECT count(*) FROM public.purchases p WHERE p.is_current AND p.supplier_id IS NOT NULL AND purchase_allocated_amount(purchase_chain_root(p.id)) > p.amount_total)
   || '|booked=' || (SELECT count(*) FROM public.fin_statement_charge_booking)
   || '|bank_tax=' || (SELECT count(*) FROM public.bank_tax_charge)
   || '|cut=' || (SELECT count(*) FROM public.fin_statement_cutover WHERE superseded_at IS NULL) || '|matches=' || (SELECT count(*) FROM public.fin_statement_match WHERE reversed_at IS NULL)
   || '|guards=' || (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND tgname IN ('trg_mp_client_allocation_manual_guard', 'trg_mp_payer_client_map_guard'))
   || '|ops=' || (SELECT count(*) FROM public.financial_operation o WHERE EXISTS (SELECT 1 FROM public.financial_posting p WHERE p.financial_operation_id = o.id))
   || '|definers=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')
   || '|audit_new=' || coalesce((SELECT string_agg(entity_type || ':' || action, ',' ORDER BY id) FROM public.audit_events WHERE id > ${AUD0:-0}), 'none')")
FEED1=$(feedreport)
W1=$(widened); V1=$(viewms); NR=$(newread); CAL=$(calendar); H=$(history); CHG2=$(charges); PC=$(precut); TRF1=$(transfers); ML=$(movlist); OPL=$(oplist); BAL1=$(balances); FP1=$(fingerprints); PA=$(paudit)
CUTS0=$(sed -n 's/.*|cut=\([0-9]*\)|matches=\([0-9]*\)|.*/\1:\2/p' "$T/before.cut" 2>/dev/null)
OPS=$(echo "$P2V" | sed -n 's/.*|ops=\([0-9]*\)|.*/\1/p'); HMS=$(echo "$H" | sed -n 's/.*|ms|\([0-9.]*\)$/\1/p')
# 0133: Todas las operaciones leaves out the bookkeeping pair (provisional + release) of every CLASSIFIED Mercado Pago outflow
MPPAIR=$(psqlc -c "SELECT count(*) FROM public.mp_pending_outflow_resolution" | tr -d ' ')
# 0145: a payment date change hides the replaced payment and its reversal (2 operations each)
DCPAIR=$(psqlc -c "SELECT count(*) FROM public.expense_payment_date_change" | tr -d ' ')
# a Mercado Pago expense still to link is a row of the list (in the total) but its state is «Pagado», not «Pendiente» (0120): out of the pending count
MPLINK=$(psqlc -c "SELECT count(*) FROM public.purchase_mp_link l WHERE NOT EXISTS (SELECT 1 FROM public.purchase_mp_settlement s WHERE s.purchase_root_id = l.purchase_root_id) AND NOT EXISTS (SELECT 1 FROM public.purchase_annulment a WHERE a.purchase_root_id = l.purchase_root_id)" | tr -d ' ')
[ "$(echo "$P2V" | sed -e 's/|ops=[0-9]*|/|ops=N|/' -e 's/|cut=[0-9]*|matches=[0-9]*|/|cut=C|/')" = "151|0151|1|rpcs=allocate_feed_freight:truefalsetruefalse,annul_expense:truefalsetruefalse,annul_sale_fiscal_document:truefalsetruefalse,attach_fiscal_document_file:truefalsetruefalse,change_expense_payment_date:truefalsetruefalse,close_feed_month:truefalsetruefalse,endorse_cheque_to_payable:truefalsetruefalse,fin_cash_flow:truefalsetruefalse,fin_operation_list:truefalsetruefalse,fin_operation_timeline:truefalsetruefalse,issue_plan_item_instruments:truefalsetruefalse,pay_plan_item:truefalsetruefalse,pay_purchase_invoice:truefalsetruefalse,register_cash_opening:truefalsetruefalse,register_sale_credit_note:truefalsetruefalse,set_feed_purchase_parts:truefalsetruefalse,set_payment_plan:truefalsetruefalse,set_purchase_tag:truefalsetruefalse,unallocate_feed_freight:truefalsetruefalse|invoice_payments=$PINV0|overalloc=0|booked=$BOOKED0|bank_tax=$BANKTAX0|cut=C|guards=2|ops=N|definers=189|audit_new=none" ] \
  && [ "$(echo "$P2V" | sed -n 's/.*|cut=\([0-9]*\)|matches=\([0-9]*\)|.*/\1:\2/p')" = "$CUTS0" ] && [ "$W1" = "$(cat "$T/before.w")" ] && [ "$CAL" = "$CAL0" ] \
  && [ "$BAL1" = "$BAL0" ] && [ "$FP1" = "$FP0" ] && echo "$PA" | grep -qE '^pa\|([0-9]+)\|\1$' \
  && [ "$(echo "$OPL" | sed -n 's/.*opl|\([0-9]*\)|\([0-9]*\)|.*/\1 \2/p')" = "$(( OPS - 2 * MPPAIR - 2 * DCPAIR + PEND0 )) $(( PEND0 - MPLINK ))" ] \
  && [ "$(echo "$OPL" | grep -o 'ms|[0-9.]*' | wc -l)" = 2 ] && echo "$OPL" | grep -o 'ms|[0-9.]*' | cut -d'|' -f2 | awk '$1 >= 4000 {bad=1} END {exit bad}' \
  && [ "$CHG2" = "$CHG0" ] && echo "$PC" | grep -qE '^pc\|[0-9]+\|[0-9]+\|nf$' && [ "$TRF1" = "$TRF0" ] \
  && [ "$(echo "$ML" | sed -n 's/.*ml|\([0-9]*\)|\([0-9]*\)|.*/\1 \2/p' | awk '{print $1 - $2}')" = "$OPS" ] \
  && echo "$ML" | grep -qE 'mp\|([0-9]+)\|\1( |$)' && echo "$ML" | grep -qE 'in\|([0-9]+)\|\1( |$)' && echo "$ML" | grep -qE 'ex\|([0-9]+)\|\1( |$)' \
  && [ "$(echo "$ML" | grep -o 'ms|[0-9.]*' | wc -l)" = 4 ] && echo "$ML" | grep -o 'ms|[0-9.]*' | cut -d'|' -f2 | awk '$1 >= 4000 {bad=1} END {exit bad}' \
  && [ "$(echo "$H" | cut -d'|' -f1-3)" = "hist|$OPS|$(( OPS < 50 ? OPS : 50 ))" ] && [ -n "$HMS" ] && awk -v m="$HMS" 'BEGIN{exit !(m < 4000)}' \
  && echo "$NR" | grep -qE 'due\|[0-9]+\|true' && echo "$NR" | grep -q 'cf|true' && [ "$(echo "$NR" | grep -o 'ms|[0-9.]*' | wc -l)" = 2 ] \
  && echo "$NR" | grep -o 'ms|[0-9.]*' | cut -d'|' -f2 | awk '$1 >= 4000 {bad=1} END {exit bad}' \
  && echo "$FEED0" | grep -qE '^feed\|[0-9]+\|' && [ "$FEED1" = "$FEED0" ] && P2=PASS || P2=FAIL
echo "$P2  P2 ledger 151 / 0151; the feed purchase report identical (rows, amounts, freight, cost per ingredient and month); the RPCs (feed close, freight split, tags, annul, plan, pay item, item cheques, cash flow, endorsement, the 0119 ones) definer and authenticated only (+ register_sale_credit_note, annul_sale_fiscal_document); definers 189 (+ void_delivered_order, undeliver_order); nothing recorded and no audit row written; no invoice above what is allocated; every account balance and the P&L / supplier-ledger totals identical (no category is marked as feed yet); purchases, allocations, supplier ledger, pending expenses, Mercado Pago links, instruments and fiscal documents identical (fingerprints); the due list = the calendar and the cash flow closes on every posting (as ADMIN, < 4 s); Todas las operaciones, transfers, bookings, bank taxes, cut, matches, the history, the charge proposals and fin_movement_list as before :: $P2V · history $H · read models $NR"
echo "      feed purchases as ADMIN before → after (feed|rows|cost|freight|parts|cost per ingredient md5): $FEED0 → $FEED1"
echo "      Todas las operaciones as ADMIN (opl|total|pending|transfers · ms: first page, search): $OPL · expected total $(( OPS - 2 * MPPAIR - 2 * DCPAIR + PEND0 )) (operations − 2 × ${MPPAIR} classified Mercado Pago pairs + pending), pending $PEND0"
echo "      balances before → after: $BAL0 → $BAL1"
echo "      fingerprints before → after (table|rows|md5): $(echo "$FP0" | tr '\n' ' ') → $( [ "$FP1" = "$FP0" ] && echo identical || echo "$FP1" | tr '\n' ' ')"
echo "      fin_purchase_audit as ADMIN (pa|view rows|audit rows): $PA"
echo "      fin_movement_list as ADMIN (ml|total|lines|page · mp|ex|in: list total|indicator · ms per call): $ML"
echo "      totals before → after: $(cat "$T/before.w" | tr '\n' ' ') → $(echo "$W1" | tr '\n' ' ')"
[ "$W1" = "$(cat "$T/before.w")" ] || echo "      totals moved during the window: a WhatsApp / ERP operation recorded concurrently — review before any conclusion"
AFTER=$(manifest)
CHG=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) \
  | awk -F'|' -v widened=" $WIDENED " '($3 != $6 || $4 != $7) && $1 != "migration_ledger.applied" && $1 !~ /^wa\./ && index(widened, " " $1 " ") == 0 {print $1}')   # ledger rows: P2; wa.*: live bot (WA below)
WA=$(join -t'|' -1 2 -2 2 <(grep '^table|wa\.' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|wa\.' <<< "$AFTER" | sort -t'|' -k2,2) | awk -F'|' '($3 != $6 || $4 != $7) {print $1}' | tr '\n' ' ')
NEWT=$(comm -13 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
GONE=$(comm -23 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
BF="ok|0151 writes nothing"   # a view, two columns, functions: P3 proves every table unchanged (pedidos: same rows)
# the widened tables: their content digest changes with the new columns; their ROWS must not
WROWS=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) \
  | awk -F'|' -v widened=" $WIDENED " 'index(widened, " " $1 " ") > 0 && $3 != $6 {print $1}' | tr '\n' ' ')
[ -z "$CHG" ] && [ -z "$GONE" ] && [ -z "$WROWS" ] && [ "$NEWT" = "$NEW_TABLES" ] && [ "${BF%%|*}" = ok ] && P3=PASS || P3=FAIL
echo "$P3  P3 every table unchanged (rows + content), no new table: changed [${CHG}] widened with other rows [${WROWS}] removed [${GONE}] new [${NEWT}] · WhatsApp tables touched by the live bot: [${WA}]"
[ -n "$CHG" ] && echo "      a changed table can be concurrent ERP use during the window: review before any conclusion"
RE=$(INC --verify-profile ADR025_POST_0151)
echo "$RE" | grep -q 'RESULT: NO-OP' && ! echo "$RE" | grep -q ' MAL ' && P4=PASS || P4=FAIL
echo "$P4  P4 re-run (ADR025_POST_0151): $(echo "$RE" | grep 'RESULT:' | sed 's/^ *//')"
[ "$P4" = PASS ] || echo "$RE" | grep -E ' MAL |✗|state AT_|ending ledger' | sed 's/^/      /'
unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$P1$P2$P3$P4" = PASSPASSPASSPASS ]; then echo "APPLY 0151: PASS (ventas con IVA; anular un pedido entregado; volver a pendiente; nothing written). NEXT: post-0151, then push 4087684:main."; else echo "APPLY 0151: FAIL — STOP: do not continue; report this output (do NOT restore the backup: see release-0151.md; the rehearsed backup is ${SHA_BACKUP:0:16})"; fi
