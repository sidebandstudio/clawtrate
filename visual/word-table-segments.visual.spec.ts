// The line between two rows of a Word table, measured in the pixels Chromium draws (#3343): rows
// whose cells span the grid differently, a solid 2 pt table line, and a short cell on each side
// setting its own side over one segment. Each segment keeps the table's line unless a cell that
// meets there sets its own. The table is drawn by the preview's own `tableBorders` and stylesheet,
// at 2 px a point, with each grid column 100 px wide.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { Block, Border } from "../packages/ui/src/work/docx/docx.ts";
import { tableBorders } from "../packages/ui/src/work/docx/table-borders.ts";

const CSS = readFileSync(new URL("../packages/ui/src/work/docx/docx.css", import.meta.url), "utf8");
const LINE: Border = { line: "solid", width: 2 };
const THIN: Border = { line: "solid", width: 0.5 };
const NONE: Border = { line: "none", width: 0 };
const COLUMN = 100;
const ROW = 40;

/** Inline CSS from React's style object. */
const inline = (style: object | undefined) =>
  Object.entries(style ?? {})
    .map(([name, value]) => `${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${value}`)
    .join(";");

/** The table as the preview draws it, with its rule rows. */
function html(table: Extract<Block, { kind: "table" }>) {
  const { cells, rules } = tableBorders(table);
  const rows = table.rows.flatMap((row, at) => [
    ...(rules.has(at)
      ? [
          `<tr aria-hidden="true">${rules
            .get(at)!
            .map((each) => `<td colspan="${each.span}" style="${inline(each.style)}"></td>`)
            .join("")}</tr>`,
        ]
      : []),
    `<tr>${row.cells
      .map(
        (cell, n) =>
          `<td colspan="${cell.span}" style="${inline(cells[at]![n])};height:${ROW}px"></td>`,
      )
      .join("")}</tr>`,
  ]);
  return `<!doctype html><style>${CSS}
    .docx .docx-sheet { --docx-pt: 2px; --text: #000; width: auto; min-height: 0; box-shadow: none; }
    body { margin: 0; background: #fff; }
    .docx .table-wrap table { width: ${3 * COLUMN}px; table-layout: fixed; }
  </style><div class="docx"><div class="docx-sheet"><div class="table-wrap"><table>
    <colgroup>${`<col style="width:${COLUMN}px">`.repeat(3)}</colgroup>
    <tbody>${rows.join("")}</tbody></table></div></div></div>`;
}

/**
 * Rows of `upper` above `lower` spans, a solid table line between them, and a short cell on each
 * side setting its own side (`undefined`: it sets none).
 */
function table(
  upper: [number, number],
  lower: [number, number],
  short: { upper?: Border; lower?: Border },
): Extract<Block, { kind: "table" }> {
  const cell = (span: number, borders?: { top?: Border; bottom?: Border }) => ({
    span,
    blocks: [],
    ...(borders ? { borders } : {}),
  });
  const shortUpper = upper.indexOf(1);
  const shortLower = lower.indexOf(1);
  return {
    kind: "table",
    borders: { insideH: LINE },
    rows: [
      {
        header: false,
        cells: upper.map((span, at) =>
          cell(span, at === shortUpper && short.upper ? { bottom: short.upper } : undefined),
        ),
      },
      {
        header: false,
        cells: lower.map((span, at) =>
          cell(span, at === shortLower && short.lower ? { top: short.lower } : undefined),
        ),
      },
    ],
  };
}

const CASES: Array<[string, { upper?: Border; lower?: Border }]> = [
  ["none on both short cells", { upper: NONE, lower: NONE }],
  ["a thin line above, none below", { upper: THIN, lower: NONE }],
  ["none above, a thin line below", { upper: NONE, lower: THIN }],
  ["a thin line on both short cells", { upper: THIN, lower: THIN }],
];

/** Each segment's line thickness, in pixels: the dark rows down the middle of its grid column. */
async function measured(page: Page) {
  const shot = await page.locator("table").screenshot();
  return page.evaluate(
    async ({ data, column }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${data}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.width;
      canvas.height = picture.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(picture, 0, 0);
      return [0, 1, 2].map((at) => {
        const x = Math.round((at + 0.5) * column);
        const pixels = context.getImageData(x, 0, 1, canvas.height).data;
        let dark = 0;
        for (let y = 0; y < canvas.height; y += 1) if (pixels[y * 4]! < 128) dark += 1;
        return dark;
      });
    },
    { data: shot.toString("base64"), column: COLUMN },
  );
}

test.describe("#3343: the line between two rows of a Word table, in pixels", () => {
  test.use({ viewport: { width: 400, height: 200 }, deviceScaleFactor: 1 });

  for (const [name, short] of CASES) {
    // [2, 1] above [1, 2]: the short cell above meets the right segment, the one below the left.
    test(`#3343: [2, 1] above [1, 2], ${name}: a segment no cell sets keeps the table line`, async ({
      page,
    }) => {
      await page.setContent(html(table([2, 1], [1, 2], short)));
      const width = (border?: Border) => (border === THIN ? 1 : border === NONE ? 0 : 4);
      expect(await measured(page)).toEqual([width(short.lower), 4, width(short.upper)]);
    });
    // The mirror, [1, 2] above [2, 1]: the short cell above meets the left segment.
    test(`#3343: [1, 2] above [2, 1], ${name}: a segment no cell sets keeps the table line`, async ({
      page,
    }) => {
      await page.setContent(html(table([1, 2], [2, 1], short)));
      const width = (border?: Border) => (border === THIN ? 1 : border === NONE ? 0 : 4);
      expect(await measured(page)).toEqual([width(short.upper), 4, width(short.lower)]);
    });
  }
});
