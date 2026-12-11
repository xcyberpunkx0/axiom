# Evaluation

Real, measured numbers only. `pnpm eval` results are added in Phase 7.

## Reading scanned pages (note for the README)

Measured by hand on 2026-12-11 with `gpt-6-luna`, sending one page per call: the scanned table from `apps/api/tests/fixtures/handbook.pdf` (8 values), blurred by different amounts. Small samples: an indication, not a benchmark.

| Scan                                            | Result                                                                                   |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Illegible (blur radius 10 to 13 px), 20 calls   | 20 of 20 refused as `unreadable`                                                         |
| Blurred but legible (4 and 8 px), 10 calls      | 9 of 10 fully correct; one had a value that did not match                                |
| Illegible, before the prompt said "never guess" | 8 of 12 returned as content, most with invented numbers (a hotel limit of 140, then 150) |

The fix was one line in the prompt: return `unreadable` when any number cannot be read with certainty, and never guess. The case matters because quote verification cannot catch it: a quote is checked against the transcript, not against the page. What remains is mitigated by labelling such citations "AI-transcribed content. Verify against the original page." and linking to that page.
