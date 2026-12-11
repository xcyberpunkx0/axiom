// Pure scoring for `pnpm eval`: no I/O, so the rules are unit-tested in score.test.ts.
import type { ChatAnswer } from "@axiom/contracts";

export type Expect =
  | { abstain: true; noForeignHits?: boolean }
  | {
      document: string;
      page?: number;
      contains: string[];
      notContains?: string[];
      version?: number;
    };

export interface EvalCase {
  id: number;
  kind: string;
  phase: 1 | 2 | 3;
  user: "a" | "b";
  question: string;
  expect: Expect;
}

export interface Hit {
  documentId: string;
  page: number;
  similarity: number | null;
  keywordScore: number | null;
}

export interface Observed {
  answer: ChatAnswer;
  hits: Hit[];
  attempts?: number;
}

/** docs: fixture name → document id; otherUserDocs: documents the asker must never retrieve. */
export interface Ids {
  docs: Record<string, string>;
  otherUserDocs: string[];
}

export interface CaseResult {
  id: number;
  kind: string;
  answerable: boolean;
  abstained: boolean;
  pass: boolean;
  hitRank: number | null;
  hitAt8: boolean;
  bestSimilarity: number | null;
  keywordHit: boolean;
  attempts: number;
  /** The abstain reason, or which check an answer failed. */
  reason: string;
}

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");

export function judge(evalCase: EvalCase, observed: Observed, ids: Ids): CaseResult {
  const { answer, hits } = observed;
  const { expect } = evalCase;
  const similarities = hits.flatMap((h) => (h.similarity === null ? [] : [h.similarity]));
  const abstained = answer.status === "insufficient_evidence";
  const base = {
    id: evalCase.id,
    kind: evalCase.kind,
    abstained,
    bestSimilarity: similarities.length > 0 ? Math.max(...similarities) : null,
    keywordHit: hits.some((h) => h.keywordScore !== null),
    attempts: observed.attempts ?? 0,
  };

  if ("abstain" in expect) {
    const leaked =
      expect.noForeignHits && hits.some((h) => ids.otherUserDocs.includes(h.documentId));
    const reason = leaked
      ? "retrieved another user's document"
      : abstained
        ? answer.reason
        : "answered";
    return {
      ...base,
      answerable: false,
      pass: abstained && !leaked,
      hitRank: null,
      hitAt8: false,
      reason,
    };
  }

  const documentId = ids.docs[expect.document];
  const rank = hits.findIndex(
    (h) => h.documentId === documentId && (expect.page === undefined || h.page === expect.page),
  );
  const hitRank = rank === -1 ? null : rank + 1;
  const scored = { ...base, answerable: true, hitRank, hitAt8: hitRank !== null && hitRank <= 8 };
  if (answer.status === "insufficient_evidence")
    return { ...scored, pass: false, reason: answer.reason };

  const text = squash(answer.claims.map((c) => c.text).join(" "));
  const cited = answer.citations.filter((c) => c.documentId === documentId);
  const failed = [
    ...expect.contains.filter((s) => !text.includes(squash(s))).map((s) => `missing "${s}"`),
    ...(expect.notContains ?? []).filter((s) => text.includes(squash(s))).map((s) => `said "${s}"`),
    ...(cited.length === 0 ? ["did not cite the document"] : []),
    ...(expect.page !== undefined && !cited.some((c) => c.page === expect.page)
      ? ["wrong page"]
      : []),
    ...(expect.version !== undefined && cited.some((c) => c.version !== expect.version)
      ? ["cited another version"]
      : []),
  ];
  return { ...scored, pass: failed.length === 0, reason: failed.join("; ") };
}

interface Ratio {
  count: number;
  of: number;
}
const ratio = (results: CaseResult[], test: (r: CaseResult) => boolean): Ratio => ({
  count: results.filter(test).length,
  of: results.length,
});

export function summarize(results: CaseResult[]) {
  const answerable = results.filter((r) => r.answerable);
  const unanswerable = results.filter((r) => !r.answerable);
  return {
    passed: ratio(results, (r) => r.pass),
    hitAt8: ratio(answerable, (r) => r.hitAt8),
    abstention: ratio(unanswerable, (r) => r.abstained),
    falseRefusals: ratio(answerable, (r) => r.abstained),
    correct: ratio(answerable, (r) => r.pass),
    retried: ratio(results, (r) => r.attempts === 2),
    verificationFailed: ratio(results, (r) => r.reason === "verification_failed"),
  };
}

/** Mirrors the gate in chat-service: a keyword hit always passes; otherwise similarity must reach the floor. */
const gated = (r: CaseResult, floor: number) =>
  !r.keywordHit && (r.bestSimilarity === null || r.bestSimilarity < floor);

export interface SweepRow {
  floor: number;
  refusedAnswerable: number;
  refusedUnanswerable: number;
}

export function sweep(results: CaseResult[], floors: number[]): SweepRow[] {
  return floors.map((floor) => ({
    floor,
    refusedAnswerable: results.filter((r) => r.answerable && gated(r, floor)).length,
    refusedUnanswerable: results.filter((r) => !r.answerable && gated(r, floor)).length,
  }));
}

const MARGIN = 0.05;

export function chooseFloor(results: CaseResult[], floors: number[]) {
  const safe = sweep(results, floors).filter((row) => row.refusedAnswerable === 0);
  if (safe.length === 0) return null;
  const highestSafe = Math.max(...safe.map((row) => row.floor));
  return { highestSafe, chosen: Math.round((highestSafe - MARGIN) * 100) / 100 };
}

const fmt = (n: number | null) => (n === null ? "–" : n.toFixed(3));
const pct = ({ count, of }: Ratio) =>
  `${count}/${of}${of > 0 ? ` (${Math.round((count / of) * 100)}%)` : ""}`;

export function renderBlock(run: {
  date: string;
  models: string;
  floor: number;
  results: CaseResult[];
  floors: number[];
}): string {
  const s = summarize(run.results);
  const choice = chooseFloor(run.results, run.floors);
  return [
    `### Run at RELEVANCE_FLOOR=${run.floor.toFixed(2)} (${run.date})`,
    "",
    `Models: ${run.models}. ${run.results.length} cases, real OpenAI calls, dev Supabase project.`,
    "",
    "| Metric | Result |",
    "| --- | --- |",
    `| Cases passed | ${pct(s.passed)} |`,
    `| hit@8 (answerable) | ${pct(s.hitAt8)} |`,
    `| Abstention accuracy (should abstain) | ${pct(s.abstention)} |`,
    `| False refusals (answerable but abstained) | ${pct(s.falseRefusals)} |`,
    `| Answer correctness (answerable) | ${pct(s.correct)} |`,
    `| First answer failed verification (attempts = 2) | ${pct(s.retried)} |`,
    `| Ended as verification_failed | ${pct(s.verificationFailed)} |`,
    "",
    "| # | Kind | Pass | Best similarity | Keyword hit | Hit rank | Attempts | Reason |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...run.results.map(
      (r) =>
        `| ${r.id} | ${r.kind} | ${r.pass ? "yes" : "**no**"} | ${fmt(r.bestSimilarity)} | ` +
        `${r.keywordHit ? "yes" : "no"} | ${r.hitRank ?? "–"} | ${r.attempts} | ${r.reason || "–"} |`,
    ),
    "",
    "Floor sweep (what each floor would have refused without calling the model):",
    "",
    "| Floor | Answerable refused | Should-abstain refused |",
    "| --- | --- | --- |",
    ...sweep(run.results, run.floors).map(
      (row) =>
        `| ${row.floor.toFixed(2)} | ${row.refusedAnswerable} | ${row.refusedUnanswerable} |`,
    ),
    "",
    choice
      ? `Highest floor that refuses no answerable case: ${choice.highestSafe.toFixed(2)}; with the 0.05 margin: ${choice.chosen.toFixed(2)}.`
      : "Every floor in the sweep refuses an answerable case.",
  ].join("\n");
}

/** Replaces this floor's block, or adds it after the last block (else before the first `## ` section). */
export function upsertBlock(doc: string, floor: number, body: string): string {
  const open = `<!-- eval floor=${floor.toFixed(2)} -->`;
  const close = "<!-- /eval -->";
  const block = `${open}\n\n${body}\n\n${close}`;
  const start = doc.indexOf(open);
  if (start !== -1) {
    const end = doc.indexOf(close, start) + close.length;
    return doc.slice(0, start) + block + doc.slice(end);
  }
  const lastClose = doc.lastIndexOf(close);
  if (lastClose !== -1) {
    const at = lastClose + close.length;
    return `${doc.slice(0, at)}\n\n${block}${doc.slice(at)}`;
  }
  const section = doc.search(/^## /m);
  if (section === -1) return `${doc.trimEnd()}\n\n${block}\n`;
  return `${doc.slice(0, section)}${block}\n\n${doc.slice(section)}`;
}
