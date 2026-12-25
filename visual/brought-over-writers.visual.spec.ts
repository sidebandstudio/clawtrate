// A one-to-one chat brought over from OpenClaw that kept no names, against approved records in dark
// at 1440 and at phone width: the label stands once, two messages in a row have nothing between
// them, and none is called the person's own. A message sent here after them is, and the line that
// says the bot finished without replying stands under it. The transcript is the engine client's
// fold of a made-up record.
import { test } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import type { Message, Turn } from "../packages/engine/src/wire/frames.ts";
import { contextFor, expect, NOW, openFixture, picture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime() - 600_000;
const LABEL = "OpenClaw didn't keep the name";
const BROUGHT = { broughtOver: true, writerUnknown: true } as const;

const SAID: [role: "person" | "bot", text: string, more?: Partial<Message>][] = [
  ["person", "Did the nightly backup finish?", { ...BROUGHT, from: { name: LABEL } }],
  ["person", "And how much room is left on the disk?", BROUGHT],
  ["bot", "It finished at 02:14 and took 31 minutes. The disk has 212 GB left of 500 GB."],
  ["person", "Good. Keep the last ten backups.", BROUGHT],
  ["bot", "Done. I removed 14 older backups, which freed 96 GB."],
  ["person", "Tell me if one fails again."],
];

const messages: Message[] = [];
const turns: Turn[] = [];
for (const [index, [role, text, more]] of SAID.entries()) {
  const id = `m${index}`;
  const at = { taskId: TASK, createdAt: AT + index * 1000 };
  if (role === "person")
    turns.push({
      ...{ ...at, id: `t${index}`, messageId: id, status: "finished", canSteer: false },
      ...{ stopRequested: false, startedAt: at.createdAt, endedAt: at.createdAt, handed: true },
      ...{ failureKind: null, failureMessage: null, resetsAt: null, stopReason: null },
    });
  messages.push({
    ...{ ...at, id, role, text, ordinal: index + 1, status: role === "bot" ? "whole" : "sent" },
    ...{ turnId: role === "bot" ? turns.at(-1)!.id : null, fromBot: null, commandId: null },
    ...{ file: null, files: [], links: [], checkInId: null, line: null, reactions: [] },
    ...more,
  });
}
const RECORD = {
  ...{ sequence: 9, turns, messages, items: [], requests: [], earlier: false, live: {} },
  task: { botId: "otto" },
} as unknown as TaskRecord;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    test("a chat brought over says only what OpenClaw kept", async ({ page }) => {
      await openFixture(page, OPEN, "dark");
      await onEngine(page);
      await page.evaluate(
        ({ task, folded }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            transcripts: {
              ...state.transcripts,
              [task]: { ...state.transcripts[task]!, ...folded, sessionKey: task } as Transcript,
            },
          }));
        },
        { task: TASK, folded: transcriptOf(TASK, RECORD, AT + 60_000) },
      );
      const transcript = page.getByTestId("transcript");
      await expect(transcript.getByRole("group", { name: "Message", exact: true })).toHaveCount(3);
      await expect(transcript.getByRole("group", { name: "You", exact: true })).toHaveCount(1);
      await expect(transcript.getByText(LABEL)).toHaveCount(1);
      await expect(page.getByTestId("no-reply")).toHaveCount(1);
      await expect(transcript.getByTestId("transcript-turn").last()).toContainText(
        "Tell me if one fails again.",
      );
      await settle(page);
      await picture(page, `brought-over-writers-dark-${size.name}.png`);
    });
  });
}
