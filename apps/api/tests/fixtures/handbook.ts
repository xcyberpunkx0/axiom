// Writes handbook.pdf, a made-up employee handbook with one page of each kind:
// prose, a table with a text layer, and a scan. From apps/api:
//   pnpm exec tsx tests/fixtures/handbook.ts
import { readFileSync, writeFileSync } from "node:fs";
import { PageSizes, PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

const here = new URL("./", import.meta.url);
const LEFT = 56;

const doc = await PDFDocument.create({ updateMetadata: false });
doc.setTitle("Juniper Robotics Employee Handbook");
doc.setCreationDate(new Date("2026-01-01T00:00:00Z"));
doc.setModificationDate(new Date("2026-01-01T00:00:00Z"));
const regular = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);

function write(page: PDFPage, text: string, y: number, size = 11, font: PDFFont = regular) {
  page.drawText(text, { x: LEFT, y, size, font, lineHeight: size * 1.35 });
}

const prose = doc.addPage(PageSizes.A4);
write(prose, "Juniper Robotics Employee Handbook", 770, 22, bold);
write(prose, "Annual leave", 725, 15, bold);
write(
  prose,
  `Full-time employees receive 15 days of paid annual leave per calendar year. Leave
accrues monthly and up to 5 unused days carry over to the following year. Requests
must be approved by a manager at least two weeks in advance.`,
  700,
);
write(prose, "Remote work", 630, 15, bold);
write(
  prose,
  `Employees may work remotely up to three days per week. Core hours are 10:00 to 16:00
local time, and everyone is expected to be reachable during them.

Working from another country requires written approval from the People team.`,
  605,
);

const table = doc.addPage(PageSizes.A4);
write(table, "Leave entitlement by type", 770, 15, bold);
write(
  table,
  `The table below lists the paid leave each employee may take in one calendar year.
Every type of leave except annual leave needs a supporting document.`,
  742,
);
const rows = [
  ["Leave type", "Days", "Notice", "Approver"],
  ["Annual leave", "15", "2 weeks", "Manager"],
  ["Sick leave", "10", "None", "Manager"],
  ["Parental leave", "90", "3 months", "People team"],
  ["Study leave", "4", "1 month", "Department head"],
];
for (const [r, cells] of rows.entries()) {
  for (const [c, cell] of cells.entries()) {
    const [x = 0, y] = [[60, 200, 270, 380][c], 680 - r * 24];
    table.drawText(cell, { x, y, size: 11, font: r === 0 ? bold : regular });
  }
  table.drawLine({ start: { x: 56, y: 673 - r * 24 }, end: { x: 520, y: 673 - r * 24 } });
}

const scan = doc.addPage(PageSizes.A4);
const image = await doc.embedJpg(readFileSync(new URL("handbook-scan.jpg", here)));
scan.drawImage(image, { x: 0, y: 0, width: scan.getWidth(), height: scan.getHeight() });

writeFileSync(new URL("handbook.pdf", here), await doc.save());
