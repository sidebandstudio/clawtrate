// A saved theme with no picture of its own (#3557): its card and the top of Appearance show its own
// colours, never a picture guessed from its name, and with the Extended switch never touched the
// row reads Colors only and offers no Adjust. Themes with a picture are unchanged.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;
const WIDE = SIZES[0]!;
const PHONE = SIZES.find((size) => size.phone)!;
const toggle = (page: Page) => page.getByRole("switch", { name: "Extended theme" });
const adjust = (page: Page) => page.getByRole("button", { name: "Adjust", exact: true });
const panel = (page: Page) => page.getByTestId("theme-panel");

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(toggle(page)).toBeVisible();
  return settings;
}

const card = (settings: Locator, name: string) =>
  settings.getByRole("listitem").filter({ has: settings.page().getByText(name, { exact: true }) });

/** What a card draws: a scene's drawing (it marks its subject), its own colours, or nothing yet. */
async function cardShows(item: Locator) {
  const canvas = item.locator(".ap-postcard canvas");
  await expect(canvas).toHaveCount(1);
  return (await canvas.getAttribute("data-scene")) === null ? "colours" : "picture";
}

/** What the top of Appearance draws: the theme's picture, or the still light in its colours. */
async function topShows(page: Page) {
  const header = page.locator(".td-header");
  await expect(header.locator(":scope > canvas")).toHaveCount(1);
  if ((await header.locator(":scope > canvas.td-still").count()) === 1) return "colours";
  await expect(header.locator(":scope > canvas.ap-print")).toHaveAttribute("data-scene", /.+/);
  return "picture";
}

async function rowReads(page: Page, on: boolean, offersAdjust: boolean) {
  if (on) await expect(toggle(page)).toBeChecked();
  else await expect(toggle(page)).not.toBeChecked();
  await expect(toggle(page)).toHaveAccessibleDescription(
    on ? "Wallpaper, chat and sidebars" : "Colors only",
  );
  await expect(adjust(page)).toHaveCount(offersAdjust ? 1 : 0);
}

async function duplicate(page: Page, settings: Locator, name: string) {
  await settings.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-palette", name.toLowerCase());
}

/**
 * A colors-only copy of a gallery theme, saved as it opens or under `rename`, as Customize a copy
 * kept one before #3568: its name and colours only, in the list and in its settings backup. Since
 * #3568 a new Customize copy keeps the picture, so the copy is made and then put back to that
 * record, and the page is opened again on it, Appearance shown.
 */
async function customize(page: Page, settings: Locator, name: string, rename?: string) {
  await settings.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Customize a copy" }).click();
  const field = panel(page).getByRole("textbox", { name: "Theme name" });
  await expect(field).toHaveValue(`${name} copy`);
  if (rename) await field.fill(rename);
  await panel(page).getByRole("button", { name: "Save theme", exact: true }).click();
  await expect(panel(page)).toHaveCount(0);
  const copy = rename ?? `${name} copy`;
  await page.evaluate((copy) => {
    const saved = JSON.parse(localStorage.getItem("clawtrate.saved-themes")!) as {
      id: string;
      name: string;
    }[];
    const id = saved.find((each) => each.name === copy)!.id;
    for (const key of ["clawtrate.saved-themes", "clawtrate.theme-settings"]) {
      const list = JSON.parse(localStorage.getItem(key) ?? "[]") as Record<string, unknown>[];
      const kept = list.map((each) => {
        if (each.id !== id) return each;
        const { scene: _scene, look: _look, alive: _alive, ...rest } = each;
        return rest;
      });
      localStorage.setItem(key, JSON.stringify(kept));
    }
  }, copy);
  await page.reload();
  await page.locator(".app").waitFor();
  await appearance(page);
  return copy;
}

test.describe("at 1440, dark", () => {
  test.use(contextFor(WIDE));

  test("#3557: Clawtrate's Duplicate shows its colours on its card and at the top, reads Colors only and offers no Adjust, after a reload and in a second window", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    let settings = await appearance(page);
    await rowReads(page, false, false);
    expect(await topShows(page)).toBe("picture");
    await duplicate(page, settings, "Clawtrate");
    const copy = card(settings, "Clawtrate copy");
    expect(await cardShows(copy)).toBe("colours");
    expect(await cardShows(card(settings, "Clawtrate"))).toBe("picture");
    expect(await topShows(page)).toBe("colours");
    await rowReads(page, false, false);
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBeNull();

    await page.reload();
    await page.locator(".app").waitFor();
    settings = await appearance(page);
    expect(await cardShows(card(settings, "Clawtrate copy"))).toBe("colours");
    expect(await topShows(page)).toBe("colours");
    await rowReads(page, false, false);

    const other = await page.context().newPage();
    await openFixture(other, SCENE);
    const there = await appearance(other);
    expect(await cardShows(card(there, "Clawtrate copy"))).toBe("colours");
    expect(await topShows(other)).toBe("colours");
    await rowReads(other, false, false);
    await other.close();
  });

  test("#3557: copies of Ocean and Iris, whose names once drew a harbor and a city, both show their own colours; the originals keep their pictures", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    for (const name of ["Ocean", "Iris"]) {
      const copy = await customize(page, settings, name);
      expect(await cardShows(card(settings, copy))).toBe("colours");
      expect(await cardShows(card(settings, name))).toBe("picture");
      expect(await topShows(page)).toBe("colours");
      await rowReads(page, false, false);
    }
    // The other copy, not in use, keeps its colours too.
    expect(await cardShows(card(settings, "Ocean copy"))).toBe("colours");
  });

  test("#3557: a gallery theme and its Duplicate, with the switch never touched, keep their picture and Adjust", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await rowReads(page, true, true);
    expect(await topShows(page)).toBe("picture");
    await duplicate(page, settings, "Ocean");
    expect(await cardShows(card(settings, "Ocean copy"))).toBe("picture");
    expect(await topShows(page)).toBe("picture");
    await rowReads(page, true, true);
    await expect(page.locator(".chat-landscape")).toHaveCount(1);
  });

  test("#3557: turning Extended on for a colors-only copy is not blocked, keeps the chat plain, and is kept and followed by a second window", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await customize(page, settings, "Ocean");
    await rowReads(page, false, false);
    await toggle(page).click();
    await rowReads(page, true, false);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await topShows(page)).toBe("colours");
    expect(await cardShows(card(settings, "Ocean copy"))).toBe("colours");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBe("on");
    // There is still no picture: the chat stays plain, with no interface look.
    await expect(page.locator(".chat-landscape")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-look-font", /.+/);

    const other = await page.context().newPage();
    await openFixture(other, SCENE);
    await appearance(other);
    await rowReads(other, true, false);
    // Off in the second window is followed here.
    await toggle(other).click();
    await rowReads(other, false, false);
    await rowReads(page, false, false);
    await other.close();
  });

  test("#3557: switching between a pictured theme and a colors-only one follows the theme while the switch is untouched, and a choice once made stays", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await customize(page, settings, "Ocean");
    const use = (name: string) =>
      settings.getByRole("button", { name: `Use ${name}`, exact: true }).click();
    for (const [name, on] of [
      ["Ocean", true],
      ["Ocean copy", false],
      ["Ocean", true],
    ] as const) {
      await use(name);
      await rowReads(page, on, on);
    }
    await toggle(page).click();
    for (const name of ["Ocean copy", "Ocean", "Ocean copy"]) {
      await use(name);
      await rowReads(page, false, false);
    }
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBe("off");
  });
});

test.describe("at 390, dark", () => {
  test.use(contextFor(PHONE));

  test("#3557: the longest name on a colors-only copy keeps its colours on its card and at the top, with no sideways scroll", async ({
    page,
  }) => {
    const longest = "Ocean at the far end of the harbor, after dark 1";
    expect([...longest].length).toBe(48);
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await customize(page, settings, "Ocean", longest);
    const item = card(settings, longest);
    await item.scrollIntoViewIfNeeded();
    expect(await cardShows(item)).toBe("colours");
    await page.locator(".td-header").scrollIntoViewIfNeeded();
    expect(await topShows(page)).toBe("colours");
    await rowReads(page, false, false);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
});
