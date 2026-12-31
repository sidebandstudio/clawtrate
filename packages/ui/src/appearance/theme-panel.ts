// The theme panel's state (#3384): which theme it edits, whether it is minimized, whether its draft
// has changed, and the notice it leaves when an edit is discarded. The panel itself (ThemePanel.tsx)
// is mounted once at the top of the app, so an edit survives moving between screens; everything
// else asks here: Appearance opens it, Studio waits while it is open, the gallery asks before it
// picks another theme, and the rail shows its notice.

import { useSyncExternalStore } from "react";
import type { Mode } from "./colour.ts";
import type { ImportDraft } from "./theme-import.ts";
import type { ThemePalette } from "./theme-overrides.ts";
import type { Theme } from "./themes.ts";

/**
 * What the panel edits: a new theme, a theme (a saved one in place, a gallery one as a copy), or a
 * theme read from files on this computer, installed as a new one.
 */
export type PanelView =
  | { kind: "add" }
  | { kind: "edit"; theme: Theme }
  | { kind: "import"; draft: ImportDraft };

/** An edit as it stands, kept when it is discarded so Undo can bring it back. */
export type PanelDraft = {
  name: string;
  side: Mode;
  advanced?: boolean;
  filter?: string;
  palettes: Record<Mode, ThemePalette>;
  underlying?: Record<Mode, ThemePalette>;
  changed: boolean;
  /** Carries the opening version through discard and Undo. */
  version?: (sync?: boolean) => boolean;
  /** Which appearances used the saved theme the panel opened on, as it opened. */
  used?: Record<Mode, boolean>;
};

/** A notice the panel leaves in the rail, with Undo where an edit can come back, while `live`. */
export type PanelNotice = { text: string; undo?: () => void; live?: () => boolean; at: number };

type State = {
  /** The edit open, if any: its view, the draft it starts from, and a count that remounts it. */
  open: { view: PanelView; draft?: PanelDraft; serial: number } | null;
  minimized: boolean;
  /** The open edit's draft has changed since it opened. */
  changed: boolean;
  /** The name the open edit has, for the lines that name it; empty for a new theme not named yet. */
  name: string;
  /** Said in the panel: why it was brought forward ("Finish editing … first."). */
  line: string;
  /** Counts each time the panel is asked to come forward, so it takes focus again. */
  forward: number;
  notice: PanelNotice | null;
};

let state: State = {
  open: null,
  minimized: false,
  changed: false,
  name: "",
  line: "",
  forward: 0,
  notice: null,
};
let serial = 0;

/** How the lines name an edit: by its name, or a new theme not named yet as "your new theme". */
export const editName = (name: string) => name.trim() || "your new theme";
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export const themePanel = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /**
   * Opens the panel on `view`, from `draft` when an edit comes back. An edit already open with
   * changes is kept, brought forward and asked to finish first; a clean one gives way.
   */
  open(view: PanelView, draft?: PanelDraft) {
    if (state.open && state.changed && !draft) return this.finishFirst();
    set({
      open: { view, ...(draft ? { draft } : {}), serial: ++serial },
      minimized: false,
      changed: draft?.changed ?? false,
      line: "",
      forward: state.forward + 1,
      notice: null,
    });
  },
  /** Brings the open panel back from its pill and gives it focus. */
  forward() {
    if (state.open) set({ minimized: false, forward: state.forward + 1 });
  },
  minimize(minimized: boolean) {
    if (state.open) set({ minimized, ...(minimized ? {} : { forward: state.forward + 1 }) });
  },
  /** What the open edit reports as it changes. */
  report(changed: boolean, name: string) {
    if (state.changed !== changed || state.name !== name) set({ changed, name, line: "" });
  },
  /** The panel closes: after Save, or after Cancel with nothing changed. */
  close() {
    set({ open: null, minimized: false, changed: false, name: "", line: "" });
  },
  /**
   * The edit is discarded (Cancel or ×): the panel closes and the rail says so, with Undo, which
   * opens it again on the same draft.
   */
  discard(view: PanelView, draft: PanelDraft) {
    const name = draft.name.trim() || (view.kind === "edit" ? view.theme.name : "");
    this.close();
    const notice: PanelNotice = {
      text:
        view.kind === "import"
          ? `${name || view.draft.name} wasn't imported.`
          : name
            ? `Discarded your changes to ${name}.`
            : "Discarded your new theme.",
      undo: () => this.open(view, draft),
      at: ++serial,
    };
    set({ notice });
  },
  /** Says something in the rail: after Save, where Appearance isn't open to say it. */
  tell(text: string, undo?: () => void, live?: () => boolean) {
    set({ notice: { text, ...(undo ? { undo } : {}), ...(live ? { live } : {}), at: ++serial } });
  },
  dismiss(at: number) {
    if (state.notice?.at === at) set({ notice: null });
  },
  changedEdit() {
    return state.open && state.changed
      ? { name: editName(state.name), serial: state.open.serial }
      : null;
  },
  /** A changed edit is open: it comes forward and says to finish it first. */
  finishFirst() {
    set({
      minimized: false,
      line: `Finish editing ${editName(state.name)} first.`,
      forward: state.forward + 1,
    });
  },
  /**
   * Whether another theme may be picked now: a changed edit blocks it and comes forward; a clean
   * one closes and lets it through, as its draft would otherwise paint over the choice.
   */
  allowsChoice(): boolean {
    if (!state.open) return true;
    if (state.changed) {
      this.finishFirst();
      return false;
    }
    this.close();
    return true;
  },
};

/** The panel's state, followed. */
export function useThemePanel(): State {
  return useSyncExternalStore(themePanel.subscribe, themePanel.get, themePanel.get);
}

/** The name of the theme being edited, or null when no edit is open: for Studio's line. */
export function useEditingTheme(): string | null {
  const now = useThemePanel();
  return now.open ? editName(now.name) : null;
}
