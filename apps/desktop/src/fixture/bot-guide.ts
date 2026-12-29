// A made-up field guide of 40 Letter pages, for the Work pane's PDF viewer (#1370): a title, a
// heading and paragraphs on each page, and its number at the foot. Written out here with its
// cross-reference offsets, so a reader opens it; ASCII only. Nothing in it is anyone's.

/** The guide's pages. */
export const GUIDE_PAGES = 40;
/** The one page whose text holds `FAR_WORD`. */
export const FAR_PAGE = 33;
export const FAR_WORD = "lantern";

const SECTIONS = [
  "Before you set out",
  "Reading the trail markers",
  "Water and where to find it",
  "Weather on the ridge",
  "Footing on wet rock",
  "Camping above the lake",
  "Leaving no trace",
  "Getting back down",
];

const LINES = [
  "Check the forecast the evening before and again at the trailhead.",
  "Carry more water than the map suggests; the springs run low in late summer.",
  "Blazes are painted at eye height on the uphill side of the path.",
  "A double blaze marks a turn: look for the next one before you walk on.",
  "Wind picks up after midday on the open ridge, so start early.",
  "Granite slabs are slick when wet; keep your weight over your feet.",
  "Pitch tents on the gravel pads, never on the meadow grass.",
  "Pack out everything you carried in, food scraps included.",
  "The descent takes longer than you think; leave light to spare.",
  "Tell someone your route and the time you expect to be back.",
];

function guidePage(page: number): string {
  const section = SECTIONS[(page - 1) % SECTIONS.length]!;
  const text: string[] = [
    `BT /F2 11 Tf 72 740 Td (Lake and Ridge Loops: a field guide) Tj ET`,
    ...(page === 1 ? ["/Link << /MCID 0 >> BDC"] : []),
    `BT /F2 20 Tf 72 700 Td (${page}. ${section}) Tj ET`,
    ...(page === 1 ? ["EMC"] : []),
  ];
  for (let line = 0; line < 22; line += 1) {
    const words = LINES[(page + line) % LINES.length]!;
    text.push(`BT /F1 11 Tf 72 ${660 - line * 24} Td (${words}) Tj ET`);
  }
  // One word that is on this page alone, for Find to reach a page far from the view.
  if (page === FAR_PAGE)
    text.push("BT /F1 11 Tf 72 100 Td (Hang the lantern at the old shelter.) Tj ET");
  text.push(`BT /F1 10 Tf 290 40 Td (${page}) Tj ET`);
  return text.join("\n");
}

/** The guide as a PDF. */
export function fieldGuidePdf(): string {
  // 1 the catalog, 2 the page tree, 3 and 4 the fonts; then each page and its content, from 5.
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  const kids: string[] = [];
  for (let page = 1; page <= GUIDE_PAGES; page += 1) {
    const id = objects.length + 1;
    const body = guidePage(page);
    // The first heading is a marked link to the next page. Only its words should be selectable.
    const link =
      page === 1
        ? ` /Annots [<< /Type /Annot /Subtype /Link /Rect [72 695 290 720] /Dest [${id + 2} 0 R /Fit] >>]`
        : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${id + 1} 0 R${link} >>`,
      `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    );
    kids.push(`${id} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${GUIDE_PAGES} >>`;
  let out = "%PDF-1.4\n";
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

/** A made-up sketch of the loop as one page of lines and no text at all: Find has nothing to search. */
export function sketchPdf(): string {
  const body = [
    "0.12 0.31 0.27 rg 0 0 612 792 re f",
    "0.91 0.85 0.66 RG 6 w",
    "150 600 m 300 700 l 460 560 l 380 300 l 200 260 l 150 600 l S",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((each, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${each}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
