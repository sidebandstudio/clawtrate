// The engine's shell (its bots and its task list) as the state's bots, tasks and discovery. A bot
// or task that did not change keeps its object, and so does a list none of whose rows changed.
import type {
  Bot,
  ClawtrateState,
  DiscoveryState,
  EngineAgent,
  EngineImport,
  ReadStamp,
  Task,
  TaskFast,
  TaskStatus,
  TunnelLookReason,
  TunnelState,
} from "@clawtrate/core";
import { plainPreview } from "@clawtrate/core";
import {
  offeredBy,
  type Shell,
  type ShellAgent,
  type ShellBot,
  type ShellTask,
  type ShellTunnel,
} from "@clawtrate/engine/wire";

/** The model an account offers first: no model named, so the agent runs its own default. */
export const DEFAULT_MODEL = "default";

const TASK_STATUS: Record<string, TaskStatus> = {
  idle: "idle",
  queued: "queued",
  running: "running",
  waiting: "waiting",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

/** A bot as the screens draw it; `avatarUrl` its picture file as last read, null for none. */
export function botOf(bot: ShellBot, avatarUrl: string | null = null): Bot {
  return {
    id: bot.id,
    name: bot.name,
    ...(bot.missingFolder !== undefined && {
      missingFolder: bot.missingFolder,
    }),
    emoji: null,
    avatarUrl,
    // The line under its name, as a gateway's bot gives it.
    theme: bot.label,
    model: bot.model,
    isDefault: false,
    permissions: bot.permissions,
    ...(bot.closedTo !== undefined && { closedTo: bot.closedTo }),
    ...(bot.canUseMac !== undefined && { canUseMac: bot.canUseMac }),
    ...(bot.usesProfile !== undefined && { usesProfile: bot.usesProfile }),
    ...(bot.rules !== undefined &&
      bot.ruleStatus !== undefined && {
        rules: {
          deny: [...bot.rules.deny],
          ...(bot.rules.writeOnly === undefined ? {} : { writeOnly: [...bot.rules.writeOnly] }),
          status: bot.ruleStatus,
        },
      }),
    ...(bot.archivedTasks ? { archivedTasks: bot.archivedTasks } : {}),
    // Undo of a rename is offered only for the one it can still undo.
    ...(bot.renameId !== null && bot.previousName !== null ? { renameId: bot.renameId } : {}),
  };
}

/** What the list calls a task with no title yet, as it does a task made empty on a gateway. */
export const UNTITLED = "New task";

export const titleOf = (title: string): string => (title === "" ? UNTITLED : title);

/**
 * What a task runs on, as the screens read a session row's: the model its bot gives it, its own
 * when it has one (each `<agent>/<model>`, the agent's default named `default`), its own effort,
 * and its speed: its own, else its bot's.
 */
function choiceOf(task: ShellTask, bot: ShellBot | undefined): Partial<Task> {
  if (bot === undefined) return {};
  const ref = (model: string | null) => `${bot.agent}/${model ?? DEFAULT_MODEL}`;
  const mode = task.fast ?? bot.fast;
  const fast: TaskFast =
    task.fast === null
      ? { mode, from: mode ? "defaults" : "none" }
      : { mode, from: "task", own: task.fast };
  return {
    inheritedModel: ref(bot.model),
    ...(task.model === null ? {} : { modelOverride: ref(task.model) }),
    ...(task.effort === null ? {} : { effort: task.effort }),
    fast,
  };
}

export function taskOf(task: ShellTask, bot: ShellBot | undefined): Task {
  const waitingFor = task.waitingFor === "approval" || task.waitingFor === "question";
  return {
    key: task.id,
    botId: task.botId,
    sessionId: task.id,
    title: titleOf(task.title),
    preview: plainPreview(task.preview),
    // The list goes by a task's last message, as the engine orders it.
    updatedAt: task.lastMessageAt ?? task.updatedAt,
    status: TASK_STATUS[task.status] ?? "idle",
    unread: task.unread,
    ...(task.pinned ? { pinned: true } : {}),
    ...(task.isMain ? { isMain: true } : {}),
    ...(waitingFor ? { waitingFor: task.waitingFor as "approval" | "question" } : {}),
    // Only a task its own bot started: one another bot's `message_bot` started is drawn from that
    // message, and listed as started from the sender's task its Messaged card would read "Sent to".
    ...(task.startedBy === null || task.startedBy.botId !== task.botId
      ? {}
      : { startedBy: { botId: task.startedBy.botId, fromKey: task.startedBy.taskId } }),
    ...choiceOf(task, bot),
    ...(task.filesRev === undefined ? {} : { filesRev: task.filesRev }),
  };
}

/** Whether two flat objects hold the same values; a value that is an object, by its JSON. */
function same(a: object, b: object): boolean {
  const left = Object.entries(a);
  const equal = (x: unknown, y: unknown) =>
    Object.is(x, y) ||
    (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y));
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => equal((b as Record<string, unknown>)[key], value))
  );
}

/** `next`, with each row equal to one of `held` replaced by it; `held` itself when all are. */
function keep<T extends object>(held: readonly T[] | undefined, next: T[], id: (row: T) => string) {
  const byId = new Map((held ?? []).map((row) => [id(row), row]));
  const rows = next.map((row) => {
    const old = byId.get(id(row));
    return old !== undefined && same(old, row) ? old : row;
  });
  const unchanged =
    held !== undefined && held.length === rows.length && rows.every((row, i) => row === held[i]);
  return unchanged ? (held as T[]) : rows;
}

/**
 * What the first-run page reads of an agent's program: not its models, and its sign-in's line only
 * where the engine starts no sign-in for it, for the person to run.
 */
const agentOf = (agent: ShellAgent): EngineAgent => ({
  agent: agent.agent,
  state: agent.state,
  ...(agent.canAskFirst === undefined ? {} : { canAskFirst: agent.canAskFirst }),
  canInstall: agent.canInstall,
  canSignIn: agent.canSignIn,
  installCommand: agent.installCommand,
  ...(!agent.canSignIn && agent.signInCommand !== null && { signInCommand: agent.signInCommand }),
  installing: agent.installing,
  installUnfinished: agent.installUnfinished,
  ...(agent.signedOutBecause === undefined ? {} : { signedOutBecause: agent.signedOutBecause }),
  ...(agent.version === undefined ? {} : { version: agent.version }),
  signingIn: agent.signingIn,
  lastSignIn: agent.lastSignIn,
  // Absent from an engine that gives no mark: the page then keeps to what it saw running.
  ...(agent.lastSignInId === undefined ? {} : { lastSignInId: agent.lastSignInId }),
  ...(agent.checkFailed === undefined ? {} : { checkFailed: agent.checkFailed }),
  lookedAt: agent.lookedAt,
});

/** The running import's counts, as the shell carries them; none while none runs. */
const importOf = (shell: Shell): EngineImport | undefined => {
  if (shell.import === undefined) return undefined;
  const { id, product, bots, chats, messages } = shell.import;
  return {
    id,
    product,
    bots: { done: bots.done, total: bots.total },
    chats: { done: chats.done, total: chats.total },
    messages: { done: messages.done },
  };
};

/** A bot is shown once its folder is made, and until it is removed. */
export const shownBots = (shell: Shell): ShellBot[] =>
  shell.bots.filter((bot) => bot.status === "ready" || bot.status === "failed");

export function foldShell(
  state: ClawtrateState,
  shell: Shell,
  read: ReadStamp,
  pictureOf: (bot: ShellBot) => string | null = () => null,
): ClawtrateState {
  const shown = shownBots(shell).map((bot) => botOf(bot, pictureOf(bot)));
  const bots = keep(state.bots, shown, (bot) => bot.id);
  const grouped: Record<string, Task[]> = {};
  for (const bot of bots) grouped[bot.id] = [];
  const byId = new Map(shell.bots.map((bot) => [bot.id, bot]));
  for (const task of shell.tasks) grouped[task.botId]?.push(taskOf(task, byId.get(task.botId)));
  const tasksByBot: Record<string, Task[]> = {};
  for (const [botId, tasks] of Object.entries(grouped)) {
    tasksByBot[botId] = keep(state.tasksByBot[botId], tasks, (task) => task.key);
  }
  const sameTasks =
    Object.keys(tasksByBot).length === Object.keys(state.tasksByBot).length &&
    Object.entries(tasksByBot).every(([botId, tasks]) => state.tasksByBot[botId] === tasks);
  const discovery: DiscoveryState = {
    status: "ready",
    error: null,
    detail: null,
    partial: false,
    tasksRead: read,
    botsRead: read,
  };
  const held = state.discovery;
  const sameDiscovery =
    same(
      { ...held, tasksRead: null, botsRead: null },
      { ...discovery, tasksRead: null, botsRead: null },
    ) &&
    held.tasksRead !== null &&
    same(held.tasksRead, read) &&
    held.botsRead != null &&
    same(held.botsRead, read);
  // The engine's turn limit, which the engine keeps and enforces: Settings reads it here.
  const minutes = shell.settings?.turnLimitMinutes;
  const sameLimit = minutes === undefined || minutes === state.turnLimitMinutes;
  // Only the agents the engine offers that this app knows: a row for another is never listed here.
  const offers = offeredBy(shell);
  const agents = shell.agents?.filter((agent) => offers(agent.agent)).map(agentOf);
  const sameAgents =
    agents === undefined || JSON.stringify(agents) === JSON.stringify(state.engineAgents);
  const running = importOf(shell);
  const sameImport = JSON.stringify(running) === JSON.stringify(state.engineImport);
  // The local network: whether it is on and listens, and, to the engine's owner alone, why it
  // doesn't and the port it keeps there. Its addresses stay with the engine, and the pin is never
  // in a shell.
  const owner = state.connection.scopes.includes("owner");
  const why = owner && shell.lan?.reason !== undefined && { reason: shell.lan.reason };
  const port = owner && shell.lan?.port !== undefined && { port: shell.lan.port };
  const lan = shell.lan && { on: shell.lan.on, listening: shell.lan.listening, ...why, ...port };
  const held$ = state.connection.lan;
  const sameLan = JSON.stringify(lan) === JSON.stringify(held$);
  // Tailscale, to the engine's owner alone, and only what it is: never its name or its command.
  const tunnel = owner ? tunnelOf(shell.tunnel) : undefined;
  const sameTunnel = JSON.stringify(tunnel) === JSON.stringify(state.connection.tunnel);
  if (
    bots === state.bots &&
    sameTasks &&
    sameDiscovery &&
    sameLimit &&
    sameAgents &&
    sameImport &&
    sameLan &&
    sameTunnel
  )
    return state;
  // An import that ended leaves the state.
  const { engineImport: _ended, ...rest } = state;
  const { lan: _gone, tunnel: _off, ...kept } = state.connection;
  const connection = {
    ...kept,
    ...(lan && { lan }),
    ...(tunnel && { tunnel }),
  };
  const sameConnection = sameLan && sameTunnel;
  return {
    ...(sameImport ? state : rest),
    bots,
    tasksByBot: sameTasks ? state.tasksByBot : tasksByBot,
    discovery: sameDiscovery ? held : discovery,
    ...(sameLimit ? {} : { turnLimitMinutes: minutes }),
    ...(sameAgents ? {} : { engineAgents: agents }),
    ...(sameImport || running === undefined ? {} : { engineImport: running }),
    ...(sameConnection ? {} : { connection }),
  };
}

const LOOK_REASONS: readonly TunnelLookReason[] = [
  "not-found",
  "not-signed-in",
  "not-running",
  "no-https",
  "version",
  "not-supported",
  "failed",
];

/** The shell's tunnel as the owner's state keeps it; a reason this app doesn't know is `failed`. */
function tunnelOf(tunnel: ShellTunnel | undefined): TunnelState | undefined {
  if (tunnel === undefined) return undefined;
  const { looking, working, available, on } = tunnel;
  const known = LOOK_REASONS.find((each) => each === tunnel.reason);
  const reason = tunnel.reason === undefined ? {} : { reason: known ?? "failed" };
  const ours = on && tunnel.ours !== undefined ? { ours: tunnel.ours } : {};
  return { looking, working, available, ...reason, on, ...ours };
}
