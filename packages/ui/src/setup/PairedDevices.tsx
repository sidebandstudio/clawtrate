// Settings › Machines › the machine in use › Paired devices: the phones and computers let in to its
// engine, each with Rename, and Remove after a confirmation; never Remove for this app's own
// device. The owner's app on the engine's own computer also says which are theirs: "This is mine"
// asks once, with the code that device shows, "Not mine" doesn't, and a device of someone else's
// has neither. Another device of theirs that manages these has "Not mine" on each that is marked.
// The host reads the list and sends each change only on the list it was pressed on
// (`paired-devices.ts`); this screen draws what it is given and says only what is known.
//
// What is open here (a confirmation, a name being typed, the list's actions) belongs to one
// connection with one grant: a reconnect, another machine or engine, or a change of grant closes
// it, and a press keeps the list it was made on. An answer that comes after the view was left, or
// after what it was bound to changed, does nothing more here, even back on the same machine.
import {
  isDeviceName,
  isMarkCode,
  markCodeOf,
  type DevicesStamp,
  type ListedDevice,
  type PairedDeviceChange,
  type PairedDevicesRead,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { composing } from "../held-keys.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { fullDate, stampTime } from "../format.ts";
import { PEOPLE_WORDS } from "../settings/people-words.ts";
import { PAIRED_WORDS as W, type DeviceAction as Action } from "./paired-device-words.ts";

type Listed = Extract<PairedDevicesRead, { kind: "listed" }>;
type Read = { kind: "reading" } | PairedDevicesRead;
export type Note = { text: string; alert: boolean };

/** "Last seen today 5:36 PM", "Last seen Wed, Nov 11 5:40 PM": a device's last time there. */
export const lastSeen = (at: number) =>
  W.lastSeen(stampTime(at).replace(/^(Today|Yesterday)\b/, (day) => day.toLowerCase()));

/** "Jan 1, 12:11:10 PM": when it paired, to the second. */
const toTheSecond = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });

/** How often the list is read again while an iPhone's row waits for its app. */
const AGAIN_MS = 3_000;

/**
 * Why an unmarked iPhone's row has no "This is mine": its app hasn't said it can show a code. One
 * that isn't connected may say so once it is opened; an engine that doesn't tell says neither.
 */
const iPhoneNeeds = ({ mayMark, iphone, markCode, connected }: ListedDevice): string | null =>
  !mayMark || !iphone || markCode
    ? null
    : markCode === false && !connected
      ? W.iPhoneClosed
      : W.iPhoneNoCode;

/** How often each of `values` comes. */
const counted = (values: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

/**
 * What tells devices of the same name apart, by id: when each paired, to the minute, or to the
 * second where the minute is the same; and where even the second is, the end of its id. A device
 * whose name is its own has none.
 */
export function pairedDetails(devices: readonly ListedDevice[]): Map<string, string> {
  const details = new Map<string, string>();
  const names = counted(devices.map((device) => device.name));
  const groups = new Map<string, ListedDevice[]>();
  for (const device of devices) {
    if ((names.get(device.name) ?? 0) < 2) continue;
    groups.set(device.name, [...(groups.get(device.name) ?? []), device]);
  }
  for (const group of groups.values()) {
    const minutes = counted(group.map((device) => fullDate(device.createdAt)));
    const when = (device: ListedDevice) => {
      const minute = fullDate(device.createdAt);
      return (minutes.get(minute) ?? 0) > 1 ? toTheSecond(device.createdAt) : minute;
    };
    const times = counted(group.map(when));
    for (const device of group) {
      const at = when(device);
      details.set(device.id, W.joined(at, (times.get(at) ?? 0) > 1 ? device.id.slice(-4) : null));
    }
  }
  return details;
}

/**
 * What a press's outcome says above the list: nothing once done (the announcer says it); that
 * nothing was sent; why it was refused; or that the outcome isn't known, with whether the list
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

/** What the announcer says once a press is done, with the device's name, a new one for a rename. */
const DONE: Record<Action, (name: string) => string> = {
  remove: W.removed,
  rename: W.renamed,
  mark: W.marked,
  unmark: W.unmarked,
};

/** A press under way or about to be made: on which device, named how, and on which list. */
type Pressed = { device: ListedDevice; which: string; stamp: DevicesStamp };

/**
 * The list of the machine in use. `machine`: as a sentence names it. `canManage`: this app's
 * session there may manage its devices; else nothing is read and nothing can be pressed.
 * `connectedOn`: the connection it is on (its engine, target and generation); a change reads the
 * list again and closes whatever was open.
 */
export function PairedDevices({
  machine,
  canManage,
  unmarked,
  connectedOn,
  botsSend = false,
  computer = "this computer",
  needsWayBack = false,
  joined,
  opened = false,
  announce,
  onNames,
}: {
  machine: string;
  canManage: boolean;
  /** Why a device that is nobody's isn't shown them. */
  unmarked?: string | undefined;
  /** A bot may send email now, from any account there: a mark turns that off. */
  botsSend?: boolean;
  /** The engine's computer by its own name, as another device lists it. */
  computer?: string | undefined;
  connectedOn: string;
  /** This app is a device there that only another one, or the administrator, could let in again. */
  needsWayBack?: boolean;
  /** The latest device the engine said has joined, by its id: the list is read again for it. */
  joined?: string | undefined;
  /** Settings was opened for them: the heading takes the keyboard once the list is there. */
  opened?: boolean;
  announce: ((text: string) => void) | null;
  /** The names of the devices other than this app, whenever the list is read; none until it is. */
  onNames?: (names: readonly string[]) => void;
}) {
  const bridge = useBridge();
  const boundTo = `${connectedOn} ${canManage}`;
  const [read, setRead] = useState<Read>({ kind: "reading" });
  useEffect(() => {
    const listed = read.kind === "listed" ? read.devices : [];
    const self = read.kind === "listed" ? read.self : null;
    onNames?.(listed.filter(({ id }) => id !== self).map(({ name }) => name));
  }, [read, onNames]);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState<(Pressed & { draft: string }) | null>(null);
  const [asking, setAsking] = useState<(Pressed & { action: "remove" | "mark" }) | null>(null);
  // The code typed in "This is mine"'s question, and what is wrong with it; gone with the question.
  const [typed, setTyped] = useState("");
  const [codeNote, setCodeNote] = useState<string | null>(null);
  const codeField = useRef<HTMLInputElement>(null);
  if (asking === null && (typed !== "" || codeNote !== null)) {
    setTyped("");
    setCodeNote(null);
  }
  // A change under way, until the list read after it is in: no other one starts, and
  // nothing typed or pressed meanwhile is taken, so nothing is queued and nothing is lost.
  const [pending, setPending] = useState<Action | null>(null);
  const busy = pending !== null;
  // A name typed and not yet saved or cancelled: another row's Rename or Remove waits for it, so
  // it is never dropped unsaved. A field left as it was holds nothing back.
  const unsaved = editing !== null && editing.draft !== editing.device.name;
  // Another row's Rename and Remove can't be pressed while either holds.
  const held = busy || unsaved;
  const heading = useRef<HTMLHeadingElement>(null);
  // Each row's Rename, by its device's id: never by position or name, which two devices can share.
  const renameButtons = useRef(new Map<string, HTMLButtonElement>());
  // The device whose name field just closed, however it closed, and the connection and grant it
  // closed on (`boundTo`): the keyboard goes back to its Rename, or to the heading once its row, or
  // the whole list, is gone on that same connection and grant. Set only together with the field's
  // closing and taken once, in the effect of that render, the only one that runs it: a later render
  // for anything else never moves the keyboard, and on another connection or grant nothing does.
  const returnTo = useRef<{ id: string; on: string } | null>(null);
  useEffect(() => {
    const pending = returnTo.current;
    returnTo.current = null;
    if (editing !== null || pending === null || pending.on !== boundTo) return;
    // Only from where the closed field left it: focus the person put anywhere else stays there.
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    (renameButtons.current.get(pending.id) ?? heading.current)?.focus();
  }, [editing, boundTo]);
  // "Not mine" goes from its row with the mark where only the engine's computer can give one: the
  // keyboard goes to that row's Rename then, once the press is through, in the same way.
  const unmarkedAt = useRef<{ id: string; on: string } | null>(null);
  useEffect(() => {
    const was = unmarkedAt.current;
    if (pending !== null || was === null) return;
    unmarkedAt.current = null;
    const active = document.activeElement;
    if (was.on !== boundTo || (active !== null && active !== document.body)) return;
    (renameButtons.current.get(was.id) ?? heading.current)?.focus();
  }, [pending, boundTo]);
  const toHeading = useRef(opened);
  const isListed = read.kind === "listed";
  useEffect(() => {
    if (!isListed || !toHeading.current) return;
    toHeading.current = false;
    heading.current?.scrollIntoView?.({ block: "start" });
    heading.current?.focus({ preventScroll: true });
  }, [isListed]);
  // Another connection or grant: nothing open on the last one stays.
  const [shownFor, setShownFor] = useState(boundTo);
  if (shownFor !== boundTo) {
    setShownFor(boundTo);
    setRead({ kind: "reading" });
    setNote(null);
    setEditing(null);
    setAsking(null);
    setPending(null);
  }
  // The view's own lifetime, counted on: a step after an await goes on only while it is the same.
  const life = useRef(0);
  // Only the newest read's answer is taken.
  const asked = useRef(0);

  /** `quiet`: nobody asked for it, so a list that can't be read leaves the one on screen. */
  const load = useCallback(
    (quiet = false): Promise<PairedDevicesRead> => {
      const mine = ++asked.current;
      const lived = life.current;
      const take = (answer: PairedDevicesRead) => {
        if (mine === asked.current && lived === life.current)
          if (!quiet || answer.kind === "listed") setRead(answer);
        return answer;
      };
      return bridge.invoke({ type: "pairedDevices" }).then(take, () => take({ kind: "failed" }));
    },
    [bridge],
  );

  // Left, or bound to something else now: whatever was under way does nothing more here.
  const leave = useCallback(() => {
    life.current++;
    asked.current++;
  }, []);

  // Ended in the same commit that ends it on screen, before any later answer can come in.
  useLayoutEffect(() => leave, [boundTo, leave]);
  useEffect(() => {
    if (canManage) void load();
  }, [boundTo, canManage, load]);

  // Nothing tells that an iPhone's app was opened or updated, so its row's sentence would stay:
  // the list is read again meanwhile, but never under a press, which keeps the list it was made on.
  const idle = canManage && read.kind === "listed" && editing === null && asking === null && !busy;
  const waiting =
    idle &&
    read.devices.some((device) => device.markCode === false && iPhoneNeeds(device) !== null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(true), AGAIN_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);
  // A device that joins while the list is on screen comes onto it, once nothing is open there.
  const listedWith = useRef(joined);
  useEffect(() => {
    if (!idle || joined === undefined || joined === listedWith.current) return;
    listedWith.current = joined;
    void load(true);
  }, [idle, joined, load]);

  const notAllowed = (
    <div className="facts settings-card" data-testid="paired-devices-not-allowed">
      <div className="settings-card-row">
        <span className="settings-card-text">
          <small>{unmarked ?? W.notAllowed(machine)}</small>
        </span>
      </div>
    </div>
  );
  // Without `manage` there, nothing is read and nothing can be pressed.
  if (!canManage) return <Section heading={heading}>{notAllowed}</Section>;

  /** What became of a press: said, and the list read again where it may differ. */
  const settle = async (
    answer: PairedDeviceChange,
    action: Action,
    pressed: Pressed,
    name: string,
    lived: number,
  ) => {
    if (lived !== life.current) return;
    if (answer.kind === "done") announce?.(DONE[action](name));
    // Refused for anything but a device that is gone: the row is left as it was, unread.
    const again =
      answer.kind === "failed" && answer.reason !== "gone" ? undefined : (await load()).kind;
    if (lived !== life.current) return;
    // Once the list is in: a refused name keeps the field open to change it; anything else closes
    // it, so what was sent stays on screen until then.
    if (!(answer.kind === "failed" && answer.reason === "name")) {
      if (action === "rename") returnTo.current = { id: pressed.device.id, on: boundTo };
      setEditing(null);
    }
    setNote(outcomeNote(answer, action, pressed.device.name, machine, again));
    // Its row gone, the keyboard goes to the list's heading, whatever the list now holds.
    if (action === "remove" && answer.kind !== "failed") heading.current?.focus();
  };

  const rename = () => {
    if (busy || editing === null) return;
    const pressed = editing;
    const name = pressed.draft.trim();
    // The same name: closed as Cancel closes it, with nothing sent or said.
    if (name === pressed.device.name) return cancelRename();
    if (!isDeviceName(name)) {
      setNote({ text: W.refused("name", pressed.device.name, "rename", machine), alert: true });
      return;
    }
    const lived = life.current;
    setPending("rename");
    bridge
      .invoke({
        type: "pairedDeviceRename",
        stamp: pressed.stamp,
        deviceId: pressed.device.id,
        name,
      })
      .then(
        (answer) => settle(answer, "rename", pressed, name, lived),
        // No answer is no proof that nothing changed: not known, and the list read again.
        () => settle({ kind: "unknown" }, "rename", pressed, name, lived),
      )
      .finally(() => {
        if (lived === life.current) setPending(null);
      });
  };

  /** The name field closed with nothing sent: the keyboard goes back to that device's Rename. */
  const cancelRename = () => {
    if (editing === null) return;
    returnTo.current = { id: editing.device.id, on: boundTo };
    setEditing(null);
  };

  /** The code can't be taken: said under its field, which has the keyboard again. */
  const turnCodeAway = (why: string) => {
    setCodeNote(why);
    codeField.current?.focus();
    codeField.current?.select();
  };

  /** Remove or "This is mine" once confirmed, or "Not mine", which asks nothing. */
  const send = (action: Exclude<Action, "rename">, pressed: Pressed) => {
    if (busy) return;
    const { stamp, device } = pressed;
    const code = markCodeOf(typed);
    if (action === "mark" && !isMarkCode(code)) return turnCodeAway(W.markCodeForm);
    const lived = life.current;
    setCodeNote(null);
    if (action === "unmark") unmarkedAt.current = { id: device.id, on: boundTo };
    setPending(action);
    bridge
      .invoke(
        action === "remove"
          ? { type: "pairedDeviceRemove", stamp, deviceId: device.id }
          : action === "mark"
            ? { type: "pairedDeviceMark", stamp, deviceId: device.id, mine: true, code }
            : { type: "pairedDeviceMark", stamp, deviceId: device.id, mine: false },
      )
      .catch((): PairedDeviceChange => ({ kind: "unknown" }))
      .then(async (answer) => {
        // A wrong code keeps the question open, to type it again.
        const again = answer.kind === "failed" && answer.reason === "code";
        if (!again) await settle(answer, action, pressed, device.name, lived);
        if (lived !== life.current) return;
        setPending(null);
        if (again) turnCodeAway(W.markCodeWrong);
        else setAsking(null);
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

  if (read.kind === "reading")
    return (
      <Section heading={heading} busy>
        {noteLine}
      </Section>
    );
  if (read.kind === "failed")
    return (
      <Section heading={heading}>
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

  const listed: Listed = read;
  const details = pairedDetails(listed.devices);
  // This app's own is never removed here: the one other is the last that could let it in again.
  const lastOther = needsWayBack && listed.self !== null && listed.devices.length === 2;
  // Several people on the engine: one who can remove none of the devices isn't told to.
  const removes =
    !listed.devices.some((device) => device.cantChange) ||
    listed.devices.some((device) => !device.cantChange && device.id !== listed.self);
  const pressedOn = (device: ListedDevice): Pressed => ({
    device,
    which: W.which(device.name, details.get(device.id) ?? null),
    stamp: listed.stamp,
  });
  return (
    <Section heading={heading}>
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
        <>
          {removes && <p className="settings-note pd-note">{W.unfamiliar}</p>}
          <div className="facts settings-card">
            {listed.devices.map((device) => {
              const self = device.id === listed.self;
              const detail = details.get(device.id) ?? null;
              const which = W.which(device.name, detail);
              const needs = iPhoneNeeds(device);
              return (
                <div
                  key={device.id}
                  className="settings-card-row pd-row"
                  data-testid="paired-device"
                  data-device-id={device.id}
                  data-connected={String(device.connected)}
                >
                  {editing?.device.id === device.id ? (
                    <form
                      className="pd-rename"
                      onSubmit={(event) => {
                        event.preventDefault();
                        rename();
                      }}
                    >
                      <input
                        className="input"
                        type="text"
                        data-testid="device-rename-input"
                        aria-label={W.nameField(editing.which)}
                        autoComplete="off"
                        spellCheck={false}
                        // Focus goes where the person just pressed Rename.
                        autoFocus
                        value={editing.draft}
                        // While a write is under way the name stays as it is: what was sent, or what
                        // was typed before another row's write began.
                        readOnly={busy}
                        onChange={(event) => {
                          if (!busy) setEditing({ ...editing, draft: event.target.value });
                        }}
                        onKeyDown={(event) => {
                          if (composing(event)) return;
                          if (event.key !== "Escape") return;
                          // Escape closes the field, not Settings; not while its name is being saved.
                          event.preventDefault();
                          event.stopPropagation();
                          if (pending !== "rename") cancelRename();
                        }}
                      />
                      <span className="pd-acts">
                        <button
                          type="submit"
                          className="button"
                          data-variant="primary"
                          aria-disabled={busy || undefined}
                        >
                          {pending === "rename" ? W.saving : W.save}
                        </button>
                        <button
                          type="button"
                          className="button"
                          aria-disabled={pending === "rename" || undefined}
                          onClick={() => {
                            if (pending !== "rename") cancelRename();
                          }}
                        >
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
                        <small>
                          {[
                            ...(device.mine ? [W.yours] : device.waits ? [W.waits] : []),
                            device.connected ? W.connected : lastSeen(device.lastSeenAt),
                            detail ?? W.joined(fullDate(device.createdAt), null),
                          ].join(" · ")}
                        </small>
                        {device.by && <small>{PEOPLE_WORDS.madeCode(device.by)}</small>}
                        {needs !== null && <small>{needs}</small>}
                      </span>
                      <span className="pd-acts">
                        {/* One button for both, so the keyboard stays on it as it changes. */}
                        {(device.mine || (device.mayMark && needs === null)) && (
                          <button
                            type="button"
                            className="button"
                            data-testid="device-mark"
                            aria-label={`${device.mine ? W.unmark : W.mark}: ${which}`}
                            aria-disabled={held || undefined}
                            onClick={() => {
                              if (held) return;
                              setNote(null);
                              if (device.mine) send("unmark", pressedOn(device));
                              else setAsking({ ...pressedOn(device), action: "mark" });
                            }}
                          >
                            {device.mine ? W.unmark : W.mark}
                          </button>
                        )}
                        {!device.cantChange && (
                          <button
                            type="button"
                            className="button"
                            data-testid="device-rename"
                            ref={(button) => {
                              if (button) renameButtons.current.set(device.id, button);
                              else renameButtons.current.delete(device.id);
                            }}
                            aria-label={`${W.rename} ${which}`}
                            aria-disabled={held || undefined}
                            onClick={() => {
                              if (held) return;
                              setNote(null);
                              setEditing({ ...pressedOn(device), draft: device.name });
                            }}
                          >
                            {W.rename}
                          </button>
                        )}
                        {!self && (!device.cantChange || device.mayRemove) && (
                          <button
                            type="button"
                            className="button"
                            data-tone="danger"
                            data-testid="device-remove"
                            aria-label={`${W.remove} ${which}`}
                            aria-disabled={held || undefined}
                            onClick={() => {
                              if (held) return;
                              setNote(null);
                              setAsking({ ...pressedOn(device), action: "remove" });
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
        </>
      )}
      {asking && (
        <Dialog
          kind="confirm"
          labelledBy={`device-${asking.action}-title`}
          describedBy={`device-${asking.action}-line`}
          fallbackFocus={heading}
          onClose={() => {
            if (pending !== asking.action) setAsking(null);
          }}
          testId={`device-${asking.action}-confirm`}
        >
          <div className={asking.action === "mark" ? "b-confirm other-sheet" : "b-confirm"}>
            <h2 id={`device-${asking.action}-title`} tabIndex={-1}>
              {asking.action === "mark"
                ? W.markTitle(asking.which, asking.device.name)
                : W.removeTitle(asking.device.name)}
            </h2>
            <p id={`device-${asking.action}-line`}>
              {asking.action === "remove"
                ? [
                    W.removeLine(asking.which, asking.device.name, machine),
                    ...(lastOther ? [W.removeLastOther(machine)] : []),
                  ].join(" ")
                : [
                    W.markLine,
                    ...(asking.device.mayMark === "team" ? [W.markTeam] : []),
                    ...(botsSend ? [W.markEmails] : []),
                  ].join(" ")}
            </p>
            {asking.action === "mark" && (
              <>
                <div className="other-field">
                  <input
                    ref={codeField}
                    type="text"
                    data-testid="device-mark-code"
                    aria-label={W.markCode(asking.which)}
                    placeholder={W.markCode(asking.device.name)}
                    aria-describedby="device-mark-hint"
                    aria-invalid={codeNote !== null || undefined}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    data-b-focus
                    maxLength={32}
                    value={typed}
                    readOnly={busy}
                    onChange={(event) => {
                      setTyped(event.target.value);
                      setCodeNote(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      // Answered at once, the question goes before the browser makes a press of the
                      // key: that would land on the button that gets the keyboard next (#5578).
                      event.preventDefault();
                      if (!event.repeat) send(asking.action, asking);
                    }}
                  />
                </div>
                {codeNote !== null && (
                  <p className="form-error" role="alert">
                    {codeNote}
                  </p>
                )}
                <p className="other-fine" id="device-mark-hint">
                  {(asking.device.waits ? W.markCodeShown : W.markCodeHint)(
                    asking.device.name,
                    computer,
                  )}
                </p>
              </>
            )}
            <div className="b-actions">
              <button
                type="button"
                className="button"
                data-b-focus={asking.action === "remove" || undefined}
                disabled={pending === asking.action}
                onClick={() => setAsking(null)}
              >
                {W.cancel}
              </button>
              <button
                type="button"
                className="button"
                {...(asking.action === "remove"
                  ? { "data-tone": "danger" }
                  : { "data-variant": "primary" })}
                aria-disabled={busy || undefined}
                onClick={() => send(asking.action, asking)}
              >
                {asking.action === "remove"
                  ? pending === "remove"
                    ? W.removing
                    : W.remove
                  : pending === "mark"
                    ? W.saving
                    : W.markYes}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </Section>
  );
}

/** The group: its heading, which takes the keyboard when a removed row is gone, then its list. */
function Section({
  heading,
  busy,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="pd-section"
      data-testid="paired-devices"
      aria-labelledby="paired-devices-title"
      aria-busy={busy || undefined}
    >
      <h4 className="b-group" id="paired-devices-title" ref={heading} tabIndex={-1}>
        {W.group}
      </h4>
      {children}
    </section>
  );
}
