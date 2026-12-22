// A draft a bot saved in Gmail is a line of its own in the chat while Show commands is off (#4471),
// dark, at 1440 and at phone width. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts): one turn whose `save_gmail_draft` call saved a
// draft to three people, or couldn't save it, then the bot's reply. A draft that couldn't be saved
// has no such line: the call the run ended on stays in view as its card, with the reason. Every
// address is at example.com.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const TO = "ferry@example.com and 2 others";
/** What the engine answers when Google can't be reached before the draft's request goes. */
const REASON = "Google could not be reached for desk@example.com. Try again later.";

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

const draft: WorkItem = {
  id: "draft",
  turnId: turn.id,
  taskId: TASK,
  kind: "tool_call",
  status: "completed",
  title: "mcp__clawtrate__save_gmail_draft",
  detail: null,
  ordinal: 1,
  startedAt: AT - 58_000,
  engineTool: "save_gmail_draft",
  engineTitle: TO,
};

/** As the engine keeps it: its reason, and no one it is to. */
const failed: WorkItem = { ...draft, status: "failed", detail: REASON };
delete failed.engineTitle;

const heldWith = (item: WorkItem, reply: string): TaskRecord => ({
  sequence: 3,
  task: { botId: "otto" } as TaskRecord["task"],
  messages: [
    message({ id: "asked", role: "person", text: "Write to the ferry office about Friday." }),
    message({
      id: "replied",
      role: "bot",
      text: reply,
      turnId: turn.id,
      ordinal: 2,
      callsBefore: 1,
    }),
  ],
  turns: [turn],
  items: [item],
  requests: [],
  earlier: false,
  live: {},
});
const saved = heldWith(draft, "It asks for the 18:00 crossing. Look it over before you send it.");
const notSaved = heldWith(failed, "The draft isn't in Gmail yet. Ask me again in a while.");

/** Otto's disk task as the engine folds `held`, with Show commands as `commands` says. */
async function onDraft(page: Page, held: TaskRecord, commands = "") {
  await openFixture(page, `${OPEN}${commands}`, "dark");
  await onEngine(page);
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

const transcript = (page: Page) => page.getByTestId("transcript");

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A draft a bot saved in Gmail at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#4471: with Show commands off, the saved draft is a line of its own that says who it is to", async ({
      page,
    }) => {
      await onDraft(page, saved);
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
      const line = transcript(page).getByTestId("change-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(":scope > summary")).toHaveAccessibleName(`Saved a draft to ${TO}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-saved-draft-dark-${size.name}.png`);
    });

    test("#4471: a long address never cuts off how many others the draft is to", async ({
      page,
    }) => {
      const to = `${"harbour.office.".repeat(3)}… and 2 others`;
      await onDraft(page, heldWith({ ...draft, engineTitle: to }, "It is in Gmail."));
      const words = transcript(page).getByTestId("change-line").locator(".run-skill");
      await expect(words).toHaveText(`Saved a draft to ${to}`);
      const { cut, rows } = await words.evaluate((element) => ({
        cut:
          element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
        rows: Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)),
      }));
      expect(cut).toBe(false);
      if (size.phone) expect(rows).toBeGreaterThan(1);
      else expect(rows).toBe(1);
    });

    test("#4471: with Show commands on, the saved draft shows once, as its row in the run's line", async ({
      page,
    }) => {
      await onDraft(page, saved, "&commands=show");
      await transcript(page).getByTestId("run-line").locator(":scope > summary").click();
      await expect(transcript(page).getByTestId("change-line")).toHaveCount(0);
      const row = transcript(page).locator('[data-call="draft"]');
      await expect(row).toHaveCount(1);
      await expect(row.locator(":scope > summary")).toHaveAccessibleName(
        `Saved a draft to ${TO} · Clawtrate`,
      );
    });

    test("#4471: with Show commands off, a draft that couldn't be saved has no such line, and the card the run ended on says why", async ({
      page,
    }) => {
      await onDraft(page, notSaved);
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
      await expect(transcript(page).getByTestId("change-line")).toHaveCount(0);
      const card = transcript(page).locator('[data-call="draft"]');
      await expect(card).toHaveCount(1);
      const summary = card.locator(":scope > summary");
      await expect(summary).toHaveAccessibleName("Couldn't save a draft · Clawtrate");
      await expect(summary).toHaveAccessibleDescription(REASON);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-draft-not-saved-dark-${size.name}.png`);
    });
  });
}
