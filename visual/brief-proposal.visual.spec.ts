// A brief on a schedule a bot proposed in chat (#3807), on the fixture's briefs (`briefs=on`): the
// card that previews it, the card changed, the receipt once it is on, a change the bot proposed to
// the brief routine and its receipt once saved, an earlier card's receipt under a later proposal, a
// new brief's Turn on refused once the chat has one made elsewhere, a change to a paused brief, the line
// an engine from before receipts shows, a receipt saved in a time zone named another way, and the
// brief's two kinds of day after: one with nothing new, and one whose run couldn't start. Each state is put in Marlow's chat by the fixture's
// state, after its last brief. While a new brief stands proposed, the offer to repeat the brief
// above it stands aside. At phone width the card ends above the message box with the gap any last
// message has, at rest and while editing. The page clock is held before every load.
//
// With PROPOSAL_PICTURES naming a folder, each state's still is saved there too.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Routine, TranscriptItem } from "../packages/core/src/index.ts";
import { expect, NOW, picture, settle, type Theme } from "./fixture.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const OUT = process.env.PROPOSAL_PICTURES;
if (OUT) mkdirSync(OUT, { recursive: true });

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";

const SIZES = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

const STATES = [
  "preview",
  "editing",
  "confirmed",
  "change",
  "changed",
  "failed",
  "quiet",
  "earlier",
  "taken",
  "paused",
  "update",
  "alias",
] as const;
type State = (typeof STATES)[number];

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 20) await page.clock.runFor(Math.min(20, left));
}

/** Marlow's chat, its history loaded by the page clock. */
async function load(page: Page, theme: Theme, extra = "") {
  await holdClock(page);
  await page.goto(`/?${SCENE}&theme=${theme}${extra}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await run(page, 400);
  await expect(page.getByTestId("brief")).toHaveCount(3);
}

/** Marlow's chat with the person's ask and the bot's proposal after its last brief, as `state` has. */
async function open(page: Page, theme: Theme, state: State, extra = "") {
  await load(page, theme, extra);
  await put(page, state);
  if (state === "editing") await edit(page);
  // Turned on with a brief already in the chat: the engine refuses it.
  if (state === "taken") {
    await page.getByTestId("proposal").getByRole("button", { name: "Turn on" }).click();
    await run(page, 400);
    await expect(page.getByTestId("proposal-taken")).toBeVisible();
    await expect(
      page.getByTestId("proposal").getByRole("button", { name: "Open in Routines" }),
    ).toBeVisible();
  }
}

/**
 * Every animation of the page that ends, the card's arrival among them, run to its end. The page
 * clock doesn't hold them, and a press on a card still arriving is retried by the test runner with
 * the button scrolled to the middle of the view: a scroll the chat takes as the person's own.
 */
async function arrived(page: Page) {
  await page.evaluate(() => {
    for (const each of document.getAnimations())
      if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
  });
}

/** The person's ask and the bot's proposal, after the chat's last brief, as `state` has them. */
async function put(page: Page, state: State | "custom") {
  await page.evaluate(
    ({ state, now, NY, ALIAS }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const chat = "agent:marlow:main";
      const MINUTE = 60_000;
      const change = ["change", "changed", "paused", "alias", "custom"].includes(state);
      // What a press on the card wrote, as the engine keeps it on the card's line.
      const receipt =
        state === "changed"
          ? { did: "changed" as const, days: [1, 2, 3, 4, 5], time: "08:30", timeZone: NY }
          : state === "alias"
            ? { did: "changed" as const, days: [1, 2, 3, 4, 5], time: "08:30", timeZone: ALIAS }
            : state === "confirmed" ||
                state === "failed" ||
                state === "quiet" ||
                state === "earlier"
              ? { did: "turned-on" as const, days: [1, 2, 3, 4, 5], time: "08:00", timeZone: NY }
              : null;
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
          timeZone: NY,
          phone: null,
          receipt,
        },
      };
      // Asked again after it was turned on: a change to that brief, under the first card's receipt.
      const again: TranscriptItem[] = [
        {
          id: "ask-again",
          messageId: "ask-again",
          role: "user",
          timestamp: now - 10 * MINUTE,
          model: null,
          blocks: [{ kind: "text", text: "Make my brief 8:30" }],
        },
        {
          id: "proposal-again",
          messageId: "proposal-again",
          role: "system",
          timestamp: now - 9 * MINUTE,
          model: null,
          blocks: [],
          engineLine: {
            kind: "brief-proposed",
            botId: "marlow",
            proposalId: "proposal-again",
            routineId: "routine-brief",
            change: "routine-brief",
            days: [1, 2, 3, 4, 5],
            time: "08:30",
            timeZone: NY,
            phone: null,
            receipt: null,
          },
        },
      ];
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
          if (state === "preview" || state === "editing" || state === "update") return [];
          const at = { ...each, schedule: { ...each.schedule, expr: "0 8 * * 1-5" } };
          if (state === "custom")
            return [
              { ...each, change: each.id, schedule: { ...each.schedule, expr: "0 8 1 * *" } },
            ];
          if (state === "change") return [{ ...each, change: "routine-brief" }];
          if (state === "earlier") return [{ ...at, change: "routine-brief" }];
          // Paused from under its brief: a change proposed to it says so.
          if (state === "paused")
            return [{ ...at, change: "routine-brief", enabled: false, nextRunAt: null }];
          // Saved from the card in a zone named another way.
          if (state === "alias")
            return [
              {
                ...each,
                schedule: { ...each.schedule, expr: "30 8 * * 1-5", tz: ALIAS },
                change: "edit-1",
              },
            ];
          // Made elsewhere for 10:00 after this card came: its Turn on is refused.
          if (state === "taken")
            return [
              {
                ...each,
                schedule: { ...each.schedule, expr: "0 10 * * 1-5" },
                change: "routine-brief",
              },
            ];
          // Saved as proposed: changed since the proposal, to its time.
          if (state === "changed")
            return [
              {
                ...each,
                schedule: { ...each.schedule, expr: "30 8 * * 1-5" },
                change: "edit-1",
              },
            ];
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
          // An engine from before receipts: its welcome doesn't say it writes them.
          ...(state === "update"
            ? { connection: { ...current.connection, proposalReceipts: false } }
            : {}),
          routines: { ...current.routines, routines },
          transcripts: {
            ...current.transcripts,
            [chat]: {
              ...open,
              items: [
                ...open.items,
                ask,
                line,
                ...(state === "quiet" ? [quiet] : []),
                ...(state === "earlier" ? again : []),
              ],
            },
          },
        };
      });
    },
    { state, now: NOW.getTime(), NY: "America/New_York", ALIAS: "US/Eastern" },
  );
  await run(page, 400);
  await expect(page.getByTestId("proposal").last()).toBeVisible();
  // The card is drawn once the read of its brief answers: its arrival may start after that.
  await run(page, 400);
  await arrived(page);
}

/** The card changed in place: its time, a day more, and a zone with a longer name. */
async function edit(page: Page) {
  const card = page.getByTestId("proposal").getByTestId("repeat-card");
  await card.getByLabel("Time", { exact: true }).fill("07:45");
  await card.getByRole("button", { name: "Saturday" }).click();
  await pickFrom(card.getByLabel("Time zone"), "Port Moresby");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("07:45");
  await expect(card.getByLabel("Time zone")).toHaveAccessibleName("Time zone: Port Moresby");
  await run(page, 400);
}

/**
 * How far the chat's last drawn row ends above the message box, as the chat draws it at its end:
 * the box's top less the row's bottom, the row the card when `card` is given.
 */
function roomAbove(page: Page, card?: Locator): Promise<number> {
  const last = card ?? page.getByTestId("transcript");
  return last.evaluate((element, whole) => {
    let bottom = element.getBoundingClientRect().bottom;
    if (whole) {
      const column = element.firstElementChild;
      const rows = [...(column?.children ?? [])].filter(
        (row) => row.getBoundingClientRect().height > 0,
      );
      bottom = rows.at(-1)!.getBoundingClientRect().bottom;
    }
    const box = document.querySelector('[data-testid="composer"] .composer-box')!;
    return box.getBoundingClientRect().top - bottom;
  }, card === undefined);
}

/** What the record of a state is: the card or its receipt, or the brief's day under it. */
function recorded(page: Page, state: State): Locator {
  if (state === "failed") return page.getByTestId("repeat-failed");
  if (state === "quiet") return page.getByRole("article", { name: "Evening brief" });
  if (state === "earlier") return page.getByTestId("proposal").first();
  return page.getByTestId("proposal");
}

/** A still of the page at the chat's end, as it rests, saved only when pictures were asked for. */
async function still(page: Page, name: string) {
  if (!OUT) return;
  await page.mouse.move(0, 0);
  await arrived(page);
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}.png`), animations: "disabled" });
}

for (const size of SIZES)
  test("#8662: a bot reply opens only its named routine at " + size.name, async ({ page }) => {
    await page.setViewportSize(size);
    await load(page, "dark");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const key = "agent:marlow:main";
        const chat = state.transcripts[key]!;
        const reply: TranscriptItem = {
          id: "routine-answer",
          messageId: "routine-answer",
          role: "assistant",
          timestamp: Date.now(),
          model: null,
          runId: "routine-answer",
          blocks: [
            {
              kind: "text",
              messageId: "routine-answer",
              text:
                "The routine is still paused. [Open in Routines](clawtrate-setting:routine/" +
                state.connection.gatewayId +
                "/marlow/routine-brief)",
            },
          ],
        };
        return {
          ...state,
          routines: {
            ...state.routines,
            routines: state.routines.routines.map((one) =>
              one.id === "routine-brief"
                ? { ...one, enabled: false, nextRunAt: null, pausedReason: "imported" as const }
                : one,
            ),
          },
          transcripts: { ...state.transcripts, [key]: { ...chat, items: [...chat.items, reply] } },
        };
      });
    });
    await run(page, 400);
    await arrived(page);
    const open = page.getByRole("button", { name: "Open in Routines for Marlow" });
    await expect(open).toBeVisible();
    await picture(open, "routine-answer-dark-" + size.name + ".png");
    await open.click();
    await run(page, 800);
    await expect(
      page.getByTestId("routines-view").getByRole("heading", { name: "Morning brief" }),
    ).toBeVisible();
  });

test.describe("#3807: a brief proposed in chat", () => {
  test("#3890: the preview shows the bot, the days, the time, what it reads, a quiet day and where it goes, and names no first brief", async ({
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
      "From Marlow to this chat and your phone.",
    );
  });

  for (const size of SIZES)
    test(`#9613: with no iPhone connected a proposed brief goes to the chat alone, and says so, at ${size.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await open(page, "dark", "preview", "&paired=none");
      const card = page.getByTestId("proposal").getByTestId("repeat-card");
      const phone = card.getByRole("button", { name: "Phone notification" });
      await expect(phone).toHaveAttribute("aria-pressed", "false");
      await expect(phone).toHaveAccessibleDescription("No iPhone is connected yet.");
      await expect(card.getByText("No iPhone is connected yet.")).toBeVisible();
      await expect(card.getByTestId("repeat-first")).toHaveText("From Marlow to this chat.");
      // It stays the person's choice.
      await phone.click();
      await expect(phone).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByTestId("repeat-first")).toHaveText(
        "From Marlow to this chat and your phone.",
      );
      expect(await card.evaluate((each) => each.scrollWidth - each.clientWidth)).toBe(0);
    });

  test("#3807: while a new brief stands proposed, the offer to repeat the brief above it stands aside, and is back once it is cancelled", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await load(page, "dark");
    // With no brief routine in the chat, the offer under its last brief.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((current) => ({
        ...current,
        routines: {
          ...current.routines,
          routines: current.routines.routines.filter((each) => each.id !== "routine-brief"),
        },
      }));
    });
    await run(page, 400);
    const offer = page.getByTestId("repeat-offer");
    await expect(offer).toHaveText("Want this brief every weekday?Repeat this brief");
    await put(page, "preview");
    await expect(offer).toHaveCount(0);
    await page.getByTestId("proposal").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("proposal-cancelled")).toHaveText(
      "Cancelled. Nothing was set up.",
    );
    await expect(offer).toHaveText("Want this brief every weekday?Repeat this brief");
  });

  test("#3807: once on or saved, a one-line receipt in the card's place, and the brief's live line only under the brief", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await open(page, "dark", "confirmed");
    await expect(page.getByTestId("proposal")).toHaveText(
      "Turned on for weekdays at 8:00 AM New York.",
    );
    const live = page.getByTestId("transcript").getByText(/ sends this brief /);
    await expect(live).toHaveCount(1);
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 8:00 AM New York.",
    );
    await load(page, "dark");
    await put(page, "changed");
    await expect(page.getByTestId("proposal")).toHaveText(
      "Changed to weekdays at 8:30 AM New York.",
    );
    await expect(live).toHaveCount(1);
  });

  for (const state of ["preview", "change"] as const)
    test(`#3807: at phone width the ${state} card ends above the message box with a last message's gap, at rest and while editing`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await load(page, "dark");
      const usual = await roomAbove(page);
      expect(usual).toBeGreaterThan(0);
      await put(page, state);
      const card = page.getByTestId("proposal").getByTestId("repeat-card");
      expect(await roomAbove(page, card)).toBeGreaterThanOrEqual(usual);
      await edit(page);
      expect(await roomAbove(page, card)).toBeGreaterThanOrEqual(usual);
      // With no day chosen its last line says so; a day chosen again, the card is as it was.
      const height = () => card.evaluate((element) => element.getBoundingClientRect().height);
      const full = await height();
      for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"])
        await card.getByRole("button", { name: day }).click();
      await expect(card.getByTestId("repeat-first")).toHaveText("Choose at least one day.");
      await run(page, 400);
      expect(await roomAbove(page, card)).toBeGreaterThanOrEqual(usual);
      await card.getByRole("button", { name: "Monday" }).click();
      await run(page, 400);
      expect(await height()).toBe(full);
      expect(await roomAbove(page, card)).toBeGreaterThanOrEqual(usual);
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
      "From Marlow to this chat and your phone.",
    );
  });

  test("#8616: a proposal for a custom schedule opens its routine without saving a change", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await load(page, "dark");
    await put(page, "custom");
    const card = page.getByTestId("proposal");
    await expect(card.getByRole("button", { name: "Save change" })).toHaveCount(0);
    await card.getByRole("button", { name: "Open in Routines" }).click();
    await run(page, 400);
    await expect(page.getByTestId("routine-facts")).toBeVisible();
  });

  for (const state of STATES)
    for (const theme of ["dark", "light"] as const)
      for (const size of SIZES)
        test(`#3807: records of the ${state} state, ${theme} at ${size.name}`, async ({ page }) => {
          await page.setViewportSize({ width: size.width, height: size.height });
          await open(page, theme, state);
          await still(page, `${state}-${size.name}-${theme}`);
          await picture(recorded(page, state), `brief-proposal-${state}-${theme}-${size.name}.png`);
        });
});
