// "Ask about this" in a Word document whose heading has a soft line break in it (#1627): Word's
// `<w:br/>`, drawn as a line break, is a space between the heading's words in the place a
// passage names, on its chip and in the sent message ("under Costs and scope", not "Costsand
// scope"). Runs of other marks beside each other, with no break between them, stay one word. At
// 1440 and phone width. The document is made up here in plain code
// (packages/ui/test/docx-fixtures.ts) and handed over as the bytes of the `artifact-word`
// scene's site-notes.docx.
import { test, type Locator, type Page } from "@playwright/test";
import { docxFiles, para, run, table, zip } from "../packages/ui/test/docx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const NAME = "site-notes.docx";
const BREAK = "<w:r><w:br/></w:r>";

/** A document with a heading broken over two lines by a soft break, its words in several runs. */
const DOCUMENT = zip(
  docxFiles({
    body:
      para(
        run("Co", ["b"]) + run("sts", ["i"]) + BREAK + run("and ") + run("scope", ["u"]),
        "Heading1",
      ) +
      para(run("Boards and rail for the north bridge.")) +
      table([
        ["Item", "Cost"],
        ["Rail screws", "64.00"],
      ]) +
      para(run("Foot", ["b"]) + run("ings", ["i"]), "Heading2") +
      para(run("Two footings need new posts.")),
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
const chips = (page: Page) => page.getByTestId("quote-chip");

/** The document open in the pane, drawn; opened again only when it isn't open. */
async function show(page: Page) {
  if (await doc(page).isVisible()) return;
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NAME, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "docx");
  await expect(doc(page)).toBeVisible();
}

/** All of `element` selected, as a drag over it would; then the action, and the chip it adds. */
async function quote(page: Page, element: Locator) {
  await show(page);
  const before = await chips(page).count();
  await element.scrollIntoViewIfNeeded();
  await element.evaluate((each) => {
    const range = document.createRange();
    range.selectNodeContents(each);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.getByTestId("ask-about-this").click();
  await expect(chips(page)).toHaveCount(before + 1);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`#1627: a Word heading's soft break ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-650: a passage under a heading broken by a soft break names it with a space there, and runs beside each other stay one word", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      await handOver(page, DOCUMENT);
      await show(page);
      // The heading is drawn as Word has it: on two lines, its runs in their marks.
      const heading = doc(page).locator("h1");
      await expect(heading).toHaveJSProperty(
        "innerHTML",
        "<strong>Co</strong><em>sts</em><br>and <u>scope</u>",
      );

      await quote(page, doc(page).locator("p", { hasText: "Boards and rail" }));
      await quote(page, doc(page).locator("td", { hasText: "Rail screws" }));
      await quote(page, doc(page).locator("p", { hasText: "Two footings" }));
      const places = [
        "under Costs and scope",
        "in a table under Costs and scope",
        "under Footings",
      ];
      await expect(chips(page).locator("span")).toHaveText(places);
      for (const [at, place] of places.entries())
        await expect(chips(page).nth(at).locator("span")).toHaveAttribute("title", place);
      await expect(chips(page).first().getByRole("button")).toHaveAccessibleName(
        `Remove the quote of under Costs and scope from ${NAME}`,
      );

      await page.getByTestId("composer-input").fill("Is the rail in the cost?");
      await page.keyboard.press("Enter");
      await expect(chips(page)).toHaveCount(0);
      const sent = page.getByTestId("outgoing").last();
      await expect(sent.locator(".sent-quote-from")).toHaveText(
        places.map((place) => `${NAME} · ${place}`),
      );
      // The passages themselves are as selected.
      await expect(sent.locator(".sent-quote-text")).toHaveText([
        "Boards and rail for the north bridge.",
        "Rail screws",
        "Two footings need new posts.",
      ]);
    });
  });
}
