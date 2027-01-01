// The engine's shell (its bots and its task list) as the state's bots, tasks and discovery. A bot
// or task that did not change keeps its object, and so does a list none of whose rows changed.
import { DEFAULT_MODEL, MAX_MACHINE_MODELS, MAX_WORK_MACHINES } from "@clawtrate/core";
import type {
  Bot,
  CatalogModel,
  ClawtrateState,
  DiscoveryState,
  EngineAgent,
  EngineImport,
  JobsOn,
  ReadStamp,
  Task,
  TaskAsking,
  TaskAskingAction,
  TaskFast,
  TaskStatus,
  TunnelLookReason,
  TunnelState,
  WorkMachine,
} from "@clawtrate/core";
import { MAX_OPEN_REQUEST_IDS, plainPreview } from "@clawtrate/core";
import { appsOf } from "./apps.ts";
import { botTeamsOf, teamChatOf } from "./bot-teams.ts";
import { connectionsOf } from "./connections.ts";
import { serviceLinksOf, serviceWaitsIn } from "./service-links.ts";
import {
  CHOICE_REQUIRED,
  offeredBy,
  type BotCheckIns,
  type DeviceTunnel,
  type Shell,
  type ShellChanges,
  type ShellAgent,
  type ShellBot,
  type ShellMachine,
  type ShellTask,
  type ShellTunnel,
} from "@clawtrate/engine/wire";
import { PEOPLE } from "@clawtrate/engine/people";
import { cardId, settingAsked } from "./cards.ts";

export { DEFAULT_MODEL };

const TASK_STATUS: Record<string, TaskStatus> = {
  idle: "idle",
  queued: "queued",
  running: "running",
  waiting: "waiting",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

/**
 * Whether a turn of the bot asks for a model first, as the engine decides it (`whyNotRunnable`): its
 * agent needs one chosen, and the bot's own wasn't chosen for the subscription it runs on.
 */
export const needsModel = (
  bot: Pick<ShellBot, "agent" | "model" | "modelSubscription" | "subscription">,
): boolean =>
  CHOICE_REQUIRED[bot.agent] && (bot.model === null || bot.modelSubscription !== bot.subscription);

/** The list in Rules, including reads a previous app cannot describe. */
export function allowedActions(bot: ShellBot): Bot["allowed"] {
  if (bot.allowed === undefined && bot.allowedReads === undefined) return undefined;
  return [
    ...(bot.allowed ?? []).map((each, at) => {
      const on = bot.allowedOn?.[at];
      return { ...each, ...(typeof on === "string" && { on }) };
    }),
    ...(bot.allowedReads ?? []).map(({ at: _, ...read }) => read),
  ];
}

/** A bot as the screens draw it; `avatarUrl` its picture file as last read, null for none. */
export function botOf(bot: ShellBot & Partial<BotCheckIns>, avatarUrl: string | null = null): Bot {
  return {
    id: bot.id,
    name: bot.name,
    // With its id, which bot this is: one made again under the same id is another (#3734).
    createdAt: bot.createdAt,
    ...(bot.botSequence !== undefined && { botSequence: bot.botSequence }),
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
    // A level this build has no name for is none: it then offers no choice of it.
    ...((bot.macLevel === "view" || bot.macLevel === "control") && { macLevel: bot.macLevel }),
    ...(bot.usesProfile !== undefined && { usesProfile: bot.usesProfile }),
    commandsRev: bot.commandsRev,
    ...(bot.instructionsRev !== undefined && { instructionsRev: bot.instructionsRev }),
    ...(bot.filesRev !== undefined && { filesRev: bot.filesRev }),
    ...(bot.rules !== undefined &&
      bot.ruleStatus !== undefined && {
        rules: {
          deny: [...bot.rules.deny],
          ...(bot.rules.writeOnly === undefined ? {} : { writeOnly: [...bot.rules.writeOnly] }),
          status: bot.ruleStatus,
        },
      }),
    ...(bot.askFirst !== undefined && { askFirst: [...bot.askFirst] }),
    ...(bot.askStatus !== undefined && { askStatus: { ...bot.askStatus } }),
    ...(bot.asksWithout !== undefined && { asksWithout: bot.asksWithout }),
    ...(bot.canAsk !== undefined && {
      canAsk: {
        ...(bot.canAsk.without && { without: [...bot.canAsk.without] }),
        connected: bot.canAsk.connected,
        ...(bot.canAsk.shellAndWeb && { shellAndWeb: bot.canAsk.shellAndWeb }),
      },
    }),
    ...(bot.google !== undefined && { google: { ...bot.google } }),
    ...((bot.allowed !== undefined || bot.allowedReads !== undefined) && {
      allowed: allowedActions(bot)!,
    }),
    ...((bot.allowedAt !== undefined || bot.allowedReads !== undefined) && {
      allowedAt: [
        ...(bot.allowedAt ?? bot.allowed?.map(() => null) ?? []),
        ...(bot.allowedReads ?? []).map(({ at }) => at),
      ],
    }),
    ...(bot.keptAlways !== undefined && { keptAlways: [...bot.keptAlways] }),
    ...(bot.tools !== undefined && { tools: [...bot.tools] }),
    ...(bot.runsADay !== undefined && { runsADay: bot.runsADay }),
    ...(bot.weekLimit !== undefined && { weekLimit: bot.weekLimit && { ...bot.weekLimit } }),
    ...(bot.usedAt !== undefined && { usedAt: bot.usedAt }),
    ...(bot.checkIns ? { routinesOn: bot.checkIns } : {}),
    ...(bot.ownModels !== undefined && { ownModels: { ...bot.ownModels } }),
    ...(bot.archivedTasks ? { archivedTasks: bot.archivedTasks } : {}),
    ...(bot.settledMac !== undefined && {
      settledMac: bot.settledMac.map(({ id, title, createdAt }) => ({
        key: id,
        title: titleOf(title),
        createdAt,
      })),
    }),
    ...(bot.worksOn !== undefined && { worksOn: bot.worksOn }),
    ...(bot.needsSubscription === true && { needsSubscription: true as const }),
    ...(needsModel(bot) && { needsModel: true as const }),
    ...(bot.arriving === true && { arriving: true as const }),
    ...(bot.cantChat === true && { cantChat: true as const }),
    ...(bot.cantChatWhy !== undefined && { cantChatWhy: bot.cantChatWhy }),
    ...(bot.cantStartMain === true && { cantStartMain: true as const }),
    // Undo of a rename is offered only for the one it can still undo.
    ...(bot.renameId !== null && bot.previousName !== null ? { renameId: bot.renameId } : {}),
  };
}

/** What the list calls a task with no title yet, as it does a task made empty on a gateway. */
export const UNTITLED = "New task";

export const titleOf = (title: string): string => (title === "" ? UNTITLED : title);

const modelRef = (bot: ShellBot, model: string | null) => `${bot.agent}/${model ?? DEFAULT_MODEL}`;

/**
 * What a task runs on, as the screens read a session row's: the model its bot gives it, its own
 * when it has one (each `<agent>/<model>`, the agent's default named `default`), its own effort,
 * and its speed: its own, else its bot's.
 */
function choiceOf(task: ShellTask, bot: ShellBot | undefined): Partial<Task> {
  if (bot === undefined) return {};
  const mode = task.fast ?? bot.fast;
  const fast: TaskFast =
    task.fast === null
      ? { mode, from: mode ? "defaults" : "none" }
      : { mode, from: "task", own: task.fast };
  return {
    inheritedModel: modelRef(bot, bot.model),
    ...(task.model === null ? {} : { modelOverride: modelRef(bot, task.model) }),
    ...(task.effort === null ? {} : { effort: task.effort }),
    fast,
  };
}

/** Keep the starting bot even when it has since been deleted. */
function starterOf(task: ShellTask): Pick<Task, "startedByBot" | "startedBy"> {
  const starter = Object.hasOwn(task, "startedBy") ? task.startedBy : null;
  if (typeof starter !== "object" || starter === null || !Object.hasOwn(starter, "botId"))
    return {};
  const { botId } = starter;
  if (typeof botId !== "string" || botId === "") return {};
  // Only a task its own bot started gets the "started from" line. A message from another bot
  // already names its sender and the task it came from.
  return botId === task.botId
    ? { startedByBot: botId, startedBy: { botId, fromKey: starter.taskId } }
    : { startedByBot: botId };
}

const ACTION_KINDS: readonly TaskAskingAction["kind"][] = [
  "command",
  "file_change",
  "tool",
  "access",
];
const COMPUTER: readonly NonNullable<TaskAskingAction["computer"]>[] = [
  "consent",
  "accessibility",
  "recording",
];
const words = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * The request a waiting task waits on, as the list of what needs the person reads it: only while
 * the task waits on it, and only the parts the engine gave of the shape this app knows.
 */
function askingOf(task: ShellTask): TaskAsking | undefined {
  const asking = task.status === "waiting" ? task.asking : undefined;
  if (
    asking === undefined ||
    !words(asking.requestId) ||
    !words(asking.turnId) ||
    (asking.kind !== "question" && asking.kind !== "approval") ||
    typeof asking.prompt !== "string" ||
    !Number.isFinite(asking.createdAt)
  )
    return undefined;
  const action = asking.action;
  const kind = ACTION_KINDS.find((each) => each === action?.kind);
  return {
    requestId: cardId({ turnId: asking.turnId, id: asking.requestId }),
    kind: asking.kind,
    prompt: asking.prompt,
    createdAt: asking.createdAt,
    ...(action === undefined || kind === undefined
      ? {}
      : {
          action: {
            kind,
            ...(COMPUTER.includes(action.computer!) ? { computer: action.computer! } : {}),
            ...(action.macLevel === "view" ? { macLevel: action.macLevel } : {}),
            ...(action.macControl === "asked" ? { macControl: action.macControl } : {}),
            ...(words(action.macBlocked) ? { macBlocked: action.macBlocked } : {}),
            // The one call of its kind: `state-bounds.ts` keeps room for no other.
            ...(kind === "command" && words(action.command) ? { command: action.command } : {}),
            ...((kind === "file_change" || kind === "access") &&
            Array.isArray(action.paths) &&
            action.paths.every(words)
              ? { paths: [...action.paths] }
              : {}),
            ...(kind === "tool" && words(action.server) && { server: action.server }),
            ...(kind === "tool" && words(action.tool) ? { tool: action.tool } : {}),
            ...(kind === "tool" && words(action.place?.name) && words(action.place.folder)
              ? {
                  place: {
                    name: action.place.name,
                    folder: action.place.folder,
                    ...(action.place.search === true && { search: true as const }),
                  },
                }
              : {}),
          },
        }),
    ...(asking.ownerOnly === true && { ownerOnly: true }),
    ...(asking.byOwner === true && { byOwner: true }),
    ...settingAsked(asking.requestId),
    ...(asking.live === true && { live: true }),
    ...(asking.kind === "question" && asking.endsWithRun === true && { endsWithRun: true }),
    ...(asking.stopAsking === true && { stopAsking: true }),
    ...(asking.inWords === true && { inWords: true }),
    ...(words(asking.title) && { title: asking.title }),
  };
}

/**
 * The ids of a task's open requests, each as `askingOf` names one: only a list the engine gave in
 * full and of the shape this app knows, never cut. Else none, and any request may still be open.
 */
function openRequestsOf(task: ShellTask): Pick<Task, "openRequests"> {
  const open: unknown = task.openRequests;
  if (
    !Array.isArray(open) ||
    open.length > MAX_OPEN_REQUEST_IDS ||
    !open.every(
      (each) =>
        typeof each === "object" && each !== null && words(each.requestId) && words(each.turnId),
    )
  )
    return {};
  return {
    openRequests: open.map((each) => cardId({ turnId: each.turnId, id: each.requestId })),
  };
}

/** The routine whose run made the task, only in the shape this app knows. */
function routineOf({ routine, title, titleSource }: ShellTask): Pick<Task, "routine"> {
  if (routine === undefined || !words(routine.id) || !words(routine.name)) return {};
  if (!Number.isFinite(routine.at)) return {};
  const { id, name, at } = routine;
  const named = titleSource !== "routine" && title !== name;
  return {
    routine: {
      id,
      name,
      at,
      ...(routine.deleted === true && { deleted: true as const }),
      ...(named && { named: true as const }),
    },
  };
}

/** How the last run of a routine there ended, only in the shape this app knows. */
function routineRunOf({ routineRun: run }: ShellTask): Pick<Task, "routineRun"> {
  if (run === undefined || !words(run.id) || !Number.isFinite(run.endedAt)) return {};
  return {
    routineRun: {
      id: run.id,
      endedAt: run.endedAt,
      ...(run.failed === true && { failed: true as const }),
      ...(run.brief === true && { brief: true as const }),
    },
  };
}

export function taskOf(task: ShellTask, bot: ShellBot | undefined): Task {
  const asking = askingOf(task);
  const waitingFor = task.waitingFor === "approval" || task.waitingFor === "question";
  // Its message goes again by itself at the plan's reset: nothing failed for the lists meanwhile.
  const waitsForReset = task.status === "failed" && task.waitsForReset === true;
  // The list goes by a task's last message, as the engine orders it.
  const updatedAt = task.lastMessageAt ?? task.updatedAt;
  return {
    key: task.id,
    botId: task.botId,
    sessionId: task.id,
    title: titleOf(task.title),
    preview: task.previewPlain ? task.preview : plainPreview(task.preview),
    ...(task.missedRun && { missedRun: task.missedRun }),
    updatedAt,
    status: waitsForReset ? "idle" : (TASK_STATUS[task.status] ?? "idle"),
    unread: task.unread,
    readThrough: task.lastSequence,
    ...(task.suggestionsAfter && { suggestionsAfter: task.suggestionsAfter }),
    ...(task.replyInProgress && { replyInProgress: true }),
    // A person's mark: an open chat's read on opening leaves it (`useGatewayRead`).
    ...(task.markedUnreadAt === undefined ? {} : { unreadMarker: task.markedUnreadAt }),
    ...(task.pinned ? { pinned: true } : {}),
    ...(task.isMain ? { isMain: true } : {}),
    ...(waitingFor ? { waitingFor: task.waitingFor as "approval" | "question" } : {}),
    ...(asking === undefined ? {} : { asking }),
    ...openRequestsOf(task),
    ...(task.status === "waiting" &&
      task.liveHiddenQuestion === true && { liveHiddenQuestion: true }),
    ...(task.status === "waiting" && task.liveApproval === true && { liveApproval: true }),
    ...starterOf(task),
    ...choiceOf(task, bot),
    ...(task.filesRev === undefined ? {} : { filesRev: task.filesRev }),
    ...(task.lastMessageAt === null && { noMessages: true as const }),
    ...(task.cutOff === true && { cutOff: true as const }),
    ...((task.endedAs === "time-limit" || task.endedAs === "handed-on") && {
      endedAs: task.endedAs,
    }),
    ...(waitsForReset && { waitsForReset }),
    ...(task.status === "failed" &&
      task.notTriedAgain !== undefined && { notTriedAgain: task.notTriedAgain }),
    ...(task.lastRun && {
      lastRun: {
        id: task.lastRun.turnId,
        status: task.lastRun.status === "failed" ? ("failed" as const) : ("done" as const),
        ...(task.lastRun.asks === true && { asks: true as const }),
      },
    }),
    ...(task.running && { running: task.running }),
    ...(task.waitsFor !== undefined && { waitsFor: task.waitsFor }),
    ...(task.sendsApart === true && { sendsApart: true as const }),
    ...(task.waitingApart && { waitingApart: task.waitingApart }),
    ...(task.runningOn !== undefined && { runningOn: task.runningOn }),
    ...(task.activityAt !== undefined &&
      task.activityAt !== updatedAt && { activityAt: task.activityAt }),
    ...(task.teamPreviewBy && { teamPreviewBy: task.teamPreviewBy }),
    ...(task.askedFromChat && { askedFromChat: task.askedFromChat }),
    ...(task.teamHeld && { teamHeld: task.teamHeld }),
    ...(task.teamChat && { teamChat: teamChatOf(task.teamChat) }),
    ...routineOf(task),
    ...routineRunOf(task),
    ...(task.personAtMac === true && { personAtMac: true as const }),
    ...(task.loadsTools === true && { loadsTools: true as const }),
    ...(task.checkingApp === true && { checkingApp: true as const }),
    ...(task.limitIn !== undefined && { limitIn: task.limitIn }),
    ...(task.usesMac === true && { usesMac: true as const }),
    ...(task.sawMac === true && { sawMac: true as const }),
    ...((task.macNeeds === "accessibility" || task.macNeeds === "recording") && {
      macNeeds: task.macNeeds,
    }),
    ...(task.macPaused === true && { macPaused: true as const }),
    ...(task.macWaits === true && { macWaits: true as const }),
    ...(task.mayUseMac === true && { mayUseMac: true as const, createdAt: task.createdAt }),
    ...(task.cantChange === true && { cantChange: true as const }),
    ...(task.cantDelete === true && { cantDelete: true as const }),
    ...(task.cantWrite === true && { cantWrite: true as const }),
    ...(task.waitsForOthers === true && { waitsForOthers: true as const }),
    ...(task.cantWrite === true && task.whose && { whose: task.whose }),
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
const agentOf = (agent: ShellAgent, windows: boolean): EngineAgent => ({
  agent: agent.agent,
  state: agent.state,
  ...(agent.canAskFirst === undefined ? {} : { canAskFirst: agent.canAskFirst }),
  ...(agent.asksNotYet === true && { asksNotYet: true }),
  ...(windows && { windows: true }),
  canInstall: agent.canInstall,
  canSignIn: agent.canSignIn,
  ...(agent.signsInBy === undefined ? {} : { signsInBy: agent.signsInBy }),
  ...(agent.freeModels === undefined ? {} : { freeModels: agent.freeModels }),
  ...(agent.signInAccounts === undefined ? {} : { signInAccounts: agent.signInAccounts }),
  ...(agent.installRefused === undefined
    ? { installCommand: agent.installCommand }
    : {
        installCommand: null,
        installRefused:
          agent.installRefused === "blocked-by-policy" ||
          agent.installRefused === "could-not-check" ||
          agent.installRefused === "check-too-long"
            ? agent.installRefused
            : "unknown",
      }),
  ...(!agent.canSignIn && agent.signInCommand !== null && { signInCommand: agent.signInCommand }),
  installing: agent.installing,
  ...(agent.installStep === undefined ? {} : { installStep: agent.installStep }),
  ...(agent.installSize === undefined ? {} : { installSize: agent.installSize }),
  ...(agent.installSlow === true && { installSlow: true }),
  installUnfinished: agent.installUnfinished,
  ...(agent.signedOutBecause === undefined ? {} : { signedOutBecause: agent.signedOutBecause }),
  ...(agent.launcherRefused === true && { launcherRefused: true }),
  ...(agent.doesntStart === true && { doesntStart: true }),
  ...(agent.version === undefined ? {} : { version: agent.version }),
  ...(agent.programNeeds === undefined ? {} : { programNeeds: agent.programNeeds }),
  ...(agent.programUntried === undefined ? {} : { programUntried: agent.programUntried }),
  ...(agent.canUpdate === true && { canUpdate: true }),
  ...(agent.updateWaits === true && { updateWaits: true }),
  ...(agent.updating === true && { updating: true }),
  ...(agent.updateBroke === true && { updateBroke: true }),
  ...(agent.updateLosesChats === true && { updateLosesChats: true }),
  ...(agent.updateCommand === undefined ? {} : { updateCommand: agent.updateCommand }),
  ...(agent.homebrewAhead === true && { homebrewAhead: true }),
  ...(agent.updateTo === undefined ? {} : { updateTo: agent.updateTo }),
  ...(agent.updateFrom === undefined ? {} : { updateFrom: agent.updateFrom }),
  ...(agent.sameCopy === true && { sameCopy: true }),
  signingIn: agent.signingIn,
  lastSignIn: agent.lastSignIn,
  // Absent from an engine that gives no mark: the page then keeps to what it saw running.
  ...(agent.lastSignInId === undefined ? {} : { lastSignInId: agent.lastSignInId }),
  ...(agent.signingInId === undefined ? {} : { signingInId: agent.signingInId }),
  ...(agent.checkFailed === undefined ? {} : { checkFailed: agent.checkFailed }),
  lookedAt: agent.lookedAt,
});

/** A machine bots work on, with only the agents this app knows that the engine offers. */
const machineOf = (
  machine: ShellMachine,
  offers: (agent: string) => boolean,
  models: CatalogModel[] | undefined,
): WorkMachine => ({
  id: machine.id,
  name: machine.name,
  connected: machine.connected,
  lastSeenAt: machine.lastSeenAt,
  ...(machine.agents && {
    agents: machine.agents
      .filter(({ agent }) => offers(agent))
      .map(({ agent, state, tooOldToAsk }) => ({
        agent,
        state,
        ...(tooOldToAsk && { tooOldToAsk: [...tooOldToAsk] }),
      })),
  }),
  ...(machine.asksNotYet && {
    asksNotYet: { ...machine.asksNotYet, agents: machine.asksNotYet.agents.filter(offers) },
  }),
  ...(machine.moveLink && { moveLink: machine.moveLink }),
  ...(machine.bringing === true && { bringing: true }),
  ...(typeof machine.sendsFiles === "boolean" && { sendsFiles: machine.sendsFiles }),
  ...(machine.canDuplicate === true && { canDuplicate: true }),
  ...(machine.twoConnected === true && { twoConnected: true }),
  ...(models && { models }),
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
export const shownBots = (shell: Shell): Shell["bots"] =>
  shell.bots.filter((bot) => bot.status === "ready" || bot.status === "failed");

/** Where each bot's running tasks run: a subscription once a bot, not on each of its tasks. */
function jobsOf(tasks: readonly ShellTask[]): Map<string, JobsOn[]> {
  const byBot = new Map<string, JobsOn[]>();
  for (const { id, botId, runsOn } of tasks) {
    if (runsOn === undefined) continue;
    const jobs = byBot.get(botId) ?? [];
    byBot.set(botId, jobs);
    const there = jobs.find((each) => each.id === runsOn.id);
    if (there) there.tasks.push(id);
    else jobs.push({ ...runsOn, tasks: [id] });
  }
  return byBot;
}

export function foldShell(
  state: ClawtrateState,
  shell: Shell & { changed?: ShellChanges; more?: boolean },
  read: ReadStamp,
  pictureOf: (bot: ShellBot) => string | null = () => null,
  /** The app shows what waits from Slack and Discord (`EngineClientOptions.showsServiceWaits`). */
  showsServiceWaits = false,
  /** The app has the people of a shared engine (`EngineClientOptions.people`). */
  showsPeople: boolean = PEOPLE,
  /** A machine's models, as last read (`createModelsThere`). */
  modelsOn: (machineId: string) => CatalogModel[] | undefined = () => undefined,
  /** It names the Slack workspace of each (`EngineClientOptions.showsWorkspaces`). */
  showsWorkspaces = false,
): ClawtrateState {
  const jobs = jobsOf(shell.tasks);
  const visible = shownBots(shell);
  const shown = visible.map((bot) => {
    const jobsOn = jobs.get(bot.id);
    return { ...botOf(bot, pictureOf(bot)), ...(jobsOn && { jobsOn }) };
  });
  const bots = keep(state.bots, shown, (bot) => bot.id);
  const grouped = new Map<
    string,
    {
      bot: ShellBot;
      held: Task[];
      index: number;
      byKey?: Map<string, Task>;
      rows?: Task[];
    }
  >();
  for (const bot of visible)
    grouped.set(bot.id, { bot, held: state.tasksByBot[bot.id] ?? [], index: 0 });
  const waits = showsServiceWaits ? serviceWaitsIn(shell, showsWorkspaces) : undefined;
  const changed = shell.changed && new Set(shell.changed.at);
  for (const [place, task] of shell.tasks.entries()) {
    const group = grouped.get(task.botId);
    if (!group) continue;
    const { bot, held } = group;
    const index = group.index++;
    let row = held[index];
    if (row?.key !== task.id) {
      group.byKey ??= new Map(held.map((each) => [each.key, each]));
      row = group.byKey.get(task.id);
    }
    // A task the engine didn't resend can still inherit new defaults or gain or lose a wait.
    const serviceWaits = waits?.get(task.id);
    if (
      !row ||
      !changed ||
      changed.has(place) ||
      row.inheritedModel !== modelRef(bot, bot.model) ||
      row.fast?.mode !== (task.fast ?? bot.fast) ||
      (row.serviceWaits !== serviceWaits &&
        JSON.stringify(row.serviceWaits) !== JSON.stringify(serviceWaits))
    ) {
      const next = taskOf(task, bot);
      if (serviceWaits) next.serviceWaits = serviceWaits;
      if (!row || !same(row, next)) row = next;
    }
    if (row !== held[index]) group.rows ??= held.slice(0, index);
    group.rows?.push(row);
  }
  const tasksByBot: Record<string, Task[]> = {};
  for (const [botId, { held, rows, index }] of grouped) {
    tasksByBot[botId] = rows ?? (index === held.length ? held : held.slice(0, index));
  }
  const sameTasks =
    Object.keys(tasksByBot).length === Object.keys(state.tasksByBot).length &&
    Object.entries(tasksByBot).every(([botId, tasks]) => state.tasksByBot[botId] === tasks);
  const discovery: DiscoveryState = {
    // Not read until all of it came: a chat that isn't listed yet is no chat that is gone.
    status: shell.more ? "loading" : "ready",
    error: null,
    detail: null,
    partial: shell.more === true,
    tasksRead: shell.more ? null : read,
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
  const freeModelChoice =
    shell.settings?.freeModels !== true
      ? undefined
      : shell.settings.canResetFreeModels === true
        ? "chosen"
        : "legacy";
  const minutes = shell.settings?.turnLimitMinutes;
  const sameLimit = minutes === undefined || minutes === state.turnLimitMinutes;
  // Whether the bots may use T3 Code. An engine from before the switch says nothing, as one with it off.
  const t3Code = shell.settings?.t3Code === true;
  // Only the agents the engine offers that this app knows: a row for another is never listed here.
  const offers = offeredBy(shell);
  const windows = state.connection.windows === true;
  const agents = shell.agents
    ?.filter((agent) => offers(agent.agent))
    .map((agent) => agentOf(agent, windows));
  const sameAgents =
    agents === undefined || JSON.stringify(agents) === JSON.stringify(state.engineAgents);
  // To a connection that manages the engine alone; none otherwise.
  let modelsLeft = MAX_MACHINE_MODELS;
  const workMachines = shell.machines?.slice(0, MAX_WORK_MACHINES).map((machine) => {
    // A machine's list is kept whole or not at all: cut, it would offer what its programs don't.
    const listed = modelsOn(machine.id);
    const models = listed && listed.length <= modelsLeft ? listed : undefined;
    modelsLeft -= models?.length ?? 0;
    return machineOf(machine, offers, models);
  });
  const sameMachines = JSON.stringify(workMachines) === JSON.stringify(state.workMachines);
  // Whether its bots can work on one: an engine that says nothing runs none there.
  const elsewhere = shell.botsElsewhere === true;
  const running = importOf(shell);
  const sameImport = JSON.stringify(running) === JSON.stringify(state.engineImport);
  // Whether this computer joined another engine, and its last move there.
  const work = shell.work;
  const sameWork = JSON.stringify(work) === JSON.stringify(state.engineWork);
  // Whether it was copied from another computer. A state this app doesn't know is one to ask about.
  const copied = (shell.copied || shell.copiedFrom) && {
    ...(shell.copied && {
      state: shell.copied === "not-here" ? ("not-here" as const) : ("asking" as const),
    }),
    ...(shell.copiedFrom && { from: shell.copiedFrom }),
    ...(shell.copiedPhones === true && { phones: true as const }),
  };
  const sameCopied = JSON.stringify(copied) === JSON.stringify(state.engineCopied);
  // The devices waiting for a yes, to a connection that may change settings.
  const joining = shell.joining && {
    letIn: shell.joining.letIn === true,
    requests: shell.joining.requests.map(({ id, codeId, name, askedAt, expiresAt }) => ({
      id,
      codeId,
      name,
      askedAt,
      expiresAt,
    })),
    ...(shell.joining.answered && {
      answered: { id: shell.joining.answered.id, yes: shell.joining.answered.yes },
    }),
  };
  const sameJoining = JSON.stringify(joining) === JSON.stringify(state.joining);
  // The local network: whether it is on and listens, and, to the engine's owner alone, why it
  // doesn't and the port it keeps there. Its addresses stay with the engine, and the pin is never
  // in a shell.
  const owner = state.connection.scopes.includes("owner");
  const why = owner && shell.lan?.reason !== undefined && { reason: shell.lan.reason };
  const port = owner && shell.lan?.port !== undefined && { port: shell.lan.port };
  const lan = shell.lan && { on: shell.lan.on, listening: shell.lan.listening, ...why, ...port };
  const held$ = state.connection.lan;
  const sameLan = JSON.stringify(lan) === JSON.stringify(held$);
  // Tailscale: to the engine's owner, all the shell says of it but its name and its command; to
  // anyone else, and from an engine that sent only a device's part, whether it serves the engine
  // and could, once the engine could look.
  const full = shell.tunnel !== undefined && "looking" in shell.tunnel ? shell.tunnel : undefined;
  const tunnel = owner && full ? tunnelOf(full) : lookedTunnel(shell.tunnel);
  const sameTunnel = JSON.stringify(tunnel) === JSON.stringify(state.connection.tunnel);
  const ownersDevice = shell.ownersDevice === true;
  const savedAnswers = typeof shell.savedAnswers === "number" ? shell.savedAnswers : undefined;
  const { profileRev } = shell;
  const makesNone = shell.cantMakeBots === true;
  const runsHeld = shell.runsHeld === true;
  const reviews = shell.reviewsStarts === true;
  const projects = shell.projectFolders === true;
  const cantSetTurnLimit = shell.cantSetTurnLimit === true;
  const checksTurnLimit = shell.checksTurnLimit === true;
  const cantRunComputer = shell.cantRunComputer === true;
  const ownersAlone = shell.ownersAlone === true;
  // A device that is nobody's changes nothing that `manage` lets one change.
  const onlyReads = shell.onlyReads === true;
  // A shared engine names the viewer, except on a device that belongs to nobody yet.
  // The people list alone can't tell us this: a Member never gets it.
  const hasTeam = shell.you !== undefined || ownersAlone || onlyReads;
  const didOnlyRead = state.connection.onlyReads === true;
  const canManage =
    !onlyReads &&
    (didOnlyRead ? state.connection.scopes.includes("manage") : state.connection.canManage);
  const sameOwner =
    ownersDevice === (state.connection.ownersDevice === true) &&
    savedAnswers === state.connection.savedAnswers &&
    profileRev === state.connection.profileRev &&
    cantSetTurnLimit === (state.connection.cantSetTurnLimit === true) &&
    checksTurnLimit === (state.connection.checksTurnLimit === true) &&
    cantRunComputer === (state.connection.cantRunComputer === true) &&
    ownersAlone === (state.connection.ownersAlone === true) &&
    onlyReads === didOnlyRead &&
    canManage === state.connection.canManage;
  const people = showsPeople ? shell.people : undefined;
  // The Google accounts, to the engine's owner alone.
  const connections = connectionsOf(state, shell, bots);
  const serviceLinks = serviceLinksOf(state, shell);
  const botTeams = botTeamsOf(shell);
  const sameTeams = JSON.stringify(botTeams) === JSON.stringify(state.botTeams);
  const apps = appsOf(shell);
  const widgets = shell.changed ? (shell.widgets ?? state.widgets) : shell.widgets;
  const sameApps = JSON.stringify(apps) === JSON.stringify(state.apps);
  const taskNews = shell.changed?.news;
  if (
    taskNews === undefined &&
    serviceLinks === state.serviceLinks &&
    connections === state.connections &&
    people === state.people &&
    hasTeam === state.hasTeam &&
    sameTeams &&
    sameApps &&
    shell.removedAppsWithoutBot === state.removedAppsWithoutBot &&
    widgets === state.widgets &&
    bots === state.bots &&
    sameTasks &&
    sameDiscovery &&
    sameLimit &&
    state.freeModelChoice === freeModelChoice &&
    sameAgents &&
    shell.lastEndedImportId === state.lastEndedImportId &&
    sameImport &&
    sameLan &&
    sameTunnel &&
    sameOwner &&
    sameMachines &&
    elsewhere === (state.botsElsewhere === true) &&
    makesNone === (state.cantMakeBots === true) &&
    runsHeld === (state.runsHeld === true) &&
    reviews === (state.reviewsStarts === true) &&
    projects === (state.projectFolders === true) &&
    sameWork &&
    sameCopied &&
    sameJoining
  )
    return state;
  // An import that ended leaves the state, and so does work an engine no longer sends.
  const { connections: _accounts, serviceLinks: _links, workMachines: _machines, ...base } = state;
  const {
    engineImport: _ended,
    lastEndedImportId: _last,
    engineWork: _work,
    engineCopied: _copied,
    joining: _joins,
    ...others
  } = base;
  const {
    botTeams: _teams,
    botsElsewhere: _elsewhere,
    cantMakeBots: _none,
    reviewsStarts: _reviews,
    runsHeld: _held,
    projectFolders: _projects,
    ...known
  } = others;
  const {
    people: _people,
    apps: _apps,
    removedAppsWithoutBot: _removed,
    widgets: _widgets,
    freeModelChoice: _choice,
    ...rest
  } = known;
  const {
    lan: _gone,
    tunnel: _tunnel,
    ownersDevice: _was,
    savedAnswers: _saved,
    profileRev: _profile,
    cantSetTurnLimit: _limit,
    checksTurnLimit: _checksLimit,
    cantRunComputer: _runs,
    ownersAlone: _alone,
    onlyReads: _reads,
    ...connection
  } = state.connection;
  return {
    ...rest,
    ...(connections && { connections }),
    ...(serviceLinks && { serviceLinks }),
    ...(botTeams && { botTeams: sameTeams ? state.botTeams! : botTeams }),
    ...(apps && { apps: sameApps ? state.apps! : apps }),
    ...(shell.removedAppsWithoutBot && { removedAppsWithoutBot: true }),
    ...(widgets && { widgets }),
    ...(workMachines && { workMachines: sameMachines ? state.workMachines! : workMachines }),
    ...(elsewhere && { botsElsewhere: true as const }),
    ...(makesNone && { cantMakeBots: true as const }),
    ...(runsHeld && { runsHeld: true as const }),
    ...(reviews && { reviewsStarts: true as const }),
    ...(projects && { projectFolders: true as const }),
    bots,
    tasksByBot: sameTasks ? state.tasksByBot : tasksByBot,
    ...(taskNews && { taskNews }),
    discovery: sameDiscovery ? held : discovery,
    ...(sameLimit ? {} : { turnLimitMinutes: minutes }),
    ...(freeModelChoice !== undefined && { freeModelChoice }),
    ...((state.t3Code === true) === t3Code ? {} : { t3Code }),
    ...(sameAgents ? {} : { engineAgents: agents }),
    ...(shell.lastEndedImportId && { lastEndedImportId: shell.lastEndedImportId }),
    ...(running && { engineImport: sameImport ? state.engineImport! : running }),
    ...(work && { engineWork: sameWork ? state.engineWork! : work }),
    ...(copied && { engineCopied: sameCopied ? state.engineCopied! : copied }),
    ...(people !== undefined && { people }),
    hasTeam,
    ...(joining && { joining: sameJoining ? state.joining! : joining }),
    ...(sameLan && sameTunnel && sameOwner
      ? {}
      : {
          connection: {
            ...connection,
            canManage,
            ...(lan && { lan }),
            ...(tunnel && { tunnel }),
            ...(ownersDevice && { ownersDevice }),
            ...(savedAnswers !== undefined && { savedAnswers }),
            ...(profileRev !== undefined && { profileRev }),
            ...(cantSetTurnLimit && { cantSetTurnLimit }),
            ...(checksTurnLimit && { checksTurnLimit }),
            ...(cantRunComputer && { cantRunComputer }),
            ...(ownersAlone && { ownersAlone }),
            ...(onlyReads && { onlyReads }),
          },
        }),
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

/**
 * The shell's tunnel as anyone but the owner keeps it: whether it serves the engine and could, once
 * the engine could look. Before, and when a look failed, it isn't known.
 */
function lookedTunnel(tunnel: ShellTunnel | DeviceTunnel | undefined): TunnelState | undefined {
  const { on = false, available = false, reason } = tunnel ?? {};
  const looked = available || (reason !== undefined && reason !== "failed");
  return looked ? { on, available } : undefined;
}

/** The shell's tunnel as the owner's state keeps it; a reason this app doesn't know is `failed`. */
function tunnelOf(tunnel: ShellTunnel | undefined): TunnelState | undefined {
  if (tunnel === undefined) return undefined;
  const { looking, working, available, on } = tunnel;
  const known = LOOK_REASONS.find((each) => each === tunnel.reason);
  const reason = tunnel.reason === undefined ? {} : { reason: known ?? "failed" };
  const ours = on && tunnel.ours !== undefined ? { ours: tunnel.ours } : {};
  const pending = tunnel.offPending === true ? { offPending: true } : {};
  return { looking, working, ...pending, available, ...reason, on, ...ours };
}
