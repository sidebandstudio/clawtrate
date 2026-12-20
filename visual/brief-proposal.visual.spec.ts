// A brief on a schedule a bot proposed in chat (#3807), on the fixture's briefs (`briefs=on`): the
// card that previews it, the card changed, the line once it is on, a change the bot proposed to the
// brief routine, and the brief's two kinds of day after: one with nothing new, and one whose run
// couldn't start. Each state is put in Marlow's chat by the fixture's state, after its last brief.
// The page clock is held before every load.
//
// With PROPOSAL_PICTURES naming a folder, each state's still is saved there too.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Routine, TranscriptItem } from "../packages/core/src/index.ts";
import { expect, NOW, picture, settle, type Theme } from "./fixture.ts";

const OUT = process.env.PROPOSAL_PICTURES;
if (OUT) mkdirSync(OUT, { recursive: true });

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";

const SIZES = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

const STATES = ["preview", "editing", "confirmed", "change", "failed", "quiet"] as const;
type State = (typeof STATES)[number];

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 20) await page.clock.runFor(Math.min(20, left));
}

/** Marlow's chat with the person's ask and the bot's proposal after its last brief, as `state` has. */
async function open(page: Page, theme: Theme, state: State) {
  await holdClock(page);
  await page.goto(`/?${SCENE}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await run(page, 400);
  await expect(page.getByTestId("brief")).toHaveCount(3);
  await page.evaluate(
    ({ state, now }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const chat = "agent:marlow:main";
      const MINUTE = 60_000;
      const change = state === "change";
      const ask: TranscriptItem = {
        id: "ask",
        messageId: "ask",
        role: "user",
        timestamp: now - 12 * MINUTE,
        model: null,
        blocks: [
          {
            kind: "text",
            text: change ? "Make my brief 8:30" : "Brief me every weekday at 8",
          },
        ],
      };
      const line: TranscriptItem = {
        id: "proposal",
        messageId: "proposal",
        role: "system",
        timestamp: now - 11 * MINUTE,
        model: null,
        blocks: [],
        engineLine: {
          kind: "brief-proposed",
          botId: "marlow",
          proposalId: "proposal",
          routineId: change ? "routine-brief" : null,
          change: change ? "routine-brief" : null,
          days: [1, 2, 3, 4, 5],
          time: change ? "08:30" : "08:00",
          timeZone: "America/New_York",
          phone: null,
        },
      };
      // A brief its run wrote on a day with nothing new.
      const quiet: TranscriptItem = {
        id: "brief-quiet",
        messageId: "brief-quiet",
        role: "assistant",
        timestamp: now - 2 * MINUTE,
        model: null,
        runId: "turn-brief-quiet",
        blocks: [
          {
            kind: "text",
            text: "## Evening brief\n\nNothing needs you.\n\nRead nothing.",
            messageId: "brief-quiet",
          },
        ],
        routineBrief: {
          routineId: "routine-brief",
          title: "Evening brief",
          needsYou: [],
          today: [],
          overnight: [],
          read: {
            since: now - 24 * 60 * MINUTE,
            bots: 0,
            overnight: { handed: 0, total: 0 },
            questions: { handed: 0, total: 0 },
          },
        },
      };
      clawtrateFixture.setState((current) => {
        const routines = current.routines.routines.flatMap((each): Routine[] => {
          if (each.id !== "routine-brief") return [each];
          if (state === "preview" || state === "editing") return [];
          const at = { ...each, schedule: { ...each.schedule, expr: "0 8 * * 1-5" } };
          if (state === "change") return [{ ...each, change: "routine-brief" }];
          // Its last run couldn't start: said under the brief before it.
          if (state === "failed")
            return [
              {
                ...at,
                lastRunAt: now - 30 * MINUTE,
                lastDueAt: now - 30 * MINUTE,
                lastStatus: "error",
                lastFailure: "not-started",
                lastError: "Marlow wasn't ready to run it.",
              },
            ];
          return [at];
        });
        const open = current.transcripts[chat]!;
        return {
          ...current,
          routines: { ...current.routines, routines },
          transcripts: {
            ...current.transcripts,
            [chat]: {
              ...open,
              items: [...open.items, ask, line, ...(state === "quiet" ? [quiet] : [])],
            },
          },
        };
      });
    },
    { state, now: NOW.getTime() },
  );
  await run(page, 400);
  const proposal = page.getByTestId("proposal");
  await expect(proposal).toBeVisible();
  if (state === "editing") {
    const card = proposal.getByTestId("repeat-card");
    await card.getByLabel("Time", { exact: true }).fill("07:45");
    await card.getByRole("button", { name: "Saturday" }).click();
    await expect(card.getByTestId("repeat-first")).toContainText("at 7:45 AM New York");
  }
}

/** What the record of a state is: the card or its line, or the brief's day under it. */
function recorded(page: Page, state: State): Locator {
  if (state === "failed") return page.getByTestId("repeat-failed");
  if (state === "quiet") return page.getByRole("article", { name: "Evening brief" });
  return page.getByTestId("proposal");
}

/** A still of the page with what `state` shows in view, saved only when pictures were asked for. */
async function still(page: Page, state: State, name: string) {
  if (!OUT) return;
  await recorded(page, state).evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.mouse.move(0, 0);
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: "disabled" });
}

test.describe("#3807: a brief proposed in chat", () => {
  test("#3807: the preview shows the bot, the days, the time, the next brief, what it reads, a quiet day and where it goes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark", "preview");
    const card = page.getByTestId("proposal").getByTestId("repeat-card");
    await expect(card.getByRole("heading", { name: "A brief on a schedule" })).toBeVisible();
    await expect(card.getByTestId("repeat-bot")).toHaveText("Marlow");
    await expect(card.getByRole("button", { name: "Close" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(card.getByRole("button", { name: "Turn on" })).toBeEnabled();
    await expect(card.getByTestId("repeat-first")).toHaveText(
      "First brief tomorrow at 8:00 AM New York, from Marlow to this chat and your phone.",
    );
  });

  test("#3807: a change the bot proposed says what the brief is now, and saves only from the card", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark", "change");
    const card = page.getByTestId("proposal").getByTestId("repeat-card");
    await expect(card.getByTestId("proposal-now")).toHaveText(
      "Marlow sends this brief weekdays at 7:30 AM New York. Next: Tomorrow.",
    );
    await expect(card.getByRole("button", { name: "Turn off" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Save change" })).toBeEnabled();
    await expect(card.getByTestId("repeat-first")).toHaveText(
      "Next brief tomorrow at 8:30 AM New York, from Marlow to this chat and your phone.",
    );
  });

  for (const state of STATES)
    for (const theme of ["dark", "light"] as const)
      for (const size of SIZES)
        test(`#3807: records of the ${state} state, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme, state);
          await still(page, state, `${state}-${size.name}-${theme}`);
          await picture(recorded(page, state), `brief-proposal-${state}-${theme}-${size.name}.png`);
        });
});
