// Settings, Machines (controls.md section 15): the gateway's machine and each
// paired machine, as last seen, with the bots whose settings name it for
// commands; each machine's approvals file (admin) as its settings, its
// defaults as a radio group written with the file's hash and announced only
// once read back; paired devices (device access). Renaming or removing another
// machine's or device's record is offered with admin only: the gateway refuses
// it to a connection signed in with its device token below admin.

import {
  choiceOf,
  DEFAULTS_CHOICES,
  type ApprovalsFile,
  type Bot,
  type ConnectionState,
  type DefaultsChoice,
  type DeviceRow,
  type HostInfo,
  type MachineRow,
  type MachinesView,
} from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useCommand } from "../bridge.tsx";
import { CopyValue } from "../AccessBar.tsx";
import { clockTime, stampTime } from "../format.ts";
import { BackIcon, CheckIcon, ChevronIcon, EyeIcon, WarnIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AdminBar, CommandBlock, GrantedBar, useGranted } from "../bots/parts.tsx";
import { Confirm } from "../bots/Dialog.tsx";
import { screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { connectionKey, Mark } from "./RunsOn.tsx";
import { CHOICE_WORDS, lastSeen, levelsWords, names, nodeState } from "./words.ts";
import "./machines.css";

type Read =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; view: MachinesView };

/** One removal confirmation; each opening is its own object. */
/** A removal asked for, with where the read its row came from was asked. */
type Removal = {
  kind: "machine" | "device";
  id: string;
  name: string;
  bots: string[];
  shown: ShownStamp;
};

const PAIRING = "operator.pairing";

/** Whether the connection holds device access by name (admin implies it on the gateway). */
const holdsPairing = (connection: ConnectionState) =>
  connection.status === "connected" &&
  (connection.scopes.includes(PAIRING) || connection.scopes.includes("operator.admin"));

/**
 * The access bar asking for device access only (`operator.pairing`), the
 * request's progress in the same words as the admin bar's.
 */
export function DeviceBar({ connection, info }: { connection: ConnectionState; info: HostInfo }) {
  const send = useCommand();
  const ask = () => void send({ type: "requestAccess", tier: "pairing" }).catch(() => {});
  const upgrade = connection.upgrade;
  const mine = upgrade.scopes.includes(PAIRING);
  const status = mine ? upgrade.status : "idle";
  let body: ReactNode;
  let action: ReactNode = null;
  // A full pairing the gateway granted less: its limit stands, and nothing asks again (§2).
  // Said only while connected: a drop clears the scopes until the next hello.
  if (connection.status === "connected" && connection.fullPairing && !info.readOnly)
    body = <b>OpenClaw granted less than full control.</b>;
  else if (info.readOnly)
    body = (
      <>
        <b>Read-only.</b> This connection only reads.
      </>
    );
  else if (status === "requesting") body = "Asking the gateway…";
  else if (status === "pending")
    body = (
      <>
        <b>Waiting for the gateway's owner.</b> Approve this request on the gateway's machine:
      </>
    );
  else if (status === "approved")
    body = (
      <>
        <b>Approved.</b> Connecting again with the new access…
      </>
    );
  else if (status === "rejected" || status === "expired" || status === "error") {
    body =
      status === "rejected" ? (
        <>
          <b>The request was denied.</b> Nothing changed.
        </>
      ) : status === "expired" ? (
        <>
          <b>The request expired</b> before it was approved.
        </>
      ) : (
        <>
          <b>
            {connection.status === "error"
              ? "The request didn't go through."
              : "Couldn't send the request."}
          </b>{" "}
          {upgrade.error}
        </>
      );
    action = (
      <button type="button" className="button" data-size="sm" onClick={ask}>
        Request again
      </button>
    );
  } else {
    body = <b>Device access needed.</b>;
    action = (
      <button type="button" className="button" data-variant="primary" data-size="sm" onClick={ask}>
        Request access
      </button>
    );
  }
  if (connection.status !== "connected" || info.readOnly || connection.fullPairing) action = null;
  return (
    <section
      className="access-bar"
      role="region"
      aria-label="Access"
      data-status={info.readOnly ? "pinned" : status}
      data-testid="device-bar"
    >
      <div className="access-row">
        <EyeIcon />
        <span className="shelf-text" aria-live="polite">
          {body}
        </span>
        {action}
      </div>
      {status === "pending" && upgrade.approveCommand && (
        <CommandBlock command={upgrade.approveCommand} label="Copy approve command" />
      )}
      {status === "pending" && upgrade.requestId && (
        <div className="access-id">
          <span className="mono">Request {upgrade.requestId.slice(0, 8)}</span>
          <CopyValue value={upgrade.requestId} label="Copy request id" />
        </div>
      )}
    </section>
  );
}

/** A radio group of the four defaults: one tab stop, arrows move and choose. */
function DefaultsChoices({
  labelledBy,
  value,
  disabled,
  onChoose,
}: {
  labelledBy: string;
  value: DefaultsChoice | null;
  disabled: boolean;
  onChoose: (choice: DefaultsChoice) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusAt = (index: number) => {
    const next = (index + DEFAULTS_CHOICES.length) % DEFAULTS_CHOICES.length;
    refs.current[next]?.focus();
    if (DEFAULTS_CHOICES[next] !== value) onChoose(DEFAULTS_CHOICES[next]!);
  };
  const tabStop = value ? DEFAULTS_CHOICES.indexOf(value) : 0;
  return (
    <dl className="facts m-facts" role="radiogroup" aria-labelledby={labelledBy}>
      {DEFAULTS_CHOICES.map((choice, index) => (
        <div key={choice}>
          <button
            ref={(element) => {
              refs.current[index] = element;
            }}
            type="button"
            className="b-open"
            role="radio"
            aria-checked={value === choice}
            aria-disabled={disabled || undefined}
            tabIndex={index === tabStop ? 0 : -1}
            data-choice={choice}
            onClick={() => !disabled && value !== choice && onChoose(choice)}
            onKeyDown={(event) => {
              if (disabled) return;
              const moves: Record<string, number> = {
                ArrowDown: index + 1,
                ArrowRight: index + 1,
                ArrowUp: index - 1,
                ArrowLeft: index - 1,
                Home: 0,
                End: DEFAULTS_CHOICES.length - 1,
              };
              const to = moves[event.key];
              if (to === undefined) return;
              event.preventDefault();
              focusAt(to);
            }}
          >
            <span>{CHOICE_WORDS[choice]}</span>
            {value === choice && <CheckIcon />}
          </button>
        </div>
      ))}
    </dl>
  );
}

function Rename({
  initial,
  label,
  onSave,
  onCancel,
}: {
  initial: string;
  label: string;
  onSave: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="m-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim() === "") {
          setError("Enter a name.");
          return;
        }
        setBusy(true);
        onSave(value.trim()).then(
          () => setBusy(false),
          (failure: unknown) => {
            setBusy(false);
            setError(failure instanceof Error ? failure.message : String(failure));
          },
        );
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        className="input"
        aria-label={label}
        value={value}
        autoFocus
        aria-invalid={error !== null}
        onChange={(event) => setValue(event.target.value)}
      />
      {error && (
        <p className="b-field-error" role="alert">
          {error}
        </p>
      )}
      <div className="b-actions">
        <button
          type="submit"
          className="button"
          data-variant="primary"
          data-size="sm"
          disabled={busy}
        >
          {busy ? "Saving…" : "Save name"}
        </button>
        <button
          type="button"
          className="button"
          data-variant="quiet"
          data-size="sm"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * A row that opens a page one level down: its name, at most one short value, and a chevron. A
 * machine's value is its state, a dot and words.
 */
function OpenRow({
  name,
  value,
  connected,
  onOpen,
  testId,
  machine,
  machineId,
}: {
  name: string;
  value?: string | undefined;
  /** Set for a state: whether its dot says connected. */
  connected?: boolean;
  onOpen: () => void;
  testId?: string;
  machine?: string;
  machineId?: string;
}) {
  return (
    <div data-machine={machine} data-machine-id={machineId}>
      <button type="button" className="b-open" data-testid={testId} onClick={onOpen}>
        {value && connected !== undefined ? (
          // The name and its state on one line; where they don't fit, the state goes under it.
          <span className="m-row-main">
            <span className="m-row-name">{name}</span>
            <span className="settings-card-state">
              <span
                className="settings-card-dot"
                data-tone={connected ? "ok" : undefined}
                aria-hidden="true"
              />
              {value}
            </span>
          </span>
        ) : (
          <span>{name}</span>
        )}
        {connected === undefined && value && (
          <span className="b-open-value">
            <span>{value}</span>
          </span>
        )}
        <ChevronIcon />
      </button>
    </div>
  );
}

/** A machine's row value: "Connected", or when it was last seen. */
function rowState(machine: MachineRow, now: number): string {
  const node = machine.node;
  if (!node || node.connected) return "Connected";
  return node.lastSeenAt === null
    ? "Not connected"
    : `Last seen ${stampTime(node.lastSeenAt, now)}`;
}

/** What Computer shows one level down: a machine's page, or the paired devices. */
type Open = { kind: "machine"; id: string } | { kind: "devices" } | null;

/**
 * Settings › Computer: each machine a row opening its page (its state, rename, remove, its
 * approvals file), and the paired devices a row opening their list.
 */
export function useMachinesSection({
  active,
  connection,
  info,
  bots,
  announce,
  toNav,
}: {
  active: boolean;
  connection: ConnectionState;
  info: HostInfo;
  bots: readonly Bot[];
  announce: (text: string) => void;
  toNav: ReactNode;
}): { title: string; back: ReactNode; body: ReactNode; foot: ReactNode } {
  const bridge = useBridge();
  // Each read with the reload it was asked after, and where it was asked (`ShownStamp`).
  const [held, setHeld] = useState<{
    key: string;
    read: Read;
    at: number;
    shown: ShownStamp;
  } | null>(null);
  const [generation, setGeneration] = useState(0);
  const asked = useRef(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Removal | null>(null);
  // The confirmation whose removal is in flight: its completion closes only that one.
  const [busy, setBusy] = useState<Removal | null>(null);
  // The page one level down; Computer opens at its first level each time it is shown.
  const [open, setOpenState] = useState<Open>(null);
  if (!active && open !== null) setOpenState(null);
  // Opening a page puts focus on its heading; Back puts it on the row that opened it, as Settings'
  // other pages do, or on the heading when that row is gone.
  const setOpen = (next: Open) => {
    const was = open;
    setOpenState(next);
    setRenaming(null);
    requestAnimationFrame(() => {
      const opener =
        next === null && was
          ? document.querySelector<HTMLElement>(
              was.kind === "devices"
                ? '[data-testid="paired-devices"]'
                : `[data-machine-id="${CSS.escape(was.id)}"] button`,
            )
          : null;
      (opener ?? document.querySelector<HTMLElement>("#b-section-title"))?.focus();
    });
  };
  /**
   * Each machine's defaults write: pending, then the reload asked once it answered. Its choices
   * wait for a read from that reload, whatever hash it shows: the same contents keep the hash.
   */
  const [writing, setWriting] = useState<Record<string, "pending" | number>>({});
  const granted = useGranted(connection);
  const connected = connection.status === "connected";
  // Read again when the granted scopes change, not when a snapshot brings an equal list.
  // A read belongs to the connection and the access it was made with: nothing of another is drawn.
  const key = connectionKey(connection);
  const [forKey, setForKey] = useState(key);
  if (forKey !== key) {
    setForKey(key);
    setErrors({});
    setRenaming(null);
    setRemoving(null);
    setBusy(null);
    setWriting({});
    setOpenState(null);
  }
  // The key now shown: a write that completes under another one changes nothing.
  const currentKey = useRef(key);
  useLayoutEffect(() => {
    currentKey.current = key;
  }, [key]);
  const now = Date.now();
  // The connection as this render draws it, for the read the effect below asks.
  const drawnOn = useRef(shownStamp(connection));
  useLayoutEffect(() => {
    drawnOn.current = shownStamp(connection);
  });
  useEffect(() => {
    if (!active || !connected) return;
    let live = true;
    const at = asked.current;
    const shown = drawnOn.current;
    bridge.invoke({ type: "readMachines" }).then(
      (view) => live && setHeld({ key, at, shown, read: { status: "ready", view } }),
      (error: unknown) =>
        live &&
        setHeld({
          key,
          at,
          shown,
          read: {
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          },
        }),
    );
    return () => {
      live = false;
    };
  }, [bridge, active, connected, key, generation]);
  const reload = useCallback(() => {
    asked.current += 1;
    setGeneration(asked.current);
  }, []);
  if (held && (!connected || held.key !== key)) setHeld(null);
  // Where the read the rows shown came from was asked (no host hands out target 0).
  const readShown = held?.shown ?? { gatewayId: null, target: 0, connectedAt: null };
  const read: Read = !connected
    ? { status: "error", message: "Not connected to the gateway." }
    : held && held.key === key
      ? held.read
      : { status: "loading" };
  const admin = connection.canAdmin && !info.readOnly;
  const pairing = holdsPairing(connection) && !info.readOnly;
  const nameOf = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;

  const foot = granted ? (
    <GrantedBar />
  ) : !holdsPairing(connection) ? (
    <DeviceBar connection={connection} info={info} />
  ) : !connection.canAdmin ? (
    <AdminBar
      connection={connection}
      info={info}
      need="Setting approvals, and renaming or removing another machine or device, needs admin access."
    />
  ) : null;

  if (read.status !== "ready") {
    const body =
      read.status === "loading" ? (
        <div aria-busy="true" aria-label="Loading machines" data-testid="machines-loading">
          <div className="skeleton" style={{ height: 96, width: "100%" }} />
          <div className="skeleton" style={{ height: 160, width: "100%", marginTop: 12 }} />
        </div>
      ) : (
        <div className="work-empty" role="status" data-testid="machines-error">
          <span className="empty-mark">
            <WarnIcon />
          </span>
          <h4>Couldn't load the machines</h4>
          <p>{read.message || "The gateway did not answer."}</p>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="button" data-size="sm" onClick={reload}>
              Try again
            </button>
          </div>
        </div>
      );
    return { title: "Computer", back: toNav, body, foot };
  }

  const { view } = read;
  const setDefaults = async (machine: MachineRow, file: ApprovalsFile, choice: DefaultsChoice) => {
    setErrors((all) => ({ ...all, [machine.id]: "" }));
    setWriting((all) => ({ ...all, [machine.id]: "pending" }));
    try {
      await bridge.invoke({
        type: "setMachineDefaults",
        machineId: machine.id,
        choice,
        expectedHash: file.hash,
      });
      if (currentKey.current !== key) return;
      announce(`Saved. ${machine.name}: ${CHOICE_WORDS[choice]}`);
    } catch (failure) {
      if (currentKey.current !== key) return;
      setErrors((all) => ({
        ...all,
        [machine.id]: failure instanceof Error ? failure.message : String(failure),
      }));
      announce("Couldn't save");
    }
    reload();
    setWriting((all) => ({ ...all, [machine.id]: asked.current }));
  };

  const approvalsPart = (machine: MachineRow) => {
    const titleId = `m-approvals-${machine.kind === "gateway" ? "gateway" : machine.id.slice(0, 12)}`;
    const title =
      machine.kind === "gateway"
        ? "The gateway's machine's approvals file"
        : `${machine.name}'s approvals file`;
    const file = machine.approvals;
    let inner: ReactNode;
    if ("status" in file) {
      inner = (
        <p className="b-hint" data-testid="approvals-unavailable">
          {file.status === "needs-admin"
            ? "Seeing a machine's approvals needs admin access."
            : file.status === "not-connected"
              ? `${machine.name} isn't connected, so its file can't be read now.`
              : file.status === "not-a-file"
                ? `${machine.name}'s approvals aren't kept in a file, so they can't be shown or changed here.`
                : `Couldn't read this file. ${file.status === "failed" ? file.message : ""}`}
        </p>
      );
    } else {
      const checked = choiceOf(file.defaults);
      const write = writing[machine.id];
      const unset = file.defaults.security === null && file.defaults.ask === null;
      inner = (
        <>
          <p className="m-subgroup" id={titleId}>
            File defaults
          </p>
          <DefaultsChoices
            labelledBy={titleId}
            value={checked}
            // Until a read made after this write answers, another choice would be made over the old file.
            disabled={
              !admin || write === "pending" || (write !== undefined && (held?.at ?? 0) < write)
            }
            onChoose={(choice) => void setDefaults(machine, file, choice)}
          />
          {checked === null && (
            <p className="b-hint" data-testid="approvals-unset">
              {!unset
                ? `Set in this file to none of these: ${levelsWords(file.defaults)}.`
                : file.resolved
                  ? `Not set in this file. The gateway reports the defaults it resolved: ${levelsWords(file.resolved)}.`
                  : "Not set in this file, and the machine doesn't report the defaults it resolved."}
            </p>
          )}
          {errors[machine.id] ? (
            <p className="b-field-error" role="alert" data-testid="approvals-error">
              {errors[machine.id]}
            </p>
          ) : null}
          <p className="m-subgroup">Entries</p>
          <dl className="facts m-facts" data-testid="approvals-entries">
            {bots.map((bot) => {
              const entry = file.entries.find((each) => each.botId === bot.id);
              return (
                <div key={bot.id}>
                  <dt>{bot.name}</dt>
                  <dd className="m-value">
                    {entry ? levelsWords(entry.levels) : "No entry of its own"}
                    {entry && entry.allowlist > 0 ? ` · ${entry.allowlist} on its allowlist` : ""}
                  </dd>
                </div>
              );
            })}
          </dl>
          {file.entriesOmitted > 0 && (
            <p className="b-hint">Other file entries: {file.entriesOmitted}.</p>
          )}
          <p className="b-hint">
            The file's settings, as stored. <Mark kind="set" />
          </p>
        </>
      );
    }
    return (
      <section
        key={`a-${machine.id}`}
        aria-labelledby={`${titleId}-h`}
        data-testid="approvals-file"
        data-machine={machine.name}
      >
        <h4 className="b-group" id={`${titleId}-h`}>
          {title}
        </h4>
        {inner}
      </section>
    );
  };

  const failed = (failure: unknown) => {
    // Whatever the outcome, the page shows the gateway as it is now, if it is still this one.
    if (currentKey.current === key) reload();
    throw failure;
  };

  const nodeActions = (machine: MachineRow) =>
    machine.kind === "node" && machine.node && admin ? (
      renaming === machine.id ? (
        <Rename
          initial={machine.name}
          label={`New name for ${machine.name}`}
          onCancel={() => setRenaming(null)}
          onSave={async (name) => {
            await bridge.invoke({ type: "renameMachine", nodeId: machine.id, name }).catch(failed);
            if (currentKey.current !== key) return;
            // Only its own form closes: another opened since stays as it is.
            setRenaming((open) => (open === machine.id ? null : open));
            announce("Renamed");
            reload();
          }}
        />
      ) : (
        <div className="b-actions m-row-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => setRenaming(machine.id)}
          >
            Rename
          </button>
          {/* The gateway removes only a paired node record. */}
          {machine.node.paired && (
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="quiet"
              onClick={() =>
                setRemoving({
                  kind: "machine",
                  id: machine.id,
                  name: machine.name,
                  bots: machine.named,
                  shown: readShown,
                })
              }
            >
              Remove {machine.name}…
            </button>
          )}
        </div>
      )
    ) : null;

  const devices = view.devices;
  const deviceRow = (device: DeviceRow) => (
    <div key={device.id}>
      <dt>{device.thisDevice ? "This device" : device.name}</dt>
      <dd className="m-value">
        {device.thisDevice ? `${device.name} · ` : ""}
        {device.connected ? "Connected" : lastSeen(device, now)}
        {renaming === device.id ? (
          <Rename
            initial={device.name}
            label={`New name for ${device.name}`}
            onCancel={() => setRenaming(null)}
            onSave={async (name) => {
              await bridge
                .invoke({ type: "renameDevice", deviceId: device.id, name })
                .catch(failed);
              if (currentKey.current !== key) return;
              setRenaming((open) => (open === device.id ? null : open));
              announce("Renamed");
              reload();
            }}
          />
        ) : (
          // This device's own name needs device access; another's record needs admin.
          (admin || (device.thisDevice && device.operatorOnly && pairing)) && (
            <span className="b-actions m-row-actions">
              <button
                type="button"
                className="button"
                data-size="sm"
                data-variant="quiet"
                onClick={() => setRenaming(device.id)}
              >
                Rename
              </button>
              {!device.thisDevice && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-variant="quiet"
                  onClick={() =>
                    setRemoving({
                      kind: "device",
                      id: device.id,
                      name: device.name,
                      bots: [],
                      shown: readShown,
                    })
                  }
                >
                  Remove
                </button>
              )}
            </span>
          )
        )}
      </dd>
    </div>
  );

  const readAt = (
    <p className="b-hint" data-testid="machines-read-at">
      As the gateway reported them at {clockTime(view.readAt)}.
    </p>
  );
  const removal = (
    <>
      {removing && (
        <Confirm
          title={`Remove ${removing.name}?`}
          text={`Asks the gateway to remove ${removing.name}'s pairing.${
            removing.bots.length > 0
              ? ` Its node ID is stored in the settings of ${names(removing.bots.map(nameOf))}.`
              : ""
          }`}
          action="Remove"
          busy={busy === removing}
          onCancel={() => setRemoving(null)}
          onAction={() => {
            const asked = removing;
            setBusy(asked);
            // Where the row was read: a removal sent anywhere else could unpair another
            // gateway's machine of the same id, so the host refuses it.
            const done = screenStamp(bridge, asked.shown).then((stamp) =>
              asked.kind === "machine"
                ? bridge.invoke({ type: "removeMachine", nodeId: asked.id, stamp })
                : bridge.invoke({ type: "removeDevice", deviceId: asked.id, stamp }),
            );
            const close = () => {
              setBusy((was) => (was === asked ? null : was));
              setRemoving((was) => (was === asked ? null : was));
            };
            done.then(
              () => {
                if (currentKey.current !== key) return;
                announce("Removed");
                close();
                reload();
              },
              (failure: unknown) => {
                if (currentKey.current !== key) return;
                close();
                setErrors((all) => ({
                  ...all,
                  remove: failure instanceof Error ? failure.message : String(failure),
                }));
                reload();
              },
            );
          }}
        />
      )}
      {errors.remove ? (
        <p className="b-field-error" role="alert">
          {errors.remove}
        </p>
      ) : null}
    </>
  );
  const pageBack = (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label="Back to Computer"
      onClick={() => setOpen(null)}
    >
      <BackIcon />
    </button>
  );
  const allNeedAdmin = view.machines.every(
    (m) => "status" in m.approvals && m.approvals.status === "needs-admin",
  );

  // A machine's page: its state, the bots whose settings name it, rename and remove, its file.
  const shownMachine =
    open?.kind === "machine" ? view.machines.find((m) => m.id === open.id) : undefined;
  if (shownMachine) {
    const machine = shownMachine;
    const body = (
      <div className="m-page" data-testid="machines" data-machine={machine.name}>
        <dl className="facts m-facts" data-testid="machine-list">
          <div>
            <dt>State</dt>
            <dd className="m-value">{machine.node ? nodeState(machine.node, now) : "Connected"}</dd>
          </div>
          {machine.node && !machine.node.listsRun && (
            <div>
              <dt>Commands</dt>
              <dd className="m-value">Lists no system.run command</dd>
            </div>
          )}
          <div>
            <dt>Bots</dt>
            <dd className="m-value">
              {machine.kind === "gateway"
                ? machine.named.length > 0
                  ? `Stored command setting for ${names(machine.named.map(nameOf))}`
                  : "No matching stored host setting"
                : machine.named.length > 0
                  ? `Node ID stored in the settings of ${names(machine.named.map(nameOf))}`
                  : "No matching stored node ID"}
            </dd>
          </div>
        </dl>
        {nodeActions(machine)}
        {approvalsPart(machine)}
        {readAt}
        {removal}
      </div>
    );
    return { title: machine.name, back: pageBack, body, foot };
  }

  if (open?.kind === "devices") {
    const body = (
      <div className="m-page" data-testid="machines">
        {"status" in devices ? (
          <p className="b-hint" data-testid="devices-unavailable">
            {devices.status === "needs-pairing"
              ? "Seeing paired devices needs device access."
              : `Couldn't read the paired devices. ${devices.status === "failed" ? devices.message : ""}`}
          </p>
        ) : (
          <>
            <dl className="facts m-facts" data-testid="device-list">
              {devices.map(deviceRow)}
            </dl>
            {view.devicesOmitted > 0 && (
              <p className="b-hint" data-testid="devices-omitted">
                {view.devicesOmitted} more paired devices aren't listed.
              </p>
            )}
            {!connection.canAdmin && (
              <p className="b-hint" data-testid="devices-own-only">
                Without admin access, the gateway lists only this device.
              </p>
            )}
          </>
        )}
        {readAt}
        {removal}
      </div>
    );
    return { title: "Paired devices", back: pageBack, body, foot };
  }

  // The first level as cards under their labels: each machine a row with its state, then the
  // paired devices.
  const body = (
    <div className="m-page settings-cards m-cards" data-testid="machines">
      <h4 className="b-group">
        Machines
        {view.machines.length === 1 && <InfoTip id="machines-note" about="Machines" />}
      </h4>
      {view.machines.length === 1 && (
        <InfoCard id="machines-note">
          <span data-testid="machines-none">
            No machine is paired with this gateway. A paired machine&apos;s node host appears here
            once its owner approves it.
          </span>
        </InfoCard>
      )}
      <div className="facts settings-card" data-testid="machine-rows">
        {view.machines.map((machine) => (
          <OpenRow
            key={machine.id}
            name={machine.name}
            value={rowState(machine, now)}
            connected={!machine.node || machine.node.connected}
            machine={machine.name}
            machineId={machine.id}
            onOpen={() => setOpen({ kind: "machine", id: machine.id })}
          />
        ))}
      </div>
      {view.nodesOmitted > 0 && (
        <p className="b-hint" role="status">
          {view.nodesOmitted} more machines aren&apos;t listed.
        </p>
      )}
      {allNeedAdmin && (
        <p className="b-hint" role="status" data-testid="approvals-unavailable">
          Seeing a machine&apos;s approvals needs admin access.
        </p>
      )}
      <div className="facts settings-card settings-more-rows">
        <OpenRow
          name="Paired devices"
          value={"status" in devices ? undefined : String(devices.length + view.devicesOmitted)}
          testId="paired-devices"
          onOpen={() => setOpen({ kind: "devices" })}
        />
      </div>
      {removal}
    </div>
  );
  return { title: "Computer", back: toNav, body, foot };
}
