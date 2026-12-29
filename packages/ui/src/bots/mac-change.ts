// A change of what a bot may do on the Mac its engine runs on, and what its row says of one that
// didn't go through (#7303). An answer lost with the connection says nothing either way, so nothing
// is said to have failed: the engine's own list, once it is read again, tells.
import type {
  Bot,
  BridgeCommand,
  ClawtrateState,
  ConnectionState,
  MacLevel,
} from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { answerLost } from "../connections/words.ts";
import { botListStamp, sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";

export const MAC_CHANGE_WORDS = {
  failed: "Couldn’t change Mac access.",
  /** Until the engine's list is read again. */
  unsure: (mac: string) =>
    `No answer came from ${mac}, so this may not have changed. Look here again once it’s connected.`,
} as const;
const W = MAC_CHANGE_WORDS;

type Access = Pick<Bot, "canUseMac" | "macLevel">;
/** What a change is to come to: whether it goes ahead without asking, or what it may do. */
export type MacWish = { canUseMac: boolean } | { macLevel: MacLevel };
type MacCommand =
  | { type: "setBotComputer"; on: boolean }
  | { type: "setBotMacLevel"; level: MacLevel };

const cameTo = (now: Access, wish: MacWish): boolean =>
  "canUseMac" in wish
    ? (now.canUseMac === true) === wish.canUseMac
    : now.macLevel === wish.macLevel;

/** One that failed, with the access it left as it was, or one with no answer; both asked at `at`. */
type Left = { botId: string; at: ShownStamp } & (
  | { was: Access }
  | { wish: MacWish; done: () => void }
);

/** Whether the app is on another engine now than the one a change was asked at. */
export const isElsewhere = ({ gatewayId }: Pick<ConnectionState, "gatewayId">, at: ShownStamp) =>
  gatewayId !== null && gatewayId !== at.gatewayId;

/** Where the engine's bots were read, once that is on a connection since `at`; null until then. */
export function readSince(
  { connection, discovery }: Pick<ClawtrateState, "connection" | "discovery">,
  at: ShownStamp,
): ShownStamp | null {
  const read = botListStamp(connection, discovery);
  return read === null || sameShown(read, at) ? null : read;
}

/** One change at a time. `mac`: the Mac as the row names it. */
export function useMacChange(bots: readonly Bot[], mac: string, announce: (text: string) => void) {
  const bridge = useBridge();
  const { connection, discovery } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<Left | null>(null);
  /** What a change of `bot` that didn't go through leaves behind; `done` if it did after all. */
  const refused = (bot: Bot, wish: MacWish, error: unknown, at: ShownStamp, done: () => void) => {
    const lost = answerLost(error);
    setLeft({ botId: bot.id, at, ...(lost ? { wish, done } : { was: bot }) });
    announce(lost ? W.unsure(mac) : W.failed);
  };
  // Another engine's bot of that id is another bot: nothing of it is said there, and it is forgotten.
  const elsewhere = left !== null && isElsewhere(connection, left.at);
  useEffect(() => {
    if (elsewhere) return setLeft(null);
    const now = left && bots.find(({ id }) => id === left.botId);
    if (!left || !now) return;
    if ("was" in left) {
      // A sentence about the access as it was says nothing true of another.
      if (now.canUseMac !== left.was.canUseMac || now.macLevel !== left.was.macLevel) setLeft(null);
      return;
    }
    if (cameTo(now, left.wish)) {
      setLeft(null);
      left.done();
    } else if (readSince({ connection, discovery }, left.at) !== null) {
      setLeft({ botId: left.botId, at: left.at, was: now });
      announce(W.failed);
    }
  });
  return {
    busy,
    refused,
    clear: () => setLeft(null),
    /** What the bot's row says in place of its own words. */
    line: (botId: string): string | null =>
      elsewhere || left?.botId !== botId ? null : "was" in left ? W.failed : W.unsure(mac),
    /** Sends the one write of a press, from a screen drawn at `at`; `done` once it is so. */
    change(
      bot: Bot,
      wish: MacWish,
      command: MacCommand,
      done: () => void,
      at: ShownStamp = shownStamp(connection),
    ) {
      if (busy) return;
      setLeft(null);
      setBusy(true);
      screenStamp(bridge, at)
        .then((stamp) =>
          bridge.invoke({ ...command, botId: bot.id, stamp } satisfies BridgeCommand),
        )
        .then(done, (error: unknown) => refused(bot, wish, error, at, done))
        .finally(() => setBusy(false));
    },
  };
}
