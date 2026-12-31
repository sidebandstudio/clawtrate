// The live row with messages queued behind the running turn on the engine, against approved
// baselines, dark, at 1440 and at phone width: the person's turn running with a routine's message
// and Pip's queued behind it, Otto's first reply already sent; then the routine's turn running with
// Pip's still queued; then the bot waiting while the person uses its Mac. The turn's reply and its live row stay together under its message, above what
// is queued, though the engine numbers the reply after the queued messages. The transcript is the engine client's fold of
// the task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
const ASKED = "Clear the old logs on the media box first.";
const ROUTINE = "Check the free space on every disk and say which ones are under 20%.";
const FROM_PIP = "When the disks are clear, start the nightly backup again.";
const REPLY = "Cleared 9 GB of old logs on the media box. Checking the other machines next.";

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Disk cleanup",
  status: "running",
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
const sent = (n: number, text: string, from: Record<string, unknown> = {}) =>
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text,
    ordinal: n,
    startsTurn: `u${n}`,
    ...from,
  });

/**
 * Otto's task as the engine client folds it: the person's message running, the routine's and
 * Pip's queued behind it, and Otto's first reply to the person; with `routineStarted`, the
 * person's turn ended and the routine's running.
 */
function folded(routineStarted: boolean): Transcript {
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
    sent(1, ASKED),
    event("turn.began", { turnId: "u1", canSteer: false }),
    sent(2, ROUTINE, { checkInId: "daily-disks" }),
    sent(3, FROM_PIP, { fromBot: "pip" }),
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: REPLY,
      status: "whole",
      ordinal: 4,
    }),
    ...(routineStarted
      ? [
          event("turn.ended", { turnId: "u1", status: "finished" }),
          event("turn.began", { turnId: "u2", canSteer: false }),
        ]
      : []),
  ]);
  return transcriptOf(TASK, record, NOW.getTime(), undefined, [
    { id: "otto", name: "Otto" },
    { id: "pip", name: "Pip" },
  ]);
}

async function withQueued(page: Page, routineStarted: boolean) {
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
    { task: TASK, transcript: folded(routineStarted) },
  );
}

/** What the engine's row of the task says while the bot waits: for the person at its Mac, or because
 * someone took control of it. */
const macWait = (page: Page, says: "personAtMac" | "macWaits" | null) =>
  page.evaluate(
    ({ id, says }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map(({ personAtMac: _, macWaits: _waits, ...task }) =>
            task.key === id && says ? { ...task, [says]: true as const } : task,
          ),
        },
      }));
    },
    { id: TASK, says },
  );

/** Where each of `texts` first is in the transcript, in document order; -1 where it isn't. */
const places = (page: Page, texts: string[]) =>
  page.evaluate((texts) => {
    const transcript = document.querySelector('[data-testid="transcript"]')!;
    const all = [...transcript.querySelectorAll("*")];
    return texts.map((text) =>
      text === "Thinking"
        ? all.findIndex((each) => each.getAttribute("aria-label") === "Otto, thinking.")
        : all.findIndex((each) => each.children.length === 0 && each.textContent?.includes(text)),
    );
  }, texts);
const sorted = (at: number[]) => at.every((each, i) => each >= 0 && (i === 0 || at[i - 1]! < each));

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The live row with messages queued behind it on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("Otto's reply and live row end the person's turn, above the queued messages", async ({
      page,
    }) => {
      await withQueued(page, false);
      const rows = page.getByTestId("received-card");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toHaveAttribute("data-state", "queued");
      await expect(rows.nth(1)).toHaveAttribute("data-state", "queued");
      await expect(page.getByLabel("Otto, thinking.")).toBeVisible();
      await expect(page.getByText(REPLY)).toHaveCount(1);
      expect(sorted(await places(page, [ASKED, REPLY, "Thinking", ROUTINE, FROM_PIP]))).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-queued-dark-${size.name}.png`);
    });

    test("the live row moves under the routine's message once it starts; the reply stays", async ({
      page,
    }) => {
      await withQueued(page, true);
      const rows = page.getByTestId("received-card");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toHaveAttribute("data-state", "working");
      await expect(rows.nth(1)).toHaveAttribute("data-state", "queued");
      await expect(page.getByLabel("Otto, thinking.")).toBeVisible();
      await expect(page.getByText(REPLY, { exact: true })).toHaveCount(1);
      expect(sorted(await places(page, [ASKED, REPLY, ROUTINE, "Thinking", FROM_PIP]))).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-next-dark-${size.name}.png`);
    });

    test("#4626: while the person uses the Mac the live row says the bot waits for them, then goes back", async ({
      page,
    }) => {
      await withQueued(page, false);
      await macWait(page, "personAtMac");
      const phrase = page.getByTestId("status-phrase");
      await expect(phrase).toHaveText("Waiting while you use the Mac");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-person-at-mac-dark-${size.name}.png`);
      await macWait(page, null);
      await expect(phrase).toHaveText("Thinking");
    });

    test("#6835: while someone has control of the Mac the live row says where the bot is paused, then goes back", async ({
      page,
    }) => {
      await withQueued(page, false);
      await macWait(page, "macWaits");
      const phrase = page.getByTestId("status-phrase");
      await expect(phrase).toHaveText("Paused on this Mac");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-mac-paused-dark-${size.name}.png`);
      await macWait(page, null);
      await expect(phrase).toHaveText("Thinking");
    });
  });
}
