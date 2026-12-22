// visual-language.md section 5: every creature family in every state at every
// size the app draws avatars at, with the state ring and badge, in dark (the
// default) and light; the fine detail dropped below 21 px; and a still pose
// per state, never a frame from the middle, when motion is reduced.
import { test, type Page } from "@playwright/test";
import { SHEET_SIZES } from "../apps/desktop/src/fixture/avatar-sizes.ts";
import { expect, NOW, openFixture, OTTO_DISK, THEMES } from "./fixture.ts";

async function openSheet(page: Page, theme: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/?sheet=avatars&theme=${theme}`);
  await page.getByTestId("sheet-cell").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** Per size: how many fine parts are drawn, and how many there are. */
function fineBySize(page: Page) {
  return page.evaluate(() => {
    const out: Record<string, { shown: number; all: number }> = {};
    for (const cell of document.querySelectorAll<HTMLElement>('[data-testid="sheet-cell"]')) {
      const size = cell.dataset.size!;
      out[size] ??= { shown: 0, all: 0 };
      for (const fine of cell.querySelectorAll(".av-fine")) {
        out[size].all += 1;
        if (getComputedStyle(fine).display !== "none") out[size].shown += 1;
      }
    }
    return out;
  });
}

for (const theme of THEMES)
  test(`every family, state and size, in ${theme}`, async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 760, height: 1500 },
      deviceScaleFactor: 1,
      colorScheme: theme,
    });
    const page = await context.newPage();
    await openSheet(page, theme);
    // Four creatures (the default Clawling, a chosen Clawling, Shellfolk, a Lantern) × six
    // states × each size, each drawn as a creature and not a picture.
    const cells = page.getByTestId("sheet-cell");
    await expect(cells).toHaveCount(4 * 6 * SHEET_SIZES.length);
    await expect(page.locator('[data-testid="sheet-cell"] svg.creature')).toHaveCount(
      4 * 6 * SHEET_SIZES.length,
    );
    await expect(page.locator('[data-testid="sheet-cell"] img')).toHaveCount(0);
    for (const family of ["clawling", "shellfolk", "lantern"])
      await expect(page.locator(`svg.creature[data-family="${family}"]`).first()).toBeVisible();
    // A working creature sits at its desk; a waiting one asks; the badge sits on the blocked ones.
    await expect(page.locator('.presence[data-state="working"]')).toHaveCount(
      4 * SHEET_SIZES.length,
    );
    await expect(page.locator('.presence[data-state="working"] [data-part="desk"]')).toHaveCount(
      4 * SHEET_SIZES.length,
    );
    await expect(
      page.locator('.presence[data-state="waiting"] [data-part="question"]'),
    ).toHaveCount(4 * SHEET_SIZES.length);
    await expect(page.locator(".presence .glyph:visible")).toHaveCount(4 * SHEET_SIZES.length);
    await expect(page.locator('.presence .glyph[data-state="blocked"]:visible')).toHaveCount(
      4 * SHEET_SIZES.length,
    );
    const fine = await fineBySize(page);
    expect(fine["18"]!.all).toBeGreaterThan(0);
    expect(fine["18"]!.shown).toBe(0);
    for (const size of [22, 32, 40, 56])
      expect(fine[String(size)]).toEqual({
        shown: fine[String(size)]!.all,
        all: fine[String(size)]!.all,
      });
    await expect(page).toHaveScreenshot(`avatars-sheet-${theme}.png`, { fullPage: true });
    await context.close();
  });

for (const theme of THEMES)
  test(`the six chosen colours, each family idle and working, on the sidebar in ${theme}`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 760, height: 900 },
      deviceScaleFactor: 1,
      colorScheme: theme,
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(NOW);
    await page.goto(`/?sheet=avatars&set=colours&theme=${theme}`);
    // Six colours at 32 and 40 px, three families, idle and working, each a creature.
    await expect(page.locator('[data-testid="sheet-cell"] svg.creature')).toHaveCount(6 * 2 * 6);
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`avatars-colours-${theme}.png`, { fullPage: true });
    await context.close();
  });

test("with motion reduced, nothing moves and each state holds its still pose", async ({
  browser,
}) => {
  const moving = await browser.newContext({ viewport: { width: 760, height: 1500 } });
  const page = await moving.newPage();
  await openSheet(page, "dark");
  const animations = (p: Page) =>
    p.evaluate(() =>
      [...document.querySelectorAll("svg.creature *")]
        .map((each) => getComputedStyle(each).animationName)
        .filter((name) => name !== "none"),
    );
  const knocking = '[data-state="waiting"] svg[data-family="clawling"] [data-part="arm"]';
  // With motion: the creatures play their motions, the knocking claw among them.
  const played = new Set(await animations(page));
  for (const name of [
    "av-blink",
    "av-sway",
    "av-knock",
    "av-ask",
    "av-hello",
    "av-hop",
    "av-cheer-left",
    "av-cheer-right",
    "av-typing",
    "av-tilt",
    "av-antenna",
  ])
    expect(played).toContain(name);
  await moving.close();

  const reduced = await browser.newContext({
    viewport: { width: 760, height: 1500 },
    reducedMotion: "reduce",
  });
  const still = await reduced.newPage();
  await openSheet(still, "dark");
  expect(await animations(still)).toEqual([]);
  // The knocking claw is raised, the other at rest, neither mid-knock.
  const raised = await still
    .locator(knocking)
    .evaluateAll((arms) => arms.map((arm) => getComputedStyle(arm).rotate));
  expect(raised.length).toBeGreaterThan(0);
  expect(new Set(raised)).toEqual(new Set(["none", "-37deg"]));
  await reduced.close();
});

test("the decorative Connect avatars stay still while the connected gateway loads bots", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openFixture(page, "gateway=on&scene=discovering", "dark");
  const ensemble = page.locator(".ensemble");
  await expect(ensemble).toBeVisible();
  await expect(page.locator(".app")).not.toHaveAttribute("data-connection", "lost");
  expect(await ensemble.evaluate((row) => row.getAnimations({ subtree: true }).length)).toBe(0);
});

/** Thirty more bots, every other one waiting for you, so most rows sit below the rail's view. */
async function crowd(page: Page) {
  await page.evaluate(() => {
    type Task = { key: string; status: string; title: string };
    type State = { bots: Array<Record<string, unknown>>; tasksByBot: Record<string, Task[]> };
    const fixture = (
      window as unknown as { clawtrateFixture: { setState(f: (s: State) => State): void } }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const template = state.tasksByBot.otto![0]!;
      const bots = [...state.bots];
      const tasksByBot = { ...state.tasksByBot };
      for (let i = 0; i < 30; i++) {
        const id = `crowd-${i}`;
        bots.push({ ...state.bots[1], id, name: `Crowd ${i}`, avatarUrl: null, isDefault: false });
        tasksByBot[id] = [
          {
            ...template,
            key: `agent:${id}:main`,
            title: "Main",
            status: i % 2 ? "waiting" : "idle",
          },
        ];
      }
      return { ...state, bots, tasksByBot };
    });
  });
  await expect(page.getByTestId("bot")).toHaveCount(35);
}

/**
 * Running loops inside rail presences, in view and out of it. A laptop set down or put away
 * plays once wherever it is and stops on its own: held and let go, it would play again.
 */
const railMotion = (page: Page) =>
  page.evaluate(() => {
    const count = { onscreen: 0, offscreen: 0 };
    for (const animation of document.getAnimations()) {
      const effect = animation.effect as KeyframeEffect | null;
      const presence = effect?.target?.closest(".bot-list .presence");
      if (!presence || animation.playState !== "running") continue;
      if (effect!.getTiming().iterations !== Infinity) continue;
      if (presence.hasAttribute("data-onscreen")) count.onscreen += 1;
      else count.offscreen += 1;
    }
    return count;
  });

test("rail creatures move only while in the bot list's view and the page is shown", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 700 } });
  const page = await context.newPage();
  await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
  await crowd(page);
  const last = page.getByTestId("bot").last().locator(".presence");
  await expect(last).not.toHaveAttribute("data-onscreen", "");
  await expect.poll(async () => (await railMotion(page)).onscreen).toBeGreaterThan(0);
  expect((await railMotion(page)).offscreen).toBe(0);
  // A waiting claw out of view knocks once all the same, and holds it raised.
  const offscreenClaw = page
    .locator(
      '.bot-list .presence:not([data-onscreen]) svg[data-state="waiting"][data-family="clawling"] [data-part="arm"]',
    )
    .last();
  await expect
    .poll(() => offscreenClaw.evaluate((el) => getComputedStyle(el).rotate))
    .toBe("-37deg");
  // Scrolled into view, the last row starts moving; the first ones, now out of view, stop.
  await last.scrollIntoViewIfNeeded();
  await expect(last).toHaveAttribute("data-onscreen", "");
  await expect(page.getByTestId("bot").first().locator(".presence")).not.toHaveAttribute(
    "data-onscreen",
    "",
  );
  expect((await railMotion(page)).offscreen).toBe(0);
  // A hidden page moves nothing at all.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => (await railMotion(page)).onscreen).toBe(0);
  await context.close();
});

test("with motion reduced, no rail creature moves, in view or out of it", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 700 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await openFixture(page, `scene=main&${OTTO_DISK}`, "dark");
  await crowd(page);
  expect(await railMotion(page)).toEqual({ onscreen: 0, offscreen: 0 });
  await context.close();
});
