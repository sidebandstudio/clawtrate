// Point at parts of a page and list the edits (#3866): on a budget page a scripted bot made, with
// its switch on, an edit is marked on the title and one on a figure, one is removed and marked
// again, and nothing goes to the bot. The outline around the part under the pointer and each pin
// sit clear of the part's words. "Mark an edit" is shown here by the end-to-end build only
// (page-edits.ts). The engine is one of this file's own (recording-engine.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { BUDGET, budgetHtml } from "../tools/budget-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

const ASK = "Show the club's seedling budget";
const TITLE_EDIT = "Call it “Can we buy seedlings?”";
const FIGURE_EDIT = "Count $25 of seedlings as an extra cost, with a figure of its own.";

let own: RecordingEngine;

function answer(text: string): ScriptStep[] | undefined {
  if (text !== ASK) return undefined;
  return [
    {
      type: "tool",
      id: "budget",
      tool: "render_page",
      input: { html: budgetHtml(), title: BUDGET.title },
    },
    { type: "say", pieces: ["Here is the budget."] },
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

test("#3866 edits marked on the title and a figure are listed and counted, and nothing goes to the bot", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Fernhollow");
  await seedTask(own.url, botId, "Seedling budget");
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Fernhollow(,|$)/ })
    .click();
  await page
    .getByRole("list", { name: "Fernhollow's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Seedling budget" })
    .click();
  const field = page.getByTestId("composer-input");
  await field.fill(ASK);
  await field.press("Enter");
  const { host, surface, title, toggle, left, status } = sheet(page);
  await expect(left).toHaveText(BUDGET.left.off, { timeout: 30_000 });
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.on);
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
  await expect(status).toHaveCount(0);
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.off);
  await expect(host.getByRole("region", { name: "Pending edits · 2" })).toBeVisible();

  // Remove all empties the list.
  await host.getByRole("button", { name: "Remove all" }).click();
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0);
  await expect(host.getByRole("img", { name: /^Edit / })).toHaveCount(0);
  expect(own.turns.length).toBe(asked);
});
