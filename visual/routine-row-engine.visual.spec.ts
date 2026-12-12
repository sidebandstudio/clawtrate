// A routine's message on the engine, against approved baselines, dark, at 1440 and at phone width:
// Otto's task where a routine's instruction shows as the "Routine" row, and the person's follow-up
// after it as theirs; and a routine queued behind the person's turn still running. The transcript
// is the engine client's fold of the task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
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

    test("F-125: a routine queued behind a turn still running says Queued, with no note", async ({
      page,
    }) => {
      await withTranscript(page, queuedBehind());
      const row = page.getByTestId("received-card");
      await expect(row).toHaveAttribute("data-state", "queued");
      await expect(row.locator("summary")).toHaveAccessibleName(`Routine: ${INSTRUCTION} Queued.`);
      await row.locator("summary").click();
      await expect(row.locator(".exchange-note")).toHaveCount(0);
      // In place in the chat, never in the person's outbox.
      await expect(page.getByTestId("shelf-row")).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-routine-queued-dark-${size.name}.png`);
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
