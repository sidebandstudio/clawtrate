// A bot team's chat on the engine (#4322): the heading with the team's name, faces and lead, "Who
// can see this?", what a helper waits on the person for in its Messaged card, and Stop for everyone.
// Otto leads the team here; his transcript and his helpers' are the engine client's fold of their
// events. Wide and at phone width, dark and light.
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateState,
  Task as ListedTask,
  Transcript,
} from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  enableExtended,
  expect,
  NOW,
  openFixture,
  picture,
  repeatsAlone,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const MINUTE = 60_000;
const START = NOW.getTime() - 30 * MINUTE;
const NAME = "Real estate";
/** The bots in each of two chats with the same name. */
const CHAT_NAME = "Otto, Marlow and Pip";
/** The tasks Otto's messages opened. */
const MARLOW_TASK = "agent:marlow:nearby-sales";
const PIP_TASK = "agent:pip:tour-times";
const TO_MARLOW = "Is $620,000 a fair price for 14 Willow Lane? Compare it with nearby sales.";
const TO_PIP = "When can 14 Willow Lane be toured this week?";
const QUESTION = "Should I count homes sold more than 90 days ago?";
const COMMAND = "sort -t, -k3 nearby-sales.csv";
const FROM = "listings@example.invalid";
const BOTS = ["otto", "marlow", "pip"].map((id) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
}));

type Payload = Record<string, unknown>;
type Told = [number, string, Payload];

const taskOf = (id: string, botId: string, title: string): Task => ({
  id,
  botId,
  title,
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: START,
  updatedAt: START,
  lastSequence: 0,
});

/** A task's events folded as the engine client folds them. */
function fold(task: Task, events: Told[]): Transcript {
  const stored = events.map(([at, kind, payload], i): StoredEvent => ({
    sequence: i + 1,
    eventId: `${task.id}:e${i + 1}`,
    commandId: `${task.id}:c${i + 1}`,
    taskId: task.id,
    kind,
    occurredAt: START + at * MINUTE,
    payload,
  }));
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: task.id,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const listed = {
    otto: [{ key: TASK }],
    marlow: [{ key: MARLOW_TASK }],
    pip: [{ key: PIP_TASK }],
  };
  return transcriptOf(task.id, applyEvents(empty, stored), NOW.getTime(), undefined, BOTS, listed);
}

type Scene = "approval" | "question" | "mail" | "stopped";

/** Otto's `message_bot` call that started a helper's run. */
const messaged = (at: number, itemId: string, botId: string, taskId: string, asked: string) =>
  [
    at,
    "item.changed",
    {
      ...{ turnId: "u1", itemId, kind: "tool_call", status: "completed" },
      ...{ title: "clawtrate: message_bot", engineTool: "message_bot", detail: "Started." },
      ...{ startedTaskId: taskId, startedTurnId: `${botId}-1`, messagedBotId: botId, asked },
    },
  ] as Told;

/** The team's chat: Otto asks both helpers, and is done or, in `stopped`, stopped with them. */
function chat(scene: Scene): Transcript {
  const stop = (taskId: string, botId: string): Told[] => [
    [5, "handoff.target", { taskId, targetState: "open", targetEnd: "stopped" }],
    [5, "handoff.stop", { turnId: "u1", taskId, botId, stop: "stopped" }],
  ];
  return fold(taskOf(TASK, "otto", NAME), [
    [
      0,
      "message.sent",
      {
        ...{ messageId: "m1", role: "person", ordinal: 1, startsTurn: "u1" },
        text: "Is 14 Willow Lane worth a tour?",
      },
    ],
    [0, "turn.began", { turnId: "u1", canSteer: false }],
    messaged(1, "i1", "marlow", MARLOW_TASK, TO_MARLOW),
    messaged(1, "i2", "pip", PIP_TASK, TO_PIP),
    [
      2,
      "bot.message",
      {
        ...{ messageId: "b1", turnId: "u1", status: "whole", ordinal: 2 },
        text: "Marlow is checking the price and Pip is finding a time. I'll put it together when both are back.",
      },
    ],
    ...(scene === "stopped" ? [...stop(MARLOW_TASK, "marlow"), ...stop(PIP_TASK, "pip")] : []),
    ...(scene === "stopped" ? [[5, "turn.stopping", { turnId: "u1" }] as Told] : []),
    [
      scene === "stopped" ? 5 : 3,
      "turn.ended",
      { turnId: "u1", status: scene === "stopped" ? "stopped" : "finished" },
    ],
  ]);
}

const REQUESTS = {
  question: {
    ...{ requestId: "q1", kind: "question", prompt: QUESTION },
    options: [
      { id: "no", label: "Only the last 90 days" },
      { id: "yes", label: "Count older ones too" },
    ],
  },
  approval: {
    ...{ requestId: "w1", kind: "approval", prompt: COMMAND },
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "command", command: COMMAND, exact: true },
  },
  // An email only Noor can send. Its id is the approval's: the row's open request names "w1".
  mail: {
    ...{ requestId: "w1", kind: "approval", prompt: `Send this email from ${FROM}?` },
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    action: {
      kind: "access",
      mail: {
        ...{ from: FROM, to: ["seller@example.invalid"], cc: [], bcc: [] },
        ...{ subject: "Nearby sales", body: "Three homes on the street sold this year." },
        ...{ digest: "5f".repeat(32), state: "waiting" },
      },
    },
    you: { answer: false, decline: true },
    canAnswer: [{ name: "Noor", owner: true }],
  },
};

const marlow = (waits: keyof typeof REQUESTS): Transcript =>
  fold(taskOf(MARLOW_TASK, "marlow", "Nearby sales"), [
    [
      1,
      "message.sent",
      { messageId: "j1", role: "person", text: TO_MARLOW, ordinal: 1, startsTurn: "marlow-1" },
    ],
    [1, "turn.began", { turnId: "marlow-1", canSteer: false }],
    [2, "request.changed", { turnId: "marlow-1", ...REQUESTS[waits], status: "open" }],
  ]);

/** What of the team and who looks at it is not as usual. */
type More = {
  /** The team as the app has it now; null once it is removed. */
  team?: "led-by-removed-marlow" | null;
  /** What a Member's connection may do. */
  member?: true;
  plan?: true | "stopped";
};

async function open(page: Page, scene: Scene, theme: "dark" | "light" = "dark", more: More = {}) {
  await openFixture(page, `${OPEN}&panel=closed`, theme);
  await onEngine(page);
  const waits = scene === "stopped" ? null : scene;
  await page.evaluate(
    ({ keys, name, transcript, theirs, waits, more, texts }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const { waitingFor: _, ...like } = state.tasksByBot.otto![0]!;
        const row = (botId: string, key: string, title: string, preview: string): ListedTask => ({
          ...{ ...like, key, botId, title, preview },
          startedByBot: "otto",
          status: waits === null ? "stopped" : "running",
        });
        const helper = row("marlow", keys.marlow, "Nearby sales", texts.marlow);
        const team = {
          id: "team-homes",
          ...(more.plan && { planFirst: true }),
          name,
          goal: "Decide whether a listing is worth a tour and explain the price.",
          leadBotId: more.team === "led-by-removed-marlow" ? "marlow" : "otto",
          example: null,
          revision: 1,
          route: "lead" as const,
          chatKey: null,
          members: [
            { botId: "marlow", role: "Compares prices with nearby sales" },
            { botId: "otto", role: "" },
            { botId: "pip", role: "Books tours" },
          ].map((member) =>
            more.team === "led-by-removed-marlow" && member.botId === "marlow"
              ? { ...member, removed: "Marlow" }
              : member,
          ),
        };
        return {
          ...state,
          bots:
            more.team === "led-by-removed-marlow"
              ? state.bots.filter((bot) => bot.id !== "marlow")
              : state.bots,
          connection: {
            ...state.connection,
            botTeams: true,
            ...(more.plan && { botTeamPlans: true }),
            ...(more.member && { canManage: false }),
          },
          botTeams: more.team === null ? [] : [team],
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.key === keys.chat
                ? {
                    ...task,
                    title: name,
                    status: "idle" as const,
                    ...(more.team !== null && {
                      teamChat: {
                        teamId: team.id,
                        route: "lead" as const,
                        botIds: ["otto", "marlow", "pip"],
                        atWork: waits !== null,
                      },
                    }),
                  }
                : task,
            ),
            marlow: [
              {
                ...helper,
                ...(waits && {
                  status: "waiting" as const,
                  waitingFor: waits === "question" ? waits : ("approval" as const),
                  openRequests: [`marlow-1:${waits === "question" ? "q1" : "w1"}`],
                }),
              },
              ...(state.tasksByBot.marlow ?? []),
            ],
            pip: [row("pip", keys.pip, "Tour times", texts.pip), ...(state.tasksByBot.pip ?? [])],
          },
          transcripts: {
            ...state.transcripts,
            [keys.chat]: transcript,
            ...(theirs && { [keys.marlow]: theirs }),
          },
        };
      });
    },
    {
      keys: { chat: TASK, marlow: MARLOW_TASK, pip: PIP_TASK },
      name: NAME,
      transcript: more.plan
        ? fold(taskOf(TASK, "otto", NAME), [
            [
              0,
              "message.sent",
              {
                messageId: "m1",
                role: "person",
                ordinal: 1,
                startsTurn: "u1",
                text: "Is 14 Willow Lane worth a tour?",
              },
            ],
            [0, "turn.began", { turnId: "u1", canSteer: false }],
            [
              1,
              "message.sent",
              {
                messageId: "p1",
                role: "system",
                ordinal: 2,
                status: "whole",
                text: "The lead proposed a plan.",
                line: {
                  kind: "team-plan",
                  botId: "otto",
                  teamId: "team-homes",
                  planId: "p1",
                  turnId: "u1",
                  open: false,
                  receipt: null,
                  steps: [
                    { id: "price", botId: "marlow", name: "Marlow", brief: TO_MARLOW },
                    { id: "tour", botId: "pip", name: "Pip", brief: TO_PIP },
                  ],
                },
              },
            ],
            [
              2,
              "bot.message",
              {
                messageId: "b1",
                turnId: "u1",
                ordinal: 3,
                status: "whole",
                text: "Review the plan and press Start when you’re ready.",
              },
            ],
            [2, "turn.ended", { turnId: "u1", status: "finished" }],
            ...(more.plan === "stopped"
              ? ([
                  [
                    3,
                    "botTeam.plan.receipt",
                    {
                      messageId: "p1",
                      receipt: {
                        steps: [
                          { id: "price", botId: "marlow", name: "Marlow", taskId: MARLOW_TASK },
                          { id: "tour", botId: "pip", name: "Pip", taskId: PIP_TASK },
                        ],
                        leftOut: [],
                      },
                    },
                  ],
                  [
                    4,
                    "handoff.stop",
                    { turnId: "u1", taskId: PIP_TASK, botId: "pip", stop: "cancelled" },
                  ],
                ] as Told[])
              : []),
          ])
        : chat(scene),
      theirs: waits && marlow(waits),
      waits,
      more,
      texts: { marlow: TO_MARLOW, pip: TO_PIP },
    },
  );
  await expect(page.getByText("Is 14 Willow Lane worth a tour?")).toBeVisible();
}

/** Marlow goes on, answered here or somewhere else. */
const answered = (page: Page) =>
  page.evaluate((key) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        marlow: state.tasksByBot.marlow!.map(({ waitingFor: _, openRequests: __, ...task }) =>
          task.key === key ? { ...task, status: "running" as const } : task,
        ),
      },
    }));
  }, MARLOW_TASK);

const sent = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === type,
      ),
    type,
  );

/** The engine can schedule a message in a bot team's chat (#6499). */
const canSchedule = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, teamRoutines: true },
    }));
  });
const schedule = (page: Page) => page.getByRole("button", { name: "Schedule a message…" });

const heading = (page: Page) => page.getByTestId("team-heading");
const sheet = (page: Page) => page.getByTestId("who-can-see");
const card = (page: Page, bot: string) =>
  page.getByTestId("messaged-card").filter({ has: page.getByText(bot, { exact: true }) });
const line = (page: Page, bot: string) => card(page, bot).locator(":scope > summary");

test.describe("the team’s earlier conversation in the sidebar", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4322: same-named team chats say who receives messages before you open one", async ({
    page,
  }) => {
    await open(page, "stopped");
    const shared = "agent:otto:shared";
    const row = (key: string) => page.locator(`[data-testid="task"][data-key="${key}"]`);
    await expect(row(TASK).locator(".task-title")).toHaveText(NAME);
    await page.evaluate(
      ({ key, shared }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const tasks = state.tasksByBot.otto!;
          const earlier = tasks.find((task) => task.key === key)!;
          const both = { ...earlier, pinned: false, unread: false };
          return {
            ...state,
            botTeams: state.botTeams!.map((team) => ({
              ...team,
              route: "open" as const,
              chatKey: shared,
            })),
            tasksByBot: {
              ...state.tasksByBot,
              otto: [
                ...tasks.filter((task) => task.isMain),
                {
                  ...both,
                  key: shared,
                  teamChat: { ...both.teamChat!, route: "open" as const },
                },
                both,
              ],
            },
          };
        });
      },
      { key: TASK, shared },
    );
    for (const [key, route] of [
      [TASK, "Through the lead"],
      [shared, "Team chat"],
    ] as const) {
      const label = `${NAME} · ${route} · ${CHAT_NAME}`;
      await expect(row(key).locator(".task-title")).toHaveText(label);
      await expect(row(key)).toHaveAccessibleName(label);
    }
    await expect(row(TASK)).toHaveAttribute("aria-current", "true");
  });
});

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  const shot = (page: Page, name: string) =>
    picture(page, `bot-team-chat-${name}-${theme}-${size.name}.png`);

  test.describe(`a bot team's chat ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#8116: another helper at work keeps the waiting plan from saying nothing has started", async ({
      page,
    }) => {
      await open(page, "question", theme, { plan: true });
      const card = page.getByTestId("team-plan");
      await expect(card.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
      await expect(card).not.toContainText("Nothing has started yet.");
    });

    test("#8116: review each helper’s whole message and take out a step with the keyboard", async ({
      page,
    }) => {
      await open(page, "stopped", theme, { plan: true });
      const card = page.getByTestId("team-plan");
      await expect(card).toContainText(TO_MARLOW);
      await expect(card).toContainText(TO_PIP);
      const start = card.getByRole("button", { name: "Start", exact: true });
      await expect(start).toBeEnabled();
      await expect(card.getByText("Nothing has started yet.")).toBeVisible();
      await expect(card.locator("li .avatar")).toHaveCount(2);
      await shot(page, "plan");
      await card.getByRole("button", { name: "Take out step 2" }).press("Space");
      await expect(card.getByRole("button", { name: "Put back step 2" })).toBeFocused();
      await expect(card.getByText(TO_PIP)).toBeVisible();
      await shot(page, "plan-removed");
      await card.getByRole("button", { name: "Take out step 1" }).press("Enter");
      await expect(start).toBeDisabled();
    });

    test("#8116: a started plan says Stopped on the step that Stop cancelled and on no other", async ({
      page,
    }) => {
      await open(page, "stopped", theme, { plan: "stopped" });
      const steps = page.getByTestId("team-plan").getByRole("listitem");
      const stopped = (step: number) => steps.nth(step).getByText("Stopped", { exact: true });
      await expect(stopped(1)).toBeVisible();
      await expect(stopped(0)).toHaveCount(0);
      // An older plan, whose steps the chat no longer holds, says it on its one line.
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const items = chat.items.map((item) =>
            item.engineLine?.kind === "team-plan"
              ? { ...item, engineLine: { ...item.engineLine, steps: [] } }
              : item,
          );
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
        });
      }, TASK);
      await expect(page.getByText("Plan started with 2 steps. 1 stopped.")).toBeVisible();
    });

    test("#4322: the heading names the team and who leads, and its press says who can see the chat", async ({
      page,
    }) => {
      await open(page, "stopped", theme);
      await expect(heading(page)).toHaveAccessibleName(
        "Real estate, Otto leads. Who can see this?",
      );
      await expect(heading(page).locator(".avatar")).toHaveCount(3);
      // Whole at every width.
      for (const words of [NAME, "Otto leads"]) {
        const said = heading(page).getByText(words, { exact: true });
        await expect(said).toBeVisible();
        const cut = await said.evaluate((node) => node.scrollWidth > node.clientWidth);
        expect(cut, words).toBe(false);
      }
      await heading(page).click();
      await expect(sheet(page).getByRole("heading")).toHaveText("Who can see this?");
      await expect(sheet(page)).toContainText(
        "Your messages go to Otto, or to the bot you name with @. Each other bot sees only what it's asked, the goal and its own part. Joining shares no logins, accounts, memory or other chats.",
      );
      await expect(sheet(page).getByRole("listitem")).toHaveText([
        /^Otto\s*Lead$/,
        /^Marlow\s*Compares prices with nearby sales$/,
        /^Pip\s*Books tours$/,
      ]);
      await shot(page, "who");
      await sheet(page).getByRole("button", { name: "Done" }).click();
      await expect(sheet(page)).toHaveCount(0);
      await expect(heading(page)).toBeFocused();
    });

    test("#4322: a helper's approval is answered in the lead's chat, in the helper's own task", async ({
      page,
    }) => {
      await open(page, "approval", theme);
      await expect(card(page, "Marlow")).toHaveAttribute("open", "");
      await expect(line(page, "Marlow")).toContainText("Waiting for you");
      await expect(card(page, "Pip")).not.toHaveAttribute("open");
      const asked = page.getByTestId("approval-card");
      await expect(asked).toHaveCount(1);
      await expect(asked.getByRole("heading")).toHaveText("Marlow wants to run a command");
      await shot(page, "approval");
      await asked.locator('[data-decision="allow-once"]').focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() => sent(page, "resolveApproval"))
        .toMatchObject([{ key: MARLOW_TASK, decision: "allow-once" }]);
      await answered(page);
      await expect(card(page, "Marlow")).not.toHaveAttribute("open");
      await expect(line(page, "Marlow")).toBeFocused();
    });

    test("#4322: a helper's question is answered in the lead's chat, in the helper's own task", async ({
      page,
    }) => {
      await open(page, "question", theme);
      await expect(card(page, "Marlow")).toContainText(QUESTION);
      await shot(page, "question");
      await card(page, "Marlow").getByRole("button", { name: "Only the last 90 days" }).click();
      await expect.poll(() => sent(page, "answerQuestion")).toMatchObject([{ key: MARLOW_TASK }]);
    });

    test("#4811: an email only someone else can send says who can send it", async ({ page }) => {
      await open(page, "mail", theme);
      await expect(card(page, "Marlow")).toHaveAttribute("open", "");
      await expect(card(page, "Marlow")).toContainText("Only Noor can send this email.");
      await expect(card(page, "Marlow")).not.toContainText("Marlow needs your approval.");
      await shot(page, "mail");
    });

    test("#4811: someone who can't send another bot's email can still choose Don't send", async ({
      page,
    }) => {
      await open(page, "mail", theme);
      await expect(card(page, "Marlow")).toContainText(
        "Only Noor can send this email. You can still choose Don't send in Marlow.",
      );
    });

    test("#4322: Stop in the chat says who was stopped", async ({ page }) => {
      await open(page, "stopped", theme);
      await expect(page.getByTestId("transcript")).toContainText("Also stopped: Marlow and Pip.");
      await expect(page.getByTestId("stop")).toHaveCount(0);
      await expect(page.getByTestId("approval-card")).toHaveCount(0);
      await shot(page, "stopped");
    });

    test("#6499: a message is scheduled in this chat from its heading, and the unsent draft stays", async ({
      page,
    }) => {
      const words = "Check this week's new listings and tell me which are worth a tour.";
      await open(page, "stopped", theme);
      await expect(schedule(page)).toHaveCount(0);
      await canSchedule(page);
      const draft = page.getByTestId("composer-input");
      await draft.fill("Not sent yet");
      await schedule(page).click();
      const form = page.getByTestId("routine-editor");
      await form.getByLabel("Instructions").fill(words);
      await expect(form.getByRole("button", { name: "Create routine" })).toBeEnabled();
      await picture(form, `bot-team-chat-schedule-${theme}-${size.name}.png`);
      expect(await sent(page, "createTeamRoutine")).toEqual([]);
      // A file held over the form isn't for the chat behind it.
      await form.evaluate((node) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(["Rooms"], "rooms.txt"));
        node.dispatchEvent(new DragEvent("dragover", { bubbles: true, dataTransfer }));
      });
      await expect(page.getByTestId("file-drop")).toHaveCount(0);
      await form.getByRole("button", { name: "Create routine" }).click();
      await expect(form).toHaveCount(0);
      expect(await sent(page, "createTeamRoutine")).toMatchObject([
        { taskId: TASK, teamId: "team-homes", input: { botId: "otto", text: words } },
      ]);
      await expect(schedule(page)).toBeFocused();
      await expect(draft).toHaveValue("Not sent yet");
      await expect(page.getByTestId("transcript")).not.toContainText(words);
    });
  });
}

test.describe("a bot team's chat", () => {
  test("#6499: over a wallpaper the form keeps its own colours, and it stays with its words when the team is removed", async ({
    page,
  }) => {
    await enableExtended(page);
    await open(page, "stopped");
    await expect(page.locator(".chat-landscape canvas")).toBeVisible();
    await canSchedule(page);
    await schedule(page).click();
    const form = page.getByTestId("routine-editor");
    const create = form.getByRole("button", { name: "Create routine" });
    await expect(create).toBeEnabled();
    const surface = (of: typeof create) =>
      of.evaluate((node) => getComputedStyle(node).backgroundColor);
    // The heading's buttons are all of one colour there.
    expect(await surface(create)).not.toBe(
      await surface(form.getByRole("button", { name: "Cancel" })),
    );
    expect(await surface(create)).not.toBe(await surface(schedule(page)));
    await form.getByLabel("Instructions").fill("Not sent yet");
    await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        botTeams: [],
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map(({ teamChat, ...task }) =>
            task.key === key || !teamChat ? task : { ...task, teamChat },
          ),
        },
      }));
    }, TASK);
    await expect(form.getByTestId("editor-team")).toContainText("Its team was removed.");
    await expect(form.getByLabel("Instructions")).toHaveValue("Not sent yet");
    await expect(create).toBeDisabled();
  });

  for (const width of [320, 390, 900])
    test(`#6499: at ${width} wide the team, who leads and Schedule are clear of the other buttons`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page, "stopped");
      await canSchedule(page);
      for (const words of [NAME, "Otto leads"])
        await expect(heading(page).getByText(words, { exact: true })).toBeVisible();
      await expect(schedule(page)).toBeVisible();
      const boxes = await page
        .locator(".conversation-header button")
        .filter({ visible: true })
        .evaluateAll((all) => all.map((each) => each.getBoundingClientRect().toJSON() as DOMRect));
      for (const [i, box] of boxes.slice(1).entries())
        expect(box.left).toBeGreaterThanOrEqual(boxes[i]!.right);
      expect(boxes.at(-1)!.right).toBeLessThanOrEqual(width);
    });

  test.use(contextFor(WIDE));

  test("#5578: a held Enter or Space allows nothing a helper asks for in the team's chat, and a new press does", async ({
    page,
  }) => {
    await open(page, "approval");
    const allow = page.locator('[data-decision="allow-once"]');
    // A new card takes no press at all for its first half second (STILL_MS).
    await expect(allow).toBeEnabled();
    await allow.focus();
    for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    await settle(page);
    expect(await sent(page, "resolveApproval")).toEqual([]);
    await page.keyboard.press("Enter");
    await expect
      .poll(() => sent(page, "resolveApproval"))
      .toMatchObject([{ key: MARLOW_TASK, decision: "allow-once" }]);
  });

  test("#4322: Stop is there while a helper works, though the lead is done, and stops the team by button and by key", async ({
    page,
  }) => {
    await open(page, "approval");
    const stop = page.getByTestId("stop");
    await expect(stop).toHaveAccessibleName("Stop everyone in Real estate");
    await stop.click();
    await expect
      .poll(() => sent(page, "stopBotTeam"))
      .toEqual([{ type: "stopBotTeam", key: TASK }]);
    expect(await sent(page, "stopRun")).toEqual([]);
    await expect(stop).toHaveCount(0);

    await open(page, "approval");
    await expect(stop).toBeVisible();
    await page.keyboard.press("ControlOrMeta+.");
    await expect
      .poll(() => sent(page, "stopBotTeam"))
      .toEqual([{ type: "stopBotTeam", key: TASK }]);
  });

  test("#4322: the keyboard opens who can see the chat and leaves it where it was", async ({
    page,
  }) => {
    await open(page, "stopped");
    await heading(page).focus();
    await page.keyboard.press("Enter");
    await expect(sheet(page).getByRole("heading")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await expect(heading(page)).toBeFocused();
    // The way to the page where the team is changed.
    await page.keyboard.press("Enter");
    await sheet(page).getByRole("button", { name: "Bot teams" }).click();
    await expect(settingsPage(page).locator("#b-section-title")).toHaveText("Bot teams");
  });

  test("#4322: the heading is the team's in its chat alone, going from one task of the lead's to another", async ({
    page,
  }) => {
    await open(page, "stopped");
    const tasks = page.getByRole("list", { name: "Otto's tasks" });
    await tasks.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(heading(page)).toHaveCount(0);
    await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
    await tasks.getByRole("button", { name: new RegExp(`^${NAME}`) }).click();
    await expect(heading(page)).toBeVisible();
  });

  test("#4322: a Member reads who is in the team, answers and stops, and is offered no way to change it", async ({
    page,
  }) => {
    await open(page, "approval", "dark", { member: true });
    await expect(page.getByTestId("approval-card")).toHaveCount(1);
    await expect(page.getByTestId("stop")).toBeVisible();
    await heading(page).click();
    await expect(sheet(page).getByRole("button", { name: "Done" })).toBeVisible();
    await expect(sheet(page).getByRole("button", { name: "Bot teams" })).toHaveCount(0);
  });

  test("#4322: a chat keeps its own lead after another bot led the team and was removed", async ({
    page,
  }) => {
    await open(page, "stopped", "dark", { team: "led-by-removed-marlow" });
    await expect(heading(page)).toHaveAccessibleName("Real estate, Otto leads. Who can see this?");
    await heading(page).click();
    await expect(sheet(page).getByRole("listitem")).toHaveText([
      /^Otto\s*Lead$/,
      /^Marlow\s*Compares prices with nearby sales\s*Removed$/,
      /^Pip\s*Books tours$/,
    ]);
  });

  test("#4322: the chat of a removed team is headed as any task, and its Stop is the lead's own", async ({
    page,
  }) => {
    await open(page, "approval", "dark", { team: null });
    await expect(heading(page)).toHaveCount(0);
    await expect(page.locator(".title-pill")).toHaveAccessibleName(
      "Otto, Real estate. Show details.",
    );
    // Otto's own run is done, and nobody else's is his to stop here.
    await expect(page.getByTestId("stop")).toHaveCount(0);
    // What a bot it messaged asks is still answered here, as in any chat.
    await expect(page.getByTestId("approval-card")).toHaveCount(1);
  });

  test("#4322: a helper's approval answered elsewhere closes in the lead's chat, and one folded stays folded", async ({
    page,
  }) => {
    await open(page, "approval");
    await expect(card(page, "Marlow")).toHaveAttribute("open", "");
    await answered(page);
    await expect(page.getByTestId("approval-card")).toHaveCount(0);
    await expect(card(page, "Marlow")).not.toHaveAttribute("open");
    await expect(line(page, "Marlow")).toContainText("Sent");
  });
});
