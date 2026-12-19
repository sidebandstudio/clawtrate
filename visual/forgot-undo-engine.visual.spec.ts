// A bot's "Forgot" row on the engine offers Undo (#3563), dark, at 1440 and at phone width. The
// transcript is the engine client's fold of a made-up record (packages/engine-client/src/fold/
// transcript.ts): one turn whose `forget` call archived an item, then the bot's reply. Undo's answer
// is the fixture's, as the engine client's `undoForgottenMemory` would give it.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const ITEM = "Likes oat milk in coffee.";
const REPLY = "I've let that go.";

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

const turn: Turn = {
  id: "turn-1",
  taskId: TASK,
  messageId: "asked",
  status: "finished",
  canSteer: false,
  stopRequested: false,
  createdAt: AT - 60_000,
  startedAt: AT - 59_000,
  endedAt: AT - 57_000,
  failureKind: null,
  failureMessage: null,
  resetsAt: null,
  stopReason: null,
  handed: true,
};

const forgot: WorkItem = {
  id: "forget",
  turnId: turn.id,
  taskId: TASK,
  kind: "tool_call",
  status: "completed",
  title: "mcp__clawtrate__forget",
  detail: `Forgot from your memory: ${ITEM}`,
  ordinal: 1,
  startedAt: AT - 58_000,
  engineTool: "forget",
  engineTitle: ITEM,
};

const held: TaskRecord = {
  sequence: 3,
  task: null,
  messages: [
    message({ id: "asked", role: "person", text: "I switched to black coffee." }),
    message({
      id: "replied",
      role: "bot",
      text: REPLY,
      turnId: turn.id,
      ordinal: 2,
      callsBefore: 1,
    }),
  ],
  turns: [turn],
  items: [forgot],
  requests: [],
  earlier: false,
  live: {},
};

/** Otto's disk task as the engine folds the record; Undo answered as `answer` says. */
async function onForgot(page: Page, answer: "put back" | "gone") {
  await openFixture(page, OPEN, "dark");
  await onEngine(page);
  const folded = transcriptOf(TASK, { ...held, task: { botId: "otto" } as TaskRecord["task"] }, AT);
  await page.evaluate(
    ({ task, folded, answer }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const fixture = clawtrateFixture as Fixture & { invoke: (c: unknown) => Promise<unknown> };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command: unknown) => {
        if ((command as { type: string }).type !== "undoForgottenMemory") return invoke(command);
        fixture.sent.push(command as never);
        if (answer === "gone") throw new Error("That memory is no longer in the archive.");
      };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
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
    { task: TASK, folded, answer },
  );
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** The run's line opened, then the Forgot row opened to its Undo. */
async function openRow(page: Page) {
  await transcript(page).getByTestId("run-line").locator(":scope > summary").click();
  const row = transcript(page).locator('[data-testid="tool-call"][data-call="forget"]');
  await expect(row.locator(":scope > summary")).toHaveAccessibleName(
    `Forgot “${ITEM}” · Clawtrate`,
  );
  await row.locator(":scope > summary").click();
  return row;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's Forgot row on the engine at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#3563: offers Undo, which puts the item back and says so", async ({ page }) => {
      await onForgot(page, "put back");
      const row = await openRow(page);
      const undo = row.getByRole("button", { name: `Undo: forgot ${ITEM}` });
      await expect(undo).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-forgot-undo-dark-${size.name}.png`);
      await undo.click();
      await expect(row.getByRole("status")).toHaveText("Put back.");
      const sent = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          (command) => command.type === "undoForgottenMemory",
        ),
      );
      expect(sent).toMatchObject([
        { type: "undoForgottenMemory", botId: "otto", turnId: "turn-1", text: ITEM },
      ]);
    });

    test("#3563: says plainly when the item is no longer in the archive", async ({ page }) => {
      await onForgot(page, "gone");
      const row = await openRow(page);
      await row.getByRole("button", { name: `Undo: forgot ${ITEM}` }).click();
      await expect(row.getByRole("status")).toHaveText("That memory is no longer in the archive.");
    });
  });
}
