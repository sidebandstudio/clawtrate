// "Your Claude plan" with the gateway on another computer (F-677, #1657): the desktop app can't
// prove the gateway is on this Mac, so it can't check Claude Code there. Claude's tile shows as on
// a local gateway; its card says what the app can't see and offers Use; one press makes the same
// one write as on a local gateway, with no check; the words after it claim no plan. No Set up, no
// Sign in, nothing of "this Mac", a plan's name or the plan's cost line anywhere on this path. In
// the fixture `claude=elsewhere` is that host (apps/desktop/src/fixture/claude-code.ts); every name
// is made up. The words are read exactly from `claude-plan-words.ts`.
import { test, type Locator, type Page } from "@playwright/test";
import { CLAUDE_PLAN_WORDS as W } from "../packages/ui/src/bots/claude-plan-words.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const offer = (page: Page) => page.getByTestId("claude-plan-offer");
const tile = (page: Page) => page.locator('[data-tile="claude-plan"]');
const done = (page: Page) => page.getByTestId("claude-plan-done");
const sheet = (page: Page) => page.getByTestId("new-bot");
const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const plan = (page: Page) => page.getByTestId("claude-plan");
const ELSEWHERE = { mode: "elsewhere", hello: expect.any(Number) };

/** What the page sent the host, as the fixture records it. */
const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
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

    test("F-677: first-bot setup shows Claude's tile; its card says the app can't check, and Use chooses the plan; Create makes the bot and moves it, unchecked", async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway&claude=elsewhere",
        "dark",
      );
      await expect(page.getByRole("list", { name: "Providers" })).toBeVisible();
      await expect(tile(page)).toHaveText(W.tileName);
      await picture(page, `plan-elsewhere-picker-dark-${size.name}.png`);
      await tile(page).click();
      await expect(offer(page)).toContainText(W.elsewhere.line);
      const status = offer(page).getByTestId("claude-plan-status");
      await expect(status).toContainText(W.elsewhere.card);
      await expect(status).toContainText(W.elsewhere.hint);
      // Use, the card's one filled button.
      await expect(offer(page).locator('button[data-variant="primary"]')).toHaveText([
        W.elsewhere.use,
      ]);
      await claimsNothing(offer(page));
      await picture(page, `plan-elsewhere-card-dark-${size.name}.png`);
      await offer(page).getByRole("button", { name: W.elsewhere.use, exact: true }).click();
      const chosen = sheet(page).getByTestId("claude-plan-chosen");
      await expect(chosen).toContainText(W.planChosen(null));
      await expect(chosen).toContainText(W.elsewhere.chosenLine);
      expect(await sentOf(page, "createClaudeCodeBot")).toEqual([]);
      await sheet(page).getByTestId("create").click();
      await afterUse(done(page), "Juniper");
      await claimsNothing(sheet(page));
      // The sheet ends 20 px under its card, as the step before does: no empty foot.
      await expect(sheet(page).locator(".b-foot")).toHaveCount(0);
      // One press, one write, carrying what its card showed.
      expect(await sentOf(page, "createClaudeCodeBot")).toEqual([
        expect.objectContaining({ shown: ELSEWHERE }),
      ]);
      expect(await sentOf(page, "signInClaudeCode")).toEqual([]);
      expect(await sentOf(page, "setUpClaudeCode")).toEqual([]);
      await picture(page, `plan-elsewhere-made-dark-${size.name}.png`);
      await costsBehindTheI(done(page));
    });

    test("F-677: a bot's Connect page: Use moves that bot with one write, says no plan; Message puts the cursor in the chat, the pane closed first at phone width; Undo puts it back", async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=not-run-no-account&access=admin&${OTTO_DISK}&claude=elsewhere`,
        "dark",
      );
      await page
        .getByTestId("turn-error")
        .getByRole("button", { name: "Connect an account" })
        .click();
      await tile(page).click();
      await offer(page).getByRole("button", { name: W.elsewhere.use, exact: true }).click();
      await afterUse(done(page), "Otto");
      await claimsNothing(offer(page));
      expect(await sentOf(page, "useClaudeCode")).toEqual([
        expect.objectContaining({ botId: "otto", shown: ELSEWHERE }),
      ]);
      expect(await sentOf(page, "checkClaudeCode")).toHaveLength(1);
      await picture(page, `plan-elsewhere-moved-dark-${size.name}.png`);
      await costsBehindTheI(done(page));
      // Message puts the cursor in the chat's message field; at phone width the pane, which
      // covers the chat, closes first. Docked beside the chat, it stays.
      const pane = page.getByTestId("work-panel");
      await done(page)
        .getByRole("button", { name: W.message("Otto") })
        .click();
      await expect(page.locator(".composer-input")).toBeFocused();
      if (size === PHONE) {
        await expect(pane).toBeHidden();
        return;
      }
      await expect(done(page)).toBeVisible();
      await done(page).getByRole("button", { name: W.undo }).click();
      await expect(offer(page).getByTestId("claude-plan-done")).toContainText(
        W.undone("Otto", { kept: [], restored: true, throughProgram: false }),
      );
      expect(await sentOf(page, "undoClaudeCode")).toHaveLength(1);
    });

    test("F-677: Settings shows the row and its page; Use moves the chosen bot, with Message and Undo", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&claude=elsewhere`, "dark");
      await page.keyboard.press("ControlOrMeta+,");
      await settings(page).getByRole("button", { name: "Accounts", exact: true }).click();
      const entry = settings(page).getByTestId("existing-sign-in");
      await expect(entry).toContainText(W.title);
      await expect(entry).toContainText(W.elsewhere.line);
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
      await card.getByTestId("claude-plan-bot").click();
      await page.getByRole("menuitemradio", { name: "Otto", exact: true }).click();
      await card.getByRole("button", { name: W.elsewhere.use, exact: true }).click();
      // After Use the card after it takes the first card's place.
      await afterUse(done(page), "Otto");
      await expect(plan(page).getByTestId("claude-plan-status")).toHaveCount(0);
      await expect(plan(page)).not.toContainText(W.elsewhere.card);
      await claimsNothing(plan(page));
      await picture(page, `plan-elsewhere-settings-moved-dark-${size.name}.png`);
      await costsBehindTheI(done(page));
    });
  });
