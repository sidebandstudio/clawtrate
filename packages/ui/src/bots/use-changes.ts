// Who last changed each part of a bot, for the grey lines in its Settings: read from the engine,
// which answers the owner alone. Read again as the page moves on and once something is saved.
import type { BotChange, BotChangedPart, ConnectionState } from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { changedByWords, removedByWords } from "./changed-words.ts";

type What = BotChangedPart["what"];
export type ShownChanges = {
  /** "Changed by Kit, Monday"; null when it wasn't changed. No name: any of them. */
  by(what: What | readonly What[], name?: string): string | null;
  /** "Kit removed Invoices, Monday", for each that is gone and isn't among `there`. */
  gone(what: "skill" | "file", there: readonly (string | undefined)[]): string[];
};

/** `again`: anything whose change means that the record may say something new. */
export function useBotChanges(
  botId: string,
  connection: ConnectionState,
  visible: boolean,
  now: number,
  again: string,
): ShownChanges {
  const bridge = useBridge();
  const [read, setRead] = useState<{ botId: string; changes: BotChange[] } | null>(null);
  const asked = visible && connection.engine === true && connection.status === "connected";
  useEffect(() => {
    if (!asked) return;
    let live = true;
    // Refused by an engine from before: nothing is said.
    bridge.invoke({ type: "readBotChanges", botId }).then(
      (changes) => live && setRead({ botId, changes }),
      () => live && setRead(null),
    );
    return () => {
      live = false;
    };
  }, [bridge, botId, asked, connection.connectedAt, again]);
  return useMemo(() => {
    const changes = read?.botId === botId ? read.changes : [];
    return {
      by(what, name) {
        const last = changes.find(
          (each) =>
            [what].flat().includes(each.what) &&
            (name === undefined || each.name === name) &&
            !(each.removed && each.name !== undefined),
        );
        return last === undefined ? null : changedByWords(last, now);
      },
      gone: (what, there) =>
        changes
          .filter((each) => each.what === what && each.removed && !there.includes(each.name))
          .map((each) => removedByWords(each, now)),
    };
  }, [read, botId, now]);
}
