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

const ASK = "Clear the old build caches so tonight's backup can run.";
const LATER = "Check a different disk.";
const OPEN_MESSAGE = "Open this message in Marlow's task";
type Delivery = "legacy" | "open" | "gone" | "refused";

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
function folded(state: ClawtrateState, delivery: Delivery): Transcript {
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
      status: delivery === "refused" ? "failed" : "completed",
      title: "clawtrate: message_bot",
      engineTool: "message_bot",
      ...(delivery === "legacy"
        ? { detail: "Marlow: Cleared 41 GB of old build caches.", startedTaskId: STARTED }
        : delivery === "refused"
          ? { asked: ASK, askedBot: "Marlow", engineRefused: true }
          : {
              asked: ASK,
              startedTaskId: STARTED,
              startedTurnId: "first",
              messagedBotId: "marlow",
              targetState: delivery,
            }),
    }),
    event(4, "bot.message", {
      messageId: "b1",
      turnId: "u1",
      text:
        delivery === "refused"
          ? "I couldn't reach Marlow."
          : "I asked Marlow to clear old build caches on the build server. It works on that in its own task.",
      status: "whole",
      ordinal: 2,
    }),
    event(5, "turn.ended", { turnId: "u1", status: "finished" }),
  ]);
  return transcriptOf(TASK, record, NOW.getTime(), undefined, state.bots, state.tasksByBot);
}

/** The message arrived on the first run. A different message is now keeping Marlow busy. */
function received(): Transcript {
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: STARTED,
    sequence: 0,
    task: {
      ...task,
      id: STARTED,
      botId: "marlow",
      title: STARTED_TITLE,
      startedBy: { botId: "otto", taskId: TASK, depth: 1 },
    },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const events = [
    event(1, "message.sent", {
      messageId: "a",
      role: "person",
      text: ASK,
      ordinal: 1,
      startsTurn: "first",
      fromBot: "otto",
    }),
    event(2, "turn.began", { turnId: "first", canSteer: false }),
    event(3, "turn.ended", { turnId: "first", status: "finished" }),
    event(4, "message.sent", {
      messageId: "b",
      role: "person",
      text: LATER,
      ordinal: 2,
      startsTurn: "later",
      fromBot: "pip",
    }),
    event(5, "turn.began", { turnId: "later", canSteer: false }),
  ].map((each) => ({ ...each, taskId: STARTED }));
  return transcriptOf(STARTED, applyEvents(empty, events), NOW.getTime(), undefined, [
    { id: "otto", name: "Otto" },
    { id: "pip", name: "Pip" },
  ]);
}

/** `commands`: with "Show commands" on, so each card offers its Raw. */
async function withMessage(page: Page, commands = false, delivery: Delivery = "legacy") {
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
    { task: TASK, transcript: folded(state, delivery) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message to another bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6458: Return on the folded Sent action opens the exact message and both ways back restore Otto's draft", async ({
      page,
    }) => {
      await withMessage(page, false, "open");
      const card = page.getByTestId("messaged-card");
      const summary = card.locator(":scope > summary");
      const open = page.getByRole("button", { name: OPEN_MESSAGE });
      const draft = page.getByRole("textbox", { name: "Message Otto" });
      await draft.fill("Keep the latest cache.");
      await settle(page);
      await expect(summary).toHaveAttribute("aria-label", `Messaged Marlow: ${ASK} Sent.`);
      await expect(card).not.toHaveAttribute("open", "");
      await expect(summary.locator("button")).toHaveCount(0);
      await expect(open).toHaveText("Open in Marlow");
      await expect(open).toBeInViewport({ ratio: 1 });
      for (const part of [summary.locator(".peer-line-who"), summary.locator(".state"), open]) {
        expect(await part.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(false);
      }
      if (!size.phone) {
        for (const control of [summary, open]) {
          const fill = await control.evaluate((node) => getComputedStyle(node).backgroundColor);
          await control.hover();
          await expect(control).not.toHaveCSS("background-color", fill);
        }
      }
      expect(
        await page.evaluate((key) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: Fixture & { holds(key: string): number };
          };
          return {
            holds: clawtrateFixture.holds(key),
            reads: clawtrateFixture.sent.filter((c) => c.type === "readExchange"),
          };
        }, STARTED),
      ).toEqual({ holds: 0, reads: [] });
      // Even with the other task cached, its later run is not the state of this send.
      await page.evaluate(
        ({ key, transcript }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            transcripts: { ...state.transcripts, [key]: transcript },
          }));
        },
        { key: STARTED, transcript: received() },
      );
      await expect(card).toHaveAttribute("data-state", "sent");
      await expect(card).not.toContainText(LATER);
      for (const back of ["button", "history"]) {
        await summary.focus();
        await page.keyboard.press("Tab");
        await expect(open).toBeFocused();
        await expect(open).toHaveCSS("outline-style", "solid");
        await page.keyboard.press("Enter");
        const arrival = page.getByTestId("received-card").filter({ hasText: ASK });
        await expect(arrival.locator("summary")).toBeFocused();
        await expect(arrival).toHaveAttribute("open", "");
        await expect(page.getByTestId("received-card").filter({ hasText: LATER })).toHaveAttribute(
          "data-state",
          "working",
        );
        if (back === "button")
          await arrival.getByRole("button", { name: "Open this message in Otto's task" }).click();
        else await page.keyboard.press("ControlOrMeta+BracketLeft");
        await expect(draft).toHaveValue("Keep the latest cache.");
        await expect(card).toHaveAttribute("open", "");
        await expect(card.getByRole("button", { name: OPEN_MESSAGE })).toBeFocused();
        await expect(open).toHaveCount(1);
        await summary.press("Space");
        await expect(card).not.toHaveAttribute("open", "");
      }
    });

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

  test("#6458: a task alone, an unavailable task and a refused message offer no folded shortcut", async ({
    page,
  }) => {
    for (const delivery of ["legacy", "gone", "refused"] as const) {
      await withMessage(page, false, delivery);
      const card = page.getByTestId("messaged-card");
      await expect(card.locator("summary")).toContainText(
        delivery === "refused" ? "Couldn't message" : "Sent",
      );
      await expect(page.getByRole("button", { name: OPEN_MESSAGE })).toHaveCount(0);
    }
  });

  test("F-124: goes to the task Otto's call started", async ({ page }) => {
    await withMessage(page);
    const card = page.getByTestId("messaged-card");
    await card.locator("summary").click();
    await card.getByRole("button", { name: "Open this message in Marlow's task" }).click();
    await expect(page.getByRole("heading", { name: STARTED_TITLE })).toBeVisible();
  });
});
