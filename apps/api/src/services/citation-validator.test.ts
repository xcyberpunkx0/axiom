import type { GroundedAnswer } from "@axiom/contracts";
import { describe, expect, it } from "vitest";
import { findQuote, type Source, verifyAnswer } from "./citation-validator";

describe("numbers are whole tokens", () => {
  it.each([
    // [quote, chunk]
    ["5 days", "Refunds take 15 days."],
    ["within 30 days", "Pay within 45 days."],
    ["30 days", "45 days"],
    ["48271", "Contract 482711"],
    ["48271", "Contract 148271"],
    ["5 days", "Wait 1.5 days."],
    ["5 days", "Wait .5 days."],
    ["5 days", "An offset of -5 days."],
    ["5 days", "An offset of −5 days."],
    ["10 days", "Allow 5-10 days."],
    ["10 days", "Allow 5 – 10 days."],
    ["50,000", "A fee of ₹4,50,000."],
    ["500 units", "We made 10 500 units."],
    ["$500", "It costs €500."],
    ["500", "It costs $500."],
    ["500", "It costs 500 €."],
    ["rate is 5", "The rate is 5%."],
    ["5 m", "An area of 5² m"],
    ["5 days", "Wait 1​5 days."],
    ["five days", "Wait twenty-five days."],
    ["five days", "Wait twenty five days."],
    ["costs 5", "It costs 5 million."],
    ["due on 12/03/2026", "Payment is due on 03/12/2026."],
    ["at 5:30", "Opens at 15:30"],
  ])("%j does not match %j", (quote, chunk) => {
    expect(findQuote(quote, chunk)).toBeNull();
  });

  it.each([
    ["15 days", "Refunds take 15 days."],
    ["₹4,50,000", "A fee of ₹4,50,000."],
    ["5-10 days", "Allow 5–10 days."],
    ["$500", "It costs $500."],
    ["5%", "The rate is 5%."],
    ["Clause 14.2", "See Clause 14.2."],
    ["twenty five days", "Wait twenty-five days."],
    ["5-day week", "A 5-day week."],
  ])("%j matches %j", (quote, chunk) => {
    expect(findQuote(quote, chunk)).not.toBeNull();
  });
});

describe("a quote that is nearly right", () => {
  const sentence =
    "Employees in March may not carry over more than three days of unused leave each year";

  it("may differ by one ordinary word, and the original is returned", () => {
    expect(findQuote(sentence.replace("unused", "remaining"), `Intro. ${sentence}. End.`)).toBe(
      sentence,
    );
  });

  it.each([
    ["a month", sentence.replace("March", "April")],
    ["a number word", sentence.replace("three", "four")],
    ["a dropped negation", sentence.replace("not ", "")],
    ["an added negation", sentence.replace("each", "never")],
    ["too many words", sentence.replace("Employees", "Staff").replace("unused leave", "paid time")],
  ])("is rejected for %s", (_, quote) => {
    expect(findQuote(quote, sentence)).toBeNull();
  });

  it("is rejected when its number is elsewhere in the chunk but not in the passage", () => {
    expect(
      findQuote(
        "Annual leave is 30 days for all staff",
        "Sick leave is 30 days. Annual leave is 45 days for all staff.",
      ),
    ).toBeNull();
  });

  it("is rejected when two numbers are swapped", () => {
    expect(
      findQuote(
        "Permanent staff get 15 days and temporary staff get 30 days of paid leave every year",
        "Permanent staff get 30 days and temporary staff get 15 days of paid leave every year",
      ),
    ).toBeNull();
  });

  it("is rejected when names swap places around the same numbers", () => {
    expect(
      findQuote(
        "30 days for managers and 45 days for staff",
        "30 days for staff and 45 days for managers",
      ),
    ).toBeNull();
  });

  it("is rejected under three words", () => {
    expect(findQuote("annual holiday", "annual leave")).toBeNull();
  });
});

describe("presentation does not matter", () => {
  it.each([
    ["letter case", "ANNUAL LEAVE is 30 days", "Annual leave is 30 days"],
    ["smart quotes", `the employee's "base" pay`, "the employee’s “base” pay"],
    ["accents composed differently", "the café policy", "the café policy"],
    ["line breaks", "annual leave is 30 days", "annual leave\nis  30 days"],
    ["bold", "annual leave is 30 days", "annual leave is **30 days"],
    ["table pipes", "Plan: Pro, Price: $500", "Plan: Pro | Price: $500"],
  ])("ignores %s and returns the original", (_, quote, original) => {
    expect(findQuote(quote, `Before. ${original} after.`)).toBe(original);
  });

  it("returns the first of two matches", () => {
    expect(findQuote("pro plan", "Pro plan. PRO PLAN.")).toBe("Pro plan");
  });
});

it.each(["", "   ", "...", "| --- |"])("rejects the empty quote %j", (quote) => {
  expect(findQuote(quote, "Some text | --- | here...")).toBeNull();
});

it("rejects a quote longer than the chunk", () => {
  expect(findQuote("annual leave is 30 days", "annual leave")).toBeNull();
});

function source(id: string, content: string): Source {
  return {
    id,
    documentId: "00000000-0000-4000-8000-000000000001",
    versionId: "00000000-0000-4000-8000-000000000002",
    documentTitle: "Handbook",
    version: 2,
    page: 12,
    content,
    extractionMethod: "native",
  };
}

function answer(...claims: [text: string, ...evidence: [string, string][]][]): GroundedAnswer {
  return {
    status: "answered",
    claims: claims.map(([text, ...evidence]) => ({
      text,
      evidence: evidence.map(([sourceId, quote]) => ({ sourceId, quote })),
    })),
  };
}

describe("verifyAnswer", () => {
  const sources = [
    source("S1", "Annual leave is 30 days."),
    source("S2", "Sick leave is 10 days. Annual leave is 30 days."),
  ];

  it("numbers citations in order and shares one for the same passage", () => {
    const result = verifyAnswer(
      answer(
        ["First", ["S2", "sick leave is 10 days"], ["S1", "annual leave is 30 days"]],
        ["Second", ["S1", "Annual leave is 30 days"], ["S1", "ANNUAL LEAVE is 30 days"]],
      ),
      sources,
    );
    expect(result).toMatchObject({
      ok: true,
      claims: [
        { text: "First", citations: [1, 2] },
        { text: "Second", citations: [2] },
      ],
    });
    expect(result.ok && result.citations).toEqual([
      expect.objectContaining({ n: 1, excerpt: "Sick leave is 10 days" }),
      {
        n: 2,
        documentId: "00000000-0000-4000-8000-000000000001",
        versionId: "00000000-0000-4000-8000-000000000002",
        documentTitle: "Handbook",
        version: 2,
        page: 12,
        excerpt: "Annual leave is 30 days",
        extractionMethod: "native",
      },
    ]);
  });

  it("fails as a whole when one quote of one claim is wrong", () => {
    const result = verifyAnswer(
      answer(
        ["Good", ["S1", "annual leave is 30 days"]],
        ["Bad", ["S1", "annual leave is 30 days"], ["S1", "SECRETWORD is 45 days"]],
      ),
      sources,
    );
    expect(result.ok).toBe(false);
    // The reason goes into a prompt and must be safe to log.
    expect(!result.ok && result.reason).toContain("Claim 2");
    expect(JSON.stringify(result)).not.toContain("SECRETWORD");
  });

  it("fails for a quote that is only in another source", () => {
    expect(verifyAnswer(answer(["x", ["S1", "sick leave is 10 days"]]), sources).ok).toBe(false);
  });

  it("fails for a source that was not given", () => {
    const result = verifyAnswer(answer(["x", ["S9", "annual leave is 30 days"]]), sources);
    expect(!result.ok && result.reason).toContain("S9");
  });
});
