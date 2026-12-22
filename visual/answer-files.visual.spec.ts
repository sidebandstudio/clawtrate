// The line under an answer that read files the person gave the bot (#3867), at 1440 and at phone
// width, light and dark: one file; more than three, then all of them in place; and one removed and
// one changed since beside one still there. The runs are the engine client's (packages/engine-client/
// src/fold/runs.ts), and the fixture's engine keeps the files (apps/desktop/src/fixture/references.ts).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, ReferenceRead } from "../packages/core/src/index.ts";
import { runOf } from "../packages/engine-client/src/fold/runs.ts";
import type { Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";
import { OPEN, onEngine, TASK } from "./link-chips-helpers.ts";

const AT = Date.UTC(2026, 11, 14, 15, 0);
const NAMES = ["trip.txt", "seat.txt", "hotel.txt", "ferry.txt", "museum.txt"];
const lines = (page: Page) => page.getByTestId("answer-files");

/** The run of an answer that read `files`, as the client folds the engine's record of it. */
function readRun(files: ReferenceRead[]) {
  const turn: Turn = {
    id: "run-read",
    taskId: TASK,
    messageId: "ask-read",
    status: "finished",
    canSteer: false,
    stopRequested: false,
    createdAt: AT,
    startedAt: AT,
    endedAt: AT + 4000,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const items = files.map((file, n): WorkItem => ({
    id: `read-${n}`,
    turnId: turn.id,
    taskId: TASK,
    kind: "tool_call",
    status: "completed",
    title: "Read",
    detail: `references/${file.name}`,
    ordinal: n + 1,
    startedAt: AT + n,
    endedAt: AT + n + 1,
    filesRead: [file],
  }));
  const text = "It leaves at 9:15 AM from platform 4.";
  return runOf(turn, items, [], { messageId: "answer-read", text, whole: true, first: true });
}

/**
 * Otto's task ending in a question and its answer. The engine has `given`; the answer read those of
 * `read`, one of `older` as it was before it was given again.
 */
async function openAnswer(
  page: Page,
  theme: "dark" | "light",
  { given, read, older = [] }: { given: string[]; read: string[]; older?: string[] },
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  const files = await page.evaluate(
    async ({ given, read, older }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
      };
      const stamp = { gatewayId: null, target: 0 };
      for (const name of given)
        await clawtrateFixture.invoke({
          type: "addBotReference",
          botId: "otto",
          name,
          text: `${name}\n`,
          stamp,
        });
      const { files } = (await clawtrateFixture.invoke({
        type: "checkBotReferences",
        botId: "otto",
        names: given,
      })) as { files: { name: string; addedAt: number }[] };
      return read.map((name) => {
        const addedAt = files.find((file) => file.name === name)?.addedAt ?? 1;
        return { name, addedAt: older.includes(name) ? addedAt - 1 : addedAt };
      });
    },
    { given, read, older },
  );
  const run = readRun(files);
  await page.evaluate(
    ({ task, run, at }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: {
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const item = (id: string, role: "user" | "assistant", text: string, timestamp: number) => ({
          id,
          role,
          timestamp,
          blocks: [{ kind: "text" as const, text }],
          model: null,
          messageId: id,
        });
        const answer = item("answer-read", "assistant", run.text, at + 4000);
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: {
              ...transcript,
              items: [
                item("ask-read", "user", "When does my train leave?", at),
                { ...answer, runId: run.id },
              ],
              runs: [run],
              outbox: [],
            },
          },
        };
      });
    },
    { task: TASK, run, at: AT },
  );
  await expect(lines(page)).toBeVisible();
}

const sizes = SIZES.filter((each) => each.name === "1440" || each.phone);

for (const size of sizes)
  for (const theme of THEMES)
    test.describe(`files an answer read ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3867: one file, as a button under the answer", async ({ page }) => {
        await openAnswer(page, theme, { given: ["trip.txt"], read: ["trip.txt"] });
        await expect(lines(page).getByRole("button")).toHaveAccessibleName("Open trip.txt");
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`answer-files-one-${theme}-${size.name}.png`);
      });

      test("#3867: three files and how many more, then all of them in place", async ({ page }) => {
        await openAnswer(page, theme, { given: NAMES, read: NAMES });
        await expect(lines(page).getByRole("button")).toHaveCount(4);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`answer-files-more-${theme}-${size.name}.png`);
        await lines(page).getByRole("button", { name: "and 2 more" }).click();
        await expect(lines(page).getByRole("button")).toHaveCount(5);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`answer-files-all-${theme}-${size.name}.png`);
      });

      test("#3867: one removed and one changed since, each saying so with nothing to open", async ({
        page,
      }) => {
        await openAnswer(page, theme, {
          given: ["trip.txt", "hotel.txt"],
          read: ["trip.txt", "seat.txt", "hotel.txt"],
          older: ["hotel.txt"],
        });
        await expect(lines(page).getByRole("paragraph")).toHaveText([
          "Read trip.txt",
          "Read seat.txt. It has since been removed.",
          "Read hotel.txt. It has changed since.",
        ]);
        await expect(lines(page).getByRole("button")).toHaveCount(1);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`answer-files-gone-${theme}-${size.name}.png`);
      });
    });
