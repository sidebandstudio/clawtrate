// Settings › Notifications: this device's switch and quiet hours, each bot's own switch, and where
// the iPhone keeps its own. Every switch is the one the host keeps on this device; the page only
// shows and changes it. Shown only where the host shows system notifications (the desktop app).

import {
  gatewayBotHidden,
  type Bot,
  type ConnectionState,
  type PairedDevicesRead,
  type QuietHours,
} from "@clawtrate/core";
import { Fragment, useEffect, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { MoonIcon, PhoneIcon, WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  clockText,
  DEVICE_NOTIFY_LINE,
  DEVICE_NOTIFY_NOTE,
  NOT_KEPT,
  notificationsDeviceAnnouncement,
  notificationsDeviceHeading,
  notificationsDeviceLabel,
  notificationsNote,
  notificationsOffLine,
  parseClockText,
  QUIET_HOURS_NOTE,
  useNotificationsSnapshot,
} from "../notify.ts";
import {
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "./parts.tsx";
import "./NotificationsPage.css";

/** A bell, drawn as the app's icons are (icons.tsx): a 16px grid and a 1.6px round stroke. */
function BellIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="icon"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.75a4 4 0 0 1 8 0c0 2.75 1 4 1.75 4.75H2.25C3 10.75 4 9.5 4 6.75Z" />
      <path d="M6.5 13.75a1.6 1.6 0 0 0 3 0" />
    </svg>
  );
}

/** The words of this page that no other screen says. */
export const NOTIFICATIONS_PAGE_WORDS = {
  bots: "Bots",
  quietLine: "Pause notifications during these hours.",
  until: "Until",
  iphone: "Your iPhone",
  iphoneRow: "Phone notifications",
  iphoneLine: "Set on the iPhone, in Clawtrate's Settings.",
} as const;

/**
 * Whether the engine in use has a device paired besides this app's own, as its paired devices list
 * says, read each time the page opens or the connection changes. Null while it isn't known: not an
 * engine, not allowed to read the list, an older engine, or no answer yet.
 */
function usePairedDevice(connection: ConnectionState): boolean | null {
  const bridge = useBridge();
  const asks =
    connection.engine === true && connection.status === "connected" && connection.canManage;
  const bound = asks ? `${connection.gatewayId}:${connection.hello}` : null;
  const [read, setRead] = useState<{ bound: string; paired: boolean } | null>(null);
  useEffect(() => {
    if (bound === null) return;
    let live = true;
    bridge.invoke({ type: "pairedDevices" }).then(
      (answer: PairedDevicesRead) => {
        if (!live || answer.kind !== "listed") return;
        setRead({ bound, paired: answer.devices.some((device) => device.id !== answer.self) });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, bound]);
  return read !== null && read.bound === bound ? read.paired : null;
}

export function NotificationsPage({
  bots,
  connection,
  announce,
}: {
  bots: readonly Bot[];
  connection: ConnectionState;
  announce: (text: string) => void;
}) {
  const host = useBridge().notifications;
  const snapshot = useNotificationsSnapshot(host);
  const showGatewayBot = useClawtrateState().showGatewayBot === true;
  const paired = usePairedDevice(connection);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState<QuietHours | null>(null);
  const [failed, setFailed] = useState(false);
  const [botError, setBotError] = useState<{ botId: string; text: string } | null>(null);
  // Only the newest change puts a row back or clears what it shows.
  const enabledChanges = useRef(0);
  const changes = useRef(0);
  if (!host || !snapshot) return null;
  // The gateway's own bot stays out of this list as out of every other (F-562).
  const listed = bots.filter((bot) => !gatewayBotHidden(bot, bots, showGatewayBot));
  const enabled = pendingEnabled ?? snapshot.enabled;
  const quiet = pending ?? snapshot.quiet;
  const deviceLabel = notificationsDeviceLabel(snapshot.platform);
  const offLine = notificationsOffLine(snapshot.platform);
  const systemOff = enabled && snapshot.system === "off";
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
  const saveBot = (bot: Bot, on: boolean) => {
    setBotError(null);
    void host.setBot(bot.id, on).then(
      () => announce(on ? `Notifications on for ${bot.name}` : `Notifications off for ${bot.name}`),
      (failure: unknown) =>
        setBotError({
          botId: bot.id,
          text: `Couldn't keep this for ${bot.name}: ${failure instanceof Error ? failure.message : String(failure)}`,
        }),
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
    <div
      className="notifications-page"
      data-testid="notifications-page"
      data-off={enabled ? undefined : ""}
    >
      <SettingsPage>
        <SettingsGroup heading={notificationsDeviceHeading(snapshot.platform)}>
          <SettingsCard testId="quiet-hours">
            {/* The switches here are described by their "i" alone, as before the page. */}
            <SettingsRow
              icon={<BellIcon />}
              title={<span id="device-notify-label">{deviceLabel}</span>}
              info={
                <>
                  {systemOff && (
                    <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />
                  )}
                  <InfoTip id="device-notify-note" about={deviceLabel} />
                </>
              }
              line={DEVICE_NOTIFY_LINE}
              testId="device-notifications"
            >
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
            </SettingsRow>
            <InfoCard id="device-notify-note">
              {notificationsNote({ ...snapshot, enabled }, DEVICE_NOTIFY_NOTE)}
            </InfoCard>
            <SettingsRow
              icon={<MoonIcon />}
              title={<span id="quiet-hours-label">Quiet hours</span>}
              info={<InfoTip id="quiet-hours-note" about="Quiet hours" />}
              line={
                <span id="quiet-hours-line">
                  {enabled ? NOTIFICATIONS_PAGE_WORDS.quietLine : offLine}
                </span>
              }
            >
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
            </SettingsRow>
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
                {time("to", NOTIFICATIONS_PAGE_WORDS.until)}
              </div>
            )}
          </SettingsCard>
          {failed && (
            <div className="form-error" role="alert">
              {NOT_KEPT}
            </div>
          )}
        </SettingsGroup>
        {listed.length > 0 && (
          <SettingsGroup heading={NOTIFICATIONS_PAGE_WORDS.bots}>
            <SettingsCard testId="notify-bots">
              {listed.map((bot) => (
                <Fragment key={bot.id}>
                  <SettingsSwitchRow
                    icon={<Avatar bot={bot} />}
                    title={bot.name}
                    testId="notify-bot-switch"
                    on={!snapshot.off.includes(bot.id)}
                    disabled={!enabled}
                    // Off on this device: quiet hours' line says so, once for the page.
                    describedBy={enabled ? undefined : "quiet-hours-line"}
                    onToggle={() => saveBot(bot, snapshot.off.includes(bot.id))}
                  />
                  {botError?.botId === bot.id && (
                    <p className="b-field-error" role="alert">
                      {botError.text}
                    </p>
                  )}
                </Fragment>
              ))}
            </SettingsCard>
          </SettingsGroup>
        )}
        {paired === true && (
          <SettingsGroup heading={NOTIFICATIONS_PAGE_WORDS.iphone}>
            <SettingsCard testId="notify-iphone">
              <SettingsRow
                icon={<PhoneIcon />}
                title={NOTIFICATIONS_PAGE_WORDS.iphoneRow}
                line={NOTIFICATIONS_PAGE_WORDS.iphoneLine}
              />
            </SettingsCard>
          </SettingsGroup>
        )}
      </SettingsPage>
    </div>
  );
}
