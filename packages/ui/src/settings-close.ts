// Settings' own way back to the chat the person came from, for what a section shows that leads
// there; null outside Settings. And the window's way into Settings on a section, for what a chat
// offers that leads there; null where there is none. The bot whose chat Settings covers. And where
// focus goes as Settings closes.
import type { BotHome, EngineMove } from "@clawtrate/core";
import { createContext, type RefObject } from "react";
import type { SettingsSection } from "./Settings.tsx";

/** The sidebar opens the copy on the computer the move named, as for a press on its row. */
export type OpenCopy = (home: BotHome, copy: NonNullable<EngineMove["unfinished"]>) => void;
export const OpenUnfinished = createContext<RefObject<OpenCopy | null> | null>(null);

export const CloseSettings = createContext<(() => void) | null>(null);

/** The bot whose chat is open under Settings, or was open last; null where there is none. */
export const CoveredBot = createContext<string | null>(null);

/** Opens New bot over Settings; null where this person can make no bot here. */
export const OpenNewBot = createContext<(() => void) | null>(null);

/** Whether Settings covers the chat now. What the chat was still opening then opens nothing. */
export const ChatCovered = createContext(false);

/** The open app's Updates page currently offers an action for the app itself. */
export const AppUpdateOffered = createContext(false);

export const OpenSettings = createContext<
  ((section?: SettingsSection, openClaw?: boolean, row?: string | null) => void) | null
>(null);

/** What stands behind Settings. */
export type Behind = {
  gatewayId: string | null;
  /** The chat shown; null with no bot. */
  chat: string | null;
  routines: boolean;
  /** The engine in use has said which bots it has. */
  listed: boolean;
  /** The chat's bot is one the person opened, not the first there is. */
  opened: boolean;
};

/**
 * Whether something was opened while Settings stood over `was`: a chat or Routines, from search, a
 * link or a shortcut. Settings then closes to show it, as it does once the computer in use is
 * another or ends its session. The last bot's chat going, and the first there is coming in its
 * place, open nothing.
 */
export function openedOver(was: Behind, now: Behind): boolean {
  if (now.routines !== was.routines) return true;
  if (now.chat === was.chat) return false;
  if (was.gatewayId !== null && now.gatewayId !== was.gatewayId) return true;
  if (now.chat === null) return !now.listed;
  return was.chat !== null || (was.listed && now.opened);
}

/** Whether focus can go to an element: still in the page, drawn, and not behind a cover. */
const canTake = (element: HTMLElement | null): boolean =>
  !!element &&
  element.isConnected &&
  element.getClientRects().length > 0 &&
  !element.closest("[inert]");

/**
 * Where focus goes as Settings closes (#3249): back to what opened it, the gear or whatever had
 * focus when Cmd/Ctrl+, was pressed, while it is still on screen. A gateway's update button that is
 * gone (another gateway chosen) gives way to the gateway's button. With nothing to return to, the
 * chat: its message field, else its heading. With no chat shown (the bots' list alone at phone
 * width), the rail's row of the task open, else of the bot open. Undefined with none of these.
 */
export function settingsReturn(
  opener: HTMLElement | null,
  all: (selector: string) => readonly HTMLElement[],
): HTMLElement | undefined {
  if (opener && canTake(opener)) return opener;
  const first = (selector: string) => all(selector).find(canTake);
  return (
    (opener?.classList.contains("update-button") ? first(".gateway-pill") : undefined) ??
    first(".composer-input") ??
    first(".conversation h1") ??
    first('[data-testid="bot-list"] .task[aria-current="true"]') ??
    first('[data-testid="bot-list"] :is(.bot, .pin)[aria-current="true"]')
  );
}

/**
 * Gives focus where Settings returns it. The chat, the desktop's list of bots and anything else
 * keep their scroll; a task's or bot's row of the rail's list is brought into view by the least it
 * takes, so the row the keyboard is on is never out of sight.
 */
export function returnFocus(to: HTMLElement): void {
  to.focus({ preventScroll: true });
  if (to.matches(".task, .bot, .pin") && to.closest(".rail-roster"))
    to.scrollIntoView({ block: "nearest" });
}

/** A link to one generation of a bot, even if a later bot gets its name or id. */
export const googleBotRow = (id: string, sequence: number) =>
  `google-bot-${sequence}-${encodeURIComponent(id)}`;
