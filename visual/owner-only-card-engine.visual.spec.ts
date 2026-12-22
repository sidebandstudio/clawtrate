// A card only the owner can allow, a bot opening Codex's sign-in page, on the engine (#4299), at
// 1440 and at phone width, dark then light: on another device it offers Deny alone and says where
// it can be allowed, and on the owner's own Mac it offers both. The transcript is the engine
// client's fold of a made-up record (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest } from "../packages/engine/src/wire/frames.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const NOTE = "This can only be allowed in Clawtrate on Studio.";
const OWNER = ["read", "operate", "manage", "owner"];
const DEVICE = ["read", "operate", "manage"];

/** Otto's record of one turn that asks to open Codex's sign-in page, as the engine keeps it. */
function record(
  mark: Pick<AgentRequest, "ownerOnly">,
  prompt = "Open Codex's sign-in page on the bot's computer",
): TaskRecord {
  return {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [
      {
        id: "asked",
        taskId: TASK,
        role: "person",
        text: "Please sign in to Codex.",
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
      },
    ],
    turns: [
      {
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
      },
    ],
    items: [],
    requests: [
      {
        id: "sign-in-1",
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        prompt,
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        status: "open",
        answer: null,
        createdAt: AT - 50_000,
        itemId: "sign-in-1",
        ...mark,
      },
    ],
    earlier: false,
    live: {},
  };
}

/** The card, on a connection with `scopes`. */
async function show(page: Page, held: TaskRecord, scopes: string[], theme: "dark" | "light") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, folded, scopes }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes,
          computer: scopes.includes("owner") ? "this Mac" : "Studio",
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
    { task: TASK, folded: transcriptOf(TASK, held, AT), scopes },
  );
  return page.getByTestId("transcript").getByTestId("approval-card");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A card only the owner can allow, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const) {
      test(`#4299: another device offers Deny alone and says where it can be allowed, in ${theme}`, async ({
        page,
      }) => {
        const card = await show(page, record({ ownerOnly: true }), DEVICE, theme);
        await expect(card.getByText(NOTE, { exact: true })).toBeVisible();
        await expect(card.locator(".request-actions button")).toHaveText(["Deny"]);
        await picture(card, `owner-only-card-elsewhere-${theme}-${size.name}.png`);
      });

      test(`#4299: the owner's Mac offers both, in ${theme}`, async ({ page }) => {
        const card = await show(page, record({ ownerOnly: true }), OWNER, theme);
        await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Deny"]);
        await expect(card.getByText(NOTE)).toHaveCount(0);
        await picture(card, `owner-only-card-owner-${theme}-${size.name}.png`);
      });
    }

    if (size.name === "phone")
      test("#4425: a named subscription's card says the program and the subscription", async ({
        page,
      }) => {
        const prompt =
          "Open Codex's sign-in page for your ChatGPT plan\u00a0·\u00a0Work on the bot's computer";
        const card = await show(page, record({ ownerOnly: true }, prompt), OWNER, "dark");
        await expect(card.getByText(prompt, { exact: true })).toBeVisible();
        await picture(card, "owner-only-card-named-dark-phone.png");
      });

    test("#4299: a card without the mark offers both on another device", async ({ page }) => {
      const card = await show(page, record({}), DEVICE, "dark");
      await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Deny"]);
      await expect(card.getByText(NOTE)).toHaveCount(0);
    });
  });
}
