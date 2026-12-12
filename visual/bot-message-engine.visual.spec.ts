// A message another bot sent on the engine, against approved baselines, dark, at 1440 and at phone
// width: Otto's task that Marlow started with `message_bot` shows "Message from Marlow", and the
// person's follow-up after it as theirs. The transcript is the engine client's fold of the task's
// events (packages/engine-client/src/fold/transcript.ts). On the gateway, Up in the empty field
// leaves another session's message alone too.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Build server backup",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: { botId: "marlow", taskId: "agent:marlow:main", depth: 1 },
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

/**
 * Otto's task as the engine client folds it: Marlow's message and Otto's reply, then, with
 * `followUp`, the person's message and Otto's reply.
 */
function folded(followUp: boolean): Transcript {
  // The same times in every scene, whichever ran before it in this worker.
  sequence = 0;
  const empty = fromSnapshot({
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
  const record = applyEvents(empty, [
    ...turn(
      1,
      "The nightly backup on the build server failed twice this week. How much room is left on its disks?",
      "The build server's data disk has 18 GB left of 300 GB. The backup needs about 25 GB, so it stops partway.",
      { fromBot: "marlow" },
    ),
    ...(followUp
      ? turn(
          2,
          "Clear the old build caches first, then run the backup again.",
          "Cleared 41 GB of old build caches. The backup ran again and finished.",
        )
      : []),
  ]);
  return transcriptOf(TASK, record, NOW.getTime());
}

async function withMessage(page: Page, followUp = true) {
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
    { task: TASK, transcript: folded(followUp) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message from another bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-125: Message from Marlow, and the person's follow-up as theirs", async ({ page }) => {
      await withMessage(page);
      const received = page.getByTestId("received-card");
      await expect(received).toHaveCount(1);
      await expect(received).toContainText("Message from");
      await expect(received).toContainText("Marlow");
      await expect(
        page.getByText("Clear the old build caches first, then run the backup again."),
      ).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-message-from-bot-dark-${size.name}.png`);
    });
  });
}

test.describe("Up in the empty field on the engine", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-125: never brings Marlow's words back as the person's; brings the person's own", async ({
    page,
  }) => {
    await withMessage(page, false);
    const field = page.getByRole("textbox", { name: "Message Otto" });
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("");
    await withMessage(page);
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("Clear the old build caches first, then run the backup again.");
  });
});

test.describe("Up in the empty field on the gateway", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-125: never brings another session's message back as the person's", async ({ page }) => {
    await openFixture(page, OPEN);
    // As the gateway's history maps it: a row in the person's place, with no mark of its own,
    // which only its incoming entry says came from Marlow.
    const said = "The nightly backup on the build server failed twice this week.";
    await page.evaluate(
      ({ task, said }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state: ClawtrateState) => {
          const transcript = state.transcripts[task]!;
          const at = transcript.items.at(-1)?.timestamp ?? 0;
          const item = {
            id: "m1:0",
            role: "user" as const,
            timestamp: at,
            blocks: [{ kind: "text" as const, text: said }],
            model: null,
          };
          const from = {
            itemId: item.id,
            text: said,
            sourceSessionKey: "agent:marlow:main",
            sourceTool: "sessions_send",
            senderLabel: null,
            senderAgentId: "marlow",
            timestamp: at,
          };
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [task]: { ...transcript, items: [item], outbox: [], interSession: [from] },
            },
          };
        });
      },
      { task: TASK, said },
    );
    const field = page.getByRole("textbox", { name: "Message Otto" });
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("");
  });
});
