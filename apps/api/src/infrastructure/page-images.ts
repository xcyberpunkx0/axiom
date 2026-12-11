import { getResolvedPDFJS, registerImageDecoders } from "unpdf";
import type { PDFPageProxy } from "unpdf/pdfjs";
import type { PageImage } from "./needs-vision";

// Without these, fax and JPEG 2000 scans have no PDF reference to recognise repeats by.
registerImageDecoders();

/**
 * The images a page draws and how much of the page each covers. Every transform
 * scales areas by the determinant of its matrix, so a running product of
 * determinants is enough: no positions needed, and rotation costs nothing.
 *
 * Decodes the images (about 0.7 s for a 300 dpi scan), so call it only when needed.
 * ponytail: ignores clipping and images inside tiling patterns.
 */
export async function readPageImages(page: PDFPageProxy): Promise<PageImage[]> {
  const { OPS } = await getResolvedPDFJS();
  const { fnArray, argsArray } = await page.getOperatorList();
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
  const pageArea = Math.abs((x1 - x0) * (y1 - y0));
  if (pageArea === 0) return [];

  const images: PageImage[] = [];
  const saved: number[] = [];
  let scale = 1;

  for (const [i, op] of fnArray.entries()) {
    // pdfjs types every operator's arguments as any; unknown forces the checks below.
    const args = (argsArray[i] ?? []) as unknown[];
    switch (op) {
      case OPS.save:
        saved.push(scale);
        break;
      case OPS.paintFormXObjectBegin:
        saved.push(scale);
        scale *= areaScale(args[0]);
        break;
      case OPS.beginAnnotation:
        saved.push(scale);
        scale = areaScale(args[2]) * areaScale(args[3]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endAnnotation:
        scale = saved.pop() ?? 1;
        break;
      case OPS.transform:
        scale *= areaScale(args);
        break;
      case OPS.paintImageXObject:
        images.push({ id: await readImageRef(page, args[0]), share: scale / pageArea });
        break;
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        images.push({ id: null, share: scale / pageArea });
        break;
    }
  }
  return images;
}

/** `matrix` is array-like ([a, b, c, d, e, f]); pdfjs passes null for "none". */
function areaScale(matrix: unknown): number {
  if (matrix === null || matrix === undefined) return 1;
  const [a, b, c, d] = Array.from(matrix as ArrayLike<number>);
  const area = Math.abs(Number(a) * Number(d) - Number(b) * Number(c));
  return Number.isFinite(area) ? area : 1;
}

/** pdfjs names the same image differently on each page, but keeps its PDF reference. */
async function readImageRef(page: PDFPageProxy, objectId: unknown): Promise<string | null> {
  if (typeof objectId !== "string") return null;
  const objects = objectId.startsWith("g_") ? page.commonObjs : page.objs;
  // The callback gets null when the image could not be decoded.
  const image = await new Promise<unknown>((resolve) => objects.get(objectId, resolve));
  const ref = image !== null && typeof image === "object" && "ref" in image ? image.ref : null;
  return typeof ref === "string" ? ref : null;
}
