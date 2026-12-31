import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  escapeSettings,
  expect,
  openFixture,
  reloadFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { fullDesign, interfaceDesign } from "../packages/ui/test/studio-design.ts";
import type { Fixture } from "./link-chips-helpers.ts";
import { themeInUse } from "./theme-helpers.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;

const MIDNIGHT = {
  name: "Midnight Gold",
  light: {
    background: "#f7f3ea",
    sidebar: "#ece4d3",
    accent: "#9a6b12",
    messages: "#e8dcc0",
    text: "#1d2433",
    secondary: "#53689c",
  },
  dark: {
    background: "#101828",
    sidebar: "#0b1220",
    accent: "#d4a84b",
    messages: "#26334d",
    text: "#f2ede1",
    secondary: "#7d93c7",
  },
};

type Designer = {
  answer(value: unknown): void;
  refuse(line: string): void;
  request(): { illustration?: boolean; subscription: string; images?: string[]; prompt: string };
};

async function designer(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  const card = page.getByRole("region", { name: "Studio", exact: true });
  await expect(card).toBeVisible();
  return card;
}

const answer = (page: Page, value: unknown) =>
  page.evaluate(
    (given) =>
      (window as unknown as { clawtrateDesigner: Designer }).clawtrateDesigner.answer(given),
    value,
  );

async function ask(card: Locator, words: string) {
  const box = card.getByRole("textbox", { name: "Describe a theme" });
  await box.fill(words);
  await box.press("Enter");
  await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  return box;
}

const plan = {
  ...MIDNIGHT,
  inspiration: "Dusk over a mountain ridge.",
  scene: "night",
  change: "both",
  imageBrief: "A gold moon over hills",
  style: {
    font: "sans",
    density: "regular",
    shape: "soft",
    composer: "framed",
    rail: "stripe",
    finish: "solid",
    depth: "balanced",
  },
  layout: {
    frame: "full",
    shot: "wide",
    effect: "none",
    aura: "none",
    motion: "still",
    emblem: "none",
    heading: "sans",
    trim: "quiet",
    composer: "plain",
    leftFocus: 16,
    rightFocus: 84,
    heightFocus: 40,
  },
};
const request = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateDesigner: Designer }).clawtrateDesigner.request(),
  );
const scene = SCENE + "&illustration=on";

const illustration = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1536;
    canvas.height = 1024;
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#1c354b";
    g.fillRect(0, 0, 1536, 1024);
    g.fillStyle = "#eab660";
    g.beginPath();
    g.arc(1080, 300, 130, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#142538";
    g.beginPath();
    g.moveTo(0, 1024);
    g.lineTo(360, 250);
    g.lineTo(990, 960);
    g.lineTo(1450, 320);
    g.lineTo(1536, 1024);
    g.fill();
    return canvas.toDataURL("image/jpeg");
  });

test("a later selection keeps the finished illustration in its own gallery entry when Studio is closed", async ({
  page,
}) => {
  await openFixture(page, scene);
  const card = await designer(page);
  await card.getByRole("button", { name: "Yes", exact: true }).click();
  await ask(card, "Gold over mountains");
  await answer(page, plan);
  await expect(card.getByText("Creating artwork", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await escapeSettings(page);
  await answer(page, { model: "gpt-image", route: "chatgpt", photo: await illustration(page) });
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toContainText("Studio finished “Midnight Gold”.");
  await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
  expect((await themeInUse(page)).palette).toBe("ocean");
  await notice.getByRole("button", { name: "Open" }).click();
  const saved = page.getByRole("button", { name: `Use ${plan.name}`, exact: true });
  await expect(saved).toBeFocused();
  await expect(card).toBeVisible();
  await expect(saved).toBeInViewport();
  await expect(saved.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
  await saved.click();
  const header = card.locator(".td-header");
  await expect(header.getByRole("button", { name: "View full artwork" })).toBeVisible();
  await expect(header.locator(".ap-print")).toHaveCSS("object-position", "100% 50%");
  await expect(header.locator(".td-wide-sky")).toHaveAttribute(
    "src",
    (await header.locator(".ap-print").getAttribute("src"))!,
  );
  await expect(card.getByText(/Artwork edits share this illustration with OpenAI/)).toBeVisible();
  await ask(card, "Move the moon");
  await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await answer(page, { ...plan, change: "art" });
  await expect(header.getByText("Editing artwork", { exact: true })).toBeVisible();
  await expect(header.locator("strong")).toHaveText(plan.name);
  await expect(header.locator(".ap-print")).toHaveCount(0);
  await expect(header.locator(".td-art-controls")).toHaveCount(0);
  await expect.poll(async () => (await request(page)).images?.length).toBe(1);
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  expect((await themeInUse(page)).palette).toBe("ocean");
  await expect(header.locator(".ap-print")).toHaveAttribute("data-scene", "alpine");
});

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`Studio artwork ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));
    test("a second question creates artwork, a UI edit keeps it, and No survives reopening", async ({
      page,
    }) => {
      await openFixture(page, scene, theme);
      const card = await designer(page);
      const control = card.getByRole("group", { name: "Use GPT Image Gen" });
      const yes = control.getByRole("button", { name: "Yes", exact: true });
      const no = control.getByRole("button", { name: "No", exact: true });
      await expect(no).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByText("Only Claude Code Sonnet will design the theme.")).toBeVisible();
      await yes.click();
      await expect(yes).toHaveAttribute("aria-pressed", "true");
      await expect(
        card.getByText("GPT Image uses your ChatGPT plan.", { exact: true }),
      ).toBeVisible();
      await ask(card, "Blue mountains at night");
      await expect(yes).toBeDisabled();
      await answer(page, plan);
      await expect(card.getByRole("status").filter({ hasText: "Creating artwork" })).toBeVisible();
      expect(await request(page)).toMatchObject({
        subscription: "codex",
        illustration: true,
        prompt: plan.imageBrief,
      });
      const photo = await illustration(page);
      await answer(page, { model: "gpt-image", route: "chatgpt", photo });
      await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
      await expect(
        card.getByText(/Artwork edits share this illustration with OpenAI/),
      ).toBeVisible();
      await expect(card.getByText(/Your wallpaper stays on this device/)).toHaveCount(0);
      await expect(card.getByRole("textbox", { name: "Describe a theme" })).toHaveAttribute(
        "placeholder",
        "Refine Midnight Gold…",
      );
      const inspection = card.getByTitle("Inspect the generated palette");
      await inspection.click();
      await expect(card.getByText(/Illustration verified\./)).toBeVisible();
      await expect(card.getByText(/Artwork: GPT Image · ChatGPT plan · generated/)).toBeVisible();
      await inspection.click();
      await ask(card, "Make the moon smaller");
      await answer(page, { ...plan, change: "art" });
      await expect(card.getByText("Editing artwork", { exact: true })).toBeVisible();
      await expect.poll(async () => (await request(page)).images?.length).toBe(1);
      await card.getByRole("button", { name: "Stop creating theme" }).click();
      await expect(no).toBeEnabled();
      await ask(card, "Change only the accents");
      await answer(page, { ...plan, change: "ui", imageBrief: "" });
      await expect(card.getByText("Updated and saved Midnight Gold.")).toBeVisible();
      expect((await request(page)).illustration).toBeUndefined();
      await inspection.click();
      await expect(card.getByText(/Your wallpaper was kept\./)).toBeVisible();
      await expect(card.getByText(/Illustration verified\./)).toHaveCount(0);
      await inspection.click();
      await no.click();
      await expect(card.getByText("Keeps the current image. No image request.")).toBeVisible();
      await escapeSettings(page);
      await reloadFixture(page);
      await designer(page);
      await expect(no).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByText(/Your wallpaper stays on this device/)).toBeVisible();
      await expect(card.getByText("Keeps the current image. No image request.")).toBeVisible();
      await card.getByRole("switch", { name: "Extended theme" }).click();
      await expect(control).toHaveCount(0);
    });
  });
}

test("a refused illustration leaves the palette, gallery and prompt unchanged", async ({
  page,
}) => {
  await openFixture(page, scene);
  const card = await designer(page);
  await card.getByRole("button", { name: "Yes", exact: true }).click();
  const initial = await themeInUse(page);
  const box = await ask(card, "Night over blue hills");
  await answer(page, plan);
  await expect(card.getByText("Creating artwork", { exact: true })).toBeVisible();
  await answer(page, { model: "gpt-image", route: "other", photo: "https://example.invalid/" });
  await expect(card.getByRole("alert")).toContainText("GPT Image couldn’t finish the artwork.");
  await expect(box).toHaveValue("Night over blue hills");
  await expect(page.getByRole("button", { name: `Use ${plan.name}`, exact: true })).toHaveCount(0);
  expect(await themeInUse(page)).toEqual(initial);
});

test("replacing a local wallpaper takes a fresh Yes and shares no part of it", async ({ page }) => {
  await openFixture(page, scene);
  const card = await designer(page);
  const control = card.getByRole("group", { name: "Use GPT Image Gen" });
  const yes = control.getByRole("button", { name: "Yes", exact: true });
  await yes.click();
  const choose = page.waitForEvent("filechooser");
  await card.getByRole("button", { name: "Attach image" }).click();
  await (await choose).setFiles("assets/brand/logo.png");
  await expect(card.getByText(/Reference previews go to OpenAI/)).toBeVisible();
  await card.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    card.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
  await expect(yes).toHaveAttribute("aria-pressed", "false");
  await expect(card.getByText("Keeps the current image. No image request.")).toBeVisible();
  await yes.click();
  await expect(card.getByText(/This replaces your local wallpaper/)).toBeVisible();
  await escapeSettings(page);
  await designer(page);
  await expect(yes).toHaveAttribute("aria-pressed", "false");
  await yes.click();
  await ask(card, "A new horizon");
  expect((await request(page)).images).toBeUndefined();
  expect((await request(page)).prompt).not.toContain("base64");
  await answer(page, plan);
  await expect(card.getByText("Creating artwork", { exact: true })).toBeVisible();
  const brief = await request(page);
  expect(brief.illustration).toBe(true);
  expect(brief.images).toBeUndefined();
  expect(brief.prompt).toBe(plan.imageBrief);
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await expect(yes).toBeEnabled();
});

test("No remains in force for Surprise me and never asks for artwork", async ({ page }) => {
  await openFixture(page, scene);
  const card = await designer(page);
  const control = card.getByRole("group", { name: "Use GPT Image Gen" });
  await control.getByRole("button", { name: "No", exact: true }).click();
  await card.getByRole("button", { name: "Surprise me" }).click();
  await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  await answer(page, { ...MIDNIGHT, ...fullDesign });
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  expect((await request(page)).illustration).toBeUndefined();
  await expect(control.getByRole("button", { name: "No", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("Yes survives reopening and Surprise me asks for artwork on that choice", async ({ page }) => {
  await openFixture(page, scene);
  const card = await designer(page);
  const yes = card.getByRole("button", { name: "Yes", exact: true });
  await yes.click();
  await escapeSettings(page);
  await reloadFixture(page);
  await designer(page);
  await expect(yes).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "Surprise me" }).click();
  await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  await answer(page, plan);
  await expect(card.getByText("Creating artwork", { exact: true })).toBeVisible();
  expect(await request(page)).toMatchObject({ illustration: true, prompt: plan.imageBrief });
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await expect(yes).toHaveAttribute("aria-pressed", "true");
});

test("No names the model in the picker after switching programs", async ({ page }) => {
  await openFixture(page, scene);
  const card = await designer(page);
  await expect(card.getByText("Only Claude Code Sonnet will design the theme.")).toBeVisible();
  await card.getByRole("button", { name: /^Choose theme model/ }).click();
  await page.getByRole("menuitemradio", { name: "Luna" }).click();
  await expect(card.getByText("Only Codex Luna will design the theme.")).toBeVisible();
});

test("#8548: without a paid plan Studio opens Codex sign-in and sends nothing", async ({
  page,
}) => {
  await openFixture(page, SCENE + "&illustration=no-plan");
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      engineAgents: [
        {
          agent: "codex",
          state: "not-signed-in",
          canInstall: true,
          canSignIn: true,
          installCommand: null,
          installing: false,
          installUnfinished: false,
          signingIn: false,
          lastSignIn: null,
        },
      ],
    }));
  });
  const card = await designer(page);
  const yes = card.getByRole("button", { name: "Yes", exact: true });
  const no = card.getByRole("button", { name: "No", exact: true });
  const billing = card.locator(".td-image-billing");
  await expect(no).toHaveAttribute("aria-pressed", "true");
  await yes.click();
  await expect(no).toHaveAttribute("aria-pressed", "true");
  await expect(billing).toHaveText("GPT Image needs a paid ChatGPT plan. Sign in");
  expect(await request(page)).toBeNull();
  await no.click();
  await expect(billing).toHaveText("Only Claude Code Sonnet will design the theme.");
  await yes.click();
  await billing.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("first-run").locator('[data-agent="codex"]')).toBeVisible();
});

test("a reference keeps the local wallpaper until a new Yes discloses both actions, and Undo restores it", async ({
  page,
}) => {
  await openFixture(page, scene);
  const card = await designer(page);
  const control = card.getByRole("group", { name: "Use GPT Image Gen" });
  const yes = control.getByRole("button", { name: "Yes", exact: true });
  const no = control.getByRole("button", { name: "No", exact: true });
  const attach = async (file: string) => {
    const choose = page.waitForEvent("filechooser");
    await card.getByRole("button", { name: "Attach image" }).click();
    await (await choose).setFiles("assets/brand/" + file);
    await expect(card.getByRole("button", { name: "Set wallpaper locally" })).toBeVisible();
  };
  const saved = () =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("clawtrate.saved-themes")!)[0] as {
          id: string;
          wallpaper: string;
        },
    );
  await yes.click();
  await attach("logo.png");
  await card.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(no).toHaveAttribute("aria-pressed", "true");
  const original = await saved();
  await attach("social-github.png");
  await expect(no).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByText("Keeps the current image. No image request.")).toBeVisible();
  await ask(card, "Match the colours");
  const colours = await request(page);
  expect(colours.images).toHaveLength(1);
  await answer(page, { ...MIDNIGHT, ...interfaceDesign });
  await expect(card.getByText("Updated and saved My wallpaper.")).toBeVisible();
  expect((await request(page)).illustration).toBeUndefined();
  const before = await saved();
  expect(before.wallpaper).toBe(original.wallpaper);
  await attach("social-github.png");
  await yes.click();
  await expect(
    card.getByText(
      "GPT Image uses your ChatGPT plan. This replaces your local wallpaper. Reference previews go to OpenAI.",
    ),
  ).toBeVisible();
  await ask(card, "Replace with mountains");
  await answer(page, plan);
  await expect.poll(async () => (await request(page)).illustration).toBe(true);
  expect((await request(page)).images).toEqual(colours.images);
  await answer(page, { model: "gpt-image", route: "chatgpt", photo: await illustration(page) });
  await expect.poll(async () => (await saved()).wallpaper).not.toBe(before.wallpaper);
  expect((await saved()).id).toBe(before.id);
  await card.getByRole("button", { name: "Undo theme edit", exact: true }).click();
  expect(await saved()).toEqual(before);
  await expect(no).toHaveAttribute("aria-pressed", "true");
});
