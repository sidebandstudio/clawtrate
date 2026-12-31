// Settings › Notifications: this device's switch and quiet hours, each bot's own switch, and where
// the iPhone keeps its own. Every switch is the one the host keeps on this device; the page only
// shows and changes it. Shown only where the host shows system notifications (the desktop app).

import {
  gatewayBotHidden,
  NOTIFICATIONS_UNREAD,
  OFF_FOR_A_WHILE,
  type Bot,
  type ConnectionState,
  type ListedDevice,
  type OffFor,
  type PairedDevicesRead,
  type QuietHours,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SystemNotifications } from "../SystemNotifications.tsx";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useMinuteClock } from "../cards/context.tsx";
import { OffForAWhile, OffUntilTime, useUntilField } from "../bots/OffForAWhile.tsx";
import { BellIcon, MoonIcon, PhoneIcon, WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  botNotificationKey,
  botNotifyOff,
  botOffUntil,
  clockText,
  deviceNotifyOff,
  DEVICE_NOTIFY_LINE,
  DEVICE_NOTIFY_NOTE,
  NOT_KEPT,
  notificationsDeviceAnnouncement,
  notificationsDeviceHeading,
  notificationsDeviceLabel,
  notificationsNote,
  notificationsOffLine,
  offUntilAnnouncement,
  onDevice,
  parseClockText,
  QUIET_HOURS_NOTE,
  useBotNotificationSaves,
  useNotificationsSnapshot,
} from "../notify.ts";
import {
  SettingsCard,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSwitchRow,
} from "./parts.tsx";
import { NOTIFICATIONS_PAGE_WORDS } from "./notifications-words.ts";
import "./NotificationsPage.css";

/**
 * An iPhone, as the engine says, whatever it is called. Where it doesn't say, by its name: a phone
 * pairs by its model's, such as "iPhone 17 Pro" or "iPhone"; a computer by its own.
 */
const isPhone = ({ iphone, name }: ListedDevice) => iphone === true || /iphone/i.test(name);

/**
 * Whether the engine in use has an iPhone paired, as its paired devices list says, read each time
 * the page opens or the connection changes. Null while it isn't known: not an engine, not allowed
 * to read the list, an older engine, or no answer yet.
 */
function usePairedPhone(connection: ConnectionState): boolean | null {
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
        setRead({ bound, paired: answer.devices.some(isPhone) });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, bound]);
  return read !== null && read.bound === bound ? read.paired : null;
}

/** This device among what a time field can be of, the others by their bot's id. */
const DEVICE = "";

/** A row's parts with the row's switch, for the keyboard to go back to. */
function SwitchRow({
  children,
}: {
  children: (toggle: RefObject<HTMLButtonElement | null>) => ReactNode;
}) {
  return children(useRef<HTMLButtonElement>(null));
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
  const state = useClawtrateState();
  const keyOf = (id: string) => botNotificationKey(state, id);
  const paired = usePairedPhone(connection);
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState<QuietHours | null>(null);
  const [failed, setFailed] = useState(false);
  const now = new Date(useMinuteClock());
  const deviceSwitch = useRef<HTMLButtonElement>(null);
  const field = useUntilField((whose) => {
    if (!snapshot) return null;
    if (whose === DEVICE) return snapshot.forAWhile?.device ?? null;
    const bot = bots.find((bot) => keyOf(bot.id) === whose);
    return bot ? botOffUntil(snapshot, bot.id) : undefined;
  });
  // Only the newest change puts a row back or clears what it shows.
  const botSaves = useBotNotificationSaves(host, field.refused);
  const enabledChanges = useRef(0);
  const changes = useRef(0);
  const [reading, setReading] = useState(false);
  if (!host || !snapshot) return null;
  if (snapshot.unread) {
    const retry = () => {
      setReading(true);
      // A successful read publishes the switches to every open view.
      void host.get(true).then(
        () => setReading(false),
        () => setReading(false),
      );
    };
    return (
      <div className="notifications-page" data-testid="notifications-page">
        <SettingsPage>
          <SettingsGroup heading={notificationsDeviceHeading(snapshot.platform)}>
            <div className="form-error" role="alert">
              {NOTIFICATIONS_UNREAD}
            </div>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={reading}
              data-testid="retry-notifications"
              onClick={retry}
            >
              Try again
            </button>
          </SettingsGroup>
        </SettingsPage>
      </div>
    );
  }
  const { clock } = snapshot;
  // The gateway's own bot stays out of this list as out of every other (F-562).
  const listed = bots.filter((bot) => !gatewayBotHidden(bot, bots, state.showGatewayBot === true));
  const enabled = pendingEnabled ?? !deviceNotifyOff(snapshot);
  const deviceUntil = enabled ? null : (snapshot.forAWhile?.device ?? null);
  const quiet = pending ?? snapshot.quiet;
  const deviceLabel = notificationsDeviceLabel(snapshot.platform);
  const offLine = notificationsOffLine(snapshot.platform);
  const systemWarning = enabled && (snapshot.system === "off" || snapshot.system === "failed");
  const saveEnabled = (next: boolean) => {
    const n = ++enabledChanges.current;
    setFailed(false);
    field.close();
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
  /** Says one off for a while: once it is kept, or, with its time field open, on leaving that. */
  const speak = (bot: Bot | null) => (until: number) =>
    announce(
      offUntilAnnouncement(bot ? `for ${bot.name}` : onDevice(snapshot.platform), until, clock),
    );
  /** One off for a while, a bot or this device (null); its end, or null where it wasn't kept. */
  const pause = (bot: Bot | null, offFor: OffFor): Promise<number | null> => {
    setFailed(false);
    if (bot)
      return botSaves
        .save(keyOf(bot.id), host.setOffFor({ botId: bot.id }, offFor), bot.name)
        .then((kept) => kept && botOffUntil(kept, bot.id));
    return host.setOffFor("device", offFor).then(
      (kept) => kept.forAWhile?.device ?? null,
      () => {
        field.refused(DEVICE);
        setFailed(true);
        return null;
      },
    );
  };
  const choose = (bot: Bot | null) => (offFor: OffFor, timed: boolean) => {
    if (timed) field.open(bot ? keyOf(bot.id) : DEVICE);
    else field.close();
    void pause(bot, offFor).then((until) => {
      if (!timed && until !== null) speak(bot)(until);
    });
  };
  const saveBot = (bot: Bot, on: boolean) => {
    field.close();
    void botSaves.save(keyOf(bot.id), host.setBot(bot.id, on), bot.name).then((kept) => {
      if (kept)
        announce(on ? `Notifications on for ${bot.name}` : `Notifications off for ${bot.name}`);
    });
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
            {/* The switches here are described by their "i", and this one by until when it is off. */}
            <SettingsRow
              icon={<BellIcon />}
              title={<span id="device-notify-label">{deviceLabel}</span>}
              info={
                <>
                  {systemWarning && (
                    <WarnIcon className="b-notify-warn" data-testid="system-notify-off" />
                  )}
                  <InfoTip id="device-notify-note" about={deviceLabel} />
                </>
              }
              line={
                systemWarning ? (
                  <SystemNotifications snapshot={snapshot} open={host.openSystem} />
                ) : deviceUntil === null ? (
                  DEVICE_NOTIFY_LINE
                ) : (
                  <span id="device-notify-until">
                    {OFF_FOR_A_WHILE.off(deviceUntil, now, clock)}
                  </span>
                )
              }
              testId="device-notifications"
              beside={
                !enabled && (
                  <OffForAWhile
                    name={deviceLabel}
                    quiet={quiet}
                    clock={clock}
                    toggle={deviceSwitch}
                    onChoose={choose(null)}
                  />
                )
              }
            >
              <button
                ref={deviceSwitch}
                type="button"
                className="b-switch"
                role="switch"
                aria-checked={enabled}
                aria-labelledby="device-notify-label"
                aria-describedby={
                  deviceUntil === null
                    ? "device-notify-note"
                    : "device-notify-until device-notify-note"
                }
                data-testid="device-notify-switch"
                onClick={() => saveEnabled(!enabled)}
              />
            </SettingsRow>
            <InfoCard id="device-notify-note">
              {notificationsNote({ ...snapshot, enabled }, DEVICE_NOTIFY_NOTE)}
            </InfoCard>
            {deviceUntil !== null && field.isOf(DEVICE) && (
              <OffUntilTime
                name={deviceLabel}
                until={deviceUntil}
                quiet={quiet}
                field={field}
                control={deviceSwitch}
                onSet={(time) => pause(null, time)}
                speak={speak(null)}
              />
            )}
            <SettingsRow
              icon={<MoonIcon />}
              title={<span id="quiet-hours-label">{NOTIFICATIONS_PAGE_WORDS.quiet}</span>}
              info={<InfoTip id="quiet-hours-note" about={NOTIFICATIONS_PAGE_WORDS.quiet} />}
              line={
                <span id="quiet-hours-line">
                  {enabled ? NOTIFICATIONS_PAGE_WORDS.quietLine : offLine}
                  {enabled && paired === true && ` ${NOTIFICATIONS_PAGE_WORDS.quietNotPhone}`}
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
                {time("from", NOTIFICATIONS_PAGE_WORDS.from)}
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
              {listed.map((bot) => {
                const key = keyOf(bot.id);
                const off = botNotifyOff(snapshot, bot.id);
                // Off on this device: every row is as its switch alone.
                const until = enabled ? botOffUntil(snapshot, bot.id) : null;
                return (
                  <SwitchRow key={key}>
                    {(toggle) => (
                      <>
                        <SettingsSwitchRow
                          switchRef={toggle}
                          icon={<Avatar bot={bot} />}
                          title={bot.name}
                          testId="notify-bot-switch"
                          line={until === null ? bot.theme : OFF_FOR_A_WHILE.off(until, now, clock)}
                          beside={
                            enabled &&
                            off && (
                              <OffForAWhile
                                name={bot.name}
                                quiet={quiet}
                                clock={clock}
                                toggle={toggle}
                                onChoose={choose(bot)}
                              />
                            )
                          }
                          on={!off}
                          disabled={!enabled}
                          // Off on this device: quiet hours' line says so, once for the page.
                          describedBy={enabled ? undefined : "quiet-hours-line"}
                          onToggle={() => saveBot(bot, off)}
                        />
                        {until !== null && field.isOf(key) && (
                          <OffUntilTime
                            name={bot.name}
                            until={until}
                            quiet={quiet}
                            field={field}
                            control={toggle}
                            onSet={(time) => pause(bot, time)}
                            speak={speak(bot)}
                          />
                        )}
                        {botSaves.errors.has(key) && (
                          <p className="b-field-error" role="alert">
                            {botSaves.errors.get(key)}
                          </p>
                        )}
                      </>
                    )}
                  </SwitchRow>
                );
              })}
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
