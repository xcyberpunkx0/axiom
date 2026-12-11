import { describe, expect, it } from "vitest";
import {
  chooseFloor,
  judge,
  summarize,
  sweep,
  upsertBlock,
  type CaseResult,
  type EvalCase,
} from "./score";

const DOC = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const VERSION = "33333333-3333-4333-8333-333333333333";

const answerable: EvalCase = {
  id: 1,
  kind: "direct",
  phase: 1,
  user: "a",
  question: "q",
  expect: { document: "policy", page: 1, contains: ["30 days"] },
};
const unanswerable: EvalCase = { ...answerable, id: 2, expect: { abstain: true } };

const hit = (documentId: string, page: number, similarity: number | null = 0.5) => ({
  documentId,
  page,
  similarity,
  keywordScore: null,
});
const answered = (text: string, version = 1) => ({
  status: "answered" as const,
  claims: [{ text, citations: [1] }],
  citations: [
    {
      n: 1,
      documentId: DOC,
      versionId: VERSION,
      documentTitle: "policy",
      version,
      page: 1,
      excerpt: text,
      extractionMethod: "native" as const,
    },
  ],
  workspaceRevision: 1,
});
const abstained = {
  status: "insufficient_evidence" as const,
  reason: "no_relevant_sources" as const,
  message: "m",
  workspaceRevision: 1,
};
const ids = { docs: { policy: DOC }, otherUserDocs: [OTHER] };

describe("judge", () => {
  it("counts a hit at rank 8 and not at rank 9", () => {
    const filler = Array.from({ length: 7 }, () => hit(OTHER, 1));
    const at8 = judge(
      answerable,
      { answer: answered("30 days"), hits: [...filler, hit(DOC, 1)] },
      ids,
    );
    const at9 = judge(
      answerable,
      { answer: answered("30 days"), hits: [...filler, hit(OTHER, 1), hit(DOC, 1)] },
      ids,
    );
    expect(at8.hitRank).toBe(8);
    expect(at8.hitAt8).toBe(true);
    expect(at9.hitAt8).toBe(false);
  });

  it("matches expected text ignoring case and spaces", () => {
    const result = judge(answerable, { answer: answered("Notice is 30 Days."), hits: [] }, ids);
    expect(result.pass).toBe(true);
  });

  it("fails an answer that cites the wrong version or says what it must not", () => {
    const versioned: EvalCase = {
      ...answerable,
      expect: { document: "policy", contains: ["22"], notContains: ["15"], version: 2 },
    };
    expect(judge(versioned, { answer: answered("22 days", 1), hits: [] }, ids).pass).toBe(false);
    expect(judge(versioned, { answer: answered("22, was 15", 2), hits: [] }, ids).pass).toBe(false);
    expect(judge(versioned, { answer: answered("22 days", 2), hits: [] }, ids).pass).toBe(true);
  });

  it("fails an abstention that retrieved another user's document", () => {
    const isolated: EvalCase = { ...unanswerable, expect: { abstain: true, noForeignHits: true } };
    const leaked = judge(isolated, { answer: abstained, hits: [hit(OTHER, 1)] }, ids);
    expect(leaked.pass).toBe(false);
    expect(judge(isolated, { answer: abstained, hits: [] }, ids).pass).toBe(true);
  });

  it("records the best similarity and whether keyword search matched", () => {
    const hits = [hit(DOC, 1, 0.41), { ...hit(DOC, 1, null), keywordScore: 0.2 }];
    const result = judge(answerable, { answer: answered("30 days"), hits }, ids);
    expect(result.bestSimilarity).toBe(0.41);
    expect(result.keywordHit).toBe(true);
  });
});

const result = (over: Partial<CaseResult>): CaseResult => ({
  id: 1,
  kind: "direct",
  answerable: true,
  abstained: false,
  pass: true,
  hitRank: 1,
  hitAt8: true,
  bestSimilarity: 0.5,
  keywordHit: false,
  attempts: 1,
  reason: "",
  ...over,
});

describe("summarize", () => {
  it("counts an abstained answerable case as a false refusal", () => {
    const summary = summarize([
      result({ abstained: true, pass: false }),
      result({ id: 2, answerable: false, abstained: true, hitRank: null, hitAt8: false }),
    ]);
    expect(summary.falseRefusals).toEqual({ count: 1, of: 1 });
    expect(summary.abstention).toEqual({ count: 1, of: 1 });
  });
});

describe("sweep and chooseFloor", () => {
  const floors = [0.2, 0.3, 0.4, 0.5];
  const results = [
    result({ bestSimilarity: 0.45 }),
    // A keyword hit always passes the gate, whatever its similarity.
    result({ id: 2, bestSimilarity: 0.1, keywordHit: true }),
    result({ id: 3, answerable: false, abstained: true, bestSimilarity: 0.25 }),
  ];

  it("counts what each floor would have refused without calling the model", () => {
    expect(sweep(results, floors)).toEqual([
      { floor: 0.2, refusedAnswerable: 0, refusedUnanswerable: 0 },
      { floor: 0.3, refusedAnswerable: 0, refusedUnanswerable: 1 },
      { floor: 0.4, refusedAnswerable: 0, refusedUnanswerable: 1 },
      { floor: 0.5, refusedAnswerable: 1, refusedUnanswerable: 1 },
    ]);
  });

  it("takes the highest floor that refuses no answerable case, less a 0.05 margin", () => {
    expect(chooseFloor(results, floors)).toEqual({ highestSafe: 0.4, chosen: 0.35 });
    expect(chooseFloor([result({ bestSimilarity: 0.1 })], floors)).toBeNull();
  });
});

describe("upsertBlock", () => {
  it("replaces the block for the same floor and keeps everything else", () => {
    const doc = "# Evaluation\n\n## Reading scanned pages\n\nkept\n";
    const once = upsertBlock(doc, 0.3, "first");
    const other = upsertBlock(once, 0.45, "other");
    const again = upsertBlock(other, 0.3, "second");
    expect(again).toContain("second");
    expect(again).not.toContain("first");
    expect(again).toContain("other");
    expect(again).toContain("## Reading scanned pages\n\nkept\n");
    expect(again.indexOf("second")).toBeLessThan(again.indexOf("## Reading scanned pages"));
  });
});
