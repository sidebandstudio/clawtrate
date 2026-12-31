// The receipt a bot's `replace_memory` leaves under its run on the engine (#3736), at 1440 and at
// phone width, dark then light: an update of what the bot remembers, one of the person's profile
// with the bots that use it, one that changed only the item's link, and one changed since on
// another device, whose Undo is refused. Under
// the old text, who saved it and when: the person, or a bot. The
// transcript is the engine client's fold of a made-up record (packages/engine-client/src/fold/
// transcript.ts): one turn whose `replace_memory` call replaced an item, then the bot's reply. The
// receipt's reads and Undo are answered by the fixture, as the engine client would answer them.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, MemoryChange, Transcript } from "../packages/core/src/index.ts";
import type { Message, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES, type THEMES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const WAS = "The piano tuner comes Thursday morning.";
const NOW_TEXT = "The piano tuner comes Friday at 2 PM.";
const NEWER = "The piano tuner comes Friday at 3 PM.";
const REPLY = "I've noted the correction.";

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

const replaced: WorkItem = {
  id: "replace",
  turnId: turn.id,
  taskId: TASK,
  kind: "tool_call",
  status: "completed",
  title: "mcp__clawtrate__replace_memory",
  detail: `Replaced in your memory: “${WAS}” is now “${NOW_TEXT}”`,
  ordinal: 1,
  startedAt: AT - 58_000,
  engineTool: "replace_memory",
  engineTitle: NOW_TEXT,
};

const held: TaskRecord = {
  sequence: 3,
  task: null,
  messages: [
    message({ id: "asked", role: "person", text: "It's Friday at two, not Thursday." }),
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
  items: [replaced],
  requests: [],
  earlier: false,
  live: {},
};

const DAY = 86_400_000;
const BY_OTTO = { by: "bot", botId: "otto", taskId: TASK, turnId: turn.id } as const;

/** The profile's old text was saved by Otto three days before; the bot's own, by the person. */
const change = (scope: MemoryChange["scope"]): MemoryChange => ({
  scope,
  file: scope === "personal" ? "USER.md" : "MEMORY.md",
  was:
    scope === "personal"
      ? { text: WAS, source: { ...BY_OTTO, turnId: "turn-0" }, updatedAt: AT - 3 * DAY }
      : { text: WAS, source: { by: "person" }, updatedAt: AT - DAY },
  text: NOW_TEXT,
  source: BY_OTTO,
  at: AT - 58_000,
  state: "done",
  current: NOW_TEXT,
  reaches: true,
});

/**
 * Otto's disk task as the engine folds the record, with the profile off for main, Marlow and
 * Quartermaster; the receipt's read answered with `answer`, and Undo as `undo` says: put back, or
 * refused over an edit made since on another device.
 */
async function onReceipt(
  page: Page,
  theme: (typeof THEMES)[number],
  answer: MemoryChange,
  undo: "put back" | "changed",
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  // The row is titled by what the bot set, as the engine records it.
  const items = held.items.map((item) => ({ ...item, engineTitle: answer.text }));
  const record = { ...held, items, task: { botId: "otto" } as TaskRecord["task"] };
  const folded = transcriptOf(TASK, record, AT);
  await page.evaluate(
    ({ task, folded, answer, undo, newer }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const fixture = clawtrateFixture as Fixture & { invoke: (c: unknown) => Promise<unknown> };
      const invoke = fixture.invoke.bind(fixture);
      let current = answer;
      fixture.invoke = async (command: unknown) => {
        const { type } = command as { type: string };
        if (type === "readMemoryChange") return current;
        if (type !== "undoMemoryChange") return invoke(command);
        fixture.sent.push(command as never);
        if (undo === "put back") {
          current = { ...current, state: "undone", current: current.was.text };
          return undefined;
        }
        current = { ...current, state: "changed", current: newer };
        throw new Error(
          `That memory changed since: it now says “${newer}”, so nothing was put back.`,
        );
      };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        bots: state.bots.map((bot) =>
          ["main", "marlow", "quartermaster"].includes(bot.id)
            ? { ...bot, usesProfile: false }
            : bot,
        ),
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
    { task: TASK, folded, answer, undo, newer: NEWER },
  );
}

const receipt = (page: Page) => page.getByTestId("transcript").getByTestId("memory-receipt");

for (const theme of ["dark", "light"] as const) {
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`A memory receipt on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#7154: a correction stops saying You when a team joins", async ({ page }) => {
        await onReceipt(page, theme, change("bot"), "put back");
        const saved = receipt(page).locator(".memory-receipt-saved");
        await expect(saved).toHaveText("You saved this yesterday.");
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({ ...state, hasTeam: true }));
        });
        await expect(saved).toHaveText("A person saved this yesterday.");
      });

      test("#3736: shows what the bot's memory said and says now, who gets it, and Undo, which puts it back", async ({
        page,
      }) => {
        await onReceipt(page, theme, change("bot"), "put back");
        const card = receipt(page);
        await expect(card.getByRole("status")).toHaveText(
          "Only Otto gets this, from its next run.",
        );
        await expect(card.locator(".memory-receipt-saved")).toHaveText("You saved this yesterday.");
        const undo = card.getByRole("button", { name: `Undo: Otto updated ${NOW_TEXT}` });
        await expect(undo).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`memory-receipt-bot-${theme}-${size.name}.png`);
        await undo.click();
        await expect(card.getByRole("status")).toHaveText("Undone. It's back to what it was.");
        await expect(card.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
      });

      test("#3736: says in one quiet line when only the item's link changed, and never the address", async ({
        page,
      }) => {
        const was = { ...change("bot").was, text: "Route" };
        const link = { ...change("bot"), was, text: "Route", current: "Route" };
        await onReceipt(page, theme, { ...link, differs: "link" }, "put back");
        const card = receipt(page);
        await expect(card.locator(".memory-receipt-differs")).toHaveText("Only its link changed.");
        await expect(card.getByRole("status")).toHaveText(
          "Only Otto gets this, from its next run.",
        );
        await expect(card.getByRole("button", { name: "Undo: Otto updated Route" })).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`memory-receipt-link-${theme}-${size.name}.png`);
      });

      test("#3736: names the bots that use the profile for an update of it", async ({ page }) => {
        await onReceipt(page, theme, change("personal"), "put back");
        const card = receipt(page);
        await expect(card.locator(".memory-receipt-title")).toHaveText(
          "Otto updated your profile.",
        );
        await expect(card.getByRole("status")).toHaveText(
          "Juniper, Otto and Pip use your profile, and get this from their next runs.",
        );
        await expect(card.locator(".memory-receipt-saved")).toHaveText(
          "Otto saved this on Nov 13.",
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`memory-receipt-profile-${theme}-${size.name}.png`);
      });

      test("#3736: after an edit on another device, names that text in one line and refuses Undo over it", async ({
        page,
      }) => {
        await onReceipt(page, theme, change("bot"), "changed");
        const card = receipt(page);
        await card.getByRole("button", { name: `Undo: Otto updated ${NOW_TEXT}` }).click();
        await expect(card.getByRole("alert")).toHaveText(
          `That memory changed since: it now says “${NEWER}”, so nothing was put back.`,
        );
        await expect(card.locator(".memory-receipt-values dd")).toHaveText([
          WAS,
          "You saved this yesterday.",
          NOW_TEXT,
        ]);
        await expect(card.getByRole("status")).toHaveCount(0);
        await expect(card.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`memory-receipt-changed-${theme}-${size.name}.png`);
      });
    });
  }
}
