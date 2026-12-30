// Opening a file at the row or page an answer names, on the engine (#3880). An answer that names a
// row of the table its question quoted offers "Open at row N", which opens the table with that row
// selected and in view; a page of a PDF, "Open at page N". The link belongs to the file the
// question quoted: a file of the same name handed over later never takes it over, of several of one
// name before the question the press asks which one is meant (#4223), and an answer that names
// another file offers nothing. While
// the conversation's older part isn't loaded, the press reads the task's list of files first. The
// place is used once, for that file only, and a place the file doesn't have is said plainly, the
// person's own place kept. The bot is the web host's scripted agent, which says "See row 4." when
// asked to "point at row 4". A message sent while the bot works doesn't take the link away, nor
// does a reader drawn again before its file was read, and the last file chosen is the one that
// stays open. An empty table says it has no such row. A name so long that its quote cut it is still a
// table's, by the rows quoted, and a file found to be gone is said to be, though its message isn't
// loaded (#4223).

import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  quoteTitle,
  type BridgeClientMessage,
  type TranscriptItem,
} from "../packages/core/src/index.ts";
import { botsRoot } from "./bot-folder.ts";
import { handOver, HANDED_OVER, madeByBot, openTask, twoPagePdf } from "./handed.ts";
import { STEER_ME } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startScriptEngine } from "./script-engine.ts";
import { SIZES } from "./searching.ts";
import { settingsPage } from "./settings-page.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom, type Viewer } from "./viewer.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;

/** Who brings what to the market stall, and what it costs: a small table with a heading row. */
const STALL =
  "item,brings,cost\nBlanket,Mo,0\nBread,Kit,4\nCheese,Mo,7\nApples,Ren,3\nJuice,Kit,5\n";
/** Sixty stalls, one a row under the heading: row 50 is far below the table's first view. */
const LONG = `stall,keeper\n${Array.from({ length: 60 }, (_, at) => `Stall ${at + 1},Keeper ${at + 1}`).join("\n")}\n`;

const transcript = (page: Page) => page.getByTestId("transcript");
const reader = (page: Page) => page.getByTestId("work-panel").getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const selected = (page: Page) => reader(page).locator('[role="grid"] [aria-selected="true"]');
const selectedText = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.textContent));
const field = (page: Page) => page.getByTestId("composer-input");
const tab = (page: Page, name: "Preview" | "Source") => reader(page).getByRole("tab", { name });
const offer = (page: Page, name: string, place: string) =>
  transcript(page).getByRole("button", { name: `Open ${name} at ${place}` });
const opener = (page: Page, name: string) =>
  transcript(page).getByRole("button", {
    name: new RegExp(`^${name.replace(".", "\\.")}, .*Open in the Work pane\\.$`),
  });

/** Resolves once the page has drawn what it was given before this. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
/** The Work pane closed and opened again, its reader drawn anew. */
async function drawnAgain(page: Page) {
  await page.getByRole("button", { name: "Hide work panel" }).click();
  await expect(reader(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show work panel" }).click();
}

/** A question quoting `names` as "Ask about this" sends it, asking the bot to point at `place`. */
async function ask(page: Page, names: readonly string[], place: string) {
  const quotes = names.map((name) => `> Quoting "${name}", row 2:\n> Blanket`).join("\n\n");
  await field(page).fill(`${quotes}\n\nPlease point at ${place}`);
  await field(page).press("Enter");
  await expect(transcript(page).getByText(`See ${place}.`).last()).toBeVisible({
    timeout: 30_000,
  });
}

/** A bot with one task whose files are made and handed over. */
async function arrange(page: Page, bot: string, files: Record<string, Buffer | string>) {
  const botId = await seedBot(HOST, bot);
  await seedTask(HOST, botId, "Stall");
  madeByBot(botId, files);
  await openTask(page, HOST, bot, "Stall");
  await handOver(page, Object.keys(files));
  return botId;
}

test("#3880: an answer naming a row opens the table with that row selected and in view, from Source too", async ({
  page,
}) => {
  await arrange(page, "Cited Rowan", { "stalls.csv": LONG });
  await ask(page, ["stalls.csv"], "row 50");
  const open = offer(page, "stalls.csv", "row 50");
  await expect(open).toHaveText("Open at row 50");

  // The file was left in Source: the press opens its table, row 50 the one selected.
  await opener(page, "stalls.csv").click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await tab(page, "Source").click();
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await open.click();
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect.poll(() => selectedText(page)).toEqual(["Stall 49", "Keeper 49"]);
  await expect(cell(page, 48, 0)).toBeInViewport();
  await expect(cell(page, 48, 0)).toHaveAttribute("tabindex", "0");

  // Opened again from the conversation, it is where the person left it, not opened at the row.
  await cell(page, 2, 0).click();
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await opener(page, "stalls.csv").click();
  await expect.poll(() => selectedText(page)).toEqual(["Stall 3"]);
});

test("#3880: the offer appears with the whole answer, never while it is still being written", async ({
  page,
}) => {
  await arrange(page, "Cited Sorrel", { "stall.csv": STALL });
  // Each change to the page: the answer's words whenever the offer is there.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { offered: string[] }).offered = seen;
    new MutationObserver(() => {
      if (!document.querySelector('[data-testid="cited-open"]')) return;
      const bubbles = document.querySelectorAll('.msg[data-role="assistant"] .bubble');
      seen.push(bubbles[bubbles.length - 1]?.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await ask(page, ["stall.csv"], "row 4");
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  const offered = await page.evaluate(() => (window as unknown as { offered: string[] }).offered);
  expect(offered.length).toBeGreaterThan(0);
  expect(new Set(offered)).toEqual(new Set(["See row 4."]));
});

/** The files under the line that asks which one of `name` is meant, newest first. */
const choices = (page: Page, name: string) =>
  transcript(page).getByRole("list", { name, exact: true }).getByRole("button");

test("#3880: a later file with the same name never takes over an older answer's citation", async ({
  page,
}) => {
  const botId = await arrange(page, "Cited Medlar", {
    "first/report.csv": "item,qty\nPears,2\nPlums,3\n",
  });
  await ask(page, ["report.csv"], "row 3");
  await expect(offer(page, "report.csv", "row 3")).toHaveCount(1);

  // The bot hands over another report.csv, after the question.
  madeByBot(botId, { "second/report.csv": "item,qty\nPears,2\nApples,4\n" });
  await field(page).fill("Please hand over second/report.csv");
  await field(page).press("Enter");
  await expect(transcript(page).getByText(HANDED_OVER)).toHaveCount(2, { timeout: 30_000 });
  await expect(opener(page, "report.csv")).toHaveCount(2);

  // The older answer still opens the file its question quoted.
  await offer(page, "report.csv", "row 3").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
});

test("#4223: of five files with one name, a press offers the newest three and the rest behind 2 more, and the oldest opens at the row", async ({
  page,
}, testInfo) => {
  // Each a byte longer than the one after it, so each button reads apart.
  const fruit = ["Medlars", "Quince", "Pears", "Figs", "Haw"];
  const sizes = fruit.map((each) => `item,qty\n${each},2\n`.length);
  const paths = fruit.map((_, at) => `copy-${at}/report.csv`);
  await arrange(
    page,
    "Cited Damson",
    Object.fromEntries(paths.map((path, at) => [path, `item,qty\n${fruit[at]},2\n`])),
  );
  await ask(page, ["report.csv"], "row 2");
  // The answer is as short as with one file, until it is pressed.
  const open = offer(page, "report.csv", "row 2");
  await expect(open).toHaveText("Open at row 2");
  await expect(choices(page, "report.csv")).toHaveCount(0);
  await open.press("Enter");
  await expect(transcript(page).getByTestId("cited-many")).toBeFocused();
  await expect(reader(page)).toHaveCount(0);
  const newest = sizes.toReversed().map((size) => new RegExp(`^\\w+day .+ · ${size} B$`));
  await expect(choices(page, "report.csv")).toHaveText([...newest.slice(0, 3), "2 more"]);
  // A picture of it at phone width, then at desktop width, where the rest is done.
  for (const { name, width, height } of SIZES.toReversed()) {
    await page.setViewportSize({ width, height });
    await choices(page, "report.csv").last().scrollIntoViewIfNeeded();
    await expect(choices(page, "report.csv").last()).toBeInViewport({ ratio: 1 });
    await testInfo.attach(`2 more ${name}`, {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }
  await choices(page, "report.csv").last().press("Enter");
  await expect(choices(page, "report.csv")).toHaveText(newest);
  await expect(choices(page, "report.csv").nth(3)).toBeFocused();
  await choices(page, "report.csv").last().click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Medlars", "2"]);
  // Still there, for another of them.
  await choices(page, "report.csv").first().click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Haw", "2"]);
});

test("#4223: of two files with one name, the one that is gone is no longer offered, and the line says so once both are", async ({
  page,
}) => {
  const copies = { "a/report.csv": "item,qty\nSloes,8\n", "b/report.csv": "item,qty\nHips,16\n" };
  await arrange(page, "Cited Bullace", copies);
  for (const bytes of Object.values(copies))
    rmSync(join(dirname(botsRoot()), "files", createHash("sha256").update(bytes).digest("hex")));
  await ask(page, ["report.csv"], "row 2");
  await offer(page, "report.csv", "row 2").click();
  await expect(choices(page, "report.csv")).toHaveCount(2);
  await choices(page, "report.csv").first().click();
  await expect(choices(page, "report.csv")).toHaveCount(1, { timeout: 30_000 });
  await expect(transcript(page).getByTestId("cited-many")).toBeVisible();
  await choices(page, "report.csv").click();
  await expect(transcript(page).getByTestId("cited-gone")).toHaveText("report.csv is gone.", {
    timeout: 30_000,
  });
  await expect(choices(page, "report.csv")).toHaveCount(0);
});

test("#4223: a message sent while the bot works doesn't take the link from the file asked about", async ({
  page,
}) => {
  const steering = await startScriptEngine({ canSteer: true });
  try {
    const botId = await seedBot(steering.url, "Cited Rowanberry");
    await seedTask(steering.url, botId, "Stall");
    steering.write(botId, { "stall.csv": STALL });
    await openTask(page, steering.url, "Cited Rowanberry", "Stall");
    await handOver(page, ["stall.csv"]);
    await field(page).fill('> Quoting "stall.csv", row 2:\n> Blanket\n\nPlease steer me');
    await field(page).press("Enter");
    await expect(transcript(page).getByText(STEER_ME)).toBeVisible({ timeout: 30_000 });
    // The second message quotes nothing: the answer is still about the file asked about first.
    const second = "Is row 4 the dearest?";
    await field(page).fill(second);
    await field(page).press("Enter");
    await expect.poll(() => steering.steers.at(-1), { timeout: 30_000 }).toBe(second);
    await offer(page, "stall.csv", "row 4").click({ timeout: 30_000 });
    await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Cheese", "Mo", "7"]);
  } finally {
    await steering.stop();
  }
});

test("#4223: a reader drawn again before its file was read still opens at the row, once", async ({
  page,
}) => {
  let held = 0;
  let armed = false;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { command } = JSON.parse(String(message)) as BridgeClientMessage;
      // The first read of the file never ends.
      if (armed && held === 0 && command.type === "readChatFile") held += 1;
      else server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  await arrange(page, "Cited Whitebeam", { "stall.csv": STALL });
  await ask(page, ["stall.csv"], "row 4");
  armed = true;
  await offer(page, "stall.csv", "row 4").click();
  await expect.poll(() => held).toBe(1);
  await drawnAgain(page);
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Cheese", "Mo", "7"]);
  // Used once: drawn again after that, the table is where the person left it.
  await cell(page, 0, 0).click();
  await expect.poll(() => selectedText(page)).toEqual(["Blanket"]);
  await drawnAgain(page);
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Blanket"]);
});

test("#4223: a PDF drawn again after it was read, before its pages were there, still opens at the page", async ({
  page,
}) => {
  // While `holding`, no worker that would read the pages starts.
  let holding = false;
  let held = 0;
  await page.route(/pdf\.worker/, async (route) => {
    if (holding) held += 1;
    else await route.continue();
  });
  await arrange(page, "Cited Mulberry", { "notes.pdf": twoPagePdf() });
  await field(page).fill('> Quoting "notes.pdf", page 1:\n> Notes\n\nPlease point at page 2');
  await field(page).press("Enter");
  const open = offer(page, "notes.pdf", "page 2");
  await expect(open).toBeVisible({ timeout: 30_000 });
  holding = true;
  await open.click();
  await expect(reader(page)).toHaveAttribute("data-body", "pdf", { timeout: 30_000 });
  await expect.poll(() => held, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveCount(0);
  holding = false;
  await drawnAgain(page);
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2", { timeout: 30_000 });
});

test("#3880: Next file doesn't carry the cited row over to the next file", async ({ page }) => {
  await arrange(page, "Cited Quince", {
    "stall.csv": STALL,
    "other.csv": STALL.replace("Cheese,Mo,7", "Oranges,Pat,6"),
  });
  await ask(page, ["stall.csv"], "row 4");
  await offer(page, "stall.csv", "row 4").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Cheese", "Mo", "7"]);
  await reader(page).getByRole("button", { name: "Next file" }).click();
  await expect(reader(page).getByRole("heading", { name: "other.csv" })).toBeVisible();
  await expect(cell(page, 2, 0)).toHaveText("Oranges", { timeout: 30_000 });
  await expect(selected(page)).toHaveCount(0);
});

for (const [shown, bot] of [
  ["Show thinking", "Cited Sloe thinking"],
  ["Show commands", "Cited Sloe commands"],
] as const)
  test(`#3880: ${shown} doesn't hide citations`, async ({ page }) => {
    await arrange(page, bot, { "stall.csv": STALL });
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    const control = settings.getByRole("switch", { name: shown });
    await control.click();
    await expect(control).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await ask(page, ["stall.csv"], "row 4");
    await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  });

test("#3880: row 1, a row past the end and a page past the end are handled plainly, and the saved place stays right", async ({
  page,
}) => {
  await arrange(page, "Cited Bramble", { "stall.csv": STALL, "notes.pdf": twoPagePdf() });

  // The person's own place: the cheese row selected.
  await opener(page, "stall.csv").click();
  await expect(cell(page, 2, 0)).toHaveText("Cheese", { timeout: 30_000 });
  await cell(page, 2, 0).click();
  await cell(page, 2, 2).click({ modifiers: ["Shift"] });
  const cheese = ["Cheese", "Mo", "7"];

  // Row 99: the file opens as it was left, and says it has no such row.
  await ask(page, ["stall.csv"], "row 99");
  await offer(page, "stall.csv", "row 99").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("stall.csv has no row 99.");
  await expect.poll(() => selectedText(page)).toEqual(cheese);

  // Row 1, the heading: the table's top, nothing selected, the heading the tab stop; the cheese
  // row is still the place kept, and comes back when the file is opened again.
  await ask(page, ["stall.csv"], "row 1");
  await offer(page, "stall.csv", "row 1").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveCount(0);
  await expect(selected(page)).toHaveCount(0);
  await expect(reader(page).locator('[data-head="0"]')).toHaveAttribute("tabindex", "0");
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await opener(page, "stall.csv").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(cheese);

  // A PDF at page 2, then at page 99: it stays at page 2 and says it has no page 99.
  await field(page).fill('> Quoting "notes.pdf", page 1:\n> Notes\n\nPlease point at page 2');
  await field(page).press("Enter");
  await offer(page, "notes.pdf", "page 2").click();
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2", { timeout: 30_000 });
  await field(page).fill('> Quoting "notes.pdf", page 1:\n> Notes\n\nPlease point at page 99');
  await field(page).press("Enter");
  await offer(page, "notes.pdf", "page 99").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("notes.pdf has no page 99.", {
    timeout: 30_000,
  });
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2");
});

test("#4223: an empty table says it has no such row", async ({ page }) => {
  await arrange(page, "Cited Medick", { "stall.csv": "" });
  await ask(page, ["stall.csv"], "row 4");
  await offer(page, "stall.csv", "row 4").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("stall.csv has no row 4.", {
    timeout: 30_000,
  });
});

test("#3880: with two quoted tables, an explicit citation of one of them is kept", async ({
  page,
}) => {
  await arrange(page, "Cited Greengage", {
    "stall.csv": STALL,
    "other.csv": STALL.replace("Cheese,Mo,7", "Oranges,Pat,6"),
  });
  await ask(page, ["stall.csv", "other.csv"], "row 4 of other.csv");
  await expect(offer(page, "other.csv", "row 4")).toHaveText("Open at row 4");
  await offer(page, "other.csv", "row 4").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Oranges", "Pat", "6"]);

  // Naming neither of them leaves it unclear: nothing is offered.
  await ask(page, ["stall.csv", "other.csv"], "row 5");
  await expect(transcript(page).locator('[data-testid="cited-open"]')).toHaveCount(1);
});

test("#3880: a file over the viewer's size limit is never called gone", async ({ page }) => {
  // Just over what the reader shows: the engine still has it.
  const row = "Cheese,Mo,7\n";
  const large = `item,brings,cost\n${row.repeat(Math.ceil(5_300_000 / row.length))}`;
  await arrange(page, "Cited Sloeberry", { "stall.csv": large });
  await ask(page, ["stall.csv"], "row 4");
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  await offer(page, "stall.csv", "row 4").click();
  // The reader's own word for a file it can't show: too large, not gone.
  await expect(reader(page)).toHaveAttribute("data-state", "too-large", { timeout: 30_000 });
  await expect(transcript(page).getByText("stall.csv is gone.")).toHaveCount(0);
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
});

test("#3880: an answer that names another file offers nothing, a file handed over or not", async ({
  page,
}) => {
  await arrange(page, "Cited Hawthorn", {
    "report.csv": STALL,
    "old-report.csv": STALL.replace("Cheese,Mo,7", "Oranges,Pat,6"),
  });
  // old-report.csv was handed over: its name holds report.csv's, and is still another file.
  await ask(page, ["report.csv"], "row 4 of old-report.csv");
  // notes.csv was never handed over: still another file.
  await ask(page, ["report.csv"], "row 4 of notes.csv");
  await expect(transcript(page).getByTestId("cited-open")).toHaveCount(0);
  // Naming no other file, the same question offers the one it quoted.
  await ask(page, ["report.csv"], "row 4");
  await expect(transcript(page).getByTestId("cited-open")).toHaveCount(1);
  await expect(offer(page, "report.csv", "row 4")).toBeVisible();
});

test("#3880: a row the table doesn't have leaves the file in Source, where the person left it", async ({
  page,
}) => {
  await arrange(page, "Cited Blackthorn", { "stalls.csv": LONG });
  await opener(page, "stalls.csv").click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await tab(page, "Source").click();
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await ask(page, ["stalls.csv"], "row 99");
  await offer(page, "stalls.csv", "row 99").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("stalls.csv has no row 99.", {
    timeout: 30_000,
  });
  await expect(tab(page, "Source")).toHaveAttribute("aria-selected", "true");
  // The place kept is still Source.
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await opener(page, "stalls.csv").click();
  await expect(tab(page, "Source")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
});

const textOf = (item: TranscriptItem | undefined) =>
  (item?.blocks ?? []).flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("");

/** `text` sent into the task `key`, and its answer, `words`, whole. */
async function exchange(viewer: Viewer, key: string, text: string, words: string) {
  // A message is found by its last line: a quote's lines come before it.
  const asked = text.split("\n").at(-1)!;
  await sendFrom(viewer, key, text);
  await expect
    .poll(
      () => {
        const items = viewer.state().transcripts[key]?.items ?? [];
        const at = items.findLastIndex(
          (item) => item.role === "user" && textOf(item).endsWith(asked),
        );
        const last = items.at(-1);
        return at >= 0 && at < items.length - 1 && last?.role === "assistant" && textOf(last);
      },
      { timeout: 60_000, intervals: [100] },
    )
    .toBe(words);
}

const QUESTION = '> Quoting "report.csv", row 2:\n> Pears\n\nPlease point at row 3';

/**
 * A task whose history is longer than the engine's first page: `first` handed over, then 51
 * exchanges, then `last` handed over, and a question quoting report.csv answered with its row 3.
 * The page opens it with only its newest 100 messages loaded.
 */
async function longTask(
  bot: string,
  files: Record<string, string>,
  first: readonly string[],
  last: readonly string[],
  question = QUESTION,
) {
  const botId = await seedBot(HOST, bot);
  const key = await seedTask(HOST, botId, "Stall");
  await seedTask(HOST, botId, "Other");
  madeByBot(botId, files);
  const viewer = await openViewer(HOST);
  try {
    await viewer.call({ type: "openSession", key });
    if (first.length)
      await exchange(viewer, key, `Please hand over ${first.join(" ")}`, HANDED_OVER);
    // Each waits its turn, in the order sent.
    for (let n = 1; n <= 50; n += 1) await sendFrom(viewer, key, `Entry ${n}`);
    await exchange(viewer, key, "Entry 51", "Hello from the scripted bot.");
    if (last.length) await exchange(viewer, key, `Please hand over ${last.join(" ")}`, HANDED_OVER);
    await exchange(viewer, key, question, "See row 3.");
  } finally {
    viewer.close();
  }
  return key;
}

/** The page open on the long task, its older part not loaded: the first entry isn't there. */
async function openLong(page: Page, bot: string) {
  await openTask(page, HOST, bot, "Stall");
  await expect(transcript(page).getByText("See row 3.")).toBeVisible({ timeout: 30_000 });
  await expect(transcript(page).getByText("Entry 1", { exact: true })).toHaveCount(0);
}

/** Scrolled to the top until the older messages are loaded, with `count` cards of files named `name`. */
const loadOlder = (page: Page, name: string, count: number) =>
  expect(async () => {
    await transcript(page).evaluate((element) => (element.scrollTop = 0));
    await expect(opener(page, name)).toHaveCount(count, { timeout: 500 });
  }).toPass({ timeout: 30_000 });

const PEARS = "item,qty\nPears,2\nPlums,3\n";
const FIGS = PEARS.replace("Plums", "Figs");
const focused = (locator: Locator) =>
  locator.evaluate((element) => element === document.activeElement);

test("#3880: with older messages not loaded, the one file of that name sent before opens, reached by Tab", async ({
  page,
}) => {
  test.slow();
  await longTask("Cited Elder", { "report.csv": PEARS }, ["report.csv"], []);
  await openLong(page, "Cited Elder");
  // The file's own card is in the part not loaded.
  await expect(opener(page, "report.csv")).toHaveCount(0);
  const open = offer(page, "report.csv", "row 3");
  await expect(open).toHaveText("Open at row 3");
  // From the message field, back along the conversation to the offer under its last answer.
  await field(page).click();
  for (let presses = 0; presses < 40 && !(await focused(open)); presses += 1)
    await page.keyboard.press("Shift+Tab");
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(reader(page).getByRole("heading", { name: "report.csv" })).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
});

test("#4223: with older messages not loaded and two files of that name sent before, the line asks which, and the older one opens at the row, at desktop and phone width", async ({
  page,
}) => {
  test.slow();
  await longTask(
    "Cited Juniper",
    { "a/report.csv": PEARS, "b/report.csv": FIGS },
    ["a/report.csv", "b/report.csv"],
    [],
  );
  const sent = (bytes: string) => `\\w+day .+ · ${bytes.length} B$`;
  for (const { width, height } of SIZES.toReversed()) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLong(page, "Cited Juniper");
    await page.setViewportSize({ width, height });
    await offer(page, "report.csv", "row 3").click();
    const line = transcript(page).getByTestId("cited-many");
    await expect(line).toHaveText(
      "More than one report.csv was sent here. Open the one you mean.",
      { timeout: 30_000 },
    );
    await expect(line).toBeFocused();
    await expect(transcript(page).getByTestId("cited-open")).toHaveCount(0);
    await expect(reader(page)).toHaveCount(0);
    // Newest first, each with when it was sent and its size: the second is the older one.
    const both = choices(page, "report.csv");
    await expect(both).toHaveText([FIGS, PEARS].map((each) => new RegExp(`^${sent(each)}`)));
    await expect(both.last()).toHaveAccessibleName(
      new RegExp(`^Open report\\.csv at row 3, ${sent(PEARS)}`),
    );
    await both.last().click();
    await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
    if (width < 1440) {
      // On a phone the file is over the conversation: closed again, the pane is closed next time.
      await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
      await page.getByRole("button", { name: "Close work panel" }).last().click();
      await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
      continue;
    }
    // Scrolled up to compare them, until both are loaded: the buttons stay.
    await loadOlder(page, "report.csv", 2);
    await expect(line).toBeVisible();
    await expect(both).toHaveCount(2);
    await both.first().click();
    await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Figs", "3"]);
  }
});

test("#4223: with older messages not loaded, a file that is gone doesn't hide an older one of that name", async ({
  page,
}) => {
  test.slow();
  const gone = PEARS.replace("Plums", "Cherries");
  await longTask(
    "Cited Wilding",
    { "a/report.csv": PEARS, "b/report.csv": gone },
    ["a/report.csv"],
    ["b/report.csv"],
  );
  const hash = createHash("sha256").update(gone).digest("hex");
  rmSync(join(dirname(botsRoot()), "files", hash));
  await openLong(page, "Cited Wilding");
  // The loaded one, opened from its card, is found to be gone.
  await opener(page, "report.csv").click();
  await expect(reader(page).getByTestId("artifact-failed")).toContainText("This file is gone.", {
    timeout: 30_000,
  });
  await offer(page, "report.csv", "row 3").click();
  await expect(transcript(page).getByTestId("cited-many")).toBeVisible({ timeout: 30_000 });
  await expect(choices(page, "report.csv")).toHaveCount(1);
  await choices(page, "report.csv").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
});

test("#4223: with older messages not loaded, a file whose long name was cut opens, and once it is gone the line says so", async ({
  page,
}) => {
  test.slow();
  const name = `${"quarterly-stall-takings-".repeat(6)}final.csv`;
  // Its own bytes, so the stored copy removed is this file's alone.
  const own = `${PEARS}Medlars,9\n`;
  // The ending is past the cut: only the rows quoted say that it is a table.
  const title = quoteTitle(name);
  expect(title).not.toContain(".csv");
  const question = QUESTION.replace("report.csv", title);
  await longTask("Cited Teasel", { [name]: own }, [name], [], question);
  await openLong(page, "Cited Teasel");
  const open = offer(page, title, "row 3");
  await open.click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);

  // The engine no longer keeps its content: the page, opened again, finds that out at the press.
  const hash = createHash("sha256").update(own).digest("hex");
  rmSync(join(dirname(botsRoot()), "files", hash));
  await openLong(page, "Cited Teasel");
  await open.click();
  await expect(reader(page).getByTestId("artifact-failed")).toContainText("This file is gone.", {
    timeout: 30_000,
  });
  await expect(transcript(page).getByTestId("cited-gone")).toHaveText(`${title} is gone.`);
  await expect(open).toHaveCount(0);

  // Still said once the message that brought the file is loaded.
  await loadOlder(page, name, 1);
  await expect(transcript(page).getByTestId("cited-gone")).toHaveText(`${title} is gone.`);
  await expect(open).toHaveCount(0);
});

test("#3880: with older messages not loaded and the task's list unreadable, nothing opens and the line says so, and a press with the list back opens the file", async ({
  page,
}) => {
  test.slow();
  await longTask("Cited Hazel", { "report.csv": PEARS }, [], ["report.csv"]);
  let refused = true;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (!refused || command.type !== "listHandedFiles") server.send(message);
      else ws.send(JSON.stringify({ type: "result", id, ok: false, error: "No list." }));
    });
    server.onMessage((message) => ws.send(message));
  });
  await openLong(page, "Cited Hazel");
  // The file is loaded, but an older one of its name may not be, so it isn't opened.
  await expect(opener(page, "report.csv")).toBeVisible();
  const open = offer(page, "report.csv", "row 3");
  await open.click();
  await expect(transcript(page).getByText("Couldn't load this task's files.")).toBeVisible();
  await expect(reader(page)).toHaveCount(0);
  refused = false;
  await open.click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
  await expect(transcript(page).getByText("Couldn't load this task's files.")).toHaveCount(0);
});

test("#4223: another file opened while the task's list is read stays open", async ({ page }) => {
  test.slow();
  await longTask(
    "Cited Spindle",
    { "report.csv": PEARS, "other.csv": PEARS.replace("Plums", "Figs") },
    ["report.csv"],
    ["other.csv"],
  );
  let answer: (() => void) | null = null;
  let answered = false;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    let read: string | null = null;
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (read === null && command.type === "listHandedFiles" && command.named) {
        read = id;
        answer = () => server.send(message);
      } else server.send(message);
    });
    server.onMessage((message) => {
      ws.send(message);
      const result = JSON.parse(String(message)) as { type: string; id?: string };
      if (result.type === "result" && result.id === read) answered = true;
    });
  });
  await openLong(page, "Cited Spindle");
  const open = offer(page, "report.csv", "row 3");
  await open.click();
  await expect.poll(() => answer !== null).toBe(true);
  // A newer choice, while the list is on its way.
  await opener(page, "other.csv").click();
  await expect(reader(page).getByRole("heading", { name: "other.csv" })).toBeVisible();
  answer!();
  await expect.poll(() => answered, { timeout: 30_000 }).toBe(true);
  // What the list's answer would have opened is on the page by now.
  await drawn(page);
  await expect(cell(page, 1, 0)).toHaveText("Figs", { timeout: 30_000 });
  await expect(reader(page).getByRole("heading", { name: "other.csv" })).toBeVisible();
  // Pressed again, it is the newest choice.
  await open.click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
});

test("#3880: a chat left while the task's list is read opens nothing, and a list that can't be read says so", async ({
  page,
}) => {
  test.slow();
  const key = await longTask("Cited Sorb", { "report.csv": PEARS }, ["report.csv"], []);
  let armed = false;
  let answered = false;
  let refused = false;
  /** The list's read, held back until the chat is left. */
  const read: { id: string; send: () => void }[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (armed && !read.length && command.type === "listHandedFiles" && command.key === key) {
        read.push({ id, send: () => server.send(message) });
        return;
      }
      if (refused && command.type === "listHandedFiles") {
        ws.send(JSON.stringify({ type: "result", id, ok: false, error: "No list." }));
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const result = JSON.parse(String(message)) as { type: string; id?: string };
      if (result.type === "result" && result.id === read[0]?.id) answered = true;
      ws.send(message);
    });
  });
  await openLong(page, "Cited Sorb");
  armed = true;
  await offer(page, "report.csv", "row 3").click();
  await expect.poll(() => read.length).toBe(1);
  // Another chat of the bot, while the list is on its way.
  const tasks = page.getByRole("list", { name: "Cited Sorb's tasks" }).getByTestId("task");
  await tasks.filter({ hasText: "Other" }).click();
  read[0]!.send();
  await expect.poll(() => answered, { timeout: 30_000 }).toBe(true);
  // Back in the chat: nothing was opened, and the offer is still there.
  await tasks.filter({ hasText: "Stall" }).click();
  const open = offer(page, "report.csv", "row 3");
  await expect(open).toBeVisible({ timeout: 30_000 });
  await expect(reader(page)).toHaveCount(0);
  // The file isn't in the part loaded, so with no list the press opens nothing, says why, and the
  // button stays for another press, which opens it.
  refused = true;
  await open.click();
  await expect(transcript(page).getByText("Couldn't load this task's files.")).toBeVisible();
  await expect(reader(page)).toHaveCount(0);
  refused = false;
  await open.click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);
});
