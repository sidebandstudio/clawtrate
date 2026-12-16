// The theme designer in Settings › Appearance, on a real engine whose scripted agents answer a
// question as the check says: a theme asked for and put in use across the app, refined, undone,
// a question stopped, one past the time limit, and an engine from before the call, which shows no
// designer at all.
import { expect, test, type Page } from "@playwright/test";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";
import { MODELS, startThemeEngine, type Asked, type ThemeEngine } from "./theme-engine.ts";

let engine: ThemeEngine;
test.beforeEach(async () => {
  engine = await startThemeEngine({ limits: { firstReplyMs: 60_000, longTotalMs: 120_000 } });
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

const designer = (page: Page) => page.getByRole("region", { name: "Studio", exact: true });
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
  expect(engine.questions[0]).toMatchObject({ wait: "long" });
  expect(engine.questions[0]).not.toHaveProperty("images");
  expect(engine.questions[0]).not.toHaveProperty("effort");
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

test("F-787 F-775: an answer that isn't a theme is refused and nothing changes", async ({
  page,
}) => {
  await appearance(page);
  const before = await ground(page);
  const asked = await ask(page, "midnight blue", 1);
  asked.answer(
    JSON.stringify({
      ...MIDNIGHT,
      dark: { ...MIDNIGHT.dark, accent: "url(https://example.com/a.png)" },
    }),
  );
  // The engine checks the whole shape before returning a theme.
  await expect(designer(page).getByRole("alert")).toHaveText(
    "The theme data was missing or malformed. Your theme is unchanged.",
  );
  await expect(box(page)).toHaveValue("midnight blue");
  expect(await ground(page)).toBe(before);
});

test("F-787 F-775: Stop ends the question and keeps the words", async ({ page }) => {
  await appearance(page);
  const asked = await ask(page, "midnight blue", 1);
  await designer(page).getByRole("button", { name: "Stop creating theme" }).click();
  await expect.poll(() => asked.stopped()).toBe(true);
  await expect(designer(page).getByRole("button", { name: "Apply and save theme" })).toBeVisible();
  await expect(box(page)).toHaveValue("midnight blue");
  await expect(designer(page).getByRole("alert")).toHaveCount(0);
});

test("F-787 F-775: a question past the time limit says so and keeps the words", async ({
  page,
}) => {
  engine.forgetLimits();
  // The clock is the page's own only once Appearance is open: opening it under a held clock can
  // leave the app waiting on a timer that never fires. The question's limit is set after this.
  await appearance(page);
  await page.clock.install();
  const asked = await ask(page, "midnight blue", 1);
  expect(Object.keys(engine.questions[0]!).sort()).toEqual([
    "model",
    "prompt",
    "schema",
    "subscription",
  ]);
  expect(asked.input.deadlineMs).toBe(120_000);
  await page.clock.fastForward(90_000);
  await expect.poll(() => asked.stopped()).toBe(true);
  await expect(designer(page).getByRole("alert")).toHaveText("That took too long. Try again.");
  await expect(box(page)).toHaveValue("midnight blue");
});

const appearanceState = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      colors: Array.from(style)
        .filter((key) => key.startsWith("--"))
        .map((key) => [key, style.getPropertyValue(key)]),
      saved: localStorage.getItem("clawtrate.saved-themes"),
      selected: localStorage.getItem("clawtrate.themes"),
    };
  });

test("F-787: a stopped refinement cannot repaint, save or add an Undo when its answer arrives", async ({
  page,
}) => {
  await appearance(page);
  const card = designer(page);
  const first = await ask(page, "midnight blue", 1);
  first.answer(JSON.stringify(MIDNIGHT));
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  const before = await appearanceState(page);
  expect(before.saved).toContain("Midnight Gold");
  const refinement = await ask(page, "a warmer sidebar", 2);
  expect(refinement.input.prompt).toContain("The theme in use now:");
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await expect.poll(() => refinement.stopped()).toBe(true);
  refinement.answer(JSON.stringify({ ...MIDNIGHT, dark: colours("#481f14", "#fffefe") }));
  await expect(box(page)).toHaveValue("a warmer sidebar");
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await appearanceState(page)).toEqual(before);
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Midnight Gold", exact: true })).toHaveCount(0);
});

for (const [reason, line, end] of [
  [
    "the first reply times out",
    "The model didn't start a reply within one minute. Your prompt and theme are unchanged.",
    () => engine.advance(60_000),
  ],
  [
    "the total time runs out",
    "Studio stopped after 2 minutes. Your prompt and theme are unchanged.",
    (asked: Asked) => {
      asked.input.onFirstOutput!();
      engine.advance(120_000);
    },
  ],
  [
    "the connection drops",
    "The connection timed out. Your theme is unchanged.",
    () => engine.reconnect(),
  ],
] as const) {
  test(`F-787: keeps the words and theme when ${reason}`, async ({ page }) => {
    await appearance(page);
    const before = await appearanceState(page);
    const asked = await ask(page, "midnight blue", 1);
    expect(asked.input.firstReplyMs).toBe(60_000);
    await end(asked);
    await expect.poll(() => asked.stopped()).toBe(true);
    await expect(designer(page).getByRole("alert")).toHaveText(line);
    asked.answer(JSON.stringify(MIDNIGHT));
    await expect(box(page)).toHaveValue("midnight blue");
    await expect(designer(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await appearanceState(page)).toEqual(before);
  });
}

test("the Quality scale shows the levels Claude Code's model lists, and the agent gets the one chosen", async ({
  page,
}) => {
  await engine.close();
  engine = await startThemeEngine({
    limits: { firstReplyMs: 60_000, longTotalMs: 120_000 },
    claudeLevels: { efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  });
  await appearance(page);
  const card = designer(page);
  const scale = card.getByRole("slider", { name: "Quality", exact: true });
  await expect(scale).toHaveAttribute("aria-valuetext", "Medium effort");
  await expect(scale).toHaveAttribute("max", "2");
  await scale.focus();
  await page.keyboard.press("ArrowRight");
  await expect(scale).toHaveAttribute("aria-valuetext", "High effort");
  const first = await ask(page, "midnight blue with soft gold accents", 1);
  expect(first.agent).toBe("claude");
  expect(engine.questions[0]).toMatchObject({ model: "sonnet", effort: "high" });
  expect(first.input).toMatchObject({ model: "sonnet", effort: "high" });
  first.answer(JSON.stringify(MIDNIGHT));
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  // Luna lists none: the scale goes, and nothing is sent.
  await card.getByRole("button", { name: /^Choose theme model/ }).click();
  await page.getByRole("menuitemradio", { name: "Luna" }).click();
  await page.keyboard.press("Escape");
  await expect(scale).toHaveCount(0);
  await ask(page, "a warmer sidebar", 2);
  expect(engine.questions[1]).not.toHaveProperty("effort");
});

test("an engine that doesn't state which questions take a level shows no scale and is sent none", async ({
  page,
}) => {
  await engine.close();
  engine = await startThemeEngine({
    limits: { firstReplyMs: 60_000, longTotalMs: 120_000 },
    claudeLevels: { efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  });
  // As an engine from before it said, per agent, what its question call takes.
  engine.forgetLimits();
  await appearance(page);
  const card = designer(page);
  await expect(card.getByRole("button", { name: "Attach image" })).toHaveCount(0);
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["picture"], "sky.png", { type: "image/png" }));
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer }));
  });
  await expect(card.getByRole("alert")).toContainText("can’t receive image references");
  expect(engine.questions).toHaveLength(0);
  await expect(card.getByText("Uses your plan, like any message.", { exact: true })).toBeVisible();
  await expect(card.getByRole("slider", { name: "Quality" })).toHaveCount(0);
  const first = await ask(page, "midnight blue with soft gold accents", 1);
  expect(first.agent).toBe("claude");
  expect(engine.questions[0]).not.toHaveProperty("effort");
  expect(first.input).not.toHaveProperty("effort");
  expect(engine.questions[0]).not.toHaveProperty("images");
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

test("F-775: Surprise me asks for a named theme, and View in chat goes back", async ({ page }) => {
  await appearance(page);
  const card = designer(page);
  await card.getByRole("button", { name: "Surprise me" }).click();
  await expect.poll(() => engine.asked.length).toBe(1);
  expect(engine.asked[0]!.input.prompt).toContain("called ");
  engine.asked[0]!.answer(JSON.stringify({ ...MIDNIGHT, name: "Tidepool" }));
  await expect(card.getByText("Created and saved Tidepool.")).toBeVisible();
  await card.getByRole("button", { name: "View in chat" }).click();
  await expect(settingsPage(page)).toHaveCount(0);
});

test("Studio sends only ordered, resized previews to the selected program over the question call", async ({
  page,
}) => {
  await appearance(page);
  const card = designer(page);
  await expect(card.getByRole("button", { name: "Attach image" })).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 560;
    const context = canvas.getContext("2d")!;
    const pixels = context.createImageData(canvas.width, canvas.height);
    // Repeatable noise pushes the PNGs over the ordinary frame limit.
    let seed = 42;
    for (let n = 0; n < 4; n++) {
      for (let i = 0; i < pixels.data.length; i += 4) {
        pixels.data[i] = n * 70;
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        pixels.data[i + 1] = n === 1 ? 80 : seed >>> 24;
        pixels.data[i + 2] = n === 1 ? 90 : (seed >>> 16) & 255;
        pixels.data[i + 3] = 255;
      }
      context.putImageData(pixels, 0, 0);
      const type = n === 1 ? "image/jpeg" : "image/png";
      const raw = Uint8Array.from(atob(canvas.toDataURL(type).split(",")[1]!), (c) =>
        c.charCodeAt(0),
      );
      // A JPEG comment must disappear along with the filename.
      const parts =
        n === 1
          ? [raw.slice(0, 2), new Uint8Array([255, 254, 0, 9]), "private", raw.slice(2)]
          : [raw];
      transfer.items.add(new File(parts, "private.jpg", { type }));
    }
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer }));
  });
  await expect(
    card.getByText("Sending shares previews with the model Claude Code uses."),
  ).toBeVisible();
  await box(page).press("Enter");
  await expect(card.getByText("Sharing previews with the model Claude Code uses.")).toBeVisible();
  await expect.poll(() => engine.asked.length).toBe(1);
  const asked = engine.asked[0]!;
  expect(asked.input.prompt).toContain(
    "Create a cohesive theme from these references. Match the color palette.",
  );
  const images = asked.input.images!;
  expect(images).toHaveLength(4);
  expect(images.join("").length).toBeGreaterThan(65536);
  for (const image of images) {
    expect(image.length).toBeLessThanOrEqual((960 * 1024 - 512) / 4);
    const bytes = Buffer.from(image, "base64");
    expect(bytes.readUInt32BE(16)).toBeLessThanOrEqual(960);
    expect(bytes.includes("private")).toBe(false);
  }
  const reds = await page.evaluate(
    async (previews) =>
      Promise.all(
        previews.map(async (data) => {
          const img = new Image();
          img.src = "data:image/png;base64," + data;
          await img.decode();
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.drawImage(img, 0, 0, 1, 1);
          return ctx.getImageData(0, 0, 1, 1).data[0]!;
        }),
      ),
    images,
  );
  reds.forEach((red, i) => expect(Math.abs(red - 70 * i)).toBeLessThan(16));
  asked.answer(JSON.stringify(MIDNIGHT));
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  await expect(card.locator(".td-reference img")).toHaveCount(0);
});
