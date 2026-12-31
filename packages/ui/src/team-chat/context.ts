// What every row of a bot team's open chat shares (#4322): the chat as it is drawn, its bots, and
// the way to one of its rows.
import type { Bot, OpenChat, TeamEntry } from "@clawtrate/core";
import { createContext, useContext } from "react";
import { useClawtrateSelector } from "../bridge.tsx";
import { botFor } from "../cards/model.ts";

export type TeamChatView = {
  chat: OpenChat;
  entries: readonly TeamEntry[];
  taskKey: string;
  lead: Bot;
  /** The bots the chat began with, the lead first. */
  botIds: readonly string[];
  /** Takes the reader to a row, its name focused; `from`: the row a pill goes back to. */
  goTo: (row: string, from?: string) => void;
  /** Keeps the reader where they are while a row above the end grows or shrinks. */
  holdPlace: () => void;
  /** The row they were just taken to. */
  found: string | null;
};

export const TeamChatContext = createContext<TeamChatView | null>(null);

export function useTeamChat(): TeamChatView {
  const view = useContext(TeamChatContext);
  if (!view) throw new Error("a row of an open chat needs its TeamChatContext");
  return view;
}

/**
 * A bot of the chat by its id. One that was removed keeps the name its team recorded for it, marked
 * as removed; without such a record nothing says its name.
 */
export function useBotOf(): (botId: string) => Bot {
  const bots = useClawtrateSelector((state) => state.bots);
  const teams = useClawtrateSelector((state) => state.botTeams);
  return (botId) => {
    const removed = teams
      ?.flatMap(({ members }) => members)
      .find((member) => member.botId === botId && member.removed !== undefined)?.removed;
    return botFor(bots, botId, removed === undefined ? "A removed bot" : `${removed} (removed)`);
  };
}
