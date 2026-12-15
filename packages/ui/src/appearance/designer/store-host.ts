// The theme designer's host on the window's appearance store: a new theme is the store's own keep
// (`keepDraft`), and a refinement is saved over the theme in use as Edit theme saves it, or over a
// copy of a built-in theme, made first as Customize a copy makes one. Nothing is stored here.

import { paletteFrom, type Mode } from "../colour.ts";
import {
  appearanceStore,
  coloursOf,
  type AppearanceStore,
  type KeptTheme as Kept,
} from "../store.ts";
import { NAME_LIMIT } from "../theme-file.ts";
import type { ThemeColours, ThemeDesignerHost } from "./host.ts";

/** Six colours as a palette, as the store makes one from a theme's six. */
const paletteOf = (side: Mode, six: ThemeColours) =>
  paletteFrom(side, {
    canvas: six.background,
    sidebar: six.sidebar,
    accent: six.accent,
    message: six.messages,
    text: six.text,
    second: six.secondary,
  });

/** The light, dark and mode that were in use, put back. */
function putBack(store: AppearanceStore, before: Kept["before"]) {
  if (before.light === before.dark) store.chooseTheme(before.light);
  else {
    store.chooseTheme(before.light, "light");
    store.chooseTheme(before.dark, "dark");
  }
  store.chooseMode(before.mode);
}

/** The host on `given`, or on the window's store, which is asked for only when it is used. */
export function storeHost(given?: AppearanceStore): ThemeDesignerHost {
  const of = () => given ?? appearanceStore();
  return {
    current() {
      const theme = of().shownTheme();
      return { name: theme.name, light: coloursOf(theme.light), dark: coloursOf(theme.dark) };
    },
    keep(theme) {
      const store = of();
      const kept = store.keepDraft(theme, store.shownMode());
      if (!kept.ok) return { refused: kept.line };
      return { name: kept.theme.name, undo: () => store.undoKeep(kept.undo) };
    },
    refine(theme) {
      const store = of();
      const side = store.shownMode();
      const inUse = store.shownTheme();
      const colours = {
        light: paletteOf("light", theme.light),
        dark: paletteOf("dark", theme.dark),
      };
      if (!inUse.saved) {
        const stem = `${[...inUse.name]
          .slice(0, NAME_LIMIT - 5)
          .join("")
          .trim()} copy`;
        const kept = store.saveTheme({ id: "", name: store.uniqueName(stem), ...colours }, side);
        return { name: kept.theme.name, copied: true, undo: () => store.undoKeep(kept) };
      }
      const earlier = { id: inUse.id, name: inUse.name, light: inUse.light, dark: inUse.dark };
      const kept = store.saveTheme({ ...earlier, ...colours }, side);
      return {
        name: kept.theme.name,
        copied: false,
        undo() {
          store.saveTheme(earlier, side);
          putBack(store, kept.before);
        },
      };
    },
  };
}
