// A bot's weekly limit in Settings › Usage (#4659): the button in the list of bots, the rows on a
// bot's own page, and the dialog that sets, changes and removes it, in every state. The fixture
// answers as the engine would (apps/desktop/src/fixture/usage.ts): Otto used 1,640,000 tokens this
// week, Marlow 562,000 and the others none.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, WeekLimit } from "../packages/core/src/index.ts";
import { contextFor, escapeSettings, expect, NOW, picture, SIZES, type Theme } from "./fixture.ts";
import { heading, openUsage, WIDE } from "./usage-helpers.ts";

/** When the week that has `NOW`, a Monday, begins and ends. */
const THIS_MONDAY = new Date("2026-11-16T00:00:00-05:00").getTime();
const NEXT_MONDAY = new Date("2026-11-23T00:00:00-05:00").getTime();
const LONG = "Quartermaster of the Family Calendar and Errands";

const limit = (tokens: number, more: Partial<WeekLimit> = {}): WeekLimit => ({
  tokens,
  pause: true,
  held: true,
  ...more,
});

type Fixture = {
  sent: BridgeCommand[];
  invoke(command: { type: string }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

/** Usage with every bot's limit known, as an engine that can hold one says it: none but `limits`. */
async function openLimits(
  page: Page,
  limits: Record<string, WeekLimit> = {},
  { theme = "dark" as Theme, week = "", admin = true } = {},
) {
  const usage = await openUsage(page, theme, week && `&week=${week}`);
  await page.evaluate(
    ({ limits, admin }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, canManage: admin },
        bots: state.bots.map((bot) => ({ ...bot, weekLimit: limits[bot.id] ?? null })),
        accounts: {
          ...state.accounts,
          bindings: state.accounts.bindings.map((binding) => {
            const agent = binding.botId === "marlow" ? "claude" : "codex";
            return { ...binding, provider: agent, account: `${agent}:${agent}` };
          }),
        },
      }));
    },
    { limits, admin },
  );
  return usage;
}

const button = (page: Page, bot: string) =>
  page.locator(`[data-testid="week-limit-open"][data-bot="${bot}"]`);
const dialog = (page: Page) => page.getByTestId("week-limit");
const says = (page: Page) => page.getByTestId("week-limit-says");
const field = (page: Page) => dialog(page).getByLabel("Tokens a week");
/** One of the dialog's two menus, by its name and what it shows. */
const menu = (page: Page, name: string) => dialog(page).getByRole("button", { name });
const notice = (page: Page) => page.locator(".u-page > .rail-notice");
/** The limits sent to the engine, in order. */
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((command) =>
      command.type === "setBotWeekLimit" ? [{ botId: command.botId, limit: command.limit }] : [],
    ),
  );
/** Otto's limit as someone else has just set or removed it. */
const setLimit = (page: Page, weekLimit: WeekLimit | null) =>
  page.evaluate((weekLimit) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, weekLimit } : bot)),
    }));
  }, weekLimit);
/** Opens a bot's own page from the list. */
async function openBot(page: Page, bot: string) {
  await page.locator(`.u-bot[data-bot="${bot}"]`).click();
  return page.getByTestId("week-limit-rows");
}

const PHONE = SIZES.find(({ name }) => name === "phone")!;

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A bot's weekly limit at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));
      const shot = (page: Page, name: string) =>
        picture(page, `settings-page-usage-limit-${name}-${theme}-${size.name}.png`);

      test(`#4659: each bot's button says Set limit, Edit limit or Paused (${theme}, ${size.name})`, async ({
        page,
      }) => {
        const usage = await openLimits(
          page,
          { otto: limit(1_500_000), marlow: limit(4_000_000) },
          { theme },
        );
        await expect(button(page, "otto")).toHaveText("Paused");
        await expect(button(page, "otto")).toHaveAccessibleName(
          "Edit limit for Otto, new work paused",
        );
        await expect(button(page, "marlow")).toHaveText("Edit limit");
        await expect(button(page, "pip")).toHaveText("Set limit");
        // One that used nothing is listed too, after those that did, so it can have a limit.
        const idle = usage.locator('.u-bot[data-bot="quartermaster"]');
        await expect(idle).toContainText(LONG);
        await expect(idle.locator(".u-bot-total")).toHaveText("0");
        await usage.getByTestId("usage-bots").scrollIntoViewIfNeeded();
        await shot(page, "list");
      });

      test("#5506: an idle bot without an account shows its description in Usage", async ({
        page,
      }) => {
        const usage = await openLimits(page, {}, { theme });
        const idle = usage.locator('.u-bot[data-bot="quartermaster"]');
        await expect(idle.locator("small")).toHaveText("Codex");
        const description = "householdlogisticsandcalendarcoordination";
        await page.evaluate((theme) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => (bot.id === "quartermaster" ? { ...bot, theme } : bot)),
            accounts: {
              ...state.accounts,
              bindings: state.accounts.bindings.filter(({ botId }) => botId !== "quartermaster"),
            },
          }));
        }, description);
        await expect(idle.locator("small")).toHaveText(description);
        await expect(idle).toHaveAccessibleName(`${LONG}, ${description}, 0. Open its usage.`);
        const name = idle.locator(".u-bot-name");
        expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      });

      test(`#4832: a bot with no use in a time not all counted says so, never 0 (${theme}, ${size.name})`, async ({
        page,
      }) => {
        const usage = await openLimits(page, {}, { theme });
        const idle = usage.locator('.u-bot[data-bot="quartermaster"]');
        await expect(idle.locator(".u-bot-total")).toHaveText("0");
        // Counting began 60 days before.
        await page.getByRole("radio", { name: "90d" }).click();
        await expect(idle.locator(".u-bot-total")).toHaveText("–");
        await expect(idle.locator(".u-bot-total")).toHaveAttribute("title", "Not counted yet");
        await expect(idle).toHaveAccessibleName(/, Not counted yet\. Open its usage\.$/);
        await usage.getByTestId("usage-bots").scrollIntoViewIfNeeded();
        await shot(page, "not-counted");
        // One made since then has used nothing, and that is known.
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          const createdAt = Date.now() - 24 * 60 * 60 * 1000;
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) =>
              bot.id === "quartermaster" ? { ...bot, createdAt } : bot,
            ),
          }));
        });
        await expect(idle.locator(".u-bot-total")).toHaveText("0");
        await expect(idle).toHaveAccessibleName(/, 0\. Open its usage\.$/);
      });

      test(`#4832: a limit changed since the dialog opened is said once, and the next Save goes through (${theme}, ${size.name})`, async ({
        page,
      }) => {
        await openLimits(page, { otto: limit(4_000_000) }, { theme });
        await button(page, "otto").click();
        await field(page).fill("5000000");
        await setLimit(page, limit(3_000_000));
        const save = dialog(page).getByRole("button", { name: "Save changes" });
        await save.click();
        await expect(dialog(page).getByRole("alert")).toHaveText("Its limit was changed since.");
        await expect(field(page)).toHaveValue("5,000,000");
        expect(await sent(page)).toEqual([]);
        await shot(page, "changed");
        await save.click();
        await expect(dialog(page)).toHaveCount(0);
        const five = { tokens: 5_000_000, pause: true, once: false };
        expect((await sent(page)).map((each) => each.limit)).toEqual([five]);
        // Undo puts back what was there: theirs.
        await notice(page).getByRole("button", { name: "Undo" }).click();
        const theirs = { tokens: 3_000_000, pause: true, once: false };
        await expect
          .poll(async () => (await sent(page)).map((each) => each.limit))
          .toEqual([five, theirs]);
      });

      test(`#4659: the dialog starts with no number, says what happens at the one typed, and saves it (${theme}, ${size.name})`, async ({
        page,
      }) => {
        await openLimits(page, {}, { theme });
        await button(page, "otto").click();
        await expect(dialog(page)).toBeVisible();
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveValue("");
        await expect(says(page)).toContainText(
          "Choose how many tokens Otto can use in a week across all its subscriptions.",
        );
        await expect(says(page)).toContainText("1.64M used");
        await expect(dialog(page).getByText(/^Used last week: (at least )?[\d,]+$/)).toBeVisible();
        await expect(dialog(page).getByRole("button", { name: "Remove limit" })).toHaveCount(0);
        await shot(page, "new");
        await field(page).fill("5,000,000");
        await expect(says(page)).toContainText(
          "Otto can use up to 5,000,000 tokens across all its subscriptions.",
        );
        await expect(says(page)).toContainText("3,360,000 tokens left this week.");
        await expect(page.getByTestId("week-limit-ends")).toHaveText(
          /^Resets Mon, Nov 23, 12:00\sAM\. Runs that have already started, or are waiting, still finish\.$/,
        );
        await shot(page, "typed");
        await dialog(page).getByRole("button", { name: "Set limit" }).click();
        await expect(dialog(page)).toHaveCount(0);
        expect(await sent(page)).toEqual([
          { botId: "otto", limit: { tokens: 5_000_000, pause: true, once: false } },
        ]);
        await expect(button(page, "otto")).toHaveText("Edit limit");
        await expect(button(page, "otto")).toBeFocused();
        await expect(notice(page)).toContainText("Otto · Weekly limit saved");
        await shot(page, "saved");
      });

      test(`#4659: a limit already used says new work pauses at once, in the dialog and on the bot's page (${theme}, ${size.name})`, async ({
        page,
      }) => {
        await openLimits(page, { otto: limit(1_500_000) }, { theme });
        const rows = await openBot(page, "otto");
        await expect(rows).toContainText("New work paused");
        await expect(rows).toContainText(
          "1.64M of 1.5M tokens across all its subscriptions · Pause new work",
        );
        await expect(rows).toContainText("1,640,000 tokens");
        await expect(button(page, "otto")).toHaveText("Edit limit");
        await shot(page, "bot-paused");
        await button(page, "otto").click();
        await expect(field(page)).toHaveValue("1,500,000");
        // It is paused already; only a change to its limit could pause it now.
        const state = says(page).locator(".wl-state");
        await expect(state).toHaveText("New work is paused.");
        await expect(dialog(page).getByRole("button", { name: "Save changes" })).toBeVisible();
        await shot(page, "paused");
        await field(page).fill("1,200,000");
        await expect(state).toHaveText("New work will pause immediately.");
        await field(page).fill("1500000");
        await expect(state).toHaveText("New work is paused.");
      });
    });
  }

  test.describe(`A bot's weekly limit, each state, at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#4659: warning only, and a limit for this week alone, say so on the bot's page (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, {
        otto: limit(1_500_000, { pause: false }),
        marlow: limit(4_000_000, { until: NEXT_MONDAY }),
      });
      // Warned, it still takes work: not Paused.
      await expect(button(page, "otto")).toHaveText("Edit limit");
      let rows = await openBot(page, "otto");
      await expect(rows).toContainText("Limit reached");
      await expect(rows).toContainText(
        "1.64M of 1.5M tokens across all its subscriptions · Warn only",
      );
      await button(page, "otto").click();
      await expect(menu(page, "At the limit: Warn me")).toBeVisible();
      await expect(says(page)).toContainText(
        "Warn me when Otto reaches 1,500,000 tokens across all its subscriptions.",
      );
      await expect(says(page)).toContainText("Otto has already used this many this week.");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(button(page, "otto")).toBeFocused();
      await page.getByRole("button", { name: "Back to Usage" }).click();
      rows = await openBot(page, "marlow");
      await expect(rows).toContainText("This week only");
      await button(page, "marlow").click();
      await expect(menu(page, "Duration: This week only")).toBeVisible();
      await expect(page.getByTestId("week-limit-ends")).toHaveText(
        /^Ends Mon, Nov 23, 12:00\sAM\. /,
      );
      await picture(page, `settings-page-usage-limit-once-dark-${size.name}.png`);
    });

    test(`#4659: a one-week limit says it replaces the weekly one (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { otto: limit(4_000_000) });
      await button(page, "otto").click();
      await menu(page, "Duration: Every week").press("Enter");
      await page.getByRole("menuitemradio", { name: "This week only" }).press("Enter");
      await expect(menu(page, "Duration: This week only")).toBeFocused();
      await expect(page.getByTestId("week-limit-ends")).toContainText(
        "This replaces its weekly limit.",
      );
      await dialog(page).getByRole("button", { name: "Save changes" }).click();
      await expect(notice(page)).toContainText("Otto · Limited for this week");
      expect(await sent(page)).toEqual([
        { botId: "otto", limit: { tokens: 4_000_000, pause: true, once: true } },
      ]);
    });

    test(`#4659: a one-week limit whose week is over is none (${size.name})`, async ({ page }) => {
      await openLimits(page, { otto: limit(1_000_000, { until: THIS_MONDAY }) });
      await expect(button(page, "otto")).toHaveText("Set limit");
    });

    test(`#4659: runs that weren't counted make every figure "At least" (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { otto: limit(4_000_000) }, { week: "uncounted" });
      const rows = await openBot(page, "otto");
      await expect(rows).toContainText(
        "At least 1.64M of 4M tokens across all its subscriptions · Pause new work",
      );
      await expect(rows).toContainText("2 runs weren't counted");
      await expect(rows).toContainText("At least 1,640,000 tokens");
      await button(page, "otto").click();
      await expect(says(page)).toContainText("At least 1.64M used");
      await expect(says(page)).toContainText(
        "At most 2,360,000 tokens left this week. 2 runs weren't counted.",
      );
      await picture(page, `settings-page-usage-limit-uncounted-dark-${size.name}.png`);
    });

    test(`#4659: a bot whose agent doesn't say its tokens has the button off, why, and the daily limit instead (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { marlow: limit(4_000_000, { held: false }) }, { week: "unreported" });
      await expect(button(page, "otto")).toBeDisabled();
      const why =
        "Codex doesn't say how many tokens a run used, so a weekly limit can't be held there.";
      await expect(button(page, "otto")).toHaveAccessibleDescription(why);
      const rows = await openBot(page, "otto");
      await expect(rows).toContainText(why);
      await expect(button(page, "otto")).toBeDisabled();
      await picture(page, `settings-page-usage-limit-unreported-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Back to Usage" }).click();
      // One set before its bot moved to such an agent can only be taken off.
      const kept = await openBot(page, "marlow");
      await kept.getByRole("button", { name: "Remove limit" }).click();
      await expect(kept).toContainText("No weekly limit");
      expect(await sent(page)).toEqual([{ botId: "marlow", limit: null }]);
      await kept.getByRole("button", { name: "daily run limit" }).click();
      await expect(page.getByTestId("bot-settings")).toBeVisible();
    });

    test(`#4659: a Member sees the limits, no button, and who can change them (${size.name})`, async ({
      page,
    }) => {
      const usage = await openLimits(page, { otto: limit(1_500_000) }, { admin: false });
      await expect(page.getByTestId("week-limit-open")).toHaveCount(0);
      await expect(usage.locator(".u-bot-state")).toHaveText("Paused");
      const who = "Only an Owner or a Manager can change a bot's limit.";
      await expect(usage).toContainText(who);
      const rows = await openBot(page, "otto");
      await expect(rows).toContainText(
        "1.64M of 1.5M tokens across all its subscriptions · Pause new work",
      );
      await expect(usage).toContainText(who);
      await expect(rows.getByRole("button")).toHaveCount(0);
      await picture(page, `settings-page-usage-limit-member-dark-${size.name}.png`);
    });

    test(`#4659: a long name and the largest number fit, and a number past it is refused beside its field (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { quartermaster: limit(1_000_000_000_000) });
      await button(page, "quartermaster").click();
      await expect(field(page)).toHaveValue("1,000,000,000,000");
      await expect(says(page)).toContainText(
        `${LONG} can use up to 1,000,000,000,000 tokens across all its subscriptions.`,
      );
      const fits = () => dialog(page).evaluate((shown) => shown.scrollWidth <= shown.clientWidth);
      expect(await fits()).toBe(true);
      expect(await field(page).evaluate((input) => input.scrollWidth <= input.clientWidth)).toBe(
        true,
      );
      await picture(page, `settings-page-usage-limit-long-dark-${size.name}.png`);
      for (const refused of ["1000000000001", "999", "1.5", "a few", "", "1,00"]) {
        await field(page).fill(refused);
        await field(page).press("Enter");
        await expect(dialog(page).getByRole("alert")).toHaveText(
          "Use a whole number from 1,000 to 1,000,000,000,000.",
        );
        await expect(field(page)).toBeFocused();
      }
      expect(await sent(page)).toEqual([]);
    });

    test(`#4659: from the keyboard alone: open, set, undo, set again, remove, undo (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page);
      await button(page, "otto").focus();
      await page.keyboard.press("Enter");
      await expect(field(page)).toBeFocused();
      await page.keyboard.type("4000000");
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toHaveCount(0);
      await expect(button(page, "otto")).toBeFocused();
      await expect(button(page, "otto")).toHaveText("Edit limit");
      await notice(page).getByRole("button", { name: "Undo" }).press("Enter");
      await expect(button(page, "otto")).toHaveText("Set limit");
      await button(page, "otto").press("Enter");
      await field(page).fill("4,000,000");
      await field(page).press("Enter");
      await expect(button(page, "otto")).toHaveText("Edit limit");
      await button(page, "otto").press("Enter");
      await dialog(page).getByRole("button", { name: "Remove limit" }).press("Enter");
      await expect(button(page, "otto")).toHaveText("Set limit");
      await expect(notice(page)).toContainText("Otto's limit removed");
      await expect(button(page, "otto")).toBeFocused();
      await notice(page).getByRole("button", { name: "Undo" }).press("Enter");
      await expect(button(page, "otto")).toHaveText("Edit limit");
      const four = { tokens: 4_000_000, pause: true, once: false };
      expect((await sent(page)).map((each) => each.limit)).toEqual([four, null, four, null, four]);
    });

    test(`#4659: Undo leaves a limit someone else has set since (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page);
      await button(page, "otto").click();
      await field(page).fill("4000000");
      await field(page).press("Enter");
      await expect(notice(page)).toBeVisible();
      await setLimit(page, limit(1_000_000));
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await expect(notice(page)).toContainText("Its limit was changed since.");
      expect(await sent(page)).toHaveLength(1);
      await expect(button(page, "otto")).toHaveText("Paused");
    });

    test(`#4832: Remove, and a limit someone else set, changed again or removed, each say it once (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { otto: limit(4_000_000) });
      const said = dialog(page).getByRole("alert");
      const press = (name: string) => dialog(page).getByRole("button", { name }).click();
      await button(page, "otto").click();
      await setLimit(page, limit(4_000_000, { pause: false }));
      await press("Remove limit");
      await expect(said).toHaveText("Its limit was changed since.");
      // Changed once more before the next press: said again.
      await setLimit(page, limit(2_000_000));
      await press("Remove limit");
      await expect(said).toHaveText("Its limit was changed since.");
      expect(await sent(page)).toEqual([]);
      await press("Remove limit");
      await expect(dialog(page)).toHaveCount(0);
      expect((await sent(page)).map((each) => each.limit)).toEqual([null]);
      // Set by someone else while the dialog for a first limit was open.
      await button(page, "otto").click();
      await field(page).fill("5000000");
      await setLimit(page, limit(3_000_000));
      await field(page).press("Enter");
      await expect(said).toHaveText("Its limit was changed since.");
      // And to what was typed: nothing is left to save.
      await setLimit(page, limit(5_000_000));
      await field(page).press("Enter");
      await expect(dialog(page)).toHaveCount(0);
      expect(await sent(page)).toHaveLength(1);
    });

    test(`#7083: Return holds the weekly limit and keeps the keyboard through a refusal (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page, { marlow: limit(3_000_000, { until: NEXT_MONDAY }) });
      type Pending = { clawtrateFixture: Fixture; refuseLimit(): void };
      await page.evaluate(() => {
        const host = window as unknown as Pending;
        const fixture = host.clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = (command) =>
          command.type === "setBotWeekLimit"
            ? new Promise((_, reject) => {
                host.refuseLimit = () => reject(new Error("The disk is full."));
              })
            : invoke(command);
      });
      await button(page, "marlow").click();
      await field(page).fill("4,000,000");
      await field(page).press("Enter");
      await expect(field(page)).not.toBeEditable();
      await expect(field(page)).toBeFocused();
      await page.keyboard.type("9");
      await expect(field(page)).toHaveValue("4,000,000");
      const atLimit = menu(page, "At the limit: Pause new work");
      const duration = menu(page, "Duration: This week only");
      await expect(atLimit).toBeDisabled();
      await expect(duration).toBeDisabled();
      await picture(dialog(page), `settings-page-usage-limit-saving-dark-${size.name}.png`);
      await page.evaluate(() => (window as unknown as Pending).refuseLimit());
      await expect(dialog(page).getByRole("alert")).toHaveText("The disk is full.");
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toBeEditable();
      await expect(field(page)).toHaveValue("4,000,000");
      await expect(atLimit).toBeEnabled();
      await expect(duration).toBeEnabled();
    });

    test(`#4659: a limit the engine refuses stays in the dialog with its reason (${size.name})`, async ({
      page,
    }) => {
      await openLimits(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
        clawtrateFixture.invoke = (command) =>
          command.type === "setBotWeekLimit"
            ? Promise.reject(new Error("The disk is full."))
            : invoke(command);
      });
      await button(page, "otto").click();
      await field(page).fill("4000000");
      await dialog(page).getByRole("button", { name: "Set limit" }).click();
      await expect(dialog(page).getByRole("alert")).toHaveText("The disk is full.");
      await expect(field(page)).toHaveValue("4,000,000");
      await expect(dialog(page).getByRole("button", { name: "Set limit" })).toBeEnabled();
    });
  });
}

/** Three Codex plans' five-hour limits, by how much of each is used. */
const PLANS = { home: 100, work: 95, spare: 14 };
type Plan = keyof typeof PLANS;
/** The engine's three plans, with Otto on `on`; `read`, how many minutes ago each was read. */
const ottoOn = (page: Page, on: Plan, read: Partial<Record<Plan, number>> = {}) =>
  page.evaluate(
    ({ on, plans, read, now }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const names = Object.keys(plans).map((id) => ({
        id: `codex:${id}`,
        label: id[0]!.toUpperCase() + id.slice(1),
        usedPercent: plans[id as keyof typeof plans],
        ago: read[id as keyof typeof plans],
      }));
      clawtrateFixture.setState((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          accounts: names.map(({ id, label }) => ({ ...state.accounts.accounts[0]!, id, label })),
          bindings: state.accounts.bindings.map((binding) =>
            binding.botId === "otto"
              ? { ...binding, provider: "codex", account: `codex:${on}` }
              : binding,
          ),
        },
        usage: {
          ...state.usage!,
          limits: {
            ...state.usage!.limits,
            providers: names.map(({ id, label, usedPercent, ago }) => ({
              provider: "codex",
              account: id,
              displayName: label,
              windows: [
                {
                  label: "5-hour",
                  usedPercent,
                  resetAt: now + 2 * 3_600_000,
                  ...(ago === undefined ? {} : { readAt: now - ago * 60_000 }),
                },
              ],
              error: null,
            })),
          },
        },
      }));
    },
    { on, plans: PLANS, read, now: NOW.getTime() },
  );

for (const size of [WIDE, PHONE]) {
  test.describe(`A plan's limit in a chat at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`#6732: a chat warns only about the plan its bot runs on, and Usage keeps all three (${size.name})`, async ({
      page,
    }) => {
      const usage = await openUsage(page);
      await ottoOn(page, "spare");
      const left = usage.getByTestId("limit").locator(".u-quota b");
      await expect(left).toHaveText(["0%", "5%", "86%"]);
      await escapeSettings(page);
      const note = page.getByTestId("limit-note");
      await expect(page.locator(".composer")).toBeVisible();
      await expect(note).toHaveCount(0);
      await ottoOn(page, "home");
      await expect(note).toHaveText(/^Codex\u00a0·\u00a0Home reports its 5-hour limit reached/);
      await ottoOn(page, "work");
      await expect(note).toHaveText(/^Codex\u00a0·\u00a0Work reports 95% of its 5-hour limit used/);
      await ottoOn(page, "spare");
      await expect(note).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+,");
      const row = page.locator(".b-nav-item", { hasText: "Usage" });
      if (!(await usage.isVisible())) await row.click();
      await expect(left).toHaveText(["0%", "5%", "86%"]);
    });

    test(`#6734: a chat's limit warning has the time of its own plan's reading (${size.name})`, async ({
      page,
    }) => {
      const usage = await openUsage(page);
      await ottoOn(page, "home", { home: 20, work: 60, spare: 40 });
      const read = usage.getByTestId("limit").locator(".u-plan-name small");
      await expect(read).toHaveText([/Read 5:20 PM$/, /Read 4:40 PM$/, /Read 5:00 PM$/]);
      await escapeSettings(page);
      const note = page.getByTestId("limit-note");
      await expect(note).toContainText("limit reached, as of 5:20 PM. It resets Nov 16.");
      // Only another plan is read again.
      await ottoOn(page, "home", { home: 20, work: 0, spare: 40 });
      await expect(note).toContainText("limit reached, as of 5:20 PM. It resets Nov 16.");
      await picture(page, `limit-note-own-reading-dark-${size.name}.png`);
      await ottoOn(page, "work", { home: 20, work: 60, spare: 40 });
      await expect(note).toContainText("5-hour limit used, as of 4:40 PM.");
      // With no time known for it, none is said.
      await ottoOn(page, "home", { work: 0 });
      await expect(note).toContainText("limit reached. It resets Nov 16.");
    });
  });
}

test.describe("An engine that can't hold a weekly limit", () => {
  test.use(contextFor(WIDE));

  test("#4659: an older engine shows no button, no row and no bot that used nothing", async ({
    page,
  }) => {
    const usage = await openUsage(page);
    await expect(usage.getByTestId("usage-bots")).toBeVisible();
    await expect(page.getByTestId("week-limit-open")).toHaveCount(0);
    await expect(usage.locator('.u-bot[data-bot="quartermaster"]')).toHaveCount(0);
    await page.locator('.u-bot[data-bot="otto"]').click();
    await expect(heading(page)).toHaveText("Otto");
    await expect(page.getByTestId("week-limit-rows")).toHaveCount(0);
  });
});
