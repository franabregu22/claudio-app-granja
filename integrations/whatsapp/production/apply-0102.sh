#!/usr/bin/env bash
# ADR-025 — PRODUCTION apply of migration 0102 ONLY (0101 → 0102; granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), from the clean deployment
# tree of commit c35f0db. 0102 installs the WhatsApp gateway schema with the bot OFF (wa.config / wa.sender empty); enabling it, the Edge
# function, n8n and Meta are NOT part of this script. Owner shell (Git Bash). The password is typed privately, never printed or stored.
#
#   bash integrations/whatsapp/production/apply-0102.sh preflight --backup <post-0101 file.dump>   READ-ONLY: every control, then STOP
#   bash integrations/whatsapp/production/apply-0102.sh apply     --backup <post-0101 file.dump>   the same controls again, immediately
#                                                     before; then a typed confirmation; then the runner applies 0102 with ADR025_POST_0102
#   the backup: backup-pre-0101.sh --at 0101 (production at 101 / 0101) + its PASS receipt from restore-rehearsal-0101.sh
#   … --local-test <db>                                the same flow on a LOCAL database (tests only)
#
# Controls (any failure → STOP before writing):
#   L1 deployment tree granja-deploy-0102: HEAD = c35f0db, only 0042 / 0046 differ (CRLF bytes), 0001…0102 contiguous; sha256 of
#      0042 / 0046 / 0101 / 0102 as pinned; deployment tree granja-deploy-0101 (264f6d9, for the POST_0101 profile) clean the same way
#   L2 recovery point: backup + manifest + PASS rehearsal receipt for their exact sha256; manifest at 101 / 0101, no foreign-key orphan
#   C  control plane granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY; Edge function wa-gateway NOT deployed
#   D1 database fingerprint
#   D2 preflight-0102.sql: ledger exactly 101 / 0101 (0042 / 0046 / 0099 / 0100 / 0101 digests), locks, 0101 objects present,
#      0102 absent, 0102 dependencies, application definers 98, no foreign-key orphan — every check PASS
#   D2b ADR025_POST_0101 --verify-only from the 264f6d9 tree: NO-OP, every check OK
#   D3 nothing changed since the backup (every table row count + content digest, ledger, objects, privileges, structure)
#   D4 runner dry-run 0101 → 0102 from the c35f0db tree: 101 rows verified (full sha256), 0102 b51c8dc21d72 pending
# After the apply:
#   P1 runner: 0102 APPLIED once, ledger 101 → 102, ADR025_POST_0102 every check OK (bot OFF, no sim, wa private, 8 entry points)
#   P2 ledger 102 / 0102; bot OFF and unused: wa.config, wa.sender, drafts, inbound messages, confirmations all 0; 8 public.wa_*, none
#      executable by anon; Edge function wa-gateway still not deployed
#   P3 every table that existed before has the same row count + content digest as right before the apply; new tables: only the 7
#      wa.* tables, empty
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
[ -n "$BACKUP" ] || { echo "STOP: --backup <post-0101 recovery point .dump> is required (backup-pre-0101.sh --at 0101, then restore-rehearsal-0101.sh)"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
DEPLOY="$(cd "$REPO/../granja-deploy-0102" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0102 not found next to $REPO"; exit 2; }
DEPLOY1="$(cd "$REPO/../granja-deploy-0101" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0101 not found next to $REPO"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
COMMIT=c35f0db065723d1dbf72196010801ec0e4690fcf
COMMIT1=264f6d9d4617e939b558bc30004308a6f0d2e0c0
SHA_0042=c98b9ef24aeba4fe83dcd5f28f56ad8f3705b5ff6a6c9141ff1de7a95438278b
SHA_0046=0fee172d057b0d6b267e1006517fe8bff8b3028614619aa4e90af407d279b6ba
SHA_0101=0b525fd0b3659114ae9116e1ba411d01365be1727cea76db9d6fec51460f58da
SHA_0102=b51c8dc21d72aff0a6dc19e9ed7b55345ca1f42cb22c05ea992099776ba84b5f
WA_TABLES="wa.audit_event wa.config wa.confirmation wa.draft wa.draft_version wa.inbound_message wa.sender "
MANF="${BACKUP%.dump}.manifest"
OUTF="$HERE/apply-0102-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## $(date '+%Y-%m-%d %H:%M:%S') — ADR-025 apply 0102 — mode $MODE${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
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
    && [ "$(sha256sum "$1/supabase/target-migrations/0101_unclassified_expenses.sql" | cut -c1-64)" = $SHA_0101 ] || stop "L1 $1: sha256 of 0042 / 0046 / 0101 differ"
}
tree_ok "$DEPLOY" $COMMIT
MIG="$DEPLOY/supabase/target-migrations"
[ "$(ls "$MIG" | wc -l | tr -d ' ')" = 102 ] && [ "$(ls "$MIG" | tail -1)" = 0102_wa_whatsapp_gateway.sql ] \
  && [ "$(ls "$MIG" | awk -F_ '{printf "%04d\n", NR}' | paste -sd,)" = "$(ls "$MIG" | cut -c1-4 | paste -sd,)" ] || stop "L1 the 0102 tree must hold exactly 0001…0102, contiguous"
[ "$(sha256sum "$MIG/0102_wa_whatsapp_gateway.sql" | cut -c1-64)" = $SHA_0102 ] || stop "L1 sha256 of 0102 differs from the approved b51c8dc21d72"
tree_ok "$DEPLOY1" $COMMIT1
[ "$(ls "$DEPLOY1/supabase/target-migrations" | wc -l | tr -d ' ')" = 101 ] || stop "L1 the 0101 tree must hold exactly 0001…0101"
ok "L1 deployment trees: 0102 tree at c35f0db (0001…0102; 0101 0b525fd0b365, 0102 b51c8dc21d72) · 0101 tree at 264f6d9 (profile) · 0042 c98b9ef24aeb / 0046 0fee172d057b"

# ── L2 recovery point (post-0101) ───────────────────────────────────────────────────────────────────────────────────────────
RCPT="${BACKUP%.dump}.rehearsal"
[ -f "$BACKUP" ] && [ -f "$MANF" ] || stop "L2 backup or manifest missing ($BACKUP)"
[ -f "$RCPT" ] && grep -qx 'result=PASS' "$RCPT" || stop "L2 no PASS rehearsal receipt for $(basename "$BACKUP"): run restore-rehearsal-0101.sh on it first"
SHA_BACKUP=$(sha256sum "$BACKUP" | cut -c1-64); SHA_MANIFEST=$(sha256sum "$MANF" | cut -c1-64)
grep -qx "dump_sha256=$SHA_BACKUP" "$RCPT" || stop "L2 the backup is not the rehearsed file (sha256 differs from the receipt)"
grep -qx "manifest_sha256=$SHA_MANIFEST" "$RCPT" || stop "L2 the manifest is not the rehearsed one (sha256 differs from the receipt)"
grep -qx 'ledger|101|0101' "$MANF" && grep -q '^fkorphan|0|' "$MANF" || stop "L2 the manifest is not at 101 / 0101 (take it with backup-pre-0101.sh --at 0101) or has foreign-key orphans"
ok "L2 recovery point $(basename "$BACKUP") sha256 ${SHA_BACKUP:0:16} at 101 / 0101 (rehearsal receipt PASS $(sed -n 's/^at=//p' "$RCPT")) + manifest ${SHA_MANIFEST:0:16}"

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
# step 0101 → 0102 from the c35f0db tree; the POST_0101 profile from the 264f6d9 tree (the runner refuses files beyond --to)
INC()  { (cd "$DEPLOY"  && node scripts/target-db/apply-incremental.mjs --from 0101 --to 0102 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0101 --confirm-to 0102} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
INC1() { (cd "$DEPLOY1" && node scripts/target-db/apply-incremental.mjs --from 0100 --to 0101 --client "$CLIENT" "${PROD[@]}" ${PROD[0]:+--confirm-from 0100 --confirm-to 0101} "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
FP=$(psqlc -c "SELECT (to_regclass('migration_ledger.applied') IS NOT NULL) || '|' || (to_regclass('public.perfiles') IS NOT NULL) || '|' || (to_regclass('public.purchases') IS NOT NULL) || '|' || (to_regnamespace('sim') IS NULL)" | grep '|')
[ "$FP" = "true|true|true|true" ] || stop "D1 not the production ERP database (or authentication failed)"
ok "D1 database fingerprint $FP"
manifest() { { echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | psqlc -v ON_ERROR_STOP=1 -f -; }

controls() {
  PRE=$(psqlc -v ON_ERROR_STOP=1 -f - < "$HERE/preflight-0102.sql")
  [ -n "$LOCAL_DB" ] && PRE=$(echo "$PRE" | grep -v '^check|1_IDENTIDAD|FAIL|database postgres.*:: got '"$LOCAL_DB"'|truetruetruetrue$')
  echo "$PRE" | grep -q '^check|' || stop "D2 preflight query failed: $(echo "$PRE" | head -2)"
  BAD=$(echo "$PRE" | grep '^check|' | grep -v '|PASS|')
  [ -z "$BAD" ] || { echo "$BAD"; stop "D2 read-only preflight has failing checks"; }
  ok "D2 read-only preflight: $(echo "$PRE" | grep -c '^check|.*|PASS|') checks PASS (ledger 101 / 0101, digests, locks, 0101 present, 0102 absent, dependencies, definers 98, no foreign-key orphan)"
  echo "$PRE" | grep '^info|unclassified' | sed 's/^/      /'
  P0=$(INC1 --verify-profile ADR025_POST_0101 --verify-only)
  echo "$P0" | grep -q 'RESULT: NO-OP' && ! echo "$P0" | grep -q ' MAL ' || { echo "$P0" | grep -E ' MAL |✗'; stop "D2b ADR025_POST_0101 is not fully PASS"; }
  ok "D2b ADR025_POST_0101 --verify-only: $(echo "$P0" | grep -c '^    OK ') OK, 0 MAL"
  NOW=$(manifest); echo "$NOW" | grep -qE '^(ERROR|psql:)' && stop "D3 manifest query failed: $(echo "$NOW" | grep -m1 -E '^(ERROR|psql:)')"
  echo "$NOW" > "$T/now.manifest"
  CH=$(diff <(grep -E '^(table|ledger|objects|acl|defs)\|' "$MANF" | sort) <(grep -E '^(table|ledger|objects|acl|defs)\|' "$T/now.manifest" | sort) | grep '^[<>]' | cut -c3- | cut -d'|' -f1-2 | sort -u)
  [ -z "$CH" ] || stop "D3 the database changed since the backup ($(echo "$CH" | wc -l | tr -d ' ') item(s): $(echo "$CH" | head -8 | tr '\n' ' ')): a restore to that point would LOSE these changes — take a new backup (backup-pre-0101.sh --at 0101), rehearse it, and pass it with --backup"
  ok "D3 no change since the backup: $(grep -c '^table|' "$T/now.manifest") tables (rows + content), ledger, objects, privileges and structure identical"
  DRY=$(INC --dry-run); echo "$DRY" | grep -vE 'RESULT|DRY-RUN' | sed 's/^/      /'
  echo "$DRY" | grep -q 'state AT_FROM; pending 0102$' && echo "$DRY" | grep -q '0102  b51c8dc21d72  PENDING' && echo "$DRY" | grep -q 'RESULT: DRY-RUN OK' \
    || stop "D4 runner dry-run did not report exactly: 101 rows verified, 0102 b51c8dc21d72 pending"
  ok "D4 runner dry-run 0101 → 0102: 101 rows verified (full sha256), 0102 b51c8dc21d72 PENDING, nothing written"
}
controls

if [ "$MODE" = preflight ]; then
  unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
  echo "APPLY PREFLIGHT 0102: PASS — nothing was written. To apply: bash integrations/whatsapp/production/apply-0102.sh apply --backup $BACKUP"
  exit 0
fi

# ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
echo "Every control PASS. To apply 0102 to ${LOCAL_DB:-granja-santo-tomas-v1} (WhatsApp stays OFF) type exactly:  APLICAR 0102"
# typed at the terminal; only a local test may pass it as APPLY_CONFIRM
if [ -n "$LOCAL_DB" ] && [ -n "${APPLY_CONFIRM:-}" ]; then CONFIRM=$APPLY_CONFIRM; else read -r CONFIRM < /dev/tty; fi
CONFIRM=$(printf '%s' "$CONFIRM" | tr -d '\r')
[ "$CONFIRM" = "APLICAR 0102" ] || stop "confirmation not given"
APPLIED=1
OUT=$(INC --verify-profile ADR025_POST_0102); echo "$OUT" | grep -v '^    OK '
echo "$OUT" | grep -q '0102  b51c8dc21d72  APPLIED' && echo "$OUT" | grep -q 'starting ledger: 101 · ending ledger: 102' \
  && echo "$OUT" | grep -q 'RESULT: APPLIED 0101→0102' && ! echo "$OUT" | grep -q ' MAL ' && P1=PASS || P1=FAIL
echo "$P1  P1 0102 applied once, ledger 101 → 102, ADR025_POST_0102: $(echo "$OUT" | grep -c '^    OK ') OK, $(echo "$OUT" | grep -c ' MAL ') MAL"
P2V=$(psqlc -c "SELECT (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied) || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version = '0102')
   || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version > '0102')
   || '|config=' || (SELECT count(*) FROM wa.config) || '|sender=' || (SELECT count(*) FROM wa.sender) || '|draft=' || (SELECT count(*) FROM wa.draft)
   || '|inbound=' || (SELECT count(*) FROM wa.inbound_message) || '|confirmation=' || (SELECT count(*) FROM wa.confirmation)
   || '|entry=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%')
   || '|anon_exec=' || (SELECT count(*) FROM pg_proc p WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%' AND has_function_privilege('anon', p.oid, 'EXECUTE'))")
[ -z "$LOCAL_DB" ] && EW=$(edge_wa)
[ "$P2V" = "102|0102|1|0|config=0|sender=0|draft=0|inbound=0|confirmation=0|entry=8|anon_exec=0" ] && [ "$EW" = absent ] && P2=PASS || P2=FAIL
echo "$P2  P2 ledger 102 / 0102, 0102 once; bot OFF and unused; 8 entry points, none for anon; Edge wa-gateway $EW :: $P2V"
AFTER=$(manifest)
CHG=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) | awk -F'|' '($3 != $6 || $4 != $7) && $1 != "migration_ledger.applied" {print $1}')   # the ledger row of 0102 is P2
NEWT=$(comm -13 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
NEWROWS=$(grep -E '^table\|wa\.' <<< "$AFTER" | cut -d'|' -f3 | sort -u | tr '\n' ' ')
GONE=$(comm -23 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
[ -z "$CHG" ] && [ -z "$GONE" ] && [ "$NEWT" = "$WA_TABLES" ] && [ "$NEWROWS" = "0 " ] && P3=PASS || P3=FAIL
echo "$P3  P3 pre-existing tables unchanged (rows + content): changed [${CHG}] removed [${GONE}] · new [${NEWT}] rows [${NEWROWS}]"
[ -n "$CHG" ] && echo "      a changed table can be concurrent ERP use during the window: review before any conclusion"
RE=$(INC --verify-profile ADR025_POST_0102)
echo "$RE" | grep -q 'RESULT: NO-OP' && ! echo "$RE" | grep -q ' MAL ' && P4=PASS || P4=FAIL
echo "$P4  P4 re-run: $(echo "$RE" | grep 'RESULT:' | sed 's/^ *//')"
unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$P1$P2$P3$P4" = PASSPASSPASSPASS ]; then echo "APPLY 0102: PASS (WhatsApp gateway installed with the bot OFF)"; else echo "APPLY 0102: FAIL — STOP: do not continue; report this output (0102 stays installed and inert: wa.config empty refuses every call; recovery: rehearsed backup ${SHA_BACKUP:0:16})"; fi
