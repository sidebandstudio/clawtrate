// "Your Claude plan" with the gateway on another computer (F-681, #1657): the desktop app can't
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
const FIRST_BOT = "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway";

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

    test("F-681: first-bot setup shows Claude's tile; its card says the app can't check, and Use chooses the plan; Create makes the bot and moves it, unchecked", async ({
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
      // By keyboard: focus goes to the result's first control once it replaces the sheet.
      await sheet(page).getByTestId("create").focus();
      await page.keyboard.press("Enter");
      await afterUse(done(page), "Juniper");
      await expect(done(page).locator(".b-actions button").first()).toBeFocused();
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

    test("F-681: a bot's Connect page: Use moves that bot with one write, says no plan; Message puts the cursor in the chat, the pane closed first at phone width; Undo puts it back", async ({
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

    test("F-681: Settings shows the row and its page; Use moves the chosen bot, said once, with focus on its result; Message puts the cursor in that bot's chat", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&claude=elsewhere`, "dark");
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
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&claude=elsewhere`, "dark");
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
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&claude=plan`, "dark");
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

  for (const [from, to] of [
    ["elsewhere", "proven"],
    ["plan", "not proven"],
  ] as const)
    test(`F-681: Finish of a bot made on the plan chosen ${from === "plan" ? "checked here" : "unchecked"}, the gateway ${to} since: it carries the choice made at Create, nothing is moved, and the card says so with the way to choose again`, async ({
      page,
    }) => {
      await openFixture(page, `${FIRST_BOT}&claude=${from}&create=partial`, "dark");
      if (from === "elsewhere") await tile(page).click();
      await offer(page)
        .getByRole("button", { name: from === "plan" ? W.useFound : W.elsewhere.use, exact: true })
        .click();
      await sheet(page).getByTestId("create").click();
      await expect(sheet(page).getByRole("button", { name: /^Finish / })).toBeVisible();
      await proven(page, from !== "plan");
      await sheet(page)
        .getByRole("button", { name: /^Finish / })
        .click();
      await expect(done(page).getByRole("status")).toHaveText(W.elsewhere.madeNotMoved("Juniper"));
      await expect(done(page).getByRole("button", { name: W.connectAccount })).toBeVisible();
      await expect(done(page).getByRole("button", { name: W.undo })).toHaveCount(0);
      const moved = await sentOf(page, "useClaudeCode");
      expect(moved).toEqual([
        expect.objectContaining({
          shown: { mode: from === "plan" ? "local" : "elsewhere", hello: expect.any(Number) },
        }),
      ]);
    });

  test("F-681: first-bot setup's outcomes after Undo on a gateway elsewhere say what the setting is, never a plan", async ({
    page,
  }) => {
    // Undo puts it back, and the gateway's own default still routes it through Claude Code.
    await openFixture(page, `${FIRST_BOT}&claude=elsewhere-viadefault`, "dark");
    await tile(page).click();
    await offer(page).getByRole("button", { name: W.elsewhere.use, exact: true }).click();
    await sheet(page).getByTestId("create").click();
    await afterUse(done(page), "Juniper");
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page).getByRole("status")).toHaveText(
      W.elsewhere.undoneMadeDefault("Juniper"),
    );
    await expect(done(page)).not.toContainText(/plan/);
  });

  test("F-681: Undo of a bot made on the plan elsewhere says it is no longer set to run through Claude Code", async ({
    page,
  }) => {
    await openFixture(page, `${FIRST_BOT}&claude=elsewhere`, "dark");
    await tile(page).click();
    await offer(page).getByRole("button", { name: W.elsewhere.use, exact: true }).click();
    await sheet(page).getByTestId("create").click();
    await afterUse(done(page), "Juniper");
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page).getByRole("status")).toHaveText(W.elsewhere.undoneMade("Juniper"));
    await expect(done(page).getByRole("button", { name: W.connectAccount })).toBeVisible();
  });
});
