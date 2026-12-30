// A draft may be all this window has of a chat deleted elsewhere (#7345). Never decide by a
// missing row in the sidebar. Ask about ids alone on the engine that owns them, without opening
// the chats, and again for words that come back after their composer has gone.
import type { ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { onDraftReturned } from "./Composer.tsx";
import { listsRead } from "./whole-lists.ts";
import { draftKeys, isSecretDraft, wordsNow } from "./kept-drafts.ts";
import type { RailNotice } from "./RailActions.tsx";
import { boxOf, type Place } from "./unsent-message.ts";

// Never a stand-in for a chat that hasn't been made yet.
const TASK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const holdsWords = (home: string) => !isSecretDraft(home) && wordsNow(home).trim() !== "";

export function useLeftWords(
  state: ClawtrateState,
  bridge: ClawtrateBridge,
  shown: string | undefined,
) {
  const { gatewayId, target, hello, engine, onlyReads } = state.connection;
  const ready = engine === true && !onlyReads && listsRead(state);
  const on = ready && gatewayId ? JSON.stringify([gatewayId, target, hello]) : null;
  const offered = useRef(new Set<string>());
  const [pending, setPending] = useState<{ on: string; chats: Place[] } | null>(null);
  const [opened, setOpened] = useState<{ on: string; chat: Place } | null>(null);
  useEffect(() => {
    if (!on || !gatewayId) return;
    const prefix = `engine:${gatewayId}|`;
    const stamp = { gatewayId, target, hello };
    let live = true;
    const check = async (homes: string[]) => {
      const keys = homes
        .filter(
          (home) =>
            home.startsWith(prefix) &&
            TASK.test(home.slice(prefix.length)) &&
            !offered.current.has(home) &&
            holdsWords(home),
        )
        .map((home) => home.slice(prefix.length));
      for (let i = 0; live && i < keys.length; i += 100) {
        const batch = keys.slice(i, i + 100);
        const missing = await bridge.invoke({ type: "missingTasks", keys: batch, stamp });
        if (!live || !Array.isArray(missing)) return;
        const found = batch.filter(
          (key) =>
            missing.includes(key) && !offered.current.has(prefix + key) && holdsWords(prefix + key),
        );
        if (found.length)
          setPending((old) => {
            const chats = old?.on === on ? old.chats : [];
            const added = found.filter((key) => !chats.some((chat) => chat.task.key === key));
            return { on, chats: [...chats, ...added.map((key) => ({ gatewayId, task: { key } }))] };
          });
      }
    };
    // Older engines and failed reads leave the drafts alone.
    const ask = (homes: string[]) => void check(homes).catch(() => {});
    const saved = draftKeys(prefix);
    if (saved.length) {
      const listed = new Set(
        Object.values(bridge.getState().tasksByBot).flatMap((tasks) =>
          tasks.map((task) => task.key),
        ),
      );
      ask(saved.filter((home) => !listed.has(home.slice(prefix.length))));
    }
    const stop = onDraftReturned((home) => ask([home]));
    return () => {
      live = false;
      stop();
    };
  }, [bridge, on, gatewayId, target, hello]);

  const open = opened?.on === on ? opened.chat : null;
  const next =
    pending?.on === on
      ? pending.chats.find((chat) => chat.task.key !== shown && holdsWords(boxOf(chat)))
      : undefined;
  const dismiss = () => {
    if (!next || !on) return;
    offered.current.add(boxOf(next));
    setPending((old) => old && { ...old, chats: old.chats.filter((chat) => chat !== next) });
  };
  const notice: RailNotice | null =
    !open && next && on
      ? {
          text: "You have an unsent message in a deleted chat.",
          tone: "info",
          action: {
            label: "Show",
            keeps: true,
            onSelect: () => {
              if (holdsWords(boxOf(next))) setOpened({ on, chat: next });
              dismiss();
            },
          },
        }
      : null;
  return { notice, dismiss, open, close: () => setOpened(null) };
}
