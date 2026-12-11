import type { StructuredTextItem } from "unpdf";

/** Larger than body text by this factor makes a heading. Bold same-size headings are missed. */
const HEADING_SCALE = 1.15;
const MAX_HEADING_CHARS = 120;
const MAX_HEADING_LEVEL = 4;
/** A line gap above this many font sizes starts a new paragraph. */
const PARAGRAPH_GAP = 1.6;

interface Line {
  text: string;
  fontSize: number;
  y: number;
}

/** Postgres text columns reject NUL; the other control characters are never content. */
export function cleanText(text: string): string {
  return text.replace(/(?![\n\t])[\p{Cc}\p{Cs}]/gu, "").trim();
}

/** Native text as Markdown, one string per page. Font sizes are compared across the document. */
export function toMarkdownPages(pages: StructuredTextItem[][]): string[] {
  const linesByPage = pages.map(toLines);
  const headingLevel = findHeadingLevels(linesByPage.flat());
  return linesByPage.map((lines) => cleanText(toMarkdown(lines, headingLevel)));
}

// Stream order, so columns stay apart; pdfjs marks where each line ends.
function toLines(items: StructuredTextItem[]): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  for (const item of items) {
    line ??= { text: "", fontSize: 0, y: item.y };
    line.text += item.str;
    if (item.str.trim()) line.fontSize = Math.max(line.fontSize, roundSize(item.fontSize));
    if (item.hasEOL) {
      lines.push(line);
      line = null;
    }
  }
  if (line) lines.push(line);
  return lines.filter(({ text }) => text.trim()).map((l) => ({ ...l, text: l.text.trim() }));
}

type HeadingLevel = (line: Line) => number | null;

/** The size most characters use is body text; each larger size, biggest first, is a level. */
function findHeadingLevels(lines: Line[]): HeadingLevel {
  const charsBySize = new Map<number, number>();
  for (const { fontSize, text } of lines) {
    charsBySize.set(fontSize, (charsBySize.get(fontSize) ?? 0) + text.length);
  }
  const bodySize = [...charsBySize].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const isHeading = ({ text, fontSize }: Line) =>
    fontSize >= bodySize * HEADING_SCALE && text.length <= MAX_HEADING_CHARS && /\p{L}/u.test(text);
  const sizes = [...new Set(lines.filter(isHeading).map((line) => line.fontSize))].toSorted(
    (a, b) => b - a,
  );
  return (line) =>
    isHeading(line) ? Math.min(sizes.indexOf(line.fontSize) + 1, MAX_HEADING_LEVEL) : null;
}

function toMarkdown(lines: Line[], headingLevel: HeadingLevel): string {
  let markdown = "";
  let previous: Line | null = null;
  for (const line of lines) {
    const level = headingLevel(line);
    const gap: number = previous ? previous.y - line.y : 0;
    // A negative gap is a jump back up the page: the next column.
    const isNewBlock: boolean = gap < 0 || gap > line.fontSize * PARAGRAPH_GAP;
    const continuesHeading =
      level !== null && !isNewBlock && previous !== null && headingLevel(previous) === level;

    if (continuesHeading) markdown += ` ${line.text}`;
    else if (level !== null) markdown += `\n\n${"#".repeat(level)} ${line.text}`;
    else if (isNewBlock || (previous && headingLevel(previous) !== null))
      markdown += `\n\n${line.text}`;
    else markdown += `\n${line.text}`;
    previous = line;
  }
  return markdown;
}

function roundSize(size: number): number {
  return Math.round(size * 2) / 2;
}
