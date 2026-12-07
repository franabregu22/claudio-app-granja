#!/usr/bin/env bash
# ADR-025 — RESTORE REHEARSAL of a logical recovery point (backup-pre-0101.sh) on an ISOLATED LOCAL database. Never touches production:
# there is no remote connection in this script; every statement runs in the local Docker client against erp_restore_rehearsal only.
#   1 erp_restore_rehearsal = exact copy of the local ERP (TEMPLATE postgres, at 0100), database ACL as in Supabase
#   2 brought to the state a recovery would start from: 0101 → 0102 applied by the incremental runner from the exact tree of c35f0db,
#     plus one write after the dump (one financial_account name changed; must change exactly 1 row)
#   3 the restore, ONE transaction:
#       guard (database name) · ADR-025 objects created after the dump dropped (schema wa, public.wa_*, the 0101 tables / functions)
#       · outside policies depending on the restored schemas dropped · pg_restore --clean --if-exists of every postgres-owned entry
#       (the public schema itself and the platform default privileges are never dropped; the target's default privileges of
#       postgres are suspended so recreated objects get exactly the dumped privileges, then the dumped default privileges are
#       re-applied) · the same policies recreated
#   4 verification: recovery manifest of the restored copy = the manifest written with the dump (schemas, ledger, object fingerprint,
#     every table row count + content digest, outside policies, no other outside dependent); the verification profile of the
#     dumped level --verify-only (ledger 0100: ADR018_POST_0100 from 5cea130 · ledger 0101: ADR025_POST_0101 from 264f6d9 ·
#     ledger 0102: ADR025_POST_0102 from c35f0db; the copy is then brought to 0104 from e041529 before the restore)
#   5 erp_restore_rehearsal dropped (--keep leaves it)
#
#   bash integrations/whatsapp/production/restore-rehearsal-0101.sh <file.dump> [--keep]      (<file.manifest> next to it)
set -u
export MSYS_NO_PATHCONV=1
DUMP="${1:-}"; KEEP="${2:-}"
[ -f "$DUMP" ] || { echo "usage: $0 <recovery point .dump> [--keep]"; exit 2; }
MANF="${DUMP%.dump}.manifest"
[ -f "$MANF" ] || { echo "STOP: manifest $MANF not found (written by backup-pre-0101.sh next to the dump)"; exit 2; }
ORPH=$(sed -n 's/^fkorphan|//p' "$MANF")
[ "${ORPH%%|*}" = 0 ] || { echo "STOP: the recovery point has foreign-key orphans (${ORPH#*|}): pg_restore re-validates every foreign key, so it does not restore as it is — owner decision"; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
REPO="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null)" || { echo "STOP: not inside a git repository"; exit 2; }
C=supabase_db_Claudio_app_Granja
DB=erp_restore_rehearsal
ADM=(docker exec -i "$C" psql -U supabase_admin -d template1 -X -q -t -A -v ON_ERROR_STOP=1)
RR=(docker exec -i "$C" psql -U postgres -d "$DB" -X -q -t -A -v ON_ERROR_STOP=1)
T="$(mktemp -d)"
stop() { echo "STOP: $*"; rm -rf "$T"; echo "== done (STOPPED; $DB kept for inspection)"; exit 2; }
echo "######## restore rehearsal $(date '+%Y-%m-%d %H:%M:%S') — $(basename "$DUMP") (sha256 $(sha256sum "$DUMP" | cut -c1-16)) → local $DB"

# exact commit trees (same export as the preflight)
case "$(sed -n 's/^ledger|//p' "$MANF")" in
  "100|0100") LEVEL=0100; PTREE=5cea130; PFROM=0072; PROFILE=ADR018_POST_0100; ATREE=c35f0db; ATO=0102;;
  "101|0101") LEVEL=0101; PTREE=264f6d9; PFROM=0100; PROFILE=ADR025_POST_0101; ATREE=c35f0db; ATO=0102;;
  "102|0102") LEVEL=0102; PTREE=c35f0db; PFROM=0101; PROFILE=ADR025_POST_0102; ATREE=e041529; ATO=0104;;
  "104|0104") LEVEL=0104; PTREE=e041529; PFROM=0102; PROFILE=ADR025_POST_0104; ATREE=d7bcb13; ATO=0105;;
  "105|0105") LEVEL=0105; PTREE=acfa43d; PFROM=0104; PROFILE=ADR025_POST_0105; ATREE=be6dae1; ATO=0106;;
  "106|0106") LEVEL=0106; PTREE=be6dae1; PFROM=0105; PROFILE=ADR025_POST_0106; ATREE=5830585; ATO=0107;;
  "107|0107") LEVEL=0107; PTREE=5830585; PFROM=0106; PROFILE=ADR025_POST_0107; ATREE=be3496a; ATO=0108;;
  "108|0108") LEVEL=0108; PTREE=be3496a; PFROM=0107; PROFILE=ADR025_POST_0108; ATREE=4087684; ATO=0151;;
  "109|0109") LEVEL=0109; PTREE=5a9a41e; PFROM=0108; PROFILE=ADR025_POST_0109; ATREE=4087684; ATO=0151;;
  "110|0110") LEVEL=0110; PTREE=cd54234; PFROM=0109; PROFILE=ADR025_POST_0110; ATREE=4087684; ATO=0151;;
  "111|0111") LEVEL=0111; PTREE=7c73f78; PFROM=0110; PROFILE=ADR025_POST_0111; ATREE=4087684; ATO=0151;;
  "112|0112") LEVEL=0112; PTREE=5145001; PFROM=0111; PROFILE=ADR025_POST_0112; ATREE=4087684; ATO=0151;;
  "113|0113") LEVEL=0113; PTREE=1529a30; PFROM=0112; PROFILE=ADR025_POST_0113; ATREE=4087684; ATO=0151;;
  "114|0114") LEVEL=0114; PTREE=7a1355a; PFROM=0113; PROFILE=ADR025_POST_0114; ATREE=4087684; ATO=0151;;
  "115|0115") LEVEL=0115; PTREE=a1e6920; PFROM=0114; PROFILE=ADR025_POST_0115; ATREE=4087684; ATO=0151;;
  "116|0116") LEVEL=0116; PTREE=d42744c; PFROM=0115; PROFILE=ADR025_POST_0116; ATREE=4087684; ATO=0151;;
  "117|0117") LEVEL=0117; PTREE=e6c03eb; PFROM=0116; PROFILE=ADR025_POST_0117; ATREE=4087684; ATO=0151;;
  "118|0118") LEVEL=0118; PTREE=fe5585c; PFROM=0117; PROFILE=ADR025_POST_0118; ATREE=4087684; ATO=0151;;
  "119|0119") LEVEL=0119; PTREE=9a250f2; PFROM=0118; PROFILE=ADR025_POST_0119; ATREE=4087684; ATO=0151;;
  "120|0120") LEVEL=0120; PTREE=6443d81; PFROM=0119; PROFILE=ADR025_POST_0120; ATREE=4087684; ATO=0151;;
  "123|0123") LEVEL=0123; PTREE=736edda; PFROM=0120; PROFILE=ADR025_POST_0123; ATREE=4087684; ATO=0151;;
  "124|0124") LEVEL=0124; PTREE=e779af5; PFROM=0123; PROFILE=ADR025_POST_0124; ATREE=4087684; ATO=0151;;
  "127|0127") LEVEL=0127; PTREE=e4359c2; PFROM=0126; PROFILE=ADR025_POST_0127; ATREE=4087684; ATO=0151;;
  "128|0128") LEVEL=0128; PTREE=0b67366; PFROM=0127; PROFILE=ADR025_POST_0128; ATREE=4087684; ATO=0151;;
  "129|0129") LEVEL=0129; PTREE=88d1689; PFROM=0128; PROFILE=ADR025_POST_0129; ATREE=4087684; ATO=0151;;
  "130|0130") LEVEL=0130; PTREE=be2bcf0; PFROM=0129; PROFILE=ADR025_POST_0130; ATREE=4087684; ATO=0151;;
  "131|0131") LEVEL=0131; PTREE=c111469; PFROM=0130; PROFILE=ADR025_POST_0131; ATREE=4087684; ATO=0151;;
  "132|0132") LEVEL=0132; PTREE=c688b8a; PFROM=0131; PROFILE=ADR025_POST_0132; ATREE=4087684; ATO=0151;;
  "133|0133") LEVEL=0133; PTREE=8dfdc47; PFROM=0132; PROFILE=ADR025_POST_0133; ATREE=4087684; ATO=0151;;
  "134|0134") LEVEL=0134; PTREE=d85e7f3; PFROM=0133; PROFILE=ADR025_POST_0134; ATREE=4087684; ATO=0151;;
  "135|0135") LEVEL=0135; PTREE=52debe2; PFROM=0134; PROFILE=ADR025_POST_0135; ATREE=4087684; ATO=0151;;
  "136|0136") LEVEL=0136; PTREE=ebe0f70; PFROM=0135; PROFILE=ADR025_POST_0136; ATREE=4087684; ATO=0151;;
  "137|0137") LEVEL=0137; PTREE=32d3745; PFROM=0136; PROFILE=ADR025_POST_0137; ATREE=4087684; ATO=0151;;
  "138|0138") LEVEL=0138; PTREE=90864ed; PFROM=0137; PROFILE=ADR025_POST_0138; ATREE=4087684; ATO=0151;;
  "139|0139") LEVEL=0139; PTREE=edbaba6; PFROM=0138; PROFILE=ADR025_POST_0139; ATREE=4087684; ATO=0151;;
  "140|0140") LEVEL=0140; PTREE=5970c52; PFROM=0139; PROFILE=ADR025_POST_0140; ATREE=4087684; ATO=0151;;
  "141|0141") LEVEL=0141; PTREE=2dce6ee; PFROM=0140; PROFILE=ADR025_POST_0141; ATREE=4087684; ATO=0151;;
  "142|0142") LEVEL=0142; PTREE=4d2b796; PFROM=0141; PROFILE=ADR025_POST_0142; ATREE=4087684; ATO=0151;;
  "143|0143") LEVEL=0143; PTREE=1e4c118; PFROM=0142; PROFILE=ADR025_POST_0143; ATREE=4087684; ATO=0151;;
  "144|0144") LEVEL=0144; PTREE=303f52f; PFROM=0143; PROFILE=ADR025_POST_0144; ATREE=4087684; ATO=0151;;
  "145|0145") LEVEL=0145; PTREE=6fa8017; PFROM=0144; PROFILE=ADR025_POST_0145; ATREE=4087684; ATO=0151;;
  "146|0146") LEVEL=0146; PTREE=d7a0c44; PFROM=0145; PROFILE=ADR025_POST_0146; ATREE=4087684; ATO=0151;;
  "147|0147") LEVEL=0147; PTREE=4ac1552; PFROM=0146; PROFILE=ADR025_POST_0147; ATREE=4087684; ATO=0151;;
  "149|0149") LEVEL=0149; PTREE=75ab1f4; PFROM=0147; PROFILE=ADR025_POST_0149; ATREE=4087684; ATO=0151;;
  "150|0150") LEVEL=0150; PTREE=54e85b9; PFROM=0149; PROFILE=ADR025_POST_0150; ATREE=4087684; ATO=0151;;
  *) echo "STOP: the manifest ledger is not 100 / 0100, 101 / 0101, 102 / 0102, 104 / 0104, 105 / 0105, 106 / 0106, 107 / 0107, 108 / 0108, 109 / 0109, 110 / 0110, 111 / 0111, 112 / 0112, 113 / 0113, 114 / 0114, 115 / 0115, 116 / 0116, 117 / 0117, 118 / 0118, 119 / 0119, 120 / 0120, 123 / 0123, 124 / 0124, 127 / 0127, 128 / 0128, 129 / 0129, 130 / 0130, 131 / 0131, 132 / 0132, 133 / 0133, 134 / 0134, 135 / 0135, 136 / 0136, 137 / 0137, 138 / 0138, 139 / 0139, 140 / 0140, 141 / 0141, 142 / 0142, 143 / 0143, 144 / 0144, 145 / 0145, 146 / 0146, 147 / 0147 or 149 / 0149, 150 / 0150"; exit 2;;
esac
for e in 4087684:4087684e979c4c1485d765e744795217f67976d1 54e85b9:54e85b9f2423803d68b4f20f49e9de37b33c59df 75ab1f4:75ab1f4766a9ab076357196fc037abb249223be7 4ac1552:4ac15523aa55c93e32ae7f042ac98b84ca0d5073 d7a0c44:d7a0c44019bd188aa735baa44e7a540886cb6a17 6fa8017:6fa8017d8bfdee779261b92840cf0312f9cec1b0 303f52f:303f52f75d9dd491cebc51cc0ccdc2e13802fcaf 1e4c118:1e4c118bd787924c0cc05b1fa2324dc7c5051e1c 4d2b796:4d2b796ca0bab5646e3488010f5400211059fb4e 2dce6ee:2dce6ee5decd499ed4309543cd76446d28bd6890 5970c52:5970c5246fb177a6876cecad19d94e122689d54a edbaba6:edbaba655399c1fa0b32a33b1af8b5b649cd038f 90864ed:90864edb94d55a307ba422615206af8e00e0fe5e 32d3745:32d3745bc8edc630a6c0ac0948bb7b303d5defdb ebe0f70:ebe0f70d0f7de9841af448d59575fa4e9ed87b0e 52debe2:52debe27f9a8f65660c7521af4a1722f1f3aab71 d85e7f3:d85e7f32cd190eab8a870dbfd2ec2422e0685c2e 8dfdc47:8dfdc47a17e467d6987eda0aa8e4510c1c0a29f1 c688b8a:c688b8aa455d5564fd3c996f76ccc811faa8389d c111469:c111469e9fa1e4deabb9070d7b182614ade0c48c be2bcf0:be2bcf0348b315d73a71e075c6481312e55bfe7f 88d1689:88d1689233450687c16f0965252bc4e4ff4e6505 0b67366:0b673665b36d86d87c7b5db5c0dd0344b4363c1d e4359c2:e4359c2a01cb5f20484e845e8d454f651dcd2cff e779af5:e779af571e926a623f0292a9a313721cd399deb8 736edda:736eddaa2d049052865308a4375c58aef4c10f96 6443d81:6443d81139a758dd956162bab0a522b57a03f4e4 9a250f2:9a250f2c7e9efb648e1122b198bbeaabc292814a fe5585c:fe5585cd9d5a84bb8129ab0e9ebae2ddf2bfca28 e6c03eb:e6c03eb324fe466fa1ae70c88bbf32e3b65a826b d42744c:d42744cdee074acbf4f5920c0a0165428d92865f a1e6920:a1e6920545c6183945362ef5cc0f0ef549683cfa 7a1355a:7a1355af6d55750df764aa9f5e53e353003f8b0e 1529a30:1529a3090b1ccdd4078c36d31c124f4668854a54 5145001:51450018bc03316934b6422bfe21084f0e986a04 7c73f78:7c73f783e5731648ccb4f6709510f4f6b6eefe2a cd54234:cd54234e382912e19bf538eec87f5e3350e5dfba 5cea130:5cea1303bf9871449d4d2b2cfc81124294719205264f6d9:264f6d9d4617e939b558bc30004308a6f0d2e0c0 c35f0db:c35f0db065723d1dbf72196010801ec0e4690fcf e041529:e041529d6f175249b3a0216ca27dfb1d852fe3c0 d7bcb13:d7bcb130ecfcfebe0ce3a6d7b79c84832b152ff5 acfa43d:acfa43d3a1c81854d0615c0ef62bcdf8c3f14273 be6dae1:be6dae13b484fbdf4b88cc8f2502427da568ae62 5830585:5830585f6f0e3c6491445f3de84a30e25bcf93cd be3496a:be3496a92eb79beaea991f517642c38990df04cf 5a9a41e:5a9a41e104c47f566165a11d5fac323ae9e3a42b; do
  c=${e%%:*}; full=${e##*:}; mkdir -p "$T/$c"
  git -C "$REPO" rev-parse --verify --quiet "$full^{commit}" > /dev/null || stop "commit $c is not in this repository"
  git -C "$REPO" archive --format=tar "$full" supabase/target-migrations scripts > "$T/$c.tar" || stop "git archive of $c failed"
  [ -s "$T/$c.tar" ] && tar --force-local -tf "$T/$c.tar" > /dev/null 2>&1 || stop "the export of $c is not a valid tar archive"
  tar --force-local -xf "$T/$c.tar" -C "$T/$c" || stop "cannot extract $c"
  for f in 0042_mp_contract_hardening.sql 0046_reporting_views.sql; do sed -i 's/$/\r/' "$T/$c/supabase/target-migrations/$f"; done
done
export MIGRATION_TARGET_DB_URL="postgresql://postgres:postgres@127.0.0.1:5432/$DB"   # loopback only: the runner refuses anything else without --production

echo "== 1 isolated copy of the local ERP"
"${ADM[@]}" -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" || stop "cannot drop the previous $DB"
for i in 1 2 3 4 5 6; do
  "${ADM[@]}" -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = 'postgres' AND pid <> pg_backend_pid()" \
    -c "CREATE DATABASE $DB TEMPLATE postgres OWNER postgres" > /dev/null 2>&1 && break
  [ "$i" = 6 ] && stop "cannot copy the local ERP (busy template)"
done
"${ADM[@]}" -c "GRANT CONNECT, TEMPORARY ON DATABASE $DB TO PUBLIC" -c "GRANT CREATE ON DATABASE $DB TO supabase_etl_admin, supabase_storage_admin" \
  -c "GRANT ALL ON DATABASE $DB TO dashboard_user" || stop "database ACL"
echo "copy ledger: $("${RR[@]}" -c "SELECT count(*) || '|' || max(version) FROM migration_ledger.applied")"

echo "== 2 the state a recovery starts from: the later migrations applied (up to $ATO) + a write after the dump"
(cd "$T/$ATREE" && node scripts/target-db/apply-incremental.mjs --from 0100 --to "$ATO" --client "$C" 2>&1 | grep -E '  (APPLIED|FAILED)  |RESULT|✗') || true
W=$("${RR[@]}" -c "WITH u AS (UPDATE public.financial_account SET nombre = nombre || ' (after the dump)' WHERE id = (SELECT id FROM public.financial_account ORDER BY id LIMIT 1) RETURNING 1) SELECT count(*) FROM u")
[ "$W" = 1 ] || stop "the simulated write after the dump changed $W rows (expected 1)"
echo "before restore: $("${RR[@]}" -c "SELECT 'ledger ' || count(*) || '|' || max(version) || ' · wa ' || (to_regnamespace('wa') IS NOT NULL) || ' · 0101 ' || (to_regclass('public.expense_pending_classification') IS NOT NULL) FROM migration_ledger.applied")"

echo "== 3 restore (one transaction)"
TARGET_MAN=$({ echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | "${RR[@]}" -f - 2>&1)
echo "$TARGET_MAN" | grep -qE '^(ERROR|psql:)' && stop "manifest of the target failed: $(echo "$TARGET_MAN" | grep -m1 -E '^(ERROR|psql:)')"
[ "$(echo "$TARGET_MAN" | grep '^extdep|' | cut -d'|' -f3 | awk '{s+=$1} END {print s+0}')" = 0 ] || stop "outside objects (not policies) depend on the restored schemas: $(echo "$TARGET_MAN" | grep '^extdep|')"
# recreated after the restore: the target's outside policies MINUS those of objects created after the dump (0103: wa-media)
echo "$TARGET_MAN" | grep '^extpolicy|' | cut -d'|' -f2- > "$T/policies-target.sql"
if docker exec -i "$C" pg_restore -l < "$DUMP" | grep -qE ' TABLE public document_file '; then cp "$T/policies-target.sql" "$T/policies.sql"
else grep -v '^CREATE POLICY wa_media_' "$T/policies-target.sql" > "$T/policies.sql"; fi
echo "outside policies on the target: $(grep -c . "$T/policies.sql") (manifest of the dump: $(grep -c '^extpolicy|' "$MANF")); identical: $(diff -q <(sort "$T/policies.sql") <(grep '^extpolicy|' "$MANF" | cut -d'|' -f2- | sort) > /dev/null && echo yes || echo NO)"
sed -n 's/^CREATE POLICY \([^ ]*\) ON \([^ ]*\) .*/DROP POLICY IF EXISTS \1 ON \2;/p' "$T/policies-target.sql" > "$T/drop-policies.sql"
# restore list: every entry owned by postgres (excluded: the public schema entries of pg_database_owner, platform default privileges)
docker exec -i "$C" pg_restore -l < "$DUMP" > "$T/full.list" || stop "pg_restore -l"
awk '/^;/ || ($NF == "postgres" && !($4 == "DEFAULT" && $5 == "ACL"))' "$T/full.list" > "$T/restore.list"
# default privileges of postgres in the restored schemas: applied AFTER the objects exist (see the restore transaction)
awk '/^;/ || ($NF == "postgres" && $4 == "DEFAULT" && $5 == "ACL")' "$T/full.list" > "$T/defacl.list"
# the target's current default privileges of postgres in the restored schemas would be added to every recreated object (pg_dump
# writes privileges relative to the built-in default only): they are revoked for the duration of the restore transaction
SCHEMAS=$(sed -n 's/^schemas|//p' "$MANF")
"${RR[@]}" -c "SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I REVOKE ALL ON %s FROM %s;', d.defaclnamespace::regnamespace,
      CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' WHEN 'n' THEN 'SCHEMAS' END,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END)
    FROM pg_default_acl d, aclexplode(d.defaclacl) a
   WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace::regnamespace::text = ANY (string_to_array('$SCHEMAS', ','))
     AND a.grantee <> 'postgres'::regrole ORDER BY 1" > "$T/defacl-revoke.sql" || stop "cannot read the target default privileges"
echo "restore list: $(grep -vc '^;' "$T/restore.list") of $(grep -vc '^;' "$T/full.list") entries (excluded: $(grep -v '^;' "$T/full.list" | awk '$NF != "postgres" {print $NF}' | sort | uniq -c | xargs))"
docker exec -i "$C" sh -c 'cat > /tmp/adr025-restore.list' < "$T/restore.list" || stop "cannot pass the restore list"
docker exec -i "$C" sh -c 'cat > /tmp/adr025-defacl.list' < "$T/defacl.list" || stop "cannot pass the default-privileges list"
echo "default privileges: $(grep -c . "$T/defacl-revoke.sql") target grants suspended during the restore; $(grep -vc '^;' "$T/defacl.list") dump entries re-applied after it"
{
  echo '\set ON_ERROR_STOP 1'
  echo 'BEGIN;'
  echo "DO \$g\$ BEGIN IF current_database() <> '$DB' THEN RAISE EXCEPTION 'RESTORE_GUARD: only the local rehearsal database'; END IF; END \$g\$;"
  echo "SET LOCAL lock_timeout = '10s';"
  # objects created after the dump (ADR-025 0101 / 0102) are not in the archive, so --clean would not remove them; objects that ARE
  # in the archive are left to --clean (its DROP … ON <table> needs the table to still exist)
  if ! grep -qE ' SCHEMA - wa ' "$T/full.list"; then
    echo 'DROP SCHEMA IF EXISTS wa CASCADE;'
    for f in 'wa_cancel(bigint,uuid,integer)' 'wa_confirm(bigint,uuid,integer)' 'wa_context(bigint)' 'wa_correct(bigint,uuid,integer,jsonb)' 'wa_expire()' \
             'wa_ingest(text,text)' 'wa_link_mp(bigint,uuid,integer,text)' 'wa_propose(bigint,text,jsonb)'; do echo "DROP FUNCTION IF EXISTS public.$f;"; done
  fi
  # 0151 objects (recovery point at 0150 or before): not in the archive — dropped first: the two RPCs and pedido_revert_delivery
  # (its parameter is the pedidos row type: --clean could not drop pedidos while it exists), and the voided_by foreign key (it depends
  # on the perfiles key --clean drops). pedidos, report_sales_line and pedidos_numero_entrega_guard ARE in the archive: --clean restores
  # their 0150 definitions (the table without voided_by / void_reason).
  if ! grep -qE ' FUNCTION public void_delivered_order\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.void_delivered_order(uuid,text), public.undeliver_order(uuid,text), public.pedido_revert_delivery(public.pedidos,text);'
    echo 'ALTER TABLE IF EXISTS public.pedidos DROP CONSTRAINT IF EXISTS pedidos_voided_by_fkey;'
  fi
  # 0150 objects (recovery point at 0149 or before): fin_cash_flow_detail is not in the archive — dropped first (wa.confirm_withdrawal
  # IS in the archive when the point is at 0149: --clean restores its 0149 body; before 0149 the next block drops it).
  if ! grep -qE ' FUNCTION public fin_cash_flow_detail\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_cash_flow_detail(date,date,text,text,text);'
  fi
  # 0149 objects (recovery point at 0148 or before): not in the archive — dropped first: the new wa helpers and the bodies 0149 moved
  # into wa (the public wa_propose / wa_correct / wa_confirm / wa_context and wa.validate_payload ARE in the archive with the same
  # identity: --clean restores their earlier bodies; wa.draft IS in the archive: --clean restores its type CHECK).
  if ! grep -qE ' FUNCTION wa selectable_socios\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS wa.confirm_withdrawal(bigint,uuid,integer), wa.socio_check(uuid,boolean), wa.selectable_socios();'
    echo 'DROP FUNCTION IF EXISTS wa.propose_0106(bigint,text,jsonb), wa.correct_0111(bigint,uuid,integer,jsonb), wa.confirm_0111(bigint,uuid,integer), wa.context_0134(bigint), wa.validate_payload_0111(text,jsonb);'
  fi
  # 0146 objects (recovery point at 0145 or before): not in the archive — dropped first: the credit note / annulment RPCs, the number key
  # and label, and the duplicate trigger function (CASCADE: its trigger on fiscal_document). fiscal_document (+ cancels_document_id) and the
  # re-created views ARE in the archive: --clean restores their 0145 definitions.
  if ! grep -qE ' FUNCTION public register_sale_credit_note\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.register_sale_credit_note(uuid,date,date,character varying,numeric,text), public.annul_sale_fiscal_document(uuid,text);'
    echo 'DROP FUNCTION IF EXISTS public.fiscal_document_no_duplicate() CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.fiscal_number_key(text), public.fiscal_document_label(fiscal_document_type);'
    # the self reference of cancels_document_id depends on the primary key --clean drops: removed first (the table comes back without it)
    echo 'ALTER TABLE IF EXISTS public.fiscal_document DROP CONSTRAINT IF EXISTS fiscal_document_cancels_document_id_fkey;'
  fi
  # 0144 objects (recovery point at 0143 or before): the payment date change table and its RPC are not in the archive — dropped first
  # (the table references financial_operation / expense_payment_reversal: dropped before --clean drops those). fin_operation_list IS in
  # the archive: --clean restores it.
  if ! grep -qE ' TABLE public expense_payment_date_change ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.expense_payment_date_change CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.change_expense_payment_date(uuid,bigint,date,text,character varying);'
  fi
  # 0143 objects (recovery point at 0142 or before): the three views and the attach function are not in the archive — dropped first
  # (report_mp_facturar_mes reads report_mp_facturar_dia reads mp_cobro: CASCADE). pnl_line_item IS in the archive: --clean restores it.
  if ! grep -qE ' VIEW public mp_cobro ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.report_mp_facturar_mes, public.report_mp_facturar_dia, public.mp_cobro CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.attach_fiscal_document_file(uuid,jsonb);'
  fi
  # 0142 objects (recovery point at 0141 or before): the settlement guard (function + trigger) is not in the archive — dropped first
  # (CASCADE: its trigger). annul_expense / fin_operation_list / fin_purchase_mp_link ARE in the archive: --clean restores them.
  if ! grep -qE ' FUNCTION public fin_annulled_mp_settlement_guard\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_annulled_mp_settlement_guard() CASCADE;'
  fi
  # 0141 objects (recovery point at 0140 or before): the freight unallocation function is not in the archive — dropped first.
  if ! grep -qE ' FUNCTION public unallocate_feed_freight\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.unallocate_feed_freight(uuid,uuid,text);'
  fi
  # 0140 objects (recovery point at 0139 or before): not in the archive — dropped first: the cash opening table and its RPCs, and the
  # cutover function (CASCADE: what reads it — the 0140 pending view and month-close totals —, which the archive recreates as of 0139).
  if ! grep -qE ' TABLE public cash_opening_count ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.cash_opening_count CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_cash_opening(uuid,date,numeric,text), public.fin_account_balance_on(uuid,date), public.corte_clasificacion_mp() CASCADE;'
  fi
  # 0139 objects (recovery point at 0138 or before): the rename trigger function is not in the archive — dropped first (CASCADE: its
  # trigger on expense_category, which the archive recreates without it). The re-created functions / views and the widened
  # purchase_mp_settlement ARE in the archive: --clean restores their 0138 definitions.
  if ! grep -qE ' FUNCTION public expense_category_feed_rename' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.expense_category_feed_rename() CASCADE;'
  fi
  # 0138 objects (recovery point at 0137 or before): not in the archive — dropped first: the parts table and its RPC, and feed_share
  # (CASCADE: the 0138 report_feed_purchase and the views built on it — every one of them is in the archive and recreated by --clean).
  if ! grep -qE ' TABLE public feed_purchase_part ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.feed_purchase_part CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.set_feed_purchase_parts(uuid,jsonb,boolean), public.feed_share(numeric,numeric,numeric,numeric) CASCADE;'
  fi
  # 0137 objects (recovery point at 0136 or before): the widened fin_operation_list (+ p_comprobante) is not in the archive — the archive
  # holds an older identity, so --clean would leave the 19-argument one behind: dropped first.
  if ! grep -qE ' FUNCTION public fin_operation_list\(.*boolean, text\)' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean,text);'
  fi
  # 0136 objects (recovery point at 0135 or before): not in the archive — dropped first: set_order_invoice_a.
  if ! grep -qE ' FUNCTION public set_order_invoice_a' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.set_order_invoice_a(uuid,boolean,text);'
  fi
  # 0135 objects (recovery point at 0134 or before): not in the archive — dropped first: set_sale_invoice_number, client_cuit,
  # tax_is_debcred_mp (CASCADE: report_bank_tax_period reads it; the view IS in the archive and comes back as it was) and the two new
  # columns (pedidos / fiscal_document ARE in the archive, but their old definitions would not drop a column they do not know; dropping
  # fiscal_document.pedido_id drops its foreign key to pedidos, its CHECK and its unique index; the issued-number index goes too).
  if ! grep -qE ' FUNCTION public set_sale_invoice_number' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.set_sale_invoice_number(uuid,text);'
    echo 'DROP FUNCTION IF EXISTS public.client_cuit(text);'
    echo 'DROP FUNCTION IF EXISTS public.tax_is_debcred_mp(text) CASCADE;'
    echo 'DROP INDEX IF EXISTS public.idx_fiscal_document_issued_number;'
    echo 'ALTER TABLE IF EXISTS public.fiscal_document DROP COLUMN IF EXISTS pedido_id;'
    echo 'ALTER TABLE IF EXISTS public.pedidos DROP COLUMN IF EXISTS factura_a;'
  fi
  # 0134 objects (recovery point at 0133 or before): not in the archive — dropped first: wa_note_reply (wa.inbound_message with its two
  # columns / index and wa_context ARE in the archive: --clean recreates them as they were).
  if ! grep -qE ' FUNCTION public wa_note_reply' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.wa_note_reply(bigint,text);'
  fi
  # 0133 objects (recovery point at 0132 or before): not in the archive — dropped first: set_withdrawal_socio (fin_operation_list IS in the
  # archive: --clean restores its body).
  if ! grep -qE ' FUNCTION public set_withdrawal_socio' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.set_withdrawal_socio(bigint,uuid,text);'
  fi
  # 0131 objects (recovery point at 0130 or before): not in the archive — dropped first: the two tables (CASCADE: their foreign keys to
  # flocks / population_events / perfiles), the seven RPCs and the time column (daily_production IS in the archive: --clean restores it,
  # but its old definition would not drop a column it does not know).
  if ! grep -qE ' TABLE public bird_count ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.bird_count CASCADE;'
    echo 'DROP TABLE IF EXISTS public.flock_day_note CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_production_day(uuid,date,integer,integer,bigint,text,time without time zone);'
    echo 'DROP FUNCTION IF EXISTS public.edit_production_day(uuid,date,integer,integer,bigint,text,time without time zone,text);'
    echo 'DROP FUNCTION IF EXISTS public.list_production_day_edits(date,date);'
    echo 'DROP FUNCTION IF EXISTS public.list_production_days(date,date);'
    echo 'DROP FUNCTION IF EXISTS public.register_bird_count(uuid,date,bigint,text);'
    echo 'DROP FUNCTION IF EXISTS public.void_bird_count(bigint,text);'
    echo 'DROP FUNCTION IF EXISTS public.list_bird_counts(uuid);'
    echo 'ALTER TABLE IF EXISTS public.daily_production DROP COLUMN IF EXISTS recorded_time;'
  fi
  # 0130 objects (recovery point at 0129 or before): not in the archive — dropped first: the reversal table (CASCADE), its RPC and the
  # link guard (CASCADE: its trigger on the archived expense_payable_supplier_link). expense_payable_paid / fin_movement_class /
  # fin_cash_flow ARE in the archive: --clean restores their bodies.
  if ! grep -qE ' TABLE public expense_payment_reversal ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.expense_payment_reversal CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.reverse_expense_payment(uuid,bigint,text,character varying);'
    echo 'DROP FUNCTION IF EXISTS public.expense_payable_link_reversal_guard() CASCADE;'
  fi
  # 0125–0127 objects (recovery point at 0124 or before): not in the archive — dropped first: the new views and tables (CASCADE), the
  # new functions, the four widened identities (the archive holds their old ones), and the section type (CASCADE: the 0125 column of
  # feed_formula_line and the 0125 feed_formula_line_safe — both in the archive, recreated by --clean with every other widened table).
  if ! grep -qE ' TABLE public feed_stock_period ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_expense_tag_total, public.fin_purchase_tag, public.report_feed_consumption_cost, public.report_feed_recipe_cost_month, public.report_feed_ingredient_cost_month, public.report_feed_freight, public.report_feed_purchase, public.report_feed_recipe_change, public.report_feed_month CASCADE;'
    echo 'DROP TABLE IF EXISTS public.purchase_tag, public.feed_freight_allocation, public.feed_purchase_quantity, public.feed_stock_period CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.set_purchase_tag(uuid,uuid), public.allocate_feed_freight(uuid,jsonb), public.set_feed_purchase_quantity(uuid,numeric,boolean), public.set_expense_category_feed(uuid,uuid,boolean), public.feed_cost_start(), public.close_feed_month(date,jsonb,text), public.reopen_feed_month(date,text), public.set_feed_type_active(uuid,boolean), public.set_feed_type_standard_batch(uuid,numeric), public.set_feed_formula_comment(uuid,text), public.assert_feed_month_open(date) CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.publish_feed_formula_version(uuid,date,jsonb,text,text), public.register_feed_manufacturing(uuid,date,numeric,character varying,character varying,text,text), public.rectify_feed_manufacturing(character varying,uuid,numeric,text,character varying,uuid,text), public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer,uuid,boolean);'
    echo 'DROP TYPE IF EXISTS public.feed_formula_section CASCADE;'
    echo 'ALTER TABLE public.expense_category DROP CONSTRAINT IF EXISTS chk_expense_category_feed_role, DROP COLUMN IF EXISTS feed_ingredient_id, DROP COLUMN IF EXISTS is_feed_freight;'   # 0126: its FK depends on feed_ingredient_pkey
  fi
  # 0124 objects (recovery point at 0123 or before): not in the archive — dropped first: the annulment view and table (its CASCADE drops
  # the 0124 versions of fin_expense_payables / fin_purchase_payment_status / pnl_line_item / report_fiscal_period and what reads them;
  # the archive recreates their dumped definitions), the guard (CASCADE: its triggers on two archived tables), the annul RPC and the
  # amount helper. rectify_purchase_details / pay_pending_expense ARE in the archive: --clean restores their bodies.
  if ! grep -qE ' TABLE public purchase_annulment ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_expense_annulments;'
    echo 'DROP TABLE IF EXISTS public.purchase_annulment CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.annul_expense(uuid,text,character varying,date), public.fin_annulled_payment_guard(), public.expense_payable_amount(uuid) CASCADE;'
  fi
  # 0121–0123 objects (recovery point at 0120 or before): not in the archive — dropped first: the due list (it reads the plan helpers and
  # the calendar), the plan tables, every new function (CASCADE drops the link triggers on purchase_payment_allocation /
  # expense_payable_payment, both tables in the archive), the cash flow and the endorsement. purchase_allocated_amount,
  # payment_plan_item_covered's callers and fin_purchase_payment_status ARE in the archive (0123 re-created them): --clean restores them.
  if ! grep -qE ' TABLE public payment_plan_item ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_payables_due;'
    echo 'DROP TABLE IF EXISTS public.payment_plan_item_link, public.payment_plan_item CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.set_payment_plan(uuid,jsonb,character varying,text), public.pay_plan_item(bigint,numeric,date,payment_method,uuid,character varying,text), public.issue_plan_item_instruments(bigint,jsonb,character varying,text), public.payment_plan_item_for_payment(bigint,numeric), public.payment_plan_current_version(uuid), public.payment_plan_item_covered(bigint), public.payment_plan_open_amount(uuid), public.fin_plan_link_payment() CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.fin_cash_flow(date,date,text), public.endorse_cheque_to_payable(uuid,uuid,bigint,date,character varying,text);'
  fi
  # 0120 objects (recovery point at 0119 or before): the re-created list is not in the archive (its 0119 signature is) — dropped first.
  if ! grep -qE ' FUNCTION public fin_operation_list\(date, date, text, uuid, boolean, text, uuid, uuid,' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_operation_list(date,date,text,uuid,boolean,text,uuid,uuid,text,uuid,text,numeric,text,text,integer,integer);'
  fi
  # 0119 objects (recovery point at 0118 or before): not in the archive — dropped first: the list, its history and the invoice payment.
  if ! grep -qE ' FUNCTION public fin_operation_list' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_operation_list(date,date,text,uuid,boolean,text,text,numeric,text,text,integer,integer), public.fin_operation_timeline(text), public.pay_purchase_invoice(uuid,numeric,date,payment_method,uuid,character varying,text);'
  fi
  # 0118 objects (recovery point at 0117 or before): not in the archive — dropped first: the payment-date correction function.
  if ! grep -qE ' FUNCTION public reschedule_issued_instrument' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.reschedule_issued_instrument(uuid,date,text);'
  fi
  # 0117 objects (recovery point at 0116 or before): not in the archive — dropped first: the trigger on purchases (that table IS in the
  # archive), the audit view and the three new functions.
  if ! grep -qE ' VIEW public fin_purchase_audit ' "$T/full.list"; then
    echo 'DROP TRIGGER IF EXISTS trg_purchases_allocation_cover ON public.purchases;'
    echo 'DROP VIEW IF EXISTS public.fin_purchase_audit;'
    echo 'DROP FUNCTION IF EXISTS public.purchase_allocation_cover_check(), public.rectify_purchase_details(uuid,character varying,uuid,purchase_nature,date,uuid,character varying,numeric,numeric,text,jsonb), public.register_paid_supplier_purchase(uuid,date,numeric,uuid,character varying,purchase_nature,character varying,date,payment_method,uuid,character varying,jsonb,jsonb,text);'
  fi
  # 0116 objects (recovery point at 0115 or before): not in the archive — dropped first: the intent table and the seven new functions.
  # fin_statement_charge_proposal / fin_statement_charge_proposals ARE in the archive: --clean restores their 0114 bodies.
  if ! grep -qE ' TABLE public fin_transfer_intent ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.fin_transfer_intent CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.fin_movement_list(date,date,uuid,text,text,numeric,text,text,integer,integer), public.fin_register_transfer_intent(uuid,uuid,numeric,date,character varying,text), public.fin_link_transfer_intent(bigint,text,bigint), public.fin_cancel_transfer_intent(bigint,text), public.fin_relate_bank_tax(bigint,bigint,text), public.fin_transfer_intent_route(uuid,uuid), public.fin_statement_recorded_charges(bigint,text);'
  fi
  # 0115 objects (recovery point at 0114 or before): not in the archive — dropped first: the evidence table, the trigger on
  # financial_instrument (that table IS in the archive) and the four functions (the check takes the row types of two archived tables).
  if ! grep -qE ' TABLE public fin_instrument_precut_debit ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.fin_instrument_precut_debit CASCADE;'
    echo 'DROP TRIGGER IF EXISTS trg_financial_instrument_precut_final ON public.financial_instrument;'
    echo 'DROP FUNCTION IF EXISTS public.fin_mark_instrument_debited_precut(uuid,bigint,date,character varying,text), public.fin_instrument_precut_candidates(uuid), public.fin_instrument_precut_check(financial_instrument,fin_statement_line), public.fin_instrument_precut_final_guard();'
  fi
  # 0114 objects (recovery point at 0113 or before): not in the archive — dropped first (the booking table before the rule table it
  # references). fin_movement_class and expense_category ARE in the archive: --clean restores the 0113 body and rows.
  if ! grep -qE ' TABLE public fin_statement_charge_rule ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.fin_statement_charge_booking, public.fin_statement_charge_rule CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.fin_book_statement_charges(uuid,jsonb,character varying), public.fin_statement_charge_proposals(uuid), public.fin_statement_bank_iva(uuid,numeric,date,text,text), public.fin_statement_charge_proposal(bigint), public.fin_statement_line_cut_class(bigint);'
  fi
  # 0113 objects (recovery point at 0112 or before): not in the archive — dropped first. Two functions, nothing depends on them.
  if ! grep -qE ' FUNCTION public fin_movement_history\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.fin_movement_history(date,date,uuid,text,text,numeric,integer,integer), public.fin_movement_class(text,text);'
  fi
  # 0112 objects (recovery point at 0111 or before): not in the archive — dropped first. The tables' CASCADE also drops the 0112
  # fin_customer_collections (the archive recreates the 0109 one); the guards' CASCADE drops their triggers on mp_client_allocation /
  # mp_payer_client_map (both tables are in the archive).
  if ! grep -qE ' TABLE public declared_collection ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.declared_collection_reversal, public.declared_collection CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_declared_collection(uuid,numeric,date,text,text), public.reverse_declared_collection(uuid,text,text), public.rectify_declared_collection(uuid,uuid,numeric,date,text,text), public.declared_collection_new(uuid,numeric,date,text,text), public.declared_collection_undo(uuid,text,text,text), public.client_allocation_manual_guard(), public.payer_client_map_guard() CASCADE;'
  fi
  # 0111 objects (recovery point at 0110 or before): not in the archive — dropped first. The link tables' CASCADE also drops the
  # 0111 fin_mp_report_activity (the archive recreates the 0093 one); the warning function's CASCADE drops its trigger on
  # management_period; the WhatsApp bodies 0111 moved aside (wa.*_0106) are removed (the archive recreates public.wa_confirm /
  # wa_correct and wa.dispatch / wa.validate_payload with their 0106 bodies). purchase_casual_settlement_check and the route CHECK
  # are in the archive (--clean replaces them).
  if ! grep -qE ' TABLE public purchase_mp_link ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_purchase_mp_link;'
    echo 'DROP TABLE IF EXISTS public.purchase_mp_settlement, public.purchase_mp_link CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.settle_purchase_mp(uuid,text,varchar,text), public.register_casual_purchase_mp_pending(date,numeric,numeric,uuid,varchar,purchase_nature,varchar,uuid,varchar,jsonb,jsonb,jsonb,text,jsonb,text), public.management_period_mp_link_warning() CASCADE;'
    echo 'DROP FUNCTION IF EXISTS wa.confirm_0106(bigint,uuid,integer), wa.correct_0106(bigint,uuid,integer,jsonb), wa.dispatch_0106(wa.draft,text), wa.validate_payload_0106(text,jsonb);'
  fi
  # 0110 objects (recovery point at 0109 or before): not in the archive — dropped first. The two new views go first; the CASCADE of
  # payment_date_current drops the 0110 versions of fin_purchase_payment_status / fin_expense_payables (the archive recreates the
  # 0104 / 0106 ones); the link guard's CASCADE drops its trigger on expense_payable_payment (the table is in the archive).
  if ! grep -qE ' TABLE public expense_payable_supplier_link ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_payment_calendar, public.fin_supplier_unallocated_payments;'
    echo 'DROP TABLE IF EXISTS public.expense_payable_supplier_link, public.purchase_payment_date CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.assign_payable_to_supplier(uuid,uuid,text,varchar,varchar), public.set_payment_date(uuid,text,date,text), public.payment_date_current(uuid,text), public.expense_payable_payment_link_guard() CASCADE;'
  fi
  # 0109 objects (recovery point at 0108): set_profile_name is not in the archive — dropped first; perfiles (with its two 0109
  # columns / checks) and fin_customer_collections ARE in the archive: --clean replaces them with their dumped definition.
  if ! grep -qE ' FUNCTION public set_profile_name\(' "$T/full.list"; then
    echo 'DROP FUNCTION IF EXISTS public.set_profile_name(uuid,text,text);'
  fi
  # 0108 objects (recovery point at 0107): not in the archive — dropped first. collection_reversal references collections /
  # financial_operation / client_ledger (which --clean replaces); its CASCADE also drops the 0108 fin_customer_collections view (the
  # archive recreates the 0107 one); the guard function's CASCADE drops its trigger on fin_statement_match.
  if ! grep -qE ' TABLE public collection_reversal ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.collection_reversal CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.reverse_collection(uuid,text,text), public.rectify_collection(uuid,uuid,numeric,uuid,date,text,text), public.collection_reversal_core(uuid,text,text,text), public.fin_statement_match_collection_reversal_guard() CASCADE;'
  fi
  # 0106 objects (recovery point at 0105): not in the archive — dropped first (they depend on purchases / wa, which --clean replaces)
  if ! grep -qE ' TABLE public expense_payable ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_expense_payables, public.fin_expense_payable_payments;'
    echo 'DROP TABLE IF EXISTS public.expense_payable_payment, public.expense_payable CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_pending_expense(date,numeric,numeric,uuid,varchar,purchase_nature,varchar,date,varchar,jsonb,jsonb,jsonb,text,text), public.pay_pending_expense(uuid,numeric,date,uuid,payment_method,varchar,text), public.expense_payable_paid(uuid), public.purchase_casual_settlement_check() CASCADE;'
    echo 'ALTER TABLE public.purchases DROP CONSTRAINT IF EXISTS chk_purchases_supplier_unpaid;'
    # wa IS in the archive (--clean replaces its objects); only the functions 0106 added under new names are removed here
    echo 'DROP FUNCTION IF EXISTS wa.validate_payload_0103(text,jsonb), wa.dispatch_0102(wa.draft,text), wa.propose_0103(bigint,text,jsonb), wa.correct_0103(bigint,uuid,integer,jsonb), wa.confirm_0103(bigint,uuid,integer) CASCADE;'
  fi
  # 0103 / 0104 objects (recovery point at 0102): wa IS in the archive — dropped here, recreated with its 0102 content by the restore
  if ! grep -qE ' TABLE public document_file ' "$T/full.list"; then
    echo 'DROP VIEW IF EXISTS public.fin_document_links, public.fin_purchase_payment_status, public.fin_purchase_payment_detail, public.fin_scheduled_payments;'
    echo 'DROP TABLE IF EXISTS public.purchase_payment_allocation, public.document_link, public.document_file CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_erp_document(text,text,text,bigint,text), public.issue_purchase_instruments(uuid,jsonb,varchar,text), public.allocate_purchase_payment(uuid,bigint,numeric,varchar,text), public.attach_instrument_document(uuid,jsonb), public.purchase_allocated_amount(uuid), public.purchase_chain_root(uuid), public.document_file_guard(), public.expense_pending_document_carry(), public.wa_store_media(bigint,text,text,bigint), public.wa_media_writer(), public.wa_media_reader() CASCADE;'
    echo 'ALTER TABLE public.financial_instrument DROP COLUMN IF EXISTS replaces_instrument_id;'
    echo 'DROP SCHEMA IF EXISTS wa CASCADE;'
  fi
  if ! grep -qE ' TABLE public expense_pending_classification ' "$T/full.list"; then
    echo 'DROP TABLE IF EXISTS public.expense_pending_resolution, public.expense_pending_classification CASCADE;'
    echo 'DROP FUNCTION IF EXISTS public.register_unclassified_expense(date,numeric,varchar,uuid,payment_method,varchar,varchar,varchar,jsonb,text), public.classify_pending_expense(bigint,uuid,purchase_nature,varchar,varchar,text), public.expense_pending_check(bigint), public.expense_pending_integrity(), public.expense_pending_close_guard() CASCADE;'
  fi
  cat "$T/drop-policies.sql"
  cat "$T/defacl-revoke.sql"
  docker exec -i "$C" pg_restore --clean --if-exists -L /tmp/adr025-restore.list -f - < "$DUMP"
  docker exec -i "$C" pg_restore -L /tmp/adr025-defacl.list -f - < "$DUMP"
  cat "$T/policies.sql"
  echo 'COMMIT;'
} > "$T/restore.sql" || stop "cannot build the restore script"
R=$("${RR[@]}" -f - < "$T/restore.sql" 2>&1); RC=$?
echo "$R" | grep -E 'ERROR|FATAL|RESTORE_GUARD' | head -5
[ $RC = 0 ] || stop "the restore transaction failed (rolled back as a whole)"
echo "restore: COMMITTED"

echo "== 4 verification"
AFTER=$({ echo 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'; cat "$HERE/recovery-manifest.sql"; echo 'ROLLBACK;'; } | "${RR[@]}" -f - 2>&1)
echo "$AFTER" | grep -qE '^(ERROR|psql:)' && stop "manifest of the restored copy failed: $(echo "$AFTER" | grep -m1 -E '^(ERROR|psql:)')"
cmpk() { diff <(grep -E "^$1" "$MANF" | sort) <(echo "$AFTER" | grep -E "^$1" | sort) > "$T/diff" && echo PASS || { echo "FAIL ($(grep -c '^[<>]' "$T/diff") lines differ: $(grep '^[<>]' "$T/diff" | cut -d'|' -f1-2 | head -4 | xargs))"; }; }
V1=$(cmpk 'schemas\|'); V2=$(cmpk 'ledger\|'); V3=$(cmpk 'objects\|'); V4=$(cmpk 'table\|'); V5=$(cmpk 'extpolicy\|'); V6=$(cmpk 'extdep\|'); V7=$(cmpk 'acl\|'); V8=$(cmpk 'defs\|')
echo "check|covered schemas = dump|$V1"
echo "check|ledger = dump (level $LEVEL)|$V2"
echo "check|object fingerprint = dump (no ADR-025 leftover, nothing missing)|$V3"
echo "check|every table: row count + content digest = dump ($(grep -c '^table|' "$MANF") tables)|$V4"
echo "check|outside policies recreated identical|$V5"
echo "check|no other outside dependent|$V6"
echo "check|EFFECTIVE privileges (relations, columns, functions, schemas, default privileges) = dump|$V7"
echo "check|structure = dump (function bodies / attributes, triggers, indexes, keys, policies, RLS, view columns + dependencies; view / CHECK / policy logic without casts, parentheses, whitespace and aliases)|$V8"
dq() { diff -q <(grep "^deparse|$1|" "$MANF") <(echo "$AFTER" | grep "^deparse|$1|") > /dev/null && echo identical || echo "re-deparsed"; }
echo "info|deparsed text (pg_dump re-deparses it: cast position / union column aliases): views $(dq view) · CHECK constraints $(dq check)"
P=$(cd "$T/$PTREE" && node scripts/target-db/apply-incremental.mjs --from "$PFROM" --to "$LEVEL" --client "$C" --verify-profile "$PROFILE" --verify-only 2>&1)
# the profile pins md5 of deparsed view / CHECK text in these checks; every other aspect they cover is compared strictly above
DEPARSE_ONLY='^    MAL  (0146 views re-created: report_mp_facturar_dia / _mes and pnl_line_item \(security_invoker, owner postgres, SELECT authenticated only\) :: |0143 views: mp_cobro, report_mp_facturar_dia / _mes \(security_invoker, owner postgres, SELECT authenticated only\); pnl_line_item re-created :: |0142 fin_purchase_mp_link re-created \(an annulled expense waits for nothing\) :: |0140 fin_mp_pending_classification re-created \(historical before the cutover\) :: |0139 views pnl_line_item and fin_purchase_mp_link re-created as in 0139 \(security_invoker, owner postgres\) :: |X ADR-021:|X ADR-022:|X ADR-023:|X ADR-024:|O scheduler log accepts PENDING|0101 views:|0105 fin_mp_pending_classification:|0111 ADR-021 §2\.3\(c\): the resolution route PURCHASE_MP_LINK is accepted :: CHECK |0124 views: fin_expense_annulments \(new\) and the four re-created ones as in 0124, security_invoker, SELECT authenticated only :: \{"fin_expense_annulments":"495d71fbd297ece1d6f503fc7e453167:[^"]*","fin_expense_payables":"0bca7aee6a891525bd6b479db1dcd6d7:[^"]*","fin_purchase_payment_status":"87c08e47b0009216690d5e34679a70ca:[^"]*","pnl_line_item":"[0-9a-f]{32}:[^"]*","report_fiscal_period":"db26c387b554cf377de50a9162a1065c:[^"]*"\}$|0125–0127 views: the new ones and the re-created feed_formula_line_safe / pnl_line_item as in their migration, owner postgres, SELECT authenticated only :: \[(\["(pnl_line_item|report_feed_recipe_change)","[0-9a-f]{32}:\{security_invoker=true\}:postgres:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}"\],?){1,2}\]$)'
# pg_dump omits an ACL equal to the built-in owner-only default: an explicit {postgres=rwU/postgres} comes back as NULL (same effective
# privileges, compared strictly above); this check pins the literal ACL text
ACL_TEXT_ONLY='^    MAL  (0140 cash_opening_count: RLS on, SELECT authenticated only, one ADMIN SELECT policy; its sequence without API privilege; the cutover is 2026-12-01 :: \[\["cash_opening_count:true:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","cash_opening_count_id_seq:false:NULL"\],\["cash_opening_count:cash_opening_count_admin_select:SELECT"\],"2026-12-01"\]$|0138 feed_purchase_part: RLS on, SELECT for authenticated only, one SELECT policy \(ADMIN\); its sequence without API privilege :: \[\["feed_purchase_part:true:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","feed_purchase_part_id_seq:false:NULL"\],\["feed_purchase_part:feed_purchase_part_admin_select:SELECT"\]\]$|0121 tables payment_plan_item / payment_plan_item_link: RLS on, SELECT for authenticated only, one ADMIN SELECT policy each; sequences without API privilege :: .*"payment_plan_item_id_seq:NULL","payment_plan_item_link_id_seq:NULL"]]$|0124 table purchase_annulment: RLS on, SELECT for authenticated only, one ADMIN SELECT policy; its sequence without API privilege :: .*"purchase_annulment_id_seq:NULL"]$|0101 sequences: no API privilege :: \["expense_pending_classification_id_seq:NULL","expense_pending_resolution_id_seq:NULL"\]|0102 schema wa: owner postgres, no privilege for PUBLIC / anon / authenticated / service_role :: postgres\|NULL\|falsefalsefalse|0102 wa relations: the 7 tables RLS-enabled, the 3 sequences; postgres-only privileges \(unreachable from the API\) :: \[("[a-z_]+:[rS]:(true|false):NULL",?){10}\]|0111 tables purchase_mp_link / purchase_mp_settlement: .*"purchase_mp_settlement_id_seq:NULL"\]\]|0114 tables: RLS on, SELECT for authenticated only, one ADMIN policy each; the rule sequence private :: \[\["fin_statement_charge_booking:truefalse:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","fin_statement_charge_rule:truefalse:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","fin_statement_charge_rule_id_seq:falsefalse:NULL"\],\["fin_statement_charge_booking:fin_statement_charge_booking_admin_select:SELECT:public:abd3a72daa4033be6b6864a7b2948bd5","fin_statement_charge_rule:fin_statement_charge_rule_admin_select:SELECT:public:abd3a72daa4033be6b6864a7b2948bd5"\]\]|0130 expense_payment_reversal: RLS on, SELECT for authenticated only, one ADMIN SELECT policy, the sequence without API privilege :: \["true:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","NULL",\["expense_payment_reversal_admin_select:SELECT:\(current_app_role\(\) = .ADMIN.::text\)"\]\]|0131 tables: RLS on, SELECT for authenticated only; the sequence without API privilege :: \[\["bird_count:true:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}","flock_day_note:true:\{postgres=arwdDxtm/postgres,authenticated=r/postgres\}"\],"NULL"\])$'
# the 0102 install-time "BOT OFF" check, once the owner enabled the bot: one config row and at least one sender is the expected state
BOT_ENABLED='^    MAL  0102 BOT OFF: .* :: config=1\|sender=[1-9][0-9]*$'
OTHER_MAL=$(echo "$P" | grep ' MAL ' | grep -vE "$DEPARSE_ONLY" | grep -vE "$ACL_TEXT_ONLY" | grep -vE "$BOT_ENABLED")
PV=$(echo "$P" | grep -qE 'RESULT: (NO-OP|ABORTED \(VERIFY\))' && [ -z "$OTHER_MAL" ] && echo PASS || echo FAIL)
echo "check|$PROFILE on the restored copy: $(echo "$P" | grep -c '  OK ') OK · $(echo "$P" | grep ' MAL ' | grep -cE "$DEPARSE_ONLY") deparsed-text pins (views / CHECK) · $(echo "$P" | grep -cE "$ACL_TEXT_ONLY") literal-ACL pin (owner-only ACL restored as its NULL equivalent) · other MAL $(printf '%s' "$OTHER_MAL" | grep -c ' MAL ')|$PV"
[ -z "$OTHER_MAL" ] || echo "$OTHER_MAL" | cut -c1-1200
echo "ref (not restored by design): $(grep -c '^ref|' "$MANF") platform reference lines (cron / storage)"
ALL=PASS; for v in "$V1" "$V2" "$V3" "$V4" "$V5" "$V6" "$V7" "$V8" "$PV"; do [ "$v" = PASS ] || ALL=FAIL; done
echo "RESTORE REHEARSAL: $ALL"
# receipt next to the dump: apply-0101.sh accepts a recovery point only with a PASS receipt for its exact bytes
if [ "$ALL" = PASS ]; then printf 'dump_sha256=%s\nmanifest_sha256=%s\nresult=PASS\nat=%s\n' "$(sha256sum "$DUMP" | cut -c1-64)" "$(sha256sum "$MANF" | cut -c1-64)" "$(date '+%Y-%m-%d %H:%M:%S')" > "${DUMP%.dump}.rehearsal"
  echo "receipt: $(basename "${DUMP%.dump}").rehearsal"; else rm -f "${DUMP%.dump}.rehearsal"; fi
unset MIGRATION_TARGET_DB_URL; rm -rf "$T"
if [ "$KEEP" = "--keep" ]; then echo "$DB kept"; else "${ADM[@]}" -c "DROP DATABASE $DB WITH (FORCE)" && echo "$DB dropped"; fi
echo "== done (local only; production untouched)"
