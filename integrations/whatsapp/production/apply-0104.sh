#!/usr/bin/env bash
# ADR-025 / ADR-026 — PRODUCTION apply of migrations 0103 + 0104 ONLY (0102 → 0104; granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), from the
# clean deployment tree of commit e041529. 0103 = WhatsApp receipts / documents (bot stays OFF: wa.config / wa.sender untouched);
# 0104 = invoice payments with own cheques (no bank movement at issue; the debit posts once). The Edge function, n8n, Meta and the
# frontend are NOT part of this script. Owner shell (Git Bash). The password is typed privately, never printed or stored.
#
#   bash integrations/whatsapp/production/apply-0104.sh preflight --backup <post-0102 file.dump>   READ-ONLY: every control, then STOP
#   bash integrations/whatsapp/production/apply-0104.sh apply     --backup <post-0102 file.dump>   the same controls again, immediately
#                                                     before; then a typed confirmation; then the runner applies 0103, 0104 with ADR025_POST_0104
#   the backup: backup-pre-0101.sh --at 0102 (production at 102 / 0102) + its PASS receipt from restore-rehearsal-0101.sh
#   … --local-test <db>                                the same flow on a LOCAL database (tests only)
#
# Controls (any failure → STOP before writing):
#   L1 deployment tree granja-deploy-0104: HEAD = e041529, only 0042 / 0046 differ (CRLF bytes), 0001…0104 contiguous; sha256 of
#      0042 / 0046 / 0101 / 0102 / 0103 / 0104 as pinned; deployment tree granja-deploy-0102 (c35f0db, for the POST_0102 profile) clean
#   L2 recovery point: backup + manifest + PASS rehearsal receipt for their exact sha256; manifest at 102 / 0102, no foreign-key orphan
#   C  control plane granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY; Edge function wa-gateway NOT deployed
#   D1 database fingerprint
#   D2 preflight-0104.sql: ledger exactly 102 / 0102, locks, 0102 present + bot OFF and unused, 0103 / 0104 absent, dependencies,
#      application definers 106, no foreign-key orphan — every check PASS
#   D2b ADR025_POST_0102 --verify-only from the c35f0db tree: NO-OP, every check OK
#   D3 nothing changed since the backup (every table row count + content digest, ledger, objects, privileges, structure)
#   D4 runner dry-run 0102 → 0104 from the e041529 tree: 102 rows verified (full sha256), 0103 967661e6d480 + 0104 5fbdeea2eaec pending
# After the apply:
#   P1 runner: 0103 and 0104 APPLIED once each, ledger 102 → 104, ADR025_POST_0104 every check OK
#   P2 ledger 104 / 0104; bot OFF and unused; 11 public.wa_*, none for anon; no document, link, allocation, wa-media object or replacement
#      (no fictitious cheque / payment); own instruments, operations and postings exactly as before; Edge wa-gateway still not deployed
#   P3 every table that existed before has the same row count + content digest as right before the apply (financial_instrument and
#      wa.inbound_message: compared without the columns 0103 / 0104 add); new tables: only document_file, document_link,
#      purchase_payment_allocation, empty
#   P4 runner re-run → NO-OP with the profile PASS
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
[ -n "$BACKUP" ] || { echo "STOP: --backup <post-0102 recovery point .dump> is required (backup-pre-0101.sh --at 0102, then restore-rehearsal-0101.sh)"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
DEPLOY="$(cd "$REPO/../granja-deploy-0104" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0104 not found next to $REPO"; exit 2; }
DEPLOY2="$(cd "$REPO/../granja-deploy-0102" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0102 not found next to $REPO"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
COMMIT=e041529d6f175249b3a0216ca27dfb1d852fe3c0
COMMIT2=c35f0db065723d1dbf72196010801ec0e4690fcf
SHA_0042=c98b9ef24aeba4fe83dcd5f28f56ad8f3705b5ff6a6c9141ff1de7a95438278b
SHA_0046=0fee172d057b0d6b267e1006517fe8bff8b3028614619aa4e90af407d279b6ba
SHA_0101=0b525fd0b3659114ae9116e1ba411d01365be1727cea76db9d6fec51460f58da
SHA_0102=b51c8dc21d72aff0a6dc19e9ed7b55345ca1f42cb22c05ea992099776ba84b5f
SHA_0103=967661e6d4808c9b2999f54a5bdefd1335baf6b0505c029687bc60bae5d46e07
SHA_0104=5fbdeea2eaec4f7b0898e305aae234f7884ff9c716f4d0efd5155eb6098054fb
NEW_TABLES="public.document_file public.document_link public.purchase_payment_allocation "
WIDENED="public.financial_instrument wa.inbound_message"   # tables that gain a column: compared without it
MANF="${BACKUP%.dump}.manifest"
OUTF="$HERE/apply-0104-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## $(date '+%Y-%m-%d %H:%M:%S') — ADR-025 apply 0103 + 0104 — mode $MODE${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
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
[ "$(ls "$MIG" | wc -l | tr -d ' ')" = 104 ] && [ "$(ls "$MIG" | tail -1)" = 0104_purchase_payments_instruments.sql ] \
  && [ "$(ls "$MIG" | awk -F_ '{printf "%04d\n", NR}' | paste -sd,)" = "$(ls "$MIG" | cut -c1-4 | paste -sd,)" ] || stop "L1 the 0104 tree must hold exactly 0001…0104, contiguous"
[ "$(sha256sum "$MIG/0103_documents_whatsapp_receipts.sql" | cut -c1-64)" = $SHA_0103 ] && [ "$(sha256sum "$MIG/0104_purchase_payments_instruments.sql" | cut -c1-64)" = $SHA_0104 ] \
  || stop "L1 sha256 of 0103 / 0104 differ from the approved 967661e6d480 / 5fbdeea2eaec"
tree_ok "$DEPLOY2" $COMMIT2
[ "$(ls "$DEPLOY2/supabase/target-migrations" | wc -l | tr -d ' ')" = 102 ] || stop "L1 the 0102 tree must hold exactly 0001…0102"
ok "L1 deployment trees: 0104 tree at e041529 (0001…0104; 0103 967661e6d480, 0104 5fbdeea2eaec) · 0102 tree at c35f0db (profile) · 0042 c98b9ef24aeb / 0046 0fee172d057b"

# ── L2 recovery point (post-0102) ───────────────────────────────────────────────────────────────────────────────────────────
RCPT="${BACKUP%.dump}.rehearsal"
[ -f "$BACKUP" ] && [ -f "$MANF" ] || stop "L2 backup or manifest missing ($BACKUP)"
[ -f "$RCPT" ] && grep -qx 'result=PASS' "$RCPT" || stop "L2 no PASS rehearsal receipt for $(basename "$BACKUP"): run restore-rehearsal-0101.sh on it first"
SHA_BACKUP=$(sha256sum "$BACKUP" | cut -c1-64); SHA_MANIFEST=$(sha256sum "$MANF" | cut -c1-64)
grep -qx "dump_sha256=$SHA_BACKUP" "$RCPT" || stop "L2 the backup is not the rehearsed file (sha256 differs from the receipt)"
grep -qx "manifest_sha256=$SHA_MANIFEST" "$RCPT" || stop "L2 the manifest is not the rehearsed one (sha256 differs from the receipt)"
grep -qx 'ledger|102|0102' "$MANF" && grep -q '^fkorphan|0|' "$MANF" || stop "L2 the manifest is not at 102 / 0102 (take it with backup-pre-0101.sh --at 0102) or has foreign-key orphans"
ok "L2 recovery point $(basename "$BACKUP") sha256 ${SHA_BACKUP:0:16} at 102 / 0102 (rehearsal receipt PASS $(sed -n 's/^at=//p' "$RCPT")) + manifest ${SHA_MANIFEST:0:16}"

# ── C / D connection ────────────────────────────────────────────────────────────────────────────────────────────────────────
edge_wa() { supabase functions list --project-ref "$REF" -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const a=JSON.parse(d.slice(d.search(/[\[{]/)));const f=(Array.isArray(a)?a:a.functions).map(x=>x.slug);console.log(f.includes('wa-gateway')?'DEPLOYED':'absent')}catch{console.log('unavailable')}})"; }
if [ -z "$LOCAL_DB" ]; then
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "C control plane: $REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY (${LINE:-not found})"
  EW=$(edge_wa); [ "$EW" = absent ] || stop "C the Edge function wa-gateway is $EW in production (expected absent)"
  ok "C control plane $LINE · Edge function wa-gateway absent"
  echo "Pegá la contraseña de la BASE de PRODUCCIÓN con Shift+Insert (no se ve) y Enter:"
  read -rs PGPASSWORD; echo; PGPASSWORD=$(printf '%s' "$PGPASSWORD" | tr -d '\r\n'); [ -n "$PGPASSWORD" ] || stop "empty password"
  export PGPASSWORD PGHOST="$HOST" PGPORT=5432 PGUSER="postgres.$REF" PGDATABASE=postgres PGSSLMODE=require
  psqlc() { docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE "$CLIENT" psql -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://$PGUSER:$(node -e 'process.stdout.write(encodeURIComponent(process.env.PGPASSWORD))')@$PGHOST:$PGPORT/$PGDATABASE?sslmode=require"
  PROD=(--production --expected-project-ref "$REF" --forbidden-refs "$LEGACY_REFS" --confirm-project "$REF")
else
  EW=absent
  psqlc() { docker exec -i "$CLIENT" psql -U postgres -d "$LOCAL_DB" -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://postgres:postgres@127.0.0.1:5432/$LOCAL_DB"
  PROD=()
fi
# step 0102 → 0104 from the e041529 tree; the POST_0102 profile from the c35f0db tree (the runner refuses files beyond --to)
INC()  { (cd "$DEPLOY"  && node scripts/target-db/apply-incremental.mjs --from 0102 --to 0104 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0102 --confirm-to 0104} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
INC2() { (cd "$DEPLOY2" && node scripts/target-db/apply-incremental.mjs --from 0101 --to 0102 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0101 --confirm-to 0102} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
FP=$(psqlc -c "SELECT (to_regclass('migration_ledger.applied') IS NOT NULL) || '|' || (to_regclass('public.perfiles') IS NOT NULL) || '|' || (to_regclass('public.purchases') IS NOT NULL) || '|' || (to_regnamespace('sim') IS NULL)" | grep '|')
[ "$FP" = "true|true|true|true" ] || stop "D1 not the production ERP database (or authentication failed)"
ok "D1 database fingerprint $FP"
manifest() { { echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | psqlc -v ON_ERROR_STOP=1 -f -; }
# the widened tables, without the added columns (the same expression before and after the apply)
widened() { psqlc -c "SELECT 'w|financial_instrument|' || count(*) || '|' || coalesce(md5(string_agg((to_jsonb(t) - 'replaces_instrument_id')::text, E'\n' ORDER BY (to_jsonb(t) - 'replaces_instrument_id')::text)), 'empty') FROM public.financial_instrument t
  UNION ALL SELECT 'w|inbound_message|' || count(*) || '|' || coalesce(md5(string_agg((to_jsonb(t) - 'caption' - 'media_mime' - 'media_file_name')::text, E'\n' ORDER BY (to_jsonb(t) - 'caption' - 'media_mime' - 'media_file_name')::text)), 'empty') FROM wa.inbound_message t
  UNION ALL SELECT 'w|money|' || (SELECT count(*) FROM public.financial_operation) || '|' || (SELECT count(*) FROM public.financial_posting) || '|' || (SELECT coalesce(sum(signed_amount), 0) FROM public.financial_posting)
  UNION ALL SELECT 'w|instruments|' || (SELECT count(*) FILTER (WHERE direction = 'ISSUED' AND estado = 'ISSUED') || '|' || count(*) FILTER (WHERE direction = 'ISSUED' AND estado = 'DEBITED') || '|' || count(*) FROM public.financial_instrument)" | grep '^w|'; }

controls() {
  PRE=$(psqlc -v ON_ERROR_STOP=1 -f - < "$HERE/preflight-0104.sql")
  [ -n "$LOCAL_DB" ] && PRE=$(echo "$PRE" | grep -v '^check|1_IDENTIDAD|FAIL|database postgres.*:: got '"$LOCAL_DB"'|truetruetruetrue$')
  echo "$PRE" | grep -q '^check|' || stop "D2 preflight query failed: $(echo "$PRE" | head -2)"
  BAD=$(echo "$PRE" | grep '^check|' | grep -v '|PASS|')
  [ -z "$BAD" ] || { echo "$BAD"; stop "D2 read-only preflight has failing checks"; }
  ok "D2 read-only preflight: $(echo "$PRE" | grep -c '^check|.*|PASS|') checks PASS (ledger 102 / 0102, digests, locks, 0102 present + bot OFF, 0103 / 0104 absent, dependencies, definers 106, no foreign-key orphan)"
  echo "$PRE" | grep '^info|' | grep -E 'instruments|operations' | sed 's/^/      /'
  P0=$(INC2 --verify-profile ADR025_POST_0102 --verify-only)
  echo "$P0" | grep -q 'RESULT: NO-OP' && ! echo "$P0" | grep -q ' MAL ' || { echo "$P0" | grep -E ' MAL |✗'; stop "D2b ADR025_POST_0102 is not fully PASS"; }
  ok "D2b ADR025_POST_0102 --verify-only: $(echo "$P0" | grep -c '^    OK ') OK, 0 MAL"
  NOW=$(manifest); echo "$NOW" | grep -qE '^(ERROR|psql:)' && stop "D3 manifest query failed: $(echo "$NOW" | grep -m1 -E '^(ERROR|psql:)')"
  echo "$NOW" > "$T/now.manifest"
  CH=$(diff <(grep -E '^(table|ledger|objects|acl|defs)\|' "$MANF" | sort) <(grep -E '^(table|ledger|objects|acl|defs)\|' "$T/now.manifest" | sort) | grep '^[<>]' | cut -c3- | cut -d'|' -f1-2 | sort -u)
  [ -z "$CH" ] || stop "D3 the database changed since the backup ($(echo "$CH" | wc -l | tr -d ' ') item(s): $(echo "$CH" | head -8 | tr '\n' ' ')): a restore to that point would LOSE these changes — take a new backup (backup-pre-0101.sh --at 0102), rehearse it, and pass it with --backup"
  ok "D3 no change since the backup: $(grep -c '^table|' "$T/now.manifest") tables (rows + content), ledger, objects, privileges and structure identical"
  W0=$(widened); [ "$(echo "$W0" | grep -c '^w|')" = 4 ] || stop "D3b cannot read the widened tables / money totals: $W0"
  echo "$W0" > "$T/before.w"
  DRY=$(INC --dry-run); echo "$DRY" | grep -vE 'RESULT|DRY-RUN' | sed 's/^/      /'
  echo "$DRY" | grep -q 'state AT_FROM; pending 0103,0104$' && echo "$DRY" | grep -q '0103  967661e6d480  PENDING' && echo "$DRY" | grep -q '0104  5fbdeea2eaec  PENDING' \
    && echo "$DRY" | grep -q 'RESULT: DRY-RUN OK' || stop "D4 runner dry-run did not report exactly: 102 rows verified, 0103 967661e6d480 + 0104 5fbdeea2eaec pending"
  ok "D4 runner dry-run 0102 → 0104: 102 rows verified (full sha256), 0103 967661e6d480 + 0104 5fbdeea2eaec PENDING, nothing written"
}
controls

if [ "$MODE" = preflight ]; then
  unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
  echo "APPLY PREFLIGHT 0103 + 0104: PASS — nothing was written. To apply: bash integrations/whatsapp/production/apply-0104.sh apply --backup $BACKUP"
  exit 0
fi

# ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
echo "Every control PASS. To apply 0103 + 0104 to ${LOCAL_DB:-granja-santo-tomas-v1} (WhatsApp stays OFF) type exactly:  APLICAR 0103 0104"
# typed at the terminal; only a local test may pass it as APPLY_CONFIRM
if [ -n "$LOCAL_DB" ] && [ -n "${APPLY_CONFIRM:-}" ]; then CONFIRM=$APPLY_CONFIRM; else read -r CONFIRM < /dev/tty; fi
CONFIRM=$(printf '%s' "$CONFIRM" | tr -d '\r')
[ "$CONFIRM" = "APLICAR 0103 0104" ] || stop "confirmation not given"
APPLIED=1
OUT=$(INC --verify-profile ADR025_POST_0104); echo "$OUT" | grep -v '^    OK '
echo "$OUT" | grep -q '0103  967661e6d480  APPLIED' && echo "$OUT" | grep -q '0104  5fbdeea2eaec  APPLIED' && echo "$OUT" | grep -q 'starting ledger: 102 · ending ledger: 104' \
  && echo "$OUT" | grep -q 'RESULT: APPLIED 0102→0104' && ! echo "$OUT" | grep -q ' MAL ' && P1=PASS || P1=FAIL
echo "$P1  P1 0103 + 0104 applied once each, ledger 102 → 104, ADR025_POST_0104: $(echo "$OUT" | grep -c '^    OK ') OK, $(echo "$OUT" | grep -c ' MAL ') MAL"
P2V=$(psqlc -c "SELECT (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied) || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version IN ('0103', '0104'))
   || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version > '0104')
   || '|config=' || (SELECT count(*) FROM wa.config) || '|sender=' || (SELECT count(*) FROM wa.sender) || '|draft=' || (SELECT count(*) FROM wa.draft)
   || '|inbound=' || (SELECT count(*) FROM wa.inbound_message) || '|confirmation=' || (SELECT count(*) FROM wa.confirmation)
   || '|entry=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%')
   || '|anon_exec=' || (SELECT count(*) FROM pg_proc p WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%' AND has_function_privilege('anon', p.oid, 'EXECUTE'))
   || '|docs=' || (SELECT count(*) FROM public.document_file) || '|links=' || (SELECT count(*) FROM public.document_link)
   || '|alloc=' || (SELECT count(*) FROM public.purchase_payment_allocation) || '|replaced=' || (SELECT count(*) FROM public.financial_instrument WHERE replaces_instrument_id IS NOT NULL)
   || '|wa_media=' || (SELECT count(*) FROM storage.objects WHERE bucket_id = 'wa-media')
   || '|rpc=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('issue_purchase_instruments', 'allocate_purchase_payment', 'attach_instrument_document', 'register_erp_document'))
   || '|views=' || (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN ('fin_document_links', 'fin_purchase_payment_status', 'fin_purchase_payment_detail', 'fin_scheduled_payments'))")
[ -z "$LOCAL_DB" ] && EW=$(edge_wa)
W1=$(widened)
[ "$P2V" = "104|0104|2|0|config=0|sender=0|draft=0|inbound=0|confirmation=0|entry=11|anon_exec=0|docs=0|links=0|alloc=0|replaced=0|wa_media=0|rpc=4|views=4" ] \
  && [ "$EW" = absent ] && [ "$W1" = "$(cat "$T/before.w")" ] && P2=PASS || P2=FAIL
echo "$P2  P2 ledger 104 / 0104; bot OFF and unused; 11 entry points, none for anon; no document / link / allocation / replacement / wa-media object; 4 RPC + 4 views; Edge wa-gateway $EW :: $P2V"
echo "      own instruments / operations / postings / bank totals before → after: $(cat "$T/before.w" | grep -E '^w\|(money|instruments)' | tr '\n' ' ') → $(echo "$W1" | grep -E '^w\|(money|instruments)' | tr '\n' ' ')"
AFTER=$(manifest)
CHG=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) \
  | awk -F'|' -v widened=" $WIDENED " '($3 != $6 || $4 != $7) && $1 != "migration_ledger.applied" && index(widened, " " $1 " ") == 0 {print $1}')   # ledger rows: P2; widened: P2 (w|)
NEWT=$(comm -13 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
NEWROWS=$(for t in $NEW_TABLES; do grep "^table|$t|" <<< "$AFTER" | cut -d'|' -f3; done | sort -u | tr '\n' ' ')
GONE=$(comm -23 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
[ -z "$CHG" ] && [ -z "$GONE" ] && [ "$NEWT" = "$NEW_TABLES" ] && [ "$NEWROWS" = "0 " ] && P3=PASS || P3=FAIL
echo "$P3  P3 pre-existing tables unchanged (rows + content; financial_instrument / wa.inbound_message without the new columns): changed [${CHG}] removed [${GONE}] · new [${NEWT}] rows [${NEWROWS}]"
[ -n "$CHG" ] && echo "      a changed table can be concurrent ERP use during the window: review before any conclusion"
RE=$(INC --verify-profile ADR025_POST_0104)
echo "$RE" | grep -q 'RESULT: NO-OP' && ! echo "$RE" | grep -q ' MAL ' && P4=PASS || P4=FAIL
echo "$P4  P4 re-run: $(echo "$RE" | grep 'RESULT:' | sed 's/^ *//')"
unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$P1$P2$P3$P4" = PASSPASSPASSPASS ]; then echo "APPLY 0103 + 0104: PASS (documents / invoice payments installed; WhatsApp still OFF)"; else echo "APPLY 0103 + 0104: FAIL — STOP: do not continue; report this output (recovery: rehearsed backup ${SHA_BACKUP:0:16}, restore-rehearsal-0101.sh procedure)"; fi
