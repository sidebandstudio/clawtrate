// A bot team's open chat (#4322) for the conversation that draws it: its rows and who works, from its
// transcript and the reads, and what a screen reader hears as they change.
import {
  type OpenChat,
  type Task,
  type TeamEntry,
  type TeamPart,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { useBotOf } from "./context.ts";
import { useTeamHistory, useTeamRead } from "./reads.ts";
import { teamSaid, type TeamHeard } from "./words.ts";

/** `set`, the same one while it holds the same: what is drawn from it is not drawn again. */
export function useSameSet(set: ReadonlySet<string> | null): ReadonlySet<string> | null {
  const held = useRef(set);
  const same =
    held.current === set ||
    (held.current !== null &&
      set !== null &&
      held.current.size === set.size &&
      [...set].every((each) => held.current!.has(each)));
  if (!same) held.current = set;
  return held.current;
}

/** Null for every other chat, whose transcript is drawn as it is. */
export function useOpenChat(
  task: Task,
  transcript: Transcript,
  announce: (text: string) => void,
): { chat: OpenChat; entries: readonly TeamEntry[] } | null {
  const team = task.teamChat?.route === "open" ? task.teamChat : null;
  const since = transcript.items.find((item) => item.timestamp !== null)?.timestamp ?? null;
  const read = useTeamRead(useBridge(), task.key, team !== null, since);
  const members = useClawtrateSelector((state) =>
    team ? state.botTeams?.find((each) => each.id === team.teamId)?.members : undefined,
  );
  const paused = useMemo(
    () => members?.filter((row) => row.paused).map((row) => row.botId),
    [members],
  );
  const chat = useTeamHistory(transcript, task.botId, team ? read : null, paused);
  const botOf = useBotOf();
  const heard = useRef<TeamHeard | null>(null);
  useEffect(() => {
    // What was there when the chat opened is its history, not news.
    if (chat === null || !read.ready) return;
    const parts = chat.items.flatMap(({ team: part }) => part ?? []);
    const count = (kind: TeamPart["kind"]) => parts.filter((part) => part.kind === kind).length;
    const halted = new Map(
      parts.flatMap((part) =>
        part.kind === "ended" && part.ask.stand?.state === "stopped"
          ? [[part.ask.taskKey, part.ask.botId] as const]
          : [],
      ),
    );
    const stops = {
      stops: count("stopped"),
      stop: parts.findLast((part) => part.kind === "stopped")?.rows ?? [],
    };
    const now: TeamHeard = {
      ...{ atWork: chat.atWork, lastAnswer: chat.lastAnswer, halted },
      ...stops,
      ...{ answers: count("answer"), ends: count("ended") - halted.size },
    };
    const before = heard.current;
    // The chat's own news can come before the read that says nobody works any more: until then it is
    // measured against what the chat held before this work.
    heard.current =
      before !== null && now.atWork !== null
        ? { ...before, ...stops, atWork: now.atWork, halted }
        : now;
    const words = before && teamSaid(before, now, (botId) => botOf(botId).name);
    if (words) announce(words);
  }, [chat, read.ready, announce, botOf]);
  return useMemo(() => chat && { chat, entries: read.entries }, [chat, read.entries]);
}
