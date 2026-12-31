// A draft a bot asks to save in Gmail, on the engine (#5153): the whole draft in the letter of the
// card of an email to send (visual/mail-card-engine.visual.spec.ts), at 1440 and at phone width,
// dark then light. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts). Every address is a stand-in at example.com.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { DraftSave, Message, Turn } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const FROM = "desk@example.com";

const DRAFT: DraftSave = {
  from: FROM,
  to: ["ferry@example.com"],
  cc: ["dock@example.com"],
  subject: "Berths for Monday",
  body: [
    "Hello,",
    "The quay is free from nine on Monday, and the crane is back from its service. Berth four stays closed until the new fenders are in.",
    "Tell me which berth suits you best, and I will keep it for you.",
  ].join("\n\n"),
};

/** Otto's record of one turn that asks to save `draft`: waiting, allowed, or closed as access ended. */
function record(draft: DraftSave, allowed = false, accessEnded = false): TaskRecord {
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: "running",
    canSteer: false,
    stopRequested: false,
    createdAt: AT - 60_000,
    startedAt: AT - 59_000,
    endedAt: null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const asked: Message = {
    id: "asked",
    taskId: TASK,
    role: "person",
    text: "Draft a note to the ferry office about Monday's berths.",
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
  };
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [asked],
    turns: [turn],
    items: [],
    requests: [
      {
        id: "draft-1",
        taskId: TASK,
        turnId: turn.id,
        kind: "approval",
        prompt: `Save gmail draft: ${FROM}`,
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: allowed ? "answered" : accessEnded ? "closed" : "open",
        answer: allowed ? { optionId: "allow_once" } : null,
        createdAt: AT - 50_000,
        action: { kind: "access", draft, ...(accessEnded && { accessEnded }) },
        ...(allowed && { answeredAt: AT - 45_000 }),
      },
    ],
    earlier: false,
    live: {},
  };
}

/** The task as the engine folds `held` now, on the owner's own app. */
async function fold(page: Page, held: TaskRecord) {
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes: ["read", "operate", "manage", "owner"],
          canApprove: true,
        },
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

async function show(page: Page, draft: DraftSave, theme: "dark" | "light" = "dark") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await fold(page, record(draft));
  return page.getByTestId("transcript").getByTestId("save-draft-card");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A draft to save at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const)
      test(`#5153: the card of a draft shows all of it and says it isn't sent, in ${theme}`, async ({
        page,
      }) => {
        const card = await show(page, DRAFT, theme);
        await expect(card.getByRole("heading", { level: 2 })).toHaveText("Save this draft?");
        await expect(card.locator(".mail-line")).toHaveText(
          `Otto asks to save it to the Gmail drafts of ${FROM}. It isn't sent.`,
        );
        const letter = card.getByRole("article", { name: "The draft" });
        for (const words of [FROM, ...DRAFT.to, ...DRAFT.cc])
          await expect(letter).toContainText(words);
        await expect(letter.getByRole("heading", { level: 3 })).toHaveText(DRAFT.subject);
        expect(await letter.locator(".mail-body").innerText()).toBe(DRAFT.body);
        await expect(card.getByRole("button")).toHaveText(["Save draft", "Don't save"]);
        // Nothing sticks out of the card.
        expect(await card.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await picture(card, `save-draft-card-waiting-${theme}-${size.name}.png`);
      });

    test("#5153: a long draft scrolls inside its card to its last word", async ({ page }) => {
      const lines = Array.from({ length: 80 }, (_, n) => `Berth ${n + 1} is free from nine.`);
      const card = await show(page, { ...DRAFT, body: [...lines, "The last word."].join("\n") });
      const body = card.locator(".mail-body");
      await expect(body).toContainText("The last word.");
      const scroll = await body.evaluate((each) => {
        const hidden = each.scrollHeight > each.clientHeight;
        each.scrollTop = each.scrollHeight;
        const text = each.firstChild as Text;
        const range = document.createRange();
        range.setStart(text, text.length - 1);
        range.setEnd(text, text.length);
        const [last, box] = [range.getBoundingClientRect(), each.getBoundingClientRect()];
        return { hidden, reached: last.top >= box.top && last.bottom <= box.bottom };
      });
      expect(scroll).toEqual({ hidden: true, reached: true });
      await expect(card.getByRole("button")).toHaveText(["Save draft", "Don't save"]);
      await picture(card, `save-draft-card-long-dark-${size.name}.png`);
    });

    test("#5153: Save draft answers from the keyboard, and focus goes to the answered card", async ({
      page,
    }) => {
      const card = await show(page, DRAFT);
      const save = card.getByRole("button", { name: "Save draft" });
      await expect(save).toBeEnabled();
      await save.focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            return clawtrateFixture.sent.filter(
              (command: BridgeCommand) => command.type === "resolveApproval",
            );
          }),
        )
        .toEqual([
          expect.objectContaining({ approvalId: "turn-1:draft-1", decision: "allow-once" }),
        ]);
      await fold(page, record(DRAFT, true));
      await expect(card).toHaveCount(0);
      const answered = page.getByTestId("transcript").getByTestId("approval-card");
      await expect(answered.locator("> summary")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(answered.getByRole("article", { name: "The draft" })).toBeVisible();
      await picture(answered, `save-draft-card-answered-dark-${size.name}.png`);
    });

    test("#6664: once access ended the card can't be pressed, keeps the keyboard, and says this request saved nothing", async ({
      page,
    }) => {
      const card = await show(page, DRAFT);
      await card.getByRole("button", { name: "Save draft" }).focus();
      await fold(page, record(DRAFT, false, true));
      await expect(card).toHaveCount(0);
      const closed = page.getByTestId("transcript").getByTestId("approval-card");
      await expect(closed.locator("> summary")).toBeFocused();
      await expect(closed.locator("> summary")).toContainText("Not saved");
      await page.keyboard.press("Enter");
      await expect(closed).toContainText(
        "Otto's access to save drafts on desk@example.com ended before this was answered. This request saved nothing.",
      );
      await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);
      await expect(closed).not.toContainText("Allowed");
      await picture(closed, `save-draft-card-closed-dark-${size.name}.png`);
    });
  });
}
