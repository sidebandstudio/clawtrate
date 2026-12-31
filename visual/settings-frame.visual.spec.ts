// Settings' frame on the engine, where every page it lists has something in it: the list with its
// search and four headed groups beside a page, and the page's title row. Wide, dark and light, and
// at phone width, where the list stands alone.
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { engineSubscriptions } from "./engine-subscriptions.ts";
import type { Fixture } from "./link-chips-helpers.ts";
import { pairedMac } from "./paired-mac.ts";

const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&connections=granted&notify=on&speech=words&speechchoice=off`;

const GROUPS = [
  ["Preferences", ["General", "Appearance", "Notifications", "Voice"]],
  ["Bots", ["Providers", "Usage"]],
  ["Access", ["Connections", "Computer use", "Allowed without asking"]],
  ["System", ["Computers", "Updates", "Advanced"]],
] as const;

async function open(page: Page, theme: "dark" | "light", more = "") {
  await openFixture(page, `${ENGINE}${more}`, theme);
  await engineSubscriptions(page);
  // The bots may be let use the Mac they live on.
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    fixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => ({ ...bot, canUseMac: bot.id === "otto" })),
    }));
  });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  return settings;
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  test.describe(`settings frame ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4654: the list is four named groups in order, Updates described by its version, and each page opens on its title", async ({
      page,
    }) => {
      const settings = await open(page, theme);
      const list = page.getByRole("navigation", { name: "Settings" });
      if (size.phone) await picture(page, `settings-frame-list-${theme}-${size.name}.png`);
      // One search field: the rail's own waits until Settings closes.
      await expect(page.locator(".rail").getByRole("button", { name: /^Search/ })).toHaveText([
        /^Search settings/,
      ]);
      await expect(list.getByRole("group")).toHaveCount(GROUPS.length);
      for (const [at, [group, names]] of GROUPS.entries()) {
        const shown = list.getByRole("group").nth(at);
        await expect(shown).toHaveAccessibleName(group);
        await expect(shown.locator(".b-nav-item > span:first-of-type")).toHaveText([...names]);
      }
      await expect(
        list.getByRole("button", { name: "Updates", exact: true }),
      ).toHaveAccessibleDescription("Version 0.1.0");
      for (const name of GROUPS.flatMap(([, names]) => [...names])) {
        await list.getByRole("button", { name, exact: true }).click();
        const title = settings.locator("#b-section-title");
        await expect(title).toHaveText(name);
        await expect(title).toHaveCSS("font-size", size.phone ? "24px" : "28px");
        if (["General", "Notifications", "Voice", "Providers", "Computers"].includes(name))
          await picture(page, `settings-frame-${name.toLowerCase()}-${theme}-${size.name}.png`);
        if (size.phone) await page.getByRole("button", { name: "Back to settings" }).click();
      }
    });
  });
}

test.describe("settings frame, from the keyboard", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4654: Search settings opens search, and quiet hours opens Notifications at its switch, or its title with notifications off", async ({
    page,
  }) => {
    const settings = await open(page, "dark");
    const find = async (words: string, section: string) => {
      await page.getByRole("button", { name: "Search settings" }).click();
      await page.keyboard.type(words);
      await page.getByRole("option", { name: new RegExp(`^Setting ${section}`) }).click();
      await expect(settings.locator("#b-section-title")).toHaveText(section);
    };
    await find("quiet hours", "Notifications");
    await expect(settings.getByTestId("quiet-hours-switch")).toBeFocused();
    await settings.getByRole("switch", { name: "Notifications on this Mac" }).click();
    await expect(settings.getByTestId("quiet-hours-switch")).toBeDisabled();
    await find("quiet hours", "Notifications");
    await expect(settings.locator("#b-section-title")).toBeFocused();
    await find("dictate", "Voice");
    await expect(settings.getByTestId("dictate-switch")).toBeFocused();
    await find("mac access", "Computer use");
    await find("your phone", "Computers");
    await expect(settings.getByTestId("settings-your-phone")).toBeFocused();
  });
});

for (const size of [WIDE, PHONE])
  test.describe(`settings frame, the way back ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5506: the way back stands above the title and names the page it leads to", async ({
      page,
    }) => {
      const settings = await open(page, "dark");
      const title = settings.locator("#b-section-title");
      const list = page.getByRole("navigation", { name: "Settings" });
      if (size.phone) {
        const back = list.getByRole("button", { name: "Back to chats" });
        const heading = list.getByRole("heading", { name: "Settings" });
        await expect(back).toBeInViewport();
        const over = (await back.boundingBox())!;
        expect(over.y + over.height).toBeLessThanOrEqual((await heading.boundingBox())!.y);
      }
      /** The way back's words, and that it ends above where the title begins. */
      const above = async (label: string, name: string) => {
        const back = settings.getByRole("button", { name: label });
        await expect(back).toHaveText(name);
        const [over, under] = [(await back.boundingBox())!, (await title.boundingBox())!];
        expect(over.y + over.height).toBeLessThanOrEqual(under.y);
        return back;
      };
      for (const [name, row] of [
        ["Providers", ".providers-row"],
        ["Computers", ".mh-row"],
      ] as const) {
        await list.getByRole("button", { name, exact: true }).click();
        await expect(title).toHaveText(name);
        await settings.locator(row).first().click();
        await (await above(`Back to ${name}`, name)).click();
        await expect(title).toHaveText(name);
        // Beside the list a page of its own has no way back to it.
        if (size.phone) await (await above("Back to settings", "Settings")).click();
        else
          await expect(settings.getByRole("button", { name: "Back to settings" })).toHaveCount(0);
      }
      await expect(list).toBeVisible();
    });
  });

test.describe("settings frame, the way back to a long name", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#5506: a computer's long name is cut inside the page, and kept whole in the label", async ({
    page,
  }) => {
    const name = "the-computer-under-the-stairs-that-keeps-every-bot-running";
    const settings = await open(page, "dark");
    await pairedMac(page, "manager", name);
    const list = page.getByRole("navigation", { name: "Settings" });
    await list.getByRole("button", { name: "Computers", exact: true }).click();
    await settings.locator(".mh-row").first().click();
    await settings.getByRole("button", { name: /^Details/ }).click();
    const back = settings.getByRole("button", { name: `Back to ${name}`, exact: true });
    await expect(back).toHaveAttribute("title", `Back to ${name}`);
    const [button, line] = [
      (await back.boundingBox())!,
      (await settings.locator(".sp-title-row").boundingBox())!,
    ];
    expect(button.x + button.width).toBeLessThanOrEqual(line.x + line.width);
    // Cut with an ellipsis, not clipped by the page.
    expect(await back.locator("span").evaluate((it) => it.scrollWidth > it.clientWidth)).toBe(true);
  });
});

for (const size of [WIDE, PHONE])
  test.describe(`settings frame, its line and its icons ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5506: a line divides the list from the page beside it, and one pane has none", async ({
      page,
    }) => {
      const settings = await open(page, "dark");
      const list = page.getByRole("navigation", { name: "Settings" });
      await list.getByRole("button", { name: "General", exact: true }).click();
      await expect(settings.locator("#b-section-title")).toHaveText("General");
      const line = await page.locator(".rail:has(> .rail-settings)").evaluate((rail) => {
        const { content, borderRight, right } = getComputedStyle(rail, "::after");
        return content === "none" ? null : { line: borderRight.split(" ", 2), right };
      });
      // A border: a background is gone with forced colours.
      expect(line).toEqual(size.phone ? null : { line: ["1px", "solid"], right: "0px" });
    });

    test("#5506: New skill's words are as large as those of the other buttons at a title", async ({
      page,
    }) => {
      const settings = await open(page, "dark", "&teams=one&skills=shared");
      const sizes: string[] = [];
      for (const [name, action] of [
        ["Skills", "New skill"],
        ["Bot teams", "New team"],
      ] as const) {
        await page
          .getByRole("navigation", { name: "Settings" })
          .getByRole("button", { name, exact: true })
          .click();
        const button = settings.getByRole("button", { name: action, exact: true });
        await expect(button).toBeVisible();
        sizes.push(await button.evaluate((each) => getComputedStyle(each).fontSize));
        if (size.phone) await page.getByRole("button", { name: "Back to settings" }).click();
      }
      expect(sizes[0]).toBe(sizes[1]);
    });

    test("#5506: the buttons at a page's title are one height, and its icons draw one light line", async ({
      page,
    }) => {
      const settings = await open(page, "dark", "&teams=one&mac-permissions=");
      const list = page.getByRole("navigation", { name: "Settings" });
      /** Each icon's line as a share of the grid it is drawn on, 16 units or 24. */
      const lines = async (icons: Locator) => {
        await expect(icons.first()).toBeVisible();
        const all = await icons.evaluateAll((found) =>
          found.map((icon) => {
            const grid = (icon as SVGSVGElement).viewBox.baseVal.width;
            return (Number.parseFloat(getComputedStyle(icon).strokeWidth) / grid).toFixed(3);
          }),
        );
        return [...new Set(all)];
      };
      expect(await lines(list.locator(".b-nav-item > .icon:first-child")), "the list").toEqual([
        "0.074",
      ]);
      for (const name of ["Connections", "Bot teams", "Computers"]) {
        await list.getByRole("button", { name, exact: true }).click();
        const buttons = settings.locator(".sp-title-action > .button");
        await expect(buttons.first()).toBeVisible();
        for (const button of await buttons.all())
          await expect(button).toHaveCSS("height", size.phone ? "33px" : "36px");
        expect(await lines(settings.locator(".sp-row .icon")), name).toEqual(["0.074"]);
        if (size.phone) await page.getByRole("button", { name: "Back to settings" }).click();
      }
      // Appearance's own keep the app's line, and the drawn Mac's pointer its thin one.
      await list.getByRole("button", { name: "Appearance", exact: true }).click();
      expect(await lines(settings.locator(".ap-modes .icon")), "Appearance").toEqual(["0.100"]);
      if (size.phone) await page.getByRole("button", { name: "Back to settings" }).click();
      await list.getByRole("button", { name: "Computer use", exact: true }).click();
      await expect(settings.locator(".cu-mac-pointer")).toHaveCSS("stroke-width", "0.9px");
    });
  });

/** How light what `of` finds looks on the page, 0 to 1, with everything it stands on under it. */
const lightness = (of: Locator) =>
  of.evaluate((element) => {
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
    const paint = context.getContext("2d")!;
    const under: Element[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) under.unshift(at);
    for (const each of under) {
      paint.fillStyle = getComputedStyle(each).backgroundColor;
      paint.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = [...paint.getImageData(0, 0, 1, 1).data].map((part) =>
      part <= 10 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  });

/** The contrast between two such: 1 for the same, 21 for black on white. */
const contrast = (one: number, other: number) =>
  (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);

for (const theme of ["dark", "light"] as const)
  test.describe(`settings frame, its controls ${theme}`, () => {
    test.use(contextFor(WIDE, theme));

    test("#5506: the half in use is lighter than its bar, and menus, times and the reply limit stand out on their cards", async ({
      page,
    }) => {
      const settings = await open(page, theme, "&languages=several");
      // Each bot may be let see the Mac or use it, so its row has the choice between the two.
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) => ({ ...bot, macLevel: "control" as const })),
        }));
      });
      const list = page.getByRole("navigation", { name: "Settings" });
      const go = (name: string) => list.getByRole("button", { name, exact: true }).click();
      for (const name of ["Connections", "Computer use"]) {
        await go(name);
        const bar = settings.locator(".b-section-body").getByRole("radiogroup").first();
        await expect(bar).toBeVisible();
        const chosen = bar.getByRole("radio", { checked: true });
        expect(await lightness(chosen), name).toBeGreaterThan(await lightness(bar));
      }
      for (const [name, control] of [
        ["Voice", ".voice-select"],
        ["Notifications", ".quiet-hours-time .input"],
        ["General", ".turn-limit-field .input"],
      ] as const) {
        await go(name);
        // The times stand there while quiet hours are on.
        if (name === "Notifications")
          await settings.getByRole("switch", { name: "Quiet hours" }).click();
        const field = settings.locator(control).first();
        await expect(field).toBeVisible();
        const [its, card] = [
          await lightness(field),
          await lightness(settings.locator(".sp-card", { has: page.locator(control) })),
        ];
        // On a dark card lighter, on a light one darker, and clearly so on both.
        expect(its > card, name).toBe(theme === "dark");
        expect(contrast(its, card), name).toBeGreaterThan(1.15);
      }
    });

    test("#5506: Appearance's switches have their chosen part lighter than the bar", async ({
      page,
    }) => {
      const settings = await open(page, theme);
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Appearance", exact: true })
        .click();
      for (const name of ["Appearance", "Your messages", "Sidebar pictures"]) {
        const bar = settings.getByRole("radiogroup", { name, exact: true });
        const chosen = bar.getByRole("radio", { checked: true });
        await expect(chosen).toBeVisible();
        expect(await lightness(chosen), name).toBeGreaterThan(await lightness(bar));
      }
    });

    test("#5506: the menus in Connections stand out on their cards as Voice's do", async ({
      page,
    }) => {
      const settings = await open(page, theme, "&google=mail,calendar&sendchoice=on");
      const standsOut = async (menu: Locator, name: string) => {
        await expect(menu).toBeVisible();
        const [its, card] = [
          await lightness(menu),
          await lightness(menu.locator("xpath=ancestor::*[contains(@class, 'sp-card')][1]")),
        ];
        expect(its > card, name).toBe(theme === "dark");
        expect(contrast(its, card), name).toBeGreaterThan(1.15);
      };
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Connections", exact: true })
        .click();
      await page.getByRole("button", { name: "Set up a task", exact: true }).click();
      const task = page.getByTestId("connections-task");
      await task.getByRole("button", { name: "Prepare email drafts", exact: true }).click();
      for (const name of ["Bot", "Account"])
        await standsOut(task.getByRole("button", { name: new RegExp(`^${name}: `) }), name);
      await page.keyboard.press("Escape");
      await expect(task).toBeHidden();
      await settings
        .getByTestId("connections")
        .getByRole("button")
        .filter({ hasText: "desk@" })
        .click();
      await page.getByTestId("connections-account").getByRole("tab", { name: "Pip" }).click();
      await standsOut(page.getByRole("combobox", { name: "Send email" }), "Send email");
    });
  });

test.describe("settings frame, its foot", () => {
  test.use(contextFor(WIDE));

  test("#5506: the computer stands under Settings' list only while its state says something, and not for a dropped second", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    const foot = page.locator(".rail-footer");
    const status = (change: "connected" | "reconnecting" | "disconnected") =>
      page.evaluate((status) => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, status },
        }));
      }, change);
    await open(page, "dark");
    await expect(foot).toBeHidden();
    await page.clock.pauseAt(NOW.getTime() + 60_000);
    // Dropped for a second and back: nothing to say, however often.
    for (let time = 0; time < 3; time += 1) {
      await status("reconnecting");
      await page.clock.runFor(1_000);
      await expect(foot).toBeHidden();
      await status("connected");
      await page.clock.runFor(1_000);
      await expect(foot).toBeHidden();
    }
    await status("reconnecting");
    await page.clock.runFor(2_000);
    await expect(foot).toBeVisible();
    await expect(foot).toContainText("Connecting…");
    // The app tries by itself: grey, not amber.
    await expect(foot.locator(".status-dot")).toHaveAttribute("data-status", "busy");
    // It doesn't go while the keyboard is on it.
    await foot.locator(".gateway-pill").focus();
    await status("connected");
    await expect(foot).toContainText("Running");
    await page.locator("#b-section-title").focus();
    await expect(foot).toBeHidden();
    // What asks for the person comes at once, stays while the app tries again, and goes at once.
    await status("disconnected");
    await expect(foot).toBeVisible();
    await status("reconnecting");
    await expect(foot).toBeVisible();
    await status("connected");
    await expect(foot).toBeHidden();
    await page.clock.resume();
    // Beside the chats it always shows, and the gear has the keyboard back that opened Settings.
    await page.keyboard.press("Escape");
    await expect(foot).toBeVisible();
    await foot.getByRole("button", { name: "Settings" }).click();
    await expect(page.locator("#b-section-title")).toBeFocused();
    await expect(foot).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(foot.getByRole("button", { name: "Settings" })).toBeFocused();
  });
});

// The smallest window the app allows, where the list is longer than the space it has.
test.describe("settings frame, in the smallest window", () => {
  test.use(contextFor({ name: "smallest", width: 900, height: 560 }, "dark"));

  const listOf = (page: Page) => page.getByRole("navigation", { name: "Settings" });
  const entry = (page: Page, name: string) =>
    listOf(page).getByRole("button", { name, exact: true });
  const top = (page: Page) => listOf(page).evaluate((list) => list.scrollTop);
  const toTop = (page: Page) => listOf(page).evaluate((list) => list.scrollTo({ top: 0 }));
  /** All of it but the half pixel a list that scrolls by whole ones can leave out. */
  const WHOLE = { ratio: 0.98 };
  /** How far the entry is from the heading that stays over the list, and from the list's end. */
  const clear = (page: Page, name: string) =>
    entry(page, name).evaluate((button) => {
      const list = button.closest(".b-nav")!;
      const at = button.getBoundingClientRect();
      const heading = list.querySelector(".b-nav-head")!.getBoundingClientRect();
      return Math.min(at.top - heading.bottom, list.getBoundingClientRect().bottom - at.bottom);
    });
  /** The page is open, and its entry in the list shows whole, with nothing over it. */
  async function shows(page: Page, name: string) {
    await expect(settingsPage(page).locator("#b-section-title")).toHaveText(name);
    await expect(entry(page, name)).toHaveAttribute("aria-current", "page");
    await expect(entry(page, name)).toBeInViewport(WHOLE);
    await expect.poll(() => clear(page, name), name).toBeGreaterThanOrEqual(-0.5);
  }

  test("#4967: the entry of the page that opens shows whole, from the list, from search and from a link", async ({
    page,
  }) => {
    await open(page, "dark");
    await toTop(page);
    // It takes a scroll to see the last pages at all.
    await expect(entry(page, "Updates")).not.toBeInViewport(WHOLE);
    // Pressed without Playwright's own scrolling to it first.
    for (const name of ["Computer use", "Updates", "Advanced", "General"]) {
      await entry(page, name).evaluate((button: HTMLElement) => button.click());
      await shows(page, name);
    }
    await page.getByRole("button", { name: "Search settings" }).click();
    await page.keyboard.type("your phone");
    await page.getByRole("option", { name: /^Setting Computers/ }).click();
    await shows(page, "Computers");

    await openFixture(page, `${ENGINE}&updates=failcheck`, "dark");
    await page.getByRole("button", { name: "Open Updates" }).click();
    await shows(page, "Updates");
  });

  test("#4967: a list the person scrolled stays where it is until another page opens, and only moves as far as it has to", async ({
    page,
  }) => {
    const settings = await open(page, "dark");
    await entry(page, "Advanced").click();
    await shows(page, "Advanced");
    await toTop(page);
    // What changes on the page, or anywhere else, moves nothing.
    await settings.getByRole("switch").first().click();
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => ({ ...bot, canUseMac: true })),
      }));
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    expect(await top(page)).toBe(0);
    // One in view already moves nothing either.
    await entry(page, "Appearance").click();
    await shows(page, "Appearance");
    expect(await top(page)).toBe(0);
    await entry(page, "Updates").evaluate((button: HTMLElement) => button.click());
    await shows(page, "Updates");
    expect(await top(page)).toBeGreaterThan(0);
  });
});
