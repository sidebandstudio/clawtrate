// An action card on the engine, against approved baselines, dark, at 1440 and at phone width.
// With commands shown, the turn's actions are one block under its working line, and then under the
// line it ends with (#4730): a card opened while the turn runs stays where it was tapped, under the
// bot's reply, as the turn ends, and the reply is drawn once; its Raw names the command's arguments
// as Readable does. With commands hidden, the reply has no run line and none of its actions. The transcript is the engine client's fold of a made-up record
// (packages/engine-client/src/fold/transcript.ts), and Raw's answer is the engine client's own read
// of it (packages/engine-client/src/commands/extras.ts). A Codex bot's failed tool call carries
// the reason the Codex adapter keeps (packages/agents/test/codex/failed-tool.test.ts); a failed
// make_bot outside Otto's main chat offers to open it (packages/core/src/main-conversation.ts).
import { pairedMac } from "./paired-mac.ts";
import { test, type Locator, type Page } from "@playwright/test";
import { commandDoes } from "../packages/core/src/command-title.ts";
import type { ClawtrateState, StepRead, Transcript } from "../packages/core/src/index.ts";
import type { Message, RequestAction, Turn, WorkItem } from "../packages/engine/src/wire/frames.ts";
import { EXTRA_COMMANDS } from "../packages/engine-client/src/commands/extras.ts";
import { withoutOwn, type TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  openRunActions,
  picture,
  settle,
  SIZES,
} from "./fixture.ts";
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
  extra = "",
) {
  await openFixture(page, `${OPEN}${commands === "show" ? "&commands=show" : ""}${extra}`, theme);
  await onEngine(page);
  const raw = held.items.length > 0 ? await rawRead(held) : null;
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

/** A command Otto asks to run, exactly as it would run it. */
const EXACT = {
  kind: "command",
  command: "df -h /srv",
  reason: "To see how full the disks are.",
  exact: true,
} as const satisfies RequestAction;

/** Otto's approval of `EXACT`, open or answered. */
const exactApproval = (status: string, answer: unknown): TaskRecord["requests"][number] => ({
  id: "approval",
  taskId: TASK,
  turnId: "turn-1",
  kind: "approval",
  status,
  createdAt: AT,
  prompt: "Run df -h /srv",
  answer,
  action: EXACT,
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Deny" },
  ],
  ...(answer === null ? {} : { answeredAt: AT }),
});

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
    engineTool: "make_bot",
  };
  return { ...held, items: [item] };
}

const NOTE = "note://harbour/tides/2026/november/week-46/the-evening-tides-at-the-gate.md";

/** Otto's turn with calls of connected services' tools: done, failed, and one a program names whole. */
function services(): TaskRecord {
  const held = record(true);
  const call = (ordinal: number, title: string, service: WorkItem["service"], more = {}) => ({
    ...held.items[0]!,
    ...{ id: `call-${ordinal}`, kind: "tool_call", title, detail: null, ordinal, service },
    ...more,
  });
  const items = [
    call(1, "ListMcpResourcesTool", { name: "shelf" }),
    call(2, "ReadMcpResourceTool", { name: "shelf", address: NOTE }),
    call(3, "mcp__shelf__get_note", { name: "shelf", tool: "get_note" }),
    call(
      4,
      "mcp__shelf__save_note",
      { name: "shelf", tool: "save_note" },
      { status: "failed", detail: "The shelf is read only." },
    ),
    call(5, "shelf_get_note", { tool: "shelf_get_note" }),
  ] as WorkItem[];
  const [asked, replied] = held.messages;
  return { ...held, items, messages: [asked!, { ...replied!, callsBefore: 5, ordinal: 6 }] };
}

const FOLDER = "/srv/clawtrate/bots/otto";
const SHEET = "Read the sheet in Delivery.xlsx";
/** Commands Otto ran, each with the bot's own words for it, if any. */
const COMMANDS: readonly (readonly [command: string, description?: string])[] = [
  [`unzip -p "${FOLDER}/Delivery.xlsx" xl/worksheets/sheet1.xml | head -c 400`, SHEET],
  [`cat -n "${FOLDER}/north/list.md"`],
  [`cat -n "${FOLDER}/south/list.md"`],
  ["cat -n /srv/old/list.md", "Read the list"],
  [`cd "${FOLDER}" && cat north/list.md && rm -f south/list.md`, "Read the list"],
];

/** Otto's turn with `COMMANDS`, as an engine that says what each does sends it, or one before it. */
function commandRows(says: boolean): TaskRecord {
  const held = record(true);
  const items = COMMANDS.map(([title, said], at) => {
    const does = says && commandDoes(title, { folder: FOLDER, ...(said && { said }) });
    return {
      ...held.items[0]!,
      id: `command-${at}`,
      title,
      detail: "ok",
      ordinal: at + 1,
      ...(does && { does }),
    };
  });
  const [asked, replied] = held.messages;
  return {
    ...held,
    items,
    messages: [asked!, { ...replied!, callsBefore: 5, ordinal: 6 }],
  };
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** The command's card, opened in its run's block, on Readable. */
async function opened(page: Page) {
  await openRunActions(page);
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

/** The reply's bubble, drawn once, and the card under it: where each stands in the window. */
async function places(page: Page, card: Locator) {
  const reply = transcript(page).locator(".bubble", { hasText: REPLY });
  await expect(reply).toHaveCount(1);
  // A new card rises 4 px into place: measured where it comes to rest.
  await card.evaluate((node) => Promise.all(node.getAnimations().map((each) => each.finished)));
  const box = (locator: Locator) =>
    locator.evaluate((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return { top, bottom };
    });
  return { reply: await box(reply), card: await box(card) };
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`An action card on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [action, title] of [
      [{ kind: "file_change", paths: ["notes/plan.md"] }, "Otto wants to change plan.md"],
      [{ kind: "command", command: COMMAND }, "Run cat AGENTS.md?"],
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

    for (const theme of ["dark", "light"] as const) {
      if (size.phone && theme === "light") continue;
      test(`#3705: an approval asks in plain words with the bot's reason, its command on the card and in Details, in ${theme}`, async ({
        page,
      }) => {
        const held = record(false);
        held.items = [];
        held.messages = [message({ id: "asked", role: "person", text: "Check the disks." })];
        held.requests = [exactApproval("open", null)];
        await openFixture(page, OPEN, theme);
        await onEngine(page);
        await turnIs(page, held);
        const card = transcript(page).getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText("Otto wants to run a command");
        await expect(card).toContainText(EXACT.reason);
        await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText([
          "Allow once",
          "Always allow",
          "Don't allow",
        ]);
        await expect(card.locator(".request-asked")).toHaveText(EXACT.command);
        const whole = card.locator(".request-inset code");
        await expect(whole).toBeHidden();
        await picture(card, `approval-engine-ask-${theme}-${size.name}.png`);
        await card.getByText("Details", { exact: true }).click();
        await expect(whole).toBeVisible();
        await expect(whole).toHaveText(EXACT.command);
        await picture(card, `approval-engine-details-${theme}-${size.name}.png`);
      });
    }

    test("#5725: a connected service's calls say what the bot used, in plain words, and open to the tool's own name", async ({
      page,
    }) => {
      await onTurn(page, services());
      await openRunActions(page);
      const rows = transcript(page).locator("details.card.action > summary");
      await expect(rows).toHaveCount(5);
      const says = await rows.evaluateAll((all) =>
        all.map((row) => row.getAttribute("aria-label")),
      );
      expect(says).toEqual([
        "Listed what shelf offers, done",
        "Read from shelf: note://harbour/tid…es-at-the-gate.md, done",
        "Used shelf: get note, done",
        "Couldn't use shelf: save note, The shelf is read only., failed",
        "Used shelf get note, done",
      ]);
      await picture(transcript(page), `service-rows-dark-${size.name}.png`);
      await rows.first().click();
      const card = transcript(page).locator("details.card.action").first();
      await card.getByRole("tab", { name: "Raw" }).click();
      await expect(card).toContainText("ListMcpResourcesTool");
    });

    for (const says of [true, false]) {
      const engine = says ? "says what a command does" : "doesn't say what a command does yet";
      test(`#6643: commands in a row from an engine that ${engine}, each row whole in its details`, async ({
        page,
      }) => {
        await onTurn(page, commandRows(says));
        await openRunActions(page);
        const fold = transcript(page).locator("details.card.action[data-fold]");
        await fold.locator(":scope > summary").click();
        const rows = fold.getByTestId("tool-call");
        await expect(rows).toHaveCount(COMMANDS.length);
        const names = await rows
          .locator(":scope > summary")
          .evaluateAll((all) => all.map((row) => row.getAttribute("aria-label")));
        expect(names).toEqual(
          says
            ? [
                "Read the sheet in Delivery.xlsx, done",
                "Ran cat north/list.md, done",
                "Ran cat south/list.md, done",
                "Ran cat /srv/old/list.md, done",
                "Ran: Delete south/list.md, done",
              ]
            : [
                `Ran unzip -p "${FOLDER}/Delivery.xlsx" xl/worksheets/sheet1.xml | head -c 400, done`,
                `Ran cat -n "${FOLDER}/north/list.md", done`,
                `Ran cat -n "${FOLDER}/south/list.md", done`,
                "Ran cat -n /srv/old/list.md, done",
                "Ran cat north/list.md && rm -f south/list.md, done",
              ],
        );
        const beyond = await transcript(page).evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(beyond).toBeLessThanOrEqual(0);
        const scene = says ? "command-rows" : "command-rows-earlier-engine";
        await picture(transcript(page), `${scene}-dark-${size.name}.png`);
        await rows.last().locator(":scope > summary").click();
        await expect(rows.last()).toContainText(COMMANDS.at(-1)![0]);
      });
    }

    test("#1903: a failed service tool has a readable summary and keeps its error in Readable and Raw", async ({
      page,
    }) => {
      const held = record(true);
      const detail = "x_search needs a sign-in.";
      held.items = [
        {
          ...held.items[0]!,
          kind: "tool_call",
          status: "failed",
          title: "sample: x_search",
          service: { name: "sample", tool: "x_search" },
          detail,
        },
      ];
      await onTurn(page, held);
      await openRunActions(page);
      const card = transcript(page).getByTestId("tool-call");
      const row = card.locator("summary");
      await expect(row.locator(".action-detail")).toHaveText("x search needs a sign-in.");
      await expect(row).toHaveAccessibleName(
        "Couldn't use sample: x search, x search needs a sign-in., failed",
      );
      await picture(card, `service-error-dark-${size.name}.png`);
      await row.click();
      const panel = card.getByRole("tabpanel");
      await expect(panel).toContainText(detail);
      await card.getByRole("tab", { name: "Raw" }).click();
      await expect(panel).toContainText("sample: x_search");
      await expect(panel).toContainText(detail);
    });

    test("#3617: a command someone else has to allow offers no Allow and says who can", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Check the disks." })];
      held.requests = [
        {
          ...exactApproval("open", null),
          you: { answer: false, decline: true, team: true },
          canAnswer: [{ owner: true, name: "Robin" }],
        },
      ];
      await openFixture(page, OPEN);
      await onEngine(page);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "operate"], canManage: false },
        }));
      });
      await turnIs(page, held);
      const card = transcript(page).getByTestId("approval-card");
      await expect(card).toContainText("Only Robin can allow this.");
      await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText([
        "Don't allow",
      ]);
      await picture(card, `approval-engine-someone-elses-dark-${size.name}.png`);
    });

    test("#4187: a command that would close the person's accounts in the chat says so before Allow", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Check the disks." })];
      const { exact: _, ...once } = EXACT;
      const asked = exactApproval("open", null);
      held.requests = [{ ...asked, action: { ...once, closesAccounts: true } }];
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, held);
      const card = transcript(page).getByTestId("approval-card");
      await expect(card).toContainText(
        "If you allow this, Otto can't use your accounts in this chat any more.",
      );
      await picture(card, `approval-engine-closes-dark-${size.name}.png`);
    });

    test("#4187: a command whose chat can't use the person's accounts any more says so before Allow", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Check the disks." })];
      const { exact: _, ...once } = EXACT;
      held.requests = [{ ...exactApproval("open", null), action: once, accountsClosed: true }];
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, held);
      const card = transcript(page).getByTestId("approval-card");
      await expect(card).toContainText("This chat can't use your accounts any more.");
      await expect(card).not.toContainText("If you allow this");
      await picture(card, `approval-engine-closed-accounts-dark-${size.name}.png`);
    });

    test("#3705: an older engine's connector approval asks only about this send", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Send the update." })];
      held.requests = [
        {
          ...exactApproval("open", null),
          prompt: "Send the update",
          action: { kind: "tool", tool: "mcp__mail__send", exact: true },
        },
      ];
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, held);
      const card = transcript(page).getByTestId("approval-card");
      await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText([
        "Allow",
        "Don't allow",
      ]);
      await picture(card, `approval-engine-connector-dark-${size.name}.png`);
    });

    test("#3705: after Always allow the card is one line that says what was allowed, with Rules", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Check the disks." })];
      held.requests = [exactApproval("answered", { optionId: "accept", always: true })];
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, held);
      const line = transcript(page).getByTestId("approval-card");
      await expect(line).toHaveText(
        `Otto was allowed to run ${EXACT.command} without asking. Rules`,
      );
      await expect(line.getByRole("button", { name: "Rules" })).toBeVisible();
      await picture(line, `approval-engine-always-dark-${size.name}.png`);
    });

    test("#3348: the first Mac Allow discloses where the app will be installed", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Write a note in TextEdit." })];
      held.requests = [
        {
          id: "install",
          taskId: TASK,
          turnId: "turn-1",
          kind: "approval",
          status: "open",
          createdAt: AT,
          prompt: "Otto wants to use this Mac",
          answer: null,
          action: {
            kind: "access",
            computer: "consent",
            installClawtrate: true,
            macAccess: "checking",
          },
          options: [
            { id: "allow_run", label: "Allow for this run" },
            { id: "allow_once", label: "Allow for this task" },
            { id: "always_allow", label: "Always allow" },
          ],
        },
      ];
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
      const card = transcript(page).getByTestId("approval-card");
      const info = card.getByRole("button", { name: "About this access" });
      for (const mac of ["this Mac", "Studio Mac"]) {
        const where = mac === "this Mac" ? "local" : "paired";
        if (where === "paired") await pairedMac(page);
        await expect(card.getByRole("heading")).toHaveText(`Otto wants to use ${mac}`);
        // Said with the "i" closed: what it could do, and that a yes installs the app there.
        await expect(card.locator(".request-summary")).toHaveText([
          `See ${mac}’s screen, click and type`,
          `Allow installs Clawtrate on ${mac}.`,
        ]);
        await expect(card.getByRole("note")).toHaveCount(0);
        await picture(card, `mac-${where}-install-dark-${size.name}.png`);
        await info.click();
        await expect(card.getByRole("note")).toHaveText(
          "Clawtrate runs without opening a window. Allow for this run ends when Otto is done. " +
            "Allow for this task and Always allow last until you turn them off.",
        );
        await picture(card, `mac-${where}-install-info-dark-${size.name}.png`);
        await page.keyboard.press("Escape");
        await expect(card.getByRole("note")).toHaveCount(0);
      }
      await pairedMac(page, "read");
      await expect(card.getByRole("button")).toHaveCount(0);
      await pairedMac(page, "manager", "A".repeat(100));
      await info.click();
      await expect(card.getByRole("note")).toBeVisible();
      await expect(card.locator(".request-summary").last()).toContainText("A".repeat(100));
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.keyboard.press("Escape");
      await pairedMac(page);
      await card.getByRole("button", { name: "Allow for this task" }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
              .filter((c) => c.type === "resolveApproval")
              .at(-1),
          ),
        )
        .toMatchObject({
          approvalId: "turn-1:install",
          decision: "allow-once",
          installClawtrate: true,
        });
      await expect(card).toHaveCount(0);
      const request = held.requests[0]!;
      const success = transcript(page).getByText(
        "Otto was allowed in Clawtrate to use Studio Mac for this task.",
        { exact: true },
      );
      const closed = transcript(page).getByText("Otto's request to use Studio Mac is closed.", {
        exact: true,
      });
      const ready = transcript(page).getByText("Getting Studio Mac ready…", { exact: true });
      // The answer can arrive well before a download or final inspection finishes.
      for (const status of ["answered", "closed"] as const) {
        await turnIs(page, {
          ...held,
          requests: [{ ...request, status, answer: { optionId: "allow_once" } }],
        });
        await expect(success).toHaveCount(0);
        await expect(closed).toHaveCount(status === "closed" ? 1 : 0);
        await expect(ready).toHaveCount(status === "answered" ? 1 : 0);
        if (status === "answered") await picture(ready, `mac-paired-ready-dark-${size.name}.png`);
      }
      await turnIs(page, {
        ...held,
        requests: [
          {
            ...request,
            status: "answered",
            answer: { optionId: "allow_once" },
            action: { ...request.action!, macAccess: "granted" },
          },
        ],
      });
      await expect(success).toBeVisible();
    });

    test("#4292: focus on Allow goes to the line that says the Mac is getting ready, and stays", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Write a note in TextEdit." })];
      const request: TaskRecord["requests"][number] = {
        id: "consent",
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        status: "open",
        createdAt: AT,
        prompt: "Otto wants to use this Mac",
        answer: null,
        action: { kind: "access", computer: "consent", macAccess: "checking" },
        options: [
          { id: "allow_run", label: "Allow for this run" },
          { id: "allow_once", label: "Allow for this task" },
          { id: "always_allow", label: "Always allow" },
        ],
      };
      await openFixture(page, OPEN);
      await onEngine(page);
      await turnIs(page, { ...held, requests: [request] });
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: Fixture & { invoke: (command: { type: string }) => Promise<unknown> };
        };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
        }));
        // The press stays out: the engine's record of the answer comes before the answer to it.
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = (command) =>
          command.type === "resolveApproval" ? new Promise(() => {}) : invoke(command);
      });
      const allow = transcript(page).getByRole("button", { name: "Allow for this task" });
      await expect(allow).toBeEnabled();
      await allow.focus();
      await page.keyboard.press("Enter");
      await expect(allow).toBeDisabled();
      // Time for the browser to drop the focus of a button that can't hold it.
      await settle(page);
      const answered = { ...request, status: "answered", answer: { optionId: "allow_once" } };
      await turnIs(page, { ...held, requests: [answered as typeof request] });
      const line = (words: string) => transcript(page).getByText(words, { exact: true });
      await expect(line("Getting this Mac ready…")).toBeFocused();
      const granted = { ...answered, action: { ...request.action!, macAccess: "granted" } };
      await turnIs(page, { ...held, requests: [granted as typeof request] });
      await expect(
        line("Otto was allowed in Clawtrate to use this Mac for this task."),
      ).toBeFocused();
    });

    test("#3348: reinstalling on a Mac preserves access and waits for confirmation", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Write a note in TextEdit." })];
      const request: TaskRecord["requests"][number] = {
        id: "reinstall",
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        status: "open",
        createdAt: AT,
        prompt: "Otto wants to use this Mac",
        answer: null,
        action: {
          kind: "access",
          computer: "consent",
          installClawtrate: true,
          reinstallFor: "Otto",
          macAccess: "checking",
        },
        options: [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Stop" },
        ],
      };
      const show = (update: Partial<typeof request>) =>
        turnIs(page, { ...held, requests: [{ ...request, ...update }] });
      await openFixture(page, OPEN);
      await onEngine(page);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
        fixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
        }));
      });
      const card = transcript(page).getByTestId("approval-card");
      for (const mac of ["this Mac", "Studio Mac"]) {
        const where = mac === "this Mac" ? "local" : "paired";
        if (where === "paired") await pairedMac(page);
        await show({});
        await expect(card.getByRole("heading")).toHaveText(`Otto wants to use ${mac}`);
        await expect(card).toContainText(
          `Otto can already see ${mac}’s screen, click and type. Allow installs Clawtrate on it again.`,
        );
        await expect(card.locator(".request-actions button")).toHaveText(["Allow", "Stop"]);
        await picture(card, `mac-${where}-reinstall-dark-${size.name}.png`);
        await card.getByRole("button", { name: "About installing Clawtrate" }).click();
        await expect(card.getByRole("note")).toContainText(`installs Clawtrate on ${mac}`);
        await page.keyboard.press("Escape");
        const allowed = { status: "answered", answer: { optionId: "allow_once" } };
        const done = transcript(page).getByText(
          `Clawtrate was installed on ${mac} again. Otto could already use it in every task.`,
          { exact: true },
        );
        for (const status of ["skipped", "closed", "answered"]) {
          await show({ ...allowed, status });
          await expect(card).toHaveCount(0);
          await expect(
            transcript(page).getByText("Computer use stopped.", { exact: true }),
          ).toHaveCount(status === "skipped" ? 1 : 0);
          await expect(
            transcript(page).getByText(`Getting ${mac} ready…`, { exact: true }),
          ).toHaveCount(status === "answered" ? 1 : 0);
          await expect(done).toHaveCount(0);
        }
        await show({
          ...allowed,
          action: { ...request.action!, macAccess: "granted" },
        });
        await expect(done).toBeVisible();
        await picture(done, `mac-${where}-reinstalled-dark-${size.name}.png`);
      }
      await show({});
      await pairedMac(page, "read");
      await expect(card.getByRole("button")).toHaveCount(0);
      await pairedMac(page, "manager", "A".repeat(100));
      await expect(card.locator(".request-summary")).toContainText("A".repeat(100));
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await card.getByRole("button", { name: "Stop", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
              .filter((command) => command.type === "resolveApproval")
              .at(-1),
          ),
        )
        .toMatchObject({ approvalId: "turn-1:reinstall", decision: "deny" });
      // The fixture resolves Stop after sending it. Let it finish before reusing the request id.
      await expect(
        transcript(page).getByText("Computer use stopped.", { exact: true }),
      ).toBeVisible();
      // #3617: a Manager, whose no the engine takes and whose yes it doesn't.
      await pairedMac(page);
      await show({
        you: { answer: false, decline: true, team: true },
        canAnswer: [{ owner: true, name: "Robin" }],
      });
      await expect(card.locator(".request-ended")).toHaveText("Only Robin can allow this.");
      await expect(card.locator(".request-actions button")).toHaveText(["Stop"]);
      await picture(card, `mac-paired-reinstall-stop-dark-${size.name}.png`);
    });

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
                  { id: "allow_run", label: "Allow for this run" },
                  { id: "allow_once", label: "Allow for this task" },
                  { id: "always_allow", label: "Always allow" },
                ]
              : [{ id: "allow_once", label: "Open System Settings" }],
          },
        ];
        await turnIs(page, held);
        const card = transcript(page).getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText(prompt);
        await expect(card.locator(".request-actions button")).toHaveText(
          consent
            ? ["Allow for this run", "Allow for this task", "Always allow", "Don't allow"]
            : ["Open System Settings"],
        );
        await expect(page.getByTestId("needs-you")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`mac-${computer}-dark-${size.name}.png`);
        // Answering the local request also settles it for paired devices.
        // Check every pending state before sending the answer.
        await pairedMac(page);
        await expect(card.getByRole("heading")).toHaveText(
          consent ? "Otto wants to use Studio Mac" : prompt,
        );
        if (consent)
          await expect(card.locator(".request-summary")).toHaveText(
            "See Studio Mac’s screen, click and type",
          );
        await expect(card.locator(".request-actions button")).toHaveText(
          consent
            ? ["Allow for this run", "Allow for this task", "Always allow", "Don't allow"]
            : ["Open Settings on Studio Mac"],
        );
        if (!consent)
          await expect(
            card.getByText("Use Screen Sharing if you’re away from Studio Mac."),
          ).toBeVisible();
        await picture(card, `mac-paired-${computer}-dark-${size.name}.png`);
        const longName = "A".repeat(100);
        await pairedMac(page, "manager", longName);
        await expect(card.getByRole(consent ? "heading" : "button")).toContainText(longName);
        await expect
          .poll(() => card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
          .toBe(true);
        await pairedMac(page, "read");
        await expect(card.getByRole("button")).toHaveCount(0);
        await expect(card).toBeVisible();
        await page.evaluate(() => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          fixture.setState((state) => ({
            ...state,
            connection: {
              ...state.connection,
              computer: "this Mac",
              gatewayName: null,
              macComputer: false,
              scopes: ["read", "manage", "operate", "owner"],
            },
          }));
        });
        const decision = card.locator(".request-actions button").first();
        await expect(decision).toBeEnabled();
        await decision.press("Enter");
        await expect
          .poll(() =>
            page.evaluate(() =>
              (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
                .filter((command) => command.type === "resolveApproval")
                .at(-1),
            ),
          )
          .toMatchObject({
            approvalId: `turn-1:${computer}`,
            decision: consent ? "allow-run" : "allow-once",
          });
        await expect(card).toHaveCount(0);
      }
    });

    test("#6456: a Mac that isn't ready is named with what it needs, and one press checks it", async ({
      page,
    }) => {
      const held = record(false);
      held.items = [];
      held.messages = [message({ id: "asked", role: "person", text: "Write a note in TextEdit." })];
      const request = (macBlocked: NonNullable<RequestAction["macBlocked"]>) => ({
        id: macBlocked,
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval" as const,
        status: "open" as const,
        createdAt: AT,
        prompt: "Clawtrate couldn't use studio. Check again?",
        answer: null,
        action: { kind: "access" as const, macBlocked },
        options: [
          { id: "check_again", label: "Check again" },
          { id: "decline", label: "Not now" },
        ],
      });
      const connection = (more: Partial<ClawtrateState["connection"]>) =>
        page.evaluate((more) => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          fixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, ...more },
          }));
        }, more);
      await openFixture(page, OPEN);
      await onEngine(page);
      await connection({ scopes: ["read", "manage", "operate", "owner"] });
      const card = transcript(page).getByTestId("approval-card");
      const line = card.locator(".request-summary");
      const check = card.getByRole("button", { name: "Check again", exact: true });

      await turnIs(page, { ...held, requests: [request("locked")] });
      await expect(card.getByRole("heading")).toHaveText("This Mac is locked");
      await expect(line).toHaveText("Unlock it, then check again.");
      await picture(card, `mac-local-locked-dark-${size.name}.png`);

      // #6631: going to the request puts the keyboard on Check again, not on the "i" before it.
      await page.keyboard.press("ControlOrMeta+j");
      await expect(check).toBeFocused();
      // On the Mac itself a lost connection is said too, and coming back checks nothing.
      await connection({ status: "reconnecting" });
      await expect(line).toHaveText(
        "Clawtrate isn't connected, so this shows the last it found on this Mac.",
      );
      await expect(check).toBeDisabled();
      await picture(card, `mac-local-locked-away-dark-${size.name}.png`);
      await connection({ status: "connected" });
      await expect(line).toHaveText("Unlock it, then check again.");

      await pairedMac(page);
      for (const [block, title, does] of [
        ["locked", "Studio Mac is locked", "unlock it"],
        ["display", "Studio Mac has no available display", "wake or connect its display"],
        [
          "absent",
          "Clawtrate isn't installed on Studio Mac",
          "put Clawtrate in Applications and open it once",
        ],
        ["old", "Clawtrate on Studio Mac is too old", "update Clawtrate"],
        [
          "copies",
          "Studio Mac has more than one copy of Clawtrate",
          "keep only the copy of Clawtrate in Applications",
        ],
        [
          "outside",
          "Clawtrate isn't in Applications on Studio Mac",
          "move Clawtrate to Applications and open it",
        ],
        ["unopened", "Clawtrate didn't open on Studio Mac", "open Clawtrate once"],
      ] as const) {
        await turnIs(page, { ...held, requests: [request(block)] });
        await expect(card.getByRole("heading")).toHaveText(title);
        await expect(line).toHaveText(
          `At Studio Mac or over Screen Sharing, ${does}, then check again.`,
        );
        await expect(card.locator(".request-actions button")).toHaveText([
          "Check again",
          "Not now",
        ]);
      }
      await turnIs(page, { ...held, requests: [request("unknown")] });
      await expect(card.getByRole("heading")).toHaveText("Clawtrate couldn't check Studio Mac");
      await expect(line).toHaveText("The check gave no reason, so check again.");

      const absent = request("absent");
      await turnIs(page, { ...held, requests: [absent] });
      await picture(card, `mac-paired-absent-dark-${size.name}.png`);
      const info = card.getByRole("button", { name: "About checking again" });
      await info.click();
      // Installing the app is never said to be the last step.
      await expect(card.getByRole("note")).toHaveText(
        "Otto's request waits here. Check again only looks at Studio Mac and allows nothing. " +
          "macOS may then ask there for Accessibility and Screen Recording. " +
          "If Otto still needs your OK, it asks separately.",
      );
      await picture(card, `mac-paired-absent-info-dark-${size.name}.png`);
      await page.keyboard.press("Escape");

      const name = "A".repeat(100);
      await pairedMac(page, "manager", name);
      await expect(card.getByRole("heading")).toContainText(name);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await pairedMac(page, "read");
      await expect(card.locator(".request-actions")).toHaveCount(0);
      await expect(card.locator(".request-ended")).toHaveText(
        "Only someone who can manage bots on Studio Mac can check again.",
      );

      await pairedMac(page);
      await connection({ status: "reconnecting" });
      await expect(line).toHaveText("Can't reach Studio Mac, so this shows the last it said.");
      await expect(check).toBeDisabled();
      await picture(card, `mac-paired-away-dark-${size.name}.png`);
      const sent = () =>
        page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
            (command) => command.type === "resolveApproval",
          ),
        );
      await connection({ status: "connected" });
      await expect(check).toBeEnabled();
      expect(await sent()).toEqual([]);
      await check.focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(sent)
        .toMatchObject([{ approvalId: "turn-1:absent", decision: "allow-once" }]);
      await turnIs(page, {
        ...held,
        requests: [{ ...absent, status: "answered", answer: { optionId: "check_again" } }],
      });
      const settled = transcript(page).getByText(
        "Clawtrate wasn't installed on Studio Mac when Otto asked to use it.",
        { exact: true },
      );
      await expect(settled).toBeFocused();
      await picture(settled, `mac-paired-absent-settled-dark-${size.name}.png`);

      // A no to the bot's own request is told apart from one that only closed.
      await turnIs(page, {
        ...held,
        requests: [
          {
            ...absent,
            id: "consent",
            status: "skipped",
            action: { kind: "access", computer: "consent", macAccess: "checking" },
          },
        ],
      });
      await expect(
        transcript(page).getByText(
          "Access to Studio Mac wasn't allowed. To change that, ask Otto again here.",
          { exact: true },
        ),
      ).toBeVisible();
    });

    for (const mac of ["this Mac", "Studio Mac"]) {
      const where = mac === "this Mac" ? "local" : "paired";
      test(`#6456: on ${mac} a yes names its bot and how long above what macOS still needs, and a no in Rae's chat sends no one else to write there`, async ({
        page,
      }) => {
        const held = record(false);
        held.items = [];
        held.messages = [
          message({ id: "asked", role: "person", text: "Write a note in TextEdit." }),
        ];
        const request = (id: string, prompt: string, computer: "consent" | "accessibility") => ({
          ...{ id, taskId: TASK, turnId: "turn-1", kind: "approval" as const, prompt },
          ...{ status: "open" as const, createdAt: AT, answer: null },
          action: { kind: "access" as const, computer },
          options: [
            { id: "allow_run", label: "Allow for this run" },
            { id: "allow_once", label: "Allow for this task" },
            { id: "always_allow", label: "Always allow" },
          ],
        });
        const consent = request("consent", "Otto wants to use this Mac", "consent");
        const setup = {
          ...request("setup", "Allow Accessibility for Clawtrate", "accessibility"),
          options: [{ id: "allow_once", label: "Open System Settings" }],
        };
        await openFixture(page, OPEN);
        await onEngine(page);
        await page.evaluate(() => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          fixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
          }));
        });
        if (where === "paired") await pairedMac(page);
        await turnIs(page, {
          ...held,
          requests: [{ ...consent, status: "answered", answer: { optionId: "allow_run" } }, setup],
        });
        const shown = transcript(page);
        const said = shown.getByText(`Otto was allowed in Clawtrate to use ${mac} for this run.`, {
          exact: true,
        });
        await expect(said).toBeVisible();
        const card = shown.getByTestId("approval-card");
        await expect(card.getByRole("heading")).toHaveText("Allow Accessibility for Clawtrate");
        await settle(page);
        await picture(page, `mac-${where}-allowed-setup-dark-${size.name}.png`);

        // Rae's chat: whoever may answer its card can't write there.
        await page.evaluate((task) => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          const theirs = { cantWrite: true as const, whose: { name: "Rae" } };
          fixture.setState((state) => ({
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map((each) =>
                each.key === task ? { ...each, ...theirs } : each,
              ),
            },
          }));
        }, TASK);
        await turnIs(page, { ...held, requests: [{ ...consent, status: "skipped" }] });
        await expect(
          shown.getByText(
            `Access to ${mac} wasn't allowed. To change that, Rae can ask Otto again here, or you can start a new chat.`,
            { exact: true },
          ),
        ).toBeVisible();
        const bar = page.getByTestId("others-chat");
        await expect(bar).toContainText("Only Rae can write here.");
        await expect(bar.getByRole("button", { name: "New chat" })).toBeVisible();
        await settle(page);
        await picture(page, `mac-${where}-others-no-dark-${size.name}.png`);
      });
    }

    test("#4730: opened while the turn runs, it stays open where it is, under the reply, as the turn ends", async ({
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
      const running = await places(page, card);
      expect(running.card.top).toBeGreaterThan(running.reply.bottom);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-running-dark-${size.name}.png`);
      await turnIs(page, record(true));
      // The line the turn ends with is open, as the working line was.
      await expect(transcript(page).getByTestId("run-line")).toHaveAttribute("open", "");
      await expect(transcript(page).locator(".status-line")).toHaveCount(0);
      await expect(card.getByRole("tab", { name: "Readable" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      // Moved into the ended turn's line, it neither rises nor fades in again.
      await expect(card).not.toHaveAttribute("data-fresh");
      await expect(card).toHaveAttribute("data-kept");
      await settle(page);
      const ended = await places(page, card);
      // Nothing moved as the turn ended.
      expect(ended).toEqual(running);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-ended-dark-${size.name}.png`);
    });

    test("F-293: opened cold, the command's details sit under its summary, in the run's line under the reply", async ({
      page,
    }) => {
      await onTurn(page, record(true));
      const card = await opened(page);
      await settle(page);
      const summary = await card.locator(":scope > summary").boundingBox();
      const panel = await card.getByRole("tabpanel").boundingBox();
      expect(panel!.y).toBeGreaterThanOrEqual(summary!.y + summary!.height);
      const { reply } = await places(page, card);
      expect(summary!.y).toBeGreaterThan(reply.bottom);
    });

    test("F-293 #4730: opened cold, the messages stand in the chat in order and the commands in the run's line in order", async ({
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
      await openRunActions(page);
      const rows = transcript(page).locator(
        ".bubble, .run-line > summary, details.card.action > summary",
      );
      await expect(rows).toHaveText([
        "Read your instructions",
        intro,
        REPLY,
        last,
        /2 actions/,
        /2 calls/,
      ]);
      await rows.last().click();
      const steps = transcript(page).locator(".run-line details.step");
      await expect(steps).toHaveCount(2);
      await expect(steps.nth(0)).toHaveAttribute("data-call", "read-instructions");
      await expect(steps.nth(1)).toHaveAttribute("data-call", "disk");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-action-card-cold-dark-${size.name}.png`);
    });

    test("#3888: with commands hidden, the reply has no run line after it and none of its actions", async ({
      page,
    }) => {
      await onTurn(page, record(true), "hide");
      const reply = transcript(page).locator(".bubble", { hasText: REPLY });
      await expect(reply).toHaveCount(1);
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
      await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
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
        // The turn finished, so the call is in its line like any other (#4730).
        await expect(cardsInView(page)).toHaveCount(0);
        await openRunActions(page);
        const card = transcript(page).locator("details.card.action");
        await card.locator(":scope > summary").click();
        await expect(card).toContainText("Couldn't create a bot");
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

    test("#8736: the running app row says the engine is still checking the app", async ({
      page,
    }) => {
      const held = record(false);
      held.messages = [message({ id: "asked", role: "person", text: "Make a workout tracker." })];
      held.items = [
        {
          ...held.items[0]!,
          kind: "tool_call",
          title: "clawtrate: make_app",
          engineTool: "make_app",
          detail: null,
          status: "running",
        },
      ];
      await onTurn(page, held, "hide");
      await page.evaluate(
        ({ task, turnId, startedAt }) => {
          const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
          fixture.setState((state) => ({
            ...state,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map((each) =>
                each.key === task
                  ? { ...each, running: { turnId, startedAt }, checkingApp: true as const }
                  : each,
              ),
            },
          }));
        },
        { task: TASK, turnId: held.turns[0]!.id, startedAt: held.turns[0]!.startedAt! },
      );
      const line = statusLine(page);
      await expect(line.getByTestId("status-phrase")).toHaveText("Still checking the app");
      await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
      await picture(line, `app-checking-dark-${size.name}.png`);
    });

    for (const [tool, detail] of [
      ["make_app", "The app isn't published yet."],
      ["revise_app", "The update isn't published yet, so the old version stays."],
    ] as const) {
      test(`#8736: an unpublished ${tool} says what stayed and asks the bot to try again in one press`, async ({
        page,
      }) => {
        const held = refused(detail);
        held.items = [
          { ...held.items[0]!, id: "check", title: `clawtrate: ${tool}`, engineTool: tool },
        ];
        held.messages = [
          {
            ...held.messages[0]!,
            text: tool === "make_app" ? "Make a workout tracker." : "Add a chart.",
          },
          { ...held.messages[1]!, text: "I couldn't finish the check." },
        ];
        await onTurn(page, held, tool === "make_app" ? "hide" : "show");
        const row = transcript(page).locator(".app-retry");
        await expect(row.locator("summary")).toContainText(detail);
        const button = row.getByRole("button", { name: "Try again" });
        await expect(button).toBeEnabled();
        await picture(row, `app-unpublished-${tool}-dark-${size.name}.png`);
        await button.click();
        await expect
          .poll(() =>
            page.evaluate(() => {
              const { clawtrateFixture: fixture } = window as unknown as {
                clawtrateFixture: Fixture;
              };
              return fixture.sent.filter((command) => command.type === "sendMessage");
            }),
          )
          .toMatchObject([
            { key: TASK, text: "Try publishing the app again", mode: "queue", attachmentIds: [] },
          ]);
      });
    }

    test("F-726: a make_bot call refused outside Otto's main chat offers to open it, and opens it", async ({
      page,
    }) => {
      // With commands hidden there is no run line (#3888): the failed call the run ended on stays
      // in view on its own.
      await onTurn(page, refused(REFUSED), "hide");
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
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
    engineTool: "read_task",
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
      {
        ...read,
        id: "future",
        title: "clawtrate: future_tool",
        engineTool: "future_tool",
        ordinal: 2,
      },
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
        // The stopped turn called a Clawtrate tool: its actions are folded under its line.
        await transcript(page).locator("details.run-line[data-fold] > summary").click();
        for (const [id, label] of [
          ["read", "Read a task"],
          ["future", "Used a tool"],
          ["failed", "Couldn't read a task"],
          ["stopped", "Stopped reading a task"],
        ] as const) {
          const row = summary(id);
          await expect(row.getByRole("img", { name: "Clawtrate" })).toBeVisible();
          await expect(row.locator(".action-object")).toHaveText(label);
          // Its name is its status alone (#3376).
          await expect(row).toHaveAccessibleName(`${label} · Clawtrate`);
        }
        // What the failed call said is its description, read after the name.
        await expect(summary("failed")).toHaveAccessibleDescription("Task not found.");
        await expect(summary("failed")).toHaveText("Couldn't read a task Task not found.");
        await expect(summary("stopped")).toHaveText("Stopped reading a task");
        const live = transcript(page).getByTestId("status-line");
        // The running read is drawn as its tool row: its first action, so no count yet.
        await expect(live).toHaveAttribute("data-tool", "clawtrate");
        await expect(live.getByTestId("status-phrase")).toHaveText("Reading a task");
        await expect(live.getByTestId("status-actions")).toHaveCount(0);
        await expect(live.locator(".status-elapsed")).toHaveText("0:19");
        await expect(live.locator(".clawtrate-mark[data-live]")).toBeVisible();
        const ordinary = summary("read-instructions");
        await expect(ordinary.locator(".clawtrate-mark")).toHaveCount(0);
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
        // The running read is in the live row's block, drawn as any tool row is (#4730).
        await live.click();
        await expect(summary("running").getByRole("img", { name: "Clawtrate" })).toBeVisible();
        await expect(summary("running").locator(".action-object")).toHaveText("Reading a task");
      });
    });
  }
}

/**
 * A finished turn of two calls named as the engine's own tools that its record does not hold as
 * its own: one brought over with imported history, one answered by another server under the
 * engine's name. A third, the same read the engine did take, is marked.
 */
function unrecordedCalls(): TaskRecord {
  const held = record(true);
  const read: WorkItem = {
    ...held.items[0]!,
    id: "imported",
    kind: "tool_call",
    title: "mcp__clawtrate__read_task",
    detail: "The task has three messages.",
  };
  return {
    ...held,
    items: [
      read,
      { ...read, id: "other-server", title: "clawtrate: render_page", ordinal: 2 },
      { ...read, id: "own", engineTool: "read_task", ordinal: 3 },
    ],
  };
}

test.describe("Calls the engine's record does not hold as its own", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );
  test("#3190: have no mark and no Clawtrate words, whatever they are called", async ({ page }) => {
    await onTurn(page, unrecordedCalls(), "show", "dark");
    const summary = (id: string) => transcript(page).locator(`[data-call="${id}"] > summary`);
    // The engine's own read folds the run's actions under its line.
    await transcript(page).locator("details.run-line[data-fold] > summary").click();
    for (const id of ["imported", "other-server"]) {
      await expect(summary(id)).toBeVisible();
      await expect(summary(id).locator(".clawtrate-mark")).toHaveCount(0);
      await expect(summary(id)).not.toHaveAccessibleName(/Clawtrate|a task|a page/);
    }
    await expect(summary("own").getByRole("img", { name: "Clawtrate" })).toBeVisible();
    await expect(summary("own")).toHaveAccessibleName("Read a task · Clawtrate");
  });
});

/**
 * A turn of the engine's own tools, each call marked as the engine's record marks it, with the
 * title the record kept. `rendering`: it read one of Otto's tasks and is rendering a page, whose
 * title the record has already: the engine's handler answered, and the program has not yet said
 * the call is done. `ended`: the render is done and a
 * command runs after it. `finished`: the read and the render done, the turn over. `single`, and
 * `single-running`: the render alone, over or still going. `failed`: the turn failed on the render
 * after the read. A turn that is over ended just now, half a second before the page's held clock,
 * so its line fades.
 */
/** `failed-unsaid`: the turn fails on the call as `failed` does, with nothing said under the call. */
type Scene =
  | "rendering"
  | "ended"
  | "finished"
  | "single"
  | "single-running"
  | "failed"
  | "failed-unsaid";
const FAILED_RENDER = "The page didn't load: a script on it threw an error.";
const REPLIED_TIDES = "The tide tables are on the page, high and low water for tonight.";

function titledTools(after: Scene = "rendering"): TaskRecord {
  const failed = after === "failed" || after === "failed-unsaid";
  const over = after === "finished" || after === "single" || failed;
  const held = record(over);
  const turn: Turn = {
    ...held.turns[0]!,
    startedAt: AT - 4_000,
    ...(over ? { endedAt: AT + 500 } : {}),
    ...(failed ? { status: "failed", failureKind: "other", failureMessage: FAILED_RENDER } : {}),
  };
  const read: WorkItem = {
    ...held.items[0]!,
    id: "read",
    kind: "tool_call",
    title: "mcp__clawtrate__read_task",
    detail: null,
    startedAt: AT - 3_500,
    engineTool: "read_task",
    engineTitle: "Harbour notes",
  };
  const render: WorkItem = {
    ...read,
    id: "render",
    ordinal: 2,
    title: "mcp__clawtrate__render_page",
    engineTool: "render_page",
    // A failed call keeps its mark and no title.
    ...(failed ? {} : { engineTitle: "Tide tables" }),
    status:
      after === "rendering" || after === "single-running"
        ? "running"
        : failed
          ? "failed"
          : "completed",
    ...(after === "failed" ? { detail: FAILED_RENDER } : {}),
    startedAt: AT - 2_000,
  };
  const then: WorkItem = {
    ...held.items[0]!,
    id: "count-lines",
    ordinal: 3,
    title: "wc -l tides.csv",
    status: "running",
    detail: null,
    startedAt: AT - 500,
  };
  const items =
    after === "ended"
      ? [read, render, then]
      : after === "single" || after === "single-running"
        ? [{ ...render, ordinal: 1 }]
        : [read, render];
  return {
    ...held,
    messages: [
      { ...held.messages[0]!, text: "Put tonight's tide times on a page." },
      // A turn that finished replied, after its actions.
      ...(after === "finished" || after === "single"
        ? [{ ...held.messages[1]!, text: REPLIED_TIDES, callsBefore: items.length }]
        : []),
    ],
    turns: [turn],
    items,
  };
}

const statusLine = (page: Page) => transcript(page).getByTestId("status-line");

/** The cards drawn in the conversation itself, outside a live row's panel or a run's fold. */
const cardsInView = (page: Page) =>
  transcript(page).locator("details.card.action").filter({ visible: true });

/** A picture of the scene as it now stands, the pointer at rest. */
async function shot(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
}

for (const [size, theme] of [
  [SIZES.find(({ name }) => name === "1440")!, "dark"],
  [SIZES.find(({ name }) => name === "1440")!, "light"],
  [SIZES.find(({ name }) => name === "phone")!, "dark"],
] as const) {
  test.describe(`A Clawtrate tool row at ${size.name} in ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("while a Clawtrate tool runs its live row stands alone, and opens in place to the action it is on and the earlier ones", async ({
      page,
    }) => {
      await onTurn(page, titledTools(), "hide", theme);
      const line = statusLine(page);
      await expect(line).toHaveAttribute("data-tool", "clawtrate");
      // The mark stands where the bot was; the bot stays named in the line and in the header.
      await expect(line.locator(".clawtrate-mark[data-live]")).toBeVisible();
      await expect(line.getByTestId("status-phrase")).toHaveText("Rendering “Tide tables”");
      await expect(line).toHaveAccessibleName("Otto, working: Rendering “Tide tables”.");
      await expect(
        page.getByRole("button", {
          name: "Otto, Disk almost full on the media box. Show details.",
        }),
      ).toBeVisible();
      // The second action: the count joins the time in the pill, which ends in the chevron.
      await expect(line.locator(".status-meter")).toHaveText("2 actions0:04");
      await expect(line.locator(".status-meter .status-chevron")).toBeVisible();
      expect(await turned(line.locator(".status-chevron"))).toBe("right");
      // Its actions are under it, not drawn again above it.
      await expect(cardsInView(page)).toHaveCount(0);
      await expect(line).toHaveAttribute("aria-expanded", "false");
      const panel = transcript(page).getByTestId("status-panel");
      await expect(panel).toBeHidden();
      // Measured where the words have risen in: their rise is finished, not waited out.
      await line.evaluate((element) => {
        for (const animation of element.getAnimations({ subtree: true }))
          if ((animation as CSSAnimation).animationName === "phrase-in") animation.finish();
      });
      const words = await line.getByTestId("status-phrase").boundingBox();
      const pill = await line.locator(".status-meter").boundingBox();
      if (size.phone) {
        expect(pill!.y).toBeGreaterThanOrEqual(words!.y + words!.height);
        expect(Math.abs(pill!.x - words!.x)).toBeLessThanOrEqual(1);
      } else {
        expect(
          Math.abs(pill!.y + pill!.height / 2 - (words!.y + words!.height / 2)),
          JSON.stringify({ pill, words }),
        ).toBeLessThan(2);
      }
      await shot(page, `engine-tool-row-running-${theme}-${size.name}.png`);

      // Opened: the action it is on in two lines, then the earlier action, each its own press.
      await line.click();
      await expect(line).toHaveAttribute("aria-expanded", "true");
      await expect(panel).toBeVisible();
      const now = panel.locator("details.action-now");
      await expect(now.locator(":scope > summary")).toHaveAccessibleName(
        "Tide tables. Still running.",
      );
      await expect(now.locator(".action-now-name")).toHaveText("Tide tables");
      const read = panel.locator('details.card.action[data-call="read"]');
      await expect(read.locator(":scope > summary")).toHaveAccessibleName(
        "Read task “Harbour notes” · Clawtrate",
      );
      await expect(read.locator(":scope > summary")).toHaveAccessibleDescription(/\S/);
      await expect(read).not.toHaveAttribute("open", "");
      await shot(page, `engine-tool-row-opened-${theme}-${size.name}.png`);
      // One press further, the action's full body.
      await now.locator(":scope > summary").click();
      await expect(now).toHaveAttribute("open", "");
      await expect(now.locator(".action-body")).toBeVisible();
      // A later command keeps the earlier actions under the current row: no card comes back.
      const later = titledTools("ended");
      await turnIs(page, later);
      await expect(line).not.toHaveAttribute("data-tool");
      await expect(line.getByTestId("status-phrase")).toHaveText("Using the computer");
      await expect(line).toHaveAttribute("aria-expanded", "true");
      await expect(line.locator(".status-chevron")).toBeVisible();
      // Every card drawn is in the panel, open: the two earlier actions, none above the row.
      await expect(cardsInView(page)).toHaveCount(2);
      await expect(panel.locator("details.card.action")).toHaveCount(2);
      await expect(panel.locator("details.action-now > summary")).toHaveAccessibleName(
        /Still running\.$/,
      );
    });

    test("#4730: with commands shown the live row of a Clawtrate tool opens to the run's actions in order, the one it is on last", async ({
      page,
    }) => {
      await onTurn(page, titledTools(), "show", theme);
      const line = statusLine(page);
      await expect(line).toHaveAttribute("data-tool", "clawtrate");
      await expect(cardsInView(page)).toHaveCount(0);
      await line.click();
      const cards = transcript(page).getByTestId("status-panel").locator("details.card.action");
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0)).toHaveAttribute("data-call", "read");
      await expect(cards.nth(1)).toHaveAttribute("data-call", "render");
      await expect(cards.nth(1)).toHaveAttribute("data-status", "running");
      // The run ends: its fold is open, with the same two.
      await turnIs(page, titledTools("finished"));
      const fold = transcript(page).locator("details.run-line[data-fold]");
      await expect(fold).toHaveAttribute("open", "");
      await expect(fold.locator("details.card.action")).toHaveCount(2);
    });

    test("when the run ends its actions fold to one line, the count and the time in a pill with the chevron, opening to the list", async ({
      page,
    }) => {
      await onTurn(page, titledTools("finished"), "show", theme);
      await expect(transcript(page).getByText(REPLIED_TIDES)).toBeVisible();
      const fold = transcript(page).locator("details.run-line[data-fold]");
      await expect(fold).toHaveCount(1);
      // One line for the run: the fold takes the run line's place.
      await expect(transcript(page).getByTestId("run-line")).toHaveCount(1);
      const summary = fold.locator(":scope > summary");
      await expect(summary).toHaveAccessibleName("2 actions · 0:04");
      await expect(summary).toHaveText("2 actions0:04");
      await expect(cardsInView(page)).toHaveCount(0);
      await shot(page, `engine-tool-row-folded-${theme}-${size.name}.png`);
      await summary.click();
      await expect(fold).toHaveAttribute("open", "");
      const cards = fold.locator("details.card.action");
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0).locator(":scope > summary")).toHaveAccessibleName(
        "Read task “Harbour notes” · Clawtrate",
      );
      await expect(cards.nth(1).locator(":scope > summary")).toHaveAccessibleName(
        "Rendered “Tide tables” · Clawtrate",
      );
      await expect(cards.nth(1).locator(":scope > summary")).toHaveAccessibleDescription(/\S/);
      // Each folded action keeps its own press.
      await cards.nth(1).locator(":scope > summary").click();
      await expect(cards.nth(1)).toHaveAttribute("open", "");
      await expect(cards.nth(0)).not.toHaveAttribute("open", "");
    });

    test("with a single action there is no count: running, the time and the chevron; folded, its finished row", async ({
      page,
    }) => {
      const running = titledTools("single-running");
      await onTurn(page, running, "show", theme);
      const line = statusLine(page);
      await expect(line.locator(".status-meter")).toHaveText("0:04");
      await expect(line.locator(".status-meter .status-chevron")).toBeVisible();
      await expect(line.getByTestId("status-actions")).toHaveCount(0);
      await shot(page, `engine-tool-row-single-running-${theme}-${size.name}.png`);
      const ended = titledTools("single");
      await turnIs(page, ended);
      // Folded, its one action is its finished row: the mark and its words, then the time.
      const summary = transcript(page).locator("details.run-line[data-fold] > summary");
      await expect(summary).toHaveAccessibleName("Rendered “Tide tables” · Clawtrate · 0:04");
      await expect(summary).toHaveText("Rendered “Tide tables”0:04");
      await expect(summary.locator(".clawtrate-mark")).toBeVisible();
      await expect(cardsInView(page)).toHaveCount(0);
      await shot(page, `engine-tool-row-single-${theme}-${size.name}.png`);
    });

    test("#3339: the failed call's reason in view above the card: the card points to no Details", async ({
      page,
    }) => {
      await onTurn(page, titledTools("failed"), "show", theme);
      const failed = cardsInView(page);
      await expect(failed.locator(":scope > summary")).toContainText(FAILED_RENDER);
      const card = transcript(page).getByTestId("turn-error");
      await expect(card).toContainText(`Otto couldn't finish this turn`);
      await expect(card.getByRole("button", { name: "Details" })).toBeVisible();
      await expect(card).not.toContainText("The reason is under Details.");
    });

    test("#7397: the tool and the run each say why they failed when the reasons differ", async ({
      page,
    }) => {
      const held = titledTools("failed");
      const reason = "The connection closed.";
      await onTurn(
        page,
        { ...held, turns: [{ ...held.turns[0]!, failureMessage: reason }] },
        "show",
        theme,
      );
      await expect(cardsInView(page).locator(":scope > summary")).toContainText(FAILED_RENDER);
      await expect(transcript(page).getByTestId("turn-error")).toContainText(reason);
    });

    test("#3339: the failed call with nothing said under it: the card says the reason", async ({
      page,
    }) => {
      await onTurn(page, titledTools("failed-unsaid"), "show", theme);
      const failed = cardsInView(page);
      await expect(failed).toHaveCount(1);
      await expect(failed.locator(":scope > summary")).toContainText(
        "Couldn't render an HTML page",
      );
      await expect(failed.locator(":scope > summary")).not.toContainText(FAILED_RENDER);
      const card = transcript(page).getByTestId("turn-error");
      await expect(card).toContainText(FAILED_RENDER);
      await expect(card.getByRole("button", { name: "Details" })).toHaveCount(0);
    });

    test("#3888: a run that ends on a failed call keeps that call in view with its error and Try again; the rest fold under a line with no failed count", async ({
      page,
    }) => {
      await onTurn(page, titledTools("failed"), "show", theme);
      const failed = cardsInView(page);
      await expect(failed).toHaveCount(1);
      await expect(failed).toHaveAttribute("data-call", "render");
      await expect(failed.locator(":scope > summary")).toContainText(
        "Couldn't render an HTML page",
      );
      await expect(failed.locator(":scope > summary")).toContainText(FAILED_RENDER);
      await expect(transcript(page).getByRole("button", { name: "Try again" })).toBeVisible();
      const summary = transcript(page).locator("details.run-line[data-fold] > summary");
      await expect(summary).toHaveAccessibleName("2 actions · 0:04");
      await expect(summary).not.toContainText("failed");
      await shot(page, `engine-tool-row-failed-${theme}-${size.name}.png`);
      await summary.click();
      await expect(
        transcript(page).locator(
          'details.run-line[data-fold] details.card.action[data-call="read"]',
        ),
      ).toBeVisible();
    });
  });
}

/**
 * A turn whose one step ends at once: `none`, before the step; `listing`, the step done and the turn
 * going on; `failed`, the step failed and the turn with it.
 */
function quickStep(after: "none" | "listing" | "failed"): TaskRecord {
  const held = titledTools(after === "failed" ? "failed" : "rendering");
  const render = { ...held.items.at(-1)!, ordinal: 1 };
  const { engineTitle: _untitled, ...untitled } = render;
  return {
    ...held,
    items:
      after === "none"
        ? []
        : after === "failed"
          ? [render]
          : [{ ...untitled, engineTool: "list_t3_threads", status: "completed" }],
  };
}

for (const [size, motion] of [
  [SIZES.find(({ name }) => name === "1440")!, ""],
  [SIZES.find(({ name }) => name === "phone")!, "&motion=reduce"],
] as const)
  test.describe(`A step that ends at once, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5390: its card and the live line say what it does for a second, then its result, and nothing jumps", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await onTurn(page, quickStep("none"), "hide", "dark", motion);
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await expect(statusLine(page)).toContainText("Thinking");
      // It fails, and its turn with it, in one update.
      const failed = quickStep("failed");
      await turnIs(page, failed);
      const card = cardsInView(page);
      await expect(card).toHaveAttribute("data-status", "running");
      await expect(card.locator(".action-object")).toHaveText("Rendering “Harbour notes”");
      await expect(card).not.toContainText(FAILED_RENDER);
      // The turn's own end isn't held back.
      await expect(transcript(page).getByTestId("turn-error")).toBeVisible();
      await page.clock.runFor(900);
      await expect(card).toHaveAttribute("data-status", "running");
      // Where it stands once it has come in.
      const place = async () => {
        await card.evaluate(async (node) => {
          for (let at: Element | null = node; at; at = at.parentElement)
            await Promise.all(at.getAnimations().map((each) => each.finished));
        });
        const { x, y, width, height } = (await card.boundingBox())!;
        // On a narrow screen a long error takes a second line, as it does after a slow step.
        return size.name === "phone" ? { x, y, width } : { x, y, width, height };
      };
      const before = await place();
      await page.clock.runFor(200);
      await expect(card).toHaveAttribute("data-status", "failed");
      await expect(card.locator(".action-object")).toHaveText("Couldn't render an HTML page");
      await expect(card).toContainText(FAILED_RENDER);
      expect(await place()).toEqual(before);
    });

    test("#5390: in a turn that goes on, the live line says it for a second, then what the bot does next", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await onTurn(page, quickStep("none"), "hide", "dark", motion);
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      const listing = quickStep("listing");
      await turnIs(page, listing);
      const phrase = statusLine(page).getByTestId("status-phrase");
      await expect(phrase).toHaveText("Listing the T3 Code threads");
      const place = await statusLine(page).boundingBox();
      await page.clock.runFor(900);
      await expect(phrase).toHaveText("Listing the T3 Code threads");
      await page.clock.runFor(200);
      await expect(phrase).toHaveText("Thinking");
      const { y, height } = (await statusLine(page).boundingBox())!;
      expect({ y, height }).toEqual({ y: place!.y, height: place!.height });
    });
  });

/** Each animation running inside the status line: its name and the properties it moves. */
const motionIn = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="status-line"]')].flatMap((line) =>
      line.getAnimations({ subtree: true }).map((animation) => ({
        name: (animation as CSSAnimation).animationName,
        moves: [
          ...new Set(
            (animation.effect as KeyframeEffect)
              .getKeyframes()
              .flatMap((frame) =>
                Object.keys(frame).filter(
                  (key) => !["offset", "computedOffset", "easing", "composite"].includes(key),
                ),
              ),
          ),
        ].sort(),
      })),
    ),
  );

const PRISM = [
  "tool-breathe",
  "tool-counter",
  "tool-reflect",
  "tool-ripple",
  "tool-slide",
  "tool-wave",
];

for (const rate of [6, 30]) {
  test.describe(`The tool row's motion at ${rate}x CPU throttle`, () => {
    test.use(
      contextFor(
        SIZES.find(({ name }) => name === "1440")!,
        "dark",
      ),
    );
    // At 30x every frame, click and read takes thirty times as long: the time allowed is longer,
    // never a wait for an animation, which each check holds at its end or steps by the page clock.
    test.slow(rate === 30, "drawn at 30x CPU throttle");

    test("the baton, the ripple and the light run while the tool runs, by transform and opacity alone, and stop when it ends", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.clock.install({ time: NOW });
      // With commands hidden, where the line fades as its turn ends.
      await onTurn(page, titledTools(), "hide", "dark");
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await expect(statusLine(page)).toHaveAttribute("data-tool", "clawtrate");
      const running = await motionIn(page);
      expect(
        [...new Set(running.map(({ name }) => name))].filter((n) => n.startsWith("tool-")).sort(),
      ).toEqual(PRISM);
      for (const { name, moves } of running)
        expect(
          moves.every((move) => move === "transform" || move === "opacity"),
          `${name} moves ${moves}`,
        ).toBe(true);
      // The render ends and a command runs: the bot is back at its desk, and nothing of the
      // light is left.
      const ended = titledTools("ended");
      await turnIs(page, ended);
      await expect(statusLine(page)).not.toHaveAttribute("data-tool");
      await expect(statusLine(page).locator(".presence")).toBeVisible();
      await expect(statusLine(page).locator(".status-sweep")).toHaveCount(0);
      expect((await motionIn(page)).filter(({ name }) => name.startsWith("tool-"))).toEqual([]);
      // The turn ends: its line fades on the page's clock, held until the clock runs, in steps so
      // its frames run, and then it is gone.
      const finished = titledTools("finished");
      await turnIs(page, finished);
      const lines = transcript(page).locator(".status-line");
      await expect(lines).toHaveAttribute("data-leaving", "true");
      for (let step = 0; step < 8; step += 1) await page.clock.runFor(50);
      await expect(lines).toHaveCount(0);
      expect(await motionIn(page)).toEqual([]);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });

    test("under reduced motion the row holds still: no light, ripple or breath, and nothing moves", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.clock.install({ time: NOW });
      await onTurn(page, titledTools(), "show", "dark", "&motion=reduce");
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      const line = statusLine(page);
      await expect(line).toHaveAttribute("data-tool", "clawtrate");
      await expect(line.locator(".clawtrate-mark .claw")).toBeVisible();
      await expect(line.locator(".status-sweep")).toBeHidden();
      await expect(line.locator(".tide")).toBeHidden();
      expect(await motionIn(page)).toEqual([]);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });

    test("the live row and the fold open and close by their chevron, which turns, and a panel that rises in, by transform and opacity alone", async ({
      page,
    }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.clock.install({ time: NOW });
      await onTurn(page, titledTools(), "show", "dark");
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      const line = statusLine(page);
      const chevron = line.locator(".status-chevron");
      const panel = transcript(page).getByTestId("status-panel");
      // What may move: the chevron turns by transform alone; the panel rises in by transform and
      // opacity alone.
      expect(await chevron.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe(
        "transform",
      );
      expect(await turned(chevron)).toBe("right");
      // Opened: the state is the control's and the panel's, then the motion is held at its end.
      await line.click();
      await expect(line).toHaveAttribute("aria-expanded", "true");
      await expect(panel).toBeVisible();
      expect(await moves(panel)).toEqual([{ name: "panel-in", moves: ["opacity", "transform"] }]);
      await settleMotion(line);
      await settleMotion(panel);
      expect(await turned(chevron)).toBe("down");
      expect(await panel.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      // Closed: hidden at once, the chevron turned back.
      await line.click();
      await expect(line).toHaveAttribute("aria-expanded", "false");
      await expect(panel).toBeHidden();
      await settleMotion(line);
      expect(await turned(chevron)).toBe("right");
      // The run ends: its fold opens and closes the same way.
      const finished = titledTools("finished");
      await turnIs(page, finished);
      for (let step = 0; step < 8; step += 1) await page.clock.runFor(50);
      const fold = transcript(page).locator("details.run-line[data-fold]");
      const foldChevron = fold.locator(":scope > summary .chevron");
      expect(await foldChevron.evaluate((el) => getComputedStyle(el).transitionProperty)).toBe(
        "transform",
      );
      expect(await turned(foldChevron)).toBe("right");
      await fold.locator(":scope > summary").click();
      await expect(fold).toHaveAttribute("open", "");
      await expect(fold.locator("details.card.action").first()).toBeVisible();
      await settleMotion(fold);
      expect(await turned(foldChevron)).toBe("down");
      await fold.locator(":scope > summary").click();
      await expect(fold).not.toHaveAttribute("open", "");
      await expect(fold.locator("details.card.action").first()).toBeHidden();
      await settleMotion(fold);
      expect(await turned(foldChevron)).toBe("right");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    });
  });
}

/** Finish every finite animation and transition inside, so its end state can be read, held. */
const settleMotion = (target: Locator) =>
  target.evaluate((element) => {
    for (const animation of element.getAnimations({ subtree: true }))
      if (Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity))
        animation.finish();
  });

/** Which way a chevron points, by its turn: drawn pointing right, a quarter turn points it down. */
const turned = (target: Locator) =>
  target.evaluate((element) => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform);
    return matrix.isIdentity ? "right" : matrix.b > 0.99 ? "down" : `turned ${matrix.toString()}`;
  });

/** The animations on an element itself: their names and the properties their keyframes move. */
const moves = (target: Locator) =>
  target.evaluate((element) =>
    element.getAnimations().map((animation) => ({
      name: (animation as CSSAnimation).animationName,
      moves: [
        ...new Set(
          (animation.effect as KeyframeEffect)
            .getKeyframes()
            .flatMap((frame) =>
              Object.keys(frame).filter(
                (key) => !["offset", "computedOffset", "easing", "composite"].includes(key),
              ),
            ),
        ),
      ].sort(),
    })),
  );

test.describe("The bot's desk on consecutive actions", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  for (const commands of ["hide", "show"] as const)
    test(`with commands ${commands === "hide" ? "hidden" : "shown"}, the words change and the laptop stays open, never set down again`, async ({
      page,
    }) => {
      const first = record(false);
      const turn: Turn = { ...first.turns[0]!, startedAt: AT - 4_000 };
      const one: WorkItem = { ...first.items[0]!, status: "running", detail: null };
      await onTurn(page, { ...first, turns: [turn], items: [one] }, commands);
      const line = statusLine(page);
      const desk = line.locator('.presence [data-part="desk"]');
      await expect(desk).toHaveCount(1);
      await desk.evaluate((el) => ((el as HTMLElement & { seen?: true }).seen = true));
      const two: WorkItem = { ...one, id: "list-notes", ordinal: 2, title: "ls notes" };
      await turnIs(page, {
        ...first,
        turns: [turn],
        items: [{ ...one, status: "completed" }, two],
      });
      await expect(line.getByTestId("status-phrase")).toHaveText(
        commands === "hide" ? "Using the computer" : "Running commands",
      );
      await expect(line.getByTestId("status-actions")).toHaveText("· 2 actions");
      // The same laptop: drawn once, so its set-down played once.
      expect(await desk.evaluate((el) => (el as HTMLElement & { seen?: true }).seen)).toBe(true);
    });
});
