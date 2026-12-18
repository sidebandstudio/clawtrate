// One bot's message to another on the engine, both sides, against approved records at 1440 and at
// phone width, dark and light. Receiving: Otto's task that Marlow started with `message_bot` opens
// with Marlow's brief as "Message from Marlow", which opens to the brief and a link to the task it
// came from. Sending: Otto's own task, whose call Marlow answered, has Marlow's reply come back the
// same way, opening to the reply and a link to Marlow's task. Each transcript is the engine client's
// fold of the task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
/** Marlow's task: the one Otto's task was started from, or the one Marlow's reply was written in. */
const MARLOW_TASK = "agent:marlow:main";
const BRIEF =
  "The nightly backup failed twice this week. How much room is left on the build server's disks? A number per disk is enough.";
const REPLY =
  "The data disk has 18 GB left of 300 GB, and the system disk 42 GB of 120 GB. The backup needs about 25 GB.";

const base: Task = {
  id: TASK,
  botId: "otto",
  title: "Build server disks",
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

/**
 * One turn: the message that starts it, with `asks` the bot's `message_bot` call that started
 * Marlow's task without waiting, and the bot's whole reply.
 */
const turn = (
  n: number,
  text: string,
  reply: string,
  from: Record<string, unknown>,
  asks = false,
) => [
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text,
    ordinal: n * 2 - 1,
    startsTurn: `u${n}`,
    ...from,
  }),
  event("turn.began", { turnId: `u${n}`, canSteer: false }),
  ...(asks
    ? [
        event("item.changed", {
          turnId: `u${n}`,
          itemId: `ask${n}`,
          kind: "tool_call",
          status: "completed",
          title: "clawtrate: message_bot",
          engineTool: "message_bot",
          detail: `Started task ${MARLOW_TASK} of Marlow.`,
          startedTaskId: MARLOW_TASK,
          startedTurnId: "marlow-u1",
          messagedBotId: "marlow",
          targetState: "open",
        }),
      ]
    : []),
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
 * Otto's task as the engine client folds it. `brief`: one Marlow started, opening with Marlow's
 * brief. `reply`: Otto's own, where it asked Marlow, with Marlow's reply come back, naming the task
 * of Marlow's it was written in. `late`: Otto's own, where it asked Marlow and waited, its wait
 * ending first, with Marlow's reply come back later with no turn of its own (the call's own line
 * is left out: its state is another scene's).
 */
function folded(side: "brief" | "reply" | "late" | "asked"): Transcript {
  // The same times in every scene, whichever ran before it in this worker.
  sequence = 0;
  const task: Task =
    side === "brief"
      ? { ...base, startedBy: { botId: "marlow", taskId: MARLOW_TASK, depth: 1 } }
      : base;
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
  // Made only for its own scene: each event made moves the times of those after it.
  const lateEvents = () => [
    ...turn(
      1,
      "Ask Marlow how full the build server's disks are, and wait for the answer.",
      "Marlow hasn't answered yet. Its reply comes back here when it does.",
      {},
    ),
    event("message.sent", {
      messageId: "r1",
      role: "person",
      text: REPLY,
      ordinal: 3,
      fromBot: "marlow",
      fromTask: MARLOW_TASK,
    }),
  ];
  const events =
    side === "brief"
      ? turn(1, BRIEF, REPLY, { fromBot: "marlow" })
      : side === "late"
        ? lateEvents()
        : side === "asked"
          ? turn(
              1,
              "Ask Marlow how full the build server's disks are.",
              "I asked Marlow.",
              {},
              true,
            )
          : [
              ...turn(
                1,
                "Ask Marlow how full the build server's disks are.",
                "I asked Marlow.",
                {},
                true,
              ),
              ...turn(2, REPLY, "The data disk is the tight one: 18 GB left for a 25 GB backup.", {
                fromBot: "marlow",
                fromTask: MARLOW_TASK,
              }),
            ];
  const bots = [
    { id: "otto", name: "Otto" },
    { id: "marlow", name: "Marlow" },
  ];
  const tasks = { marlow: [{ key: MARLOW_TASK }] };
  return transcriptOf(TASK, applyEvents(empty, events), NOW.getTime(), undefined, bots, tasks);
}

async function withSide(
  page: Page,
  side: "brief" | "reply" | "late" | "asked",
  theme: "dark" | "light",
  opened = true,
) {
  if (opened) {
    await openFixture(page, OPEN, theme);
    await onEngine(page);
  }
  await page.evaluate(
    ({ task, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [task]: transcript },
      }));
    },
    { task: TASK, transcript: folded(side) },
  );
}

const SCENES = [
  {
    side: "brief",
    title: "F-125: the brief that opened this task, from Marlow, with a link to Marlow's task",
    words: BRIEF,
  },
  {
    side: "reply",
    title: "F-125: Marlow's reply come back to this task, with a link to the task it came from",
    words: REPLY,
  },
] as const;

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`A bot's handoff on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-120: a reply that came after the wait ended is a Message from line, with a link to the task it came from and no run", async ({
        page,
      }) => {
        await withSide(page, "late", theme);
        const line = page.getByTestId("incoming-line");
        await expect(line).toHaveCount(1);
        await expect(page.getByTestId("received-card")).toHaveCount(0);
        const summary = line.locator(":scope > summary");
        await expect(summary).toContainText("Message from");
        await expect(summary).toContainText("Marlow");
        await expect(summary).not.toContainText(/late/i);
        await summary.click();
        await expect(line).toHaveAttribute("open", "");
        await expect(line).toContainText(REPLY);
        await expect(
          line.getByRole("button", { name: "Open this message in Marlow's task" }),
        ).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`engine-bot-handoff-late-${theme}-${size.name}.png`);
      });

      for (const scene of SCENES) {
        test(scene.title, async ({ page }) => {
          await withSide(page, scene.side, theme);
          const received = page.getByTestId("received-card");
          await expect(received).toHaveCount(1);
          const summary = received.locator(":scope > summary");
          await expect(summary).toContainText("Message from");
          await expect(summary).toContainText("Marlow");
          await summary.click();
          await expect(received).toHaveAttribute("open", "");
          await expect(received.locator(".exchange")).toContainText(scene.words);
          await expect(
            received.getByRole("button", { name: "Open this message in Marlow's task" }),
          ).toBeVisible();
          // The sender's side keeps its own line for the call, where the message was sent.
          await expect(page.getByTestId("messaged-card")).toHaveCount(
            scene.side === "reply" ? 1 : 0,
          );
          await page.mouse.move(0, 0);
          await settle(page);
          await expect(page).toHaveScreenshot(
            `engine-bot-handoff-${scene.side}-${theme}-${size.name}.png`,
          );
        });
      }

      test("the exchange opened while it waits for Marlow stays open when the reply arrives", async ({
        page,
      }) => {
        await withSide(page, "asked", theme);
        const messaged = page.getByTestId("messaged-card");
        await expect(messaged).not.toHaveAttribute("data-state", "replied");
        await messaged.locator(":scope > summary").click();
        await expect(messaged).toHaveAttribute("open", "");
        // Marlow's reply comes back into the task: the same line, still open, now Replied.
        await withSide(page, "reply", theme, false);
        await expect(messaged).toHaveAttribute("data-state", "replied");
        await expect(messaged).toHaveAttribute("open", "");
        await expect(messaged).toContainText("The conversation is in Marlow's task.");
      });

      test("F-119: the call's line says Replied once the reply came back, and opens as before", async ({
        page,
      }) => {
        await withSide(page, "reply", theme);
        const messaged = page.getByTestId("messaged-card");
        const summary = messaged.locator(":scope > summary");
        await expect(summary).toHaveAttribute("aria-label", "Messaged Marlow. Replied.");
        await expect(messaged).toHaveAttribute("data-state", "replied");
        await summary.click();
        await expect(messaged).toHaveAttribute("open", "");
        await expect(messaged).toContainText("The conversation is in Marlow's task.");
        await expect(
          messaged.getByRole("button", { name: "Open this message in Marlow's task" }),
        ).toBeVisible();
        // The reply keeps its own line below, folded.
        const received = page.getByTestId("received-card");
        await expect(received).toHaveCount(1);
        await expect(received).not.toHaveAttribute("open", "");
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`engine-bot-handoff-replied-${theme}-${size.name}.png`);
      });
    });
  }
}
