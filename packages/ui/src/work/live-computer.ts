// What the chat's row says of a bot that uses the Mac (#7267): a short status, from what the engine says
// of the session and of each picture. Nothing here is read from a message or a call's words.

import type { MacView, Run, Step, Task } from "@clawtrate/core";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { StatusLineView } from "../live.ts";
import { readIdSet, readPreference, writePreference } from "../preferences.ts";

type SessionWord =
  | "Waiting"
  | "Paused"
  | "Mac in use"
  | "Needs Accessibility"
  | "Needs Screen Recording";
export type ComputerWord =
  | SessionWord
  | "Looking"
  | "Working"
  | "Stopped"
  | "Mac is locked"
  | "No display";

/** What the record and the engine's row of the task say. */
export type ComputerSession = {
  /** Known without a picture; otherwise the picture's answer says what the bot does. */
  word: SessionWord | null;
  /** It waits for the person: amber. While they use that Mac themselves it is not. */
  needsYou: boolean;
  /** The bot's first call of other work since it last used the Mac. */
  other: string | null;
};

const isTool = (step: Step) => step.kind === "tool";

/**
 * The bot's session on the Mac as its chat shows it. Null while there is none to show: before the
 * bot itself was given a picture in this run, once Stop is pressed, and while what the task shows
 * is not this connection's.
 */
export function computerSession(
  task: Pick<Task, "usesMac" | "sawMac" | "macNeeds" | "macPaused" | "personAtMac">,
  run: Pick<Run, "state" | "steps">,
  status: Pick<StatusLineView, "state" | "waitsForAnother">,
  current: boolean,
): ComputerSession | null {
  if (!current || !task.usesMac || !task.sawMac) return null;
  if (run.state !== "running" && run.state !== "waiting") return null;
  const tools = run.steps.filter(isTool);
  const last = tools.findLastIndex((step) => step.engineTool === "computer");
  // The person answers a question where the bot is: asking one is no other work.
  const next =
    last < 0 ? undefined : tools.slice(last + 1).find((step) => step.engineTool !== "ask_question");
  let word: SessionWord | null = null;
  if (status.state === "waiting" || status.waitsForAnother) word = "Waiting";
  else if (task.macNeeds === "recording") word = "Needs Screen Recording";
  else if (task.macNeeds === "accessibility") word = "Needs Accessibility";
  else if (task.macPaused) word = "Paused";
  else if (task.personAtMac) word = "Mac in use";
  return {
    word,
    needsYou: status.state === "waiting" || (word !== "Waiting" && task.macNeeds !== undefined),
    other: next ? (next.toolCallId ?? next.id) : null,
  };
}

/** The Mac shows nothing: it is locked, has no display, or macOS keeps its screen from Clawtrate. */
export const showsNothing = (view: MacView | null): boolean =>
  view?.status === "locked" || view?.status === "display" || view?.status === "recording";

/** The row's word and whether it needs the person. */
export function computerWord(
  session: ComputerSession,
  view: MacView | null,
): { word: ComputerWord; needsYou: boolean } {
  if (view?.status === "locked") return { word: "Mac is locked", needsYou: true };
  if (view?.status === "display") return { word: "No display", needsYou: true };
  if (view?.status === "recording") return { word: "Needs Screen Recording", needsYou: true };
  if (view?.control && session.word !== "Waiting") return { word: "Paused", needsYou: false };
  if (session.word) return { word: session.word, needsYou: session.needsYou };
  // Only what the engine says is a look. All else the bot does, writing too, is work.
  return { word: view?.looks ? "Looking" : "Working", needsYou: false };
}

export const LIVE_COMPUTER_WORDS = {
  row: (bot: string, mac: string, word: string) => `${bot} on ${mac}, ${word}. Open.`,
  hide: "Hide the picture in this chat",
  show: "Show the picture",
  using: (bot: string, mac: string) => `${bot} is using ${mac}.`,
  yours: "Paused. You have control.",
  others: (bot: string, mac: string) => `${bot} is paused on ${mac}.`,
  back: (bot: string) => `${bot} has control again.`,
  done: (bot: string, mac: string) => `${bot} is done with ${mac}.`,
};

// Hidden in this chat ---------------------------------------------------------------------------

// Separate preferences let two windows hide different chats without replacing each other's
// choices. Leave the earlier set intact. An explicit Show overrides a hide in that set.
const listeners = new Set<() => void>();
const unwritten = new Map<string, boolean>();
const notify = () => {
  for (const listener of listeners) listener();
};

export function useHiddenMac(chat: string): [boolean, (hide: boolean) => void] {
  const key = `hiddenMac.${chat}`;
  const legacy = useMemo(() => readIdSet("hiddenMac").has(chat), [chat]);
  const subscribe = useCallback(
    (listen: () => void) => {
      listeners.add(listen);
      const changed = (event: StorageEvent) => {
        if (event.key === null || event.key === `clawtrate.${key}`) {
          unwritten.delete(key);
          listen();
        }
      };
      globalThis.window?.addEventListener("storage", changed);
      return () => {
        listeners.delete(listen);
        globalThis.window?.removeEventListener("storage", changed);
      };
    },
    [key],
  );
  const hidden = useSyncExternalStore(
    subscribe,
    () => {
      const saved = readPreference(key);
      return unwritten.get(key) ?? (saved === null ? legacy : saved === "1");
    },
    () => false,
  );
  const choose = useCallback(
    (hide: boolean) => {
      const value = hide ? "1" : legacy ? "0" : null;
      writePreference(key, value);
      if (readPreference(key) === value) unwritten.delete(key);
      else unwritten.set(key, hide);
      notify();
    },
    [key, legacy],
  );
  return [hidden, choose];
}

// The stopped run's own line --------------------------------------------------------------------

/** How long "Stopped" stands before the chat's own line for the run. */
export const STOPPED_MS = 1000;
let stoppedRun: string | null = null;
const stops = new Set<() => void>();

/** Says that "Stopped" stands for this run now; null once it no longer does. */
export function sayStopped(run: string | null): void {
  stoppedRun = run;
  for (const listener of stops) listener();
}

/** Whether the chat's own line for a stopped run waits for the row's word. */
export const useStoppedWord = (run: string): boolean =>
  useSyncExternalStore(
    (listener) => {
      stops.add(listener);
      return () => void stops.delete(listener);
    },
    () => stoppedRun === run,
    () => false,
  );
