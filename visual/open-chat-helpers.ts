// A bot team's open chat (#4322) as the fixture draws it: a short script of who said what, folded
// into the chat's transcript and the two reads of it the way the engine client folds an engine's
// (packages/engine-client/src/fold/). Pip leads Otto and Marlow.
import type { Page } from "@playwright/test";
import { unreadEvidence } from "../packages/core/src/index.ts";
import type {
  Bot,
  ClawtrateState,
  GatewayAccount,
  Task as ListedTask,
  TeamAsked,
  TeamEntry,
  Transcript,
} from "../packages/core/src/index.ts";
import type {
  AgentRequest,
  StoredEvent,
  Task,
  TaskFile,
  Turn,
} from "../packages/engine/src/wire/frames.ts";
import { approvalCard, drawnAs, questionCard } from "../packages/engine-client/src/fold/cards.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { runOf } from "../packages/engine-client/src/fold/runs.ts";
import { handedFile, transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { enableExtended, expect, NOW, openFixture } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

/** The chat: a task of Pip's, which leads. */
export const TASK = "agent:pip:week";
export const TEAM = "Real estate";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** When the plan a bot used up here starts again: 7:20 PM. */
const PLAN_RESETS = NOW.getTime() + 100 * MINUTE;

type Payload = Record<string, unknown>;
type State = TeamAsked["state"];
type Asked = {
  taskId: string;
  botId: string;
  by: { at: number; runId: string | null; messageId: string | null };
  turn: Turn;
  state: State;
  actions: number;
  request?: AgentRequest;
};

/** What the chat holds, as one step after another leaves it. */
export type TeamScene = {
  transcript: Transcript;
  entries: TeamEntry[];
  asked: TeamAsked[];
  tasks: (Pick<ListedTask, "key" | "botId" | "status" | "title" | "updatedAt"> & {
    waitingFor?: "approval" | "question";
    openRequests?: string[];
  })[];
  /** Each helper's own task that waits on the person, as opening it gives it. */
  theirs: Record<string, Transcript>;
  atWork: boolean;
};

export type AskFor =
  | { kind: "approval"; command: string }
  | { kind: "question"; prompt: string; options: readonly string[] };

export const taskIdOf = (botId: string, nth = 1) => `agent:${botId}:asked-${nth}`;

const taskRow = (id: string, botId: string, title: string, at: number): Task => ({
  ...{ id, botId, title, status: "idle", waitingFor: null, agentSessionId: null },
  ...{ agentSubscription: null, titleSource: "person", pinned: false, unread: false },
  ...{ archivedAt: null, startedBy: null, isMain: false, model: null, effort: null, fast: null },
  ...{ fastUnavailable: false, createdAt: at, updatedAt: at, lastSequence: 0 },
});

/** Plays a chat of `lead` and `others`, one step a call; `scene` is what the app then has of it. */
export class TeamPlay {
  at: number;
  private readonly start: number;
  private events: StoredEvent[] = [];
  private asked: Asked[] = [];
  private entries: TeamEntry[] = [];
  private ordinal = 0;
  private n = 0;
  private run: string | null = null;
  private runs = 0;
  /** The calls the run has made so far. */
  private calls = 0;
  private readonly bots: readonly Pick<Bot, "id" | "name">[];
  private readonly lead: string;

  constructor(bots: readonly Pick<Bot, "id" | "name">[], lead = "pip", minutesAgo = 30) {
    this.bots = bots;
    this.lead = lead;
    this.start = this.at = NOW.getTime() - minutesAgo * MINUTE;
  }

  wait(seconds: number): this {
    this.at += seconds * SECOND;
    return this;
  }

  private tell(kind: string, payload: Payload): void {
    const n = (this.n += 1);
    this.events.push({
      ...{ sequence: n, eventId: `e${n}`, commandId: `c${n}`, taskId: TASK },
      ...{ kind, occurredAt: this.at, payload },
    });
  }
  private next = () => (this.ordinal += 1);
  private nameOf = (botId: string) => this.bots.find((bot) => bot.id === botId)!.name;

  private begin(): Payload {
    this.calls = 0;
    this.run = `run-${(this.runs += 1)}`;
    return { startsTurn: this.run };
  }

  /** The person writes: to the lead, or to one bot by name. */
  you(text: string, to?: string): this {
    const messageId = `you-${this.n}`;
    const ordinal = this.next();
    if (to !== undefined) {
      const taskId = this.open(to, { at: this.at, runId: null, messageId });
      const handedTo = { botId: to, taskId, state: "open" };
      this.tell("message.sent", { messageId, role: "person", text, ordinal, handedTo });
      return this;
    }
    this.tell("message.sent", { messageId, role: "person", text, ordinal, ...this.begin() });
    this.tell("turn.began", { turnId: this.run, canSteer: false });
    return this;
  }

  private open(botId: string, by: Asked["by"]): string {
    const taskId = taskIdOf(botId, this.asked.filter((each) => each.botId === botId).length + 1);
    const turn: Turn = {
      ...{ id: `${taskId}:turn`, taskId, messageId: `${taskId}:asked`, status: "running" },
      ...{ canSteer: false, stopRequested: false, createdAt: this.at, startedAt: this.at },
      ...{ endedAt: null, failureKind: null, failureMessage: null, resetsAt: null },
      ...{ stopReason: null, handed: true },
    } as Turn;
    this.asked.push({ taskId, botId, by, turn, state: "working", actions: 0 });
    return taskId;
  }

  /** The lead's run asks others, each with its own words. */
  asks(requests: Record<string, string>): this {
    for (const [botId, asked] of Object.entries(requests)) {
      const taskId = this.open(botId, { at: this.at, runId: this.run, messageId: null });
      this.tell("item.changed", {
        ...{ turnId: this.run, itemId: `ask-${taskId}`, kind: "tool_call", status: "completed" },
        ...{ title: "clawtrate: message_bot", engineTool: "message_bot", detail: "Started." },
        ...{ startedTaskId: taskId, startedTurnId: `${taskId}:turn`, messagedBotId: botId, asked },
        ordinal: this.next(),
      });
      this.calls += 1;
      this.wait(1);
    }
    return this;
  }

  /** The lead runs a command itself. */
  does(command: string): this {
    const ordinal = this.next();
    this.tell("item.changed", {
      ...{ turnId: this.run, itemId: `command-${ordinal}`, kind: "command", ordinal },
      ...{ status: "completed", title: command, detail: null },
    });
    this.calls += 1;
    return this;
  }

  /** The lead says something; its run ends there unless `on`. */
  says(text: string, on = false): this {
    const ordinal = this.next();
    const messageId = `${this.run}/message-${ordinal}`;
    this.tell("bot.message", {
      ...{ messageId, turnId: this.run, status: "whole", ordinal, text, callsBefore: this.calls },
    });
    return on ? this : this.ends();
  }

  ends(status: "finished" | "stopped" = "finished"): this {
    if (this.run !== null) this.tell("turn.ended", { turnId: this.run, status });
    this.run = null;
    return this;
  }

  private newest = (botId: string) => this.asked.findLast((each) => each.botId === botId)!;

  did(botId: string, actions: number): this {
    this.newest(botId).actions = actions;
    return this;
  }

  /** A bot's answer comes back, whole, with what it handed over; the lead's run reads it. */
  answers(
    botId: string,
    text: string,
    /** `nth`: which of its requests it answers, where that isn't the newest. */
    more: { actions?: number; files?: TaskFile[]; late?: true; nth?: number } = {},
  ): this {
    const id = more.nth && taskIdOf(botId, more.nth);
    const asked = this.asked.find(({ taskId }) => taskId === id) ?? this.newest(botId);
    const { taskId, by } = asked;
    asked.state = "answered";
    asked.actions = more.actions ?? asked.actions;
    asked.turn = { ...asked.turn, status: "finished", endedAt: this.at };
    const handed = (more.files ?? []).map((file) => handedFile(file, this.at));
    this.entries.push({
      ...{ id: `${taskId}:reply`, at: this.at, n: this.n, botId, taskKey: taskId, asked: by },
      ...{ kind: "answer", text },
      pictures: handed.flatMap((each) => each.pictures ?? []),
      files: handed.flatMap((each) => each.files ?? []),
      ...(more.late && { late: true }),
    });
    const ordinal = this.next();
    this.tell("message.sent", {
      ...{ messageId: `${taskId}:back`, role: "person", text, ordinal },
      ...{ fromBot: botId, fromTask: taskId },
      ...(by.runId !== null && this.begin()),
    });
    if (by.runId !== null) this.tell("turn.began", { turnId: this.run, canSteer: false });
    return this;
  }

  /** A bot waits on the person, in its own task. */
  needs(botId: string, wants: AskFor): this {
    const asked = this.newest(botId);
    const options =
      wants.kind === "approval"
        ? [
            { id: "accept", label: "Allow" },
            { id: "decline", label: "Decline" },
          ]
        : wants.options.map((label, i) => ({ id: `option-${i}`, label }));
    asked.state = "waiting";
    asked.request = {
      ...{ id: "ask", taskId: asked.taskId, turnId: asked.turn.id, kind: wants.kind },
      ...{ prompt: wants.kind === "approval" ? wants.command : wants.prompt, options },
      ...{ status: "open", answer: null, createdAt: this.at },
      ...(wants.kind === "approval" && {
        action: { kind: "command", command: wants.command, exact: true },
      }),
    } as unknown as AgentRequest;
    return this;
  }

  /** The person answered it, here or anywhere: the bot works on. */
  settled(botId: string, optionId: string): this {
    const asked = this.newest(botId);
    const request = {
      ...asked.request!,
      ...{ status: "answered", answer: { optionId }, answeredAt: this.at },
    } as unknown as AgentRequest;
    delete asked.request;
    asked.state = "working";
    const from = {
      ...{ id: `${asked.taskId}:${asked.turn.id}:ask`, at: this.at, n: this.n, botId },
      ...{ taskKey: asked.taskId, asked: asked.by },
    };
    this.entries.push(
      drawnAs(request) === "approval"
        ? { ...from, kind: "approval", card: approvalCard(request, botId) }
        : { ...from, kind: "question", card: questionCard(request) },
    );
    return this;
  }

  /** Its plan's limit stops a bot before it answers, and the chat is told. */
  usedUp(botId: string): this {
    const asked = this.newest(botId);
    asked.state = "failed";
    asked.turn = {
      ...{ ...asked.turn, status: "failed", endedAt: this.at },
      ...{ failureKind: "usage-limit", failureMessage: "Usage limit reached." },
      ...{ resetsAt: PLAN_RESETS, subscriptionId: "claude" },
    };
    return this.unfinished(
      botId,
      `${this.nameOf(botId)} reached its plan's limit before it answered. If it answers later, the answer comes here.`,
    );
  }

  private unfinished(botId: string, text: string): this {
    const { taskId, by } = this.newest(botId);
    const ordinal = this.next();
    this.tell("message.sent", {
      ...{ messageId: `${taskId}:unfinished`, role: "person", text, ordinal },
      ...{ fromBot: botId, fromTask: taskId, unfinished: { kind: "run-unfinished" } },
      ...(by.runId !== null && this.begin()),
    });
    if (by.runId !== null) this.tell("turn.began", { turnId: this.run, canSteer: false });
    return this;
  }

  /** The person stops a bot in its own task: this chat is sent nothing of it. */
  stoppedThere(botId: string): this {
    const asked = this.newest(botId);
    asked.state = "stopped";
    asked.turn = { ...asked.turn, status: "stopped", stopRequested: true, endedAt: this.at };
    delete asked.request;
    return this;
  }

  /** The person's Stop: everyone at work, and the line it leaves. `lead`: how it found the lead. */
  stop(lead: "working" | "waiting" = "working"): this {
    const runs: { botId: string; taskId: string; turnId: string; was: string }[] = [];
    if (this.run !== null)
      runs.push({ botId: this.lead, taskId: TASK, turnId: this.run, was: lead });
    for (const asked of this.asked) {
      const was = asked.state;
      if (was !== "working" && was !== "waiting" && was !== "queued" && was !== "answered")
        continue;
      runs.push({ botId: asked.botId, taskId: asked.taskId, turnId: asked.turn.id, was });
      if (was === "answered") continue;
      asked.state = "stopped";
      asked.turn = {
        ...{ ...asked.turn, status: "stopped", stopRequested: true, endedAt: this.at },
      };
      delete asked.request;
    }
    if (this.run !== null) this.tell("turn.stopping", { turnId: this.run });
    this.ends("stopped");
    this.tell("message.sent", {
      ...{ messageId: `stop-${this.n}`, role: "system", ordinal: this.next() },
      ...{ text: "Everyone at work in this chat was asked to stop.", chatStopped: { runs } },
    });
    return this;
  }

  /** A line of the engine's own in the chat. */
  line(text: string): this {
    const ordinal = this.next();
    this.tell("message.sent", { messageId: `line-${this.n}`, role: "system", text, ordinal });
    return this;
  }

  scene(): TeamScene {
    const empty = fromSnapshot({
      ...{ t: "task.snapshot", taskId: TASK, sequence: 0 },
      task: taskRow(TASK, this.lead, TEAM, this.start),
      ...{ messages: [], turns: [], items: [], requests: [], earlier: false },
    });
    const listed = Object.fromEntries(
      this.bots.map(({ id }) => [
        id,
        this.asked.filter((each) => each.botId === id).map(({ taskId }) => ({ key: taskId })),
      ]),
    );
    listed[this.lead] = [{ key: TASK }, ...(listed[this.lead] ?? [])];
    const open = this.asked.filter(({ state }) => state === "working" || state === "waiting");
    return {
      transcript: transcriptOf(
        ...([TASK, applyEvents(empty, this.events), NOW.getTime(), undefined] as const),
        ...([this.bots, listed] as const),
      ),
      entries: this.entries,
      asked: this.asked.map(({ taskId, botId, by, state, actions, turn }) => ({
        ...{ taskKey: taskId, botId, asked: by, state, actions },
        run: runOf(turn, [], [], null),
      })),
      tasks: this.asked.map(({ taskId, botId, state, request, turn }) => ({
        ...{ key: taskId, botId, title: "Asked in Real estate" },
        status:
          state === "answered"
            ? "done"
            : state === "working"
              ? "running"
              : (state as ListedTask["status"]),
        updatedAt: turn.endedAt ?? this.at,
        ...(request && {
          waitingFor: request.kind as "approval" | "question",
          openRequests: [`${turn.id}:${request.id}`],
        }),
      })),
      theirs: Object.fromEntries(
        this.asked.flatMap(({ taskId, botId, request, turn }) =>
          request ? [[taskId, waiting(taskId, botId, turn, request, this.bots)]] : [],
        ),
      ),
      atWork: this.run !== null || open.length > 0,
    };
  }
}

function waiting(
  taskId: string,
  botId: string,
  turn: Turn,
  { taskId: _, turnId: __, ...request }: AgentRequest,
  bots: readonly Pick<Bot, "id" | "name">[],
): Transcript {
  const task = taskRow(taskId, botId, "Asked in Real estate", turn.createdAt);
  const events = [
    [
      "message.sent",
      {
        ...{ messageId: turn.messageId, role: "person", text: "A request.", ordinal: 1 },
        startsTurn: turn.id,
      },
    ],
    ["turn.began", { turnId: turn.id, canSteer: false }],
    ["request.changed", { ...request, requestId: request.id, turnId: turn.id }],
  ] as const;
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", taskId, sequence: 0, task },
    ...{ messages: [], turns: [], items: [], requests: [], earlier: false },
  });
  const stored = events.map(([kind, payload], i): StoredEvent => ({
    ...{ sequence: i + 1, eventId: `${taskId}:${i}`, commandId: `${taskId}:${i}`, taskId, kind },
    ...{ occurredAt: turn.createdAt, payload },
  }));
  return transcriptOf(taskId, applyEvents(empty, stored), NOW.getTime(), undefined, bots, {});
}

type Host = {
  clawtrateFixture: Fixture & {
    invoke(command: { type: string; key?: string; startedKey?: string }): Promise<unknown>;
  };
  /** What the reads answer now, and how many were asked for. */
  teamReads: { entries: TeamEntry[]; asked: TeamAsked[]; count: Record<string, number> };
};

export type ShowOptions = {
  theme?: "dark" | "light";
  /** More bots than the fixture has, and other names for its own. */
  bots?: readonly { id: string; name: string }[];
  /** The bots of the chat, the lead first. */
  team?: readonly string[];
  route?: "lead" | "open";
  /** The chat has a picture behind it. */
  wallpaper?: boolean;
};

export const PLAY_BOTS = [
  { id: "pip", name: "Pip" },
  { id: "otto", name: "Otto" },
  { id: "marlow", name: "Marlow" },
] as const;

/** Opens the chat as `scene` has it. */
export async function openTeamChat(page: Page, scene: TeamScene, options: ShowOptions = {}) {
  if (options.wallpaper) await enableExtended(page);
  await openFixture(
    page,
    `scene=main&bot=pip&task=${TASK}&access=admin&panel=closed`,
    options.theme ?? "dark",
  );
  await onEngine(page);
  await page.evaluate(() => {
    const host = window as unknown as Host;
    const { clawtrateFixture } = host;
    host.teamReads = { entries: [], asked: [], count: {} };
    const original = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = async (command) => {
      const { entries, asked, count } = host.teamReads;
      if (command.type !== "readTeamAsked" && command.type !== "readTeamEntries")
        return original(command);
      count[command.type] = (count[command.type] ?? 0) + 1;
      if (command.type === "readTeamAsked") return { status: "read", asked };
      const { startedKey } = command;
      return {
        status: "page",
        entries: entries.filter((each) => !startedKey || each.taskKey === startedKey),
        earlier: null,
      };
    };
  });
  await showScene(page, scene, options);
  await expect(page.getByTestId("team-heading")).toBeVisible();
}

/** The same chat a step later: what the engine tells the app, then what the reads give. */
export async function showScene(page: Page, scene: TeamScene, options: ShowOptions = {}) {
  const { bots = PLAY_BOTS, team = bots.map(({ id }) => id), route = "open" } = options;
  await page.evaluate(
    ({ scene, bots, team, route, key, name, resets, evidence }) => {
      const host = window as unknown as Host;
      Object.assign(host.teamReads, { entries: scene.entries, asked: scene.asked });
      host.clawtrateFixture.setState((state: ClawtrateState) => {
        const lead = team[0]!;
        const like = Object.values(state.tasksByBot).flat()[0]!;
        const plain = {
          ...{ sessionId: like.sessionId, unread: false, inheritedModel: like.inheritedModel },
        };
        const model = state.bots.find((bot) => bot.id === "otto")!;
        const named = bots.map(({ id, name }) => ({
          ...(state.bots.find((bot) => bot.id === id) ?? model),
          ...{ id, name },
        }));
        const rest = state.bots.filter((bot) => !bots.some(({ id }) => id === bot.id));
        const tasksByBot = { ...state.tasksByBot };
        for (const { id } of bots)
          tasksByBot[id] = (tasksByBot[id] ?? []).filter(
            (task) => task.key !== key && !task.key.includes(":asked-"),
          );
        for (const task of scene.tasks)
          tasksByBot[task.botId]!.unshift({
            ...{ ...plain, preview: null, startedByBot: lead },
            ...task,
          } as ListedTask);
        const plan = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
          ...{ id: `claude:${id}`, provider: "claude", label: "Default", type: null },
          ...{ status: "ok", expiresAt: null, kind: "subscription", made: null, keptBy: null },
          ...{ logoutSupported: false, subscription: id, ...more },
        });
        const usedUp = scene.asked.some(({ run }) => run?.error?.kind === "usage-limit");
        const { transcript } = scene;
        tasksByBot[lead]!.unshift({
          ...{ ...plain, key, botId: lead, title: name, preview: null },
          status: scene.atWork ? "running" : "done",
          updatedAt: transcript.items.at(-1)?.timestamp ?? Date.now(),
          teamChat: { teamId: "team-homes", route, botIds: [...team], atWork: scene.atWork },
        } as ListedTask);
        return {
          ...state,
          bots: [...named, ...rest.filter((bot) => bot.id !== "main")],
          connection: { ...state.connection, botTeams: true, botTeamOpen: true, handTo: true },
          botTeams: [
            {
              ...{ id: "team-homes", name, leadBotId: lead, example: null, revision: 1 },
              ...{ goal: "Decide whether a listing is worth a tour and explain the price." },
              ...{ route, chatKey: key },
              members: team.map((botId) => ({ botId, role: "" })),
            },
          ],
          tasksByBot,
          accounts: {
            ...state.accounts,
            accounts: [
              plan("claude", { plan: "max", ...(usedUp && { out: { until: resets } }) }),
              plan("work", { label: "Work", plan: "team" }),
            ],
            bindings: bots.map(({ id }) => ({
              ...{ botId: id, account: "claude:claude", model: null, effort: null },
              ...{ provider: "claude", primary: "claude/default@claude:claude" },
              mode: "account" as const,
              fallbacks: null,
              suffixLost: false,
              accountMissing: false,
              order: null,
              evidence,
              fallbacksUnwritten: false,
            })),
          },
          transcripts: { ...state.transcripts, ...scene.theirs, [key]: transcript },
        };
      });
    },
    {
      scene,
      bots,
      team,
      route,
      key: TASK,
      name: TEAM,
      resets: PLAN_RESETS,
      evidence: unreadEvidence,
    },
  );
}
