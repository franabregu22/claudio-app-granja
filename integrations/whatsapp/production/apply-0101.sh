#!/usr/bin/env bash
# ADR-025 — PRODUCTION apply of migration 0101 ONLY (granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), from the clean deployment tree of
# commit 264f6d9 (never c35f0db: it contains 0102). Owner shell (Git Bash). The password is typed privately, never printed or stored.
#
#   bash integrations/whatsapp/production/apply-0101.sh preflight [--backup <file.dump>]   READ-ONLY: every control below, then STOP
#   bash integrations/whatsapp/production/apply-0101.sh apply     [--backup <file.dump>]   the same controls again, immediately before;
#                                                     then a typed confirmation; then the runner applies 0101 with ADR025_POST_0101
#   default backup: ~/granja-private/adr025-pre-0101-20261024-160745.dump; any backup needs its PASS receipt (<file>.rehearsal,
#   written by restore-rehearsal-0101.sh) for its exact bytes
#   … --local-test <db>                                the same flow on a LOCAL database (tests only)
#
# Controls (any failure → STOP before writing):
#   L1 deployment tree: HEAD = 264f6d9 (full id), only 0042 / 0046 differ (CRLF bytes, no content change), 101 migrations ending at
#      0101, no 0102; sha256 of 0042 / 0046 / 0101 as pinned
#   L2 recovery point: backup + manifest + PASS rehearsal receipt for their exact sha256; manifest at 100 / 0100, no foreign-key orphan
#   C  control plane: granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY (staging and Farm ERP refused)
#   D1 database fingerprint (ERP, no staging schema)
#   D2 preflight-0101-0102.sql: identity, ledger exactly 100 / 0100 (0042 / 0046 / 0099 / 0100 digests), locks, 0101 / 0102 absent,
#      dependencies, application definers, foreign-key orphans — every group PASS
#   D3 nothing changed since the backup: recovery manifest now = manifest of the backup (every table row count + content digest,
#      ledger, objects, privileges, structure). Any difference → STOP: a restore would lose it; take a new backup first.
#   D4 runner dry-run 0100 → 0101 from the deployment tree: 100 rows verified (full sha256), 0101 0b525fd0b365 pending
# After the apply (apply mode):
#   P1 runner: 0101 APPLIED once, ledger 100 → 101, ADR025_POST_0101 every check OK
#   P2 ledger 101 / 0101; no 0102 row; no schema wa, no public.wa_*: the WhatsApp gateway is not installed
#   P3 every table that existed before has the same row count + content digest as right before the apply (0101 changes no data);
#      new tables: only expense_pending_classification / expense_pending_resolution, empty
#   P4 runner re-run → NO-OP with the profile PASS
set -u
export MSYS_NO_PATHCONV=1
MODE="${1:-}"; LOCAL_DB=""; BACKUP="$HOME/granja-private/adr025-pre-0101-20261024-160745.dump"
case "$MODE" in preflight|apply) ;; *) echo "usage: $0 preflight|apply [--local-test <db>]"; exit 2;; esac
shift || true
while [ $# -gt 0 ]; do case "$1" in
  --backup) BACKUP="${2:-}"; shift 2;;
  --local-test) LOCAL_DB="${2:-}"; [[ "$LOCAL_DB" =~ ^[a-z0-9_]+$ ]] || { echo "usage: --local-test <db>"; exit 2; }; shift 2;;
  *) echo "usage: $0 preflight|apply [--backup <file.dump>] [--local-test <db>]"; exit 2;;
esac; done
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
DEPLOY="$(cd "$REPO/../granja-deploy-0101" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })" || { echo "STOP: deployment tree granja-deploy-0101 not found next to $REPO"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
COMMIT=264f6d9d4617e939b558bc30004308a6f0d2e0c0
SHA_0042=c98b9ef24aeba4fe83dcd5f28f56ad8f3705b5ff6a6c9141ff1de7a95438278b
SHA_0046=0fee172d057b0d6b267e1006517fe8bff8b3028614619aa4e90af407d279b6ba
SHA_0101=0b525fd0b3659114ae9116e1ba411d01365be1727cea76db9d6fec51460f58da
MANF="${BACKUP%.dump}.manifest"
OUTF="$HERE/apply-0101-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## $(date '+%Y-%m-%d %H:%M:%S') — ADR-025 apply 0101 — mode $MODE${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
T="$(mktemp -d)"
stop() { echo "STOP: $*"; unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"; echo "== done (STOPPED — nothing written by this run${APPLIED:+ after the apply})"; exit 2; }
ok() { echo "PASS  $*"; }

# ── L1 deployment tree ──────────────────────────────────────────────────────────────────────────────────────────────────────
[ "$(git -C "$DEPLOY" rev-parse HEAD)" = "$COMMIT" ] || stop "L1 deployment tree HEAD is not 264f6d9"
ST=$(git -C "$DEPLOY" status --porcelain | tr -d '\r')
[ "$ST" = " M supabase/target-migrations/0042_mp_contract_hardening.sql
 M supabase/target-migrations/0046_reporting_views.sql" ] || stop "L1 deployment tree is not clean except 0042 / 0046: $ST"
[ -z "$(git -C "$DEPLOY" diff --ignore-cr-at-eol)" ] || stop "L1 0042 / 0046 differ by more than line endings"
MIG="$DEPLOY/supabase/target-migrations"
[ "$(ls "$MIG" | wc -l | tr -d ' ')" = 101 ] && [ "$(ls "$MIG" | tail -1)" = 0101_unclassified_expenses.sql ] && ! ls "$MIG" | grep -q '^0102' \
  || stop "L1 the tree must hold exactly 0001…0101 and no 0102"
[ "$(sha256sum "$MIG/0042_mp_contract_hardening.sql" | cut -c1-64)" = $SHA_0042 ] && [ "$(sha256sum "$MIG/0046_reporting_views.sql" | cut -c1-64)" = $SHA_0046 ] \
  && [ "$(sha256sum "$MIG/0101_unclassified_expenses.sql" | cut -c1-64)" = $SHA_0101 ] || stop "L1 sha256 of 0042 / 0046 / 0101 differ from the pinned values"
ok "L1 deployment tree $DEPLOY at 264f6d9: 0001…0101, no 0102; 0042 c98b9ef24aeb / 0046 0fee172d057b / 0101 0b525fd0b365"

# ── L2 recovery point ───────────────────────────────────────────────────────────────────────────────────────────────────────
RCPT="${BACKUP%.dump}.rehearsal"
[ -f "$BACKUP" ] && [ -f "$MANF" ] || stop "L2 backup or manifest missing ($BACKUP)"
[ -f "$RCPT" ] && grep -qx 'result=PASS' "$RCPT" || stop "L2 no PASS rehearsal receipt for $(basename "$BACKUP"): run restore-rehearsal-0101.sh on it first"
SHA_BACKUP=$(sha256sum "$BACKUP" | cut -c1-64); SHA_MANIFEST=$(sha256sum "$MANF" | cut -c1-64)
grep -qx "dump_sha256=$SHA_BACKUP" "$RCPT" || stop "L2 the backup is not the rehearsed file (sha256 differs from the receipt)"
grep -qx "manifest_sha256=$SHA_MANIFEST" "$RCPT" || stop "L2 the manifest is not the rehearsed one (sha256 differs from the receipt)"
grep -qx 'ledger|100|0100' "$MANF" && grep -q '^fkorphan|0|' "$MANF" || stop "L2 the manifest is not at 100 / 0100 or has foreign-key orphans"
ok "L2 recovery point $(basename "$BACKUP") sha256 ${SHA_BACKUP:0:16} (rehearsal receipt PASS $(sed -n 's/^at=//p' "$RCPT")) + manifest ${SHA_MANIFEST:0:16}"

# ── C / D connection ────────────────────────────────────────────────────────────────────────────────────────────────────────
if [ -z "$LOCAL_DB" ]; then
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "C control plane: $REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY (${LINE:-not found})"
  ok "C control plane $LINE"
  echo "Pegá la contraseña de la BASE de PRODUCCIÓN con Shift+Insert (no se ve) y Enter:"
  read -rs PGPASSWORD; echo; PGPASSWORD=$(printf '%s' "$PGPASSWORD" | tr -d '\r\n'); [ -n "$PGPASSWORD" ] || stop "empty password"
  export PGPASSWORD PGHOST="$HOST" PGPORT=5432 PGUSER="postgres.$REF" PGDATABASE=postgres PGSSLMODE=require
  psqlc() { docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE "$CLIENT" psql -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://$PGUSER:$(node -e 'process.stdout.write(encodeURIComponent(process.env.PGPASSWORD))')@$PGHOST:$PGPORT/$PGDATABASE?sslmode=require"
  INC() { (cd "$DEPLOY" && node scripts/target-db/apply-incremental.mjs --from 0100 --to 0101 --client "$CLIENT" --production --expected-project-ref "$REF" \
      --forbidden-refs "$LEGACY_REFS" --confirm-project "$REF" --confirm-from 0100 --confirm-to 0101 "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
else
  psqlc() { docker exec -i "$CLIENT" psql -U postgres -d "$LOCAL_DB" -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
  export MIGRATION_TARGET_DB_URL="postgresql://postgres:postgres@127.0.0.1:5432/$LOCAL_DB"
  INC() { (cd "$DEPLOY" && node scripts/target-db/apply-incremental.mjs --from 0100 --to 0101 --client "$CLIENT" "$@" 2>&1 | grep -v 'VERIFIED_APPLIED'); }
fi
FP=$(psqlc -c "SELECT (to_regclass('migration_ledger.applied') IS NOT NULL) || '|' || (to_regclass('public.perfiles') IS NOT NULL) || '|' || (to_regclass('public.purchases') IS NOT NULL) || '|' || (to_regnamespace('sim') IS NULL)" | grep '|')
[ "$FP" = "true|true|true|true" ] || stop "D1 not the production ERP database (or authentication failed)"
ok "D1 database fingerprint $FP"
manifest() { { echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | psqlc -v ON_ERROR_STOP=1 -f -; }

controls() {
  # D2 read-only preflight (local test: the database name check is the only expected difference)
  PRE=$(psqlc -v ON_ERROR_STOP=1 -f - < "$HERE/preflight-0101-0102.sql")
  [ -n "$LOCAL_DB" ] && PRE=$(echo "$PRE" | grep -v '^check|1_IDENTIDAD|FAIL|database postgres.*:: got '"$LOCAL_DB"'|truetruetruetrue$')
  echo "$PRE" | grep -q '^check|' || stop "D2 preflight query failed: $(echo "$PRE" | head -2)"
  BAD=$(echo "$PRE" | grep '^check|' | grep -v '|PASS|')
  [ -z "$BAD" ] || { echo "$BAD"; stop "D2 read-only preflight has failing checks"; }
  ok "D2 read-only preflight: $(echo "$PRE" | grep -c '^check|.*|PASS|') checks PASS (ledger 100 / 0100, digests, locks, 0101 / 0102 absent, dependencies, definers, no foreign-key orphan)"
  # D3 nothing changed since the backup
  NOW=$(manifest); echo "$NOW" | grep -qE '^(ERROR|psql:)' && stop "D3 manifest query failed: $(echo "$NOW" | grep -m1 -E '^(ERROR|psql:)')"
  echo "$NOW" > "$T/now.manifest"
  CH=$(diff <(grep -E '^(table|ledger|objects|acl|defs)\|' "$MANF" | sort) <(grep -E '^(table|ledger|objects|acl|defs)\|' "$T/now.manifest" | sort) | grep '^[<>]' | cut -c3- | cut -d'|' -f1-2 | sort -u)
  [ -z "$CH" ] || stop "D3 the database changed since the backup ($(echo "$CH" | wc -l | tr -d ' ') item(s): $(echo "$CH" | head -8 | tr '\n' ' ')): a restore to that point would LOSE these changes — take a new backup (backup-pre-0101.sh), rehearse it, and update the pinned sha256"
  ok "D3 no change since the backup: $(grep -c '^table|' "$T/now.manifest") tables (rows + content), ledger, objects, privileges and structure identical"
  # D4 runner dry-run
  DRY=$(INC --dry-run); echo "$DRY" | grep -vE 'RESULT|DRY-RUN' | sed 's/^/      /'
  echo "$DRY" | grep -q 'state AT_FROM; pending 0101$' && echo "$DRY" | grep -q '0101  0b525fd0b365  PENDING' && echo "$DRY" | grep -q 'RESULT: DRY-RUN OK' \
    || stop "D4 runner dry-run did not report exactly: 100 rows verified, 0101 0b525fd0b365 pending"
  ok "D4 runner dry-run 0100 → 0101: 100 rows verified (full sha256), 0101 0b525fd0b365 PENDING, nothing written"
}
controls

if [ "$MODE" = preflight ]; then
  unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
  echo "APPLY PREFLIGHT: PASS — nothing was written. To apply: bash integrations/whatsapp/production/apply-0101.sh apply"
  exit 0
fi

# ── apply ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
echo "Every control PASS. To apply 0101 to ${LOCAL_DB:-granja-santo-tomas-v1} type exactly:  APLICAR 0101"
# typed at the terminal; only a local test may pass it as APPLY_CONFIRM
if [ -n "$LOCAL_DB" ] && [ -n "${APPLY_CONFIRM:-}" ]; then CONFIRM=$APPLY_CONFIRM; else read -r CONFIRM < /dev/tty; fi
CONFIRM=$(printf '%s' "$CONFIRM" | tr -d '\r')
[ "$CONFIRM" = "APLICAR 0101" ] || stop "confirmation not given"
APPLIED=1
OUT=$(INC --verify-profile ADR025_POST_0101); echo "$OUT" | grep -v '^    OK '
echo "$OUT" | grep -q '0101  0b525fd0b365  APPLIED' && echo "$OUT" | grep -q 'starting ledger: 100 · ending ledger: 101' \
  && echo "$OUT" | grep -q 'RESULT: APPLIED 0100→0101' && ! echo "$OUT" | grep -q ' MAL ' \
  && P1=PASS || P1=FAIL
echo "$P1  P1 0101 applied once, ledger 100 → 101, ADR025_POST_0101: $(echo "$OUT" | grep -c '^    OK ') OK, $(echo "$OUT" | grep -c ' MAL ') MAL"
P2V=$(psqlc -c "SELECT (SELECT count(*) || '|' || max(version) FROM migration_ledger.applied) || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version = '0101')
   || '|' || (SELECT count(*) FROM migration_ledger.applied WHERE version > '0101') || '|' || (to_regnamespace('wa') IS NULL)
   || '|' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'wa\_%')")
[ "$P2V" = "101|0101|1|0|true|0" ] && P2=PASS || P2=FAIL
echo "$P2  P2 ledger 101 / 0101, 0101 once, no 0102, no schema wa, no public.wa_* (WhatsApp gateway not installed) :: $P2V"
AFTER=$(manifest)
CHG=$(join -t'|' -1 2 -2 2 <(grep '^table|' "$T/now.manifest" | sort -t'|' -k2,2) <(grep '^table|' <<< "$AFTER" | sort -t'|' -k2,2) | awk -F'|' '($3 != $6 || $4 != $7) && $1 != "migration_ledger.applied" {print $1}')   # the ledger row of 0101 is P2
NEWT=$(comm -13 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
NEWROWS=$(grep -E '^table\|public\.expense_pending_(classification|resolution)\|' <<< "$AFTER" | cut -d'|' -f3 | tr '\n' ' ')
GONE=$(comm -23 <(grep '^table|' "$T/now.manifest" | cut -d'|' -f2 | sort) <(grep '^table|' <<< "$AFTER" | cut -d'|' -f2 | sort) | tr '\n' ' ')
[ -z "$CHG" ] && [ -z "$GONE" ] && [ "$NEWT" = "public.expense_pending_classification public.expense_pending_resolution " ] && [ "$NEWROWS" = "0 0 " ] && P3=PASS || P3=FAIL
echo "$P3  P3 pre-existing tables unchanged (rows + content): changed [${CHG}] removed [${GONE}] · new [${NEWT}] rows [${NEWROWS}]"
[ -n "$CHG" ] && echo "      a changed table can be concurrent ERP use during the window: review before any conclusion"
RE=$(INC --verify-profile ADR025_POST_0101)
echo "$RE" | grep -q 'RESULT: NO-OP' && ! echo "$RE" | grep -q ' MAL ' && P4=PASS || P4=FAIL
echo "$P4  P4 re-run: $(echo "$RE" | grep 'RESULT:' | sed 's/^ *//')"
unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$P1$P2$P3$P4" = PASSPASSPASSPASS ]; then echo "APPLY 0101: PASS"; else echo "APPLY 0101: FAIL — STOP: do not continue; report this output (0101 stays installed and inert; recovery: rehearsed backup ${SHA_BACKUP:0:16})"; fi
