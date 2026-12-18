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

/** `count` saved themes, Sky 1 to Sky {count}, in the page's storage before it starts. */
async function seeded(page: Page, count: number) {
  await page.addInitScript((count) => {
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
    const themes = Array.from({ length: count }, (_, i) => ({
      id: `custom-${String(i).padStart(16, "0")}`,
      name: `Sky ${i + 1}`,
      light: colors,
      dark: colors,
    }));
    if (localStorage.getItem("clawtrate.saved-themes") === null)
      localStorage.setItem("clawtrate.saved-themes", JSON.stringify(themes));
  }, count);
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

/**
 * The window going behind another (or hidden) and coming back, as the page sees it: its document
 * reports no keyboard focus (or hidden), then the event. Sent in the page, so nothing races (#3405).
 */
async function leaveWindow(page: Page, how: "behind" | "hidden") {
  await page.evaluate((how) => {
    if (how === "behind") {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      window.dispatchEvent(new Event("blur"));
    } else {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  }, how);
}
async function returnToWindow(page: Page, how: "behind" | "hidden") {
  await page.evaluate((how) => {
    if (how === "behind") {
      delete (document as { hasFocus?: unknown }).hasFocus;
      window.dispatchEvent(new Event("focus"));
    } else {
      delete (document as { visibilityState?: unknown }).visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    }
  }, how);
}

for (const how of ["behind", "hidden"] as const)
  test(`#3405: a notice waits while its window is ${how === "behind" ? "behind another" : "hidden"}, and starts its whole time again on return`, async ({
    page,
  }) => {
    await heldAppearance(page);
    const notice = await saved(page, "Harbour");
    await page.mouse.move(0, 0);
    await page.clock.runFor(NOTICE_MS - 500);
    await leaveWindow(page, how);
    await page.clock.runFor(NOTICE_MS * 4);
    await expect(notice).toBeVisible();
    await returnToWindow(page, how);
    await page.clock.runFor(NOTICE_MS - 100);
    await expect(notice).toBeVisible();
    await page.clock.runFor(100);
    await expect(notice).toHaveCount(0);
  });

test("#3405: with the keyboard on Undo, a pointer that comes and goes doesn't start the notice's time", async ({
  page,
}) => {
  await seeded(page, 3);
  const settings = await heldAppearance(page);
  await settings.getByRole("button", { name: "Options for Sky 2", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete theme", exact: true }).click();
  const notice = settings.locator(".ap-notice").filter({ hasText: "Removed Sky 2" });
  const undo = notice.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await page.clock.runFor(100);
  await undo.focus();
  await expect(undo).toBeFocused();
  await notice.hover();
  await page.mouse.move(0, 0);
  await page.clock.runFor(NOTICE_MS * 4);
  await expect(undo).toBeFocused();
  await expect(notice).toBeVisible();
  // The keyboard leaves too: now its whole time starts.
  await settings.getByRole("button", { name: "Options for Sky 3", exact: true }).focus();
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
  await seeded(page, 200);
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
  // The pointer that pressed Undo leaves the notice; the notice takes no keyboard.
  await page.mouse.move(0, 0);
  await page.clock.runFor(100);
  await expect(blocked.getByRole("button", { name: "Undo" })).not.toBeFocused();
  // An ordinary notice's time, and more, goes by: it is still there, with its Undo.
  await page.clock.runFor(NOTICE_MS * 2);
  await expect(blocked.getByRole("button", { name: "Undo" })).toBeVisible();
  // 100 ms of it went by above.
  await page.clock.runFor(REFUSED_NOTICE_MS - NOTICE_MS * 2 - 200);
  await expect(blocked).toBeVisible();
  await page.clock.runFor(100);
  await expect(blocked).toHaveCount(0);
});

/** The notices' place, a polite live region there before any notice is. */
const live = (page: Page) => settingsPage(page).locator('.ap-notices[aria-live="polite"]');

test("#3360: deleted from the keyboard, focus goes to the next theme and the notice's time starts at once", async ({
  page,
}) => {
  await seeded(page, 3);
  const settings = await heldAppearance(page);
  await expect(live(page)).toHaveCount(1);
  await expect(live(page)).toHaveText("");
  await settings.getByRole("button", { name: "Options for Sky 2", exact: true }).focus();
  await page.keyboard.press("Enter");
  const remove = page.getByRole("menuitem", { name: "Delete theme", exact: true });
  await remove.focus();
  await page.keyboard.press("Enter");
  await page.clock.runFor(100);
  await expect(
    settings.getByRole("button", { name: "Options for Sky 3", exact: true }),
  ).toBeFocused();
  // Said in the live region that was there before it, not by taking the keyboard.
  const notice = live(page).locator(".ap-notice").filter({ hasText: "Removed Sky 2" });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("button", { name: "Undo" })).not.toBeFocused();
  await page.clock.runFor(NOTICE_MS - 200);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
});

test("#3360: deleted with the mouse, the last theme's focus goes to the one before, and the notice goes at its time", async ({
  page,
}) => {
  await seeded(page, 3);
  const settings = await heldAppearance(page);
  // Saved themes only: Sky 3 is the last card.
  await settings.getByRole("button", { name: "Saved themes" }).click();
  await expect(settings.getByRole("button", { name: "Saved themes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await settings.getByRole("button", { name: "Options for Sky 3", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete theme", exact: true }).click();
  await page.clock.runFor(100);
  await expect(
    settings.getByRole("button", { name: "Options for Sky 2", exact: true }),
  ).toBeFocused();
  const notice = live(page).locator(".ap-notice").filter({ hasText: "Removed Sky 3" });
  await expect(notice).toBeVisible();
  // The pointer stays where it pressed, off the notice: its time runs.
  await page.clock.runFor(NOTICE_MS - 200);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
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
