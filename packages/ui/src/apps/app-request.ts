// What was typed in New app and not sent, for the engine it was opened on: there again when New app
// next opens, also after a restart, until it is sent or cleared. This alone decides what is kept.
import { useSyncExternalStore } from "react";
import { keepWords, keptWords } from "../kept-drafts.ts";
import type { AppRequest, SetAppRequest } from "./NewApp.tsx";

const keyOf = (on: string) => `engine:${on}|new-app`;
/** By engine: what this window shows, with the words kept for it, "" while nothing is written. */
const shown = new Map<string, { words: string; request: AppRequest }>();
const listeners = new Set<() => void>();

function read(words: string): AppRequest | null {
  try {
    const { chosen, asked } = JSON.parse(words) as Partial<Record<keyof AppRequest, unknown>>;
    return typeof chosen === "string" && typeof asked === "string" ? { chosen, asked } : null;
  } catch {
    return null;
  }
}
/** What was kept decides: gone with its computer or after its time, it is gone here too. */
function requestOn(on: string): AppRequest | null {
  const words = keptWords(keyOf(on));
  const here = shown.get(on);
  if (here?.words === words) return here.request;
  const request = read(words);
  if (request) shown.set(on, { words, request });
  else shown.delete(on);
  return request;
}
function setRequest(on: string, request: AppRequest | null): void {
  const words = request?.asked.trim() ? JSON.stringify(request) : "";
  if (request) shown.set(on, { words, request });
  else shown.delete(on);
  keepWords(keyOf(on), words);
  for (const listener of [...listeners]) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** New app's request on the engine `on`. What sets it goes on meaning that engine. */
export function useAppRequest(on: string | null): [AppRequest | null, SetAppRequest] {
  const get = () => (on === null ? null : requestOn(on));
  return [
    useSyncExternalStore(subscribe, get, get),
    (next) => {
      if (on !== null) setRequest(on, typeof next === "function" ? next(requestOn(on)) : next);
    },
  ];
}
