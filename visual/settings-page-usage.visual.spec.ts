// Settings › Usage on the engine (#4655): the figures, the chart by subscription or by bot, View
// data, each plan's limits, and each bot's own trend. The fixture answers the engine's read with
// made-up runs (apps/desktop/src/fixture/usage.ts); its subscriptions and limits are set by
// usage-helpers.ts as the engine's client folds them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, picture, SIZES } from "./fixture.ts";
import { heading, openUsage, WIDE } from "./usage-helpers.ts";

for (const size of SIZES.filter(({ name }) => name === "phone").concat(WIDE)) {
  for (const theme of ["dark", "light"] as const) {
    if (size.phone && theme === "light") continue;
    test.describe(`Usage at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#4655: Usage: the figures, the chart by subscription, plan limits and the bots (${theme}, ${size.name})`, async ({
        page,
      }) => {
        const usage = await openUsage(page, theme);
        await expect(usage.getByTestId("usage-figure-total")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        await expect(usage.getByTestId("usage-chart")).toBeVisible();
        await expect(usage.getByTestId("limit")).toHaveCount(2);
        await expect(usage.getByTestId("usage-bot").first()).toBeVisible();
        await picture(page, `settings-page-usage-${theme}-${size.name}.png`);
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "phone").concat(SIZES[0]!)) {
  test.describe(`Usage with nothing in it at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#4654: Usage says nothing has been used yet before the first run, and to try another range or account after it (${size.name})`, async ({
      page,
    }) => {
      const none = await openUsage(page, "dark", "historynone");
      await expect(none.getByTestId("usage-empty")).toContainText("Nothing used yet");
      await expect(none.getByTestId("usage-empty")).toContainText(
        "What your bots use shows here after their first reply.",
      );
      await expect(none.getByTestId("usage-empty")).not.toContainText("Try a different");
      await picture(page, `settings-page-usage-nothing-yet-dark-${size.name}.png`);

      const empty = await openUsage(page, "dark", "historyempty");
      await expect(empty.getByTestId("usage-empty")).toContainText("No recorded usage");
      await expect(empty.getByTestId("usage-empty")).toContainText(
        "Try a different account or date range.",
      );
    });
  });
}

/** A second subscription of Codex by the name `label`, with its own limits. */
async function addShop(page: Page, label: string) {
  await page.evaluate((label) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => {
      const [codex, ...others] = state.accounts.accounts;
      const shop = { ...codex!, id: "codex:shop-2", label };
      const { limits } = state.usage!;
      const [first] = limits.providers;
      const windows = first!.windows.map((each) => ({ ...each, usedPercent: 10 }));
      const left = { ...first!, account: shop.id, windows };
      return {
        ...state,
        accounts: { ...state.accounts, accounts: [codex!, shop, ...others] },
        usage: {
          ...state.usage!,
          limits: { ...limits, providers: [...limits.providers, left] },
        },
      };
    });
  }, label);
}

/** Each period can be seen whole and pressed, beside the filter or under it, which keeps `name`. */
async function expectPeriodsInReach(page: Page, name: string) {
  const picker = page.getByTestId("usage-accounts");
  const periods = page.getByRole("radiogroup", { name: "Usage range" });
  const period = (each: string) => periods.getByRole("radio", { name: each, exact: true });
  const all = ["24h", "7d", "90d", "30d"];
  // All before the first press, which would scroll to one out of view.
  await expect(picker).toBeInViewport({ ratio: 1 });
  for (const each of all) await expect(period(each)).toBeInViewport({ ratio: 1 });
  for (const each of all) {
    await period(each).click();
    await expect(period(each)).toBeChecked();
    await expect(page.getByTestId("usage-report")).toBeVisible();
    await expect(picker).toHaveText(name);
  }
}

for (const size of SIZES.filter(({ name }) => name === "phone").concat(WIDE)) {
  test.describe(`Usage with a removed subscription at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#6724: Usage marks a removed subscription apart from a new one of its name, also where the name is cut (${size.name})`, async ({
      page,
    }) => {
      const usage = await openUsage(page, "dark", "historyremoved");
      const name = "Codex\u00a0·\u00a0Harbor Street bakery orders";
      const removed = `${name} (removed)`;
      await addShop(page, "Harbor Street bakery orders");
      const picker = page.getByTestId("usage-accounts");
      await picker.click();
      const list = page.getByRole("group", { name: "Compare providers" });
      await expect(list.getByRole("checkbox", { name, exact: true })).toBeChecked();
      await expect(list.getByRole("checkbox", { name: removed, exact: true })).toBeChecked();
      await picture(page, `settings-page-usage-removed-list-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      // Only the one there is now has a live limit.
      await expect(usage.getByTestId("limit")).toHaveCount(3);
      await expect(usage.getByTestId("limits")).not.toContainText("(removed)");

      const filter = (to: string) =>
        usage.getByRole("button", { name: `Filter to ${to}`, exact: true });
      const bot = (who: string) => usage.getByTestId("usage-bot").filter({ hasText: who });
      await filter(name).click();
      await expect(picker).toHaveText(name);
      await expectPeriodsInReach(page, name);
      await expect(bot("Pip")).toBeVisible();
      await expect(bot("Otto")).toBeVisible();
      await usage.getByTestId("usage-all").click();
      await filter(removed).click();
      await expect(picker).toHaveText(removed);
      await expect(bot("Pip")).toHaveCount(0);
      await expect(bot("Otto")).toContainText(removed);
      // Where the filter is too narrow for both, the name gives way and the mark doesn't. At phone
      // width it goes across the page, and both fit.
      const cut = (part: string) =>
        picker.locator(part).evaluate((shown) => shown.scrollWidth > shown.clientWidth);
      expect(await cut("span:first-child")).toBe(!size.phone);
      expect(await cut(".u-scope-mark")).toBe(false);
      await expect(picker.locator(".u-scope-mark")).toBeInViewport({ ratio: 1 });
      await expectPeriodsInReach(page, removed);
      await picture(page, `settings-page-usage-removed-filter-dark-${size.name}.png`);

      await usage.getByTestId("usage-all").click();
      await bot("Otto").click();
      await expect(usage.locator(".u-key").filter({ hasText: removed })).toHaveCount(1);
      await expect(usage.getByTestId("usage-bot-accounts")).toContainText(removed);
      await expect(usage.getByTestId("usage-work").filter({ hasText: removed })).toContainText(
        "Weekly cleanup",
      );
      await expect(
        usage.getByTestId("usage-bot-accounts").getByRole("button", { name: "Harbor Street" }),
      ).toHaveCount(1);
      await picture(page, `settings-page-usage-removed-bot-dark-${size.name}.png`);
    });

    test(`#6724: a name longer than the page is cut, and every period stays in reach (${size.name})`, async ({
      page,
    }) => {
      const usage = await openUsage(page, "dark", "historyremoved");
      const label = "Harbor Street bakery orders and weekend deliveries";
      const name = `Codex\u00a0·\u00a0${label}`;
      await addShop(page, label);
      await usage.getByRole("button", { name: `Filter to ${name}`, exact: true }).click();
      const shown = page.getByTestId("usage-accounts").locator("span");
      await expect(shown).toHaveText(name);
      expect(await shown.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
      await expectPeriodsInReach(page, name);
    });
  });
}

/** Between a phone and the smallest desktop window, where the sidebar leaves the page 424 px. */
const BETWEEN = { name: "720", width: 720, height: 900 };

test.describe("Usage in a narrow window with the sidebar", () => {
  test.use(contextFor(BETWEEN));

  test("#6724: Usage keeps every period in reach beside a long name in a narrow window with the sidebar", async ({
    page,
  }) => {
    const usage = await openUsage(page, "dark", "historyremoved");
    const removed = "Codex\u00a0·\u00a0Harbor Street bakery orders (removed)";
    await addShop(page, "Harbor Street bakery orders");
    await usage.getByRole("button", { name: `Filter to ${removed}`, exact: true }).click();
    const picker = page.getByTestId("usage-accounts");
    // 688 is the narrowest window with the sidebar.
    for (const width of [688, BETWEEN.width]) {
      await page.setViewportSize({ width, height: BETWEEN.height });
      await expect(picker.locator(".u-scope-mark")).toBeInViewport({ ratio: 1 });
      await expectPeriodsInReach(page, removed);
    }
    await picture(page, "settings-page-usage-removed-filter-dark-720.png");
    // Where both fit, they stay on one row.
    await page.setViewportSize({ width: 800, height: BETWEEN.height });
    await expectPeriodsInReach(page, removed);
    const [name, periods] = await Promise.all([
      picker.boundingBox(),
      page.getByRole("radiogroup", { name: "Usage range" }).boundingBox(),
    ]);
    expect(periods!.x).toBeGreaterThan(name!.x + name!.width);
  });
});

test.describe("Usage on the engine", () => {
  test.use(contextFor(WIDE));

  test("#4655: each large figure chooses what the chart, the table and the bots show", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const strokes = () =>
      usage
        .locator(".u-stroke")
        .evaluateAll((lines) => lines.map((line) => line.getAttribute("d")).join());
    const drawn = new Set([await strokes()]);
    const cost = usage.getByTestId("usage-figure-cost");
    await cost.click();
    await expect(cost).toHaveAttribute("aria-pressed", "true");
    await expect(usage.getByTestId("usage-figure-total")).toHaveAttribute("aria-pressed", "false");
    // Some of Otto's runs are on its agent's default, which has no published price.
    await expect(cost.locator("small")).toHaveText(/^Not a bill · Prices cover \d+% of tokens$/);
    await expect(usage.locator(".u-head-note")).toHaveText("API equivalent");
    await expect(usage.getByTestId("usage-bot").first().locator(".u-bot-total")).toHaveText(/^\$/);
    await expect(usage.locator(".u-ruler").first()).toHaveText(/^\$/);
    drawn.add(await strokes());
    await usage.getByTestId("usage-figure-cached").click();
    await expect(usage.locator(".u-head-note")).toHaveText("Cached input");
    drawn.add(await strokes());
    expect(drawn.size).toBe(3);
  });

  test("#4655: View data is a real table, and a day before counting began is never 0", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    // The range is the title row's action.
    await page.getByRole("radio", { name: "90d" }).click();
    await usage.getByTestId("usage-view-data").click();
    const table = usage.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(91);
    await expect(table.getByRole("columnheader")).toHaveText(["Date", "Codex", "Claude Code"]);
    // Counting began 60 days before: the oldest days are unknown.
    await expect(table.getByRole("row").last().getByRole("cell")).toHaveText([
      "–Not counted yet",
      "–Not counted yet",
    ]);
    await expect(table.getByRole("row").nth(1).getByRole("cell").first()).toHaveText(/^[\d,]+$/);
    await expect(usage.getByTestId("usage-foot")).toContainText(
      / · Counted from [A-Z][a-z]{2} \d+$/,
    );
    await picture(page, "settings-page-usage-table-dark-1440.png");
  });

  test("#4655: the arrow keys give each day's values on the chart", async ({ page }) => {
    const usage = await openUsage(page);
    const track = usage.getByRole("slider", {
      name: "Inspect daily total tokens. Use the arrow keys.",
    });
    await track.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(track).toHaveAttribute(
      "aria-valuetext",
      /^[A-Z][a-z]{2}, Nov 15, Codex [\d,]+, Claude Code [\d,]+$/,
    );
    await expect(usage.getByTestId("usage-tip")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(usage.getByTestId("usage-tip")).toBeHidden();
  });

  test("#4655: lines are solid, and dashed where the system asks for more than colour", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const dashes = () =>
      usage
        .locator(".u-stroke")
        .evaluateAll((lines) => lines.map((line) => getComputedStyle(line).strokeDasharray));
    expect(await dashes()).toEqual(["none", "none"]);
    // macOS's own setting for it, as the desktop app says it.
    await page.evaluate(() => document.documentElement.toggleAttribute("data-differentiate-color"));
    // Drawn from the last line to the first: the first stays solid, and the other is dashed.
    expect(await dashes()).toEqual(["7px, 5px", "none"]);
    await expect(usage.locator(".u-key svg").first()).toBeVisible();
  });

  test("#4655: work that reported nothing or has no price is a gap and a dash, never 0", async ({
    page,
  }) => {
    const usage = await openUsage(page, "dark", "historygaps");
    const track = usage.getByRole("slider");
    await track.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(track).toHaveAttribute("aria-valuetext", /, Claude Code not reported$/);
    // Claude Code's line breaks at that day; Codex's doesn't.
    const breaks = (account: string) =>
      usage
        .locator(`[data-line="${account}"] .u-stroke`)
        .evaluate((line) => line.getAttribute("d")!.split("M").length - 1);
    expect(await breaks("claude:claude")).toBe(2);
    expect(await breaks("codex:codex")).toBe(1);
    const bot = (name: string) => usage.getByTestId("usage-bot").filter({ hasText: name });
    await expect(bot("Quartermaster").locator(".u-bot-total")).toHaveText("Not reported");
    await expect(bot("Deleted bots").locator(".u-bot-total")).toHaveText(/^[\d.]+[KM]$/);
    await usage.getByTestId("usage-figure-cost").click();
    await expect(bot("Deleted bots").locator(".u-bot-total")).toHaveText("–");
    await expect(bot("Deleted bots")).toHaveAccessibleName(/No published price/);
    // Only that bot's work: nothing to add up, and it says why.
    await bot("Quartermaster").click();
    await expect(usage.getByTestId("usage-figure-total").locator("b")).toHaveText("–");
    await expect(usage.getByTestId("usage-figure-cost").locator("small")).toHaveText(
      "Not reported",
    );
    await expect(usage.getByTestId("usage-empty")).toContainText("Not reported");
    await picture(page, "settings-page-usage-unreported-dark-1440.png");
  });

  test("#4655: what the figures count, the tokens in full and what is missing are behind the i", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const about = usage.getByRole("button", { name: "How usage is calculated" });
    await about.click();
    const sheet = page.getByRole("dialog", { name: "How usage is calculated" });
    await expect(sheet.getByTestId("usage-breakdown").locator(".sp-row")).toHaveText([
      /^New input[\d,]+$/,
      /^Cached input[\d,]+$/,
      /^Output[\d,]+$/,
      /^Total tokens[\d,]+$/,
    ]);
    // The value's note is the figure's own.
    const note = /Not a bill · Prices cover \d+% of tokens/;
    await expect(usage.getByTestId("usage-figure-cost")).toHaveText(note);
    await expect(sheet.locator(".sp-row", { hasText: "Estimated value" })).toHaveText(note);
    await expect(sheet).toContainText("You aren't being charged this amount.");
    await expect(sheet.getByTestId("usage-notes")).toContainText(
      /runs? didn't report what .* reported only part .* Read \d+:\d\d\s[AP]M\.$/,
    );
    await picture(page, "settings-page-usage-about-dark-1440.png");
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(about).toBeFocused();
  });

  test("#4655: while another range is read, the last one's figures are gone", async ({ page }) => {
    const usage = await openUsage(page, "dark", "historywait");
    await expect(usage.getByTestId("usage-report")).toBeVisible();
    await page.getByRole("radio", { name: "7d" }).click();
    await expect(usage.getByTestId("usage-reading")).toBeVisible();
    await expect(usage).toHaveAttribute("aria-busy", "true");
    await expect(usage.getByTestId("usage-report")).toHaveCount(0);
    await expect(usage.getByTestId("usage-bots")).toHaveCount(0);
    await expect(usage.getByTestId("limit")).toHaveCount(2);
    // Back to the range read before: read anew, and shown.
    await page.getByRole("radio", { name: "30d" }).click();
    await expect(usage.getByTestId("usage-report")).toBeVisible();
  });

  test("#4655: which providers count: all, some, never none, and the list closes by itself", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const picker = page.getByTestId("usage-accounts");
    await expect(picker).toHaveText("All providers");
    await picker.click();
    const list = page.getByRole("group", { name: "Compare providers" });
    await list.getByLabel("Codex").uncheck();
    await expect(picker).toHaveText("Claude Code");
    await expect(usage.locator(".u-key")).toHaveText(["Claude Code"]);
    // The last one stays.
    await expect(list.getByLabel("Claude Code")).toBeDisabled();
    await list.getByRole("button", { name: "Select all" }).click();
    await expect(picker).toHaveText("All providers");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(picker).toBeFocused();
    // Focus that moves on puts it away too.
    await picker.click();
    await usage.getByTestId("usage-figure-cached").focus();
    await expect(list).toBeHidden();
    // The legend chooses one as well, and back.
    await usage.getByRole("button", { name: "Filter to Codex" }).click();
    await expect(picker).toHaveText("Codex");
    await usage.getByTestId("usage-all").click();
    await expect(picker).toHaveText("All providers");
    await expect(picker).toBeFocused();
  });

  test("#4655: lines by bot; deleted bots are one line; a bot opens its own page and back", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    await usage.getByRole("radio", { name: "Bots" }).click();
    await expect(usage.locator(".u-key")).toContainText(["Pip", "Otto", "Marlow"]);
    await picture(page, "settings-page-usage-bots-dark-1440.png");
    const bots = usage.getByTestId("usage-bot");
    await expect(bots.filter({ hasText: "Deleted bots" })).toHaveCount(1);
    const pip = bots.filter({ hasText: "Pip" });
    await expect(pip).toContainText("Codex");
    await pip.click();
    await expect(heading(page)).toHaveText("Pip");
    await expect(heading(page)).toBeFocused();
    await expect(usage.locator(".u-key")).toHaveText(["Codex"]);
    await expect(usage.getByTestId("usage-bots")).toHaveCount(0);
    // What its use went to: its own work alone.
    const work = usage.getByTestId("usage-work-row");
    await expect(work).toHaveCount(2);
    await expect(work.first()).toHaveText("Draft the spring newsletter9 runs69%");
    // The subscription its runs were on.
    await expect(usage.getByTestId("usage-bot-accounts")).toHaveText("CodexChatGPT Pro");
    await picture(page, "settings-page-usage-bot-dark-1440.png");
    await usage.getByRole("radio", { name: "Sources" }).click();
    await expect(work).toHaveText(["Your messages13 runs · 1 not reported100%"]);
    await page.getByRole("button", { name: "Back to Usage" }).click();
    await expect(usage.locator('.u-bot[data-bot="pip"]')).toBeFocused();
  });

  test("#4655: plan limits show what is left of each window and when it resets", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const codex = usage.locator('[data-testid="limit"][data-account="codex:codex"]');
    await expect(codex.locator(".u-plan-name")).toHaveText("CodexChatGPT Pro");
    await expect(codex.getByRole("meter")).toHaveCount(2);
    await expect(codex.getByRole("meter").first()).toHaveAccessibleName(
      "Codex, 5 hours: 79% left, resets in 2h 19m",
    );
    await usage.getByRole("button", { name: "How resets work" }).click();
    await expect(usage.getByTestId("usage-resets")).toContainText(
      "Each subscription has its own clock.",
    );
  });

  test("#4655: every window a plan reports is shown, one past its reset with no number", async ({
    page,
  }) => {
    const now = NOW.getTime();
    const usage = await openUsage(page, "dark", "", [
      { label: "Opus", usedPercent: 91, resetAt: now + 90 * 3_600_000 },
      { label: "Week", usedPercent: 12, resetAt: now + 20 * 3_600_000 },
      { label: "72h", usedPercent: 99, resetAt: now - 60_000 },
    ]);
    const claude = usage.locator('[data-testid="limit"][data-account="claude:claude"]');
    await expect(claude.getByRole("meter")).toHaveCount(4);
    await expect(claude.locator(".u-plan-extra .u-quota-label")).toHaveText([
      "Opus",
      "Weekly",
      "3 days",
    ]);
    await expect(claude.getByTestId("limit-waiting")).toContainText("Awaiting new reading");
    await expect(claude.getByTestId("limit-waiting")).not.toContainText("%");
    await picture(page, "settings-page-usage-windows-dark-1440.png");
  });

  test("#4655: a plan's row opens its subscription, and its way back is to Usage", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const open = usage.getByRole("button", { name: "Open Claude Code" });
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("subscription")).toHaveAttribute("data-account", "claude:claude");
    await page.getByRole("button", { name: "Back to Usage" }).click();
    await expect(open).toBeFocused();
    // The whole row is one press.
    await usage.locator('[data-testid="limit"][data-account="codex:codex"] .u-plan-name').click();
    await expect(page.getByTestId("subscription")).toHaveAttribute("data-account", "codex:codex");
  });

  test("#5506: See usage on a subscription's page counts that one alone, and View all usage all of them", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const picker = page.getByTestId("usage-accounts");
    await usage.getByRole("button", { name: "Open Claude Code" }).click();
    await page.getByRole("button", { name: "See usage" }).click();
    await expect(heading(page)).toHaveText("Usage");
    await expect(heading(page)).toBeFocused();
    await expect(picker).toHaveText("Claude Code");
    await expect(usage.locator(".u-key")).toHaveText(["Claude Code"]);
    // Changed there, it stays changed; asked for all, it is all.
    await usage.getByTestId("usage-all").click();
    await expect(picker).toHaveText("All providers");
    await usage.getByRole("button", { name: "Open Codex" }).click();
    await page.getByRole("button", { name: "See usage" }).click();
    await expect(picker).toHaveText("Codex");
    await page.locator(".b-nav-item", { hasText: "Providers" }).click();
    await page.getByRole("button", { name: "View all usage" }).click();
    await expect(picker).toHaveText("All providers");
  });

  /** The subscriptions there are now: another window removed the others. */
  const only = (page: Page, id: string) =>
    page.evaluate((id) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          accounts: state.accounts.accounts.filter((account) => account.id === id),
        },
      }));
    }, id);

  test("#5506: the sheet says why the value is a dash", async ({ page }) => {
    const usage = await openUsage(page, "dark", "historygaps");
    await usage.getByTestId("usage-bot").filter({ hasText: "Quartermaster" }).click();
    await usage.getByRole("button", { name: "How usage is calculated" }).click();
    const sheet = page.getByRole("dialog", { name: "How usage is calculated" });
    await expect(sheet.locator(".sp-row", { hasText: "Estimated value" })).toHaveText(
      /Not reported–$/,
    );
  });

  test("#5506: a chosen subscription that is removed, unused in the range, still has a name", async ({
    page,
  }) => {
    const usage = await openUsage(page, "dark", "historyempty");
    await usage.getByRole("button", { name: "Open Codex" }).click();
    await page.getByRole("button", { name: "See usage" }).click();
    await expect(page.getByTestId("usage-accounts")).toHaveText("Codex");
    await only(page, "claude:claude");
    await expect(page.getByTestId("usage-accounts")).toHaveText("A removed provider");
    await usage.getByTestId("usage-all").click();
    await expect(page.getByTestId("usage-accounts")).toHaveText("All providers");
    // With one left there is nothing to choose: the keyboard is on the title, not on nothing.
    await expect(page.getByTestId("usage-accounts")).toBeDisabled();
    await expect(heading(page)).toBeFocused();
  });

  test("#5506: See usage of the only subscription offers nothing more to show", async ({
    page,
  }) => {
    const usage = await openUsage(page, "dark", "historyempty");
    await only(page, "codex:codex");
    await usage.getByRole("button", { name: "Open Codex" }).click();
    await page.getByRole("button", { name: "See usage" }).click();
    await expect(page.getByTestId("usage-accounts")).toHaveText("All providers");
    await expect(usage.getByTestId("usage-all")).toHaveCount(0);
  });

  test("#4655: a run that ends is counted: read again, once a minute at most", async ({ page }) => {
    const usage = await openUsage(page);
    await expect(usage.getByTestId("usage-report")).toBeVisible();
    // From here every read is counted, and one of Pip's tasks runs.
    const work = (status: "running" | "idle") =>
      page.evaluate((status) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            pip: (state.tasksByBot.pip ?? []).map((task, i) =>
              i === 0 ? { ...task, status } : task,
            ),
          },
        }));
      }, status);
    await page.evaluate(() => {
      const shown = window as unknown as {
        reads: number;
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      };
      shown.reads = 0;
      const invoke = shown.clawtrateFixture.invoke.bind(shown.clawtrateFixture);
      shown.clawtrateFixture.invoke = (command) => {
        if (command.type === "readUsageHistory") shown.reads += 1;
        return invoke(command);
      };
    });
    const reads = () => page.evaluate(() => (window as unknown as { reads: number }).reads);
    await work("running");
    expect(await reads()).toBe(0);
    // More than a minute after the last reading, the run ends.
    await page.clock.setFixedTime(NOW.getTime() + 61_000);
    await work("idle");
    await expect.poll(reads).toBe(1);
    // Its figures stay while they are read again.
    await expect(usage.getByTestId("usage-report")).toBeVisible();
    // Another run ends within that minute: nothing is read once the page has drawn it.
    const drawn = () =>
      page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))),
          ),
      );
    await drawn();
    await work("running");
    await drawn();
    await work("idle");
    await drawn();
    expect(await reads()).toBe(1);
  });

  test("#4655: a plan's limits read a while ago say when", async ({ page }) => {
    const usage = await openUsage(page);
    const codex = usage.locator('[data-testid="limit"][data-account="codex:codex"]');
    await expect(codex).not.toContainText("Read ");
    await page.evaluate(
      (updatedAt) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          usage: { ...state.usage!, limits: { ...state.usage!.limits, updatedAt } },
        }));
      },
      NOW.getTime() - 20 * 60_000,
    );
    await expect(codex.locator(".u-plan-name small")).toHaveText(
      /^ChatGPT Pro · Read \d+:\d\d\s[AP]M$/,
    );
  });

  test("#4655: out of reach, the figures are gone and each plan says so", async ({ page }) => {
    const usage = await openUsage(page);
    await expect(usage.getByTestId("usage-report")).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "disconnected" },
      }));
    });
    await expect(usage.getByTestId("usage-status")).toContainText("Can't reach this Mac");
    await expect(usage.getByTestId("usage-report")).toHaveCount(0);
    await expect(usage.getByTestId("usage-bots")).toHaveCount(0);
    await expect(usage.getByTestId("limit-silent")).toHaveCount(2);
    await expect(usage.getByRole("meter")).toHaveCount(0);
  });

  test("#4655: an engine without the read shows the plans' limits alone", async ({ page }) => {
    const usage = await openUsage(page, "dark", "nohistory");
    await expect(usage.getByTestId("limit")).toHaveCount(2);
    await expect(usage.getByTestId("usage-report")).toHaveCount(0);
    await expect(usage.getByTestId("usage-bots")).toHaveCount(0);
    await expect(page.getByRole("radiogroup", { name: "Usage range" })).toHaveCount(0);
    await picture(page, "settings-page-usage-limits-only-dark-1440.png");
  });

  test("#4655: a failed read says so, with Try again, beside the limits", async ({ page }) => {
    const usage = await openUsage(page, "dark", "historyfail");
    await expect(usage.getByTestId("usage-status")).toContainText(
      "Couldn't read what your bots used",
    );
    await expect(usage.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(usage.getByTestId("limit")).toHaveCount(2);
  });
});

test.describe("Usage on a phone", () => {
  const phone = SIZES.find(({ name }) => name === "phone")!;
  test.use(contextFor(phone));

  test("#5506: at phone width Providers and Bots go across the card, a half each", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    const across = await usage.locator('[data-choice="usage-lines"]').evaluate((choice) => ({
      card: choice.parentElement!.clientWidth,
      choice: choice.getBoundingClientRect().width,
      halves: [...choice.querySelectorAll("button")].map((each) => Math.round(each.offsetWidth)),
    }));
    expect(across.choice).toBeCloseTo(across.card, 0);
    expect(across.halves[0]).toBe(across.halves[1]);
  });
});
