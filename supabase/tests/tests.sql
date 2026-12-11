-- Run against a throwaway Postgres 16 + pgvector after supabase_stub.sql and the migration.
-- Every line should end in "true". Supabase CLI users: adapt to supabase test db (pgTAP).
\set ON_ERROR_STOP 1
-- Seeding below runs as the superuser; privilege checks use SET ROLE.
insert into auth.users values ('aaaaaaaa-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002');
create function pg_temp.vec(seed float) returns extensions.vector language sql as
 $$ select (select array_agg(sin(seed * g)) from generate_series(1,1536) g)::extensions.vector $$;

-- Document A, version 1
insert into documents (id, user_id, title) values ('d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001','Leave Policy');
insert into document_versions (id, document_id, user_id, version_number, storage_path, file_sha256, file_size_bytes, status)
values ('a1000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',1,'u/a/v1.pdf',repeat('a',64),100,'embedding');
insert into document_chunks (version_id, document_id, user_id, chunk_index, page_start, page_end, content, embedding_text, extraction_method, token_count, embedding)
values ('a1000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',0,12,12,
 'Employees receive 15 days of annual leave.','Document: Leave Policy > Page 12\nEmployees receive 15 days of annual leave.','native',10,pg_temp.vec(1.0));

-- Not searchable before activation
set role authenticated; select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}',false);
select 'T1 pre-activation hidden: ' || (count(*) = 0) from hybrid_search('annual leave', pg_temp.vec(1.0));
reset role;

select 'T2 activate v1 returns null prev: ' || (activate_document_version('a1000000-0000-0000-0000-000000000001') is null);

set role authenticated; select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}',false);
select 'T3 owner finds chunk: ' || (count(*) = 1) from hybrid_search('How many days of annual leave do I get?', pg_temp.vec(1.0));
select 'T3b keyword+vector both hit: ' || (keyword_score > 0 and vector_similarity > 0.99) from hybrid_search('annual leave', pg_temp.vec(1.0));
select 'T4 stopword-only query ok: ' || (count(*) = 1) from hybrid_search('what is the', pg_temp.vec(1.0));
select 'T5 weird chars ok: ' || (count(*) >= 0) from hybrid_search($q$O'Reilly clause 4.2(b) ₹4,50,000 & | ! :*$q$, pg_temp.vec(1.0));

-- Other tenant
select set_config('request.jwt.claims','{"sub":"bbbbbbbb-0000-0000-0000-000000000002"}',false);
select 'T6 other user search empty: ' || (count(*) = 0) from hybrid_search('annual leave', pg_temp.vec(1.0));
select 'T7 other user RLS select empty: ' || (count(*) = 0) from document_chunks;
select 'T8 other user active check false: ' || (not versions_still_active(array['a1000000-0000-0000-0000-000000000001']::uuid[]));
do $$ begin
  begin insert into documents (user_id, title) values ('bbbbbbbb-0000-0000-0000-000000000002','x'); raise notice 'T9 FAIL insert allowed';
  exception when insufficient_privilege then raise notice 'T9 client insert denied: true'; end;
  begin perform activate_document_version('a1000000-0000-0000-0000-000000000001'); raise notice 'T10 FAIL';
  exception when insufficient_privilege then raise notice 'T10 client cannot activate: true'; end;
end $$;
reset role;

-- Composite FK: chunk claiming user B on A's version
do $$ begin
  insert into document_chunks (version_id, document_id, user_id, chunk_index, page_start, page_end, content, embedding_text, extraction_method, token_count, embedding)
  values ('a1000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-00000000000a','bbbbbbbb-0000-0000-0000-000000000002',9,1,1,'x','x','native',1,pg_temp.vec(2.0));
  raise notice 'T11 FAIL';
exception when foreign_key_violation then raise notice 'T11 ownership mismatch rejected: true'; end $$;

-- Replacement: v2 uploaded, document updating -> excluded
update documents set status = 'updating' where id = 'd0000000-0000-0000-0000-00000000000a';
insert into document_versions (id, document_id, user_id, version_number, storage_path, file_sha256, file_size_bytes, status)
values ('a2000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',2,'u/a/v2.pdf',repeat('b',64),100,'embedding');
insert into document_chunks (version_id, document_id, user_id, chunk_index, page_start, page_end, content, embedding_text, extraction_method, token_count, embedding)
values ('a2000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',0,12,12,
 'Employees receive 22 days of annual leave.','Document: Leave Policy > Page 12\nEmployees receive 22 days of annual leave.','native',10,pg_temp.vec(1.0));
do $$ begin
  update document_versions set is_active = true where id = 'a2000000-0000-0000-0000-000000000002';
  raise notice 'T12 FAIL';
exception when check_violation or unique_violation then raise notice 'T12 second active version rejected: true'; end $$;

set role authenticated; select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}',false);
select 'T13 updating doc excluded: ' || (count(*) = 0) from hybrid_search('annual leave', pg_temp.vec(1.0));
select 'T13b v1 not active-for-release while updating: ' || (not versions_still_active(array['a1000000-0000-0000-0000-000000000001']::uuid[]));
reset role;

select 'T14 swap returns v1 path: ' || (activate_document_version('a2000000-0000-0000-0000-000000000002') = 'u/a/v1.pdf');
select 'T15 v1 chunks gone: ' || (count(*) = 0) from document_chunks where version_id = 'a1000000-0000-0000-0000-000000000001';

set role authenticated; select set_config('request.jwt.claims','{"sub":"aaaaaaaa-0000-0000-0000-000000000001"}',false);
select 'T16 search returns only v2 (22 days): ' || bool_and(content like '%22 days%') || ' rows=' || count(*) from hybrid_search('annual leave', pg_temp.vec(1.0));
select 'T17 v2 active check: ' || versions_still_active(array['a2000000-0000-0000-0000-000000000002','a2000000-0000-0000-0000-000000000002']::uuid[]);
select 'T18 revision bumped: ' || (revision >= 3) || ' rev=' || revision from workspace_state;
reset role;

-- Delete: cascades, then worker activation is fenced
insert into document_versions (id, document_id, user_id, version_number, storage_path, file_sha256, file_size_bytes, status)
values ('a3000000-0000-0000-0000-000000000003','d0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',3,'u/a/v3.pdf',repeat('c',64),100,'embedding');
delete from documents where id = 'd0000000-0000-0000-0000-00000000000a';
select 'T19 all chunks/versions gone: ' || ((select count(*) from document_chunks) + (select count(*) from document_versions) = 0);
do $$ begin
  perform activate_document_version('a3000000-0000-0000-0000-000000000003'); raise notice 'T20 FAIL';
exception when no_data_found then raise notice 'T20 late worker fenced: true'; end $$;

-- Account deletion cascades without trigger FK failure
insert into documents (user_id, title) values ('aaaaaaaa-0000-0000-0000-000000000001','Another');
delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select 'T21 account delete cascades: ' || ((select count(*) from documents) = 0 and (select count(*) from workspace_state) = 0);

-- Partial unique index: a second ACTIVE, READY version for one document is rejected
insert into auth.users values ('cccccccc-0000-0000-0000-000000000003');
insert into documents (id, user_id, title) values ('dc000000-0000-0000-0000-00000000000c','cccccccc-0000-0000-0000-000000000003','X');
insert into document_versions (document_id,user_id,version_number,storage_path,file_sha256,file_size_bytes,status,is_active)
values ('dc000000-0000-0000-0000-00000000000c','cccccccc-0000-0000-0000-000000000003',1,'c/1',repeat('a',64),1,'ready',true);
do $$ begin
  insert into document_versions (document_id,user_id,version_number,storage_path,file_sha256,file_size_bytes,status,is_active)
  values ('dc000000-0000-0000-0000-00000000000c','cccccccc-0000-0000-0000-000000000003',2,'c/2',repeat('b',64),1,'ready',true);
  raise notice 'T22 FAIL';
exception when unique_violation then raise notice 'T22 second active ready version rejected: true'; end $$;

-- Client privileges: reads its own rows, cannot write them
set role authenticated; select set_config('request.jwt.claims','{"sub":"cccccccc-0000-0000-0000-000000000003"}',false);
select 'T23 owner selects own rows: ' || ((select count(*) from documents) = 1 and (select count(*) from document_versions) = 1);
do $$ begin
  begin update documents set title = 'y' where id = 'dc000000-0000-0000-0000-00000000000c'; raise notice 'T24 FAIL update allowed';
  exception when insufficient_privilege then raise notice 'T24 client update denied: true'; end;
  begin delete from documents where id = 'dc000000-0000-0000-0000-00000000000c'; raise notice 'T25 FAIL delete allowed';
  exception when insufficient_privilege then raise notice 'T25 client delete denied: true'; end;
end $$;
reset role;

-- Service-role privileges: the API and worker write as service_role, not superuser
insert into auth.users values ('dddddddd-0000-0000-0000-000000000004');
set role service_role;
insert into documents (id, user_id, title) values ('dd000000-0000-0000-0000-00000000000d','dddddddd-0000-0000-0000-000000000004','Svc');
insert into document_versions (id, document_id, user_id, version_number, storage_path, file_sha256, file_size_bytes, status)
values ('d1000000-0000-0000-0000-00000000000d','dd000000-0000-0000-0000-00000000000d','dddddddd-0000-0000-0000-000000000004',1,'d/1',repeat('d',64),1,'embedding');
insert into document_chunks (version_id, document_id, user_id, chunk_index, page_start, page_end, content, embedding_text, extraction_method, token_count, embedding)
values ('d1000000-0000-0000-0000-00000000000d','dd000000-0000-0000-0000-00000000000d','dddddddd-0000-0000-0000-000000000004',0,1,1,'x','x','native',1,pg_temp.vec(3.0));
select 'T26 service_role inserts and activates: ' || (activate_document_version('d1000000-0000-0000-0000-00000000000d') is null);
update documents set title = 'Svc renamed' where id = 'dd000000-0000-0000-0000-00000000000d';
select 'T27 service_role updates: ' || (title = 'Svc renamed') from documents where id = 'dd000000-0000-0000-0000-00000000000d';

-- Page stats: null until parsed, written by the worker, never negative
select 'T29 page stats start null: ' || (num_nonnulls(indexed_page_count, vision_page_count, skipped_page_count, warnings) = 0)
from document_versions where id = 'd1000000-0000-0000-0000-00000000000d';
update document_versions set indexed_page_count = 2, vision_page_count = 3, skipped_page_count = 1, warnings = array['UNREADABLE_PAGES']
where id = 'd1000000-0000-0000-0000-00000000000d';
select 'T30 service_role writes page stats: ' || (indexed_page_count = 2 and vision_page_count = 3 and skipped_page_count = 1 and warnings = array['UNREADABLE_PAGES'])
from document_versions where id = 'd1000000-0000-0000-0000-00000000000d';
do $$
declare col text; rejected int := 0;
begin
  foreach col in array array['indexed_page_count', 'vision_page_count', 'skipped_page_count'] loop
    begin execute format('update document_versions set %I = -1', col);
    exception when check_violation then rejected := rejected + 1; end;
  end loop;
  raise notice 'T31 negative page stats rejected: %', (rejected = 3)::text;
end $$;

delete from documents where id = 'dd000000-0000-0000-0000-00000000000d';
select 'T28 service_role delete cascades: ' || ((select count(*) from document_versions where user_id = 'dddddddd-0000-0000-0000-000000000004')
  + (select count(*) from document_chunks where user_id = 'dddddddd-0000-0000-0000-000000000004') = 0);
reset role;
