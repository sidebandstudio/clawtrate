// The phone routes, their Back destinations, and what each pane shows.

import {
  botMainConversation,
  botMainConversationKey,
  openServiceWaits,
  serviceWaitId,
  sha256Hex,
  utf8Bytes,
  type Bot,
  type ClawtrateState,
  type ConnectionError,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import type { Attachment } from "./task-files.ts";
import type { Tap } from "./host/push.ts";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import { tasksToCome } from "./presentation/access.ts";
import { teamSource } from "./presentation/bot-teams.ts";
import { screenFor } from "../../../packages/ui/src/screen.ts";

export type ProfileRoute = GatewayStamp & {
  name: "profile";
  botId: string;
  page: "overview" | "usage" | "files";
  searchFile?: string;
  /** Opened on its Rules page, from the chat's line after "Always allow". */
  rules?: true;
  fromHome?: true;
  fromChat?: Extract<Route, { name: "task" | "new" }>;
};

export type RoutinesRoute = {
  name: "routines";
  botId: string | null;
  target: number;
  gatewayId: string | null;
  id: string | null;
  profile?: ProfileRoute;
  fromSearch?: true;
};

/** The list of apps, or one of them (`id`), on an engine that keeps them. */
export type AppsRoute = GatewayStamp & {
  name: "apps";
  id: string | null;
  fromChat?: TaskConversationRoute;
};

export type WorkList = "home" | "all";

type TaskConversationRoute = {
  name: "task";
  botId: string;
  key: string;
  from?: "search" | "message" | WorkList;
  question?: string | null;
  service?: string;
  app?: string | undefined;
  main?: true;
  write?: true;
};

export type Route =
  | { name: "home" }
  | { name: "all" }
  | { name: "bot"; botId: string }
  | ProfileRoute
  | RoutinesRoute
  | AppsRoute
  | { name: "task"; botId: string; key: string; from: "routines"; routine: RoutinesRoute }
  /**
   * `from: "search"` when Search opened it: Back goes to Search. `from: "message"` when a card's
   * "Open in <bot>" opened it over another chat: the native stack keeps that chat beneath it.
   */
  | TaskConversationRoute
  /** A new task under a bot: `key` once its first message created it. */
  | {
      name: "new";
      botId: string;
      key: string | null;
      from?: WorkList;
      app?: string | undefined;
      starts?: string;
    };

export const HOME: Route = { name: "home" };

type ConversationLists = Pick<ClawtrateState, "tasksByBot">;

/** Home, pinned bots and bot results all address the main conversation directly. */
export function mainRoute(
  state: ConversationLists,
  botId: string,
  from?: "search",
): TaskConversationRoute {
  return {
    name: "task",
    botId,
    key: botMainConversationKey(botId, state.tasksByBot[botId]),
    main: true,
    ...(from ? { from } : {}),
  };
}

/** An explicitly addressed conversation keeps its key and its way back. */
export function conversationRoute(
  state: ConversationLists,
  target: { botId: string; key: string },
  from?: "search" | "message" | WorkList,
): TaskConversationRoute {
  const { botId, key } = target;
  const main = key === botMainConversationKey(botId, state.tasksByBot[botId]);
  return { name: "task", botId, key, ...(from ? { from } : {}), ...(main ? { main: true } : {}) };
}

export type Shortcut = { engineId: string; botId: string; write: boolean };

// A removed bot's id can be used again. Keep the creation identity in the
// shortcut id, without putting the creation time in the picker.
export const shortcutId = ({ id, createdAt, botSequence }: Bot) =>
  sha256Hex(utf8Bytes(JSON.stringify([id, createdAt, botSequence])));

/**
 * Where a tapped notification opens (docs/design/push.md, 4.3): its task, once the engine it names
 * is the one connected and lists it; Home when another is connected or the task is gone; null until
 * the connection and its task list can tell. The task opens only from that engine's own list, so a
 * wrong id from the sender can't open another engine's task.
 */
export function tappedRoute(
  tap: Tap | Shortcut,
  state: Pick<ClawtrateState, "connection" | "discovery" | "tasksByBot" | "bots" | "apps">,
): Route | null {
  const { connection, discovery } = state;
  if (connection.status !== "connected" || connection.gatewayId === null) return null;
  if (connection.gatewayId !== tap.engineId) return HOME;
  const read = tasksToCome(state) ? discovery.botsRead : discovery.tasksRead;
  if (
    read?.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  if (!("taskId" in tap)) {
    const bot = state.bots.find((bot) => shortcutId(bot) === tap.botId);
    if (!bot) return HOME;
    return { ...mainRoute(state, bot.id), ...(tap.write && { write: true }) };
  }
  // By the task alone: a newer engine names the bot by a code or the task's id (#6376).
  const tasks = Object.values(state.tasksByBot).flat();
  const task = tasks.find((task) => task.key === tap.taskId);
  // Its row, or that of the team chat it opens in, may be among those still to come.
  if (tasksToCome(state) && (!task || (task.askedFromChat && !teamSource(tasks, task))))
    return null;
  // The notification names only the task, so open its oldest waiting card.
  const wait = task && openServiceWaits(task)[0];
  const chat =
    task &&
    (wait
      ? { ...conversationRoute(state, task), service: serviceWaitId(wait.seq) }
      : conversationRoute(state, teamSource(tasks, task) ?? task));
  if (
    tap.appId &&
    !tap.say &&
    connection.apps &&
    state.apps?.some((app) => app.id === tap.appId && app.saved)
  )
    return {
      name: "apps",
      id: tap.appId,
      target: connection.target,
      gatewayId: connection.gatewayId,
      ...(chat && { fromChat: chat }),
    };
  return chat ?? HOME;
}

/** A main conversation can be opened before the gateway lists its session. */
export function routeTask(state: ConversationLists, route: Route): Task | undefined {
  // Keep a just-created task open until the engine lists its session.
  if (route.name === "new")
    return route.key
      ? (state.tasksByBot[route.botId]?.find((task) => task.key === route.key) ??
          startedTask(route.botId, route.key))
      : undefined;
  if (route.name !== "task") return undefined;
  const tasks = state.tasksByBot[route.botId];
  const listed = tasks?.find((task) => task.key === route.key);
  if (listed || !("main" in route && route.main)) return listed;
  const main = botMainConversation(route.botId, tasks);
  return main.key === route.key ? main : undefined;
}

/** Where Back goes. */
export function back(route: Route): Route {
  switch (route.name) {
    case "task":
      if (route.from === "routines") return route.routine;
      if (route.from === "all" || route.from === "home") return { name: route.from };
      if (route.from === "search" || route.main) return HOME;
      return { name: "bot", botId: route.botId };
    case "profile":
      if (route.page !== "overview") return { ...route, page: "overview" };
      return route.fromChat ?? (route.fromHome ? HOME : { name: "bot", botId: route.botId });
    case "routines":
      if (route.id !== null) return { ...route, id: null };
      return route.botId === null ? HOME : (route.profile ?? { name: "bot", botId: route.botId });
    case "apps":
      return route.fromChat ?? (route.id === null ? HOME : { ...route, id: null });
    case "new":
      if (route.from) return { name: route.from };
      return { name: "bot", botId: route.botId };
    default:
      return HOME;
  }
}

/** A reconnect can name a replacement at the same address. */
export function sameRoutineGateway(route: GatewayStamp, connection: ClawtrateState["connection"]) {
  return (
    route.target === connection.target &&
    (connection.gatewayId === null || route.gatewayId === connection.gatewayId)
  );
}

/** A route whose bot or task the gateway no longer lists falls back to what still exists. */
export function current(route: Route, state: ClawtrateState): Route {
  if (route.name === "home" || route.name === "all") return route;
  if (route.name === "apps") {
    if (!sameRoutineGateway(route, state.connection)) return HOME;
    return route.id === null || !state.apps || state.apps.some((app) => app.id === route.id)
      ? route
      : back(route);
  }
  const botListed = route.botId === null || state.bots.some((bot) => bot.id === route.botId);
  if (
    route.name === "task" &&
    route.from === "routines" &&
    (!botListed ||
      !sameRoutineGateway(route.routine, state.connection) ||
      (state.discovery.status === "ready" &&
        !state.tasksByBot[route.botId]?.some((task) => task.key === route.key)))
  )
    return current(route.routine, state);
  if (!botListed) return HOME;
  if (
    (route.name === "routines" || route.name === "profile") &&
    !sameRoutineGateway(route, state.connection)
  )
    return route.botId === null ? HOME : { name: "bot", botId: route.botId };
  // A new task is its task once the list has it.
  if (route.name === "new")
    return route.key && state.tasksByBot[route.botId]?.some((t) => t.key === route.key)
      ? { ...route, name: "task", key: route.key }
      : route;
  if (route.name === "task") {
    if ("main" in route && route.main) {
      if (route.from === undefined && !routeTask(state, route))
        return mainRoute(state, route.botId);
      return routeTask(state, route) ? route : back(route);
    }
    const tasks = state.tasksByBot[route.botId];
    // Tasks still loading keep the chat open; a task the list dropped goes back to it.
    if (tasks && state.discovery.status === "ready" && !tasks.some((t) => t.key === route.key))
      return back(route);
  }
  return route;
}

/** The route to keep: a new task the list has is that task from now on, also if the list later drops it. */
export function settled(route: Route, state: ClawtrateState): Route {
  const found = current(route, state);
  if (route.name === "routines" && !sameRoutineGateway(route, state.connection)) return found;
  if (route.name === "task" && "main" in route && route.main && route.from !== "message") {
    return state.discovery.status === "ready" ? found : route;
  }
  if (route.name === "profile") return found;
  return route.name === "new" && found.name === "task" ? found : route;
}

/**
 * New task for a bot: its empty chat; pressed again while that chat is open and no message has
 * created its task yet, the same screen, so a creation it is making still opens its task there.
 */
export function newTask(now: Route, botId: string, from?: WorkList): Route {
  return now.name === "new" &&
    now.botId === botId &&
    now.key === null &&
    now.starts === undefined &&
    !now.app
    ? now
    : { name: "new", botId, key: null, ...(from ? { from } : {}) };
}

export type LeftPage =
  | { name: "all" }
  | { name: "bot"; botId: string }
  | { name: "read"; task: Task }
  | { name: "info"; task: Task; opened: GatewayStamp; model?: "task" | "bot" }
  | { name: "file"; task: Task; opened: GatewayStamp; file: Attachment };

export function leftTask(page: LeftPage, state: ConversationLists) {
  if (!("task" in page)) return;
  const { task } = page;
  return (
    state.tasksByBot[task.botId]?.find(
      (row) => row.key === task.key && row.sessionId === task.sessionId,
    ) ??
    (task.isMain
      ? routeTask(state, { name: "task", botId: task.botId, key: task.key, main: true })
      : undefined)
  );
}

export function leftBot(page: LeftPage, state: ClawtrateState) {
  if (page.name === "all") return;
  const id = page.name === "bot" ? page.botId : page.task.botId;
  return state.bots.find((bot) => bot.id === id);
}

export function leftPageGone(page: LeftPage, state: ClawtrateState, open: string | null) {
  if (page.name === "all") return false;
  if (page.name === "read" && page.task.key === open) return true;
  return (
    state.discovery.status === "ready" &&
    (!leftBot(page, state) || ("task" in page && !leftTask(page, state)))
  );
}

export function panesFor(
  route: Route,
  split: boolean,
  searching = false,
  left?: LeftPage[],
): {
  list: "home" | "search" | "routines" | "apps" | LeftPage["name"] | null;
  chat: "task" | "routines" | "apps" | "profile" | "none" | null;
} {
  const home = searching ? "search" : "home";
  const list =
    route.name === "all"
      ? "all"
      : route.name === "home"
        ? home
        : route.name === "task" && route.from === "search" && !route.main
          ? home
          : "bot";
  const chat = route.name === "task" || route.name === "new";
  if (route.name === "apps" || (route.name === "routines" && route.botId === null))
    return {
      list: split ? route.name : null,
      chat: split && route.id === null ? "none" : route.name,
    };
  if (route.name === "routines" || route.name === "profile") {
    const profile = route.name === "profile" ? route : route.profile;
    const besideProfile = profile?.fromChat
      ? panesFor(profile.fromChat, true, searching).list
      : profile?.fromHome
        ? home
        : "bot";
    return { list: split ? besideProfile : null, chat: route.name };
  }
  if (!split) return chat ? { list: null, chat: "task" } : { list, chat: null };
  if (left && (chat || route.name === "home") && !searching)
    return { list: left.at(-1)?.name ?? "home", chat: chat ? "task" : "none" };
  return { list, chat: chat ? "task" : "none" };
}

/** Put chat connection notices beside the conversation they describe. */
export function statusPane(show: ReturnType<typeof panesFor>): "list" | "chat" {
  return show.chat === "task" ? "chat" : "list";
}

/** A task this device has just created, as its chat shows it until the gateway's list has it. */
export function startedTask(botId: string, key: string): Task {
  return {
    key,
    botId,
    sessionId: null,
    title: COMPOSER_WORDS.newTaskTitle,
    preview: null,
    updatedAt: null,
    status: "idle",
    unread: false,
  };
}

export type EngineConnectView = "connecting" | "cant-reach" | "versions";

/** On the engine, which connection screen. Can't reach stays through redials (`unreached`). */
export function engineConnectView(
  state: ClawtrateState,
  mismatch: ConnectionError | null,
  unreached: boolean,
): EngineConnectView {
  if (mismatch) return "versions";
  const { status } = state.connection;
  if (status === "connected" || status === "idle") return "connecting";
  return status === "connecting" && !unreached ? "connecting" : "cant-reach";
}

/**
 * The protocol mismatch to keep on screen: set when the gateway answers one,
 * kept while a retry repeats the handshake, dropped once a handshake
 * succeeds, a pairing starts or the person chooses another gateway.
 */
export function keptMismatch(
  state: ClawtrateState,
  kept: ConnectionError | null,
): ConnectionError | null {
  const { status, error } = state.connection;
  if (error?.code === "PROTOCOL_MISMATCH") return error;
  if (kept && (status === "connected" || status === "idle" || status === "pairing")) return null;
  return kept;
}

/** The app is past the connection screens. */
export function inShell(state: ClawtrateState, mismatch: ConnectionError | null): boolean {
  return !mismatch && screenFor(state) === "shell";
}

export function recentVisits(previous: string[], key: string): string[] {
  return [key, ...previous.filter((other) => other !== key)].slice(0, 6);
}
