// "Your Claude plan" with the gateway on another computer (F-681, #1657), in Settings: the desktop
// app can't prove the gateway is on this Mac, so it can't check Claude Code there. Its page says
// what the app can't see and offers Use; one press makes the same one write as on a local gateway,
// with no check; the words after it claim no plan. No Set up, no Sign in, nothing of "this Mac", a
// plan's name or the plan's cost line anywhere on this path. In the fixture `claude=elsewhere` is
// that host (apps/desktop/src/fixture/claude-code.ts); every name is made up. The words are read
// exactly from `claude-plan-words.ts`. New bot and a bot's Connect page no longer offer the plan.
import { test, type Locator, type Page } from "@playwright/test";
import { CLAUDE_PLAN_WORDS as W } from "../packages/ui/src/bots/claude-plan-words.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const done = (page: Page) => page.getByTestId("claude-plan-done");
const settings = (page: Page) => settingsPage(page);
const plan = (page: Page) => page.getByTestId("claude-plan");

/** What the page sent the host, as the fixture records it. */
const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
  );

type Hooks = {
  clawtrateFixture: {
    setClaudeElsewhere(on: boolean): void;
    holdClaudeChecks(): void;
    answerClaudeCheck(): void;
    setState(change: (state: { connection: { hello: number } }) => unknown): void;
  };
};
/** The gateway proven on this Mac now, or not (the fixture's host). */
const proven = (page: Page, on: boolean) =>
  page.evaluate((on) => (window as unknown as Hooks).clawtrateFixture.setClaudeElsewhere(!on), on);
/** A new handshake with the same gateway. */
const reconnect = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Hooks).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, hello: state.connection.hello + 1 },
    })),
  );

/** Nothing on this path claims what the app can't know, or offers what acts on this Mac only. */
async function claimsNothing(region: Locator) {
  const text = await region.innerText();
  for (const word of [
    W.setUp,
    W.signIn,
    "this Mac",
    "Max",
    "Pro",
    "Team",
    "Enterprise",
    "already pay for",
    W.changesTitle,
  ])
    expect(text, word).not.toContain(word);
}

/**
 * The card after Use, one card in the dialog, the pane and Settings (the desk's ruling): the first
 * line, one grey sentence with its "i", what it costs behind the "i" only, no "Send a message to
 * try it.", and Message filled, then Undo.
 */
async function afterUse(card: Locator, name: string) {
  await expect(card.getByRole("status")).toHaveText(W.elsewhere.setToRun(name));
  await expect(card.locator("p.b-hint")).toHaveText([W.elsewhere.signedWith]);
  await expect(card).not.toContainText(W.tryIt);
  await expect(card.getByText(W.elsewhere.costs)).toBeHidden();
  await expect(card.getByRole("button", { name: `About ${W.elsewhere.costsAbout}` })).toBeVisible();
  await expect(card.locator(".b-actions").getByRole("button")).toHaveText([
    W.message(name),
    W.undo,
  ]);
  await expect(card.locator('button[data-variant="primary"]')).toHaveText([W.message(name)]);
}

/** The "i" opens what it costs, and closes it again (pictures are taken with it closed). */
async function costsBehindTheI(card: Locator) {
  const tip = card.getByRole("button", { name: `About ${W.elsewhere.costsAbout}` });
  await tip.click();
  await expect(card.page().getByText(W.elsewhere.costs)).toBeVisible();
  await tip.click();
  await expect(card.page().getByText(W.elsewhere.costs)).toBeHidden();
}

for (const size of [WIDE, PHONE])
  test.describe(`the Claude plan on a gateway elsewhere, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-681: Settings shows the row and its page; Use moves the chosen bot, said once, with focus on its result; Message puts the cursor in that bot's chat", async ({
      page,
    }) => {
      await openFixture(
        page,
        `gateway=on&scene=main&${OTTO_DISK}&access=admin&claude=elsewhere`,
        "dark",
      );
      await page.keyboard.press("ControlOrMeta+,");
      await settings(page).getByRole("button", { name: "Accounts", exact: true }).click();
      const entry = settings(page).getByTestId("existing-sign-in");
      await expect(entry).toContainText(W.title);
      await expect(entry).toContainText(W.elsewhere.line);
      await entry.scrollIntoViewIfNeeded();
      await picture(page, `plan-elsewhere-settings-row-dark-${size.name}.png`);
      await entry.click();
      await expect(plan(page)).toContainText(W.elsewhere.line);
      await expect(plan(page).getByTestId("claude-plan-status")).toContainText(W.elsewhere.card);
      await expect(plan(page)).not.toContainText(W.unavailable);
      await claimsNothing(plan(page));
      await expect(plan(page).locator('button[data-variant="primary"]')).toHaveText([
        W.elsewhere.use,
      ]);
      // The bot's row and Use sit inside the card, under its grey line.
      const card = plan(page).getByTestId("claude-plan-status");
      await expect(card.getByTestId("claude-plan-bot")).toBeVisible();
      await expect(card.getByRole("button", { name: W.elsewhere.use, exact: true })).toBeVisible();
      await expect(card.locator(".settings-card-row")).toContainText(W.botLabel);
      await picture(page, `plan-elsewhere-settings-dark-${size.name}.png`);
      // Juniper, the first bot, while Otto's chat is open; Use by keyboard.
      await expect(card.getByTestId("claude-plan-bot")).toContainText("Juniper");
      await card.getByRole("button", { name: W.elsewhere.use, exact: true }).focus();
      await page.keyboard.press("Enter");
      // After Use the card after it takes the first card's place, with focus on its first control,
      // and is said once: by its own status line, not again by the page.
      await afterUse(done(page), "Juniper");
      await expect(done(page).locator(".b-actions button").first()).toBeFocused();
      await expect(page.getByText(W.elsewhere.setToRun("Juniper"), { exact: true })).toHaveCount(1);
      await expect(plan(page).getByTestId("claude-plan-status")).toHaveCount(0);
      await expect(plan(page)).not.toContainText(W.elsewhere.card);
      await claimsNothing(plan(page));
      await picture(page, `plan-elsewhere-settings-moved-dark-${size.name}.png`);
      await costsBehindTheI(done(page));
      // Message: Settings closes, Juniper's chat opens, and the cursor is in its message field.
      await done(page)
        .getByRole("button", { name: W.message("Juniper") })
        .click();
      await expect(settings(page)).toHaveCount(0);
      const composer = page.locator(".composer-input");
      await expect(composer).toBeFocused();
      await expect(composer).toHaveAttribute("placeholder", "Message Juniper");
    });
  });

test.describe("the Claude plan where the app can't prove the gateway is here, each answer", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-681: before the host has answered, Settings' page says only Checking…", async ({
    page,
  }) => {
    await openFixture(
      page,
      `gateway=on&scene=main&${OTTO_DISK}&access=admin&claude=elsewhere`,
      "dark",
    );
    await page.evaluate(() => (window as unknown as Hooks).clawtrateFixture.holdClaudeChecks());
    await page.keyboard.press("ControlOrMeta+,");
    await settings(page).getByRole("button", { name: "Accounts", exact: true }).click();
    await settings(page).getByTestId("existing-sign-in").click();
    await expect(plan(page)).toHaveText(W.checking);
    await expect(plan(page)).not.toContainText(/Mac|plan|check/);
    await page.evaluate(() => (window as unknown as Hooks).clawtrateFixture.answerClaudeCheck());
    await expect(plan(page)).toContainText(W.elsewhere.card);
  });

  test("F-681: a move made checked here, read after the proof is gone, says only what the app can know; its card reads again on the new handshake, and Undo carries that answer", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&access=admin&claude=plan`, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    await settings(page).getByRole("button", { name: "Accounts", exact: true }).click();
    await settings(page).getByTestId("existing-sign-in").click();
    await plan(page).getByRole("button", { name: W.use, exact: true }).click();
    await expect(done(page).getByRole("status")).toHaveText(W.setToRun("Juniper", "max"));
    // The proof goes, with a new handshake to the same gateway.
    await proven(page, false);
    await reconnect(page);
    await expect(done(page).getByRole("status")).toHaveText(W.elsewhere.setToRun("Juniper"));
    await expect(done(page)).not.toContainText("this Mac");
    await expect(done(page)).not.toContainText(W.tryIt);
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(plan(page).getByTestId("claude-plan-done")).toContainText(
      W.undone("Juniper", { kept: [], restored: true, throughProgram: false }),
    );
    const undone = await sentOf(page, "undoClaudeCode");
    expect(undone).toEqual([
      expect.objectContaining({ shown: { mode: "elsewhere", hello: expect.any(Number) } }),
    ]);
    const [use] = await sentOf(page, "useClaudeCode");
    expect((undone[0]!.shown as { hello: number }).hello).toBe(
      (use!.shown as { hello: number }).hello + 1,
    );
  });
});
