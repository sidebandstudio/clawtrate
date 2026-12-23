// A Markdown heading longer than its outline shows (F-632), with the bound falling inside a joined
// emoji, a flag, a letter with its accent, a sign joined to the space after it, or one character
// longer than the bound: the outline lists and names the heading cut before that character, never
// through it, the report still draws the heading whole, and choosing it still jumps there. The same
// again with no Intl.Segmenter in the page, as in a browser without it: the reader starts, and the
// outline cuts only where it is sure to fall between two characters. The report is made up here
// and read in place of the `artifact-outline` scene's garden plan
// (apps/desktop/src/fixture/bot-outline.ts).
import { test, type Page } from "@playwright/test";
import { OUTLINE_REPORT } from "../apps/desktop/src/fixture/bot-outline.ts";
import type {
  BridgeCommand,
  BridgeResultFor,
  ClawtrateBridge,
} from "../packages/core/src/bridge.ts";
import type { ChatFileRead } from "../packages/core/src/chat-files.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

// 118 characters each, then 117: the outline keeps at most 119 of a longer heading before its
// ellipsis, so its cut falls inside the character after each.
const BEFORE_EMOJI =
  "Harvest rota for the allotment, week by week: who picks the beans, who waters the beds, and who weighs the big squash ";
const BEFORE_FLAG =
  "Seed swap with the neighbours across the lane, who send their beans by post every spring and want ours back in August ";
const BEFORE_ACCENT =
  "Where we meet on Saturdays when the shed is locked and the gate is shut: the corner table by the big window of the caf";
const BEFORE_SIGN =
  "Jars of jam for the stall, by flavour and by week, with the ones we sold, the ones we kept, and the ones we gave away";

/** A woman farmer (woman, joiner, sheaf), a flag (two letters) and an e with its accent after it. */
const EMOJI_HEADING = `${BEFORE_EMOJI}\u{1F469}\u200D\u{1F33E} at the market stall`;
const FLAG_HEADING = `${BEFORE_FLAG}\u{1F1EE}\u{1F1EA} by return post`;
const ACCENT_HEADING = `${BEFORE_ACCENT}e\u0301 on the corner`;
/** A sign written before what it marks, joined to the space after it as one character. */
const SIGN_HEADING = `${BEFORE_SIGN}\u0600 12 jars`;
/** One letter with 119 accents: one character of 120 code points, before more text. */
const LONG_HEADING = `a${"\u0301".repeat(119)} on its own`;

const paragraph =
  "We split the work by bed and by week, wrote it on the shed door, and checked it again on Sunday morning before anyone went home.";
const HEADINGS = [
  "Allotment rota",
  EMOJI_HEADING,
  FLAG_HEADING,
  ACCENT_HEADING,
  SIGN_HEADING,
  LONG_HEADING,
  "Costs",
];
const REPORT = [
  `# ${HEADINGS[0]}`,
  ...HEADINGS.slice(1, -1).flatMap((heading) => [`## ${heading}`, paragraph, paragraph]),
  `## ${HEADINGS.at(-1)}`,
  ...Array.from({ length: 16 }, () => paragraph),
].join("\n\n");

/**
 * The outline's rows as it lists them: each long heading cut before the character it crosses, and
 * the one character longer than the bound shown as an ellipsis alone. Without Intl.Segmenter the
 * sign's row keeps one letter fewer: only a cut between two ASCII characters is sure to be whole.
 */
const rows = (segmenter: boolean) => [
  "Allotment rota",
  `${BEFORE_EMOJI.trimEnd()}…`,
  `${BEFORE_FLAG.trimEnd()}…`,
  `${BEFORE_ACCENT}…`,
  `${segmenter ? BEFORE_SIGN : BEFORE_SIGN.slice(0, -1)}…`,
  "…",
  "Costs",
];
const LEVELS = [1, 2, 2, 2, 2, 2, 2];

const reader = (page: Page) => page.getByTestId("artifact-reader");
const list = (page: Page) => reader(page).getByRole("menu", { name: "Outline" });
const drawn = (page: Page) =>
  reader(page).locator(".reader-preview").locator("h1, h2, h3, h4, h5, h6");

/**
 * The outline scene with the garden plan's read answered with `REPORT`, opened in the reader. The
 * fixture's own reads are left as they are; only that file's bytes change.
 */
async function show(page: Page, segmenter: boolean) {
  await openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed`, "dark");
  // The wire module needs Segmenter at startup. Only the reader runs without it.
  if (!segmenter) await page.evaluate(() => Reflect.deleteProperty(Intl, "Segmenter"));
  await page.evaluate(
    ([garden, report]) => {
      const bridge = (window as unknown as { clawtrateFixture: ClawtrateBridge }).clawtrateFixture;
      const { invoke } = bridge;
      bridge.invoke = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
        const read = await invoke(command);
        if (command.type !== "readChatFile") return read;
        const file = read as ChatFileRead;
        if (file.status !== "content" || atob(file.transfer.data) !== garden) return read;
        const bytes = new TextEncoder().encode(report);
        const data = btoa(String.fromCharCode(...bytes));
        return {
          ...file,
          bytes: bytes.length,
          transfer: { id: null, chunks: 1, data },
        } as BridgeResultFor<C>;
      };
    },
    [OUTLINE_REPORT, REPORT],
  );
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("garden-plan.md", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  await expect(drawn(page).first()).toHaveText("Allotment rota");
}

/** Press Outline: its button in the head, or its item in "More" where it has folded there. */
async function openList(page: Page) {
  const control = reader(page).getByRole("button", { name: "Outline" });
  if ((await control.count()) > 0) await control.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page
      .getByRole("menu", { name: "More actions" })
      .getByRole("menuitem", { name: "Outline", exact: true })
      .click();
  }
  await expect(list(page)).toBeVisible();
}

for (const segmenter of [true, false])
  for (const size of [WIDE, PHONE]) {
    const without = segmenter ? "" : "without Intl.Segmenter, ";
    test.describe(`outline heading graphemes ${size.name}${segmenter ? "" : " without Intl.Segmenter"}`, () => {
      test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

      test(`F-632: ${without}a heading cut at its bound ends on whole characters, never part of one`, async ({
        page,
      }) => {
        await show(page, segmenter);
        expect(await page.evaluate(() => typeof Intl.Segmenter)).toBe(
          segmenter ? "function" : "undefined",
        );
        await openList(page);
        const listed = list(page).getByRole("menuitem");
        const expected = rows(segmenter);
        await expect(listed).toHaveCount(expected.length);
        await expect(listed.locator(".reader-outline-text")).toHaveText(expected);
        for (const [at, text] of expected.entries())
          await expect(listed.nth(at)).toHaveAccessibleName(`${text}, level ${LEVELS[at]}`);
      });

      test(`F-632: ${without}the report draws each cut heading whole, and choosing its row still jumps to it`, async ({
        page,
      }) => {
        await show(page, segmenter);
        // The report's own headings are the text as written, each character whole.
        expect(await drawn(page).allTextContents()).toEqual(HEADINGS);
        for (const at of [1, 4, 5]) {
          await openList(page);
          await list(page).getByRole("menuitem").nth(at).click();
          await expect(list(page)).toBeHidden();
          const target = drawn(page).nth(at);
          await expect(target).toBeFocused();
          const place = await target.evaluate((element) => ({
            gap:
              element.getBoundingClientRect().top -
              document
                .querySelector("[data-testid=artifact-reader] > .files-head")!
                .getBoundingClientRect().bottom,
            scrolled: document.querySelector(".work-sections")!.scrollTop,
          }));
          expect(place.scrolled).toBeGreaterThan(0);
          expect(place.gap).toBeGreaterThanOrEqual(0);
          expect(place.gap).toBeLessThanOrEqual(16);
        }
      });
    });
  }
