// A bot's Notifications switch (docs/design/notifications.md, sections 5 and 6): on for every bot,
// kept on this device. Shown only where the host shows system notifications (the desktop app).
// The system's warning, when it has them off for Clawtrate, couldn't show one or can't show any, and
// Turn on where the system has a page for it, appear here and in Settings › Notifications
// (`settings/NotificationsPage.tsx`). A task's own setting (section 8), in the Work pane's Details,
// is shown only there too.

import {
  MAX_TASK_NOTIFY_CHOICES,
  OFF_FOR_A_WHILE,
  offUntil,
  type Bot,
  type ClockTime,
  type NotificationsSnapshot,
  type NotifyTask,
  type OffFor,
  type TaskNotify,
} from "@clawtrate/core";
import { useLayoutEffect, useReducer, useRef, useState, type RefObject } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  botNotificationKey,
  botNotifyOff,
  botOffUntil,
  deviceNotifyOff,
  listenChoiceKept,
  listenTaskSaves,
  notificationsNote,
  notificationsOffLine,
  offUntilAnnouncement,
  pendingTaskChoice,
  saveTaskChoice,
  systemWarns,
  TASK_CHOICES_FULL,
  taskIdentity,
  taskNotifyChoice,
  taskOffUntil,
  TASK_NOTIFY_NOTE,
  useBotNotificationSaves,
  useNotificationsSnapshot,
  type TaskChoice,
} from "../notify.ts";
import {
  OffForAWhile,
  OffUntilTime,
  offForRows,
  useKeyboardBack,
  useUntilField,
  type UntilField,
} from "./OffForAWhile.tsx";
import { SystemNotifications } from "../SystemNotifications.tsx";
import { Select } from "./parts.tsx";

export function NotificationsSwitch({
  botId,
  snapshot,
  error,
  openSystem,
  onToggle,
  field = null,
  onPause,
  onTime,
  speak,
}: {
  botId: string;
  snapshot: NotificationsSnapshot;
  error: string | null;
  openSystem?: (() => Promise<boolean>) | undefined;
  onToggle: (on: boolean) => void;
  /** The time field, while "Until…" has it open. */
  field?: UntilField | null;
  onPause: (offFor: OffFor, timed: boolean) => void;
  onTime: (time: ClockTime) => Promise<void>;
  speak: (until: number) => void;
}) {
  const toggle = useRef<HTMLButtonElement>(null);
  const now = new Date(useMinuteClock());
  const deviceOff = deviceNotifyOff(snapshot);
  const on = !botNotifyOff(snapshot, botId);
  const until = deviceOff ? null : botOffUntil(snapshot, botId);
  // Under the name: why the switch can't be used, or until when it is off.
  const systemWarning = !deviceOff && systemWarns(snapshot.system);
  const line = deviceOff ? (
    notificationsOffLine(snapshot.platform)
  ) : systemWarning ? (
    <>
      {until !== null && `${OFF_FOR_A_WHILE.off(until, now, snapshot.clock)} `}
      <SystemNotifications snapshot={snapshot} open={openSystem} />
    </>
  ) : until === null ? null : (
    OFF_FOR_A_WHILE.off(until, now, snapshot.clock)
  );
  return (
    <>
      {/* One row that carries the card's name: no label above it (rule 14). */}
      <div
        className="facts b-notify b-solo"
        data-testid="bot-notifications"
        data-inactive={deviceOff ? "true" : undefined}
      >
        <div className={line === null ? undefined : "b-row"}>
          {line !== null ? (
            <span className="b-row-main">
              <span className="b-notify-name">
                <span id="bot-notify-label">Notifications</span>
                {systemWarning && (
                  <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />
                )}
                <InfoTip id="bot-notify-note" about="Notifications" />
              </span>
              <small id="bot-notify-off">{line}</small>
            </span>
          ) : (
            <span className="b-notify-name">
              <span id="bot-notify-label">Notifications</span>
              {systemWarning && (
                <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />
              )}
              <InfoTip id="bot-notify-note" about="Notifications" />
            </span>
          )}
          {!on && !deviceOff && (
            <OffForAWhile
              name="Notifications"
              quiet={snapshot.quiet}
              clock={snapshot.clock}
              toggle={toggle}
              onChoose={onPause}
            />
          )}
          <button
            ref={toggle}
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={on}
            aria-labelledby="bot-notify-label"
            aria-describedby={
              line !== null && !systemWarning ? "bot-notify-off bot-notify-note" : "bot-notify-note"
            }
            disabled={deviceOff}
            onClick={() => onToggle(!on)}
          />
        </div>
        {until !== null && field && (
          <OffUntilTime
            name="Notifications"
            until={until}
            quiet={snapshot.quiet}
            field={field}
            control={toggle}
            onSet={onTime}
            speak={speak}
          />
        )}
      </div>
      <InfoCard id="bot-notify-note">{notificationsNote(snapshot)}</InfoCard>
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function NotificationsRow({
  botId,
  name,
  announce,
}: {
  botId: string;
  name: string;
  announce: (text: string) => void;
}) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const key = botNotificationKey(useClawtrateState(), botId);
  const field = useUntilField((whose) =>
    whose === key ? snapshot && botOffUntil(snapshot, botId) : undefined,
  );
  const { errors, save } = useBotNotificationSaves(host, field.refused);
  if (!host || !snapshot || snapshot.unread) return null;
  const speak = (until: number) =>
    announce(offUntilAnnouncement(`for ${name}`, until, snapshot.clock));
  const pause = (offFor: OffFor) => save(key, host.setOffFor({ botId }, offFor));
  return (
    <NotificationsSwitch
      botId={botId}
      snapshot={snapshot}
      openSystem={host.openSystem}
      error={errors.get(key) ?? null}
      field={field.isOf(key) ? field : null}
      onPause={(offFor, timed) => {
        if (timed) field.open(key);
        else field.close();
        void pause(offFor).then((kept) => {
          // With its time field open it is said on leaving that.
          if (!timed && kept) speak(botOffUntil(kept, botId)!);
        });
      }}
      onTime={async (time) => {
        await pause(time);
      }}
      speak={speak}
      onToggle={(on) => {
        field.close();
        void save(key, host.setBot(botId, on)).then((kept) => {
          if (kept) announce(on ? `Notifications on for ${name}` : `Notifications off for ${name}`);
        });
      }}
    />
  );
}

/**
 * A task's own notification setting (F-367), in the Work pane's Details: its bot's own (shown
 * with what it is now), On or Off. Drawn and offered only for a task read from the gateway
 * connected now whose ids the host keeps a setting for; otherwise shown with the bot's own and
 * not offered.
 */
export function TaskNotificationsRow({
  bot,
  target,
  announce,
}: {
  bot: Bot;
  target: NotifyTask | null;
  announce: (text: string, task: string) => void;
}) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const shown = target && taskIdentity(target);
  // A refusal belongs to the task, session and gateway it was made for, and goes when another
  // is shown.
  const [error, setError] = useState<{ task: string; text: string } | null>(null);
  if (error !== null && error.task !== shown) setError(null);
  const now = new Date(useMinuteClock());
  const field = useUntilField((whose) =>
    whose === shown ? snapshot && taskOffUntil(snapshot, whose) : undefined,
  );
  const { refused } = field;
  const clock = snapshot?.clock;
  // Drawn again as saves start and end. A save's end is said only while its task is shown here:
  // one that ends while another task or gateway is shown says nothing there.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (!host) return;
    return listenTaskSaves(host, (end) => {
      redraw();
      if (end === null || end.task !== shown) return;
      if (end.refused !== null) {
        refused(end.task);
        setError({ task: end.task, text: end.refused });
      } else if (typeof end.choice === "object") {
        // With its time field open it is said on leaving that.
        const until = end.kept ? taskOffUntil(end.kept, end.task) : null;
        if (!end.choice.timed && until !== null)
          announce(offUntilAnnouncement("for this task", until, clock), end.task);
      } else
        announce(
          end.choice === "bot"
            ? `Notifications as ${bot.name}'s own for this task`
            : `Notifications ${end.choice} for this task`,
          end.task,
        );
    });
  }, [host, shown, announce, bot.name, refused, clock]);
  useLayoutEffect(
    () =>
      host && listenChoiceKept(host, (id) => setError((was) => (was?.task === id ? null : was))),
    [host],
  );
  const select = useRef<HTMLDivElement>(null);
  if (!host || !snapshot || snapshot.unread) return null;
  const deviceOff = deviceNotifyOff(snapshot);
  const saved = target ? taskNotifyChoice(snapshot, target) : "bot";
  const pending = target && pendingTaskChoice(host, target);
  const until =
    typeof pending === "string"
      ? null
      : pending
        ? offUntil(pending.offFor, now, snapshot.quiet)
        : shown
          ? taskOffUntil(snapshot, shown)
          : null;
  const choice = until !== null ? null : ((pending as TaskNotify | null) ?? saved);
  const botUntil = botOffUntil(snapshot, bot.id);
  const botIs =
    botUntil !== null
      ? OFF_FOR_A_WHILE.off(botUntil, now, clock)
      : snapshot.off.includes(bot.id)
        ? "Off"
        : "On";
  const choose = (target: NotifyTask, next: TaskChoice) => {
    setError(null);
    if (typeof next === "object") {
      saveTaskChoice(host, target, next);
      return;
    }
    field.close();
    // Compared with what the row shows: a choice back to the saved one while another is still
    // being kept is sent too, and the host keeps it after that one.
    if (next === choice) return;
    // At the bound a new choice is refused, and no earlier one is dropped to make room.
    if (saved === "bot" && next !== "bot" && snapshot.tasks.length >= MAX_TASK_NOTIFY_CHOICES) {
      setError({ task: taskIdentity(target), text: TASK_CHOICES_FULL });
      return;
    }
    saveTaskChoice(host, target, next);
  };
  const rows = offForRows(now, snapshot.quiet, clock, (offFor, timed) => {
    if (!target) return;
    if (timed) field.open(taskIdentity(target));
    else field.close();
    choose(target, { offFor, timed });
  });
  return (
    <>
      <h3 className="b-tabgroup work-group">
        Notifications
        <InfoTip id="task-notify-info" about="this task's notifications" />
      </h3>
      <InfoCard id="task-notify-info">{TASK_NOTIFY_NOTE}</InfoCard>
      <div
        ref={select}
        className="b-pair"
        data-testid="task-notifications"
        data-inactive={deviceOff ? "true" : undefined}
      >
        <Select
          label="Notifications"
          value={choice ?? ""}
          {...(until !== null && { none: OFF_FOR_A_WHILE.off(until, now, clock) })}
          choices={[
            { value: "bot", label: `${bot.name}'s own (${botIs})` },
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          section={{ line: OFF_FOR_A_WHILE.title, choices: [], rows }}
          disabled={target === null || deviceOff}
          testId="task-notify-select"
          labelShown={false}
          onChoose={(value) => {
            if (target) choose(target, value as TaskNotify);
          }}
        />
      </div>
      {target && until !== null && !deviceOff && (
        <>
          {field.isOf(shown) && (
            <OffUntilTime
              name="Notifications for this task"
              until={until}
              quiet={snapshot.quiet}
              field={field}
              control={select}
              onSet={(time) => {
                choose(target, { offFor: time, timed: true });
                return Promise.resolve();
              }}
              speak={(until) =>
                announce(offUntilAnnouncement("for this task", until, clock), taskIdentity(target))
              }
            />
          )}
          <TurnOnNow
            select={select}
            onPress={() => {
              // As its bot's again where that is on, else by a setting of its own.
              const followed = saved === "bot" && !botNotifyOff(snapshot, bot.id);
              choose(target, followed ? "bot" : "on");
            }}
          />
        </>
      )}
      {error?.task === shown ? (
        <p className="b-hint" data-tone="danger" data-testid="task-notify-line" role="alert">
          {error.text}
        </p>
      ) : (
        deviceOff && (
          <p className="b-hint" data-testid="task-notify-off">
            {notificationsOffLine(snapshot.platform)}
          </p>
        )
      )}
    </>
  );
}

/** Ends a task's own off for a while with one press; the keyboard goes to its setting. */
function TurnOnNow({
  select,
  onPress,
}: {
  select: RefObject<HTMLElement | null>;
  onPress: () => void;
}) {
  const part = useRef<HTMLButtonElement>(null);
  useKeyboardBack(part, select);
  return (
    <button
      ref={part}
      type="button"
      className="button task-notify-on"
      data-testid="task-notify-turn-on"
      onClick={onPress}
    >
      {OFF_FOR_A_WHILE.turnOn}
    </button>
  );
}
