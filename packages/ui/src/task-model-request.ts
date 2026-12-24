// "Change model" on a run its agent wouldn't run on its model, and in Get help on that run (#5230):
// the model menu that run went by. A chat with a model of its own runs on that one, whatever its
// bot has, so its own menu opens, in Work's Details; any other chat runs on its bot's, whose menu
// is in the bot's settings (`settings-request.ts`). The shell registers how it opens Details on a
// chat, and `TaskModel` shows the newest request once its menu can open.

import { chatsOwnModel, type ClawtrateState } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { requestBotSettings } from "./bots/settings-request.ts";

export type TaskModelRequest = { key: string; seq: number };

let request: TaskModelRequest | null = null;
let seq = 0;
let opener: ((botId: string, key: string) => void) | null = null;
const listeners = new Set<() => void>();

/** Opens the menu of the model a run in the chat `key` of `botId` goes by: the chat's own, or the bot's. */
export function requestRunModel(
  state: Pick<ClawtrateState, "tasksByBot">,
  botId: string,
  key: string | undefined,
): void {
  if (key === undefined || !chatsOwnModel(state, botId, key))
    return requestBotSettings(botId, "model");
  seq += 1;
  request = { key, seq };
  opener?.(botId, key);
  for (const listener of listeners) listener();
}

/** Forget a request once its menu is open, so a later look at Details doesn't open it again. */
export function settleTaskModelRequest(done: TaskModelRequest): void {
  if (request?.seq !== done.seq) return;
  request = null;
  for (const listener of listeners) listener();
}

/** Forget a request the person has left: Details closed, or not on `key`'s chat (null: none shown). */
export function leaveTaskModelRequest(key: string | null): void {
  if (request !== null && request.key !== key) settleTaskModelRequest(request);
}

/** How the shell opens Details on a chat, from wherever the request came; returns the way to forget it. */
export function setTaskModelOpener(open: (botId: string, key: string) => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

export function useTaskModelRequest(): TaskModelRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => request,
    () => request,
  );
}
