// "Ask about this" in a Word document whose heading has a soft line break in it (#1627): Word's
// `<w:br/>`, drawn as a line break, is a space between the heading's words in the place a
// passage names, on its chip and in the sent message ("under Costs and scope", not "Costsand
// scope"). Runs of other marks beside each other, with no break between them, stay one word. A
// heading whose words then end like the note that a passage was cut ("Appendix," and "cut to its
// first 1,000 characters") reads back whole in the sent message, its passage not cut, while a
// passage that was cut, under it or another heading, still says so. At 1440 and phone width. The
// document is made up here in plain code (packages/ui/test/docx-fixtures.ts) and handed over as
// the bytes of the `artifact-word` scene's site-notes.docx.
import { test, type Locator, type Page } from "@playwright/test";
import {
  annotatedDocx,
  docxFiles,
  para,
  run,
  table,
  trailContactsDocx,
  zip,
} from "../packages/ui/test/docx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const NAME = "site-notes.docx";
const BREAK = "<w:r><w:br/></w:r>";
/** The words that say a passage was cut to `MAX_QUOTE_CHARS`. */
const CUT_WORDS = "cut to its first 1,000 characters";
const LONG_POSTS = Array.from(
  { length: 30 },
  (_, n) => `Post ${n + 1} was dug to 60 cm and set in gravel.`,
).join(" ");
const LONG_DAYS = Array.from(
  { length: 30 },
  (_, n) => `Day ${n + 1} the rail held and the planks stayed dry.`,
).join(" ");

/** Headings broken over two lines by a soft break, their words in several runs. */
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
      para(run("Two footings need new posts.")) +
      para(run(LONG_POSTS)) +
      para(run("Appendix,") + BREAK + run(CUT_WORDS), "Heading2") +
      para(run("Short note on the rail.")) +
      para(run(LONG_DAYS)),
  }),
);

/**
 * The scene's site-notes.docx reads as `bytes` from now on: the host's own answer, other bytes.
 * Each message's text, as it goes to the gateway, is kept in `sentTexts`.
 */
async function handOver(page: Page, bytes: Uint8Array) {
  await page.evaluate(
    ([name, data]) => {
      type Bridge = {
        invoke: (command: { type: string; artifactId?: string; text?: string }) => Promise<unknown>;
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
      const sent: string[] = [];
      (window as unknown as { sentTexts: string[] }).sentTexts = sent;
      const invoke = bridge.invoke.bind(bridge);
      bridge.invoke = (command) => {
        if (command.type === "sendMessage") sent.push(command.text!);
        return command.type === "readChatFile" && command.artifactId === id
          ? Promise.resolve({
              status: "content",
              mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              bytes: atob(data).length,
              transfer: { id: null, chunks: 1, data },
            })
          : invoke(command);
      };
    },
    [NAME, Buffer.from(bytes).toString("base64")] as const,
  );
}

/** The first line of each passage in the last message sent, as the gateway got it. */
const sentHeads = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { sentTexts: string[] }).sentTexts.at(-1) ?? "")
      .split("\n")
      .filter((line) => line.startsWith("> Quoting ")),
  );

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

/** Send what is in the message field with `words`; the message as drawn once sent. */
async function send(page: Page, words: string) {
  await page.getByTestId("composer-input").fill(words);
  await page.keyboard.press("Enter");
  await expect(chips(page)).toHaveCount(0);
  return page.getByTestId("outgoing").last();
}

for (const size of [WIDE, PHONE]) {
  test.describe(`Word contacts at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1558: a refused Word link hides the login in its address and keeps a plain label", async ({
      page,
    }) => {
      const address = new URL("https://trails.example/map");
      address.username = "ranger";
      address.password = "ridge";
      const type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
      const link = (label: string) => para(`<w:hyperlink r:id="map">${label}</w:hyperlink>`);
      const body =
        para(run("Trail contacts"), "Heading1") +
        link(run(address.href)) +
        link(run("Trail map", ["b"]));
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed`, "dark");
      await handOver(page, zip(docxFiles({ body, rels: [["map", type, address.href, true]] })));
      await show(page);
      await expect(doc(page).getByRole("link")).toHaveCount(0);
      await settle(page);
      expect(await doc(page).locator("p").allTextContents()).toEqual([
        "https://…@trails.example/map",
        "Trail map",
      ]);
      await expect(reader(page).getByRole("region", { name: NAME })).toHaveScreenshot(
        `word-refused-link-dark-${size.name}.png`,
      );
    });

    test("#1517: the email address stays selectable when a large picture is omitted", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      await handOver(page, trailContactsDocx());
      await show(page);
      await expect(doc(page).getByRole("link")).toHaveCount(0);
      await expect(doc(page).getByRole("img")).toHaveCount(0);
      await settle(page);
      await expect(reader(page).getByRole("region", { name: NAME })).toHaveScreenshot(
        `word-contacts-dark-${size.name}.png`,
      );
      const contact = doc(page).getByText("Trail crew (crew@trails.example)", { exact: true });
      await quote(page, contact);
      await expect(chips(page).last()).toContainText("crew@trails.example");
    });
  });

  test.describe(`Word comments at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("F-650: a note below a long paragraph comes into view and closing returns to its number", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      await handOver(page, annotatedDocx(" Follow the blue signs to the ridge.".repeat(100)));
      await show(page);
      const first = doc(page).getByRole("button", { name: "Comment 1 by Site lead" });
      await first.press("Enter");
      const note = doc(page).getByRole("note", { name: "Comment 1" });
      await expect(note).toBeInViewport({ ratio: 0.9 });
      await expect(first).toBeFocused();
      await note.getByRole("button", { name: "Close comment 1" }).click();
      await expect(note).toHaveCount(0);
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 0.9 });
      await page.keyboard.press("Enter");
      await expect(note).toBeInViewport({ ratio: 0.9 });
      await page.keyboard.press("Space");
      await expect(first).toBeInViewport({ ratio: 0.9 });
    });

    test("F-650: a highlighted passage opens the right comment and stays quotable", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      await handOver(page, annotatedDocx());
      await show(page);
      const first = doc(page).getByRole("button", { name: "Comment 1 by Site lead" });
      await first.press("Enter");
      const note = doc(page).getByRole("note", { name: "Comment 1" });
      await expect(note).toContainText("Check the west bridge first.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`word-comment-dark-${size.name}.png`);
      await first.press("Space");
      await expect(note).not.toBeVisible();
      await doc(page).getByRole("button", { name: "Comment 2 by Trail crew" }).click();
      await expect(doc(page).getByRole("note")).toContainText("Add the elevation gain");
      await quote(page, doc(page).locator("mark").first());
      await expect(chips(page).last()).toContainText("Both footbridges");
    });
  });

  test.describe(`#1627: a Word heading's soft break ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test.beforeEach(async ({ page }) => {
      await openFixture(page, `scene=artifact-word&${OTTO_DISK}&panel=closed&access=write`, "dark");
      await handOver(page, DOCUMENT);
      await show(page);
    });

    test("F-650: a passage under a heading broken by a soft break names it with a space there, and runs beside each other stay one word", async ({
      page,
    }) => {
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

      const sent = await send(page, "Is the rail in the cost?");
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

    test("F-650: a heading whose words end like the cut note reads back whole in the sent message, its passage not cut, and a cut passage still says so", async ({
      page,
    }) => {
      await expect(doc(page).locator("h2", { hasText: "Appendix" })).toHaveJSProperty(
        "innerHTML",
        `Appendix,<br>${CUT_WORDS}`,
      );
      const appendix = `under Appendix, ${CUT_WORDS}`;
      await quote(page, doc(page).locator("p", { hasText: "Short note on the rail." }));
      await quote(page, doc(page).locator("p", { hasText: "Day 1 the rail held" }));
      await quote(page, doc(page).locator("p", { hasText: "Post 1 was dug" }));
      await expect(chips(page).locator("span")).toHaveText([appendix, appendix, "under Footings"]);
      await expect(page.locator(".composer-quotes .quote-note")).toHaveText(
        `A long selection is ${CUT_WORDS}.`,
      );

      const sent = await send(page, "Which posts are still wet?");
      // As the person sees it: the heading's words whole, and a note only where a passage was cut.
      await expect(sent.locator(".sent-quote-from")).toHaveText([
        `${NAME} · ${appendix}`,
        `${NAME} · ${appendix} · ${CUT_WORDS}`,
        `${NAME} · under Footings · ${CUT_WORDS}`,
      ]);
      await expect(sent.locator(".sent-quote-text")).toHaveText([
        "Short note on the rail.",
        LONG_DAYS.slice(0, 1_000).trimEnd(),
        LONG_POSTS.slice(0, 1_000).trimEnd(),
      ]);
      // As the gateway gets it: the heading's own word "cut" in double quotes, the note as ever.
      await expect
        .poll(() => sentHeads(page))
        .toEqual([
          `> Quoting "${NAME}", under Appendix, "cut" to its first 1,000 characters:`,
          `> Quoting "${NAME}", under Appendix, "cut" to its first 1,000 characters, ${CUT_WORDS}:`,
          `> Quoting "${NAME}", under Footings, ${CUT_WORDS}:`,
        ]);
    });
  });
}
