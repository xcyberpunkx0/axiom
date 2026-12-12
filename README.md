# Axiom

Axiom lets you upload private PDFs and ask questions about them. Every factual answer cites the document, version and page it came from, and shows the passage it quotes; each quote is checked against the stored text of that page before the answer is shown. If your documents don't support an answer, Axiom says it can't find one instead of guessing. Your documents are visible only to you. When you replace a document, answers come from the new version only. When you delete one, it drops out of search at once and its file is removed from storage shortly after.

**Live:** https://axiom-beta-lac.vercel.app

## Running it

### Use the live app

1. Open https://axiom-beta-lac.vercel.app and sign up with any email address and a password of 8 or more characters. Email verification is off (see [Decisions and trade-offs](#decisions-and-trade-offs)).
2. Upload a PDF. It shows as processing, then ready, usually within a few seconds to a minute.
3. Ask a question. Click a citation to see the verified passage, then open the original PDF at that page.

Demo limits: 5 documents per account, 100 pages and 20 MB per PDF.

### Run it locally

You need Node 24, pnpm 12, a Supabase project (the free plan works) and an OpenAI API key.

1. `pnpm install`
2. Apply the schema to your Supabase project: `npx supabase link --project-ref <ref>`, then `npx supabase db push`. This creates the tables, functions, policies and the private `documents` bucket.
3. In the Supabase dashboard, under Authentication: turn off "Confirm email" and set the minimum password length to 8.
4. Copy `.env.example` to `apps/api/.env` and to `apps/web/.env.local`, and fill them in. `DATABASE_URL` must be the **session pooler** URL (port 5432); the API refuses port 6543 at startup.
5. `pnpm dev` starts the API on port 4000, the ingestion worker, and the web app on port 3000.

Checks:

```bash
pnpm typecheck && pnpm lint && pnpm test   # unit tests with fakes, no network (575 tests)
pnpm test:integration                     # two-user isolation tests against your Supabase project
pnpm db:test                              # SQL invariant checks (Postgres 16 + pgvector, see docs/development.md)
pnpm eval                                 # real OpenAI calls; writes docs/evaluation.md
pnpm smoke                                # against a deployed copy, see docs/architecture.md section 8
```

More detail: [`docs/development.md`](docs/development.md).

## How it works

| Part       | What                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------- |
| `apps/web` | Next.js. Presentation only: it calls the API and keeps chat history in memory.               |
| `apps/api` | Express. Two entry points from one codebase: `server.ts` (HTTP) and `worker.ts` (ingestion). |
| Supabase   | Postgres with pgvector, row-level security, Auth and a private storage bucket.               |
| OpenAI     | `text-embedding-3-small` for embeddings; a configurable model for answers and page vision.   |
| pg-boss    | Background jobs, stored in the same Postgres.                                                |

```mermaid
flowchart TB
  subgraph ING["Ingestion (worker)"]
    U["Upload PDF"] --> V["Check size, %PDF- bytes, encryption, page count"]
    V --> B[("Private bucket")]
    V --> J["pg-boss job"]
    J --> P["Text per page with unpdf; table-like or scanned pages go to a vision model"]
    P --> C["Chunk; tables split by rows with the header repeated"]
    C --> E["Embed"]
    E --> A["activate_document_version: switch to the new version in one transaction"]
  end
  subgraph ASK["Answering (API, progress streamed over SSE)"]
    Q["Question"] --> RW["Rewrite a follow-up into a standalone question"]
    RW --> H["hybrid_search with the user's JWT: vector + full text, fused with RRF"]
    H --> G{"Best similarity below floor and no keyword hit?"}
    G -->|yes| X["I can't find that (no model call)"]
    G -->|no| M["Model returns claims, each with quotes (Structured Outputs)"]
    M --> QV{"Every quote found in its chunk?"}
    QV -->|"no, first time"| M
    QV -->|"no, second time"| X
    QV -->|yes| RC{"Cited versions still active?"}
    RC -->|no| CH["Documents changed, ask again"]
    RC -->|yes| OK["Answer with page citations and verified passages"]
  end
```

**Ingestion.** An upload is checked, stored and queued, and the API returns 202 straight away. The worker reads the text page by page. Pages that look like tables, have little text or are mostly images go to a vision model, which returns Markdown, `blank` or `unreadable`. Each chunk keeps the verbatim page text (`content`) apart from the text that is embedded (`embedding_text`, which adds the document title, section and page). The new version becomes searchable in one transaction, which also queues the old version's file for removal.

**Answering.** Search runs through the database function `hybrid_search` with the user's own token, so row-level security limits it to that user's active versions of ready documents. If the best match is weak and no keyword matched, Axiom abstains without calling the model. Otherwise the model must return each claim with one or more quotes from the numbered sources. Each quote is checked against the stored `content` on whole-token boundaries ("5 days" does not match "15 days"), and every number in a quote must appear in the chunk. One failure means one retry; a second means abstaining. Last, Axiom checks that the cited versions are still active, because a document can be replaced while the model is answering. Chat history never reaches the answering call.

Full design: [`docs/architecture.md`](docs/architecture.md).

## Decisions and trade-offs

| Decision             | Chosen                                                   | Why, and what it costs                                                                                                                                             |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vector store         | pgvector in the same Postgres                            | Replacing or deleting a version is one transaction. A separate vector store would need two writes that can disagree.                                               |
| Retrieval            | Vector + full-text search, fused with RRF                | Vector search alone misses exact identifiers and amounts ("HR-POL-0042"); keyword search alone misses paraphrases.                                                 |
| Vector index         | None (exact search per user)                             | An approximate index filters after searching and can return fewer results than asked for. Exact search is fast enough at a few thousand chunks per user.           |
| PDF parsing          | `unpdf` per page; vision model only for difficult pages  | No third-party parsing service sees the documents. Vision on every page would cost more and could reword clean text.                                               |
| Answer format        | Structured claims with quotes, verified before display   | The user never sees an unverified answer. Cost: no word-by-word streaming, only progress steps.                                                                    |
| Replacing a document | Excluded from search until the new version is ready      | No answer comes from the old version. Cost: the document can't be asked about while it is processed (seconds to a minute).                                         |
| Chat history         | Browser memory only                                      | Nothing derived from a deleted document survives on the server. Cost: a reload loses the chat.                                                                     |
| Jobs                 | pg-boss on the same Postgres                             | No Redis to run. Deleting a document and queueing its file removal commit together.                                                                                |
| Email verification   | Off                                                      | Supabase's built-in mailer only reaches the project team's addresses. A production build would add its own SMTP and turn verification back on.                     |
| Hosting              | Free or entry plans: Vercel, Railway, Supabase free plan | Enough for a demo, with no uptime guarantee. The Supabase session pooler allows about 15 connections, so the API uses 3 and the worker 4.                          |
| Regions              | API and worker in Singapore, database in Tokyo           | The free Supabase plan chose Tokyo and Railway has no Tokyo region. Each answer makes several calls across regions: an estimated 0.3 to 0.5 s extra, not measured. |
| Demo limits          | 5 documents per user, 100 pages, 20 MB                   | Caps OpenAI cost on a public URL. The code defaults are 20 documents and 300 pages.                                                                                |

## What I chose not to build

| Not built                                       | Why                                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| AI summaries and suggested questions            | Cut for the deadline. Their database columns exist and stay empty.                                                      |
| Restoring the old version after a failed update | Cut for the deadline. The user can retry, upload again or delete.                                                       |
| Embedded PDF viewer                             | Cut for the deadline. A citation opens the original PDF at the cited page, through a link that expires after 5 minutes. |
| Persistent chat history                         | Stored answers would hold content from documents that may later be deleted or replaced.                                 |
| Bring your own OpenAI key                       | Axiom would then store other people's secrets. The demo uses one server-side key.                                       |
| Word, Excel, PowerPoint                         | PDF covers the brief. Another parser can sit behind the existing `DocumentParser` interface.                            |
| Version history, teams and sharing              | Fewer places for old or shared data to leak.                                                                            |
| Approximate vector index, reranker              | Not needed at this scale: the eval found the right page in the top 8 for every answerable question.                     |
| Full OCR, highlighting the passage in the PDF   | The vision fallback covers scanned pages; highlighting needs text coordinates.                                          |
| Account deletion, browser end-to-end tests      | Planned, not reached. A scripted smoke test (`pnpm smoke`) runs against production instead.                             |
| Billing, SSO, a mobile app                      | Out of scope. The web app works on phones: the library and the sources open as side sheets.                             |

## Biggest risks

1. **The vision model can misread a scan, and quote checking cannot catch it**, because quotes are checked against the transcript, not the image. On blurred scans the model first invented numbers: 8 of 12 illegible scans came back as content, and the same hotel limit was read as 140 in one run and 150 in another. One prompt line fixed the measured cases: return `unreadable` if any number can't be read with certainty, and never guess. Afterwards 20 of 20 illegible scans were refused as `unreadable`, and 9 of 10 legible blurred scans were read correctly. Digits drawn as seven-segment shapes were still misread (at least 3 of 7 wrong). The rest is contained, not solved: citations from transcribed pages carry the label "AI-transcribed content. Verify against the original page." and link to that page. These are small hand-made samples, not a benchmark ([details](docs/evaluation.md#reading-scanned-pages-note-for-the-readme)).
2. **A verified quote proves the passage exists, not that the claim says the same thing.** The claim's wording is never compared with its quote.
3. **OpenAI processes document content.** Requests are sent with `store: false`, which limits retention but does not remove it.
4. **The relevance floor was tuned on 14 questions**, the same set it was measured on.
5. **Prompt injection** in a document can still shape wording within verified quotes. The model has no tools, database or network access, which limits what an injection can do.
6. **File cleanup is eventually consistent.** A crash at the wrong moment can leave an unreachable file in the private bucket.
7. **Chunker limits.** A table continued on the next page without its header row is indexed there without column names. A single row over about 2,000 tokens is cut.
8. **The relevance gate has a gap.** The words "Document" and "Page" and the document's title are in every chunk's embedded text, so a question containing them always gets a keyword hit and goes to the model. The answer is still verified; it only costs a model call.

## Evaluation

`pnpm eval` uploads made-up fixtures (a pricing table, a leave policy in two versions, a PDF with planted injection text, a handbook with a scanned page, an illegible scan), asks 14 questions with real OpenAI calls, and writes the results to [`docs/evaluation.md`](docs/evaluation.md). The table is the second run (2026-12-11, floor 0.55, dev Supabase project), copied from that file:

| Metric                                                                      | Result |
| --------------------------------------------------------------------------- | ------ |
| Right page in the top 8 results (answerable questions)                      | 10/10  |
| Abstained when it should (not in documents, deleted, other user's document) | 4/4    |
| Refused an answerable question                                              | 0/10   |
| Answer correct (expected value, right version, injected claim absent)       | 10/10  |
| First answer failed quote verification                                      | 0/14   |

- **The first run** (floor 0.30) passed 13 of 14. The failure was a paraphrased question the model refused; retrieval had found the right page. The cause was the prompt, fixed with one line and logged in [`docs/ai-usage.md`](docs/ai-usage.md).
- **The deployed floor is 0.40**, not the 0.55 the tuning rule picked. Every answerable question had a keyword hit, so the floor never decided one, and 0.55 is above the similarity of two answerable table questions (0.480 and 0.519), which a paraphrase without shared keywords would then lose. On these 14 cases 0.40 and 0.55 make the same decisions. No eval run was made at 0.40.
- **Limits:** 14 cases, made-up documents, and the same cases used to tune and to measure.
- **Production smoke test:** `pnpm smoke` passed all 10 steps against the live deployment on 2026-12-12: sign up, upload, a cited answer, the source link opens the PDF, delete, and asking again abstains.

## AI setup

Built with Claude Code. The setup is part of the submission:

- [`CLAUDE.md`](CLAUDE.md): the rules Claude Code works under: product principles in priority order, the security invariants (each with a test), the RAG rules, and how to work on a task (plan first, run the checks, show real output, never invent results).
- [`docs/roadmap.md`](docs/roadmap.md): the eight phases and the prompt given for each. Every phase started in plan mode, and I reviewed the plan before any code was written.
- [`docs/demo-script.md`](docs/demo-script.md): the script for the 3 to 4 minute demo recording.
- [`docs/ai-usage.md`](docs/ai-usage.md): every case where the AI's output was wrong and a test, a hook or I caught it, with the fix and the regression test.

**The case I'll present: missing database grants, caught by the isolation test.** Claude wrote the initial migration. It revoked client writes but never granted the privileges the app needs: `SELECT` for signed-in users and read/write for the service role. New Supabase projects grant none of these by default. The SQL test stub hid the problem, because it granted everything by default, so all 24 stub checks passed. The Phase 2 integration test, which creates two real users and checks that neither can reach the other's data, failed on its first insert with a permission error (`42501`) against the real project. The fix was a second migration with explicit, least-privilege grants. The regression guard: the stub now grants nothing by default, so `pnpm db:test` in CI fails on a missing grant (checked against the first migration alone), and new checks T23 to T28 run as each database role.
