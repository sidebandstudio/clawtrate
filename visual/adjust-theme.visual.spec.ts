import { readFile } from "node:fs/promises";
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

const scene = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on`;
const adjust = (page: Page) => page.getByRole("button", { name: "Adjust", exact: true });
const sheet = (page: Page) => page.getByRole("dialog", { name: "Adjust theme" });
const press = (page: Page, name: string) =>
  sheet(page).getByRole("button", { name, exact: true }).click();

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(adjust(page)).toBeVisible();
}
async function start(page: Page, studio = true) {
  await openFixture(page, scene + (studio ? "&designer=on" : ""));
  await expect(page.locator(".conversation .chat-landscape canvas")).toBeVisible();
  await appearance(page);
  await adjust(page).click();
  await expect(sheet(page)).toBeVisible();
}
const feedback = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateHaptics: string[] }).clawtrateHaptics.splice(0),
  );
const saved = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.saved-themes"));
const rows = [
  ["Typeface", ["Sans", "Rounded", "Serif", "Mono"], "Rounded"],
  ["Bubbles", ["Square", "Soft", "Round"], "Round"],
  ["Spacing", ["Compact", "Regular", "Airy"], "Regular"],
  ["Surface", ["Paper", "Glass", "Solid"], "Glass"],
  ["Composer", ["Framed", "Floating", "Bar"], "Floating"],
  ["Sidebar", ["Line", "Tint", "Outline"], "Line"],
] as const;

test("the live preview responds to every Interface choice and Cancel restores the original without a write", async ({
  page,
}) => {
  await start(page);
  const dialog = sheet(page);
  const sample = dialog.getByRole("img", { name: "Conversation preview" });
  await expect(sample).toContainText("Ready for a first draft?");
  await expect(dialog.locator(".ap-adjust-options").getByRole("group")).toHaveCount(rows.length);
  // Wallpaper strength belongs to the Scene tab alone.
  await expect(dialog.getByRole("group", { name: "Wallpaper", exact: true })).toHaveCount(0);
  await press(page, "Scene");
  const strength = dialog.getByRole("group", { name: "Wallpaper", exact: true });
  await expect(strength.getByRole("button")).toHaveText(["Quiet", "Balanced", "Vivid"]);
  await expect(strength.getByRole("button", { pressed: true })).toHaveText("Balanced");
  for (const value of ["Quiet", "Balanced", "Vivid"]) {
    await press(page, value);
    await expect(strength.getByRole("button", { pressed: true })).toHaveText(value);
  }
  await press(page, "Interface");
  for (const [name, values, initial] of rows) {
    const group = dialog.getByRole("group", { name, exact: true });
    await expect(group.getByRole("button")).toHaveText([...values]);
    await expect(group.getByRole("button", { pressed: true })).toHaveText(initial);
    for (const value of values) {
      await press(page, value);
      await expect(group.getByRole("button", { pressed: true })).toHaveText(value);
    }
  }
  await press(page, "Square");
  const reply = sample.locator(".ap-sample-reply");
  await expect(reply).toHaveCSS("border-radius", "5px");
  await expect(reply).toHaveCSS("font-family", /monospace/);
  await expect(reply).toHaveCSS("padding", "13px 18px");
  await expect(sample.locator(".ap-sample-box")).toHaveCSS("border-radius", "4px");
  await expect(sample.locator(".ap-sample-bot")).toHaveCSS("box-shadow", /1.5px/);
  expect(await saved(page)).toBeNull();
  await press(page, "Cancel");
  await expect(adjust(page)).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-look-shape", "round");
  await adjust(page).click();
  await press(page, "Done");
  await expect(adjust(page)).toBeFocused();
  expect(await saved(page)).toBeNull();
});

test("a saved copy styles the chat, composer and sidebar, survives reload, and Colors only removes it", async ({
  page,
}) => {
  await start(page);
  await press(page, "Scene");
  await press(page, "Vivid");
  await press(page, "Interface");
  for (const value of ["Serif", "Soft", "Compact", "Solid", "Framed", "Outline"])
    await press(page, value);
  await press(page, "Save copy");
  await expect(sheet(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  const chat = page.locator(".conversation");
  await expect(chat.locator(".chat-landscape canvas")).toBeVisible();
  const reply = chat.locator('.msg[data-role="assistant"] .bubble').last();
  await expect(reply).toHaveCSS("border-radius", "15px");
  await expect(reply).toHaveCSS("padding", "7px 12px");
  await expect(reply).toHaveCSS("font-family", /ui-serif/);
  await expect(chat.locator(".composer-input")).toHaveCSS("font-family", /ui-serif/);
  await expect(chat.locator(".composer-box")).toHaveCSS("border-radius", "14px");
  expect(
    await page
      .locator('.rail .task[aria-current="true"]')
      .first()
      .evaluate((el) => getComputedStyle(el, "::before").boxShadow),
  ).toContain("1.5px");
  await page.reload();
  await expect(reply).toHaveCSS("padding", "7px 12px");
  await appearance(page);
  const toggle = page.getByRole("switch", { name: "Extended theme" });
  await toggle.click();
  await expect(adjust(page)).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-look-font", /.+/);
  await toggle.click();
  await adjust(page).click();
  await expect(sheet(page).getByRole("button", { name: "Compact" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await press(page, "Airy");
  await press(page, "Save");
  await page.getByRole("button", { name: "Undo theme edit", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-look-density", "compact");
});

test("without Studio, a copy can be undone and closing or escaping leaves the selection alone", async ({
  page,
}) => {
  await start(page, false);
  await press(page, "Mono");
  await press(page, "Close without saving");
  await expect(adjust(page)).toBeFocused();
  await adjust(page).click();
  await press(page, "Paper");
  await page.keyboard.press("Escape");
  await expect(adjust(page)).toBeFocused();
  await adjust(page).click();
  await press(page, "Airy");
  await press(page, "Save copy");
  await page.getByTitle("Undo new theme").click();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
  // Empty, not gone: a list that is missing was lost (#6863).
  expect(await saved(page)).toBe("[]");
});

test("Wallpaper exports a real full-size PNG without saving the draft", async ({ page }) => {
  await start(page);
  await press(page, "Scene");
  await press(page, "Quiet");
  const downloading = page.waitForEvent("download");
  await press(page, "Export wallpaper as PNG");
  const file = await downloading;
  expect(file.suggestedFilename()).toBe("Clawtrate.png");
  const header = await readFile(await file.path());
  expect(header.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([1800, 1200]);
  expect(await saved(page)).toBeNull();
  await expect(sheet(page)).toBeVisible();
});

test("a refused save keeps the draft open and a later change from another window wins", async ({
  page,
  context,
}) => {
  await start(page);
  await press(page, "Airy");
  const other = await context.newPage();
  await openFixture(other, scene);
  await appearance(other);
  await other.locator('[data-theme-id="iris"] .ap-choose').click();
  await page.bringToFront();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "iris");
  await feedback(page);
  await press(page, "Save copy");
  expect(await feedback(page)).toEqual([]);
  await expect(sheet(page).getByRole("alert")).toHaveText(
    "The selection changed. I kept your latest theme.",
  );
  await expect(sheet(page).getByRole("button", { name: "Airy" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await press(page, "Cancel");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "iris");
  expect(await saved(page)).toBeNull();
  await other.close();
});

test("Apply says when the adjusted copy can only last for this session", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("unavailable");
    };
  });
  await start(page);
  await press(page, "Airy");
  await feedback(page);
  await press(page, "Apply");
  expect(await feedback(page)).toEqual(["confirm"]);
  await expect(page.getByRole("alert")).toHaveText(
    "Changes last for this session. Export a theme to keep a copy.",
  );
  await expect(page.locator("html")).toHaveAttribute("data-look-density", "airy");
  expect(await saved(page)).toBeNull();
});

/** How light a pressed button of a group looks, and one that isn't. */
const shades = (group: Locator) =>
  group.evaluate((bar) => {
    // Paint each button over the bar so a translucent fill counts at its actual shade.
    const paint = document.createElement("canvas").getContext("2d")!;
    return [true, false].map((pressed) => {
      const button = bar.querySelector(`button[aria-pressed="${pressed}"]`)!;
      for (const part of [bar, button]) {
        paint.fillStyle = getComputedStyle(part).backgroundColor;
        paint.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    });
  });

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const theme of THEMES)
    test.describe(`Adjust theme ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });

      test("#5506: the chosen button of each row is lighter than the others", async ({ page }) => {
        await openFixture(page, scene, theme);
        await appearance(page);
        await adjust(page).click();
        await press(page, "Interface");
        for (const [name] of rows) {
          const row = sheet(page).getByRole("group", { name, exact: true });
          await expect(row.getByRole("button", { pressed: true })).toHaveCount(1);
          const [chosen, other] = await shades(row);
          expect.soft(chosen, name).toBeGreaterThan(other!);
        }
      });

      test("#5506: the selected Scene or Interface tab is lighter than the other tab", async ({
        page,
      }) => {
        await openFixture(page, scene, theme);
        await appearance(page);
        await adjust(page).click();
        const tabs = sheet(page).getByRole("group", { name: "Adjust", exact: true });
        for (const name of ["Interface", "Scene"]) {
          await press(page, name);
          await expect(tabs.getByRole("button", { pressed: true })).toHaveText(name);
          const [selected, other] = await shades(tabs);
          expect.soft(selected, name).toBeGreaterThan(other!);
        }
      });
    });

test.describe("Adjust at phone width", () => {
  test.use(contextFor(SIZES.find((s) => s.name === "phone")!));
  for (const rate of [6, 30])
    test(`the dialog only rises and fades at ${rate}x, with a still reduced-motion pose`, async ({
      page,
    }) => {
      await openFixture(page, scene);
      await appearance(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await adjust(page).click();
      const dialog = sheet(page);
      await expect(dialog).toHaveCSS("animation-name", "adjust-enter");
      await expect(dialog).toHaveCSS("animation-duration", "0.19s");
      const frames = await dialog.evaluate((el) => {
        const name = getComputedStyle(el).animationName;
        const rule = Array.from(document.styleSheets)
          .flatMap((s) => Array.from(s.cssRules))
          .find(
            (rule) => rule instanceof CSSKeyframesRule && rule.name === name,
          ) as CSSKeyframesRule;
        return Array.from(rule.cssRules, (frame) => {
          const style = (frame as CSSKeyframeRule).style;
          return [Array.from(style).sort(), style.opacity, style.transform];
        });
      });
      expect(frames).toEqual([
        [["opacity", "transform"], "0", "translateY(7px) scale(0.99)"],
        [["opacity", "transform"], "1", "none"],
      ]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(dialog).toHaveCSS("animation-name", "none");
      expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
      await press(page, "Airy");
      await expect(dialog.getByRole("button", { name: "Save copy" })).toBeInViewport();
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
});

test("an empty PNG ends export progress and keeps the draft open", async ({ page }) => {
  await start(page);
  await press(page, "Soft");
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = (finish) => {
      window.addEventListener("finish-export", () => finish(null), { once: true });
    };
  });
  const button = sheet(page).getByRole("button", { name: "Export wallpaper as PNG" });
  await button.click();
  await expect(button).toHaveText("Exporting…");
  await expect(button).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-export")));
  await expect(button).toHaveText("Wallpaper");
  await expect(button).toBeEnabled();
  await expect(sheet(page).getByRole("alert")).toHaveText("Couldn’t export the image.");
  await expect(sheet(page).getByRole("button", { name: "Soft" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await saved(page)).toBeNull();
});

test("a full gallery leaves an unsaved adjustment open with all 200 themes unchanged", async ({
  page,
}) => {
  await start(page);
  await press(page, "Soft");
  await press(page, "Save copy");
  await expect(sheet(page)).toHaveCount(0);
  const full = await page.evaluate(() => {
    const key = "clawtrate.saved-themes";
    const [first] = JSON.parse(localStorage.getItem(key)!);
    const themes = Array.from({ length: 200 }, (_, i) => ({
      ...first,
      id: "custom-" + String(i).padStart(16, "0"),
      name: "Sky " + (i + 1),
    }));
    localStorage.setItem(key, JSON.stringify(themes));
    localStorage.removeItem("clawtrate.theme-settings");
    localStorage.removeItem("clawtrate.themes");
    return JSON.stringify(themes);
  });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
  await appearance(page);
  await adjust(page).click();
  await press(page, "Scene");
  await press(page, "Quiet");
  await feedback(page);
  await press(page, "Save copy");
  expect(await feedback(page)).toEqual([]);
  await expect(sheet(page).getByRole("alert")).toHaveText(
    "Couldn't save Clawtrate copy: you already have 200 themes, the most Clawtrate keeps. Delete one, then try again.",
  );
  await expect(sheet(page).getByRole("button", { name: "Quiet", pressed: true })).toBeVisible();
  expect(await saved(page)).toBe(full);
});

test("Adjust previews and exports the local picture, saves its new strength and restores the old one on Undo", async ({
  page,
}) => {
  await openFixture(page, scene + "&designer=on");
  await appearance(page);
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach image" }).click();
  await (await picker).setFiles("assets/brand/logo.png");
  await page.getByRole("button", { name: "Set wallpaper locally" }).click();
  await expect(
    page.getByText("Saved My wallpaper on this device. No image was sent."),
  ).toBeVisible();
  const before = JSON.parse((await saved(page))!)[0];
  expect(before.wallpaperContrast).toBe("quiet");
  await adjust(page).click();
  const dialog = sheet(page);
  // The picture is saved framed in full, so Adjust opens on Scene and previews that frame.
  const image = dialog.locator(".conversation-wallpaper canvas");
  await expect(image).toBeAttached();
  await expect(dialog.locator(".conversation-wallpaper > .scene-frame")).toBeVisible();
  await expect(dialog.locator(".chat-landscape")).toHaveCount(0);
  await press(page, "Vivid");
  await press(page, "Interface");
  await press(page, "Solid");
  await expect(dialog.locator(".conversation-wallpaper")).toHaveCSS("--picture-strength", "1");
  const downloading = page.waitForEvent("download");
  await press(page, "Export wallpaper as PNG");
  const file = await downloading;
  expect(file.suggestedFilename()).toBe("My wallpaper.png");
  const header = await readFile(await file.path());
  expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual(
    await image.evaluate((el: HTMLCanvasElement) => [el.width, el.height]),
  );
  expect(header.readUInt32BE(16)).toBe(header.readUInt32BE(20));
  await press(page, "Save");
  await expect(dialog).toHaveCount(0);
  const after = JSON.parse((await saved(page))!)[0];
  expect(after).toMatchObject({
    id: before.id,
    wallpaper: before.wallpaper,
    wallpaperContrast: "original",
    look: { depth: "vivid", finish: "solid" },
  });
  await page.keyboard.press("Escape");
  const layer = page.locator(".conversation > .conversation-wallpaper");
  await expect(layer).toHaveCSS("--picture-strength", "1");
  await expect(page.locator(".conversation > .chat-landscape")).toHaveCount(0);
  await appearance(page);
  await page.getByRole("button", { name: "Undo theme edit", exact: true }).click();
  expect(JSON.parse((await saved(page))!)[0]).toEqual(before);
});
