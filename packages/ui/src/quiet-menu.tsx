// A bot or a chat with its notifications off, in the sidebar (#7234): its crossed bell with until
// when, and "Notifications" in its menu. What is kept is the host's, as in Settings and in a task's
// Details (`OffForAWhile.tsx`).

import {
  endWords,
  OFF_FOR_A_WHILE,
  offUntil,
  untilFirst,
  type Bot,
  type BotHome,
  type ClockStyle,
  type ClockTime,
  type ConnectionState,
  type NotificationsSnapshot,
  type OffFor,
  type QuietHours,
  type ReadStamp,
  type Task,
} from "@clawtrate/core";
import { useState } from "react";
import { offForRows } from "./bots/OffForAWhile.tsx";
import { useBridge } from "./bridge.tsx";
import { useMinuteClock } from "./cards/context.tsx";
import { BellIcon, BellOffIcon } from "./icons.tsx";
import type { MenuEntry } from "./Menu.tsx";
import {
  botNotifyOff,
  botOffUntil,
  botRefusal,
  clockText,
  deviceNotifyOff,
  notificationsOffLine,
  offUntilAnnouncement,
  parseClockText,
  taskIdentity,
  taskNotifyChoice,
  taskNotifyTarget,
  taskOffUntil,
  taskRefusal,
  useNotificationsSnapshot,
} from "./notify.ts";
import type { DialogSpec } from "./RailActions.tsx";
import "./quiet-menu.css";

export const QUIET_WORDS = {
  item: "Notifications",
  ofBot: (bot: string) => `Notifications from ${bot}`,
  ofTask: (task: string) => `Notifications for ${task}`,
  /** Off with no end, beside the choices that have one. */
  forGood: "Until I turn them on",
  off: "Notifications off",
  offUntil: (end: string) => `Notifications off until ${end}`,
  noTime: "Choose a time.",
} as const;

/** Its words inside a row's name, after others. */
export const spokenQuiet = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/** Off until a moment, or until somebody turns it on (null). */
type Quiet = { until: number | null };

/** A bot's own; null while it is on. Another computer's bots are the host's to tell (`elsewhere`). */
function quietBot(
  snapshot: NotificationsSnapshot,
  id: string,
  home: BotHome | undefined,
): Quiet | null {
  if (home && !home.current)
    return snapshot.elsewhere?.find((each) => each.homeId === home.id && each.id === id) ?? null;
  return botNotifyOff(snapshot, id) ? { until: botOffUntil(snapshot, id) } : null;
}

/** A task's own, on the engine `gatewayId`; null while it is on or as its bot's. */
function quietTask(
  snapshot: NotificationsSnapshot,
  { key: taskKey, sessionId }: Task,
  gatewayId: string | null | undefined,
): Quiet | null {
  if (!gatewayId || !sessionId) return null;
  const task = { gatewayId, taskKey, sessionId };
  const until = taskOffUntil(snapshot, taskIdentity(task));
  return until !== null || taskNotifyChoice(snapshot, task) === "off" ? { until } : null;
}

/**
 * What the sidebar says and offers of notifications. Nothing where the host has none. `task` is a
 * chat of the bot's; without it, everything is the bot's own.
 */
export function useQuiet({
  now,
  connection,
  tasksRead,
  announce,
  refuse,
}: {
  now: number;
  connection: ConnectionState;
  tasksRead: ReadStamp | null | undefined;
  announce: (text: string) => void;
  /** A choice the host didn't keep. */
  refuse: (text: string) => void;
}) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const at = new Date(now);

  /** What its crossed bell says; null while it has none. */
  const words = (bot: Bot, home?: BotHome, task?: Task): string | null => {
    const away = home && !home.current;
    const quiet =
      snapshot &&
      (task
        ? quietTask(snapshot, task, away ? home.gatewayId : connection.gatewayId)
        : quietBot(snapshot, bot.id, home));
    if (!quiet) return null;
    return quiet.until === null
      ? QUIET_WORDS.off
      : QUIET_WORDS.offUntil(endWords(quiet.until, at, snapshot.clock));
  };

  /** Why a bot or a chat in the computer on screen is quiet, as its menu says it; null while it isn't. */
  const line = (bot: Bot, task?: Task): string | null => {
    if (!snapshot) return null;
    const said = ({ until }: Quiet) =>
      until === null ? "Off" : OFF_FOR_A_WHILE.off(until, at, snapshot.clock);
    const ofBot = quietBot(snapshot, bot.id, undefined);
    if (!task) return ofBot && said(ofBot);
    const own = quietTask(snapshot, task, connection.gatewayId);
    if (own) return said(own);
    const target = taskNotifyTarget(task, tasksRead ?? null, connection);
    const follows = !target || taskNotifyChoice(snapshot, target) === "bot";
    return ofBot && follows ? `${bot.name}'s own (${said(ofBot)})` : null;
  };

  /** "Notifications" in its menu, which `open`s the choices. */
  const item = (bot: Bot, open: () => void, task?: Task): MenuEntry[] => {
    if (!snapshot) return [];
    const deviceOff = deviceNotifyOff(snapshot);
    const unsent = task !== undefined && !task.sessionId;
    const quiet = line(bot, task);
    const note = deviceOff
      ? notificationsOffLine(snapshot.platform)
      : unsent
        ? "Send a message first."
        : quiet;
    const kept = !task || taskNotifyTarget(task, tasksRead ?? null, connection) !== null;
    return [
      {
        kind: "item",
        label: QUIET_WORDS.item,
        icon: quiet === null ? <BellIcon /> : <BellOffIcon />,
        ...(note !== null && { note }),
        ...((deviceOff || !kept) && { disabled: true }),
        onSelect: open,
      },
    ];
  };

  /**
   * The choices, in the menu's place. `name` is what is said of the change, `close` closes the menu
   * and `ask` opens a dialog in its place.
   */
  const choices = (
    bot: Bot,
    { name, close, ask }: { name: string; close: () => void; ask: (spec: UntilDialog) => void },
    task?: Task,
  ): MenuEntry[] => {
    if (!host || !snapshot) return [];
    const { quiet: hours, clock } = snapshot;
    const target = task && taskNotifyTarget(task, tasksRead ?? null, connection);
    const refusal = (failure: unknown) =>
      target ? taskRefusal(failure) : botRefusal(failure, bot.name);
    /** Off until an end, kept and said; rejects with the words to show. */
    const pause = async (offFor: OffFor) => {
      try {
        const kept = await host.setOffFor(target ? { task: target } : { botId: bot.id }, offFor);
        const until = target ? taskOffUntil(kept, taskIdentity(target)) : botOffUntil(kept, bot.id);
        if (until !== null) announce(offUntilAnnouncement(`for ${name}`, until, kept.clock));
      } catch (failure) {
        throw new Error(refusal(failure), { cause: failure });
      }
    };
    const turn = (on: boolean) => {
      close();
      // As its bot's again where that is on, unless it was on by itself before.
      const back =
        target && (taskNotifyChoice(snapshot, target) === "on" || botNotifyOff(snapshot, bot.id))
          ? "on"
          : "bot";
      const kept = target ? host.setTask(target, on ? back : "off") : host.setBot(bot.id, on);
      void kept.then(
        () => announce(`Notifications ${on ? "on" : "off"} for ${name}`),
        (failure: unknown) => refuse(refusal(failure)),
      );
    };
    const quiet = line(bot, task);
    const own = task
      ? quietTask(snapshot, task, connection.gatewayId)
      : quietBot(snapshot, bot.id, undefined);
    const rows: MenuEntry[] = [
      { kind: "label", text: task ? QUIET_WORDS.ofTask("this task") : QUIET_WORDS.ofBot(bot.name) },
      ...(quiet === null
        ? []
        : ([
            { kind: "line", text: quiet },
            { kind: "item", label: OFF_FOR_A_WHILE.turnOn, onSelect: () => turn(true) },
            { kind: "rule" },
          ] satisfies MenuEntry[])),
      ...offForRows(at, hours, clock, (offFor, timed) => {
        if (timed) return ask(untilDialog(bot, name, hours, clock, pause));
        close();
        void pause(offFor).catch((failure: Error) => refuse(failure.message));
      }).map(({ label, note, onSelect }): MenuEntry => ({
        kind: "item",
        label,
        ...(note !== undefined && { note }),
        onSelect,
      })),
      ...(own?.until === null
        ? []
        : ([
            { kind: "item", label: QUIET_WORDS.forGood, onSelect: () => turn(false) },
          ] satisfies MenuEntry[])),
    ];
    // The connection dropped while they were open: which task it is can't be told now.
    return target === null
      ? rows.map((row) => (row.kind === "item" ? { ...row, disabled: true } : row))
      : rows;
  };
  return { words, item, choices };
}

type UntilDialog = Omit<DialogSpec, "returnTo">;

/** "Until…": the time is kept once it is confirmed, and not before. */
function untilDialog(
  bot: Bot,
  name: string,
  quiet: QuietHours,
  clock: ClockStyle | undefined,
  pause: (time: ClockTime) => Promise<void>,
): UntilDialog {
  const first = untilFirst(new Date());
  let time: ClockTime | null = first;
  return {
    botId: bot.id,
    title: `Turn off notifications for ${name}`,
    body: (
      <UntilField first={first} quiet={quiet} clock={clock} onChange={(next) => (time = next)} />
    ),
    confirm: { label: "Turn off" },
    onConfirm: async () => {
      if (time === null) throw new Error(QUIET_WORDS.noTime);
      await pause(time);
    },
  };
}

function UntilField({
  first,
  quiet,
  clock,
  onChange,
}: {
  first: ClockTime;
  quiet: QuietHours;
  clock: ClockStyle | undefined;
  onChange: (time: ClockTime | null) => void;
}) {
  const [text, setText] = useState(clockText(first));
  const time = parseClockText(text);
  const now = new Date(useMinuteClock());
  return (
    <div className="rail-dialog-field">
      <label htmlFor="quiet-until-time">Until</label>
      <input
        id="quiet-until-time"
        type="time"
        value={text}
        aria-describedby="quiet-until"
        data-testid="quiet-until-time"
        onChange={(event) => {
          setText(event.target.value);
          onChange(parseClockText(event.target.value));
        }}
      />
      {/* A time that has passed today is tomorrow's: it says so. */}
      <span id="quiet-until" className="rail-dialog-hint">
        {time ? OFF_FOR_A_WHILE.off(offUntil(time, now, quiet), now, clock) : QUIET_WORDS.noTime}
      </span>
    </div>
  );
}
