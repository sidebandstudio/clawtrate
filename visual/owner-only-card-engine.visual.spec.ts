// A card only the owner can allow, a bot opening Codex's sign-in page, on the engine (#4299), at
// 1440 and at phone width, dark then light: on another device it offers Deny alone and says where
// it can be allowed, and on the owner's own Mac it offers both. One that adds a computer (#3873) says
// what a yes does and where it goes, with nothing to open. The transcript is the engine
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
const ADDS = [
  "Add mini-2 to your computers",
  "Clawtrate connects to it over SSH, and installs itself there if it isn't yet.",
  "Address: box.example",
];
const REMOVES = {
  ssh: [
    "Remove Clawtrate from Office",
    "Its own name is mini-2.",
    "Clawtrate and its bots stop there, including any bot that's working. They can't be reached from any phone or computer any more. The bots, their files and any accounts you connected stay on Office.",
    "Clawtrate on Studio is showing Office now, and leaves it.",
    "This can't be undone, but adding Office again brings its bots back.",
  ],
  code: [
    "Take Office off your computers",
    "Its bots keep working there. Clawtrate on Studio no longer shows them.",
    "This can't be undone, but you can add Office again with a new code.",
  ],
};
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
        const prompt = "Open the sign-in page for Codex\u00a0·\u00a0Work on the bot's computer";
        const card = await show(page, record({ ownerOnly: true }, prompt), OWNER, "dark");
        await expect(card.getByText(prompt, { exact: true })).toBeVisible();
        await picture(card, "owner-only-card-named-dark-phone.png");
      });

    // The engine sends the address to the owner's own devices alone.
    for (const [where, scopes, lines, buttons] of [
      ["owner", OWNER, ADDS, ["Allow", "Don't allow"]],
      ["elsewhere", DEVICE, ADDS.slice(0, 2), ["Don't allow"]],
    ] as const)
      test(`#3873: a card that adds a computer says what happens there, with its address where it is sent, ${where}`, async ({
        page,
      }) => {
        const held = record({ ownerOnly: true }, lines.join("\n"));
        const card = await show(page, held, [...scopes], "dark");
        await expect(card.locator(".request-title")).toHaveText(lines[0]!);
        await expect(card.locator(".request-reason")).toHaveText(lines.slice(1));
        await expect(card.locator(".request-actions button")).toHaveText([...buttons]);
        await expect(card.getByText(NOTE)).toHaveCount(where === "elsewhere" ? 1 : 0);
        await expect(card.locator("summary")).toHaveCount(0);
        await picture(card, `owner-only-card-adds-${where}-dark-${size.name}.png`);
      });

    for (const [kind, lines] of Object.entries(REMOVES))
      test(`#3873: a card that removes a computer says what becomes of its bots, ${kind}`, async ({
        page,
      }) => {
        const held = record({ ownerOnly: true }, lines.join("\n"));
        const card = await show(page, held, OWNER, "dark");
        await expect(card.locator(".request-title")).toHaveText(lines[0]!);
        await expect(card.locator(".request-reason")).toHaveText(lines.slice(1));
        await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Don't allow"]);
        await picture(card, `owner-only-card-removes-${kind}-dark-${size.name}.png`);
      });

    test("#4299: a card without the mark offers both on another device", async ({ page }) => {
      const card = await show(page, record({}), DEVICE, "dark");
      await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Deny"]);
      await expect(card.getByText(NOTE)).toHaveCount(0);
    });
  });
}
