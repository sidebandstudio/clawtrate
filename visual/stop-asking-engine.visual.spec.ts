// A bot asks to turn its own Ask before changes off, on the engine (#4144): the card waiting, where
// bots can be changed and where they can't, and settled each way, with the line a person's Allow
// leaves, at 1440 and at phone width. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest, Message, TaskLine } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const OWNER = ["read", "operate", "manage", "owner"];
/** The card's request as the engine makes it (`stopAskingRequest`); the app draws words of its own. */
const REQUEST = {
  id: "asking-1",
  prompt: "Let Otto work without asking you first?",
  options: [
    { id: "stop_asking", label: "Allow" },
    { id: "decline", label: "Don't allow" },
  ],
};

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

/** Otto's record of the turn that asks, its card as `card` says, with the line of who allowed it. */
function record(card: Partial<AgentRequest>, by?: "owner"): TaskRecord {
  const waits = card.status === undefined;
  const line: TaskLine = { kind: "asking-turned-off", botId: "otto", by: "owner" };
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [
      message({ id: "asked", role: "person", text: "You can stop asking me about every change." }),
      ...(by === undefined
        ? []
        : [
            message({
              id: "line",
              role: "system",
              text: "",
              line,
              ordinal: 2,
              createdAt: AT - 40_000,
            }),
          ]),
    ],
    turns: [
      {
        id: "turn-1",
        taskId: TASK,
        messageId: "asked",
        status: waits ? "running" : "finished",
        canSteer: false,
        stopRequested: false,
        createdAt: AT - 60_000,
        startedAt: AT - 59_000,
        endedAt: waits ? null : AT - 30_000,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [],
    requests: [
      {
        ...REQUEST,
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        status: "open",
        answer: null,
        createdAt: AT - 50_000,
        stopAsking: "asked",
        ...card,
      },
    ],
    earlier: false,
    live: {},
  };
}

async function show(page: Page, held: TaskRecord, scopes: string[]) {
  await openFixture(page, OPEN, "dark");
  await onEngine(page);
  await page.evaluate(
    ({ task, folded, scopes }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes,
          canApprove: true,
          canManage: scopes.includes("manage"),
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
    { task: TASK, folded: transcriptOf(TASK, held, AT), scopes },
  );
  return page.getByTestId("transcript").getByTestId("approval-card");
}

const answered = (optionId: string) => ({
  status: "answered",
  answer: { optionId },
  answeredAt: AT - 40_000,
});
const SETTLED = [
  ["allowed", record(answered("stop_asking"), "owner"), "Allowed"],
  ["denied", record(answered("decline")), "Denied"],
  ["changed", record({ status: "closed", stopAsking: "changed" }), "Closed"],
  ["ended", record({ status: "closed" }), "Closed"],
  ["restarted", record({ status: "closed", closedByRestart: true }), "Closed"],
] as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot asks to turn its Ask before changes off, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4144: the card waits with Allow and Don't allow", async ({ page }) => {
      const card = await show(page, record({}), OWNER);
      await expect(card.getByRole("button")).toHaveText([
        "Open Ask before changes",
        "Allow",
        "Don't allow",
      ]);
      await card.scrollIntoViewIfNeeded();
      await picture(page, `stop-asking-waiting-${size.name}.png`);
    });

    test("#8562: opening Ask before changes leaves the bot's request unanswered", async ({
      page,
    }) => {
      const card = await show(page, record({}), OWNER);
      await card.getByRole("button", { name: "Open Ask before changes for Otto" }).click();
      await expect(page.getByTestId("bot-settings")).toBeVisible();
      const answered = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.some(
          (command) => command.type === "resolveApproval",
        ),
      );
      expect(answered).toBe(false);
    });

    test("#4144: where bots can't be changed it offers Don't allow alone and says who may", async ({
      page,
    }) => {
      const card = await show(page, record({}), ["read", "operate"]);
      await expect(card.getByRole("button")).toHaveText(["Don't allow"]);
      await picture(card, `stop-asking-elsewhere-${size.name}.png`);
    });

    for (const [name, held, tag] of SETTLED) {
      test(`#4144: settled, ${name}, it says what the record holds`, async ({ page }) => {
        const card = await show(page, held, OWNER);
        await expect(card.locator(".tag")).toHaveText(tag);
        await card.locator("summary").first().click();
        await card.scrollIntoViewIfNeeded();
        await picture(page, `stop-asking-${name}-${size.name}.png`);
      });
    }
  });
}
