// The chats open on this phone, each kept on its screen when it leaves the engine's lists by no
// press here while it holds anything unsent (#8479), as on the Mac. One with nothing unsent closes.

import type { ClawtrateState } from "@clawtrate/core";
import { useLayoutEffect, useRef } from "react";
import { isHeld, openedHere, type OpenChat } from "../../../packages/ui/src/gone-chat.ts";
import type { Runtime } from "./runtime.ts";
import { holdsUnsent } from "./unsent.ts";

/**
 * `open` gives the chats on the screens, also those under another. `lists` is `state` with the kept
 * chats and their bots still in it: for the screens to find what they show, never for a list.
 */
export function useHeldChats(
  runtime: Pick<Runtime, "drafts" | "attached">,
  state: ClawtrateState,
  open: () => readonly { botId: string; key: string }[],
): { lists: ClawtrateState; held: ReadonlyMap<string, OpenChat> } {
  const chats = useRef(new Map<string, { chat: OpenChat; stays: boolean }>());
  const { gatewayId, connectedAt } = state.connection;
  const held = new Map<string, OpenChat>();
  let lists = state;
  for (const [key, each] of chats.current) {
    const { chat } = each;
    // Decided as it goes: what is sent or emptied after that closes no screen under the person.
    each.stays =
      isHeld(chat, state) &&
      (each.stays || holdsUnsent(runtime, { gatewayId: chat.gatewayId, taskKey: key }));
    if (!each.stays) continue;
    held.set(key, chat);
    const { bot, task } = chat;
    lists = {
      ...lists,
      bots: lists.bots.some(({ id }) => id === bot.id) ? lists.bots : [...lists.bots, bot],
      tasksByBot: {
        ...lists.tasksByBot,
        [bot.id]: [...(lists.tasksByBot[bot.id] ?? []), task],
      },
    };
  }
  useLayoutEffect(() => {
    const shown = open();
    for (const key of chats.current.keys())
      if (!shown.some((each) => each.key === key)) chats.current.delete(key);
    if (gatewayId === null) return;
    for (const { botId, key } of shown) {
      const bot = state.bots.find(({ id }) => id === botId);
      const task = state.tasksByBot[botId]?.find((each) => each.key === key);
      if (!bot || !task) continue;
      const before = chats.current.get(key)?.chat;
      if (!before) openedHere(gatewayId, [key, botId]);
      const read = state.transcripts[key]?.status === "ready" || before?.read === true;
      const chat = { gatewayId, bot, task, listed: true, on: connectedAt, read };
      chats.current.set(key, { chat, stays: false });
    }
  });
  return { lists, held };
}
