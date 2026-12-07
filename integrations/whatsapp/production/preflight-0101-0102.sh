#!/usr/bin/env bash
# ADR-025 — PRODUCTION preflight of migrations 0101 + 0102 (granja-santo-tomas-v1, ycmkpnunhxluqqtecbyu), STRICTLY READ-ONLY. Owner shell.
#   guards:  only this ref (staging / Farm ERP refused) · control plane name / region / status · backup / PITR status (read-only API)
#   then:    preflight-0101-0102.sql in ONE "REPEATABLE READ READ ONLY" transaction, rolled back
#            incremental runner, read-only modes only, each from the exact tree of its commit (0042 / 0046 as CRLF bytes):
#              5cea130  ADR018_POST_0100 --verify-only   (the 0001…0100 state the new profiles build on)
#              264f6d9  --from 0100 --to 0101 --dry-run   (step 1 tree: 0101 pending, nothing beyond)
#              c35f0db  --from 0100 --to 0102 --dry-run   (step 2 tree: 0101 → 0102 pending, every sha256 verified)
# Two verdicts: TECHNICAL PREFLIGHT (groups 1–6, always completed) and MIGRATION GO (also needs a recovery point, group 7).
# Nothing is created, changed, granted or applied. The password is typed privately and never printed or stored.
#
#   bash integrations/whatsapp/production/preflight-0101-0102.sh                  production (owner)
#   bash integrations/whatsapp/production/preflight-0101-0102.sh --local-test postgres   same checks on the LOCAL ERP database of the
#                                                                                  Docker client (no control plane, no password, loopback)
set -u
export MSYS_NO_PATHCONV=1   # keeps docker / psql arguments intact; every path handed to a Windows program below is a Windows path
LOCAL_DB=""
case "${1:-}" in
  --local-test) LOCAL_DB="${2:-}"; [[ "$LOCAL_DB" =~ ^[a-z0-9_]+$ ]] || { echo "usage: --local-test <local database name>"; exit 2; };;
  "") ;;
  *) echo "usage: $0 [--local-test <local database name>]"; exit 2;;
esac
# Windows path of this directory (Git Bash: pwd -W; elsewhere pwd): git.exe / node.exe never receive a /c/… path
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: $HERE is not inside a git repository"; exit 2; }
REF=ycmkpnunhxluqqtecbyu
LEGACY_REFS=aplbsutpzgemexayldct,shdrztqgwpyyxclgfpdg
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
# the three deployment commits, pinned by full id
TREES="5cea130:5cea1303bf9871449d4d2b2cfc81124294719205 264f6d9:264f6d9d4617e939b558bc30004308a6f0d2e0c0 c35f0db:c35f0db065723d1dbf72196010801ec0e4690fcf"
OUTF="$HERE/preflight-0101-0102-output.txt"
exec > >(tee -a "$OUTF") 2>&1
echo "######## run $(date '+%Y-%m-%d %H:%M:%S') — ADR-025 preflight 0101 + 0102 (READ-ONLY)${LOCAL_DB:+ — LOCAL TEST on $LOCAL_DB}"
echo "repository: $REPO"
T="$(mktemp -d)"
stop() { echo "STOP: $*"; unset PGPASSWORD MIGRATION_TARGET_DB_URL; rm -rf "$T"; echo "== done (STOPPED, nothing executed on the database)"; exit 2; }

# ── 1. deployment trees (local only, before any connection) ─────────────────────────────────────────────────────────────────
for e in $TREES; do
  c=${e%%:*}; full=${e##*:}
  got=$(git -C "$REPO" rev-parse --verify --quiet "$full^{commit}") || stop "commit $c ($full) is not in this repository: fetch the branch adr025-erp-integration"
  [ "$got" = "$full" ] || stop "commit $c resolves to $got"
  mkdir -p "$T/$c"
  # archive to a file first (bash redirection: no path handed to git.exe); tar only reads it once git succeeded and it lists
  git -C "$REPO" archive --format=tar "$full" supabase/target-migrations scripts > "$T/$c.tar" || stop "git archive of $c failed"
  [ -s "$T/$c.tar" ] && tar -tf "$T/$c.tar" > /dev/null 2>&1 || stop "the export of $c is not a valid tar archive"
  tar -xf "$T/$c.tar" -C "$T/$c" || stop "cannot extract $c"
  for f in 0042_mp_contract_hardening.sql 0046_reporting_views.sql; do sed -i 's/$/\r/' "$T/$c/supabase/target-migrations/$f"; done
  S=$(cd "$T/$c/supabase/target-migrations" && sha256sum 0042_*.sql 0046_*.sql 0101_*.sql 0102_*.sql 2>/dev/null | cut -c1-12 | tr '\n' ' ')
  echo "tree $c: $(ls "$T/$c/supabase/target-migrations" | wc -l) migrations, last $(ls "$T/$c/supabase/target-migrations" | tail -1 | cut -c1-4) · sha256[0..12] 0042 0046 [0101 0102]: $S"
done
[ "$(ls "$T/5cea130/supabase/target-migrations" | tail -1 | cut -c1-4)" = 0100 ] || stop "base tree does not end at 0100"
[ "$(ls "$T/264f6d9/supabase/target-migrations" | tail -1 | cut -c1-4)" = 0101 ] || stop "step 1 tree does not end at 0101"
[ "$(ls "$T/c35f0db/supabase/target-migrations" | tail -1 | cut -c1-4)" = 0102 ] || stop "step 2 tree does not end at 0102"

# ── 2. identity and platform recovery point (control plane, read-only) ─────────────────────────────────────────────────────
if [ -z "$LOCAL_DB" ]; then
  case "$REF" in aplbsutpzgemexayldct|shdrztqgwpyyxclgfpdg) stop "not the production ERP";; esac
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  echo "control plane: ${LINE:-not found}"
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "$REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY"
  BK=$(supabase backups list --project-ref "$REF" -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const b=(j.backups||[]).filter(x=>String(x.status||'').toUpperCase()==='COMPLETED');const last=b.map(x=>x.inserted_at).sort().pop()||'none';console.log('pitr='+j.pitr_enabled+'|completed_backups='+b.length+'|latest='+last)}catch{console.log('unavailable')}})")
else
  BK="local test (no control plane)"
fi
case "$BK" in pitr=true*) BKV=PASS;; *completed_backups=0*|unavailable|local*) BKV=BLOCKED;; *) BKV=PASS;; esac
echo "info|backup / PITR (control plane)|$BK"

# ── 3. database (one read-only transaction) ─────────────────────────────────────────────────────────────────────────────────
if [ -z "$LOCAL_DB" ]; then
  echo "Pegá la contraseña de la BASE de PRODUCCIÓN con Shift+Insert (no se ve) y Enter:"
  read -rs PGPASSWORD; echo; PGPASSWORD=$(printf '%s' "$PGPASSWORD" | tr -d '\r\n'); [ -n "$PGPASSWORD" ] || stop "empty password"
  export PGPASSWORD PGHOST="$HOST" PGPORT=5432 PGUSER="postgres.$REF" PGDATABASE=postgres PGSSLMODE=require
  psqlc() { docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE "$CLIENT" psql -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
else
  psqlc() { docker exec -i "$CLIENT" psql -U postgres -d "$LOCAL_DB" -X -q -t -A "$@" 2>&1 | tr -d '\r' | sed 's/^psql:<stdin>:[0-9]*: //'; }
fi
FP=$(psqlc -c "SELECT (to_regclass('migration_ledger.applied') IS NOT NULL) || '|' || (to_regclass('public.perfiles') IS NOT NULL) || '|' || (to_regclass('public.purchases') IS NOT NULL) || '|' || (to_regnamespace('sim') IS NULL)" | grep '|')
echo "database fingerprint (ledger|perfiles|purchases|no_sim): ${FP:-unavailable}"
[ "$FP" = "true|true|true|true" ] || stop "not the production ERP database (or authentication failed)"
OUT=$(psqlc -f - < "$HERE/preflight-0101-0102.sql")
echo "$OUT" | grep -E '^(check|info)[|]|ERROR'

# ── 4. runner, read-only modes, from the exact commit trees ────────────────────────────────────────────────────────────────
if [ -z "$LOCAL_DB" ]; then
  # the runner reads the same connection as one URL, built here and never printed
  export MIGRATION_TARGET_DB_URL="postgresql://$PGUSER:$(node -e 'process.stdout.write(encodeURIComponent(process.env.PGPASSWORD))')@$PGHOST:$PGPORT/$PGDATABASE?sslmode=require"
  INC() { local from=$1 to=$2; shift 2
    node scripts/target-db/apply-incremental.mjs --from "$from" --to "$to" --client "$CLIENT" --production --expected-project-ref "$REF" \
      --forbidden-refs "$LEGACY_REFS" --confirm-project "$REF" --confirm-from "$from" --confirm-to "$to" "$@" 2>&1 | grep -vE 'VERIFIED_APPLIED|^\s+OK ' ; }
else
  export MIGRATION_TARGET_DB_URL="postgresql://postgres:postgres@127.0.0.1:5432/$LOCAL_DB"
  INC() { local from=$1 to=$2; shift 2
    node scripts/target-db/apply-incremental.mjs --from "$from" --to "$to" --client "$CLIENT" "$@" 2>&1 | grep -vE 'VERIFIED_APPLIED|^\s+OK ' ; }
fi
echo "== runner 5cea130: ADR018_POST_0100 --verify-only (read-only profile)"
R0=$(cd "$T/5cea130" && INC 0072 0100 --verify-profile ADR018_POST_0100 --verify-only); echo "$R0"
echo "== runner 264f6d9: 0100 → 0101 --dry-run"
R1=$(cd "$T/264f6d9" && INC 0100 0101 --dry-run); echo "$R1"
echo "== runner c35f0db: 0100 → 0102 --dry-run"
R2=$(cd "$T/c35f0db" && INC 0100 0102 --dry-run); echo "$R2"
unset PGPASSWORD MIGRATION_TARGET_DB_URL
rm -rf "$T"
OUT="$OUT
check|6_PERFILES|$(echo "$R0" | grep -q 'RESULT: NO-OP' && ! echo "$R0" | grep -q ' MAL ' && echo PASS || echo FAIL)|ADR018_POST_0100 --verify-only: every check OK
check|2_LEDGER|$(echo "$R1" | grep -q 'state AT_FROM; pending 0101$' && echo "$R1" | grep -q '0101  0b525fd0b365  PENDING' && echo "$R1" | grep -q 'RESULT: DRY-RUN OK' && echo PASS || echo FAIL)|step 1 tree: 100 rows verified (full sha256), 0101 0b525fd0b365 pending, DRY-RUN OK
check|2_LEDGER|$(echo "$R2" | grep -q 'pending 0101,0102$' && echo "$R2" | grep -q '0102  b51c8dc21d72  PENDING' && echo "$R2" | grep -q 'RESULT: DRY-RUN OK' && echo PASS || echo FAIL)|step 2 tree: 0101 → 0102 pending (0102 b51c8dc21d72), DRY-RUN OK"
echo "$OUT" | grep -E '^check\|(2_LEDGER|6_PERFILES)\|' | tail -3

# ── 5. verdicts ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
verdict() { local g; g=$(echo "$OUT" | grep "^check|$1|"); [ -z "$g" ] && echo UNKNOWN && return
  echo "$g" | grep -q "|FAIL|" && echo FAIL && return; echo "$g" | grep -q "|UNKNOWN|" && echo UNKNOWN && return; echo PASS; }
TECH=PASS
for g in 1_IDENTIDAD 2_LEDGER 3_BLOQUEOS 4_AUSENCIA 5_DEPENDENCIAS 6_PERFILES; do v=$(verdict $g); echo "$g: $v"; [ "$v" = PASS ] || TECH=FAIL; done
echo "7_BACKUP: $BKV ($BK)"
RST=$(verdict 8_RESTAURABLE); echo "8_RESTAURABLE: $RST (a logical recovery point of this database restores as it is)"
echo "TECHNICAL PREFLIGHT: $TECH"
if [ "$TECH" != PASS ]; then echo "MIGRATION GO: BLOCKED — technical preflight failed"
elif [ "$BKV" = PASS ]; then echo "MIGRATION GO: READY FOR OWNER GO (platform recovery point)"
elif [ "$RST" = PASS ]; then echo "MIGRATION GO: BLOCKED — no platform recovery point; a verified logical recovery point (backup-pre-0101.sh + restore-rehearsal-0101.sh PASS) is required first"
else echo "MIGRATION GO: BLOCKED — no platform recovery point AND a logical recovery point would not restore as it is (foreign-key orphans): owner decision"; fi
echo "== done (READ-ONLY: SQL transaction rolled back; runner in --verify-only / --dry-run; 0 writes)"
