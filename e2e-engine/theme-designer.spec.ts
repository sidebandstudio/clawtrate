// The theme designer in Settings › Appearance, on a real engine whose scripted agents answer a
// question as the check says: a theme asked for and put in use across the app, refined, undone,
// a question stopped, one past the time limit, and an engine from before the call, which shows no
// designer at all.
import { expect, test, type Page } from "@playwright/test";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import { MODELS, startThemeEngine, type ThemeEngine } from "./theme-engine.ts";

let engine: ThemeEngine;
test.beforeEach(async () => {
  engine = await startThemeEngine();
});
test.afterEach(async () => {
  await engine?.close();
});

const colours = (background: string, accent: string) => ({
  background,
  sidebar: "#0b1220",
  accent,
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
});
const PALE = { ...colours("#f7f3ea", "#9a6b12"), text: "#1d2433" };
const MIDNIGHT = { name: "Midnight Gold", light: PALE, dark: colours("#101828", "#d4a84b") };

/**
 * Settings › Appearance, opened as a person would, once the window can take the shortcut. A bot is
 * made first, so no first run's welcome opens over the window. The shortcut reaches the app only
 * once its shell has drawn and attached its keys, which on a slow machine can be well after the
 * page has loaded: it waits for the shell's own Settings button, then presses until Settings shows.
 */
async function appearance(page: Page) {
  await command(engine.url, ({ connection }) => ({
    type: "createBot",
    name: "Fern",
    avatar: null,
    account: null,
    provider: "codex",
    model: MODELS.codex!.id,
    effort: null,
    job: "Looks after the garden.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await page.goto(engine.url);
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  const settings = settingsPage(page);
  const section = settings.getByRole("button", { name: "Appearance", exact: true });
  await expect(async () => {
    if (!(await section.isVisible())) await page.keyboard.press("ControlOrMeta+,");
    await expect(section).toBeVisible({ timeout: 3_000 });
  }).toPass();
  await section.click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

const designer = (page: Page) => page.getByRole("region", { name: "Theme designer" });
const box = (page: Page) => designer(page).getByRole("textbox", { name: "Describe a theme" });
const ground = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());

/** Types `words`, sends them, and waits for the agent to be asked. */
async function ask(page: Page, words: string, count: number) {
  await box(page).fill(words);
  await box(page).press("Enter");
  await expect.poll(() => engine.asked.length).toBe(count);
  return engine.asked[count - 1]!;
}

test("F-775: a theme asked for in words is put in use at once, refined, and undone", async ({
  page,
}) => {
  await appearance(page);
  const card = designer(page);
  await expect(card.getByText("Uses your plan, like any message.")).toBeVisible();
  // The agents the engine says can be asked, Claude Code first, each with its model.
  await card.getByRole("button", { name: /^Choose theme model/ }).click();
  const menu = page.getByRole("menu", { name: "Choose theme model" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Sonnet", "Luna"]);
  await menu.getByRole("menuitemradio", { name: "Luna" }).click();

  const before = await ground(page);
  const first = await ask(page, "midnight blue with soft gold accents", 1);
  expect(first.agent).toBe("codex");
  expect(first.input).toMatchObject({
    model: "gpt-6-luna",
    prompt: expect.stringContaining("midnight blue"),
  });
  // While it is out: the box held, Stop offered.
  await expect(box(page)).toHaveAttribute("readonly", "");
  await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  first.answer("```json\n" + JSON.stringify(MIDNIGHT) + "\n```");
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  await expect.poll(() => ground(page)).not.toBe(before);
  const designed = await ground(page);

  // It is a saved theme of the person's, in the gallery and in use.
  const gallery = page.getByRole("list", { name: "Themes" });
  await expect(gallery.getByRole("button", { name: "Midnight Gold", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Refine: the theme in use goes with the question, and the answer is saved over it.
  const second = await ask(page, "keep the gold, darken the background", 2);
  expect(second.input.prompt).toContain("The theme in use now:");
  second.answer(JSON.stringify({ ...MIDNIGHT, dark: colours("#2a0f3d", "#d4a84b") }));
  await expect(card.getByText("Updated and saved Midnight Gold.")).toBeVisible();
  await expect.poll(() => ground(page)).not.toBe(designed);
  await expect(gallery.getByRole("button", { name: "Midnight Gold", exact: true })).toHaveCount(1);
  await expect(gallery.getByRole("button", { name: "Midnight Gold 2", exact: true })).toHaveCount(
    0,
  );

  // Undo: the earlier colours, then what was in use before.
  await card.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => ground(page)).toBe(designed);
  await card.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => ground(page)).toBe(before);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("F-775: an answer that isn't a theme is refused and nothing changes", async ({ page }) => {
  await appearance(page);
  const before = await ground(page);
  const asked = await ask(page, "midnight blue", 1);
  asked.answer(
    JSON.stringify({
      ...MIDNIGHT,
      dark: { ...MIDNIGHT.dark, accent: "url(https://example.com/a.png)" },
    }),
  );
  // The engine checks the shape first; a refused answer and no answer read alike.
  await expect(designer(page).getByRole("alert")).toHaveText("No theme came back. Try again.");
  await expect(box(page)).toHaveValue("midnight blue");
  expect(await ground(page)).toBe(before);
});

test("F-775: Stop ends the question and keeps the words", async ({ page }) => {
  await appearance(page);
  const asked = await ask(page, "midnight blue", 1);
  await designer(page).getByRole("button", { name: "Stop creating theme" }).click();
  await expect.poll(() => asked.stopped()).toBe(true);
  await expect(designer(page).getByRole("button", { name: "Apply and save theme" })).toBeVisible();
  await expect(box(page)).toHaveValue("midnight blue");
  await expect(designer(page).getByRole("alert")).toHaveCount(0);
});

test("F-775: a question past the time limit says so and keeps the words", async ({ page }) => {
  // The clock is the page's own only once Appearance is open: opening it under a held clock can
  // leave the app waiting on a timer that never fires. The question's limit is set after this.
  await appearance(page);
  await page.clock.install();
  const asked = await ask(page, "midnight blue", 1);
  await page.clock.fastForward(90_000);
  await expect.poll(() => asked.stopped()).toBe(true);
  await expect(designer(page).getByRole("alert")).toHaveText("That took too long. Try again.");
  await expect(box(page)).toHaveValue("midnight blue");
});

test("F-775: an engine from before the call shows no designer, and Appearance is as it was", async ({
  page,
}) => {
  engine.forgetTheCall();
  const settings = await appearance(page);
  await expect(
    settings.getByRole("list", { name: "Themes" }).getByRole("listitem"),
  ).not.toHaveCount(0);
  await expect(designer(page)).toHaveCount(0);
});

test("F-775: Surprise me asks for a theme of the agent's choosing, and View in chat goes back", async ({
  page,
}) => {
  await appearance(page);
  const card = designer(page);
  await card.getByRole("button", { name: "Surprise me" }).click();
  await expect.poll(() => engine.asked.length).toBe(1);
  expect(engine.asked[0]!.input.prompt).toContain("of your own choosing");
  engine.asked[0]!.answer(JSON.stringify({ ...MIDNIGHT, name: "Tidepool" }));
  await expect(card.getByText("Created and saved Tidepool.")).toBeVisible();
  await card.getByRole("button", { name: "View in chat" }).click();
  await expect(settingsPage(page)).toHaveCount(0);
});
