// A bot's changes to its own settings from its chat on the engine (#4094), against approved
// records, at 1440 and at phone width, dark and light: Otto's lines for its job (with the new job
// under it), its instructions and Ask before changes turned on, each with Undo; then each undone,
// as the record says it. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, TaskLine } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES, THEMES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const JOB = "Keeps the disks under 80% full and says which folders grew this week.";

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

const said = (id: string, ordinal: number, line: TaskLine, text: string) =>
  message({ id, role: "system", text, line, ordinal });

/** Otto's record: what the person asked, and the three lines its turns left, each `undone`. */
function linesRecord(undone: boolean): TaskRecord {
  const change = { kind: "bot-setting-changed", botId: "otto", undone } as const;
  return {
    sequence: 9,
    task: null,
    messages: [
      message({ id: "asked", role: "person", text: "Take care of the disks from now on." }),
      said(
        "job",
        2,
        { ...change, changeId: "c1", setting: "job", job: JOB, jobCut: false },
        "Otto changed its job.",
      ),
      said(
        "instructions",
        3,
        { ...change, changeId: "c2", setting: "instructions" },
        "Otto changed its instructions.",
      ),
      said(
        "on",
        4,
        { ...change, changeId: "c3", setting: "asking" },
        "Otto turned on Ask before changes.",
      ),
    ],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
  };
}

/** Otto's disk task as the engine client folds `held`. */
async function taskIs(page: Page, held: TaskRecord, theme: "dark" | "light") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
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

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`A bot's own settings in its chat at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4094: the lines for its job, instructions and Ask before changes, each with Undo", async ({
        page,
      }) => {
        await taskIs(page, linesRecord(false), theme);
        const lines = transcript(page).getByTestId("engine-line");
        await expect(lines.getByRole("status")).toHaveText([
          "Otto changed its job.",
          "Otto changed its instructions.",
          "Otto turned on Ask before changes.",
        ]);
        await expect(lines.first().locator(".made-line-job")).toHaveText(`“${JOB}”`);
        await expect(lines.getByRole("button")).toHaveText(["Undo", "Undo", "Undo"]);
        await lines.last().scrollIntoViewIfNeeded();
        await picture(page, `own-settings-lines-${theme}-${size.name}.png`);
      });

      test("#4094: the lines once undone, as the record says", async ({ page }) => {
        await taskIs(page, linesRecord(true), theme);
        const lines = transcript(page).getByTestId("engine-line");
        await expect(lines.getByRole("status")).toHaveText([
          "Otto's earlier job is back.",
          "Otto's earlier instructions are back.",
          "Ask before changes is off again.",
        ]);
        await expect(lines.getByRole("button")).toHaveCount(0);
        await expect(lines.locator(".made-line-job")).toHaveCount(0);
        await lines.last().scrollIntoViewIfNeeded();
        await picture(page, `own-settings-lines-undone-${theme}-${size.name}.png`);
      });
    });
  }
}
