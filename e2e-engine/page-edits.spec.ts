// Point at parts of a page, list the edits, then apply them together (#3866): on a budget page a
// scripted bot made, with its switch on, an edit is marked on the title and one on a figure, one
// is removed and marked again, and nothing goes to the bot until Apply. The outline around the
// part under the pointer and each pin sit clear of the part's words. Apply sends the person's own
// words as a reply to the page, and the bot is given the page's id with them; while it works the
// list is held and the page stays usable, and its revision replaces the page in place with the
// switch still on. Then a request the bot answers with no page, and one whose page doesn't start,
// each leave the last good version and its values. A note being written keeps its field and its
// words until the person adds or cancels it: through another pick, Done marking, Apply, a restart,
// the page expanded, out of sight or left for another conversation. Everything not sent goes on to
// each new version of the page, where it points at nothing, and nothing is sent twice: not a request
// taken back from the queue, nor one whose send was never confirmed. Save saves the version drawn. A page that holds the most
// edits it can says so, and one that draws its parts past its own edges puts nothing over the app.
// The engine is one of this file's own (recording-engine.ts).
import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { BUDGET, budgetHtml, REVISED_BUDGET } from "../tools/budget-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedTask } from "./seed.ts";
import { turnEnded } from "./turn-ended.ts";

const ASK = "Show the club's seedling budget";
const ASK_FOUR = "Show four budgets";
const ASK_SLOWLY = "Show the budget, then check it";
const ASK_WIDE = "Show the seed order";
const ASK_JOBS = "Show the week's jobs";
/** A list drawn anew at each change, so its rows are other elements each time and after a restart. */
const JOBS_PAGE = `<main><h1>This week</h1><button id="add">Add a job</button><ul id="jobs"></ul></main><script>
const jobs = ["Water the beds", "Mend the gate"];
const draw = () => {
  document.getElementById("jobs").innerHTML = jobs.map((job) => "<li>" + job + "</li>").join("");
};
document.getElementById("add").addEventListener("click", () => {
  jobs.unshift("Count the seedlings");
  draw();
});
draw();
</script>`;
const ASK_SEASON = "Show the season's plan";
/**
 * A plan of two weeks, each drawn anew. In the second a job is added on top, so each row's own name
 * is now another job's, one of two equal rows is gone, and two lines have other words.
 */
const SEASON_PAGE = `<style>main{padding:32px}</style><main><h1>The season</h1><button id="next">Next week</button><div id="plan"></div></main><script>
const jobs = (names) => "<ol>" + names.map((name, n) => '<li id="row-' + n + '">' + name + "</li>").join("") + "</ol>";
const plan = document.getElementById("plan");
plan.innerHTML = jobs(["Water the beds", "Mend the gate"]) +
  "<ul><li>Weed a bed</li><li>Weed a bed</li></ul><p>Task 1</p><p>The gate is open until Friday</p>";
document.getElementById("next").addEventListener("click", () => {
  plan.innerHTML = jobs(["Count the seedlings", "Water the beds", "Mend the gate"]) +
    "<ul><li>Weed a bed</li></ul><p>Task 2</p><p>The gate is shut until Friday</p>";
});
</script>`;
/** Asked in the composer, not through Apply: the bot revises its page for its own reasons. */
const ASK_AGAIN = "Count the seedlings too";
const ASK_BROKEN = "Count the seedlings, badly";
const ASK_AGAIN_SLOWLY = "Count the seedlings when you can";
const ASK_RENAMED = "Give the budget a name of its own";
const ASK_SPOILED = "Clear the switch, badly";
const ASK_STUCK = "Count the seedlings, slowly and badly";
const RENAMED = "Seedling budget";
/** A page whose heading is drawn far past every edge of the page. */
const WIDE_PAGE = `<style>main{position:relative;height:240px}h1{position:absolute;left:-30px;top:-40px;width:3000px;height:900px;margin:0;padding:80px}</style><main><h1 id="title">Seed order</h1></main>`;
const TITLE_EDIT = "Call it “Can we buy seedlings?”";
const FIGURE_EDIT = "Count $25 of seedlings as an extra cost, with a figure of its own.";

const BROKEN_PAGE = `<p>Seedlings</p><script>throw new Error("The seedlings don't add up.")</script>`;
/** One that changes what the person set, then stops before it has started. */
const SPOILED_PAGE = `<p>Seedlings</p><script>localStorage.setItem("deposit", "off");throw new Error("The seedlings don't add up.")</script>`;
/** One that works for two seconds before it fails to start, and says when it begins. */
const STUCK_PAGE = `<p>Seedlings</p><script>console.log("Counting");const end=performance.now()+2000;while(performance.now()<end);throw new Error("The seedlings don't add up.")</script>`;
/** What the bot publishes for each of those. */
const REVISIONS: Record<string, { html: string; title: string }> = {
  [ASK_AGAIN]: { html: budgetHtml(true), title: BUDGET.title },
  [ASK_AGAIN_SLOWLY]: { html: budgetHtml(true), title: BUDGET.title },
  [ASK_RENAMED]: { html: budgetHtml(true), title: RENAMED },
  [ASK_BROKEN]: { html: BROKEN_PAGE, title: BUDGET.title },
  [ASK_SPOILED]: { html: SPOILED_PAGE, title: BUDGET.title },
  [ASK_STUCK]: { html: STUCK_PAGE, title: BUDGET.title },
};
/** The page those revise, by its id. */
let firstPage = "";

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
  if (text === ASK_JOBS)
    return [
      {
        type: "tool",
        id: "jobs",
        tool: "render_page",
        input: { html: JOBS_PAGE, title: "Jobs" },
      },
      { type: "say", pieces: ["Here are the jobs."] },
    ];
  if (text === ASK_SEASON)
    return [
      {
        type: "tool",
        id: "season",
        tool: "render_page",
        input: { html: SEASON_PAGE, title: "The season" },
      },
      { type: "say", pieces: ["Here is the plan."] },
    ];
  const revision = REVISIONS[text];
  if (revision)
    return [
      ...(text === ASK_AGAIN_SLOWLY ? [{ type: "pause" as const, ms: 1000 }] : []),
      {
        type: "tool",
        id: "again",
        tool: "render_page",
        input: { ...revision, revises: firstPage },
      },
      { type: "say", pieces: ["I've counted them."] },
    ];
  const replied = repliedPage(text);
  if (!replied) return undefined;
  if (next === "no page") return [{ type: "say", pieces: ["I couldn't make that change."] }];
  const html = next === "broken" ? BROKEN_PAGE : budgetHtml(true);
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

/** Lets the bot go on, once it has come to its pause: before that there would be nothing to let go. */
async function letGo() {
  await expect.poll(() => own.waiting()).toBe(1);
  own.release();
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

/** A budget page from a bot of its own, with its switch on. */
async function budgetOn(page: Page, bot: string) {
  await askNew(page, bot, ASK);
  const { left, toggle } = sheet(page);
  await expect(left).toHaveText(BUDGET.left.off, { timeout: 30_000 });
  await turnEnded(page, bot);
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
  await letGo();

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
  await letGo();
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
  // Cancel edit closes it, and marking goes on.
  await host.getByRole("button", { name: "Cancel edit" }).click();
  await expect(note).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Done marking" })).toBeVisible();
});

test("#5912: Escape leaves a page note's words in their field, then ends marking, then closes the expanded page", async ({
  page,
}) => {
  await budgetOn(page, "Bramblewood");
  const { host, title, note } = sheet(page);
  const [mark, done] = ["Mark an edit", "Done marking"].map((name) =>
    host.getByRole("button", { name }),
  ) as [Locator, Locator];
  const expanded = host.locator("dialog:modal");
  await writeOnTitle(page);
  await page.keyboard.press("Escape");
  await expect(note).toHaveValue(UNSENT);
  await expect(done).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mark).toBeVisible();
  await expect(note).toHaveValue(UNSENT);

  // Expanded, where a pick puts the cursor back in the note, each Escape does one thing too.
  await host.getByRole("button", { name: "Expand page" }).click();
  await mark.click();
  await title.click();
  await expect(note).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(done).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mark).toBeFocused();
  await expect(expanded).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(expanded).toHaveCount(0);
  await expect(note).toHaveValue(UNSENT);

  // An empty note closes, and the next Escape ends marking.
  await host.getByRole("button", { name: "Cancel edit" }).click();
  await mark.click();
  await title.click();
  await expect(note).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(done).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mark).toBeVisible();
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

/** Waits until each pin sits just outside the top-left corner of the part it was marked on. */
async function expectPinOn(page: Page, pin: Locator, part: Locator) {
  await expect(pin).toHaveCount(1);
  await expect
    .poll(async () => {
      const [at, words] = [await pin.boundingBox(), await partRect(page, part)];
      return at && [words.x - at.x, words.y - at.y].map(Math.round);
    })
    .toEqual([24, 24]);
}
const LOST = "Can't find this part on the page now.";

test("#3902 a pin finds its part again when the page draws it anew and when the page starts over, and the list says when it isn't there", async ({
  page,
}) => {
  await askNew(page, "Ravenglass", ASK_JOBS);
  const { host, surface } = sheet(page);
  const row = (name: string) => surface.locator("li").filter({ hasText: name });
  const add = surface.getByRole("button", { name: "Add a job" });
  await expect(row("Mend the gate")).toHaveCount(1, { timeout: 30_000 });
  await turnEnded(page, "Ravenglass");
  await add.click();
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, row("Mend the gate"), "Do this first");
  await markOn(page, row("Count the seedlings"), "Say how many");
  await host.getByRole("button", { name: "Done marking" }).click();
  const mend = host.getByRole("img", { name: "Edit 1, The row “Mend the gate”" });
  const count = host.getByRole("img", { name: "Edit 2, The row “Count the seedlings”" });
  const items = host.getByRole("region", { name: "Pending edits · 2" }).getByRole("listitem");
  await expectPinOn(page, mend, row("Mend the gate"));
  await expectPinOn(page, count, row("Count the seedlings"));

  // Started over, the page has two rows again, and the added one isn't there.
  await host.getByRole("button", { name: "Restart page" }).click();
  await expect(row("Count the seedlings")).toHaveCount(0);
  await expectPinOn(page, mend, row("Mend the gate"));
  await expect(count).toHaveCount(0);
  await expect(items.nth(1)).toHaveText(`2The row “Count the seedlings”Say how many${LOST}`);
  await expect(items.first()).toHaveText("1The row “Mend the gate”Do this first");

  // Drawn again, it has its pin again, and the other row's pin moves down with its row.
  await add.click();
  await expectPinOn(page, count, row("Count the seedlings"));
  await expectPinOn(page, mend, row("Mend the gate"));
  await expect(host.getByText(LOST)).toHaveCount(0);
});

test("#3902 a part with a name of its own is found with another amount once the page starts over, and one without isn't", async ({
  page,
}) => {
  await budgetOn(page, "Eskdale");
  const { host, surface, left } = sheet(page);
  const summary = surface.locator("#summary");
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, summary, "In euros");
  await markOn(page, surface.locator("figure").filter({ hasText: "Left to spend" }), "Larger");
  await host.getByRole("button", { name: "Restart page" }).click();
  await expect(left).toHaveText(BUDGET.left.off);
  await expect(summary).toHaveText(BUDGET.summary.off);
  await expectPinOn(page, host.getByRole("img", { name: /^Edit 1, / }), summary);
  const items = host.getByRole("region", { name: "Pending edits · 2" }).getByRole("listitem");
  await expect(items.nth(1)).toContainText(LOST);
  await expect(items.first()).not.toContainText(LOST);
  await expect(host.getByRole("img", { name: /^Edit 2, / })).toHaveCount(0);
});

test("#3902 a pin never goes to a part that has the marked one's name, equal words or place, but isn't it", async ({
  page,
}) => {
  await askNew(page, "Muncaster", ASK_SEASON);
  const { host, surface } = sheet(page);
  const gate = surface.locator("li").filter({ hasText: "Mend the gate" });
  const weed = surface.locator("li").filter({ hasText: "Weed a bed" });
  const pin = (n: number) => host.getByRole("img", { name: new RegExp(`^Edit ${n}, `) });
  const items = host.getByRole("region", { name: /^Pending edits/ }).getByRole("listitem");
  await expect(weed).toHaveCount(2, { timeout: 30_000 });
  await turnEnded(page, "Muncaster");
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, gate, "Do this first");
  await markOn(page, weed.nth(1), "Say which");
  await host.getByRole("button", { name: "Done marking" }).click();
  await expectPinOn(page, pin(2), weed.nth(1));

  // The row with the gate's old name has another job now. One of the equal rows is gone, and
  // nothing says which.
  await surface.getByRole("button", { name: "Next week" }).click();
  await expect(weed).toHaveCount(1);
  await expectPinOn(page, pin(1), gate);
  await expect(items.nth(1)).toContainText(LOST);
  await expect(pin(2)).toHaveCount(0);

  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, surface.getByText("Task 2"), "Give it a name");
  await markOn(page, surface.getByText("The gate is shut until Friday"), "Say why");
  // Started over, the first week is back: both equal rows, another task, and the gate open.
  await host.getByRole("button", { name: "Restart page" }).click();
  await expect(weed).toHaveCount(2);
  await expectPinOn(page, pin(1), gate);
  await expectPinOn(page, pin(2), weed.nth(1));
  await expectPinOn(page, pin(4), surface.getByText("The gate is open until Friday"));
  await expect(items.nth(2)).toContainText(LOST);
  await expect(pin(3)).toHaveCount(0);
});

test("#3866 a note being written is there again after another conversation", async ({ page }) => {
  await budgetOn(page, "Quillon");
  const { host, left, note } = sheet(page);
  await writeOnTitle(page);
  await showTask(page, "Quillon", "Plant swap");
  await expect(page.getByTestId("transcript").getByTestId("interactive-page")).toHaveCount(0);
  await showTask(page, "Quillon", "Seedling budget");
  await expect(note).toHaveValue(UNSENT);
  await expect(note).toHaveAccessibleName(/The heading/);
  // The note is under the page, and moves down as the page is drawn again.
  await expect(left).not.toBeEmpty();
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toContainText(UNSENT);
});

test("#3866 a note being written stays while its page is out of sight and gives up its frame", async ({
  page,
}) => {
  await askNew(page, "Hazelmere", ASK_FOUR);
  const pages = page.getByTestId("transcript").getByTestId("interactive-page");
  await expect(pages).toHaveCount(4, { timeout: 30_000 });
  await turnEnded(page, "Hazelmere");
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
  await letGo();
  await expect(page.getByTestId("transcript").getByText("I've checked it.")).toBeVisible();
  await turnEnded(page, "Ambleford");
  await expect(note).toHaveValue(UNSENT);
  await expect(note).toBeFocused();
  await page.keyboard.type(" it");
  await expect(note).toHaveValue(`${UNSENT} it`);
  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toContainText(UNSENT);
});

test("#3866 Apply sends only the notes added, and the one being written is there after each answer", async ({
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
  await letGo();
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(note).toHaveValue(UNSENT);
  await expect(add).toBeEnabled();

  // The next request is a turn of its own, never one the last turn takes in.
  await turnEnded(page, "Silverbrook");

  // A reply with no page.
  next = "no page";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("No revised page came back. Your edits are still here.", {
    timeout: 30_000,
  });
  await expect(note).toHaveValue(UNSENT);

  // A revision that starts.
  next = "revise";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect.poll(() => own.turns.length).toBe(asked + 3);
  await letGo();
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("1 edit applied.");
  await expect(note).toHaveValue(UNSENT);
  await expect(add).toBeEnabled();
  expect(own.turns.slice(asked).filter((turn) => turn.includes(UNSENT))).toEqual([]);
});

/** Asks the bot in the composer, not through Apply, for something that revises its page. */
async function askInChat(page: Page, text: string) {
  firstPage = (await sheet(page).host.getAttribute("data-page"))!;
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** Nothing on the page points at a part: no pin, and no outline around one being written about. */
async function expectNoMarks(page: Page) {
  const { host } = sheet(page);
  await expect(host.getByRole("img", { name: /^Edit / })).toHaveCount(0);
  await expect(host.locator(".page-mark-outline[data-chosen]")).toHaveCount(0);
}

/**
 * Once a page has stopped, holds what each page after it draws until `letStart`: its frame is there
 * with nothing in it yet, as on a slow machine.
 */
async function holdStarts(page: Page) {
  await page.addInitScript(() => {
    if (window === parent) {
      let stopped = false;
      window.addEventListener("message", ({ data, source }) => {
        if (!data?.clawtratePage) return;
        if (data.error) stopped = true;
        if (data.listening && stopped) (source as Window).postMessage({ holdStart: true }, "*");
      });
      return;
    }
    let held = false;
    const waiting: (() => void)[] = [];
    window.addEventListener("message", ({ data }) => {
      if (data?.holdStart) held = true;
      if (!data?.letStart) return;
      held = false;
      for (const go of waiting.splice(0)) go();
    });
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        // Before the display's own listener. An answer to "still there?" passes.
        this.addEventListener("message", (event) => {
          if (!held || event.data?.pong) return;
          event.stopImmediatePropagation();
          waiting.push(() =>
            this.dispatchEvent(new MessageEvent("message", { data: event.data as unknown })),
          );
        });
      }
    };
  });
}
const letStart = (page: Page) =>
  page.evaluate(() => {
    for (const frame of document.querySelectorAll("iframe"))
      frame.contentWindow?.postMessage({ letStart: true }, "*");
  });

test("#4287: a revision that doesn't start leaves Apply where it was while the version before it starts again, and it can be pressed", async ({
  page,
}) => {
  await holdStarts(page);
  await budgetOn(page, "Kirkoswald");
  const { host, title, status } = sheet(page);
  const height = async () => (await host.locator(".interactive-content").boundingBox())?.height;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await host.getByRole("button", { name: "Done marking" }).click();
  const drawn = await height();
  next = "broken";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await letGo();
  await turnEnded(page, "Kirkoswald");
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  // The version before it hasn't drawn anything yet, and keeps its room.
  await expect(title).toHaveCount(0);
  await expect.poll(height).toBe(drawn);
  next = "no page";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("No revised page came back. Your edits are still here.");
  await letStart(page);
  await expect(title).toHaveText(BUDGET.title);
  await expect.poll(height).toBe(drawn);
});

test("#3866 the next note goes on being written while the revision arrives, and is then sent once, without the first", async ({
  page,
}) => {
  await budgetOn(page, "Brookhaven");
  const { host, title, figure, status, note } = sheet(page);
  next = "revise";
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await figure.click();
  await note.pressSequentially("Say who");
  const asked = own.turns.length;
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await expect.poll(() => own.turns.length).toBe(asked + 1);
  // Still writing, with the cursor in the middle of the words.
  await note.focus();
  await page.keyboard.type(" is paying");
  for (const _ of " is paying") await page.keyboard.press("ArrowLeft");
  const cursor = () => note.evaluate((el: HTMLTextAreaElement) => el.selectionStart);
  expect(await cursor()).toBe("Say who".length);
  await letGo();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("1 edit applied.");
  // Typing goes on where the cursor was, and nothing here is pointed at.
  await expect(note).toBeFocused();
  expect(await cursor()).toBe("Say who".length);
  await page.keyboard.type(" exactly");
  await expect(note).toHaveValue("Say who exactly is paying");
  await expect(note).toHaveAccessibleName(/The figure “\$190 Spent Tools and soil”/);
  await expectNoMarks(page);

  await host.getByRole("button", { name: "Add edit" }).click();
  await expect(
    host.getByRole("region", { name: "Pending edits · 1" }).getByRole("listitem"),
  ).toHaveText(["1The figure “$190 Spent Tools and soil”Say who exactly is paying"]);
  await expectNoMarks(page);
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect.poll(() => own.turns.length).toBe(asked + 2);
  await letGo();
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0, {
    timeout: 30_000,
  });
  const given = own.turns.slice(asked);
  expect(given.filter((turn) => turn.includes("Say who exactly is paying"))).toEqual([given[1]]);
  expect(given.filter((turn) => turn.includes("Shorter, please."))).toEqual([given[0]]);
});

test("#3866 edits and a note not sent go on to each version the bot makes, one after another, pointing at nothing there", async ({
  page,
}) => {
  // Which part each pick names, by the id its page gives it.
  await page.addInitScript(() => {
    const picked: number[] = [];
    Object.assign(window, { picked });
    addEventListener("message", ({ data }) => data?.pointed && picked.push(data.pointed.id));
  });
  const picked = () => page.evaluate(() => (window as unknown as { picked: number[] }).picked);
  await budgetOn(page, "Oakhurst");
  const { host, surface, title, figure, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await markOn(page, figure, "In euros");
  await surface.locator("li").filter({ hasText: "Club funds" }).click();
  await note.fill(UNSENT);
  await expect(host.getByRole("img", { name: /^Edit / })).toHaveCount(2);

  const listed = [
    `1The heading “${BUDGET.title}”Shorter, please.`,
    "2The figure “$190 Spent Tools and soil”In euros",
  ];
  const items = host.getByRole("region", { name: "Pending edits · 2" }).getByRole("listitem");
  for (const versions of [1, 2]) {
    await askInChat(page, ASK_AGAIN);
    await expect(
      page.getByTestId("transcript").getByText(`Revised “${BUDGET.title}” in place.`),
    ).toHaveCount(versions, { timeout: 30_000 });
    await turnEnded(page, "Oakhurst");
    await host.scrollIntoViewIfNeeded();
    await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
    await expect(items).toHaveText(listed);
    await expect(note).toHaveValue(UNSENT);
    await expect(note).toHaveAccessibleName(/The row “Club funds \$250”/);
    await expectNoMarks(page);
  }

  // The new page's title has the id the first one's had: only the edit made on it gets a pin.
  await host.getByRole("button", { name: "Add edit" }).click();
  await markOn(page, title, "Warmer");
  const ids = await picked();
  expect(ids.at(-1)).toBe(ids[0]);
  await expect(host.getByRole("img", { name: /^Edit / })).toHaveCount(1);
  await expect(host.getByRole("img", { name: /^Edit 4, The heading/ })).toBeVisible();
});

test("#3866 an Apply that brings no page after another version has arrived gives its edits back on that version", async ({
  page,
}) => {
  await budgetOn(page, "Elmsworth");
  const { host, title, status } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  const asked = own.turns.length;
  await askInChat(page, ASK_AGAIN_SLOWLY);
  await expect.poll(() => own.turns.length).toBe(asked + 1);
  // The bot is busy, so these wait for its turn, which revises the page for another reason.
  next = "no page";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await letGo();
  await expect.poll(() => own.turns.length).toBe(asked + 2);
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("No revised page came back. Your edits are still here.", {
    timeout: 30_000,
  });
  await expect(
    host.getByRole("region", { name: "Pending edits · 1" }).getByRole("listitem"),
  ).toHaveText([`1The heading “${BUDGET.title}”Shorter, please.`]);
  await expect(host.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
  await expectNoMarks(page);
});

test("#3866 a new version that doesn't start leaves the edits and the note where they were", async ({
  page,
}) => {
  await budgetOn(page, "Ferncliff");
  const { host, title, figure, status, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await figure.click();
  await note.fill(UNSENT);
  await host.getByRole("button", { name: "Done marking" }).click();
  await askInChat(page, ASK_BROKEN);
  await turnEnded(page, "Ferncliff");
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(title).toHaveText(BUDGET.title);
  await expect(note).toHaveValue(UNSENT);
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();
  // Still on the version they were written on, so still pointed at.
  await expect(host.getByRole("img", { name: /^Edit 1, The heading/ })).toBeVisible();
  await expect(host.locator(".page-mark-outline[data-chosen]")).toHaveCount(1);
});

test("#3866 a full page's edits and note all go on to its next version, and the limit holds there", async ({
  page,
}) => {
  await budgetOn(page, "Greystone");
  const { host, title, figure, note } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  for (let n = 1; n <= 11; n++) await markOn(page, title, `Edit number ${n}`);
  await figure.click();
  await note.fill(UNSENT);
  await askInChat(page, ASK_AGAIN);
  await turnEnded(page, "Greystone");
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(host.getByRole("region", { name: "Pending edits · 11" })).toBeVisible();
  await expect(note).toHaveValue(UNSENT);
  await host.getByRole("button", { name: "Add edit" }).click();
  const list = host.getByRole("region", { name: "Pending edits · 12" });
  await expect(list.getByRole("listitem").last()).toContainText(UNSENT);
  await expect(list.getByRole("status")).toHaveText(
    "This page has 12 edits, the most it can hold. Remove one to add another.",
  );
  await pickChangingNothing(page, title);
  await expect(note).toHaveCount(0);
});

test("#3866 Save saves the version drawn, under its own name, and says so of that one", async ({
  page,
}) => {
  await budgetOn(page, "Rookhope");
  const { host, title } = sheet(page);
  const said = host.locator(".interactive-status");
  const save = async (name: string) => {
    const [saved] = await Promise.all([
      page.waitForEvent("download"),
      host.getByRole("button", { name: `Save ${name}.html`, exact: true }).click(),
    ]);
    expect(saved.suggestedFilename()).toBe(`${name}.html`);
    await expect(said).toHaveText("Handed to your browser's downloads.");
    return readFileSync((await saved.path())!, "utf8");
  };
  const title1 = `<h1 id="title">${BUDGET.title}</h1>`;
  const title2 = `<h1 id="title">${REVISED_BUDGET.title}</h1>`;
  expect(await save(BUDGET.title)).toContain(title1);
  await askInChat(page, ASK_RENAMED);
  await turnEnded(page, "Rookhope");
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  // The new version hasn't been saved.
  await expect(said).toBeEmpty();
  const saved = await save(RENAMED);
  expect(saved).toContain(title2);
  expect(saved).not.toContain(title1);
});

test("#3866 a revision that changes what was set and then doesn't start leaves the page as the person had it", async ({
  page,
}) => {
  await budgetOn(page, "Swinhope");
  const { host, title, toggle, left, status } = sheet(page);
  await askInChat(page, ASK_SPOILED);
  await turnEnded(page, "Swinhope");
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(title).toHaveText(BUDGET.title);
  await expect(left).toHaveText(BUDGET.left.on);
  await expect(toggle).toBeChecked();
  // One that does start still begins with what the person set.
  await askInChat(page, ASK_AGAIN);
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(left).toHaveText(REVISED_BUDGET.left.on);
});

test("#3866 a request cancelled while it waits gives its edits back, and a version that then arrives leaves them", async ({
  page,
}) => {
  await budgetOn(page, "Thornley");
  const { host, title, status } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  const asked = own.turns.length;
  await askInChat(page, ASK_AGAIN_SLOWLY);
  await expect.poll(() => own.turns.length).toBe(asked + 1);
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  const row = page.getByTestId("shelf-row").filter({ hasText: "Revise “" });
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toHaveCount(0);
  const apply = host.getByRole("button", { name: "Apply 1 edit" });
  await expect(apply).toBeEnabled();
  await letGo();
  await turnEnded(page, "Thornley");
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toBeEmpty();
  await expect(apply).toBeEnabled();
  await expect(host.getByRole("button", { name: "Remove edit 1" })).toBeVisible();
  expect(own.turns.length).toBe(asked + 1);
});

/**
 * The page's bridge socket, tapped before it opens: the first request to revise a page is kept
 * back, and answered as a send whose own answer never came. `arrive` gives it to the host after
 * all.
 */
async function loseFirstApply(page: Page) {
  let kept: { message: string | Buffer; send: (message: string | Buffer) => void } | null = null;
  let id: string | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as {
        id: string;
        command?: { type: string; text?: string };
      };
      if (id !== undefined || !sent.command?.text?.startsWith("Revise “"))
        return server.send(message);
      id = sent.id;
      kept = { message, send: (each) => server.send(each) };
      const answer = { type: "result", id, ok: false, error: "No answer came.", unanswered: true };
      ws.send(JSON.stringify(answer));
    });
    server.onMessage((message) => {
      const got = JSON.parse(String(message)) as { type: string; id?: string };
      if (got.type !== "result" || got.id !== id) ws.send(message);
    });
  });
  return { arrive: () => kept!.send(kept!.message) };
}

test("#3866 a send never confirmed gives the page back, and once it has arrived it clears only the edit it carried", async ({
  page,
}) => {
  const lost = await loseFirstApply(page);
  await budgetOn(page, "Wearhead");
  const { host, title, figure, status } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  const asked = own.turns.length;
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  // Nothing is held: edits can be added, taken away and applied.
  await expect(host.getByRole("button", { name: "Remove edit 1" })).toBeVisible();
  await expect(status).toBeEmpty();
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, figure, "In euros");
  await expect(host.getByRole("button", { name: "Apply 2 edits" })).toBeEnabled();
  expect(own.turns.length).toBe(asked);

  next = "revise";
  lost.arrive();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await letGo();
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(
    host.getByRole("region", { name: "Pending edits · 1" }).getByRole("listitem"),
  ).toHaveText(["1The figure “$190 Spent Tools and soil”In euros"]);
  await expect(host.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
  expect(own.turns.length).toBe(asked + 1);
});

test("#3866 an edit applied again after a send never confirmed stays the person's when the first one turns out to have arrived", async ({
  page,
}) => {
  const lost = await loseFirstApply(page);
  await budgetOn(page, "Cowshill");
  const { host, title, status } = sheet(page);
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  const asked = own.turns.length;
  const apply = host.getByRole("button", { name: "Apply 1 edit" });
  await apply.click();
  await expect(host.getByRole("button", { name: "Remove edit 1" })).toBeVisible();
  // Sent again by the person, and the bot answers it with no page.
  next = "no page";
  await apply.click();
  await expect(status).toHaveText("No revised page came back. Your edits are still here.", {
    timeout: 30_000,
  });
  expect(own.turns.length).toBe(asked + 1);
  next = "revise";
  lost.arrive();
  await expect.poll(() => own.turns.length).toBe(asked + 2);
  await letGo();
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await turnEnded(page, "Cowshill");
  await expect(
    host.getByRole("region", { name: "Pending edits · 1" }).getByRole("listitem"),
  ).toHaveText([`1The heading “${BUDGET.title}”Shorter, please.`]);
  await expect(apply).toBeEnabled();
});

type ReadAnswer = "gone" | "failed" | "pass";
/**
 * The page's bridge socket, tapped before it opens: once `first` names the page, each read of
 * another version is answered as `answer` says at that moment, "pass" letting it through.
 */
const readRevisionsAs = (page: Page, answer: () => ReadAnswer, first: () => string) =>
  readVersionsAs(page, (version) => (first() === "" || version === first() ? "pass" : answer()));
/** The same for every version's read, by its id. */
async function readVersionsAs(page: Page, answer: (version: string) => ReadAnswer) {
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as {
        id: string;
        command?: { type: string; artifactId?: string };
      };
      const read = sent.command?.type === "readChatFile" ? sent.command.artifactId : undefined;
      const now = read === undefined ? "pass" : answer(read);
      if (now === "pass") return server.send(message);
      const value =
        now === "gone"
          ? { status: "failed", message: "This file is gone.", gone: true }
          : { status: "failed", message: "The engine didn't answer." };
      ws.send(JSON.stringify({ type: "result", id: sent.id, ok: true, value }));
    });
    server.onMessage((message) => ws.send(message));
  });
}

test("#4210: an answering page whose contents are gone for good ends Applying and gives the edits back", async ({
  page,
}) => {
  let first = "";
  await readRevisionsAs(
    page,
    () => "gone",
    () => first,
  );
  await budgetOn(page, "Hexham");
  const { host, title, status } = sheet(page);
  first = (await host.getAttribute("data-page"))!;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  next = "revise";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await letGo();
  await turnEnded(page, "Hexham");
  await host.scrollIntoViewIfNeeded();
  await expect(host.getByTestId("handed-note")).toHaveText(
    `Couldn't open ${BUDGET.title}.html. This file is gone.Try again`,
  );
  await expect(status).toBeEmpty();
  await expect(title).toHaveText(BUDGET.title);
  await expect(
    host.getByRole("region", { name: "Pending edits · 1" }).getByRole("listitem"),
  ).toHaveText([`1The heading “${BUDGET.title}”Shorter, please.`]);
  await expect(host.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
});

test("#4210: an answering page whose read only failed keeps Applying, and Try again applies the edits", async ({
  page,
}) => {
  let first = "";
  let read: "failed" | "pass" = "failed";
  await readRevisionsAs(
    page,
    () => read,
    () => first,
  );
  await budgetOn(page, "Alnmouth");
  const { host, title, status } = sheet(page);
  first = (await host.getAttribute("data-page"))!;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  next = "revise";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await letGo();
  await turnEnded(page, "Alnmouth");
  await host.scrollIntoViewIfNeeded();
  const note = host.getByTestId("handed-note");
  await expect(note).toHaveText(
    `Couldn't open ${BUDGET.title}.html. The engine didn't answer.Try again`,
  );
  await expect(status).toHaveText("Applying 1 edit to this page…");
  await expect(title).toHaveText(BUDGET.title);
  read = "pass";
  await note.getByRole("button", { name: "Try again" }).click();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("1 edit applied.");
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0);
});

test("#4210: an answering page that was gone and can be read again applies the edits it holds", async ({
  page,
}) => {
  let first = "";
  let read: ReadAnswer = "gone";
  await readRevisionsAs(
    page,
    () => read,
    () => first,
  );
  await budgetOn(page, "Corbridge");
  const { host, title, status } = sheet(page);
  first = (await host.getAttribute("data-page"))!;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  next = "revise";
  await host.getByRole("button", { name: "Apply 1 edit" }).click();
  await letGo();
  await turnEnded(page, "Corbridge");
  await host.scrollIntoViewIfNeeded();
  await expect(host.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
  read = "pass";
  await host.getByTestId("handed-note").getByRole("button", { name: "Try again" }).click();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(status).toHaveText("1 edit applied.");
  await expect(host.getByRole("region", { name: /^Pending edits/ })).toHaveCount(0);
});

test("#4210: a chat opened again whose page's latest versions can't be read shows the last one that can, with its line and Try again", async ({
  page,
}) => {
  let reads: string[] = [];
  let refused: Record<string, ReadAnswer> = {};
  await readVersionsAs(page, (version) => {
    reads.push(version);
    return refused[version] ?? "pass";
  });
  await budgetOn(page, "Haltwhistle");
  const { host, title, toggle, note: field } = sheet(page);
  const name = host.locator(".interactive-title");
  const line = host.getByTestId("handed-note");
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await title.click();
  await field.fill(UNSENT);
  // A second version with a name of its own, then a third.
  for (const [ask, called] of [
    [ASK_RENAMED, RENAMED],
    [ASK_AGAIN, BUDGET.title],
  ] as const) {
    await askInChat(page, ask);
    await turnEnded(page, "Haltwhistle");
    await host.scrollIntoViewIfNeeded();
    await expect(name).toHaveText(called, { timeout: 30_000 });
    await expect(title).toHaveText(REVISED_BUDGET.title);
  }
  const versions = [...new Set(reads)];
  expect(versions).toHaveLength(3);
  const [a, a2, a3] = versions as [string, string, string];
  const reopen = async () => {
    await showTask(page, "Haltwhistle", "Plant swap");
    await expect(host).toHaveCount(0);
    await showTask(page, "Haltwhistle", "Seedling budget");
    await host.scrollIntoViewIfNeeded();
  };

  refused = { [a3]: "failed" };
  await reopen();
  await expect(name).toHaveText(RENAMED);
  await expect(title).toHaveText(REVISED_BUDGET.title);
  await expect(line).toHaveText(
    `Couldn't open ${BUDGET.title}.html. The engine didn't answer.Try again`,
  );

  // Two that can't be read, one of them gone: the first is drawn, and can be used.
  refused = { [a3]: "gone", [a2]: "failed" };
  await reopen();
  await expect(title).toHaveText(BUDGET.title);
  await expect(line).toHaveText(`Couldn't open ${BUDGET.title}.html. This file is gone.Try again`);
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();
  await expect(field).toHaveValue(UNSENT);
  await expect(toggle).toBeVisible();
  // Try again reads the ones in between again too: the newest that can be read is drawn.
  refused = { [a3]: "gone" };
  await line.getByRole("button", { name: "Try again" }).click();
  await expect(name).toHaveText(RENAMED);
  await expect(line).toContainText("This file is gone.");
  // None can be read: only the line is there. Then the latest can, and it alone is drawn.
  refused = { [a]: "failed", [a2]: "failed", [a3]: "failed" };
  reads = [];
  await reopen();
  await expect.poll(() => [...new Set(reads)]).toEqual([a3, a2, a]);
  await expect(line).toHaveCount(1);
  await expect(host.locator("iframe")).toHaveCount(0);
  refused = {};
  await line.getByRole("button", { name: "Try again" }).click();
  await expect(name).toHaveText(BUDGET.title);
  await expect(title).toHaveText(REVISED_BUDGET.title);
  await expect(line).toHaveCount(0);
  await expect(host.getByRole("region", { name: "Pending edits · 1" })).toBeVisible();
  await expect(field).toHaveValue(UNSENT);
});

test("#4210: a revision that doesn't start leaves the version before it drawn, as the person had it, also when that one can't be read again", async ({
  page,
}) => {
  let first = "";
  const refused: string[] = [];
  await readVersionsAs(page, (version) => {
    if (first === "" || version !== first) return "pass";
    refused.push(version);
    return "failed";
  });
  await budgetOn(page, "Allendale");
  const { host, title, left, toggle, status } = sheet(page);
  first = (await host.getAttribute("data-page"))!;
  await host.getByRole("button", { name: "Mark an edit" }).click();
  await markOn(page, title, "Shorter, please.");
  await host.getByRole("button", { name: "Done marking" }).click();
  await askInChat(page, ASK_BROKEN);
  await turnEnded(page, "Allendale");
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await expect(title).toHaveText(BUDGET.title);
  await expect(left).toHaveText(BUDGET.left.on);
  await expect(toggle).toBeChecked();
  await expect(host.getByText("This page stopped working.")).toHaveCount(0);
  await expect(host.getByTestId("handed-note")).toHaveCount(0);
  await expect(host.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
  await expect(host.getByRole("img", { name: /^Edit 1, The heading/ })).toBeVisible();
});

test("#3925 a version made while the person is in another conversation starts with what they set, and Restart page clears it for good", async ({
  page,
}) => {
  await budgetOn(page, "Wooler");
  const { host, title, left } = sheet(page);
  await askInChat(page, ASK_AGAIN_SLOWLY);
  const task = page
    .getByRole("list", { name: "Wooler's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Seedling budget" });
  await expect(task).toHaveAttribute("data-status", "running");
  await showTask(page, "Wooler", "Plant swap");
  await expect(host).toHaveCount(0);
  await letGo();
  await expect(task).not.toHaveAttribute("data-status", "running");
  await showTask(page, "Wooler", "Seedling budget");
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(left).toHaveText(REVISED_BUDGET.left.on);
  await host.getByRole("button", { name: "Restart page" }).click();
  await expect(left).toHaveText(REVISED_BUDGET.left.off);
  await showTask(page, "Wooler", "Plant swap");
  await expect(host).toHaveCount(0);
  await showTask(page, "Wooler", "Seedling budget");
  await host.scrollIntoViewIfNeeded();
  await expect(left).toHaveText(REVISED_BUDGET.left.off);
});

test("#3925 a version that can be read again starts with what the person set meanwhile on the one before it", async ({
  page,
}) => {
  const reads: string[] = [];
  let refused = "";
  await readVersionsAs(page, (version) => {
    reads.push(version);
    return version === refused ? "failed" : "pass";
  });
  await budgetOn(page, "Belford");
  const { host, title, left, toggle } = sheet(page);
  await askInChat(page, ASK_AGAIN);
  await turnEnded(page, "Belford");
  await host.scrollIntoViewIfNeeded();
  await expect(left).toHaveText(REVISED_BUDGET.left.on, { timeout: 30_000 });
  // Used, it has started, and holds the switch on its own.
  await toggle.click();
  await expect(left).toHaveText(REVISED_BUDGET.left.off);
  await toggle.click();
  await expect(left).toHaveText(REVISED_BUDGET.left.on);
  refused = [...new Set(reads)][1]!;
  await showTask(page, "Belford", "Plant swap");
  await expect(host).toHaveCount(0);
  await showTask(page, "Belford", "Seedling budget");
  await host.scrollIntoViewIfNeeded();
  await expect(title).toHaveText(BUDGET.title);
  await expect(left).toHaveText(BUDGET.left.off);
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.on);
  await toggle.click();
  await expect(left).toHaveText(BUDGET.left.off);
  refused = "";
  await host.getByTestId("handed-note").getByRole("button", { name: "Try again" }).click();
  await expect(title).toHaveText(REVISED_BUDGET.title, { timeout: 30_000 });
  await expect(left).toHaveText(REVISED_BUDGET.left.off);
});

test("#3925 a version left before it started, which then doesn't start, leaves the page before it as the person had it", async ({
  page,
}) => {
  await budgetOn(page, "Rothbury");
  const { host, title, left, status } = sheet(page);
  // Away the moment the new version begins its work, once.
  await page
    .getByRole("list", { name: "Rothbury's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Plant swap" })
    .evaluate((task) =>
      window.addEventListener("message", function away(event) {
        if (!event.data?.clawtratePage || event.data.log !== "Counting") return;
        window.removeEventListener("message", away);
        document.body.dataset.away = "true";
        (task as HTMLElement).click();
      }),
    );
  await askInChat(page, ASK_STUCK);
  await expect
    .poll(async () => {
      // Drawn only once it is seen.
      await host.evaluateAll(([page]) => page?.scrollIntoView());
      return page.locator("body").getAttribute("data-away");
    })
    .toBe("true");
  await expect(host).toHaveCount(0);
  await showTask(page, "Rothbury", "Seedling budget");
  await turnEnded(page, "Rothbury");
  await host.scrollIntoViewIfNeeded();
  await expect(status).toHaveText(
    "The revised page didn't start. This is the last version that worked.",
    { timeout: 30_000 },
  );
  await expect(title).toHaveText(BUDGET.title);
  await expect(left).toHaveText(BUDGET.left.on);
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
  await turnEnded(page, "Winterbourne");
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
