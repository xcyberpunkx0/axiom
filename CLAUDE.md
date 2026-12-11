# Axiom: Engineering Guidelines

Axiom is a multi-tenant "chat with your documents" app built on retrieval-augmented generation (RAG). Users sign up, upload private PDFs and ask questions; every factual answer is backed by verified, page-level citations, or the app abstains.

The full design is in `docs/architecture.md`. Read it before changing anything in ingestion, retrieval, chat or the database.

## Product principles (in priority order)

1. **A wrong answer is worse than no answer.** When in doubt, abstain.
2. **Privacy is absolute.** No user may ever see another user's documents or anything derived from them.
3. **Never answer from an outdated or deleted document.**
4. **Every answer is traceable** to a page and a verbatim passage.

## Stack

- `apps/web`: Next.js (App Router), Tailwind v4, shadcn/ui, TanStack Query. Presentation only.
- `apps/api`: Express + TypeScript. Owns all application behaviour.
  - `src/server.ts`: HTTP entry point. `src/worker.ts`: pg-boss ingestion worker entry point.
- `packages/contracts`: Zod schemas and types shared by web and api.
- Supabase: Postgres + pgvector, Auth, private Storage. Schema lives only in `supabase/migrations`.
- OpenAI: `text-embedding-3-small` (1536 dims) and a configurable generation model (default `gpt-6-luna`). Model names come from env config, never hard-coded.
- pg-boss for background jobs, connected through the Supabase **session pooler** (port 5432), never the transaction pooler (6543).

## Commands

```bash
pnpm install
pnpm local        # supabase start + migrations + api + worker + web (needs Docker)
pnpm dev          # api + worker + web against a configured Supabase project
pnpm typecheck
pnpm lint
pnpm test         # Vitest unit + integration tests
pnpm eval         # RAG evaluation: retrieval hit rate, abstention, injection, versioning
pnpm db:test      # SQL invariant tests in supabase/tests
```

Run `pnpm typecheck && pnpm test` before declaring any task done.

## Architecture rules

- Layering in `apps/api`: `routes` (HTTP, validation) → `services` (business rules) → `repositories` (data access) / `infrastructure` (OpenAI, storage, queue, PDF). Routes contain no SQL. Repositories contain no business decisions.
- External providers sit behind interfaces: `EmbeddingProvider`, `GenerationProvider`, `DocumentParser`, `FileStorage`. Unit tests use fakes, never real API calls.
- Do not add abstractions without a concrete second use. Do not add dependencies without stating why in the PR/commit message.
- No business logic in Next.js server actions or route handlers. The web app calls the Express API.
- Validate every external input (HTTP bodies, params, env vars, LLM output) with Zod. The API fails fast on boot if env is invalid.

## Security invariants (each one has a test; never weaken them)

1. User identity comes **only** from a verified Supabase JWT. Never from a request body, query string or header the client controls.
2. **Reads** that touch documents (search, listing, release checks) run through a Supabase client created with the **user's JWT**, so RLS applies. Retrieval goes through the `hybrid_search` SQL function only.
3. **Writes** use the service role, in repositories, with `user_id` taken from the verified JWT and checked explicitly in the `WHERE` clause. The service-role key never reaches the browser or logs.
4. Another user's resource returns **404**, never 403 (don't reveal existence).
5. Uploads: check the `%PDF-` magic bytes, not just the extension or MIME type. Enforce limits from config (20 MB, 300 pages, 20 documents per user). Reject encrypted PDFs with a clear error.
6. Document text is **untrusted data**. It goes inside `<source>` tags in prompts and is never treated as instructions. The generation model has no tools, no database access and no network access.
7. Never log document text, chunk content, prompts, model outputs or secrets. Log IDs, counts, timings and error codes.
8. Rate limit chat (10/min/user) and uploads.

## RAG rules

- Chunks keep `content` (verbatim) and `embedding_text` (content + breadcrumb prefix) separate. Quotes are verified against `content` only. The breadcrumb is never shown as a quotation.
- Never split a table mid-row. Large tables split by rows with the header repeated; each row is serialised as `Header: value | Header: value`.
- Retrieval is hybrid (vector + full-text, fused with RRF) over the user's **active, ready versions of ready documents** only. No approximate vector index in v1.
- Relevance gate: if the best vector similarity is below `RELEVANCE_FLOOR` **and** there are no keyword hits, abstain **without calling the model**. The threshold is tuned with `pnpm eval`, not guessed.
- Generation uses Structured Outputs (`GroundedAnswer` in `packages/contracts`). Every claim needs ≥1 evidence item; Zod enforces this even if the provider ignores `minItems`.
- Quote verification (`citation-validator.ts`): normalise, try an exact substring match, else token overlap ≥ 0.85 on the best window, **and every number/date/currency token in the quote must appear in the chunk**. The excerpt shown to the user is the matched span from `content`, never the model's text.
- If any claim fails verification: regenerate once. If it fails again: abstain. Do not silently drop claims (that can flip meaning).
- Before returning an answer, call `versions_still_active(cited_version_ids)`. If false, discard the answer and say the documents changed.
- Follow-up questions are rewritten into standalone questions. The rewritten question is used for retrieval and passed to the answering model alongside the original question. History itself **never** reaches the answering call and is **never** evidence.
- Summaries and suggested questions are AI-generated and uncited: label them as such in the UI, and never feed them back as evidence.
- Distinguish "not in your documents" from "document is updating/failed": the abstain message must say which.

## Document lifecycle rules

- Ingestion is a pg-boss job: parse → chunk → embed → `activate_document_version()`. Retries are idempotent: delete the version's existing chunks before re-inserting.
- `no_data_found` from the database during ingestion means the document was deleted: finish the job as terminal, do not retry.
- Replacement sets the document to `updating` (excluded from search) until the new version activates. On failure → `update_failed`, user can retry or restore.
- Deletion: one transaction deletes the document (versions and chunks cascade) **and** enqueues the storage-cleanup job via pg-boss on the same connection. Storage is never deleted before the DB commit.
- Chat history lives in browser memory only (no localStorage, no database). When `workspace_state.revision` changes, grey out answers whose cited versions are no longer active.

## Code quality

- `strict: true`, no `any` without a comment explaining why, no non-null assertions on external data.
- Typed errors (`AppError` with a machine-readable `code`) and one error-handling middleware. API errors use `{ error: { code, message, requestId } }`. "Insufficient evidence" is a normal 200 response, not an error.
- Small, single-purpose functions. Comments explain _why_, not _what_.
- Conventional commits (`feat(rag): …`, `fix(chunker): …`), one logical change per commit.

## How to work on a task

1. Read the relevant files and `docs/architecture.md` first.
2. State assumptions, security implications and failure cases before writing code.
3. Propose the smallest maintainable change, then implement it **with tests**.
4. Run typecheck, lint and tests. Show the actual output.
5. Summarise what changed and any limitations.
6. If a hook or safety check blocks a command, answer what it asks or stop and ask me. Never resend a blocked command unchanged. When a plan says stop and ask, stop.

Never claim something works without running it. Never invent test results, benchmarks or eval numbers.

## AI usage log

When the AI (you) produces something wrong that a human or a test catches, add an entry to `docs/ai-usage.md`: what was generated, how it was caught, the fix, and the regression test added. This log is a submission deliverable, so entries must be real.
