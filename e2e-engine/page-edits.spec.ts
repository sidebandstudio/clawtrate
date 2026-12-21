// Point at parts of a page, list the edits, then apply them together (#3866): on a budget page a
// scripted bot made, with its switch on, an edit is marked on the title and one on a figure, one
// is removed and marked again, and nothing goes to the bot until Apply. The outline around the
// part under the pointer and each pin sit clear of the part's words. Apply sends the person's own
// words as a reply to the page, and the bot is given the page's id with them; while it works the
// list is held and the page stays usable, and its revision replaces the page in place with the
// switch still on. Then a request the bot answers with no page, and one whose page doesn't start,
// each leave the last good version and its values. The engine is one of this file's own
// (recording-engine.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { BUDGET, budgetHtml, REVISED_BUDGET } from "../tools/budget-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

const ASK = "Show the club's seedling budget";
const TITLE_EDIT = "Call it “Can we buy seedlings?”";
const FIGURE_EDIT = "Count $25 of seedlings as an extra cost, with a figure of its own.";

/** What the bot does with the next request to revise: revise it, say no page, or send a broken one. */
let next: "revise" | "no page" | "broken" = "revise";

let own: RecordingEngine;

/** The page a request replies to, as the engine names it to the bot. */
const repliedPage = (text: string) =>
  /^> Replying to your page "([^"]+)" \(id ([^)]+)\)\n\n/.exec(text);

function answer(text: string): ScriptStep[] | undefined {
  if (text === ASK)
    return [
      {
        type: "tool",
        id: "budget",
        tool: "render_page",
        input: { html: budgetHtml(), title: BUDGET.title },
      },
      { type: "say", pieces: ["Here is the budget."] },
    ];
  const replied = repliedPage(text);
  if (!replied) return undefined;
  if (next === "no page") return [{ type: "say", pieces: ["I couldn't make that change."] }];
  const html =
    next === "broken"
      ? `<p>Seedlings</p><script>throw new Error("The seedlings don't add up.")</script>`
      : budgetHtml(true);
  return [
    // Held until the check lets it go, so the page is seen while the bot works.
    { type: "pause", ms: 1000 },
    {
      type: "tool",
      id: "revise",
      tool: "render_page",
      input: { html, title: BUDGET.title, revises: replied[2] },
    },
    { type: "say", pieces: ["I've revised the page."] },
  ];
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  own = await startRecordingEngine({ answer });
});
test.afterAll(async () => own?.stop());

function sheet(page: Page) {
  const host = page.getByTestId("transcript").getByTestId("interactive-page").first();
  const surface = host.frameLocator("iframe");
  return {
    host,
    surface,
    title: surface.locator("#title"),
    toggle: surface.getByRole("switch", { name: BUDGET.toggle }),
    left: surface.locator("#left"),
    status: host.locator(".page-edits-status"),
  };
}

async function markOn(page: Page, target: Locator, note: string) {
  const { host } = sheet(page);
  await target.click();
  const field = host.getByRole("textbox", { name: /^Describe the edit: / });
  await expect(field).toBeFocused();
  await field.fill(note);
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(field).toHaveCount(0);
}

type Rect = { x: number; y: number; width: number; height: number };
/** Where a part of the page is drawn, in the conversation's coordinates. */
async function partRect(page: Page, part: Locator): Promise<Rect> {
  const frame = (await page
    .getByTestId("interactive-page")
    .first()
    .locator("iframe")
    .boundingBox())!;
  const own = await part.evaluate((el) => {
    const at = el.getBoundingClientRect();
    return { x: at.x, y: at.y, width: at.width, height: at.height };
  });
  return { ...own, x: own.x + frame.x, y: own.y + frame.y };
}
const apart = (a: Rect, b: Rect) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

/** A budget page from a bot of its own, with its switch on. */
async function budgetOn(page: Page, bot: string) {
  const botId = await seedBot(own.url, bot);
  await seedTask(own.url, botId, "Seedling budget");
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: "Seedling budget" })
    .click();
  const field = page.getByTestId("composer-input");
  await field.fill(ASK);
  await field.press("Enter");
  const { left, toggle } = sheet(page);
  await expect(left).toHaveText(BUDGET.left.off, { timeout: 30_000 });
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.on);
}

test("#3866 edits marked on the title and a figure are listed and counted, and nothing goes to the bot", async ({
  page,
}) => {
  await budgetOn(page, "Fernhollow");
  const { host, surface, title, toggle, left, status } = sheet(page);
  const asked = own.turns.length;

  await host.getByRole("button", { name: "Mark an edit" }).click();
  await expect(host.getByRole("button", { name: "Done marking" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(status).toHaveText("Pick a part of the page to mark an edit there.");

  // The outline around the part under the pointer keeps the search ring's room from its words.
  await title.hover();
  const outline = host.locator(".page-mark-outline");
  await expect(outline).toHaveCount(1);
  const heading = await partRect(page, title);
  await expect
    .poll(async () => {
      const ring = (await outline.boundingBox())!;
      return [ring.x - heading.x, ring.y - heading.y, ring.width - heading.width].map(Math.round);
    })
    .toEqual([0, 0, 0]);
  expect(await outline.evaluate((el) => getComputedStyle(el).outlineOffset)).toBe("2px");
  expect(await outline.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
  // The pointer leaving the page takes the outline away.
  await page.mouse.move(0, 0);
  await expect(outline).toHaveCount(0);

  // While marking, pressing the switch marks it and never turns it off.
  await markOn(page, title, TITLE_EDIT);
  const figure = surface.locator("figure").filter({ hasText: "Spent" });
  await markOn(page, figure, FIGURE_EDIT);
  await expect(toggle).toBeChecked();
  const list = host.getByRole("region", { name: "Pending edits · 2" });
  await expect(list.getByRole("listitem")).toHaveText([
    `1The heading “${BUDGET.title}”${TITLE_EDIT}`,
    `2The figure “$190 Spent Tools and soil”${FIGURE_EDIT}`,
  ]);
  const pin1 = host.getByRole("img", { name: /^Edit 1, The heading/ });
  const pin2 = host.getByRole("img", { name: /^Edit 2, The figure/ });
  await expect(pin1).toBeVisible();
  await expect(pin2).toBeVisible();
  // Each pin sits just outside its part's top-left corner, clear of its words.
  for (const [pin, part] of [
    [pin1, title],
    [pin2, figure],
  ] as const) {
    const at = (await pin.boundingBox())!;
    const words = await partRect(page, part);
    expect(apart(at, words)).toBe(true);
    expect(at.x + at.width).toBeLessThanOrEqual(words.x);
    expect(at.y + at.height).toBeLessThanOrEqual(words.y);
    expect(words.x - (at.x + at.width)).toBeLessThan(8);
  }

  // One taken away and marked again: the count follows, and nothing has gone to the bot.
  await list.getByRole("button", { name: "Remove edit 1" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();
  await expect(host.getByRole("img", { name: /^Edit 1, The figure/ })).toBeVisible();
  await markOn(page, title, TITLE_EDIT);
  await expect(host.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();

  // Expanded and back, the edits are still there.
  await host.getByRole("button", { name: "Expand page" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(host.locator("dialog:modal")).toHaveCount(0);

  // Done marking gives the page back: the switch works again, and the list stays.
  await host.getByRole("button", { name: "Done marking" }).click();
  await expect(status).toBeEmpty();
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.off);
  await expect(host.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();

  // Remove all empties the list.
  await host.getByRole("button", { name: "Remove all" }).click();
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0);
  await expect(host.getByRole("img", { name: /^Edit / })).toHaveCount(0);
  expect(own.turns.length).toBe(asked);
});

test("#3866 Apply sends the person's own words as a reply to the page, holds the list, and the revision keeps the switch", async ({
  page,
}) => {
  await budgetOn(page, "Brambleford");
  const { host, surface, title, toggle, left, status } = sheet(page);
  const transcript = page.getByTestId("transcript");
  const asked = own.turns.length;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, TITLE_EDIT);
  await markOn(page, surface.locator("figure").filter({ hasText: "Spent" }), FIGURE_EDIT);
  await host.getByRole("button", { name: "Apply 2 edits" }).click();
  await expect(status).toHaveText("Applying 2 edits to this page…");

  // While it works the list is held as it was sent: nothing can be taken away.
  await expect(host.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();
  await expect(host.getByRole("button", { name: /^Remove edit/ })).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Remove all" })).toHaveCount(0);

  // The bubble holds the person's own words only, with every name in opening and closing quotes.
  const words = [
    `Revise “${BUDGET.title}” with these 2 edits:`,
    `1. The heading “${BUDGET.title}”: ${TITLE_EDIT}`,
    `2. The figure “$190 Spent Tools and soil”: ${FIGURE_EDIT}`,
  ].join("\n");
  const sent = transcript.getByTestId("transcript-turn").filter({ hasText: "Revise “" }).last();
  await expect(sent.locator(".bubble p")).toHaveText([
    `Revise “${BUDGET.title}” with these 2 edits:`,
  ]);
  await expect(sent.locator(".bubble").getByRole("listitem")).toHaveText([
    `The heading “${BUDGET.title}”: ${TITLE_EDIT}`,
    `The figure “$190 Spent Tools and soil”: ${FIGURE_EDIT}`,
  ]);
  await expect(sent).not.toContainText("revises");
  await expect(sent).not.toContainText("localStorage");
  // The page goes with it as the message it replies to, not as words in the bubble.
  await expect(sent.getByTestId("reply-quote")).toContainText(`${BUDGET.title}.html`);

  // The bot is given the page's name and id ahead of the person's words.
  await expect.poll(() => own.turns.length).toBe(asked + 1);
  const request = own.turns.at(-1)!;
  const replied = repliedPage(request);
  expect(replied?.[1]).toBe(BUDGET.title);
  expect(request.slice(replied![0].length)).toBe(words);

  // The version on screen stays readable and usable while the bot works.
  await expect(title).toHaveText(BUDGET.title);
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.off);
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.on);
  own.release();

  // A revision is drawn once its page is in sight, starting with what was set in its frame.
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(toggle).toBeChecked();
  await expect(left).toHaveText(REVISED_BUDGET.left.on);
  await expect(status).toHaveText("2 edits applied.");
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0);
  // The revision's own message points back to the page it revised, once that has started.
  const revisedHere = transcript.getByText(`Revised “${BUDGET.title}” in place.`);
  await expect(revisedHere).toHaveCount(1);
  await expect(transcript.getByTestId("interactive-page")).toHaveCount(1);

  // A request the bot answers with no page leaves the revised page and its switch.
  next = "no page";
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("No revised page came back. Your edits are still here.", {
    timeout: 30_000,
  });
  await expect(title).toHaveText(REVISED_BUDGET.title);
  await expect(toggle).toBeChecked();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();

  // One whose page doesn't start leaves the last version that did, and its values, and its
  // message never says it was revised in place.
  next = "broken";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  own.release();
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(title).toHaveText(REVISED_BUDGET.title);
  await expect(toggle).toBeChecked();
  await expect(left).toHaveText(REVISED_BUDGET.left.on);
  await expect(revisedHere).toHaveCount(1);
});
