// Leaving Settings gives focus back to what opened it (#3249): the gear when the gear opened it,
// otherwise what had focus when Cmd/Ctrl+, was pressed (the message field), and with nothing to
// return to, the chat's message field. The rail's Search never takes it unless it opened Settings.
// At phone width Escape steps back one level at a time, each to the row that opened it (#2849), and
// its last step out of Settings follows the same rule. Each step is checked once it has landed.
// The key opens Settings from the moment the sidebar is there (#4971).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const SIXTEEN = "scene=bots-16&bot=otto&task=agent:otto:disk-space&access=admin&panel=closed";

const SCENE = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

const gear = (page: Page) => page.locator(".rail-footer").getByRole("button", { name: "Settings" });
const composer = (page: Page) => page.locator(".composer-input");
const search = (page: Page) =>
  page.locator(".rail-top").getByRole("button", { name: "Search", exact: true });

/** Settings, once open and holding the keyboard. */
async function opened(page: Page) {
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  await expect
    .poll(() =>
      settings.evaluateAll((parts) => parts.some((part) => part.matches(":focus-within"))),
    )
    .toBe(true);
  return settings;
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`1440 ${theme}`, () => {
    test.use(
      contextFor(
        SIZES.find((size) => size.name === "1440")!,
        theme,
      ),
    );

    test("#3249: the gear, then Escape: focus is back on the gear, with its ring", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await gear(page).click();
      await opened(page);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(gear(page)).toBeFocused();
      // Reached from the keyboard: its ring shows.
      await expect.poll(() => gear(page).evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      await expect(search(page)).not.toBeFocused();
    });

    test("#3249: the gear, then Back to chats: focus is back on the gear", async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await gear(page).click();
      const settings = await opened(page);
      await settings.getByRole("button", { name: "Back to chats" }).click();
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(gear(page)).toBeFocused();
    });

    test("#3249: Cmd/Ctrl+, from the message field, then Escape: focus is back in it", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await composer(page).click();
      await expect(composer(page)).toBeFocused();
      await page.keyboard.press("ControlOrMeta+,");
      await opened(page);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(composer(page)).toBeFocused();
    });

    test("#3249: Cmd/Ctrl+, with nothing focused, then Escape: focus goes to the chat, not Search", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.keyboard.press("ControlOrMeta+,");
      await opened(page);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(composer(page)).toBeFocused();
      await expect(search(page)).not.toBeFocused();
    });

    test("#3249: a read-only chat with nothing focused: its heading takes focus, where it was read", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=read&panel=closed`, theme);
      await expect(page.getByTestId("transcript")).toBeVisible();
      await expect(composer(page)).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+,");
      await opened(page);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(page.locator(".conversation h1")).toBeFocused();
      // Focus came back without scrolling the chat away from its latest message.
      await expect(page.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
      await expect(search(page)).not.toBeFocused();
    });

    test("#3249: Search opens it with Cmd/Ctrl+,: Escape gives focus back to Search", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await search(page).focus();
      await page.keyboard.press("ControlOrMeta+,");
      await opened(page);
      await page.keyboard.press("Escape");
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(search(page)).toBeFocused();
    });
  });
}

test.describe("1440 dark, as the window starts", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "1440")!,
      "dark",
    ),
  );

  test("#4971: Cmd/Ctrl+, pressed as the sidebar appears opens Settings, with no bots yet", async ({
    page,
  }) => {
    // Pressed in the step that puts the sidebar on the page, before anything is painted.
    await page.addInitScript(() => {
      const pressed = new MutationObserver(() => {
        if (!document.querySelector(".rail")) return;
        pressed.disconnect();
        const key = { key: ",", code: "Comma", metaKey: true, bubbles: true, cancelable: true };
        document.body.dispatchEvent(new KeyboardEvent("keydown", key));
      });
      pressed.observe(document, { subtree: true, childList: true });
    });
    await openFixture(page, "scene=first-bot&access=admin&accounts=none");
    await opened(page);
  });
});

test.describe("phone dark", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
  );

  test("#3249: the gear, then Escape level by level: each to the row that opened it, then the gear", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    // The chat stands alone at phone width: back to the bots, where the gear is.
    await page.getByRole("button", { name: "Back to bots" }).click();
    await expect(gear(page)).toBeVisible();
    await gear(page).click();
    const settings = await opened(page);
    const heading = settings.locator("#b-section-title");
    const current = settings.locator(".b-nav-item[aria-current]").first();
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await expect(heading).toBeFocused();
    await settings.getByRole("button", { name: /^Credits and licenses/ }).click();
    await expect(heading).toHaveText("Credits and licenses");
    await expect(heading).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(heading).toHaveText("Advanced");
    await expect(settings.getByRole("button", { name: /^Credits and licenses/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(heading).toBeHidden();
    await expect(current).toHaveText("Advanced");
    await expect(current).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(gear(page)).toBeVisible();
    await expect(gear(page)).toBeFocused();
  });

  test("#3249: the bots' list with nothing focused, then Escape out: focus goes to the open task's row, not Search", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    await page.getByRole("button", { name: "Back to bots" }).click();
    const list = page.getByTestId("bot-list");
    await expect(list).toBeVisible();
    const row = list.locator('.task[aria-current="true"]');
    await expect(row).toHaveAccessibleName(/^Disk almost full/);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = await opened(page);
    await expect(settings.locator(".b-nav-item[aria-current]").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(list).toBeVisible();
    await expect(row).toBeFocused();
    await expect(search(page)).not.toBeFocused();
  });

  test("#3249: Cmd/Ctrl+, from the message field, then Escape out: focus is back in it", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    // The chat stands alone at phone width, its message field shown.
    await expect(composer(page)).toBeVisible();
    await composer(page).click();
    await expect(composer(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+,");
    const settings = await opened(page);
    // It opens on the list alone: one Escape steps out.
    await expect(settings.locator(".b-nav-item[aria-current]").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(composer(page)).toBeVisible();
    await expect(composer(page)).toBeFocused();
  });
});

test.describe("phone dark, a short window", () => {
  test.use({
    ...contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
    viewport: { width: 390, height: 640 },
  });

  test("#3249: the open task's row scrolled out of the list takes focus back in view", async ({
    page,
  }) => {
    await openFixture(page, SIXTEEN);
    await page.getByRole("button", { name: "Back to bots" }).click();
    const roster = page.locator(".rail-roster");
    await expect(roster).toBeVisible();
    const row = page.getByTestId("bot-list").locator('.task[aria-current="true"]');
    await expect(row).toBeAttached();
    // The list scrolled to its end, past the open task, and nothing focused.
    await roster.evaluate((list) => (list.scrollTop = list.scrollHeight));
    await expect.poll(() => roster.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const outside = async () => {
      const [list, at] = [await roster.boundingBox(), await row.boundingBox()];
      return at!.y + at!.height <= list!.y || at!.y >= list!.y + list!.height;
    };
    expect(await outside()).toBe(true);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = await opened(page);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect(row).toBeFocused();
    // Inside the list's box, whole: the keyboard is on a row the person can see.
    await expect
      .poll(async () => {
        const [list, at] = [await roster.boundingBox(), await row.boundingBox()];
        return at!.y >= list!.y && at!.y + at!.height <= list!.y + list!.height;
      })
      .toBe(true);
    await expect(search(page)).not.toBeFocused();
  });
});
