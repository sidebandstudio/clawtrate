// The phone routes, their Back destinations, and what each pane shows.

import {
  botMainConversation,
  botMainConversationKey,
  type ClawtrateState,
  type ConnectionError,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import type { Attachment } from "./task-files.ts";
import type { Tap } from "./host/push.ts";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import { screenFor } from "../../../packages/ui/src/screen.ts";

export type ProfileRoute = GatewayStamp & {
  name: "profile";
  botId: string;
  page: "overview" | "usage" | "files";
  fromHome?: true;
  fromChat?: Extract<Route, { name: "task" | "new" }>;
};

export type RoutinesRoute = {
  name: "routines";
  botId: string;
  target: number;
  gatewayId: string | null;
  id: string | null;
  profile?: ProfileRoute;
};

export type WorkList = "home" | "all";

type MainChatRoute = {
  name: "task";
  botId: string;
  key: string;
  main: true;
  from?: "search" | WorkList;
};
type TaskConversationRoute = {
  name: "task";
  botId: string;
  key: string;
  from?: "search" | "message" | WorkList;
  question?: string | null;
  main?: true;
  listMain?: MainChatRoute;
};

export type Route =
  | { name: "home" }
  | { name: "all" }
  | { name: "bot"; botId: string; returnTo?: Extract<Route, { name: "task" }> }
  | ProfileRoute
  | RoutinesRoute
  | { name: "task"; botId: string; key: string; from: "routines"; routine: RoutinesRoute }
  /**
   * `from: "search"` when Search opened it: Back goes to Search. `from: "message"` when a card's
   * "Open in <bot>" opened it over another chat: Back goes to that chat (`backFrom`).
   */
  | TaskConversationRoute
  /** A new task under a bot: `key` once its first message created it. */
  | { name: "new"; botId: string; key: string | null; from?: WorkList };

export const HOME: Route = { name: "home" };

type ConversationLists = Pick<ClawtrateState, "tasksByBot">;

/** Home, pinned bots and bot results all address the main conversation directly. */
export function mainRoute(state: ConversationLists, botId: string, from?: "search"): Route {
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

/**
 * Where a tapped notification opens (docs/design/push.md, 4.3): its task, once the engine it names
 * is the one connected and lists it; Home when another is connected or the task is gone; null until
 * the connection and its task list can tell. The task opens only from that engine's own list, so a
 * wrong id from the sender can't open another engine's task.
 */
export function tappedRoute(
  tap: Tap,
  state: Pick<ClawtrateState, "connection" | "discovery" | "tasksByBot">,
): Route | null {
  const { connection, discovery } = state;
  if (connection.status !== "connected" || connection.gatewayId === null) return null;
  if (connection.gatewayId !== tap.engineId) return HOME;
  const read = discovery.tasksRead;
  if (
    read?.gatewayId !== connection.gatewayId ||
    read.target !== connection.target ||
    read.connectedAt !== connection.connectedAt
  )
    return null;
  const listed = state.tasksByBot[tap.botId]?.some((task) => task.key === tap.taskId);
  return listed ? conversationRoute(state, { botId: tap.botId, key: tap.taskId }) : HOME;
}

/** Keep the bot's main chat under its own Tasks list and the task the list opens. */
export function taskFromList(
  state: ConversationLists,
  list: Route,
  target: { botId: string; key: string },
): Route {
  const next = conversationRoute(state, target);
  const main = list.name === "bot" ? list.returnTo : undefined;
  if (
    !main ||
    !("main" in main && main.main) ||
    main.from === "message" ||
    main.botId !== target.botId ||
    next.main
  )
    return next;
  const listMain: MainChatRoute = {
    name: "task",
    botId: main.botId,
    key: main.key,
    main: true,
    ...(main.from ? { from: main.from } : {}),
  };
  return { ...next, listMain };
}

export function chatUnderTaskList(route: Route): Extract<Route, { name: "task" }> | undefined {
  if (route.name === "bot") return route.returnTo;
  if (route.name === "task" && "listMain" in route) return route.listMain;
}

/** A main conversation can be opened before the gateway lists its session. */
export function routeTask(state: ConversationLists, route: Route): Task | undefined {
  if (route.name === "new") return route.key ? startedTask(route.botId, route.key) : undefined;
  if (route.name !== "task") return undefined;
  const tasks = state.tasksByBot[route.botId];
  const listed = tasks?.find((task) => task.key === route.key);
  if (listed || !("main" in route && route.main)) return listed;
  const main = botMainConversation(route.botId, tasks);
  return main.key === route.key ? main : undefined;
}

export function backFromTaskList(
  state: ConversationLists,
  route: Route,
  botId: string,
  searching: boolean,
): Route {
  if (route.name !== "bot") return HOME;
  const saved = route.returnTo;
  if (saved?.botId === botId && routeTask(state, saved)) return saved;
  return mainRoute(state, botId, searching ? "search" : undefined);
}

/** Where Back goes. */
export function back(route: Route): Route {
  switch (route.name) {
    case "task":
      if (route.from === "routines") return route.routine;
      if (route.from === "all" || route.from === "home") return { name: route.from };
      if (route.from === "search" || route.main) return HOME;
      return {
        name: "bot",
        botId: route.botId,
        ...(route.listMain ? { returnTo: route.listMain } : {}),
      };
    case "profile":
      if (route.page !== "overview") return { ...route, page: "overview" };
      return route.fromChat ?? (route.fromHome ? HOME : { name: "bot", botId: route.botId });
    case "routines":
      return route.id === null
        ? (route.profile ?? { name: "bot", botId: route.botId })
        : { ...route, id: null };
    case "new":
      if (route.from) return { name: route.from };
      return { name: "bot", botId: route.botId };
    default:
      return HOME;
  }
}

/** The task whose chat a route shows: a task's, or a new task's once its first message made it. */
export function chatOf(route: Route): string | null {
  return route.name === "task" || route.name === "new" ? route.key : null;
}

/**
 * "Open in <bot>" from the chat on `now`: the task's route, opened from a message, and the chat to
 * keep under it, which Back goes to, as it would have gone back itself. A task just created here is
 * kept as its route has it. One chat is kept: a task opened from the one on top keeps that one, and
 * the one under it goes. From the chat that the one on top was opened from, it is Back.
 */
export function opened(
  now: Route,
  under: Route | null,
  target: { botId: string; key: string; main?: true },
): { route: Route; under: Route | null } {
  const key = chatOf(now);
  if (key === null || key === target.key) return { route: now, under };
  if (now.name === "task" && now.from === "message" && under && chatOf(under) === target.key)
    return { route: under, under: null };
  const route: Route = {
    name: "task",
    botId: target.botId,
    key: target.key,
    from: "message",
    ...(target.main ? { main: true } : {}),
  };
  if (now.name !== "task") return { route, under: now };
  const { botId } = now;
  return {
    route,
    under:
      now.from !== "message"
        ? now
        : { name: "task", botId, key, ...(now.main ? { main: true } : {}) },
  };
}

/** Where Back goes from `route`, with the chat a message opened it over, if one is kept. */
export function backFrom(route: Route, under: Route | null): Route {
  return route.name === "task" && route.from === "message" && under ? under : back(route);
}

/**
 * Where a task's chat goes once its task is gone, archived or deleted here or no longer listed:
 * to the chat a message opened it over, when one is kept, and else to its bot's tasks. Its own
 * route is let go, so the list holding the task again doesn't bring its chat back.
 */
export function afterGone(route: Route, under: Route | null): Route {
  if (route.name !== "task") return route;
  if (route.from === "all" || route.from === "home") return back(route);
  return route.from === "message" && under
    ? under
    : route.from === "routines"
      ? route.routine
      : route.main
        ? HOME
        : { name: "bot", botId: route.botId };
}

/** The chat to go back to when the task a message opened over it is no longer listed; else null. */
export function dropped(route: Route, under: Route | null, state: ClawtrateState): Route | null {
  if (route.name !== "task") return null;
  if (route.from === "routines") {
    const found = current(route, state);
    return found === route ? null : found;
  }
  if (route.from !== "message" || !under) return null;
  const gone = state.discovery.status === "ready" && !routeTask(state, route);
  return gone || current(route, state) !== route ? afterGone(route, under) : null;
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
  const botListed = state.bots.some((bot) => bot.id === route.botId);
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
    return { name: "bot", botId: route.botId };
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

/** Keep Back pointed at a task only until a confirmed list drops it. */
export function settledUnder(under: Route, state: ClawtrateState): Route {
  if (under.name === "task" && state.discovery.status === "ready" && !routeTask(state, under))
    return current(back(under), state);
  return settled(under, state);
}

/**
 * New task for a bot: its empty chat; pressed again while that chat is open and no message has
 * created its task yet, the same screen, so a creation it is making still opens its task there.
 */
export function newTask(now: Route, botId: string, from?: WorkList): Route {
  return now.name === "new" && now.botId === botId && now.key === null
    ? now
    : { name: "new", botId, key: null, ...(from ? { from } : {}) };
}

/**
 * Where a task creation that ended goes: its chat, over the new task's screen it was asked
 * from only. One that ends later never replaces a screen the person has opened since.
 */
export function created(from: Route, key: string): (now: Route) => Route {
  return (now) => (now === from && from.name === "new" ? { ...from, key } : now);
}

export type LeftPage =
  | { name: "all" }
  | { name: "bot"; botId: string }
  | { name: "read"; task: Task }
  | { name: "info"; task: Task; opened: GatewayStamp }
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

export function unfold(route: Route, state: ConversationLists, last?: string) {
  if (route.name !== "home" && route.name !== "all" && route.name !== "bot") return route;
  const previous = route.name === "bot" && route.returnTo;
  if (previous && routeTask(state, previous)) return previous;
  const task =
    last &&
    Object.values(state.tasksByBot)
      .flat()
      .find((row) => row.key === last);
  return task ? conversationRoute(state, task, "home") : HOME;
}

export function leftStack(stack: LeftPage[], action: LeftPage | "back" | "home"): LeftPage[] {
  if (action === "home") return [];
  if (action === "back") return stack.slice(0, -1);
  // More stays available on the right. Choosing the same page again returns to it.
  const index = stack.findIndex((page) => page.name === action.name);
  return [...(index < 0 ? stack : stack.slice(0, index)), action];
}

export function panesFor(
  route: Route,
  split: boolean,
  searching = false,
  left?: LeftPage[],
): {
  list: "home" | "search" | LeftPage["name"] | null;
  chat: "task" | "routines" | "profile" | "none" | null;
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

export type ConnectView = "welcome" | "address" | "setup" | "pairing" | "protocol";

/**
 * Which connection screen: the protocol notice for a gateway on another
 * protocol (kept while Retry repeats the handshake), the pairing screen while
 * the device waits for approval, the step list while it connects and loads,
 * the address form once the person chose to connect or something failed, and
 * else the welcome screen.
 */
export function connectView(
  state: ClawtrateState,
  mismatch: ConnectionError | null,
  addressOpen: boolean,
): ConnectView {
  const { connection, discovery } = state;
  if (mismatch) return "protocol";
  if (connection.status === "pairing" && connection.pairing) return "pairing";
  const loadingBots = connection.status === "connected" && discovery.status === "loading";
  if (loadingBots || connection.status === "connecting") return "setup";
  if (addressOpen || connection.error) return "address";
  // A gateway kept but not connected (from an earlier install, or after
  // Disconnect) is offered on the welcome screen, never reopened by itself.
  if (connection.status === "disconnected") return "welcome";
  if (connection.gatewayUrl) return "address";
  return "welcome";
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
