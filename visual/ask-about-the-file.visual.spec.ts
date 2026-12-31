// Asking about a file (#3864): the table open beside the conversation with a range quoted and
// written about, the range still selected; the same range and draft after the whole window and
// back; a sorted table's quoted row coming back on the same file row after Source and Preview;
// the Library's search saying it matches file names; and a file whose content is gone. Dark, then
// light, at 1440 and phone width. Then its rules: the same cells quoted again add a passage again;
// each sheet of a workbook keeps its own selection, whatever its name. An answer that names a row
// of the table its question quoted offers to open it there (#3880), says so when the file has no
// such row, and, when more than one file of its name was sent, asks which one is meant (#4223). The
// scene is apps/desktop/src/fixture/bot-tables.ts.
import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import type { HandedFileList } from "../packages/core/src/handed-files.ts";
import { zip } from "../packages/ui/test/docx-fixtures.ts";
import { sheetXml, workbookFiles } from "../packages/ui/test/xlsx-fixtures.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DRAFT = "Is the descent after it steep too?";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const places = (page: Page) =>
  reader(page)
    .locator('[role="grid"] [aria-selected="true"]')
    .evaluateAll((cells) => cells.map((each) => each.getAttribute("data-cell")));
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.getByTestId("quote-chip");
/** The log's row in the conversation, which opens it in the pane. */
const opener = (page: Page) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");

/** Rows 5 and 6 of the log (the table's fourth and fifth), stop to climb. */
const RIDGE = ["3:1", "3:2", "3:3", "4:1", "4:2", "4:3"];

/** The workbook's row in the conversation, which opens it in the pane. */
const budget = (page: Page) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-budget.xlsx", { exact: true }) })
    .locator(".bot-file-open");
const sheet = (page: Page, name: string) => reader(page).getByRole("tab", { name, exact: true });

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Sheets named as an object's own keys are, after one with an ordinary name. */
const NAMES = ["Costs", "constructor", "__proto__", "toString"];
/** A workbook of these sheets, each with its own name in its first row, as base64. */
const workbook = (names: string[]) =>
  Buffer.from(
    zip(
      workbookFiles({
        sheets: names.map((name) => ({
          name,
          xml: sheetXml([
            [{ inline: "Crew" }, { inline: "Work" }],
            [{ inline: "North" }, { inline: name }],
            [{ inline: "South" }, { inline: "Bridge" }],
          ]),
        })),
        strings: [],
      }),
    ),
  ).toString("base64");

/** The host's answer for any file opened from here on: these bytes, of this type. */
const serveFile = (page: Page, data: string, mimeType: string) =>
  page.evaluate(
    ({ data, mimeType }) => {
      const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
        command.type === "readChatFile"
          ? {
              status: "content",
              mimeType,
              bytes: atob(data).length,
              transfer: { id: null, chunks: 1, data },
            }
          : invoke(command as never)) as ClawtrateBridge["invoke"];
    },
    { data, mimeType },
  );

const open = (page: Page, theme: "dark" | "light") =>
  openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed&access=write`, theme);
/**
 * The log, a question quoting it and an answer that names its row 5 (#3880); in
 * `artifact-cited-older` the conversation's older messages aren't loaded.
 */
const openCited = (
  page: Page,
  theme: "dark" | "light",
  scene: "artifact-cited" | "artifact-cited-older" = "artifact-cited",
) => openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=write`, theme);
/** The task's list of files, with another trail-log.csv in the messages not loaded. */
const listOlder = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (async (command: BridgeCommand) => {
      if (command.type !== "listHandedFiles") return invoke(command as never);
      const list = (await invoke(command as never)) as HandedFileList;
      const older = {
        artifactId: "artifact_older_trail_log",
        name: "trail-log.csv",
        mimeType: "text/csv",
        sizeBytes: 180,
        seq: 1,
        at: Date.parse("2026-11-14T09:12:00-05:00"),
      };
      return { files: [...list.files, older], total: list.total + 1 };
    }) as ClawtrateBridge["invoke"];
  });
const focused = (locator: Locator) =>
  locator.evaluate((element) => element === document.activeElement);
const cited = (page: Page) =>
  page.getByTestId("transcript").getByRole("button", { name: "Open trail-log.csv at row 5" });
/** Row 5 of the log, Ridge top, whole: the table's fourth row. */
const RIDGE_TOP = ["3:0", "3:1", "3:2", "3:3", "3:4", "3:5"];

/** The log open in the pane from its row in the conversation, as its table. */
async function show(page: Page) {
  await opener(page).scrollIntoViewIfNeeded();
  await opener(page).click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
}

/**
 * Rows 5 and 6 quoted, and a draft written about them. On a phone the pane is a sheet over the
 * conversation, which gives way to the message field once a passage is quoted: the file opened
 * again there has the same cells selected, quoted.
 */
async function quoteAndWrite(page: Page, phone: boolean) {
  await cell(page, 3, 1).click();
  await cell(page, 4, 3).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(1);
  await field(page).fill(DRAFT);
  if (phone) {
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
    await show(page);
  }
  await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
  await expect.poll(() => places(page)).toEqual(RIDGE);
}

/** The pane's file closed with its Back; on a phone, the pane's sheet closed after it. */
async function closeFile(page: Page, phone: boolean) {
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(reader(page)).toHaveCount(0);
  if (!phone) return;
  await page
    .getByRole("dialog", { name: "Work" })
    .getByRole("button", { name: "Close work panel" })
    .click();
  await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
}

for (const theme of ["dark", "light"] as const)
  for (const size of [WIDE, PHONE])
    test.describe(`asking about a file, ${theme}, ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#3864: the range quoted stays selected beside the draft, through the whole window, back and opening the file again", async ({
        page,
      }) => {
        await open(page, theme);
        await show(page);
        await quoteAndWrite(page, size.phone === true);
        await picture(page, `ask-file-beside-${theme}-${size.name}.png`);

        await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
        await expect.poll(() => places(page)).toEqual(RIDGE);
        await expect(page.locator(".reading-composer").getByTestId("composer-input")).toHaveValue(
          DRAFT,
        );
        await page.getByTestId("reading-bar").getByRole("button", { name: "Close" }).click();
        await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
        await closeFile(page, size.phone === true);
        await show(page);
        await expect.poll(() => places(page)).toEqual(RIDGE);
        await expect(chips(page)).toHaveCount(1);
        await expect(field(page)).toHaveValue(DRAFT);
        await settle(page);
        await picture(page, `ask-file-kept-${theme}-${size.name}.png`);
      });

      test("#3880: an answer naming a row of the quoted table opens it with that row selected", async ({
        page,
      }) => {
        await openCited(page, theme);
        await expect(cited(page)).toHaveText("Open at row 5");
        await cited(page).scrollIntoViewIfNeeded();
        await settle(page);
        await picture(page, `ask-file-cited-${theme}-${size.name}.png`);
        await cited(page).click();
        await expect(reader(page)).toHaveAttribute("data-body", "table");
        await expect.poll(() => places(page)).toEqual(RIDGE_TOP);
        await expect(cell(page, 3, 0)).toBeInViewport();
        await settle(page);
        await picture(page, `ask-file-cited-open-${theme}-${size.name}.png`);
      });

      test("#3880: a row the file doesn't have is said plainly as the file opens", async ({
        page,
      }) => {
        await openCited(page, theme);
        // The log as the host has it now: three legs, so no row 5.
        await serveFile(
          page,
          Buffer.from(
            "leg,stop,km\nL1,Lake car park,0\nL2,Fern gully,3.1\nL3,Ridge top,6.0\n",
          ).toString("base64"),
          "text/csv",
        );
        await cited(page).scrollIntoViewIfNeeded();
        await cited(page).click();
        await expect(reader(page).getByTestId("cited-no-place")).toHaveText(
          "trail-log.csv has no row 5.",
        );
        await expect.poll(() => places(page)).toEqual([]);
        await settle(page);
        await picture(page, `ask-file-cited-no-row-${theme}-${size.name}.png`);
      });

      test("#4223: with older messages not loaded, two files of the name sent are each offered under the line, newest first", async ({
        page,
      }) => {
        await openCited(page, theme, "artifact-cited-older");
        await listOlder(page);
        await cited(page).scrollIntoViewIfNeeded();
        await cited(page).click();
        const line = page.getByTestId("transcript").getByTestId("cited-many");
        await expect(line).toHaveText(
          "More than one trail-log.csv was sent here. Open the one you mean.",
        );
        await expect(line).toBeFocused();
        await expect(reader(page)).toHaveCount(0);
        await expect(
          page.getByRole("list", { name: "trail-log.csv" }).getByRole("button"),
        ).toHaveText([/ · 507 B$/, /^Sat, Nov 14 9:12 AM · 180 B$/]);
        await settle(page);
        await picture(page, `ask-file-cited-many-${theme}-${size.name}.png`);
      });

      test("#3864: a sorted table's quoted row comes back on the same file row after Source and Preview", async ({
        page,
      }) => {
        await open(page, theme);
        await show(page);
        // Sorted by its climb, high to low: Ridge top, the file's row 5, first.
        const climb = reader(page).getByRole("button", { name: "climb_m", exact: true });
        await climb.click();
        await climb.click();
        await expect(cell(page, 0, 1)).toHaveText("Ridge top");
        await cell(page, 0, 0).click();
        await cell(page, 0, 3).click({ modifiers: ["Shift"] });
        await reader(page).getByTestId("ask-about-cells").click();
        await expect(chips(page)).toHaveCount(1);
        if (size.phone) await show(page);
        await reader(page).getByRole("tab", { name: "Source" }).click();
        await reader(page).getByRole("tab", { name: "Preview" }).click();
        await expect(cell(page, 0, 1)).toHaveText("Ridge top");
        await expect.poll(() => places(page)).toEqual(["0:0", "0:1", "0:2", "0:3"]);
        await settle(page);
        await picture(page, `ask-file-sorted-${theme}-${size.name}.png`);
      });

      test("#3864: the Library's search says it matches file names and folders, not the text inside", async ({
        page,
      }) => {
        await open(page, theme);
        await page.getByRole("button", { name: "Show work panel" }).first().click();
        await page.getByRole("tab", { name: "Library" }).click();
        const search = page.getByRole("searchbox", { name: "Search file names and folders" });
        await expect(search).toHaveAttribute("placeholder", "Search file names and folders");
        await search.fill("ridge top");
        await expect(page.getByTestId("library-no-match")).toContainText(
          "No matching filesSearch matches file names and folders, not the text inside files.",
        );
        await settle(page);
        await picture(page, `ask-file-search-${theme}-${size.name}.png`);
      });

      test("#3864: a file whose content is gone says so, with nothing to try again", async ({
        page,
      }) => {
        await open(page, theme);
        // The host's answer for the log: its content no longer kept.
        await page.evaluate(() => {
          const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
          const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
          w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
            command.type === "readChatFile"
              ? { status: "failed", message: "This file is gone.", gone: true }
              : invoke(command as never)) as ClawtrateBridge["invoke"];
        });
        await opener(page).scrollIntoViewIfNeeded();
        await opener(page).click();
        const failed = reader(page).getByTestId("artifact-failed");
        await expect(failed).toHaveText("Couldn't open trail-log.csv. This file is gone.");
        await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await expect(reader(page).getByTestId("artifact-wide")).toHaveCount(0);
        await settle(page);
        await picture(page, `ask-file-gone-${theme}-${size.name}.png`);
      });
    });

for (const size of [WIDE, PHONE])
  test.describe(`quoting cells, dark, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1593: the table, quote chip and sent passage show direction controls as codes", async ({
      page,
    }) => {
      await open(page, "dark");
      const csv = "Item\u200F,ID\nTrail,\u202E123\n";
      await serveFile(page, Buffer.from(csv).toString("base64"), "text/csv");
      await show(page);
      await expect(reader(page).locator('[data-head="0"]')).toHaveText("Item⟨U+200F⟩");
      const id = cell(page, 0, 1);
      await expect(id).toHaveText("⟨U+202E⟩123");
      await id.click();
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`ask-cell-direction-table-dark-${size.name}.png`);
      await reader(page).getByTestId("ask-about-cells").click();
      await expect(chips(page).locator("q")).toHaveText("ID ⟨U+202E⟩123");
      await field(page).fill("Which trail is this?");
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`ask-cell-direction-chip-dark-${size.name}.png`);
      await page.keyboard.press("Enter");
      const sent = page.getByTestId("outgoing").last().locator(".sent-quote-text");
      await expect(sent).toHaveText("ID\n⟨U+202E⟩123");
      await sent.scrollIntoViewIfNeeded();
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`ask-cell-direction-sent-dark-${size.name}.png`);
      const message = await page.evaluate(() => {
        const w = window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } };
        return w.clawtrateFixture.sent.find((command) => command.type === "sendMessage")?.text;
      });
      expect(message).toContain("> ID\n> \u202E123\n");
    });
  });

test.describe("asking about a file, its rules", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3880: the offer is reached by the keyboard, names its file and place, and stays still under reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openCited(page, "dark");
    const offer = cited(page);
    await expect(offer).toHaveAccessibleName("Open trail-log.csv at row 5");
    expect(
      await offer.evaluate((button) => {
        const style = getComputedStyle(button.closest(".cited-place")!);
        return [style.animationName, style.transitionDuration];
      }),
    ).toEqual(["none", "0s"]);
    // From the message field, back along the conversation to the offer under its last answer.
    await field(page).click();
    for (let presses = 0; presses < 40 && !(await focused(offer)); presses += 1)
      await page.keyboard.press("Shift+Tab");
    await expect(offer).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(reader(page)).toHaveAttribute("data-body", "table");
    await expect.poll(() => places(page)).toEqual(RIDGE_TOP);
  });

  test("#3864: quoting the same cells twice adds two passages, by the button and by the key", async ({
    page,
  }) => {
    await open(page, "dark");
    await show(page);
    await cell(page, 3, 1).click();
    const ask = reader(page).getByTestId("ask-about-cells");
    await ask.click();
    await expect(chips(page)).toHaveCount(1);
    // Still selected, the same cell is offered again, and quoted again.
    await expect.poll(() => places(page)).toEqual(["3:1"]);
    await ask.click();
    await expect(chips(page)).toHaveCount(2);
    await cell(page, 3, 1).focus();
    await page.keyboard.press("ControlOrMeta+l");
    await expect(chips(page)).toHaveCount(3);
    await expect(chips(page)).toContainText([
      "trail-log.csvrow 5",
      "trail-log.csvrow 5",
      "trail-log.csvrow 5",
    ]);
    await expect(ask).toBeVisible();
    // A passage removed leaves the others, and the cell still selected.
    await chips(page).first().getByRole("button").click();
    await expect(chips(page)).toHaveCount(2);
    await expect.poll(() => places(page)).toEqual(["3:1"]);
  });

  test("#3864: in a sorted table, another row with the same words is quoted as its own passage", async ({
    page,
  }) => {
    await open(page, "dark");
    await show(page);
    await reader(page).getByRole("button", { name: "leg", exact: true }).click();
    const stops = reader(page).getByRole("gridcell", { name: "Lake car park", exact: true });
    await expect(stops).toHaveCount(2);
    await stops.first().click();
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toHaveCount(1);
    await stops.last().click();
    const other = await stops.last().getAttribute("data-cell");
    await expect.poll(() => places(page)).toEqual([other]);
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toHaveCount(2);
  });

  test("#3864: a quote on a workbook's second sheet keeps its cells there, through closing and opening the file", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await budget(page).click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await sheet(page, "Hours").click();
    await cell(page, 0, 1).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toContainText("sheet Hours");
    const words = await cell(page, 0, 1).innerText();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(reader(page)).toHaveCount(0);
    await budget(page).click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await sheet(page, "Hours").click();
    await expect.poll(() => places(page)).toEqual(["0:1"]);
    await expect(cell(page, 0, 1)).toHaveText(words);
  });

  test("#3864: each sheet keeps its own selection when another sheet's tab is clicked", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await budget(page).click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await sheet(page, "Hours").click();
    await cell(page, 0, 1).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await sheet(page, "Costs").click();
    await cell(page, 1, 0).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toHaveCount(2);
    await sheet(page, "Hours").click();
    await expect.poll(() => places(page)).toEqual(["0:1"]);
    await sheet(page, "Costs").click();
    await expect.poll(() => places(page)).toEqual(["1:0"]);
    await expect(chips(page)).toHaveCount(2);
  });

  test("#1504: each sheet keeps its own sort and filter while the workbook is open", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await budget(page).click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    const filter = reader(page).getByRole("textbox", { name: "Filter rows" });
    const sorted = reader(page).locator("th[aria-sort]");
    await sheet(page, "Hours").click();
    await reader(page).locator('[data-head="0"]').click();
    await expect(sorted).toHaveAttribute("aria-sort", "ascending");
    await sheet(page, "Costs").click();
    await expect(sorted).toHaveCount(0);
    await filter.fill("a");
    await sheet(page, "Hours").click();
    await expect(sorted).toHaveAttribute("aria-sort", "ascending");
    await expect(filter).toHaveValue("");
    await sheet(page, "Costs").click();
    await expect(sorted).toHaveCount(0);
    await expect(filter).toHaveValue("a");
  });

  test("#3864: a sheet named constructor, __proto__ or toString is only a name", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await serveFile(page, workbook(NAMES), XLSX);
    await budget(page).click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    // Costs quoted, then the file closed and opened again: each sheet reads as itself.
    await cell(page, 0, 1).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await budget(page).click();
    await expect.poll(() => places(page)).toEqual(["0:1"]);
    for (const [index, name] of NAMES.entries()) {
      if (index === 0) continue;
      await sheet(page, NAMES[index - 1]!).press("ArrowRight");
      await expect(sheet(page, name)).toHaveAttribute("aria-selected", "true");
      await expect(cell(page, 0, 1)).toHaveText(name);
      expect(await places(page)).toEqual([]);
      // Selected and quoted on this sheet, kept there through another sheet and back.
      await cell(page, 1, 0).click();
      await reader(page).getByTestId("ask-about-cells").click();
      await sheet(page, "Costs").click();
      await expect.poll(() => places(page)).toEqual(["0:1"]);
      await sheet(page, name).click();
      await expect.poll(() => places(page)).toEqual(["1:0"]);
    }
    await expect(chips(page)).toHaveCount(NAMES.length);
    await expect(reader(page).getByTestId("artifact-failed")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("#3864: the Library's search matches a folder in a file's path, as its words say", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&tab=files&files=loaded`, "dark");
    const library = page.locator("#work-tabpanel-files");
    const search = library.getByRole("searchbox", { name: "Search file names and folders" });
    await search.fill("notes/");
    await expect(library.locator(".file-row", { hasText: "media-box.md" }).first()).toBeVisible();
    await search.fill("ridge top");
    await expect(library.getByTestId("library-no-match")).toContainText(
      "Search matches file names and folders, not the text inside files.",
    );
  });
});
