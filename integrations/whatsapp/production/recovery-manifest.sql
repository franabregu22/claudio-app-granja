-- ADR-025 — recovery manifest of the ERP application schemas, READ-ONLY. Runs inside the caller's transaction (backup-pre-0101.sh runs
-- it in the same REPEATABLE READ snapshot as pg_dump; restore-rehearsal-0101.sh runs it on the restored copy to compare).
-- Lines:  schemas|a,b,…           the schemas the logical backup covers (application schemas; platform schemas excluded)
--         ledger|rows|last
--         objects|count|md5        identities of every relation / function / type in those schemas (leftover / missing detection)
--         acl|count|md5            EFFECTIVE privileges of every relation / column / function / schema + default privileges in those schemas
--         defs|kind|count|md5      structure a restore must reproduce exactly: function bodies / attributes, triggers, indexes, keys,
--                                  policies, RLS, view columns + dependencies, CHECK constraint columns
--         deparse|kind|md5         deparsed text of views / CHECK constraints: informative (pg_dump re-deparses them; a restored copy
--                                  differs in cast position / union column aliases only)
--         table|schema.table|rows|md5   exact row count and content digest of every table
--         extpolicy|DDL            policies OUTSIDE those schemas that depend on them (dropped / recreated around a restore)
--         extdep|kind|count        any other outside object depending on them (a restore must stop if > 0)
--         fkorphan|total|list      rows violating a validated foreign key (a restore of this point fails while > 0)
--         ref|…                    reference only (platform data that a public restore does not touch): cron jobs, storage objects
SET LOCAL search_path = '';
SELECT string_agg(nspname, ',' ORDER BY nspname) AS schemas FROM pg_catalog.pg_namespace
 WHERE nspname IN ('public', 'migration_ledger')
    OR (pg_catalog.pg_get_userbyid(nspowner) = 'postgres' AND nspname !~ '^pg_'
        AND nspname NOT IN ('extensions', '_realtime', 'realtime', 'graphql', 'graphql_public', 'auth', 'storage', 'vault', 'cron', 'net',
                            'supabase_functions', 'supabase_migrations', 'pgbouncer', 'pgsodium', 'pgsodium_masks', 'information_schema')) \gset
SELECT 'schemas|' || :'schemas';
SELECT 'ledger|' || count(*) || '|' || max(version) FROM migration_ledger.applied;
SELECT 'objects|' || count(*) || '|' || md5(string_agg(x, ',' ORDER BY x)) FROM (
  SELECT 'r:' || n.nspname || '.' || c.relname || ':' || c.relkind::text AS x FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('r', 'v', 'm', 'S', 'p', 'f')
  UNION ALL SELECT 'f:' || p.oid::pg_catalog.regprocedure::text || ':' || p.prosecdef FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 't:' || n.nspname || '.' || t.typname FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
   WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND t.typtype IN ('e', 'd', 'c') AND (t.typrelid = 0 OR (SELECT relkind FROM pg_catalog.pg_class WHERE oid = t.typrelid) = 'c')) o;
SELECT 'acl|' || count(*) || '|' || md5(string_agg(x, ',' ORDER BY x)) FROM (
  SELECT 'r:' || n.nspname || '.' || c.relname || ':' || coalesce(c.relacl, pg_catalog.acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))::text AS x
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('r', 'v', 'm', 'S', 'p', 'f')
  UNION ALL SELECT 'c:' || n.nspname || '.' || c.relname || '.' || a.attname || ':' || a.attacl::text FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND a.attacl IS NOT NULL
  UNION ALL SELECT 'f:' || p.oid::pg_catalog.regprocedure::text || ':' || coalesce(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))::text FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'n:' || nspname || ':' || coalesce(nspacl, pg_catalog.acldefault('n'::"char", nspowner))::text FROM pg_catalog.pg_namespace WHERE nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'd:' || pg_catalog.pg_get_userbyid(d.defaclrole) || ':' || d.defaclnamespace::regnamespace::text || ':' || d.defaclobjtype::text || ':' || d.defaclacl::text
    FROM pg_catalog.pg_default_acl d WHERE d.defaclnamespace::regnamespace::text = ANY (string_to_array(:'schemas', ','))) z;
SELECT 'defs|function|' || count(*) || '|' || md5(string_agg(x, ',' ORDER BY x)) FROM (
  SELECT p.oid::pg_catalog.regprocedure::text || ':' || p.prosecdef || ':' || p.provolatile::text || ':' || pg_catalog.pg_get_userbyid(p.proowner) || ':'
         || coalesce(array_to_string(p.proconfig, ','), '') || ':' || md5(replace(p.prosrc, E'\r', '')) || ':' || pg_catalog.pg_get_function_result(p.oid) AS x
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))) z;
SELECT 'defs|trigger|' || count(*) || '|' || md5(string_agg(pg_catalog.pg_get_triggerdef(t.oid) || ':' || t.tgenabled::text, ',' ORDER BY pg_catalog.pg_get_triggerdef(t.oid)))
  FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE NOT t.tgisinternal AND n.nspname = ANY (string_to_array(:'schemas', ','));
SELECT 'defs|index|' || count(*) || '|' || md5(string_agg(pg_catalog.pg_get_indexdef(i.indexrelid), ',' ORDER BY pg_catalog.pg_get_indexdef(i.indexrelid)))
  FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = ANY (string_to_array(:'schemas', ','));
SELECT 'defs|constraint|' || count(*) || '|' || md5(string_agg(k.conrelid::regclass::text || ':' || k.conname || ':' || pg_catalog.pg_get_constraintdef(k.oid), ',' ORDER BY k.conrelid::regclass::text, k.conname))
  FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace WHERE k.contype IN ('p', 'u', 'f', 'x') AND n.nspname = ANY (string_to_array(:'schemas', ','));
SELECT 'defs|policy|' || count(*) || '|' || md5(string_agg(schemaname || '.' || tablename || ':' || policyname || ':' || permissive || ':' || cmd || ':' || roles::text || ':'
       || regexp_replace(regexp_replace(coalesce(qual, ''), '\s+AS\s+"?[A-Za-z_][A-Za-z0-9_]*"?', '', 'g'), '::"?[a-z_ ]+"?(\[\])?|[()]|\s+', '', 'g') || ':' || regexp_replace(regexp_replace(coalesce(with_check, ''), '\s+AS\s+"?[A-Za-z_][A-Za-z0-9_]*"?', '', 'g'), '::"?[a-z_ ]+"?(\[\])?|[()]|\s+', '', 'g'), ',' ORDER BY schemaname, tablename, policyname))
  FROM pg_catalog.pg_policies WHERE schemaname = ANY (string_to_array(:'schemas', ','));
SELECT 'defs|rls|' || count(*) || '|' || md5(string_agg(n.nspname || '.' || c.relname || ':' || c.relrowsecurity || c.relforcerowsecurity || ':' || coalesce(c.reloptions::text, ''), ',' ORDER BY n.nspname, c.relname))
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('r', 'v', 'p');
SELECT 'defs|view|' || count(*) || '|' || md5(string_agg(x, ',' ORDER BY x)) FROM (
  SELECT n.nspname || '.' || c.relname || ':' || (SELECT string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ',' ORDER BY a.attnum)
           FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) || ':'
         || coalesce((SELECT string_agg(DISTINCT d.refobjid::regclass::text, ',') FROM pg_catalog.pg_rewrite r JOIN pg_catalog.pg_depend d ON d.objid = r.oid
                       AND d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid <> c.oid
                      WHERE r.ev_class = c.oid), '') AS x
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('v', 'm')) z;
SELECT 'defs|check|' || count(*) || '|' || md5(string_agg(k.conrelid::regclass::text || ':' || k.conname || ':' || k.conkey::text || ':' || k.convalidated, ',' ORDER BY k.conrelid::regclass::text, k.conname))
  FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace WHERE k.contype = 'c' AND n.nspname = ANY (string_to_array(:'schemas', ','));
-- definitions compared without casts / parentheses / whitespace / AS aliases: what pg_dump's re-deparse changes (cast position,
-- union column aliases) disappears, any change of logic does not (view columns are compared separately above)
SELECT 'defs|viewtext|' || count(*) || '|' || md5(string_agg(c.relname || ':' || regexp_replace(regexp_replace(coalesce(pg_catalog.pg_get_viewdef(c.oid), ''), '\s+AS\s+"?[A-Za-z_][A-Za-z0-9_]*"?', '', 'g'), '::"?[a-z_ ]+"?(\[\])?|[()]|\s+', '', 'g'), ',' ORDER BY c.relname))
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('v', 'm');
SELECT 'defs|checktext|' || count(*) || '|' || md5(string_agg(k.conname || ':' || regexp_replace(regexp_replace(coalesce(pg_catalog.pg_get_constraintdef(k.oid), ''), '\s+AS\s+"?[A-Za-z_][A-Za-z0-9_]*"?', '', 'g'), '::"?[a-z_ ]+"?(\[\])?|[()]|\s+', '', 'g'), ',' ORDER BY k.conrelid::regclass::text, k.conname))
  FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace WHERE k.contype = 'c' AND n.nspname = ANY (string_to_array(:'schemas', ','));
SELECT 'deparse|view|' || md5(string_agg(c.relname || ':' || pg_catalog.pg_get_viewdef(c.oid), ',' ORDER BY c.relname)) FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('v', 'm');
SELECT 'deparse|check|' || md5(string_agg(k.conname || ':' || pg_catalog.pg_get_constraintdef(k.oid), ',' ORDER BY k.conrelid::regclass::text, k.conname)) FROM pg_catalog.pg_constraint k
  JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace WHERE k.contype = 'c' AND n.nspname = ANY (string_to_array(:'schemas', ','));
SELECT 'table|' || n.nspname || '.' || c.relname || '|'
       || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text || '|'
       || coalesce((xpath('/row/m/text()', query_to_xml(format('SELECT md5(string_agg(t::text, E''\n'' ORDER BY t::text)) AS m FROM %I.%I t', n.nspname, c.relname), false, true, '')))[1]::text, 'empty')
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = ANY (string_to_array(:'schemas', ',')) AND c.relkind IN ('r', 'p') ORDER BY 1;
-- validated foreign keys whose rows have no parent (possible only for rows loaded without FK triggers): pg_restore re-validates
-- every foreign key, so a recovery point with orphans does not restore as it is
SELECT 'fkorphan|' || coalesce(sum(n), 0) || '|' || coalesce(string_agg(conname || '=' || n, ',' ORDER BY conname) FILTER (WHERE n > 0), '') FROM (
  SELECT c.conname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %s ch WHERE %s AND NOT EXISTS (SELECT 1 FROM %s pa WHERE %s)',
           c.conrelid::regclass,
           (SELECT string_agg(format('ch.%I IS NOT NULL', a.attname), ' AND ') FROM unnest(c.conkey) k JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k),
           c.confrelid::regclass,
           (SELECT string_agg(format('pa.%I = ch.%I', pa.attname, ca.attname), ' AND ') FROM unnest(c.conkey, c.confkey) AS u(ck, pk)
              JOIN pg_catalog.pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attnum = u.ck JOIN pg_catalog.pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = u.pk)),
         false, true, '')))[1]::text::bigint AS n
    FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace ns ON ns.oid = c.connamespace
   WHERE c.contype = 'f' AND c.convalidated AND ns.nspname = ANY (string_to_array(:'schemas', ','))) f;
-- outside objects that depend on the covered schemas
WITH inside AS (
  SELECT 'pg_catalog.pg_proc'::regclass AS cls, p.oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'pg_catalog.pg_class'::regclass, c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'pg_catalog.pg_type'::regclass, t.oid FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))),
deps AS (SELECT DISTINCT d.classid, d.objid FROM pg_catalog.pg_depend d JOIN inside i ON i.cls = d.refclassid AND i.oid = d.refobjid WHERE d.deptype = 'n'),
outside_policy AS (SELECT pol.oid FROM deps JOIN pg_catalog.pg_policy pol ON deps.classid = 'pg_catalog.pg_policy'::regclass AND pol.oid = deps.objid
                    JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname <> ALL (string_to_array(:'schemas', ',')))
SELECT 'extpolicy|' || replace('CREATE POLICY ' || quote_ident(p.policyname) || ' ON ' || quote_ident(p.schemaname) || '.' || quote_ident(p.tablename)
       || ' AS ' || p.permissive || ' FOR ' || p.cmd || ' TO ' || (SELECT string_agg(CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END, ', ') FROM unnest(p.roles) r)
       || coalesce(' USING (' || p.qual || ')', '') || coalesce(' WITH CHECK (' || p.with_check || ')', '') || ';', E'
', ' ')
  FROM pg_catalog.pg_policies p JOIN pg_catalog.pg_policy pol ON pol.polname = p.policyname
  JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid AND c.relname = p.tablename JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = p.schemaname
 WHERE pol.oid IN (SELECT oid FROM outside_policy) ORDER BY 1;
WITH inside AS (
  SELECT 'pg_catalog.pg_proc'::regclass AS cls, p.oid FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'pg_catalog.pg_class'::regclass, c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'pg_catalog.pg_type'::regclass, t.oid FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = ANY (string_to_array(:'schemas', ','))),
deps AS (SELECT DISTINCT d.classid, d.objid FROM pg_catalog.pg_depend d JOIN inside i ON i.cls = d.refclassid AND i.oid = d.refobjid WHERE d.deptype = 'n'),
outside AS (
  SELECT 'view_or_table' AS kind FROM deps JOIN pg_catalog.pg_rewrite r ON deps.classid = 'pg_catalog.pg_rewrite'::regclass AND r.oid = deps.objid
    JOIN pg_catalog.pg_class c ON c.oid = r.ev_class JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> ALL (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'trigger' FROM deps JOIN pg_catalog.pg_trigger t ON deps.classid = 'pg_catalog.pg_trigger'::regclass AND t.oid = deps.objid
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> ALL (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'constraint' FROM deps JOIN pg_catalog.pg_constraint k ON deps.classid = 'pg_catalog.pg_constraint'::regclass AND k.oid = deps.objid
    JOIN pg_catalog.pg_namespace n ON n.oid = k.connamespace WHERE n.nspname <> ALL (string_to_array(:'schemas', ','))
  UNION ALL SELECT 'function' FROM deps JOIN pg_catalog.pg_proc p ON deps.classid = 'pg_catalog.pg_proc'::regclass AND p.oid = deps.objid
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname <> ALL (string_to_array(:'schemas', ',')))
SELECT 'extdep|' || k || '|' || (SELECT count(*) FROM outside WHERE kind = k) FROM unnest(ARRAY['view_or_table', 'trigger', 'constraint', 'function']) k;
SELECT 'ref|cron|' || jobname || '|' || schedule || '|' || active || '|' || md5(command) FROM cron.job ORDER BY jobname;
SELECT 'ref|storage|' || b.id || '|' || b.public || '|' || (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = b.id) FROM storage.buckets b ORDER BY b.id;
