#!/usr/bin/env bash
# 0112 — PRODUCTION apply of migration 0112 ONLY (0111 → 0112; granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), from the clean deployment tree
# of commit 5145001. 0112 (Lote 5, ADR-027): declared_collection / declared_collection_reversal, register / reverse / rectify_declared_collection
# and two internal cores, fin_customer_collections with the declarations appended, trg_mp_client_allocation_manual_guard and
# trg_mp_payer_client_map_guard. No row changes (two new empty tables). The frontend goes right after (it needs these RPCs). Owner shell (Git Bash).
#
#   bash integrations/whatsapp/production/apply-0112.sh preflight --backup <post-0111 file.dump>   READ-ONLY: every control, then STOP
#   bash integrations/whatsapp/production/apply-0112.sh apply     --backup <post-0111 file.dump>   the same controls, a typed confirmation,
#                                                     then the runner applies 0112 with ADR025_POST_0112
#   the backup: backup-pre-0101.sh --at 0111 + its PASS receipt from restore-rehearsal-0101.sh
#   … --local-test <db>                                the same flow on a LOCAL database (tests only)
# Controls: L1 trees (granja-deploy-0112 at 5145001; granja-deploy-0111 at 7c73f78 for the POST_0111 profile) · L2 rehearsed recovery
# point at 111 / 0111 · C · D1 · D2 preflight-0112.sql · D2b ADR025_POST_0111 · D3 nothing changed since the backup (wa.* excepted: live
# bot) · D4 dry-run 0111 → 0112. After: P1 applied once + ADR025_POST_0112 · P2 ledger 112 / 0112, no declaration / reversal / audit, the
# five new DEFINER functions (definers 132), both guards enabled, 0 mappings, every money / client / allocation / purchase / fiscal total
# and fin_customer_collections equal · P3 every pre-existing table unchanged, the two new tables empty · P4 re-run NO-OP.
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
[ -n "$BACKUP" ] || { echo "STOP: --backup <post-0111 recovery point .dump> is required (backup-pre-0101.sh --at 0111, then restore-rehearsal-0101.sh)"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
DEPLOY="$(cd "$REPO/../granja-deploy-0112" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0112 not found next to $REPO"; exit 2; }
DEPLOY2="$(cd "$REPO/../granja-deploy-0111" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0111 not found next to $REPO"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
COMMIT=51450018bc03316934b6422bfe21084f0e986a04
COMMIT2=7c73f783e5731648ccb4f6709510f4f6b6eefe2a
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
NEW_TABLES="public.declared_collection public.declared_collection_reversal "
WIDENED=""   # no existing table gains a column in 0112; rows of existing tables do not change
MANF="${BACKUP%.dump}.manifest"
OUTF="$HERE/apply-0112-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## $(date '+%Y-%m-%d %H:%M:%S') — apply 0112 (cobros declarados de Mercado Pago) — mode $MODE${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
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
[ "$(ls "$MIG" | wc -l | tr -d ' ')" = 112 ] && [ "$(ls "$MIG" | tail -1)" = 0112_declared_collections.sql ] \
  && [ "$(ls "$MIG" | awk -F_ '{printf "%04d\n", NR}' | paste -sd,)" = "$(ls "$MIG" | cut -c1-4 | paste -sd,)" ] || stop "L1 the 0112 tree must hold exactly 0001…0112, contiguous"
[ "$(sha256sum "$MIG/0103_documents_whatsapp_receipts.sql" | cut -c1-64)" = $SHA_0103 ] && [ "$(sha256sum "$MIG/0104_purchase_payments_instruments.sql" | cut -c1-64)" = $SHA_0104 ] \
  && [ "$(sha256sum "$MIG/0105_mp_pending_classification_performance.sql" | cut -c1-64)" = $SHA_0105 ] && [ "$(sha256sum "$MIG/0106_pending_expenses.sql" | cut -c1-64)" = $SHA_0106 ] && [ "$(sha256sum "$MIG/0107_pending_expense_commit_check.sql" | cut -c1-64)" = $SHA_0107 ] \
  && [ "$(sha256sum "$MIG/0108_collection_reversal.sql" | cut -c1-64)" = $SHA_0108 ] && [ "$(sha256sum "$MIG/0109_profile_names.sql" | cut -c1-64)" = $SHA_0109 ] \
  && [ "$(sha256sum "$MIG/0110_payables_supplier_link_calendar.sql" | cut -c1-64)" = $SHA_0110 ] \
  && [ "$(sha256sum "$MIG/0111_wa_invoice_receiver_mp_link.sql" | cut -c1-64)" = $SHA_0111 ] && [ "$(sha256sum "$MIG/0112_declared_collections.sql" | cut -c1-64)" = $SHA_0112 ] \
  || stop "L1 sha256 of 0103 / 0104 / 0105 / 0106 / 0107 / 0108 / 0110 / 0111 / 0112 differ from the approved ones"
tree_ok "$DEPLOY2" $COMMIT2
[ "$(ls "$DEPLOY2/supabase/target-migrations" | wc -l | tr -d ' ')" = 111 ] || stop "L1 the 0111 tree must hold exactly 0001…0111"
ok "L1 deployment trees: 0112 tree at ${COMMIT:0:7} (0001…0112; 0112 ${SHA_0112:0:12}) · 0111 tree at 7c73f78 (profile) · 0042 c98b9ef24aeb / 0046 0fee172d057b"

# ── L2 recovery point (post-0102) ───────────────────────────────────────────────────────────────────────────────────────────
RCPT="${BACKUP%.dump}.rehearsal"
[ -f "$BACKUP" ] && [ -f "$MANF" ] || stop "L2 backup or manifest missing ($BACKUP)"
[ -f "$RCPT" ] && grep -qx 'result=PASS' "$RCPT" || stop "L2 no PASS rehearsal receipt for $(basename "$BACKUP"): run restore-rehearsal-0101.sh on it first"
SHA_BACKUP=$(sha256sum "$BACKUP" | cut -c1-64); SHA_MANIFEST=$(sha256sum "$MANF" | cut -c1-64)
grep -qx "dump_sha256=$SHA_BACKUP" "$RCPT" || stop "L2 the backup is not the rehearsed file (sha256 differs from the receipt)"
grep -qx "manifest_sha256=$SHA_MANIFEST" "$RCPT" || stop "L2 the manifest is not the rehearsed one (sha256 differs from the receipt)"
grep -qx 'ledger|111|0111' "$MANF" && grep -q '^fkorphan|0|' "$MANF" || stop "L2 the manifest is not at 111 / 0111 (take it with backup-pre-0101.sh --at 0111) or has foreign-key orphans"
ok "L2 recovery point $(basename "$BACKUP") sha256 ${SHA_BACKUP:0:16} at 111 / 0111 (rehearsal receipt PASS $(sed -n 's/^at=//p' "$RCPT")) + manifest ${SHA_MANIFEST:0:16}"

# ── C / D connection ────────────────────────────────────────────────────────────────────────────────────────────────────────
edge_wa() { supabase functions list --project-ref "$REF" -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const a=JSON.parse(d.slice(d.search(/[\[{]/)));const f=(Array.isArray(a)?a:a.functions).map(x=>x.slug);console.log(f.includes('wa-gateway')?'DEPLOYED':'absent')}catch{console.log('unavailable')}})"; }
if [ -z "$LOCAL_DB" ]; then
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "C control plane: $REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY (${LINE:-not found})"
  EW=$(edge_wa)
  ok "C control plane $LINE · Edge function wa-gateway $EW (not touched by 0112)"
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
# step 0104 → 0105 from the acfa43d tree; the POST_0104 profile from the e041529 tree (the runner refuses files beyond --to)
INC()  { (cd "$DEPLOY"  && node scripts/target-db/apply-incremental.mjs --from 0111 --to 0112 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0111 --confirm-to 0112} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
INC2() { (cd "$DEPLOY2" && node scripts/target-db/apply-incremental.mjs --from 0110 --to 0111 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0110 --confirm-to 0111} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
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
viewms() { psqlc -c "BEGIN READ ONLY;" -c "SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM perfiles WHERE rol_type::text = 'ADMIN' AND activo ORDER BY id LIMIT 1), 'role', 'authenticated')::text, true);" \
  -c "SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '60s';" -c "EXPLAIN (ANALYZE, SUMMARY ON, TIMING OFF) SELECT bucket, item_count, amount FROM fin_mp_pending_summary;" -c "ROLLBACK;" \
  | sed -n 's/^Execution Time: \([0-9.]*\) ms$/\1/p'; }

controls() {
  PRE=$(psqlc -v ON_ERROR_STOP=1 -f - < "$HERE/preflight-0112.sql")
  [ -n "$LOCAL_DB" ] && PRE=$(echo "$PRE" | grep -v '^check|1_IDENTIDAD|FAIL|database postgres.*:: got '"$LOCAL_DB"'|truetruetruetrue$')
  echo "$PRE" | grep -q '^check|' || stop "D2 preflight query failed: $(echo "$PRE" | head -2)"
  BAD=$(echo "$PRE" | grep '^check|' | grep -v '|PASS|')
  [ -z "$BAD" ] || { echo "$BAD"; stop "D2 read-only preflight has failing checks"; }
  ok "D2 read-only preflight: $(echo "$PRE" | grep -c '^check|.*|PASS|') checks PASS (ledger 111 / 0111, digests, locks, 0112 absent, fin_customer_collections as 0109 left it, 0 payer mappings, every collection and allocation with its ledger row, no draft confirming, definers 127, no foreign-key orphan)"
  echo "$PRE" | grep '^info|' | grep -E 'bot|operations|pending|supplier|instruments|profiles' | sed 's/^/      /'
  P0=$(INC2 --verify-profile ADR025_POST_0111 --verify-only)
  # the 0102 install-time "BOT OFF" check is the only one tolerated, and only as "enabled by the owner" (one config row, ≥1 sender)
  P0M=$(echo "$P0" | grep ' MAL ' | grep -vE '^    MAL  0102 BOT OFF: .* :: config=1\|sender=[1-9][0-9]*$')
  echo "$P0" | grep -q 'RESULT: \(NO-OP\|ABORTED (VERIFY)\)' && [ -z "$P0M" ] || { echo "$P0" | grep -E ' MAL |✗'; stop "D2b ADR025_POST_0111 is not fully PASS"; }
  ok "D2b ADR025_POST_0111 --verify-only: $(echo "$P0" | grep -c '^    OK ') OK, 0 MAL (bot state: $(echo "$P0" | sed -n 's/^    MAL  0102 BOT OFF: .* :: //p' | head -1 | sed 's/^$/off/') — enabled by the owner)"
  NOW=$(manifest); echo "$NOW" | grep -qE '^(ERROR|psql:)' && stop "D3 manifest query failed: $(echo "$NOW" | grep -m1 -E '^(ERROR|psql:)')"
  echo "$NOW" > "$T/now.manifest"
  CH=$(diff <(grep -E '^(table|ledger|objects|acl|defs)\|' "$MANF" | grep -v '^table|wa\.' | sort) <(grep -E '^(table|ledger|objects|acl|defs)\|' "$T/now.manifest" | grep -v '^table|wa\.' | sort) | grep '^[<>]' | cut -c3- | cut -d'|' -f1-2 | sort -u)
  [ -z "$CH" ] || stop "D3 the database changed since the backup ($(echo "$CH" | wc -l | tr -d ' ') item(s): $(echo "$CH" | head -8 | tr '\n' ' ')): a restore to that point would LOSE these changes — take a new backup (backup-pre-0101.sh --at 0111), rehearse it, and pass it with --backup"
  ok "D3 no change since the backup: $(grep -c '^table|' "$T/now.manifest") tables (rows + content; wa.* excepted: live bot), ledger, objects, privileges and structure identical"
  V0=$(viewms); echo "      fin_mp_pending_summary as ADMIN before: ${V0:-n/a} ms"
  CAL0=$(calendar); echo "$CAL0" | grep -q '^cal|' || stop "D3c cannot read fin_customer_collections as ADMIN"
  echo "      fin_customer_collections as ADMIN: $(echo "$CAL0" | cut -d'|' -f2-5)"
  W0=$(widened); [ "$(echo "$W0" | grep -c '^w|')" = 13 ] || stop "D3b cannot read the profile / money / instrument / supplier-ledger / pending-expense / allocation / purchase / fiscal / collection / client-ledger / MP totals: $W0"
  echo "$W0" > "$T/before.w"
  DRY=$(INC --dry-run); echo "$DRY" | grep -vE 'RESULT|DRY-RUN' | sed 's/^/      /'
  echo "$DRY" | grep -q 'state AT_FROM; pending 0112$' && echo "$DRY" | grep -q "0112  ${SHA_0112:0:12}  PENDING" \
    && echo "$DRY" | grep -q 'RESULT: DRY-RUN OK' || stop "D4 runner dry-run did not report exactly: 111 rows verified, 0112 ${SHA_0112:0:12} pending"
  ok "D4 runner dry-run 0111 → 0112: 111 rows verified (full sha256), 0112 ${SHA_0112:0:12} PENDING, nothing written"
}
controls

if [ "$MODE" = preflight ]; then
  unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
  echo "APPLY PREFLIGHT 0112: PASS — nothing was written. To apply: bash integrations/whatsapp/production/apply-0112.sh apply --backup $BACKUP"
  exit 0
fi

# ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
echo "Every control PASS. To apply 0112 to ${LOCAL_DB:-granja-santo-tomas-v1} (two empty tables, three ADMIN RPCs, fin_customer_collections re-created, two guards: from this moment Mercado Pago can no longer be assigned to a client from the current frontend; publish the frontend right after; nothing recorded) type exactly:  APLICAR 0112"
# typed at the terminal; only a local test may pass it as APPLY_CONFIRM
if [ -n "$LOCAL_DB" ] && [ -n "${APPLY_CONFIRM:-}" ]; then CONFIRM=$APPLY_CONFIRM; else read -r CONFIRM < /dev/tty; fi
CONFIRM=$(printf '%s' "$CONFIRM" | tr -d '\r')
[ "$CONFIRM" = "APLICAR 0112" ] || stop "confirmation not given"
APPLIED=1
OUT=$(INC --verify-profile ADR025_POST_0112); echo "$OUT" | grep -v '^    OK '
echo "$OUT" | grep -q "0112  ${SHA_0112:0:12}  APPLIED" && echo "$OUT" | grep -q 'starting ledger: 111 · ending ledger: 112' \
  && echo "$OUT" | grep -q 'RESULT: APPLIED 0111→0112' && ! echo "$OUT" | grep -q ' MAL ' && P1=PASS || P1=FAIL
echo "$P1  P1 0112 applied once, ledger 111 → 112, ADR025_POST_0112: $(echo "$OUT" | grep -c '^    OK ') OK, $(echo "$OUT" | grep -c ' MAL ') MAL"
P2V=$(psqlc -c "SELECT (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied) || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version = '0112')
   || '|declared=' || (SELECT count(*) FROM public.declared_collection) || '|reversals=' || (SELECT count(*) FROM public.declared_collection_reversal)
   || '|audits=' || (SELECT count(*) FROM public.audit_events WHERE action IN ('DECLARE_COLLECTION', 'ANNUL_DECLARED_COLLECTION', 'RECTIFY_DECLARED_COLLECTION'))
   || '|ledger=' || (SELECT count(*) FROM public.client_ledger WHERE source_entity_type IN ('declared_collection', 'declared_collection_reversal'))
   || '|rpcs=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname IN ('register_declared_collection', 'reverse_declared_collection', 'rectify_declared_collection', 'declared_collection_new', 'declared_collection_undo'))
   || '|guards=' || (SELECT count(*) FROM pg_trigger WHERE tgenabled = 'O' AND tgname IN ('trg_mp_client_allocation_manual_guard', 'trg_mp_payer_client_map_guard'))
   || '|maps=' || (SELECT count(*) FROM public.mp_payer_client_map)
   || '|definers=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef AND proname <> 'rls_auto_enable')")
W1=$(widened); V1=$(viewms); CAL=$(calendar)
MAPS=$(sed -n 's/^w|mp_payer_map|\([0-9]*\)|.*/\1/p' "$T/before.w")
[ "$P2V" = "112|0112|1|declared=0|reversals=0|audits=0|ledger=0|rpcs=5|guards=2|maps=$MAPS|definers=132" ] && [ "$W1" = "$(cat "$T/before.w")" ] && [ "$CAL" = "$CAL0" ] && P2=PASS || P2=FAIL
echo "$P2  P2 ledger 112 / 0112; no declaration, reversal, audit or ledger row; the five DEFINER functions; both guards enabled; definers 132; every total equal; fin_customer_collections identical :: $P2V · $(echo "$CAL" | cut -d'|' -f2-5) · fin_mp_pending_summary as ADMIN: ${V0:-n/a} ms → ${V1:-n/a} ms"
echo "      totals before → after: $(cat "$T/before.w" | tr '\n' ' ') → $(echo "$W1" | tr '\n' ' ')"
[ "$W1" = "$(cat "$T/before.w")" ] || echo "      totals moved during the window: a WhatsApp / ERP operation recorded concurrently — review before any conclusion"
AFTER=$(manifest)
CHG=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) \
  | awk -F'|' -v widened=" $WIDENED " '($3 != $6 || $4 != $7) && $1 != "migration_ledger.applied" && $1 !~ /^wa\./ && index(widened, " " $1 " ") == 0 {print $1}')   # ledger rows: P2; wa.*: live bot (WA below); widened: P2 (w|perfiles)
WA=$(join -t'|' -1 2 -2 2 <(grep '^table|wa\.' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|wa\.' <<< "$AFTER" | sort -t'|' -k2,2) | awk -F'|' '($3 != $6 || $4 != $7) {print $1}' | tr '\n' ' ')
NEWT=$(comm -13 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
GONE=$(comm -23 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
NEWROWS=$(for t in $NEW_TABLES; do grep "^table|$t|" <<< "$AFTER" | cut -d'|' -f3; done | sort -u | tr '\n' ' ')
[ -z "$CHG" ] && [ -z "$GONE" ] && [ "$NEWT" = "$NEW_TABLES" ] && [ "$NEWROWS" = "0 " ] && P3=PASS || P3=FAIL
echo "$P3  P3 pre-existing tables unchanged (rows + content); the two new tables empty: changed [${CHG}] removed [${GONE}] new [${NEWT}] rows [${NEWROWS}] · WhatsApp tables touched by the live bot: [${WA}]"
[ -n "$CHG" ] && echo "      a changed table can be concurrent ERP use during the window: review before any conclusion"
RE=$(INC --verify-profile ADR025_POST_0112)
echo "$RE" | grep -q 'RESULT: NO-OP' && ! echo "$RE" | grep -q ' MAL ' && P4=PASS || P4=FAIL
echo "$P4  P4 re-run (ADR025_POST_0112): $(echo "$RE" | grep 'RESULT:' | sed 's/^ *//')"
[ "$P4" = PASS ] || echo "$RE" | grep -E ' MAL |✗|state AT_|ending ledger' | sed 's/^/      /'
unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$P1$P2$P3$P4" = PASSPASSPASSPASS ]; then echo "APPLY 0112: PASS (cobros declarados; nothing recorded). NEXT: publish the frontend now."; else echo "APPLY 0112: FAIL — STOP: do not continue; report this output (do NOT restore the backup: see release-0112.md; the rehearsed backup is ${SHA_BACKUP:0:16})"; fi
