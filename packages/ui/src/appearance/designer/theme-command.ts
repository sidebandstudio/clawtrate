// `/theme` in a chat: the app's own command. Typed with a description at the very
// start of the box, it asks the agent the theme designer's picker last used, at the quality level
// last chosen there for that model, for a new theme and saves and uses it as the designer does,
// through the designer's own session; its exchange stays in this window, outside the engine task.
// Where that agent can't be asked now, the description moves to the designer, unsent, which says
// why. Alone, it opens Settings › Appearance. Where the engine can't ask a question (an older one)
// or on a gateway it is not special at all.

import type { AskableSubscriptions, ClawtrateBridge, MenuRow } from "@clawtrate/core";
import { useCallback, useContext, useState, useSyncExternalStore } from "react";
import { useBridge, useClawtrateState } from "../../bridge.tsx";
import { appearanceStore } from "../store.ts";
import { localThemeReply, savedUndo, themeChat, type ThemeExchange } from "./theme-chat.ts";
import { OpenSettings } from "../../settings-close.ts";
import {
  askableKey,
  askableOf,
  choiceOf,
  forgetDroppedLevel,
  readAskableSubscriptions,
  remembered,
  rememberedName,
} from "./choices.ts";
import type { ThemeDesignerHost } from "./host.ts";
import { designerSession, replyFor } from "./session.ts";
import { storeHost } from "./store-host.ts";
import { NO_AGENT_LINE } from "./ThemeDesigner.tsx";

/** How the command is listed where the box lists commands. */
export const THEME_COMMAND_DESCRIPTION = "Design a theme from a description";

/** The engine's own line for a second question on a connection while one is out. */
export const ASK_BUSY_LINE = "A question is already being answered here. Wait for it, or stop it.";

/** The "/" menu's row for the command: choosing it puts `/theme ` in the box. */
export const THEME_ROW: MenuRow = {
  kind: "command",
  name: "theme",
  description: THEME_COMMAND_DESCRIPTION,
  insert: "/theme",
};

/**
 * The command in what the box holds: `/theme` at the very start, alone or followed by white space
 * and the description; undefined for anything else (`/themes`, `/theme` later in the text, or
 * after anything at all, a space or a pasted line included).
 */
export function themeCommandOf(text: string): { words: string } | undefined {
  const found = /^\/theme(?:\s+([\s\S]*))?$/u.exec(text);
  return found ? { words: (found[1] ?? "").trim() } : undefined;
}

/** The "/" menu's rows with the command first, and any agent command of the same name left out. */
export function withThemeRow(rows: readonly MenuRow[]): MenuRow[] {
  const ours = (row: MenuRow) =>
    row.name.toLowerCase() === "theme" || row.insert.trim().toLowerCase() === "/theme";
  return [THEME_ROW, ...rows.filter((row) => !ours(row))];
}

export type ThemeCommandEnd =
  | { answered: true }
  | { failure: string; inChat?: boolean }
  | { opened: true }
  | { stopped: true };

/** Share one wire call until the accounts refresh or the connection changes. */
const reads = new WeakMap<object, { key: string; read: Promise<AskableSubscriptions | null> }>();

function askableSubscriptions(
  bridge: ClawtrateBridge,
  key: string,
): Promise<AskableSubscriptions | null> {
  const held = reads.get(bridge);
  if (held?.key === key) return held.read;
  const read = readAskableSubscriptions(bridge);
  reads.set(bridge, { key, read });
  return read;
}

const designerHost: ThemeDesignerHost = storeHost();

/**
 * The command for the box. Nothing is asked of the host until the box needs to know
 * whether this engine can ask a question. `check` never calls a gateway. `on` says what
 * the last check found; `run` does what the box holds; `stop` ends a question out.
 */
export function useThemeCommand() {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, accounts } = state;
  const openSettings = useContext(OpenSettings);
  const session = designerSession(bridge);
  const studio = useSyncExternalStore(session.subscribe, session.get, session.get);
  const engine = bridge.info.engine === true;
  const connected = connection.status === "connected";
  const key = askableKey(state);
  const [known, setKnown] = useState<string | null>(null);

  /** Whether `/theme` is the app's own here; false on a gateway. */
  const check = useCallback(async (): Promise<AskableSubscriptions | null> => {
    if (!engine || !connected) return null;
    const listed = await askableSubscriptions(bridge, key);
    if (key === askableKey(bridge.getState())) setKnown(listed === null ? null : key);
    return listed;
  }, [bridge, connected, engine, key]);

  const run = useCallback(
    async (
      words: string,
      listed: AskableSubscriptions,
      place?: Pick<ThemeExchange, "scope" | "after" | "text">,
    ): Promise<ThemeCommandEnd> => {
      if (words === "") {
        openSettings?.("appearance");
        return { opened: true };
      }
      if (session.get().asking) return { failure: ASK_BUSY_LINE };
      // An accounts refresh can overtake the lookup. Keep the words for the next attempt.
      if (key !== askableKey(bridge.getState())) return { stopped: true };
      const begin = () => place && themeChat(bridge).begin(place.scope, place.after, place.text);
      const reply = localThemeReply(words, appearanceStore(), session);
      if (reply !== undefined) {
        begin()?.(reply);
        if (reply.failed) return { failure: reply.reply, inChat: !!place };
        return { answered: true };
      }
      const askable = askableOf(accounts, listed);
      forgetDroppedLevel(askable);
      // The level last chosen in the designer for this model goes with it; none where none was.
      const kept = remembered();
      const choice = choiceOf(askable, kept);
      if (choice === null) return { failure: NO_AGENT_LINE };
      // The picker shows its fallback. Chat cannot silently send the words to another account:
      // they go to the designer's box on New, unsent, with a line saying to choose (naming the one
      // remembered where a name is known), and the chat's box is cleared.
      if (kept && kept.subscription !== choice.subscription) {
        if (!openSettings) return { stopped: true };
        session.bring(designerHost, words, rememberedName(accounts, kept));
        openSettings("appearance");
        return { opened: true };
      }
      // Always a new theme: refining happens in Appearance.
      const finish = begin();
      const end = await session.ask(designerHost, choice, { words, fresh: true, fromChat: true });
      if ("saved" in end && end.note) {
        finish?.({
          reply: end.note,
          saved: true,
          undo: savedUndo(appearanceStore(), session, end.turn, end.saved),
        });
        return { answered: true };
      }
      if ("kept" in end) {
        const { name } = end.kept;
        finish?.({
          reply: replyFor(false, name, end.kept.session) + " Find it in Settings → Appearance.",
          saved: true,
          undo: savedUndo(appearanceStore(), session, end.turn),
        });
        return { answered: true };
      }
      if ("failure" in end || "busy" in end) {
        const failure = "failure" in end ? end.failure : ASK_BUSY_LINE;
        const signIn = "failure" in end ? session.get().signIn : undefined;
        finish?.({ reply: failure, failed: true, ...(signIn && { signIn }) });
        return finish ? { failure, inChat: true } : { failure };
      }
      finish?.({ reply: "Theme creation stopped." });
      return { stopped: true };
    },
    [accounts, bridge, key, openSettings, session],
  );

  return {
    /** The last check found the command is the app's own here. */
    on: known === key,
    asking: studio.fromChat === true,
    check,
    run,
    stop: session.stop,
  };
}
