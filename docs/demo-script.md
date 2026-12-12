# Demo script (3 to 4 minutes)

A screen recording of the live app at https://axiom-beta-lac.vercel.app, ending with the one decision I defend.

**Before recording**

- Files: `apps/api/tests/fixtures/eval/policy-v1.pdf` (annual leave 15 days) and `policy-v2.pdf` (22 days; nothing else changes).
- A fresh email address for sign-up (any address works; verification is off).
- Browser at 100% zoom, a window about 1280 px wide, no other tabs visible.
- Do one full dry run with another account, so the timings below hold.

## Walkthrough (about 2:45)

| Time | On screen                                                                                                                                | Say                                                                                                                                                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0:00 | Sign-up page. Enter the email and a password, click **Sign up**.                                                                         | "Axiom answers questions about your own PDFs, and every answer shows where it came from. Each account sees only its own documents."                                |
| 0:15 | The empty workspace. Upload `policy-v1.pdf`. It shows as processing, then ready.                                                         | "The upload is checked, stored privately and queued. A worker reads it page by page, splits it into chunks and indexes them. Once it's ready, it can be searched." |
| 0:40 | Ask: **How many days of annual leave do employees get?** Point at the progress steps, then the answer: 15 days.                          | "While it works you see the steps: searching, then checking quotes. The answer says 15 days, with a citation."                                                     |
| 1:00 | Click the citation. The sources panel shows the document, version 1, the page and the passage.                                           | "This passage isn't the model's text. It's the matching span from the stored page, found when the model's quote was checked against it."                           |
| 1:15 | Click **Open original page**. The PDF opens at that page in a new tab. Close the tab.                                                    | "And this is the original file at that page, through a link that expires after five minutes."                                                                      |
| 1:30 | Ask: **What is the parental leave policy?** The reply: "I couldn't find that in your documents."                                         | "The policy doesn't cover parental leave, and Axiom says so instead of filling the gap."                                                                           |
| 1:50 | On the policy, click **Upload new version** and choose `policy-v2.pdf`. Wait until it's ready.                                           | "HR updated the policy. While the new version is processed, the document is left out of search, so nothing can be answered from the old text."                     |
| 2:10 | The first answer is now greyed out, with "The documents behind this answer have changed since." Click **Ask again**: 22 days, version 2. | "The earlier answer cited version 1, which is no longer active, so it's greyed out. Asked again, the answer comes from version 2 only."                            |
| 2:30 | Delete the document and confirm. Ask the leave question again: "I couldn't find that in your documents."                                 | "Deleting removes every version and its chunks at once, and the file shortly after. Ask again, and there's nothing left to answer from."                           |

## The decision I defend (about 60 seconds)

Stay on the app, or show `docs/architecture.md` section 6.

> "Axiom would rather say 'I can't find that' than guess. A wrong answer about a policy or a contract costs more than no answer, so every step that could produce a wrong answer is allowed to stop it instead.
>
> First, the relevance gate. If the closest passage is weak and no keyword matched, Axiom abstains without calling the model at all, so there's nothing to invent from.
>
> Second, quote verification. The model must back every claim with a quote, and each quote is checked against the stored page text on whole-word boundaries: '5 days' does not match inside '15 days', and every number in a quote must appear in the passage. If a quote fails, Axiom asks once more; if it fails again, it abstains rather than dropping the claim, because dropping part of an answer can change its meaning.
>
> Third, the release check. Just before the answer is shown, Axiom checks that every version it cites is still active. If the document was replaced or deleted while the model was answering, the answer is thrown away and you're asked to try again.
>
> The same rule fixed the worst problem I found. On blurred scans the vision model invented numbers: the same hotel limit came back as 140 in one run and 150 in another. One instruction, never guess and mark the page unreadable, took that to 20 refusals out of 20 illegible scans in my tests.
>
> The cost is real: sometimes Axiom will say it can't find something that is there. In the first eval run it refused one paraphrased question. I fixed that in the prompt rather than lowering the bar, and the second run answered all ten answerable questions and abstained on all four it should."

## If something goes wrong while recording

- **"I found related passages but couldn't verify an answer":** quote verification failed twice. That is the abstain path working; say so and ask again.
- **The new tab doesn't open:** allow pop-ups for the site. The app says this itself.
- **An upload fails:** the document shows the error with a retry. Retry once; if it fails again, cut and re-record that part.
