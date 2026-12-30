// The files a message to another bot carries, on the engine, against approved records, dark, at 1440
// and at phone width (#4325): Otto's card that asks before it sends three files to Marlow, the
// Messaged card once they went, and the card of a message that wasn't sent. The transcript is the
// engine client's fold of the task's events, with the bots and tasks the state lists.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AskedFile, StoredEvent } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 20 * 60_000;
const STARTED = "3c9e8a1f-5b2d-4e7a-9f61-0d4c8b2a7e15";
const WORDS = "Check these figures against last quarter's before I send them on.";
const FILES: AskedFile[] = [
  { name: "Q3 revenue report.pdf", size: 2_411_724, type: "application/pdf" },
  { name: "Revenue by region.xlsx", size: 48_640, type: "application/octet-stream" },
  { name: "Notes for the board.docx", size: 21_504, type: "application/octet-stream" },
];
const SENT = FILES.map((file, index) => ({ ...file, id: `f${index + 1}` }));

/** Longer than the card's first words, so the card has it whole below them. */
const LONG =
  `${WORDS} Compare every region with the same months of last year, and tell me which ones moved ` +
  "by more than a tenth.\n\nLeave the board notes as they are. I only want your view on them.";

type Scene = "key" | "asks" | "goes" | "sent" | "refused";

function folded(scene: Scene): Transcript {
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>): StoredEvent => {
    sequence += 1;
    return {
      sequence,
      eventId: `e${sequence}`,
      commandId: `c${sequence}`,
      taskId: TASK,
      kind,
      occurredAt: START + sequence * 60_000,
      payload,
    };
  };
  const call = (status: string, more: Record<string, unknown>) =>
    event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "tool_call",
      status,
      title: "clawtrate: message_bot",
      engineTool: "message_bot",
      asked: WORDS,
      ...more,
    });
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task: {
      id: TASK,
      botId: "otto",
      title: "Quarterly report",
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
    },
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const named = FILES.map(({ name }) => ({ name }));
  const after: Record<Scene, () => StoredEvent[]> = {
    key: () => [
      call("running", { askedBot: "Marlow" }),
      event("request.changed", {
        turnId: "u1",
        requestId: "r1",
        kind: "approval",
        ownerOnly: true,
        prompt:
          "Send this file to Marlow?\nEveryone on the team can open it there.\nIt looks like a key or sign-in.",
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: "open",
        itemId: "i1",
        files: [{ name: "harbour.key", size: 1740 }],
      }),
    ],
    asks: () => [
      call("running", { askedBot: "Marlow", askedFiles: named }),
      event("request.changed", {
        turnId: "u1",
        requestId: "r1",
        kind: "approval",
        prompt: `Message Marlow with 3 files: ${WORDS}`,
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Don't allow" },
        ],
        status: "open",
        itemId: "i1",
        files: FILES.map(({ name, size }) => ({ name, size })),
      }),
    ],
    goes: () => [
      call("running", { askedBot: "Marlow", askedFiles: named.slice(0, 1) }),
      event("request.changed", {
        turnId: "u1",
        requestId: "r1",
        kind: "approval",
        prompt: `Message Marlow with 1 file and part of the conversation so far: ${WORDS} Compare…`,
        text: LONG,
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: "open",
        itemId: "i1",
        files: FILES.slice(0, 1).map(({ name, size }) => ({ name, size })),
        toBot: { chat: { messages: 12, part: true } },
      }),
    ],
    sent: () => [
      call("completed", { detail: "Sent.", startedTaskId: STARTED, askedFiles: SENT }),
      event("bot.message", {
        messageId: "b1",
        turnId: "u1",
        text: "Marlow has the report, the figures by region and the board notes.",
        status: "whole",
        ordinal: 2,
      }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ],
    refused: () => [
      call("failed", {
        askedBot: "Marlow",
        askedFiles: named,
        engineRefused: true,
        refusedFiles: { why: "changed", name: "Revenue by region.xlsx" },
        detail:
          "Revenue by region.xlsx changed after the person was asked, so their yes doesn't cover it. Ask again if it should still go. Nothing was sent.",
      }),
      event("bot.message", {
        messageId: "b1",
        turnId: "u1",
        text: "Revenue by region.xlsx changed while I waited for you, so nothing went. Shall I ask again?",
        status: "whole",
        ordinal: 2,
      }),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    ],
  };
  const events = [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Have Marlow check the quarterly report before it goes to the board.",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ...after[scene](),
  ];
  const bots = [
    { id: "otto", name: "Otto" },
    { id: "marlow", name: "Marlow" },
  ];
  const tasks = { marlow: [{ key: STARTED }] };
  return transcriptOf(TASK, applyEvents(empty, events), NOW.getTime(), undefined, bots, tasks);
}

async function show(page: Page, scene: Scene) {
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
    { task: TASK, transcript: folded(scene) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The files of a message to another bot at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5965: the owner sees the name of the key file and who can open it", async ({ page }) => {
      await show(page, "key");
      const card = page.getByTestId("approval-card");
      await expect(card).toContainText("Send this file to Marlow?");
      await expect(card.getByRole("listitem")).toContainText("harbour.key");
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-key-review-dark-${size.name}.png`);
    });

    test("#4325: the card that asks lists the three files by name and size", async ({ page }) => {
      await show(page, "asks");
      const files = page.getByTestId("approval-card").getByRole("list", { name: "Files" });
      await expect(files.getByRole("listitem")).toHaveText([
        "Q3 revenue report.pdf2.3 MB",
        "Revenue by region.xlsx48 KB",
        "Notes for the board.docx21 KB",
      ]);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-message-files-asks-dark-${size.name}.png`);
    });

    test("#6674: the card that asks lists all that goes: the whole message, its file and how much of the conversation", async ({
      page,
    }) => {
      await show(page, "goes");
      const card = page.getByTestId("approval-card");
      await expect(card.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText([
        "Q3 revenue report.pdf2.3 MB",
      ]);
      await expect(
        card.getByRole("list", { name: "From this chat" }).getByRole("listitem"),
      ).toHaveText(["Part of the conversation so farnewest 12 messages"]);
      await expect(card.getByText("I only want your view on them.")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(card).toHaveScreenshot(`engine-message-goes-dark-${size.name}.png`);
    });

    test("#4325: the Messaged card lists the files under the message, each to open and save", async ({
      page,
    }) => {
      await show(page, "sent");
      const card = page.getByTestId("messaged-card");
      await card.locator(":scope > summary").click();
      await expect(card.getByRole("button", { name: /Open in the Work pane/ })).toHaveCount(3);
      await expect(card.getByRole("button", { name: /^Save / })).toHaveCount(3);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-message-files-sent-dark-${size.name}.png`);
    });

    test("#4325: a message that wasn't sent names its files and says which one stopped it", async ({
      page,
    }) => {
      await show(page, "refused");
      const card = page.getByTestId("messaged-card");
      await card.locator(":scope > summary").click();
      await expect(card).toContainText(
        "Revenue by region.xlsx changed after you were asked, so nothing was sent.",
      );
      await expect(card.getByRole("button", { name: /^Save / })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-message-files-refused-dark-${size.name}.png`);
    });
  });
}
