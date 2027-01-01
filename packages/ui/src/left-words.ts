// A draft may be all this window has of a chat deleted elsewhere (#7345). Never decide by a
// missing row in the sidebar. Ask about ids alone on the engine that owns them, without opening
// the chats, and again for words that come back after their composer has gone.
import type { ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { answerKeys, deletedAnswers } from "./cards/unsent-answers.ts";
import { onDraftReturned } from "./Composer.tsx";
import { GONE_WORDS, MADE_CHAT } from "./gone-chat.ts";
import { listsRead } from "./whole-lists.ts";
import { draftKeys, isSecretDraft, wordsNow } from "./kept-drafts.ts";
import type { RailNotice } from "./RailActions.tsx";
import { boxOf, type Place } from "./unsent-message.ts";

const hasMessage = (home: string) => !isSecretDraft(home) && wordsNow(home).trim() !== "";
const holdsWords = (home: string) => hasMessage(home) || deletedAnswers(home).length > 0;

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
            MADE_CHAT.test(home.slice(prefix.length)) &&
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
    const homes = answerKeys(prefix).map((key) => key.slice(0, key.indexOf("|", prefix.length)));
    const saved = [...new Set([...draftKeys(prefix), ...homes])];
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
          text: hasMessage(boxOf(next)) ? GONE_WORDS.left : GONE_WORDS.leftAnswer,
          tone: "info",
          action: {
            label: GONE_WORDS.show,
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
