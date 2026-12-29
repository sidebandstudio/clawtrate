// The conversation's last checks that ran only against a gateway, on the engine: the rail and the
// drawer at each width, a dropped engine, steps and their failures, narration, reactions, drafts,
// a long reply, typed stops, task names, approvals on two devices, tasks a bot starts or reads, and
// steers. The agent is the file's own engine's (script-engine.ts), which plays the script its
// message names; state is read back from the engine through a second viewer (viewer.ts).

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { annotatedDocx, siteNotesDocx } from "../packages/ui/test/docx-fixtures.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { answeredAs, answerFromBoth, watchAnswer } from "./answers.ts";
import { dragFromSearch } from "./drag-from-search.ts";
import { openRunActions } from "./run-actions.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";
import { STEER_ME } from "../apps/desktop/src/engine/scripted-agents.ts";
import { attachFiles, HANDED_OVER } from "./handed.ts";
import {
  HEDGE,
  LONG_REPLY,
  REPORT,
  SAID,
  startScriptEngine,
  SWEEP,
  type ScriptEngine,
} from "./script-engine.ts";
import { openViewer, sendFrom } from "./viewer.ts";
import { settingsPage } from "./settings-page.ts";

let own: ScriptEngine;
test.beforeAll(async () => {
  own = await startScriptEngine({ nameTask: (text) => namedFrom(text) });
});
test.afterAll(async () => {
  await own?.stop();
});

/** The name the agent gives a task: from the person's first words. */
function namedFrom(text: string): string {
  const asked = /The person wrote:\n(.*)/.exec(text)?.[1] ?? "";
  if (/\bcan't be named\b/i.test(asked)) throw new Error("no model can name this");
  return `About ${asked.replace(/[.?!]+$/, "").toLowerCase()}`;
}

const HELLO = "Hello from the scripted bot.";
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
const taskRow = (page: Page, bot: string, title: string) =>
  tasksOf(page, bot).getByTestId("task").filter({ hasText: title });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  // After a reconnect the draft is editable while the chat is still syncing.
  await expect(page.getByTestId("send")).toBeEnabled();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

/** The bot's task named `title` open, from the rail. */
async function openTask(page: Page, bot: string, title: string): Promise<void> {
  await page.goto(own.url);
  const row = botRow(page, bot);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await taskRow(page, bot, title).click();
  await expect(page.getByRole("button", { name: `${bot}, ${title}. Show details.` })).toBeVisible();
  await expect(field(page)).toBeVisible();
}

/** The bot `botId`'s new task named `title`, open. */
async function botWithTaskOf(page: Page, bot: string, botId: string, title: string) {
  const key = await seedTask(own.url, botId, title);
  await openTask(page, bot, title);
  return key;
}

/** A bot of its own with a task named `title`, open. */
async function botWithTask(page: Page, bot: string, title: string) {
  const botId = await seedBot(own.url, bot);
  return { botId, key: await botWithTaskOf(page, bot, botId, title) };
}

/** The engine's record of the task `key`, as another viewer holds it once it has opened it. */
async function recorded<T>(key: string, read: (state: ClawtrateState) => T): Promise<T> {
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    await expect.poll(() => viewer.state().transcripts[key]?.status).toBe("ready");
    return read(viewer.state());
  } finally {
    viewer.close();
  }
}

/** Turns on Show commands, this device's setting in Advanced (#3888): each action is a card of its own. */
async function turnOn(page: Page, name: "Show commands" | "Show thinking"): Promise<void> {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  const control = settings.getByRole("switch", { name });
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

const showCommands = (page: Page) => turnOn(page, "Show commands");

/** Escape from the focused control: an "i" whose card focus opened is put away first, then Escape. */
async function escapeFromFocus(page: Page): Promise<string> {
  const active = page.locator(":focus");
  const name =
    (await active.getAttribute("aria-label")) ?? (await active.getAttribute("role")) ?? "?";
  if ((await active.getAttribute("aria-expanded")) === "true" && name.startsWith("About ")) {
    await page.keyboard.press("Escape");
    await expect(active, `the card of ${name}`).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "open");
  }
  await page.keyboard.press("Escape");
  return name;
}

async function taskMenu(page: Page, bot: string, title: string): Promise<void> {
  await taskRow(page, bot, title).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
}

/** A thread's link dropped on the composer under the app's own drag type, as a row's drag does. */
async function dropThread(page: Page, link: string): Promise<void> {
  await page.evaluate((data) => {
    const transfer = new DataTransfer();
    transfer.setData("application/x-clawtrate-thread", data);
    transfer.setData("text/plain", data);
    const box = document.querySelector(".composer-box")!;
    for (const name of ["dragover", "drop"])
      box.dispatchEvent(
        new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
  }, link);
}

/** New task beside `bot`: the new task open, its composer focused. */
async function newTaskFromPlus(page: Page, bot: string): Promise<void> {
  await page.getByRole("button", { name: `New task with ${bot}`, exact: true }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("New task");
  await expect(field(page)).toBeFocused();
}

/** The bot's tasks the engine lists, main left out, as another viewer reads them. */
async function listedTasks(botId: string) {
  const viewer = await openViewer(own.url);
  try {
    await expect.poll(() => viewer.state().tasksByBot[botId] !== undefined).toBe(true);
    return viewer.state().tasksByBot[botId]!.filter((task) => !task.isMain);
  } finally {
    viewer.close();
  }
}

/** The bot's main tasks the engine lists, as another viewer reads them. */
async function mains(botId: string): Promise<string[]> {
  const viewer = await openViewer(own.url);
  try {
    await expect.poll(() => viewer.state().tasksByBot[botId] !== undefined).toBe(true);
    return viewer
      .state()
      .tasksByBot[botId]!.filter((task) => task.isMain)
      .map((task) => task.key);
  } finally {
    viewer.close();
  }
}

test("two tabs on one host each show a task's transcript: one opened while the other has it open, and one reloaded while the other holds it", async ({
  page,
}) => {
  await botWithTask(page, "Kestrel", "Disk almost full");
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  const second = await page.context().newPage();
  await openTask(second, "Kestrel", "Disk almost full");
  await expect(said(second, "Say hello")).toHaveCount(1);
  await expect(said(second, HELLO)).toHaveCount(1);
  await second.reload();
  await botRow(second, "Kestrel").click();
  await taskRow(second, "Kestrel", "Disk almost full").click();
  await expect(said(second, HELLO)).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
  await second.close();
});

test("F-076: find matches a phrase from the bot's reply across its bold text", async ({ page }) => {
  await botWithTask(page, "Plover", "Disk report");
  await send(page, "Give me the bold figure");
  await expect(transcript(page).locator(".msg .bubble strong", { hasText: "61%" })).toBeVisible();
  await transcript(page).focus();
  await page.keyboard.press("ControlOrMeta+F");
  await page.getByRole("textbox", { name: "Find in conversation" }).fill("the disk is now at 61%");
  await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
  const current = await page.evaluate(() => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    return [...(registry.get("clawtrate-find-current") ?? [])][0]?.toString();
  });
  expect(current).toBe("The disk is now at 61%");
});

test("F-097: a typed Stop now stops the turn through the engine, as the Stop button does", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Dunlin", "Old logs");
  await send(page, "Please wait while you go through the old logs");
  await expect(said(page, "Working on it.")).toBeVisible();
  const before = own.interrupts();
  await field(page).fill("Stop now");
  await field(page).press("Enter");
  await expect(page.getByRole("button", { name: "Stop Dunlin" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toBeVisible();
  // The words were Stop, not a message: none reached the task or the agent.
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([
    "Please wait while you go through the old logs",
  ]);
  expect(own.turns.map((turn) => turn.text)).not.toContain("Stop now");
  expect(own.interrupts()).toBe(before + 1);
  expect(await recorded(key, (state) => state.transcripts[key]!.runs.at(-1)!.state)).toBe(
    "stopped",
  );
});

test("a dropped engine keeps the shell and shows one status strip, then the engine comes back", async ({
  page,
}) => {
  await botWithTask(page, "Godwit", "Strip");
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  const before = await page.locator(".rail").boundingBox();
  await own.drop();
  try {
    const strip = page.getByTestId("status-strip");
    await expect(strip).toHaveCount(1);
    await expect(strip).toContainText(/onnecting to /);
    await expect(said(page, HELLO)).toHaveCount(1);
    // The strip floats; nothing moves.
    expect(await page.locator(".rail").boundingBox()).toEqual(before);
  } finally {
    await own.back();
  }
  await expect(page.getByTestId("status-strip").filter({ hasText: /onnecting to / })).toHaveCount(
    0,
  );
  await send(page, "Say hello again");
  await expect(said(page, HELLO)).toHaveCount(2);
});

test("F-015 F-017 F-019 F-031 F-425: the rail lists the engine's bots by recent activity, each its picture and name with its label, no star, and no preview or time", async ({
  page,
}) => {
  const names = ["Sanderling", "Turnstone", "Redshank"];
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = await seedBot(own.url, name);
  await seedCommand(own.url, (stamp) => ({
    type: "setBotLabel",
    botId: ids.Turnstone,
    label: "operations",
    seen: null,
    stamp,
  }));
  // A turn in each, Turnstone's last: the record's latest activity orders the rail.
  const viewer = await openViewer(own.url);
  try {
    for (const name of ["Redshank", "Sanderling", "Turnstone"]) {
      const key = await seedTask(own.url, ids[name]!, `${name}'s errand`);
      await viewer.call({ type: "openSession", key });
      await viewer.call({
        type: "sendMessage",
        key,
        text: "Say hello",
        mode: "auto",
        attachmentIds: [],
      });
      await expect
        .poll(() => viewer.state().transcripts[key]?.runs.at(-1)?.state)
        .toBe("completed");
    }
    const latest = (name: string) =>
      Math.max(...(viewer.state().tasksByBot[ids[name]!] ?? []).map((task) => task.updatedAt ?? 0));
    const expected = [...names].sort((a, b) => latest(b) - latest(a));
    await page.goto(own.url);
    const shown = async () =>
      (await page.locator(".bot-list .bot .bot-name").allTextContents()).filter((name) =>
        names.includes(name),
      );
    await expect.poll(shown).toEqual(expected);
  } finally {
    viewer.close();
  }
  await expect(page.getByRole("button", { name: /^Sort bots/ })).toHaveAccessibleName(
    "Sort bots: Recent activity",
  );
  for (const name of names) {
    const row = botRow(page, name);
    // F-015: the engine lifts no bot: no star on any.
    await expect(row.getByTestId("primary-star")).toHaveCount(0);
    // F-019: the label the engine keeps, and none where it has none.
    if (name === "Turnstone") await expect(row.locator(".bot-label")).toHaveText("operations");
    else await expect(row.locator(".bot-label")).toHaveCount(0);
    // F-017: the picture and the name, and no preview of the latest message or time.
    await expect(row.locator(".presence")).toBeVisible();
    await expect(row.locator(".bot-name")).toHaveText(name);
    await expect(row.locator("time")).toHaveCount(0);
  }
  await expect(page.getByTestId("primary-star")).toHaveCount(0);
  // F-425: the open bot's tasks show their titles and times under the bots, and the open bot is
  // remembered.
  await botRow(page, "Redshank").click();
  const tasks = tasksOf(page, "Redshank").getByTestId("task");
  await expect(tasks.filter({ hasText: "Redshank's errand" })).toBeVisible();
  await expect(tasks.locator(".task-time")).toHaveText(Array(await tasks.count()).fill("now"));
  await botRow(page, "Sanderling").press("Enter");
  await expect(tasksOf(page, "Sanderling")).toBeVisible();
  await page.reload();
  await expect(botRow(page, "Sanderling")).toHaveAttribute("aria-current", "true");
  await expect(tasksOf(page, "Sanderling")).toBeVisible();
});

test("F-059 F-063: a task on the engine shows no context line, and a stamp separates its blocks", async ({
  page,
}) => {
  await botWithTask(page, "Avocet", "Context and stamps");
  await send(page, "Say hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  // The engine reports no context figure for a task: no line at all, running or done.
  await expect(page.getByTestId("task-context")).toHaveCount(0);
  await expect(page.getByText(/^Context:/)).toHaveCount(0);
  // The message and its reply are seconds apart: one stamp, before the first message.
  await expect(transcript(page).locator(".stamp")).toHaveText([/^Today \d{1,2}:\d{2}\s[AP]M$/]);
  await expect(transcript(page).locator(".msg .bubble").first()).toHaveAttribute(
    "title",
    /\d:\d\d/,
  );
});

test("the conversation keeps its width and the work panel becomes a drawer", async ({ page }) => {
  const { botId } = await botWithTask(page, "Curlew", "Disk almost full");
  for (const title of ["Weekly backup check", "Photo import", "Printer queue"])
    await seedTask(own.url, botId, title);
  await openTask(page, "Curlew", "Disk almost full");
  await page.getByRole("button", { name: "Show work panel" }).click();
  for (const [width, height] of [
    [1440, 900],
    [1100, 700],
    [800, 600],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByTestId("work-panel")).toBeVisible();
    const conversation = await page.locator(".conversation").boundingBox();
    expect(conversation!.width, `conversation width at ${width}px`).toBeGreaterThanOrEqual(440);
  }
  // Work docks when the conversation keeps 568px beside its 392px: from a 1240px window.
  await page.setViewportSize({ width: 1240, height: 800 });
  await expect(page.getByTestId("work-panel")).not.toHaveAttribute("role", "dialog");
  const docked = await page.locator(".conversation").boundingBox();
  expect(docked!.width, "conversation beside docked Work").toBeGreaterThanOrEqual(568);
  await page.setViewportSize({ width: 1239, height: 800 });
  await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
  // Narrow: Escape closes the drawer.
  await page.setViewportSize({ width: 800, height: 600 });
  await page.keyboard.press("Escape");
  await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
  // At 688px both panes still show, and the conversation keeps 440px.
  await page.setViewportSize({ width: 688, height: 600 });
  await expect(page.locator(".rail")).toBeVisible();
  await expect(page.locator(".conversation")).toBeVisible();
  const narrow = await page.locator(".conversation").boundingBox();
  expect(narrow!.width, "conversation width at 688px").toBeGreaterThanOrEqual(440);
  // Narrowest: the rail and the conversation take turns.
  await page.setViewportSize({ width: 600, height: 600 });
  await page.getByRole("button", { name: "Back to bots" }).click();
  const tasks = tasksOf(page, "Curlew");
  await expect(tasks).toBeVisible();
  await expect(page.locator(".conversation")).toBeHidden();
  await tasks.getByRole("button", { name: "Show 1 more" }).click();
  await tasks.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
  await expect(page.locator(".task-line")).toHaveText("Weekly backup check");
  await expect(tasks).toBeHidden();
});

test("in the overlay drawer, Escape from each control of its top and Details closes the drawer, after an i's card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  const { botId } = await botWithTask(page, "Whimbrel", "Escape everywhere");
  await seedCommand(own.url, (stamp) => ({
    type: "setBotLabel",
    botId,
    label: "operations",
    seen: null,
    stamp,
  }));
  await openTask(page, "Whimbrel", "Escape everywhere");
  const shell = page.locator(".shell");
  if ((await shell.getAttribute("data-panel")) === "open") await page.keyboard.press("Escape");
  const toggle = page.getByRole("button", { name: "Show work panel" });
  const reached: string[] = [];
  // Every stop Tab reaches in the drawer, until it comes round to Close again.
  for (let stops = 1; stops < 24; stops += 1) {
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Close work panel" }).last()).toBeFocused();
    for (let i = 0; i < stops; i += 1) await page.keyboard.press("Tab");
    if ((await page.locator(":focus").getAttribute("aria-label")) === "Close work panel") break;
    const name = await escapeFromFocus(page);
    reached.push(name);
    await expect(shell, `Escape from ${name}`).toHaveAttribute("data-panel", "closed");
    await expect(toggle).toBeFocused();
  }
  expect(reached).toEqual(expect.arrayContaining(["Change Whimbrel's label, operations", "tab"]));
});

test("the rail names every bot", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  const ids: string[] = [];
  for (const name of ["Knot", "Ruff", "Stint"]) ids.push(await seedBot(own.url, name));
  await seedTask(own.url, ids[0]!, "Disk almost full on the media box in the hall");
  await seedTask(own.url, ids[0]!, "Weekly backup");
  await page.goto(own.url);
  for (const name of ["Knot", "Ruff", "Stint"]) {
    await expect(botRow(page, name)).toBeVisible();
    await expect(botRow(page, name)).toContainText(name);
  }
  // A task title truncated in the 248px rail shows in full on keyboard focus,
  // and each task row shows the time of its latest activity.
  await botRow(page, "Knot").click();
  const tasks = tasksOf(page, "Knot").getByTestId("task");
  // Keyboard focus: a key is the person's last act. Focus the app moves after a click shows no tip.
  await page.keyboard.press("Shift");
  await tasks.filter({ hasText: "Disk almost full on the media box in the hall" }).focus();
  await expect(page.getByTestId("rail-tooltip")).toHaveText(
    "Disk almost full on the media box in the hall",
  );
  await expect(tasks.locator(".task-time")).toHaveCount(await tasks.count());
  await expect(tasks.first().locator(".task-time")).not.toHaveText("");
  // A title that fits shows no tooltip.
  await page.setViewportSize({ width: 1440, height: 900 });
  await tasks.filter({ hasText: "Weekly backup" }).focus();
  await expect(page.getByTestId("rail-tooltip")).toHaveCount(0);
});

test("on one pane a bot's first press shows its tasks under its name, and a second opens it; Back shows its tasks", async ({
  page,
}) => {
  const { botId } = await botWithTask(page, "Merlin", "Disk almost full");
  await seedTask(own.url, botId, "Weekly backup check");
  const other = await seedBot(own.url, "Hobby");
  await seedTask(own.url, other, "Feed the birds");
  await openTask(page, "Merlin", "Disk almost full");
  // One pane shows the conversation first; Back shows the list.
  await page.setViewportSize({ width: 600, height: 700 });
  await page.getByRole("button", { name: "Back to bots" }).click();
  await botRow(page, "Hobby").click();
  // The tasks appear under the bot while the list stays open.
  const hobbyTasks = tasksOf(page, "Hobby").getByTestId("task");
  await expect(hobbyTasks.first()).toBeVisible();
  await expect(page.locator(".conversation")).toBeHidden();
  // The open bot pressed again opens its main conversation, where it was left.
  await botRow(page, "Hobby").click();
  await expect(page.locator(".conversation")).toBeVisible();
  await expect(page.locator(".title-pill-task")).toHaveCount(0);
  await page.getByRole("button", { name: "Back to bots" }).click();
  await hobbyTasks.first().click();
  await expect(page.locator(".conversation")).toBeVisible();
  await page.getByRole("button", { name: "Back to bots" }).click();
  await expect(hobbyTasks.first()).toBeVisible();
});

test("the status strip is centred on the conversation beside a docked Work pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1240, height: 800 });
  await botWithTask(page, "Osprey", "Centred strip");
  for (let n = 1; n <= 12; n += 1) {
    await send(page, `Say hello ${n}`);
    await expect(said(page, HELLO)).toHaveCount(n);
  }
  await page.getByRole("button", { name: "Show work panel" }).click();
  await expect(page.getByTestId("work-panel")).not.toHaveAttribute("role", "dialog");
  await own.drop();
  try {
    const strip = page.getByTestId("status-strip");
    await expect(strip).toContainText(/onnecting to /);
    const s = (await strip.boundingBox())!;
    const c = (await page.locator(".conversation").boundingBox())!;
    expect(Math.abs(s.x + s.width / 2 - (c.x + c.width / 2))).toBeLessThanOrEqual(1);
    // With the transcript scrolled, nothing shows at the strip's height.
    await transcript(page).evaluate((element) => (element.scrollTop = 200));
    const mask = await transcript(page).evaluate((element) => getComputedStyle(element).maskImage);
    expect(mask).toMatch(/rgba\(0, 0, 0, 0\) 90px, rgb\(0, 0, 0\) 98px/);
  } finally {
    await own.back();
  }
  await expect(page.getByTestId("status-strip").filter({ hasText: /onnecting to / })).toHaveCount(
    0,
  );
});

test("F-017 F-020: a turn started on the engine shows its bot working, then not once the reply has come", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Shrike");
  const key = await seedTask(own.url, botId, "Anything new");
  await page.goto(own.url);
  const row = botRow(page, "Shrike");
  await expect(row).toHaveAccessibleName(/^Shrike, 1 task/);
  // Started from another window, as a turn started anywhere but this page.
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    await viewer.call({
      type: "sendMessage",
      key,
      text: "Please wait",
      mode: "auto",
      attachmentIds: [],
    });
    await expect(row).toHaveAccessibleName(/working/);
    await expect(row.locator(".presence")).toHaveAttribute("data-state", "working");
    await expect.poll(() => viewer.state().transcripts[key]?.runs.at(-1)?.state).toBe("running");
    const runId = viewer.state().transcripts[key]!.runs.at(-1)!.id;
    await viewer.call({ type: "stopRun", key, runId });
    await expect.poll(() => viewer.state().transcripts[key]?.runs.at(-1)?.state).toBe("stopped");
    await expect(row).not.toHaveAccessibleName(/working/);
    await viewer.call({
      type: "sendMessage",
      key,
      text: "Say hello",
      mode: "auto",
      attachmentIds: [],
    });
    await expect.poll(() => viewer.state().transcripts[key]?.runs.at(-1)?.state).toBe("completed");
    await expect(row).not.toHaveAccessibleName(/working/);
    // Its count is every task the engine lists for the bot.
    const count = viewer.state().tasksByBot[botId]!.filter((task) => !task.isMain).length;
    await expect(row).toHaveAccessibleName(new RegExp(`^Shrike, ${count} tasks?`));
  } finally {
    viewer.close();
  }
});

test("#4730 #3888: what a bot says while it works are messages of their own, the live line names the work, and none of them fold into updates when the run ends, with no run line, also when the task is opened again", async ({
  page,
}) => {
  await botWithTask(page, "Sandpiper", "Folder updates");
  await send(page, "Narrate as you go");
  const bubbles = transcript(page).locator('.msg[data-role="assistant"] .bubble');
  await expect(bubbles).toHaveText([SAID.narrationFirst]);
  await expect(page.getByTestId("status-phrase")).toHaveText("Using the computer");
  await expect(page.getByTestId("status-line")).not.toContainText(SAID.narrationFirst);
  own.release();
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  const everyWord = async () => {
    await expect(bubbles).toHaveText([
      SAID.narrationFirst,
      SAID.narrationMiddle,
      SAID.narrationLast,
    ]);
    for (let n = 0; n < 3; n++) await expect(bubbles.nth(n)).toBeVisible();
    await expect(transcript(page).getByText(/^\d+ updates$/)).toHaveCount(0);
    await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
  };
  await everyWord();
  // Opened again in a new page load, from the engine's record.
  await openTask(page, "Sandpiper", "Folder updates");
  await everyWord();
});

test("#3704: with Show thinking on, progress notes show in place as the bot's words", async ({
  page,
}) => {
  await botWithTask(page, "Dunnock", "Thinking shown");
  await turnOn(page, "Show thinking");
  await send(page, "Narrate as you go");
  own.release();
  await expect(transcript(page).locator('.msg[data-role="assistant"] .bubble')).toHaveText([
    SAID.narrationFirst,
    SAID.narrationMiddle,
    SAID.narrationLast,
  ]);
});

test("#3704: a message sent while reading older messages scrolls the chat to show it", async ({
  page,
}) => {
  await botWithTask(page, "Ouzel", "Scrolled back");
  await send(page, "Give me the long answer");
  await expect(transcript(page)).toContainText("Line 200 of the long answer");
  await transcript(page).evaluate((element) => (element.scrollTop = 0));
  await expect(page.getByTestId("jump-latest")).toBeVisible();
  await send(page, "Thanks, that helps");
  await expect(transcript(page).getByText("Thanks, that helps", { exact: true })).toBeInViewport();
});

test("F-088: narration between a turn's actions is a bubble of its own, in order, and the actions are in the turn's line in order, while it runs, after it ends and when the task is opened again", async ({
  page,
}) => {
  await botWithTask(page, "Wryneck", "Narrated");
  await showCommands(page);
  await send(page, "Narrate as you go");
  /** The bot's bubbles, then the turn's actions, in the order the conversation draws them (#4730). */
  const parts = () =>
    transcript(page)
      .locator('.msg[data-role="assistant"] .bubble, details.card.action')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.matches("details")
            ? `[${node.querySelector("summary")!.getAttribute("aria-label")!.split(",")[0]}]`
            : node.textContent!.trim(),
        ),
      );
  // While the action runs, it is in the working line, under the words written before it.
  await expect.poll(parts).toEqual([SAID.narrationFirst, "[Running ls notes]"]);
  await expect(page.getByTestId("status-line")).toBeVisible();
  await expect(transcript(page).locator("details.card.action")).toBeHidden();
  await openRunActions(page);
  own.release();
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  // Each narration is its own short bubble, in the order it was written, and each action its card.
  await expect(transcript(page).locator('.msg[data-role="assistant"] .bubble')).toHaveText([
    SAID.narrationFirst,
    SAID.narrationMiddle,
    SAID.narrationLast,
  ]);
  // The line the turn ends with is open, as the working line was.
  const cards = page.getByTestId("run-line").locator("details.card.action > summary");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAccessibleName(/^Ran ls notes\b/);
  await expect(cards.nth(1)).toHaveAccessibleName(/^Edited scratch\.md\b/);
  const ended = [
    SAID.narrationFirst,
    SAID.narrationMiddle,
    SAID.narrationLast,
    "[Ran ls notes]",
    "[Edited scratch.md]",
  ];
  await expect.poll(parts).toEqual(ended);
  // Opened again in a new page load, where nothing was seen happen: the engine's record says.
  await openTask(page, "Wryneck", "Narrated");
  await expect.poll(parts).toEqual(ended);
});

test("F-082 F-087 F-091: with commands shown the status line says a running command is running commands and opens to its card without opening it, and the turn ends with an open run line counting its actions", async ({
  page,
}) => {
  await botWithTask(page, "Teal", "Bring it into view");
  await showCommands(page);
  await send(page, "Narrate as you go");
  const status = page.getByTestId("status-line");
  const running = transcript(page).locator('details.card.action[data-status="running"]');
  await expect(running).toHaveCount(1);
  // The running card is a command: the line names the work, the card the command.
  await expect(running.locator(".action-sentence")).toHaveText(/^Running /);
  const words = "Running commands";
  await expect(status.getByTestId("status-phrase")).toHaveText(words);
  await expect(status).toHaveAttribute("title", words);
  await expect(status).toHaveAccessibleName(`Teal, working: ${words}.`);
  await expect(running).toBeHidden();
  await status.click();
  await expect(status).toHaveAttribute("aria-expanded", "true");
  await expect(running).toBeVisible();
  await expect(running).not.toHaveAttribute("open", "");
  own.release();
  await expect(status).toHaveCount(0);
  const run = page.getByTestId("run-line").last();
  await expect(run.locator(":scope > summary")).toHaveAccessibleName(
    /^Worked( for \d+s)? · 2 actions$/,
  );
  await expect(run).toHaveAttribute("open", "");
});

test("tool calls open to their arguments, result and error", async ({ page }) => {
  await botWithTask(page, "Siskin", "Raw calls");
  await showCommands(page);
  await send(page, "Two bubbles please");
  await expect(said(page, SAID.final)).toBeVisible();
  await openRunActions(page);
  const read = transcript(page).locator('details.card.action[data-call="read"]');
  await expect(read.locator(":scope > summary")).toHaveAccessibleName(/^Ran cat AGENTS\.md, /);
  await read.locator(":scope > summary").click();
  await read.getByRole("tab", { name: "Raw" }).click();
  await expect(read).toContainText("Arguments");
  await expect(read).toContainText('"command": "cat AGENTS.md"');
  await expect(read).toContainText("Result");
  await expect(read).toContainText("# Agents");

  await send(page, "Look for my old notes");
  await expect(said(page, SAID.notes)).toBeVisible();
  await openRunActions(page);
  const failed = transcript(page).locator('details.card.action[data-call="missing"]');
  await expect(failed.locator(":scope > summary")).toHaveAccessibleName(
    "Couldn't run cat, cat: missing/old-notes.md: No such file or directory, failed",
  );
  await failed.locator(":scope > summary").click();
  await expect(failed).toContainText("No such file or directory");
  await failed.getByRole("tab", { name: "Raw" }).click();
  await expect(failed).toContainText('"command": "cat missing/old-notes.md"');
  await expect(failed).toContainText("missing/old-notes.md: No such file or directory");
});

test("F-528 F-529 #3888: by default a turn shows no card: the status line names the kind of work, and no run line follows it", async ({
  page,
}) => {
  await botWithTask(page, "Twite", "Quiet work");
  await send(page, "A busy run");
  const status = page.getByTestId("status-line");
  await expect(status.getByTestId("status-phrase")).toHaveText("Using the computer");
  await expect(status).toHaveAccessibleName("Twite, working: Using the computer.");
  await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
  own.release();
  await expect(status).toHaveCount(0);
  await expect(said(page, SAID.done)).toHaveCount(1);
  await expect(page.getByTestId("run-line")).toHaveCount(0);
  await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
});

test("F-488 F-090: a turn of 42 actions shows all 42, live and after the page reads its history again", async ({
  page,
}) => {
  await botWithTask(page, "Linnet", "Read it all");
  // The run line shows only with Show commands on (#3888).
  await showCommands(page);
  await send(page, "Do many actions");
  await expect(said(page, SAID.done)).toBeVisible();
  const run = page.getByTestId("run-line").last();
  const cards = run.locator("details.card.action");
  const counted = async () => {
    await openRunActions(page);
    await expect(run.locator(":scope > summary")).toHaveAccessibleName(
      /^Worked( for \d+s)? · 42 actions$/,
    );
    // Every action, none dropped at a bound: one fold of all 42 commands.
    await expect(cards.locator(":scope > summary")).toHaveCount(1);
    await expect(cards.locator(":scope > summary")).toHaveAccessibleName(
      /^Commands · 42 calls, cat notes\/day-42\.md, done$/,
    );
    await expect(cards).toHaveAttribute("data-fold", "42");
  };
  await counted();
  await page.reload();
  await botRow(page, "Linnet").click();
  await taskRow(page, "Linnet", "Read it all").click();
  await expect(said(page, SAID.done)).toBeVisible();
  await counted();
});

test("F-092 F-294 #3888: with commands shown a step that fails shows its failure on its own line, and the run line counts it with no failed count", async ({
  page,
}) => {
  await botWithTask(page, "Bunting", "Old notes");
  await showCommands(page);
  await send(page, "Look for my old notes");
  await expect(said(page, SAID.notes)).toBeVisible();
  const run = page.getByTestId("run-line").last();
  await expect(run.locator(":scope > summary")).toHaveAccessibleName(
    /^Worked( for \d+s)? · 1 action$/,
  );
  await openRunActions(page);
  const failed = transcript(page).locator('details.card.action[data-status="failed"]');
  await expect(failed.locator(":scope > summary")).toHaveAccessibleName(
    /^Couldn't run cat, cat: missing\/old-notes\.md: No such file or directory, failed$/,
  );
  await expect(failed.locator(".action-state")).toHaveText("Failed");
});

test("F-099: a turn stuck on a call that never returns is stopped at once by Stop", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Pipit", "Stuck tool");
  await showCommands(page);
  await send(page, "Make a stuck call");
  const stuck = transcript(page).locator('details.card.action[data-call="stuck"]');
  await expect(stuck).toHaveAttribute("data-status", "running");
  const before = own.interrupts();
  await page.getByRole("button", { name: "Stop Pipit" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Stopped$/ })).toBeVisible();
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(transcript(page).locator('details.card.action[data-status="running"]')).toHaveCount(
    0,
  );
  expect(own.interrupts()).toBe(before + 1);
  expect(await recorded(key, (state) => state.transcripts[key]?.runs.at(-1)?.state)).toBe(
    "stopped",
  );
});

test("F-081 F-089: after a send the working line shows the bot's picture and a phrase that doesn't name it, stays while the turn works and leaves when it ends; the message and its reply then show once each", async ({
  page,
}) => {
  await botWithTask(page, "Wagtail", "Status line");
  await send(page, "A busy run");
  const status = page.getByTestId("status-line");
  await expect(status).toBeVisible();
  await expect(status.locator(".presence")).toBeVisible();
  await expect(status.getByTestId("status-phrase")).not.toHaveText("");
  await expect(status.getByTestId("status-phrase")).not.toContainText("Wagtail");
  // The turn waits in its action: the line stays.
  await expect(transcript(page).locator('.msg[data-role="assistant"]')).toHaveCount(0);
  await expect(status).toBeVisible();
  own.release();
  await expect(status).toHaveCount(0);
  // Once complete, the message and its reply once each, and nothing waits or is live.
  await expect(said(page, "A busy run")).toHaveCount(1);
  await expect(said(page, SAID.done)).toHaveCount(1);
  await expect(page.getByTestId("outgoing")).toHaveCount(0);
  await expect(page.getByTestId("live-turn")).toHaveCount(0);
});

test("F-095: a reply stays on screen from its last words, once, never off screen or doubled", async ({
  page,
}) => {
  await botWithTask(page, "Dipper", "Keep the answer in view");
  // Every count of bubbles that say the reply whole, as it changes.
  await page.evaluate((text) => {
    const counts: number[] = [];
    (window as unknown as { replyCounts: number[] }).replyCounts = counts;
    const look = () => {
      const count = [...document.querySelectorAll(".transcript .bubble")].filter(
        (bubble) => bubble.textContent?.trim() === text,
      ).length;
      if (counts.at(-1) !== count) counts.push(count);
    };
    look();
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }, SAID.notes);
  await send(page, "Look for my old notes");
  await expect(said(page, SAID.notes)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(page.getByTestId("live-turn")).toHaveCount(0);
  await expect(said(page, SAID.notes)).toHaveCount(1);
  expect(
    await page.evaluate(() => (window as unknown as { replyCounts: number[] }).replyCounts),
  ).toEqual([0, 1]);
});

test("#1257: a reply of about 10,000 characters is whole after its turn ends and after a reload", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Nuthatch", "Long answer");
  await send(page, "Give me the long answer");
  const reply = transcript(page).locator('.msg[data-role="assistant"] .bubble');
  const whole = async () => {
    await expect(reply).toHaveCount(1);
    const words = (text: string) => text.replace(/\s+/g, " ").trim();
    expect(words(await reply.innerText())).toBe(words(LONG_REPLY));
  };
  await expect(page.getByTestId("run-line")).toHaveCount(0);
  await expect(reply).toContainText("Line 200 of the long answer");
  await whole();
  // The engine's record holds it whole.
  expect(
    await recorded(
      key,
      (state) => state.transcripts[key]!.items.filter((item) => item.role === "assistant").length,
    ),
  ).toBe(1);
  await page.reload();
  await botRow(page, "Nuthatch").click();
  await taskRow(page, "Nuthatch", "Long answer").click();
  await whole();
  await expect(transcript(page).getByTestId("incomplete")).toHaveCount(0);
});

test("F-066 F-067 F-283: on a turn of a progress bubble and a final one, each bubble's actions name its own message: a reaction is set and taken back on the engine, Copy message ID copies the final one's, and a reply in a thread names the progress one", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const { key } = await botWithTask(page, "Treecreeper", "React and copy");
  await send(page, "Two bubbles please");
  await expect(said(page, SAID.final)).toBeVisible();
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    const answers = () =>
      viewer.state().transcripts[key]?.items.filter((item) => item.role === "assistant") ?? [];
    await expect.poll(() => answers().length).toBe(2);
    const [progressId, finalId] = answers().map((item) => item.messageId!);
    expect(progressId).not.toBe(finalId);
    const reactions = (id: string) =>
      (viewer.state().transcripts[key]?.reactions?.[id] ?? []).map((each) => each.emoji);
    const progress = transcript(page).getByTestId("message").filter({ hasText: SAID.progress });
    const final = transcript(page).getByTestId("message").filter({ hasText: SAID.final });
    // F-283: a reaction on the progress bubble, as the engine keeps it under its message.
    await progress.locator(".msg > .bubble").hover();
    await progress
      .getByTestId("message-actions")
      .getByRole("button", { name: "Add a reaction" })
      .click();
    await page
      .getByRole("menu", { name: "Add a reaction" })
      .getByRole("menuitem", { name: /Thumbs up/ })
      .click();
    const badge = progress.getByTestId("reaction");
    await expect(badge).toHaveText("👍1");
    await expect(badge).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => reactions(progressId!)).toEqual(["👍"]);
    expect(reactions(finalId!)).toEqual([]);
    await expect(final.getByTestId("reactions")).toHaveCount(0);
    await badge.click();
    await expect(progress.getByTestId("reactions")).toHaveCount(0);
    await expect.poll(() => reactions(progressId!)).toEqual([]);
    // F-066: the final bubble's More copies the final message's id.
    await final.locator(".msg > .bubble").hover();
    await final.getByTestId("message-actions").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy message ID" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(finalId);
    // F-067: a reply in the progress bubble's thread names it, kept by the engine with its words.
    await progress.locator(".msg > .bubble").hover();
    await progress
      .getByTestId("message-actions")
      .getByRole("button", { name: "Reply in a thread" })
      .click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await thread.getByTestId("thread-input").fill("Which part?");
    await page.keyboard.press("Enter");
    // #7782: the bot's answer is in the thread too.
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
    const replied = () =>
      viewer.state().transcripts[key]?.items.find((item) => item.replyTo !== undefined)?.replyTo;
    const quoted = { id: progressId, text: SAID.progress, sender: "Treecreeper" };
    await expect.poll(replied).toEqual(quoted);
    await page.reload();
    const quote = transcript(page).getByTestId("reply-quote");
    await expect(quote).toHaveText(`Treecreeper: ${SAID.progress}`);
    await quote.click();
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
  } finally {
    viewer.close();
  }
});

test("#7782: the bot's answer to a question sent in a thread shows in the thread and in the chat, and counts, also after a reload; one to the chat stays out", async ({
  page,
}) => {
  await botWithTask(page, "Serin", "Answers in a thread");
  await send(page, "Two bubbles please");
  await expect(said(page, SAID.final)).toBeVisible();
  const root = transcript(page).getByTestId("message").filter({ hasText: SAID.final });
  await root.locator(".msg > .bubble").hover();
  await root
    .getByTestId("message-actions")
    .getByRole("button", { name: "Reply in a thread" })
    .click();
  const thread = page.getByRole("dialog", { name: "Thread" });
  await thread.getByTestId("thread-input").fill("Which part?");
  await page.keyboard.press("Enter");
  const shown = async () => {
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
    await expect(thread.getByTestId("thread-message")).toContainText([
      SAID.final,
      "Which part?",
      HELLO,
    ]);
    await expect(root.getByTestId("replies-link")).toHaveText("2 replies");
  };
  await shown();
  await expect(said(page, HELLO)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(thread).toHaveCount(0);
  await send(page, "And in the chat?");
  await expect(said(page, HELLO)).toHaveCount(2);
  await page.reload();
  await expect(said(page, HELLO)).toHaveCount(2);
  await root.getByTestId("replies-link").click();
  await shown();
});

test("#6511: two draft replies can be compared without copying or sending either", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await botWithTask(page, "Kinglet", "Check the wording");
  const cards = page.getByTestId("draft-card");
  const compare = page.getByRole("button", { name: "Compare drafts" });
  await send(page, "Draft one for me");
  await expect(cards).toHaveCount(1);
  await expect(compare).toHaveCount(0);
  await send(page, "Draft another for me");
  await expect(cards).toHaveCount(2);
  await field(page).fill("Please keep the greeting.");
  await page.evaluate(() => navigator.clipboard.writeText("Keep this."));
  const turns = own.turns.length;
  await expect(compare).toHaveCount(1);
  await cards.last().getByTestId("draft-copy").focus();
  await page.keyboard.press("Tab");
  await expect(compare).toBeFocused();
  await page.keyboard.press("Enter");
  const changes = page.getByRole("region", { name: "Draft comparison" });
  await expect(changes).toBeFocused();
  await expect(changes.locator("del")).toHaveText("two");
  await expect(changes.locator("ins")).toHaveText("three");
  await expect(changes).not.toContainText("Prove me wrong.");
  await page.keyboard.press("Escape");
  await expect(compare).toBeFocused();
  await expect(field(page)).toHaveValue("Please keep the greeting.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Keep this.");
  expect(own.turns).toHaveLength(turns);
  await cards.first().getByTestId("draft-discard").click();
  await expect(page.getByTestId("draft-folded")).toBeVisible();
  await expect(compare).toHaveCount(0);
});

test("#6511: Copy takes the whole draft when writeText is missing or denied", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await botWithTask(page, "Waxwing", "Copy the reply");
  await send(page, "Draft one for me");
  await expect(page.getByTestId("draft-card")).toHaveCount(1);
  await send(page, "Draft another for me");
  await page.getByRole("button", { name: "Compare drafts" }).click();
  const changes = page.getByRole("region", { name: "Draft comparison" });
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("Keep this.");
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: undefined,
    });
  });
  await changes.locator("del").selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("two");
  const second = page.getByRole("button", { name: "Copy draft 2" });
  await second.press("Enter");
  await expect.poll(clipboard).toBe(SAID.draftAgain);
  await expect(second).toBeFocused();

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
    });
  });
  await page.getByRole("button", { name: "Copy draft 1" }).click();
  await expect.poll(clipboard).toBe(SAID.draftText);
});

test("#6511: drafts 1 and 3 stay selected and copy exactly when a fourth arrives", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const { key } = await botWithTask(page, "Redpoll", "Pick two replies");
  const cards = page.getByTestId("draft-card");
  await send(page, "Draft one for me");
  await expect(cards).toHaveCount(1);
  await send(page, "Draft another for me");
  await expect(cards).toHaveCount(2);
  await send(page, "Draft with four projects");
  await cards.nth(2).getByRole("button", { name: "Compare drafts" }).click();
  const chooser = page.getByRole("dialog", { name: "Choose two drafts" });
  await chooser.getByRole("button", { name: /^Draft 1/ }).click();
  await chooser.getByRole("button", { name: /^Draft 3/ }).click();
  const changes = page.getByRole("region", { name: "Draft comparison" });
  await expect(changes).toBeFocused();

  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key });
    await sendFrom(viewer, key, "Draft with five projects");
    await expect(cards.nth(3).getByLabel("Compare drafts")).toHaveCount(1);
  } finally {
    viewer.close();
  }
  await expect(changes.locator("del")).toHaveText("two");
  await expect(changes.locator("ins")).toHaveText("four");
  await page.evaluate(() => navigator.clipboard.writeText("Keep this."));
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByRole("button", { name: "Copy draft 1" }).click();
  await expect.poll(clipboard).toBe(SAID.draftText);
  await page.getByRole("button", { name: "Copy draft 3" }).click();
  await expect.poll(clipboard).toBe(SAID.draftText.replace("two open", "four open"));
});

test("F-669: a bot's draft for somewhere else is a card whose Copy copies it exactly; discarded, it stays folded when the conversation is opened again", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const { key } = await botWithTask(page, "Firecrest", "Draft a reply");
  await send(page, "Draft one for me");
  const card = page.locator('[data-testid="draft-card"][data-kind="reply"]');
  await expect(card).toBeVisible();
  await expect(card.locator(".draft-head")).toHaveText("DraftReply on XNot sent");
  await expect(card.getByTestId("draft-text")).toHaveText(SAID.draftText);
  // Copy puts the draft on the clipboard byte for byte: its body as the engine keeps the reply,
  // with nothing of the marks or the bot's words around it.
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate(() => navigator.clipboard.writeText("Nothing copied yet."));
  await card.getByTestId("draft-copy").click();
  await expect.poll(clipboard).toBe(SAID.draftText);
  const copied = Buffer.from(await clipboard(), "utf8");
  expect(copied.equals(Buffer.from(SAID.draftText, "utf8"))).toBe(true);
  const kept = await recorded(key, (state) =>
    state.transcripts[key]!.items.filter((item) => item.role === "assistant")
      .flatMap((item) => item.blocks)
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n"),
  );
  expect(kept).toContain(`\n\n${copied.toString("utf8")}\n\nEnd draft\n\n`);
  // The bot's own words are bubbles of their own, outside the card.
  await expect(card).not.toContainText(SAID.draftAfter);
  await expect(
    transcript(page).locator(".bubble").filter({ hasText: SAID.draftAfter }),
  ).toHaveCount(1);
  // Discard is one reaction on the message, kept by the engine with the conversation.
  await card.getByTestId("draft-discard").click();
  const folded = page.getByTestId("draft-folded");
  await expect(folded).toHaveText("Draft discardedreply to @rin");
  const discarded = async () =>
    recorded(key, (state) => {
      const transcript = state.transcripts[key]!;
      const id = transcript.items.find((item) => item.role === "assistant")?.messageId ?? "";
      return (transcript.reactions?.[id] ?? []).map((each) => each.emoji);
    });
  await expect.poll(discarded).toEqual(["🗑️"]);
  // Opened again from nothing: the conversation comes back with it folded.
  await page.reload();
  await botRow(page, "Firecrest").click();
  await taskRow(page, "Firecrest", "Draft a reply").click();
  await expect(folded).toHaveText("Draft discardedreply to @rin");
  await expect(page.getByTestId("draft-card")).toHaveCount(0);
  // Opened to read here, then brought back and discarded again in another window: it follows.
  await folded.click();
  await expect(card.getByTestId("draft-state")).toHaveText("Discarded");
  const other = await page.context().newPage();
  await openTask(other, "Firecrest", "Draft a reply");
  await other.getByTestId("draft-folded").click();
  await other.getByTestId("draft-bring-back").click();
  await expect(card.getByTestId("draft-state")).toHaveText("Not sent");
  await expect.poll(discarded).toEqual([]);
  await other.getByTestId("draft-discard").click();
  await expect(folded).toHaveText("Draft discardedreply to @rin");
  await expect(page.getByTestId("draft-card")).toHaveCount(0);
  await other.close();
});

test("F-054 F-012: New task from the + beside a bot creates an empty task on the engine, selects it and focuses its composer", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Stonechat");
  await page.goto(own.url);
  await botRow(page, "Stonechat").click();
  const second = await page.context().newPage();
  await second.goto(own.url);
  await newTaskFromPlus(page, "Stonechat");
  // One new task on the engine, under the bot, with no turn started.
  await expect.poll(async () => (await listedTasks(botId)).length).toBe(1);
  const [made] = await listedTasks(botId);
  expect(await recorded(made!.key, (state) => state.transcripts[made!.key]!.runs)).toEqual([]);
  await expect(page.locator(`.task[data-key="${made!.key}"]`)).toHaveAttribute(
    "aria-current",
    "true",
  );
  // The second window lists it too.
  await botRow(second, "Stonechat").click();
  await expect(second.locator(`.task[data-key="${made!.key}"]`)).toBeVisible();
  await second.close();
});

test("F-054: the bot's agent names a new task, the same name on every window", async ({ page }) => {
  const botId = await seedBot(own.url, "Whinchat");
  await page.goto(own.url);
  await botRow(page, "Whinchat").click();
  await newTaskFromPlus(page, "Whinchat");
  await send(page, "Plan the spring garden beds");
  await expect(said(page, HELLO)).toBeVisible();
  const name = "About plan the spring garden beds";
  await expect
    .poll(async () => (await listedTasks(botId)).map((task) => task.title))
    .toEqual([name]);
  const [task] = await listedTasks(botId);
  await expect(page.locator(".title-pill-task")).toHaveText(name);
  await expect(page.locator(`.task[data-key="${task!.key}"]`)).toContainText(name);
  // The call that named it is nothing a person sees: one message of theirs, one turn.
  expect(own.turns.filter((turn) => turn.text === "Plan the spring garden beds")).toHaveLength(1);
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveCount(1);
  await page.reload();
  await botRow(page, "Whinchat").click();
  await expect(page.locator(`.task[data-key="${task!.key}"]`)).toContainText(name);
  const second = await page.context().newPage();
  await second.goto(own.url);
  await botRow(second, "Whinchat").click();
  await expect(second.locator(`.task[data-key="${task!.key}"]`)).toContainText(name);
  await second.close();
});

test("F-054: Regenerate name puts the agent's name back over a typed one, and says when the name already fits (#1673)", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Wheatear");
  await page.goto(own.url);
  await botRow(page, "Wheatear").click();
  await newTaskFromPlus(page, "Wheatear");
  await send(page, "Water the tomato beds");
  await expect(said(page, HELLO)).toBeVisible();
  const name = "About water the tomato beds";
  const titles = async () => (await listedTasks(botId)).map((task) => task.title);
  await expect.poll(titles).toEqual([name]);
  const [task] = await listedTasks(botId);
  const row = page.locator(`.task[data-key="${task!.key}"]`);
  await expect(row).toContainText(name);
  await taskMenu(page, "Wheatear", name);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: `Rename ${name}` }).fill("Typed by hand");
  await page.keyboard.press("Enter");
  await expect.poll(titles).toEqual(["Typed by hand"]);
  await expect(row).toContainText("Typed by hand");
  await taskMenu(page, "Wheatear", "Typed by hand");
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  await expect.poll(titles).toEqual([name]);
  await expect(row).toContainText(name);
  await expect(row).not.toHaveAttribute("aria-busy", "true");
  const second = await page.context().newPage();
  await second.goto(own.url);
  await botRow(second, "Wheatear").click();
  await expect(second.locator(`.task[data-key="${task!.key}"]`)).toContainText(name);
  await second.close();
  // Again: the agent gives the same name, and the rail says it already fits.
  await taskMenu(page, "Wheatear", name);
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  await expect(page.getByTestId("rail-notice")).toHaveText("The name already fits this task.");
  await expect(row).not.toHaveAttribute("aria-busy", "true");
  await expect(row).toContainText(name);
  expect(await titles()).toEqual([name]);
});

test("F-054: a task the agent can't name keeps a name made from its first message, and Regenerate name answers from its menu (#741, #1673)", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Redstart");
  await page.goto(own.url);
  await botRow(page, "Redstart").click();
  await newTaskFromPlus(page, "Redstart");
  const words = "Sort the seed packets, this one can't be named";
  await send(page, words);
  await expect(said(page, HELLO)).toBeVisible();
  const titles = async () => (await listedTasks(botId)).map((task) => task.title);
  await expect.poll(titles).toEqual([words]);
  const [task] = await listedTasks(botId);
  const row = page.locator(`.task[data-key="${task!.key}"]`);
  await expect(page.locator(".title-pill-task")).toHaveText(words);
  await expect(row).toContainText(words);
  const second = await page.context().newPage();
  await second.goto(own.url);
  await botRow(second, "Redstart").click();
  await expect(second.locator(`.task[data-key="${task!.key}"]`)).toContainText(words);
  await second.close();
  await taskMenu(page, "Redstart", words);
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  await expect(page.getByTestId("rail-notice")).toHaveText(/^Couldn't regenerate the name\./);
  await expect(row).not.toHaveAttribute("aria-busy", "true");
  await expect(row).toContainText(words);
  expect(await titles()).toEqual([words]);
});

test("a question stays open after a reload, keeps its task waiting, and takes one answer from two windows", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Fieldfare", "Needs me");
  await send(page, "A question for you");
  const card = page.getByTestId("question-card");
  await expect(card).toBeVisible();
  await expect(taskRow(page, "Fieldfare", "Needs me")).toHaveAccessibleName(/, needs you$/);
  // Still open after a reload, and the task still waits.
  const mine = await watchAnswer(page, "North bed");
  await page.reload();
  await botRow(page, "Fieldfare").click();
  await taskRow(page, "Fieldfare", "Needs me").click();
  await expect(card).toBeVisible();
  await expect(transcript(page)).not.toContainText("Expired");
  await expect(taskRow(page, "Fieldfare", "Needs me")).toHaveAccessibleName(/, needs you$/);
  const other = await page.context().newPage();
  const yours = await watchAnswer(other, "South bed");
  await openTask(other, "Fieldfare", "Needs me");
  await expect(other.getByTestId("question-card")).toBeVisible();
  const choice = await answerFromBoth(mine, yours);
  for (const on of [page, other]) {
    await answeredAs(on, "Which bed should I water?", choice);
    await expect(said(on, "Watered the bed you chose.")).toHaveCount(1);
  }
  expect(
    await recorded(
      key,
      (state) => state.transcripts[key]!.items.filter((item) => item.role === "assistant").length,
    ),
  ).toBe(1);
  expect(own.turns.filter((turn) => turn.text === "A question for you")).toHaveLength(1);
  await expect(taskRow(page, "Fieldfare", "Needs me")).not.toHaveAccessibleName(/, needs you$/);
  await other.close();
});

test("F-016: a bot's section is kept on this device through a reload", async ({ page }) => {
  await seedBot(own.url, "Brambling");
  await page.goto(own.url);
  await botRow(page, "Brambling").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByRole("menuitem", { name: "New section…" }).click();
  await page.getByRole("textbox", { name: "Section name" }).fill("Writing");
  await page.keyboard.press("Enter");
  const section = page.getByRole("list", { name: "Writing" }).getByTestId("bot");
  await expect(section).toHaveCount(1);
  await expect(section).toHaveAccessibleName(/^Brambling/);
  await page.reload();
  await expect(section).toHaveCount(1);
  await expect(section).toHaveAccessibleName(/^Brambling/);
});

test("F-021 F-057: while a bot's turn waits for an approval its row says waiting for you on both windows; stopped, the state clears and the task says stopped where it was not open", async ({
  page,
}) => {
  const { botId, key } = await botWithTask(page, "Hawfinch", "Wait for me");
  await seedTask(own.url, botId, "Something else");
  const second = await page.context().newPage();
  await second.goto(own.url);
  await botRow(second, "Hawfinch").click();
  await taskRow(second, "Hawfinch", "Something else").click();
  await send(page, "Ask for approval first");
  for (const on of [page, second]) {
    const row = botRow(on, "Hawfinch");
    await expect(row).toHaveAccessibleName(/^Hawfinch, waiting for you/);
    await expect(row.locator(".presence")).toHaveAttribute("data-state", "waiting");
  }
  await expect(taskRow(second, "Hawfinch", "Wait for me")).toHaveAccessibleName(/, needs you$/);
  await page.getByRole("button", { name: "Stop Hawfinch" }).click();
  for (const on of [page, second])
    await expect(botRow(on, "Hawfinch")).not.toHaveAccessibleName(/waiting for you/);
  await expect(taskRow(second, "Hawfinch", "Wait for me")).toHaveAccessibleName(/, stopped$/);
  await expect(taskRow(second, "Hawfinch", "Wait for me").locator(".glyph")).toHaveAttribute(
    "data-state",
    "stopped",
  );
  expect(await recorded(key, (state) => state.transcripts[key]!.runs.at(-1)!.state)).toBe(
    "stopped",
  );
  await second.close();
});

test("F-558: a bot another client makes, renames and deletes shows, takes its new name and leaves on both windows without a reread", async ({
  page,
}) => {
  const second = await page.context().newPage();
  for (const on of [page, second]) await on.goto(own.url);
  const botId = await seedBot(own.url, "Crossbill");
  for (const on of [page, second]) await expect(botRow(on, "Crossbill")).toHaveCount(1);
  await seedCommand(own.url, (stamp) => ({
    type: "renameBot",
    botId,
    name: "Bullfinch",
    seen: "Crossbill",
    stamp,
  }));
  for (const on of [page, second]) {
    await expect(botRow(on, "Bullfinch")).toHaveCount(1);
    await expect(botRow(on, "Crossbill")).toHaveCount(0);
  }
  // Deleted as the delete dialog does it: what it read of the bot, and its name typed.
  const read = await seedCommand<{ confirm: { text: string } } & Record<string, unknown>>(
    own.url,
    () => ({
      type: "readBotDelete",
      botId,
    }),
  );
  await seedCommand(own.url, (stamp) => ({
    type: "deleteBot",
    botId,
    stamp,
    deleteFiles: false,
    reviewed: read,
    typed: read.confirm.text,
  }));
  for (const on of [page, second]) await expect(botRow(on, "Bullfinch")).toHaveCount(0);
  await second.close();
});

test("F-424: a bot's main conversation stays, listed as Main and never as a task; a bot whose last task is settled or deleted opens its one main conversation, however many clients act", async ({
  page,
}) => {
  for (const [bot, verb] of [
    ["Gadwall", "Settle"],
    ["Wigeon", "Delete…"],
  ] as const) {
    const botId = await seedBot(own.url, bot);
    // The engine makes a bot with its main conversation.
    const made = await mains(botId);
    expect(made).toHaveLength(1);
    await botWithTaskOf(page, bot, botId, "Only task");
    await expect(botRow(page, bot)).toHaveAccessibleName(new RegExp(`^${bot}, 1 task`));
    await expect(page.locator(`[data-testid="task"][data-key="${made[0]}"]`)).toHaveCount(0);
    await taskMenu(page, bot, "Only task");
    await page.getByRole("menuitem", { name: verb }).click();
    // Another client asks for the bot's main conversation as the task goes.
    const viewer = await openViewer(own.url);
    try {
      const asked = viewer.call<{ key: string }>({ type: "newMainTask", botId });
      if (verb === "Delete…")
        await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
      expect((await asked).key).toBe(made[0]);
    } finally {
      viewer.close();
    }
    await expect(taskRow(page, bot, "Only task")).toHaveCount(0);
    await expect(page.locator(".title-pill-name")).toHaveText(bot);
    await expect(page.locator(".title-pill-task")).toHaveCount(0);
    await expect(field(page)).toBeVisible();
    expect(await mains(botId)).toEqual(made);
    // The main conversation is Main, not a task row, and can be neither settled nor deleted.
    await expect(page.locator(`[data-testid="task"][data-key="${made[0]}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-testid="main-task"][data-key="${made[0]}"]`)).toHaveCount(1);
    await botRow(page, bot).focus();
    await page.keyboard.press("Shift+F10");
    const items = await page.getByRole("menu").getByRole("menuitem").allInnerTexts();
    expect(items.filter((item) => /^(Settle|Delete)/.test(item))).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(
      seedCommand(own.url, (stamp) => ({ type: "archiveTask", key: made[0], stop: false, stamp })),
    ).rejects.toThrow();
    expect(await mains(botId)).toEqual(made);
  }
});

test("F-021: a host opened again while its turn waits for an approval shows the bot waiting, until nothing is pending", async ({
  page,
}) => {
  await botWithTask(page, "Garganey", "Wait across a restart");
  await send(page, "Ask for approval first");
  await expect(botRow(page, "Garganey")).toHaveAccessibleName(/^Garganey, waiting for you/);
  // The host quits and opens again on the engine, which went on running.
  await own.reopenHost();
  await page.goto(own.url);
  const row = botRow(page, "Garganey");
  await expect(row).toHaveAccessibleName(/^Garganey, waiting for you/);
  await expect(row.locator(".presence")).toHaveAttribute("data-state", "waiting");
  await row.click();
  await taskRow(page, "Garganey", "Wait across a restart").click();
  await page.getByRole("button", { name: "Stop Garganey" }).click();
  await expect(row).not.toHaveAccessibleName(/waiting for you/);
});

test("F-115 F-650: a Word draft the reply links is handed as a file at once; its link opens and downloads the version delivered", async ({
  page,
}) => {
  const { botId, key } = await botWithTask(page, "Waterthrush", "Field notes");
  const first = annotatedDocx();
  own.write(botId, { "out/report.docx": first });
  await send(page, "Show the trail report");
  const frame = transcript(page).getByTestId("page-frame").contentFrame();
  await expect(frame.getByRole("heading")).toHaveText("Take the ridge");
  // The engine handed the file the reply links in the bot's folder: its card, and the link opens
  // it. Nothing asks the person for the bot's own file.
  await expect(transcript(page).getByTestId("bot-file")).toHaveCount(1);
  await expect(transcript(page).getByRole("button", { name: "Ask for file" })).toHaveCount(0);
  await expect(transcript(page)).not.toContainText("Path only");
  const handed = await recorded(key, (state) =>
    state.transcripts[key]!.items.flatMap((item) => item.files ?? []).map((file) => file.name),
  );
  expect(handed).toEqual(["report.docx"]);
  // A later change in the folder changes nothing handed.
  own.write(botId, { "out/report.docx": siteNotesDocx() });
  const open = transcript(page).getByRole("button", { name: "report.docx", exact: true });
  await expect(open).toBeVisible();
  await openTask(page, "Waterthrush", "Field notes");
  await open.click();
  const reader = page.getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "docx");
  await reader.getByRole("button", { name: "Comment 1 by Site lead" }).click();
  await expect(reader.getByRole("note")).toContainText("Check the west bridge first.");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    reader.getByRole("button", { name: "Save report.docx" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("report.docx");
  expect(readFileSync(await download.path())).toEqual(Buffer.from(first));
});

test("F-115: a changed file gets an Updated card and both cards keep their own bytes", async ({
  page,
}) => {
  const { botId } = await botWithTask(page, "Spoonbill", "Two drafts");
  const versions = [annotatedDocx(), siteNotesDocx()];
  const cards = transcript(page).getByTestId("bot-file");
  for (const [index, bytes] of versions.entries()) {
    own.write(botId, { "out/report.docx": bytes });
    await send(page, "Show the trail report");
    await expect(cards).toHaveCount(index + 1);
  }
  await expect(cards.first()).not.toContainText("Updated");
  await expect(cards.last()).toContainText("Updated");
  await openTask(page, "Spoonbill", "Two drafts");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).not.toContainText("Updated");
  await expect(cards.last()).toContainText("Updated");
  for (const [index, bytes] of versions.entries()) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      cards.nth(index).getByRole("button", { name: "Save report.docx" }).click(),
    ]);
    expect(readFileSync(await download.path())).toEqual(Buffer.from(bytes));
  }
});

test("#1370: a line quoted with Ask about this reaches the bot's turn as a quoted block above the words", async ({
  page,
}) => {
  const { botId } = await botWithTask(page, "Goldcrest", "Ask about this");
  own.write(botId, { "reviews.txt": "Lake loop: easy, 6 km.\nRidge path: steep start, 11 km.\n" });
  await send(page, "Please hand over reviews.txt");
  await expect(said(page, HANDED_OVER)).toBeVisible();
  const opener = transcript(page).getByRole("button", {
    name: /^reviews\.txt, .*Open in the Work pane\.$/,
  });
  await opener.click();
  const reader = page.getByTestId("work-panel").getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-body", "code");
  // The second line, as a drag over it selects it.
  await page.evaluate(() => {
    const line = document.querySelectorAll(".artifact-reader .code-line")[1]!;
    const range = document.createRange();
    range.setStart(line, 0);
    const text = line.querySelector(".lc")!;
    range.setEnd(text, text.childNodes.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.getByTestId("ask-about-this").click();
  await expect(page.getByTestId("quote-chip")).toHaveText(
    "reviews.txtline 2Ridge path: steep start, 11 km.",
  );
  await expect(field(page)).toBeFocused();
  const words = "Which of the two is shorter?";
  await field(page).fill(words);
  await field(page).press("Enter");
  await expect(page.getByTestId("quote-chip")).toHaveCount(0);
  // What the agent is given: the passage as a quoted block naming the file and its line, then the words.
  await expect
    .poll(() => own.turns.at(-1)?.text)
    .toBe(`> Quoting "reviews.txt", line 2:\n> Ridge path: steep start, 11 km.\n\n${words}`);
  // The conversation shows the passage above the words.
  const mine = transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ hasText: words });
  await expect(mine.getByTestId("sent-quote")).toHaveText(
    "reviews.txt · line 2Ridge path: steep start, 11 km.",
  );
  await expect(mine.locator(".bubble")).toHaveText(words);
});

test("F-649: a task dragged into another bot's chat is given to that bot as a link and read through the engine's own tool, and a drop for a task the list doesn't hold adds nothing", async ({
  page,
}) => {
  const smew = await seedBot(own.url, "Smew");
  const pond = await seedTask(own.url, smew, "Pond notes");
  const viewer = await openViewer(own.url);
  try {
    await viewer.call({ type: "openSession", key: pond });
    await viewer.call({
      type: "sendMessage",
      key: pond,
      text: "Say hello",
      mode: "auto",
      attachmentIds: [],
    });
    await expect.poll(() => viewer.state().transcripts[pond]?.runs.at(-1)?.state).toBe("completed");
  } finally {
    viewer.close();
  }
  const { key } = await botWithTask(page, "Eider", "Reader");
  await showCommands(page);
  // The rail lists the open bot's tasks only: Smew's task is dragged from its Search result.
  await dragFromSearch(page, "Pond notes");
  await expect(page.getByTestId("thread-chip")).toHaveText("Pond notes");
  await send(page, "Please read the linked task. What happened in it?");
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  // The agent is given the task's link, and reads it with the engine's read_task.
  await expect.poll(() => own.turns.at(-1)?.links).toEqual([{ taskId: pond, name: "Pond notes" }]);
  await expect(said(page, SAID.readTask)).toBeVisible();
  // The run called a Clawtrate tool: its one action is folded under its finished row, which opens
  // to it, named by the task's title as the engine's record kept it.
  const fold = transcript(page).locator("details.run-line[data-fold]").last();
  await expect(fold.locator(":scope > summary")).toHaveAccessibleName(
    /^Read task “Pond notes” · Clawtrate( · \d+:\d\d)?$/,
  );
  const read = transcript(page).locator('details.card.action[data-call="read"]');
  await expect(read).toBeHidden();
  await fold.locator(":scope > summary").click();
  await expect(fold).toHaveAttribute("open", "");
  // Its name is its status alone; its state is said after it, as its description (#3376).
  await expect(read.locator(":scope > summary")).toHaveAccessibleName(
    "Read task “Pond notes” · Clawtrate",
  );
  await expect(read.locator(":scope > summary")).toHaveAccessibleDescription(
    /(^|, )(done|\S+ seconds)$/,
  );
  expect(
    await recorded(key, (state) =>
      state.transcripts[key]!.runs.at(-1)!.steps.filter((step) => step.status === "failed"),
    ),
  ).toEqual([]);
  // The person's message shows the thread, never its address.
  const mine = transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ hasText: "What happened in it?" });
  await expect(mine.locator(".thread-link")).toHaveText("Pond notes");
  await expect(mine).not.toContainText("clawtrate:");
  // A drop for a task the list doesn't hold, under the app's own drag type: no chip, nothing sent.
  const engineId = await recorded(key, (state) => state.connection.gatewayId);
  const sent = await transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .count();
  const turns = own.turns.length;
  // A thread link of this engine, in its own shape, for a task it never made.
  await dropThread(page, `[Not listed](clawtrate://thread/${engineId}/${randomUUID()})`);
  await expect(page.getByTestId("thread-chip")).toHaveCount(0);
  // The next message goes with no link: one more turn, of its own words alone.
  await send(page, "Say hello with nothing linked");
  await expect.poll(() => own.turns.length).toBe(turns + 1);
  expect(own.turns.at(-1)!.text).toBe("Say hello with nothing linked");
  expect(own.turns.at(-1)!.links ?? []).toEqual([]);
  await expect(said(page, HELLO)).toHaveCount(1);
  const users = transcript(page).locator('[data-testid="transcript-turn"][data-role="user"]');
  await expect(users).toHaveCount(sent + 1);
  const next = users.filter({ hasText: "Say hello with nothing linked" });
  await expect(next).toHaveCount(1);
  await expect(next.locator(".thread-link")).toHaveCount(0);
});

test("F-566 F-587 F-565: a task a bot started with the engine's start_task is a card where it was asked, opens under the bot with its name, says which bot started it, ran the bot's brief as its first turn, and takes the person's message", async ({
  page,
}) => {
  const { botId } = await botWithTask(page, "Scaup", "Garden plans");
  await send(page, "Please start a task for the hedge");
  await expect(said(page, SAID.started)).toBeVisible();
  // Listed under the bot by the name it gave.
  await expect(taskRow(page, "Scaup", HEDGE.title)).toBeVisible();
  const started = (await listedTasks(botId)).find((task) => task.title === HEDGE.title)!;
  expect(started).toBeDefined();
  // The call is the Started a task card, not a step line, and Open goes to that task.
  const card = transcript(page).getByTestId("started-task-card");
  await expect(card).toHaveCount(1);
  await expect(card.locator(".messaged-verb")).toHaveText("Started a task");
  await expect(card.locator(".started-title")).toHaveText(HEDGE.title);
  await expect(card.locator(".state")).toHaveText("Done");
  await expect(said(page, HELLO)).toHaveCount(0);
  await card.getByRole("button", { name: `Open ${HEDGE.title}` }).click();
  await expect(
    page.getByRole("button", { name: `Scaup, ${HEDGE.title}. Show details.` }),
  ).toBeVisible();
  // Under its name, the bot that started it and the task it came from, which Open goes back to.
  const line = page.getByTestId("started-by");
  await expect(line).toContainText("Scaup started this task from Garden plans");
  await expect(line.getByRole("button", { name: "Open Garden plans" })).toBeVisible();
  // Back in the task it came from, the started task also opens from the bot's own row.
  await line.getByRole("button", { name: "Open Garden plans" }).click();
  await expect(page.locator(".task-line")).toHaveText("Garden plans");
  await taskRow(page, "Scaup", HEDGE.title).click();
  await expect(page.locator(".task-line")).toHaveText(HEDGE.title);
  await expect(line).toContainText("Scaup started this task from Garden plans");
  // Its first turn ran the bot's brief, drawn as the bot's and not as the person's message.
  const brief = transcript(page).getByTestId("task-brief");
  await expect(brief.locator("figcaption")).toHaveText("Scaup's brief");
  await expect(brief).toContainText(HEDGE.brief);
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveCount(0);
  await expect(said(page, HELLO)).toHaveCount(1);
  expect(own.turns.filter((turn) => turn.text === HEDGE.brief)).toHaveLength(1);
  // The person writes in it and gets an answer, in that task; that message is theirs.
  const words = "Say hello about the lane side";
  await send(page, words);
  await expect(said(page, HELLO)).toHaveCount(2);
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([words]);
  await expect.poll(() => own.turns.at(-1)?.text).toBe(words);
  expect(
    await recorded(started.key, (state) =>
      state.transcripts[started.key]!.items.some((item) =>
        item.blocks.some((block) => "text" in block && block.text === words),
      ),
    ),
  ).toBe(true);
  // After the reply the bot's brief is still there, once and still the bot's, and Open still
  // goes back to the task it came from.
  await expect(brief).toHaveCount(1);
  await expect(brief.locator("figcaption")).toHaveText("Scaup's brief");
  await expect(brief).toContainText(HEDGE.brief);
  await line.getByRole("button", { name: "Open Garden plans" }).click();
  await expect(page.locator(".task-line")).toHaveText("Garden plans");
});

test("F-587: a task owns the work and returns the full result and file to Main once, including after reload", async ({
  page,
}) => {
  const bot = "Grebe";
  const botId = await seedBot(own.url, bot);
  own.write(botId, { "survey.txt": LONG_REPLY });
  const main = async () => {
    await page.goto(own.url);
    await botRow(page, bot).click();
    await tasksOf(page, bot).getByTestId("main-task").click();
    await expect(field(page)).toBeVisible();
  };
  await main();
  const from = own.turns.length;
  const prompt = "Start a task for the survey and put the full report here.";
  await send(page, prompt);
  const card = transcript(page).getByTestId("started-task-card");
  await expect(card.locator(".state")).toHaveText("Working");
  await expect(said(page, REPORT.ack)).toHaveCount(1);
  await expect(page.getByTestId("live-turn")).toHaveCount(0);
  await expect
    .poll(async () => {
      own.release();
      return card.locator(".state").textContent();
    })
    .toBe("Done");
  const whole = async () => {
    await expect(card).toHaveCount(1);
    await expect(said(page, REPORT.duplicate)).toHaveCount(0);
    await expect(said(page, REPORT.progress)).toHaveCount(0);
    const result = transcript(page)
      .locator('.msg[data-role="assistant"] .bubble')
      .filter({ hasText: "Line 001" });
    await expect(result).toHaveText([LONG_REPLY]);
    await expect(transcript(page).getByTestId("bot-file").locator(".bot-file-name")).toHaveText([
      "survey.txt",
    ]);
  };
  await whole();
  await card.getByRole("button", { name: `Open ${REPORT.title}` }).click();
  await expect(transcript(page).getByTestId("task-brief")).toContainText(REPORT.brief);
  // What it said on the way stays in its own task (#4730).
  await expect(said(page, REPORT.progress)).toHaveCount(1);
  await main();
  await whole();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    transcript(page).getByRole("button", { name: "Save survey.txt" }).click(),
  ]);
  expect(readFileSync(await download.path(), "utf8")).toBe(LONG_REPLY);
  expect(own.turns.slice(from).map((turn) => turn.text)).toEqual([prompt, REPORT.brief]);
});

// An independent background task reports its state through the card. Its answer stays there.
test("F-587: a task a bot starts with the engine's start_task is a card where it was asked, works, reaches Done and says so, and opens that task, which ran the bot's brief to its end", async ({
  page,
}) => {
  const { botId, key } = await botWithTask(page, "Goldeneye", "Path chores");
  await send(page, "Please start a slow task for the path");
  await expect(said(page, SAID.startedSlow)).toBeVisible();
  // A card where it was asked, with the bot doing the work and the task's name.
  const card = transcript(page).getByRole("group", { name: `Started a task: ${SWEEP.title}` });
  await expect(card).toHaveCount(1);
  await expect(card.locator(".messaged-verb")).toHaveText("Started a task");
  await expect(card.locator(".messaged-who")).toHaveText("Goldeneye");
  await expect(card.locator(".started-title")).toHaveText(SWEEP.title);
  // While the brief's run goes on, the card says the task works.
  await expect(card.locator(".state")).toHaveText("Working");
  const started = (await listedTasks(botId)).find((task) => task.title === SWEEP.title)!;
  expect(started.startedBy).toEqual({ botId, fromKey: key });
  // Let go, the run ends: the card reads Done, and says so once, in words.
  await expect
    .poll(async () => {
      own.release();
      return card.locator(".state").textContent();
    })
    .toBe("Done");
  await expect(page.getByTestId("card-announcer")).toHaveText(`${SWEEP.title}: Done`);
  await expect(transcript(page).getByText("Started a helper")).toHaveCount(0);
  await expect(transcript(page).getByTestId("started-task-card")).toHaveCount(1);
  // Open task opens that task: the bot's brief its first turn, run to its end.
  await card.getByRole("button", { name: `Open ${SWEEP.title}` }).click();
  await expect(
    page.getByRole("button", { name: `Goldeneye, ${SWEEP.title}. Show details.` }),
  ).toBeVisible();
  await expect(page.getByTestId("started-by")).toContainText(
    "Goldeneye started this task from Path chores",
  );
  const brief = transcript(page).getByTestId("task-brief");
  await expect(brief.locator("figcaption")).toHaveText("Goldeneye's brief");
  await expect(brief).toContainText(SWEEP.brief);
  await expect(said(page, SAID.done)).toHaveCount(1);
  expect(own.turns.filter((turn) => turn.text === SWEEP.brief)).toHaveLength(1);
  // Back where it was asked, the one card still reads Done.
  await page.getByRole("button", { name: "Open Path chores" }).click();
  await expect(
    page.getByRole("button", { name: "Goldeneye, Path chores. Show details." }),
  ).toBeVisible();
  await expect(transcript(page).getByTestId("started-task-card")).toHaveCount(1);
  await expect(card.locator(".state")).toHaveText("Done");
});

test("F-074 F-285: a file chosen with + reaches the agent; one over the engine's limit stays a marked chip, holds Send until removed, and the valid 1 MiB file then sends", async ({
  page,
}) => {
  await botWithTask(page, "Moorhen", "Files and limits");
  await attachFiles(page, [
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.alloc(1024 * 1024, 65) },
    { name: "film.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(33 * 1024 * 1024) },
  ]);
  const chips = page.locator(".attachments .chip");
  await expect(chips).toHaveCount(2);
  await expect(chips.filter({ hasText: "notes.txt" })).toContainText("1.0 MB");
  await expect(chips.filter({ hasText: "film.mov" })).toHaveAttribute("data-tone", "danger");
  await field(page).fill("Two files, one too large.");
  const sendButton = page.getByRole("button", { name: "Send", exact: true });
  await expect(sendButton).toBeDisabled();
  const turns = own.turns.length;
  await field(page).press("Enter");
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Remove film.mov" }).click();
  await expect(chips).toHaveCount(1);
  await expect(sendButton).toBeEnabled();
  await sendButton.click();
  await expect(chips).toHaveCount(0);
  await expect(said(page, HELLO)).toBeVisible();
  // The agent was given the one file, and only after the large one was removed.
  expect(own.turns.slice(turns).map((turn) => turn.files.map((file) => file.name))).toEqual([
    ["notes.txt"],
  ]);
});

test.describe("on an agent that steers", () => {
  let steering: ScriptEngine;
  test.beforeAll(async () => {
    steering = await startScriptEngine({ canSteer: true });
  });
  test.afterAll(async () => {
    await steering?.stop();
  });

  /** A bot of its own on the steering engine, with a task named `title`, open. */
  async function steeringTask(page: Page, bot: string, title: string) {
    const botId = await seedBot(steering.url, bot);
    const key = await seedTask(steering.url, botId, title);
    await page.goto(steering.url);
    await botRow(page, bot).click();
    await taskRow(page, bot, title).click();
    await expect(
      page.getByRole("button", { name: `${bot}, ${title}. Show details.` }),
    ).toBeVisible();
    return key;
  }

  test("#4730: the bot's answer stands between the person's two messages after its next command, while it works, after the run and when the task is opened again", async ({
    page,
  }) => {
    const first = "Narrate as you go";
    const second = "Only the short ones, please.";
    await steeringTask(page, "Fieldfare", "Words stay");
    await send(page, first);
    const bubbles = transcript(page).locator(".msg .bubble");
    await expect(bubbles).toHaveText([first, SAID.narrationFirst]);
    await send(page, second);
    await expect.poll(() => steering.steers.at(-1)).toBe(second);
    await expect(bubbles).toHaveText([first, SAID.narrationFirst, second]);
    // The working line is last, and says the work.
    const status = page.getByTestId("status-line");
    await expect(status.getByTestId("status-phrase")).toHaveText("Using the computer");
    // Asked again until both can be measured: the sent message is drawn anew once it is recorded.
    await expect
      .poll(async () => {
        const [line, last] = [await status.boundingBox(), await bubbles.last().boundingBox()];
        return line !== null && last !== null && line.y > last.y;
      })
      .toBe(true);
    steering.release();
    await expect(status).toHaveCount(0);
    const every = [first, SAID.narrationFirst, second, SAID.narrationMiddle, SAID.narrationLast];
    await expect(bubbles).toHaveText(every);
    await page.reload();
    await botRow(page, "Fieldfare").click();
    await taskRow(page, "Fieldfare", "Words stay").click();
    await expect(bubbles).toHaveText(every);
  });

  test("F-096: a steer answered: the reply under it, no caption, and no line", async ({ page }) => {
    await steeringTask(page, "Shoveler", "Steer answered");
    await send(page, "Please steer me");
    await expect(said(page, STEER_ME)).toBeVisible();
    await send(page, "Only the photos from this year.");
    // The person's own turn: the reply echoes the steer's words.
    const steer = transcript(page)
      .locator('[data-testid="transcript-turn"][data-role="user"]')
      .filter({ hasText: "Only the photos from this year." });
    await expect(steer).toHaveCount(1);
    await expect(steer.locator(".msg-caption")).toHaveCount(0);
    const reply = transcript(page)
      .getByTestId("transcript-turn")
      .filter({ hasText: "Steered: Only the photos from this year." });
    await expect(reply).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    const top = async (locator: typeof reply) => (await locator.boundingBox())!.y;
    expect(await top(reply)).toBeGreaterThan(await top(steer));
    await expect(page.getByTestId("no-reply")).toHaveCount(0);
  });

  test("F-616: a steer the turn ended without answering: the line under it, above the run's line; again after a reload", async ({
    page,
  }) => {
    const words = "Only the photos from this year.";
    await steeringTask(page, "Gadwall", "Steer unanswered");
    // The run line shows only with Show commands on (#3888).
    await showCommands(page);
    await send(page, "Please steer me, then stay quiet");
    await expect(said(page, STEER_ME)).toBeVisible();
    await send(page, words);
    await expect.poll(() => steering.steers.at(-1)).toBe(words);
    const line = page.getByTestId("no-reply");
    // No line while the turn still works on it.
    await expect(line).toHaveCount(0);
    steering.release();
    await expect(line).toHaveText("Gadwall finished without replying.");
    const steer = transcript(page)
      .locator('[data-testid="transcript-turn"][data-role="user"]')
      .filter({ hasText: words });
    await expect(steer).toHaveCount(1);
    await expect(steer.locator(".msg-caption")).toHaveCount(0);
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    expect(await top(line)).toBeGreaterThan(await top(steer));
    const runLine = transcript(page).getByTestId("run-line");
    await expect(runLine).toHaveCount(1);
    expect(await top(runLine)).toBeGreaterThan(await top(line));
    await page.reload();
    await botRow(page, "Gadwall").click();
    await taskRow(page, "Gadwall", "Steer unanswered").click();
    await expect(line).toHaveText("Gadwall finished without replying.");
    await expect(steer).toHaveCount(1);
    await expect(steer.locator(".msg-caption")).toHaveCount(0);
  });
});

test("F-778: a quote and comment reach the agent once and survive a reconnect", async ({
  page,
}) => {
  const { key } = await botWithTask(page, "Tern", "Reply quote");
  await send(page, "Hello");
  const reply = said(page, HELLO);
  await expect(reply).toBeVisible();
  const messageId = await reply.evaluate((el) => {
    const node = el.firstChild!;
    getSelection()!.setBaseAndExtent(node, 6, node, 14);
    return el.closest<HTMLElement>("[data-message]")!.dataset.message;
  });
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  const comment = page.getByPlaceholder("Add an optional comment…");
  await comment.fill("Keep this line");
  await comment.press("Control+Enter");
  await expect
    .poll(() => own.turns.at(-1)?.text)
    .toBe("> Quoting Tern:\n> from the\n\nKeep this line");
  const quotes = await recorded(
    key,
    (state) => state.transcripts[key]!.items.find((item) => item.quotes)?.quotes,
  );
  expect(quotes).toEqual([
    // The offset counts visible tags even when the selected words contain none.
    {
      messageId,
      at: 6,
      text: "from the",
      comment: "Keep this line",
      from: "Tern",
      cut: false,
      tags: true,
    },
  ]);
  await openTask(page, "Tern", "Reply quote");
  const sent = transcript(page).locator(".quoted-passage");
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText("Keep this line");
  await sent.getByRole("button").click();
  await expect(
    transcript(page).locator("..").getByRole("button", { name: "Back", exact: true }),
  ).toBeVisible();
});
