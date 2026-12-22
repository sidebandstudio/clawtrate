// A named subscription a bot added in its task on the engine, against approved records, at 1440 and
// at phone width, dark and light: "Otto added your ChatGPT plan · Side." with Sign in and Undo, then removed,
// as the record says it; Undo's own words while it runs and after a refusal; and no Undo once Settings' list says
// it is signed in or a bot is on it. The items are the engine client's
// (packages/engine-client/src/fold/transcript.ts); Undo's answer is the fixture's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine, GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES, THEMES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const line = (undone: boolean): EngineLine => ({
  kind: "subscription-added",
  subscriptionId: "side",
  addId: "a1",
  agent: "codex",
  name: "Side",
  undone,
});

/**
 * The line after the task's last message, with Side in Settings' list as `ownSignIn` says, and
 * Otto's own binding moved onto it with `onIt`.
 */
async function withLine(
  page: Page,
  undone: boolean,
  {
    theme = "dark",
    ownSignIn = "not-signed-in",
    onIt = false,
  }: {
    theme?: Theme;
    ownSignIn?: NonNullable<GatewayAccount["ownSignIn"]>;
    onIt?: boolean;
  } = {},
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, engineLine, ownSignIn, onIt }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = {
          id: "line-0",
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: "line-0",
          engineLine,
        };
        // Side as the engine client folds a named subscription from the shell.
        const side: GatewayAccount = {
          id: "codex:side",
          provider: "codex",
          label: "Side",
          type: null,
          status: "ok",
          expiresAt: null,
          kind: "subscription",
          made: null,
          keptBy: null,
          logoutSupported: false,
          title: "Side",
          detail: "Through Codex on this Mac.",
          nameMax: 60,
          ownSignIn,
          subscription: "side",
        };
        // Otto's own binding, moved onto Side.
        const bindings = onIt
          ? state.accounts.bindings.map((each) =>
              each.botId === "otto" ? { ...each, account: side.id } : each,
            )
          : state.accounts.bindings;
        return {
          ...state,
          // The engine can start Codex's sign-in on this Mac.
          engineAgents: [
            {
              agent: "codex" as const,
              state: "ready" as const,
              canInstall: true,
              canSignIn: true,
              installCommand: null,
              installing: false,
              installUnfinished: false,
              signingIn: false,
              lastSignIn: null,
            },
          ],
          accounts: {
            ...state.accounts,
            status: "ready" as const,
            accounts: [...state.accounts.accounts, side],
            bindings,
          },
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, engineLine: line(undone), ownSignIn, onIt },
  );
  const shown = page.getByTestId("engine-line");
  await expect(shown).toHaveCount(1);
  return shown;
}

/**
 * Undo's answer from the fixture: a refusal with these words, or one that never comes. Each undo
 * sent is kept, without its stamp, in `undos`.
 */
async function undoAnswers(page: Page, refusal: string | null) {
  await page.evaluate((refusal) => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const undos: unknown[] = [];
    Object.assign(window, { undos });
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      const { type, addId } = command as Record<string, unknown>;
      if (type !== "undoSubscriptionAdd") return invoke(command);
      undos.push({ type, addId });
      if (refusal === null) return new Promise(() => {});
      throw new Error(refusal);
    };
  }, refusal);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of [...THEMES].reverse()) {
    test.describe(`A bot's added subscription on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4119: a bot's added subscription, with Undo", async ({ page }) => {
        const shown = await withLine(page, false, { theme });
        await expect(shown.getByRole("status")).toHaveText("Otto added your ChatGPT plan · Side.");
        await expect(shown.getByRole("button")).toHaveText(["Sign in", "Undo"]);
        await expect(shown.getByRole("button").nth(0)).toHaveAccessibleName(
          "Sign in: Your ChatGPT plan · Side",
        );
        await expect(shown.getByRole("button").nth(1)).toHaveAccessibleName(
          "Undo: Otto added your ChatGPT plan · Side.",
        );
        await shown.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`engine-subscription-added-${theme}-${size.name}.png`);
      });

      test("#4119: the added subscription removed, as the record says", async ({ page }) => {
        const shown = await withLine(page, true, { theme });
        await expect(shown.getByRole("status")).toHaveText("Your ChatGPT plan · Side was removed.");
        await expect(shown.getByRole("button")).toHaveCount(0);
        await shown.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-subscription-added-undone-${theme}-${size.name}.png`,
        );
      });
    });
  }
}

test.describe("Undo on an added subscription's line", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4119: says it is removing, sends one undo, and says a refusal after the line", async ({
    page,
  }) => {
    const shown = await withLine(page, false);
    await undoAnswers(page, null);
    await shown.getByRole("button", { name: "Undo: Otto added your ChatGPT plan · Side." }).click();
    await expect(shown.getByRole("status")).toHaveText("Removing your ChatGPT plan · Side…");
    await expect(shown.getByRole("button")).toHaveCount(0);
    const sent = await page.evaluate(() => (window as unknown as { undos: unknown[] }).undos);
    expect(sent).toEqual([{ type: "undoSubscriptionAdd", addId: "a1" }]);

    const refusal =
      "Your ChatGPT plan · Side is signed in or a bot has run on it since, so this can't be undone. Remove it in " +
      "Settings › Subscriptions instead.";
    const again = await withLine(page, false);
    await undoAnswers(page, refusal);
    await again.getByRole("button", { name: /^Undo/ }).click();
    await expect(again.getByRole("status")).toHaveText(
      `Otto added your ChatGPT plan · Side. Undo didn't go through: ${refusal}`,
    );
    await expect(again.getByRole("button")).toHaveText(["Sign in"]);
  });

  test("#4119: offers no Undo once Settings' list says it is signed in or a bot is on it", async ({
    page,
  }) => {
    const signedIn = await withLine(page, false, { ownSignIn: "ready" });
    await expect(signedIn.getByRole("status")).toHaveText("Otto added your ChatGPT plan · Side.");
    await expect(signedIn.getByRole("button")).toHaveCount(0);
    const used = await withLine(page, false, { onIt: true });
    await expect(used.getByRole("button")).toHaveText(["Sign in"]);
  });

  test("#4119: Sign in opens that subscription's page in Settings, and sends nothing to sign it in", async ({
    page,
  }) => {
    const shown = await withLine(page, false);
    await shown.getByRole("button", { name: /^Sign in/ }).click();
    await expect(page.locator("#b-section-title")).toHaveText("Your ChatGPT plan · Side");
    const sent = await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.map(
        ({ type }) => type as string,
      ),
    );
    expect(sent.filter((type) => /sign/i.test(type))).toEqual([]);
  });
});
