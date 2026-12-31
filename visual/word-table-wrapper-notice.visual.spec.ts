// A Word table whose row or cell sits in more content controls and custom XML than the reader
// opens (F-650, #1558): the rows and cells before that wrapper are drawn, then nothing more, under
// the sentence that says the preview shows the document's first part. Wrapped exactly as deep as
// the reader opens, the table is drawn whole, with no such sentence. A wrapper past that depth with
// no row of its own draws nothing and cuts nothing. A table cut inside a cell ends its row at that
// cell. At 1440 and phone width. The documents are made up here in plain code
// (packages/ui/test/docx-fixtures.ts) and handed over as the bytes of the `artifact-word` scene's
// site-notes.docx.
import { test, type Page } from "@playwright/test";
import { MAX_DOCX_NESTING } from "../packages/core/src/index.ts";
import { DOCX_WORDS } from "../packages/ui/src/work/docx/words.ts";
import { docxFiles, para, run, zip } from "../packages/ui/test/docx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const NAME = "site-notes.docx";

/** `xml` in `depth` wrappers, content controls and custom XML in turn. */
function wrapped(xml: string, depth: number) {
  let out = xml;
  for (let n = 0; n < depth; n += 1)
    out =
      n % 2 === 0
        ? `<w:sdt><w:sdtContent>${out}</w:sdtContent></w:sdt>`
        : `<w:customXml>${out}</w:customXml>`;
  return out;
}
const cell = (text: string) => `<w:tc>${para(run(text))}</w:tc>`;
const row = (cells: string[]) => `<w:tr>${cells.map(cell).join("")}</w:tr>`;

const HEAD = ["Trail", "Crew", "Day"];
const BEFORE = [
  ["Ridge loop", "North", "Monday"],
  ["Fern gully", "East", "Tuesday"],
  ["Lake path", "West", "Wednesday"],
];
const MIDDLE = ["Old mill", "South", "Thursday"];
const AFTER = ["Pine ridge", "Centre", "Friday"];
const INTRO = "Each crew walks its trail once a week.";
const OUTRO = "Tools are in the shed by the car park.";

/** The rota: a heading, a line, the table with `middle` after `BEFORE`'s rows, a line. */
const rota = (middle: string) =>
  zip(
    docxFiles({
      body:
        para(run("Spring crew rota"), "Heading1") +
        para(run(INTRO)) +
        `<w:tbl>${[HEAD, ...BEFORE].map(row).join("")}${middle}${row(AFTER)}</w:tbl>` +
        para(run(OUTRO)),
    }),
  );

/** Past the nesting, wrappers with no row of their own: an empty control, custom XML's properties. */
const EMPTY = [
  "<w:sdt><w:sdtContent>\n    \n  </w:sdtContent></w:sdt>",
  '<w:customXml w:element="crew">\n  <w:customXmlPr><w:attr w:name="id" w:val="7"/></w:customXmlPr>\n</w:customXml>',
].map((each) => wrapped(each, MAX_DOCX_NESTING));

const spanned = (text: string, span: number) =>
  `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr>${para(run(text))}</w:tc>`;
/** Crews: a table whose second row starts with a cell holding a line and a table, `middle` its second row. */
const crews = (middle: string) =>
  zip(
    docxFiles({
      body:
        para(run("Spring crew rota"), "Heading1") +
        para(run(INTRO)) +
        `<w:tbl><w:tr>${cell("Trail")}${spanned("Crew", 2)}</w:tr>` +
        `<w:tr><w:tc>${para(run("Ridge loop"))}<w:tbl>${row(["Bridge", "Boards"])}${middle}${row(["Sign", "Post"])}</w:tbl></w:tc>${spanned("North", 2)}</w:tr>` +
        `<w:tr>${cell("Fern gully")}${spanned("East", 2)}</w:tr></w:tbl>` +
        para(run(OUTRO)),
    }),
  );

/** The scene's site-notes.docx reads as `bytes` from now on: the host's own answer, other bytes. */
async function handOver(page: Page, bytes: Uint8Array) {
  await page.evaluate(
    ([name, data]) => {
      type Bridge = {
        invoke: (command: { type: string; artifactId?: string }) => Promise<unknown>;
        getState: () => {
          transcripts: Record<
            string,
            { items: Array<{ files?: Array<{ name: string; artifactId: string | null }> }> }
          >;
        };
      };
      const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
      const id = Object.values(bridge.getState().transcripts)
        .flatMap((transcript) => transcript.items)
        .flatMap((item) => item.files ?? [])
        .find((file) => file.name === name)?.artifactId;
      if (!id) throw new Error(`no ${name} in the scene`);
      const invoke = bridge.invoke.bind(bridge);
      bridge.invoke = (command) =>
        command.type === "readChatFile" && command.artifactId === id
          ? Promise.resolve({
              status: "content",
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              bytes: atob(data).length,
              transfer: { id: null, chunks: 1, data },
            })
          : invoke(command);
    },
    [NAME, Buffer.from(bytes).toString("base64")] as const,
  );
}

const reader = (page: Page) => page.getByTestId("artifact-reader");
const doc = (page: Page) => reader(page).locator(".md.docx");

/** `bytes` opened in the pane as site-notes.docx, drawn. */
async function show(page: Page, bytes: Uint8Array) {
  await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed`, "dark");
  await handOver(page, bytes);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NAME, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "docx");
  await expect(doc(page).getByRole("heading", { name: "Spring crew rota" })).toBeVisible();
}

/** The drawn table's rows, each as its cells' text. */
const rowsOf = (page: Page) =>
  doc(page)
    .locator("table tr")
    .evaluateAll((rows) =>
      rows.map((each) => [...each.children].map((one) => one.textContent ?? "")),
    );

/** The document's own table on its sheet, its rows' cells: each one's span, lines and the rows of a table in it. */
const outerOf = (page: Page) =>
  doc(page).evaluate((element) =>
    [...element.querySelectorAll(":scope .docx-sheet > .table-wrap > table > tbody > tr")].map(
      (tr) =>
        [...(tr as HTMLTableRowElement).cells].map((cell) => ({
          span: cell.colSpan,
          lines: [...cell.querySelectorAll(":scope > p")].map((p) => p.textContent ?? ""),
          table: [...cell.querySelectorAll(":scope > .table-wrap > table > tbody > tr")].map(
            (sub) => [...(sub as HTMLTableRowElement).cells].map((one) => one.textContent ?? ""),
          ),
        })),
    ),
  );

for (const size of [WIDE, PHONE]) {
  test.describe(`Word table with tracked changes at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1517: deleting the Crew column leaves each trail beside its day", async ({ page }) => {
      const rows = [HEAD, ...BEFORE].map(([trail, crew, day], id) => {
        const deleted = `<w:tcPr><w:cellDel w:id="${id}" w:author="Editor"/></w:tcPr>`;
        const middle = `<w:tc>${deleted}${para(run(crew!))}</w:tc>`;
        return `<w:tr>${cell(trail!)}${middle}${cell(day!)}</w:tr>`;
      });
      const body = para(run("Spring crew rota"), "Heading1") + `<w:tbl>${rows.join("")}</w:tbl>`;
      await show(page, zip(docxFiles({ body })));
      expect(await rowsOf(page)).toEqual([
        ["Trail", "Day"],
        ["Ridge loop", "Monday"],
        ["Fern gully", "Tuesday"],
        ["Lake path", "Wednesday"],
      ]);
      await expect(reader(page).getByTestId("docx-left")).toHaveText(
        "Tracked changes are shown as accepted.",
      );
      await settle(page);
      await expect(reader(page).getByRole("region", { name: NAME })).toHaveScreenshot(
        `word-deleted-column-dark-${size.name}.png`,
      );
    });
  });

  test.describe(`word table wrapped past the nesting ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-650: a row wrapped past the nesting says the preview is cut; the rows before it are drawn whole", async ({
      page,
    }) => {
      await show(page, rota(wrapped(row(MIDDLE), MAX_DOCX_NESTING + 1)));
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(DOCX_WORDS.cut);
      await expect(reader(page).getByTestId("artifact-cut")).toBeInViewport();
      // The document's first part: up to the row it doesn't open, and nothing from there on.
      expect(await rowsOf(page)).toEqual([HEAD, ...BEFORE]);
      await expect(doc(page).getByText(INTRO)).toBeVisible();
      await expect(doc(page)).not.toContainText(OUTRO);
    });

    test("F-650: a cell wrapped past the nesting says the preview is cut; the cells and rows before it are drawn", async ({
      page,
    }) => {
      const [first, second, third] = MIDDLE as [string, string, string];
      await show(
        page,
        rota(
          `<w:tr>${cell(first)}${wrapped(cell(second), MAX_DOCX_NESTING + 1)}${cell(third)}</w:tr>`,
        ),
      );
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(DOCX_WORDS.cut);
      expect(await rowsOf(page)).toEqual([HEAD, ...BEFORE, [first]]);
      await expect(doc(page)).not.toContainText(OUTRO);
    });

    test("F-650: a row and a cell wrapped as deep as the reader opens are drawn whole, with no cut", async ({
      page,
    }) => {
      const [first, second, third] = MIDDLE as [string, string, string];
      await show(
        page,
        rota(
          wrapped(row(MIDDLE), MAX_DOCX_NESTING) +
            `<w:tr>${cell(first)}${wrapped(cell(second), MAX_DOCX_NESTING)}${cell(third)}</w:tr>`,
        ),
      );
      await expect(doc(page).getByText(OUTRO)).toBeVisible();
      expect(await rowsOf(page)).toEqual([HEAD, ...BEFORE, MIDDLE, MIDDLE, AFTER]);
      await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
    });

    test("F-650: past the nesting, wrappers with no row of their own cut nothing; every row and the line after show", async ({
      page,
    }) => {
      await show(page, rota(EMPTY.join("") + row(MIDDLE)));
      await expect(doc(page).getByText(OUTRO)).toBeVisible();
      expect(await rowsOf(page)).toEqual([HEAD, ...BEFORE, MIDDLE, AFTER]);
      await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
    });

    test("F-650: a table cut inside a cell says the preview is cut and ends its row at that cell", async ({
      page,
    }) => {
      await show(page, crews(wrapped(row(["Rail", "Screws"]), MAX_DOCX_NESTING + 1)));
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(DOCX_WORDS.cut);
      // The cell keeps its line and the inner table's first row; North, two columns wide, is gone.
      expect(await outerOf(page)).toEqual([
        [
          { span: 1, lines: ["Trail"], table: [] },
          { span: 2, lines: ["Crew"], table: [] },
        ],
        [{ span: 1, lines: ["Ridge loop"], table: [["Bridge", "Boards"]] }],
      ]);
      await expect(doc(page)).not.toContainText(OUTRO);
    });

    test("F-650: a table in a cell wrapped as deep as the reader opens leaves its row whole, with no cut", async ({
      page,
    }) => {
      await show(page, crews(wrapped(row(["Rail", "Screws"]), MAX_DOCX_NESTING)));
      await expect(doc(page).getByText(OUTRO)).toBeVisible();
      expect(await outerOf(page)).toEqual([
        [
          { span: 1, lines: ["Trail"], table: [] },
          { span: 2, lines: ["Crew"], table: [] },
        ],
        [
          {
            span: 1,
            lines: ["Ridge loop"],
            table: [
              ["Bridge", "Boards"],
              ["Rail", "Screws"],
              ["Sign", "Post"],
            ],
          },
          { span: 2, lines: ["North"], table: [] },
        ],
        [
          { span: 1, lines: ["Fern gully"], table: [] },
          { span: 2, lines: ["East"], table: [] },
        ],
      ]);
      await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
    });
  });
}
