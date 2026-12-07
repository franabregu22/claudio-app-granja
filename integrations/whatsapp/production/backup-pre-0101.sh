#!/usr/bin/env bash
# ADR-025 — logical recovery point of PRODUCTION before 0101 (ledger 0100), before 0102 (--at 0101), before 0103 / 0104 (--at 0102) before 0105 (--at 0104), before 0106 (--at 0105), before 0107 (--at 0106), before 0108 (--at 0107) or before 0109 (--at 0108) (granja-santo-tomas-v1,
# ycmkpnunhxluqqtecbyu). READ-ONLY on the database.
# Needed because the project has no PITR and no listed physical backup.
#   ONE snapshot: a REPEATABLE READ READ ONLY session exports its snapshot; pg_dump uses it (--snapshot), and the same session then
#   writes the recovery manifest (recovery-manifest.sql: covered schemas, ledger, object fingerprint, per-table rows + digest, outside
#   policies to recreate around a restore, reference cron / storage data). Then the session rolls back.
#   Scope (decided by the manifest): the application schemas — public, migration_ledger and any other postgres-owned non-platform
#   schema. NOT covered (platform; a public restore does not touch them): auth users, storage files (S3) and their metadata, Vault
#   secrets (never dumped), cron jobs (reference lines only), Edge functions (in the repository).
#   Files: ~/granja-private/adr025-pre-<next>-<ts>.dump + .manifest (outside the repository, never committed).
#   Prints only sizes, digests and counts — never content. The password is typed privately and never printed or stored.
#
#   bash integrations/whatsapp/production/backup-pre-0101.sh [--at 0100|0101|0102|0104|0105|0106|0107|0108]  production (owner; default 0100)
#   bash integrations/whatsapp/production/backup-pre-0101.sh [--at …] --local-test <db>       same procedure on a local database
set -u
export MSYS_NO_PATHCONV=1
LOCAL_DB=""; AT=0100
while [ $# -gt 0 ]; do case "$1" in
  --at) AT="${2:-}"; shift 2;;
  --local-test) LOCAL_DB="${2:-}"; [[ "$LOCAL_DB" =~ ^[a-z0-9_]+$ ]] || { echo "usage: --local-test <local database name>"; exit 2; }; shift 2;;
  *) echo "usage: $0 [--at 0100|0101|0102|0104|0105|0106|0107|0108|0109|0110|0111|0112|0113|0114|0115|0116|0117|0118|0119|0120|0123|0124|0127|0128|0129|0130|0131|0132] [--local-test <local database name>]"; exit 2;;
esac; done
case "$AT" in 0100) NEXT=0101; ROWS=100;; 0101) NEXT=0102; ROWS=101;; 0102) NEXT=0103; ROWS=102;; 0104) NEXT=0105; ROWS=104;; 0105) NEXT=0106; ROWS=105;; 0106) NEXT=0107; ROWS=106;; 0107) NEXT=0108; ROWS=107;; 0108) NEXT=0109; ROWS=108;; 0109) NEXT=0110; ROWS=109;; 0110) NEXT=0111; ROWS=110;; 0111) NEXT=0112; ROWS=111;; 0112) NEXT=0113; ROWS=112;; 0113) NEXT=0114; ROWS=113;; 0114) NEXT=0115; ROWS=114;; 0115) NEXT=0116; ROWS=115;; 0116) NEXT=0117; ROWS=116;; 0117) NEXT=0118; ROWS=117;; 0118) NEXT=0119; ROWS=118;; 0119) NEXT=0120; ROWS=119;; 0120) NEXT=0121; ROWS=120;; 0123) NEXT=0124; ROWS=123;; 0124) NEXT=0125; ROWS=124;; 0127) NEXT=0128; ROWS=127;; 0128) NEXT=0129; ROWS=128;; 0129) NEXT=0130; ROWS=129;; 0130) NEXT=0131; ROWS=130;; 0131) NEXT=0132; ROWS=131;; 0132) NEXT=0133; ROWS=132;; 0133) NEXT=0134; ROWS=133;; 0134) NEXT=0135; ROWS=134;; 0135) NEXT=0136; ROWS=135;; 0136) NEXT=0137; ROWS=136;; 0137) NEXT=0138; ROWS=137;; 0138) NEXT=0139; ROWS=138;; 0139) NEXT=0140; ROWS=139;; 0140) NEXT=0141; ROWS=140;; 0141) NEXT=0142; ROWS=141;; 0142) NEXT=0143; ROWS=142;; 0143) NEXT=0144; ROWS=143;; 0144) NEXT=0145; ROWS=144;; 0145) NEXT=0146; ROWS=145;; 0146) NEXT=0147; ROWS=146;; 0147) NEXT=0148; ROWS=147;; 0149) NEXT=0150; ROWS=149;; 0150) NEXT=0151; ROWS=150;; *) echo "usage: --at 0100|0101|0102|0104|0105|0106|0107|0108|0109|0110|0111|0112|0113|0114|0115|0116|0117|0118|0119|0120|0123|0124|0127|0128|0129|0130|0131|0132|0133|0134|0135|0136|0137|0138|0139|0140|0141|0142|0143|0144|0145|0146|0147|0149|0150"; exit 2;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REF=ycmkpnunhxluqqtecbyu
HOST=aws-0-sa-east-1.pooler.supabase.com
CLIENT=supabase_db_Claudio_app_Granja
DIR="${GRANJA_PRIVATE_DIR:-$HOME/granja-private}"; mkdir -p "$DIR"
F="$DIR/adr025-pre-$NEXT-$(date '+%Y%m%d-%H%M%S')${LOCAL_DB:+-local-$LOCAL_DB}"
stop() { echo "STOP: $*"; unset PGPASSWORD; [ -n "${PSQL_PID:-}" ] && kill "$PSQL_PID" 2>/dev/null; exit 2; }
if [ -z "$LOCAL_DB" ]; then
  LINE=$(supabase projects list -o json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d.slice(d.search(/[\[{]/)));const p=j.find(x=>(x.ref||x.id)==='$REF');console.log(p?[p.ref||p.id,p.name,p.region,p.status].join('|'):'')}catch{console.log('')}})")
  [ "$LINE" = "$REF|granja-santo-tomas-v1|sa-east-1|ACTIVE_HEALTHY" ] || stop "$REF is not granja-santo-tomas-v1 / sa-east-1 / ACTIVE_HEALTHY"
  echo "Pegá la contraseña de la BASE de PRODUCCIÓN con Shift+Insert (no se ve) y Enter:"
  read -rs PGPASSWORD; echo; PGPASSWORD=$(printf '%s' "$PGPASSWORD" | tr -d '\r\n'); [ -n "$PGPASSWORD" ] || stop "empty password"
  export PGPASSWORD PGHOST="$HOST" PGPORT=5432 PGUSER="postgres.$REF" PGDATABASE=postgres PGSSLMODE=require
  DX=(docker exec -i -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE "$CLIENT")
else
  DX=(docker exec -i -e PGUSER=postgres -e PGDATABASE="$LOCAL_DB" "$CLIENT")
fi
# the snapshot session (kept open while pg_dump runs)
coproc PSQL { "${DX[@]}" psql -X -q -t -A -v ON_ERROR_STOP=1 2>&1; }
PSQL_PID=$PSQL_PID
rd() { local l; while IFS= read -r -t 600 l <&"${PSQL[0]}"; do l=${l%$'\r'}; [ "$l" = "__END__" ] && return 0; printf '%s\n' "$l"; done; return 1; }
printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "SELECT count(*) || '|' || max(version) FROM migration_ledger.applied;" \
  "SELECT pg_export_snapshot();" '\echo __END__' >&"${PSQL[1]}"
HEAD=$(rd) || stop "the snapshot session did not answer"
LEDGER=$(echo "$HEAD" | sed -n 1p); SNAP=$(echo "$HEAD" | sed -n 2p)
echo "ledger at the snapshot: $LEDGER"
[ "$LEDGER" = "$ROWS|$AT" ] || stop "the database is not exactly at $AT ($HEAD)"
[[ "$SNAP" =~ ^[0-9A-F-]+$ ]] || stop "no exported snapshot ($HEAD)"
# the covered schemas, from the manifest rule, in the same snapshot
{ cat "$HERE/recovery-manifest.sql"; echo '\echo __END__'; } >&"${PSQL[1]}"
MAN=$(rd) || stop "the manifest did not complete"
echo "$MAN" | grep -qE '^(ERROR|psql:)' && stop "manifest error: $(echo "$MAN" | grep -m1 -E '^(ERROR|psql:)')"
SCHEMAS=$(echo "$MAN" | sed -n 's/^schemas|//p')
[ -n "$SCHEMAS" ] || stop "no covered schema"
NARGS=(); IFS=',' read -ra SL <<< "$SCHEMAS"; for s in "${SL[@]}"; do NARGS+=(-n "$s"); done
"${DX[@]}" pg_dump -Fc --snapshot="$SNAP" "${NARGS[@]}" > "$F.dump" || stop "pg_dump failed (partial file: $F.dump)"
printf '%s\n' "ROLLBACK;" '\q' >&"${PSQL[1]}"; wait "$PSQL_PID" 2>/dev/null; PSQL_PID=""
unset PGPASSWORD
printf '%s\n' "$MAN" > "$F.manifest"
chmod 600 "$F.dump" "$F.manifest"
N=$("${DX[@]}" pg_restore --list < "$F.dump" 2>/dev/null | grep -vc '^;')
[ "$N" -gt 0 ] || stop "the archive cannot be listed"
echo "covered schemas: $SCHEMAS"
echo "recovery point: $F.dump"
echo "  dump: size $(du -h "$F.dump" | cut -f1) · sha256 $(sha256sum "$F.dump" | cut -c1-16) · archive entries $N"
echo "  manifest: $(grep -c '^table|' "$F.manifest") tables · $(echo "$MAN" | sed -n 's/^objects|/objects /p') · $(grep -c '^extpolicy|' "$F.manifest") outside policies · outside dependents $(echo "$MAN" | grep '^extdep|' | cut -d'|' -f3 | awk '{s+=$1} END {print s+0}') · sha256 $(sha256sum "$F.manifest" | cut -c1-16)"
ORPH=$(echo "$MAN" | sed -n 's/^fkorphan|//p')
echo "  foreign-key orphans (total|constraints): $ORPH"
[ "${ORPH%%|*}" = 0 ] || echo "  WARNING: rows violate validated foreign keys — this recovery point does NOT restore as it is (the rehearsal stops): owner decision"
echo "  reference (not restored): $(grep -c '^ref|cron|' "$F.manifest") cron jobs · storage $(grep '^ref|storage|' "$F.manifest" | cut -d'|' -f3,5 | paste -sd' ')"
echo "== done (READ-ONLY; next: bash integrations/whatsapp/production/restore-rehearsal-0101.sh $F.dump)"
