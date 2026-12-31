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
import { useLayoutEffect, useState } from "react";
import { offForRows } from "./bots/OffForAWhile.tsx";
import { useBridge } from "./bridge.tsx";
import { useMinuteClock } from "./cards/context.tsx";
import { BellIcon, BellOffIcon } from "./icons.tsx";
import type { MenuEntry } from "./Menu.tsx";
import {
  botNotificationKey,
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
  tellChoiceKept,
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
  /** A time that has passed by the press: nothing is kept, and it says when it would be now. */
  passed: "That time has passed. Choose again.",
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
  if (home && !home.current) {
    const its = snapshot.elsewhere?.filter(
      (each) => each.id === id && (each.homeId === home.id || each.homeId === null),
    );
    // Off for a while goes before its switch, as in the computer on screen.
    return its?.find(({ until }) => until !== null) ?? its?.[0] ?? null;
  }
  return botNotifyOff(snapshot, id) ? { until: botOffUntil(snapshot, id) } : null;
}

/**
 * Until when a bot of the computer `homeId` is off for a while, in what the host then has: that is of
 * the computer on screen by then, `current`, and has the others' under `elsewhere`.
 */
function botOffUntilIn(
  kept: NotificationsSnapshot,
  id: string,
  homeId: string | undefined,
  current: string | undefined,
): number | null {
  const its = kept.elsewhere?.find(
    (each) => each.id === id && each.homeId === homeId && each.until !== null,
  );
  return its?.until ?? (homeId === current ? botOffUntil(kept, id) : null);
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

/** Whether `bot`'s own lasts past the chat's `own`, which follows it again from its end on. */
function outlasts(
  snapshot: NotificationsSnapshot,
  bot: Quiet | null,
  own: Quiet,
  { key: taskKey, sessionId }: Task,
  gatewayId: string | null | undefined,
): bot is Quiet {
  if (bot === null || own.until === null || !gatewayId || !sessionId) return false;
  const task = { gatewayId, taskKey, sessionId };
  if (taskNotifyChoice(snapshot, task) !== "bot") return false;
  return bot.until === null || bot.until > own.until;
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
  const bridge = useBridge();
  const host = bridge.notifications;
  const snapshot = useNotificationsSnapshot(host);
  const at = new Date(now);

  /** What its crossed bell says; null while it has none. */
  const words = (bot: Bot, home?: BotHome, task?: Task): string | null => {
    if (!snapshot) return null;
    const gatewayId = home && !home.current ? home.gatewayId : connection.gatewayId;
    const ofBot = quietBot(snapshot, bot.id, home);
    const own = task && quietTask(snapshot, task, gatewayId);
    // A chat is quiet until the later of the two ends.
    const quiet =
      task && own
        ? outlasts(snapshot, ofBot, own, task, gatewayId)
          ? ofBot
          : own
        : !task && ofBot;
    if (!quiet) return null;
    return quiet.until === null
      ? QUIET_WORDS.off
      : QUIET_WORDS.offUntil(endWords(quiet.until, at, snapshot.clock));
  };

  /** Why a bot or a chat in the computer on screen is quiet, and until when; null while it isn't. */
  const why = (bot: Bot, task?: Task): (Quiet & { bots?: true }) | null => {
    if (!snapshot) return null;
    const ofBot = quietBot(snapshot, bot.id, undefined);
    if (!task) return ofBot;
    const own = quietTask(snapshot, task, connection.gatewayId);
    if (own && !outlasts(snapshot, ofBot, own, task, connection.gatewayId)) return own;
    const target = taskNotifyTarget(task, tasksRead ?? null, connection);
    const follows = own !== null || !target || taskNotifyChoice(snapshot, target) === "bot";
    return ofBot && follows ? { until: ofBot.until, bots: true } : null;
  };
  /** The same as its menu says it. */
  const line = (bot: Bot, task?: Task): string | null => {
    const quiet = why(bot, task);
    if (!quiet) return null;
    const { until, bots } = quiet;
    const said = until === null ? "Off" : OFF_FOR_A_WHILE.off(until, at, snapshot?.clock);
    return bots ? `${bot.name}'s own (${said})` : said;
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
   * The choices, in the menu's place, whose rows stay where they are as an end comes (`inPlace`).
   * `name` is what is said of the change, `close` closes the menu and `ask` opens a dialog in its place.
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
    const keyNow = () =>
      target ? taskIdentity(target) : botNotificationKey(bridge.getState(), bot.id);
    /** Off until an end, kept and said; rejects with the words to show. */
    const pause = async (offFor: OffFor) => {
      const key = keyNow();
      const { botHomeId } = bridge.getState();
      try {
        const kept = await host.setOffFor(target ? { task: target } : { botId: bot.id }, offFor);
        tellChoiceKept(host, key);
        const until = target
          ? taskOffUntil(kept, key)
          : botOffUntilIn(kept, bot.id, botHomeId, bridge.getState().botHomeId);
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
      const key = keyNow();
      const kept = target ? host.setTask(target, on ? back : "off") : host.setBot(bot.id, on);
      void kept.then(
        () => {
          tellChoiceKept(host, key);
          announce(`Notifications ${on ? "on" : "off"} for ${name}`);
        },
        (failure: unknown) => refuse(refusal(failure)),
      );
    };
    const quiet = line(bot, task);
    const morning = offUntil("morning", at, hours);
    const own = task
      ? quietTask(snapshot, task, connection.gatewayId)
      : quietBot(snapshot, bot.id, undefined);
    const rows: MenuEntry[] = [
      { kind: "label", text: task ? QUIET_WORDS.ofTask("this task") : QUIET_WORDS.ofBot(bot.name) },
      ...(quiet === null
        ? []
        : ([
            { kind: "line", text: quiet },
            {
              kind: "item",
              label: OFF_FOR_A_WHILE.turnOn,
              // One that ended, or another in its place, isn't the one it was pressed for.
              about: String(why(bot, task)?.until),
              onSelect: () => turn(true),
            },
            { kind: "rule" },
          ] satisfies MenuEntry[])),
      ...offForRows(at, hours, clock, (offFor, timed) => {
        if (timed) return ask(untilDialog(bot, name, hours, clock, pause));
        close();
        // The morning its row says, though another one is next by the press.
        const until = offFor === "morning" ? morning : null;
        if (until !== null && until <= Date.now()) return refuse(QUIET_WORDS.passed);
        void pause(until === null ? offFor : { until }).catch((failure: Error) =>
          refuse(failure.message),
        );
      }).map(({ label, note, onSelect }): MenuEntry => ({
        kind: "item",
        label,
        ...(note !== undefined && { note, about: String(morning) }),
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

/** "Until…": the end it says is kept once it is confirmed, and not before. */
function untilDialog(
  bot: Bot,
  name: string,
  quiet: QuietHours,
  clock: ClockStyle | undefined,
  pause: (end: { until: number }) => Promise<void>,
): UntilDialog {
  /** The end on screen, null while no time is chosen; and what has it read the clock again. */
  const shown: ShownEnd = { until: null, look: () => {} };
  return {
    botId: bot.id,
    sameBot: (now) => now.createdAt === bot.createdAt && now.botSequence === bot.botSequence,
    title: `Turn off notifications for ${name}`,
    body: <UntilField first={untilFirst(new Date())} quiet={quiet} clock={clock} shown={shown} />,
    confirm: { label: "Turn off" },
    returnOnConfirm: true,
    onConfirm: async () => {
      const { until } = shown;
      if (until === null) throw new Error(QUIET_WORDS.noTime);
      if (until <= Date.now()) {
        shown.look();
        throw new Error(QUIET_WORDS.passed);
      }
      await pause({ until });
    },
  };
}
type ShownEnd = { until: number | null; look: () => void };

function UntilField({
  first,
  quiet,
  clock,
  shown,
}: {
  first: ClockTime;
  quiet: QuietHours;
  clock: ClockStyle | undefined;
  shown: ShownEnd;
}) {
  const [text, setText] = useState(clockText(first));
  const [looked, setLooked] = useState(0);
  const time = parseClockText(text);
  const now = new Date(Math.max(useMinuteClock(), looked));
  const until = time && offUntil(time, now, quiet);
  // As it is on screen: what is confirmed is what was read there.
  useLayoutEffect(() => {
    Object.assign(shown, { until, look: () => setLooked(Date.now()) });
  }, [shown, until]);
  return (
    <div className="rail-dialog-field">
      <label htmlFor="quiet-until-time">Until</label>
      <input
        id="quiet-until-time"
        type="time"
        value={text}
        aria-describedby="quiet-until"
        data-testid="quiet-until-time"
        onChange={(event) => setText(event.target.value)}
      />
      {/* A time that has passed today is tomorrow's: it says so. */}
      <span id="quiet-until" className="rail-dialog-hint">
        {until === null ? QUIET_WORDS.noTime : OFF_FOR_A_WHILE.off(until, now, clock)}
      </span>
    </div>
  );
}
