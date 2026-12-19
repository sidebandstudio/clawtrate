// A brief in its bot's chat: a bot's reply that carries a brief a brief routine published is drawn
// as the brief, on the fixture's briefs (`briefs=on`, `fixture/briefs.ts`): its head, the line
// saying what it read with its "i", what needs the person with its count, today in time order and
// overnight. Cards and rows show their words. A brief the state did not keep whole, and a reply
// with no brief, are drawn as their words. The page clock is held before every load.
//
// With BRIEF_PICTURES naming a folder, each state's still is saved there too.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type Page } from "@playwright/test";
import { expect, NOW, picture, settle, type Theme } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const OUT = process.env.BRIEF_PICTURES;
if (OUT) mkdirSync(OUT, { recursive: true });

const SCENE = "briefs=on&access=admin&bot=marlow&task=agent:marlow:main";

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
    await expect(needs.getByTestId("brief-card")).toHaveText([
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
    // Cards and rows show their words: the "i" is the brief's one control.
    await expect(monday.getByRole("button")).toHaveCount(1);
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
