// What a bot says on the way to its answer, on the engine (#4730), dark at 1440 and light at phone width.
// Each is a message of its own, in order with the person's, while the turn goes on and after it, and
// none folds away; the live line stands last and names the work. With commands hidden, as by default,
// no run line follows a finished turn (#3888). With commands shown, a turn's actions are one block
// under its working line, and then under the line it ends with. The transcript is the engine client's fold of a
// made-up record (packages/engine-client/src/fold/transcript.ts), the notes marked as the engine
// marks them, as it also marked those of runs recorded before this.
import { test, type Locator, type Page } from "@playwright/test";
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

const REASON = "Could not resolve host: prices.example.invalid";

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

/** A turn with more actions than fit the window, of two kinds in turn, so none stand together. */
function long(ended: boolean, count = 40): TaskRecord {
  const held = record(ended);
  const [asked, first, , answer] = held.messages;
  return {
    ...held,
    messages: [asked!, first!, ...(ended ? [{ ...answer!, callsBefore: count }] : [])],
    items: Array.from({ length: count }, (_, n) => {
      const each = command(`step-${n}`, `ls shelf-${n}`, n + 1, ended || n < count - 1);
      return n % 2 ? { ...each, kind: "search", title: `smaller machine ${n}` } : each;
    }),
  };
}

/** The same turn, failed on its last command before it answered. */
function failed(): TaskRecord {
  const held = record(true);
  return {
    ...held,
    messages: held.messages.filter(({ id }) => id !== "answer"),
    turns: [{ ...held.turns[0]!, status: "failed", failureKind: "other", failureMessage: REASON }],
    items: [held.items[0]!, { ...held.items[1]!, status: "failed", detail: REASON }],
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

    test("#4730 messages in a row stand further apart than paragraphs, each pair the same, and the person's message keeps its place and its gap under a run's line", async ({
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

      // With commands shown, the actions are in the run's line under all of it: what was written
      // while the bot worked stays where it was sent.
      await openFixture(page, `${OPEN}&commands=show`, theme);
      await onEngine(page);
      await turnIs(page, between());
      await expect(transcript(page).locator(".msg .bubble, .run-line > summary")).toContainText([
        "Was this machine a good buy?",
        NOTES[0]!,
        NOTES[1]!,
        ADDED,
        "Then I'll leave the big ones out.",
        ANSWER,
        "2 actions",
      ]);

      // Under the line of a run that ended before it, opened to its last action.
      await turnIs(page, after());
      const line = transcript(page).getByTestId("run-line");
      await expect(line).toHaveCount(1);
      await line.locator(":scope > summary").click();
      await expect(line.locator(".run-record")).toBeVisible();
      await settle(page);
      const person = transcript(page)
        .locator('.msg[data-role="user"] .bubble')
        .filter({ hasText: NEXT });
      const end = await line.evaluate((each) => each.getBoundingClientRect().bottom);
      expect((await person.boundingBox())!.y - end).toBeGreaterThanOrEqual(12);
    });

    test("#4730 with commands shown a running turn's actions are in its working line, closed until the person opens it, and stay open as the turn ends", async ({
      page,
    }) => {
      await openFixture(page, `${OPEN}&commands=show`, theme);
      await onEngine(page);
      await turnIs(page, record(false));
      const status = page.getByTestId("status-line");
      const actions = transcript(page).locator(".run-actions details.card.action");
      await expect(bubbles(page)).toHaveText([NOTES[0]!, NOTES[1]!]);
      await expect(status).toHaveAttribute("aria-expanded", "false");
      await expect(status.getByTestId("status-phrase")).toHaveText("Running commands");
      await expect(status.getByTestId("status-actions")).toHaveText("· 2 actions");
      await expect(transcript(page).locator("details.card.action:visible")).toHaveCount(0);
      await picture(transcript(page), `run-actions-running-${theme}-${size.name}.png`);

      await status.click();
      await expect(status).toHaveAttribute("aria-expanded", "true");
      await expect(actions).toHaveCount(1);
      await expect(actions).toBeVisible();
      await expect(actions).toHaveAttribute("data-fold", "2");
      await picture(transcript(page), `run-actions-running-open-${theme}-${size.name}.png`);

      await turnIs(page, record(true));
      const line = transcript(page).getByTestId("run-line");
      await expect(bubbles(page)).toHaveText([NOTES[0]!, NOTES[1]!, ANSWER]);
      await expect(line).toHaveAttribute("open", "");
      await expect(line.locator("details.card.action")).toBeVisible();
      await expect(transcript(page).locator(".status-line")).toHaveCount(0);
      await picture(transcript(page), `run-actions-ended-open-${theme}-${size.name}.png`);
    });

    test("#4730 on a long turn the working line stays in view once opened, as more is done and as the turn ends, and keeps the focus", async ({
      page,
    }) => {
      await openFixture(page, `${OPEN}&commands=show`, theme);
      await onEngine(page);
      await turnIs(page, long(false));
      const status = page.getByTestId("status-line");
      const height = (of: Locator) => of.evaluate((each) => each.clientHeight);
      const top = async (of: Locator) => (await of.boundingBox())!.y;
      await status.click();
      await settle(page);
      const panel = page.getByTestId("status-panel");
      expect(await height(panel)).toBeGreaterThan(await height(transcript(page)));
      await expect(status).toBeInViewport({ ratio: 1 });
      const held = await top(status);
      expect(held).toBeGreaterThanOrEqual(await top(transcript(page)));

      await turnIs(page, long(false, 44));
      await expect(status.getByTestId("status-actions")).toHaveText("· 44 actions");
      await settle(page);
      expect(Math.abs((await top(status)) - held)).toBeLessThanOrEqual(1);

      await turnIs(page, long(true, 44));
      const line = transcript(page).getByTestId("run-line").locator(":scope > summary");
      await expect(line).toBeFocused();
      await settle(page);
      await expect(line).toBeInViewport({ ratio: 1 });
      expect(Math.abs((await top(line)) - held)).toBeLessThanOrEqual(1);
    });

    test("#5390 on a long turn the opened working line stays where it is while quick steps say what they do, and once their second is over", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${OPEN}&commands=show`, theme);
      await onEngine(page);
      await turnIs(page, long(false));
      await page.clock.pauseAt(new Date(NOW.getTime() + 5_000));
      const status = page.getByTestId("status-line");
      await status.click();
      await settle(page);
      const place = async () => {
        // Its new words slide in: read once they are in.
        await status.evaluate(async (line) => {
          const sliding = line
            .getAnimations({ subtree: true })
            .filter((each) => each.effect!.getComputedTiming().iterations === 1);
          await Promise.all(sliding.map((each) => each.finished));
        });
        await settle(page);
        return (await status.boundingBox())!.y;
      };
      const held = await place();
      const words = await status.getByTestId("status-phrase").textContent();

      await turnIs(page, long(false, 44));
      await expect(status.getByTestId("status-actions")).toHaveText("· 44 actions");
      await expect(status.getByTestId("status-phrase")).not.toHaveText(words!);
      const running = page.getByTestId("status-panel").locator('[data-status="running"]');
      const during = await running.count();
      expect(during).toBeGreaterThan(1);
      expect(Math.abs((await place()) - held)).toBeLessThanOrEqual(1);

      await page.clock.runFor(1_100);
      await expect(running).toHaveCount(1);
      expect(Math.abs((await place()) - held)).toBeLessThanOrEqual(1);
    });

    test("#4730 with commands shown Find opens the turn's actions at a match in one, while the turn works and after it", async ({
      page,
    }) => {
      for (const ended of [false, true]) {
        await openFixture(page, `${OPEN}&commands=show`, theme);
        await onEngine(page);
        await turnIs(page, long(ended));
        const found = transcript(page).locator('details.card.action[data-call="step-6"]');
        await expect(found).toBeHidden();
        await transcript(page).focus();
        await page.keyboard.press("ControlOrMeta+F");
        await page.getByRole("textbox", { name: "Find in conversation" }).fill("shelf-6");
        await expect(found.locator(":scope > summary")).toBeInViewport();
        if (ended) await expect(page.getByTestId("run-line")).toHaveAttribute("open", "");
        else await expect(page.getByTestId("status-line")).toHaveAttribute("aria-expanded", "true");
      }
    });

    test("#4730 with commands shown the action a turn failed on stays in the chat, the rest in the turn's line", async ({
      page,
    }) => {
      await openFixture(page, `${OPEN}&commands=show`, theme);
      await onEngine(page);
      await turnIs(page, failed());
      const line = transcript(page).getByTestId("run-line");
      await expect(line).not.toHaveAttribute("open", "");
      await expect(line.locator(":scope > summary")).toContainText("2 actions");
      const shown = transcript(page).locator("details.card.action:visible");
      await expect(shown).toHaveCount(1);
      await expect(shown).toHaveAttribute("data-call", "prices");
      await expect(shown).toHaveAttribute("data-status", "failed");
      await expect(line.locator("details.card.action")).toHaveAttribute("data-call", "services");
      await picture(transcript(page), `run-actions-failed-${theme}-${size.name}.png`);
    });
  });
}
