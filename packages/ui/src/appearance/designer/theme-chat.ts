// Studio answers its own commands. These exchanges belong to the chat in this window only.
// They never become transcript items, message actions, bot context or engine runs.
import { themeColors } from "../theme-overrides.ts";
import { themePanel } from "../theme-panel.ts";
import { DEFAULT_THEME_ID } from "../themes.ts";
import { SESSION_LINE, type AppearanceStore } from "../store.ts";
import { undoable, type DesignerSession } from "./session.ts";

type ReplyUndo = { label: string; available: () => boolean; run: () => string | undefined };
type Answer = {
  reply: string;
  signIn?: string;
  failed?: boolean;
  undo?: ReplyUndo;
  saved?: boolean;
};

function reversal(
  store: AppearanceStore,
  label: string,
  valid: () => boolean,
  apply: () => boolean | { refused: string },
): ReplyUndo {
  const revision = store.reversalRevision();
  let used = false;
  const available = () => !used && revision === store.reversalRevision() && valid();
  return {
    label,
    available,
    run() {
      store.themeRevision();
      if (!available()) return;
      used = true;
      const result = apply();
      if (typeof result === "boolean") return line(result);
      // A full gallery can be cleared and the same Undo tried again.
      used = false;
      return result.refused;
    },
  };
}

export function savedUndo(
  store: AppearanceStore,
  session: DesignerSession,
  turn: number,
  name = store.shownTheme().name,
): ReplyUndo {
  return {
    label: "Undo creating " + name,
    available: () => undoable(session.get()).some((each) => each.turn === turn),
    run: () => session.undoTurn(turn),
  };
}

const line = (kept: boolean) => (kept ? undefined : SESSION_LINE);

function undoReply(store: AppearanceStore, session: DesignerSession): Answer {
  store.themeRevision();
  const pick = store.picks().at(-1);
  const saved = undoable(session.get()).at(-1);
  const before = store.get();
  let undo: ReplyUndo;
  let note: string | undefined;
  let action: string;
  if (pick && saved?.aside?.after !== pick) {
    if (pick.kind === "adjust") action = pick.previous ? "theme edit" : "new theme";
    else action = pick.kind === "theme" ? "theme switch" : "appearance change";
    const result = store.undoPick();
    if (typeof result !== "boolean") return { reply: result.refused, failed: true };
    note = line(result);
    undo = reversal(
      store,
      "Undo going back to " + store.shownTheme().name,
      () => {
        if (pick.kind === "adjust")
          return store.get().saved.find((t) => t.id === pick.theme.id) === pick.previous;
        return [pick.set.light, pick.set.dark].every(
          (id) => !id || store.catalog().some((theme) => theme.id === id),
        );
      },
      () => store.restorePick(pick),
    );
  } else if (saved) {
    action = saved.updated ? "theme edit" : "new theme";
    const turn = session.get().turns.find((each) => each.id === saved.turn);
    note = session.undoTurn(saved.turn);
    const after = store.get();
    const index = before.saved.findIndex((theme) => !after.saved.includes(theme));
    const theme = before.saved[index];
    if (!theme) return { reply: note ?? "There's nothing to undo." };
    const replacement = after.saved.find((t) => t.id === theme.id);
    const prior = {
      extendedChoice: before.extendedChoice,
      mode: before.mode,
      light: before.light,
      dark: before.dark,
    };
    const restored = {
      extendedChoice: after.extendedChoice,
      mode: after.mode,
      light: after.light,
      dark: after.dark,
    };
    undo = reversal(
      store,
      "Undo going back to " + store.shownTheme().name,
      () =>
        store.get().saved.find((t) => t.id === theme.id) === replacement &&
        store.uniqueName(theme.name, theme.id) === theme.name,
      () => {
        const result = store.restoreDesign(theme, index, prior, restored);
        if (typeof result === "boolean") session.restoreTurn(saved, turn);
        return result;
      },
    );
  } else return { reply: "There's nothing to undo." };
  const reply = `Undid the ${action}. ${store.shownTheme().name} is active.`;
  return { reply: note ? reply + " " + note : reply, undo };
}

export function localThemeReply(
  words: string,
  store: AppearanceStore,
  session: DesignerSession,
): Answer | undefined {
  const key = words.toLowerCase();
  const active = () => store.shownTheme().name;
  if (key === "list")
    return {
      reply: store
        .catalog()
        .map((theme) => theme.name)
        .join(" · "),
    };
  if (
    key === "current" ||
    key === "what is my current theme?" ||
    key === "what theme am i using?"
  ) {
    const mode = store.shownMode();
    const colors = themeColors(store.shownTheme()[mode], mode, store.get().bubbles);
    return {
      reply: `${active()} uses ${colors["--bg"]} for the background, ${colors["--bg-rail"]} for the sidebar and ${colors["--accent"]} for accents in ${mode} mode.`,
    };
  }
  // Everything else either changes a choice or starts a design.
  const editing = themePanel.changedEdit();
  if (editing) return { reply: `Finish editing ${editing.name} first.`, failed: true };
  themePanel.allowsChoice();
  if (key === "undo") return undoReply(store, session);
  const previous = store.picks().at(-1);
  let kept: boolean;
  let text: string;
  let label: string;
  if (key === "light" || key === "dark" || key === "system") {
    kept = store.chooseMode(key);
    label = key === "system" ? "Undo following the system" : `Undo ${key} mode`;
    text =
      key === "system" ? "Following your system appearance." : `${active()} is in ${key} mode.`;
  } else if (key === "reset") {
    kept = store.chooseTheme(DEFAULT_THEME_ID);
    label = "Undo reset";
    text = "Restored Clawtrate. Your saved themes are still here.";
  } else {
    const saved = store.get().saved.find((theme) => theme.name.toLowerCase() === key);
    if (!saved) return undefined;
    kept = store.chooseTheme(saved.id);
    label = "Undo switching to " + saved.name;
    text = `${active()} is active.`;
  }
  const reply = kept ? text : text + " " + SESSION_LINE;
  const pick = store.picks().at(-1);
  if (!pick || pick === previous) return { reply };
  return {
    reply,
    undo: {
      label,
      available: () => store.hasPick(pick.id),
      run: () => {
        store.themeRevision();
        const result = store.undoPick(pick.id);
        return typeof result === "boolean" ? line(result) : result.refused;
      },
    },
  };
}

export const chatScope = (engine: string | null, task: string) => JSON.stringify([engine, task]);

export type ThemeExchange = {
  id: number;
  scope: string;
  /** Send time, with the preceding row to disambiguate messages in the same millisecond. */
  at: number;
  after: string | null;
  text: string;
} & Partial<Answer>;

/** Merge local turns into the latest transcript, even when a reload replaced the old row ids. */
export function exchangePositions(
  items: readonly { id: string; timestamp: number | null }[],
  turns: readonly ThemeExchange[],
) {
  const groups = new Map<number, ThemeExchange[]>();
  let index = 0;
  for (const turn of turns) {
    const anchor = turn.after === null ? -1 : items.findIndex((item) => item.id === turn.after);
    while (index < items.length) {
      const time = items[index]!.timestamp;
      if (index > anchor && (time === null || time >= turn.at)) break;
      index++;
    }
    const group = groups.get(index) ?? [];
    group.push(turn);
    groups.set(index, group);
  }
  return groups;
}

function createChat() {
  let serial = 0;
  let turns: ThemeExchange[] = [];
  const listeners = new Set<() => void>();
  function publish(next: ThemeExchange[]) {
    turns = next;
    for (const notify of listeners) notify();
  }
  return {
    get: () => turns,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin(scope: string, after: string | null, text: string) {
      const id = ++serial;
      publish([...turns.slice(-63), { id, scope, after, text, at: Date.now() }]);
      return (answer: Answer) =>
        publish(turns.map((turn) => (turn.id === id ? { ...turn, ...answer } : turn)));
    },
  };
}

const chats = new WeakMap<object, ReturnType<typeof createChat>>();
export function themeChat(bridge: object) {
  let chat = chats.get(bridge);
  if (!chat) {
    chat = createChat();
    chats.set(bridge, chat);
  }
  return chat;
}
