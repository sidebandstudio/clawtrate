// A new bot whose making stopped half way, in Import a bot and in Duplicate (#1458): the request
// never left, or it did and no answer came. The app asks the engine what became of the request by
// its own id, never by the bot's name: at once on each new connection to that engine, and when the
// person presses Check again. Try again sends the same request under the same id, so there is never
// a second bot. Nothing goes on once the dialog is closed.

import type { BotMade, ConnectionState, ReadStamp } from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { machineName } from "../format.ts";
import { newestOnly } from "./delete-words.ts";
import { earlierOf, halfWay, nowOf, readStampOf, type HalfWayAt } from "./half-way-words.ts";
import { Note, Wait } from "./parts.tsx";

/** How often the engine is asked about a bot it is still making. */
const STILL_MAKING_MS = 1000;

/** What one press sent. It stays the same for every try, but for the connection and `earlier`. */
export type Press = {
  /** The new bot's own id on the engine. */
  id: string;
  name: string;
  /** The computer it was sent to, as the app named it then. */
  on: string;
  /** The connection its last try went on. */
  stamp: ReadStamp;
  /** The bot a copy is of. */
  copyOf?: string;
  /** The import's file holds files for the bot. */
  files?: boolean;
  /** What was known as it was tried again, once a try had gone without an answer. */
  earlier?: HalfWayAt | undefined;
};

/** The connection a press goes on, and the name of the computer there. */
export const pressedOn = (connection: ConnectionState) => ({
  on: machineName(connection),
  stamp: readStampOf(connection),
});

/** The dialog's body and foot while it isn't known, or is known that nothing was made. */
export function HalfWay({
  press,
  at: first,
  file,
  connection,
  needs,
  onFound,
  onRefused,
  cannotRetry,
  onRetry,
  onClose,
  onSay,
}: {
  press: Press;
  at: HalfWayAt;
  file?: string | undefined;
  connection: ConnectionState;
  /** Why this connection may not look or send, once its access is gone. */
  needs: string;
  /** The bot is there: the dialog goes on from here. */
  onFound: (botId: string) => void;
  onRefused: (message: string) => void;
  cannotRetry?: string | null;
  /** The press to try again, with what is known by now. */
  onRetry: (earlier: HalfWayAt | undefined) => void;
  onClose: () => void;
  onSay: (line: string) => void;
}) {
  const bridge = useBridge();
  const [at, setAt] = useState(first);
  // The connection the engine was last asked on: on a new one the app looks by itself.
  const [asked, setAsked] = useState(press.stamp.connectedAt);
  const [looking, setLooking] = useState(false);
  const found = useRef(false);
  const [beginLook] = useState(newestOnly);
  // Closing ends it: an answer that comes later opens nothing.
  useEffect(() => () => void beginLook(), [beginLook]);
  const now = nowOf(connection, press.stamp.gatewayId);
  const then = useRef({ onFound, onRefused });
  useEffect(() => {
    then.current = { onFound, onRefused };
  });
  const { connectedAt, gatewayId, target } = connection;

  const look = useCallback(() => {
    const newest = beginLook();
    setAsked(connectedAt);
    setLooking(true);
    const settled = (became: BotMade) => {
      if (!newest() || found.current) return;
      if (became.kind === "made") {
        if (became.botSequence !== undefined) {
          const now = bridge.getState();
          const copy = now.bots.find((bot) => bot.id === became.botId);
          if (now.connection.gatewayId !== gatewayId || copy?.botSequence !== became.botSequence) {
            setLooking(false);
            setAt(
              copy === undefined || now.connection.gatewayId !== gatewayId ? "unread" : "removed",
            );
            return;
          }
        }
        found.current = true;
        return then.current.onFound(became.botId);
      }
      setLooking(false);
      if (became.kind === "refused") return then.current.onRefused(became.message);
      setAt(became.kind);
    };
    bridge
      .invoke({
        type: "readBotMade",
        commandId: press.id,
        stamp: { gatewayId, target },
        ...(press.copyOf === undefined ? {} : { copyOf: press.copyOf }),
      })
      .then(settled, () => settled({ kind: "unread" }));
  }, [bridge, beginLook, press, connectedAt, gatewayId, target]);

  const open = at === "lost" || at === "unread" || at === "making";
  useEffect(() => {
    if (open && now === "here" && connectedAt !== asked) look();
  }, [open, now, connectedAt, asked, look]);
  useEffect(() => {
    if (at !== "making" || now !== "here" || looking) return;
    const timer = setTimeout(look, STILL_MAKING_MS);
    return () => clearTimeout(timer);
  }, [at, now, looking, look]);

  const { line, next } = halfWay({ ...press, at, file, now, needs, cannotRetry });
  // A wait says its own line.
  const waits = at === "making" && (now === "here" || now === "offline");
  // Emptied as a look starts, so a result that is the same again is said again.
  useEffect(() => onSay(waits || looking ? "" : line), [line, waits, looking, onSay]);

  return (
    <>
      <div className="b-body">
        {waits ? (
          <Wait>{line}</Wait>
        ) : (
          <Note tone="warn" testId="half-way">
            <p>{line}</p>
          </Note>
        )}
      </div>
      <footer className="b-foot">
        <div className="b-actions b-delete-actions">
          <button type="button" className="button" onClick={onClose}>
            Close
          </button>
          {next !== null && (
            <button
              type="button"
              className="button"
              disabled={now !== "here"}
              // Never disabled while it looks: the keyboard keeps its place.
              aria-disabled={looking || undefined}
              onClick={() => {
                if (looking) return;
                if (next === "Try again") onRetry(earlierOf(at, press.earlier));
                else look();
              }}
            >
              {next}
            </button>
          )}
        </div>
      </footer>
    </>
  );
}
