// What a bot says on the way to its answer, on the engine (#4730), dark at 1440 and light at phone width.
// Each is a message of its own, in order with the person's, while the turn goes on and after it, and
// none folds away; the live line stands last and names the work. With commands hidden, as by default,
// no run line follows a finished turn (#3888). The transcript is the engine client's fold of a
// made-up record (packages/engine-client/src/fold/transcript.ts), the notes marked as the engine
// marks them, as it also marked those of runs recorded before this.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const NOTES = [
  "I'm checking what this machine runs, then I'll compare it with what I'd buy today.",
  "It runs two services around the clock. Now I'm comparing prices for a smaller machine.",
];
const ANSWER =
  "It was a good buy for how you use it. A smaller machine would save money, but not enough " +
  "to cover the two services it runs all day.";

const ADDED = "Only the small ones, please.";
const NEXT = "And the media box?";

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

const command = (
  id: string,
  title: string,
  ordinal: number,
  done: boolean,
  turnId = "turn-1",
): WorkItem => ({
  id,
  turnId,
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

/** A finished turn the person wrote in the middle of, two of the bot's messages on either side. */
function between(): TaskRecord {
  const held = record(true);
  const [asked, first, second, answer] = held.messages;
  const bot = (id: string, text: string, ordinal: number) =>
    message({ id, role: "bot", text, ordinal, callsBefore: 2, progress: true });
  return {
    ...held,
    messages: [
      asked!,
      first!,
      second!,
      // The engine counts the calls before it as it takes it, as it does for the bot's messages.
      message({
        id: "added",
        role: "person",
        text: ADDED,
        status: "steered",
        ordinal: 4,
        callsBefore: 2,
      }),
      bot("note-3", "Then I'll leave the big ones out.", 5),
      { ...answer!, text: `${ANSWER}\n\nI'd keep it.`, ordinal: 6 },
    ],
  };
}

/** A turn that ended on an action, then the person's next message and the first action it started. */
function after(): TaskRecord {
  const held = record(true);
  const ended = held.turns[0]!;
  return {
    ...held,
    messages: [
      ...held.messages.filter(({ id }) => id !== "answer"),
      message({
        id: "next",
        role: "person",
        text: NEXT,
        turnId: null,
        createdAt: AT - 10_000,
        ordinal: 5,
      }),
    ],
    turns: [
      ended,
      {
        ...ended,
        id: "turn-2",
        messageId: "next",
        status: "running",
        canSteer: true,
        createdAt: AT - 10_000,
        startedAt: AT - 9_000,
        endedAt: null,
      },
    ],
    items: [...held.items, command("disks", "df -h", 1, true, "turn-2")],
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
  const theme = size.phone ? "light" : "dark";
  test.describe(`Progress notes on the engine at ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test("#4730 #3888 a finished turn keeps every message in its place, none folded into updates, with no run line", async ({
      page,
    }) => {
      await openFixture(page, OPEN, theme);
      await onEngine(page);
      await turnIs(page, record(true));
      await expect(bubbles(page)).toHaveText([NOTES[0]!, NOTES[1]!, ANSWER]);
      for (let n = 0; n < 3; n++) await expect(bubbles(page).nth(n)).toBeVisible();
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
      await expect(transcript(page).getByText(/^\d+ updates$/)).toHaveCount(0);
      await picture(transcript(page), `progress-notes-ended-${theme}-${size.name}.png`);
    });

    test("#4730 a running turn shows its notes as messages and its live line, last, names the work", async ({
      page,
    }) => {
      await openFixture(page, OPEN, theme);
      await onEngine(page);
      await turnIs(page, record(false));
      await expect(bubbles(page)).toHaveText([NOTES[0]!, NOTES[1]!]);
      const status = page.getByTestId("status-line");
      await expect(status.getByTestId("status-phrase")).toHaveText("Using the computer");
      expect((await status.boundingBox())!.y).toBeGreaterThan(
        (await bubbles(page).last().boundingBox())!.y,
      );
      await picture(transcript(page), `progress-notes-running-${theme}-${size.name}.png`);
    });

    test("#4730 messages in a row stand further apart than paragraphs, each pair the same, and the person's message keeps its gap under an action", async ({
      page,
    }) => {
      await openFixture(page, OPEN, theme);
      await onEngine(page);
      await turnIs(page, between());
      await expect(transcript(page).locator(".msg .bubble")).toContainText([
        "Was this machine a good buy?",
        NOTES[0]!,
        NOTES[1]!,
        ADDED,
        "Then I'll leave the big ones out.",
        ANSWER,
      ]);
      // The space between two lines of words, from the end of one to the start of the next.
      const words = await bubbles(page)
        .locator(".md > p")
        .evaluateAll((all) =>
          all.map((each) => {
            const { top, bottom } = each.getBoundingClientRect();
            return { top, bottom };
          }),
        );
      expect(words).toHaveLength(5);
      const space = (above: number) => words[above + 1]!.top - words[above]!.bottom;
      const paragraphs = space(3);
      expect(space(0)).toBeGreaterThanOrEqual(paragraphs + 8);
      expect(Math.abs(space(2) - space(0))).toBeLessThanOrEqual(1);

      // Under the last action of the run it was written in, and of a run that ended before it.
      for (const [held, words] of [
        [between(), ADDED],
        [after(), NEXT],
      ] as const) {
        await openFixture(page, `${OPEN}&commands=show`, theme);
        await onEngine(page);
        await turnIs(page, held);
        const second = transcript(page)
          .locator("details.card.action:not(.run-line details)")
          .nth(1);
        await expect(second).toBeVisible();
        await settle(page);
        const person = (await transcript(page)
          .locator('.msg[data-role="user"] .bubble')
          .filter({ hasText: words })
          .boundingBox())!;
        expect((await second.boundingBox())!.y).toBeLessThan(person.y);
        // From the end of the lowest thing that stands above it: the action, or its run's line.
        const ends = await transcript(page)
          .locator("details.card.action, .run-line")
          .evaluateAll(
            (all, below) =>
              all
                .map((each) => each.getBoundingClientRect())
                .filter(({ top, height }) => height > 0 && top < below)
                .map(({ bottom }) => bottom),
            person.y,
          );
        expect(person.y - Math.max(...ends)).toBeGreaterThanOrEqual(12);
      }
    });
  });
}
