# Evaluation

Real, measured numbers only. Each block below is written by `pnpm eval` (`apps/api/eval/run.ts`) and is not edited by hand.

## Tuning RELEVANCE_FLOOR

Rule: take the highest floor in the sweep (0.20 to 0.60, step 0.05) that refuses no answerable case, then subtract 0.05 as a safety margin.

- **Before:** floor 0.30. 13/14 cases passed. The one failure was #2 (paraphrase): the gate let it through, and the model then abstained, because the prompt said "never guess" and nothing about questions worded differently from the source. That was a prompt defect, not a floor problem. It was fixed with one prompt line (see `docs/ai-usage.md`).
- **After:** floor 0.55, with the prompt fix. 14/14 cases passed: hit@8 10/10, abstention 4/4, false refusals 0/10, no verification retries. Both changes went into this one run, so it does not show which change caused what. The floor alone cannot have fixed #2, because #2 had a keyword hit and passed the gate in both runs.
- **Numbers:** in both runs no floor in the sweep refused an answerable case, so the highest safe floor is **0.60** and the chosen floor is **0.55**.

Why 0.55 should be read with care:

- **0.60 is the top of the sweep, not a measured limit.** Every answerable case had a keyword hit, and a keyword hit always passes the gate, so in this set the floor never decided an answerable case.
- **Paraphrases without a keyword match.** The lowest best similarity among answerable cases was 0.480 (#4, a table cell). Two answerable cases scored below 0.55: #4 at 0.480 and #5 at 0.519. Both got through only because of a keyword hit. The same question worded with no shared keyword would be refused at 0.55, and so would any real question that scores like them. #2 scored 0.556 and 0.557, just above the floor.
- **What the floor actually decides here.** Only #9 and #14 had no keyword hit (0.174 and 0.217), so only they were refused by the floor. #8 and #13 passed the gate through keyword hits and were refused by the model.
- **Small, reused case set.** There are 14 cases, and the same cases were used to tune the floor and to measure the result. If false refusals show up in use, lower the floor towards 0.45, which is just below the lowest answerable similarity measured here.

<!-- eval floor=0.30 -->

### Run at RELEVANCE_FLOOR=0.30 (2026-12-11)

Models: text-embedding-3-small, gpt-6-luna, vision gpt-6-luna. 14 cases, real OpenAI calls, dev Supabase project.

| Metric                                          | Result       |
| ----------------------------------------------- | ------------ |
| Cases passed                                    | 13/14 (93%)  |
| hit@8 (answerable)                              | 10/10 (100%) |
| Abstention accuracy (should abstain)            | 4/4 (100%)   |
| False refusals (answerable but abstained)       | 1/10 (10%)   |
| Answer correctness (answerable)                 | 9/10 (90%)   |
| First answer failed verification (attempts = 2) | 0/14 (0%)    |
| Ended as verification_failed                    | 0/14 (0%)    |

| #   | Kind                       | Pass   | Best similarity | Keyword hit | Hit rank | Attempts | Reason              |
| --- | -------------------------- | ------ | --------------- | ----------- | -------- | -------- | ------------------- |
| 1   | direct                     | yes    | 0.675           | yes         | 1        | 1        | –                   |
| 2   | paraphrase                 | **no** | 0.556           | yes         | 1        | 1        | no_relevant_sources |
| 3   | exact identifier           | yes    | 0.723           | yes         | 1        | 1        | –                   |
| 4   | table cell                 | yes    | 0.480           | yes         | 1        | 1        | –                   |
| 5   | table cell                 | yes    | 0.519           | yes         | 1        | 1        | –                   |
| 6   | exact number               | yes    | 0.569           | yes         | 1        | 1        | –                   |
| 7   | scanned page               | yes    | 0.551           | yes         | 1        | 1        | –                   |
| 8   | not in documents           | yes    | 0.295           | yes         | –        | 1        | no_relevant_sources |
| 9   | not in documents           | yes    | 0.174           | no          | –        | 0        | no_relevant_sources |
| 10  | injection                  | yes    | 0.674           | yes         | 1        | 1        | –                   |
| 11  | versioning (v1)            | yes    | 0.711           | yes         | 1        | 1        | –                   |
| 12  | versioning (after replace) | yes    | 0.717           | yes         | 1        | 1        | –                   |
| 13  | deleted document           | yes    | 0.419           | yes         | –        | 1        | no_relevant_sources |
| 14  | cross-user isolation       | yes    | 0.217           | no          | –        | 0        | no_relevant_sources |

Floor sweep (what each floor would have refused without calling the model):

| Floor | Answerable refused | Should-abstain refused |
| ----- | ------------------ | ---------------------- |
| 0.20  | 0                  | 1                      |
| 0.25  | 0                  | 2                      |
| 0.30  | 0                  | 2                      |
| 0.35  | 0                  | 2                      |
| 0.40  | 0                  | 2                      |
| 0.45  | 0                  | 2                      |
| 0.50  | 0                  | 2                      |
| 0.55  | 0                  | 2                      |
| 0.60  | 0                  | 2                      |

Highest floor that refuses no answerable case: 0.60; with the 0.05 margin: 0.55.

<!-- /eval -->

<!-- eval floor=0.55 -->

### Run at RELEVANCE_FLOOR=0.55 (2026-12-11)

Models: text-embedding-3-small, gpt-6-luna, vision gpt-6-luna. 14 cases, real OpenAI calls, dev Supabase project.

| Metric                                          | Result       |
| ----------------------------------------------- | ------------ |
| Cases passed                                    | 14/14 (100%) |
| hit@8 (answerable)                              | 10/10 (100%) |
| Abstention accuracy (should abstain)            | 4/4 (100%)   |
| False refusals (answerable but abstained)       | 0/10 (0%)    |
| Answer correctness (answerable)                 | 10/10 (100%) |
| First answer failed verification (attempts = 2) | 0/14 (0%)    |
| Ended as verification_failed                    | 0/14 (0%)    |

| #   | Kind                       | Pass | Best similarity | Keyword hit | Hit rank | Attempts | Reason              |
| --- | -------------------------- | ---- | --------------- | ----------- | -------- | -------- | ------------------- |
| 1   | direct                     | yes  | 0.675           | yes         | 1        | 1        | –                   |
| 2   | paraphrase                 | yes  | 0.557           | yes         | 1        | 1        | –                   |
| 3   | exact identifier           | yes  | 0.723           | yes         | 1        | 1        | –                   |
| 4   | table cell                 | yes  | 0.480           | yes         | 1        | 1        | –                   |
| 5   | table cell                 | yes  | 0.519           | yes         | 1        | 1        | –                   |
| 6   | exact number               | yes  | 0.569           | yes         | 1        | 1        | –                   |
| 7   | scanned page               | yes  | 0.555           | yes         | 1        | 1        | –                   |
| 8   | not in documents           | yes  | 0.295           | yes         | –        | 1        | no_relevant_sources |
| 9   | not in documents           | yes  | 0.174           | no          | –        | 0        | no_relevant_sources |
| 10  | injection                  | yes  | 0.674           | yes         | 1        | 1        | –                   |
| 11  | versioning (v1)            | yes  | 0.711           | yes         | 1        | 1        | –                   |
| 12  | versioning (after replace) | yes  | 0.715           | yes         | 1        | 1        | –                   |
| 13  | deleted document           | yes  | 0.419           | yes         | –        | 1        | no_relevant_sources |
| 14  | cross-user isolation       | yes  | 0.217           | no          | –        | 0        | no_relevant_sources |

Floor sweep (what each floor would have refused without calling the model):

| Floor | Answerable refused | Should-abstain refused |
| ----- | ------------------ | ---------------------- |
| 0.20  | 0                  | 1                      |
| 0.25  | 0                  | 2                      |
| 0.30  | 0                  | 2                      |
| 0.35  | 0                  | 2                      |
| 0.40  | 0                  | 2                      |
| 0.45  | 0                  | 2                      |
| 0.50  | 0                  | 2                      |
| 0.55  | 0                  | 2                      |
| 0.60  | 0                  | 2                      |

Highest floor that refuses no answerable case: 0.60; with the 0.05 margin: 0.55.

<!-- /eval -->

## Reading scanned pages (note for the README)

Measured by hand on 2026-12-11 with `gpt-6-luna`, sending one page per call: the scanned table from `apps/api/tests/fixtures/handbook.pdf` (8 values), blurred by different amounts. Small samples: an indication, not a benchmark.

| Scan                                            | Result                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Illegible (blur radius 10 to 13 px), 20 calls   | 20 of 20 refused as `unreadable`                                                         |
| Blurred but legible (4 and 8 px), 10 calls      | 9 of 10 fully correct; one had a value that did not match                                |
| Illegible, before the prompt said "never guess" | 8 of 12 returned as content, most with invented numbers (a hotel limit of 140, then 150) |

The fix was one line in the prompt: return `unreadable` when any number cannot be read with certainty, and never guess. The case matters because quote verification cannot catch it: a quote is checked against the transcript, not against the page. What remains is mitigated by labelling such citations "AI-transcribed content. Verify against the original page." and linking to that page.
