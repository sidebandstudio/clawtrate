import type { BotTeam, ClawtrateState, Task } from "@clawtrate/core";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { sameShown, screenStamp, shownStamp } from "../stamp.ts";
import { startsChats } from "../whose.ts";

type Shown = Pick<ClawtrateState, "bots" | "connection"> & { botHomeId?: string | undefined };

/** How long an opened chat may stay out of this window's list before the open is refused. */
const LIST_WAIT_MS = 5_000;

/** The chat has the team's lead, route and bots as they are in `team`. */
export const isTeams = (chat: Task["teamChat"], team: BotTeam): boolean =>
  chat?.teamId === team.id &&
  chat.route === team.route &&
  chat.botIds[0] === team.leadBotId &&
  chat.botIds.length === team.members.length &&
  new Set(chat.botIds).size === chat.botIds.length &&
  team.members.every(({ botId }) => chat.botIds.includes(botId));

/**
 * Only the chat that still belongs to the team shown at the press can take its example. A first
 * chat is `unlisted` while the command's answer is ahead of the list the host sends this window.
 */
function matchesChat(
  shown: Shown,
  team: BotTeam,
  now: ClawtrateState,
  starts: boolean,
  example: boolean,
  opened?: { key: string; botId: string },
): boolean | "unlisted" {
  const { connection, bots, botTeams, tasksByBot } = now;
  const current = botTeams?.find((each) => each.id === team.id);
  const lead = bots.find((bot) => bot.id === team.leadBotId);
  if (
    !lead ||
    !current ||
    connection.status !== "connected" ||
    connection.saved ||
    connection.gatewayId === null ||
    !connection.botTeams ||
    !connection.canOperate ||
    (shown.connection.canManage && !connection.canManage) ||
    !sameShown(shown.connection, connection) ||
    shown.connection.deviceId !== connection.deviceId ||
    shown.botHomeId !== now.botHomeId ||
    (starts && !startsChats(connection, lead)) ||
    current.revision !== team.revision ||
    current.name !== team.name ||
    current.goal !== team.goal ||
    current.leadBotId !== lead.id ||
    current.route !== team.route ||
    current.example !== team.example ||
    current.members.length !== team.members.length ||
    !team.members.every(({ botId, role, removed, unreachable }) => {
      const member = current.members.find((each) => each.botId === botId);
      const before = shown.bots.find((bot) => bot.id === botId);
      const after = bots.find((bot) => bot.id === botId);
      return (
        member &&
        member.role === role &&
        member.removed === removed &&
        member.unreachable === unreachable &&
        // A bot remade under the same id is another one.
        before?.createdAt === after?.createdAt &&
        before?.worksOn === after?.worksOn
      );
    })
  )
    return false;

  // A first open can add a key. An existing chat must keep its own.
  if (opened && (!opened.key || opened.botId !== lead.id)) return false;
  const first = opened !== undefined && team.chatKey === null;
  if (first && current.chatKey === null) return "unlisted";
  if (opened && current.chatKey !== opened.key) return false;
  if ((!opened || team.chatKey !== null) && current.chatKey !== team.chatKey) return false;
  if (current.chatKey === null) return !opened;
  const listed = (tasks?: readonly Task[]) => tasks?.find((each) => each.key === current.chatKey);
  const task = listed(tasksByBot[lead.id]);
  if (!task && first && !Object.values(tasksByBot).some(listed)) return "unlisted";
  return task?.botId === lead.id && !(example && task.cantWrite) && isTeams(task.teamChat, team);
}

/** Both Settings and the previous chat can start the team's first chat. */
export function useOpenTeamChat(
  state: Shown,
  team: BotTeam | null,
  onOpenTask: ((botId: string, key: string, words?: string) => void) | null,
) {
  const bridge = useBridge();
  const [opening, setOpening] = useState(false);
  const pending = useRef<{ stop?: () => void } | null>(null);
  // Leaving this team cancels its navigation, even if the person comes right back.
  const cancelOpen = useCallback(() => {
    if (pending.current === null) return;
    const press = pending.current;
    pending.current = null;
    press.stop?.();
    setOpening(false);
  }, []);
  const canOpen = onOpenTask !== null;
  useLayoutEffect(() => cancelOpen, [cancelOpen, bridge, team?.id, canOpen]);

  const open = async (starts: boolean, words?: string) => {
    if (pending.current || !onOpenTask || !team) return;
    const press: { stop?: () => void } = {};
    pending.current = press;
    setOpening(true);
    try {
      const at = await screenStamp(bridge, shownStamp(state.connection));
      if (pending.current !== press) return;
      const matches = (opened?: { key: string; botId: string }) =>
        matchesChat(state, team, bridge.getState(), starts, words !== undefined, opened);
      const changed = "Check the team and try again.";
      if (!matches()) throw new Error(changed);
      // A change away and back while the command is in flight still ends this press.
      // The list may acquire its first key before the answer, never a different one.
      let listedKey = team.chatKey;
      let invalid = false;
      let wake: (() => void) | undefined;
      const unsubscribe = bridge.subscribe(() => {
        const listed = bridge.getState().botTeams?.find((each) => each.id === team.id);
        listedKey ??= listed?.chatKey ?? null;
        if (
          listedKey !== listed?.chatKey ||
          matches(listedKey ? { key: listedKey, botId: team.leadBotId! } : undefined) === false
        )
          invalid = true;
        wake?.();
      });
      press.stop = () => {
        unsubscribe();
        wake?.();
      };
      const opened = starts
        ? await bridge.invoke({ type: "openBotTeamChat", teamId: team.id, stamp: at })
        : { botId: team.leadBotId!, key: team.chatKey! };
      if (pending.current !== press) return;
      // The time limit only ends the wait. Only the actual team and task can confirm it.
      if (!invalid && matches(opened) === "unlisted") {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, LIST_WAIT_MS);
          wake = () => {
            if (pending.current === press && !invalid && matches(opened) === "unlisted") return;
            clearTimeout(timer);
            resolve();
          };
        });
        if (pending.current !== press) return;
      }
      if (invalid || matches(opened) !== true) throw new Error(changed);
      onOpenTask(opened.botId, opened.key, words);
    } catch (error) {
      if (pending.current === press) throw error;
    } finally {
      if (pending.current === press) cancelOpen();
    }
  };

  return { opening, cancelOpen, open };
}
