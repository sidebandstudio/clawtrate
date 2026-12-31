// A brief in its bot's chat: a bot's reply that carries a brief a brief routine published is drawn
// as the brief, on the fixture's briefs (`briefs=on`, `fixture/briefs.ts`): its head, the line
// saying what it read with its "i", what needs the person with its count, today in time order and
// overnight. A card's and a row's sources open in place, one quote at a time (#3523), and a row's
// words can be quoted at their place in the reply's stored words. A card's question is answered
// under it, and a card with nothing to answer opens its task (#3534). A brief the state did not keep
// whole, and a reply with no brief, are drawn as their words. The page clock is held before every
// load, and only it moves the quote that closes as the next opens.
//
// With BRIEF_PICTURES naming a folder, each state's still is saved there too, and with
// BRIEF_RECORDINGS also the recordings at normal speed with a counter on screen.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type Browser, type Locator, type Page } from "@playwright/test";
import { expect, NOW, picture, settle, type Theme } from "./fixture.ts";
import type { ClawtrateBridge, QuestionCard, RoutineBrief } from "../packages/core/src/index.ts";
import { STILL_MS } from "../packages/ui/src/cards/still.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const OUT = process.env.BRIEF_PICTURES;
if (OUT) mkdirSync(OUT, { recursive: true });

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";
const CHAT = "agent:marlow:main";
const HEAT_TASK = "agent:clawtrate-main-bot:heat-pump";
/** How long a closing quote stays drawn, as `BriefReply` keeps it. */
const LEAVE_MS = 120;

const SIZES = [
  { name: "1440", width: 1440, height: 1500 },
  { name: "narrow", width: 760, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

/** Run the page clock `ms` forward in steps of 20 ms, so every timer and frame between runs. */
async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 20) await page.clock.runFor(Math.min(20, left));
}

const briefs = (page: Page) => page.getByTestId("brief");
const brief = (page: Page, title: string) => page.getByRole("article", { name: title });
const section = (page: Page, title: string, name: string) =>
  brief(page, title).getByRole("region", { name });

/** Load the brief chat with the clock held; its history arrives when the clock runs. */
async function load(page: Page, theme: Theme) {
  await holdClock(page);
  await page.goto(`/?${SCENE}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** The brief chat open, its history loaded by the page clock. */
async function open(page: Page, theme: Theme) {
  await load(page, theme);
  await run(page, 400);
  await expect(briefs(page)).toHaveCount(3);
}

/** Scroll a brief's top to the top of the transcript, as a person reads it. */
async function toTop(page: Page, title: string) {
  await brief(page, title).evaluate((element) => element.scrollIntoView({ block: "start" }));
}

/** A still of the page as it is now, saved only when pictures were asked for. */
async function still(page: Page, name: string) {
  if (!OUT) return;
  await page.mouse.move(0, 0);
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: "disabled" });
}

test.describe("#3510: a brief in its bot's chat", () => {
  test("#3510: draws its head, what it read, needs you, today in time order and overnight", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const monday = brief(page, "Monday brief");
    const head = monday.locator("header");
    await expect(head.getByRole("heading", { name: "Monday brief" })).toBeVisible();
    await expect(head).toContainText("Marlow · Monday, Nov 16 · 1:40 PM");
    await expect(monday.getByTestId("brief-read")).toHaveText(
      "Read 3 bots' work since the last brief: 20 of 21 tasks, 1 question waiting, 1 failed task and 1 routine due today.",
    );
    // The "i" says since when it read.
    await monday.getByRole("button", { name: "About what it read" }).focus();
    await expect(monday.getByRole("note")).toHaveText("Since Sunday, Nov 15, 1:40 PM.");
    const needs = section(page, "Monday brief", "Needs you");
    await expect(needs.getByRole("heading")).toHaveText("Needs you2");
    await expect(needs.getByTestId("brief-card").locator(".rbrief-card-text")).toHaveText([
      "Otto asks whether to keep two copies of last night's backup or one.",
      "The DNS blocklist update failed twice and still shows failed.",
    ]);
    // A routine due today sits at its time, first; a row with no time after.
    const today = section(page, "Monday brief", "Today").getByTestId("brief-row");
    await expect(today.nth(0)).toHaveText("9:40 PMOtto checks free space on the media box.");
    await expect(today.nth(1)).toHaveText(
      "Before the installer visits, the five questions and the quote to check are ready.",
    );
    // Overnight: each row with its bot's Clawling.
    const overnight = section(page, "Monday brief", "Overnight").getByTestId("brief-row");
    await expect(overnight).toHaveCount(2);
    await expect(overnight.locator(".avatar")).toHaveCount(2);
    // Each card's sources fold behind "N sources"; each row is a button that unfolds its own.
    await expect(needs.getByRole("button", { name: "1 source" })).toHaveCount(2);
    await expect(today.first()).toHaveRole("button");
    await expect(monday.getByTestId("brief-sources")).toHaveCount(0);
    await expect(monday.getByRole("link")).toHaveCount(0);
  });

  test("#3510: long unbroken words stay inside the brief at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "light");
    const title = "a".repeat(95);
    await page.evaluate((title) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const key = "agent:marlow:main";
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const items = chat.items.map((item) => {
          if (item.messageId !== "brief-monday") return item;
          const brief = structuredClone(item.routineBrief!);
          brief.title = title;
          for (const rows of [brief.needsYou, brief.today, brief.overnight]) {
            rows[0]!.text = "a".repeat(280);
          }
          return { ...item, routineBrief: brief };
        });
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
      });
    }, title);
    const monday = brief(page, title);
    await expect(monday).toBeVisible();
    const parts = monday.locator(".rbrief-title, .rbrief-card-text, .rbrief-row-text");
    await expect(parts).toHaveCount(7);
    expect(
      await parts.evaluateAll((nodes) =>
        nodes
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      ),
    ).toEqual([]);
  });

  test("#3510: Overnight uses the next source's bot when the first is gone", async ({ page }) => {
    await open(page, "dark");
    const rows = section(page, "Monday brief", "Overnight").getByTestId("brief-row");
    await expect(rows.locator(".avatar")).toHaveCount(2);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.filter((bot) => bot.id !== "otto" && bot.id !== "clawtrate-main-bot"),
      }));
    });
    // Otto was the first row's only source. The second still has Pip.
    await expect(rows.first().locator(".avatar")).toHaveCount(0);
    await expect(rows.nth(1).locator(".avatar")).toHaveCount(1);
  });

  test("#3510: says when nothing needs the person, with no count, and when it read nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const sunday = section(page, "Sunday brief", "Needs you");
    await expect(sunday.getByRole("heading")).toHaveText("Needs you");
    await expect(sunday).toContainText("Nothing needs you.");
    await expect(section(page, "Sunday brief", "Overnight").getByTestId("brief-row")).toHaveCount(
      2,
    );
    await expect(brief(page, "Saturday brief").getByTestId("brief-read")).toHaveText(
      "Read nothing.",
    );
    await expect(brief(page, "Saturday brief").getByRole("region")).toHaveCount(1);
  });

  test("#3510: draws a brief the state did not keep whole, and a reply with no brief, as their words", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const transcript = page.getByTestId("transcript");
    await expect(brief(page, "Friday brief")).toHaveCount(0);
    const friday = transcript.locator('[data-message="brief-friday"]');
    await expect(friday.getByRole("heading", { name: "Friday brief" })).toBeVisible();
    await expect(friday).toContainText("Read 1 bot's work since the last brief");
    await expect(transcript.getByText("Tightened the intro and cut about 80 words.")).toBeVisible();
  });

  test("#3510: stays its message: what a message offers, and Find in the chat finds its words", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    // The brief is its reply's message, which a search result and a link open by its id.
    const unit = page.getByTestId("message").filter({ has: brief(page, "Monday brief") });
    await expect(unit).toHaveAttribute("data-message", "brief-monday");
    // Find reads what is drawn: a brief's row is found where it shows.
    await page.locator(".transcript").focus();
    await page.keyboard.press("ControlOrMeta+F");
    await page.getByRole("textbox", { name: "Find in conversation" }).fill("free space on the");
    await expect(page.getByTestId("find-bar").getByRole("status")).toHaveText("1 of 1");
    const inBrief = await page.evaluate(() => {
      const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
      const range = [...(registry.get("clawtrate-find-current") ?? [])][0];
      const node = range?.startContainer;
      const element = node instanceof Element ? node : node?.parentElement;
      return element?.closest('[data-testid="brief"]')?.getAttribute("aria-label") ?? null;
    });
    expect(inBrief).toBe("Monday brief");
  });

  test("#3510: records of what each brief says", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await toTop(page, "Monday brief");
    await picture(brief(page, "Monday brief"), "brief-delivered.png");
    await toTop(page, "Sunday brief");
    await picture(brief(page, "Sunday brief"), "brief-nothing-needs-you.png");
    await toTop(page, "Saturday brief");
    await picture(brief(page, "Saturday brief"), "brief-read-nothing.png");
    const friday = page.getByTestId("transcript").locator('[data-message="brief-friday"]');
    await friday.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await picture(friday, "brief-kept-in-part-as-words.png");
  });

  // Pictures only when asked for: no check rests on them.
  if (OUT)
    for (const theme of ["dark", "light"] as const)
      for (const size of SIZES)
        test(`#3510: the brief chat, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme);
          await toTop(page, "Monday brief");
          await still(page, `delivered-${theme}-${size.name}`);
          await toTop(page, "Sunday brief");
          await still(page, `nothing-needs-you-${theme}-${size.name}`);
        });
});

// Sources and quotes (#3523) -------------------------------------------------------------------

type Host = Fixture & { reads: string[]; holds: (key: string) => number };

const quotes = (page: Page) => page.getByTestId("brief-quote");
const quoteButton = (page: Page) => page.getByRole("button", { name: "Quote", exact: true });
const monday = (page: Page) => brief(page, "Monday brief");
const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.sent);
/** How many times the page read the heat pump task's history. */
const heatReads = (page: Page) =>
  page.evaluate(
    (key) =>
      (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.reads.filter(
        (each) => each === key,
      ).length,
    HEAT_TASK,
  );
/** How many views hold the heat pump task open. */
const heatHolds = (page: Page) =>
  page.evaluate(
    (key) => (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.holds(key),
    HEAT_TASK,
  );

/** The heat pump task as no view of this page holds it: a quote of it holds it to look at. */
async function heatNotHeld(page: Page) {
  await page.evaluate((key) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const transcripts = { ...state.transcripts };
      delete transcripts[key];
      return { ...state, transcripts };
    });
  }, HEAT_TASK);
}

/** The Monday brief's Today row of the heat pump task, opened to its sources. */
async function openHeatRow(page: Page) {
  const today = section(page, "Monday brief", "Today");
  await today.getByTestId("brief-row").nth(1).click();
  return today.getByTestId("brief-sources");
}

/** On an engine that takes quotes of a bot's reply. */
async function quotesOn(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, replyQuotes: true },
    }));
  });
}

/** Select `words` inside `element`'s words, from their first letter, as a person's drag does. */
async function selectWords(element: ReturnType<Page["locator"]>, words: string) {
  await element.evaluate((node, words) => {
    const text = node.firstChild as Text;
    const at = text.data.indexOf(words);
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + words.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, words);
}

/** Words lit as a quote's original, in the order lit. */
const lit = (page: Page) =>
  page.evaluate(() =>
    [
      ...((CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("quoted") ??
        []),
    ].map((range) => range.toString()),
  );

/** A message the person sent with `quotes` of a brief, as the engine records it. */
async function sentWithQuotes(
  page: Page,
  quoted: { at: number; text: string }[],
  messageId = "brief-monday",
) {
  await page.evaluate(
    ({ quoted, key, messageId }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const message = {
          id: "sent-quotes",
          messageId: "sent-quotes",
          role: "user" as const,
          blocks: [],
          model: null,
          timestamp: Date.now(),
          quotes: quoted.map((each) => ({
            messageId,
            from: "Marlow",
            comment: "",
            ...each,
          })),
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...chat, items: [...chat.items, message] },
          },
        };
      });
    },
    { quoted, key: CHAT, messageId },
  );
  return page.locator(".sent-quotes .quoted-passage button");
}

/**
 * Where the reviewer's quote of the DNS card starts in the Monday brief's stored words: its title,
 * the heading, the first row with its source's number, then "The ".
 */
const DNS_AT =
  "Monday brief\nNeeds you\nOtto asks whether to keep two copies of last night's backup or one. [1]\nThe "
    .length;

test.describe("#3523: a brief's sources", () => {
  test("#3523: the arrows and long source names stay inside the brief at phone width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "light");
    const title = "T".repeat(100);
    await page.evaluate(
      ({ key, title }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const bot = "clawtrate-main-bot";
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            [bot]: state.tasksByBot[bot]!.map((task) =>
              task.key === key ? { ...task, title } : task,
            ),
          },
        }));
      },
      { key: HEAT_TASK, title },
    );
    const sources = await openHeatRow(page);
    await expect(sources).toContainText(title);
    const brief = monday(page);
    expect(await brief.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });

  test("#3523: a card's and a row's sources open in place, one quote at a time; Esc closes it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const needs = section(page, "Monday brief", "Needs you");
    const more = needs.getByRole("button", { name: "1 source" }).first();
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    const question = needs.getByRole("button", { name: "Otto's question" });
    await question.click();
    await expect(question).toHaveAttribute("aria-expanded", "true");
    await expect(quotes(page)).toHaveText(
      "Otto asked · 11:40 AMKeep two copies of last night's backup, or one?",
    );
    // A row's sources: a task, a file and a message, each a chip.
    const sources = await openHeatRow(page);
    await expect(sources.locator(".rbrief-source")).toHaveText([
      "Heat pump vs. gas furnace",
      "File in Heat pump vs. gas furnace",
      "Juniper in Heat pump vs. gas furnace",
    ]);
    // Another source opens: the first one's quote fades while the next rises, then is gone.
    const file = sources.getByRole("button", { name: /^File in / });
    await file.click();
    await expect(question).toHaveAttribute("aria-expanded", "false");
    await expect(quotes(page)).toHaveCount(2);
    await expect(page.locator('[data-testid="brief-quote"][data-leaving]')).toHaveCount(1);
    await run(page, LEAVE_MS);
    await expect(quotes(page)).toHaveCount(1);
    await expect(quotes(page)).toContainText("installer-quote.pdf");
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await run(page, LEAVE_MS);
    await expect(quotes(page)).toHaveText(
      "Juniper · YesterdayAsk about the heat pump's rating at your coldest week, the warranty on the compressor, and what the quote leaves out.",
    );
    // Esc closes it and leaves focus on its source.
    const message = sources.getByRole("button", { name: /^Juniper in / });
    await page.keyboard.press("Escape");
    await run(page, LEAVE_MS);
    await expect(quotes(page)).toHaveCount(0);
    await expect(message).toBeFocused();
    await expect(message).toHaveAttribute("aria-expanded", "false");
  });

  test("#3523: a source's task not held yet says Loading… until its history comes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await expect(quotes(page)).toHaveText("Loading…");
    await run(page, 200);
    await expect(quotes(page)).toContainText("rating at your coldest week");
    expect(await heatReads(page)).toBe(1);
  });

  test("#3523: a routine due today opens that routine in Routines", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const today = section(page, "Monday brief", "Today");
    await today.getByTestId("brief-row").first().click();
    await today.getByRole("button", { name: "Disk space watch · 9:40 PM" }).click();
    await expect(page.getByRole("heading", { name: "Disk space watch" }).first()).toBeVisible();
  });

  test("#3523: a source this app can't read counts, and opens nothing", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const overnight = section(page, "Sunday brief", "Overnight");
    await overnight.getByTestId("brief-row").nth(1).click();
    const sources = overnight.getByTestId("brief-sources");
    await expect(sources.locator(".rbrief-source")).toHaveCount(2);
    await expect(sources.locator('[data-kind="unknown"]')).toHaveText("Can't be shown here");
    await expect(sources.getByRole("button")).toHaveCount(1);
  });

  test("#3523: under reduced motion the quote before closes at once, with nothing left fading", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const sources = await openHeatRow(page);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await sources.getByRole("button", { name: /^File in / }).click();
    await expect(page.locator('[data-testid="brief-quote"][data-leaving]')).toHaveCount(0);
    await expect(quotes(page)).toHaveCount(1);
    await expect(quotes(page)).toHaveCSS("animation-name", "none");
  });

  test("#3523: opening a source at the end of the chat keeps the brief where it is", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    const transcript = page.locator(".transcript");
    // At the end of the chat, following it.
    const end = () =>
      transcript.evaluate((element) =>
        Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
      );
    await expect.poll(end).toBeLessThan(2);
    const row = section(page, "Monday brief", "Today").getByTestId("brief-row").nth(1);
    const top = async () => Math.round((await row.boundingBox())!.y);
    const before = await top();
    const sources = await openHeatRow(page);
    await run(page, 100);
    expect(await top()).toBe(before);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await run(page, 400);
    await expect(quotes(page)).toContainText("rating at your coldest week");
    expect(await top()).toBe(before);
  });

  test("#3523: a quote's hold on its task leaves the task open when the person opens it meanwhile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    // The heat pump task, not held by this page: its quote holds it open to look at.
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await run(page, 200);
    await expect(quotes(page)).toContainText("rating at your coldest week");
    expect(await heatHolds(page)).toBe(1);
    const readsBefore = await heatReads(page);
    const sentBefore = (await sent(page)).length;
    // The person opens that task while its quote is open.
    const rail = page.getByRole("navigation", { name: "Bots" });
    await rail.getByRole("button", { name: "Juniper's chats" }).click();
    await rail
      .getByRole("list", { name: "Juniper's tasks" })
      .getByRole("button", { name: /^Heat pump vs\. gas furnace/ })
      .click();
    await run(page, 400);
    await expect(page.locator("h1.task-line")).toContainText("Heat pump vs. gas furnace");
    await expect(
      page.getByTestId("transcript").getByText("Ask about the heat pump's rating"),
    ).toBeVisible();
    // Held all along, never closed and read again.
    const after = (await sent(page)).slice(sentBefore);
    expect(after).not.toContainEqual(
      expect.objectContaining({ type: "closeSession", key: HEAT_TASK }),
    );
    expect(await heatHolds(page)).toBe(1);
    expect(await heatReads(page)).toBe(readsBefore);
  });

  test("#3523: a quote's hold ends when its quote closes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    const message = sources.getByRole("button", { name: /^Juniper in / });
    await message.click();
    await run(page, 200);
    expect(await heatHolds(page)).toBe(1);
    await message.click();
    await run(page, 200);
    expect(await heatHolds(page)).toBe(0);
  });
});

test.describe("#3523: quotes sharing a task's hold", () => {
  test("#3523: the next chip of the same task keeps reading it as the one before closes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await run(page, 200);
    await expect(quotes(page)).toContainText("rating at your coldest week");
    // The file is in the same task: its quote takes over the hold as the message's closes.
    await sources.getByRole("button", { name: /^File in / }).click();
    await run(page, 400);
    await expect(quotes(page)).toHaveCount(1);
    await expect(quotes(page)).toContainText("installer-quote.pdf");
    expect(await heatHolds(page)).toBe(1);
    expect(await heatReads(page)).toBe(1);
  });

  test("#3523: two briefs' quotes of one task share its hold until the last closes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    // The Sunday brief's second overnight row rests on the heat pump task's message too.
    await page.evaluate(
      ({ chat, key }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const items = state.transcripts[chat]!.items.map((item) => {
            if (item.messageId !== "brief-sunday") return item;
            const brief = structuredClone(item.routineBrief!);
            brief.overnight[1]!.sources = [
              {
                kind: "message",
                messageId: "msg-heat-pump-questions",
                taskId: key,
                botId: "clawtrate-main-bot",
              },
            ];
            return { ...item, routineBrief: brief };
          });
          return {
            ...state,
            transcripts: { ...state.transcripts, [chat]: { ...state.transcripts[chat]!, items } },
          };
        });
      },
      { chat: CHAT, key: HEAT_TASK },
    );
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    const monday = sources.getByRole("button", { name: /^Juniper in / });
    await monday.click();
    await run(page, 200);
    const sunday = section(page, "Sunday brief", "Overnight");
    await sunday.getByTestId("brief-row").nth(1).click();
    await sunday.getByRole("button", { name: /^Juniper/ }).click();
    await run(page, 200);
    await expect(quotes(page)).toHaveCount(2);
    expect(await heatHolds(page)).toBe(1);
    // The Monday brief's quote closes; the Sunday brief's still reads the task.
    await monday.click();
    await run(page, 400);
    await expect(sunday.getByTestId("brief-quote")).toContainText("rating at your coldest week");
    expect(await heatHolds(page)).toBe(1);
    expect(await heatReads(page)).toBe(1);
    // The last closes: the hold goes.
    await sunday.getByRole("button", { name: /^Juniper/ }).click();
    await run(page, 400);
    expect(await heatHolds(page)).toBe(0);
  });
});

type SourceHost = Host & {
  send(command: Host["sent"][number]): Promise<void>;
  refuseReopen(key: string, error: string): void;
};
const FULL = "A view can hold 4 tasks open at once.";

test("#3523: a source can take over a preview that lets go while its words are open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page, "dark");
  await heatNotHeld(page);
  const preview = (hold: boolean) =>
    page.evaluate(
      ({ key, hold }) => {
        const host = (window as unknown as { clawtrateFixture: SourceHost }).clawtrateFixture;
        void host.send(
          hold ? { type: "openSession", key, preview: true } : { type: "closeSession", key },
        );
      },
      { key: HEAT_TASK, hold },
    );
  await preview(true);
  await run(page, 200);
  const sources = await openHeatRow(page);
  const message = sources.getByRole("button", { name: /^Juniper in / });
  await message.click();
  await expect(quotes(page)).toContainText("rating at your coldest week");
  await preview(false);
  await run(page, 400);
  await expect(quotes(page)).toContainText("rating at your coldest week");
  expect(await heatHolds(page)).toBe(1);
  await message.click();
  await run(page, 200);
  expect(await heatHolds(page)).toBe(0);
});

for (const when of ["opening", "reconnecting"] as const) {
  test(`#3523: a source refused while ${when} shows why and can be opened again`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await heatNotHeld(page);
    const sources = await openHeatRow(page);
    const message = sources.getByRole("button", { name: /^Juniper in / });
    if (when === "opening")
      await page.evaluate(
        ({ key, error }) => {
          const host = (window as unknown as { clawtrateFixture: SourceHost }).clawtrateFixture;
          const send = host.send;
          host.send = async (command) => {
            if (command.type === "openSession" && command.key === key) {
              host.send = send;
              throw new Error(error);
            }
            await send(command);
          };
        },
        { key: HEAT_TASK, error: FULL },
      );
    await message.click();
    await run(page, 200);
    if (when === "reconnecting") {
      await expect(quotes(page)).toContainText("rating at your coldest week");
      await page.evaluate(
        ({ key, error }) => {
          (window as unknown as { clawtrateFixture: SourceHost }).clawtrateFixture.refuseReopen(
            key,
            error,
          );
        },
        { key: HEAT_TASK, error: FULL },
      );
    }
    await run(page, 400);
    await expect(quotes(page)).toContainText(FULL);
    expect(await heatHolds(page)).toBe(0);
    await message.click();
    await run(page, 200);
    await message.click();
    await run(page, 200);
    await expect(quotes(page)).toContainText("rating at your coldest week");
    expect(await heatHolds(page)).toBe(1);
  });
}

test("#3523: a selection across an unquotable row and another row offers no Quote", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page, "dark");
  await quotesOn(page);
  // One row no longer matches its stored words. It still counts towards the selection.
  await page.evaluate((key) => {
    const host = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    host.setState((state) => {
      const chat = state.transcripts[key]!;
      const items = chat.items.map((item) => {
        if (item.messageId !== "brief-monday") return item;
        const brief = structuredClone(item.routineBrief!);
        brief.needsYou[0]!.text = "These words differ from the stored reply.";
        return { ...item, routineBrief: brief };
      });
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
    });
  }, CHAT);
  const cards = section(page, "Monday brief", "Needs you").locator(".rbrief-card-text");
  await expect(cards.first()).toHaveText("These words differ from the stored reply.");
  await cards.first().evaluate((first) => {
    const second = first.closest(".rbrief-cards")!.querySelectorAll(".rbrief-card-text")[1]!;
    const range = document.createRange();
    range.setStart(first.firstChild!, 5);
    range.setEnd(second.firstChild!, 5);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await run(page, 100);
  await expect(quoteButton(page)).toHaveCount(0);
});

test("#3523: an existing quote can return to the stored title and read line without offering them to quote", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page, "dark");
  await quotesOn(page);
  const beforeRead = "Saturday brief\nNothing needs you.\n";
  const passages = await sentWithQuotes(
    page,
    [
      { at: 0, text: "Saturday brief" },
      { at: beforeRead.length, text: "Read nothing." },
    ],
    "brief-saturday",
  );
  await passages.first().click();
  await run(page, 100);
  expect(await lit(page)).toEqual(["Saturday brief"]);
  await passages.nth(1).click();
  await run(page, 100);
  expect(await lit(page)).toEqual(["Read nothing."]);
});

test.describe("#3523: quoting a drawn brief", () => {
  test("#3523: selected words of a card are quoted at their place in the stored words, and lit there again", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    await quotesOn(page);
    const card = section(page, "Monday brief", "Needs you").locator(".rbrief-card-text").nth(1);
    await selectWords(card, "DNS blocklist update failed twice");
    await quoteButton(page).click();
    await page.locator(".quote-action").getByRole("button", { name: "Send" }).click();
    await run(page, 200);
    const message = (await sent(page)).find((each) => each.type === "sendMessage");
    expect(message).toMatchObject({
      quotes: [
        { messageId: "brief-monday", at: DNS_AT, text: "DNS blocklist update failed twice" },
      ],
    });
    // Sent: its quote finds its words again in the drawn brief.
    const passage = await sentWithQuotes(page, [
      { at: DNS_AT, text: "DNS blocklist update failed twice" },
    ]);
    await passage.click();
    await run(page, 100);
    expect(await lit(page)).toEqual(["DNS blocklist update failed twice"]);
    await expect(page.getByText("Original unavailable.", { exact: true })).toHaveCount(0);
  });

  test("#3523: a row's words selected with the pointer are quoted without opening the row", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    await quotesOn(page);
    const row = section(page, "Monday brief", "Today").getByTestId("brief-row").first();
    const words = row.locator(".rbrief-row-text");
    const box = (await words.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(quoteButton(page)).toBeVisible();
    await expect(row).toHaveAttribute("aria-expanded", "false");
    await quoteButton(page).click();
    await page.locator(".quote-action").getByRole("button", { name: "Add to draft" }).click();
    await expect(page.locator(".composer .quoted-passage")).toContainText("Otto checks");
  });

  test("#3523: an earlier quote of the stored words lights its exact words in the drawn brief", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    await quotesOn(page);
    // Made where the brief was drawn as its words: offsets into the stored words. The second runs
    // from a card past its source's number and the heading into Today's untimed row.
    const passages = await sentWithQuotes(page, [
      { at: DNS_AT, text: "DNS blocklist update failed twice" },
      {
        at: DNS_AT + "DNS blocklist update failed twice and ".length,
        text: "still shows failed. [2]\nToday\nBefore the installer",
      },
      { at: DNS_AT, text: "DNS blocklist update failed three times" },
    ]);
    await passages.nth(0).click();
    await run(page, 100);
    expect(await lit(page)).toEqual(["DNS blocklist update failed twice"]);
    await passages.nth(1).click();
    await run(page, 100);
    expect(await lit(page)).toEqual(["still shows failed.", "Before the installer"]);
    // Words the reply doesn't have at that place: as any quote's.
    await passages.nth(2).click();
    await run(page, 100);
    await expect(page.getByText("Original unavailable.", { exact: true })).toBeVisible();
  });

  test("#3523: headings, dates, times, labels and the count are not offered to quote", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark");
    await quotesOn(page);
    const article = monday(page);
    for (const label of [
      article.locator(".rbrief-from > span:last-child"),
      article.locator(".rbrief-title"),
      article.getByTestId("brief-read"),
      section(page, "Monday brief", "Needs you").getByRole("heading"),
      section(page, "Monday brief", "Today").locator(".rbrief-lead").first(),
    ]) {
      await label.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      });
      await run(page, 40);
      await expect(quoteButton(page)).toHaveCount(0);
    }
    // A row's time with its words: only the words are quoted.
    const row = section(page, "Monday brief", "Today").getByTestId("brief-row").first();
    await row.evaluate((element) => {
      const range = document.createRange();
      range.setStart(element.querySelector(".rbrief-lead")!.firstChild!, 0);
      range.setEnd(element.querySelector(".rbrief-row-text")!.firstChild!, 11);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await quoteButton(page).click();
    await page.locator(".quote-action").getByRole("button", { name: "Send" }).click();
    await run(page, 200);
    const message = (await sent(page)).find((each) => each.type === "sendMessage");
    expect(message).toMatchObject({ quotes: [{ text: "Otto checks" }] });
    // Words of two rows are not one passage of the stored reply.
    const cards = section(page, "Monday brief", "Needs you").locator(".rbrief-card-text");
    await cards.first().evaluate((first) => {
      const second = first.closest(".rbrief-cards")!.querySelectorAll(".rbrief-card-text")[1]!;
      const range = document.createRange();
      range.setStart(first.firstChild!, 5);
      range.setEnd(second.firstChild!, 5);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await run(page, 40);
    await expect(quoteButton(page)).toHaveCount(0);
  });
});

/** The CPU slowed `rate` times while `step` runs, and back to full speed after. */
async function slowed(page: Page, rate: number, step: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  try {
    await step();
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

for (const rate of [6, 30]) {
  test(`#3510: the briefs draw as built with the CPU slowed, at ${rate}x`, async ({ page }) => {
    if (rate === 30) test.slow();
    await page.setViewportSize({ width: 1440, height: 1500 });
    await slowed(page, rate, async () => {
      await open(page, "dark");
      const monday = brief(page, "Monday brief");
      await expect(monday.getByTestId("brief-read")).toHaveText(
        /^Read 3 bots' work since the last brief: 20 of 21 tasks/,
      );
      await expect(
        section(page, "Monday brief", "Needs you").getByTestId("brief-card"),
      ).toHaveCount(2);
      await expect(
        section(page, "Monday brief", "Today").getByTestId("brief-row").first(),
      ).toHaveText("9:40 PMOtto checks free space on the media box.");
      await expect(section(page, "Sunday brief", "Needs you")).toContainText("Nothing needs you.");
    });
  });
}

for (const rate of [6, 30]) {
  test(`#3523: the quote before closes when the page clock passes its fade, at ${rate}x`, async ({
    page,
  }) => {
    if (rate === 30) test.slow();
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await slowed(page, rate, async () => {
      const sources = await openHeatRow(page);
      await sources.getByRole("button", { name: /^Juniper in / }).click();
      await expect(quotes(page)).toContainText("rating at your coldest week");
      await sources.getByRole("button", { name: /^File in / }).click();
      // Held by the clock: the fading quote stays until the clock passes its fade.
      await expect(quotes(page)).toHaveCount(2);
      await run(page, LEAVE_MS - 20);
      await expect(quotes(page)).toHaveCount(2);
      await run(page, 20);
      await expect(quotes(page)).toHaveCount(1);
      await expect(quotes(page)).toContainText("installer-quote.pdf");
    });
  });
}

/** Where the Today row of the heat pump task starts in the Monday brief's stored words. */
const HEAT_AT =
  DNS_AT + "DNS blocklist update failed twice and still shows failed. [2]\nToday\n".length;

// Pictures only when asked for: no check rests on them.
if (OUT)
  test.describe("#3523: pictures", () => {
    for (const theme of ["dark", "light"] as const)
      for (const size of SIZES)
        test(`#3523: a source open, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme);
          const sources = await openHeatRow(page);
          await sources.getByRole("button", { name: /^Juniper in / }).click();
          await expect(quotes(page)).toContainText("rating at your coldest week");
          await run(page, 400);
          await section(page, "Monday brief", "Today").evaluate((element) =>
            element.scrollIntoView({ block: "start" }),
          );
          await still(page, `source-open-${theme}-${size.name}`);
        });

    for (const theme of ["dark", "light"] as const)
      for (const size of [SIZES[0], SIZES[2]])
        test(`#3523: quotes lit in the drawn brief, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme);
          await quotesOn(page);
          const card = section(page, "Monday brief", "Needs you")
            .locator(".rbrief-card-text")
            .nth(1);
          await card.scrollIntoViewIfNeeded();
          await selectWords(card, "DNS blocklist update failed twice");
          await expect(quoteButton(page)).toBeVisible();
          if (theme === "dark" && size.name === "1440") {
            await settle(page);
            await page.screenshot({
              path: join(OUT, "quote-offered-card-dark-1440.png"),
              animations: "disabled",
            });
          }
          await quoteButton(page).click();
          await page.locator(".quote-action").getByRole("button", { name: "Send" }).click();
          await run(page, 200);
          // The quote made here, sent, then found again in the drawn brief.
          const passages = await sentWithQuotes(page, [
            { at: DNS_AT, text: "DNS blocklist update failed twice" },
            { at: HEAT_AT + "Before the installer visits, ".length, text: "the five questions" },
          ]);
          await passages.nth(0).click();
          await run(page, 100);
          expect(await lit(page)).toEqual(["DNS blocklist update failed twice"]);
          await still(page, `quote-made-lit-${theme}-${size.name}`);
          // An earlier quote of the stored words, made where the brief was drawn as its words.
          await passages.nth(1).click();
          await run(page, 100);
          expect(await lit(page)).toEqual(["the five questions"]);
          await still(page, `saved-quote-lit-${theme}-${size.name}`);
        });
  });

// Recordings at normal speed, with a counter on screen: the page clock is left alone.
if (OUT)
  test.describe("#3523: recordings", () => {
    /** A counter of milliseconds since the page drew, in the top corner. */
    const counter = (page: Page) =>
      page.addInitScript(() => {
        const start = performance.now();
        const draw = () => {
          let tag = document.getElementById("brief-counter");
          if (!tag && document.body) {
            tag = document.createElement("div");
            tag.id = "brief-counter";
            tag.style.cssText =
              "position:fixed;top:8px;right:60px;z-index:99999;font:600 14px monospace;background:#000;color:#ff0;padding:4px 8px;border-radius:6px";
            document.body.append(tag);
          }
          if (tag) tag.textContent = `${Math.round(performance.now() - start)} ms`;
          requestAnimationFrame(draw);
        };
        requestAnimationFrame(draw);
      });

    /** A page of its own context, recording at 1440 by 1000, with the config's address and zone. */
    async function recording(browser: Browser, reducedMotion: "reduce" | "no-preference") {
      const { baseURL, locale, timezoneId } = test.info().project.use;
      const context = await browser.newContext({
        ...(baseURL === undefined ? {} : { baseURL }),
        ...(locale === undefined ? {} : { locale }),
        ...(timezoneId === undefined ? {} : { timezoneId }),
        colorScheme: "dark",
        reducedMotion,
        viewport: { width: 1440, height: 1000 },
        recordVideo: { dir: test.info().outputPath("video"), size: { width: 1440, height: 1000 } },
      });
      return context.newPage();
    }

    for (const [name, motion, interrupted] of [
      ["recording-source-open", "no-preference", false],
      ["recording-source-interrupted", "no-preference", true],
      ["recording-source-reduced-motion", "reduce", false],
    ] as const)
      test(`#3523: ${name}`, async ({ browser }) => {
        const page = await recording(browser, motion);
        await counter(page);
        // The page's own clock: the video shows what moves as it is drawn.
        await page.goto(`/?${SCENE}&theme=dark`);
        await expect(briefs(page)).toHaveCount(3);
        await section(page, "Monday brief", "Today").evaluate((element) =>
          element.scrollIntoView({ block: "start" }),
        );
        await page.waitForTimeout(600);
        const sources = await openHeatRow(page);
        await page.waitForTimeout(500);
        await sources.getByRole("button", { name: /^Juniper in / }).click();
        await page.waitForTimeout(900);
        await sources.getByRole("button", { name: /^File in / }).click();
        await page.waitForTimeout(interrupted ? 40 : 900);
        if (interrupted) {
          // Pressed again during the fade, then once more.
          await sources.getByRole("button", { name: /^Juniper in / }).click();
          await page.waitForTimeout(40);
          await sources.getByRole("button", { name: /^File in / }).click();
          await page.waitForTimeout(900);
        }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(800);
        const video = page.video();
        await page.context().close();
        await video?.saveAs(join(OUT!, `${name}.webm`));
      });
  });

// Answering from a card, and "Open task" (#3534) ----------------------------------------------

const ASKING_TASK = "agent:otto:backup-check";
const ASKED_CARD = "turn-backup-ask:call_keep_copies";
const DAYS = { turnId: "turn-backup-ask", requestId: "call_keep_days" };
const DAYS_CARD = `${DAYS.turnId}:${DAYS.requestId}`;

type AnswerHost = SourceHost & {
  sendFrom(view: string, command: Host["sent"][number]): Promise<void>;
  invoke(command: Host["sent"][number]): Promise<unknown>;
};

const needsYou = (page: Page, title = "Monday brief") => section(page, title, "Needs you");
/** Needs you's own heading, with its count. */
const countOf = (page: Page, title = "Monday brief") =>
  needsYou(page, title).locator(".rbrief-section-name");
const card = (page: Page, index: number, title = "Monday brief") =>
  needsYou(page, title).getByTestId("brief-card").nth(index);
const answerButton = (within: Locator) =>
  within.getByRole("button", { name: "Answer", exact: true });
const asked = (within: Locator) => within.getByTestId("brief-question");
const questionCard = (within: Locator) => asked(within).getByTestId("question-card");
/** The fixture clock is paused. Let a newly opened question reach its first decision. */
async function openQuestion(within: Locator) {
  await answerButton(within).click();
  const choice = questionCard(within).getByRole("group").getByRole("button").first();
  await expect(choice).toBeVisible();
  await expect
    .poll(async () => {
      await within.page().clock.runFor(STILL_MS);
      return choice.isEnabled();
    })
    .toBe(true);
}
/** The answers and dismissals the page wrote, in order. */
const answerWrites = async (page: Page) =>
  (await sent(page)).filter(
    (each) => each.type === "answerQuestion" || each.type === "dismissQuestion",
  );
/** How many views hold the asking task open, and how often the page read its history. */
const askingHolds = (page: Page) =>
  page.evaluate(
    (key) => (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.holds(key),
    ASKING_TASK,
  );
const askingReads = (page: Page) =>
  page.evaluate(
    (key) =>
      (window as unknown as { clawtrateFixture: Host }).clawtrateFixture.reads.filter(
        (each) => each === key,
      ).length,
    ASKING_TASK,
  );

/** Change the brief item `messageId` in the brief chat, as `edit` changes its brief. */
async function changeBrief(page: Page, messageId: string, edit: (brief: RoutineBrief) => void) {
  const brief = await page.evaluate(
    ({ chat, messageId }) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
        .getState()
        .transcripts[chat]!.items.find((item) => item.messageId === messageId)!.routineBrief!,
    { chat: CHAT, messageId },
  );
  edit(brief);
  await page.evaluate(
    ({ chat, messageId, brief }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const items = state.transcripts[chat]!.items.map((item) =>
          item.messageId === messageId ? { ...item, routineBrief: brief } : item,
        );
        return {
          ...state,
          transcripts: { ...state.transcripts, [chat]: { ...state.transcripts[chat]!, items } },
        };
      });
    },
    { chat: CHAT, messageId, brief },
  );
}

/**
 * A second question waiting in the asking task, which the Monday brief's second card cites in
 * place of the DNS failure: two cards whose questions are in one task.
 */
async function twoQuestions(page: Page) {
  await page.evaluate(
    ({ key, first, second }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const asking = state.transcripts[key]!;
        const like = asking.questions.find((each) => each.id === first)!;
        const days = {
          ...structuredClone(like),
          id: second,
          questions: [
            {
              ...like.questions[0]!,
              question: "Keep the old backups for 30 days, or 7?",
              options: [
                { index: 0, label: "30 days", description: null, value: "30" },
                { index: 1, label: "7 days", description: null, value: "7" },
              ],
            },
          ],
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...asking, questions: [...asking.questions, days] },
          },
        };
      });
    },
    { key: ASKING_TASK, first: ASKED_CARD, second: DAYS_CARD },
  );
  await changeBrief(page, "brief-monday", (brief) => {
    const ids = { ...DAYS, taskId: ASKING_TASK };
    brief.needsYou[1] = {
      text: "Otto asks how long to keep the old backups.",
      sources: [{ kind: "request", ...ids, botId: "otto" }],
      answers: [ids],
    };
  });
}

/** The Sunday brief cites the Monday brief's question too: two briefs in one chat, one question. */
async function sundayCitesIt(page: Page) {
  await changeBrief(page, "brief-sunday", (brief) => {
    const ids = { turnId: "turn-backup-ask", requestId: "call_keep_copies", taskId: ASKING_TASK };
    brief.needsYou = [
      {
        text: "Otto still asks whether to keep two copies of last night's backup or one.",
        sources: [{ kind: "request", ...ids, botId: "otto" }],
        answers: [ids],
      },
    ];
  });
}

/**
 * The asking task as no view of this page holds it: Answer reads it through the shared hold. Its
 * row in the list waits on a question while `waiting`, as the engine marks it, or on nothing.
 */
async function askingNotHeld(page: Page, waiting = true) {
  await page.evaluate(
    ({ key, waiting }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcripts = { ...state.transcripts };
        delete transcripts[key];
        const tasksByBot = Object.fromEntries(
          Object.entries(state.tasksByBot).map(([bot, tasks]) => [
            bot,
            tasks.map((task) => {
              if (task.key !== key) return task;
              const { waitingFor: _, waitingSince: __, ...rest } = task;
              return waiting
                ? { ...rest, status: "waiting" as const, waitingFor: "question" as const }
                : { ...rest, status: "done" as const };
            }),
          ]),
        );
        return { ...state, transcripts, tasksByBot };
      });
    },
    { key: ASKING_TASK, waiting },
  );
}

/** The asking task's questions in its record, as `edit` changes them. */
async function changeQuestions(page: Page, edit: (questions: QuestionCard[]) => QuestionCard[]) {
  const questions = await page.evaluate(
    (key) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().transcripts[
        key
      ]!.questions,
    ASKING_TASK,
  );
  await page.evaluate(
    ({ key, questions }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...state.transcripts[key]!, questions } },
      }));
    },
    { key: ASKING_TASK, questions: edit(questions) },
  );
}

for (const status of ["answered", "dismissed", "closed"] as const)
  test(`#6368: a question ${status === "answered" ? "answered in a later run" : status} needs no earlier page`, async ({
    page,
  }) => {
    await open(page, "dark");
    await page.evaluate(
      ({ key, id, status }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const later = {
            id: "late",
            role: "user" as const,
            messageId: "late",
            intoRun: "later",
            timestamp: Date.now(),
            model: null,
            blocks: [{ kind: "text" as const, text: "One copy" }],
            answers: { id, question: "How many copies?" },
          };
          const updated = {
            ...chat,
            hasMore: true,
            loadedAt: Date.now(),
            items: status === "answered" ? [...chat.items, later] : chat.items,
            questions: chat.questions.map((each) =>
              each.id === id
                ? {
                    ...each,
                    status,
                    answers: status === "answered" ? { answer: ["One copy"] } : null,
                  }
                : each,
            ),
          };
          return { ...state, transcripts: { ...state.transcripts, [key]: updated } };
        });
      },
      { key: ASKING_TASK, id: ASKED_CARD, status },
    );
    await run(page, 400);
    const first = card(page, 0);
    await expect(answerButton(first)).toHaveCount(0);
    if (status === "answered")
      await expect(first.getByRole("button", { name: "Open task", exact: true })).toBeVisible();
    await expect(first.getByRole("button", { name: "Details", exact: true })).toHaveCount(0);
  });

for (const moved of [false, true])
  test(`#6368: checking earlier messages by keyboard ${moved ? "leaves focus where the person moved it" : "hands focus to the button above"}`, async ({
    page,
  }) => {
    await open(page, "dark");
    await changeQuestions(page, (questions) =>
      questions.map((each) =>
        each.id === ASKED_CARD
          ? { ...each, status: "answered", answers: { [each.questions[0]!.id]: ["One copy"] } }
          : each,
      ),
    );
    await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & Fixture;
      };
      const chat = (hasMore: boolean) =>
        clawtrateFixture.setState((state) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...state.transcripts[key]!, loadedAt: Date.now(), hasMore },
          },
        }));
      chat(true);
      // The earlier page arrives when the test asks for it.
      const send = clawtrateFixture.send.bind(clawtrateFixture);
      clawtrateFixture.send = async (command) => {
        if (command.type !== "loadEarlier") return send(command);
        await new Promise((resolve) => addEventListener("earlier-page", resolve, { once: true }));
        chat(false);
      };
    }, ASKING_TASK);
    await run(page, 400);
    const first = card(page, 0);
    await first.getByRole("button", { name: "Details", exact: true }).press("Enter");
    await first.getByRole("button", { name: "Check earlier messages" }).press("Enter");
    await run(page, 100);
    await expect(first.getByRole("button", { name: "Loading…" })).toBeFocused();
    const sources = first.getByRole("button", { name: "1 source" });
    if (moved) await sources.focus();
    await page.evaluate(() => dispatchEvent(new Event("earlier-page")));
    await run(page, 100);
    await expect(first.getByRole("button", { name: "Loading…" })).toHaveCount(0);
    await expect(
      moved ? sources : first.getByRole("button", { name: "Hide details" }),
    ).toBeFocused();
  });

test.describe("#3534: answering a brief's question from its card", () => {
  test("#3534: one write from the card, shown answered from the record, the count going 2, 1, gone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await twoQuestions(page);
    const heading = countOf(page);
    await expect(heading).toHaveText("Needs you2");
    const first = card(page, 0);
    const second = card(page, 1);
    await openQuestion(first);
    await expect(answerButton(first)).toHaveAttribute("aria-expanded", "true");
    // The question as its own task draws it, with no ×: a brief only answers.
    await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
    await expect(questionCard(first).getByRole("heading")).toHaveText(
      "Keep two copies of last night's backup, or one?",
    );
    await expect(first.getByRole("button", { name: /^Dismiss/ })).toHaveCount(0);
    await questionCard(first).getByRole("button", { name: "Two copies" }).click();
    // Pressed, not yet answered: the record still says waiting, and so does the brief.
    await expect(questionCard(first)).toHaveAttribute("aria-busy", "true");
    await expect(heading).toHaveText("Needs you2");
    await run(page, 400);
    expect(await answerWrites(page)).toEqual([
      expect.objectContaining({
        type: "answerQuestion",
        key: ASKING_TASK,
        questionId: ASKED_CARD,
        // The option pressed, by its place: "Two copies".
        answers: { answer: [{ option: 0 }] },
      }),
    ]);
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(questionCard(first)).toContainText("Two copies");
    await expect(answerButton(first)).toHaveCount(0);
    await expect(heading).toHaveText("Needs you1");
    // The other card's question, in the same task, is still waiting, and nothing is loading.
    await expect(answerButton(second)).toBeVisible();
    await expect(needsYou(page).getByText("Loading…")).toHaveCount(0);
    await openQuestion(second);
    await questionCard(second).getByRole("button", { name: "7 days" }).click();
    await run(page, 400);
    await expect(questionCard(second)).toHaveAttribute("data-state", "answered");
    await expect(heading).toHaveText("Needs you");
    await expect(needsYou(page).locator(".rbrief-count")).toHaveCount(0);
    expect((await answerWrites(page)).map((each) => each.type)).toEqual([
      "answerQuestion",
      "answerQuestion",
    ]);
  });

  test("#3534: one row with two questions counts once until both are answered", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, "dark");
    await twoQuestions(page);
    await changeBrief(page, "brief-monday", (brief) => {
      const [first, second] = brief.needsYou;
      brief.needsYou = [
        {
          text: "Otto asks how many copies to keep and for how long.",
          sources: [...first!.sources, ...second!.sources],
          answers: [...first!.answers, ...second!.answers],
        },
      ];
    });
    const row = card(page, 0);
    await expect(countOf(page)).toHaveText("Needs you1");
    await openQuestion(row);
    await questionCard(row).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    await expect(questionCard(row).first()).toHaveAttribute("data-state", "answered");
    await expect(countOf(page)).toHaveText("Needs you1");
    await expect(answerButton(row)).toHaveAttribute("aria-expanded", "true");
    await expect(questionCard(row).nth(1)).toHaveAttribute("data-state", "pending");
    await needsYou(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
    await still(page, "two-questions-dark-1440");
    await questionCard(row).getByRole("button", { name: "7 days" }).press("Escape");
    await expect(answerButton(row)).toBeFocused();
    await expect(questionCard(row)).toHaveCount(1);
    await expect(questionCard(row)).toHaveAttribute("data-state", "answered");
    await openQuestion(row);
    await questionCard(row).getByRole("button", { name: "7 days" }).click();
    await run(page, 400);
    await expect(row.locator('[data-testid="question-card"][data-state="answered"]')).toHaveCount(
      2,
    );
    await expect(countOf(page)).toHaveText("Needs you");
    await expect(answerButton(row)).toHaveCount(0);
    expect(await answerWrites(page)).toEqual([
      expect.objectContaining({
        type: "answerQuestion",
        key: ASKING_TASK,
        questionId: ASKED_CARD,
        answers: { answer: [{ option: 0 }] },
      }),
      expect.objectContaining({
        type: "answerQuestion",
        key: ASKING_TASK,
        questionId: DAYS_CARD,
        answers: { answer: [{ option: 1 }] },
      }),
    ]);
  });

  test("#3534: a question settled in another task leaves the row's second question answerable", async ({
    page,
  }) => {
    await open(page, "dark");
    await heatNotHeld(page);
    await changeBrief(page, "brief-monday", (brief) => {
      const first = brief.needsYou[0]!;
      const other = { taskId: HEAT_TASK, turnId: "turn-heat", requestId: "pick-day" };
      first.sources.unshift({ kind: "request", ...other, botId: "clawtrate-main-bot" });
      first.answers.unshift(other);
    });
    const row = card(page, 0);
    await expect(countOf(page)).toHaveText("Needs you2");
    await openQuestion(row);
    await expect(questionCard(row)).toHaveCount(1);
    await questionCard(row).getByRole("button", { name: "One copy" }).click();
    await run(page, 400);
    await expect(countOf(page)).toHaveText("Needs you1");
    await expect(row.getByRole("button", { name: /^Open task Heat pump/ })).toBeVisible();
    expect(await heatHolds(page)).toBe(0);
    expect(await answerWrites(page)).toEqual([
      expect.objectContaining({ type: "answerQuestion", key: ASKING_TASK, questionId: ASKED_CARD }),
    ]);
  });

  test("#3534: a repeated reference opens just one question", async ({ page }) => {
    await open(page, "dark");
    await changeBrief(page, "brief-monday", (brief) => {
      const { answers } = brief.needsYou[0]!;
      answers.push({ ...answers[0]! });
    });
    const row = card(page, 0);
    await openQuestion(row);
    await expect(questionCard(row)).toHaveCount(1);
    await questionCard(row).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    await expect(countOf(page)).toHaveText("Needs you1");
    expect(await answerWrites(page)).toHaveLength(1);
  });

  test("#3534: answered in its own task while the brief is open, the brief's card follows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const first = card(page, 0);
    await answerButton(first).click();
    await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
    // Answered from another window of the same host: its record changes, the brief follows.
    await page.evaluate(
      ({ key, id }) =>
        (window as unknown as { clawtrateFixture: AnswerHost }).clawtrateFixture.sendFrom(
          "second-window",
          {
            type: "answerQuestion",
            key,
            questionId: id,
            answers: { answer: ["One copy"] },
          } as never,
        ),
      { key: ASKING_TASK, id: ASKED_CARD },
    );
    await run(page, 400);
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(questionCard(first)).toContainText("One copy");
    await expect(answerButton(first)).toHaveCount(0);
    await expect(countOf(page)).toHaveText("Needs you1");
    // The one answer is the other window's: the brief wrote nothing.
    expect(await answerWrites(page)).toEqual([
      expect.objectContaining({ answers: { answer: ["One copy"] } }),
    ]);
  });

  test("#3534: two briefs citing one question: answered in one, both show it, neither loading", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await sundayCitesIt(page);
    const sunday = card(page, 0, "Sunday brief");
    await expect(countOf(page, "Sunday brief")).toHaveText("Needs you1");
    await openQuestion(sunday);
    await expect(questionCard(sunday)).toHaveAttribute("data-state", "pending");
    const monday = card(page, 0);
    await openQuestion(monday);
    await questionCard(monday).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    for (const each of [monday, sunday]) {
      await expect(questionCard(each)).toHaveAttribute("data-state", "answered");
      await expect(answerButton(each)).toHaveCount(0);
    }
    await expect(countOf(page, "Sunday brief")).toHaveText("Needs you");
    await expect(countOf(page)).toHaveText("Needs you1");
    await expect(page.getByTestId("brief").getByText("Loading…")).toHaveCount(0);
    expect(await answerWrites(page)).toHaveLength(1);
  });

  test("#3534: a question whose task isn't held is read through the shared hold, released by its last reader", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await sundayCitesIt(page);
    await askingNotHeld(page);
    // Not read here: the brief's own word stands, and Answer is offered.
    await expect(countOf(page)).toHaveText("Needs you2");
    const monday = card(page, 0);
    await answerButton(monday).click();
    await expect(asked(monday)).toHaveText("Loading…");
    await run(page, 200);
    await expect(questionCard(monday)).toHaveAttribute("data-state", "pending");
    expect(await askingHolds(page)).toBe(1);
    const sunday = card(page, 0, "Sunday brief");
    await answerButton(sunday).click();
    await run(page, 200);
    await expect(questionCard(sunday)).toHaveAttribute("data-state", "pending");
    expect(await askingHolds(page)).toBe(1);
    expect(await askingReads(page)).toBe(1);
    // The Monday card closes: the Sunday card still reads it.
    await answerButton(monday).click();
    await run(page, 200);
    await expect(questionCard(sunday)).toHaveAttribute("data-state", "pending");
    expect(await askingHolds(page)).toBe(1);
    // The last reader closes: the hold goes.
    await answerButton(sunday).click();
    await run(page, 200);
    expect(await askingHolds(page)).toBe(0);
    expect(await answerWrites(page)).toEqual([]);
  });

  test("#3534: settled in its own task, which isn't held, the card opens that task and leaves the count", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    // Answered in its task and let go: its row waits on nothing, as the rail's mark says.
    await askingNotHeld(page, false);
    await expect(countOf(page)).toHaveText("Needs you1");
    const first = card(page, 0);
    await expect(answerButton(first)).toHaveCount(0);
    await expect(asked(first)).toHaveCount(0);
    // Said above its "Open task", as a gone question is said.
    const note = first.locator(".rbrief-quote-note");
    const opens = first.getByRole("button", { name: "Open task", exact: true });
    await expect(note).toHaveText("This question is no longer open.");
    expect((await note.boundingBox())!.y).toBeLessThan((await opens.boundingBox())!.y);
    // Nothing read to find out: no hold is taken for it.
    expect(await askingHolds(page)).toBe(0);
    const before = (await sent(page)).length;
    await first.getByRole("button", { name: "Open task", exact: true }).click();
    await run(page, 400);
    await expect(page.locator("h1.task-line")).toContainText("Weekly backup check");
    const after = (await sent(page)).slice(before);
    expect(
      after.flatMap((each) => (each.type === "openSession" && !each.preview ? [each.key] : [])),
    ).toEqual([ASKING_TASK]);
    expect(await answerWrites(page)).toEqual([]);
  });

  test("#3534: settled elsewhere, once its task is loaded the card shows the answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const held = await page.evaluate(
      (key) =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
          .transcripts[key]!,
      ASKING_TASK,
    );
    await askingNotHeld(page, false);
    const first = card(page, 0);
    await expect(first.getByRole("button", { name: "Open task", exact: true })).toBeVisible();
    // The task loaded, by another view or by opening it: its record shows the answer.
    await page.evaluate(
      ({ key, held, id }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const questions = held.questions.map((each) =>
          each.id === id
            ? { ...each, status: "answered" as const, answers: { answer: ["One copy"] } }
            : each,
        );
        clawtrateFixture.setState((state) => ({
          ...state,
          transcripts: { ...state.transcripts, [key]: { ...held, questions } },
        }));
      },
      { key: ASKING_TASK, held, id: ASKED_CARD },
    );
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(questionCard(first)).toContainText("One copy");
    await expect(first.locator(".rbrief-card-text + .rbrief-quote-note")).toHaveCount(0);
    await expect(first.getByRole("button", { name: /^Open task/ })).toHaveCount(0);
    await expect(countOf(page)).toHaveText("Needs you1");
  });

  // An answered card has nothing to press: no row of buttons is left, "1 source" stands beside
  // the sentence's first line, and the answer follows the sentence at the card's own gap.
  for (const size of [SIZES[0], SIZES[2]])
    test(`#3534: an answered card has no empty row, at ${size.name}`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await open(page, "dark");
      const first = card(page, 0);
      await openQuestion(first);
      await questionCard(first).getByRole("button", { name: "Two copies" }).click();
      await run(page, 400);
      await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
      await expect(first.locator(".rbrief-acts").getByRole("button")).toHaveText(["1 source"]);
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      const words = await box(first.locator(".rbrief-card-text"));
      const line = await first
        .locator(".rbrief-card-text")
        .evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
      const more = await box(first.getByRole("button", { name: "1 source" }));
      // Beside the first line, to the right of the words.
      expect(more.x).toBeGreaterThanOrEqual(words.x + words.width);
      expect(more.y).toBeLessThan(words.y + line);
      expect(more.y + more.height).toBeGreaterThan(words.y);
      // The answer at the card's own gap under the sentence, with nothing between.
      const gap = await first.evaluate((element) => parseFloat(getComputedStyle(element).rowGap));
      const question = await box(asked(first));
      expect(Math.abs(question.y - (words.y + words.height) - gap)).toBeLessThanOrEqual(1);
      await expect(first).toHaveAttribute("data-bare", "true");
    });

  test("#3534: a question withdrawn, its task deleted, or answered before the brief opened", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    // Answered before the brief drew: the card shows it answered, from the record, at once.
    await load(page, "dark");
    await changeQuestions(page, (questions) =>
      questions.map((each) =>
        each.id === ASKED_CARD
          ? { ...each, status: "answered", answers: { answer: ["One copy"] } }
          : each,
      ),
    );
    await run(page, 400);
    await expect(briefs(page)).toHaveCount(3);
    const first = card(page, 0);
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(questionCard(first)).toContainText("One copy");
    await expect(answerButton(first)).toHaveCount(0);
    await expect(countOf(page)).toHaveText("Needs you1");
    // Withdrawn: gone from its task's record.
    await changeQuestions(page, (questions) => questions.filter((each) => each.id !== ASKED_CARD));
    await expect(asked(first)).toHaveText("This question is no longer open.");
    await expect(answerButton(first)).toHaveCount(0);
    await expect(countOf(page)).toHaveText("Needs you1");
    // Its task deleted.
    await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            status: "error",
            error: "That task was deleted.",
            items: [],
            questions: [],
          },
        },
      }));
    }, ASKING_TASK);
    await expect(asked(first)).toHaveText("This task is no longer there.");
    expect(await answerWrites(page)).toEqual([]);
  });

  test("#3534: without leave to answer, Answer shows why and can't be pressed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, canAnswer: false },
      }));
    });
    const first = card(page, 0);
    const answer = answerButton(first);
    await expect(answer).toBeVisible();
    await expect(answer).toHaveAttribute("aria-disabled", "true");
    await expect(answer).toHaveAccessibleDescription(
      "You can read this question but not answer it from this device.",
    );
    // Pressed as a person would: it is announced as unavailable, so the press is forced through.
    await answer.click({ force: true });
    await run(page, 200);
    await expect(asked(first)).toHaveCount(0);
    expect(await answerWrites(page)).toEqual([]);
  });

  test("#3534: a refused answer is said on the card, which stays answerable", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await page.evaluate(() => {
      const host = (window as unknown as { clawtrateFixture: AnswerHost }).clawtrateFixture;
      const invoke = host.invoke;
      host.invoke = async (command) => {
        if (command.type === "answerQuestion") {
          host.invoke = invoke;
          throw new Error("The engine is busy. Try again.");
        }
        return invoke(command);
      };
    });
    const first = card(page, 0);
    await openQuestion(first);
    await questionCard(first).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    await expect(questionCard(first).getByRole("alert")).toHaveText(
      "Couldn't send. The engine is busy. Try again.",
    );
    await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
    await expect(countOf(page)).toHaveText("Needs you2");
    // Answerable still: the next press goes through.
    await questionCard(first).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(countOf(page)).toHaveText("Needs you1");
  });

  test("#3534: Answer and a source open in one card; Esc closes each, then the answer", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const first = card(page, 0);
    await answerButton(first).click();
    const more = first.getByRole("button", { name: "1 source" });
    await more.click();
    const chip = first.getByRole("button", { name: "Otto's question" });
    await chip.click();
    await expect(first.getByTestId("brief-quote")).toBeVisible();
    await expect(questionCard(first)).toBeVisible();
    // Esc on the source closes its quote; the answer stays open.
    await page.keyboard.press("Escape");
    await run(page, LEAVE_MS);
    await expect(first.getByTestId("brief-quote")).toHaveCount(0);
    await expect(chip).toBeFocused();
    await expect(questionCard(first)).toBeVisible();
    // A typed answer: Esc clears it first, then closes the answer and leaves focus on Answer.
    const own = questionCard(first).getByRole("textbox");
    await own.fill("Keep both until Friday");
    await page.keyboard.press("Escape");
    await expect(own).toHaveValue("");
    await expect(questionCard(first)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(asked(first)).toHaveCount(0);
    await expect(answerButton(first)).toBeFocused();
    await expect(answerButton(first)).toHaveAttribute("aria-expanded", "false");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // Esc from an option closes it too, and nothing was answered or dismissed.
    await answerButton(first).click();
    await questionCard(first).getByRole("button", { name: "Two copies" }).focus();
    await page.keyboard.press("Escape");
    await expect(asked(first)).toHaveCount(0);
    await expect(answerButton(first)).toBeFocused();
    expect(await answerWrites(page)).toEqual([]);
  });

  test("F-303: Escape that ends a text composition in a brief's answer keeps the answer open", async ({
    page,
  }) => {
    await open(page, "dark");
    const first = card(page, 0);
    await answerButton(first).click();
    const own = questionCard(first).getByRole("textbox");
    await own.fill("二週間");
    await own.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
    await expect(own).toHaveValue("二週間");
    await expect(answerButton(first)).toHaveAttribute("aria-expanded", "true");
    await expect(own).toBeFocused();
    expect(await answerWrites(page)).toEqual([]);
  });

  test("#3534: a long question, choice and bot name stay inside the card at phone width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "light");
    const long = "W".repeat(140);
    await page.evaluate(
      ({ key, id, long }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const asking = state.transcripts[key]!;
          const questions = asking.questions.map((each) => {
            if (each.id !== id) return each;
            const item = each.questions[0]!;
            return {
              ...each,
              questions: [
                {
                  ...item,
                  question: `Keep ${long} of last night's backup?`,
                  options: [{ ...item.options[0]!, label: `Two ${long}` }, item.options[1]!],
                },
              ],
            };
          });
          return {
            ...state,
            bots: state.bots.map((bot) =>
              bot.id === "otto" ? { ...bot, name: `Otto ${"B".repeat(80)}` } : bot,
            ),
            transcripts: { ...state.transcripts, [key]: { ...asking, questions } },
          };
        });
      },
      { key: ASKING_TASK, id: ASKED_CARD, long },
    );
    const first = card(page, 0);
    await answerButton(first).click();
    await expect(questionCard(first)).toContainText(long);
    const box = (await first.boundingBox())!;
    const inner = (await questionCard(first).boundingBox())!;
    expect(inner.x).toBeGreaterThanOrEqual(box.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(
      await first.evaluate((element) =>
        [element, ...element.querySelectorAll("*")]
          .filter((node) => node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0)
          .map((node) => node.className),
      ),
    ).toEqual([]);
    expect(
      await monday(page).evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  });

  test("#3534: a question card in a brief never expires unanswered", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const first = card(page, 0);
    await answerButton(first).click();
    await page.clock.runFor(3 * 60 * 60 * 1000);
    await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
    await expect(
      questionCard(first).getByRole("button", { name: "Two copies" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await expect(countOf(page)).toHaveText("Needs you2");
  });

  // At each height the reading line falls on another of the brief's lines, or on the stamp above
  // it: whatever it holds, what opens in a card grows below and the card stays.
  for (const height of [900, 1000, 1100])
    for (const opens of ["the answer", "a card's source"] as const)
      test(`#3534: opening ${opens} at the end of the chat keeps the brief where it is, ${height} high`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height });
        await open(page, "dark");
        const transcript = page.locator(".transcript");
        const end = () =>
          transcript.evaluate((element) =>
            Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
          );
        await expect.poll(end).toBeLessThan(2);
        const first = card(page, 0);
        const top = async () => Math.round((await first.boundingBox())!.y);
        const before = await top();
        if (opens === "the answer") {
          await answerButton(first).click();
          await run(page, 400);
          await expect(questionCard(first)).toBeVisible();
        } else {
          await first.getByRole("button", { name: "1 source" }).click();
          await first.getByRole("button", { name: "Otto's question" }).click();
          await run(page, 400);
          await expect(first.getByTestId("brief-quote")).toBeVisible();
        }
        expect(await top()).toBe(before);
      });

  test("#3534: under reduced motion the answer opens still", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const first = card(page, 0);
    await answerButton(first).click();
    await expect(asked(first)).toHaveCSS("animation-name", "none");
    await expect(asked(first)).toHaveCSS("opacity", "1");
  });

  test("#3534: records of the answer open and answered", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    const first = card(page, 0);
    await openQuestion(first);
    await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
    await toTop(page, "Monday brief");
    await picture(needsYou(page), "brief-answer-open.png");
    await questionCard(first).getByRole("button", { name: "Two copies" }).click();
    await run(page, 400);
    await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
    await expect(countOf(page)).toHaveText("Needs you1");
    await picture(needsYou(page), "brief-answered.png");
  });
});

test.describe('#3534: "Open task"', () => {
  test("#3534: a card with nothing to answer opens its task, and writes nothing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    // The question's card answers; it has no "Open task".
    await expect(card(page, 0).getByRole("button", { name: /^Open task/ })).toHaveCount(0);
    const before = (await sent(page)).length;
    const dns = card(page, 1);
    await dns.getByRole("button", { name: "Open task", exact: true }).click();
    await run(page, 400);
    await expect(page.locator("h1.task-line")).toContainText("DNS blocklist review");
    // Only what opening any task sends: its hold and the mark that it was opened.
    const after = (await sent(page)).slice(before);
    expect(
      after.filter(
        (each) =>
          each.type !== "openSession" &&
          each.type !== "closeSession" &&
          !(each.type === "markTask" && each.opened),
      ),
    ).toEqual([]);
  });

  test("#3534: with sources in several tasks, it names the task it opens", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await changeBrief(page, "brief-monday", (brief) => {
      brief.needsYou[1]!.sources = [
        { kind: "task", taskId: "agent:otto:dns-blocklist", botId: "otto" },
        { kind: "task", taskId: HEAT_TASK, botId: "clawtrate-main-bot" },
      ];
    });
    const dns = card(page, 1);
    const opens = dns.getByRole("button", { name: "Open task DNS blocklist review" });
    await expect(opens).toHaveText("Open task");
    await expect(opens).toHaveAttribute("title", "Opens DNS blocklist review");
    await opens.click();
    await run(page, 400);
    await expect(page.locator("h1.task-line")).toContainText("DNS blocklist review");
  });
});

for (const rate of [6, 30]) {
  test(`#3534: answering from a card with the CPU slowed, at ${rate}x`, async ({ page }) => {
    if (rate === 30) test.slow();
    await page.setViewportSize({ width: 1440, height: 1500 });
    await open(page, "dark");
    await slowed(page, rate, async () => {
      const first = card(page, 0);
      await openQuestion(first);
      await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
      await questionCard(first).getByRole("button", { name: "Two copies" }).click();
      // Held by the clock: the record answers when the clock passes the engine's reply.
      await expect(questionCard(first)).toHaveAttribute("aria-busy", "true");
      await run(page, 280);
      await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
      await run(page, 40);
      await expect(questionCard(first)).toHaveAttribute("data-state", "answered");
      await expect(countOf(page)).toHaveText("Needs you1");
    });
  });
}

// Pictures only when asked for: no check rests on them.
if (OUT)
  test.describe("#3534: pictures", () => {
    for (const theme of ["dark", "light"] as const)
      for (const size of [SIZES[0], SIZES[2]])
        test(`#3534: answer from a card, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme);
          const first = card(page, 0);
          await needsYou(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
          await still(page, `open-task-${theme}-${size.name}`);
          await openQuestion(first);
          await expect(questionCard(first)).toHaveAttribute("data-state", "pending");
          await run(page, 400);
          await needsYou(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
          await still(page, `answer-open-${theme}-${size.name}`);
          await questionCard(first).getByRole("button", { name: "Two copies" }).click();
          await run(page, 400);
          await expect(countOf(page)).toHaveText("Needs you1");
          await needsYou(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
          await still(page, `answered-${theme}-${size.name}`);
        });
  });

// Recordings at normal speed, with a counter on screen: the page clock is left alone.
if (OUT)
  test.describe("#3534: recordings", () => {
    for (const [name, motion, interrupted] of [
      ["recording-answer-open", "no-preference", false],
      ["recording-answer-interrupted", "no-preference", true],
      ["recording-answer-reduced-motion", "reduce", false],
    ] as const)
      test(`#3534: ${name}`, async ({ browser }) => {
        const { baseURL, locale, timezoneId } = test.info().project.use;
        const context = await browser.newContext({
          ...(baseURL === undefined ? {} : { baseURL }),
          ...(locale === undefined ? {} : { locale }),
          ...(timezoneId === undefined ? {} : { timezoneId }),
          colorScheme: "dark",
          reducedMotion: motion,
          viewport: { width: 1440, height: 1000 },
          recordVideo: {
            dir: test.info().outputPath("video"),
            size: { width: 1440, height: 1000 },
          },
        });
        const page = await context.newPage();
        await page.addInitScript(() => {
          const start = performance.now();
          const draw = () => {
            let tag = document.getElementById("brief-counter");
            if (!tag && document.body) {
              tag = document.createElement("div");
              tag.id = "brief-counter";
              tag.style.cssText =
                "position:fixed;top:8px;right:60px;z-index:99999;font:600 14px monospace;background:#000;color:#ff0;padding:4px 8px;border-radius:6px";
              document.body.append(tag);
            }
            if (tag) tag.textContent = `${Math.round(performance.now() - start)} ms`;
            requestAnimationFrame(draw);
          };
          requestAnimationFrame(draw);
        });
        await page.goto(`/?${SCENE}&theme=dark`);
        await expect(briefs(page)).toHaveCount(3);
        await needsYou(page).evaluate((element) => element.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(600);
        const first = card(page, 0);
        await answerButton(first).click();
        if (interrupted) {
          // Pressed again during the rise, then once more.
          await page.waitForTimeout(60);
          await answerButton(first).click();
          await page.waitForTimeout(60);
          await answerButton(first).click();
        }
        await page.waitForTimeout(900);
        await questionCard(first).getByRole("button", { name: "Two copies" }).click();
        await page.waitForTimeout(1200);
        const video = page.video();
        await context.close();
        await video?.saveAs(join(OUT!, `${name}.webm`));
      });
  });

// A brief's message actions (#3587) -----------------------------------------------------------

/** Names of 40 and 80 letters, and the 50-letter one of the pictures. */
const NAME_40 = "Quartermaster of the Family Calendar Run";
const NAME_50 = "Quartermaster of the Family Calendar and Errands I";
const NAME_80 = "Quartermaster of the Family Calendar, Errands, School Pickups and the Grocery Run";
/** An ordinary day, the longest a byline draws, and a day of last year. */
const ORDINARY = new Date("2026-11-14T00:01:00-05:00").getTime();
const LONGEST = new Date("2026-09-30T22:58:00-04:00").getTime();
const LAST_YEAR = new Date("2025-09-24T22:58:00-04:00").getTime();

type Area = { left: number; top: number; right: number; bottom: number };

const mondayUnit = (page: Page) => page.locator('[data-message="brief-monday"]');
const fridayUnit = (page: Page) => page.locator('[data-message="brief-friday"]');
const barOf = (unit: Locator) => unit.getByTestId("message-actions");

/** The Monday brief sent at `at`, from Marlow under `name`. */
async function bylineOf(page: Page, at: number, name: string) {
  await page.evaluate(
    ({ at, name, key }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[key]!;
        const items = chat.items.map((item) =>
          item.messageId === "brief-monday" ? { ...item, timestamp: at } : item,
        );
        const bots = state.bots.map((bot) => (bot.id === "marlow" ? { ...bot, name } : bot));
        return { ...state, bots, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
      });
    },
    { at, name, key: CHAT },
  );
  await expect(mondayUnit(page).locator("header b")).toHaveText(name);
}

/** The chat starting at the Saturday brief, so a drawn brief is its first message. */
async function briefFirst(page: Page) {
  await page.evaluate((key) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const chat = state.transcripts[key]!;
      const at = chat.items.findIndex((item) => item.messageId === "brief-saturday");
      const items = chat.items.slice(at);
      return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
    });
  }, CHAT);
  await expect(page.getByTestId("message").first()).toHaveAttribute(
    "data-message",
    "brief-saturday",
  );
}

/** A call on, with the Sunday brief's byline just under its strip. */
async function underCallStrip(page: Page) {
  await holdClock(page);
  await page.goto(`/?${SCENE}&calls=history&callspeech=on&theme=dark`);
  await page.locator(".app").waitFor();
  await run(page, 400);
  await expect(briefs(page)).toHaveCount(3);
  await page.getByTestId("composer").getByTestId("call").click();
  await run(page, 200);
  await expect(page.getByTestId("call-strip")).toBeVisible();
  // Under all the call draws over the chat: its strip, and the line under it.
  const under = (await page.locator(".call-top").boundingBox())!;
  const unit = page.locator('[data-message="brief-sunday"]');
  await page.getByTestId("transcript").evaluate(
    (element, at) => {
      const row = element.querySelector('[data-message="brief-sunday"] .rbrief-from')!;
      element.scrollTop += row.getBoundingClientRect().top - at;
    },
    under.y + under.height + 12,
  );
  await run(page, 100);
  const row = (await unit.locator(".rbrief-from").boundingBox())!;
  expect(row.y).toBeGreaterThanOrEqual(under.y + under.height);
  expect(row.y).toBeLessThan(under.y + under.height + 24);
  return {
    unit,
    strip: {
      left: under.x,
      top: under.y,
      right: under.x + under.width,
      bottom: under.y + under.height,
    },
  };
}

/**
 * Where a message's parts are: its actions' box, the boxes of a byline's face, name and time, line
 * by line, and the box of every other element layout puts in place. The shapes drawn inside a
 * picture are left out: a face's eyes blink on their own, by the wall clock, inside its box.
 */
const layoutOf = (unit: Locator) =>
  unit.evaluate((node) => {
    const area = ({ left, top, right, bottom }: DOMRect) => ({ left, top, right, bottom });
    const row = node.querySelector("[data-byline]");
    const taken = row
      ? [...row.querySelectorAll(".rbrief-avatar, b, .rbrief-sent")].flatMap((each) =>
          [...each.getClientRects()].map(area),
        )
      : [];
    const rest = [...node.querySelectorAll("*")]
      .filter(
        (each) =>
          !each.closest(".msg-actions") && !(each instanceof SVGElement && each.ownerSVGElement),
      )
      .map((each) => area(each.getBoundingClientRect()));
    return {
      bar: area(node.querySelector(".msg-actions")!.getBoundingClientRect()),
      row: row ? area(row.getBoundingClientRect()) : null,
      taken,
      rest,
    };
  });

/** Every animation of the page that ends, run to its end: the state they end in, held. */
const finishAnimations = (page: Page) =>
  page.evaluate(() => {
    for (const each of document.getAnimations())
      if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
  });

const overlaps = (a: Area, b: Area) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The actions shown, as the given way shows them, once the stylesheet lets them take the pointer. */
async function showActions(unit: Locator, how: "hover" | "focus" | "hold") {
  const page = unit.page();
  const title = unit.locator(".rbrief-title, .bubble").first();
  // The pointer moved to it where it is drawn, without scrolling it anywhere first.
  if (how === "hover") {
    const box = (await title.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
  } else if (how === "focus") await barOf(unit).getByRole("button").first().focus();
  else {
    const box = (await title.boundingBox())!;
    const at = { clientX: box.x + 10, clientY: box.y + box.height / 2 };
    await title.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, ...at });
    await run(page, 600);
    await title.dispatchEvent("pointerup", { pointerType: "touch", ...at });
    await expect(barOf(unit)).toHaveAttribute("data-open", "true");
  }
  await expect(barOf(unit)).toHaveCSS("pointer-events", "auto");
}

/** The actions hidden again: the pointer away, focus elsewhere, a touch outside. */
async function hideActions(unit: Locator) {
  const page = unit.page();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator(".conversation-header").dispatchEvent("pointerdown", {
    pointerType: "touch",
    isPrimary: true,
  });
  await expect(barOf(unit)).toHaveCSS("pointer-events", "none");
}

/**
 * The Monday brief's actions shown each way: clear of its face, name and time, at the right end of
 * its byline's row, with nothing in the message moved from where it was with them hidden.
 */
async function clearOfByline(page: Page, ways: ("hover" | "focus" | "hold")[]) {
  // The schedule enters under the brief on the browser's animation clock.
  // Take both measurements with the whole message in its resting place.
  await finishAnimations(page);
  const unit = mondayUnit(page);
  await unit
    .locator("[data-byline]")
    .evaluate((element) => element.scrollIntoView({ block: "center" }));
  for (const how of ways) {
    const hidden = await layoutOf(unit);
    await showActions(unit, how);
    const shown = await layoutOf(unit);
    expect(shown.taken.length).toBeGreaterThanOrEqual(3);
    for (const part of shown.taken) expect(overlaps(shown.bar, part), how).toBe(false);
    expect(shown.bar.right).toBeCloseTo(shown.row!.right, 1);
    expect(shown.bar.top).toBeLessThan(shown.row!.bottom);
    expect(shown.bar.bottom).toBeGreaterThan(shown.row!.top);
    expect(shown.rest, how).toEqual(hidden.rest);
    await hideActions(unit);
    expect((await layoutOf(unit)).rest).toEqual(hidden.rest);
  }
}

const BYLINE_SIZES = [
  { name: "390 with touch", width: 390, height: 844, touch: true },
  { name: "390 with a mouse", width: 390, height: 844, touch: false },
  { name: "800", width: 800, height: 900, touch: false },
  { name: "1440", width: 1440, height: 1000, touch: false },
] as const;

test.describe("#3587: a brief's message actions", () => {
  for (const size of BYLINE_SIZES)
    test.describe(`at ${size.name}`, () => {
      test.use({
        viewport: { width: size.width, height: size.height },
        hasTouch: size.touch,
        isMobile: size.touch,
      });

      test(`#3587: at ${size.name}, they sit at the byline's right end, clear of the name and time, and nothing moves`, async ({
        page,
      }) => {
        await open(page, "dark");
        const ways = size.touch ? (["hold", "focus"] as const) : (["hover", "focus"] as const);
        const days = size.touch ? [NOW.getTime(), ORDINARY, LONGEST, LAST_YEAR] : [LONGEST];
        for (const name of ["Marlow", NAME_40, NAME_80])
          for (const at of days) {
            await bylineOf(page, at, name);
            await clearOfByline(page, [...ways]);
          }
      });
    });

  test("#3587: at phone width the byline's day has no weekday; what is read out and the tooltip keep it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "dark");
    await bylineOf(page, ORDINARY, "Marlow");
    const head = mondayUnit(page).locator("header");
    const sent = head.locator(".rbrief-sent");
    const drawn = () =>
      sent.evaluate((node) =>
        getComputedStyle(node, "::before").content.replace(/^"|" \/ ""$/g, ""),
      );
    await expect.poll(drawn).toBe("Nov 14 · 12:01 AM");
    expect(await sent.locator(".rbrief-sent-whole").boundingBox()).toMatchObject({ width: 1 });
    await expect(sent).toHaveAttribute("title", "Saturday, Nov 14 · 12:01 AM");
    await expect(page.getByRole("article", { name: "Monday brief" })).toMatchAriaSnapshot(
      "- text: Marlow · Saturday, Nov 14 · 12:01 AM",
    );
    // A day of last year is drawn as the rule draws any other: no weekday, and no year added.
    await bylineOf(page, LAST_YEAR, "Marlow");
    await expect.poll(drawn).toBe("Sep 24 · 10:58 PM");
    await expect(sent).toHaveAttribute("title", "Wednesday, Sep 24 · 10:58 PM");
    // Wider, the whole day is drawn and nothing is drawn in its place.
    await page.setViewportSize({ width: 800, height: 900 });
    await expect.poll(drawn).toBe("none");
    await expect(head).toContainText("Marlow · Wednesday, Sep 24 · 10:58 PM");
  });

  test("#3587: the room kept for them follows the input kind", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "dark");
    const row = mondayUnit(page).locator("[data-byline]");
    const room = () =>
      row.evaluate((node) => Number.parseFloat(getComputedStyle(node).paddingRight));
    const bar = barOf(mondayUnit(page));
    const mouse = await room();
    expect(mouse).toBeGreaterThan(await bar.evaluate((node) => (node as HTMLElement).offsetWidth));
    await page.evaluate(() => (document.documentElement.dataset.input = "touch"));
    await expect.poll(room).toBeGreaterThan(mouse);
    expect(await room()).toBeGreaterThan(
      await bar.evaluate((node) => (node as HTMLElement).offsetWidth),
    );
    await page.evaluate(() => delete document.documentElement.dataset.input);
    await expect.poll(room).toBe(mouse);
  });

  test("#3587: a reply without a byline keeps its actions beside or under its words", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, "dark");
    const unit = fridayUnit(page);
    await unit.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await expect(unit.locator("[data-byline]")).toHaveCount(0);
    await showActions(unit, "hover");
    const bar = (await barOf(unit).boundingBox())!;
    const bubble = (await unit.locator(".msg > .bubble").last().boundingBox())!;
    // Beside the bubble's top, or under it: never on its first line's start, where a brief's was.
    expect(bar.x > bubble.x + 1 || bar.y >= bubble.y + bubble.height).toBe(true);
  });

  test("#3587: with a question open under a card or a source's quote open, they stay clear of the byline", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, "dark");
    await answerButton(card(page, 0)).click();
    await expect(questionCard(card(page, 0))).toBeVisible();
    await run(page, 1000);
    await clearOfByline(page, ["hover", "focus"]);
    const sources = await openHeatRow(page);
    await sources.getByRole("button", { name: /^Juniper in / }).click();
    await expect(quotes(page)).toContainText("rating at your coldest week");
    await run(page, 1000);
    await clearOfByline(page, ["hover", "focus"]);
  });

  test("#3587: a brief first under the title pill has its actions on its byline, off the pill", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "dark");
    await briefFirst(page);
    const unit = page.locator('[data-message="brief-saturday"]');
    await page.getByTestId("transcript").evaluate((element) => element.scrollTo({ top: 0 }));
    await run(page, 100);
    await showActions(unit, "hover");
    const shown = await layoutOf(unit);
    for (const part of shown.taken) expect(overlaps(shown.bar, part)).toBe(false);
    expect(shown.bar.right).toBeCloseTo(shown.row!.right, 1);
    const pill = (await page.locator(".title-pill").boundingBox())!;
    const area = {
      left: pill.x,
      top: pill.y,
      right: pill.x + pill.width,
      bottom: pill.y + pill.height,
    };
    expect(overlaps(shown.bar, area)).toBe(false);
  });

  test("#3587: a brief under a call strip has its actions on its byline, off the strip", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { unit, strip } = await underCallStrip(page);
    await showActions(unit, "hover");
    const shown = await layoutOf(unit);
    for (const part of shown.taken) expect(overlaps(shown.bar, part)).toBe(false);
    expect(shown.bar.right).toBeCloseTo(shown.row!.right, 1);
    expect(overlaps(shown.bar, strip)).toBe(false);
  });

  for (const rate of [6, 30])
    test(`#3587: clear of the byline with the CPU slowed, at ${rate}x`, async ({ page }) => {
      if (rate === 30) test.slow();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await slowed(page, rate, async () => {
        await open(page, "dark");
        await bylineOf(page, LONGEST, NAME_80);
        await clearOfByline(page, ["hover", "focus"]);
      });
    });
});

// Pictures and recordings of a brief's actions, only when asked for: no check rests on them.
if (OUT)
  test.describe("#3587: pictures", () => {
    /** A still around a message's head, with its actions as they are. */
    async function headStill(page: Page, unit: Locator, name: string) {
      await settle(page);
      const box = (await unit.boundingBox())!;
      const view = page.viewportSize()!;
      const wide = view.width > 800;
      const x = wide ? Math.max(0, box.x - 40) : 0;
      await page.screenshot({
        path: join(OUT!, `${name}.png`),
        animations: "disabled",
        clip: {
          x,
          y: Math.max(0, box.y - 70),
          width: wide ? Math.min(view.width - x, box.width + 80) : view.width,
          height: 300,
        },
      });
      const bar = await barOf(unit).boundingBox();
      console.log(name, JSON.stringify(bar));
    }

    for (const size of [
      { name: "phone-touch", width: 390, height: 844, touch: true },
      { name: "phone-mouse", width: 390, height: 844, touch: false },
      { name: "1440", width: 1440, height: 1000, touch: false },
    ])
      test.describe(size.name, () => {
        test.use({
          viewport: { width: size.width, height: size.height },
          hasTouch: size.touch,
          isMobile: size.touch,
        });
        const how = size.touch ? "hold" : "hover";
        const days =
          size.name === "1440"
            ? [["name50", NOW.getTime(), NAME_50] as const]
            : [["ordinary", ORDINARY, "Marlow"] as const, ["longest", LONGEST, "Marlow"] as const];
        for (const [label, at, name] of days)
          test(`#3587: brief ${label}, dark at ${size.name}`, async ({ page }) => {
            await open(page, "dark");
            await bylineOf(page, at, name);
            const unit = mondayUnit(page);
            await unit
              .locator(".rbrief-from")
              .evaluate((node) => node.scrollIntoView({ block: "center" }));
            await headStill(page, unit, `brief-${label}-at-rest-dark-${size.name}`);
            await showActions(unit, how);
            await headStill(page, unit, `brief-${label}-dark-${size.name}`);
          });

        test(`#3587: a plain reply, dark at ${size.name}`, async ({ page }) => {
          await open(page, "dark");
          const unit = fridayUnit(page);
          await unit.evaluate((node) => node.scrollIntoView({ block: "center" }));
          await showActions(unit, how);
          await headStill(page, unit, `reply-dark-${size.name}`);
        });
      });

    test("#3587: keyboard focus, light at 1440, and the other cases", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await open(page, "dark");
      const unit = mondayUnit(page);
      await unit
        .locator(".rbrief-from")
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await showActions(unit, "focus");
      await headStill(page, unit, "brief-focus-dark-1440");
      await hideActions(unit);
      await answerButton(card(page, 0)).click();
      await run(page, 1000);
      await finishAnimations(page);
      await unit
        .locator(".rbrief-from")
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await showActions(unit, "hover");
      await headStill(page, unit, "brief-question-open-dark-1440");
      await page.keyboard.press("Escape");
      const sources = await openHeatRow(page);
      await sources.getByRole("button", { name: /^Juniper in / }).click();
      await run(page, 1000);
      await finishAnimations(page);
      await unit
        .locator(".rbrief-from")
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await page.mouse.move(0, 0);
      await showActions(unit, "hover");
      await headStill(page, unit, "brief-quote-open-dark-1440");
    });

    test("#3587: light at 1440", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await open(page, "light");
      const unit = mondayUnit(page);
      await unit
        .locator(".rbrief-from")
        .evaluate((node) => node.scrollIntoView({ block: "center" }));
      await showActions(unit, "hover");
      await headStill(page, unit, "brief-light-1440");
    });

    test("#3587: first under the title pill, dark at phone", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, "dark");
      await briefFirst(page);
      await page.getByTestId("transcript").evaluate((element) => element.scrollTo({ top: 0 }));
      await run(page, 100);
      await showActions(page.locator('[data-message="brief-saturday"]'), "hover");
      await settle(page);
      await page.screenshot({
        path: join(OUT!, "brief-first-under-title-dark-phone.png"),
        animations: "disabled",
        clip: { x: 0, y: 0, width: 390, height: 360 },
      });
    });

    test("#3587: under a call strip, dark at 1440", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const { unit } = await underCallStrip(page);
      await showActions(unit, "hover");
      await settle(page);
      await page.screenshot({
        path: join(OUT!, "brief-under-call-strip-dark-1440.png"),
        animations: "disabled",
        clip: { x: 300, y: 0, width: 1140, height: 400 },
      });
    });

    for (const [name, motion] of [
      ["recording-pointer-on-and-off", "no-preference"],
      ["recording-pointer-on-and-off-reduced-motion", "reduce"],
    ] as const)
      test(`#3587: ${name}`, async ({ browser }) => {
        const { baseURL, locale, timezoneId } = test.info().project.use;
        const context = await browser.newContext({
          ...(baseURL === undefined ? {} : { baseURL }),
          ...(locale === undefined ? {} : { locale }),
          ...(timezoneId === undefined ? {} : { timezoneId }),
          colorScheme: "dark",
          reducedMotion: motion,
          viewport: { width: 1440, height: 1000 },
          recordVideo: {
            dir: test.info().outputPath("video"),
            size: { width: 1440, height: 1000 },
          },
        });
        const page = await context.newPage();
        // The page's own clock: the video shows what moves as it is drawn.
        await page.goto(`/?${SCENE}&theme=dark`);
        await expect(briefs(page)).toHaveCount(3);
        const unit = mondayUnit(page);
        await unit
          .locator(".rbrief-from")
          .evaluate((node) => node.scrollIntoView({ block: "center" }));
        await page.mouse.move(1400, 300);
        await page.waitForTimeout(700);
        const title = (await unit.locator(".rbrief-title").boundingBox())!;
        for (let round = 0; round < 2; round++) {
          await page.mouse.move(title.x + 60, title.y + 10, { steps: 12 });
          await page.waitForTimeout(900);
          await page.mouse.move(1400, 300, { steps: 12 });
          await page.waitForTimeout(900);
        }
        const video = page.video();
        await context.close();
        await video?.saveAs(join(OUT!, `${name}.webm`));
      });
  });

test("#3612: an expanded task source uses the missed run's chat wording and keeps earlier plain text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  await open(page, "dark");
  const text = 'The routine "A_B" was missed at 2026-11-15 07:30 (America/New_York).';
  const update = async (recorded: boolean) =>
    page.evaluate(
      ({ text, recorded }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            computer: "Garden studio",
            scopes: state.connection.scopes.filter((scope) => scope !== "owner"),
          },
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.key !== "agent:otto:dns-blocklist"
                ? task
                : {
                    ...task,
                    preview: text,
                    ...(recorded && {
                      missedRun: {
                        kind: "routine-missed" as const,
                        routineId: "c1",
                        name: "A_B",
                        dueAt: Date.UTC(2026, 10, 15, 12, 30),
                        wallAt: Date.UTC(2026, 10, 15, 7, 30),
                        timeZone: "America/New_York",
                      },
                    }),
                  },
            ),
          },
        }));
      },
      { text, recorded },
    );
  await update(false);
  const dns = card(page, 1);
  await dns.getByRole("button", { name: "1 source" }).click();
  await dns.locator(".rbrief-source").click();
  const words = quotes(page).locator(".rbrief-quote-words");
  await expect(words).toHaveText(text);
  await update(true);
  await expect(words).toHaveText("“A_B” didn't run yesterday: Garden studio was away at 7:30 AM.");
  await expect(quotes(page)).not.toContainText("was missed at");
});
