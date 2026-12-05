// "Use an existing sign-in" in Settings → Accounts (#1657): a bot on the person's Claude plan,
// through the Claude Code already on the Mac that runs their gateway. In the fixture mode `claude=`
// gives what the host's check finds and how the move and its Undo go
// (apps/desktop/src/fixture/claude-code.ts); every name is made up. Each status is said in its own
// words with only the actions that can help; "Use this sign-in" points the chosen bot at Claude
// Code and says what was set, with a button to its conversation and Undo, drawn from what the host
// says stands. The words are read exactly from `claude-plan-words.ts`.
import { test, type Page } from "@playwright/test";
import { CLAUDE_PLAN_WORDS as W } from "../packages/ui/src/bots/claude-plan-words.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const settings = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const plan = (page: Page) => page.getByTestId("claude-plan");

/** Settings, on Accounts, with Claude Code as `claude` says; then its page when `open`. */
async function existing(page: Page, claude: string, access = "admin", open = true) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=${access}&claude=${claude}`, "dark");
  await page.keyboard.press("ControlOrMeta+,");
  await settings(page).getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings(page).getByRole("heading", { name: "Accounts", level: 3 })).toBeVisible();
  if (!open) return;
  await settings(page).getByTestId("existing-sign-in").click();
  await expect(settings(page).getByRole("heading", { name: W.title, level: 3 })).toBeVisible();
}

/** Otto chosen, as a person chooses a bot, then "Use this sign-in". */
async function use(page: Page) {
  await plan(page).getByTestId("claude-plan-bot").click();
  await page.getByRole("menuitemradio", { name: "Otto", exact: true }).click();
  await expect(plan(page).getByTestId("claude-plan-bot")).toContainText("Otto");
  await plan(page).getByRole("button", { name: W.use }).click();
}

for (const size of [WIDE, PHONE])
  test.describe(`use an existing sign-in, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-644: Accounts offers it in plain words, and its page says Claude Code is signed in to the plan", async ({
      page,
    }) => {
      await existing(page, "plan", "admin", false);
      const entry = settings(page).getByTestId("existing-sign-in");
      await expect(entry).toContainText(W.title);
      await expect(entry).toContainText(W.entryLine);
      await entry.click();
      await expect(plan(page).getByTestId("claude-plan-status")).toHaveText(W.signedIn("max"));
      await expect(plan(page).getByTestId("claude-plan-changes").getByRole("listitem")).toHaveText([
        ...W.changes,
      ]);
      await expect(plan(page).getByRole("button", { name: W.use })).toBeEnabled();
      await picture(page, `existing-sign-in-choice-dark-${size.name}.png`);
      // The gateway's own bot is left out of the choice, as from every list a person picks from.
      await plan(page).getByTestId("claude-plan-bot").click();
      await expect(page.getByRole("menuitemradio", { name: "main", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    test("F-644: Claude Code not found says so plainly, then what to do, with Claude Code's own setup page and Check again", async ({
      page,
    }) => {
      await existing(page, "not-found");
      const status = plan(page).getByTestId("claude-plan-status");
      await expect(status).toContainText(W.offerNotFound);
      await expect(status).toContainText(W.offerNotFoundHint);
      await expect(status.getByRole("link", { name: W.offerSetupLink })).toHaveAttribute(
        "href",
        "https://code.claude.com/docs/en/setup",
      );
      // A state, not a warning.
      await expect(status).not.toHaveAttribute("data-tone", /.+/);
      await expect(status.getByRole("button", { name: W.checkAgain })).toBeVisible();
      // Nothing to use: no bot choice and no Use this sign-in.
      await expect(plan(page).getByRole("button", { name: W.use })).toHaveCount(0);
      await picture(page, `existing-sign-in-not-found-dark-${size.name}.png`);
    });

    test("F-644: Claude Code signed out: Sign in, waiting with a quiet Cancel, and not finished", async ({
      page,
    }) => {
      await existing(page, "signed-out");
      const status = plan(page).getByTestId("claude-plan-status");
      await expect(status).toContainText(W.offerSignedOut);
      await expect(status).toContainText(W.signInHint);
      await picture(page, `existing-sign-in-signed-out-dark-${size.name}.png`);
      await status.getByRole("button", { name: W.signIn, exact: true }).click();
      await expect(status.getByRole("status")).toContainText(W.signInWaiting);
      await picture(page, `existing-sign-in-waiting-dark-${size.name}.png`);
      await status.getByRole("button", { name: W.cancel }).click();
      await expect(status.getByRole("status")).toContainText(W.signInUnfinished);
      await picture(page, `existing-sign-in-unfinished-dark-${size.name}.png`);
    });

    test("F-644: Use this sign-in says the bot is set to run on the plan, with Message and Undo", async ({
      page,
    }) => {
      await existing(page, "plan");
      await use(page);
      const done = plan(page).getByTestId("claude-plan-done");
      await expect(done.getByRole("status")).toHaveText(W.setToRun("Otto", "max"));
      await expect(done).toContainText(W.tryIt);
      await expect(done.getByRole("button", { name: W.message("Otto") })).toBeVisible();
      await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
      await picture(page, `existing-sign-in-done-dark-${size.name}.png`);
    });
  });

test.describe("use an existing sign-in, each answer", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const [claude, words] of [
    ["other", [W.otherSignIn, W.offerOtherHint]],
    ["unknown", [W.unknown]],
  ] as const)
    test(`F-644: ${claude} says so, and offers only signing in by Claude Code's own way and Check again`, async ({
      page,
    }) => {
      await existing(page, claude);
      const status = plan(page).getByTestId("claude-plan-status");
      for (const line of words) await expect(status).toContainText(line);
      await expect(status.getByRole("button", { name: W.checkAgain })).toBeVisible();
      // Words only: Sign in would replace a sign-in the person already has.
      await expect(status.getByRole("button", { name: W.signIn, exact: true })).toHaveCount(0);
      await expect(plan(page).getByRole("button", { name: W.use })).toHaveCount(0);
      // No field: nothing of a sign-in is ever asked for here.
      await expect(plan(page).getByRole("textbox")).toHaveCount(0);
    });

  test("F-644: signed out, Sign in starts Claude Code's own sign-in with the stamp alone, and the page turns to the plan only by the check after it", async ({
    page,
  }) => {
    await existing(page, "signed-out");
    const status = plan(page).getByTestId("claude-plan-status");
    await expect(plan(page).getByRole("textbox")).toHaveCount(0);
    await status.getByRole("button", { name: W.signIn, exact: true }).click();
    await expect(status.getByRole("status")).toContainText(W.signInWaiting);
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "signInClaudeCode"),
    );
    expect(sent.map((each) => Object.keys(each).sort())).toEqual([["stamp", "type"]]);
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { endClaudeSignIn(ended: string): void } }
      ).clawtrateFixture.endClaudeSignIn("found"),
    );
    await expect(status).toHaveText(W.signedIn("max"));
    await expect(plan(page).getByRole("button", { name: W.use })).toBeVisible();
  });

  test("F-644: by keyboard, Sign in gives focus to Cancel, and the plan found gives it to Use this sign-in", async ({
    page,
  }) => {
    await existing(page, "signed-out");
    const status = plan(page).getByTestId("claude-plan-status");
    await status.getByRole("button", { name: W.signIn, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(status.getByRole("button", { name: W.cancel })).toBeFocused();
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { endClaudeSignIn(ended: string): void } }
      ).clawtrateFixture.endClaudeSignIn("found"),
    );
    await expect(plan(page).getByRole("button", { name: W.use })).toBeFocused();
  });

  test("F-644: Check again keeps focus on the page: on the look while it is out, then on Check again", async ({
    page,
  }) => {
    await existing(page, "not-found");
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { holdClaudeChecks(): void } }
      ).clawtrateFixture.holdClaudeChecks(),
    );
    await plan(page).getByRole("button", { name: W.checkAgain }).focus();
    await page.keyboard.press("Enter");
    await expect(plan(page).getByText(W.checking)).toBeFocused();
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { answerClaudeCheck(): void } }
      ).clawtrateFixture.answerClaudeCheck(),
    );
    await expect(plan(page).getByRole("button", { name: W.checkAgain })).toBeFocused();
  });

  test("F-644: away from a gateway on this Mac it says where it works, and offers nothing", async ({
    page,
  }) => {
    await existing(page, "unavailable");
    await expect(plan(page).getByTestId("claude-plan-status")).toHaveText(W.unavailable);
    await expect(plan(page).getByRole("button")).toHaveCount(0);
  });

  test("F-644: Check again asks Claude Code again", async ({ page }) => {
    await existing(page, "not-found");
    const asks = () =>
      page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((each) => each.type === "checkClaudeCode").length,
      );
    const before = await asks();
    await plan(page).getByRole("button", { name: W.checkAgain }).click();
    await expect.poll(asks).toBe(before + 1);
  });

  test("F-644: without admin access the bot can't be pointed at it, and it says why", async ({
    page,
  }) => {
    await existing(page, "plan", "write");
    await expect(plan(page).getByRole("button", { name: W.use })).toBeDisabled();
    await expect(plan(page)).toContainText(W.needsAdmin);
  });

  test("F-644: a plan the app recognises is named; Message opens the bot's own conversation", async ({
    page,
  }) => {
    await existing(page, "pro");
    await use(page);
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done.getByRole("status")).toHaveText(W.setToRun("Otto", "pro"));
    await done.getByRole("button", { name: W.message("Otto") }).click();
    await expect(settings(page)).toHaveCount(0);
  });

  test("F-644: leaving the page and coming back finds the move standing, with its Undo", async ({
    page,
  }) => {
    await existing(page, "plan");
    await use(page);
    await expect(plan(page).getByTestId("claude-plan-done")).toBeVisible();
    await settings(page).getByRole("button", { name: "Back to accounts" }).click();
    await settings(page).getByTestId("existing-sign-in").click();
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done.getByRole("status")).toHaveText(W.setToRun("Otto", "max"));
    await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
  });

  test("F-644: a refused Undo says why and keeps its Undo, there too after coming back", async ({
    page,
  }) => {
    await existing(page, "undorefused");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done.getByRole("alert")).toHaveText("The gateway refused the change.");
    await expect(done.getByRole("button", { name: W.undo })).toBeEnabled();
    await settings(page).getByRole("button", { name: "Back to accounts" }).click();
    await settings(page).getByTestId("existing-sign-in").click();
    await expect(
      plan(page).getByTestId("claude-plan-done").getByRole("button", { name: W.undo }),
    ).toBeVisible();
  });

  test("F-644: Undo puts the bot back, and says so", async ({ page }) => {
    await existing(page, "plan");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    await expect(plan(page).getByTestId("claude-plan-done")).toHaveText(
      W.undone("Otto", { kept: [], restored: true, throughProgram: false }),
    );
  });

  test("F-644: an Undo whose apply couldn't be read back doesn't say the bot is as before, and keeps Undo", async ({
    page,
  }) => {
    await existing(page, "unconfirmed");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done).toContainText(
      W.undone("Otto", { kept: [], restored: false, throughProgram: false }),
    );
    // Not put back: the host still lists the move, so Undo stays.
    await expect(done.getByRole("button", { name: W.undo })).toBeEnabled();
  });

  for (const [claude, said] of [
    ["notapplied", W.notApplied("Otto")],
    ["unread", W.unknownApplied("Otto")],
  ] as const)
    test(`F-644: a move that is ${claude} says so, never that the bot is set to run, and keeps its Undo`, async ({
      page,
    }) => {
      await existing(page, claude);
      await use(page);
      const done = plan(page).getByTestId("claude-plan-done");
      await expect(done.getByRole("status")).toHaveText(said);
      await expect(done).not.toContainText(W.setToRun("Otto", "max"));
      await expect(done.getByRole("button", { name: W.message("Otto") })).toHaveCount(0);
      await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
    });

  test("F-644: Undo after the bot was changed elsewhere leaves that change, and says so", async ({
    page,
  }) => {
    await existing(page, "changed");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done).toContainText(
      W.undone("Otto", { kept: ["model"], restored: false, throughProgram: false }),
    );
    // Not put back: the host still lists the move, so Undo stays.
    await expect(done.getByRole("button", { name: W.undo })).toBeEnabled();
  });
});
