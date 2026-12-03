// Made-up workbooks for F-651, built here in plain code with the Word fixtures' zip writer. No
// binary of unknown origin is used. Everything written in them is invented.
import { zip, type ZipFile } from "./docx-fixtures.ts";

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A cell: a shared string's index (`s`), a number, a boolean, an error, a formula and its result. */
export type CellSpec =
  | { s: number; style?: number }
  | { n: string; style?: number; f?: string }
  | { b: boolean }
  | { e: string }
  | { inline: string }
  | { str: string; f: string };

const column = (n: number) => {
  let out = "";
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26))
    out = String.fromCharCode(65 + ((k - 1) % 26)) + out;
  return out;
};

/** One cell's XML at `ref`. */
export function cell(ref: string, spec: CellSpec): string {
  const style = "style" in spec && spec.style !== undefined ? ` s="${spec.style}"` : "";
  if ("s" in spec) return `<c r="${ref}" t="s"${style}><v>${spec.s}</v></c>`;
  if ("n" in spec)
    return `<c r="${ref}"${style}>${spec.f ? `<f>${escapeXml(spec.f)}</f>` : ""}<v>${spec.n}</v></c>`;
  if ("b" in spec) return `<c r="${ref}" t="b"><v>${spec.b ? 1 : 0}</v></c>`;
  if ("e" in spec) return `<c r="${ref}" t="e"><v>${escapeXml(spec.e)}</v></c>`;
  if ("inline" in spec)
    return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(spec.inline)}</t></is></c>`;
  return `<c r="${ref}" t="str"><f>${escapeXml(spec.f)}</f><v>${escapeXml(spec.str)}</v></c>`;
}

/** A sheet of rows of cells, from A1, with merged ranges. */
export function sheetXml(rows: Array<Array<CellSpec | null>>, merges: string[] = [], firstRow = 1) {
  const body = rows
    .map(
      (cells, r) =>
        `<row r="${r + firstRow}">${cells
          .map((spec, k) => (spec ? cell(`${column(k + 1)}${r + firstRow}`, spec) : ""))
          .join("")}</row>`,
    )
    .join("");
  const merged = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${S} ${R}><sheetData>${body}</sheetData>${merged}</worksheet>`;
}

/**
 * The styles: 0 plain, 1 a date (built-in 14), 2 a percentage with one decimal, 3 a date and time
 * (`yyyy-mm-dd hh:mm`), 4 bold (a font that isn't the first), 5 a time (built-in 20).
 */
const STYLES = `<?xml version="1.0" encoding="UTF-8"?><styleSheet ${S}><numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd hh:mm"/></numFmts><fonts count="2"><font/><font><b/></font></fonts><cellXfs count="6"><xf numFmtId="0" fontId="0"/><xf numFmtId="14" fontId="0"/><xf numFmtId="164" fontId="0"/><xf numFmtId="165" fontId="0"/><xf numFmtId="0" fontId="1"/><xf numFmtId="20" fontId="0"/></cellXfs></styleSheet>`;

/** The parts of a workbook of `sheets` (each its name, XML and whether it's hidden), as zip files. */
export function workbookFiles({
  sheets,
  strings,
  extra = [],
  rels = [],
  deflate,
  date1904 = false,
}: {
  sheets: Array<{ name: string; xml: string; hidden?: boolean }>;
  strings: string[];
  extra?: ZipFile[];
  rels?: Array<[string, string, string, boolean?]>;
  deflate?: ((bytes: Uint8Array) => Uint8Array) | undefined;
  date1904?: boolean;
}): ZipFile[] {
  const sheetRels = sheets.map(
    (_, n) =>
      [`rS${n + 1}`, `${REL}/worksheet`, `worksheets/sheet${n + 1}.xml`] as [
        string,
        string,
        string,
      ],
  );
  const all: Array<[string, string, string, boolean?]> = [
    ...sheetRels,
    ["rStrings", `${REL}/sharedStrings`, "sharedStrings.xml"],
    ["rStyles", `${REL}/styles`, "styles.xml"],
    ...rels,
  ];
  const files: ZipFile[] = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><workbook ${S} ${R}>${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheets
        .map(
          (sheet, n) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${n + 1}"${sheet.hidden ? ' state="hidden"' : ""} r:id="rS${n + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PACKAGE_RELS}">${all
        .map(
          ([id, type, target, external]) =>
            `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`,
        )
        .join("")}</Relationships>`,
    },
    {
      name: "xl/sharedStrings.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><sst ${S} count="${strings.length}">${strings
        .map((text) => `<si><t xml:space="preserve">${escapeXml(text)}</t></si>`)
        .join("")}</sst>`,
    },
    { name: "xl/styles.xml", data: STYLES },
    ...sheets.map((sheet, n) => ({ name: `xl/worksheets/sheet${n + 1}.xml`, data: sheet.xml })),
    ...extra,
  ];
  return files.map((file) => ({ ...file, deflate: file.deflate ?? deflate }));
}

const BUDGET_STRINGS = [
  "Item",
  "Count",
  "Cost",
  "Ordered",
  "Share",
  "Paid",
  "Boards",
  "Rail screws",
  "Sign",
  "Total",
  "Day",
  "Crew",
  "Start",
  "Hours",
  "Note",
  "North",
  "South",
  "Bridge work",
  "Sign post",
  "Path clearing",
];

/** A trail budget: costs with a date, a percentage, a formula and a merged title; and hours. */
export function budgetXlsx(deflate?: (bytes: Uint8Array) => Uint8Array, extra: ZipFile[] = []) {
  const s = (word: string) => ({ s: BUDGET_STRINGS.indexOf(word) });
  const costs = sheetXml([
    [s("Item"), s("Count"), s("Cost"), s("Ordered"), s("Share"), s("Paid")],
    [
      s("Boards"),
      { n: "2" },
      { n: "64" },
      { n: "46157", style: 1 },
      { n: "0.5944", style: 2 },
      { b: true },
    ],
    [
      s("Rail screws"),
      { n: "12" },
      { n: "9.6" },
      { n: "46158", style: 1 },
      { n: "0.0892", style: 2 },
      { b: false },
    ],
    [
      s("Sign"),
      { n: "1" },
      { n: "38" },
      { n: "46164", style: 1 },
      { n: "0.3529", style: 2 },
      { b: true },
    ],
    [
      s("Total"),
      { n: "15", f: "SUM(B2:B4)" },
      { n: "111.6", f: "SUM(C2:C4)" },
      null,
      { e: "#DIV/0!" },
      null,
    ],
  ]);
  const hours = sheetXml(
    [
      [s("Day"), s("Crew"), s("Start"), s("Hours"), s("Note")],
      [
        { n: "46179", style: 1 },
        s("North"),
        { n: "46179.3125", style: 3 },
        { n: "5.5" },
        s("Bridge work"),
      ],
      [
        { n: "46186", style: 1 },
        s("South"),
        { n: "46186.3333333333", style: 3 },
        { n: "3" },
        s("Sign post"),
      ],
      [
        { n: "46193", style: 1 },
        s("North"),
        { n: "0.3125", style: 5 },
        { n: "4.25" },
        s("Path clearing"),
      ],
      [{ inline: "Weekend crews only; times are when the crew met." }, null, null, null, null],
    ],
    ["A5:E5"],
  );
  const rates = sheetXml([
    [s("Crew"), s("Cost")],
    [s("North"), { n: "18" }],
  ]);
  return zip(
    workbookFiles({
      sheets: [
        { name: "Costs", xml: costs },
        { name: "Hours", xml: hours },
        { name: "Rates", xml: rates, hidden: true },
      ],
      strings: BUDGET_STRINGS,
      extra: [{ name: "xl/charts/chart1.xml", data: "<chartSpace/>" }, ...extra],
      deflate,
    }),
  );
}

/** A long log: `rows` readings, past the rows a sheet draws, and as many columns as asked. */
export function longXlsx(rows: number, columns = 4, deflate?: (bytes: Uint8Array) => Uint8Array) {
  const strings = ["Reading", ...Array.from({ length: columns - 1 }, (_, k) => `Gauge ${k + 1}`)];
  const xml = sheetXml([
    strings.map((_, k) => ({ s: k })),
    ...Array.from({ length: rows - 1 }, (_, r) =>
      Array.from({ length: columns }, (_, k) => ({
        n: String(k === 0 ? r + 1 : ((r * (k + 3)) % 97) / 10),
      })),
    ),
  ]);
  return zip(workbookFiles({ sheets: [{ name: "Readings", xml }], strings, deflate }));
}
