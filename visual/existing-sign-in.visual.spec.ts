// "Use an existing sign-in" in Settings → Accounts (#1657): a bot on the person's Claude plan,
// through the Claude Code already on the Mac that runs their gateway. In the fixture mode `claude=`
// gives what the host's check finds and how the bot's first reply goes
// (apps/desktop/src/fixture/claude-code.ts); every name is made up. Each status is said in its own
// words with only the actions that can help; "Use this sign-in" points the chosen bot at Claude
// Code, asks it for a first reply in a new task, and says done only once that reply has come; Undo
// puts back what it changed. The words are read exactly from `claude-plan-words.ts`.
import { test, type Page } from "@playwright/test";
import { CLAUDE_PLAN_WORDS as W } from "../packages/ui/src/bots/claude-plan-words.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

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
      await settle(page);
      await expect(page).toHaveScreenshot(`existing-sign-in-choice-dark-${size.name}.png`);
      // The gateway's own bot is left out of the choice, as from every list a person picks from.
      await plan(page).getByTestId("claude-plan-bot").click();
      await expect(page.getByRole("menuitemradio", { name: "main", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
    });

    test("F-644: Claude Code not found says so, with Anthropic's own instructions and Check again", async ({
      page,
    }) => {
      await existing(page, "not-found");
      const status = plan(page).getByTestId("claude-plan-status");
      await expect(status).toContainText(W.notFound);
      await expect(status).toContainText(W.install);
      await expect(status.getByRole("link", { name: W.setupLink })).toHaveAttribute(
        "href",
        "https://code.claude.com/docs/en/setup",
      );
      await expect(status.getByRole("link", { name: W.signInLink })).toHaveAttribute(
        "href",
        "https://code.claude.com/docs/en/authentication",
      );
      await expect(status.getByRole("button", { name: W.checkAgain })).toBeVisible();
      // Nothing to use: no bot choice and no Use this sign-in.
      await expect(plan(page).getByRole("button", { name: W.use })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`existing-sign-in-not-found-dark-${size.name}.png`);
    });

    test("F-644: Use this sign-in points the bot at Claude Code and is done only once it has replied, with Undo", async ({
      page,
    }) => {
      await existing(page, "plan");
      await use(page);
      const done = plan(page).getByTestId("claude-plan-done");
      await expect(done).toContainText(W.replied("Otto"));
      await expect(done).toContainText(W.where("Otto", true));
      await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`existing-sign-in-done-dark-${size.name}.png`);
    });
  });

test.describe("use an existing sign-in, each answer", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const [claude, words] of [
    ["signed-out", [W.signedOut, W.signIn]],
    ["other", [W.otherSignIn, W.signIn]],
    ["unknown", [W.unknown]],
  ] as const)
    test(`F-644: ${claude} says so, and offers only signing in by Claude Code's own way and Check again`, async ({
      page,
    }) => {
      await existing(page, claude);
      const status = plan(page).getByTestId("claude-plan-status");
      for (const line of words) await expect(status).toContainText(line);
      await expect(status.getByRole("button", { name: W.checkAgain })).toBeVisible();
      await expect(plan(page).getByRole("button", { name: W.use })).toHaveCount(0);
      // No field: nothing of a sign-in is ever asked for here.
      await expect(plan(page).getByRole("textbox")).toHaveCount(0);
    });

  test("F-644: away from a gateway on this Mac it says where it works, and offers nothing", async ({
    page,
  }) => {
    await existing(page, "unavailable");
    await expect(plan(page).getByTestId("claude-plan-status")).toHaveText(W.unavailable);
    await expect(plan(page).getByRole("button")).toHaveCount(0);
  });

  test("F-644: Check again asks Claude Code again", async ({ page }) => {
    await existing(page, "signed-out");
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

  test("F-644: while the first reply hasn't come it says it is asking, and isn't done", async ({
    page,
  }) => {
    await existing(page, "noreply");
    await use(page);
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done).toContainText(W.asking("Otto"));
    await expect(done).not.toContainText(W.replied("Otto"));
    await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
  });

  test("F-644: a first reply that failed says the bot didn't answer, never that it did", async ({
    page,
  }) => {
    await existing(page, "fails");
    await use(page);
    const done = plan(page).getByTestId("claude-plan-done");
    await expect(done).toContainText(W.noReply("Otto"));
    await expect(done).toContainText(W.where("Otto", false));
    await expect(done).not.toContainText(W.replied("Otto"));
  });

  test("F-644: Undo puts the bot back, and says so", async ({ page }) => {
    await existing(page, "plan");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    await expect(plan(page).getByTestId("claude-plan-done")).toHaveText(
      W.undone("Otto", { kept: [], restored: true }),
    );
  });

  test("F-644: an Undo whose apply couldn't be read back doesn't say the bot is as before", async ({
    page,
  }) => {
    await existing(page, "unconfirmed");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    await expect(plan(page).getByTestId("claude-plan-done")).toHaveText(
      W.undone("Otto", { kept: [], restored: false }),
    );
  });

  for (const [claude, said] of [
    ["notapplied", W.notApplied("Otto")],
    ["unread", W.unknownApplied("Otto")],
    ["noask", W.notAsked("Otto")],
    // An unrelated run of the task that finished first is never the reply: still asking.
    ["two", W.asking("Otto")],
    ["noruntime", W.unconfirmed("Otto")],
    ["otherroute", W.otherRuntime("Otto")],
  ] as const)
    test(`F-644: a move that is ${claude} says so, never that the bot answered, and keeps its Undo`, async ({
      page,
    }) => {
      await existing(page, claude);
      await use(page);
      const done = plan(page).getByTestId("claude-plan-done");
      await expect(done).toContainText(said);
      await expect(done).not.toContainText(W.replied("Otto"));
      await expect(done.getByRole("button", { name: W.undo })).toBeVisible();
      if (claude === "noask") await expect(done).toContainText("The gateway refused the new task.");
    });

  test("F-644: Undo after the bot was changed elsewhere leaves that change, and says so", async ({
    page,
  }) => {
    await existing(page, "changed");
    await use(page);
    await plan(page).getByRole("button", { name: W.undo }).click();
    await expect(plan(page).getByTestId("claude-plan-done")).toHaveText(
      W.undone("Otto", { kept: ["model"], restored: false }),
    );
  });
});
