// Light and dark follow the system: the palette is chosen from the system's
// appearance, which iOS reports to React Native and updates while the app runs.

import { createContext, useContext, useState } from "react";
import type { ReadsStore } from "../reads.ts";
import { DARK, LIGHT, type Palette } from "./tokens.ts";

export { FONTS, SIZE_TOKENS as S, TOUCH } from "./tokens.ts";

export type Theme = { scheme: "light" | "dark"; c: Palette };

export type BubbleChoice = "accent" | "neutral";

const BUBBLES_KEY = "clawtrate.bubbles";
const RECENT_KEY = "clawtrate.homeRecent";

/** How this phone shows the app, kept on the phone, never sent to the engine. */
export type Appearance = {
  bubbles: BubbleChoice;
  chooseBubbles: (choice: BubbleChoice) => void;
  /** Whether Home lists Recent: off until turned on. */
  recent: boolean;
  chooseRecent: (on: boolean) => void;
};

export function useAppearance(store: ReadsStore): Appearance {
  const read = <T>(get: () => T, fallback: T) => {
    try {
      return get();
    } catch {
      return fallback;
    }
  };
  const [bubbles, setBubbles] = useState<BubbleChoice>(() =>
    read(() => (store.get(BUBBLES_KEY) === "neutral" ? "neutral" : "accent"), "accent"),
  );
  const [recent, setRecent] = useState(() => read(() => store.get(RECENT_KEY) === "on", false));
  function chooseBubbles(choice: BubbleChoice) {
    store.set(BUBBLES_KEY, choice);
    setBubbles(choice);
  }
  function chooseRecent(on: boolean) {
    store.set(RECENT_KEY, on ? "on" : "off");
    setRecent(on);
  }
  return { bubbles, chooseBubbles, recent, chooseRecent };
}

export function themeFor(
  scheme: string | null | undefined,
  bubbles: BubbleChoice = "accent",
): Theme {
  const mode = scheme === "light" ? "light" : "dark";
  const c = mode === "dark" ? DARK : LIGHT;
  return {
    scheme: mode,
    c:
      bubbles === "neutral"
        ? { ...c, "bubble-user": c["bg-inverse"], "bubble-user-text": c["text-inverse"] }
        : c,
  };
}

export const ThemeContext = createContext<Theme>(themeFor(null));

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/**
 * From the first accessibility text size (iOS scales text about 1.35 times and
 * more) a row puts its name or title on lines of its own, whole, and the time on
 * a line under it, instead of cutting the name to make room for the time.
 */
export const STACK_FROM_SCALE = 1.35;

export function stacked(fontScale: number): boolean {
  return fontScale >= STACK_FROM_SCALE;
}

/**
 * The accessibility text sizes, AX1 to AX5: iOS scales body text 28/17 (about 1.65) times and
 * more there. The largest standard size scales it 23/17 (about 1.35) times.
 */
export function accessibilitySize(fontScale: number): boolean {
  return fontScale >= 1.6;
}
