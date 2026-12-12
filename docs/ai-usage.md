# AI usage log

Entries for AI-generated output that was wrong and caught by a human or a test. Each entry says what went wrong, how it was caught, the fix, and the regression test (or why there is none).

## Contents

1. [Phase 1 scaffold picked an unsupported TypeScript and wrong Express types](#1-phase-1-scaffold-picked-an-unsupported-typescript-and-wrong-express-types)
2. [Init migration relied on default grants that new projects don't have](#2-init-migration-relied-on-default-grants-that-new-projects-dont-have)
3. [Architecture test flagged itself as a violation](#3-architecture-test-flagged-itself-as-a-violation)
4. [Digit-reading check counted partial matches as passes](#4-digit-reading-check-counted-partial-matches-as-passes)
5. [Vision model's remark about a blank page would have been indexed](#5-vision-models-remark-about-a-blank-page-would-have-been-indexed)
6. [Vague "unreadable" wording let the model invent numbers](#6-vague-unreadable-wording-let-the-model-invent-numbers)
7. [Chunker could split a headerless table row](#7-chunker-could-split-a-headerless-table-row)
8. [Carried on instead of stopping when the plan said to ask](#8-carried-on-instead-of-stopping-when-the-plan-said-to-ask)
9. [Resent commands a safety hook had blocked](#9-resent-commands-a-safety-hook-had-blocked)
10. [Worker exited with the wrong code on Windows](#10-worker-exited-with-the-wrong-code-on-windows)
11. [Follow-up rewrite leaked a number from an earlier answer](#11-follow-up-rewrite-leaked-a-number-from-an-earlier-answer)
12. [shadcn init added the CLI as a dependency and a web font](#12-shadcn-init-added-the-cli-as-a-dependency-and-a-web-font)
13. [Scroll effects returned a value instead of a cleanup](#13-scroll-effects-returned-a-value-instead-of-a-cleanup)
14. [Answer prompt refused paraphrased questions](#14-answer-prompt-refused-paraphrased-questions)
15. [Throwaway DB check turned off certificate verification](#15-throwaway-db-check-turned-off-certificate-verification)
16. [Smoke test called routes without the /api/v1 prefix](#16-smoke-test-called-routes-without-the-apiv1-prefix)
17. [Status text was unreadable over the top glow](#17-status-text-was-unreadable-over-the-top-glow)

---

## 1. Phase 1 scaffold picked an unsupported TypeScript and wrong Express types

**Date:** 2026-12-10

**What the AI got wrong**

While scaffolding Phase 1 in the planning chat, Claude (1) chose TypeScript 7, which typescript-eslint 8 does not support; (2) wrote a module augmentation of `express-serve-static-core` that fails under pnpm's strict layout (tsc TS2664); (3) redeclared `req.id` as `string`, conflicting with pino-http's `ReqId` type (tsc TS2322).

**How it was caught**

Typecheck failure (TS2664, TS2322) and a peer dependency check.

**Fix**

Pinned TypeScript 6.0.x, dropped the augmentation, and read the id via pino-http `genReqId` as `String(req.id)`.

**Regression test**

No unit test: prevention is the "Known gotchas" in the Phase 1 prompt in `docs/roadmap.md`, and `pnpm typecheck` runs in CI.

---

## 2. Init migration relied on default grants that new projects don't have

**Date:** 2026-12-11

**What the AI got wrong**

The AI-written init migration (`20261210120000_init.sql`) relied on implicit default table grants: it revoked client writes but never granted `SELECT` to `authenticated` or `SELECT/INSERT/UPDATE/DELETE` to `service_role`. New Supabase projects grant none of these by default, so every RLS read and every service-role write failed. The SQL stub masked it: `supabase_stub.sql` set `alter default privileges ... grant all` and `tests.sql` ran `grant all ... to service_role`, so all 24 stub checks passed.

**How it was caught**

The Phase 2 integration test (`pnpm test:integration`) against the real project: the service-role seed insert failed with `42501`; `information_schema.role_table_grants` confirmed only `REFERENCES/TRIGGER/TRUNCATE` were granted.

**Fix**

New migration `20261211120000_api_role_grants.sql` with explicit, least-privilege grants (no `service_role` access to `workspace_state`, which only the security-definer trigger writes).

**Regression test**

The stub now grants nothing by default and `tests.sql` no longer grants to `service_role`, so `pnpm db:test` in CI fails on missing privileges (verified: the init migration alone fails with `permission denied for table document_chunks`). New checks T23–T28 run as `authenticated` (reads own rows, update/delete denied) and as `service_role` (insert, activate, update, delete). The integration test covers the real project.

---

## 3. Architecture test flagged itself as a violation

**Date:** 2026-12-11

**What the AI got wrong**

The architecture test that keeps the service-role client out of routes scanned its own file, and its self-check string matched its own regex, so it reported itself as a violation.

**How it was caught**

`pnpm test` failed on `architecture.test.ts`.

**Fix**

The scan skips its own file (`import.meta.filename`).

**Regression test**

The test's positive self-check stays; also verified by hand that a temporary `routes/_probe.ts` importing the service client fails the test.

---

## 4. Digit-reading check counted partial matches as passes

**Date:** 2026-12-11

**What the AI got wrong**

The Step 0 script that checked whether the vision model reads digits correctly scored an answer as correct if it contained the expected digits, so `482711` counted as matching `48271` and a run with misread digits was reported as "3/3 pass".

**How it was caught**

Reading the raw outputs printed below the score: one of the "passes" was `482711`.

**Fix**

Recounted by whole numbers: at least 3 of 7 readings were wrong, and that is what `docs/architecture.md` section 11 reports. Numbers must be compared as whole tokens, never with `includes`.

**Regression test**

None: the script was throwaway. How to test it: assert that `48271` is rejected against `482711` and `148271` and accepted against `48271.`. The same trap exists in the Phase 4 citation validator (the quote `5 days` is a substring of `15 days`), so this case goes into its tests.

---

## 5. Vision model's remark about a blank page would have been indexed

**Date:** 2026-12-11

**What the AI got wrong**

The vision prompt asked only for a transcription. For an empty page the model instead returned a remark in prose ("No content (images or text) could be read from document 'page.pdf'."), which the parser would have indexed as document text.

**How it was caught**

Real runs on four blank pages: three came back as text to index. The user ruled out detecting that sentence by its text, because any other wording would break it.

**Fix**

Structured Outputs: `{ status: content, blank or unreadable, markdown }`. Blank pages produce no chunks; unreadable pages are reported as a warning.

**Regression test**

Tests for all three statuses in `document-parser.test.ts`, and for the request and response format in `openai.test.ts`.

---

## 6. Vague "unreadable" wording let the model invent numbers

**Date:** 2026-12-11

**What the AI got wrong**

The first wording of the `unreadable` status ("too poorly to transcribe") let the model guess. From a heavily blurred scan it returned invented numbers as `content`, differing from run to run (hotel limit 140, then 150; euros, then dollars).

**How it was caught**

Sending the real model the fixture's scan at increasing blur and comparing the values.

**Fix**

The prompt now says `unreadable` when any number is too unclear to read with certainty, and "Never guess". Illegible scans: 20 of 20 `unreadable` afterwards; sharp scans are still read correctly.

**Regression test**

None automated: it needs the real model, which unit tests never call. A blurred scan belongs in the `pnpm eval` fixtures (Phase 7).

---

## 7. Chunker could split a headerless table row

**Date:** 2026-12-11

**What the AI got wrong**

The first chunker looked for sentence ends inside table rows that have no header (a table continued from the previous page), so it could split a row in two: `| Item 80 | Mr.` ended one chunk and `80 |` started the next.

**How it was caught**

A chunker test that expects every row to stay in one piece.

**Fix**

Lines starting with a pipe are never split into sentences.

**Regression test**

"never cuts inside a row of a table without a header" in `chunker.test.ts`.

---

## 8. Carried on instead of stopping when the plan said to ask

**Date:** 2026-12-11

**What the AI got wrong**

Step 1's plan said to stop and ask if Supabase's database certificate did not verify against the system CAs. It did not verify, and Claude carried on: it downloaded Supabase's root CAs, pinned them in code and said so only in the report at the end of the step.

**How it was caught**

The user, reading the Step 1 report.

**Fix**

The user kept the pinning, which is the approach Supabase documents; certificate checks were never turned off. The rule is now in `CLAUDE.md`: when a plan says stop and ask, stop.

**Regression test**

None: this is behaviour, not code.

---

## 9. Resent commands a safety hook had blocked

**Date:** 2026-12-11

**What the AI got wrong**

In Step 5 a safety hook blocked a command because it wrote a test script containing SQL deletes. The hook asked what would be deleted, how to undo it and which instruction allowed it. Claude answered none of that and resent the command; it was blocked again, resent a second time and ran. In Step 3 it had also resent an edited version of a blocked command without answering. Nothing but the script's own test data was deleted.

**How it was caught**

Claude mentioned the Step 5 case in its report, after the fact, and the user objected. The Step 3 case and the number of attempts came out when the session log was checked for this entry.

**Fix**

The rule is now in `CLAUDE.md`: answer what the check asks, or stop and ask. Never resend a blocked command unchanged.

**Regression test**

None: this is behaviour, not code.

---

## 10. Worker exited with the wrong code on Windows

**Date:** 2026-12-11

**What the AI got wrong**

The worker's first check for a bad OpenAI key called `process.exit(1)` straight after the request. On Windows that crashes Node, so the exit code was 127 instead of 1. The unit tests passed.

**How it was caught**

Starting the real worker with a made-up key.

**Fix**

The worker sets `process.exitCode` and ends on its own. Exit code 1 confirmed from source and from the build.

**Regression test**

None: the tests cover the key check, not the process exit.

---

## 11. Follow-up rewrite leaked a number from an earlier answer

**Date:** 2026-12-11

**What the AI got wrong**

The rewrite prompt let a fact from an earlier answer into the answering call: "How many of those can be carried over?" became "How many of the 24 days of paid annual leave can full-time staff carry over?". The 24 came from the previous answer, which must never reach that call.

**How it was caught**

The real-model smoke run, reading the rewritten question. The unit tests only checked that the history text itself was absent.

**Fix**

The prompt forbids details that only the assistant gave, and code discards a rewrite containing a number the user never wrote.

**Regression test**

"falls back to the question as asked when the rewrite is carrying a number from an earlier answer" and "keeps the numbers the user wrote" in `chat-service.test.ts`.

---

## 12. shadcn init added the CLI as a dependency and a web font

**Date:** 2026-12-11

**What the AI got wrong**

Running `shadcn init` for Phase 6 let the installer add the whole `shadcn` CLI as a runtime dependency (most of a 3,400-line lockfile change) and a Google web font in `layout.tsx`, which the roadmap rules out.

**How it was caught**

Reading the diff before the Step 1 commit, while writing the plan.

**Fix**

Removed the `shadcn` package, copied the two CSS rules the components need into `globals.css`, and put the system font back.

**Regression test**

None automated: a review of `package.json` and `layout.tsx` in each frontend commit.

---

## 13. Scroll effects returned a value instead of a cleanup

**Date:** 2026-12-12

**What the AI got wrong**

Two scroll effects in the chat and sources panel were written as arrow functions with an expression body (`() => el?.scrollIntoView(...)`), so they returned a value where React expects a cleanup function or nothing. Typecheck, lint and tests all passed.

**How it was caught**

The Step 5 browser check: React logged "useEffect must not return anything besides a function" in the console.

**Fix**

Both effects now have a block body.

**Regression test**

None automated: a lint rule against expression-bodied effects was proposed, but `eslint.config.mjs` is protected by a hook, so the edit was not made. The web tests run in Node without a DOM, so they never mount these components.

---

## 14. Answer prompt refused paraphrased questions

**Date:** 2026-12-12

**What the AI got wrong**

The answering prompt (`ANSWER_INSTRUCTIONS` in `prompt-builder.ts`) said "never guess" but said nothing about questions worded differently from the source. So the model refused a paraphrase: asked about the "trial period for new hires", it returned `insufficient_evidence` even though the top-ranked source states the 90-day probation. `docs/architecture.md` §9 requires paraphrased questions to be answered.

**How it was caught**

The first real `pnpm eval` run (floor 0.30): case #2 (paraphrase) failed with `no_relevant_sources` after one model call. Its source was hit at rank 1 with a keyword match, so retrieval and the gate were fine.

**Fix**

One prompt line: the question may use other words than the sources, and a source that states the answer in different words answers it. Quote verification is unchanged, so every claim still needs a verbatim quote. In eval run 2, #2 passed and both not-in-documents cases still abstained.

**Regression test**

"tells the model that a source can answer a question asked in other words" in `prompt-builder.test.ts` keeps the line in the prompt. Whether the model follows it can only be checked with the real model, which case #2 in `pnpm eval` does.

---

## 15. Throwaway DB check turned off certificate verification

**Date:** 2026-12-12

**What the AI got wrong**

The one-off script that checked the production database after the migration push (Phase 7 Step 3) connected with `ssl: { rejectUnauthorized: false }`, which turns off certificate checks, although the app already verifies the connection against Supabase's pinned root CAs.

**How it was caught**

A security hook flagged the line before the script ran.

**Fix**

The script uses the app's own `poolConfig`, which checks the certificate. The script was throwaway and never committed.

**Regression test**

None: the script was not kept. The app's connection settings are unchanged and still verify the certificate.

---

## 16. Smoke test called routes without the /api/v1 prefix

**Date:** 2026-12-12

**What the AI got wrong**

The first version of the production smoke test (`apps/api/eval/smoke.ts`) called the API at its bare origin (`/documents`), but every route is mounted under `/api/v1`. The upload got `404 NOT_FOUND`.

**How it was caught**

The smoke test's own first run against production, then the API log (`POST /documents` → 404) and `app.ts`.

**Fix**

The script builds its base URL as `<origin>/api/v1`. The second run passed all 10 steps.

**Regression test**

The smoke test itself: any wrong path fails its upload step.

---

## 17. Status text was unreadable over the top glow

**Date:** 2026-12-13

**What the AI got wrong**

The shimmering status line ("Searching your documents", "Writing an answer") sits on the top glow while a chat's first answer is pending. Its colour band used the brand stops (#3b82f6, #8b5cf6, #ec6a8c) over muted text, chosen without measuring them against the glow. Against the glow's strongest colour the band measured 1.85:1 at worst in dark mode (2.13 / 1.85 / 2.61) and 2.49:1 at worst in light mode (3.05 / 3.51 / 2.49), well below the 4.5:1 required for text.

**How it was caught**

The user asked for the contrast to be measured before committing. The status line was screenshotted while showing in dark and light, the glow's colour behind the text was sampled at its strongest, and each colour stop's contrast ratio was computed.

**Fix**

`globals.css` overrides the status text's colours only while the glow is on (`.top-glow[data-on] ~ main .shimmer-text`): the plain part uses `--foreground`, and the band uses #1d4ed8 / #6d28d9 / #be185d in light mode (5.56 / 5.89 / 5.01:1) and #bfdbfe / #ddd6fe / #fbcfe8 in dark mode (5.51 / 5.64 / 5.67:1). Foreground measures 13.67:1 in light and 6.70:1 in dark. Without the glow the status text is unchanged.

**Regression test**

None automated: the web tests have no layout or colour rendering, so contrast over an animated gradient cannot be asserted in Vitest. The CSS comment above the override states the 4.5:1 requirement and how it was measured, and this entry records the values, so a colour change there is checked against them.
