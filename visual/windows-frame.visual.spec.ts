// The Windows app's frame: no system title bar, Windows' caption buttons over the title row's right
// end in the row's colours, the brand that opens the window's menu at its start, and nothing the
// page lays over the window under those buttons or over that row. The fixture stands in for the buttons with the room
// env(titlebar-area-*) leaves for them.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  showList,
  SIZES,
  THEMES,
  type Size,
} from "./fixture.ts";

const DESKTOP = SIZES.find((s) => s.name === "1440")!;
const PHONE = SIZES.find((s) => s.phone)!;
/** Windows' caption buttons at the window's top right, in DIP, as Chromium reports them. */
const CAPTION = { width: 137, height: 40 };
const CHAT = `scene=main&${OTTO_DISK}&panel=closed`;

const onWindows = (query: string, zoom = 1) => `${query}&host=windows&zoom=${zoom}`;
/** A window of `size` in DIP, at `zoom`: the page sees it that much smaller in CSS px. */
const zoomed = (size: Size, zoom: number) =>
  contextFor({ ...size, width: size.width / zoom, height: size.height / zoom });

// The frame comes from the host. Keyboard shortcuts also read the browser's platform.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
  });
});

const bar = (page: Page) => page.getByTestId("titlebar");
/** The brand, which opens the window's menu on Windows: "Clawtrate", or "Clawtrate Beta". */
const menuBrand = (page: Page) => bar(page).getByRole("button", { name: /^Clawtrate\b/ });
const updateButton = (page: Page) => page.locator(".update-button:visible");
const card = (page: Page) => page.getByRole("button", { name: /Open the gateway menu\.$/ });
const asked = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { windowMenus: { x: number; y: number; keyboard: boolean }[] }
    ).windowMenus.map((at) => ({ ...at })),
  );

/**
 * What a press reaches under the caption buttons: each whole CSS px there, as hit testing sees it.
 * They stand at the right, or at the left in a window laid out right to left.
 */
const underCaption = (page: Page, zoom: number, side: "left" | "right" = "right") =>
  page.evaluate(
    ({ width, height, side }) => {
      const found = new Set<string>();
      const from = side === "right" ? Math.ceil(innerWidth - width) : 0;
      const to = side === "right" ? innerWidth : Math.ceil(width);
      for (let x = from; x < to; x++)
        for (let y = 0; y < Math.floor(height); y++) {
          const hit = document
            .elementFromPoint(x, y)
            ?.closest(
              'a[href], button, input, select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])',
            );
          if (hit) found.add(hit.getAttribute("aria-label") ?? hit.textContent!.trim());
        }
      return [...found];
    },
    { width: CAPTION.width / zoom, height: CAPTION.height / zoom, side },
  );

/** What is laid over the window and reaches up into the title row, a dialog's backdrop included. */
const overRow = (page: Page) =>
  page.evaluate(() => {
    const bottom = document.querySelector(".titlebar")!.getBoundingClientRect().bottom - 0.5;
    const found: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      "dialog:modal, .b-settings-page, .app > .settings-layer, .drawer-scrim, .sheet-scrim, .desktop-picture[data-full='true'], .restarting",
    )) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && box.top < bottom) found.push(el.classList[0]!);
      if (el.matches(":modal") && parseFloat(getComputedStyle(el, "::backdrop").top) < bottom)
        found.push(`${el.classList[0]}::backdrop`);
    }
    return found;
  });

/** The shown elements that start a drag band: they drag, their parent doesn't. */
const bands = (page: Page) =>
  page.evaluate(() => {
    const drags = (el: Element) =>
      getComputedStyle(el).getPropertyValue("-webkit-app-region") === "drag";
    return [...document.querySelectorAll("body *")]
      .filter((el) => drags(el) && !drags(el.parentElement!) && el.getClientRects().length > 0)
      .map((el) => el.classList[0]);
  });

/** The colour the page names for the caption buttons, and the row's own fill. */
const captionColour = (page: Page) =>
  page.evaluate(() => ({
    named: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content,
    row: getComputedStyle(document.querySelector(".titlebar")!).backgroundColor,
  }));

for (const size of [DESKTOP, PHONE])
  for (const theme of THEMES)
    test.describe(`Windows ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-523: on Windows the title row starts with the brand, which opens the window's menu, and stops short of the caption buttons", async ({
        page,
      }) => {
        await openFixture(page, onWindows(`${CHAT}&updates=ready&buildTrack=nightly`), theme);
        await showList(page);
        await expect(bar(page)).toHaveCSS("-webkit-app-region", "drag");
        await expect(bar(page)).toHaveCSS("height", "40px");
        await expect(bar(page)).toHaveCSS("padding-right", `${CAPTION.width + 12}px`);
        if (size.phone) {
          // One pane: the row is left to the caption buttons. The brand, which opens the menu
          // there, and the update button lead the rail.
          await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
          await expect(page.locator(".rail-top > .brand")).toBeVisible();
          await expect(page.locator(".rail-top > .brand")).toHaveAttribute("aria-haspopup", "menu");
        } else {
          await expect(menuBrand(page)).toHaveAttribute("aria-haspopup", "menu");
          await expect(bar(page).getByTestId("brand")).toBeVisible();
          await expect(bar(page).locator(".update-button")).toBeVisible();
        }
        expect(await underCaption(page, 1)).toEqual([]);
        // The caption buttons are drawn in the row's own fill.
        const colour = await captionColour(page);
        expect(colour.named).toBe(colour.row);
        await settle(page);
        await expect(page).toHaveScreenshot(`windows-frame/window-${size.name}-${theme}.png`);
      });

      test("F-523: on Windows the first launch keeps the title row, empty, for the caption buttons", async ({
        page,
      }) => {
        // Before its engine answers, the app shows the connection screen under the row.
        await openFixture(page, onWindows("scene=connecting&engine=on"), theme);
        await expect(bar(page)).toBeVisible();
        await expect(bar(page).getByRole("button")).toHaveCount(0);
        // The row drags the window in place of the welcome screen's own band.
        expect(await bands(page)).toEqual(["titlebar"]);
        expect(await underCaption(page, 1)).toEqual([]);
        await settle(page);
        await expect(page).toHaveScreenshot(`windows-frame/connect-${size.name}-${theme}.png`);
      });
    });

test.describe("Windows window menu", () => {
  test.use(contextFor(DESKTOP, "dark"));

  test("F-523: the brand opens the window's menu under itself", async ({ page }) => {
    await openFixture(page, onWindows(CHAT));
    await menuBrand(page).click();
    const box = (await menuBrand(page).boundingBox())!;
    expect(await asked(page)).toEqual([{ x: box.x, y: box.y + box.height, keyboard: false }]);
    // Enter on the brand is a press with no pointer: the menu opens on its first item.
    await menuBrand(page).focus();
    await page.keyboard.press("Enter");
    expect((await asked(page)).map((at) => at.keyboard)).toEqual([false, true]);
  });

  test("F-523: with the brand focused, Alt+Space stays with Windows in either release order", async ({
    page,
  }) => {
    await openFixture(page, onWindows(CHAT));
    const button = menuBrand(page);
    await button.focus();
    await page.keyboard.press("Alt+Space");
    await page.keyboard.down("Alt");
    await page.keyboard.down("Space");
    await page.keyboard.up("Alt");
    await page.keyboard.up("Space");
    await expect(button).toBeFocused();
    expect(await asked(page)).toEqual([]);

    await page.keyboard.press("Space");
    expect(await asked(page)).toEqual([{ x: 6, y: 36, keyboard: true }]);
  });

  test("F-523: a click while Space is still down after Alt+Space opens the menu once", async ({
    page,
  }) => {
    await openFixture(page, onWindows(CHAT));
    const button = menuBrand(page);
    await button.focus();
    await page.keyboard.down("Alt");
    await page.keyboard.down("Space");
    await page.keyboard.up("Alt");
    await button.evaluate((el: HTMLButtonElement) => el.click());
    expect(await asked(page)).toEqual([{ x: 6, y: 36, keyboard: true }]);
    await page.keyboard.up("Space");
    expect(await asked(page)).toHaveLength(1);
  });

  test("F-523: F10, and Alt pressed and let go alone, open the window's menu", async ({ page }) => {
    await openFixture(page, onWindows(CHAT));
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    expect(await asked(page)).toEqual([
      { x: 6, y: 36, keyboard: true },
      { x: 6, y: 36, keyboard: true },
    ]);
    // Alt that was part of a shortcut, or held through a press, Shift+F10 (the context menu) and
    // Ctrl+Alt open nothing.
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await page.keyboard.down("Alt");
    await page.mouse.click(700, 400);
    await page.keyboard.up("Alt");
    await page.keyboard.press("Shift+F10");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Alt");
    expect(await asked(page)).toHaveLength(2);
  });

  test("F-523: F10 and Alt open the window's menu once from an expanded page, which keeps its keys", async ({
    page,
  }) => {
    await openFixture(page, onWindows(`scene=page-study&${OTTO_DISK}&access=admin&panel=closed`));
    const sheet = page.getByTestId("interactive-page");
    await sheet.getByRole("button", { name: "Expand page" }).click();
    await expect(sheet.locator("dialog:modal")).toBeVisible();
    const close = sheet.getByRole("button", { name: "Close expanded page" });
    await expect(close).toBeFocused();
    const under = { x: 6, y: 36, keyboard: true };
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    expect(await asked(page)).toEqual([under, under]);
    // The dialog stops each key it gets itself from going further: the window takes these first.
    const dialog = sheet.locator("dialog:modal");
    await dialog.focus();
    await expect(dialog).toBeFocused();
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    expect(await asked(page)).toEqual([under, under, under, under]);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await page.keyboard.press("Shift+F10");
    await page.keyboard.press("Control+Alt");
    expect(await asked(page)).toHaveLength(4);
    // The keyboard stays where it was, and the dialog still closes on Escape.
    await expect(dialog).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet.locator("dialog:modal")).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Expand page" })).toBeFocused();
    expect(await asked(page)).toHaveLength(4);
  });

  test("#312: where the title row shows no brand, F10 and Alt open the window's menu at its foot", async ({
    page,
  }) => {
    // The connection screen's row has no brand. The window opens the menu at the row's start, as
    // it does before the page has started.
    await openFixture(page, onWindows("scene=connecting&engine=on"));
    await expect(page.locator(".window-menu")).toHaveCount(0);
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    const foot = { x: 0, y: CAPTION.height, keyboard: true };
    expect(await asked(page)).toEqual([foot, foot]);
  });

  test("#312: in one pane the rail's brand opens the Windows menu, and F10 still opens it at the row's foot", async ({
    page,
  }) => {
    // A 900 x 600 window at 150%: one pane, with the brand in the rail and none in the title row.
    const zoom = 1.5;
    await page.setViewportSize({ width: 900 / zoom, height: 600 / zoom });
    await openFixture(page, onWindows(CHAT, zoom));
    await showList(page);
    await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
    const rail = page.locator(".rail-top > .brand");
    await expect(rail).toBeVisible();
    // One target at a time: the row's brand is not shown, so it takes no press or focus.
    await expect(page.locator(".window-menu:visible")).toHaveCount(1);
    await expect(rail).toHaveAttribute("aria-haspopup", "menu");
    await expect(rail).toHaveCSS("-webkit-app-region", "no-drag");
    await rail.click();
    const box = (await rail.boundingBox())!;
    expect(await asked(page)).toEqual([{ x: box.x, y: box.y + box.height, keyboard: false }]);
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    const foot = { x: 0, y: CAPTION.height / zoom, keyboard: true };
    expect((await asked(page)).slice(1)).toEqual([foot, foot]);
  });

  test("F-523: on the Mac and in a browser the brand opens no menu", async ({ page }) => {
    for (const host of ["mac", "web"]) {
      await openFixture(page, `${CHAT}&host=${host}`);
      await expect(page.getByTestId("transcript")).toBeVisible();
      await expect(page.locator("button.brand, .window-menu")).toHaveCount(0);
      await page.keyboard.press("F10");
      await page.keyboard.press("Alt");
      expect(await asked(page)).toEqual([]);
    }
  });
});

const OVERLAYS: [string, string, (page: Page) => Promise<void>][] = [
  ["the conversation", CHAT, async () => {}],
  [
    "Settings",
    CHAT,
    async (page) => {
      await page.keyboard.press("Control+,");
      await expect(settingsPage(page).first()).toBeVisible();
    },
  ],
  [
    "Settings on the first launch",
    "scene=connecting&engine=on",
    async (page) => {
      await page.keyboard.press("Control+,");
      await expect(settingsPage(page).first()).toBeVisible();
    },
  ],
  [
    "the gateway's rename dialog",
    "gateway=on&scene=main",
    async (page) => {
      await showList(page);
      await card(page).click();
      await page.getByRole("menuitem", { name: "Name this gateway…" }).click();
      await expect(page.getByRole("dialog", { name: "Name this gateway" })).toBeVisible();
    },
  ],
  [
    "the restart confirmation",
    `gateway=on&scene=stopped-not-sent&${OTTO_DISK}&updates=ready`,
    async (page) => {
      await showList(page);
      await updateButton(page).click();
      await page
        .locator('[data-testid="update-panel"]:popover-open')
        .getByRole("button", { name: "Restart", exact: true })
        .click();
      await expect(page.getByRole("alertdialog", { name: "Restart to update?" })).toBeVisible();
    },
  ],
  [
    "search",
    CHAT,
    async (page) => {
      await page.keyboard.press("Control+K");
      await expect(page.locator(".search-layer")).toBeVisible();
    },
  ],
  [
    "the keyboard shortcuts",
    CHAT,
    async (page) => {
      await page.keyboard.press("Control+/");
      await expect(page.locator(".shortcuts")).toBeVisible();
    },
  ],
  [
    "the Work drawer",
    `scene=main&${OTTO_DISK}&panel=open`,
    async (page) => {
      await expect(page.locator(".work-panel")).toBeVisible();
    },
  ],
  [
    "Work in the whole window",
    `scene=artifact-pane&${OTTO_DISK}&panel=closed`,
    async (page) => {
      await page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("reviews-draft.pdf", { exact: true }) })
        .locator(".bot-file-open")
        .click();
      await page
        .getByTestId("artifact-reader")
        .getByRole("button", { name: "Show in the whole window" })
        .click();
      await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    },
  ],
  [
    "Restarting",
    "scene=main&updates=preparing",
    async (page) => {
      await expect(page.locator(".restarting")).toBeVisible();
    },
  ],
];

// A 1440 × 900 window at 100% and at 200%, and a 390 px wide one at 100%.
for (const [size, zoom] of [
  [DESKTOP, 1],
  [DESKTOP, 2],
  [PHONE, 1],
] as const)
  test.describe(`Windows ${size.name} at ${zoom * 100}%`, () => {
    test.use(zoomed(size, zoom));

    for (const [what, query, open] of OVERLAYS)
      test(`F-524: on Windows ${what} leaves the caption buttons and the title row clear`, async ({
        page,
      }) => {
        await openFixture(page, onWindows(query, zoom));
        await open(page);
        await settle(page);
        expect(await underCaption(page, zoom)).toEqual([]);
        expect(await overRow(page)).toEqual([]);
      });
  });

test.describe("Windows title row at other zooms", () => {
  for (const zoom of [0.75, 2])
    test.describe(`${zoom * 100}%`, () => {
      test.use(zoomed(DESKTOP, zoom));

      test(`F-523: on Windows at ${zoom * 100}% the row fits the caption buttons and keeps its rings inside`, async ({
        page,
      }) => {
        await openFixture(page, onWindows(`${CHAT}&updates=ready&buildTrack=nightly`, zoom));
        // As tall as the buttons, 40 DIP, and never less than 24 px.
        const height = Math.max(CAPTION.height / zoom, 24);
        expect((await bar(page).boundingBox())!.height).toBeCloseTo(height, 1);
        for (const control of [menuBrand(page), bar(page).locator(".update-button")]) {
          const box = (await control.boundingBox())!;
          // The 2 px ring sits 2 px out: 4 px inside the row at the top and the foot.
          expect(box.y).toBeGreaterThanOrEqual(4 - 0.01);
          expect(box.y + box.height).toBeLessThanOrEqual(height - 4 + 0.01);
        }
        expect(await underCaption(page, zoom)).toEqual([]);
      });
    });

  test.describe("full screen", () => {
    test.use(contextFor(DESKTOP, "dark"));
    test("F-523: on Windows in full screen, with no caption buttons, the row runs to its end", async ({
      page,
    }) => {
      // Windows still gives the buttons' place in full screen, and the fixture keeps it there.
      await openFixture(page, `${onWindows(CHAT)}&fullScreen=true`);
      await expect(bar(page)).toHaveCSS("height", "40px");
      await expect(bar(page)).toHaveCSS("padding-right", "12px");
      await expect(bar(page)).toHaveCSS("padding-left", "12px");
      // Leaving gives the buttons their room back, and entering again takes it away.
      const fullScreen = (full: boolean) =>
        page.evaluate(
          (full) =>
            (window as unknown as { windowFullScreen(full: boolean): void }).windowFullScreen(full),
          full,
        );
      await fullScreen(false);
      await expect(bar(page)).toHaveCSS("padding-right", `${CAPTION.width + 12}px`);
      expect(await underCaption(page, 1)).toEqual([]);
      await fullScreen(true);
      await expect(bar(page)).toHaveCSS("padding-right", "12px");
      // With the buttons' place at the left, the row starts at the window's edge too.
      await openFixture(page, `${onWindows(CHAT)}&caption=left&fullScreen=true`);
      await expect(bar(page)).toHaveCSS("padding-left", "12px");
      await expect(bar(page)).toHaveCSS("padding-right", "12px");
    });
  });
});

// A window laid out right to left, as Windows lays one out in Arabic or Hebrew, has the caption
// buttons at its left: the row starts after them and keeps no room at its right end.
for (const [size, zoom] of [
  [DESKTOP, 1],
  [DESKTOP, 2],
  [PHONE, 1],
] as const)
  test.describe(`Windows ${size.name} at ${zoom * 100}% with the caption buttons at the left`, () => {
    test.use(zoomed(size, zoom));

    test("F-523: on Windows with the caption buttons at the left, the row starts after them", async ({
      page,
    }) => {
      await openFixture(
        page,
        `${onWindows(`${CHAT}&updates=ready&buildTrack=nightly`, zoom)}&caption=left`,
      );
      expect(await underCaption(page, zoom, "left")).toEqual([]);
      await expect(bar(page)).toHaveCSS("padding-right", "12px");
      if (size.phone) {
        // One pane: no brand in the row, so F10 opens the menu at the row's foot.
        await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
        await page.keyboard.press("F10");
        expect(await asked(page)).toEqual([{ x: 0, y: CAPTION.height / zoom, keyboard: true }]);
        return;
      }
      const box = (await menuBrand(page).boundingBox())!;
      // The brand's focus padding is 6 px, inside the row's 12.
      expect(box.x).toBeCloseTo(CAPTION.width / zoom + 6, 1);
      // The menu opens under the brand there, from a press and from F10.
      await menuBrand(page).click();
      await page.keyboard.press("F10");
      expect(await asked(page)).toEqual([
        { x: box.x, y: box.y + box.height, keyboard: false },
        { x: box.x, y: box.y + box.height, keyboard: true },
      ]);
    });
  });

test.describe("Windows caption colours", () => {
  test.use(contextFor(DESKTOP, "dark"));

  test("F-523: on Windows the caption buttons follow the theme as it changes", async ({ page }) => {
    await openFixture(page, onWindows(CHAT));
    expect(await captionColour(page)).toEqual({ named: "rgb(11, 12, 13)", row: "rgb(11, 12, 13)" });
    await page.keyboard.press("Control+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await settings
      .getByRole("radiogroup", { name: "Appearance" })
      .getByRole("radio", { name: "Light" })
      .click();
    await expect
      .poll(() => captionColour(page))
      .toEqual({
        named: "rgb(246, 246, 245)",
        row: "rgb(246, 246, 245)",
      });
    // A theme of the same appearance changes only the colours painted on the root.
    await settings.getByRole("button", { name: "Use Solstice", exact: true }).click();
    await expect
      .poll(async () => {
        const { named, row } = await captionColour(page);
        return named === row && row !== "rgb(246, 246, 245)";
      })
      .toBe(true);
  });
});
