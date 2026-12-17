// A run an earlier engine stopped when it restarted, with no summary of what the restart did,
// waiting on an approval, against approved records at 1440 and at phone width, dark: one line that
// Otto stopped when Clawtrate restarted, with Try again, and the approval closed by the restart,
// Otto to ask again if it still needs to; the line an earlier engine wrote beside such a run is left
// out. A run with the summary: restart-recovery-engine.visual.spec.ts. The transcript is the engine client's fold of the
// task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { RESTARTED_LINE, type StoredEvent, type Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 30 * 60_000;

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Thumbnail cache",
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

/** Otto's turn, waiting on its approval when the engine restarted, as the engine client folds it. */
function folded() {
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
  const events = [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Clear the old thumbnails on the media disk.",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("bot.message", {
      messageId: "b1",
      turnId: "u1",
      text: "The thumbnail cache takes 18 GB. I'll clear it.",
      status: "whole",
      ordinal: 2,
    }),
    event("request.changed", {
      turnId: "u1",
      requestId: "r1",
      kind: "approval",
      prompt: "Delete /srv/media/cache/thumbs?",
      options: [
        { id: "approved", label: "Allow" },
        { id: "denied", label: "Decline" },
      ],
      status: "open",
    }),
    event("turn.ended", { turnId: "u1", status: "stopped", failureKind: "engine-restarted" }),
    // The line an earlier engine wrote beside it, which the app leaves out.
    event("message.sent", {
      messageId: "s1",
      role: "system",
      text: RESTARTED_LINE,
      status: "whole",
      ordinal: 3,
    }),
  ];
  const bots = [{ id: "otto", name: "Otto" }];
  return transcriptOf(TASK, applyEvents(empty, events), NOW.getTime(), undefined, bots, {});
}

async function onScene(page: Page) {
  await openFixture(page, OPEN, "dark");
  await onEngine(page);
  await page.evaluate(
    ({ key, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: transcript },
      }));
    },
    { key: TASK, transcript: folded() },
  );
}

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A run the engine stopped when it restarted at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-755: one line that Otto stopped when Clawtrate restarted, with Try again, and the approval it waited on closed by the restart", async ({
      page,
    }) => {
      await onScene(page);
      const transcript = page.getByTestId("transcript");
      const note = transcript.getByTestId("stop-note");
      await expect(note).toHaveCount(1);
      await expect(note.locator("p")).toHaveCount(1);
      await expect(note.locator("p b")).toHaveText("Otto stopped when Clawtrate restarted.");
      await expect(note.getByRole("button", { name: "Try again" })).toBeEnabled();
      // The line an earlier engine wrote beside it is left out.
      await expect(transcript.getByText(RESTARTED_LINE)).toHaveCount(0);
      await expect(transcript.getByText(/no local Stop/)).toHaveCount(0);
      const card = transcript.getByTestId("approval-card");
      await expect(card.locator(".tag")).toHaveText("Closed");
      await shoot(page, `restart-stop-dark-${size.name}.png`);

      await card.locator("summary").first().click();
      await expect(card).toContainText(
        "Closed when the engine restarted. Otto will ask again if it still needs to.",
      );
      await expect(card).not.toContainText("Nothing was done");
      await shoot(page, `restart-stop-approval-dark-${size.name}.png`);
    });
  });
}
