// A made-up PDF of three turned or scaled pages, for the Work pane's PDF viewer (#1370): a page
// turned a quarter (`/Rotate 90`), one upside down (`/Rotate 180`), and one whose unit is two
// points (`/UserUnit 2`). Each has a heading, a few lines and one word set large on its own, so a
// check can point at the word from where the PDF puts it. Written out with its cross-reference
// offsets; ASCII only. Nothing in it is anyone's.

/** A page of the file: its box in its own units, its turn and unit, and its one large word. */
export type TurnedPage = {
  box: { width: number; height: number };
  rotate: 0 | 90 | 180 | 270;
  userUnit: number;
  word: string;
  /** Where the word starts, on its baseline, in the page's own units, before any turn. */
  at: { x: number; y: number };
  /** The word's size, in the page's own units. */
  size: number;
};

export const TURNED_PAGES: readonly TurnedPage[] = [
  {
    box: { width: 612, height: 792 },
    rotate: 90,
    userUnit: 1,
    word: "bearing",
    at: { x: 100, y: 520 },
    size: 28,
  },
  {
    box: { width: 612, height: 792 },
    rotate: 180,
    userUnit: 1,
    word: "ford",
    at: { x: 300, y: 300 },
    size: 28,
  },
  {
    box: { width: 306, height: 396 },
    rotate: 0,
    userUnit: 2,
    word: "cairns",
    at: { x: 150, y: 120 },
    size: 14,
  },
];

const HEADINGS = ["Turned a quarter", "Turned upside down", "Twice the unit"];
const LINES = [
  "Take a bearing at the saddle before the cloud comes in.",
  "Cross at the ford only while the water is below the knee.",
  "Leave the cairns as you found them; build no new ones.",
];

function pageText(index: number, page: TurnedPage): string {
  // Laid out in the page's own units: a page of two-point units is drawn at half the numbers.
  const unit = 1 / page.userUnit;
  const at = (value: number) => Math.round(value * unit);
  const text = [
    `BT /F2 ${at(20)} Tf ${at(72)} ${page.box.height - at(72)} Td (${HEADINGS[index]}) Tj ET`,
  ];
  for (let line = 0; line < 4; line += 1)
    text.push(
      `BT /F1 ${at(12)} Tf ${at(72)} ${page.box.height - at(110 + line * 20)} Td (${LINES[(index + line) % LINES.length]}) Tj ET`,
    );
  text.push(`BT /F1 ${page.size} Tf ${page.at.x} ${page.at.y} Td (${page.word}) Tj ET`);
  return text.join("\n");
}

/** The three pages as a PDF. */
export function turnedPdf(): string {
  // 1 the catalog, 2 the page tree, 3 and 4 the fonts; then each page and its content, from 5.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  const kids: string[] = [];
  TURNED_PAGES.forEach((page, index) => {
    const id = objects.length + 1;
    const body = pageText(index, page);
    const turn = page.rotate ? ` /Rotate ${page.rotate}` : "";
    const unit = page.userUnit !== 1 ? ` /UserUnit ${page.userUnit}` : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.box.width} ${page.box.height}]${turn}${unit} /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${id + 1} 0 R >>`,
      `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    );
    kids.push(`${id} 0 R`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
