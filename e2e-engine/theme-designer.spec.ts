// The theme designer in Settings › Appearance, on a real engine whose scripted agents answer a
// question as the check says: a theme asked for and put in use across the app, refined, undone,
// a question stopped, one past the time limit, and an engine from before the call, which shows no
// designer at all.
import { fullDesign, interfaceDesign } from "../packages/ui/test/studio-design.ts";
import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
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
const MIDNIGHT = {
  ...fullDesign,
  name: "Midnight Gold",
  light: PALE,
  dark: colours("#101828", "#d4a84b"),
};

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
  await expect(
    gallery.getByRole("button", { name: "Use Midnight Gold", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  // Refine: the theme in use goes with the question, and the answer is saved over it.
  const second = await ask(page, "keep the gold, darken the background", 2);
  expect(second.input.prompt).toContain("The theme in use now:");
  second.answer(
    JSON.stringify({
      ...MIDNIGHT,
      ...interfaceDesign,
      art: undefined,
      dark: colours("#2a0f3d", "#d4a84b"),
    }),
  );
  await expect(card.getByText("Updated and saved Midnight Gold.")).toBeVisible();
  await expect.poll(() => ground(page)).not.toBe(designed);
  await expect(gallery.getByRole("button", { name: "Use Midnight Gold", exact: true })).toHaveCount(
    1,
  );
  await expect(
    gallery.getByRole("button", { name: "Use Midnight Gold 2", exact: true }),
  ).toHaveCount(0);

  // Undo: the earlier colours, then what was in use before. Each names the change it takes back.
  await card.getByRole("button", { name: "Undo theme edit", exact: true }).click();
  await expect.poll(() => ground(page)).toBe(designed);
  await card.getByRole("button", { name: "Undo new theme", exact: true }).click();
  await expect.poll(() => ground(page)).toBe(before);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("Studio, gallery and chat show the same drawing through art and type edits and reload", async ({
  page,
}) => {
  await appearance(page);
  await designer(page).getByRole("switch", { name: "Extended theme" }).click();
  const request = async (words: string, allowed: string[], answer: unknown) => {
    const count = engine.asked.length + 1;
    const asked = await ask(page, words, count);
    expect(engine.questions[count - 1]).toMatchObject({
      schema: { properties: { change: { enum: allowed } } },
    });
    asked.answer(JSON.stringify(answer));
    await expect(box(page)).toHaveValue("");
    return asked.input.prompt;
  };
  const disc = (color: string) => ({
    ...MIDNIGHT.art,
    layers: [...MIDNIGHT.art.layers, `disc ${color} 100 600 400 200 200`],
  });
  const header = designer(page).locator(".td-header canvas.ap-print");
  const card = page.getByRole("button", { name: "Use Midnight Gold", exact: true });
  const center = (canvas: Locator) =>
    canvas.evaluate((node: HTMLCanvasElement) => {
      const pixel = node.getContext("2d")!.getImageData(node.width / 2, node.height / 2, 1, 1);
      return Array.from(pixel.data);
    });
  const checkPreviews = async (color: "blue" | "red") => {
    await card.scrollIntoViewIfNeeded();
    for (const canvas of [header, card.locator("canvas.ap-print")]) {
      const pixel = await center(canvas);
      // The drawing's paper grain varies slightly with canvas size.
      expect.soft(pixel[color === "blue" ? 2 : 0], canvas.toString()).toBeGreaterThan(225);
      expect.soft(pixel[color === "blue" ? 0 : 2], canvas.toString()).toBeLessThan(30);
    }
  };
  await request("An inlet with a blue disc", ["both"], { ...MIDNIGHT, art: disc("#0000ff") });
  await checkPreviews("blue");
  const art = disc("#ff0000");
  const before = await ground(page);
  const prompt = await request("Make the disc in the drawing red", ["art"], {
    ...MIDNIGHT,
    change: "art",
    art,
    dark: colours("#543210", "#112233"),
    style: { ...MIDNIGHT.style, font: "mono" },
  });
  await checkPreviews("red");
  expect(prompt).toContain(MIDNIGHT.art.layers[0]);
  expect(await ground(page)).toBe(before);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-look-font", "rounded");
  const refine = await request("Use a mono typeface", ["ui"], {
    ...MIDNIGHT,
    ...interfaceDesign,
    art: undefined,
    style: { ...MIDNIGHT.style, font: "mono" },
  });
  expect(refine).toContain("disc #ff0000");
  expect(refine).not.toContain("scatter");
  await expect(html).toHaveAttribute("data-look-font", "mono");
  await request("Make it quieter", ["art", "ui", "both"], {
    ...MIDNIGHT,
    ...interfaceDesign,
    art: undefined,
    style: { ...MIDNIGHT.style, font: "mono", density: "compact" },
  });
  await expect(html).toHaveAttribute("data-look-density", "compact");
  await page.keyboard.press("Escape");
  // The theme's layout frames the scene; the frame is cropped from this drawing.
  const drawing = page.locator(".conversation .chat-landscape canvas");
  const frame = page.locator(".conversation .chat-landscape > .scene-frame");
  await expect(frame).toBeVisible();
  await expect(drawing).toBeAttached();
  const pixel = await center(drawing);
  expect(pixel[0]).toBeGreaterThan(225);
  expect(pixel[2]).toBeLessThan(30);
  await page.reload();
  await expect(html).toHaveAttribute("data-look-font", "mono");
  await expect(frame).toBeVisible();
  await expect(drawing).toBeAttached();
  expect(await center(drawing)).toEqual(pixel);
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
  refinement.answer(
    JSON.stringify({
      ...MIDNIGHT,
      ...interfaceDesign,
      art: undefined,
      dark: colours("#481f14", "#fffefe"),
    }),
  );
  await expect(box(page)).toHaveValue("a warmer sidebar");
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await appearanceState(page)).toEqual(before);
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use Midnight Gold", exact: true })).toHaveCount(0);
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
  await expect(card.getByRole("button", { name: "Attach image" })).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["picture"], "sky.png", { type: "image/png" }));
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer }));
  });
  await expect(card.getByRole("alert")).toHaveText("Choose a readable PNG or JPEG image.");
  await pastePhoto(page);
  await expect(card.getByText("Your picture stays on this device.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Apply and save theme" })).toBeDisabled();
  await card.getByRole("button", { name: "Remove image" }).click();
  expect(engine.questions).toHaveLength(0);
  await expect(card.getByText("Uses your plan, like any message.", { exact: true })).toBeVisible();
  await expect(card.getByRole("slider", { name: "Quality" })).toHaveCount(0);
  const first = await ask(page, "midnight blue with soft gold accents", 1);
  expect(first.agent).toBe("claude");
  expect(engine.questions[0]).not.toHaveProperty("effort");
  expect(first.input).not.toHaveProperty("effort");
  expect(engine.questions[0]).not.toHaveProperty("images");
});

test("F-775: an older engine still allows a local wallpaper without a question", async ({
  page,
}) => {
  engine.forgetTheCall();
  const settings = await appearance(page);
  await expect(
    settings.getByRole("list", { name: "Themes" }).getByRole("listitem"),
  ).not.toHaveCount(0);
  await expect(designer(page)).toHaveCount(0);
  await pastePhoto(page);
  await expect(settings.getByText("Wallpaper preview")).toBeVisible();
  await settings.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    settings.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
  expect(engine.questions).toHaveLength(0);
  await settings.getByRole("button", { name: "Undo new theme", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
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

async function pastePhoto(page: Page, color = "#224466") {
  await page.evaluate((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2600;
    canvas.height = 200;
    const g = canvas.getContext("2d")!;
    g.fillStyle = color;
    g.fillRect(0, 0, canvas.width, canvas.height);
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(
        [Uint8Array.from(atob(canvas.toDataURL().split(",")[1]!), (c) => c.charCodeAt(0))],
        "sky.png",
        { type: "image/png" },
      ),
    );
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer }));
  }, color);
}

for (const file of ["logo.png", "social-github.png"]) {
  test(`the Clawtrate ${file} wallpaper keeps its quieter strength after reload`, async ({
    page,
  }) => {
    await appearance(page);
    const card = designer(page);
    const choose = page.waitForEvent("filechooser");
    await card.getByRole("button", { name: "Attach image" }).click();
    await (await choose).setFiles(`assets/brand/${file}`);
    await card.getByRole("button", { name: "Set wallpaper locally" }).click();
    await expect(
      card.getByText("Saved My wallpaper on this device. No image was sent."),
    ).toBeVisible();
    expect(engine.questions).toHaveLength(0);
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("clawtrate.saved-themes")!)[0].wallpaperContrast,
      ),
    ).toBe("quiet");
    const wallpaper = page.locator(".conversation-wallpaper");
    await expect(wallpaper).toHaveAttribute("data-contrast", "quiet");
    await page.reload();
    await expect(wallpaper).toHaveAttribute("data-contrast", "quiet");
    await expect(wallpaper).toHaveCSS("--picture-strength", "0.45");
  });
}

test("a saved opaque adjustment keeps the composer solid after reload", async ({ page }) => {
  await appearance(page);
  await pastePhoto(page);
  const card = designer(page);
  await card.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    card.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
  await page.evaluate(() => {
    const key = "clawtrate.saved-themes";
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved[0].wallpaperContrast = "opaque";
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  const wallpaper = page.locator(".conversation-wallpaper");
  await expect(wallpaper).toHaveAttribute("data-contrast", "opaque");
  await expect(wallpaper).toHaveCSS("--picture-strength", "0.45");
  await expect(page.locator(".conversation .composer-box")).toHaveCSS("background-color", /^rgb\(/);
});

test("a wallpaper stays on the device, travels only in an export and comes back after import and Undo", async ({
  page,
}) => {
  const settings = await appearance(page);
  const card = designer(page);
  const install = card.getByRole("button", { name: "Set wallpaper locally" });
  const message = "Saved My wallpaper on this device. No image was sent.";
  await pastePhoto(page);
  await expect(install).toHaveAttribute(
    "title",
    "Save a copy of the current theme with this wallpaper. Nothing is sent.",
  );
  await install.click();
  await expect(card.getByText(message)).toBeVisible();
  await expect(install).toHaveCount(0);
  expect(engine.questions).toHaveLength(0);
  const saved = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("clawtrate.saved-themes") ?? "[]"));
  const [theme] = await saved();
  expect(theme.wallpaperContrast).toBe("original");
  expect(theme.wallpaper).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(theme)).not.toContain("data:image");
  await page.reload();
  const img = page.locator(".conversation-wallpaper img");
  await expect(img).toHaveAttribute("src", /^data:image\/png;base64,/);
  expect(
    await img.evaluate(async (node) => {
      const picture = node as HTMLImageElement;
      await picture.decode();
      return picture.naturalWidth;
    }),
  ).toBe(2200);
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(
    card.getByText("Your wallpaper stays on this device. Attach an image to share a preview."),
  ).toBeVisible();
  await settings.getByRole("button", { name: "Options for My wallpaper", exact: true }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export JSON" }).click();
  const text = readFileSync((await (await downloading).path())!, "utf8");
  const file = JSON.parse(text);
  expect(file).toMatchObject({
    version: 1,
    photo: expect.stringMatching(/^data:image\/png;base64,/),
  });
  expect(file).not.toHaveProperty("wallpaper");
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByRole("dialog", { name: "Add theme" });
  await dialog.getByRole("button", { name: "Import JSON" }).click();
  const json = dialog.getByRole("textbox", { name: "Theme JSON" });
  const apply = dialog.getByRole("button", { name: "Import and apply" });
  await json.fill(JSON.stringify({ ...file, photo: "data:image/png;base64,AAAA" }));
  await apply.click();
  await expect(dialog.getByText("Choose a readable PNG or JPEG image.")).toBeVisible();
  expect(await saved()).toHaveLength(1);
  await json.fill(text);
  await apply.click();
  await expect(settings.getByText("Imported My wallpaper 2.")).toBeVisible();
  const [copy] = await saved();
  expect(copy.wallpaper).toBe(theme.wallpaper);
  expect(copy.wallpaperContrast).toBe("original");
  await settings.getByRole("button", { name: "Options for My wallpaper 2", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete theme" }).click();
  await settings
    .getByRole("status")
    .filter({ hasText: "Removed My wallpaper 2" })
    .getByRole("button", { name: "Undo" })
    .click();
  expect((await saved())[0].wallpaper).toBe(theme.wallpaper);
  expect(engine.questions).toHaveLength(0);
});

test("a removed wallpaper survives Undo and is collected a day after its last use", async ({
  page,
}) => {
  const settings = await appearance(page);
  const card = designer(page);
  const day = 24 * 60 * 60 * 1000;
  const start = Date.now();
  await page.clock.setFixedTime(new Date(start));
  await pastePhoto(page);
  await card.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    card.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
  const assets = () =>
    page.evaluate(
      () =>
        new Promise<number[]>((resolve, reject) => {
          const open = indexedDB.open("clawtrate.studio.pictures");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction(["pictures", "unused"]);
            const pictures = tx.objectStore("pictures").count();
            const unused = tx.objectStore("unused").count();
            tx.oncomplete = () => resolve([pictures.result, unused.result]);
            tx.onabort = () => reject(tx.error);
            open.result.close();
          };
        }),
    );
  const remove = async () => {
    await settings.getByRole("button", { name: "Options for My wallpaper", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete theme" }).click();
    await expect.poll(assets).toEqual([1, 1]);
  };
  await expect.poll(assets).toEqual([1, 0]);
  await page.clock.setFixedTime(new Date(start + 2 * day));
  await remove();
  await settings
    .getByRole("status")
    .filter({ hasText: "Removed My wallpaper" })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect.poll(assets).toEqual([1, 0]);
  await remove();
  await page.clock.setFixedTime(new Date(start + 3 * day - 1));
  await page.reload();
  await expect(page.locator(".app")).toBeVisible();
  await expect.poll(assets).toEqual([1, 1]);
  await page.clock.setFixedTime(new Date(start + 3 * day));
  await page.reload();
  await expect.poll(assets).toEqual([0, 0]);
});

test("a wallpaper write refused by this device keeps the draft, theme and picture local", async ({
  page,
}) => {
  await appearance(page);
  const card = designer(page);
  await pastePhoto(page);
  await page.evaluate(() => Object.defineProperty(window, "indexedDB", { value: undefined }));
  await card.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(card.getByRole("alert")).toHaveText(
    "There’s no space to save this wallpaper. Remove a saved photo or try a smaller image. Your theme is unchanged.",
  );
  await expect(card.getByRole("img", { name: "Attached reference" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
  expect(engine.questions).toHaveLength(0);
});
