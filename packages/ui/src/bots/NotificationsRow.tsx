// A bot's Notifications switch (docs/design/notifications.md, sections 5 and 6): on for every bot,
// kept on this device. Shown only where the host shows system notifications (the desktop app).
// The system's answer, when it has them off for Clawtrate, is a mark beside the name and words
// behind the "i", here and beside quiet hours. Quiet hours (section 7), in Settings › Conversation,
// and a task's own setting (section 8), in the Work pane's Details, are shown only there too.

import {
  MAX_TASK_NOTIFY_CHOICES,
  type Bot,
  type NotificationsSnapshot,
  type NotifyTask,
  type QuietHours,
  type TaskNotify,
} from "@clawtrate/core";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  clockText,
  DEVICE_NOTIFY_LINE,
  DEVICE_NOTIFY_NOTE,
  listenTaskSaves,
  NOT_KEPT,
  notificationsDeviceAnnouncement,
  notificationsDeviceLabel,
  notificationsNote,
  notificationsOffLine,
  parseClockText,
  pendingTaskChoice,
  QUIET_HOURS_NOTE,
  saveTaskChoice,
  TASK_CHOICES_FULL,
  taskIdentity,
  taskNotifyChoice,
  TASK_NOTIFY_NOTE,
  useNotificationsSnapshot,
} from "../notify.ts";
import { Select } from "./parts.tsx";

export function NotificationsSwitch({
  botId,
  snapshot,
  error,
  onToggle,
}: {
  botId: string;
  snapshot: NotificationsSnapshot;
  error: string | null;
  onToggle: (on: boolean) => void;
}) {
  const deviceOff = !snapshot.enabled;
  const on = !snapshot.off.includes(botId);
  const systemOff = !deviceOff && snapshot.system === "off";
  return (
    <>
      {/* One row that carries the card's name: no label above it (rule 14). */}
      <div
        className="facts b-notify b-solo"
        data-testid="bot-notifications"
        data-inactive={deviceOff ? "true" : undefined}
      >
        <div className={deviceOff ? "b-row" : undefined}>
          {deviceOff ? (
            <span className="b-row-main">
              <span className="b-notify-name">
                <span id="bot-notify-label">Notifications</span>
                <InfoTip id="bot-notify-note" about="Notifications" />
              </span>
              <small id="bot-notify-off">{notificationsOffLine(snapshot.platform)}</small>
            </span>
          ) : (
            <span className="b-notify-name">
              <span id="bot-notify-label">Notifications</span>
              {systemOff && <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />}
              <InfoTip id="bot-notify-note" about="Notifications" />
            </span>
          )}
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={on}
            aria-labelledby="bot-notify-label"
            aria-describedby={deviceOff ? "bot-notify-off bot-notify-note" : "bot-notify-note"}
            disabled={deviceOff}
            onClick={() => onToggle(!on)}
          />
        </div>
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
  const [error, setError] = useState<{ botId: string; text: string } | null>(null);
  if (!host || !snapshot) return null;
  return (
    <NotificationsSwitch
      botId={botId}
      snapshot={snapshot}
      error={error?.botId === botId ? error.text : null}
      onToggle={(on) => {
        setError(null);
        void host.setBot(botId, on).then(
          () => announce(on ? `Notifications on for ${name}` : `Notifications off for ${name}`),
          (failure: unknown) =>
            setError({
              botId,
              text: `Couldn't keep this: ${failure instanceof Error ? failure.message : String(failure)}`,
            }),
        );
      }}
    />
  );
}

/**
 * Notifications on this device and quiet hours (F-203, F-368, F-788), in Settings › General, under
 * Notifications. Each change is kept at once; one that isn't kept puts the row back and says so.
 */
export function QuietHoursRow({ announce }: { announce: (text: string) => void }) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState<QuietHours | null>(null);
  const [failed, setFailed] = useState(false);
  // Only the newest change puts the row back or clears what it shows.
  const enabledChanges = useRef(0);
  const changes = useRef(0);
  if (!host || !snapshot) return null;
  const enabled = pendingEnabled ?? snapshot.enabled;
  const quiet = pending ?? snapshot.quiet;
  const deviceLabel = notificationsDeviceLabel(snapshot.platform);
  const saveEnabled = (next: boolean) => {
    const n = ++enabledChanges.current;
    setFailed(false);
    setPendingEnabled(next);
    void host.setEnabled(next).then(
      () => {
        if (n !== enabledChanges.current) return;
        setPendingEnabled(null);
        announce(notificationsDeviceAnnouncement(snapshot.platform, next));
      },
      () => {
        if (n !== enabledChanges.current) return;
        setPendingEnabled(null);
        setFailed(true);
      },
    );
  };
  const save = (next: QuietHours, said?: string) => {
    const n = ++changes.current;
    setFailed(false);
    setPending(next);
    void host.setQuiet(next).then(
      () => {
        if (n !== changes.current) return;
        setPending(null);
        if (said) announce(said);
      },
      () => {
        if (n !== changes.current) return;
        setPending(null);
        setFailed(true);
      },
    );
  };
  const time = (which: "from" | "to", label: string) => (
    <label className="quiet-hours-time">
      <span>{label}</span>
      <input
        className="input"
        type="time"
        value={clockText(quiet[which])}
        disabled={!enabled}
        data-testid={`quiet-hours-${which}`}
        onChange={(event) => {
          const next = parseClockText(event.target.value);
          if (next && clockText(next) !== clockText(quiet[which]))
            save({ ...quiet, [which]: next });
        }}
      />
    </label>
  );
  return (
    <>
      <h4 className="b-group">Notifications</h4>
      <div className="facts settings-card" data-testid="quiet-hours">
        <div className="b-row" data-testid="device-notifications">
          <span className="b-row-main">
            <span className="b-notify-name">
              <span id="device-notify-label">{deviceLabel}</span>
              {enabled && snapshot.system === "off" && (
                <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />
              )}
              <InfoTip id="device-notify-note" about={deviceLabel} />
            </span>
            <small>{DEVICE_NOTIFY_LINE}</small>
          </span>
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={enabled}
            aria-labelledby="device-notify-label"
            aria-describedby="device-notify-note"
            data-testid="device-notify-switch"
            onClick={() => saveEnabled(!enabled)}
          />
        </div>
        <InfoCard id="device-notify-note">
          {notificationsNote({ ...snapshot, enabled }, DEVICE_NOTIFY_NOTE)}
        </InfoCard>
        <div className="b-row" data-inactive={enabled ? undefined : "true"}>
          <span className="b-row-main">
            <span className="b-notify-name">
              <span id="quiet-hours-label">Quiet hours</span>
              <InfoTip id="quiet-hours-note" about="Quiet hours" />
            </span>
            <small>
              {enabled
                ? "No notifications on this device between two times."
                : notificationsOffLine(snapshot.platform)}
            </small>
          </span>
          <button
            type="button"
            className="b-switch"
            role="switch"
            aria-checked={quiet.on}
            aria-labelledby="quiet-hours-label"
            aria-describedby="quiet-hours-note"
            disabled={!enabled}
            data-testid="quiet-hours-switch"
            onClick={() =>
              save({ ...quiet, on: !quiet.on }, quiet.on ? "Quiet hours off" : "Quiet hours on")
            }
          />
        </div>
        <InfoCard id="quiet-hours-note">
          {notificationsNote({ ...snapshot, enabled }, QUIET_HOURS_NOTE)}
        </InfoCard>
        {quiet.on && (
          <div
            className="quiet-hours-times"
            data-inactive={enabled ? undefined : "true"}
            role="group"
            aria-labelledby="quiet-hours-label"
          >
            {time("from", "From")}
            {time("to", "To")}
          </div>
        )}
      </div>
      {failed && (
        <div className="form-error" role="alert">
          {NOT_KEPT}
        </div>
      )}
    </>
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
  // Drawn again as saves start and end. A save's end is said only while its task is shown here:
  // one that ends while another task or gateway is shown says nothing there.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (!host) return;
    return listenTaskSaves(host, (end) => {
      redraw();
      if (end === null || end.task !== shown) return;
      if (end.refused !== null) setError({ task: end.task, text: end.refused });
      else
        announce(
          end.choice === "bot"
            ? `Notifications as ${bot.name}'s own for this task`
            : `Notifications ${end.choice} for this task`,
          end.task,
        );
    });
  }, [host, shown, announce, bot.name]);
  if (!host || !snapshot) return null;
  const deviceOff = !snapshot.enabled;
  const saved = target ? taskNotifyChoice(snapshot, target) : "bot";
  const choice = (target && pendingTaskChoice(host, target)) ?? saved;
  const botWord = `${bot.name}'s own (${snapshot.off.includes(bot.id) ? "Off" : "On"})`;
  const choose = (target: NotifyTask, next: TaskNotify) => {
    setError(null);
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
  return (
    <>
      <h3 className="b-tabgroup work-group">
        Notifications
        <InfoTip id="task-notify-info" about="this task's notifications" />
      </h3>
      <InfoCard id="task-notify-info">{TASK_NOTIFY_NOTE}</InfoCard>
      <div
        className="b-pair"
        data-testid="task-notifications"
        data-inactive={deviceOff ? "true" : undefined}
      >
        <Select
          label="Notifications"
          value={choice}
          choices={[
            { value: "bot", label: botWord },
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          disabled={target === null || deviceOff}
          testId="task-notify-select"
          labelShown={false}
          onChoose={(value) => {
            if (target) choose(target, value as TaskNotify);
          }}
        />
      </div>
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
