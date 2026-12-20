// Usage and warning budgets in the fixture (docs/design/controls.md, sections
// 16 to 19): the states a development gateway cannot reach, proved here on
// made-up figures, and how the pages behave for the keyboard, a screen reader
// and a read-only connection. The fixture answers the bridge's usage commands
// as the engine does (apps/desktop/src/fixture/usage.ts).
import { expect, test, type Page } from "@playwright/test";
import { contextFor, NOW, openFixture, OTTO_DISK, settingsPage, settle } from "./fixture.ts";

const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=write`;
const PAGE = `${PANE}&uview=usage`;

test.use(contextFor({ name: "1440", width: 1440, height: 900 }, "light"));

const usage = (page: Page) => page.getByTestId("usage-page");

async function settingsUsageWaiting(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Usage", exact: true }).click();
  return settings;
}

/** From now on, the fixture's host answers every usage report busy, or fails it. */
const answerReadsWith = (page: Page, answer: "busy" | "fail") =>
  page.evaluate((answer) => {
    const bridge = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const original = bridge.invoke.bind(bridge);
    bridge.invoke = (command) =>
      command.type !== "readUsage"
        ? original(command)
        : answer === "busy"
          ? Promise.resolve({ busy: true })
          : Promise.reject(new Error("usage.cost timed out after 60 seconds."));
  }, answer);

async function settingsUsage(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Usage", exact: true }).click();
  await expect(settings.getByTestId("usage-all")).toBeVisible();
  return settings;
}

test("F-232: a period with a missing price shows the cost as Partial, never a computed or zero cost (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&usage=partial`, "light");
  await expect(page.getByTestId("usage-cost")).toHaveText("About $3.29 · Partial");
  await expect(page.getByTestId("usage-cost-hint")).toHaveText(
    "Partial: 2 usage records have no price configured.",
  );
});

test("the Usage row's one grey line: the budget when there is one, else the week's use; the cost and the time on the page (fixture)", async ({
  page,
}) => {
  const line = page.getByTestId("usage-row").locator(".c-stack-value");
  await openFixture(page, PANE, "light");
  await expect(line).toHaveText("1.64M of 2.5M tokens this week");
  await openFixture(page, `${PANE}&budget=none`, "light");
  await expect(line).toHaveText("1.64M tokens this week");
  await expect(page.getByTestId("usage-row")).not.toContainText("$");
  await expect(page.getByTestId("usage-row")).not.toContainText(/as of|PM|AM/);
});

test("F-232: cost unavailable is a state, not a zero, on the page; the row says only the tokens (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PANE}&usage=nocost`, "light");
  // The row's one grey line is the week's tokens; the cost lives on the Usage page.
  await expect(page.getByTestId("usage-row")).toContainText("tokens this week");
  await expect(page.getByTestId("usage-row")).not.toContainText("$");
  await page.getByTestId("usage-row").click();
  await expect(page.getByTestId("usage-cost")).toHaveText("Unavailable");
  await expect(page.getByTestId("usage-cost-hint")).toHaveText(
    /^Cost unavailable: the gateway has no price configured for what was used, as of /,
  );
  // A figure read again for the same period, and the read failed: the row keeps its figure (the
  // Usage page says the refresh failed).
  await openFixture(page, `${PANE}&usage=computing`, "light");
  const line = page.getByTestId("usage-row").locator(".c-stack-value");
  // The bot's budget, as its one grey line (the product desk's design).
  await expect(line).toHaveText("1.64M of 2.5M tokens this week so far");
  await answerReadsWith(page, "fail");
  await expect(line).toHaveText("1.64M of 2.5M tokens this week so far");
});

test("F-232: a figure still being counted says so, with its total marked so far (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&usage=computing`, "light");
  await expect(page.getByTestId("usage-counting")).toHaveText(
    "Some of the gateway's records are still being counted.",
  );
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens so far");
  await expect(page.getByTestId("usage-tasks")).toContainText("Still being counted");
  // The cost and the budget's count carry the same state, never a settled estimate.
  await expect(page.getByTestId("usage-cost")).toHaveText("About $3.29 so far");
  await expect(page.getByTestId("budget-meter")).toContainText("tokens this week so far");
  const settings = await settingsUsage(page);
  await expect(settings.getByTestId("usage-all-tokens")).toHaveText(/^[\d,]+ so far$/);
  await expect(settings.getByTestId("usage-all-cost")).toHaveText("About $11.05 so far");
  // That it is still being counted is said once, by By bot's heading.
  await expect(settings.locator(".c-group-when").last()).toHaveText("still being counted");
});

test("F-233: the context of the open task is the gateway's figure, and what fills it reads as unavailable", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  await expect(page.getByTestId("usage-context")).toContainText(
    "'Disk almost full on the media box'",
  );
  await expect(page.getByTestId("usage-context")).toContainText(
    /tokens in the latest prompt, of the model's 128,000$/,
  );
  await expect(usage(page)).toContainText(
    "The latest prompt the gateway reported for this task, against the model's context window; a reply's output isn't part of it. Breakdown unavailable: what fills it, history, memory or tools, isn't reported.",
  );
});

test("S16 the budget comes first, and keeps its own period when the figures show another", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  const groups = await usage(page).locator(".b-group").allTextContents();
  expect(groups).toContain("Budget");
  expect(groups).toContain("Usage");
  expect(groups.indexOf("Budget")).toBeLessThan(groups.indexOf("Usage"));
  await expect(usage(page)).not.toContainText("same figure");
  // Today's figures beside a weekly budget: the budget still says it is this week's.
  await usage(page).getByRole("radio", { name: "Today" }).click();
  await expect(usage(page).getByRole("radio", { name: "Today" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByTestId("budget-meter")).toContainText("tokens this week");
  await usage(page).getByRole("radio", { name: "This week" }).click();
  await expect(page.getByTestId("budget-meter")).toContainText(
    "1,640,000 of 2,500,000 tokens this week",
  );
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens");
  await expect(page.getByTestId("budget-meter").getByRole("meter")).toHaveAccessibleName(
    "Otto's weekly budget: 1,640,000 of 2,500,000 tokens this week",
  );
});

test("S17 a budget is a warning everywhere, and says so", async ({ page }) => {
  await openFixture(page, `${PAGE}&budget=reached`, "light");
  await expect(page.getByTestId("shown-only").first()).toHaveText("Shown only");
  const reached =
    "Otto has reached its weekly warning budget. Runs continue when this warning appears: nothing stops Otto, here or in other apps, channels or routines.";
  await expect(page.getByTestId("budget-reached")).toHaveText(reached);
  await expect(page.getByTestId("budget-reached-note")).toContainText(reached);
  // Past 100 percent the meter is a warning's colour, not a stop's.
  await expect(page.getByTestId("budget-meter")).toHaveAttribute("data-tone", "warn");
  const all = await page.locator("body").innerText();
  expect(all).not.toMatch(/won't send|didn't start|was stopped|held until|refused/i);
});

test("F-396: at 80 percent the meter warns with its numbers, and the task gets one line that agrees (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&budget=warn`, "light");
  await expect(page.locator('.c-meter[data-tone="warn"] [role="meter"]')).toHaveCount(1);
  await expect(page.getByTestId("budget-meter")).toContainText(
    "1,640,000 of 2,000,000 tokens this week",
  );
  await expect(page.getByTestId("budget-warned")).toHaveText(
    "Otto has used 82% of its weekly budget.",
  );
  await expect(page.getByTestId("budget-line")).toHaveText(
    "Otto has used 82% of its weekly budget: 1,640,000 of 2,000,000 tokens.",
  );
  await expect(page.getByTestId("budget-reached-note")).toHaveCount(0);
});

test("S17 a Daily budget is labelled and counted daily", async ({ page }) => {
  await openFixture(page, `${PAGE}&budget=daily`, "light");
  await expect(page.getByTestId("budget-meter")).toContainText("295,200 of 400,000 tokens today");
  await page.getByTestId("budget-edit").click();
  await expect(
    page.getByTestId("budget-form").getByRole("radio", { name: "Daily" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("S17 the budget form says what it takes, refuses what it can't keep, and saves only when right", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&budget=none`, "light");
  await expect(page.getByTestId("budget-none")).toContainText("No budget.");
  await page.getByTestId("budget-new").click();
  const field = page.getByTestId("budget-tokens");
  await expect(field).toBeFocused();
  // Behind the field's "i", and its description (#798); the warning stays in view.
  await expect(field).toHaveAccessibleDescription(/^A whole number of 1,000 or more: /);
  await expect(page.getByTestId("budget-form")).toContainText(
    "A warning only: nothing on the gateway stops a bot at its budget.",
  );
  await expect(page.getByTestId("budget-save")).toBeDisabled();
  await field.fill("900");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Enter a whole number of 1,000 or more.")).toBeVisible();
  await expect(page.getByTestId("budget-save")).toBeDisabled();
  await expect(field).toBeFocused();
  await field.fill("2,000,000");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await page.getByTestId("budget-save").click();
  await expect(page.getByTestId("work-announcer")).toHaveText("Budget saved");
  await expect(page.getByTestId("budget-meter")).toContainText(
    "1,640,000 of 2,000,000 tokens this week",
  );
  await expect(page.getByTestId("budget-line")).toBeVisible();
});

test("S17 Escape cancels the budget form, and the period choice is one radio group with one tab stop", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  await page.getByTestId("budget-edit").click();
  const form = page.getByTestId("budget-form");
  await expect(form.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await form.getByRole("radio", { name: "Weekly" }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(form.getByRole("radio", { name: "Daily" })).toHaveAttribute("aria-checked", "true");
  await expect(form.getByRole("radio", { name: "Daily" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(form.getByRole("radio", { name: "Weekly" })).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("budget-tokens").focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("budget-form")).toHaveCount(0);
  await expect(page.getByTestId("budget-meter")).toBeVisible();
  // The period: Home and End go to the ends, and the figures follow.
  const period = usage(page).getByRole("radiogroup", { name: "Period" });
  await period.getByRole("radio", { name: "This week" }).focus();
  await page.keyboard.press("Home");
  await expect(period.getByRole("radio", { name: "Today" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByTestId("usage-total")).toHaveText("295,200 tokens");
});

test("S17 Raise budget above the composer opens the bot's budget form; Back returns to the Usage row", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&budget=reached`, "light");
  await page.getByTestId("raise-from-composer").click();
  await expect(page.getByTestId("budget-form")).toBeVisible();
  await expect(page.getByTestId("budget-tokens")).toBeFocused();
  await page.getByTestId("budget-tokens").fill("3000000");
  await page.getByTestId("budget-save").click();
  await expect(page.getByTestId("budget-meter")).toContainText(
    "1,640,000 of 3,000,000 tokens this week",
  );
  await expect(page.getByTestId("budget-reached-note")).toHaveCount(0);
  await usage(page).getByRole("button", { name: "Back to settings" }).click();
  await expect(page.getByTestId("usage-row")).toBeFocused();
});

test("S17 each Raise budget above the composer opens the form, also after the form was cancelled", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&budget=reached`, "light");
  await page.getByTestId("raise-from-composer").click();
  await expect(page.getByTestId("budget-form")).toBeVisible();
  await page.getByTestId("budget-form").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("budget-form")).toHaveCount(0);
  await page.getByTestId("raise-from-composer").click();
  await expect(page.getByTestId("budget-form")).toBeVisible();
  await expect(page.getByTestId("budget-tokens")).toBeFocused();
});

test("a read-only connection sees every figure and budget, and is offered no budget change", async ({
  page,
}) => {
  await openFixture(
    page,
    `scene=access-pinned&${OTTO_DISK}&panel=open&tab=settings&uview=usage&budget=reached`,
    "light",
  );
  await expect(page.getByTestId("budget-meter")).toBeVisible();
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens");
  await expect(page.getByTestId("budget-edit")).toHaveCount(0);
  await expect(page.getByTestId("budget-reached-note")).toContainText(
    "Otto has reached its weekly warning budget.",
  );
  await expect(page.getByTestId("raise-from-composer")).toHaveCount(0);
  const settings = await settingsUsage(page);
  // Read-only, a row is a value, heard as it reads.
  await expect(settings.locator('[data-budget="bot:otto"]')).toContainText(
    /^Otto.*1,640,000 of 1,600,000 tokens this week/,
  );
  await expect(settings.getByTestId("budget-add")).toHaveCount(0);
});

test("S17 a saved budget's row in Settings opens its own form; Escape returns to the row", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  const row = settings.locator('[data-budget="bot:otto"] button');
  await expect(row).toHaveAccessibleName(
    /^Otto · weekly · .* tokens this week\. Shown only\. Change\.$/,
  );
  await row.click();
  const form = settings.getByTestId("budget-edit-form");
  await expect(form.getByTestId("budget-tokens")).toBeFocused();
  await expect(form.getByTestId("budget-tokens")).toHaveValue("2,500,000");
  await expect(form.getByRole("radio", { name: "Weekly" })).toHaveAttribute("aria-checked", "true");
  await expect(settings.getByTestId("budget-target")).toHaveCount(0);
  await expect(page.getByTestId("settings")).not.toContainText("Add a budget");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await expect(row).toBeFocused();
  // The routine's row opens the routine's form.
  await settings.locator('[data-budget="routine:weekly-cleanup"] button').click();
  await expect(settings.getByTestId("budget-edit-form")).toContainText("routine Weekly cleanup");
  // Escape in Add a budget's target choice closes that form, not Settings, and returns to Add a budget.
  await page.keyboard.press("Escape");
  await settings.getByTestId("budget-add").click();
  await settings.getByTestId("budget-target").focus();
  await page.keyboard.press("Escape");
  await expect(settings.first()).toBeVisible();
  await expect(settings.getByTestId("budget-add-form")).toHaveCount(0);
  await expect(settings.getByTestId("budget-add")).toBeFocused();
});

test("F-234: a saved routine budget whose routine now shares a task says its count is unavailable, can't be saved again, and can be removed (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=retargeted`, "light");
  const settings = await settingsUsage(page);
  const row = settings.locator('[data-budget="routine:weekly-cleanup"]');
  await expect(row.getByRole("button")).toHaveAccessibleName(
    /^Routine Weekly cleanup \(Otto\) · daily · 200,000 tokens today, count unavailable/,
  );
  await row.getByRole("button").click();
  const form = settings.getByTestId("budget-edit-form");
  await form.getByTestId("budget-tokens").fill("300,000");
  await expect(form.getByTestId("budget-save")).toBeDisabled();
  await form.getByTestId("budget-remove").click();
  await expect(row).toHaveCount(0);
});

test("F-237: each settled bar names its own time, and each saved budget its own time zone (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=ages`, "light");
  const settings = await settingsUsage(page);
  const bots = settings.getByTestId("usage-bots");
  await expect(
    bots.getByRole("listitem", { name: "Pip: 379,000 tokens, as of 4:39 PM" }),
  ).toHaveCount(1);
  await expect(
    bots.getByRole("listitem", { name: "Otto: 1,640,000 tokens, as of 5:39 PM" }),
  ).toHaveCount(1);
  // A time zone not this device's is in its row's value and its whole line; this device's is not.
  await expect(
    settings.locator('[data-budget="routine:weekly-cleanup"] button'),
  ).toHaveAccessibleName(/200,000 tokens today · Asia\/Tokyo/);
  await expect(settings.locator('[data-budget="bot:otto"] button')).toHaveAccessibleName(
    /2,500,000 tokens this week\. Shown only/,
  );
});

test("F-234: a failed read of the routines is said and can be tried again, never shown as no routines (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=routinesfail`, "light");
  const settings = await settingsUsage(page);
  await settings.getByTestId("budget-add").click();
  const error = settings.getByTestId("routines-error");
  await expect(error).toContainText(
    "Couldn't read the routines: cron.list timed out after 60 seconds.",
  );
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(
    settings.getByTestId("budget-target").locator("option", { hasText: "Weekly cleanup" }),
  ).toHaveCount(1);
  await expect(settings.getByTestId("routines-error")).toHaveCount(0);
});

test("S17 a save that ends after another budget's form was opened leaves that form open (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  // The host answers budget changes only when the test says.
  await page.evaluate(() => {
    const bridge = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        releaseSave?: () => void;
      }
    ).clawtrateFixture;
    const original = bridge.invoke.bind(bridge);
    bridge.invoke = (command) =>
      command.type !== "changeBudget"
        ? original(command)
        : new Promise((resolve) => {
            (window as unknown as { releaseSave: () => void }).releaseSave = () =>
              resolve(original(command));
          });
  });
  await settings.locator('[data-budget="bot:otto"] button').click();
  await settings.getByTestId("budget-edit-form").getByTestId("budget-tokens").fill("3,000,000");
  await settings.getByTestId("budget-edit-form").getByTestId("budget-save").click();
  // Meanwhile, the routine's budget is opened.
  await settings.locator('[data-budget="routine:weekly-cleanup"] button').click();
  await expect(settings.getByTestId("budget-edit-form")).toContainText("routine Weekly cleanup");
  await page.evaluate(() => (window as unknown as { releaseSave: () => void }).releaseSave());
  await expect(settings.locator('[data-budget="bot:otto"]')).toContainText("3,000,000 tokens");
  await expect(settings.getByTestId("budget-edit-form")).toContainText("routine Weekly cleanup");
});

test("F-235: provider limits carry their window, reset, the gateway's time and no account (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  const limit = settings.getByTestId("limit");
  await expect(limit).toHaveCount(1);
  await expect(limit.locator(".c-limit-which")).toHaveText("OpenAI · Weekly");
  await expect(limit.locator(".c-limit-share")).toHaveText("62% used");
  await expect(limit.locator(".c-limit-reset")).toHaveText("Resets Nov 17.");
  // The gateway's time, once, by the group's heading.
  await expect(settings.locator(".c-group-when").first()).toHaveText("as of 5:38 PM");
  const silent = settings.getByTestId("limit-silent");
  await expect(silent.locator(".c-limit-which")).toHaveText("xAI");
  await expect(silent.locator(".c-limit-figures")).toHaveText("No limits reported");
  // Which account a limit is about is behind the heading's "i".
  await expect(
    settings.getByRole("button", { name: "About Provider limits" }),
  ).toHaveAccessibleDescription(/The gateway doesn't say which of your accounts a limit is about/);
  await expect(
    settings.getByRole("meter", { name: "OpenAI's weekly limit: 62% used, as of 5:38 PM" }),
  ).toHaveCount(1);
});

test("Usage is cards in the design's order: the limits, the period's totals, By bot, By source, then Budgets, with no filled button (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  const section = settings.getByTestId("usage-section");
  const labels = await section.locator("h4.b-group").allInnerTexts();
  const order = ["Provider limits", "Every bot · This week", "By bot", "By source", "Budgets"].map(
    (name) => labels.findIndex((label) => label.startsWith(name)),
  );
  expect(order.every((at) => at >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // The period's totals: the tokens and the cost, each its own tile.
  await expect(section.locator(".c-tile dt")).toHaveText(["Tokens", "Cost"]);
  // Usage has no filled button; Add a budget is a quiet pill named for what it adds.
  await expect(section.locator('button[data-variant="primary"]')).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Add a budget" })).toHaveText("Add");
  // The period chosen names the totals' label.
  await section.getByRole("radio", { name: "Today" }).click();
  await expect(section.locator("h4.b-group").nth(order[1]!)).toContainText("Today");
});

for (const [name, size] of [
  ["desktop", { width: 1440, height: 900 }],
  ["phone", { width: 390, height: 844 }],
] as const)
  test(`F-235: a provider limit's share large, then its bar and when it resets, at ${name} width (fixture)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
    const settings = await settingsUsage(page);
    const limit = settings.getByTestId("limit");
    const px = (selector: string, property: string) =>
      limit
        .locator(selector)
        .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);
    // Its share is the card's large figure, with "used" beside it in the quieter size; the reset
    // is a grey line under the bar.
    await expect(limit.locator(".c-limit-big")).toHaveText("62%");
    const big = parseFloat(await px(".c-limit-big", "font-size"));
    expect(big).toBeGreaterThan(parseFloat(await px(".c-limit-which", "font-size")));
    // "used" beside it in the row's quieter size, the reset in the grey line's.
    expect(parseFloat(await px(".c-limit-share", "font-size"))).toBeLessThan(big);
    expect(await px(".c-limit-reset", "font-size")).toBe("13px");
    const bar = await limit.getByRole("meter").boundingBox();
    expect(bar!.height).toBe(6);
    const shareBox = (await limit.locator(".c-limit-share").boundingBox())!;
    const resetBox = (await limit.locator(".c-limit-reset").boundingBox())!;
    expect(shareBox.y + shareBox.height).toBeLessThanOrEqual(bar!.y + 1);
    expect(resetBox.y).toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
    // Everything fits the width: nothing is cut or scrolls sideways.
    const share = (await limit.locator(".c-limit-share").boundingBox())!;
    const reset = (await limit.locator(".c-limit-reset").boundingBox())!;
    expect(reset.x + reset.width).toBeLessThanOrEqual(bar!.x + bar!.width + 1);
    expect(share.x).toBeGreaterThanOrEqual(bar!.x - 1);
    expect(
      await settings
        .getByTestId("usage-section")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });

type FixtureWindow = { label: string; usedPercent: number; resetAt: number | null };

/** From now on, the gateway reports these providers' limits (the core's parsed shape). */
const reportLimits = (
  page: Page,
  providers: Array<{ provider: string; displayName: string; windows: FixtureWindow[] }>,
) =>
  page.evaluate(
    (next) =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(
              change: (state: { usage: { limits: { providers: unknown[] } } }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        usage: {
          ...state.usage,
          limits: {
            ...state.usage.limits,
            providers: next.map((each) => ({ ...each, error: null })),
          },
        },
      })),
    providers,
  );

/** A token's colour as the page computes it. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

test("F-235: a provider limit's meter carries the reported share as its value and fill, and turns to the warning colour at 80% (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  const muted = await tokenColor(page, "--text-muted");
  const warn = await tokenColor(page, "--warn");
  expect(muted).not.toBe(warn);
  // 79.6 is shown as "80% used", and is coloured as shown: the number and the bar never disagree.
  for (const [used, shown, colour] of [
    [79, 79, muted],
    [79.6, 80, warn],
    [80, 80, warn],
  ] as const) {
    await reportLimits(page, [
      {
        provider: "openai",
        displayName: "OpenAI",
        windows: [{ label: "Weekly", usedPercent: used, resetAt: null }],
      },
    ]);
    const meter = settings.getByRole("meter", {
      name: `OpenAI's Weekly limit: ${shown}% used, as of 5:38 PM`,
    });
    await expect(meter).toHaveCount(1);
    await expect(meter).toHaveAttribute("aria-valuemin", "0");
    await expect(meter).toHaveAttribute("aria-valuemax", "100");
    await expect(meter).toHaveAttribute("aria-valuenow", String(used));
    await expect(settings.getByTestId("limit").locator(".c-limit-share")).toHaveText(
      `${shown}% used`,
    );
    const fill = meter.locator("span");
    const bar = (await meter.boundingBox())!;
    const filled = (await fill.boundingBox())!;
    expect(Math.abs(filled.width - (bar.width * used) / 100)).toBeLessThanOrEqual(1);
    expect(await fill.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(colour);
  }
});

test.describe("on a phone", () => {
  test.use(contextFor({ name: "phone", width: 390, height: 844, phone: true }, "light"));

  test("F-235: each window reads in the app's words, a long provider name wraps, and nothing overflows (fixture)", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
    const settings = await settingsUsage(page);
    const name = "Northwind Regional Language Models Cooperative";
    const day = (date: string) => new Date(`${date}T12:00:00-05:00`).getTime();
    await reportLimits(page, [
      {
        provider: "northwind",
        displayName: name,
        windows: [
          { label: "5h", usedPercent: 41, resetAt: day("2026-11-17") },
          { label: "168h", usedPercent: 78, resetAt: day("2026-11-23") },
          { label: "37h", usedPercent: 12, resetAt: day("2026-11-18") },
          // A window the provider gave no label or reset: the core names it "Limit" (parseLimits).
          { label: "Limit", usedPercent: 55, resetAt: null },
        ],
      },
    ]);
    const rows = settings.getByTestId("limit");
    await expect(rows).toHaveCount(4);
    // Titled and said in the app's words: "168h" is weekly; an unnamed window is a plain limit. A
    // reset within a day is said as a time, a later one as a date.
    const expected = [
      ["5-hour", "5-hour ", "41% used", "Resets tomorrow at 12:00 PM."],
      ["Weekly", "weekly ", "78% used", "Resets Nov 23."],
      ["37-hour", "37-hour ", "12% used", "Resets Nov 18."],
      ["Limit", "", "55% used", null],
    ] as const;
    for (const [i, [label, word, share, reset]] of expected.entries()) {
      const row = rows.nth(i);
      await expect(row.locator(".c-limit-which")).toHaveText(`${name} · ${label}`);
      await expect(row.locator(".c-limit-share")).toHaveText(share);
      if (reset) await expect(row.locator(".c-limit-reset")).toHaveText(reset);
      else await expect(row.locator(".c-limit-reset")).toHaveCount(0);
      await expect(row.getByRole("meter")).toHaveAccessibleName(
        `${name}'s ${word}limit: ${share}, as of 5:38 PM`,
      );
      // Nothing in the row is cut or reaches past the section, and the share and reset never overlap.
      const fits = await row.evaluate((el) => {
        const section = el.closest('[data-testid="usage-section"]')!.getBoundingClientRect();
        return [el, ...el.querySelectorAll("*")].every((each) => {
          const box = each.getBoundingClientRect();
          return (
            each.scrollWidth <= each.clientWidth + 1 &&
            box.left >= section.left - 1 &&
            box.right <= section.right + 1
          );
        });
      });
      expect(fits, `row ${label} fits`).toBe(true);
      if (reset) {
        const a = (await row.locator(".c-limit-share").boundingBox())!;
        const b = (await row.locator(".c-limit-reset").boundingBox())!;
        expect(b.y >= a.y + a.height - 1 || b.x >= a.x + a.width).toBe(true);
      }
    }
    // The long name wraps instead of being shortened.
    const which = rows.first().locator(".c-limit-which");
    expect(await which.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(20);
    expect(
      await settings
        .getByTestId("usage-section")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  });
});

test("F-235: a gateway whose providers report no limits says so, with its time (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=nolimits`, "light");
  const settings = await settingsUsage(page);
  const none = settings.getByTestId("limits-none");
  // Said whole, and drawn as a row: the state, and its time at the right.
  await expect(none).toHaveAccessibleName("No limits reported, as of 5:38 PM.");
  await expect(none.locator(".c-limit-which")).toHaveText("No limits reported");
  await expect(none.locator(".c-limit-figures")).toHaveText("as of 5:38 PM");
});

test("F-745: closing a usage notice keeps it closed in the bot's next task", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 450 });
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=write&budget=reached&plimit=near&panel=closed`,
  );
  await page.getByRole("button", { name: "1 more notice" }).click();
  const note = page.getByTestId("limit-note");
  await note.getByRole("button", { name: "Close" }).click();
  await expect(note).toHaveCount(0);
  await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Weekly backup check");
  await expect(page.getByTestId("budget-reached-note")).toBeVisible();
  await expect(note).toHaveCount(0);
  await reportLimits(page, [
    {
      provider: "openai",
      displayName: "OpenAI",
      windows: [{ label: "Weekly", usedPercent: 93, resetAt: NOW.getTime() + 86_400_000 }],
    },
  ]);
  await expect(note).toContainText("93%");
  await expect(note).toBeVisible();
  await expect(page.getByTestId("budget-reached-note")).toBeHidden();
});

test("F-236: near a provider's limit the note names no account, closes, and at the limit says when it resets (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&plimit=near`, "light");
  const note = page.getByTestId("limit-note");
  await expect(note).toHaveText(
    "OpenAI reports 92% of its weekly limit used, as of 5:38 PM. It doesn't say which of your OpenAI accounts.",
  );
  await note.getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("limit-note")).toHaveCount(0);
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&plimit=reached`, "light");
  await expect(page.getByTestId("limit-note")).toHaveText(
    "OpenAI reports its weekly limit reached, as of 5:38 PM. It resets Nov 17.",
  );
  // Closed at 100%, then the provider reports the next window, still at 100%: a new note.
  await page.getByTestId("limit-note").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("limit-note")).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: {
          setState(
            change: (state: {
              usage: {
                limits: { providers: Array<{ windows: Array<{ resetAt: number | null }> }> };
              };
            }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      usage: {
        ...state.usage,
        limits: {
          ...state.usage.limits,
          providers: state.usage.limits.providers.map((provider) => ({
            ...provider,
            windows: provider.windows.map((window) => ({
              ...window,
              resetAt: window.resetAt === null ? null : window.resetAt + 7 * 86_400_000,
            })),
          })),
        },
      },
    })),
  );
  await expect(page.getByTestId("limit-note")).toHaveText(
    "OpenAI reports its weekly limit reached, as of 5:38 PM. It resets Nov 24.",
  );
  // A bot on another provider gets no note.
  await openFixture(page, `scene=main&bot=quartermaster&access=write&plimit=near`, "light");
  await expect(page.getByTestId("limit-note")).toHaveCount(0);
});

test("F-131 F-237: usage by source keeps Messages from other bots apart and charges nothing to one message (fixture)", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  const sources = page.getByTestId("usage-sources");
  await expect(
    sources.getByRole("listitem", { name: "Messages from other bots: 41,200 tokens" }),
  ).toHaveCount(1);
  await expect(
    sources.getByRole("listitem", { name: "Not attributed: 46,800 tokens" }),
  ).toHaveCount(1);
  await expect(usage(page)).toContainText("Messages from other bots: runs a send's result names.");
  await expect(usage(page)).toContainText("never charged to one message");
  const settings = await settingsUsage(page);
  await expect(
    settings
      .getByTestId("usage-bots")
      .getByRole("listitem", { name: "Otto: 1,640,000 tokens, as of 5:39 PM" }),
  ).toHaveCount(1);
  await expect(settings.getByTestId("usage-sources")).toBeVisible();
});

test("F-237: a bot whose own figure couldn't be read is Unavailable on its bar and to a screen reader, never a zero (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=botfail`, "light");
  const settings = await settingsUsage(page);
  const bots = settings.getByTestId("usage-bots");
  await expect(bots.getByRole("listitem", { name: "Otto: Unavailable" })).toHaveCount(1);
  await expect(bots.getByRole("listitem", { name: /^Otto: \d/ })).toHaveCount(0);
  await expect(
    bots.getByRole("listitem", { name: "Marlow: 562,000 tokens, as of 5:39 PM" }),
  ).toHaveCount(1);
});

test("F-234: while the host is busy reading other usage the page says it waits, never that it couldn't load (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&usage=busy`, "light");
  await expect(page.getByTestId("usage-waiting")).toHaveText(
    "Waiting: Clawtrate is reading other usage from the gateway first, and asks again in a moment.",
  );
  await expect(page.getByTestId("usage-loading")).toBeVisible();
  await expect(page.getByTestId("usage-error")).toHaveCount(0);
  await expect(usage(page)).not.toContainText("Couldn't load");
  const settings = await settingsUsageWaiting(page);
  await expect(settings.getByTestId("usage-waiting")).toBeVisible();
  await expect(page.getByTestId("settings")).not.toContainText("Couldn't load");
  // A figure shown already, read again for the same period while the host is busy: the
  // figure stays, and the page says it waits.
  await openFixture(page, `${PAGE}&usage=computing`, "light");
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens so far");
  await answerReadsWith(page, "busy");
  await expect(page.getByTestId("usage-waiting")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens so far");
});

/** The `readUsage` commands the page has sent the fixture's host so far. */
const usageReads = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "readUsage").length,
  );

/** Say the window is hidden, or shown again, as the browser does. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

test("F-234: a hidden window asks for no report at the date's rollover, and reads the new day once shown (fixture)", async ({
  browser,
}) => {
  const context = await browser.newContext({
    ...contextFor({ name: "1440", width: 1440, height: 900 }, "light"),
    timezoneId: "America/New_York",
  });
  const page = await context.newPage();
  // Each of Otto's weekly reports the host answers, by the last day of the range it covers;
  // the new day's report carries a total of its own, so only it can show that figure.
  await page.addInitScript(() => {
    type Reply = { range?: { endDate: string }; figure: { tokens: { total: number } } };
    const days: string[] = [];
    let held: { invoke(command: { type: string }): Promise<unknown> } | undefined;
    Object.defineProperty(window, "usageDays", { value: days });
    Object.defineProperty(window, "clawtrateFixture", {
      configurable: true,
      get: () => held,
      set(bridge: NonNullable<typeof held>) {
        held = bridge;
        const original = bridge.invoke.bind(bridge);
        bridge.invoke = async (command) => {
          const answer = (await original(command)) as Reply;
          const read = command as { type: string; botId?: string | null; period?: string };
          if (read.type !== "readUsage" || read.botId !== "otto" || read.period !== "week")
            return answer;
          if (!answer?.range) return answer;
          days.push(answer.range.endDate);
          if (answer.range.endDate !== "2026-11-17") return answer;
          const tokens = { ...answer.figure.tokens, total: 7_777_777 };
          return { ...answer, figure: { ...answer.figure, tokens } };
        };
      },
    });
  });
  const days = () =>
    page.evaluate(() => [...(window as unknown as { usageDays: string[] }).usageDays]);
  // Two minutes before midnight, so the page's first report is for Nov 16 however long it loads;
  // then the clock is held just before midnight until the page is hidden.
  await page.clock.install({ time: new Date("2026-11-16T23:58:00-05:00") });
  await page.goto(`/?${PAGE}&theme=light`);
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens");
  expect(await days()).toEqual(expect.arrayContaining(["2026-11-16"]));
  expect(await days()).not.toContain("2026-11-17");
  await page.clock.pauseAt(new Date("2026-11-16T23:59:50-05:00"));
  await setHidden(page, true);
  const before = await usageReads(page);
  // Past midnight and the page's 30-second tick, while hidden.
  await page.clock.fastForward("01:00");
  expect(await usageReads(page)).toBe(before);
  await setHidden(page, false);
  await page.clock.resume();
  await expect.poll(() => usageReads(page)).toBeGreaterThan(before);
  // The read asks for the week to Nov 17, and the page shows that report's own total.
  await expect.poll(async () => (await days()).at(-1)).toBe("2026-11-17");
  await expect(page.getByTestId("usage-total")).toHaveText("7,777,777 tokens");
  await context.close();
});

test("F-234: a budget saved in another time zone names that zone on its meter; one saved here names none (fixture)", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  await expect(page.getByTestId("budget-meter")).toContainText(
    /^1,640,000 of 2,500,000 tokens this week\s*65%$/,
  );
  await openFixture(page, `${PAGE}&budget=elsewhere`, "light");
  const zone = await page.evaluate(() =>
    Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Tokyo"
      ? "America/New_York"
      : "Asia/Tokyo",
  );
  await expect(page.getByTestId("budget-meter")).toContainText(` tokens this week · ${zone}`);
  await expect(page.getByTestId("budget-meter").getByRole("meter")).toHaveAccessibleName(
    new RegExp(`^Otto's weekly budget: .* tokens this week · ${zone}$`),
  );
});

test("F-234: in Settings › Usage a budget saved in another time zone names it in its row's value, read-only or not, in the words a screen reader hears (fixture)", async ({
  page,
}) => {
  for (const scene of [`scene=main&${OTTO_DISK}`, "scene=access-pinned"]) {
    await openFixture(page, `${scene}&budget=elsewhere`, "light");
    const zone = await page.evaluate(() =>
      Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Tokyo"
        ? "America/New_York"
        : "Asia/Tokyo",
    );
    const settings = await settingsUsageWaiting(page);
    const row = settings.locator("[data-budget]").first();
    await expect(row.locator(".b-open-value")).toContainText(`tokens this week · ${zone}`);
    // A row that opens its form says it whole; a read-only row is heard as it reads.
    const opens = row.getByRole("button");
    if (await opens.count())
      await expect(opens).toHaveAccessibleName(new RegExp(`tokens this week · ${zone}`));
    else await expect(row).not.toHaveAttribute("aria-label");
  }
});

test("F-234: a budget whose recount failed says when the count it kept is from (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&budget=recountfailed`, "light");
  await expect(page.getByTestId("budget-meter")).toContainText(
    /^1,640,000 of 2,500,000 tokens this week, refresh failed, as of \d{1,2}:\d{2} [AP]M/,
  );
});

test("F-234: a Usage page kept out of view asks for no recount, and asks once shown again (fixture)", async ({
  page,
}) => {
  await openFixture(page, PAGE, "light");
  await expect(page.getByTestId("usage-total")).toBeVisible();
  const recounts = () =>
    page.evaluate(
      () =>
        (
          window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
        ).clawtrateFixture.sent.filter((each) => each.type === "refreshUsage").length,
    );
  // Back to a tab, then another bot and back: Otto's Settings page, out of view, keeps its page.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  const before = await recounts();
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Pip(,|$)/ })
    .first()
    .click();
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .first()
    .click();
  await page.getByRole("tab", { name: "Details" }).waitFor();
  expect(await recounts()).toBe(before);
  await page.getByRole("button", { name: "Bot settings" }).click();
  await expect.poll(recounts).toBeGreaterThan(before);
});

test("F-237: through a switch of host, Settings drops the old gateway's figures and reads again once connected (fixture)", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
  const settings = await settingsUsage(page);
  await expect(settings.getByTestId("usage-all-tokens")).toHaveText(/^[\d,]+$/);
  const before = await usageReads(page);
  const setConnection = (change: Record<string, unknown>) =>
    page.evaluate(
      (change) =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: { connection: object }) => unknown): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, ...change },
        })),
      change,
    );
  await setConnection({
    status: "connecting",
    gatewayUrl: "ws://127.0.0.1:19999",
    gatewayId: "another-gateway",
    connectedAt: null,
  });
  await expect(settings.getByTestId("usage-all")).toHaveCount(0);
  expect(await usageReads(page)).toBe(before);
  // The new host's report is held, then answered with its own total.
  await page.evaluate(() => {
    const bridge = (
      window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      }
    ).clawtrateFixture;
    const original = bridge.invoke.bind(bridge);
    bridge.invoke = (command) => {
      if (command.type !== "readUsage") return original(command);
      // Asked of the host now, and answered only when the test says.
      const asked = original(command);
      return new Promise((resolve) => {
        (window as unknown as { releaseReport: () => void }).releaseReport = () =>
          void asked.then((report) => {
            const answer = report as { figure: { tokens: { total: number } } };
            answer.figure.tokens.total = 9_999;
            resolve(answer);
          });
      });
    };
  });
  await setConnection({ status: "connected", connectedAt: Date.now() + 1 });
  await expect.poll(() => usageReads(page)).toBeGreaterThan(before);
  // While the new host's report is read, the old gateway's total stays hidden.
  await expect(settings.getByTestId("usage-all")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { releaseReport: () => void }).releaseReport());
  await expect(settings.getByTestId("usage-all-tokens")).toHaveText("9,999");
});

test("F-237: a period whose figures couldn't be read says so, and never shows another period's (fixture)", async ({
  page,
}) => {
  await openFixture(page, `${PAGE}&usage=periodfail`, "light");
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens");
  await usage(page).getByRole("radio", { name: "Today" }).click();
  await expect(page.getByTestId("usage-error")).toContainText("Couldn't load Otto's usage");
  // None of the week's figures stand in for today's (the weekly budget's meter keeps its own).
  await expect(page.getByTestId("usage-total")).toHaveCount(0);
  await expect(page.getByTestId("usage-tokens")).toHaveCount(0);
  // Back to This week: its own figures again.
  await usage(page).getByRole("radio", { name: "This week" }).click();
  await expect(page.getByTestId("usage-total")).toHaveText("1,640,000 tokens");
  // Settings: the same.
  const settings = await settingsUsage(page);
  await settings.getByRole("radio", { name: "Today" }).click();
  await expect(settings.getByTestId("usage-error")).toContainText("Couldn't load usage");
  await expect(settings.getByTestId("usage-all")).toHaveCount(0);
});

test("the Usage row carries one grey line, the budget, whole on one line at phone width", async ({
  browser,
}) => {
  const context = await browser.newContext(
    contextFor({ name: "phone", width: 390, height: 844, phone: true }, "light"),
  );
  const page = await context.newPage();
  await openFixture(page, `${PANE}&budget=warn`, "light");
  await settle(page);
  const value = page.getByTestId("usage-row").locator(".c-stack-value");
  // The budget when there is one (the product desk's design); the cost and the time are on the
  // Usage page.
  await expect(value).toHaveText("1.64M of 2M tokens this week");
  const cut = await value.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(cut).toBe(false);
  // It wraps onto lines of its own, every one of them shown: no clamp hides the end.
  const shape = await value.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    return { lines, hidden: element.scrollHeight - element.clientHeight };
  });
  expect(shape.lines).toBe(1);
  expect(shape.hidden).toBeLessThanOrEqual(0);
  await context.close();
});

test.describe("Settings, Usage on a phone", () => {
  test.use(contextFor({ name: "phone", width: 390, height: 844, phone: true }, "light"));

  test("F-237: a Usage pane hidden behind the settings list asks for nothing, and asks again once shown (fixture)", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=main&${OTTO_DISK}&access=write&usage=busy`, "light");
    // Paused, so only the check moves the clock: the busy host's retry every few seconds.
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    const settings = await settingsUsageWaiting(page);
    await expect(settings.getByTestId("usage-waiting")).toBeVisible();
    const before = await usageReads(page);
    await page.clock.runFor(10_000);
    expect(await usageReads(page)).toBeGreaterThan(before);
    // Back to the list: the pane is hidden and sends nothing, however long it waits.
    await settings.getByRole("button", { name: "Back to settings" }).click();
    await expect(settings.getByTestId("usage-section")).toBeHidden();
    const hidden = await usageReads(page);
    await page.clock.runFor(30_000);
    expect(await usageReads(page)).toBe(hidden);
    // Shown again, it asks again.
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    await expect.poll(() => usageReads(page)).toBeGreaterThan(hidden);
    // Hidden again, then the window widens: the pane is beside the list, and reads.
    await settings.getByRole("button", { name: "Back to settings" }).click();
    await expect(settings.getByTestId("usage-section")).toBeHidden();
    const narrow = await usageReads(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(settings.getByTestId("usage-section")).toBeVisible();
    await page.clock.runFor(10_000);
    await expect.poll(() => usageReads(page)).toBeGreaterThan(narrow);
  });
});

// By bot's heading and its "i" stay while the report loads and when it fails: the "i" is where a
// capped list says how many bots it leaves out.
for (const answer of ["busy", "fail"] as const)
  test(`F-237: with the report ${answer === "busy" ? "still loading" : "failed"}, By bot's "i" still says how many bots aren't listed (fixture)`, async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=write`, "light");
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: { setState(f: (s: { cut?: string[] }) => unknown): void };
        }
      ).clawtrateFixture.setState((state) => ({ ...state, cut: ["bots[8<]"] })),
    );
    await answerReadsWith(page, answer);
    const settings = await settingsUsageWaiting(page);
    if (answer === "fail") await expect(settings.getByTestId("usage-error")).toBeVisible();
    await expect(settings.getByTestId("usage-all")).toHaveCount(0);
    await settings.getByRole("button", { name: "About By bot" }).click();
    await expect(settings.locator("#usage-bots-note")).toHaveText(
      "8 more bots aren't shown by name: Clawtrate lists at most 32 bots.",
    );
  });
