// A message to go again at its plan's reset, for a bot its weekly limit pauses past that (#6472):
// the used-up card says so before the press and while it waits, and once the limit stopped it the
// card says that, until when, and what gets past it. Otto used 1,640,000 tokens this week, and the
// fixture's day is a Monday, so the pause ends on the next one.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find(({ name }) => name === "1440")!;
const PHONE = SIZES.find(({ name }) => name === "phone")!;
const PAUSED =
  "Otto has reached its weekly limit across all its subscriptions and is paused until Mon, Nov 23, 12:00 AM, so it can't try again at 7:20 PM unless that limit changes.";
const STOPPED =
  "Not tried again at 5:20 PM. Otto has used its 1,500,000 tokens this week across all its subscriptions. New work can start on Mon, Nov 23, 12:00 AM.";

/**
 * Otto's turn stopped by its plan's limit until `reset`, with a weekly limit of `tokens`, null for
 * none. `stopped`: that reset has passed, and the weekly limit stopped its message then. `sends`: how
 * many messages went into that turn, when more than one.
 */
async function otto(
  page: Page,
  theme: "dark" | "light",
  { tokens = 1_500_000 as number | null, stopped = false, manages = true, sends = 0 } = {},
) {
  await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`, theme);
  await expect(page.getByTestId("turn-error")).toBeVisible();
  await page.evaluate(
    ({ tokens, stopped, manages, sends }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const at = Date.parse(stopped ? "2026-11-16T17:20:00-05:00" : "2026-11-16T19:20:00-05:00");
      const week = { tokens: 1_500_000, resetsAt: Date.parse("2026-11-23T00:00:00-05:00") };
      const account = {
        ...{ id: "claude:claude", provider: "claude", subscription: "claude", label: null },
        ...{ title: "Claude Code", detail: "Through Claude Code.", status: "ok" },
        ...(!stopped && { out: { until: at } }),
      };
      clawtrateFixture.setState(
        (state) =>
          ({
            ...state,
            connection: {
              ...state.connection,
              ...{ engine: true, computer: "this Mac", canManage: manages, sendsAtReset: true },
              ...(sends && { sendsRunAgain: true, retryTargets: true }),
            },
            ...(sends && { workMachines: [] }),
            bots: state.bots.map((bot) => ({
              ...bot,
              weekLimit: bot.id === "otto" && tokens ? { tokens, pause: true, held: true } : null,
            })),
            accounts: {
              ...state.accounts,
              accounts: [account],
              bindings: [
                {
                  ...state.accounts.bindings.find((each) => each.botId === "otto"),
                  ...{ botId: "otto", provider: "claude", account: account.id, model: "default" },
                },
              ],
            },
            transcripts: Object.fromEntries(
              Object.entries(state.transcripts).map(([key, transcript]) => [
                key,
                {
                  ...transcript,
                  runs: transcript.runs.map((run) =>
                    run.error
                      ? {
                          ...run,
                          error: {
                            ...{ message: "Usage limit reached.", kind: "usage-limit" },
                            ...{ resetsAt: at, subscription: "claude" },
                          },
                          ...(stopped && { atReset: { at, state: "not-sent", week } }),
                          ...(sends && { sendsAgain: sends }),
                        }
                      : run,
                  ),
                },
              ]),
            ),
          }) as unknown as ClawtrateState,
      );
    },
    { tokens, stopped, manages, sends },
  );
}

const outlasts = (page: Page) => page.getByTestId("week-outlasts");
const refusal = (page: Page) => page.getByTestId("week-refusal");
const sent = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(({ type }) =>
      ["sendAtReset", "sendAgain", "retryNotRun", "sendMessage"].includes(type),
    ),
  ) as Promise<(BridgeCommand & { pastWeekLimit?: true })[]>;
async function limitTo(page: Page, tokens: string) {
  await page.getByRole("button", { name: "Change limit" }).click();
  await page.getByTestId("week-limit").getByLabel("Tokens a week").fill(tokens);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("week-limit")).toHaveCount(0);
}

for (const size of [WIDE, PHONE])
  for (const theme of ["dark", "light"] as const)
    test.describe(`A retry a bot's weekly limit outlasts at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#6472: the card says before the press that the pause outlasts the reset, and while it waits", async ({
        page,
      }) => {
        await otto(page, theme);
        const card = page.getByTestId("used-up");
        await expect(outlasts(page)).toHaveText(PAUSED);
        await expect(card.getByTestId("try-at-reset")).toHaveAccessibleDescription(PAUSED);
        await picture(page, `week-retry-before-${theme}-${size.name}.png`);
        await card.getByTestId("try-at-reset").click();
        await expect(card.getByTestId("waits-for-reset")).toContainText(
          "Trying again at 7:20 PM, if this Mac is awake",
        );
        await expect(outlasts(page)).toHaveText(PAUSED);
        expect(await sent(page)).toHaveLength(1);
        await picture(card, `week-retry-waits-${theme}-${size.name}.png`);
      });

      test("#6472: stopped at the reset by the limit, the card says so with the date and what gets past it", async ({
        page,
      }) => {
        await otto(page, theme, { stopped: true });
        await expect(refusal(page).locator(".shelf-text")).toHaveText(STOPPED);
        await expect(page.getByRole("button", { name: /^Try (again|now)$/ })).toHaveCount(0);
        await picture(page, `week-retry-stopped-${theme}-${size.name}.png`);
        await page.getByRole("button", { name: "Send once anyway" }).click();
        await expect.poll(() => sent(page)).toHaveLength(1);
        expect((await sent(page))[0]).toMatchObject({ pastWeekLimit: true });
      });
    });

for (const size of [WIDE, PHONE])
  test.describe(`A retry of more than one message at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6185: the card says how many messages Try again sends, above its button", async ({
      page,
    }) => {
      await otto(page, "dark", { tokens: null, sends: 3 });
      const card = page.getByTestId("used-up");
      await expect(card.getByTestId("sends-all")).toHaveText(
        "Try again sends all 3 messages from this run.",
      );
      await picture(card, `try-again-sends-all-dark-${size.name}.png`);
    });
  });

test.describe("A retry and a changed weekly limit at 1440", () => {
  test.use(contextFor(WIDE));

  test("#6472: raised from the card, the words go, Undo is there and Try again at the reset has the keyboard", async ({
    page,
  }) => {
    await otto(page, "dark");
    await limitTo(page, "4000000");
    await expect(outlasts(page)).toHaveCount(0);
    await expect(page.getByTestId("used-up").getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(page.getByTestId("try-at-reset")).toBeFocused();
  });

  test("#6472: after it was stopped, too little keeps it held, and enough gives Try now", async ({
    page,
  }) => {
    await otto(page, "dark", { stopped: true });
    await limitTo(page, "1600000");
    await expect(refusal(page)).toContainText("1,600,000 tokens this week");
    await limitTo(page, "4000000");
    await expect(refusal(page)).toHaveCount(0);
    await expect(page.getByTestId("not-tried-at-reset")).toHaveText(
      "Not tried again: Otto had reached its weekly limit at 5:20 PM.",
    );
    await expect(page.getByRole("button", { name: "Try now", exact: true })).toBeVisible();
  });

  test("#6472: a bot with no limit has no word of one, and someone who can't change it is told who can", async ({
    page,
  }) => {
    await otto(page, "dark", { tokens: null });
    await expect(page.getByTestId("try-at-reset")).toBeVisible();
    await expect(outlasts(page)).toHaveCount(0);
    await otto(page, "dark", { manages: false });
    await expect(outlasts(page)).toHaveText(
      `${PAUSED} Only an Owner or a Manager can change a bot's limit.`,
    );
    await expect(page.getByRole("button", { name: "Change limit" })).toHaveCount(0);
  });
});
