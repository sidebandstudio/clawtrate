// Settings' frame (bots.md section 7): five sections, Accounts first; a row that holds more opens a
// page one level down, which slides in and back, while a section change cross-fades; the list's
// foot shows the app's version. Where each way into Settings lands. Pictures: the list with
// Accounts open (dark and light), General, Advanced, the Gateway, its Details, and a page once it is
// in.
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
// As the desktop app offers them: notifications and Connect a phone.
const ADMIN = `gateway=on&scene=main&${OTTO_DISK}&access=admin&panel=closed&notify=on&phone=made`;

async function open(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  return settings;
}

const heading = (page: Page) => settingsPage(page).locator("#b-section-title");

/** How far the section's content runs past what the view shows. */
const scrolledPast = (page: Page) =>
  settingsPage(page)
    .locator(".b-section-body")
    .evaluate((body) => body.scrollHeight - body.clientHeight);

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`settings sections ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("the list, with Accounts open the first time", async ({ page }) => {
        await openFixture(page, ADMIN, theme);
        const settings = await open(page);
        if (size.phone) {
          // A phone shows the list first, with the version at its foot.
          await expect(settings.getByTestId("settings-version")).toHaveText("0.1.0");
          await settle(page);
          await expect(page).toHaveScreenshot(`settings-sections-list-${theme}-${size.name}.png`);
          await settings.getByRole("button", { name: "Accounts", exact: true }).click();
        }
        await expect(heading(page)).toHaveText("Accounts");
        await picture(page, `settings-sections-accounts-${theme}-${size.name}.png`);
      });

      if (theme === "light") return;

      // General. It fits a phone's height, so its one picture there is the whole section; one
      // that grows past it needs a picture of the whole scrolled section too.
      test("General", async ({ page }) => {
        await openFixture(page, ADMIN, theme);
        const settings = await open(page);
        await settings.getByRole("button", { name: "General", exact: true }).click();
        await expect(heading(page)).toHaveText("General");
        await picture(page, `settings-sections-general-${theme}-${size.name}.png`);
        if (size.phone) expect(await scrolledPast(page)).toBe(0);
      });

      // Advanced, right after Updates: Show thinking, Show commands and the credits (#3888).
      test("Advanced", async ({ page }) => {
        await openFixture(page, ADMIN, theme);
        const settings = await open(page);
        await settings.getByRole("button", { name: "Advanced", exact: true }).click();
        await expect(heading(page)).toHaveText("Advanced");
        await picture(page, `settings-sections-advanced-${theme}-${size.name}.png`);
        if (size.phone) expect(await scrolledPast(page)).toBe(0);
      });

      test("Gateway", async ({ page }) => {
        await openFixture(page, ADMIN, theme);
        const settings = await open(page);
        // A row with a value is named by its name and its value.
        await settings
          .getByRole("button", { name: /^Gateway/ })
          .first()
          .click();
        await expect(heading(page)).toHaveText("Gateway");
        // No row of the page under the pointer the click left behind.
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`settings-sections-gateway-${theme}-${size.name}.png`);
      });
    });
  }
}

/** What a first level may never show or say: addresses, ids, scopes, protocols, hooks. */
const MACHINE_WORDS = [
  /\b\d{1,3}(\.\d{1,3}){3}\b/,
  /:\d{4,5}\b/,
  /wss?:\/\//,
  /\boperator\./,
  /protocol \d/i,
  /\bhook\b/i,
  /scopes?\b/i,
  /\b[0-9a-f]{8}\b/,
  /\b[a-z][a-z-]*:[a-z][\w-]*\b/,
  /system\.run|node ID|allowlist|approvals file/i,
];

/**
 * A section's first level against the row rule, in the page: each row holding more than one grey
 * line or more than one value, the sentences outside an "i" other than what failed or is asking, the
 * monospaced ids, and what it shows and says (accessible names and titles included).
 */
function rowRule(view: Element) {
  const shown = (each: Element) => (each as HTMLElement).offsetParent !== null;
  const outsideI = (each: Element) => !each.closest(".info-tip-card");
  const rows = [
    ...view.querySelectorAll(".facts > div, .b-choices > li, .b-models-bots > li"),
  ].filter((row) => shown(row) && outsideI(row));
  // A row's grey lines, and its values: a row's action is neither.
  const LINES = "small, .b-choice-sub, .b-hint";
  const VALUES = ".b-open-value, .b-choice-id, dd:not(.settings-actions)";
  const count = (row: Element, which: string) =>
    [...row.querySelectorAll(which)].filter(shown).length;
  const crowded = rows
    .filter((row) => count(row, LINES) > 1 || count(row, VALUES) > 1)
    .map((row) => (row as HTMLElement).innerText);
  const prose = [...view.querySelectorAll("p")]
    .filter(
      (each) =>
        shown(each) &&
        !each.closest(".info-tip-card, [role=alert], [role=status], .form-error, .b-note"),
    )
    .map((each) => (each as HTMLElement).innerText);
  const mono = [...view.querySelectorAll(".mono, code")].filter(shown).length;
  const names = [...view.querySelectorAll("[aria-label], [title], [alt]")]
    .filter(outsideI)
    .flatMap((each) =>
      ["aria-label", "title", "alt"].map((name) => each.getAttribute(name)).filter(Boolean),
    ) as string[];
  // What failed says where it failed, in the words the connection gave: that is the task, and it
  // is left out of the words checked here.
  let text = (view as HTMLElement).innerText;
  for (const alert of view.querySelectorAll("[role=alert]"))
    text = text.replace((alert as HTMLElement).innerText, "");
  return { crowded, prose, mono, names, text };
}

test.describe("settings sections, how they move and where they open", () => {
  test.use(contextFor(WIDE, "dark"));

  test("a page slides in with focus on its heading, back returns focus to its row, and a section cross-fades", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    const view = settings.locator(".b-view");
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await expect(view).toHaveAttribute("data-move", "cross");
    const credits = settings.getByTestId("credits-open");
    await credits.click();
    await expect(view).toHaveAttribute("data-move", "in");
    await expect(heading(page)).toBeFocused();
    await expect(heading(page)).toHaveText("Credits and licenses");
    await settings.getByRole("button", { name: "Back to Advanced" }).click();
    await expect(view).toHaveAttribute("data-move", "back");
    await expect(credits).toBeFocused();
    // Only transform and opacity move, for a fifth of a second at most.
    const motion = await view.evaluate((each) => {
      const style = getComputedStyle(each);
      return { name: style.animationName, duration: parseFloat(style.animationDuration) };
    });
    expect(motion.name).toBe("b-view-back");
    expect(motion.duration).toBeLessThanOrEqual(0.2);
    const frames = await page.evaluate(() =>
      [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .filter((rule): rule is CSSKeyframesRule => rule instanceof CSSKeyframesRule)
        .filter((rule) => rule.name.startsWith("b-view-"))
        .flatMap((rule) => [...rule.cssRules].map((frame) => (frame as CSSKeyframeRule).style))
        .flatMap((style) => [...style]),
    );
    expect(new Set(frames)).toEqual(new Set(["opacity", "transform"]));
  });

  test("#3888: Advanced's row has a mark of its own, never the Settings button's gear", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const gear = await page
      .getByRole("button", { name: "Settings", exact: true })
      .locator("svg")
      .innerHTML();
    const settings = await open(page);
    const mark = await settings
      .getByRole("button", { name: "Advanced", exact: true })
      .locator("svg")
      .first()
      .innerHTML();
    expect(mark).not.toBe("");
    expect(mark).not.toBe(gear);
  });

  test("under reduced motion nothing moves", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await settings.getByTestId("credits-open").click();
    await expect(
      settings.locator(".b-view").evaluate((each) => getComputedStyle(each).animationName),
    ).resolves.toBe("none");
  });

  test("Settings opens on Accounts each time, at its first level", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await expect(heading(page)).toHaveText("Accounts");
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await settings.getByTestId("credits-open").click();
    await page.keyboard.press("Escape");
    await open(page);
    await expect(heading(page)).toHaveText("Accounts");
  });

  test("the search palette's rows open their sections", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    for (const [query, section] of [
      ["quiet hours", "Notifications"],
      ["default model", "Accounts"],
      ["commands", "Advanced"],
    ] as const) {
      await page.keyboard.press("ControlOrMeta+K");
      await page.keyboard.type(query);
      await page.getByRole("option", { name: new RegExp(`^Setting ${section}`) }).click();
      await expect(heading(page)).toHaveText(section);
      await page.keyboard.press("Escape");
    }
  });

  // The row rule: a row is a name, at most one short grey line and one value; an explanation is
  // behind its "i"; no address, id, scope, protocol or hook on the first level, seen or spoken.
  // It is walked in the states that test it most: offline and trying again, the accounts' read
  // failed, and the default model on an account with no label.
  for (const [state, query] of [
    ["as it opens", ADMIN],
    ["offline and trying again", `gateway=on&scene=offline-unreachable&${OTTO_DISK}&access=admin`],
    ["with the accounts' read failed", `${ADMIN}&accounts=error`],
    ["with the default model on an unlabeled account", `${ADMIN}&defacct=1&labels=none`],
  ] as const)
    test(`every section but Updates keeps the row rule on its first level, ${state}`, async ({
      page,
    }) => {
      await openFixture(page, query, "dark");
      const settings = await open(page);
      // Notifications is listed where this device has them.
      const pages = ["Accounts", "General", "Usage", "Gateway", "Advanced"];
      if (query.includes("notify=on")) pages.push("Notifications");
      for (const section of pages) {
        await settings.getByRole("button", { name: section, exact: true }).click();
        await expect(heading(page)).toHaveText(section);
        await settle(page);
        const found = await settings.locator(".b-view").evaluate(rowRule);
        expect(found.crowded, section).toEqual([]);
        expect(found.prose, section).toEqual([]);
        expect(found.mono, section).toBe(0);
        for (const word of MACHINE_WORDS)
          for (const said of [found.text, ...found.names])
            expect(said, `${section}: ${word}`).not.toMatch(word);
      }
    });

  // General as cards: labels in order, no filled button, every control inside a card, and
  // each row where it belongs; a press still turns a switch. Show thinking and Show commands are
  // in Advanced (#3888).
  test("#4654: General, Notifications and Advanced are cards under their labels, with no filled button", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await settings.getByRole("button", { name: "General", exact: true }).click();
    const body = settings.locator(".b-section-body");
    await expect(body.locator("h4")).toHaveText(["Conversation"]);
    await expect(body.locator('.button[data-variant="primary"]')).toHaveCount(0);
    const cards = body.locator(".sp-card");
    await expect(cards).toHaveCount(1);
    const controls = body.locator("button, input");
    const inCards = cards.locator("button, input");
    await expect(controls).toHaveCount(await inCards.count());
    const conversation = cards.nth(0);
    await expect(conversation.getByRole("switch")).toHaveCount(0);
    await expect(
      conversation.getByRole("spinbutton", { name: "Stop a reply that runs longer than" }),
    ).toBeVisible();
    // Each row with an "i" has one grey line, said once.
    const check = async (cardsOf: Locator, lines: Array<[string, string]>) => {
      const rows = cardsOf.locator(":scope > div:not(.info-tip-card, .form-error)");
      await expect(rows).toHaveCount(lines.length);
      for (const [i, [name, line]] of lines.entries()) {
        await expect(rows.nth(i)).toContainText(name);
        await expect(rows.nth(i).locator("small, .sp-line")).toHaveText(line);
        await expect(body.getByText(line, { exact: true })).toHaveCount(1);
      }
    };
    await check(conversation, [
      ["Stop a reply that runs longer than", "For replies started on this device."],
    ]);
    await expect(body.getByRole("switch", { name: /^Show (thinking|commands)$/ })).toHaveCount(0);

    // #4654: the notification rows are a page of their own, Notifications, as they were.
    await settings.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(heading(page)).toHaveText("Notifications");
    await expect(body.locator("h4.b-group")).toHaveCount(0);
    const notifications = body.locator(".settings-card");
    await expect(notifications).toHaveCount(1);
    await expect(
      notifications.getByRole("switch", { name: "Notifications on this Mac" }),
    ).toBeVisible();
    await expect(notifications.getByRole("switch", { name: "Quiet hours" })).toBeVisible();
    await check(notifications, [
      ["Notifications on this Mac", "System alerts for every bot and task."],
      ["Quiet hours", "No notifications on this device between two times."],
    ]);

    // Advanced: the two switches in Inside a run, then Credits and licenses in About Clawtrate
    // (#4658).
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await expect(heading(page)).toHaveText("Advanced");
    await expect(body.locator('.button[data-variant="primary"]')).toHaveCount(0);
    await expect(body.locator("h4")).toHaveText(["Inside a run", "About Clawtrate"]);
    const advanced = body.locator(".sp-card");
    await expect(advanced).toHaveCount(2);
    await expect(body.locator("button, input")).toHaveCount(
      await advanced.locator("button, input").count(),
    );
    await expect(advanced.nth(0).getByRole("switch")).toHaveCount(2);
    const switchRows = advanced.locator(":scope > .sp-row:has(.b-switch)");
    await expect(switchRows).toHaveCount(2);
    const switchLines: Array<[string, string]> = [
      ["Show thinking", "A bot's reasoning, when its model shares it."],
      ["Show commands", "See the commands behind a bot's actions."],
    ];
    for (const [i, [name, line]] of switchLines.entries()) {
      await expect(switchRows.nth(i)).toContainText(name);
      await expect(switchRows.nth(i).locator(".sp-line")).toHaveText(line);
    }
    const credits = advanced.nth(1).getByTestId("credits-open");
    await expect(credits).toHaveText(/Credits and licenses/);
    expect((await credits.boundingBox())!.y).toBeGreaterThan(
      (await switchRows.nth(1).boundingBox())!.y,
    );
    const thinking = advanced.nth(0).getByRole("switch", { name: "Show thinking" });
    const commands = advanced.nth(0).getByRole("switch", { name: "Show commands" });
    await expect(thinking).toHaveAttribute("aria-checked", "false");
    await expect(commands).toHaveAttribute("aria-checked", "false");
    await thinking.click();
    await expect(thinking).toHaveAttribute("aria-checked", "true");
    // Each on its own.
    await expect(commands).toHaveAttribute("aria-checked", "false");
  });

  // Accounts as cards: each group a card under its label, then the found accounts, Connect an
  // account with the page's one filled button and an existing sign-in, then New bots. An account
  // is its provider's mark, its provider, its label and who uses it, and its state, a dot and
  // words; what it says to a screen reader is unchanged.
  test("Accounts is cards: one row an account, one filled button, and the default model last", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    const body = settings.locator(".b-section-body");
    await expect(body.locator("h4.b-group")).toHaveText([
      "Subscriptions",
      "API keys",
      "Kept by one bot",
      "New bots",
    ]);
    const filled = body.locator('.button[data-variant="primary"]');
    await expect(filled).toHaveCount(1);
    await expect(filled).toHaveText("Connect");
    await expect(filled).toHaveAccessibleName("Connect an account");
    const work = body.getByRole("button", {
      name: "OpenAI · Work, Subscription, Marlow, Otto. Open.",
    });
    await expect(work.locator(".b-logo")).toHaveCount(1);
    await expect(work.locator(".b-choice-title")).toHaveText("OpenAI");
    await expect(work.locator(".b-choice-sub")).toHaveText("Work · Marlow, Otto");
    await expect(work.locator(".settings-card-state")).toHaveText("Connected");
    await expect(work.locator(".settings-card-dot")).toHaveAttribute("data-tone", "ok");
    const copilot = body.getByRole("button", { name: /^GitHub Copilot, Subscription, Expires/ });
    // A sign-in that still works: its expiry in words, with the ordinary dot; amber only once it
    // has run out.
    await expect(copilot.locator(".settings-card-state")).toHaveText("Expires in 3 days");
    await expect(copilot.locator(".settings-card-dot")).toHaveAttribute("data-tone", "ok");
    await expect(copilot.locator(".b-choice-sub")).toHaveText("Not used yet");
    const model = body.getByRole("button", { name: "Default model gpt-5.5, OpenAI" });
    await expect(model).toHaveAccessibleDescription(
      "A new bot starts on this unless you choose another.",
    );
    await filled.click();
    await expect(heading(page)).not.toHaveText("Accounts");
    await page.getByTestId("settings").getByRole("button", { name: /^Back/ }).first().click();
    await expect(heading(page)).toHaveText("Accounts");
    await expect(filled).toBeFocused();
  });

  test("an account's row has the same edges with and without accounts found on the computer", async ({
    page,
  }) => {
    const edges = async (query: string) => {
      await openFixture(page, query, "dark");
      const settings = await open(page);
      if (query.includes("found")) await expect(settings.getByTestId("found")).toBeVisible();
      const box = (await settings.locator('[data-account="openai:work"]').boundingBox())!;
      await page.keyboard.press("Escape");
      return [box.x, box.x + box.width];
    };
    const without = await edges(ADMIN);
    expect(await edges(`${ADMIN}&found=1`)).toEqual(without);
  });

  test("Back from Connect returns to the button or the found row that opened it", async ({
    page,
  }) => {
    await openFixture(page, `${ADMIN}&accounts=none`, "dark");
    let settings = await open(page);
    const empty = settings.locator('.work-empty [data-open="connect"]');
    await empty.focus();
    await page.keyboard.press("Enter");
    await expect(heading(page)).not.toHaveText("Accounts");
    await page.getByTestId("settings").getByRole("button", { name: /^Back/ }).first().click();
    await expect(empty).toBeFocused();
    await openFixture(page, `${ADMIN}&found=1`, "dark");
    settings = await open(page);
    const row = settings.getByTestId("found").locator("[data-found]").first();
    const kind = await row.getAttribute("data-found");
    await row.click();
    await expect(heading(page)).not.toHaveText("Accounts");
    await page.getByTestId("settings").getByRole("button", { name: /^Back/ }).first().click();
    await expect(settings.locator(`[data-found="${kind}"]`)).toBeFocused();
  });

  test("Accounts on a read-only connection offers no Connect an account and no filled button", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&access=read`, "dark");
    const settings = await open(page);
    const body = settings.locator(".b-section-body");
    await expect(body.getByRole("button", { name: /^OpenAI · work,/ })).toBeVisible();
    await expect(body.locator('.button[data-variant="primary"]')).toHaveCount(0);
    await expect(body.getByRole("button", { name: "Connect an account" })).toHaveCount(0);
  });

  // One rule for every page one level down: Back returns focus to the row that opened it.
  test("Back from an account returns focus to its row", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await settings.getByRole("button", { name: "Accounts", exact: true }).click();
    const account = settings.locator("[data-account]").first();
    await account.click();
    await settings.getByRole("button", { name: "Back to accounts" }).click();
    await expect(account).toBeFocused();
  });
});

// A long default model's name wraps beside its line at phone width: the whole value and the
// chevron stay on the screen.
test.describe("a long default model at phone width", () => {
  test.use(contextFor(PHONE, "dark"));
  test("the value wraps and the chevron stays on the screen", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(
              change: (state: {
                accounts: { models: Array<{ id: string; name: string }> };
              }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          models: state.accounts.models.map((model) =>
            model.id === "gpt-5.5"
              ? { ...model, name: "GPT-5.5 Enterprise Preview with Extended Context" }
              : model,
          ),
        },
      })),
    );
    const settings = await open(page);
    await settings.getByRole("button", { name: "Accounts", exact: true }).click();
    const model = settings.getByRole("button", { name: /^Default model GPT-5\.5 Enterprise/ });
    await model.scrollIntoViewIfNeeded();
    const chevron = (await model.locator(".icon").last().boundingBox())!;
    expect(chevron.x + chevron.width).toBeLessThanOrEqual(PHONE.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      PHONE.width,
    );
    await expect(model.locator(".b-open-value")).toHaveText(
      "GPT-5.5 Enterprise Preview with Extended Context, OpenAI",
    );
    await picture(page, "settings-accounts-long-model-dark-phone.png");
  });
});
