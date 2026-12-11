import type { StructuredTextItem } from "unpdf";

// Every threshold here is a heuristic. A wrong "yes" costs one model call; a
// wrong "no" loses a table or a scan, so doubtful pages go to vision.
export const MIN_NATIVE_CHARS = 200;
const LARGE_IMAGE_SHARE = 0.25;
const BACKGROUND_SHARE = 0.95;
const BACKGROUND_MIN_CHARS = 300;

export interface PageImage {
  /** The PDF object behind the image: the same on every page that reuses it. */
  id: string | null;
  /** Drawn area divided by page area. */
  share: number;
}

export interface PageSignals {
  nativeChars: number;
  tableLike: boolean;
  images: PageImage[];
}

/** Should a model transcribe this page, rather than trusting its text layer? */
export function needsVision(page: PageSignals, letterheads: Set<string>): boolean {
  return page.nativeChars < MIN_NATIVE_CHARS || page.tableLike || hasLargeImage(page, letterheads);
}

/** Is enough of the page an image that its text layer cannot be the whole of it? */
export function hasLargeImage(
  page: Pick<PageSignals, "nativeChars" | "images">,
  letterheads: Set<string>,
): boolean {
  // Summed, because PDF writers often slice one figure into strips.
  const share = page.images
    .filter((image) => image.id === null || !letterheads.has(image.id))
    .filter((image) => !(image.share > BACKGROUND_SHARE && page.nativeChars > BACKGROUND_MIN_CHARS))
    .reduce((sum, image) => sum + image.share, 0);
  return share > LARGE_IMAGE_SHARE;
}

/** Ids of images repeated on more than half of the document's pages. */
export function findLetterheads(imagesByPage: PageImage[][], pageCount: number): Set<string> {
  const pagesWith = new Map<string, number>();
  for (const images of imagesByPage) {
    for (const id of new Set(images.map((image) => image.id))) {
      if (id !== null) pagesWith.set(id, (pagesWith.get(id) ?? 0) + 1);
    }
  }
  // At least two pages: the only image of a one-page document is not a repeat.
  return new Set(
    [...pagesWith].filter(([, count]) => count >= 2 && count > pageCount / 2).map(([id]) => id),
  );
}

const LIST_MARKER = /^([•◦▪‣·*–-]|\(?\w{1,3}[.)]|\d+(\.\d+)+)$/;
const MIN_TABLE_ROWS = 3;
// Longer "cells" are the lines of a multi-column text layout.
const MAX_MEAN_CELL_CHARS = 30;

/** Do several lines consist of short texts separated by wide gaps? */
export function isTableLike(items: StructuredTextItem[]): boolean {
  return toRows(items).filter((row) => isTableRow(toCells(row))).length >= MIN_TABLE_ROWS;
}

function isTableRow(cells: string[]): boolean {
  if (cells[0] && LIST_MARKER.test(cells[0])) return isTableRow(cells.slice(1));
  const chars = cells.reduce((sum, cell) => sum + cell.length, 0);
  if (chars / cells.length > MAX_MEAN_CELL_CHARS) return false;
  return cells.length >= 3 || (cells.length === 2 && cells.some((cell) => /\d/.test(cell)));
}

// By position, not stream order: some writers emit a table column by column.
function toRows(items: StructuredTextItem[]): StructuredTextItem[][] {
  const rows: StructuredTextItem[][] = [];
  for (const item of items.filter((i) => i.str.trim()).toSorted((a, b) => b.y - a.y)) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row && first && first.y - item.y < item.fontSize / 2) row.push(item);
    else rows.push([item]);
  }
  return rows;
}

function toCells(row: StructuredTextItem[]): string[] {
  const cells: string[] = [];
  let end = -Infinity;
  for (const item of row.toSorted((a, b) => a.x - b.x)) {
    if (item.x - end > item.fontSize * 1.5) cells.push(item.str.trim());
    else cells.push(`${cells.pop() ?? ""}${item.str}`.trim());
    end = Math.max(end, item.x + item.width);
  }
  return cells;
}
