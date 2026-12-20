// Shared controls and measurements for the scene checks.
import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  escapeSettings,
  settingsPage,
  type Theme,
} from "./fixture.ts";

export const scene = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;
export const adjust = (page: Page) => page.getByRole("button", { name: "Adjust", exact: true });
export const sheet = (page: Page) => page.getByRole("dialog", { name: "Adjust theme" });
export const group = (page: Page, name: string) =>
  sheet(page).getByRole("group", { name, exact: true });
export const choose = (page: Page, row: string, value: string) =>
  group(page, row).getByRole("button", { name: value, exact: true }).click();
export const press = (page: Page, name: string) =>
  sheet(page).getByRole("button", { name, exact: true }).click();
export const saved = (page: Page) =>
  page.evaluate(() => localStorage.getItem("clawtrate.saved-themes"));
export const html = (page: Page) => page.locator("html");
export const chat = (page: Page) => page.locator(".conversation");

export async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(adjust(page)).toBeVisible();
}
export async function start(page: Page, theme: Theme = "dark") {
  await openFixture(page, scene, theme);
  await expect(chat(page).locator(".chat-landscape canvas")).toBeAttached();
  await appearance(page);
  await adjust(page).click();
  await expect(sheet(page)).toBeVisible();
}
/** The dialog's entrance, run to its end rather than waited for. */
export async function opened(dialog: Locator) {
  await dialog.evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true })) animation.finish();
  });
  expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
}
/**
 * Save a layout from Scene; `rows` are [row, value] presses, a value for a menu row by its label.
 * A new copy's Light starts at the theme's own (the default theme's Glints in dark): None unless a
 * row names it.
 */
export async function saveScene(page: Page, rows: [string, string][], save = "Save copy") {
  await press(page, "Scene");
  if (save === "Save copy" && !rows.some(([row]) => row === "Light"))
    rows = [["Light", "None"], ...rows];
  for (const [row, value] of rows)
    if (row === "Atmosphere")
      await sheet(page).getByRole("combobox", { name: row }).selectOption({ label: value });
    else await choose(page, row, value);
  await press(page, save);
  await expect(sheet(page)).toHaveCount(0);
}

/** Count in the frame without reading every keyframe while the CPU is slowed. */
export const animationCount = (frame: Locator) =>
  frame.evaluate((element) => element.getAnimations({ subtree: true }).length);

/**
 * The CPU slowed `rate` times while `step` runs, and back to full speed after: only the holds and
 * moves a check proves are slowed, never a save, the scene's first draw, Settings or a navigation.
 */
export async function slowed<T>(page: Page, rate: number, step: () => Promise<T>): Promise<T> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  try {
    return await step();
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

// Read the flag and animations together. A paused flake still counts in the total.
const snowState = (frame: Locator) =>
  frame.evaluateAll((frames) => {
    if (frames.length !== 1) return { frames: frames.length };
    const element = frames[0]!;
    const animations = element.getAnimations({ subtree: true });
    const runningSnow = animations.filter(
      (animation) =>
        animation instanceof CSSAnimation &&
        animation.animationName === "scene-fall" &&
        animation.playState === "running" &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target?.matches('[data-scene-effect="snow"] .scene-weather i'),
    ).length;
    return { moving: element.getAttribute("data-moving"), total: animations.length, runningSnow };
  });

/**
 * Waits, in the page and with no limit but the test's own, until the chat's one frame is moving
 * with its 24 flakes all running, or held with none: under a slowed CPU one read of it can take
 * longer than an assertion's own limit while the scene stops or starts again. The frame is found
 * afresh at each look, as a locator finds it. Then it is read once, exactly.
 */
const snowSettles = async (frame: Locator, moving: boolean) => {
  await frame.page().waitForFunction((moving) => {
    const frames = document.querySelectorAll(".conversation .scene-frame");
    if (frames.length !== 1) return false;
    const element = frames[0]!;
    const animations = element.getAnimations({ subtree: true });
    if (!moving) return !element.hasAttribute("data-moving") && animations.length === 0;
    return (
      element.getAttribute("data-moving") === "" &&
      animations.length === 24 &&
      animations.every((animation) => animation.playState === "running")
    );
  }, moving);
  expect(await snowState(frame)).toEqual(
    moving
      ? { moving: "", total: 24, runningSnow: 24 }
      : { moving: null, total: 0, runningSnow: 0 },
  );
};
// The flag is part of the state waited for and read: held, it is gone; moving, it is there.
export const snowHeld = (frame: Locator) => snowSettles(frame, false);
export const snowMoving = (frame: Locator) => snowSettles(frame, true);

// What light and weather really paint, from pixels: under reduced motion they stand still, so one
// capture with the moving layer shown and one with it hidden differ only by what it paints.
// Counted, as pixels where any channel differs by 10 or more, in the outer 15% of each side
// (leaving out a 12 px rim) and over each text surface or control, where it must paint nothing.
// Each side crop's own pieces of the picture are hidden in both captures, and the pixel columns
// within 3 px of a side crop's edge are left out over the text: the crop's layer is drawn again
// when the moving layer inside it is hidden, and its first columns with it. The moving layer's
// mask ends at least 16 px before the text, so anything it painted under text would show across
// the text between the column's start and the crop's edge, 13 px or more.
type Area = { x: number; y: number; width: number; height: number };
export const paintOf = async (page: Page, area: Locator, covered: string[]) => {
  const box = (await area.boundingBox())!;
  const plain = await page.addStyleTag({
    content: ".scene-side > :not(.scene-motion) { visibility: hidden }",
  });
  const shown = await area.screenshot();
  const hide = await page.addStyleTag({ content: ".scene-motion { visibility: hidden }" });
  const hidden = await area.screenshot();
  await hide.evaluate((tag) => (tag as HTMLStyleElement).remove());
  await plain.evaluate((tag) => (tag as HTMLStyleElement).remove());
  const split = await area.evaluate((element) =>
    [...element.querySelectorAll(".scene-side")].flatMap((side) => {
      const { left, right } = side.getBoundingClientRect();
      return [left, right];
    }),
  );
  const edgeColumns = split.flatMap((x) => {
    const at = Math.round(x - box.x);
    return [-3, -2, -1, 0, 1, 2, 3].map((step) => at + step);
  });
  const under = await page.evaluate(
    (covered) =>
      covered
        .flatMap((selector) => [...document.querySelectorAll(selector)])
        .map((each) => each.getBoundingClientRect())
        .filter((each) => each.width > 0 && each.height > 0)
        .map((each) => ({ x: each.x, y: each.y, width: each.width, height: each.height })),
    covered,
  );
  const inside = (each: Area): Area => {
    const x = Math.max(0, Math.floor(each.x - box.x));
    const y = Math.max(0, Math.floor(each.y - box.y));
    return {
      x,
      y,
      width: Math.min(Math.ceil(box.width), Math.ceil(each.x - box.x + each.width)) - x,
      height: Math.min(Math.ceil(box.height), Math.ceil(each.y - box.y + each.height)) - y,
    };
  };
  const strip = Math.round(box.width * 0.15);
  const height = Math.floor(box.height) - 24;
  const regions = [
    { x: 12, y: 12, width: strip - 12, height },
    { x: Math.floor(box.width) - strip, y: 12, width: strip - 12, height },
    ...under.map(inside).filter((each) => each.width > 0 && each.height > 0),
  ];
  const counts = await page.evaluate(
    async ([shown, hidden, regions, edgeColumns]) => {
      const read = async (png: string) => {
        const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [a, b] = [await read(shown), await read(hidden)];
      return regions.map(({ x, y, width, height }, index) => {
        let count = 0;
        for (let row = y; row < y + height; row++)
          for (let column = x; column < x + width; column++) {
            if (index > 1 && edgeColumns.includes(column)) continue;
            const i = (row * a.width + column) * 4;
            if (
              Math.abs(a.data[i]! - b.data[i]!) >= 10 ||
              Math.abs(a.data[i + 1]! - b.data[i + 1]!) >= 10 ||
              Math.abs(a.data[i + 2]! - b.data[i + 2]!) >= 10
            )
              count++;
          }
        return count;
      });
    },
    [shown.toString("base64"), hidden.toString("base64"), regions, edgeColumns] as const,
  );
  return { left: counts[0]!, right: counts[1]!, under: counts.slice(2) };
};
/** Waits in the page for the layer the page is marked with to stand drawn in `frame`. */
export const standing = (page: Page, frame: string, effect: string, aura: string) =>
  page.waitForFunction(
    ([frame, effect, aura]) => {
      const root = document.documentElement.dataset;
      const element = document.querySelector(frame);
      return (
        root.sceneEffect === effect &&
        root.sceneAura === aura &&
        !!element?.querySelector(".scene-motion") &&
        element.getAnimations({ subtree: true }).length === 0
      );
    },
    [frame, effect, aura] as const,
  );
/** A gallery theme in use, chosen in Settings › Appearance, with the chat shown again. */
export const useTheme = async (page: Page, name: string) => {
  await appearance(page);
  const button = page.getByRole("button", { name: `Use ${name}`, exact: true });
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await escapeSettings(page);
};
export const atmosphere = (page: Page) => sheet(page).getByRole("combobox", { name: "Atmosphere" });

/**
 * Adjust open on gallery theme `name` in `mode`, on its Scene tab. The page's clock is installed
 * and paused before the page loads, so nothing of the page's own runs on a timer before a check:
 * light and weather are CSS animations and run on their own.
 */
export const adjustPaused = async (page: Page, name: string, mode: Theme = "dark") => {
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto(`/?${scene}&theme=${mode}`);
  await page.locator(".app").waitFor();
  await framesUntilDrawn(page);
  await useTheme(page, name);
  await framesUntilDrawn(page);
  await appearance(page);
  await adjust(page).click();
  await expect(sheet(page)).toBeVisible();
  await opened(sheet(page));
  await press(page, "Scene");
};
/**
 * The paused clock stepped a frame at a time until the chat's picture is drawn: it draws two
 * frames after the chat is shown.
 */
export const framesUntilDrawn = async (page: Page) => {
  const drawing = chat(page).locator(".chat-landscape > canvas");
  for (let step = 0; step < 60 && (await drawing.count()) === 0; step++)
    await page.clock.runFor(16);
  await expect(drawing).toBeAttached();
};
/** Waits until the chat's one frame has its light or weather running. */
export const ownMoving = (page: Page) =>
  page.waitForFunction(() => {
    const frames = document.querySelectorAll(".conversation .scene-frame");
    if (frames.length !== 1) return false;
    const animations = frames[0]!.getAnimations({ subtree: true });
    return (
      frames[0]!.getAttribute("data-moving") === "" &&
      animations.length > 0 &&
      animations.every((animation) => animation.playState === "running")
    );
  });
/** No layout and no light or weather marked, and nothing running in `where` or the chat. */
export const wholeAndStill = async (page: Page, where: Locator) => {
  for (const mark of ["data-scene-frame", "data-scene-alive", "data-scene-effect"])
    await expect(html(page)).not.toHaveAttribute(mark, /.*/);
  await expect(chat(page).locator(".scene-frame")).toBeHidden();
  expect(await animationCount(where)).toBe(0);
  expect(await animationCount(chat(page).locator(".chat-landscape"))).toBe(0);
};

/** Snow marked over the whole picture: no layout, and the picture drawn and unframed. */
export const wholeAndSnowing = async (page: Page) => {
  await expect(html(page)).toHaveAttribute("data-scene-alive", "");
  await expect(html(page)).toHaveAttribute("data-scene-effect", "snow");
  await expect(html(page)).toHaveAttribute("data-scene-motion", "slow");
  await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
  await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
};
/**
 * Ocean's copy saved by Adjust with only a typeface, in dark, with the chat shown again and its
 * whole picture drawn. The clock is paused before the page loads, and stepped only to draw.
 */
export const oceanCopy = async (page: Page) => {
  await adjustPaused(page, "Ocean");
  await press(page, "Interface");
  await choose(page, "Typeface", "Mono");
  await press(page, "Save copy");
  await expect(sheet(page)).toHaveCount(0);
  await escapeSettings(page);
  await framesUntilDrawn(page);
  const [record] = JSON.parse((await saved(page))!) as Record<string, unknown>[];
  expect(record).toMatchObject({ name: "Ocean copy", scene: "alpine" });
  expect(record).not.toHaveProperty("layout");
  expect(record!.alive).toEqual({ dark: { effect: "snow", aura: "none" } });
  await expect(html(page)).toHaveAttribute("data-palette", record!.id as string);
  await wholeAndSnowing(page);
  return { id: record!.id as string, frame: chat(page).locator(".scene-frame") };
};
/** A window of the app opened on what storage holds, its clock paused before it loads. */
export const windowPaused = async (page: Page, mode: Theme = "dark") => {
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
  await page.goto(`/?${scene}&theme=${mode}`);
  await page.locator(".app").waitFor();
  await framesUntilDrawn(page);
};
