import { useEffect, useState, type RefObject } from "react";
import { readPreference, writePreference } from "../preferences.ts";
import type { RailNotice } from "../RailActions.tsx";
import { appearanceStore } from "./store.ts";
import { DEFAULT_THEME_ID, type Theme } from "./themes.ts";

const KEY = "scene-notice";
const listeners = new Set<(theme: Theme) => void>();

/** Decide once, before the first window writes any preferences of its own.
 * Only inspect key names. An earlier chat, sidebar choice or setting all count. */
export function beginSceneNotices() {
  if (readPreference(KEY) !== null) return;
  try {
    const storage = globalThis.localStorage;
    for (let i = 0; i < storage.length; i++) {
      if (storage.key(i)?.startsWith("clawtrate.")) {
        writePreference(KEY, "waiting");
        return;
      }
    }
    writePreference(KEY, "done");
  } catch {
    // Without storage we cannot promise to show the notice just once.
  }
}

export function sceneShown(theme: Theme) {
  if (readPreference(KEY) === "waiting") for (const listener of listeners) listener(theme);
}

export function takeSceneNotice() {
  if (readPreference(KEY) !== "waiting") return false;
  writePreference(KEY, "done");
  return readPreference(KEY) === "done";
}

// A phone shows the conversation and the rail one at a time. Keep the offer until
// the rail can actually show it, without displacing another action's Undo.
export function useSceneNotice(
  rail: RefObject<HTMLElement | null>,
  available: boolean,
  tell: (notice: RailNotice) => void,
) {
  const [pending, setPending] = useState<Theme | null>(null);
  useEffect(() => {
    listeners.add(setPending);
    return () => void listeners.delete(setPending);
  }, []);
  useEffect(() => {
    const node = rail.current;
    if (!node || !pending || !available) return;
    let active = true;
    function offer() {
      if (!active || !node?.getClientRects().length || document.hidden) return;
      const store = appearanceStore();
      setPending(null);
      if (!store.get().extended || store.shownTheme() !== pending || !takeSceneNotice()) return;
      tell({
        tone: "info",
        text:
          pending.id === DEFAULT_THEME_ID
            ? "The Clawtrate theme now shows its scene behind your chats."
            : `${pending.name} now shows its scene behind your chats.`,
        action: {
          label: "Undo",
          onSelect() {
            store.chooseExtended(false);
            tell({
              tone: "info",
              text: "Switched to colors only. Extended theme is in Settings › Appearance.",
            });
          },
        },
      });
    }
    const ready = () => {
      if (navigator.locks)
        void navigator.locks.request("clawtrate.scene-notice", offer).catch(offer);
      else offer();
    };
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) ready();
    });
    observer.observe(node);
    document.addEventListener("visibilitychange", ready);
    return () => {
      active = false;
      observer.disconnect();
      document.removeEventListener("visibilitychange", ready);
    };
  }, [rail, pending, available, tell]);
}
