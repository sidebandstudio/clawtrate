// An action card on the engine, against approved baselines, dark, at 1440, with commands shown:
// opened where it was tapped, it is above the bot's reply while the turn runs and after it ends,
// and its Raw names the command's arguments as Readable does. The transcript is the engine client's
// fold of a made-up record (packages/engine-client/src/fold/transcript.ts), and Raw's answer is the
// engine client's own read of it (packages/engine-client/src/commands/extras.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, StepRead, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import { EXTRA_COMMANDS } from "../packages/engine-client/src/commands/extras.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const COMMAND = "cat AGENTS.md";
const OUTPUT = "# Otto\nKeep the disks under 80% full.";
const REPLY = "Your instructions say to keep the disks under 80% full.";

const AT = NOW.getTime();

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  taskId: TASK,
  status: "whole",
  turnId: null,
  fromBot: null,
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

/** Otto's record of one turn: it read its instructions with a command, then replied. */
function record(ended: boolean): TaskRecord {
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: ended ? "finished" : "running",
    canSteer: !ended,
    stopRequested: false,
    createdAt: AT - 60_000,
    startedAt: AT - 59_000,
    endedAt: ended ? AT - 50_000 : null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const item: WorkItem = {
    id: "read-instructions",
    turnId: turn.id,
    taskId: TASK,
    kind: "command",
    status: "completed",
    title: COMMAND,
    detail: OUTPUT,
    ordinal: 1,
  };
  return {
    sequence: 5,
    task: null,
    messages: [
      message({ id: "asked", role: "person", text: "Read your instructions" }),
      message({ id: "replied", role: "bot", text: REPLY, turnId: turn.id, ordinal: 2 }),
    ],
    turns: [turn],
    items: [item],
    requests: [],
    earlier: false,
    live: {},
  };
}

/** What Raw reads: the engine client's own answer, from the same record. */
async function rawRead(held: TaskRecord): Promise<StepRead | null> {
  const item = held.items[0]!;
  const client = {
    record: () => held,
    read: async () => ({ item, cut: false }),
  };
  return EXTRA_COMMANDS.readStepRaw({ type: "readStepRaw", key: TASK, stepId: `tool:${item.id}` }, {
    client,
    mine: (key: string) => key,
  } as never);
}

/** Otto's disk task as the engine folds the record, with Raw answered as the engine client reads it. */
async function onTurn(page: Page, ended: boolean) {
  const held = record(ended);
  const folded = transcriptOf(TASK, { ...held, task: { botId: "otto" } as TaskRecord["task"] }, AT);
  const raw = await rawRead(held);
  await openFixture(page, `${OPEN}&commands=show`);
  await onEngine(page);
  await page.evaluate(
    ({ task, folded, raw }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const fixture = clawtrateFixture as Fixture & { invoke: (c: unknown) => Promise<unknown> };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command: unknown) =>
        (command as { type: string }).type === "readStepRaw" ? raw : invoke(command);
      fixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          // The engine's client names the computer its commands run on, as its connection does.
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded, raw },
  );
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** The command's card, opened where it is, on Readable. */
async function opened(page: Page) {
  const card = transcript(page).locator("details.card.action", { hasText: COMMAND });
  await card.locator(":scope > summary").click();
  await expect(card.getByRole("tab", { name: "Readable" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return card;
}

for (const size of SIZES.filter(({ name }) => name === "1440")) {
  test.describe(`An action card on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const ended of [false, true]) {
      const when = ended ? "after the turn ends" : "while the turn runs";
      test(`opened, it is above the reply, ${when}`, async ({ page }) => {
        await onTurn(page, ended);
        const card = await opened(page);
        await expect(card).toContainText(`Command${COMMAND}`);
        const reply = transcript(page).getByText(REPLY);
        await expect(reply).toHaveCount(1);
        const cardBox = (await card.boundingBox())!;
        const replyBox = (await reply.boundingBox())!;
        expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(replyBox.y);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-action-card-${ended ? "ended" : "running"}-dark-${size.name}.png`,
        );
      });
    }

    test("its Raw names the command's arguments, as Readable does", async ({ page }) => {
      await onTurn(page, true);
      const card = await opened(page);
      await card.getByRole("tab", { name: "Raw" }).click();
      await expect(card.getByText("Arguments", { exact: true })).toBeVisible();
      await expect(card).toContainText(`"command": "${COMMAND}"`);
      await expect(card).not.toContainText("names no arguments");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-raw-dark-${size.name}.png`);
    });
  });
}
