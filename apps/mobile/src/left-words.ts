// The words of a chat deleted elsewhere while it wasn't open here, or left behind by Back (#8479):
// the phone's storage may be all there is of it. A chat missing from the list can be a settled one,
// so the engine is asked by id, as on the Mac.

import type { ClawtrateState } from "@clawtrate/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { MADE_CHAT } from "../../../packages/ui/src/gone-chat.ts";
import { listsRead } from "../../../packages/ui/src/whole-lists.ts";
import type { Runtime } from "./runtime.ts";
import { holdsUnsent, type Place } from "./unsent.ts";

/** The most ids the engine takes in one question. */
const ASKED_AT_ONCE = 100;

export function useLeftWords(
  runtime: Pick<Runtime, "drafts" | "attached" | "send">,
  state: ClawtrateState,
  /** Where they are offered is in front. */
  front: boolean,
): { place: Place | null; dismiss: () => void } {
  const { drafts, send } = runtime;
  const { engine, gatewayId, target, hello, onlyReads } = state.connection;
  const looks = front && engine === true && !onlyReads && gatewayId !== null && listsRead(state);
  const unlisted = () => {
    if (gatewayId === null) return "";
    const prefix = `${gatewayId}|`;
    const places = [
      ...(drafts.files()?.keys() ?? []),
      ...drafts.questions.kept().map(([place]) => place),
    ];
    const keys = new Set([
      ...drafts.list(gatewayId).keys(),
      ...places.flatMap((place) => (place.startsWith(prefix) ? [place.slice(prefix.length)] : [])),
    ]);
    for (const { key } of Object.values(state.tasksByBot).flat()) keys.delete(key);
    return [...keys]
      .filter((key) => MADE_CHAT.test(key) && holdsUnsent(runtime, { gatewayId, taskKey: key }))
      .join();
  };
  const keys = useSyncExternalStore(looks ? drafts.subscribe : () => () => {}, () =>
    looks ? unlisted() : "",
  );
  const [missing, setMissing] = useState<{ of: string; keys: readonly string[] } | null>(null);
  const [offered, setOffered] = useState<readonly string[]>([]);
  const of = JSON.stringify([gatewayId, target, hello, keys]);
  useEffect(() => {
    if (keys === "") return;
    let live = true;
    const all = keys.split(",");
    const ask = async () => {
      const gone: string[] = [];
      for (let at = 0; at < all.length; at += ASKED_AT_ONCE)
        gone.push(
          ...(await send({
            type: "missingTasks",
            keys: all.slice(at, at + ASKED_AT_ONCE),
            stamp: { gatewayId, target, hello },
          })),
        );
      if (live) setMissing({ of, keys: gone });
    };
    // An older engine can't say: the words stay where they are.
    ask().catch(() => {});
    return () => {
      live = false;
    };
  }, [of, keys, send, gatewayId, target, hello]);
  const taskKey =
    missing?.of === of ? missing.keys.find((key) => !offered.includes(key)) : undefined;
  if (taskKey === undefined || gatewayId === null) return { place: null, dismiss: () => {} };
  return {
    place: { gatewayId, taskKey },
    dismiss: () => setOffered((all) => [...all, taskKey]),
  };
}
