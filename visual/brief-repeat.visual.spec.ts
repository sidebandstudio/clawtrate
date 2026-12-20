// Repeat this brief: under the newest brief in its chat, the offer, the card that turns it into a
// brief routine for any bot, and the line with Edit, Save and Turn off. The fixture's record
// says when a brief is on, paused or missed. Retrying a create keeps its id until the outcome
// is known. The page clock is held before every load.
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  Routine,
  TranscriptItem,
} from "../packages/core/src/index.ts";
import { expect, NOW, type Theme } from "./fixture.ts";

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";
const CHAT = "agent:marlow:main";

const SIZES = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

type Fixture = {
  getState(): ClawtrateState;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  sent: BridgeCommand[];
};

async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 20) await page.clock.runFor(Math.min(20, left));
}

/** A change to the fixture's state, in the page. */
async function change(page: Page, kind: string, arg: unknown = null) {
  await page.evaluate(
    ({ kind, arg, chat, now: NOW_MS }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const routines = state.routines.routines;
        const put = (next: Routine[]) => ({
          ...state,
          routines: { ...state.routines, routines: next },
        });
        const items = (change: (items: TranscriptItem[]) => TranscriptItem[]) => ({
          ...state,
          transcripts: {
            ...state.transcripts,
            [chat]: { ...state.transcripts[chat]!, items: change(state.transcripts[chat]!.items) },
          },
        });
        const started = (fields: object) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            marlow: state.tasksByBot.marlow!.map((task) =>
              task.key === chat ? { ...task, ...fields } : task,
            ),
          },
        });
        switch (kind) {
          case "no-routine":
            return put(routines.filter((each) => each.purpose !== "brief"));
          case "new-brief":
            return items((all) => {
              const last = all.findLast((item) => item.routineBrief)!;
              const id = "brief-new";
              return [
                ...all,
                {
                  ...last,
                  id,
                  messageId: id,
                  runId: "turn-" + id,
                  timestamp: NOW_MS,
                  routineBrief: { ...last.routineBrief!, title: "New brief" },
                  blocks: [{ kind: "text", messageId: id, text: "A new brief." }],
                },
              ];
            });
          case "spring":
            return put(
              routines.map((each) =>
                each.purpose === "brief"
                  ? {
                      ...each,
                      schedule: { ...each.schedule, expr: "30 2 * * *" },
                      nextRunAt: Date.parse("2027-03-14T03:30:00-04:00"),
                    }
                  : each,
              ),
            );
          case "moved":
          case "no-change":
            return put(
              routines.map((each) => {
                if (each.purpose !== "brief") return each;
                if (kind === "moved") return { ...each, sharedSessionKey: "agent:marlow:later" };
                const { change: _, ...rest } = each;
                return rest;
              }),
            );
          case "replace":
          case "reschedule":
          case "completed":
          case "plain":
            return put(
              routines.map((each) => {
                if (each.purpose !== "brief") return each;
                if (kind === "replace")
                  return { ...each, id: "replacement", change: "replacement" };
                if (kind === "reschedule")
                  return {
                    ...each,
                    change: "later",
                    schedule: { ...each.schedule, expr: "0 9 * * 1-5" },
                  };
                if (kind === "completed")
                  return {
                    ...each,
                    enabled: false,
                    nextRunAt: null,
                    schedule: {
                      ...each.schedule,
                      kind: "at",
                      expr: null,
                      at: new Date(each.lastRunAt!).toISOString(),
                    },
                  };
                const { purpose: _, reads: __, deliver: ___, ...plain } = each;
                return { ...plain, change: "later", text: "Another job." };
              }),
            );
          case "edited":
            return put(
              routines.map((each) =>
                each.purpose === "brief" ? { ...each, change: "later" } : each,
              ),
            );
          case "paused":
            // Paused on the Routines page, or on another device.
            return put(
              routines.map((each) =>
                each.purpose === "brief" ? { ...each, enabled: false, nextRunAt: null } : each,
              ),
            );
          case "no-guards":
            return { ...state, connection: { ...state.connection, routineGuards: false } };
          case "reattach":
            return {
              ...state,
              connection: {
                ...state.connection,
                target: state.connection.target + 1,
                hello: state.connection.hello + 1,
              },
            };
          case "another-engine":
            return {
              ...state,
              connection: {
                ...state.connection,
                gatewayId: typeof arg === "string" ? arg : "another",
              },
            };
          case "flag-on":
            return { ...state, connection: { ...state.connection, briefRoutines: true } };
          case "flag-off":
            // An engine from before: its brief routines can't name their chat.
            return { ...state, connection: { ...state.connection, briefRoutines: false } };
          case "own-bot-started":
            return started({
              startedBy: { botId: "marlow", fromKey: "agent:marlow:errands" },
              startedByBot: "marlow",
            });
          case "other-bot-started":
            // Only the fact that a bot started it: the started-from line is its own bot's.
            return started({ startedByBot: "otto" });
          case "brief-last":
            // Nothing after the newest brief: the card is the chat's last thing.
            return items((all) =>
              all.slice(0, all.findIndex((item) => item.messageId === "brief-monday") + 1),
            );
          case "missed":
          case "busy":
          case "unsaid":
          case "failed": {
            // The 7:30 run `days` before today, after the newest brief, which came the day before.
            const {
              days = 0,
              failure,
              error = null,
              late = 0,
              noSlot = false,
            } = (arg ?? {}) as {
              days?: number;
              failure?: string;
              error?: string | null;
              // Recorded this long after it was due, with its due time, as the engine names both.
              late?: number;
              noSlot?: boolean;
            };
            const ran = NOW_MS - 10 * 3_600_000 - 10 * 60_000 - days * 24 * 3_600_000;
            const moved = items((all) =>
              all.map((item) =>
                item.messageId === "brief-monday"
                  ? { ...item, timestamp: ran - 24 * 3_600_000 }
                  : item,
              ),
            );
            return {
              ...moved,
              routines: {
                ...moved.routines,
                routines: routines.map((each) =>
                  each.purpose === "brief"
                    ? kind === "failed"
                      ? {
                          ...each,
                          lastRunAt: ran + late,
                          ...(noSlot ? {} : { lastDueAt: ran }),
                          lastStatus: "error" as const,
                          lastError: error,
                          ...(failure === undefined
                            ? {}
                            : { lastFailure: failure as NonNullable<Routine["lastFailure"]> }),
                        }
                      : {
                          ...each,
                          lastRunAt: ran + late,
                          ...(noSlot ? {} : { lastDueAt: ran }),
                          lastStatus: "skipped" as const,
                          // Why it was skipped, as the engine names it; none from an engine before.
                          ...(kind === "unsaid" ? {} : { lastSkip: kind }),
                        }
                    : each,
                ),
              },
            };
          }
          case "isolated":
            // A brief routine whose runs each go to a new chat; this brief is one of its runs.
            return put(
              routines.map((each) => {
                if (each.purpose !== "brief") return each;
                const { sharedSessionKey: _, ...rest } = each;
                return { ...rest, target: "isolated" as const, canRecreate: true };
              }),
            );
          case "away":
            return { ...state, connection: { ...state.connection, status: "connecting" as const } };
          case "message": {
            // A message after the newest brief: the person's, or a bot's reply; long to scroll past.
            const [role, n, long] = arg as ["user" | "assistant", number, boolean];
            const brief = state.transcripts[chat]!.items.find(
              (item) => item.messageId === "brief-monday",
            )!;
            const id = `after-${n}`;
            const text = long ? "Notes for later. ".repeat(400).trim() : "Thanks, noted.";
            const item: TranscriptItem = {
              id,
              role,
              timestamp: brief.timestamp! + n * 60_000,
              blocks: [{ kind: "text", text, messageId: id }],
              model: null,
              messageId: id,
            };
            return items((all) => [...all, item]);
          }
          case "drop-message":
            // A row that leaves the page: a waiting row replaced, say.
            return items((all) => all.filter((item) => item.id !== `after-${String(arg)}`));
          case "long":
            return {
              ...state,
              bots: state.bots.map((bot) =>
                bot.id === "marlow" ? { ...bot, name: String(arg) } : bot,
              ),
            };
        }
        return state;
      });
    },
    { kind, arg, chat: CHAT, now: NOW.getTime() },
  );
}

async function open(
  page: Page,
  theme: Theme,
  size: { name: string; width: number; height: number },
  extra = "",
) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await holdClock(page);
  await page.goto(`/?${SCENE}&theme=${theme}${extra}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await run(page, 400);
  await expect(page.getByTestId("brief").first()).toBeVisible();
}

const repeat = (page: Page) => page.getByTestId("repeat");
const card = (page: Page) => page.getByTestId("repeat-card");
const notice = (page: Page) => page.getByTestId("rail-notice");

/** Bring the area under the newest brief into view, its end at the bottom of the transcript. */
async function toRepeat(page: Page) {
  await repeat(page).evaluate((element) => element.scrollIntoView({ block: "end" }));
  await run(page, 300);
}

const sentOf = (page: Page, reads = false) =>
  page.evaluate(
    (reads) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((each) =>
        (reads
          ? /BriefRoutine|RoutineEnabled|removeRoutine|readBotRoutines/
          : /BriefRoutine|RoutineEnabled|removeRoutine/
        ).test(each.type),
      ),
    reads,
  );
const writes = async (page: Page) => (await sentOf(page)).map((each) => each.type);

/** Where the newest brief's head and the transcript's scroll are, to the pixel. */
const place = (page: Page) =>
  page.evaluate(() => {
    const briefs = document.querySelectorAll('[data-testid="brief"]');
    const head = briefs[briefs.length - 1]!.getBoundingClientRect();
    const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
    return { head: Math.round(head.top), scrollTop: Math.round(scroller.scrollTop) };
  });

/** The transcript at its very end, as a person who scrolled down to the card's buttons has it. */
async function toEnd(page: Page) {
  await page.getByTestId("transcript").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll"));
  });
  await run(page, 200);
}

/** A press from the keyboard where the control is, so nothing scrolls it into view first. */
async function pressInPlace(page: Page, name: string) {
  await card(page)
    .getByRole("button", { name, exact: true })
    .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
}

/** Undo in the notice, pressed from the keyboard where it is. */
async function undo(page: Page) {
  await notice(page)
    .getByRole("button", { name: "Undo" })
    .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  await run(page, 400);
}

async function openCard(page: Page) {
  await page.getByRole("button", { name: "Repeat this brief" }).click();
  await run(page, 300);
  await expect(card(page)).toBeVisible();
}

/** Turn on, then its read, its write and any read after it answered. */
async function turnOn(page: Page) {
  await card(page).getByRole("button", { name: "Turn on" }).click();
  await run(page, 1_000);
}

/** Whether the room the card took is kept under the line. */
const kept = (page: Page) => page.evaluate(() => document.querySelector(".rrepeat-room") !== null);

/** What is past the right edge of `box`'s element, by class. */
const pastEdge = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    return [...element.querySelectorAll<HTMLElement>("*")]
      .filter((each) => each.getBoundingClientRect().right > right + 0.5)
      .map((each) => each.className || each.tagName);
  });

test.describe("Repeat this brief", () => {
  test("the offer opens the card filled from this brief, and Turn on reads first and writes once", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await expect(page.getByTestId("repeat-offer")).toHaveText(
      "Want this brief every weekday?Repeat this brief",
    );
    await openCard(page);
    // The brief's own bot, chosen from every bot.
    await expect(card(page).getByLabel("Bot")).toHaveValue("marlow");
    await expect(card(page).getByText("This chat", { exact: true })).toBeVisible();
    await expect(card(page).getByRole("button", { name: "Monday" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(card(page).getByRole("button", { name: "Saturday" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "First brief tomorrow at 1:40 PM New York, from Marlow to this chat and your phone.",
    );
    await turnOn(page);
    expect((await sentOf(page, true)).map((each) => each.type)).toEqual([
      "readBotRoutines",
      "createBriefRoutine",
    ]);
    expect((await sentOf(page))[0]).toMatchObject({
      type: "createBriefRoutine",
      input: {
        botId: "marlow",
        name: "Marlow's brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expr: "40 13 * * 1-5", tz: "America/New_York" },
        target: "other",
        deliver: { chat: true, phone: true },
        taskId: CHAT,
      },
    });
    await expect(page.getByTestId("repeat-on")).toHaveText(
      "Marlow sends this brief weekdays at 1:40 PM New York. Next: Tomorrow.Edit",
    );
    await expect(page.getByTestId("repeat-on").getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(notice(page)).toContainText("Repeats weekdays. Next brief tomorrow at 1:40 PM.");
    // Undo removes what was made, and the offer comes back.
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await run(page, 400);
    expect(await writes(page)).toEqual(["createBriefRoutine", "removeRoutine"]);
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
  });

  test("an Undo that doesn't go through says so, with its reason or that the brief still repeats", async ({
    page,
  }) => {
    for (const [mode, words] of [
      ["fail", "Couldn't undo: missing scope: operator.admin"],
      ["silent", "Couldn't undo. The brief still repeats."],
    ] as const) {
      await open(page, "dark", SIZES[0], `&delete=${mode}`);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      await undo(page);
      await run(page, 200);
      await expect(notice(page)).toHaveText(new RegExp(`^${words.replace(/[.]/g, "\\.")}`));
      await expect(page.getByTestId("repeat-on")).toBeVisible();
    }
  });

  test("#3604: a chat with a brief routine on shows its line with Edit, and no offer", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await toRepeat(page);
    await expect(page.getByTestId("repeat-on")).toHaveText(
      "Marlow sends this brief weekdays at 7:30 AM New York. Next: Tomorrow.Edit",
    );
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
  });

  test("#3604: Edit writes only what changed, with Undo, and Turn off pauses it with Undo", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await toRepeat(page);
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    await expect(card(page).getByRole("heading", { name: "Edit this brief" })).toBeVisible();
    await expect(card(page).getByTestId("repeat-bot")).toHaveText("Marlow");
    await expect(card(page).getByRole("button", { name: "Save" })).toBeDisabled();
    await card(page).getByRole("button", { name: "Phone notification" }).click();
    await card(page).getByRole("button", { name: "Save" }).click();
    await run(page, 400);
    let sent = await sentOf(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "updateBriefRoutine",
      edit: { deliver: { phone: false } },
    });
    expect(Object.keys((sent[0] as { edit: object }).edit)).toEqual(["deliver"]);
    await expect(notice(page)).toContainText("Saved “");
    await undo(page);
    sent = await sentOf(page);
    expect(sent[1]).toMatchObject({
      type: "updateBriefRoutine",
      edit: { deliver: { phone: true } },
    });
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    await card(page).getByRole("button", { name: "Turn off" }).click();
    await run(page, 700);
    sent = await sentOf(page);
    expect(sent.at(-1)).toMatchObject({ type: "setRoutineEnabled", enabled: false });
    await expect(page.getByTestId("repeat-paused")).toHaveText("Marlow's brief is paused.Turn on");
    await expect(notice(page)).toContainText("Paused “");
    await undo(page);
    expect((await sentOf(page)).at(-1)).toMatchObject({ type: "setRoutineEnabled", enabled: true });
  });

  test("#3604: a chat with a brief routine paused says so, and Turn on resumes it", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "paused");
    await toRepeat(page);
    await expect(page.getByTestId("repeat-paused")).toHaveText("Marlow's brief is paused.Turn on");
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
    await page.getByTestId("repeat-paused").getByRole("button", { name: "Turn on" }).click();
    await run(page, 700);
    const sent = await sentOf(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "setRoutineEnabled", enabled: true });
  });

  test("a routine paused on the Routines page while the card is open takes the card away", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    // Made, then paused, elsewhere: the chat has a brief routine.
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: [
            ...state.routines.routines,
            {
              ...state.routines.routines[0]!,
              id: "routine-brief-paused",
              change: "routine-brief-paused",
              name: "Marlow's brief",
              purpose: "brief",
              enabled: false,
              nextRunAt: null,
              sharedSessionKey: "agent:marlow:main",
              schedule: { kind: "cron", expr: "30 7 * * 1-5", tz: "America/New_York" },
            } as Routine,
          ],
        },
      }));
    });
    await run(page, 100);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-paused")).toHaveText("Marlow's brief is paused.Turn on");
    expect(await writes(page)).toEqual([]);
  });

  test("an engine whose brief routines can't name their chat is offered no card", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "flag-off");
    await toRepeat(page);
    // The line of the routine that is on still shows, from the record.
    await expect(page.getByTestId("repeat-on")).toContainText("Marlow sends this brief weekdays");
    await change(page, "no-routine");
    await expect(page.getByTestId("repeat-offer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Phone notification" })).toHaveCount(0);
    expect(await sentOf(page, true)).toEqual([]);
  });

  for (const [kind, who] of [
    ["own-bot-started", "its own bot"],
    ["other-bot-started", "another bot"],
  ] as const)
    test(`a chat ${who} started is filled in as the bot's chat, and keeps its offer`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, kind);
      await openCard(page);
      await expect(card(page).getByText("Marlow's chat", { exact: true })).toBeVisible();
      await expect(card(page).getByText("This chat", { exact: true })).toHaveCount(0);
      await expect(card(page).getByTestId("repeat-first")).toHaveText(
        "First brief tomorrow at 1:40 PM New York, from Marlow to Marlow's chat and your phone.",
      );
      await turnOn(page);
      const sent = await sentOf(page);
      expect(sent.map((each) => each.type)).toEqual(["createBriefRoutine"]);
      expect((sent[0] as { input: object }).input).not.toHaveProperty("taskId");
      await expect(page.getByTestId("repeat-offer")).toBeVisible();
      await expect(notice(page)).toContainText(
        "Repeats weekdays. Next brief tomorrow at 1:40 PM in Marlow's chat.",
      );
    });

  test("#3604: another bot's brief goes to its chat, and this chat keeps its offer", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
    await expect(card(page).getByText("Otto's chat", { exact: true })).toBeVisible();
    await expect(card(page).getByTestId("repeat-first")).toContainText("from Otto to Otto's chat");
    await turnOn(page);
    const sent = await sentOf(page, true);
    expect(sent.map((each) => each.type)).toEqual(["readBotRoutines", "createBriefRoutine"]);
    expect(sent[0]).toMatchObject({ type: "readBotRoutines", botId: "otto" });
    expect(sent[1]).toMatchObject({ input: { botId: "otto", name: "Otto's brief" } });
    expect((sent[1] as { input: object }).input).not.toHaveProperty("taskId");
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
    await expect(notice(page)).toContainText(
      "Repeats weekdays. Next brief tomorrow at 1:40 PM in Otto's chat.",
    );
  });

  test("#3604: after Not confirmed, another bot is another routine: read first, then made", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unlisted");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await run(page, 1_000);
    await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
    await turnOn(page);
    expect(await writes(page)).toEqual(["createBriefRoutine", "createBriefRoutine"]);
    expect((await sentOf(page))[1]).toMatchObject({ input: { botId: "otto" } });
  });

  test("#3604: the missed line shows only for a run the engine skipped as missed", async ({
    page,
  }) => {
    for (const [kind, shown] of [
      ["missed", true],
      ["busy", false],
      ["unsaid", false],
    ] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, kind);
      await toRepeat(page);
      await expect(page.getByTestId("repeat-on")).toBeVisible();
      await expect(page.getByTestId("repeat-missed")).toHaveCount(shown ? 1 : 0);
      if (!shown) continue;
      await expect(page.getByTestId("repeat-missed")).toHaveText(
        "Marlow couldn't write today's brief: your computer was away at 7:30 AM.",
      );
    }
  });

  test("#3604: the line names the day the run was for: today, yesterday, or the weekday", async ({
    page,
  }) => {
    for (const [days, day] of [
      [0, "today"],
      [1, "yesterday"],
      [3, "Friday"],
    ] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "missed", { days });
      await toRepeat(page);
      await expect(page.getByTestId("repeat-missed")).toContainText(
        `Marlow couldn't write ${day}'s brief: your computer was away at 7:30 AM.`,
      );
    }
  });

  test("#3604: a missed run names the time and day it was due, not when the engine came back", async ({
    page,
  }) => {
    for (const [arg, words] of [
      // Due at 7:30, recorded at 9:02 once the machine was back.
      [
        { days: 0, late: 92 * 60_000 },
        "Marlow couldn't write today's brief: your computer was away at 7:30 AM.",
      ],
      // Due on Friday, recorded on Monday.
      [
        { days: 3, late: 3 * 24 * 3_600_000 },
        "Marlow couldn't write Friday's brief: your computer was away at 7:30 AM.",
      ],
    ] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "missed", arg);
      await toRepeat(page);
      await expect(page.getByTestId("repeat-missed")).toHaveText(words);
    }
  });

  test("#3604: a run that never started says so with its reason and the day it was due", async ({
    page,
  }) => {
    for (const [arg, words] of [
      [
        { failure: "not-started", error: "Marlow wasn't ready to run it.", days: 0 },
        "Marlow couldn't write today's brief: Marlow wasn't ready to run it.",
      ],
      [
        {
          failure: "not-started",
          error: "Marlow wasn't ready to run it.",
          days: 1,
          late: 24 * 3_600_000,
        },
        "Marlow couldn't write yesterday's brief: Marlow wasn't ready to run it.",
      ],
      [{ failure: "not-started", error: null, days: 0 }, "Marlow couldn't write today's brief."],
    ] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "failed", arg);
      await toRepeat(page);
      await expect(page.getByTestId("repeat-on")).toBeVisible();
      await expect(page.getByTestId("repeat-failed")).toHaveText(words);
    }
  });

  test("#3604: a run whose turn started and failed adds nothing under the brief: the chat shows it", async ({
    page,
  }) => {
    for (const arg of [
      { failure: "process-ended", error: "exit status 1" },
      { failure: "other", error: "Something odd happened." },
      { failure: "choice-needed", error: "Choose a model for this subscription." },
      { failure: "model-refused", error: "The model refused this request." },
      // From an engine that names no kind.
      { error: "Marlow wasn't ready to run it." },
    ]) {
      await open(page, "dark", SIZES[0]);
      await change(page, "failed", arg);
      await toRepeat(page);
      await expect(page.getByTestId("repeat-on")).toBeVisible();
      await expect(page.getByTestId("repeat-failed"), JSON.stringify(arg)).toHaveCount(0);
    }
  });

  test("#3604: Turn off and Turn on pressed twice before their answer write once", async ({
    page,
  }) => {
    // Turn off, from Edit.
    await open(page, "dark", SIZES[0]);
    await toRepeat(page);
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    await card(page)
      .getByRole("button", { name: "Turn off" })
      .evaluate((button: HTMLElement) => {
        button.click();
        button.click();
      });
    await run(page, 700);
    expect(await writes(page)).toEqual(["setRoutineEnabled"]);
    // Turn on, on the paused line.
    await open(page, "dark", SIZES[0]);
    await change(page, "paused");
    await toRepeat(page);
    await page
      .getByTestId("repeat-paused")
      .getByRole("button", { name: "Turn on" })
      .evaluate((button: HTMLElement) => {
        button.click();
        button.click();
      });
    await run(page, 700);
    expect(await writes(page)).toEqual(["setRoutineEnabled"]);
  });

  test("#3604: Edit on a brief routine whose runs each go to a new chat says so", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "isolated");
    await toRepeat(page);
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    await expect(card(page).getByText("A new task each run", { exact: true })).toBeVisible();
    await expect(card(page).getByText("This chat", { exact: true })).toHaveCount(0);
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "Next brief tomorrow at 7:30 AM New York, from Marlow to a new task and your phone.",
    );
  });

  test("nothing leaves the card or the line at 390 px with the longest names", async ({ page }) => {
    const longest = "Marlow-the-Morning-Briefing-Bot-For-Everything";
    for (const started of [false, true]) {
      await open(page, "dark", SIZES[1]);
      await change(page, "no-routine");
      await change(page, "long", longest);
      if (started) await change(page, "own-bot-started");
      await openCard(page);
      for (const day of ["Saturday", "Sunday"])
        await card(page).getByRole("button", { name: day }).click();
      await card(page).getByLabel("Time zone").selectOption("America/Bahia_Banderas");
      if (started) await expect(card(page)).toContainText(`${longest}'s chat`);
      else
        await card(page)
          .getByLabel("Bot")
          .selectOption({ label: "Quartermaster of the Family Calendar and Errands" });
      expect(await pastEdge(page, "repeat-card")).toEqual([]);
      await turnOn(page);
      expect(await pastEdge(page, "repeat")).toEqual([]);
    }
  });

  const creates = async (page: Page) =>
    (await sentOf(page)).filter((each) => each.type === "createBriefRoutine");
  const briefList = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
        .getState()
        .routines.routines.filter((each) => each.purpose === "brief"),
    );
  test.describe("Repeat safeguards", () => {
    const otherBot = async (page: Page, mode: string, older = false) => {
      await open(page, "dark", SIZES[0], `&briefon=${mode}`);
      await change(page, "no-routine");
      if (older) await change(page, "no-guards");
      await openCard(page);
      await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
      await turnOn(page);
      await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
      const reads = (await sentOf(page, true)).filter((each) => each.type === "readBotRoutines");
      expect(reads.map((each) => each.botId)).toEqual(["otto", "otto"]);
    };

    test("#3604: choosing another bot never claims a matching routine made elsewhere", async ({
      page,
    }) => {
      await otherBot(page, "other");
      await expect(notice(page)).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
      expect(await briefList(page)).toMatchObject([{ botId: "otto", name: "Otto's brief" }]);
    });

    test("#3604: another bot's retry recovers its one routine by the original id", async ({
      page,
    }) => {
      await otherBot(page, "omitted");
      await run(page, 1_000);
      await turnOn(page);
      await expect(notice(page)).toContainText("Next brief tomorrow at 1:40 PM in Otto's chat.");
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      const sent = await creates(page);
      const id = sent[0]!.commandId;
      expect(id).toBeTruthy();
      expect(sent.map((each) => each.commandId)).toEqual([id, id]);
      expect(await briefList(page)).toMatchObject([{ id: "routine-brief-1", botId: "otto" }]);
      await undo(page);
      expect((await sentOf(page)).at(-1)).toMatchObject({
        type: "removeRoutine",
        ifChange: "routine-brief-1",
      });
    });

    test("#3604: a receipt after a lost replay saves the new phone choice once for another bot", async ({
      page,
    }) => {
      await otherBot(page, "lost-replay");
      await run(page, 1_000);
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await turnOn(page);
      const sent = await sentOf(page);
      expect(sent.map((each) => each.type)).toEqual([
        "createBriefRoutine",
        "createBriefRoutine",
        "updateBriefRoutine",
      ]);
      const [first, retry] = await creates(page);
      expect(first!.commandId).toBeTruthy();
      expect(retry!.commandId).toBe(first!.commandId);
      expect(sent[2]).toMatchObject({
        id: "routine-brief-1",
        ifChange: "routine-brief-1",
        edit: { deliver: { chat: true, phone: false } },
      });
      expect(await briefList(page)).toMatchObject([{ botId: "otto", deliver: { phone: false } }]);
      await expect(notice(page)).toContainText("in Otto's chat.");
      await undo(page);
      expect((await sentOf(page)).at(-1)).toMatchObject({
        type: "updateBriefRoutine",
        id: "routine-brief-1",
        ifChange: "edit-2",
        edit: { deliver: { chat: true, phone: true } },
      });
      expect(await briefList(page)).toMatchObject([{ botId: "otto", deliver: { phone: true } }]);
    });

    test("#3604: another bot keeps its request id across a reattachment to the same engine", async ({
      page,
    }) => {
      await otherBot(page, "lost");
      await change(page, "reattach");
      await turnOn(page);
      await expect(notice(page)).toContainText("Next brief tomorrow at 1:40 PM in Otto's chat.");
      const [first, retry] = await creates(page);
      expect(retry).toMatchObject({
        commandId: first!.commandId,
        stamp: { gatewayId: first!.stamp.gatewayId, target: first!.stamp.target + 1 },
        input: { botId: "otto" },
      });
      expect(await briefList(page)).toHaveLength(1);
    });

    test("#3604: another bot is named when an older engine kept the first phone choice", async ({
      page,
    }) => {
      await otherBot(page, "unlisted", true);
      await run(page, 1_000);
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await turnOn(page);
      await expect(notice(page)).toHaveText(
        "Otto's brief was already on, so your changes weren't saved. Make them in Routines.",
      );
      await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine", "createBriefRoutine"]);
      expect(await briefList(page)).toMatchObject([{ botId: "otto", deliver: { phone: true } }]);
    });

    for (const name of ["Otto", "Marlow"])
      test(`#3604: a replay finds a paused brief for ${name} and says so once`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0], "&briefon=omitted-pause");
        await change(page, "no-routine");
        await openCard(page);
        await card(page).getByLabel("Bot").selectOption({ label: name });
        await turnOn(page);
        await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
        await run(page, 1_000);
        await turnOn(page);
        await expect(card(page)).toHaveCount(0);
        const paused = page.getByTestId("repeat-paused");
        if (name === "Marlow") {
          await expect(paused).toHaveText("Marlow's brief is paused.Turn on");
          await expect(notice(page)).toHaveCount(0);
        } else {
          await expect(paused).toHaveCount(0);
          await expect(notice(page)).toHaveText("Otto's brief is paused.");
        }
        expect(await briefList(page)).toMatchObject([{ enabled: false, change: "later" }]);
        expect(await writes(page)).toEqual(["createBriefRoutine", "createBriefRoutine"]);
      });

    test("#3604: changing bots after a lost reply starts a fresh create for the chosen bot", async ({
      page,
    }) => {
      await otherBot(page, "lost");
      await card(page).getByLabel("Bot").selectOption({ label: "Marlow" });
      await turnOn(page);
      await expect(notice(page)).toContainText("Next brief tomorrow at 1:40 PM.");
      const [first, next] = await creates(page);
      expect(first!.commandId).toBeTruthy();
      expect(next!.commandId).toBeTruthy();
      expect(next!.commandId).not.toBe(first!.commandId);
      expect(await briefList(page)).toMatchObject([{ botId: "marlow", sharedSessionKey: CHAT }]);
    });

    test("#3604: returning to a bot after a second lost answer recovers its one brief", async ({
      page,
    }) => {
      await otherBot(page, "unlisted");
      await run(page, 1_000);
      const bot = card(page).getByLabel("Bot");
      await bot.selectOption({ label: "Marlow" });
      await turnOn(page);
      await expect(card(page)).toContainText("Not confirmed.");
      await run(page, 1_000);
      await bot.selectOption({ label: "Otto" });
      await turnOn(page);
      await expect(notice(page)).toContainText("in Otto's chat.");
      expect((await creates(page)).map((each) => each.input.botId)).toEqual(["otto", "marlow"]);
      expect((await briefList(page)).filter((each) => each.botId === "otto")).toHaveLength(1);
    });

    test("#3604: returning to an engine reuses its unanswered command after trying another engine", async ({
      page,
    }) => {
      await otherBot(page, "lost-twice");
      const [original] = await creates(page);
      await change(page, "another-engine");
      await turnOn(page);
      await change(page, "another-engine", original!.stamp.gatewayId);
      await turnOn(page);
      const [, second, retry] = await creates(page);
      expect(second!.commandId).not.toBe(original!.commandId);
      expect(retry!.commandId).toBe(original!.commandId);
      expect(await briefList(page)).toHaveLength(1);
    });

    const edit = async (page: Page) => {
      await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
      await run(page, 300);
    };

    for (const missing of ["no-guards", "no-change", "flag-off"]) {
      test(`#3604: losing protection closes Edit and leaves only the schedule (${missing})`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0]);
        await edit(page);
        await change(page, missing);
        await expect(card(page)).toHaveCount(0);
        await expect(page.getByTestId("repeat-on")).toContainText(
          "Marlow sends this brief weekdays",
        );
        await expect(repeat(page).getByRole("button")).toHaveCount(0);
        if (missing === "flag-off") {
          await change(page, "flag-on");
          await expect(
            page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }),
          ).toBeVisible();
          await expect(card(page)).toHaveCount(0);
        }
        expect(await writes(page)).toEqual([]);
      });
      test(`#3604: the paused line alone remains when resume is unsafe (${missing})`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0]);
        await change(page, "paused");
        await change(page, missing);
        await expect(page.getByTestId("repeat-paused")).toHaveText("Marlow's brief is paused.");
        await expect(repeat(page).getByRole("button")).toHaveCount(0);
      });
    }

    test("#3604: Save holds the days, time, zone and phone until the answer", async ({ page }) => {
      await open(page, "dark", SIZES[0]);
      await edit(page);
      const phone = card(page).getByRole("button", { name: "Phone notification" });
      await phone.click();
      await card(page).getByRole("button", { name: "Save" }).click();
      for (const field of [
        phone,
        card(page).getByRole("button", { name: "Monday" }),
        card(page).getByLabel("Time", { exact: true }),
        card(page).getByLabel("Time zone"),
      ])
        await expect(field).toBeDisabled();
      await run(page, 400);
      await expect(notice(page)).toContainText("Saved");
    });

    test("#3604: Edit keeps the recorded next brief across a clock change until the schedule changes", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await page.clock.setSystemTime(new Date("2027-03-13T16:00:00-05:00"));
      await change(page, "new-brief");
      await change(page, "spring");
      await edit(page);
      const footer = card(page).getByTestId("repeat-first");
      await expect(footer).toContainText("Next brief tomorrow at 3:30 AM New York");
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await expect(footer).toContainText("Next brief tomorrow at 3:30 AM New York");
      const time = card(page).getByLabel("Time", { exact: true });
      await time.fill("06:00");
      await expect(footer).toContainText("Next brief tomorrow at 6:00 AM New York");
      await time.fill("02:30");
      await expect(footer).toContainText("Next brief tomorrow at 3:30 AM New York");
    });

    for (const action of ["Turn off", "Turn on"])
      test(`#3604: ${action} stops if support disappears during the read`, async ({ page }) => {
        await open(page, "dark", SIZES[0]);
        if (action === "Turn off") await edit(page);
        else await change(page, "paused");
        await repeat(page).getByRole("button", { name: action, exact: true }).click();
        await change(page, action === "Turn off" ? "no-guards" : "flag-off");
        await run(page, 700);
        expect(await writes(page)).toEqual([]);
        await expect(card(page)).toHaveCount(0);
        await expect(
          page.getByTestId(action === "Turn off" ? "repeat-on" : "repeat-paused"),
        ).toBeVisible();
      });

    for (const when of ["before sending", "after refusal", "after a lost answer"])
      test(`#3604: Turn on explains a one-time brief occupying this chat ${when}`, async ({
        page,
      }) => {
        await open(
          page,
          "dark",
          SIZES[0],
          when === "after a lost answer" ? "&briefon=lost" : "&briefon=refuse",
        );
        await change(page, "completed");
        const [once] = await briefList(page);
        await change(page, "no-routine");
        await openCard(page);
        await card(page).getByRole("button", { name: "Turn on" }).click();
        if (when !== "before sending") await run(page, 650);
        await page.evaluate((routine) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            routines: { ...state.routines, routines: [...state.routines.routines, routine] },
          }));
        }, once!);
        await run(page, 1000);
        await expect(notice(page)).toHaveText(
          "Couldn't turn it on: That chat already has a brief routine.",
        );
        await expect(card(page)).toHaveCount(0);
        await expect(page.getByTestId("repeat-paused")).toHaveCount(0);
        expect(await creates(page)).toHaveLength(when === "before sending" ? 0 : 1);
      });

    for (const mode of ["saved", "refuse", "edited-before-read"])
      test(`#3604: the newest brief receives Otto's late create result (${mode})`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0], `&briefon=${mode}`);
        await change(page, "no-routine");
        await openCard(page);
        await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
        await card(page).getByRole("button", { name: "Turn on" }).click();
        await run(page, 350);
        expect(await creates(page)).toHaveLength(1);
        await change(page, "new-brief");
        await run(page, 1000);
        await expect(card(page)).toHaveCount(0);
        if (mode === "refuse") {
          await expect(notice(page)).toHaveText("Couldn't turn it on: Otto isn't ready yet.");
          return;
        }
        await expect(notice(page)).toContainText("in Otto's chat.");
        expect(await briefList(page)).toMatchObject([{ botId: "otto" }]);
        if (mode === "saved") {
          await undo(page);
          expect(await briefList(page)).toHaveLength(0);
        } else await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      });

    test("#3604: an answer while no brief is mounted waits for this chat to return", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await openCard(page);
      await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
      await card(page).getByRole("button", { name: "Turn on" }).click();
      await run(page, 350);
      await page.evaluate((chat) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const prior = clawtrateFixture.getState().transcripts[chat]!;
        const show = (items: TranscriptItem[]) =>
          clawtrateFixture.setState((state) => ({
            ...state,
            transcripts: { ...state.transcripts, [chat]: { ...prior, items } },
          }));
        show([]);
        setTimeout(() => show(prior.items), 800);
      }, CHAT);
      await run(page, 600);
      await expect(repeat(page)).toHaveCount(0);
      await run(page, 300);
      await expect(notice(page)).toContainText("in Otto's chat.");
      await undo(page);
      expect(await briefList(page)).toHaveLength(0);
    });

    test("#3604: overlapping retries replace a deleted Otto brief just once", async ({ page }) => {
      await otherBot(page, "removed");
      await run(page, 1000);
      await card(page).getByRole("button", { name: "Turn on" }).click();
      await run(page, 100);
      await change(page, "new-brief");
      await page.getByRole("button", { name: "Repeat this brief" }).click();
      await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
      await card(page).getByRole("button", { name: "Turn on" }).click();
      await run(page, 1500);
      const sent = await creates(page);
      expect(new Set(sent.map((each) => each.commandId)).size).toBe(2);
      expect(await briefList(page)).toMatchObject([{ botId: "otto" }]);
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page)).toContainText("in Otto's chat.");
      await undo(page);
      expect(await briefList(page)).toHaveLength(0);
    });

    test("#3604: a newer brief in this chat retries the previous brief's unanswered create", async ({
      page,
    }) => {
      await otherBot(page, "omitted");
      await run(page, 1000);
      await change(page, "new-brief");
      await run(page, 300);
      await expect(card(page)).toHaveCount(0);
      await openCard(page);
      await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
      await turnOn(page);
      const sent = await creates(page);
      expect(sent).toHaveLength(2);
      expect(sent[1]!.commandId).toBe(sent[0]!.commandId);
      expect(await briefList(page)).toMatchObject([{ botId: "otto" }]);
      await expect(notice(page)).toContainText("in Otto's chat.");
    });

    test("#3604: Escape before a lost answer leaves Not confirmed in a notice", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0], "&briefon=lost");
      await change(page, "no-routine");
      await openCard(page);
      await card(page).getByLabel("Bot").selectOption({ label: "Otto" });
      await card(page).getByRole("button", { name: "Turn on" }).click();
      await card(page).getByLabel("Bot").focus();
      await page.keyboard.press("Escape");
      await run(page, 1000);
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page)).toHaveText("Not confirmed. The engine didn't answer in time.");
    });

    test("#3604: Edit names the recorded destination after a brief moves to another chat", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "moved");
      await edit(page);
      await expect(card(page).getByText("Marlow's chat", { exact: true })).toBeVisible();
      await expect(card(page).getByTestId("repeat-first")).toContainText(
        "from Marlow to Marlow's chat and your phone.",
      );
    });

    for (const action of ["Turn off", "Turn on"] as const) {
      for (const reason of ["failed read", "changed again"])
        test(`#3604: ${action} sends nothing and explains a missing safeguard (${reason})`, async ({
          page,
        }) => {
          await open(
            page,
            "dark",
            SIZES[0],
            reason === "failed read" ? "&routinefail=routine-brief" : "",
          );
          const pause = action === "Turn off";
          if (pause) {
            await edit(page);
            await card(page).getByRole("button", { name: "Phone notification" }).click();
          } else await change(page, "paused");
          await repeat(page).getByRole("button", { name: action, exact: true }).click();
          if (reason === "changed again") await change(page, "edited");
          await run(page, 700);
          expect(await writes(page)).toEqual([]);
          const why = reason === "failed read" ? "nothing was sent." : "it changed meanwhile.";
          await expect(pause ? card(page) : notice(page)).toContainText(
            `Couldn't turn it ${pause ? "off" : "on"}: ${why}`,
          );
          if (pause)
            await expect(
              card(page).getByRole("button", { name: "Phone notification" }),
            ).toHaveAttribute("aria-pressed", "false");
        });

      test(`#3604: deletion during Undo of ${action} reports the same conflict as an edit`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0]);
        await act(page, action);
        await notice(page).getByRole("button", { name: "Undo" }).click();
        await change(page, "no-routine");
        await run(page, 400);
        await expect(notice(page)).toHaveText("Couldn't undo: the routine has changed since.");
        expect(await briefList(page)).toEqual([]);
      });
    }

    for (const outcome of ["saved", "conflict"])
      test(`#3604: a late Save answer leaves the reopened draft alone (${outcome})`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0]);
        await edit(page);
        await card(page).getByRole("button", { name: "Phone notification" }).click();
        await card(page).getByRole("button", { name: "Save" }).click();
        await card(page).getByRole("button", { name: "Close" }).click();
        await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
        const monday = card(page).getByRole("button", { name: "Monday" });
        await monday.click();
        if (outcome === "conflict") await change(page, "edited");
        await run(page, 400);
        await expect(monday).toHaveAttribute("aria-pressed", "false");
        await expect(card(page)).not.toContainText("Couldn't save");
        await expect(notice(page)).toContainText(
          outcome === "saved" ? "Saved “Morning brief”" : "Couldn't save: it changed meanwhile.",
        );
      });

    for (const kind of ["replace", "no-routine", "another-engine"])
      test(`#3604: Edit closes when its target changes (${kind})`, async ({ page }) => {
        await open(page, "dark", SIZES[0]);
        await edit(page);
        await card(page).getByRole("button", { name: "Phone notification" }).click();
        const [original] = await briefList(page);
        await change(page, kind);
        if (kind === "no-routine")
          await page.evaluate((original) => {
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
              (state) => ({
                ...state,
                routines: {
                  ...state.routines,
                  routines: [...state.routines.routines, { ...original, id: "replacement" }],
                },
              }),
            );
          }, original!);
        await expect(card(page)).toHaveCount(0);
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        expect(await writes(page)).toEqual([]);
      });

    test("#3604: a phone-only Save guards the original schedule against a later edit", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      const [original] = await briefList(page);
      await edit(page);
      const save = card(page).getByRole("button", { name: "Save" });
      await change(page, "reschedule");
      await expect(save).toBeDisabled();
      const phone = card(page).getByRole("button", { name: "Phone notification" });
      await phone.click();
      await save.click();
      await run(page, 400);
      const sent = await sentOf(page);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ type: "updateBriefRoutine", id: original!.id });
      expect((sent[0] as { edit: object }).edit).toEqual({
        deliver: { chat: true, phone: false },
      });

      expect(original!.change).toBeTruthy();
      expect(sent[0]).toMatchObject({ ifChange: original!.change });
      await expect(card(page)).toContainText("Couldn't save: it changed meanwhile.");
      await expect(phone).toHaveAttribute("aria-pressed", "false");
      expect(await briefList(page)).toMatchObject([
        { schedule: { expr: "0 9 * * 1-5" }, deliver: { phone: true } },
      ]);
    });

    test("#3604: a schedule changed during Save stays changed and the card keeps the draft", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await edit(page);
      const phone = card(page).getByRole("button", { name: "Phone notification" });
      await phone.click();
      await card(page).getByRole("button", { name: "Save" }).click();
      await change(page, "reschedule");
      await run(page, 400);
      await expect(card(page)).toContainText("Couldn't save: it changed meanwhile.");
      await expect(phone).toHaveAttribute("aria-pressed", "false");
      expect(await briefList(page)).toMatchObject([{ change: "later", deliver: { phone: true } }]);
    });

    test("#3604: putting Monday back leaves Save disabled", async ({ page }) => {
      await open(page, "dark", SIZES[0]);
      await edit(page);
      const monday = card(page).getByRole("button", { name: "Monday" });
      const save = card(page).getByRole("button", { name: "Save" });
      await monday.click();
      await expect(save).toBeEnabled();
      await monday.click();
      await expect(save).toBeDisabled();
    });

    for (const action of ["Turn off", "Turn on"])
      test(`#3604: ${action} refreshes a stale brief without writing`, async ({ page }) => {
        await open(page, "dark", SIZES[0]);
        if (action === "Turn on") await change(page, "paused");
        if (action === "Turn off") await edit(page);
        await repeat(page).getByRole("button", { name: action, exact: true }).click();
        await change(page, action === "Turn off" ? "edited" : "plain");
        await run(page, 700);
        expect(await writes(page)).toEqual([]);
        const reads = await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
            (each) => each.type === "readRoutine" || each.type === "refreshRoutines",
          ),
        );
        expect(reads.slice(-2)).toMatchObject([
          { type: "readRoutine", id: "routine-brief", stamp: expect.any(Object) },
          { type: "refreshRoutines" },
        ]);
      });

    test("#3604: an edit that wins after the read still prevents Turn off", async ({ page }) => {
      await open(page, "dark", SIZES[0]);
      const [before] = await briefList(page);
      await edit(page);
      await card(page).getByRole("button", { name: "Turn off" }).click();
      await run(page, 350);
      expect(await sentOf(page)).toMatchObject([
        { type: "setRoutineEnabled", ifChange: before!.change },
      ]);
      await change(page, "plain");
      await run(page, 350);
      const kept = await page.evaluate(
        (id) =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture
            .getState()
            .routines.routines.find((each) => each.id === id),
        before!.id,
      );
      expect(kept).toMatchObject({ enabled: true, change: "later" });
    });

    test("#3604: a finished one-time brief still occupies its chat without a Turn on", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "completed");
      await expect(repeat(page)).toBeAttached();
      await expect(page.getByTestId("repeat-paused")).toHaveCount(0);
      await expect(page.getByTestId("repeat-offer")).toHaveCount(0);
      await expect(repeat(page).getByRole("button")).toHaveCount(0);
    });

    test("#3604: a late record without the run's slot has no missed or failed line", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      for (const kind of ["missed", "failed"]) {
        await change(page, kind, { late: 92 * 60_000, noSlot: true, failure: "not-started" });
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        await expect(page.getByTestId("repeat-" + kind)).toHaveCount(0);
      }
    });

    async function act(page: Page, action: "Save" | "Turn off" | "Turn on") {
      if (action === "Turn on") {
        await change(page, "paused");
        await page.getByTestId("repeat-paused").getByRole("button", { name: action }).click();
      } else {
        await edit(page);
        if (action === "Save")
          await card(page).getByRole("button", { name: "Phone notification" }).click();
        await card(page).getByRole("button", { name: action }).click();
      }
      await run(page, 700);
      const word = action === "Save" ? "Saved" : action === "Turn off" ? "Paused" : "Resumed";
      await expect(notice(page)).toContainText(`${word} “`);
    }

    for (const action of ["Save", "Turn off", "Turn on"] as const) {
      test(`#3604: a later change quietly retires Undo of ${action} on an existing brief`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0]);
        await act(page, action);
        await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
        await change(page, "edited");
        await expect(notice(page)).toHaveCount(0);
        expect(await writes(page)).toHaveLength(1);
      });
    }

    for (const action of ["Turn off", "Turn on"] as const)
      test(`#3604: Undo of ${action} reports a change during the press`, async ({ page }) => {
        await open(page, "dark", SIZES[0]);
        await act(page, action);
        const [saved] = await briefList(page);
        await notice(page).getByRole("button", { name: "Undo" }).click();
        await change(page, "edited");
        await run(page, 400);
        await expect(notice(page)).toHaveText("Couldn't undo: the routine has changed since.");
        expect(await briefList(page)).toMatchObject([{ change: "later", enabled: saved!.enabled }]);
        expect((await sentOf(page))[1]).toMatchObject({
          type: "setRoutineEnabled",
          ifChange: saved!.change,
        });
      });

    test("#3604: Undo of Save refuses a change that arrives during the press", async ({ page }) => {
      await open(page, "dark", SIZES[0]);
      await act(page, "Save");
      await notice(page).getByRole("button", { name: "Undo" }).click();
      await change(page, "edited");
      await run(page, 400);
      await expect(notice(page)).toHaveText("Couldn't undo: the routine has changed since.");
      expect(await briefList(page)).toMatchObject([{ change: "later", deliver: { phone: false } }]);
      expect((await sentOf(page))[1]).toMatchObject({
        type: "updateBriefRoutine",
        ifChange: "edit-1",
      });
    });

    for (const other of [true, false])
      test(`#3604: Save after ${other ? "another viewer's" : "this card's"} Turn on has its own guarded Undo`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0], other ? "&briefon=other" : "");
        await change(page, "no-routine");
        await openCard(page);
        await turnOn(page);
        if (other) await expect(notice(page)).toHaveCount(0);
        const [original] = await briefList(page);
        await act(page, "Save");
        const [saved] = await briefList(page);
        expect(saved!.change).toBeTruthy();
        await undo(page);
        const sent = await sentOf(page);
        expect(sent[1]).toMatchObject({ ifChange: original!.change });
        expect(sent[2]).toMatchObject({ type: "updateBriefRoutine", ifChange: saved!.change });
      });
  });

  const unanswered = async (page: Page, mode: string, setup?: string) => {
    await open(page, "dark", SIZES[0], `&briefon=${mode}`);
    await change(page, "no-routine");
    if (setup) await change(page, setup);
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
    const id = (await creates(page))[0]!.commandId;
    expect(id).toBeTruthy();
    return id;
  };

  for (const mode of ["lost", "lost-twice"])
    test(`#3606: retrying Turn on after ${mode === "lost" ? "one lost request" : "two lost requests"} uses one id and the latest choices`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      if (mode === "lost-twice") {
        await turnOn(page);
        await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
        expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
      }
      await card(page).getByLabel("Time", { exact: true }).fill("07:30");
      await turnOn(page);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(notice(page)).toContainText("Next brief tomorrow at 7:30 AM.");
      const sent = await creates(page);
      expect(sent.map((each) => each.commandId)).toEqual(mode === "lost" ? [id, id] : [id, id, id]);
      expect(await writes(page)).toHaveLength(sent.length);
      expect(await briefList(page)).toMatchObject([{ schedule: { expr: "30 7 * * 1-5" } }]);
    });

  for (const mode of ["omitted", "removed", "removed-twice"])
    test(`#3606: a confirmed create missing from the list is checked by id (${mode})`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      await run(page, 1_000);
      await turnOn(page);
      if (mode === "removed-twice") {
        await run(page, 400);
        await expect(card(page).getByTestId("repeat-first")).toContainText(
          "Couldn't turn it on: it was deleted.",
        );
        expect(await briefList(page)).toHaveLength(0);
      } else {
        await expect(notice(page)).toContainText("Repeats weekdays.");
        await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
        expect(await briefList(page)).toMatchObject([
          { id: mode === "omitted" ? "routine-brief-1" : "routine-brief-2" },
        ]);
      }
      const sent = await creates(page);
      expect(sent.slice(0, 2).map((each) => each.commandId)).toEqual([id, id]);
      expect(sent).toHaveLength(mode === "omitted" ? 2 : 3);
      if (mode !== "omitted") {
        expect(sent[2]!.commandId).toBeTruthy();
        expect(sent[2]!.commandId).not.toBe(id);
      }
      expect(await writes(page)).toHaveLength(sent.length);
    });

  for (const [mode, started] of [
    ["edited", "person"],
    ["edited", "bot"],
    ["omitted-edit", "bot"],
    ["edited-before-read", "bot"],
  ] as const)
    test(`#3606: a confirmed create shows a later edit without Undo (${mode}, ${started} started the chat)`, async ({
      page,
    }) => {
      const setup = started === "bot" ? "own-bot-started" : undefined;
      if (mode === "edited-before-read") {
        await open(page, "dark", SIZES[0], `&briefon=${mode}`);
        await change(page, "no-routine");
        await change(page, "own-bot-started");
        await openCard(page);
      } else {
        await unanswered(page, mode, setup);
        await run(page, 1_000);
      }
      await turnOn(page);
      const place = started === "bot" ? " in Marlow's chat" : "";
      await expect(notice(page)).toHaveText(
        `Repeats every day. Next brief tomorrow at 7:30 AM${place}.`,
      );
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await briefList(page)).toMatchObject([{ id: "routine-brief-1", change: "later" }]);
      const sent = await creates(page);
      const id = sent[0]!.commandId;
      expect(sent.map((each) => each.commandId)).toEqual(mode === "omitted-edit" ? [id, id] : [id]);
      expect(await writes(page)).toHaveLength(sent.length);
    });

  for (const mode of ["plain", "once"])
    test(`#3606: Turn on leaves a routine changed to ${mode} alone and clears the retry`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode);
      await run(page, 1_000);
      await turnOn(page);
      await expect(notice(page)).toHaveText("Couldn't turn it on: it changed meanwhile.");
      await expect(card(page)).toHaveCount(0);
      await expect(page.getByTestId("repeat-on")).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
      if (mode === "once") {
        // A one-time brief still holds its chat until it is removed.
        await expect(repeat(page).getByRole("button", { name: "Repeat this brief" })).toHaveCount(
          0,
        );
        expect(await briefList(page)).toMatchObject([{ schedule: { kind: "at" } }]);
        await change(page, "no-routine");
      }
      await openCard(page);
      await turnOn(page);
      const sent = await creates(page);
      expect(sent).toHaveLength(2);
      expect(sent[1]!.commandId).toBeTruthy();
      expect(sent[1]!.commandId).not.toBe(id);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
    });

  test("#3606: retrying Turn on without receipt support recovers one routine without Undo", async ({
    page,
  }) => {
    const id = await unanswered(page, "unlisted", "no-guards");
    await run(page, 1_000);
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
    expect(await briefList(page)).toHaveLength(1);
  });

  for (const mode of ["unlisted", "omitted"])
    test(`#3606: reattaching to the same engine keeps the bot chat's pending create (${mode})`, async ({
      page,
    }) => {
      const id = await unanswered(page, mode, "own-bot-started");
      await run(page, 1_000);
      await change(page, "reattach");
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await turnOn(page);
      const sent = await creates(page);
      expect(sent.map((each) => each.commandId)).toEqual(mode === "omitted" ? [id, id] : [id]);
      expect(sent[0]!.input.taskId).toBeUndefined();
      const edit = (await sentOf(page)).at(-1);
      expect(edit).toMatchObject({
        type: "updateBriefRoutine",
        ifChange: "routine-brief-1",
        stamp: { target: sent[0]!.stamp.target + 1 },
      });
      expect(await briefList(page)).toMatchObject([
        { id: "routine-brief-1", deliver: { phone: false } },
      ]);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
    });

  for (const field of ["phone", "time"])
    test(`#3606: on an older engine a retry warns when the ${field} choice was not saved`, async ({
      page,
    }) => {
      const id = await unanswered(page, "unlisted", "no-guards");
      await run(page, 1_000);
      if (field === "phone")
        await card(page).getByRole("button", { name: "Phone notification" }).click();
      else await card(page).getByLabel("Time", { exact: true }).fill("07:30");
      await turnOn(page);
      expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
      expect(await writes(page)).toEqual(["createBriefRoutine", "createBriefRoutine"]);
      expect(await briefList(page)).toMatchObject([
        { schedule: { expr: "40 13 * * 1-5" }, deliver: { phone: true } },
      ]);
      await expect(notice(page)).toHaveAttribute("role", "alert");
      await expect(notice(page)).toHaveText(
        "Marlow's brief was already on, so your changes weren't saved. Make them in Routines.",
      );
      await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(page.getByTestId("repeat-on")).toContainText("1:40 PM");
    });

  test("#3606: retrying Turn on after a refusal starts a new create", async ({ page }) => {
    const id = await unanswered(page, "retry-refused");
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText(
      "Couldn't turn it on: Marlow isn't ready yet.",
    );
    expect((await creates(page)).map((each) => each.commandId)).toEqual([id, id]);
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const sent = await creates(page);
    expect(sent).toHaveLength(3);
    expect(sent[2]!.commandId).toBeTruthy();
    expect(sent[2]!.commandId).not.toBe(id);
  });

  test("#3606: retrying Turn on after switching engines starts a new create", async ({ page }) => {
    const id = await unanswered(page, "lost");
    await change(page, "another-engine");
    await expect(card(page)).toBeVisible();
    await turnOn(page);
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const sent = await creates(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.stamp.gatewayId).toBe("another");
    expect(sent[1]!.commandId).toBeTruthy();
    expect(sent[1]!.commandId).not.toBe(id);
  });

  test("#3606: Turn on reports a change already in the read back without Undo", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=changed");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(page.getByTestId("repeat-on")).toContainText("every day at 7:30 AM");
    await expect(notice(page)).toHaveText("Repeats every day. Next brief tomorrow at 7:30 AM.");
    await expect(notice(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  test("Not confirmed reads again, and the one that landed is shown by the record, never made twice", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unknown");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "Not confirmed. The engine didn't answer in time.",
    );
    await run(page, 1_000);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 1:40 PM New York.",
    );
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  for (const started of ["person", "bot"])
    test(`#3606: a lost answer never claims a matching routine in a chat a ${started} started`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0], "&briefon=other");
      await change(page, "no-routine");
      if (started === "bot") await change(page, "own-bot-started");
      await openCard(page);
      await turnOn(page);
      await expect(page.getByTestId("repeat-on")).toContainText(
        "Marlow sends this brief weekdays at 1:40 PM New York.",
      );
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page)).toHaveCount(0);
      await expect(repeat(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
    });

  for (const edit of [false, true])
    for (const race of [false, true])
      test(`#3606: a change ${race ? "as Undo is pressed" : "before Undo"} protects the routine after ${edit ? "an edit" : "Turn on"}`, async ({
        page,
      }) => {
        await open(page, "dark", SIZES[0], edit ? "&briefon=unlisted" : "");
        await change(page, "no-routine");
        await openCard(page);
        await turnOn(page);
        if (edit) {
          await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
          await run(page, 1_000);
          await card(page).getByLabel("Time", { exact: true }).fill("07:30");
          await turnOn(page);
        }
        const button = notice(page).getByRole("button", { name: "Undo" });
        await expect(button).toBeVisible();
        if (race) await button.click();
        await change(page, "edited");
        await run(page, 400);
        await expect(button).toHaveCount(0);
        if (race)
          await expect(notice(page)).toHaveText("Couldn't undo: the routine has changed since.");
        else await expect(notice(page)).toHaveCount(0);
        await expect(page.getByTestId("repeat-on")).toContainText(edit ? "7:30 AM" : "1:40 PM");
      });

  test("#3606: after Not confirmed, Turn on with the same choices writes nothing and shows the one that landed", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unlisted");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
    // It landed, not listed here yet.
    await run(page, 1_000);
    await expect(card(page)).toBeVisible();
    await turnOn(page);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText("weekdays at 1:40 PM New York.");
    await expect(notice(page)).toContainText("Repeats weekdays.");
    const create = (await sentOf(page))[0]!;
    expect(create).toHaveProperty("commandId", expect.any(String));
    const reads = await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === "readRoutineCreate",
      ),
    );
    expect(reads.at(-1)).toMatchObject({ commandId: (create as { commandId: string }).commandId });
    await undo(page);
    expect((await sentOf(page))[1]).toMatchObject({
      type: "removeRoutine",
      ifChange: "routine-brief-1",
    });
  });

  test("#3606: after Not confirmed, Turn on with other choices saves them onto the one that landed, with Undo", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unlisted");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await run(page, 1_000);
    await card(page).getByLabel("Time", { exact: true }).fill("07:30");
    await turnOn(page);
    const sent = await sentOf(page);
    expect(sent.map((each) => each.type)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
    expect(sent[1]).toMatchObject({ ifChange: "routine-brief-1" });
    const edit = (sent[1] as { edit: Record<string, unknown> }).edit;
    expect(Object.keys(edit)).toEqual(["schedule"]);
    expect(edit.schedule).toMatchObject({ kind: "cron", expr: "30 7 * * 1-5" });
    await expect(notice(page)).toContainText("Next brief tomorrow at 7:30 AM.");
    // Undo puts back what had landed.
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await run(page, 400);
    const back = (await sentOf(page))[2] as { type: string; edit: Record<string, unknown> };
    expect(back).toMatchObject({ type: "updateBriefRoutine", ifChange: "edit-2" });
    expect(Object.keys(back.edit)).toEqual(["schedule"]);
    expect(back.edit.schedule).toMatchObject({ kind: "cron", expr: "40 13 * * 1-5" });
  });

  test("a refused Turn on keeps the card, and one made elsewhere meanwhile is shown", async ({
    page,
  }) => {
    for (const [refusal, words] of [
      ["refuse", "Couldn't turn it on: Marlow isn't ready yet."],
      ["archived", "Couldn't turn it on: That chat is archived."],
    ] as const) {
      await open(page, "dark", SIZES[0], `&briefon=${refusal}`);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      await expect(card(page).getByTestId("repeat-first")).toHaveText(words);
      await expect(card(page).getByRole("button", { name: "Monday" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    await open(page, "dark", SIZES[0], "&briefon=taken");
    await change(page, "no-routine");
    await openCard(page);
    await turnOn(page);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("repeat-on")).toContainText("Marlow sends this brief weekdays");
    await expect(page.getByRole("button", { name: "Turn on" })).toHaveCount(0);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  test("the machine away at Turn on keeps the card's choices and holds Turn on", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    await card(page).getByRole("button", { name: "Saturday" }).click();
    await change(page, "away");
    await run(page, 100);
    await expect(card(page).getByRole("button", { name: "Turn on" })).toBeDisabled();
    await expect(card(page).getByRole("button", { name: "Saturday" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(card(page)).not.toContainText("Can't reach");
  });

  test("closing the card moves nothing, and Escape closes it", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await openCard(page);
    await toEnd(page);
    const before = await place(page);
    await page.keyboard.press("Escape");
    await run(page, 300);
    await expect(card(page)).toHaveCount(0);
    expect(await place(page)).toEqual(before);
    await expect(page.getByRole("button", { name: "Repeat this brief" })).toBeFocused();
  });
});

// The card as the chat's last thing: the chat is held at its end, so the room the card took stays
// under the line until none of it is in view, the person sends a message, or the chat follows one.
test.describe("the room, with the card last", () => {
  for (const motion of ["no-preference", "reduce"] as const)
    for (const how of ["at the end", "just above it", "pressed twice", "Escape", "Undo"] as const)
      test(`Turn on ${how}, ${motion === "reduce" ? "reduced motion" : "full motion"}: one write, and nothing moves`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: motion });
        await open(page, "dark", SIZES[0]);
        await change(page, "no-routine");
        await change(page, "brief-last");
        await change(page, "brief-last");
        await change(page, "brief-last");
        await openCard(page);
        if (how !== "just above it") await toEnd(page);
        const before = await place(page);
        await pressInPlace(page, "Turn on");
        await run(page, 100);
        // Pressed again while its read is answered, or Escape then: still one write.
        if (how === "pressed twice") await pressInPlace(page, "Turn on");
        if (how === "Escape") await page.keyboard.press("Escape");
        await run(page, 800);
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        await expect(card(page)).toHaveCount(0);
        expect(await place(page)).toEqual(before);
        expect(await writes(page)).toEqual(["createBriefRoutine"]);
        await expect(notice(page)).toContainText("Repeats weekdays.");
        if (how !== "Undo") return;
        // Undo right after: the offer is back where the line was, and still nothing moves.
        await undo(page);
        await expect(page.getByTestId("repeat-offer")).toBeVisible();
        expect(await place(page)).toEqual(before);
      });

  test("the room goes once the person scrolls up from it, moving nothing", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "brief-last");
    await openCard(page);
    await toEnd(page);
    await turnOn(page);
    expect(await kept(page)).toBe(true);
    const [seen, released] = await page.getByTestId("transcript").evaluate((element) => {
      const head = () => {
        const briefs = document.querySelectorAll('[data-testid="brief"]');
        return Math.round(briefs[briefs.length - 1]!.getBoundingClientRect().top);
      };
      element.scrollTop -= 700;
      const before = head();
      element.dispatchEvent(new Event("scroll"));
      return [before, head()];
    });
    await run(page, 100);
    expect(await kept(page)).toBe(false);
    expect(released).toBe(seen);
    expect((await place(page)).head).toBe(seen);
  });

  test("the room goes when the person sends a message, or the chat follows one to its end", async ({
    page,
  }) => {
    for (const role of ["user", "assistant"] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      await change(page, "brief-last");
      await openCard(page);
      await toEnd(page);
      await turnOn(page);
      expect(await kept(page)).toBe(true);
      await change(page, "message", [role, 1, false]);
      await run(page, 200);
      expect(await kept(page), role).toBe(false);
    }
  });

  test("a message the chat doesn't follow leaves the room as it is", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "brief-last");
    await openCard(page);
    await toEnd(page);
    await turnOn(page);
    // A little up from the end, the room still in view: a bot's reply arrives below.
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop -= 60;
      element.dispatchEvent(new Event("scroll"));
    });
    await run(page, 100);
    const before = await place(page);
    await change(page, "message", ["assistant", 1, false]);
    await run(page, 200);
    expect(await kept(page)).toBe(true);
    expect(await place(page)).toEqual(before);
  });
});

// Messages after the card: they rise under the line, whether or not the view is at the chat's end,
// and what is left of the room goes to the chat's end, under the last message. The page keeps its
// height at the press, so nothing above the line moves.
test.describe("the room, with messages after the card", () => {
  /** The brief's head, the line, the next message, and the scroll range, as drawn now. */
  const drawn = (page: Page) =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const box = document.querySelector<HTMLElement>('[data-testid="repeat"]')!;
      const briefs = document.querySelectorAll('[data-testid="brief"]');
      let row: Element | null = box;
      while (row && row.parentElement !== scroller.firstElementChild) row = row.parentElement;
      const next = row!.nextElementSibling!;
      // Where what takes the card's place ends, drawn without the room it holds.
      const held = box.style.minHeight;
      box.style.minHeight = "";
      const filled = box.getBoundingClientRect().bottom;
      box.style.minHeight = held;
      return {
        head: Math.round(briefs[briefs.length - 1]!.getBoundingClientRect().top),
        box: Math.round(box.getBoundingClientRect().top),
        boxBottom: Math.round(box.getBoundingClientRect().bottom),
        filled: Math.round(filled),
        next: Math.round(next.getBoundingClientRect().top),
        end: scroller.scrollHeight - scroller.clientHeight,
        scrollTop: Math.round(scroller.scrollTop),
      };
    });
  /** Every rise to its end at once, so what is checked is where it ends, never how far it ran. */
  const risen = (page: Page) =>
    page.evaluate(() => {
      for (const each of document.getAnimations())
        if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
    });

  for (const motion of ["no-preference", "reduce"] as const)
    for (const [view, many] of [
      ["at the end", false],
      ["at the end", true],
      ["not at the end", false],
      ["not at the end", true],
    ] as const)
      for (const undoing of view === "at the end" && !many ? [false, true] : [false])
        test(`Turn on ${view}, ${many ? "many messages" : "the chat's exchange"} after: they rise under the line and nothing above moves, ${motion === "reduce" ? "reduced motion" : "full motion"}${undoing ? ", Undo right after" : ""}`, async ({
          page,
        }) => {
          await page.emulateMedia({ reducedMotion: motion });
          await open(page, "dark", SIZES[0]);
          await change(page, "no-routine");
          if (many)
            for (let n = 1; n <= 6; n++) await change(page, "message", ["user", n, n === 6]);
          await run(page, 300);
          await toRepeat(page);
          await openCard(page);
          if (view === "at the end") await toEnd(page);
          const was = await drawn(page);
          await pressInPlace(page, "Turn on");
          await run(page, 1_000);
          await expect(page.getByTestId("repeat-on")).toBeVisible();
          await risen(page);
          const now = await drawn(page);
          // Nothing above moves; the line takes the card's top; the page keeps its height.
          expect(now.head).toBe(was.head);
          expect(now.box).toBe(was.box);
          expect(now.scrollTop).toBe(was.scrollTop);
          // The room left at the chat's end: kept while any of it can be in view, the scroll range
          // as it was; already out of view below many messages, it has gone at once.
          if (view === "not at the end" && many) {
            expect(await kept(page)).toBe(false);
            expect(now.end).toBeLessThan(was.end);
          } else {
            expect(await kept(page)).toBe(true);
            expect(now.end).toBe(was.end);
          }
          // The next message sits right under the line and its notice, as it sat under the card.
          expect(now.next - now.filled).toBe(was.next - was.boxBottom);
          expect(await writes(page)).toEqual(["createBriefRoutine"]);
          if (!undoing) return;
          await undo(page);
          await expect(page.getByTestId("repeat-offer")).toBeVisible();
          await risen(page);
          const back = await drawn(page);
          expect(back.head).toBe(was.head);
          expect(back.next - back.filled).toBe(was.next - was.boxBottom);
        });

  test("the room left at the chat's end goes once out of view, and nothing moves", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await run(page, 300);
    await toRepeat(page);
    await openCard(page);
    await toEnd(page);
    await pressInPlace(page, "Turn on");
    await run(page, 1_000);
    await risen(page);
    expect(await kept(page)).toBe(true);
    const before = await drawn(page);
    await page.getByTestId("transcript").evaluate((element) => {
      element.scrollTop -= 600;
      element.dispatchEvent(new Event("scroll"));
    });
    await run(page, 100);
    expect(await kept(page)).toBe(false);
    const after = await drawn(page);
    expect(after.head - before.head).toBe(600);
    expect(after.next - after.filled).toBe(before.next - before.filled);
  });
});

// The mark that holds the chat's end while the room is kept: it leaves the chat's floor to the chat,
// never holds more room under the last row than the card left, and lets go by the rows on the page.
test.describe("the chat's end while the room is kept", () => {
  /**
   * The room the mark holds under the chat's last drawn row: from the content's end down to the
   * mark, none once the mark is gone. The chat's own floor is the chat's, as with no room kept.
   */
  const blank = (page: Page) =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-testid="transcript"]')!;
      const mark = scroller.querySelector(":scope > .rrepeat-room");
      if (!mark) return 0;
      const end = scroller.firstElementChild!.getBoundingClientRect().bottom;
      return Math.max(0, Math.round(mark.getBoundingClientRect().bottom - end));
    });
  const floor = (page: Page) =>
    page.evaluate(
      () => document.querySelector<HTMLElement>(".transcript-floor")?.style.top ?? null,
    );
  const up = (page: Page, by: number) =>
    page.getByTestId("transcript").evaluate((element, by) => {
      element.scrollTop -= by;
      element.dispatchEvent(new Event("scroll"));
    }, by);

  test("the floor moves as it does with no room kept", async ({ page }) => {
    const steps = async (room: boolean) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      if (room) {
        await openCard(page);
        await toEnd(page);
        await pressInPlace(page, "Turn on");
        await run(page, 1_000);
        expect(await kept(page)).toBe(true);
      } else await toEnd(page);
      // At the end the floor is where the end was put; more than the near-end distance up from it,
      // it goes back to the top, the room still in view.
      const atEnd = await floor(page);
      await up(page, 150);
      await run(page, 100);
      return [atEnd !== "0px", await floor(page)] as const;
    };
    expect(await steps(false)).toEqual([true, "0px"]);
    expect(await steps(true)).toEqual([true, "0px"]);
  });

  for (const after of [false, true])
    for (const how of ["the pane widening", "a fold above closing"] as const)
      test(`the room never grows when the chat above gets shorter: ${how}, ${after ? "messages after the card" : "the card last"}`, async ({
        page,
      }) => {
        await open(
          page,
          "dark",
          how === "the pane widening" ? { name: "narrow", width: 760, height: 1100 } : SIZES[0],
        );
        await change(page, "no-routine");
        if (!after) await change(page, "brief-last");
        if (how === "a fold above closing") {
          // A row's sources open above, to close once the room is kept.
          await page
            .getByRole("article", { name: "Monday brief" })
            .getByTestId("brief-row")
            .nth(1)
            .click();
          await run(page, 300);
        }
        await openCard(page);
        await toEnd(page);
        await pressInPlace(page, "Turn on");
        await run(page, 1_000);
        await page.evaluate(() => {
          for (const each of document.getAnimations())
            if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
        });
        const pressed = await blank(page);
        expect(pressed).toBeGreaterThan(0);
        if (how === "the pane widening") await page.setViewportSize({ width: 1440, height: 1100 });
        else
          await page
            .getByRole("article", { name: "Monday brief" })
            .getByTestId("brief-row")
            .nth(1)
            .click();
        await run(page, 300);
        // Read once the chat has seen its new size, as the mark does: never taller than at the press.
        await expect.poll(() => blank(page)).toBeLessThanOrEqual(pressed);
        await page.screenshot();
        expect(await blank(page)).toBeLessThanOrEqual(pressed);
      });

  test("a row that leaves the page doesn't hold the room: it goes once out of view", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "message", ["user", 1, false]);
    await run(page, 300);
    await toRepeat(page);
    await openCard(page);
    await toEnd(page);
    await pressInPlace(page, "Turn on");
    await run(page, 1_000);
    expect(await kept(page)).toBe(true);
    await change(page, "drop-message", 1);
    await run(page, 200);
    // Every rise to its end at once, so the check reads where they end, never how far they ran.
    await page.evaluate(() => {
      for (const each of document.getAnimations())
        if (each.effect?.getComputedTiming().endTime !== Infinity) each.finish();
    });
    await up(page, 700);
    await run(page, 100);
    expect(await kept(page)).toBe(false);
  });
});
