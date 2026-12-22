// A bot's progress notes on the engine (#3704), dark, at 1440 and at phone width. A finished turn
// shows its answer under the person's message; with commands hidden, as by default, its notes leave
// with its actions and no run line follows it (#3888); a running turn says its latest note on its live line and draws no note as a
// reply. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts), the notes marked as the engine marks them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const NOTES = [
  "I'm checking what this machine runs, then I'll compare it with what I'd buy today.",
  "It runs two services around the clock. Now I'm comparing prices for a smaller machine.",
];
const ANSWER =
  "It was a good buy for how you use it. A smaller machine would save money, but not enough " +
  "to cover the two services it runs all day.";

const message = (fields: Partial<Message> & Pick<Message, "id" | "role" | "text">): Message => ({
  taskId: TASK,
  status: "whole",
  turnId: "turn-1",
  fromBot: null,
  commandId: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  createdAt: AT - 80_000,
  ordinal: 1,
  ...fields,
});

const command = (id: string, title: string, ordinal: number, done: boolean): WorkItem => ({
  id,
  turnId: "turn-1",
  taskId: TASK,
  kind: "command",
  status: done ? "completed" : "running",
  title,
  detail: null,
  ordinal,
});

/** Otto's record of one turn: a note, a command, a note, a command, then its answer once ended. */
function record(ended: boolean): TaskRecord {
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: ended ? "finished" : "running",
    canSteer: !ended,
    stopRequested: false,
    createdAt: AT - 80_000,
    startedAt: AT - 79_000,
    endedAt: ended ? AT - 20_000 : null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  return {
    sequence: 9,
    task: null,
    messages: [
      message({ id: "asked", role: "person", text: "Was this machine a good buy?", turnId: null }),
      message({
        id: "note-1",
        role: "bot",
        text: NOTES[0]!,
        ordinal: 2,
        callsBefore: 0,
        progress: true,
      }),
      message({
        id: "note-2",
        role: "bot",
        text: NOTES[1]!,
        ordinal: 3,
        callsBefore: 1,
        progress: true,
      }),
      ...(ended
        ? [message({ id: "answer", role: "bot", text: ANSWER, ordinal: 4, callsBefore: 2 })]
        : []),
    ],
    turns: [turn],
    items: [
      command("services", "systemctl list-units --type=service", 1, true),
      command("prices", "curl -s https://prices.example.invalid/mac", 2, ended),
    ],
    requests: [],
    earlier: false,
    live: {},
  };
}

/** Otto's disk task as the engine folds the record. */
async function turnIs(page: Page, held: TaskRecord) {
  const folded = transcriptOf(TASK, { ...held, task: { botId: "otto" } as TaskRecord["task"] }, AT);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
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
    { task: TASK, folded },
  );
}

const transcript = (page: Page) => page.getByTestId("transcript");
const bubbles = (page: Page) => transcript(page).locator('.msg[data-role="assistant"] .bubble');

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Progress notes on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#3704 #3888 a finished turn shows its answer alone, with no run line and none of its notes", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, record(true));
      await expect(bubbles(page)).toHaveText([ANSWER]);
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
      await expect(transcript(page).locator(".run-note")).toHaveCount(0);
      for (const note of NOTES)
        await expect(transcript(page).getByText(note, { exact: true })).toHaveCount(0);
      await picture(transcript(page), `progress-notes-ended-dark-${size.name}.png`);
    });

    test("#3704 a running turn says its latest note on its live line", async ({ page }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, record(false));
      await expect(page.getByTestId("status-line")).toContainText(NOTES[1]!);
      await expect(bubbles(page)).toHaveCount(0);
      await picture(transcript(page), `progress-notes-running-dark-${size.name}.png`);
    });
  });
}
