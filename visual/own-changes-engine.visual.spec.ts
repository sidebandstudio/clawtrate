// What a bot changed of itself in its setup, as one line under its answer (#9035), against approved
// records, at 1440, dark and light: a new bot's first chat, with the ask to set up, one answer and
// "Setup changes"; then that line opened to its job, its instructions and two skills, each with
// Undo. A step of the setup failed on the way. The transcript is the engine client's fold of a
// made-up record (packages/engine-client/src/fold/transcript.ts).
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, TaskLine, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { QUIET_SETUP_ASK } from "../packages/ui/src/bots/setup-ask.ts";
import { contextFor, expect, NOW, openFixture, picture, settle, SIZES, THEMES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const JOB = "Keeps the disks under 80% full and says which folders grew this week.";
const ANSWER =
  "I look after the disks: I check them every morning and tell you which folders grew. " +
  "Which disks should I leave alone?";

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
  endedAt: AT - 20_000,
  failureKind: null,
  failureMessage: null,
  resetsAt: null,
  stopReason: null,
  handed: true,
};

const made = { botId: "otto", undone: false, turnId: turn.id, setup: true } as const;
const LINES: [TaskLine, string][] = [
  [
    {
      kind: "bot-setting-changed",
      ...made,
      changeId: "c1",
      setting: "job",
      job: JOB,
      jobCut: false,
    },
    "Otto changed its job.",
  ],
  [
    { kind: "bot-setting-changed", ...made, changeId: "c2", setting: "instructions" },
    "Otto changed its instructions.",
  ],
  [
    { kind: "skill-learned", ...made, changeId: "c3", name: "disk-check", change: "made" },
    "Learned a skill: disk-check",
  ],
  [
    { kind: "skill-learned", ...made, changeId: "c4", name: "folder-growth", change: "made" },
    "Learned a skill: folder-growth",
  ],
];

const command = (id: string, ordinal: number, title: string, failed = false): WorkItem => ({
  id,
  turnId: turn.id,
  taskId: TASK,
  kind: "command",
  status: failed ? "failed" : "completed",
  title,
  detail: failed ? "No such file or directory" : "",
  ordinal,
});

const said = ([line, text]: [TaskLine, string], index: number) =>
  message({ id: `line-${index}`, role: "system", text, line, ordinal: index + 3 });

const RECORD: TaskRecord = {
  sequence: 9,
  task: null,
  messages: [
    message({ id: "asked", role: "person", text: QUIET_SETUP_ASK }),
    ...LINES.slice(0, 2).map(said),
    message({
      id: "replied",
      role: "bot",
      text: ANSWER,
      turnId: turn.id,
      ordinal: 9,
      createdAt: AT - 20_000,
      callsBefore: 2,
    }),
    // Found as the turn ends, after its answer.
    ...LINES.slice(2).map((each, index) => said(each, index + 7)),
  ],
  turns: [turn],
  items: [command("look", 1, "cat notes.md", true), command("disks", 2, "df -h")],
  requests: [],
  earlier: false,
  live: {},
};

/** The same run in a chat longer than the window, while it goes (`ended` false) and once it ended. */
function long(ended: boolean): TaskRecord {
  const earlier = Array.from({ length: 30 }, (_, index) =>
    message({
      id: `earlier-${index}`,
      role: index % 2 === 0 ? "person" : "bot",
      text: `Earlier line ${index} about the disks.`,
      ordinal: index - 40,
      createdAt: AT - 3_600_000 + index,
    }),
  );
  if (ended) return { ...RECORD, messages: [...earlier, ...RECORD.messages] };
  return {
    ...RECORD,
    messages: [...earlier, ...RECORD.messages.slice(0, 3)],
    turns: [{ ...turn, status: "running", endedAt: null }],
  };
}

/** Otto's chat as the engine client folds the record. */
async function setUp(page: Page, theme: "dark" | "light") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await chatIs(page, RECORD);
}

async function chatIs(page: Page, record: TaskRecord) {
  const held = { ...record, task: { botId: "otto" } as TaskRecord["task"] };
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
    { task: TASK, folded: transcriptOf(TASK, held, AT) },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440")) {
  for (const theme of THEMES) {
    test.describe(`What a bot changed of itself in its setup at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#9035: a setup is one line under its answer, which opens to each change with Undo", async ({
        page,
      }) => {
        await setUp(page, theme);
        const transcript = page.getByTestId("transcript");
        const line = transcript.getByTestId("own-changes");
        const summary = line.locator(":scope > summary");
        await expect(transcript.getByText(ANSWER)).toBeVisible();
        await expect(summary).toHaveText("Setup changes");
        await expect(transcript.getByTestId("engine-line").filter({ visible: true })).toHaveCount(
          0,
        );
        await picture(page, `own-changes-closed-${theme}-${size.name}.png`);

        await summary.click();
        const rows = line.getByTestId("engine-line");
        await expect(rows.getByRole("status")).toHaveText([
          "Otto changed its job.",
          "Otto changed its instructions.",
          "Learned a skill: disk-check",
          "Learned a skill: folder-growth",
        ]);
        await expect(rows.first().locator(".made-line-job")).toHaveText(`“${JOB}”`);
        await expect(rows.getByRole("button")).toHaveText(["Undo", "Undo", "Undo", "Undo"]);
        await rows.last().scrollIntoViewIfNeeded();
        await picture(page, `own-changes-open-${theme}-${size.name}.png`);
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The chat as a setup ends at ${size.name}`, () => {
    test.use(contextFor(size));

    const begun = async (page: Page) => {
      await openFixture(page, OPEN, "dark");
      await onEngine(page);
      await chatIs(page, long(false));
      const transcript = page.getByTestId("transcript");
      // While it goes, the line names what has changed so far.
      await expect(transcript.getByTestId("own-changes")).toHaveText(
        /^Changed its job and instructions/,
      );
      await settle(page);
      return transcript;
    };
    const short = (transcript: Locator) =>
      transcript.evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);

    test("#9035: a reader at the end stays at the end, with the answer and its line in view", async ({
      page,
    }) => {
      const transcript = await begun(page);
      await expect.poll(() => short(transcript)).toBeLessThanOrEqual(1);
      await chatIs(page, long(true));
      const line = transcript.getByTestId("own-changes").locator(":scope > summary");
      await expect(line).toHaveText("Setup changes");
      await settle(page);
      expect(await short(transcript)).toBeLessThanOrEqual(1);
      await expect(transcript.getByText(ANSWER)).toBeInViewport({ ratio: 1 });
      await expect(line).toBeInViewport({ ratio: 1 });
    });

    test("#9035: a reader further up keeps the line they read where it is, in every frame", async ({
      page,
    }) => {
      const transcript = await begun(page);
      await transcript.hover();
      await page.mouse.wheel(0, -400);
      await settle(page);
      const reading = transcript.getByText("Earlier line 18 about the disks.");
      await expect(reading).toBeInViewport({ ratio: 1 });
      const held = (await reading.boundingBox())!.y;
      // Its place in each frame as it is drawn: an intersection observer is told after the
      // transcript has put its scroll right in that frame, and a new one is told in the next.
      await reading.evaluate((each) => {
        const seen: number[] = [];
        (window as unknown as { seen: number[] }).seen = seen;
        const look = () => {
          const observer = new IntersectionObserver(([entry]) => {
            seen.push(entry!.boundingClientRect.y);
            observer.disconnect();
            look();
          });
          observer.observe(each);
        };
        look();
      });
      const places = () => page.evaluate(() => (window as unknown as { seen: number[] }).seen);
      await chatIs(page, long(true));
      await expect(transcript.getByTestId("own-changes").locator(":scope > summary")).toHaveText(
        "Setup changes",
      );
      // Ten more frames, so one that comes late is seen too.
      const drawn = (await places()).length;
      await expect.poll(async () => (await places()).length).toBeGreaterThanOrEqual(drawn + 10);
      for (const y of await places()) expect(Math.abs(y - held)).toBeLessThanOrEqual(1);
    });
  });
}
