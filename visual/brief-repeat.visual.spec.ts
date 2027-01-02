// Repeat this brief: under the newest brief in its chat, the offer, the card that turns it into a
// brief routine for any bot, and the line with Edit, Save and Turn off. The fixture's record
// says when a brief is on, paused or missed. Retrying a create keeps its id until the outcome
// is known. The page clock is held before every load.
import { test, type Page } from "@playwright/test";
import { newRun } from "../packages/core/src/runs.ts";
import type {
  BridgeCommand,
  ClawtrateState,
  Routine,
  TranscriptItem,
} from "../packages/core/src/index.ts";
import { expect, NOW, picture, type Theme } from "./fixture.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const SCENE = "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main";
const CHAT = "agent:marlow:main";

const SIZES = [
  { name: "1440", width: 1440, height: 1100 },
  { name: "phone", width: 390, height: 844 },
] as const;

type Fixture = {
  invoke(command: BridgeCommand): Promise<unknown>;
  getState(): ClawtrateState;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  sent: BridgeCommand[];
};

async function holdClock(page: Page, now = NOW) {
  await page.clock.install({ time: new Date(now.getTime() - 60_000) });
  await page.clock.pauseAt(now);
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
          case "list-error":
          case "list-loading":
            return {
              ...state,
              routines: {
                ...state.routines,
                status: kind === "list-error" ? ("error" as const) : ("loading" as const),
              },
            };
          case "on-demand":
            return items((all) =>
              all.map((item) =>
                item.routineBrief
                  ? { ...item, routineBrief: { ...item.routineBrief, routineId: null } }
                  : item,
              ),
            );
          case "replace-items":
            return items(() => arg as TranscriptItem[]);
          case "revised":
          case "partial":
          case "complete":
            return {
              ...state,
              routines: {
                ...state.routines,
                omitted: kind === "complete" ? 0 : 1,
                revision: state.routines.revision + (kind === "partial" ? 0 : 1),
                routines: routines.filter((each) => each.purpose !== "brief"),
              },
            };
          case "next":
            return put(
              routines.map((each) =>
                each.purpose === "brief" ? { ...each, nextRunAt: Number(arg) } : each,
              ),
            );
          case "older":
            return items((all) => [
              {
                id: "earlier",
                messageId: "earlier",
                timestamp: all[0]!.timestamp! - 60_000,
                role: "user",
                model: null,
                blocks: [{ kind: "text", text: "Earlier." }],
              },
              ...all,
            ]);
          case "finished": {
            const current = state.transcripts[chat]!;
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [chat]: {
                  ...current,
                  runs: current.runs.map((run) => ({
                    ...run,
                    state: "completed" as const,
                    endedAt: Date.now(),
                  })),
                },
              },
            };
          }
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
          case "incoming": {
            const all = state.transcripts[chat]!.items;
            const sender = arg as "bot" | "check-in" | null;
            if (!sender)
              document.querySelector<HTMLElement>('[data-testid="transcript"]')!.scrollTop -= 110;
            const item: TranscriptItem = {
              id: "incoming",
              messageId: "incoming",
              role: sender ? "user" : "assistant",
              ...(sender ? { sender } : {}),
              timestamp: Date.now(),
              model: null,
              blocks: [{ kind: "text", text: "One more." }],
            };
            return items(() => [...all.slice(sender ? 1 : 0), item]);
          }
          case "queue": {
            const current = state.transcripts[chat]!;
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [chat]: {
                  ...current,
                  outbox: [
                    {
                      id: "waiting",
                      mode: "queue" as const,
                      status: arg === "not-sent" ? ("not-sent" as const) : ("queued" as const),
                      createdAt: Date.now(),
                      text: "One more.",
                      attachments: [],
                      runId: null,
                      leftAt: null,
                      messageSeq: null,
                      error: null,
                    },
                  ],
                },
              },
            };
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
  now = NOW,
) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await holdClock(page, now);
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
  test("#3624: a partial list cannot pick the bot's usual zone or displace a confirmed routine", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "partial");
    await run(page, 800);
    await openCard(page);
    await expect
      .soft(card(page).getByLabel("Time zone"))
      .toHaveAccessibleName(/^Time zone: Auto-detect /);
    await turnOn(page);
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    await change(page, "partial");
    await run(page, 200);
    expect(await page.getByTestId("repeat-on").count()).toBe(1);
    expect(await page.getByTestId("repeat-offer").count()).toBe(0);
    await change(page, "another-engine");
    await run(page, 800);
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
  });

  test("#3624: the bot's read can find the chat's routine beyond a partial list", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const routine = fixture
        .getState()
        .routines.routines.find((each) => each.purpose === "brief")!;
      let read = false;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "readBotRoutines") {
          read = true;
          const { sharedSessionKey: _, ...published } = routine;
          return { routines: [published], omitted: 1 };
        }
        if (command.type === "readRoutine" && command.id === routine.id)
          return read ? { ...routine, enabled: false, nextRunAt: null } : null;
        return invoke(command);
      };
    });
    await change(page, "partial");
    await run(page, 800);
    await openCard(page);
    await turnOn(page);
    expect(await writes(page)).toEqual([]);
    expect(await card(page).count()).toBe(0);
    await expect(page.getByTestId("repeat-on")).toContainText("7:30 AM");
    await expect(notice(page)).toHaveCount(0);
    await change(page, "revised");
    await run(page, 100);
    // The check by id finds it paused: the line says so, as for a listed one (#3604).
    await expect(page.getByTestId("repeat-paused")).toBeVisible();
    expect(await page.getByTestId("repeat-on").count()).toBe(0);
    await change(page, "complete");
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
  });

  /**
   * Keep a routine on the engine while other rows take its place in the shared list. Held, each
   * read of it waits for `release`.
   */
  async function omitRoutine(
    page: Page,
    result: "current" | "error" | "changed" | "gone",
    held = false,
  ) {
    await page.evaluate(
      ({ result, held }) => {
        const host = window as unknown as { clawtrateFixture: Fixture; release?: () => void };
        const fixture = host.clawtrateFixture;
        const routine = fixture
          .getState()
          .routines.routines.find((each) => each.purpose === "brief")!;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type !== "readRoutine" || command.id !== routine.id) return invoke(command);
          fixture.sent.push(command);
          if (held)
            await new Promise<void>((resolve) => {
              host.release = resolve;
            });
          if (result === "error") {
            result = "current";
            throw new Error("Read failed.");
          }
          if (result === "gone") return null;
          return result === "changed" ? { ...routine, change: "later" } : { ...routine };
        };
      },
      { result, held },
    );
    await change(page, "revised");
    await run(page, 800);
  }

  /** Let the held read of the routine answer. */
  async function release(page: Page) {
    await page.evaluate(() => (window as unknown as { release?: () => void }).release?.());
    await run(page, 100);
  }

  for (const result of ["error", "changed", "gone"] as const)
    test(`#3624: checking an omitted routine retires Undo (${result})`, async ({ page }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      await notice(page).getByRole("button", { name: "Undo" }).hover();
      await omitRoutine(page, result);
      expect(await notice(page).count()).toBe(0);
      expect(await page.getByTestId("repeat-on").count()).toBe(result === "changed" ? 1 : 0);
      expect(await page.getByTestId("repeat-offer").count()).toBe(result === "gone" ? 1 : 0);
      if (result === "error") {
        await change(page, "revised");
        await run(page, 800);
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        expect(await notice(page).count()).toBe(0);
      }
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
    });

  test("#3624: a listed routine displaced by another row is checked by id", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: state.routines.routines.map((row) =>
            row.purpose === "brief" ? { ...row, id: "newer-routine" } : row,
          ),
        },
      }));
    });
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    await omitRoutine(page, "current");
    expect(await page.getByTestId("repeat-on").count()).toBe(1);
    expect(await notice(page).count()).toBe(0);
    expect(await writes(page)).toEqual([]);
  });

  /** Edit open on the listed brief routine, its time changed to 9:15. */
  async function editTime(page: Page) {
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    const time = card(page).getByLabel("Time", { exact: true });
    await time.fill("09:15");
    await expect(card(page).getByRole("button", { name: "Save" })).toBeEnabled();
    return time;
  }

  for (const result of ["current", "changed", "gone", "error"] as const)
    test(`#3624: Edit keeps its draft while a routine a newer partial list leaves out is checked, and writes only once it is found (${result})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      const [original] = await briefList(page);
      const time = await editTime(page);
      const save = card(page).getByRole("button", { name: "Save" });
      for (const round of [1, 2]) {
        // An unrelated revision leaves the routine out. While it is checked by id the draft stays,
        // and nothing can be written.
        if (round === 1) await omitRoutine(page, result, true);
        else {
          await change(page, "revised");
          await run(page, 800);
        }
        await expect(card(page)).toBeVisible();
        await expect(time).toHaveValue("09:15");
        await expect(save).toBeDisabled();
        await expect(card(page).getByRole("button", { name: "Turn off" })).toBeDisabled();
        await expect(card(page).getByTestId("repeat-first")).toHaveText("Checking this brief…");
        expect(await readsOf(page, original!.id)).toHaveLength(round);
        await release(page);
        if (result === "gone" || result === "error") {
          // Gone, or not read: Edit closes, as for a listed routine.
          await expect(card(page)).toHaveCount(0);
          expect(await page.getByTestId("repeat-offer").count()).toBe(result === "gone" ? 1 : 0);
          expect(await page.getByTestId("repeat-on").count()).toBe(0);
          expect(await writes(page)).toEqual([]);
          return;
        }
        await expect(time).toHaveValue("09:15");
        await expect(save).toBeEnabled();
        await expect(card(page).getByTestId("repeat-first")).toContainText("Next brief ");
      }
      if (result === "current")
        // A later list names it again: the record can take the save.
        await page.evaluate((routine) => {
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
            (state) => ({
              ...state,
              routines: {
                ...state.routines,
                revision: state.routines.revision + 1,
                routines: [...state.routines.routines, routine],
              },
            }),
          );
        }, original!);
      await save.click();
      await run(page, 400);
      expect(await sentOf(page)).toMatchObject([
        {
          type: "updateBriefRoutine",
          id: original!.id,
          ifChange: original!.change,
          edit: { schedule: { expr: "15 9 * * 1-5" } },
        },
      ]);
      // Changed elsewhere meanwhile: Save is refused and says so, as for a listed routine.
      if (result === "changed")
        await expect(card(page)).toContainText("Couldn't save: it changed meanwhile.");
      else await expect(notice(page)).toContainText("Saved “Morning brief”");
    });

  for (const kind of ["no-guards", "flag-off", "another-engine"])
    test(`#3624: losing protection or the engine while the routine is checked closes Edit (${kind})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await editTime(page);
      await omitRoutine(page, "current", true);
      await expect(card(page)).toBeVisible();
      await change(page, kind);
      await run(page, 100);
      await expect(card(page)).toHaveCount(0);
      await release(page);
      await expect(card(page)).toHaveCount(0);
      expect(await writes(page)).toEqual([]);
    });

  test("#3624: reattaching to the same engine reads the routine again on the new connection", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    const [listed] = await briefList(page);
    const target = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().connection
          .target,
    );
    const targets = async () =>
      (await readsOf(page, listed!.id)).map(
        (each) => (each as { stamp: { target: number } }).stamp.target,
      );
    // The brief no longer names it, and a newer partial list leaves it out: found by its id.
    await change(page, "on-demand");
    await omitRoutine(page, "current");
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    expect(await targets()).toEqual([target]);
    // The same engine on another port: its id is a hint, read again with the new stamp.
    await change(page, "reattach");
    await run(page, 800);
    expect(await page.getByTestId("repeat-offer").count()).toBe(0);
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    expect(await targets()).toEqual([target, target + 1]);
    // Another engine keeps its own: nothing read there stands for this one.
    await change(page, "another-engine");
    await run(page, 800);
    expect(await targets()).toEqual([target, target + 1]);
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
  });

  const transcriptItems = (page: Page) =>
    page.evaluate(
      (key) =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
          .transcripts[key]!.items,
      CHAT,
    );

  async function leaveChat(page: Page) {
    const items = await transcriptItems(page);
    await change(page, "replace-items", []);
    await expect(repeat(page)).toHaveCount(0);
    return items;
  }

  for (const view of ["listed", "held", "reopened"])
    test(`#3624: a failed list refresh withholds the schedule, Undo and Repeat (${view})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await openCard(page);
      await turnOn(page);
      if (view !== "listed") await omitRoutine(page, "current");
      if (view === "reopened") {
        const items = await leaveChat(page);
        await change(page, "replace-items", items);
        await run(page, 800);
      } else await notice(page).getByRole("button", { name: "Undo" }).hover();
      await expect(page.getByTestId("repeat-on")).toBeVisible();
      await change(page, "list-error");
      await run(page, 100);
      expect.soft(await page.getByTestId("repeat-on").count()).toBe(0);
      expect.soft(await notice(page).count()).toBe(0);
      expect.soft(await page.getByTestId("repeat-offer").count()).toBe(0);
      await change(page, "list-loading");
      await run(page, 100);
      expect(await repeat(page).innerText()).toBe("");
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
    });

  test("#3624: a stationary press on Repeat survives a routine recheck", async ({ page }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "partial");
    await run(page, 800);
    const button = page.getByRole("button", { name: "Repeat this brief" });
    await button.hover();
    await page.mouse.down();
    await change(page, "revised");
    await run(page, 60);
    await page.mouse.up();
    await run(page, 800);
    expect(await card(page).count()).toBe(1);
    expect(await writes(page)).toEqual([]);
  });

  async function createOutside(page: Page, when: "verified" | "checking" | "failed" | "creating") {
    // The engine refreshes the shared list before the create answers.
    // Only the receipt and a read by id can see the new routine.
    return page.evaluate(
      ({ key, when }) => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        const invoke = fixture.invoke.bind(fixture);
        const id = "outside";
        let made: Routine | undefined;
        let first = true;
        const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 2000));
        fixture.invoke = async (command) => {
          if (command.type === "readRoutine" && command.id === id) {
            fixture.sent.push(command);
            if (first) {
              first = false;
              if (when === "failed") throw new Error("Read failed.");
              if (when === "checking") await delay();
            }
            return made;
          }
          if (command.type !== "createBriefRoutine") return invoke(command);
          fixture.sent.push(command);
          const state = fixture.getState();
          made = {
            ...state.routines.routines[0]!,
            ...command.input,
            id,
            change: id,
            purpose: "brief",
            enabled: true,
            sharedSessionKey: key,
          };
          fixture.setState((state) => ({
            ...state,
            routines: { ...state.routines, revision: state.routines.revision + 1, omitted: 1 },
          }));
          if (when === "creating") await delay();
          return { status: "saved", routine: made, change: id };
        };
        return id;
      },
      { key: CHAT, when },
    );
  }

  for (const [when, step] of [
    ["checking", "during verification"],
    ["failed", "after verification fails"],
    ["creating", "before the create answers"],
  ] as const)
    test(`#3624: closing the chat ${step} keeps the acknowledged routine for a fresh check`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "on-demand");
      await openCard(page);
      await createOutside(page, when);
      await turnOn(page);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
      if (when !== "creating") {
        // The create's own answer draws it. The next list without it has it checked by id.
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        await change(page, "revised");
        await run(page, 100);
      }
      expect(await page.getByTestId("repeat-on").count()).toBe(0);
      const items = await leaveChat(page);
      await run(page, 2200);
      await change(page, "replace-items", items);
      await run(page, 800);
      expect(await page.getByTestId("repeat-on").count()).toBe(1);
      expect(await page.getByTestId("repeat-offer").count()).toBe(0);
      // An answer that came while no brief was drawn is said once the chat is back (#3604).
      if (when === "creating") await expect(notice(page)).toContainText("Repeats weekdays.");
      else expect(await notice(page).count()).toBe(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
    });

  const readsOf = (page: Page, id: string) =>
    page.evaluate(
      (id) =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          (cmd) => cmd.type === "readRoutine" && cmd.id === id,
        ),
      id,
    );

  for (const next of [true, false])
    test(`#3624: an omitted routine is checked by id when ${next ? "its next brief arrives" : "the transcript reopens"}`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      await openCard(page);
      const id = await createOutside(page, "verified");
      await turnOn(page);
      await expect(page.getByTestId("repeat-on")).toBeVisible();
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      // Drawn from the create's own answer, with nothing read yet.
      expect(await readsOf(page, id)).toHaveLength(0);
      const items = next ? await transcriptItems(page) : await leaveChat(page);
      if (next) {
        const last = items.at(-1)!;
        items.push({
          ...last,
          id: "next",
          messageId: "next",
          runId: "turn-next",
          timestamp: NOW.getTime(),
          blocks: last.blocks.map((block) => ({ ...block, messageId: "next" })),
          routineBrief: { ...last.routineBrief!, routineId: id },
        });
      }
      await change(page, "replace-items", items);
      await run(page, 800);
      expect(await page.getByTestId("repeat-on").count()).toBe(1);
      expect(await page.getByTestId("repeat-offer").count()).toBe(0);
      expect(await notice(page).count()).toBe(0);
      expect(await writes(page)).toEqual(["createBriefRoutine"]);
      expect(await readsOf(page, id)).toHaveLength(1);
    });

  test("#3624: a bot's read includes routines beyond the shared list with briefs enabled", async ({
    page,
  }) => {
    await holdClock(page);
    await page.goto("/?scene=main&routines=truncated&briefs=on&botomitted=2");
    await page.locator(".app").waitFor();
    await page.evaluate(() => {
      const host = window as unknown as { clawtrateFixture: Fixture; read: Promise<unknown> };
      host.read = host.clawtrateFixture.invoke({ type: "readBotRoutines", botId: "quartermaster" });
    });
    await run(page, 500);
    expect(
      await page.evaluate(() => (window as unknown as { read: Promise<unknown> }).read),
    ).toMatchObject({
      routines: [{ name: "Stores count" }],
      omitted: 2,
    });
    await page.evaluate(() => {
      const host = window as unknown as { clawtrateFixture: Fixture; read: Promise<unknown> };
      host.read = host.clawtrateFixture.invoke({ type: "readRoutine", id: "routine-stores" });
    });
    await run(page, 500);
    expect(
      await page.evaluate(() => (window as unknown as { read: Promise<unknown> }).read),
    ).toMatchObject({ name: "Stores count", botId: "quartermaster" });
  });

  for (const height of [844, 1100])
    test(`#3624: loading older history keeps the closed card's room and the brief in place at ${height}px`, async ({
      page,
    }) => {
      await open(page, "dark", { ...SIZES[0], height });
      await change(page, "no-routine");
      await change(page, "brief-last");
      await change(page, "message", ["user", 1, false]);
      await openCard(page);
      await toEnd(page);
      await turnOn(page);
      expect(await kept(page)).toBe(true);
      // A prepend can add a fractional height, while scrollTop rounds to a pixel.
      const top = () =>
        page
          .getByTestId("brief")
          .last()
          .evaluate((element) => element.getBoundingClientRect().top);
      const before = await top();
      await change(page, "older");
      await run(page, 400);
      expect(await kept(page)).toBe(true);
      expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(0.5);
    });

  for (const [now, next] of [
    ["2026-03-07T23:30:00-05:00", "2026-03-08T12:00:00-04:00"],
    ["2026-11-01T00:15:00-04:00", "2026-11-02T09:00:00-05:00"],
  ] as const)
    test(`#3624: tomorrow in New York across the clock change on ${now.slice(0, 10)}`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0], "", new Date(now));
      await change(page, "next", Date.parse(next));
      await run(page, 100);
      expect(await page.getByTestId("repeat-on").innerText()).toContain("Next: Tomorrow.");
    });

  for (const action of [false, true])
    test(`#3624: finishing a run during a press on Repeat keeps the click ${action ? "at the end with an action" : "without an action"}`, async ({
      page,
    }) => {
      if (action) await page.emulateMedia({ reducedMotion: "no-preference" });
      // With an action, the run's line arrives as it finishes: it shows only with Show commands
      // on (#3888).
      await open(page, "dark", SIZES[0], action ? "&commands=show" : "");
      await change(page, "no-routine");
      await change(page, "brief-last");
      const runState = newRun(
        "turn-brief-monday",
        {
          state: "running",
          origin: "gateway",
          bound: true,
          anchorItemId: "asked",
          anchorKeyed: true,
          textComplete: true,
          textItemId: "brief-monday",
          textAfter: { call: action ? "read" : null },
          steps: action
            ? [
                {
                  id: "tool:read",
                  kind: "tool",
                  title: "Read",
                  toolName: "read",
                  toolCallId: "read",
                  status: "done",
                  startedAt: NOW.getTime() - 1000,
                  endedAt: NOW.getTime(),
                  argsText: null,
                  output: null,
                  result: { text: "Ready", totalChars: 5 },
                  error: null,
                  approvalId: null,
                  failureKind: null,
                  truncated: false,
                  replaceable: false,
                  correction: 0,
                  continuation: null,
                  raw: null,
                  rawSize: null,
                },
              ]
            : [],
        },
        NOW.getTime(),
      );
      await page.evaluate(
        ({ chat, runState }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const current = state.transcripts[chat]!;
            const item = current.items.at(-1)!;
            const block = item.blocks[0]!;
            if (block.kind !== "text") throw new Error("Missing brief");
            const asked: TranscriptItem = {
              id: "asked",
              role: "user",
              model: null,
              timestamp: item.timestamp! - 1,
              blocks: [{ kind: "text", text: "Write a brief." }],
            };
            return {
              ...state,
              transcripts: {
                ...state.transcripts,
                [chat]: {
                  ...current,
                  items: [...current.items.slice(0, -1), asked, item],
                  runs: [{ ...runState, text: block.text }],
                },
              },
            };
          });
        },
        { chat: CHAT, runState },
      );
      await run(page, 400);
      if (action) await toEnd(page);
      else await toRepeat(page);
      const button = page
        .getByTestId("live-turn")
        .getByRole("button", { name: "Repeat this brief" });
      await button.hover();
      await page.mouse.down();
      await page.mouse.move(1, 1);
      await page.mouse.up();
      expect(await card(page).count()).toBe(0);
      await button.hover();
      await page.mouse.down();
      await change(page, "finished");
      await run(page, action ? 80 : 400);
      if (action) {
        await expect(page.getByTestId("run-line").last()).toBeVisible();
        // The run's line takes its working line's place at once (#4730).
        await expect(page.locator(".status-line")).toHaveCount(0);
      }
      await expect(page.getByTestId("transcript-turn").getByTestId("repeat-offer")).toBeVisible();
      await page.mouse.up();
      await run(page, 300);
      expect(await card(page).count()).toBe(1);
      expect(await writes(page)).toEqual([]);
    });

  test("#9613: with no iPhone connected a brief is turned on for the chat alone, and Edit can add the phone later", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&paired=none");
    await change(page, "no-routine");
    await openCard(page);
    const phone = card(page).getByRole("button", { name: "Phone notification" });
    await expect(phone).toHaveAttribute("aria-pressed", "false");
    await expect(card(page).getByText("No iPhone is connected yet.")).toBeVisible();
    await expect(card(page).getByTestId("repeat-first")).toHaveText(
      "First brief tomorrow at 1:40 PM New York, from Marlow to this chat.",
    );
    await turnOn(page);
    expect((await sentOf(page))[0]).toMatchObject({
      type: "createBriefRoutine",
      input: { deliver: { chat: true, phone: false } },
    });
    await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
    await run(page, 300);
    await expect(phone).toHaveAttribute("aria-pressed", "false");
    await phone.click();
    await card(page).getByRole("button", { name: "Save" }).click();
    await run(page, 1_000);
    expect((await sentOf(page)).at(-1)).toMatchObject({
      type: "updateBriefRoutine",
      edit: { deliver: { chat: true, phone: true } },
    });
  });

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
    await expect(card(page).getByLabel("Bot")).toHaveAccessibleName("Bot: Marlow");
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
    await pickFrom(card(page).getByLabel("Bot"), "Otto");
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
    await pickFrom(card(page).getByLabel("Bot"), "Otto");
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
        "Marlow couldn't write today's brief: this Mac was asleep or Clawtrate was closed at 7:30 AM.",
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
        `Marlow couldn't write ${day}'s brief: this Mac was asleep or Clawtrate was closed at 7:30 AM.`,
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
        "Marlow couldn't write today's brief: this Mac was asleep or Clawtrate was closed at 7:30 AM.",
      ],
      // Due on Friday, recorded on Monday.
      [
        { days: 3, late: 3 * 24 * 3_600_000 },
        "Marlow couldn't write Friday's brief: this Mac was asleep or Clawtrate was closed at 7:30 AM.",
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

  for (const size of SIZES)
    test(`#5148: the card's choices open whole over the chat, keep their place as it scrolls, and close alone, ${size.name}`, async ({
      page,
    }) => {
      await open(page, "dark", size);
      await change(page, "no-routine");
      await openCard(page);
      const bot = card(page).getByRole("button", { name: /^Bot: / });
      const menu = page.getByRole("menu");
      /** Whether the menu stands right over or under its field, no wider than the window. */
      const placed = async () => {
        const list = (await menu.boundingBox())!;
        const field = (await bot.boundingBox())!;
        const gap = Math.max(list.y - (field.y + field.height), field.y - (list.y + list.height));
        return gap > 0 && gap < 20 && list.x >= 0 && list.x + list.width <= size.width;
      };
      await bot.click();
      expect(await placed()).toBe(true);
      // Nothing cuts a row off or covers it.
      const rows = await menu.getByRole("menuitemradio").all();
      expect(rows.length).toBeGreaterThan(3);
      for (const row of rows) await row.click({ trial: true });
      await picture(page, `brief-repeat-bot-open-dark-${size.name}.png`);
      const before = (await bot.boundingBox())!.y;
      const chat = (await page.getByTestId("transcript").boundingBox())!;
      await page.mouse.move(chat.x + 4, chat.y + chat.height / 2);
      await page.mouse.wheel(0, -30);
      await expect.poll(async () => (await bot.boundingBox())!.y).not.toBe(before);
      await expect.poll(placed).toBe(true);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(card(page)).toBeVisible();
      await expect(bot).toBeFocused();
      // Out of sight, the field takes its list with it.
      await page.setViewportSize({ width: size.width, height: 600 });
      await bot.click();
      await expect(menu).toBeVisible();
      await page.getByTestId("transcript").evaluate((each) => each.scrollTo({ top: 0 }));
      await expect(bot).not.toBeInViewport();
      await expect(menu).toHaveCount(0);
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
      await pickFrom(card(page).getByLabel("Time zone"), "Bahia Banderas");
      if (started) await expect(card(page)).toContainText(`${longest}'s chat`);
      else
        await pickFrom(
          card(page).getByLabel("Bot"),
          "Quartermaster of the Family Calendar and Errands",
        );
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
      await pickFrom(card(page).getByLabel("Bot"), "Otto");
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

    for (const status of ["refused", "unknown"] as const)
      test(`#3624: a retry for another bot that fails after its card closed says so under the offer in the app's words (${status})`, async ({
        page,
      }) => {
        await otherBot(page, "unlisted");
        await run(page, 1_000);
        await card(page).getByRole("button", { name: "Phone notification" }).click();
        await failEdit(page, status);
        await card(page).getByRole("button", { name: "Turn on" }).click();
        await card(page).getByLabel("Bot").focus();
        await page.keyboard.press("Escape");
        await run(page, 1_000);
        await expect(card(page)).toHaveCount(0);
        expect(await writes(page)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
        await expect(page.getByTestId("repeat-offer")).toBeVisible();
        expect(await notice(page).allTextContents()).toEqual([
          status === "refused" ? "Couldn't turn it on." : "Couldn't confirm it's on.",
        ]);
        await expect(notice(page)).toHaveAttribute("role", "alert");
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
        "Otto's brief was already on, so your changes weren't saved.Open in Routines",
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
        await pickFrom(card(page).getByLabel("Bot"), name);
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
      await pickFrom(card(page).getByLabel("Bot"), "Marlow");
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
      await pickFrom(bot, "Marlow");
      await turnOn(page);
      await expect(card(page)).toContainText("Not confirmed.");
      await run(page, 1_000);
      await pickFrom(bot, "Otto");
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
          "Couldn't turn it on. That chat already has a brief routine.Open in Routines",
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
        await pickFrom(card(page).getByLabel("Bot"), "Otto");
        await card(page).getByRole("button", { name: "Turn on" }).click();
        await run(page, 350);
        expect(await creates(page)).toHaveLength(1);
        await change(page, "new-brief");
        await run(page, 1000);
        await expect(card(page)).toHaveCount(0);
        if (mode === "refuse") {
          await expect(notice(page)).toHaveText("Couldn't turn it on.");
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
      await pickFrom(card(page).getByLabel("Bot"), "Otto");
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
      await pickFrom(card(page).getByLabel("Bot"), "Otto");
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
      await pickFrom(card(page).getByLabel("Bot"), "Otto");
      await turnOn(page);
      const sent = await creates(page);
      expect(sent).toHaveLength(2);
      expect(sent[1]!.commandId).toBe(sent[0]!.commandId);
      expect(await briefList(page)).toMatchObject([{ botId: "otto" }]);
      await expect(notice(page)).toContainText("in Otto's chat.");
    });

    test("#3604: Escape before a lost answer leaves Couldn't confirm it's on in a notice", async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0], "&briefon=lost");
      await change(page, "no-routine");
      await openCard(page);
      await pickFrom(card(page).getByLabel("Bot"), "Otto");
      await card(page).getByRole("button", { name: "Turn on" }).click();
      await card(page).getByLabel("Bot").focus();
      await page.keyboard.press("Escape");
      await run(page, 1000);
      await expect(card(page)).toHaveCount(0);
      await expect(notice(page)).toHaveText("Couldn't confirm it's on.");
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

  /**
   * The engine refuses an edit of a brief routine, or leaves it unconfirmed, in its own words.
   * `landed`: the edit is in the record all the same.
   */
  async function failEdit(page: Page, status: "refused" | "unknown", landed = false) {
    await page.evaluate(
      ({ status, landed }) => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type !== "updateBriefRoutine") return invoke(command);
          // The fixture's own write lists what it was sent.
          if (landed) await invoke(command);
          else fixture.sent.push(command);
          return { status, error: "Please check the routine." };
        };
      },
      { status, landed },
    );
  }

  /** The brief routine's cron schedule, as the record lists it: listed first, if it isn't yet. */
  async function setSchedule(page: Page, expr: string) {
    await page.evaluate(async (expr) => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      await fixture.invoke({ type: "refreshRoutines" });
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          revision: state.routines.revision + 1,
          routines: state.routines.routines.map((each) =>
            each.purpose === "brief" ? { ...each, schedule: { ...each.schedule, expr } } : each,
          ),
        },
      }));
    }, expr);
    await run(page, 300);
  }

  /** The brief routine's phone choice, as the record lists it: listed first, if it isn't yet. */
  async function setPhone(page: Page, phone: boolean) {
    await page.evaluate(async (phone) => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      await fixture.invoke({ type: "refreshRoutines" });
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          revision: state.routines.revision + 1,
          routines: state.routines.routines.map((each) =>
            each.purpose === "brief" ? { ...each, deliver: { chat: true, phone } } : each,
          ),
        },
      }));
    }, phone);
    await run(page, 300);
  }

  const unanswered = async (page: Page, mode: string, setup?: string) => {
    await open(page, "dark", SIZES[0], `&briefon=${mode}`);
    await change(page, "no-routine");
    if (setup) await change(page, setup);
    if (setup === "partial") await run(page, 800);
    await openCard(page);
    await turnOn(page);
    await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
    const id = (await creates(page))[0]!.commandId;
    expect(id).toBeTruthy();
    return id;
  };

  for (const [status, landed] of [
    ["refused", false],
    ["unknown", false],
    ["unknown", true],
  ] as const)
    test(`#3624: a phone edit on retry that isn't saved leaves the line from the record, and says the phone wasn't saved (${status}${landed ? ", landed" : ""})`, async ({
      page,
    }) => {
      await unanswered(page, "unlisted", "partial");
      await run(page, 1_000);
      await card(page).getByRole("button", { name: "Phone notification" }).click();
      await failEdit(page, status, landed);
      await turnOn(page);
      expect(await writes(page)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
      expect((await sentOf(page))[1]).toMatchObject({
        id: "routine-brief-1",
        ifChange: "routine-brief-1",
      });
      expect(await card(page).count()).toBe(0);
      // The line says what is set, and the notice what of the press isn't.
      await expect(page.getByTestId("repeat-on")).toHaveText(
        "Marlow sends this brief weekdays at 1:40 PM New York. Next: Tomorrow.Edit",
      );
      if (landed) await expect(notice(page)).toHaveCount(0);
      else {
        await expect(notice(page)).toHaveText("It's on, but the phone notification wasn't saved.");
        // The phone saved after all, by the record: nothing is left to say.
        await setPhone(page, false);
        await expect(notice(page)).toHaveCount(0);
      }
      await expect(repeat(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    });

  for (const phone of [false, true])
    test(`#3624: a ${phone ? "Time and phone" : "Time-only"} edit on a guarded retry that isn't saved names what wasn't, until the record shows it`, async ({
      page,
    }) => {
      await unanswered(page, "unlisted", "partial");
      await run(page, 1_000);
      await card(page).getByLabel("Time", { exact: true }).fill("09:15");
      if (phone) await card(page).getByRole("button", { name: "Phone notification" }).click();
      await failEdit(page, "refused");
      await turnOn(page);
      expect(await writes(page)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
      // Guarded: the edit names the routine that landed, and its change.
      expect((await sentOf(page))[1]).toMatchObject({
        id: "routine-brief-1",
        ifChange: "routine-brief-1",
        edit: {
          schedule: { expr: "15 9 * * 1-5" },
          ...(phone ? { deliver: { phone: false } } : {}),
        },
      });
      expect(await card(page).count()).toBe(0);
      // The line says what is set, and the notice what of the press isn't.
      await expect(page.getByTestId("repeat-on")).toContainText(
        "Marlow sends this brief weekdays at 1:40 PM New York.",
      );
      if (phone) {
        await expect(notice(page)).toHaveText(
          "It's on, but the new schedule and phone notification weren't saved.",
        );
        // The phone saved after all, by the record: only the schedule is left to say.
        await setPhone(page, false);
      }
      await expect(notice(page)).toHaveText("It's on, but the new schedule wasn't saved.");
      // The schedule too: nothing is left to say.
      await setSchedule(page, "15 9 * * 1-5");
      await expect(page.getByTestId("repeat-on")).toContainText(
        "Marlow sends this brief weekdays at 9:15 AM New York.",
      );
      await expect(notice(page)).toHaveCount(0);
    });

  test("#3624: a guarded retry refused while another routine took its place keeps its error, until the record shows the one it addressed", async ({
    page,
  }) => {
    await unanswered(page, "unlisted", "partial");
    await run(page, 1_000);
    await card(page).getByLabel("Time", { exact: true }).fill("09:15");
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "updateBriefRoutine") return invoke(command);
        fixture.sent.push(command);
        await invoke({ type: "refreshRoutines" });
        // Another editor replaced it for this bot and chat, at the time this press asked for.
        fixture.setState((state) => ({
          ...state,
          routines: {
            ...state.routines,
            revision: state.routines.revision + 1,
            routines: state.routines.routines.map((each) =>
              each.id === command.id
                ? {
                    ...each,
                    id: "successor",
                    change: "successor",
                    enabled: true,
                    schedule: { ...each.schedule, expr: "15 9 * * 1-5" },
                  }
                : each,
            ),
          },
        }));
        return { status: "refused", error: "That routine does not exist." };
      };
    });
    await turnOn(page);
    expect(await writes(page)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
    expect((await sentOf(page))[1]).toMatchObject({
      id: "routine-brief-1",
      ifChange: "routine-brief-1",
    });
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 9:15 AM New York.",
    );
    // The routine on here is another one: it doesn't answer for the one the retry addressed.
    await expect(notice(page)).toHaveText("Couldn't turn it on.");
    // The record shows the one it addressed again, at the time asked for: nothing is left to say.
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          revision: state.routines.revision + 1,
          routines: state.routines.routines.map((each) =>
            each.id === "successor"
              ? { ...each, id: "routine-brief-1", change: "routine-brief-1-later" }
              : each,
          ),
        },
      }));
    });
    await run(page, 300);
    await expect(notice(page)).toHaveCount(0);
  });

  test("#3624: a device zone that moves between Turn on and its answer doesn't say the schedule wasn't saved", async ({
    page,
  }) => {
    await unanswered(page, "unlisted", "partial");
    await run(page, 1_000);
    await card(page).getByLabel("Time", { exact: true }).fill("09:15");
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "updateBriefRoutine") return invoke(command);
        // The edit lands, then the device moves to another zone before its answer is known.
        await invoke(command);
        const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
        Intl.DateTimeFormat.prototype.resolvedOptions = function () {
          return { ...resolved.call(this), timeZone: "America/Chicago" };
        };
        return { status: "unknown", error: "Please check the routine." };
      };
    });
    await turnOn(page);
    expect(await writes(page)).toEqual(["createBriefRoutine", "updateBriefRoutine"]);
    expect((await sentOf(page))[1]).toMatchObject({
      edit: { schedule: { expr: "15 9 * * 1-5", tz: "America/New_York" } },
    });
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 9:15 AM New York.",
    );
    // The record has what the press sent, in the zone it was sent in: nothing is left to say.
    await run(page, 300);
    await expect(notice(page)).toHaveCount(0);
  });

  test("#3624: a Turn on error under the offer goes once the record shows the brief on", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0], "&briefon=unknown");
    await change(page, "no-routine");
    await openCard(page);
    await card(page).getByRole("button", { name: "Turn on" }).click();
    await card(page).getByLabel("Bot").focus();
    await page.keyboard.press("Escape");
    // Answered, and not landed yet.
    await run(page, 1_000);
    await expect(card(page)).toHaveCount(0);
    await expect(notice(page)).toHaveText("Couldn't confirm it's on.");
    await expect(page.getByTestId("repeat-offer")).toBeVisible();
    // It lands, and the list shows it on.
    await run(page, 600);
    await expect(page.getByTestId("repeat-on")).toContainText(
      "Marlow sends this brief weekdays at 1:40 PM New York.",
    );
    await expect(notice(page)).toHaveCount(0);
    expect(await writes(page)).toEqual(["createBriefRoutine"]);
  });

  for (const [status, landed] of [
    ["refused", false],
    ["unknown", false],
    ["unknown", true],
  ] as const)
    test(`#3624: Turn on on the paused line says under it what didn't happen, in the app's words (${status}${landed ? ", landed" : ""})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "paused");
      await page.evaluate(
        ({ status, landed }) => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type !== "setRoutineEnabled") return invoke(command);
            fixture.sent.push(command);
            if (landed)
              fixture.setState((state) => ({
                ...state,
                routines: {
                  ...state.routines,
                  routines: state.routines.routines.map((each) =>
                    each.id === command.id ? { ...each, enabled: true, change: "later" } : each,
                  ),
                },
              }));
            return { status, error: "Please check the routine." };
          };
        },
        { status, landed },
      );
      await page.getByTestId("repeat-paused").getByRole("button", { name: "Turn on" }).click();
      await run(page, 700);
      expect(await writes(page)).toEqual(["setRoutineEnabled"]);
      if (landed) {
        // The line shows it on, and says what is set.
        await expect(page.getByTestId("repeat-on")).toContainText(
          "Marlow sends this brief weekdays at 7:30 AM New York.",
        );
        await expect(notice(page)).toHaveCount(0);
      } else {
        await expect(page.getByTestId("repeat-paused")).toHaveText(
          "Marlow's brief is paused.Turn on",
        );
        await expect(notice(page)).toHaveText(
          status === "refused"
            ? "Couldn't turn it on. Please check the routine."
            : "Couldn't confirm it's on.",
        );
      }
    });

  for (const landed of [false, true])
    test(`#3624: Undo of Turn off that isn't confirmed says so only while the record shows it paused (${landed ? "landed" : "not landed"})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await toRepeat(page);
      await page.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
      await run(page, 300);
      await card(page).getByRole("button", { name: "Turn off" }).click();
      await run(page, 700);
      await expect(page.getByTestId("repeat-paused")).toBeVisible();
      await page.evaluate((landed) => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type !== "setRoutineEnabled") return invoke(command);
          if (landed) await invoke(command);
          else fixture.sent.push(command);
          return { status: "unknown", error: "Please check the routine." };
        };
      }, landed);
      await undo(page);
      expect(await writes(page)).toEqual(["setRoutineEnabled", "setRoutineEnabled"]);
      if (landed) {
        // Back on by the record: the line says what is set, and there is no error under it.
        await expect(page.getByTestId("repeat-on")).toContainText(
          "Marlow sends this brief weekdays at 7:30 AM New York.",
        );
        await expect(notice(page)).toHaveCount(0);
      } else {
        await expect(page.getByTestId("repeat-paused")).toHaveText(
          "Marlow's brief is paused.Turn on",
        );
        await expect(notice(page)).toHaveText("Not confirmed. Please check the routine.");
      }
    });

  for (const after of ["complete", "partial"] as const)
    test(`#3624: a retry whose receipt names a deleted routine ${after === "complete" ? "forgets a successor a complete read no longer has" : "keeps a successor a partial read leaves out"}`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await toRepeat(page);
      const [original] = await briefList(page);
      await change(page, "no-routine");
      const revision = () =>
        page.evaluate(
          () =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState()
              .routines.revision,
        );
      const from = await revision();
      await page.evaluate(
        ({ after, original }) => {
          const host = window as unknown as { clawtrateFixture: Fixture; retrying?: boolean };
          const fixture = host.clawtrateFixture;
          const successor = { ...original, id: "routine-b", change: "routine-b" };
          const invoke = fixture.invoke.bind(fixture);
          let reads = 0;
          let creates = 0;
          fixture.invoke = async (command) => {
            switch (command.type) {
              case "refreshRoutines":
                // Nothing new to list: the shared revision stays as it is.
                return undefined;
              case "readRoutineCreate":
                fixture.sent.push(command);
                // The receipt still names the first create, A, after A was deleted.
                return host.retrying ? "routine-a" : null;
              case "readBotRoutines": {
                fixture.sent.push(command);
                reads += 1;
                // The retry's first read sees B, this chat's successor, never in the shared list.
                if (reads === 3) return { routines: [successor], omitted: 0 };
                // B is gone before the replay's read back.
                if (reads === 4 && after === "partial") return { routines: [], omitted: 1 };
                return { routines: [], omitted: 0 };
              }
              case "createBriefRoutine":
                fixture.sent.push(command);
                creates += 1;
                if (creates === 1)
                  return { status: "unknown", error: "The engine didn't answer in time." };
                // The replay of A answers deleted, and its replacement is refused.
                if (creates === 2) return { status: "deleted" };
                return { status: "refused", error: "Marlow isn't ready yet." };
              case "readRoutine":
                if (command.id !== "routine-b") return invoke(command);
                fixture.sent.push(command);
                // Left out of a partial read, B is still on the engine; after a complete one, gone.
                return after === "partial" ? successor : null;
            }
            return invoke(command);
          };
        },
        { after, original: original! },
      );
      await openCard(page);
      await turnOn(page);
      await expect(card(page).getByTestId("repeat-first")).toContainText("Not confirmed.");
      await page.evaluate(() => {
        (window as unknown as { retrying?: boolean }).retrying = true;
      });
      await turnOn(page);
      await run(page, 400);
      expect(await creates(page)).toHaveLength(3);
      // The shared list never moved, and holds one schedule at most.
      expect(await revision()).toBe(from);
      expect((await briefList(page)).length).toBeLessThanOrEqual(1);
      if (after === "complete") {
        // B is not shown, and what didn't happen is said.
        await expect(page.getByTestId("repeat-on")).toHaveCount(0);
        await expect(card(page).getByTestId("repeat-first")).toHaveText(
          "Couldn't turn it on: Marlow isn't ready yet.",
        );
      } else {
        // A partial read is no evidence B is gone: it is checked by id, and shown.
        await expect(page.getByTestId("repeat-on")).toBeVisible();
        expect(await readsOf(page, "routine-b")).not.toHaveLength(0);
      }
    });

  test("#3624: another routine on here doesn't clear a Turn on that addressed the one removed", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "paused");
    await page.evaluate(() => {
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type !== "setRoutineEnabled") return invoke(command);
        fixture.sent.push(command);
        // Another editor removed it and made a new one for this chat, on.
        fixture.setState((state) => ({
          ...state,
          routines: {
            ...state.routines,
            revision: state.routines.revision + 1,
            routines: state.routines.routines.map((each) =>
              each.id === command.id
                ? { ...each, id: "successor", change: "successor", enabled: true }
                : each,
            ),
          },
        }));
        return { status: "refused", error: "That routine does not exist." };
      };
    });
    await page.getByTestId("repeat-paused").getByRole("button", { name: "Turn on" }).click();
    await run(page, 700);
    expect(await writes(page)).toEqual(["setRoutineEnabled"]);
    await expect(page.getByTestId("repeat-on")).toBeVisible();
    await expect(notice(page)).toHaveText("Couldn't turn it on. That routine does not exist.");
  });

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
        "Marlow's brief was already on, so your changes weren't saved.Open in Routines",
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

  for (const size of SIZES)
    test(
      "#8662: Repeat opens the brief created on another device at " + size.name,
      async ({ page }) => {
        await open(page, "dark", size, "&briefon=taken");
        await change(page, "no-routine");
        await openCard(page);
        await turnOn(page);
        const link = notice(page).getByRole("button", { name: "Open in Routines" });
        await expect(link).toBeVisible();
        await picture(notice(page), "brief-repeat-existing-dark-" + size.name + ".png");
        expect(await writes(page)).toEqual(["createBriefRoutine"]);
        await link.click();
        await run(page, 500);
        await expect(
          page.getByTestId("routines-view").getByRole("heading", { name: "Marlow's brief" }),
        ).toBeVisible();
      },
    );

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

  test("#3983: the room goes when the person sends a message, or the chat follows one to its end", async ({
    page,
  }) => {
    for (const role of ["user", "assistant"] as const) {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      await change(page, "brief-last");
      await openCard(page);
      await toEnd(page);
      // Scrolling the button into view before a click can take the reader off the end.
      const before = await place(page);
      await pressInPlace(page, "Turn on");
      await run(page, 1_000);
      expect(await place(page), role).toEqual(before);
      expect(await kept(page)).toBe(true);
      await change(page, "message", [role, 1, false]);
      await run(page, 200);
      expect(await kept(page), role).toBe(false);
    }
  });

  test("#3624: retrying a Not sent message releases the room under the same id", async ({
    page,
  }) => {
    await open(page, "dark", SIZES[0]);
    await change(page, "no-routine");
    await change(page, "brief-last");
    await openCard(page);
    await toEnd(page);
    await turnOn(page);
    await change(page, "queue", "not-sent");
    await run(page, 200);
    expect(await kept(page)).toBe(true);
    await change(page, "queue");
    await run(page, 200);
    expect(await kept(page)).toBe(false);
  });

  for (const source of ["bot", "check-in", "late scroll", "queue"])
    test(`#3624: a reader above the end keeps room only for incoming messages (${source})`, async ({
      page,
    }) => {
      await open(page, "dark", SIZES[0]);
      await change(page, "no-routine");
      await change(page, "brief-last");
      await openCard(page);
      await toEnd(page);
      await turnOn(page);
      if (source !== "late scroll") {
        await page.getByTestId("transcript").evaluate((element) => {
          element.scrollTop -= 110;
          element.dispatchEvent(new Event("scroll"));
        });
        await run(page, 100);
      }
      expect(await kept(page)).toBe(true);
      const before = await place(page);
      if (source === "queue") await change(page, "queue");
      else await change(page, "incoming", source === "late scroll" ? null : source);
      await run(page, 300);
      expect(await kept(page)).toBe(source !== "queue");
      if (source !== "queue")
        expect(
          Math.abs((await place(page)).head - before.head - (source === "late scroll" ? 110 : 0)),
        ).toBeLessThanOrEqual(1);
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
          // Out of view below many messages, the room goes once the page has seen that it is.
          const gone = view === "not at the end" && many;
          if (gone) await expect(page.locator(".rrepeat-room")).toHaveCount(0);
          const now = await drawn(page);
          // Nothing above moves; the line takes the card's top; the page keeps its height.
          expect(now.head).toBe(was.head);
          expect(now.box).toBe(was.box);
          expect(now.scrollTop).toBe(was.scrollTop);
          // The room left at the chat's end: kept while any of it can be in view, the scroll range
          // as it was; already out of view below many messages, it has gone.
          if (gone) {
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
