// A Word table whose row or cell sits in more content controls and custom XML than the reader
// opens (F-650, #1558): the rows and cells before that wrapper are drawn, then nothing more, under
// the sentence that says the preview shows the document's first part. Wrapped exactly as deep as
// the reader opens, the table is drawn whole, with no such sentence. At 1440 and phone width. The
// documents are made up here in plain code (packages/ui/test/docx-fixtures.ts) and handed over as
// the bytes of the `artifact-word` scene's site-notes.docx.
import { test, type Page } from "@playwright/test";
import { MAX_DOCX_NESTING } from "../packages/core/src/index.ts";
import { DOCX_WORDS } from "../packages/ui/src/work/docx/words.ts";
import { docxFiles, para, run, zip } from "../packages/ui/test/docx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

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

for (const size of [WIDE, PHONE]) {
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
  });
}
