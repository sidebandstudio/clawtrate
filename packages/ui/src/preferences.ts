// Per-viewer conveniences kept in localStorage. Every access is guarded: storage
// can be missing or throw (private windows, blocked site data), and the app must
// work without it.

import { useSyncExternalStore } from "react";
import { appearanceStore, useAppearance } from "./appearance/store.ts";

/** An absent key is null. With no access to storage even that isn't known. */
function storedPreference(key: string): string | null | undefined {
  try {
    return globalThis.localStorage?.getItem(`clawtrate.${key}`);
  } catch {
    return undefined;
  }
}

export function readPreference(key: string): string | null {
  return storedPreference(key) ?? null;
}

export function writePreference(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(`clawtrate.${key}`);
    else globalThis.localStorage?.setItem(`clawtrate.${key}`, value);
  } catch {
    // Not persisted; the in-memory value still applies.
  }
}

export const THEME_CHOICES = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "Match the system"],
] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number][0];

/**
 * The mode: dark until the viewer picks one, `?theme=` overriding it. It lives in the appearance
 * store with the themes, so every place that shows or changes it agrees.
 */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const { mode } = useAppearance();
  return [mode, appearanceStore().chooseMode];
}

export const BUBBLE_CHOICES = [
  ["accent", "Accent"],
  ["neutral", "Neutral"],
] as const;
export type BubbleChoice = (typeof BUBBLE_CHOICES)[number][0];

export type SwitchSave = "saved" | "failed" | "unknown";
type SwitchState = { shown: boolean; save: SwitchSave };

/** A device switch as a server draws it: off, its default, with nothing stored read. */
const offOnServer: SwitchState = { shown: false, save: "saved" };

/**
 * A device switch's hook, its value and its write outside a view, which says whether this device
 * kept it, and a way to hear it change in the same change, before anything draws.
 */
type DeviceSwitch = (() => [boolean, (shown: boolean) => SwitchSave, SwitchSave]) & {
  get(): boolean;
  set(shown: boolean): boolean;
  onChange(heard: (shown: boolean) => void): () => void;
};

/**
 * A switch kept on this device (conversation.md, 7.11), off by default, stored as
 * `clawtrate.<key>` = "show"; `?<key>=show` overrides the stored choice. One value
 * for the whole window, so Settings, the conversation and the Computer tab change together.
 */
function deviceSwitch(key: string): DeviceSwitch {
  const listeners = new Set<() => void>();
  const changes = new Set<(shown: boolean) => void>();
  // Keep a failed save with its switch even if the person leaves Advanced and comes back.
  let value: SwitchState | null = null;
  const read = (): SwitchState => {
    if (value === null) {
      const fromUrl = new URLSearchParams(globalThis.location?.search ?? "").get(key);
      value = { shown: (fromUrl ?? readPreference(key)) === "show", save: "saved" };
    }
    return value;
  };
  const choose = (next: boolean): SwitchSave => {
    const was = read();
    writePreference(key, next ? "show" : null);
    const stored = storedPreference(key);
    const save =
      stored === undefined ? "unknown" : (stored === "show") === next ? "saved" : "failed";
    value = { shown: next, save };
    if (was.shown !== next) for (const heard of changes) heard(next);
    for (const listener of listeners) listener();
    return save;
  };
  function useDeviceSwitch(): ReturnType<DeviceSwitch> {
    const { shown, save } = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      read,
      () => offOnServer,
    );
    return [shown, choose, save];
  }
  return Object.assign(useDeviceSwitch, {
    get: () => read().shown,
    set: (next: boolean) => choose(next) === "saved",
    onChange(heard: (shown: boolean) => void) {
      changes.add(heard);
      return () => {
        changes.delete(heard);
      };
    },
  });
}

/**
 * "Show commands": the action cards in the conversation, command lines and the
 * Raw view. `?commands=show` overrides the stored choice.
 */
export const useShowCommands = deviceSwitch("commands");

/**
 * "Show thinking": the "Thought" lines in the conversation and the thinking under
 * the status line. `?thinking=show` overrides the stored choice.
 */
export const useShowThinking = deviceSwitch("thinking");

/** A set of ids kept as a JSON array in a preference. */
export function readIdSet(key: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(readPreference(key) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

export function writeIdSet(key: string, ids: Set<string>): void {
  writePreference(key, JSON.stringify([...ids]));
}
