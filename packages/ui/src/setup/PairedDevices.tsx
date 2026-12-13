// Settings › Machines › the machine in use › Paired devices: the phones and computers let in to its
// engine, each with Rename, and Remove after a confirmation; never Remove for this app's own
// device. The host reads the list and sends each change only on the list it was pressed on
// (`paired-devices.ts`); this screen draws what it is given and says only what is known.
import {
  isDeviceName,
  type ListedDevice,
  type PairedDeviceChange,
  type PairedDevicesRead,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { fullDate, stampTime } from "../format.ts";
import { PAIRED_WORDS as W } from "./paired-device-words.ts";

type Listed = Extract<PairedDevicesRead, { kind: "listed" }>;
type Read = { kind: "reading" } | PairedDevicesRead;
export type Note = { text: string; alert: boolean };
type Action = "remove" | "rename";

/** "Last seen today 5:36 PM", "Last seen Wed, Nov 11 5:40 PM": a device's last time there. */
const lastSeen = (at: number) =>
  W.lastSeen(stampTime(at).replace(/^(Today|Yesterday)\b/, (day) => day.toLowerCase()));

/**
 * What a press's outcome says above the list: nothing once done (the announcer says it); that
 * nothing was sent; why the engine refused; or that the outcome isn't known, with whether the list
 * read again (`again`) could be read.
 */
export function outcomeNote(
  answer: PairedDeviceChange,
  action: Action,
  name: string,
  machine: string,
  again?: PairedDevicesRead["kind"],
): Note | null {
  switch (answer.kind) {
    case "done":
      return null;
    case "stale":
      return { text: W.stale, alert: false };
    case "failed":
      return { text: W.refused(answer.reason, name, action, machine), alert: true };
    default:
      return {
        text: again === "listed" ? W.unknown(name, action) : W.unknownUnread(name, action),
        alert: true,
      };
  }
}

/**
 * The list of the machine in use. `machine`: as a sentence names it. `canManage`: this app's
 * session there may manage its devices; else nothing is read and nothing can be pressed.
 * `connectedOn`: the window's connection, so a reconnect reads the list again.
 */
export function PairedDevices({
  machine,
  canManage,
  connectedOn,
  announce,
}: {
  machine: string;
  canManage: boolean;
  connectedOn: string;
  announce: ((text: string) => void) | null;
}) {
  const bridge = useBridge();
  const [read, setRead] = useState<Read>({ kind: "reading" });
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [asking, setAsking] = useState<ListedDevice | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the newest read's answer is taken.
  const asked = useRef(0);

  const load = useCallback((): Promise<PairedDevicesRead> => {
    const mine = ++asked.current;
    return bridge.invoke({ type: "pairedDevices" }).then(
      (answer) => {
        if (mine === asked.current) setRead(answer);
        return answer;
      },
      () => {
        const failed = { kind: "failed" } as const;
        if (mine === asked.current) setRead(failed);
        return failed;
      },
    );
  }, [bridge]);

  // A read still on its way when the list is left, or read again on a new connection, is dropped.
  const drop = useCallback(() => {
    asked.current++;
  }, []);

  useEffect(() => {
    if (!canManage) return;
    void load();
    return drop;
  }, [canManage, connectedOn, load, drop]);

  const notAllowed = (
    <div className="facts settings-card" data-testid="paired-devices-not-allowed">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <small>{W.notAllowed(machine)}</small>
        </span>
      </div>
    </div>
  );
  // Without `manage` there, nothing is read and nothing can be pressed.
  if (!canManage) return <Section>{notAllowed}</Section>;

  /** What became of a press on `device`: said, and the list read again where it may differ. */
  const settle = async (
    answer: PairedDeviceChange,
    action: Action,
    device: ListedDevice,
    name: string,
  ) => {
    // A refused name keeps the field open to change it; anything else closes it.
    if (!(answer.kind === "failed" && answer.reason === "name")) setEditing(null);
    if (answer.kind === "done")
      announce?.(action === "remove" ? W.removed(device.name) : W.renamed(name));
    // Refused for anything but a device that is gone: the row is left as it was, unread.
    const again =
      answer.kind === "failed" && answer.reason !== "gone" ? undefined : (await load()).kind;
    setNote(outcomeNote(answer, action, device.name, machine, again));
  };

  const rename = (listed: Listed, device: ListedDevice) => {
    if (busy || editing === null) return;
    const name = editing.draft.trim();
    if (name === device.name) return setEditing(null);
    if (!isDeviceName(name)) {
      setNote({ text: W.refused("name", device.name, "rename", machine), alert: true });
      return;
    }
    setBusy(true);
    bridge
      .invoke({ type: "pairedDeviceRename", stamp: listed.stamp, deviceId: device.id, name })
      .then(
        (answer) => settle(answer, "rename", device, name),
        () => settle({ kind: "failed", reason: "other" }, "rename", device, name),
      )
      .finally(() => setBusy(false));
  };

  const remove = (listed: Listed, device: ListedDevice) => {
    if (busy) return;
    setBusy(true);
    bridge
      .invoke({ type: "pairedDeviceRemove", stamp: listed.stamp, deviceId: device.id })
      .then(
        (answer) => settle(answer, "remove", device, device.name),
        () => settle({ kind: "failed", reason: "other" }, "remove", device, device.name),
      )
      .finally(() => {
        setBusy(false);
        setAsking(null);
      });
  };

  const noteLine = note && (
    <p
      className="settings-note pd-note"
      role={note.alert ? "alert" : "status"}
      data-testid="paired-devices-note"
    >
      {note.text}
    </p>
  );

  if (read.kind === "reading") return <Section>{noteLine}</Section>;
  if (read.kind === "failed")
    return (
      <Section>
        {noteLine}
        {read.notAllowed ? (
          notAllowed
        ) : (
          <div className="facts settings-card" data-testid="paired-devices-error">
            <div className="settings-card-row">
              <span className="settings-card-text">
                <small>{W.readFailed}</small>
              </span>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setNote(null);
                  void load();
                }}
              >
                {W.tryAgain}
              </button>
            </div>
          </div>
        )}
      </Section>
    );

  const listed = read;
  // Devices of the same name are told apart by when each paired.
  const names = new Map<string, number>();
  for (const device of listed.devices) names.set(device.name, (names.get(device.name) ?? 0) + 1);
  return (
    <Section>
      {noteLine}
      {listed.devices.length === 0 ? (
        <div className="facts settings-card" data-testid="paired-devices-empty">
          <div className="settings-card-row">
            <span className="settings-card-text">
              <small>{W.empty(machine)}</small>
            </span>
          </div>
        </div>
      ) : (
        <div className="facts settings-card">
          {listed.devices.map((device) => {
            const self = device.id === listed.self;
            const shared = (names.get(device.name) ?? 0) > 1;
            return (
              <div
                key={device.id}
                className="settings-card-row pd-row"
                data-testid="paired-device"
                data-device-id={device.id}
                data-connected={String(device.connected)}
              >
                {editing?.id === device.id ? (
                  <form
                    className="pd-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      rename(listed, device);
                    }}
                  >
                    <input
                      className="input"
                      type="text"
                      data-testid="device-rename-input"
                      aria-label={W.nameField(device.name)}
                      autoComplete="off"
                      spellCheck={false}
                      // Focus goes where the person just pressed Rename.
                      autoFocus
                      value={editing.draft}
                      onChange={(event) => setEditing({ id: device.id, draft: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        // Escape closes the field, not Settings.
                        event.preventDefault();
                        event.stopPropagation();
                        setEditing(null);
                      }}
                    />
                    <span className="pd-acts">
                      <button
                        type="submit"
                        className="button"
                        data-variant="primary"
                        aria-disabled={busy || undefined}
                      >
                        {busy ? W.saving : W.save}
                      </button>
                      <button type="button" className="button" onClick={() => setEditing(null)}>
                        {W.cancel}
                      </button>
                    </span>
                  </form>
                ) : (
                  <>
                    <span className="settings-card-text">
                      <span className="settings-card-title">
                        {device.name}
                        {self && (
                          <span className="mh-tag" data-testid="this-device">
                            {W.thisDevice}
                          </span>
                        )}
                      </span>
                      <small>{device.connected ? W.connected : lastSeen(device.lastSeenAt)}</small>
                      {shared && <small>{W.paired(fullDate(device.createdAt))}</small>}
                    </span>
                    <span className="pd-acts">
                      <button
                        type="button"
                        className="button"
                        data-testid="device-rename"
                        aria-label={`${W.rename} ${device.name}`}
                        onClick={() => {
                          setNote(null);
                          setEditing({ id: device.id, draft: device.name });
                        }}
                      >
                        {W.rename}
                      </button>
                      {!self && (
                        <button
                          type="button"
                          className="button"
                          data-tone="danger"
                          data-testid="device-remove"
                          aria-label={`${W.remove} ${device.name}`}
                          onClick={() => {
                            setNote(null);
                            setAsking(device);
                          }}
                        >
                          {W.remove}
                        </button>
                      )}
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {asking && (
        <Dialog
          kind="confirm"
          labelledBy="device-remove-title"
          describedBy="device-remove-line"
          onClose={() => {
            if (!busy) setAsking(null);
          }}
          testId="device-remove-confirm"
        >
          <div className="b-confirm">
            <h2 id="device-remove-title" tabIndex={-1}>
              {W.removeTitle(asking.name)}
            </h2>
            <p id="device-remove-line">{W.removeLine(asking.name, machine)}</p>
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-b-focus
                disabled={busy}
                onClick={() => setAsking(null)}
              >
                {W.cancel}
              </button>
              <button
                type="button"
                className="button"
                data-tone="danger"
                aria-disabled={busy || undefined}
                onClick={() => remove(listed, asking)}
              >
                {busy ? W.removing : W.remove}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </Section>
  );
}

/** The group: its heading, then what it holds. */
function Section({ children }: { children: ReactNode }) {
  return (
    <section
      className="pd-section"
      data-testid="paired-devices"
      aria-labelledby="paired-devices-title"
    >
      <h4 className="b-group" id="paired-devices-title">
        {W.group}
      </h4>
      {children}
    </section>
  );
}
