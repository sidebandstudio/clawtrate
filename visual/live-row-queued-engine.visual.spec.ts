// The live row with messages queued behind the running turn on the engine, against approved
// baselines, dark, at 1440 and at phone width: the person's turn running with a routine's message
// and Pip's queued behind it, then the routine's turn running with Pip's still queued. The live row
// ends the turn it belongs to, above what is queued. The transcript is the engine client's fold of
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
 * Pip's queued behind it; with `routineStarted`, the person's turn ended and the routine's running.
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

/** Whether the live row comes before `row` in the page. */
const above = (page: Page, row: string) =>
  page.evaluate((text) => {
    const live = document.querySelector('[aria-label="Otto, thinking."]');
    const queued = [...document.querySelectorAll('[data-testid="received-card"]')].find((each) =>
      each.textContent?.includes(text),
    );
    if (!live || !queued) return null;
    return (live.compareDocumentPosition(queued) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }, row);

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The live row with messages queued behind it on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("ends the person's running turn, above the routine's and Pip's queued messages", async ({
      page,
    }) => {
      await withQueued(page, false);
      const rows = page.getByTestId("received-card");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toHaveAttribute("data-state", "queued");
      await expect(rows.nth(1)).toHaveAttribute("data-state", "queued");
      await expect(page.getByLabel("Otto, thinking.")).toBeVisible();
      expect(await above(page, ROUTINE)).toBe(true);
      expect(await above(page, FROM_PIP)).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-queued-dark-${size.name}.png`);
    });

    test("moves under the routine's message once its turn starts, above Pip's", async ({
      page,
    }) => {
      await withQueued(page, true);
      const rows = page.getByTestId("received-card");
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0)).toHaveAttribute("data-state", "working");
      await expect(rows.nth(1)).toHaveAttribute("data-state", "queued");
      await expect(page.getByLabel("Otto, thinking.")).toBeVisible();
      expect(await above(page, ROUTINE)).toBe(false);
      expect(await above(page, FROM_PIP)).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-live-row-next-dark-${size.name}.png`);
    });
  });
}
