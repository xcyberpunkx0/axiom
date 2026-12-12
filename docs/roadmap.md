# Axiom Roadmap

Eight phases, about 33 hours of work. Each phase ends with passing checks and one or more commits. The prompt under each phase is what was given to Claude Code (kept here as part of the AI setup deliverable).

Before every phase: start Claude Code in plan mode (Shift+Tab), paste the prompt, review the plan, then let it implement.

| #   | Phase           | Hours | Done when                                                                                                                  |
| --- | --------------- | ----- | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | Foundation      | 3     | Monorepo builds, typecheck/lint/tests pass, API `/health` reachable from the web app, CI green including the 33 SQL checks |
| 2   | Auth + security | 3     | Sign up/in/out works, JWT middleware, user-scoped Supabase client, 404 policy, isolation test passes                       |
| 3   | Ingestion       | 6     | Upload → parse → chunk → embed → activate works end to end; status polling; vision fallback; idempotent retries            |
| 4   | RAG engine      | 6     | Follow-up rewrite, hybrid search, relevance gate, structured generation, quote verification, release check, SSE            |
| 5   | Lifecycle       | 3     | Replace, delete, storage cleanup consumer, signed file URL                                                                 |
| 6   | Frontend        | 5     | Library, chat, citation panel linking to the original page, all status states, greyed stale answers                        |
| 7   | Eval + deploy   | 4     | `pnpm eval` produces real numbers, `pnpm local` works, Vercel + Railway live, smoke test passes                            |
| 8   | Submission      | 3     | README, `docs/ai-usage.md`, demo video, email reply sent                                                                   |

**Status (2026-12-12):** Phases 1 to 7 are done. Phase 7 left out `pnpm local` (local setup uses a Supabase project, see the README); everything else in its "done when" holds: `docs/evaluation.md` has two real eval runs, the app is live on Vercel and Railway, and `pnpm smoke` passed all 10 steps against production.

If behind schedule, cut in this order: UI polish → summaries → vision fallback → restore flow. Never cut: isolation, verification, version correctness, deletion, deployment.

## Scope cuts (2026-12-11, for the deadline)

These override `docs/architecture.md` and `CLAUDE.md` wherever they still describe the cut features.

- **No AI summaries or suggested questions.** The database columns stay and remain empty.
- **No restore flow.** After a failed update, the user retries or deletes the document.
- **No embedded PDF viewer.** A citation links to the original page through a signed URL.
- **Minimal UI polish.**

---

## Phase 1: Foundation

```
Read CLAUDE.md and docs/architecture.md fully before doing anything. We are building Phase 1 (Foundation) from docs/roadmap.md. Plan first, then implement.

Goal: a pnpm monorepo that builds, typechecks, lints and tests cleanly, with the Express API reachable from the Next.js app. No auth, database access or AI yet.

Create:
1. Root: package.json (scripts: dev, build, typecheck, lint, test, format), pnpm-workspace.yaml, tsconfig.base.json (strict, noUncheckedIndexedAccess, verbatimModuleSyntax), eslint.config.mjs (flat config, typescript-eslint strict, Next + react-hooks rules for apps/web, no-console as error outside scripts), .prettierrc.json, .gitignore (ignore every .env except .env.example), .gitattributes (eol=lf), .editorconfig, .nvmrc (22), .env.example with every variable from docs/architecture.md section 8.
2. packages/contracts: Zod schemas shared by api and web: ErrorCode + ErrorEnvelope, HealthResponse, DocumentStatus/VersionStatus/ExtractionMethod (must mirror the enums in the migration), DocumentDto, ChatRequest (history capped), GroundedAnswer (exactly as in architecture section 6, with the refine), Citation, ChatAnswer (discriminated union with abstain reasons), ChatStatusEvent. Export TypeScript source directly (exports → ./src/index.ts). Unit tests for GroundedAnswer and ChatRequest edge cases.
3. apps/api (Express 5): src/config/env.ts (Zod; fail fast; reject DATABASE_URL on port 6543; never echo values in errors), src/shared/errors.ts (AppError with static helpers; notFound used for other users' resources), src/shared/logger.ts (pino, redact authorization/cookie), src/middleware (request-id, not-found, error-handler producing the error envelope; malformed JSON → BAD_REQUEST, oversized → PAYLOAD_TOO_LARGE, unknown → generic INTERNAL), src/routes/health.ts, src/app.ts (createApp({ env, logger }) factory: helmet, CORS limited to WEB_ORIGIN, json limit 64kb, pino-http, /health, empty /api/v1 router), src/server.ts (graceful shutdown), src/worker.ts (boots, validates env, logs that queues arrive in Phase 3). Build with tsup (bundle @axiom/contracts via noExternal). Dev with tsx watch --env-file-if-exists=.env. Vitest + supertest tests: health contract, security headers, request id reuse/replacement, 404/400/413 envelopes, CORS allow/deny, env validation (missing vars named, 6543 rejected, secrets not echoed).
4. apps/web (Next.js 16, App Router, Tailwind v4 via @tailwindcss/postcss, src/ dir, @/* alias): minimal home page with title, one-line description and an ApiStatus client component that calls NEXT_PUBLIC_API_URL/health and validates the response with the shared HealthResponse schema. transpilePackages: ["@axiom/contracts"]. Validate NEXT_PUBLIC_* with Zod in src/lib/public-env.ts.
5. scripts/db-test.sh: runs supabase/tests/supabase_stub.sql, the migration and supabase/tests/tests.sql with psql against $TEST_DATABASE_URL; exits non-zero unless all 33 checks print true and none print FAIL.
6. .github/workflows/ci.yml: on push/PR: pnpm install --frozen-lockfile, typecheck, lint, test, build; second job with a pgvector/pgvector:pg16 service that runs scripts/db-test.sh.
7. docs/ai-usage.md with a heading and an empty table (date, what the AI got wrong, how it was caught, fix, regression test).

Known gotchas (already hit, avoid them):
- Pin TypeScript to 6.0.x. typescript-eslint 8.x requires typescript < 6.1, so TypeScript 7 breaks linting.
- pnpm 12 blocks dependency build scripts. Approve esbuild with `pnpm approve-builds esbuild` (writes allowBuilds to pnpm-workspace.yaml). Commit that file.
- Do not augment 'express-serve-static-core' (not resolvable under pnpm's strict layout) and do not redeclare req.id as string (conflicts with pino-http's ReqId type). Store our id via pino-http genReqId and read it as String(req.id), or use a separate field.
- Do not use next/font/google (needs network at build). Use a system font stack for now.
- Zod 4 APIs: z.url(), z.uuid(), z.iso.datetime().
- Pin exact versions in every package.json (no ^, no "latest") and commit pnpm-lock.yaml.

Rules: follow CLAUDE.md. Do not touch supabase/migrations. Run pnpm typecheck, pnpm lint, pnpm test and pnpm build at the end and show me the real output. Then propose commits in conventional-commit format (one per logical step) and wait for my go-ahead before committing.
```

## Phase 2: Auth + security

```
Read CLAUDE.md and docs/architecture.md. Phase 2 (Auth + security) from docs/roadmap.md. Plan first.

Supabase project is linked and the migration is pushed. Env files are filled.

Build:
1. API: auth middleware that verifies the Supabase JWT from the Authorization header (verify against Supabase, not just decode), attaches userId and the raw token to the request, and rejects with UNAUTHENTICATED. A factory that creates a per-request supabase-js client using the user's JWT (RLS applies) and a separate service-role client used only in repositories. Never export the service-role client to routes.
2. API: GET /api/v1/workspace/revision (reads workspace_state through the user client; 0 if no row).
3. API: rate limiting middleware (chat 10/min/user, uploads 10/min/user), keyed by userId.
4. Web: Supabase Auth with @supabase/ssr: /signup, /login, sign out, protected /workspace route (redirect when signed out), an API client wrapper that attaches the access token and parses the error envelope with the shared contract.
5. Tests: unauthenticated → 401 envelope; invalid token → 401; integration test against the real Supabase project with two throwaway users proving user B gets 404/empty for user A's rows and cannot call activate_document_version. Clean up the test users.

Show real test output, then propose commits and wait.
```

## Phase 3: Ingestion

```
Read CLAUDE.md and docs/architecture.md section 5. Phase 3 (Ingestion). Plan first; this is the biggest phase, so split into steps and stop after each for me to review.

Build, behind the interfaces DocumentParser, EmbeddingProvider, FileStorage (fakes for unit tests):
1. POST /api/v1/documents (multipart, multer memory storage): size limit, %PDF- magic bytes, reject encrypted PDFs, max documents per user, SHA-256 dedupe, insert document + version, upload to documents/{userId}/{documentId}/{versionId}.pdf, enqueue ingest-version, 202 with DocumentDto. GET /api/v1/documents and GET /api/v1/documents/:id (404 if not owned).
2. pg-boss in worker.ts on the session pooler DATABASE_URL. Queue ingest-version with 3 retries and backoff.
3. Native parser with unpdf (text per page). Heuristic for pages needing vision (chars < 200 or table-like token pattern). Vision parser: split that page with pdf-lib, send to VISION_MODEL as a PDF file input, prompt "Transcribe to Markdown. Tables as Markdown tables. Add nothing." Verify the model accepts PDF input; if not, tell me before working around it.
4. Chunker (pure function, heavily unit-tested): headings and page boundaries, ~500 tokens, ~80 overlap for prose; tables never split mid-row, large tables split by rows with header repeated, rows serialised as "Header: value | Header: value"; content vs embedding_text (breadcrumb prefix) kept separate; contains_table and extraction_method set.
5. Embeddings in batches; one transaction deletes existing chunks for the version then inserts all (idempotent retry); then one transaction calls activate_document_version and enqueues delete-storage-objects for the returned path on the same connection.
6. Failure handling exactly as section 5 step 5, including no_data_found as terminal.
7. Status updates on the version (parsing, embedding) so the UI can poll.

Use a real small PDF fixture with a table in tests/fixtures. Show real output, propose commits, wait.
```

## Phase 4: RAG engine

```
Read CLAUDE.md and docs/architecture.md section 6. Phase 4 (RAG engine). Plan first.

Build POST /api/v1/chat as SSE, in modules/chat and modules/retrieval:
1. Validate with ChatRequest. If history exists, rewrite to a standalone question (retrieval only).
2. Embed, call hybrid_search via the user-scoped client (never the service role).
3. Relevance gate (RELEVANCE_FLOOR + no keyword hits → abstain without calling the model). Report updating/update_failed documents in scope as unavailable.
4. prompt-builder.ts: system rules from CLAUDE.md, sources as <source id="S1" document="…" page="…">content</source>, content only (no breadcrumb).
5. Structured Outputs with GroundedAnswer (z.toJSONSchema), parse with Zod.
6. citation-validator.ts (pure, heavily unit-tested): normalise, exact substring, else token-overlap ≥ 0.85 on best window AND every digit-bearing token present, min 3 tokens; return the matched span from the original content. Tests must include "30 days" vs "45 days" being rejected.
7. Any verification failure → regenerate once with the reason → abstain.
8. versions_still_active on cited version ids before releasing.
9. SSE events: status (understanding, searching, generating, verifying) then answer (ChatAnswer). Errors as an error event with the envelope.

Show real output, propose commits, wait.
```

## Phase 5: Lifecycle

```
Read CLAUDE.md and docs/architecture.md section 5. Phase 5 (Lifecycle). Plan first.

1. POST /api/v1/documents/:id/versions: set document updating, insert version N+1, enqueue ingestion.
2. POST /api/v1/documents/:id/retry: re-queue a failed version. No restore.
3. DELETE /api/v1/documents/:id: one transaction deletes the document and enqueues delete-storage-objects for all its version paths on the same connection. 204. 404 if not owned.
4. delete-storage-objects worker with retries.
5. GET /api/v1/documents/:id/file?versionId=&page= returns a short-lived signed URL after an ownership check.
6. Integration tests: replace while asking (document excluded), v1 "15 days" → v2 "22 days", delete then search returns nothing, late worker after delete is terminal.

Show real output, propose commits, wait.
```

## Phase 6: Frontend

```
Read CLAUDE.md and docs/architecture.md. Phase 6 (Frontend). Use the frontend-design approach: minimal, information-dense, professional (Linear/Vercel feel), teal accent, light and dark. Minimal polish. Plan first.

Install shadcn/ui and TanStack Query.
1. /workspace three-pane layout: left document library (upload, status pill per state, version badge, "Upload new version", retry, delete with confirmation); centre chat; right citation panel.
2. Status polling with TanStack Query while anything is processing; poll workspace revision.
3. Chat: SSE progress messages, answer rendered as claims with citation chips, abstain states with their reason (not found vs updating), chat history in memory only (note in UI: "Chats aren't saved").
4. Citation panel: document, version, page, verified excerpt, "AI-transcribed content. Verify against the original page." label for vision chunks, "View original page" link via signed URL (no embedded viewer). In an answer with unavailableDocuments, note that they weren't checked.
5. When the revision changes, grey out answers whose cited versions are no longer active.
6. Mobile: library and citation panel as drawers. Accessible: keyboard, focus, aria-live for status.

Show screenshots or describe what to check, propose commits, wait.
```

## Phase 7: Eval + deploy

```
Read CLAUDE.md and docs/architecture.md section 9. Phase 7 (Eval + deploy). Plan first.

1. tests/fixtures: pricing-schedule PDF with a table, policy v1 and v2 (one changed number), a PDF with planted injection text, a scanned page. Generate them with a script so they are reproducible.
2. eval/: questions.json (~20 cases from section 9) and a runner (pnpm eval) that signs in as a test user, uploads fixtures, waits for ready, asks each question and scores hit@8, abstention accuracy, false-refusal rate, verification-failure rate. Writes docs/evaluation.md with the real numbers and the RELEVANCE_FLOOR used.
3. Tune RELEVANCE_FLOOR from the results; record the before/after numbers.
4. pnpm local: script that runs npx supabase start, writes local Supabase keys into apps/api/.env and apps/web/.env.local (keeping OPENAI_API_KEY from the root .env), then pnpm dev with the worker.
5. Deploy: Railway service for the API and one for the worker (same repo, different start commands), Vercel for web, production env vars, CORS origin. Smoke test script against the deployed URL.

Show real output, propose commits, wait.
```

## Phase 8: Submission

```
Read CLAUDE.md, docs/architecture.md, docs/evaluation.md and docs/ai-usage.md. Phase 8 (Submission).

Write README.md: one-paragraph pitch, live URL, quick start (pnpm local), how it works (two pipelines with a diagram), decisions and trade-offs (from architecture section 2), what I chose not to build and why (section 10), biggest risks (section 11), evaluation results, AI setup (link CLAUDE.md, docs/roadmap.md prompts, docs/ai-usage.md with the one case I will present). Plain, honest, no marketing language, no claims without evidence.

Then give me a demo video script (3 to 4 minutes) following architecture section 12, ending with the decision I defend.
```
