import { createContext, useContext, useImperativeHandle, useState, type RefObject } from "react";
import type { ClawtrateBridge } from "@clawtrate/core";
import type { Mode } from "./colour.ts";
import { haptic } from "../haptics.ts";
import { designerSession } from "./designer/session.ts";
import { storeHost } from "./designer/store-host.ts";
import { appearanceStore } from "./store.ts";

/** The open editor can keep an unfinished draft in front instead of switching. */
export type ThemeEditorHandle = { beforeSwitch(): boolean };
export const ThemeEditor = createContext<RefObject<ThemeEditorHandle | null> | null>(null);

/** The chooser sits above the editor. A blocked pick leaves its preview and draft intact. */
export function useThemeEditor(name: string, dirty: () => boolean, close: () => void) {
  const [blocked, setBlocked] = useState(false);
  const editor = useContext(ThemeEditor);
  useImperativeHandle(editor, () => ({
    beforeSwitch() {
      if (dirty()) {
        setBlocked(true);
        return false;
      }
      close();
      return true;
    },
  }));
  return {
    message: blocked ? `Finish editing ${name} first.` : "",
    clear: () => setBlocked(false),
  };
}

export const THEME_DOTS = ["sidebar", "canvas", "second", "accent"] as const;
export const DESIGNER_HOST = storeHost();

/** Uses the theme, both sides unless `side`, with no press. False means it lasts for this session. */
export function applyTheme(bridge: ClawtrateBridge, id: string, side?: Mode): boolean {
  const kept = appearanceStore().chooseTheme(id, side);
  // Park New's draft, but a pick must never interrupt a running design.
  const session = designerSession(bridge);
  if (!session.get().asking) session.refine(DESIGNER_HOST);
  return kept;
}

/** A gallery or palette choice applies both sides. False means it lasts for this session. */
export function chooseTheme(bridge: ClawtrateBridge, id: string, side?: Mode): boolean {
  const kept = applyTheme(bridge, id, side);
  haptic("align");
  return kept;
}
