// Settings › Appearance's notice (#3360): an ordinary one goes after its time, holds while hovered
// and starts its time again when left; a refused Undo's notice goes too, after its longer time; and
// in light the import box is a white field. Every wait is on the page's held clock.
import { test, type Page } from "@playwright/test";
import { NOTICE_MS, REFUSED_NOTICE_MS } from "../packages/ui/src/appearance/notice-time.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;

test.use(contextFor(WIDE, "dark"));

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

/** The page's clock held, then Appearance open. */
async function heldAppearance(page: Page, scene = SCENE) {
  await page.clock.install({ time: NOW });
  await openFixture(page, scene);
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  return appearance(page);
}

/** Saves a theme from Add theme: the notice says so. */
async function saved(page: Page, name: string) {
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByRole("dialog", { name: "Add theme" });
  await dialog.getByRole("textbox", { name: "Theme name" }).fill(name);
  await dialog.getByRole("button", { name: "Save theme" }).click();
  await expect(dialog).toHaveCount(0);
  const notice = settings.locator(".ap-notice").filter({ hasText: `Saved ${name}` });
  await expect(notice).toBeVisible();
  return notice;
}

test("#3360: a notice goes after its time, not before", async ({ page }) => {
  await heldAppearance(page);
  const notice = await saved(page, "Harbour");
  await page.mouse.move(0, 0);
  await page.clock.runFor(NOTICE_MS - 100);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
});

test("#3360: hovered, a notice stays; left, its whole time starts again", async ({ page }) => {
  await heldAppearance(page);
  const notice = await saved(page, "Harbour");
  await page.clock.runFor(NOTICE_MS - 500);
  await notice.hover();
  await page.clock.runFor(NOTICE_MS * 4);
  await expect(notice).toBeVisible();
  await page.mouse.move(0, 0);
  await page.clock.runFor(NOTICE_MS - 100);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
});

test("#3360: a refused Undo's notice outlasts an ordinary one, then goes by itself", async ({
  page,
}) => {
  // 200 saved themes, the most kept: bringing one back once another window filled the gap is refused.
  await page.addInitScript(() => {
    const colors = {
      background: "#0b1220",
      sidebar: "#101828",
      text: "#f2ede1",
      accent: "#d4a84b",
      messages: "#26334d",
      secondary: "#7d93c7",
      raised: "#101828",
      muted: "#aaaaaa",
      warning: "#ffcc00",
      error: "#ff4455",
    };
    const themes = Array.from({ length: 200 }, (_, i) => ({
      id: `custom-${String(i).padStart(16, "0")}`,
      name: `Sky ${i + 1}`,
      light: colors,
      dark: colors,
    }));
    if (localStorage.getItem("clawtrate.saved-themes") === null)
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify(themes));
  });
  const settings = await heldAppearance(page);
  const count = settings.getByRole("button", { name: "Saved themes" });
  await expect(count).toHaveText("200 saved");
  const act = async (where: Page, name: string, action: string) => {
    await where.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
    await where.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await act(page, "Sky 1", "Delete theme");
  await expect(count).toHaveText("199 saved");
  const other = await page.context().newPage();
  await openFixture(other, SCENE);
  await appearance(other);
  await act(other, "Sky 2", "Duplicate");
  await expect(count).toHaveText("200 saved");
  await other.close();
  await settings.locator(".ap-notice").getByRole("button", { name: "Undo" }).click();
  const blocked = settings.locator(".ap-notice").filter({ hasText: "Couldn't bring back Sky 1" });
  await expect(blocked.getByRole("button", { name: "Undo" })).toBeVisible();
  // It puts the keyboard on its Undo a frame later, which holds it: the keyboard moves on to a card.
  await page.clock.runFor(100);
  await expect(blocked.getByRole("button", { name: "Undo" })).toBeFocused();
  await page.mouse.move(0, 0);
  const away = settings.getByRole("button", { name: "Options for Sky 3", exact: true });
  await away.focus();
  await expect(away).toBeFocused();
  // An ordinary notice's time, and more, goes by: it is still there, with its Undo.
  await page.clock.runFor(NOTICE_MS * 2);
  await expect(blocked.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.clock.runFor(REFUSED_NOTICE_MS - NOTICE_MS * 2 - 100);
  await expect(blocked).toBeVisible();
  await page.clock.runFor(100);
  await expect(blocked).toHaveCount(0);
});

/** The import box's colour and the page's ground, in Add theme's Import JSON. */
async function importBox(page: Page, pick: string | null) {
  const settings = await appearance(page);
  if (pick) {
    await settings.getByRole("button", { name: `Use ${pick}`, exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.palette))
      .toBe(pick.toLowerCase());
  }
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByRole("dialog", { name: "Add theme" });
  await dialog.getByRole("button", { name: "Import JSON" }).click();
  const box = dialog.getByRole("textbox", { name: "Theme JSON" });
  await expect(box).toBeVisible();
  return box.evaluate((el) => {
    const ground = document.createElement("div");
    ground.style.background = "var(--bg)";
    document.body.append(ground);
    const bg = getComputedStyle(ground).backgroundColor;
    ground.remove();
    return { box: getComputedStyle(el).backgroundColor, bg };
  });
}

for (const pick of [null, "Solstice"])
  test(`#3360: in light the import box is plain white${pick ? `, on ${pick}'s tinted ground too` : ""}`, async ({
    page,
  }) => {
    await openFixture(page, SCENE, "light");
    const { box, bg } = await importBox(page, pick);
    expect(box).toBe("rgb(255, 255, 255)");
    if (pick) expect(bg).not.toBe("rgb(255, 255, 255)");
  });

test("#3360: in dark the import box keeps the page's ground", async ({ page }) => {
  await openFixture(page, SCENE, "dark");
  const { box, bg } = await importBox(page, null);
  expect(box).toBe(bg);
});
