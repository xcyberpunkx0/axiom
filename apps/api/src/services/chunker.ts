import type { ExtractionMethod } from "@axiom/contracts";
import type { ParsedPage } from "../infrastructure/document-parser";

// ponytail: an estimate that fits English. Other scripts use 1-2 tokens per character: their prose
// still fits the embedding model's 8,191 tokens, but a very long table row might not. Use a real
// tokenizer if such documents turn up.
const CHARS_PER_TOKEN = 4;
const PROSE_CHARS = 500 * CHARS_PER_TOKEN;
const OVERLAP_CHARS = 80 * CHARS_PER_TOKEN;
const TABLE_CHARS = 1_000 * CHARS_PER_TOKEN;
/** A longer row is cut after all: the embedding model could reject it, failing the document. */
const MAX_ROW_CHARS = 2_000 * CHARS_PER_TOKEN;

const HEADING = /^(#{1,6})\s+(\S.{0,199})$/;
/** Where a paragraph, list item or stray table row starts. */
const LINE_START = /(?=\S)(?<=\n[ \t]*\n\s*)|(?=[-*•]\s|\d{1,3}[.)]\s|\|)(?<=\n[ \t]*)/u;
/** "4." alone ends no sentence, and neither does a full stop before a small letter ("e.g. this"). */
const SENTENCE_START = /(?=[^\s\p{Ll}])(?<=(?<!(?:^|\s)\d{1,3})[.!?]["'”’)\]]*\s+|[。！？])/u;

export interface Chunk {
  chunkIndex: number;
  pageStart: number;
  pageEnd: number;
  sectionPath: string[];
  /** Page text, except that table rows read "Header: value | Header: value". Quotes match this. */
  content: string;
  /** Content with its breadcrumb, for search only. */
  embeddingText: string;
  containsTable: boolean;
  extractionMethod: ExtractionMethod;
  tokenCount: number;
}

interface Heading {
  level: number;
  text: string;
}

/** Table rows, or text when there are none. */
interface Block {
  text: string;
  rows: string[];
}

interface Section {
  path: Heading[];
  blocks: Block[];
}

/** Splits a document into chunks of one page and one section each, so a citation has one page. */
export function chunkDocument(title: string, pages: ParsedPage[]): Chunk[] {
  const chunks: Chunk[] = [];
  let path: Heading[] = [];
  let previousPage = 0;
  for (const { pageNumber, markdown, extractionMethod } of pages) {
    // A missing page may have held a heading: no section beats the wrong one.
    if (pageNumber !== previousPage + 1) path = [];
    previousPage = pageNumber;

    for (const section of toSections(markdown, path)) {
      path = section.path;
      const sectionPath = path.map((heading) => heading.text);
      for (const { content, containsTable } of chunkSection(section.blocks)) {
        const breadcrumb = [`Document: ${title}`, ...sectionPath, `Page ${pageNumber}`].join(" > ");
        chunks.push({
          chunkIndex: chunks.length,
          pageStart: pageNumber,
          pageEnd: pageNumber,
          sectionPath,
          content,
          embeddingText: `${breadcrumb}\n${content}`,
          containsTable,
          extractionMethod,
          tokenCount: Math.ceil(content.length / CHARS_PER_TOKEN),
        });
      }
    }
  }
  return chunks;
}

/** A page's sections. Text before its first heading continues the previous page's section. */
function toSections(markdown: string, inheritedPath: Heading[]): Section[] {
  let section: Section = { path: inheritedPath, blocks: [] };
  const sections = [section];
  let hasBody = false;

  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const text = heading[2]?.trim() ?? "";
      const path = [...section.path.filter((parent) => parent.level < level), { level, text }];
      // A heading with nothing under it stays with the next one, so its text is not lost.
      if (hasBody) {
        section = { path, blocks: [] };
        sections.push(section);
      } else {
        section.path = path;
      }
      addText(section, `\n\n${text}\n\n`);
      hasBody = false;
    } else if (line.includes("|") && isDelimiterRow(lines[i + 1])) {
      const header = toCells(line);
      const rows: string[] = [];
      i++;
      while (lines[i + 1]?.includes("|")) rows.push(toRow(header, toCells(lines[++i] ?? "")));
      const filled = rows.filter((row) => row !== "");
      // Without rows, the header is all there is.
      section.blocks.push({ text: "", rows: filled.length ? filled : [toRow([], header)] });
      hasBody = true;
    } else {
      addText(section, `${line}\n`);
      if (line.trim()) hasBody = true;
    }
  }
  return sections;
}

function addText(section: Section, text: string): void {
  const last = section.blocks.at(-1);
  if (last && last.rows.length === 0) last.text += text;
  else section.blocks.push({ text, rows: [] });
}

function isDelimiterRow(line: string | undefined): boolean {
  return !!line?.includes("|") && toCells(line).every((cell) => /^:?-+:?$/.test(cell));
}

function toCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) =>
      cell
        .replaceAll("\\|", "|")
        .replace(/\s*<br\s*\/?>\s*/gi, " ")
        .trim(),
    );
}

/** Empty cells are left out; a cell without a header keeps its value. */
function toRow(header: string[], cells: string[]): string {
  return cells
    .map((value, column) => (value && header[column] ? `${header[column]}: ${value}` : value))
    .filter((cell) => cell !== "")
    .join(" | ");
}

function chunkSection(blocks: Block[]): Pick<Chunk, "content" | "containsTable">[] {
  const chunks: Pick<Chunk, "content" | "containsTable">[] = [];
  for (const { text, rows } of blocks) {
    if (rows.length === 0) {
      const prose = pack(
        toPieces(text.trim().replace(/\n\s*\n/g, "\n\n")),
        PROSE_CHARS,
        OVERLAP_CHARS,
      );
      chunks.push(...prose.map((pieces) => ({ content: pieces.join(""), containsTable: false })));
      continue;
    }
    // Every part of a table opens with the text that leads into it: the heading and caption say
    // what the values mean. It is never another table, which would have taken in this one's rows.
    const lead = chunks.at(-1)?.content ?? "";
    const caption = lastPieces(toPieces(lead), OVERLAP_CHARS).join("");
    if (caption && caption === lead) chunks.pop();

    const wholeRows = rows.flatMap((row) => (row.length > MAX_ROW_CHARS ? cut(row) : [row]));
    for (const part of pack(wholeRows, TABLE_CHARS, 0)) {
      const content = [caption.trim(), part.join("\n")].filter(Boolean).join("\n\n");
      chunks.push({ content, containsTable: true });
    }
  }
  return chunks
    .map((chunk) => ({ ...chunk, content: chunk.content.trim() }))
    .filter((chunk) => chunk.content !== "");
}

/** Fills groups up to the limit, each starting with the end of the one before it. */
function pack(pieces: string[], limit: number, overlap: number): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const piece of pieces) {
    if (group.length > 0 && totalLength(group) + piece.length > limit) {
      groups.push(group);
      group = lastPieces(group, Math.min(overlap, limit - piece.length));
    }
    group.push(piece);
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** Whole pieces only: half a sentence can say the opposite ("[not] eligible for leave"). */
function lastPieces(pieces: string[], limit: number): string[] {
  let start = pieces.length;
  while (start > 0 && totalLength(pieces.slice(start - 1)) <= limit) start--;
  return pieces.slice(start);
}

function totalLength(pieces: string[]): number {
  return pieces.reduce((total, piece) => total + piece.length, 0);
}

/** Sentences, paragraphs and list items. Joined together they are the text again. */
function toPieces(text: string): string[] {
  return text
    .split(LINE_START)
    .flatMap((piece) => (piece.startsWith("|") ? [piece] : piece.split(SENTENCE_START)))
    .flatMap((piece) => (piece.length > PROSE_CHARS ? cut(piece) : [piece]));
}

/** For text without a usable break: between words, or anywhere if there are none. */
function cut(text: string): string[] {
  return (
    text.match(new RegExp(`.{1,${OVERLAP_CHARS}}(?!\\S)\\s*|.{1,${OVERLAP_CHARS}}`, "gsu")) ?? []
  );
}
