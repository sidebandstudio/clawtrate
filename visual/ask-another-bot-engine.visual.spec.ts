// One bot asking another on the engine (#3844), against approved records, at 1440 and at phone
// width, dark and light: Otto's `message_bot` call to Marlow as one line in Otto's chat. While the
// call runs it is begun; once the task it started has the words, a receipt; once Marlow's reply came
// back, the answer under the words; refused, nothing reached Marlow; asked again, one line each. The
// transcript is the engine client's fold of the task's events
// (packages/engine-client/src/fold/transcript.ts), with the bots and tasks the state lists.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Task as ListedTask, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
/** The task Otto's call started for Marlow, as the engine names a task. */
const STARTED = "7b1d3e52-9a4c-4f08-b6e2-5c0a9d8f1e37";
const REQUEST = "Which disks on the build server are nearly full?";
const ANSWER = "Disk 2 is at 94%. The other three have room.";
const REFUSED = "You can't message Marlow.";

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

type Step = [kind: string, payload: Record<string, unknown>];

const ask: Step = [
  "message.sent",
  {
    messageId: "m1",
    role: "person",
    text: "The nightly backup keeps failing. Ask Marlow which disks are nearly full.",
    ordinal: 1,
    startsTurn: "u1",
  },
];
const began: Step = ["turn.began", { turnId: "u1", canSteer: false }];
const call = (status: string, more: Record<string, unknown>, itemId = "i1"): Step => [
  "item.changed",
  {
    turnId: "u1",
    itemId,
    kind: "tool_call",
    status,
    title: "clawtrate: message_bot",
    engineTool: "message_bot",
    detail: null,
    ...more,
  },
];
const running = call("running", { asked: REQUEST, askedBot: "Marlow" });
const delivered = call("completed", { asked: REQUEST, startedTaskId: STARTED });
const refused = call("failed", { asked: REQUEST, askedBot: "Marlow", detail: REFUSED });
const said = (text: string, ordinal: number): Step => [
  "bot.message",
  { messageId: `b${ordinal}`, turnId: "u1", text, status: "whole", ordinal },
];
const ended: Step = ["turn.ended", { turnId: "u1", status: "finished" }];
const replied = (ordinal: number): Step => [
  "message.sent",
  {
    messageId: "r1",
    role: "person",
    text: ANSWER,
    ordinal,
    fromBot: "marlow",
    fromTask: STARTED,
  },
];

/** Each state of the line, as the events that make it. */
const STATES: Record<string, Step[]> = {
  asking: [ask, began, running],
  delivered: [ask, began, delivered, said("I asked Marlow. Its answer comes back here.", 2), ended],
  answered: [
    ask,
    began,
    delivered,
    said("I asked Marlow. Its answer comes back here.", 2),
    ended,
    replied(3),
  ],
  unavailable: [ask, began, refused, said("Marlow can't take my message right now.", 2), ended],
  retried: [
    ask,
    began,
    refused,
    call("completed", { asked: REQUEST, startedTaskId: STARTED }, "i2"),
    said("Marlow couldn't be reached at first. I asked again.", 2),
    ended,
    replied(3),
  ],
};

function folded(state: ClawtrateState, steps: Step[]): Transcript {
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
  const events = steps.map(([kind, payload], index): StoredEvent => ({
    sequence: index + 1,
    eventId: `e${index + 1}`,
    commandId: `c${index + 1}`,
    taskId: TASK,
    kind,
    occurredAt: START + (index + 1) * 60_000,
    payload,
  }));
  return transcriptOf(
    TASK,
    applyEvents(empty, events),
    NOW.getTime(),
    undefined,
    state.bots,
    state.tasksByBot,
  );
}

async function withState(page: Page, name: string, theme: Theme) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  const listed: ListedTask = {
    key: STARTED,
    botId: "marlow",
    sessionId: STARTED,
    title: "Nearly full disks",
    preview: null,
    updatedAt: START + 3 * 60_000,
    status: "idle",
    unread: false,
  };
  const state = await page.evaluate((listed) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state: ClawtrateState) => ({
      ...state,
      tasksByBot: { ...state.tasksByBot, marlow: [listed, ...(state.tasksByBot.marlow ?? [])] },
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
    { task: TASK, transcript: folded(state, STATES[name]!) },
  );
}

const lines = (page: Page) => page.getByTestId("messaged-card");

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`Asking another bot on the engine, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const shot = (page: Page, state: string) =>
        expect(page.getByTestId("transcript")).toHaveScreenshot(
          `ask-bot-${state}-${theme}-${size.name}.png`,
        );

      test(`#3844: asking, ${theme}`, async ({ page }) => {
        await withState(page, "asking", theme);
        const summary = lines(page).locator("summary");
        await expect(summary).toHaveAttribute(
          "aria-label",
          `Messaging Marlow: ${REQUEST} Call started.`,
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "asking");
      });

      test(`#3844: delivered, a receipt, folded and opened, ${theme}`, async ({ page }) => {
        await withState(page, "delivered", theme);
        const line = lines(page);
        await expect(line.locator("summary")).toHaveAttribute(
          "aria-label",
          `Messaged Marlow: ${REQUEST} Sent.`,
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "waiting");
        await line.locator("summary").click();
        await expect(line).toContainText("Received. No reply yet.");
        await expect(line).not.toContainText(ANSWER);
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "delivered");
      });

      test(`#3844: answered, folded and opened, ${theme}`, async ({ page }) => {
        await withState(page, "answered", theme);
        const line = lines(page);
        await expect(line.locator("summary")).toHaveAttribute(
          "aria-label",
          `Messaged Marlow: ${REQUEST} Replied.`,
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "answered");
        await line.locator("summary").click();
        await expect(line.locator(".exchange-text")).toHaveText([REQUEST, ANSWER]);
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "answered-open");
      });

      test(`#3844: unavailable, opened, ${theme}`, async ({ page }) => {
        await withState(page, "unavailable", theme);
        const line = lines(page);
        await expect(line.locator("summary")).toHaveAttribute(
          "aria-label",
          `Messaged Marlow: ${REQUEST} Not sent.`,
        );
        await line.locator("summary").click();
        await expect(line).toContainText("Nothing reached Marlow.");
        await expect(line).not.toContainText(REFUSED);
        await expect(line.locator(":scope > summary .state")).toHaveAttribute("data-tone", "warn");
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "unavailable");
      });

      test(`#3844: asked again, one line each, ${theme}`, async ({ page }) => {
        await withState(page, "retried", theme);
        await expect(lines(page)).toHaveCount(2);
        await expect(lines(page).first().locator("summary")).toHaveAttribute(
          "aria-label",
          `Messaged Marlow: ${REQUEST} Not sent.`,
        );
        await expect(lines(page).nth(1).locator("summary")).toHaveAttribute(
          "aria-label",
          `Messaged Marlow: ${REQUEST} Replied.`,
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await shot(page, "retried");
      });
    });
  }
}
