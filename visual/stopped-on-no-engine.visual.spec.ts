// A bot on OpenCode asks to run a command and the person says no, on the engine (#6832): the card
// waiting, the bot's answer after the no, and the line under a run that ended on it, at 1440 and at
// phone width. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest, Message } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const LINE = "You didn't allow this, so Otto stopped. Tell Otto what to do instead.";
const TEAM = "This wasn't allowed, so Otto stopped. Tell Otto what to do instead.";
const ANSWER = "I can't see how full the disk is without that. What does Finder say?";
const REFUSED = { status: "answered", answer: { optionId: "decline" }, answeredAt: AT - 40_000 };

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  taskId: TASK,
  status: "whole",
  turnId: null,
  fromBot: null,
  commandId: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  createdAt: AT - 60_000,
  ordinal: 1,
  ...fields,
});

/** Otto's record of the run that asks, its card as `card` says, with what Otto said after it. */
function record(card: Partial<AgentRequest>, answer?: string): TaskRecord {
  const waits = card.status === undefined;
  const said = { role: "bot", turnId: "turn-1", ordinal: 2, createdAt: AT - 35_000 } as const;
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [
      message({ id: "asked", role: "person", text: "How full is the disk?" }),
      ...(answer === undefined ? [] : [message({ id: "answer", text: answer, ...said })]),
    ],
    turns: [
      {
        id: "turn-1",
        taskId: TASK,
        messageId: "asked",
        status: waits ? "running" : "finished",
        canSteer: false,
        stopRequested: false,
        createdAt: AT - 60_000,
        startedAt: AT - 59_000,
        endedAt: waits ? null : AT - 30_000,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [
      {
        id: "step-1",
        turnId: "turn-1",
        taskId: TASK,
        kind: "command",
        status: waits ? "running" : "failed",
        title: "bash",
        detail: null,
        ordinal: 1,
      },
    ],
    requests: [
      {
        id: "acp:1",
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        prompt: "df -h",
        action: { kind: "command", command: "df -h" },
        options: [
          { id: "allow_once", label: "Allow once" },
          { id: "decline", label: "Don't allow" },
        ],
        status: "open",
        answer: null,
        createdAt: AT - 50_000,
        itemId: "step-1",
        ...card,
      },
    ],
    earlier: false,
    live: {},
  };
}

async function show(page: Page, held: TaskRecord) {
  await openFixture(page, OPEN, "dark");
  await onEngine(page);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: { ...state.connection, canApprove: true },
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, held, AT) },
  );
  return page.getByTestId("transcript");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A no to a bot on OpenCode, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6832: the card and the line above the message box ask for approval", async ({
      page,
    }) => {
      const card = (await show(page, record({}))).getByTestId("approval-card");
      await expect(card.getByRole("heading")).toHaveText("Otto wants to run a command");
      await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: "Don't allow" })).toBeVisible();
      await expect(page.getByTestId("needs-you")).toContainText("Otto wants to run a command");
      await expect(page.getByText("asked you a question")).toHaveCount(0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`stopped-on-no-waiting-${size.name}.png`);
    });

    test("#6832: the bot's answer after the no shows, with no line that it stopped", async ({
      page,
    }) => {
      const chat = await show(page, record(REFUSED, ANSWER));
      await expect(chat.getByText(ANSWER)).toBeVisible();
      await expect(chat.getByTestId("stopped-on-no")).toHaveCount(0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`stopped-on-no-answered-${size.name}.png`);
    });

    for (const [name, words, by] of [
      ["ended", LINE, undefined],
      ["team", TEAM, { name: "Wren" }],
    ] as const)
      test(`#6832: a run that ended on the no says so once, as plain to read as a message: ${name}`, async ({
        page,
      }) => {
        const chat = await show(page, record({ ...REFUSED, ...(by && { answeredBy: by }) }));
        const line = chat.getByTestId("stopped-on-no");
        await expect(line).toHaveText(words);
        await expect(chat.getByTestId("no-reply")).toHaveCount(0);
        const text = await line.evaluate((node) => {
          const probe = document.createElement("span");
          probe.style.color = "var(--text)";
          node.append(probe);
          const { color } = getComputedStyle(probe);
          probe.remove();
          return color;
        });
        await expect(line).toHaveCSS("color", text);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`stopped-on-no-${name}-${size.name}.png`);
      });
  });
}
