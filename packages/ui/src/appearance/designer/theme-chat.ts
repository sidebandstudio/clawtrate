// Studio answers its own commands. These exchanges belong to the chat in this window only.
// They never become transcript items, message actions, bot context or engine runs.
import { SESSION_LINE, type AppearanceStore } from "../store.ts";
import { undoable, type DesignerSession } from "./session.ts";

export function localThemeReply(
  words: string,
  store: AppearanceStore,
  session: DesignerSession,
): string | undefined {
  const key = words.toLowerCase();
  const active = () => store.shownTheme().name;
  const result = (text: string, kept: boolean) => (kept ? text : text + " " + SESSION_LINE);
  if (key === "list")
    return store
      .catalog()
      .map((theme) => theme.name)
      .join(" · ");
  if (key === "undo") {
    const pick = store.picks().at(-1);
    const saved = undoable(session.get()).at(-1);
    if (!pick && !saved) return "You’re already at your first theme.";
    const action = pick
      ? pick.kind === "mode"
        ? "appearance change"
        : "theme switch"
      : saved?.updated
        ? "theme edit"
        : "new theme";
    const kept = pick ? store.undoPick() : session.undoTurn(saved!.turn) === undefined;
    return result(`Undid the ${action}. ${active()} is active.`, kept);
  }
  if (key === "light" || key === "dark" || key === "system") {
    const kept = store.chooseMode(key);
    return result(
      key === "system" ? "Following your system appearance." : `${active()} is in ${key} mode.`,
      kept,
    );
  }
  const saved = store.get().saved.find((theme) => theme.name.toLowerCase() === key);
  if (!saved) return undefined;
  const kept = store.chooseTheme(saved.id);
  return result(`${active()} is active.`, kept);
}

export const chatScope = (engine: string | null, task: string) => JSON.stringify([engine, task]);

type Answer = { reply: string; failed?: boolean; saved?: { turn: number; name: string } };
export type ThemeExchange = {
  id: number;
  scope: string;
  /** The preceding item pins the exchange in place when more messages arrive. */
  after: string | null;
  text: string;
} & Partial<Answer>;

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
      publish([...turns.slice(-63), { id, scope, after, text }]);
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
