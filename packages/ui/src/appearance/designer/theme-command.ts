// `/theme` in a chat: the app's own command, never a message. Typed with a description at the very
// start of the box, it asks the agent the theme designer's picker last used for a new theme and
// saves and uses it as the designer does, through the designer's own session; nothing reaches the
// bot and nothing is added to the task. Alone, it opens Settings › Appearance. Where the engine
// can't ask a question (an older one) or on a gateway it is not special at all.

import type { AskableSubscriptions, ClawtrateBridge, MenuRow } from "@clawtrate/core";
import { useCallback, useContext, useState, useSyncExternalStore } from "react";
import { useBridge, useClawtrateState } from "../../bridge.tsx";
import { OpenSettings } from "../../settings-close.ts";
import { askableOf, choiceOf } from "./choices.ts";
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

/** What a `/theme` sent from the box came to, for the box to show. */
export type ThemeCommandEnd =
  /**
   * `line` is what to say in place of "Saved NAME" when storage didn't keep it; `undo` gives the
   * store's line when the Undo is for this session only.
   */
  | { saved: { name: string; line?: string; undo(): string | undefined } }
  | { failure: string }
  | { opened: true }
  | { stopped: true };

/** Whether the engine on this connection can ask a question: read once a connection. */
const reads = new WeakMap<object, { key: string; read: Promise<AskableSubscriptions | null> }>();

function askableSubscriptions(
  bridge: ClawtrateBridge,
  key: string,
): Promise<AskableSubscriptions | null> {
  const held = reads.get(bridge);
  if (held?.key === key) return held.read;
  const read = bridge
    .invoke({ type: "listAskableSubscriptions" })
    .then((answer) => {
      const listed: unknown = answer?.subscriptions;
      return Array.isArray(listed) && listed.every((id) => typeof id === "string") ? answer : null;
    })
    // A gateway, or an engine from before the call: the command is not the app's there.
    .catch(() => null);
  reads.set(bridge, { key, read });
  return read;
}

const designerHost: ThemeDesignerHost = storeHost();

/**
 * The command for the box. Nothing is asked of the host until the box needs to know: `check` reads,
 * once a connection, whether the engine can ask a question, and never on a gateway. `on` says what
 * the last check found; `run` does what the box holds; `stop` ends a question out.
 */
export function useThemeCommand() {
  const bridge = useBridge();
  const { connection, accounts } = useClawtrateState();
  const openSettings = useContext(OpenSettings);
  const session = designerSession(bridge);
  const studio = useSyncExternalStore(session.subscribe, session.get, session.get);
  const engine = bridge.info.engine === true;
  const connected = connection.status === "connected";
  const key = `${connection.gatewayId ?? ""}:${connected}`;
  const [known, setKnown] = useState<{ key: string; listed: AskableSubscriptions | null } | null>(
    null,
  );

  /** Whether `/theme` is the app's own here, read once a connection; false on a gateway. */
  const check = useCallback(async (): Promise<AskableSubscriptions | null> => {
    if (!engine || !connected) return null;
    const listed = await askableSubscriptions(bridge, key);
    setKnown((was) => (was?.key === key && was.listed === listed ? was : { key, listed }));
    return listed;
  }, [bridge, connected, engine, key]);

  const run = useCallback(
    async (words: string, listed: AskableSubscriptions): Promise<ThemeCommandEnd> => {
      if (words === "") {
        openSettings?.("appearance");
        return { opened: true };
      }
      if (session.get().asking) return { failure: ASK_BUSY_LINE };
      const choice = choiceOf(askableOf(accounts, listed));
      if (choice === null) return { failure: NO_AGENT_LINE };
      // Always a new theme: refining happens in Appearance.
      const end = await session.ask(designerHost, choice, { words, fresh: true });
      if ("kept" in end) {
        const { turn } = end;
        const undo = () => session.undoTurn(turn);
        return {
          saved: end.kept.session
            ? { name: end.kept.name, line: replyFor(false, end.kept.name, true), undo }
            : { name: end.kept.name, undo },
        };
      }
      if ("failure" in end) return { failure: end.failure };
      if ("busy" in end) return { failure: ASK_BUSY_LINE };
      return { stopped: true };
    },
    [accounts, openSettings, session],
  );

  return {
    /** The last check found the command is the app's own here. */
    on: known?.key === key && known.listed !== null,
    asking: studio.asking,
    check,
    run,
    stop: session.stop,
  };
}
