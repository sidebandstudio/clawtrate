// Point at parts of a page, list the edits, then apply them together (#3866): on a budget page a
// scripted bot made, with its switch on, an edit is marked on the title and one on a figure, one
// is removed and marked again, and nothing goes to the bot until Apply. The outline around the
// part under the pointer and each pin sit clear of the part's words. Apply sends the person's own
// words as a reply to the page, and the bot is given the page's id with them; while it works the
// list is held and the page stays usable, and its revision replaces the page in place with the
// switch still on. Then a request the bot answers with no page, and one whose page doesn't start,
// each leave the last good version and its values. A note being written keeps its field and its
// words until the person adds or cancels it: through another pick, Done marking, Apply, a restart,
// the page expanded, out of sight or left for another conversation. A page that holds the most
// edits it can says so, and one that draws its parts past its own edges puts nothing over the app.
// The engine is one of this file's own (recording-engine.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { BUDGET, budgetHtml, REVISED_BUDGET } from "../tools/budget-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

const ASK = "Show the club's seedling budget";
const ASK_FOUR = "Show four budgets";
const ASK_SLOWLY = "Show the budget, then check it";
const ASK_WIDE = "Show the seed order";
/** A page whose heading is drawn far past every edge of the page. */
const WIDE_PAGE = `<style>main{position:relative;height:240px}h1{position:absolute;left:-30px;top:-40px;width:3000px;height:900px;margin:0;padding:80px}</style><main><h1 id="title">Seed order</h1></main>`;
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
  if (text === ASK_SLOWLY)
    return [
      {
        type: "tool",
        id: "slow",
        tool: "render_page",
        input: { html: budgetHtml(), title: BUDGET.title },
      },
      // Held until the check lets it go: the page is there while the bot still works.
      { type: "pause", ms: 1000 },
      { type: "say", pieces: ["I've checked it."] },
    ];
  if (text === ASK_FOUR)
    return [
      ...[1, 2, 3, 4].map((n) => ({
        type: "tool" as const,
        id: `budget-${n}`,
        tool: "render_page",
        input: { html: budgetHtml(), title: `Budget ${n}` },
      })),
      { type: "say", pieces: ["Here are four."] },
    ];
  if (text === ASK_WIDE)
    return [
      {
        type: "tool",
        id: "order",
        tool: "render_page",
        input: { html: WIDE_PAGE, title: "Seed order" },
      },
      { type: "say", pieces: ["Here is the order."] },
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
    figure: surface.locator("figure").filter({ hasText: "Spent" }),
    note: host.getByRole("textbox", { name: /^Describe the edit: / }),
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

/** Goes to `task` from the rail, the app not loaded again. */
async function showTask(page: Page, bot: string, task: string) {
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: task })
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

/** A bot of its own with two tasks, the first open, asked `text`. */
async function askNew(page: Page, bot: string, text: string) {
  const botId = await seedBot(own.url, bot);
  await seedTask(own.url, botId, "Seedling budget");
  await seedTask(own.url, botId, "Plant swap");
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  await showTask(page, bot, "Seedling budget");
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** The bot's turn is over: until then its page's message can still be drawn again. */
const turnOver = (page: Page, bot: string) =>
  expect(page.getByRole("button", { name: `Stop ${bot}` })).toHaveCount(0);

/** A budget page from a bot of its own, with its switch on. */
async function budgetOn(page: Page, bot: string) {
  await askNew(page, bot, ASK);
  const { left, toggle } = sheet(page);
  await expect(left).toHaveText(BUDGET.left.off, { timeout: 30_000 });
  await turnOver(page, bot);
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

const UNSENT = "Say who is paying for";

/** Marking on, and a note being written on the title. */
async function writeOnTitle(page: Page) {
  const { host, title, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await title.click();
  await expect(note).toBeFocused();
  await note.fill(UNSENT);
}

/** Picks a part, and waits for the pick to reach the app: the outline under the pointer goes then. */
async function pickChangingNothing(page: Page, part: Locator) {
  const under = sheet(page).host.locator(".page-mark-outline:not([data-chosen])");
  await part.hover();
  await expect(under).toHaveCount(1);
  await part.click();
  await expect(under).toHaveCount(0);
}

test("#3866 a page holding 12 edits says so, a pick there opens nothing, and one removed makes room", async ({
  page,
}) => {
  await budgetOn(page, "Copperfield");
  const { host, title, figure, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  for (let n = 1; n <= 12; n++) await markOn(page, title, `Edit number ${n}`);
  const list = host.getByRole("region", { name: "Pending edits · 12" });
  const full = list.getByRole("status");
  await expect(list.getByRole("listitem")).toHaveCount(12);
  await pickChangingNothing(page, figure);
  await expect(note).toHaveCount(0);
  await expect(full).toHaveText(
    "This page has 12 edits, the most it can hold. Remove one to add another.",
  );
  await list.getByRole("button", { name: "Remove edit 1", exact: true }).click();
  await expect(full).toHaveCount(0);
  await markOn(page, figure, "There is room again");
  await expect(list.getByRole("listitem").last()).toContainText("There is room again");
});

test("#3866 another pick leaves the note being written, and what is typed next goes on in it", async ({
  page,
}) => {
  await budgetOn(page, "Larkspur");
  const { host, title, figure, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  // With nothing written, the field moves to the part just picked.
  await title.click();
  await expect(note).toHaveAccessibleName(/The heading/);
  await figure.click();
  await expect(note).toHaveAccessibleName(/The figure/);
  await expect(note).toBeFocused();
  await note.pressSequentially(UNSENT);
  await pickChangingNothing(page, title);
  await expect(note).toBeFocused();
  await page.keyboard.type(" it");
  await expect(note).toHaveValue(`${UNSENT} it`);
  await expect(note).toHaveAccessibleName(/The figure/);
  // Escape closes it, and marking goes on.
  await note.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Done marking" })).toBeVisible();
});

test("#3866 Done marking leaves a note being written in its field, and closes an empty one", async ({
  page,
}) => {
  await budgetOn(page, "Thornbury");
  const { host, title, toggle, note } = sheet(page);
  await writeOnTitle(page);
  await host.getByRole("button", { name: "Done marking" }).click();
  await expect(host.getByRole("button", { name: "Mark an edit" })).toBeVisible();
  await expect(note).toHaveValue(UNSENT);
  // The page has its pointer back, and the note can still be added.
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toContainText(UNSENT);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await title.click();
  await expect(note).toBeFocused();
  await host.getByRole("button", { name: "Done marking" }).click();
  await expect(note).toHaveCount(0);
});

test("#3866 a note being written stays when its page restarts, and when it is expanded and closed", async ({
  page,
}) => {
  await budgetOn(page, "Marlowe");
  const { host, left, note } = sheet(page);
  await writeOnTitle(page);
  await host.getByRole("button", { name: "Restart page" }).click();
  await expect(left).toHaveText(BUDGET.left.off);
  await expect(note).toHaveValue(UNSENT);
  await host.getByRole("button", { name: "Expand page" }).click();
  await expect(host.locator("dialog:modal")).toBeVisible();
  await expect(note).toHaveValue(UNSENT);
  await host.getByRole("button", { name: "Close expanded page" }).click();
  await expect(host.locator("dialog:modal")).toHaveCount(0);
  await expect(note).toHaveValue(UNSENT);
});

test("#3866 a note being written is there again after another conversation", async ({ page }) => {
  await budgetOn(page, "Quillon");
  const { host, note } = sheet(page);
  await writeOnTitle(page);
  await showTask(page, "Quillon", "Plant swap");
  await expect(page.getByTestId("transcript").getByTestId("interactive-page")).toHaveCount(0);
  await showTask(page, "Quillon", "Seedling budget");
  await expect(note).toHaveValue(UNSENT);
  await expect(note).toHaveAccessibleName(/The heading/);
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toContainText(UNSENT);
});

test("#3866 a note being written stays while its page is out of sight and gives up its frame", async ({
  page,
}) => {
  await askNew(page, "Hazelmere", ASK_FOUR);
  const pages = page.getByTestId("transcript").getByTestId("interactive-page");
  await expect(pages).toHaveCount(4, { timeout: 30_000 });
  await turnOver(page, "Hazelmere");
  const { host, left, note } = sheet(page);
  await host.scrollIntoViewIfNeeded();
  await expect(left).toHaveText(BUDGET.left.off);
  await writeOnTitle(page);
  for (const n of [1, 2, 3]) {
    await pages.nth(n).scrollIntoViewIfNeeded();
    await expect(pages.nth(n).frameLocator("iframe").locator("#left")).toHaveText(BUDGET.left.off);
  }
  await expect(host.locator("iframe")).toHaveCount(0);
  await host.scrollIntoViewIfNeeded();
  await expect(left).toHaveText(BUDGET.left.off);
  await expect(note).toHaveValue(UNSENT);
});

test("#3866 a note written while the bot is still working stays when its turn ends, and typing goes on in it", async ({
  page,
}) => {
  await askNew(page, "Ambleford", ASK_SLOWLY);
  const { host, left, note } = sheet(page);
  await expect(left).toHaveText(BUDGET.left.off, { timeout: 30_000 });
  await writeOnTitle(page);
  own.release();
  await expect(page.getByTestId("transcript").getByText("I've checked it.")).toBeVisible();
  await turnOver(page, "Ambleford");
  await expect(note).toHaveValue(UNSENT);
  await expect(note).toBeFocused();
  await page.keyboard.type(" it");
  await expect(note).toHaveValue(`${UNSENT} it`);
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toContainText(UNSENT);
});

test("#3866 Apply sends only the notes added, and the one being written stays with the version it was written on", async ({
  page,
}) => {
  await budgetOn(page, "Silverbrook");
  const { host, title, figure, status, note } = sheet(page);
  const add = host.getByRole("button", { name: "Add edit" });
  const pending = host.getByRole("region", { name: "Pending edits · 1" });
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await figure.click();
  await note.fill(UNSENT);

  // A revision that doesn't start: the note is there while the bot works, and after.
  next = "broken";
  const asked = own.turns.length;
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await expect(note).toHaveValue(UNSENT);
  // The list is held as it was sent, so the note waits in its field.
  await expect(add).toBeDisabled();
  await note.press("Enter");
  await expect(note).toHaveValue(UNSENT);
  await expect(pending.getByRole("listitem")).toHaveCount(1);
  await expect.poll(() => own.turns.length).toBe(asked + 1);
  own.release();
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(note).toHaveValue(UNSENT);
  await expect(add).toBeEnabled();

  // A reply with no page.
  next = "no page";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("No revised page came back. Your edits are still here.", {
    timeout: 30_000,
  });
  await expect(note).toHaveValue(UNSENT);

  // A revision that starts: its own field opens empty.
  next = "revise";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect.poll(() => own.turns.length).toBe(asked + 3);
  own.release();
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("1 edit applied.");
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await title.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue("");
  expect(own.turns.slice(asked).filter((turn) => turn.includes(UNSENT))).toEqual([]);
});

/** The part of an element that is really drawn, cut by whatever cuts it; null when none is. */
const drawnRect = (locator: Locator): Promise<Rect | null> =>
  locator.evaluate(
    (el) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          const at = entry!.intersectionRect;
          resolve(
            at.width > 0 && at.height > 0
              ? { x: at.x, y: at.y, width: at.width, height: at.height }
              : null,
          );
        });
        observer.observe(el);
      }),
  );

test("#3866 a page that draws its parts past its own edges puts no outline, pin or note over another control", async ({
  page,
}) => {
  await askNew(page, "Winterbourne", ASK_WIDE);
  const { host, title, note } = sheet(page);
  await expect(title).toHaveText("Seed order", { timeout: 30_000 });
  await turnOver(page, "Winterbourne");
  await host.getByRole("button", { name: "Mark an edit" }).click();
  const within = async (mark: Locator) => {
    const frame = (await host.locator("iframe").boundingBox())!;
    const at = await drawnRect(mark);
    if (!at) return true;
    return (
      at.x >= frame.x - 1 &&
      at.y >= frame.y - 1 &&
      at.x + at.width <= frame.x + frame.width + 1 &&
      at.y + at.height <= frame.y + frame.height + 1
    );
  };
  const outline = host.locator(".page-mark-outline");
  await title.hover({ position: { x: 100, y: 100 } });
  await expect(outline).toHaveCount(1);
  expect(await within(outline)).toBe(true);
  await title.click({ position: { x: 100, y: 100 } });
  await note.fill("Cheaper seeds");
  expect(await within(host.locator(".page-mark-outline[data-chosen]"))).toBe(true);
  // The field sits under the page, clear of the page's controls and of the composer.
  const field = (await host.getByRole("group", { name: /^The heading/ }).boundingBox())!;
  for (const control of [
    host.getByRole("button", { name: "Done marking" }),
    host.getByRole("button", { name: "Expand page" }),
    host.locator(".page-edits"),
    page.getByTestId("composer-input"),
  ])
    expect(apart(field, (await control.boundingBox())!)).toBe(true);
  await host.getByRole("button", { name: "Add edit" }).click();
  const pin = host.getByRole("img", { name: /^Edit 1, / });
  await expect(pin).toHaveCount(1);
  expect(await within(pin)).toBe(true);
});
