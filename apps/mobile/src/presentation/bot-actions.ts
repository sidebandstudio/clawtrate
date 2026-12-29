// What a bot offers on Home on iPhone, apart from how it is drawn (F-014, F-027, F-244, F-399):
// touch and hold gives the desktop's bot menu less what the phone doesn't do, swiping a row gives
// Pin or Unpin and Hide, and VoiceOver gets the same as actions. Where the arrangement lives is the
// desktop rail's rule (`useRoster` in packages/ui/src/roster.ts): the gateway's once it holds one, or once a
// connection that writes would start it; else this phone's own, said "This device only". A change
// to the gateway's is core's (`applySidebarChange`), the one the gateway's store makes, so a change
// on its way to the gateway shows at once as the gateway will hold it, and goes again if the
// gateway refuses it. components/BotActions.tsx draws it. Pure, so the unit tests cover it.

import {
  applySidebarChange,
  botMainConversation,
  parseSidebar,
  sameStamp,
  sidebarRev,
  type GatewayStamp,
  type SidebarChange,
  type SidebarPrefs,
  type SidebarState,
  type Task,
} from "@clawtrate/core";
import { linkOffered, TASK_MENU_WORDS } from "../../../../packages/ui/src/task-menu.ts";
import type { Arrangement } from "../../../../packages/ui/src/arrangement.ts";
import { COMPOSER_WORDS } from "./composer.ts";
import type { ChatMenuRow } from "./chat-menu.ts";

export type ArrangementPlace = {
  /** The gateway's arrangement, shared by the person's devices; else this phone's own. */
  synced: boolean;
  /** Pin and Hide are offered. */
  editable: boolean;
};

/**
 * Where the arrangement lives. On the gateway, changed only where the connection writes, so a
 * read-only connection with the gateway's arrangement offers neither. On this phone, once the
 * gateway has answered whether it keeps one for this connection: before that, a change could land
 * where nothing shows it. Either way only once the gateway has named itself, since a change acts
 * only on the gateway it was offered on, and this phone keeps its own under that name. An engine
 * keeps none (#2379 item 58): this phone keeps its own, per engine, once the engine has named
 * itself, and asks it nothing.
 */
export function arrangementPlace(
  sidebar: SidebarState | undefined,
  writes: boolean,
  gatewayId: string | null,
  engine = false,
): ArrangementPlace {
  if (engine) return { synced: false, editable: gatewayId !== null };
  const synced = sidebar?.status === "ok" && (sidebar.prefs !== null || writes);
  const answered = sidebar !== undefined && sidebar.status !== "unknown";
  return { synced, editable: gatewayId !== null && (synced ? writes : answered) };
}

/** A change on its way to the gateway, from the gateway it was made on; `settled` once it took it. */
export type PendingChange = { at: GatewayStamp; change: SidebarChange; settled?: SidebarState };

/**
 * The changes still to show over the gateway's arrangement: those made on the gateway shown now,
 * and one the gateway took only until the arrangement shown is the one it took, or newer. The
 * same list when nothing goes.
 */
export function stillPending(
  pending: PendingChange[],
  sidebar: SidebarState | undefined,
  stamp: GatewayStamp,
): PendingChange[] {
  const kept = pending.filter(
    (each) =>
      sameStamp(each.at, stamp) &&
      (each.settled === undefined ||
        (each.settled !== sidebar &&
          !(
            sidebar?.status === "ok" && sidebarRev(sidebar.prefs) >= sidebarRev(each.settled.prefs)
          ))),
  );
  return kept.length === pending.length ? pending : kept;
}

/**
 * The arrangement Home shows: the gateway's where it lives there (this phone's own until the
 * gateway holds one, as the first change starts from it), else this phone's own; then each change
 * still on its way to the gateway shown now, as the gateway will apply it.
 */
export function shownArrangement(
  place: ArrangementPlace,
  sidebar: SidebarState | undefined,
  local: SidebarPrefs | null,
  pending: PendingChange[],
  stamp: GatewayStamp,
): SidebarPrefs | null {
  const held = place.synced ? (sidebar?.prefs ?? local) : local;
  let shown = held;
  for (const each of pending) {
    if (!sameStamp(each.at, stamp)) continue;
    try {
      shown = applySidebarChange(shown ?? parseSidebar({}), each.change);
    } catch {
      // Refused here, as the gateway's store will refuse it: nothing to show.
    }
  }
  return shown;
}

/** Where a bot is in an arrangement: hidden, or pinned and not hidden. */
export function placeOf(
  arrangement: SidebarPrefs | null,
  botId: string,
): { pinned: boolean; hidden: boolean } {
  const hidden = arrangement?.hidden.includes(botId) ?? false;
  return { pinned: !hidden && (arrangement?.pins.includes(botId) ?? false), hidden };
}

/** Profile, New task and the choices that change the sidebar. */
export type ArrangementAction = "pin" | "unpin" | "hide" | "unhide";
export type MoveAction = "move-up" | "move-down";
export type BotAction =
  | "new"
  | "profile"
  | "copy"
  | "duplicate"
  | "share"
  | ArrangementAction
  | MoveAction
  | "section";

/** Whether a choice changes where the bot is shown on Home, which may be this phone's alone. */
export const arranges = (action: BotAction) =>
  !["new", "profile", "copy", "duplicate", "share"].includes(action);

/** Home opens a bot's main conversation. Its link is offered once the gateway lists it. */
export function mainTaskForCopy(botId: string, tasks: readonly Task[]): Task | null {
  const main = botMainConversation(botId, tasks);
  return linkOffered(main, tasks) ? main : null;
}

export function isMove(action: BotAction): action is MoveAction {
  return action === "move-up" || action === "move-down";
}

/** The directions a bot can move within its own list or the pinned grid. */
export function movesAt(index: number, count: number): MoveAction[] {
  const actions: MoveAction[] = [];
  if (index > 0) actions.push("move-up");
  if (index >= 0 && index < count - 1) actions.push("move-down");
  return actions;
}

/** A move uses the current neighbors, even if the order changed while the menu was open. */
export function botMove(
  arrangement: Arrangement,
  botId: string,
  pinned: boolean,
  action: MoveAction,
  known: string[],
): Extract<SidebarChange, { op: "move" }> | null {
  const unpinned = [arrangement.list, ...arrangement.sections.map((section) => section.bots)];
  const group = pinned
    ? arrangement.pinned
    : unpinned.find((bots) => bots.some((bot) => bot.id === botId));
  if (!group) return null;
  const index = group.findIndex((bot) => bot.id === botId);
  if (!movesAt(index, group.length).includes(action)) return null;
  return {
    op: "move",
    botId,
    pinned,
    before: group[index + (action === "move-up" ? -1 : 2)]?.id ?? null,
    // Pins are already ordered in the record. Don't seed them again after a concurrent unpin.
    shown: pinned ? [] : unpinned.flat().map((bot) => bot.id),
    known,
  };
}

/**
 * The held bot's choices. Profile is available on read connections. New task and the choices
 * that change the sidebar depend on what this connection can do. `pins` is false on an engine,
 * where a bot is never pinned (#2379 item 58): no Pin or Unpin, in the sheet, the swipe or
 * VoiceOver's actions.
 */
export function botActions(options: {
  writes: boolean;
  editable: boolean;
  pinned: boolean;
  hidden: boolean;
  moves?: MoveAction[];
  copy?: boolean;
  pins?: boolean;
  /** Duplicate…: on an engine, to a connection that manages bots. */
  duplicate?: boolean;
  /** Share…: on an engine, which reads the bot to write its file. */
  share?: boolean;
}): BotAction[] {
  const { writes, editable, pinned, hidden, moves = [], pins = true } = options;
  return [
    ...(writes ? (["new"] as const) : []),
    "profile",
    ...(editable && pins && !hidden ? [pinned ? ("unpin" as const) : ("pin" as const)] : []),
    ...(writes && editable && !hidden && !pinned ? (["section"] as const) : []),
    ...(writes && editable && !hidden ? moves : []),
    ...(options.copy ? (["copy"] as const) : []),
    ...(options.duplicate ? (["duplicate"] as const) : []),
    ...(options.share ? (["share"] as const) : []),
    ...(editable ? [hidden ? ("unhide" as const) : ("hide" as const)] : []),
  ];
}

/** A row's swipe: Pin or Unpin, and Hide; Hide alone on an engine. */
export function swipeActions(actions: BotAction[]): ArrangementAction[] {
  return actions.filter(
    (action) => action === "pin" || action === "unpin" || action === "hide" || action === "unhide",
  );
}

/** The phone's words, the desktop's where it has them; iOS says Unhide (F-027). */
export const BOT_ACTION_WORDS = {
  newTask: COMPOSER_WORDS.newTask,
  profile: "Profile",
  pin: TASK_MENU_WORDS.pin,
  unpin: TASK_MENU_WORDS.unpin,
  hide: "Hide from sidebar",
  unhide: "Unhide",
  /** A swiped row has room for one word (F-399). */
  swipeHide: "Hide",
  cancel: TASK_MENU_WORDS.cancel,
  hiddenBots: "Hidden bots",
  /** Every bot is hidden: Home has only this (F-027). */
  showHidden: "Show hidden bots",
  /** The desktop's words where the gateway can't keep the arrangement (F-266). */
  deviceOnly: "This device only",
  hidden: (botName: string) => `${botName} is hidden. Hidden bots keep working.`,
  /** What a refusal says the phone couldn't do, as the desktop's rail says it. */
  failed: (action: ArrangementAction | MoveAction | "section", botName: string) =>
    action === "section"
      ? `move ${botName}`
      : isMove(action)
        ? `move ${botName} ${action === "move-up" ? "up" : "down"}`
        : `${action} ${botName}`,
  /** A choice whose bot, or where its arrangement is kept, changed since it was offered. */
  changed: "Home changed since this was shown, so nothing was done. Look again, then try again.",
  /** A change sent whose answer the connection lost: the gateway's next read shows what it kept. */
  unconfirmed: (botName: string, on = "the gateway") =>
    `Couldn't confirm the change to ${botName}. Home shows what ${on} kept once it reconnects.`,
} as const;
const W = BOT_ACTION_WORDS;

/** A choice's words on the sheet. */
export function botActionWords(action: BotAction): string {
  switch (action) {
    case "new":
      return W.newTask;
    case "profile":
      return W.profile;
    case "copy":
      return TASK_MENU_WORDS.copyLink;
    case "duplicate":
      return "Duplicate…";
    case "share":
      return "Share…";
    case "pin":
      return W.pin;
    case "unpin":
      return W.unpin;
    case "hide":
      return W.hide;
    case "unhide":
      return W.unhide;
    case "section":
      return "Move to…";
    case "move-up":
      return "Move up";
    case "move-down":
      return "Move down";
  }
}

/** A choice as VoiceOver's custom action names it: the sheet's words, and where it is kept. */
export function spokenBotWords(action: BotAction, place: ArrangementPlace): string {
  const words = botActionWords(action);
  return !arranges(action) || place.synced ? words : `${words}, ${W.deviceOnly.toLowerCase()}`;
}

const BOT_SYMBOLS: Record<BotAction, string> = {
  new: "square.and.pencil",
  profile: "person.crop.circle",
  copy: "link",
  duplicate: "plus.square.on.square",
  share: "square.and.arrow.up",
  pin: "pin",
  unpin: "pin.slash",
  section: "folder",
  "move-up": "arrow.up",
  "move-down": "arrow.down",
  hide: "eye.slash",
  unhide: "eye",
};

/**
 * The system's context menu for a held bot: its name, then the choices with their symbols; a
 * change kept on this phone alone says "This device only" under it, and Duplicate… where the bot
 * can't be copied is off, with why (`noCopy`) under it.
 */
export function botMenu(
  name: string,
  actions: BotAction[],
  place: ArrangementPlace,
  noCopy: string | null = null,
): { title: string; rows: ChatMenuRow[] } {
  return {
    title: name,
    rows: actions.map((action) => ({
      id: `bot:${action}`,
      title: botActionWords(action),
      symbol: BOT_SYMBOLS[action],
      ...(!place.synced && arranges(action) && { subtitle: W.deviceOnly }),
      ...(action === "duplicate" && noCopy && { subtitle: noCopy, disabled: true as const }),
    })),
  };
}

/** The change a choice makes. */
export function changeFor(action: ArrangementAction, botId: string): SidebarChange {
  return action === "pin" || action === "unpin"
    ? { op: "pin", botId, pinned: action === "pin" }
    : { op: "hide", botId, hidden: action === "hide" };
}

/**
 * Whether an open Home sheet should close as the connection moves from `seen` to `next`, and the
 * stamp to remember after. Reconnecting to the same target clears `gatewayId` until identity is
 * read again, so `null` keeps both the sheet and the last known id.
 */
export function homeSheetGateway(
  seen: GatewayStamp,
  next: GatewayStamp,
): { close: boolean; seen: GatewayStamp } {
  if (next.target !== seen.target) return { close: true, seen: next };
  if (next.gatewayId === null || next.gatewayId === seen.gatewayId) return { close: false, seen };
  return { close: seen.gatewayId !== null, seen: next };
}

/** The Hidden bots toggle's words: Show hidden bots while every bot is hidden and it is closed. */
export function hiddenToggleWords(everyBotHidden: boolean, open: boolean): string {
  return everyBotHidden && !open ? W.showHidden : W.hiddenBots;
}
