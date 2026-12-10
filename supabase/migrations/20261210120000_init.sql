-- =============================================================================
-- Axiom: initial schema
--
-- Invariants enforced here (not just in application code):
--   1. Ownership is consistent down the hierarchy (composite foreign keys).
--   2. A document has at most one active version (partial unique index).
--   3. Only a 'ready' version can be active (check constraint).
--   4. Browser clients can READ their own rows and nothing else. All writes go
--      through the Express backend (service role), which derives user_id from a
--      verified JWT. No insert/update/delete policies exist for clients.
--   5. Deleting a document removes its versions and chunks in the same
--      transaction (ON DELETE CASCADE). Storage objects are cleaned up by a
--      retryable job enqueued in that same transaction (see docs/architecture.md).
-- =============================================================================

create extension if not exists vector with schema extensions;

-- -----------------------------------------------------------------------------
-- Types
-- -----------------------------------------------------------------------------

-- processing     first version is being ingested; not searchable
-- ready          has an active version; searchable
-- updating       a replacement version is being ingested; NOT searchable
--                (correctness over availability: never answer from a version
--                the user has already replaced)
-- failed         first version failed; not searchable; user can retry
-- update_failed  replacement failed; not searchable until the user retries
--                or restores the previous version (still stored, still active)
create type public.document_status as enum (
  'processing', 'ready', 'updating', 'failed', 'update_failed'
);

-- Superseded versions are deleted inside the activation transaction, so there
-- is no 'superseded' state.
create type public.version_status as enum (
  'queued', 'parsing', 'embedding', 'ready', 'failed'
);

create type public.extraction_method as enum ('native', 'vision');

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------

create table public.documents (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 255),
  status      public.document_status not null default 'processing',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  -- Target for composite foreign keys that pin ownership.
  unique (id, user_id)
);

create table public.document_versions (
  id                   uuid primary key default gen_random_uuid(),
  document_id          uuid not null,
  user_id              uuid not null,
  version_number       integer not null check (version_number > 0),
  storage_path         text not null unique,
  file_sha256          text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_size_bytes      integer not null check (file_size_bytes > 0),
  page_count           integer check (page_count > 0),
  status               public.version_status not null default 'queued',
  is_active            boolean not null default false,
  error_code           text,
  error_message        text,
  -- AI-generated overview. Displayed with an "AI-generated, uncited" label,
  -- never used as evidence for answers.
  summary              text,
  suggested_questions  jsonb check (
    suggested_questions is null or jsonb_typeof(suggested_questions) = 'array'
  ),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  unique (document_id, version_number),
  unique (id, document_id, user_id),
  foreign key (document_id, user_id)
    references public.documents (id, user_id) on delete cascade,
  constraint active_version_must_be_ready check (not is_active or status = 'ready')
);

-- At most one active version per document, enforced by the database.
create unique index document_versions_one_active_per_document
  on public.document_versions (document_id)
  where is_active;

create table public.document_chunks (
  id                 uuid primary key default gen_random_uuid(),
  version_id         uuid not null,
  document_id        uuid not null,
  user_id            uuid not null,
  chunk_index        integer not null check (chunk_index >= 0),
  page_start         integer not null check (page_start >= 1),
  page_end           integer not null,
  section_path       text[] not null default '{}',
  -- Verbatim extracted text. Quotes are verified against THIS field only.
  content            text not null check (char_length(content) > 0),
  -- content + breadcrumb prefix ("Document > Section > Page"). Used for
  -- embeddings and keyword search; never shown to users as a quotation.
  embedding_text     text not null,
  contains_table     boolean not null default false,
  extraction_method  public.extraction_method not null,
  token_count        integer not null check (token_count > 0),
  embedding          extensions.vector(1536) not null,
  fts                tsvector generated always as (to_tsvector('english', embedding_text)) stored,
  created_at         timestamptz not null default now(),

  unique (version_id, chunk_index),
  check (page_end >= page_start),
  -- One FK pins chunk -> version -> document -> user consistently.
  foreign key (version_id, document_id, user_id)
    references public.document_versions (id, document_id, user_id) on delete cascade
);

-- Monotonic per-user revision. Bumped on any document change; the frontend
-- polls it to refresh the library and grey out answers whose sources changed.
create table public.workspace_state (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  revision    bigint not null default 0,
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Indexes
-- -----------------------------------------------------------------------------
-- Deliberately NO approximate (HNSW/IVFFlat) vector index in v1: per-user
-- collections are small, exact search is correct under the user/version filter,
-- and ANN + filtering can silently return fewer than k rows. Revisit when
-- measurements justify it (pgvector iterative index scans).

create index documents_user_id_idx on public.documents (user_id);
create index document_versions_document_id_idx on public.document_versions (document_id);
create index document_chunks_user_version_idx on public.document_chunks (user_id, version_id);
create index document_chunks_fts_idx on public.document_chunks using gin (fts);

-- -----------------------------------------------------------------------------
-- Row Level Security: clients may only SELECT their own rows
-- -----------------------------------------------------------------------------

alter table public.documents         enable row level security;
alter table public.document_versions enable row level security;
alter table public.document_chunks   enable row level security;
alter table public.workspace_state   enable row level security;

create policy "owners read documents" on public.documents
  for select to authenticated using (user_id = (select auth.uid()));

create policy "owners read versions" on public.document_versions
  for select to authenticated using (user_id = (select auth.uid()));

create policy "owners read chunks" on public.document_chunks
  for select to authenticated using (user_id = (select auth.uid()));

create policy "owners read workspace state" on public.workspace_state
  for select to authenticated using (user_id = (select auth.uid()));

-- Belt and braces: even if a permissive policy were added by mistake, clients
-- hold no write privileges on server-managed tables.
revoke insert, update, delete, truncate on
  public.documents, public.document_versions, public.document_chunks, public.workspace_state
  from anon, authenticated;
revoke all on
  public.documents, public.document_versions, public.document_chunks, public.workspace_state
  from anon;

-- -----------------------------------------------------------------------------
-- Workspace revision trigger
-- -----------------------------------------------------------------------------

create function public.bump_workspace_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Update only: during account deletion the auth.users row is going away,
    -- so inserting a new workspace_state row would violate its foreign key.
    update public.workspace_state
       set revision = revision + 1, updated_at = now()
     where user_id = old.user_id;
  else
    insert into public.workspace_state (user_id, revision)
    values (new.user_id, 1)
    on conflict (user_id) do update
      set revision = public.workspace_state.revision + 1, updated_at = now();
  end if;
  return null;
end;
$$;

create trigger documents_bump_workspace_revision
  after insert or update or delete on public.documents
  for each row execute function public.bump_workspace_revision();

-- -----------------------------------------------------------------------------
-- hybrid_search: vector + keyword retrieval fused with Reciprocal Rank Fusion
--
-- SECURITY INVOKER: runs as the calling user, so RLS applies on top of the
-- explicit auth.uid() filter. Only chunks of the user's active, ready versions
-- of 'ready' documents are eligible.
--
-- Returns raw vector_similarity and keyword_score so the API's relevance gate
-- can abstain before calling the model.
-- -----------------------------------------------------------------------------

create function public.hybrid_search(
  query_text           text,
  query_embedding      extensions.vector(1536),
  match_count          integer default 8,
  filter_document_ids  uuid[] default null,
  candidate_count      integer default 20,
  rrf_k                integer default 60
)
returns table (
  chunk_id           uuid,
  document_id        uuid,
  version_id         uuid,
  document_title     text,
  version_number     integer,
  page_start         integer,
  page_end           integer,
  section_path       text[],
  content            text,
  contains_table     boolean,
  extraction_method  public.extraction_method,
  vector_similarity  double precision,
  keyword_score      double precision,
  rrf_score          double precision
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with eligible as (
    select c.id, c.document_id, c.version_id, c.page_start, c.page_end,
           c.section_path, c.content, c.contains_table, c.extraction_method,
           c.embedding, c.fts, d.title, v.version_number
      from public.document_chunks c
      join public.document_versions v on v.id = c.version_id
      join public.documents d on d.id = c.document_id
     where c.user_id = auth.uid()
       and d.status = 'ready'
       and v.is_active
       and v.status = 'ready'
       and (filter_document_ids is null or c.document_id = any (filter_document_ids))
  ),
  -- OR together the question's lexemes. websearch_to_tsquery would AND them,
  -- which makes natural-language questions miss too often.
  keyword_query as (
    select to_tsquery('simple', string_agg(quote_literal(lexeme), ' | ')) as q
      from unnest(tsvector_to_array(to_tsvector('english', query_text))) as lexeme
  ),
  semantic as (
    select e.id,
           1 - (e.embedding <=> query_embedding) as similarity,
           row_number() over (order by e.embedding <=> query_embedding) as rank
      from eligible e
     order by e.embedding <=> query_embedding
     limit candidate_count
  ),
  keyword as (
    select e.id,
           ts_rank_cd(e.fts, kq.q) as score,
           row_number() over (order by ts_rank_cd(e.fts, kq.q) desc) as rank
      from eligible e
      cross join keyword_query kq
     where kq.q is not null
       and e.fts @@ kq.q
     order by score desc
     limit candidate_count
  )
  select e.id, e.document_id, e.version_id, e.title, e.version_number,
         e.page_start, e.page_end, e.section_path, e.content,
         e.contains_table, e.extraction_method,
         s.similarity,
         k.score,
         coalesce(1.0 / (rrf_k + s.rank), 0.0) + coalesce(1.0 / (rrf_k + k.rank), 0.0)
    from semantic s
    full outer join keyword k on k.id = s.id
    join eligible e on e.id = coalesce(s.id, k.id)
   order by 14 desc
   limit match_count;
$$;

-- -----------------------------------------------------------------------------
-- versions_still_active: pre-release check
--
-- Called with the user's JWT immediately before an answer is returned. If any
-- cited version was replaced or deleted while the model was generating, the
-- answer is discarded.
-- -----------------------------------------------------------------------------

create function public.versions_still_active(version_ids uuid[])
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select count(*) = (select count(distinct x) from unnest(version_ids) as x)
    from public.document_versions v
    join public.documents d on d.id = v.document_id
   where v.id = any (version_ids)
     and v.user_id = auth.uid()
     and v.is_active
     and d.status = 'ready';
$$;

-- -----------------------------------------------------------------------------
-- activate_document_version: atomic version swap (worker only)
--
-- Locks the document row first (same lock order as deletion, avoiding
-- deadlocks), re-checks state under the lock, deactivates and deletes the
-- previous version (its chunks cascade), activates the new one and marks the
-- document 'ready'.
--
-- Returns the previous version's storage path (or null) so the caller can
-- enqueue storage cleanup in the SAME transaction.
--
-- Fencing: if the document was deleted mid-ingestion, the version row no
-- longer exists and this raises no_data_found; the worker treats that as a
-- terminal, non-retryable outcome.
-- -----------------------------------------------------------------------------

create function public.activate_document_version(p_version_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_document_id   uuid;
  v_status        public.version_status;
  v_previous_id   uuid;
  v_previous_path text;
begin
  select document_id into v_document_id
    from public.document_versions
   where id = p_version_id;
  if not found then
    raise exception 'version % not found', p_version_id using errcode = 'no_data_found';
  end if;

  perform 1 from public.documents where id = v_document_id for update;
  if not found then
    raise exception 'document % not found', v_document_id using errcode = 'no_data_found';
  end if;

  select status into v_status
    from public.document_versions
   where id = p_version_id
     for update;
  if not found then
    raise exception 'version % not found', p_version_id using errcode = 'no_data_found';
  end if;
  if v_status <> 'embedding' then
    raise exception 'version % is %, expected embedding', p_version_id, v_status
      using errcode = 'invalid_parameter_value';
  end if;

  select id, storage_path into v_previous_id, v_previous_path
    from public.document_versions
   where document_id = v_document_id
     and is_active;

  -- Order matters for the partial unique index: retire the old version first.
  if v_previous_id is not null then
    delete from public.document_versions where id = v_previous_id;
  end if;

  update public.document_versions
     set is_active = true, status = 'ready', error_code = null,
         error_message = null, updated_at = now()
   where id = p_version_id;

  update public.documents
     set status = 'ready', updated_at = now()
   where id = v_document_id;

  return v_previous_path;
end;
$$;

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------

revoke all on function public.hybrid_search(text, extensions.vector, integer, uuid[], integer, integer) from public, anon;
revoke all on function public.versions_still_active(uuid[]) from public, anon;
revoke all on function public.activate_document_version(uuid) from public, anon, authenticated;
revoke all on function public.bump_workspace_revision() from public, anon, authenticated;

grant execute on function public.hybrid_search(text, extensions.vector, integer, uuid[], integer, integer) to authenticated;
grant execute on function public.versions_still_active(uuid[]) to authenticated;
grant execute on function public.activate_document_version(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- Storage: private bucket. No client policies: the browser never reads or
-- writes objects directly. The API uploads with the service role and serves
-- files through short-lived signed URLs after an ownership check.
-- -----------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 20971520, array['application/pdf'])
on conflict (id) do nothing;
