// A routine's message on the engine, against approved baselines, dark, at 1440 and at phone width:
// Otto's task where a routine's instruction shows as the "Routine" row, and the person's follow-up
// after it as theirs; and a routine queued behind the person's turn still running. The transcript
// is the engine client's fold of the task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  Routine,
  RoutineRun,
  Transcript,
} from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
const INSTRUCTION = "Check the free space on every disk and say which ones are under 20%.";
const FOLLOW_UP = "Clear the old logs on the media box first.";

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Daily disk check",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: START,
  updatedAt: START,
  lastSequence: 0,
};

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: START + sequence * 60_000,
  payload,
});

/** One turn: the message that starts it, and the bot's whole reply. */
const turn = (n: number, text: string, reply: string, from: Record<string, unknown> = {}) => [
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text,
    ordinal: n * 2 - 1,
    startsTurn: `u${n}`,
    ...from,
  }),
  event("turn.began", { turnId: `u${n}`, canSteer: false }),
  event("bot.message", {
    messageId: `b${n}`,
    turnId: `u${n}`,
    text: reply,
    status: "whole",
    ordinal: n * 2,
  }),
  event("turn.ended", { turnId: `u${n}`, status: "finished" }),
];

const empty = () =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });

/**
 * Otto's task as the engine client folds it: the routine's message and Otto's reply, then, with
 * `followUp`, the person's message and Otto's reply.
 */
function folded(followUp: boolean): Transcript {
  // The same times in every scene, whichever ran before it in this worker.
  sequence = 0;
  const record = applyEvents(empty(), [
    ...turn(
      1,
      INSTRUCTION,
      "The media box's disk is at 12% free. Every other disk has more than 40% free.",
      { checkInId: "daily-disks" },
    ),
    ...(followUp
      ? turn(2, FOLLOW_UP, "Cleared 9 GB of old logs. The media box now has 31% free.")
      : []),
  ]);
  return transcriptOf(TASK, record, NOW.getTime());
}

/** The person's message with Otto still working on it, and the routine's queued behind it. */
function queuedBehind(): Transcript {
  sequence = 0;
  const record = applyEvents(empty(), [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: FOLLOW_UP,
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("message.sent", {
      messageId: "m2",
      role: "person",
      text: INSTRUCTION,
      ordinal: 2,
      startsTurn: "u2",
      checkInId: "daily-disks",
    }),
  ]);
  return transcriptOf(TASK, record, NOW.getTime());
}

async function withTranscript(page: Page, transcript: Transcript) {
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate(
    ({ task, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [task]: transcript },
      }));
    },
    { task: TASK, transcript },
  );
}

const withRoutine = (page: Page, followUp = true) => withTranscript(page, folded(followUp));

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A routine's message on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-125: the Routine row with its instruction, and the person's follow-up as theirs", async ({
      page,
    }) => {
      await withRoutine(page);
      const row = page.getByTestId("received-card");
      await expect(row).toHaveCount(1);
      await expect(row).toHaveAttribute("data-target", "routine");
      await expect(row.locator("summary")).toHaveAccessibleName(
        `Routine: ${INSTRUCTION} Completed.`,
      );
      // No sender: no avatar on its line or beside its words, only the bot's own on its note.
      await expect(row.locator("summary .avatar")).toHaveCount(0);
      await expect(row.locator(".exchange-item").first().locator(".avatar")).toHaveCount(0);
      await expect(page.getByText(FOLLOW_UP)).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-routine-row-dark-${size.name}.png`);
    });

    test("F-125: a routine queued behind a turn still running says it waits for earlier work, with no note", async ({
      page,
    }) => {
      await withTranscript(page, queuedBehind());
      const row = page.getByTestId("received-card");
      await expect(row).toHaveAttribute("data-state", "queued");
      await expect(row.locator("summary")).toHaveAccessibleName(
        `Routine: ${INSTRUCTION} Waiting for earlier work.`,
      );
      await row.locator("summary").click();
      await expect(row.locator(".exchange-note")).toHaveCount(0);
      // In place in the chat, never in the person's outbox.
      await expect(page.getByTestId("shelf-row")).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-routine-queued-dark-${size.name}.png`);
    });

    test("#6700: a report behind earlier work says the same due time and wait in its chat, Routines and History", async ({
      page,
    }) => {
      const capture = async (scene: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`routine-due-${scene}-dark-${size.name}.png`);
      };
      await withTranscript(page, queuedBehind());
      const at = NOW.getTime() - 2 * 60_000;
      await page.evaluate(
        ({ task, at, text }) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: Fixture & ClawtrateBridge;
          };
          const routine: Routine = {
            id: "daily-disks",
            botId: "otto",
            name: "Daily report",
            enabled: true,
            schedule: {
              kind: "cron",
              everyMs: null,
              expr: "15 8 * * *",
              tz: "America/New_York",
              at: null,
              name: null,
            },
            payload: "agentTurn",
            text,
            textCut: false,
            canRecreate: false,
            target: "other",
            sharedSessionKey: task,
            delivery: "none",
            deliveryChannel: null,
            nextRunAt: at + 86_400_000,
            lastRunAt: at,
            lastStatus: "ok",
            lastError: null,
            lastTurn: "running",
            waitsOn: "work",
            waitsIn: "Shelf counts",
            waitsDue: at,
            waitsTurn: "u2",
            runningAt: null,
            deleteAfterRun: false,
            gated: false,
            updatedAt: null,
          };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            routines: {
              ...state.routines,
              ...{ status: "loaded" as const, schedulerOn: true, routines: [routine] },
            },
          }));
          const run = (runId: string, over: Partial<RoutineRun>): RoutineRun => ({
            jobId: routine.id,
            runId,
            runAt: at,
            status: "ok",
            completion: null,
            error: null,
            summary: null,
            durationMs: null,
            model: null,
            provider: null,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            sessionKey: task,
            manual: false,
            turn: "running",
            waitsOn: "work",
            waitsIn: "Shelf counts",
            ...over,
          });
          const runs = [
            run("planned", { dueAt: at, waitsDue: at }),
            run("by-hand", { manual: true, runAt: at - 60_000 }),
          ];
          const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
          clawtrateFixture.invoke = (async (command: BridgeCommand) =>
            command.type === "readRoutineHistory"
              ? {
                  runs: runs.map((each) => ({ ...each, botId: routine.botId, name: routine.name })),
                  nextOffset: null,
                }
              : invoke(command)) as ClawtrateBridge["invoke"];
        },
        { task: TASK, at, text: INSTRUCTION },
      );
      const due = /Due at \d{1,2}:\d{2}\s[AP]M\. Waiting for earlier work/u;
      const card = page.getByTestId("received-card");
      await expect(card.locator(".state")).toHaveText(due);
      const whole = await card
        .locator(".state")
        .evaluate((each) => each.scrollWidth <= each.clientWidth + 1);
      expect(whole).toBe(true);
      await capture("chat");

      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const line = page.getByTestId("routine-row").locator(".r-row-line");
      await expect(line).toHaveText(new RegExp(`${due.source} in “Shelf counts”`, "u"));
      await expect(line).not.toContainText("Running");
      await capture("schedule");

      const view = page.getByTestId("routines-view");
      await view.getByRole("button", { name: "History", exact: true }).click();
      const lines = view.getByTestId("history-row").locator(".r-row-line");
      await expect(lines).toHaveText([
        new RegExp(`^Otto · ${due.source} in “Shelf counts”$`, "u"),
        "Otto · Started by hand · Waiting for earlier work in “Shelf counts”",
      ]);
      // Whole on a phone too, on as many lines as it takes.
      for (const each of await lines.all())
        expect(await each.evaluate((row) => row.scrollWidth <= row.clientWidth + 1)).toBe(true);
      await capture("history");
    });
  });
}

test.describe("Up in the empty field after a routine on the engine", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-125: never brings the routine's words back as the person's; brings the person's own", async ({
    page,
  }) => {
    await withRoutine(page, false);
    const field = page.getByRole("textbox", { name: "Message Otto" });
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("");
    await withRoutine(page);
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue(FOLLOW_UP);
  });
});
