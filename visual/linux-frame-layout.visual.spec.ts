// The Linux app's frame, as on Windows (windows-frame.visual.spec.ts): no system title bar or menu
// bar, the caption buttons Electron draws over one end of the title row in the row's colours, and
// the brand, F10 or Alt to open the window's menu. The fixture stands in for the buttons with the
// room env(titlebar-area-*) leaves for them: 113 DIP at the right, or at the left where a desktop
// puts them there. In full screen Linux gives them no place at all.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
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
/** The minimize, maximize and close buttons at the window's top right, in DIP, under Xvfb. */
const CAPTION = { width: 113, height: 40 };
const CHAT = `scene=main&${OTTO_DISK}&panel=closed`;

const onLinux = (query: string, zoom = 1) => `${query}&host=linux&zoom=${zoom}`;
/** A window of `size` in DIP, at `zoom`: the page sees it that much smaller in CSS px. */
const zoomed = (size: Size, zoom: number) =>
  contextFor({ ...size, width: size.width / zoom, height: size.height / zoom });

// The frame comes from the host. Keyboard shortcuts also read the browser's platform.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Linux x86_64" });
  });
});

const bar = (page: Page) => page.getByTestId("titlebar");
/** The brand, which opens the window's menu: "Clawtrate", or "Clawtrate Beta". */
const menuBrand = (page: Page) => bar(page).getByRole("button", { name: /^Clawtrate\b/ });
const asked = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { windowMenus: { x: number; y: number; keyboard: boolean }[] }
    ).windowMenus.map((at) => ({ ...at })),
  );
const fullScreen = (page: Page, full: boolean) =>
  page.evaluate(
    (full) =>
      (window as unknown as { windowFullScreen(full: boolean): void }).windowFullScreen(full),
    full,
  );

/** What a press reaches under the caption buttons: each whole CSS px there, as hit testing sees it. */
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

/** The colour the page names for the caption buttons, and the row's own fill. */
const captionColour = (page: Page) =>
  page.evaluate(() => ({
    named: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content,
    row: getComputedStyle(document.querySelector(".titlebar")!).backgroundColor,
  }));

for (const size of [DESKTOP, PHONE])
  for (const theme of THEMES)
    test.describe(`Linux ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#6985: on Linux the title row starts with the brand, which opens the window's menu, and stops short of the caption buttons", async ({
        page,
      }) => {
        await openFixture(page, onLinux(`${CHAT}&updates=ready&buildTrack=nightly`), theme);
        await showList(page);
        await expect(page.locator("html")).toHaveAttribute("data-platform", "linux");
        await expect(bar(page)).toHaveCSS("-webkit-app-region", "drag");
        await expect(bar(page)).toHaveCSS("height", "40px");
        await expect(bar(page)).toHaveCSS("padding-right", `${CAPTION.width + 12}px`);
        if (size.phone) {
          // One pane: the row is left to the caption buttons. The brand, which opens the menu
          // there, and the update button lead the rail.
          await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
          await expect(page.locator(".rail-top > .brand")).toHaveAttribute("aria-haspopup", "menu");
        } else {
          await expect(menuBrand(page)).toHaveAttribute("aria-haspopup", "menu");
          await expect(bar(page).locator(".update-button")).toBeVisible();
        }
        expect(await underCaption(page, 1)).toEqual([]);
        // The caption buttons are drawn in the row's own fill.
        const colour = await captionColour(page);
        expect(colour.named).toBe(colour.row);
        await settle(page);
        await expect(page).toHaveScreenshot(`linux-frame/window-${size.name}-${theme}.png`);
      });
    });

test.describe("Linux window menu", () => {
  test.use(contextFor(DESKTOP, "dark"));

  test("#6985: on Linux the first launch keeps the title row, empty, for the caption buttons", async ({
    page,
  }) => {
    await openFixture(page, onLinux("scene=connecting&engine=on"));
    await expect(bar(page)).toBeVisible();
    await expect(bar(page).getByRole("button")).toHaveCount(0);
    expect(await underCaption(page, 1)).toEqual([]);
    // With no brand in the row, F10 and Alt open the menu at the row's foot.
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    const foot = { x: 0, y: CAPTION.height, keyboard: true };
    expect(await asked(page)).toEqual([foot, foot]);
  });

  test("#6985: on Linux the brand, F10 and Alt open the window's menu, and Alt shortcuts, Shift+F10 and Ctrl+Alt don't", async ({
    page,
  }) => {
    await openFixture(page, onLinux(CHAT));
    await menuBrand(page).click();
    const box = (await menuBrand(page).boundingBox())!;
    const under = { x: box.x, y: box.y + box.height };
    await page.keyboard.press("F10");
    await page.keyboard.press("Alt");
    expect(await asked(page)).toEqual([
      { ...under, keyboard: false },
      { ...under, keyboard: true },
      { ...under, keyboard: true },
    ]);
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyK");
    await page.keyboard.up("Alt");
    await page.keyboard.press("Shift+F10");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Alt");
    expect(await asked(page)).toHaveLength(3);
  });

  test("#6985: in one pane the rail's brand opens the Linux menu, and F10 still opens it at the row's foot", async ({
    page,
  }) => {
    // A 900 × 600 window at 150%: one pane, with the brand in the rail and none in the title row.
    const zoom = 1.5;
    await page.setViewportSize({ width: 900 / zoom, height: 600 / zoom });
    await openFixture(page, onLinux(CHAT, zoom));
    await showList(page);
    await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
    const rail = page.locator(".rail-top > .brand");
    await expect(page.locator(".window-menu:visible")).toHaveCount(1);
    await expect(rail).toHaveCSS("-webkit-app-region", "no-drag");
    await rail.click();
    const box = (await rail.boundingBox())!;
    await page.keyboard.press("F10");
    expect(await asked(page)).toEqual([
      { x: box.x, y: box.y + box.height, keyboard: false },
      { x: 0, y: CAPTION.height / zoom, keyboard: true },
    ]);
    expect(await underCaption(page, zoom)).toEqual([]);
  });

  test("#6985: on Linux the caption buttons follow the theme as it changes", async ({ page }) => {
    await openFixture(page, onLinux(CHAT));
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
      .toEqual({ named: "rgb(246, 246, 245)", row: "rgb(246, 246, 245)" });
  });

  test("#6985: on Linux in full screen, where the caption buttons have no place, the row runs to both ends", async ({
    page,
  }) => {
    await openFixture(page, `${onLinux(CHAT)}&fullScreen=true`);
    await expect(bar(page)).toHaveCSS("height", "40px");
    await expect(bar(page)).toHaveCSS("padding-right", "12px");
    await expect(bar(page)).toHaveCSS("padding-left", "12px");
    // Leaving gives the buttons their room back, and entering again takes it away.
    await fullScreen(page, false);
    await expect(bar(page)).toHaveCSS("padding-right", `${CAPTION.width + 12}px`);
    expect(await underCaption(page, 1)).toEqual([]);
    await fullScreen(page, true);
    await expect(bar(page)).toHaveCSS("padding-right", "12px");
    await openFixture(page, `${onLinux(CHAT)}&caption=left&fullScreen=true`);
    await expect(bar(page)).toHaveCSS("padding-left", "12px");
    await expect(bar(page)).toHaveCSS("padding-right", "12px");
    // At 200% the row keeps the buttons' 40 DIP, 20 CSS px, and its own 24 px least.
    await page.setViewportSize({ width: DESKTOP.width / 2, height: DESKTOP.height / 2 });
    await openFixture(page, `${onLinux(CHAT, 2)}&fullScreen=true`);
    await expect(bar(page)).toHaveCSS("height", "24px");
    await fullScreen(page, false);
    await expect(bar(page)).toHaveCSS("height", "24px");
    await expect(bar(page)).toHaveCSS("padding-right", `${CAPTION.width / 2 + 12}px`);
  });
});

// Where the system gives the row no height (env(titlebar-area-height) is left to say), Linux keeps
// the caption buttons' 40 DIP at any zoom, and Windows keeps the 40 CSS px it always had.
test.describe("Title row height the system leaves to say", () => {
  const zoom = 1.25;
  test.use(zoomed(DESKTOP, zoom));

  test("#6985: with no height from the system, the Linux row keeps 40 DIP at 125% and the Windows row keeps 40 px", async ({
    page,
  }) => {
    await openFixture(page, `${onLinux(CHAT, zoom)}&caption=system`);
    await expect(bar(page)).toHaveCSS("height", `${CAPTION.height / zoom}px`);
    await openFixture(page, `${CHAT}&host=windows&zoom=${zoom}&caption=system`);
    await expect(page.locator("html")).toHaveAttribute("data-platform", "win32");
    await expect(bar(page)).toHaveCSS("height", "40px");
  });
});

// A desktop can put the caption buttons at the window's left: the row starts after them and keeps
// no room at its right end.
for (const size of [DESKTOP, PHONE])
  test.describe(`Linux ${size.name} with the caption buttons at the left`, () => {
    test.use(contextFor(size));

    test("#6985: on Linux with the caption buttons at the left, the row starts after them", async ({
      page,
    }) => {
      await openFixture(
        page,
        `${onLinux(`${CHAT}&updates=ready&buildTrack=nightly`)}&caption=left`,
      );
      expect(await underCaption(page, 1, "left")).toEqual([]);
      await expect(bar(page)).toHaveCSS("padding-left", `${CAPTION.width + 12}px`);
      await expect(bar(page)).toHaveCSS("padding-right", "12px");
      if (size.phone) {
        await expect(bar(page).locator(":scope > :visible")).toHaveCount(0);
        return;
      }
      const box = (await menuBrand(page).boundingBox())!;
      // The brand's focus padding is 6 px, inside the row's 12.
      expect(box.x).toBeCloseTo(CAPTION.width + 6, 1);
      await menuBrand(page).click();
      await page.keyboard.press("F10");
      expect(await asked(page)).toEqual([
        { x: box.x, y: box.y + box.height, keyboard: false },
        { x: box.x, y: box.y + box.height, keyboard: true },
      ]);
    });
  });

const OVERLAYS: [string, string, (page: Page) => Promise<void>][] = [
  [
    "Settings",
    CHAT,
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
      await page.getByRole("button", { name: /Open the gateway menu\.$/ }).click();
      await page.getByRole("menuitem", { name: "Name this gateway…" }).click();
      await expect(page.getByRole("dialog", { name: "Name this gateway" })).toBeVisible();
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
    "Restarting",
    "scene=main&updates=preparing",
    async (page) => {
      await expect(page.locator(".restarting")).toBeVisible();
    },
  ],
];

for (const [size, zoom] of [
  [DESKTOP, 1],
  [DESKTOP, 2],
  [PHONE, 1],
] as const)
  test.describe(`Linux ${size.name} at ${zoom * 100}%`, () => {
    test.use(zoomed(size, zoom));

    for (const [what, query, open] of OVERLAYS)
      test(`#6985: on Linux ${what} leaves the caption buttons and the title row clear`, async ({
        page,
      }) => {
        await openFixture(page, onLinux(query, zoom));
        await open(page);
        await settle(page);
        expect(await underCaption(page, zoom)).toEqual([]);
        expect(await overRow(page)).toEqual([]);
      });
  });

// The first connection to a new engine, with one agent still to set up and no other machines.
async function firstRun(page: Page) {
  await openFixture(page, onLinux("scene=first-bot&access=admin&accounts=none&engine=on"));
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: {
        invoke(command: { type: string }): Promise<unknown>;
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = (command) =>
      command.type === "machinesFound" ? Promise.resolve([]) : invoke(command);
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true,
        computer: "this computer",
        scopes: ["read", "operate", "manage", "owner"],
      },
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
}

test.describe("Linux first run", () => {
  test.use(contextFor(DESKTOP));

  test("#6985: on Linux both first-run pages fill the space below the title row, whose brand opens the menu", async ({
    page,
  }) => {
    await firstRun(page);
    const row = CAPTION.height;
    for (const id of ["where-bots-live", "first-run"]) {
      const dialog = page.getByTestId(id);
      await expect(dialog).toBeVisible();
      expect(await dialog.boundingBox()).toEqual({
        x: 0,
        y: row,
        width: DESKTOP.width,
        height: DESKTOP.height - row,
      });
      expect(await dialog.evaluate((el) => getComputedStyle(el, "::backdrop").top)).toBe(
        `${row}px`,
      );
      await expect(bar(page)).toHaveCSS("-webkit-app-region", "drag");
      await menuBrand(page).click();
      await page.keyboard.press("F10");
      expect((await asked(page)).slice(-2).map((at) => at.keyboard)).toEqual([false, true]);
      await expect(dialog).toBeVisible();
      if (id === "where-bots-live")
        await dialog.getByRole("button", { name: "Use this computer" }).click();
    }
    await page.getByTestId("first-run").getByRole("button", { name: "Skip for now" }).click();
    await expect(page.getByTestId("first-run")).toHaveCount(0);
    // The window's own row has the menu again, once.
    await expect(page.locator(".app > [data-testid=titlebar] .window-menu")).toBeVisible();
    await expect(page.locator(".window-menu:visible")).toHaveCount(1);
  });
});
