// An action card on the engine, against approved baselines, dark, at 1440 and at phone width.
// With commands shown, a card opened while the turn runs stays where it was tapped, above the bot's
// reply and 8 px from it, as the turn ends, and the reply is drawn once; its Raw names the
// command's arguments as Readable does. With commands hidden, the run line stays after the reply
// and its list opens under it. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts), and Raw's answer is the engine client's own read
// of it (packages/engine-client/src/commands/extras.ts). A Codex bot's failed tool call carries
// the reason the Codex adapter keeps (packages/agents/test/codex/failed-tool.test.ts); a failed
// make_bot outside Otto's main chat offers to open it (packages/core/src/main-conversation.ts).
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, StepRead, Transcript } from "../packages/core/src/index.ts";
import type { Message, RequestAction, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import { EXTRA_COMMANDS } from "../packages/engine-client/src/commands/extras.ts";
import { withoutOwn, type TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const COMMAND = "cat AGENTS.md";
const OUTPUT = "# Otto\nKeep the disks under 80% full.";
const REPLY = "Your instructions say to keep the disks under 80% full.";

const AT = NOW.getTime();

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

/** Otto's record of one turn: it read its instructions with a command, then replied. */
function record(ended: boolean): TaskRecord {
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: ended ? "finished" : "running",
    canSteer: !ended,
    stopRequested: false,
    createdAt: AT - 60_000,
    startedAt: AT - 59_000,
    endedAt: ended ? AT - 50_000 : null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const item: WorkItem = {
    id: "read-instructions",
    turnId: turn.id,
    taskId: TASK,
    kind: "command",
    status: "completed",
    title: COMMAND,
    detail: OUTPUT,
    ordinal: 1,
  };
  return {
    sequence: 5,
    task: null,
    messages: [
      message({ id: "asked", role: "person", text: "Read your instructions" }),
      // It came into the turn after the turn's one command, as the engine keeps it.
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
    items: [item],
    requests: [],
    earlier: false,
    live: {},
  };
}

/** What Raw reads: the engine client's own answer, from the same record. */
async function rawRead(held: TaskRecord): Promise<StepRead | null> {
  const item = held.items[0]!;
  const client = {
    record: () => held,
    // Made up: the client's own credential, which nothing in this record repeats.
    hideOwn: (text: string) => withoutOwn(text, "owner-secret-made-up-0000"),
    read: async () => ({ item, cut: false }),
  };
  return EXTRA_COMMANDS.readStepRaw({ type: "readStepRaw", key: TASK, stepId: `tool:${item.id}` }, {
    client,
    mine: (key: string) => key,
  } as never);
}

/** Otto's disk task as the engine folds the record, with Raw answered as the engine client reads it. */
async function onTurn(
  page: Page,
  held: TaskRecord,
  commands: "show" | "hide" = "show",
  theme: "dark" | "light" = "dark",
) {
  await openFixture(page, `${OPEN}${commands === "show" ? "&commands=show" : ""}`, theme);
  await onEngine(page);
  const raw = await rawRead(held);
  await page.evaluate((raw) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    const fixture = clawtrateFixture as Fixture & { invoke: (c: unknown) => Promise<unknown> };
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) =>
      (command as { type: string }).type === "readStepRaw" ? raw : invoke(command);
  }, raw);
  await turnIs(page, held);
}

/** The task's transcript as the engine folds the record, the turn running or ended. */
async function turnIs(page: Page, held: TaskRecord) {
  const folded = transcriptOf(TASK, { ...held, task: { botId: "otto" } as TaskRecord["task"] }, AT);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          // The engine's client names the computer its commands run on, as its connection does.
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

const REFUSED =
  "Otto makes new bots only from its main chat. To get there, choose Otto in the sidebar, " +
  "above its tasks, or Otto's row on Home on the iPhone, then ask there.";

/** Otto's turn with one refused `make_bot` call, failed with the reason the adapter kept, if any. */
function refused(detail: string | null): TaskRecord {
  const held = record(true);
  const item: WorkItem = {
    ...held.items[0]!,
    id: "make-bot",
    kind: "tool_call",
    status: "failed",
    title: "clawtrate: make_bot",
    detail,
  };
  return { ...held, items: [item] };
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** The command's card, opened where it is, on Readable. */
async function opened(page: Page) {
  const card = transcript(page)
    .locator("details.card.action")
    .filter({ has: page.locator(`:scope > summary[aria-label*="${COMMAND}"]`) });
  await card.locator(":scope > summary").click();
  await expect(card.getByRole("tab", { name: "Readable" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return card;
}

/** The reply's bubble, drawn once, and how far below the card's end it starts. */
async function gapToReply(page: Page, card: Locator) {
  const reply = transcript(page).locator(".bubble", { hasText: REPLY });
  await expect(reply).toHaveCount(1);
  // A new card rises 4 px into place: measured where it comes to rest.
  await card.evaluate((node) => Promise.all(node.getAnimations().map((each) => each.finished)));
  const end = await card.evaluate((node) => node.getBoundingClientRect().bottom);
  const start = await reply.evaluate((node) => node.getBoundingClientRect().top);
  return { end, start };
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`An action card on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [action, title] of [
      [{ kind: "file_change", paths: ["notes/plan.md"] }, "Otto wants to change a file"],
      [{ kind: "command", command: COMMAND }, "Otto wants to run a command"],
      [undefined, "Otto asks for approval"],
    ] satisfies [RequestAction | undefined, string][]) {
      test(`F-721 the approval line above the composer for ${action?.kind ?? "an unknown action"}`, async ({
        page,
      }) => {
        const held = record(false);
        held.items = [];
        held.messages = [message({ id: "asked", role: "person", text: "Update the plan." })];
        held.requests = [
          {
            id: "approval",
            taskId: TASK,
            turnId: "turn-1",
            kind: "approval",
            status: "open",
            createdAt: AT,
            prompt: "Update the plan",
            answer: null,
            ...(action && { action }),
            options: [
              { id: "accept", label: "Allow" },
              { id: "decline", label: "Deny" },
            ],
          },
        ];
        await openFixture(page, OPEN);
        await onEngine(page);
        await turnIs(page, held);
        const card = transcript(page).getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText(title);
        await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
          action ? title : "Otto needs your approval",
        );
      });
    }

    test("F-721 the Mac asks once in the chat and offers the missing permission", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Write a note in TextEdit." })];
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, held);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
        }));
      });
      await settle(page);
      await expect(transcript(page).getByTestId("approval-card")).toHaveCount(0);
      for (const [computer, prompt] of [
        ["consent", "Otto wants to use this Mac"],
        ["accessibility", "Allow Accessibility for Clawtrate"],
        ["recording", "Allow Screen Recording for Clawtrate"],
      ] as const) {
        const consent = computer === "consent";
        held.requests = [
          {
            id: computer,
            taskId: TASK,
            turnId: "turn-1",
            kind: "approval",
            status: "open",
            createdAt: AT,
            prompt,
            answer: null,
            action: { kind: "access", computer },
            options: consent
              ? [
                  { id: "allow_once", label: "Allow for this task" },
                  { id: "always_allow", label: "Always allow" },
                ]
              : [{ id: "allow_once", label: "Open System Settings" }],
          },
        ];
        await turnIs(page, held);
        const card = transcript(page).getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText(prompt);
        await expect(card.getByRole("button")).toHaveText(
          consent ? ["Allow for this task", "Always allow"] : ["Open System Settings"],
        );
        await expect(page.getByTestId("needs-you")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`mac-${computer}-dark-${size.name}.png`);
        await card.getByRole("button").first().press("Enter");
        await expect
          .poll(() =>
            page.evaluate(() =>
              (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
                .filter((command) => command.type === "resolveApproval")
                .at(-1),
            ),
          )
          .toMatchObject({ approvalId: `turn-1:${computer}`, decision: "allow-once" });
      }
    });

    test("opened while the turn runs, it stays above the reply, 8 px apart, as the turn ends", async ({
      page,
    }) => {
      await onTurn(page, record(false));
      const card = await opened(page);
      // The line says the command; Readable doesn't say it again (#2428).
      await expect(card.locator(":scope > summary .action-detail")).toHaveText("AGENTS.md");
      await expect(card.getByRole("tabpanel")).not.toContainText("Command");
      if (size.phone) {
        // F-430 #2811: at phone width the command is one line in one typeface, not "cat" beside
        // the icon over "AGENTS.md".
        const program = card.locator(":scope > summary .action-object");
        const rest = card.locator(":scope > summary .action-detail .mono");
        const [a, b] = [(await program.boundingBox())!, (await rest.boundingBox())!];
        expect(Math.abs(a.y + a.height - (b.y + b.height))).toBeLessThanOrEqual(1);
        expect(b.x).toBeGreaterThan(a.x + a.width);
        const face = (locator: Locator) =>
          locator.evaluate((node) => {
            const style = getComputedStyle(node);
            return `${style.fontFamily} ${style.fontSize}`;
          });
        expect(await face(program)).toBe(await face(rest));
      }
      await settle(page);
      const running = await gapToReply(page, card);
      expect(running.start - running.end).toBe(8);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-running-dark-${size.name}.png`);
      await turnIs(page, record(true));
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(1);
      await expect(card.getByRole("tab", { name: "Readable" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      // Moved into history's row, it neither rises nor fades in again.
      await expect(card).not.toHaveAttribute("data-fresh");
      await expect(card).toHaveAttribute("data-kept");
      await settle(page);
      const ended = await gapToReply(page, card);
      // Nothing moved as the turn ended.
      expect(ended).toEqual(running);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-ended-dark-${size.name}.png`);
    });

    test("F-293: opened cold, the command's details sit between its summary and the reply", async ({
      page,
    }) => {
      await onTurn(page, record(true));
      const card = await opened(page);
      await settle(page);
      const summary = await card.locator(":scope > summary").boundingBox();
      const panel = await card.getByRole("tabpanel").boundingBox();
      expect(panel!.y).toBeGreaterThanOrEqual(summary!.y + summary!.height);
      const { start, end } = await gapToReply(page, card);
      expect(start).toBeGreaterThan(end);
    });

    test("F-293: opened cold, each command stays between the messages around it", async ({
      page,
    }) => {
      const held = record(true);
      const [asked, reply] = held.messages;
      const intro = "I’ll check my instructions.";
      const last = "The disk is 64% full.";
      await onTurn(page, {
        ...held,
        messages: [
          asked!,
          { ...reply!, id: "intro", text: intro, callsBefore: 0 },
          { ...reply!, ordinal: 3 },
          { ...reply!, id: "last", text: last, ordinal: 4, callsBefore: 2 },
        ],
        items: [
          ...held.items,
          { ...held.items[0]!, id: "disk", title: "df -h", detail: "64% used", ordinal: 2 },
        ],
      });
      const card = await opened(page);
      await page.mouse.move(0, 0);
      await settle(page);
      const rows = transcript(page).locator(".bubble, details.card.action");
      await expect(rows).toHaveText([
        "Read your instructions",
        intro,
        /AGENTS\.md/,
        REPLY,
        /df\s*-h/,
        last,
      ]);
      const { start, end } = await gapToReply(page, card);
      expect(start).toBeGreaterThan(end);
      await expect(page).toHaveScreenshot(`engine-action-card-cold-dark-${size.name}.png`);
    });

    test("with commands hidden, the run line stays after the reply and its list opens under it", async ({
      page,
    }) => {
      await onTurn(page, record(true), "hide");
      const line = transcript(page).getByTestId("run-line");
      await line.locator("summary").first().click();
      const listed = line.getByText("Ran a command");
      await expect(listed).toBeVisible();
      const reply = transcript(page).locator(".bubble", { hasText: REPLY });
      await expect(reply).toHaveCount(1);
      const replyEnd = await reply.evaluate((node) => node.getBoundingClientRect().bottom);
      const lineTop = await line.evaluate((node) => node.getBoundingClientRect().top);
      expect(lineTop).toBeGreaterThan(replyEnd);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-hidden-dark-${size.name}.png`);
    });

    test("a Codex bot's failed tool call says why it failed, or that nothing was recorded", async ({
      page,
    }) => {
      for (const [error, name] of [
        [REFUSED, "reason"],
        [null, "no-result"],
      ] as const) {
        await onTurn(page, refused(error));
        const card = transcript(page).locator("details.card.action");
        await card.locator(":scope > summary").click();
        await expect(card).toContainText("Failed");
        await expect(card.getByRole("tabpanel")).toContainText(
          error ?? "No result was recorded for this action.",
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-action-card-failed-${name}-dark-${size.name}.png`,
        );
      }
    });

    test("F-726: a make_bot call refused outside Otto's main chat offers to open it, and opens it", async ({
      page,
    }) => {
      await onTurn(page, refused(REFUSED), "hide");
      await transcript(page).getByTestId("run-line").locator(":scope > summary").click();
      const card = transcript(page).locator('[data-testid="tool-call"][data-call="make-bot"]');
      await card.locator(":scope > summary").click();
      const open = card.getByRole("button", { name: "Open chat with Otto" });
      await expect(open).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-main-chat-dark-${size.name}.png`);
      const current = page.locator('[data-testid="task"][aria-current="true"]');
      await expect(current).toHaveCount(1);
      await open.click();
      await expect(current).toHaveCount(0);
      await expect(page.getByTestId("open-main-chat")).toHaveCount(0);
    });

    test("its Raw names the command's arguments, as Readable does", async ({ page }) => {
      await onTurn(page, record(true));
      const card = await opened(page);
      await card.getByRole("tab", { name: "Raw" }).click();
      await expect(card.getByRole("region", { name: "What this Mac sent" })).toBeVisible();
      await expect(card.getByText("Arguments", { exact: true })).toBeVisible();
      await expect(card).toContainText(`"command": "${COMMAND}"`);
      await expect(card).not.toContainText("names no arguments");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-raw-dark-${size.name}.png`);
    });
  });
}

/** The first turn stopped during a read. Its next attempt is still running. */
function ownCalls(): TaskRecord {
  const held = record(false);
  const first: Turn = {
    ...held.turns[0]!,
    status: "stopped",
    canSteer: false,
    endedAt: AT - 40_000,
  };
  const next = {
    ...held.turns[0]!,
    id: "turn-2",
    messageId: "again",
    createdAt: AT - 20_000,
    startedAt: AT - 19_000,
  };
  const read: WorkItem = {
    ...held.items[0]!,
    id: "read",
    kind: "tool_call",
    title: "clawtrate: read_task",
    detail: "The task has three messages.",
  };
  return {
    ...held,
    messages: [
      { ...held.messages[0]!, text: "Check the notes from my other tasks." },
      message({
        id: "again",
        role: "person",
        text: "Try the last task again.",
        ordinal: 2,
        createdAt: next.createdAt,
      }),
    ],
    turns: [first, next],
    items: [
      read,
      { ...read, id: "future", title: "clawtrate: future_tool", ordinal: 2 },
      { ...held.items[0]!, ordinal: 3 },
      {
        ...read,
        id: "failed",
        ordinal: 4,
        title: "mcp__clawtrate__read_task",
        status: "failed",
        detail: "Task not found.",
      },
      { ...read, id: "stopped", ordinal: 5, status: "interrupted", detail: null },
      {
        ...read,
        id: "running",
        turnId: next.id,
        title: "mcp__clawtrate__read_task",
        status: "running",
        detail: null,
        startedAt: AT - 7_000,
      },
    ],
  };
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of ["dark", "light"] as const) {
    if (size.phone && theme === "light") continue;
    test.describe(`Tool marks at ${size.name} in ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("only the engine's tool rows carry the mark, in all four states", async ({ page }) => {
        await onTurn(page, ownCalls(), "show", theme);
        const summary = (id: string) => transcript(page).locator(`[data-call="${id}"] > summary`);
        for (const [id, label] of [
          ["read", "Read a task"],
          ["future", "Used a tool"],
          ["failed", "Failed to read a task"],
          ["stopped", "Stopped reading a task"],
          ["running", "Reading a task"],
        ] as const) {
          const row = summary(id);
          await expect(row.getByAltText("Clawtrate")).toBeVisible();
          await expect(row.locator(".action-object")).toHaveText(label);
          await expect(row).toHaveAccessibleName(new RegExp(`^${label} · Clawtrate(,|$)`));
        }
        await expect(summary("failed")).toHaveText("Failed to read a task Task not found.");
        await expect(summary("stopped")).toHaveText("Stopped reading a task");
        await expect(summary("running").locator(".action-elapsed")).toHaveText("0:07");
        const live = transcript(page).getByTestId("status-line");
        await expect(live.getByTestId("status-phrase")).toHaveText("Reading a task");
        await expect(live.getByTestId("status-actions")).toHaveText("· 1 action");
        await expect(live.locator(".status-elapsed")).toHaveText("· 0:19");
        const ordinary = summary("read-instructions");
        await expect(ordinary.locator("img")).toHaveCount(0);
        await expect(ordinary).toHaveAccessibleName("Ran cat AGENTS.md, done");
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-action-card-tool-marks-${theme}-${size.name}.png`,
        );
        await summary("read").click();
        await expect(transcript(page).getByRole("tabpanel")).toContainText(
          "The task has three messages.",
        );
        await transcript(page).getByRole("tab", { name: "Raw" }).click();
        await expect(transcript(page).getByRole("tabpanel")).toContainText("clawtrate: read_task");
      });
    });
  }
}
