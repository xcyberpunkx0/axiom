import type { ChatAnswer, Citation, GroundedAnswer } from "@axiom/contracts";

export interface Source {
  /** The id the model cites, e.g. "S1". */
  id: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  version: number;
  page: number;
  content: string;
  extractionMethod: Citation["extractionMethod"];
}

type AnsweredClaims = Extract<ChatAnswer, { status: "answered" }>["claims"];

export type Verification =
  | { ok: true; claims: AnsweredClaims; citations: Citation[] }
  // The reason names claims and sources only: it never repeats their text.
  | { ok: false; reason: string };

interface Token {
  text: string;
  start: number;
  end: number;
}

const DASH = "\\-\\u2010-\\u2015\\u2212\\uFE63\\uFF0D";
const INVISIBLE = "\\u00AD\\u200B-\\u200D\\u2060\\uFEFF";
const SPACE = "[ \\t\\u00A0\\u2009\\u202F]";
const WORD = `[\\p{L}\\p{M}\\p{N}${INVISIBLE}]+`;

// A number is one token with everything that changes its value: "5" must not be found inside
// "15", "1.5", "-5", "$5", "5%", "5-10", "5 000" or "12/5/2026".
const TOKEN = new RegExp(
  [
    // A sign, currency or leading decimal point, only directly before a digit.
    `(?:(?:(?<![\\p{L}\\p{N}%])[${DASH}+<>≤≥±]${SPACE}?(?=\\p{Sc}?\\.?\\p{Nd}))?`,
    `(?:\\p{Sc}${SPACE}?(?=\\.?\\p{Nd}))?(?:(?<![\\p{L}\\p{N}.])\\.(?=\\p{Nd}))?)`,
    WORD,
    `(?:`,
    // Inside a number: 1.5, 4,50,000, 5:30, 12/03/2026.
    `(?<=\\p{N})[.,:/](?=\\p{Nd})${WORD}`,
    // A range: 5-10, 5 – 10, $5-$10, 5%-10%.
    `|(?<=\\p{N})%?${SPACE}?[${DASH}]${SPACE}?\\p{Sc}?(?=\\p{Nd})${WORD}`,
    // Thousands separated by spaces: 10 500.
    `|(?<=(?<![\\p{N}.,])\\p{Nd}{1,3})${SPACE}(?=\\p{Nd}{3}(?!\\p{N}))${WORD}`,
    `|['’ʼ](?=[\\p{L}\\p{N}])${WORD}`,
    `)*`,
    // 5%, 500 €.
    `(?:(?<=\\p{N})${SPACE}?(?:[%‰]|\\p{Sc}(?!${SPACE}?\\p{Nd})))?`,
  ].join(""),
  "gu",
);

function normalize(text: string): string {
  // NFKC turns "5²" into "52", so tokens with such digits keep them.
  return (/\p{No}/u.test(text) ? text : text.normalize("NFKC"))
    .toLowerCase()
    .replace(new RegExp(`[${DASH}]`, "g"), "-")
    .replace(/[’ʼ]/g, "'")
    .replace(new RegExp(`[\\s${INVISIBLE}]`, "g"), "");
}

function tokenize(text: string): Token[] {
  return [...text.matchAll(TOKEN)]
    .map((match) => ({
      text: normalize(match[0]),
      start: match.index,
      end: match.index + match[0].length,
    }))
    .filter((token) => token.text !== "");
}

const words = (list: string) => new Set(list.split(/\s+/));

const NUMBER_WORDS = words(
  `zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen
   sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred
   thousand lakh crore million billion trillion dozen half percent`,
);
const SCALE_WORDS = words("hundred thousand lakh crore million billion trillion");

// ponytail: English only. In other languages the near-match below is held to digits and overlap.
const CRITICAL_WORDS = words(
  `no not never none nor neither without except unless cannot only
   january february march april may june july august september october november december
   monday tuesday wednesday thursday friday saturday sunday
   second seconds minute minutes hour hours day days week weeks month months year years
   daily weekly monthly quarterly yearly annually first third fourth fifth
   usd eur gbp inr jpy cny aud cad chf dollar dollars euro euros pound pounds rupee rupees rs
   before after above below under over more less least most minimum maximum
   must shall all any every either both`,
);

const isNumeric = (token: string) => /\p{N}/u.test(token) || NUMBER_WORDS.has(token);

/** Words a near match may not get wrong, because they change what the passage says. */
function isCritical(token: string): boolean {
  return isNumeric(token) || CRITICAL_WORDS.has(token) || token.endsWith("n't");
}

/** True for "five" in "twenty-five" or "5" in "5 million": the match would cut a number in two. */
function cutsNumber(content: string, tokens: Token[], from: number, to: number): boolean {
  const joined = (left: number, right: number) => {
    const a = tokens[left];
    const b = tokens[right];
    return (
      a !== undefined &&
      b !== undefined &&
      isNumeric(a.text) &&
      isNumeric(b.text) &&
      (NUMBER_WORDS.has(a.text) || NUMBER_WORDS.has(b.text)) &&
      new RegExp(`^[\\s${DASH}]*$`).test(content.slice(a.end, b.start))
    );
  };
  const first = tokens[from]?.text ?? "";
  const afterScale =
    isNumeric(first) &&
    tokens[from - 1]?.text === "and" &&
    SCALE_WORDS.has(tokens[from - 2]?.text ?? "");
  return afterScale || joined(from - 1, from) || joined(to - 1, to);
}

/** How many tokens of `a` appear in `b` in the same order (longest common subsequence). */
function commonInOrder(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const row = [0];
    b.forEach((y, j) => {
      row.push(x === y ? (previous[j] ?? 0) + 1 : Math.max(previous[j + 1] ?? 0, row[j] ?? 0));
    });
    previous = row;
  }
  return previous[b.length] ?? 0;
}

const MIN_OVERLAP = 0.85;
const MIN_FUZZY_TOKENS = 3;

/** The passage of `content` that the quote repeats, in the document's own words, or null. */
export function findQuote(quote: string, content: string): string | null {
  const wanted = tokenize(quote).map((token) => token.text);
  if (wanted.length === 0) return null;
  const critical = wanted.filter(isCritical).join(" ");
  const tokens = tokenize(content);
  const texts = tokens.map((token) => token.text);

  let best = { overlap: 0, passage: null as string | null };
  for (let from = 0; from + wanted.length <= tokens.length; from++) {
    const to = from + wanted.length;
    const first = tokens[from];
    const last = tokens[to - 1];
    if (!first || !last) break;
    const window = texts.slice(from, to);
    const exact = window.every((text, i) => text === wanted[i]);
    if (!exact) {
      if (wanted.length < MIN_FUZZY_TOKENS) continue;
      if (window.filter(isCritical).join(" ") !== critical) continue;
    }
    if (cutsNumber(content, tokens, from, to)) continue;
    const passage = content.slice(first.start, last.end);
    if (exact) return passage;
    const overlap = commonInOrder(wanted, window) / wanted.length;
    if (overlap >= MIN_OVERLAP && overlap > best.overlap) best = { overlap, passage };
  }
  return best.passage;
}

/** Every quote of every claim must be in the source it names. One that is not fails the answer. */
export function verifyAnswer(answer: GroundedAnswer, sources: Source[]): Verification {
  const problems: string[] = [];
  const citations: Citation[] = [];
  // The same passage of the same source is cited under one number.
  const seen = new Map<string, number>();

  const claims = answer.claims.map((claim, index) => {
    const numbers = new Set<number>();
    for (const { sourceId, quote } of claim.evidence) {
      const source = sources.find(({ id }) => id === sourceId);
      if (!source) {
        problems.push(`Claim ${index + 1} cites ${sourceId}, which is not one of the sources.`);
        continue;
      }
      const excerpt = findQuote(quote, source.content);
      if (excerpt === null) {
        problems.push(`Claim ${index + 1} has a quote that does not appear in ${sourceId}.`);
        continue;
      }
      const key = `${sourceId}\n${excerpt}`;
      let n = seen.get(key);
      if (n === undefined) {
        n = citations.length + 1;
        seen.set(key, n);
        citations.push({
          n,
          documentId: source.documentId,
          versionId: source.versionId,
          documentTitle: source.documentTitle,
          version: source.version,
          page: source.page,
          excerpt,
          extractionMethod: source.extractionMethod,
        });
      }
      numbers.add(n);
    }
    return { text: claim.text, citations: [...numbers] };
  });

  return problems.length > 0
    ? { ok: false, reason: problems.join(" ") }
    : { ok: true, claims, citations };
}
