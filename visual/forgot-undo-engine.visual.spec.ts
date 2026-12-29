// A bot's "Forgot" line on the engine offers Undo (#3563), a line of its own while Show commands is
// off and the run's row while it is on (#3888), dark, at 1440 and at phone width. The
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

/**
 * Otto's disk task as the engine folds the record; Undo answered as `answer` says, with Show
 * commands as `commands` says.
 */
async function onForgot(page: Page, answer: "put back" | "gone" | "changed", commands = "") {
  await openFixture(page, `${OPEN}${commands}`, "dark");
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
        if (answer === "changed") throw new Error("This file changed since it was read.");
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

/** With Show commands off, the Forgot line of its own, the run's only line, opened to its Undo. */
async function openRow(page: Page) {
  await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
  const row = transcript(page).getByTestId("memory-line");
  await expect(row).toHaveCount(1);
  await expect(row.locator(":scope > summary")).toHaveAccessibleName(`Forgot “${ITEM}”`);
  await row.locator(":scope > summary").click();
  return row;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's Forgot row on the engine at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#3563 #3888: with Show commands off, a Forgot line of its own offers Undo, which puts the item back and says so", async ({
      page,
    }) => {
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
        {
          type: "undoForgottenMemory",
          botId: "otto",
          turnId: "turn-1",
          itemId: forgot.id,
          text: ITEM,
        },
      ]);
    });

    test("#3563: says plainly when the item is no longer in the archive", async ({ page }) => {
      await onForgot(page, "gone");
      const row = await openRow(page);
      await row.getByRole("button", { name: `Undo: forgot ${ITEM}` }).click();
      await expect(row.getByRole("status")).toHaveText("That memory is no longer in the archive.");
    });

    test("#6429: when the note's place is lost the Forgot row says the file changed", async ({
      page,
    }) => {
      await onForgot(page, "changed");
      const row = await openRow(page);
      await row.getByRole("button", { name: `Undo: forgot ${ITEM}` }).click();
      await expect(row.getByRole("status")).toHaveText("This file changed since it was read.");
    });

    test("#3888: with Show commands on, the Forgot row shows once, in the run's line, with its Undo", async ({
      page,
    }) => {
      await onForgot(page, "put back", "&commands=show");
      await transcript(page).getByTestId("run-line").locator(":scope > summary").click();
      await expect(transcript(page).getByTestId("memory-line")).toHaveCount(0);
      const row = transcript(page).locator('[data-call="forget"]');
      await expect(row).toHaveCount(1);
      await expect(row.locator(":scope > summary")).toHaveAccessibleName(
        `Forgot “${ITEM}” · Clawtrate`,
      );
      await row.locator(":scope > summary").click();
      await expect(
        transcript(page).getByRole("button", { name: `Undo: forgot ${ITEM}` }),
      ).toHaveCount(1);
    });
  });
}
