// A bot's change to one of the person's settings, in its task on the engine (#3873), against
// approved records, dark and light, at 1440 and at phone width: where new Codex bots start, with
// Undo; once undone; with a newer change, which takes Undo away; and the card that asks first in a
// run no person began, and the one that says on a second line how far its yes goes. And the plain line of an add of a computer that goes on after a Stop. Each transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { Message } from "../packages/engine/src/wire/frames.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { contextFor, expect, NOW, openFixture, picture, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const SAID = "New Codex bots now use Codex\u00a0·\u00a0Work.";
const BACK = "New Codex bots use Codex again.";
const T3_OFF = "Otto turned T3 Code off for your bots.";
const T3_BACK = "T3 Code is on again for your bots.";
const GOES_ON = "mini-2 is still being added. How it ends will show here.";
/** A card in two lines: what is asked, then what a yes allows. */
const FREE = [
  "Let Otto use this Mac without asking?",
  "In all its chats and routines, until you turn it off.",
];
const ASKS = "Use Codex\u00a0·\u00a0Work for new Codex bots? They use Codex\u00a0·\u00a0Home now.";

const message = (id: string, ordinal: number, more: Partial<Message>): Message => ({
  id,
  taskId: TASK,
  role: "person",
  text: "",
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
  createdAt: AT - 60_000 + ordinal * 1000,
  ordinal,
  ...more,
});

/** Otto's task: what was asked, then `more`. */
const record = (more: Partial<TaskRecord>, asked: Partial<Message> = {}): TaskRecord => ({
  sequence: 5,
  task: { botId: "otto" } as TaskRecord["task"],
  messages: [message("asked", 1, { text: "Start new Codex bots on Work.", ...asked })],
  turns: [],
  items: [],
  requests: [],
  earlier: false,
  live: {},
  ...more,
});

/** The task with the line of the change, as the engine keeps it. */
function changed(change: Partial<NonNullable<Message["change"]>>): TaskRecord {
  const held = record({});
  const line = message("changed", 2, {
    role: "system",
    text: SAID,
    change: {
      changeId: "c1",
      setting: "new-bots-start:codex",
      botId: "otto",
      from: "codex",
      to: "work",
      undone: false,
      ...change,
    },
  });
  return { ...held, messages: [...held.messages, line] };
}

const OWN_FIRST = "Otto now asks each time before messaging another bot.";
const WEB_FIRST = "From its next run, Otto asks each time before using the web.";
const HOLDS =
  "For this to hold, set Only these files in Otto's Rules, and have it ask before running programs.";
const OFF = "Messaging another bot was taken off Otto's Ask first list.";
/** Three changes to its own Ask first list (#5129): the last is one the person has undone. */
function askedFirst(): TaskRecord {
  const held = record({}, { text: "Ask me before you message a bot or go online." });
  const pattern = "mcp__clawtrate__message_bot";
  const lines = [
    { text: OWN_FIRST, of: "message_bot", to: [pattern] },
    { text: `${WEB_FIRST}\n${HOLDS}`, of: "web", to: ["web"] },
    { text: OWN_FIRST, of: "message_bot", to: [pattern], undone: true, undoneText: OFF },
  ].map(({ text, of, ...more }, at) =>
    message(`first-${at}`, at + 2, {
      ...{ role: "system", text },
      change: {
        ...{ changeId: `f${at}`, setting: `asks-first:otto:${of}`, botId: "otto", from: [] },
        ...{ undone: false, ...more },
      },
    }),
  );
  return { ...held, messages: [...held.messages, ...lines] };
}

/** A routine's run that asks before the same change. */
const asking = (prompt = ASKS): TaskRecord =>
  record(
    {
      turns: [
        {
          id: "turn-1",
          taskId: TASK,
          messageId: "asked",
          status: "running",
          canSteer: false,
          stopRequested: false,
          createdAt: AT - 59_000,
          startedAt: AT - 58_000,
          endedAt: null,
          failureKind: null,
          failureMessage: null,
          resetsAt: null,
          stopReason: null,
          handed: true,
        },
      ],
      requests: [
        {
          id: "tool-setting:new-bots-start:codex:1",
          taskId: TASK,
          turnId: "turn-1",
          kind: "approval",
          prompt,
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Don't allow" },
          ],
          status: "open",
          answer: null,
          createdAt: AT - 50_000,
        },
      ],
    },
    { checkInId: "tidy" },
  );

async function show(page: Page, held: TaskRecord, theme: Theme) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: { ...state.connection, canApprove: true },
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
  return page.getByTestId("transcript");
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A bot's change to a setting on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      for (const [name, title, change, words, undo] of [
        ["changed", "says it, with Undo", {}, SAID, true],
        [
          "undone",
          "says what is back once undone",
          { undone: true, undoneText: BACK },
          BACK,
          false,
        ],
        ["replaced", "has no Undo after a newer change", { replacedBy: "p1" }, SAID, false],
      ] as const)
        test(`#3873: its line ${title}`, async ({ page }) => {
          const line = (await show(page, changed(change), theme)).getByTestId("engine-line");
          await expect(line.getByRole("status")).toHaveText(words);
          const button = line.getByRole("button");
          await expect(button).toHaveCount(undo ? 1 : 0);
          if (undo) {
            await expect(button).toHaveText("Undo");
            await expect(button).toHaveAccessibleName(`Undo: ${SAID}`);
          }
          await picture(line, `setting-change-${name}-${theme}-${size.name}.png`);
        });

      if (theme === "dark")
        test("#9096: a bot that turned T3 Code off says so for every bot, with Undo, and that it is on again", async ({
          page,
        }) => {
          const off = (more: Partial<NonNullable<Message["change"]>>) => {
            const held = changed({ setting: "t3-code:every-bot", from: true, to: false, ...more });
            const [asked, line] = held.messages;
            return {
              ...held,
              messages: [
                { ...asked!, text: "Turn T3 Code off." },
                { ...line!, text: T3_OFF },
              ],
            };
          };
          const line = (await show(page, off({}), theme)).getByTestId("engine-line");
          await expect(line.getByRole("status")).toHaveText(T3_OFF);
          await expect(line.getByRole("button")).toHaveAccessibleName(`Undo: ${T3_OFF}`);
          await picture(line, `setting-change-t3-code-off-dark-${size.name}.png`);
          await show(page, off({ undone: true, undoneText: T3_BACK }), theme);
          await expect(line.getByRole("status")).toHaveText(T3_BACK);
          await expect(line.getByRole("button")).toHaveCount(0);
          await picture(line, `setting-change-t3-code-undone-dark-${size.name}.png`);
        });

      if (theme === "dark")
        test("#5129: a bot that asks first from now on says so, with what makes it hold in small under it", async ({
          page,
        }) => {
          const chat = await show(page, askedFirst(), theme);
          const lines = chat.getByTestId("engine-line");
          await expect(lines.getByRole("status")).toHaveText([
            OWN_FIRST,
            `${WEB_FIRST}${HOLDS}`,
            OFF,
          ]);
          await expect(lines.getByRole("button")).toHaveCount(2);
          await expect(lines.nth(1).getByRole("button")).toHaveAccessibleName(`Undo: ${WEB_FIRST}`);
          const [line, more] = await Promise.all([
            lines.nth(1).getByRole("status").boundingBox(),
            lines.nth(1).getByText(HOLDS, { exact: true }).boundingBox(),
          ]);
          expect(more!.y).toBeGreaterThan(line!.y + 10);
          await picture(chat, `setting-change-asks-first-dark-${size.name}.png`);
        });

      if (theme === "dark")
        test("#3873: an add that goes on after a Stop says so on a line", async ({ page }) => {
          const held = record({}, { text: "Add my mini-2." });
          const said = message("goes-on", 2, { role: "system", text: GOES_ON });
          const messages = [...held.messages, said];
          const line = (await show(page, { ...held, messages }, theme)).getByText(GOES_ON, {
            exact: true,
          });
          await expect(line).toBeVisible();
          await expect(line.getByRole("button")).toHaveCount(0);
          await picture(line, `computer-add-goes-on-dark-${size.name}.png`);
        });

      if (theme === "dark")
        test("#3873: a card that gives more says how far its yes goes under the question", async ({
          page,
        }) => {
          const held = asking(FREE.join("\n"));
          const card = (await show(page, held, theme)).getByTestId("approval-card");
          await expect(card.locator(".request-title")).toHaveText(FREE[0]!);
          await expect(card.locator(".request-reason")).toHaveText(FREE[1]!);
          await expect(card.locator(".request-actions button")).toHaveText([
            "Allow",
            "Don't allow",
          ]);
          await expect(card.locator("summary")).toHaveCount(0);
          await picture(card, `setting-change-card-reach-dark-${size.name}.png`);
        });

      test("#3873: a routine's run asks first, with Allow and Don't allow and never for good", async ({
        page,
      }) => {
        const card = (await show(page, asking(), theme)).getByTestId("approval-card");
        await expect(card.getByText(ASKS, { exact: true })).toBeVisible();
        await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Don't allow"]);
        await picture(card, `setting-change-card-${theme}-${size.name}.png`);
      });
    });
  }
}
