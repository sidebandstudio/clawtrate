// A message to another bot on the engine, against approved baselines, dark, at 1440 and at phone
// width: Otto's `message_bot` call that started a task of Marlow's shows "Messaged Marlow", opened
// it says the conversation is in Marlow's task, its Raw is the engine's record, and "Open in Marlow"
// goes to that task. The transcript is the engine client's fold of the task's
// events (packages/engine-client/src/fold/transcript.ts), with the bots and tasks the state lists.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Task as ListedTask, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
/** The task Otto's call started for Marlow, as the engine names a task. */
const STARTED = "3c9e8a1f-5b2d-4e7a-9f61-0d4c8b2a7e15";
const STARTED_TITLE = "Free up room on the build server";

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

const event = (sequence: number, kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: START + sequence * 60_000,
  payload,
});

/** Otto's task as the engine client folds it: the person's ask, Otto's call to Marlow, its reply. */
function folded(state: ClawtrateState): Transcript {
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
    event(1, "message.sent", {
      messageId: "m1",
      role: "person",
      text: "The nightly backup on the build server keeps failing. Ask Marlow to clear room on it.",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event(2, "turn.began", { turnId: "u1", canSteer: false }),
    event(3, "item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "tool_call",
      status: "completed",
      title: "clawtrate: message_bot",
      engineTool: "message_bot",
      detail: "Marlow: Cleared 41 GB of old build caches.",
      startedTaskId: STARTED,
    }),
    event(4, "bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "I asked Marlow to clear old build caches on the build server. It works on that in its own task.",
      status: "whole",
      ordinal: 2,
    }),
    event(5, "turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return transcriptOf(TASK, record, NOW.getTime(), undefined, state.bots, state.tasksByBot);
}

/** `commands`: with "Show commands" on, so each card offers its Raw. */
async function withMessage(page: Page, commands = false) {
  await openFixture(page, commands ? `${OPEN}&commands=show` : OPEN);
  await onEngine(page);
  const listed: ListedTask = {
    key: STARTED,
    botId: "marlow",
    sessionId: STARTED,
    title: STARTED_TITLE,
    preview: null,
    updatedAt: START + 3 * 60_000,
    status: "running",
    unread: false,
  };
  // Marlow's new task in the list, then Otto's task folded with that list.
  const state = await page.evaluate((listed) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state: ClawtrateState) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        marlow: [listed, ...(state.tasksByBot.marlow ?? [])],
      },
    }));
    return clawtrateFixture.getState();
  }, listed);
  await page.evaluate(
    ({ task, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [task]: transcript },
      }));
    },
    { task: TASK, transcript: folded(state) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message to another bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-119: Messaged Marlow in Otto's chat", async ({ page }) => {
      await withMessage(page);
      const card = page.getByTestId("messaged-card");
      await expect(card).toHaveCount(1);
      await expect(card.locator("summary")).toContainText("Messaged");
      await expect(card.locator("summary")).toContainText("Marlow");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-messaged-bot-dark-${size.name}.png`);
    });

    test("F-119: the opened card, then its Raw", async ({ page }) => {
      await withMessage(page, true);
      const card = page.getByTestId("messaged-card");
      await expect(card.locator("summary")).toHaveAttribute("aria-label", "Messaged Marlow. Sent.");
      await card.locator("summary").click();
      await expect(card).toContainText("The conversation is in Marlow's task.");
      await expect(card).not.toContainText("No reply yet");
      await expect(
        card.getByRole("button", { name: "Open this message in Marlow's task" }),
      ).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(card).toHaveScreenshot(`engine-messaged-bot-open-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Raw" }).click();
      await expect(card).toContainText("clawtrate: message_bot");
      await expect(card).toContainText("Cleared 41 GB of old build caches.");
      await expect(card).not.toContainText("sessions_send");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(card).toHaveScreenshot(`engine-messaged-bot-raw-dark-${size.name}.png`);
    });
  });
}

test.describe("Open in Marlow on the engine", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-124: goes to the task Otto's call started", async ({ page }) => {
    await withMessage(page);
    const card = page.getByTestId("messaged-card");
    await card.locator("summary").click();
    await card.getByRole("button", { name: "Open this message in Marlow's task" }).click();
    await expect(page.getByRole("heading", { name: STARTED_TITLE })).toBeVisible();
  });
});
