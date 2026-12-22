// Settings › Computers: the computers that joined the engine in use to run its bots, as the engine
// lists them (`machines.list`). Each row names the bots that work there and says Connected, or when
// the engine last heard from it; its page lists those bots and ends in Remove, whose sheet says
// which bots need a subscription chosen on the engine's computer. Add a computer makes the code
// another computer joins with.
import type { WorkCode, WorkMachine, WorkMachinesRead } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { subscriptionName } from "../bots/runs-on-words.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { clockTime } from "../format.ts";
import { ChevronIcon } from "../icons.tsx";
import { Code } from "./FirstRun.tsx";
import { FIRST_RUN_WORDS } from "./first-run-words.ts";
import { ServerIcon } from "./machine-icons.tsx";
import { MACHINES_WORDS as W } from "./machine-words.ts";
import { lastSeen } from "./PairedDevices.tsx";

/** What the row's end, and its grey line at phone width, say of it. */
export const workState = (machine: WorkMachine): { tone?: "ok"; word: string } =>
  machine.connected
    ? { tone: "ok", word: W.connectedWord }
    : { word: lastSeen(machine.lastSeenAt) };

/** The engine's computers that run its bots, read while `on`, again each time `again` changes. */
export function useWorkMachines(on: boolean, again: unknown): WorkMachinesRead | null {
  const bridge = useBridge();
  const [read, setRead] = useState<WorkMachinesRead | null>(null);
  useEffect(() => {
    if (!on) return setRead(null);
    let current = true;
    bridge.invoke({ type: "workMachines" }).then(
      (answer) => current && setRead(answer),
      () => current && setRead({ kind: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [bridge, on, again]);
  return read;
}

/** The bots that work on `machine`, in the app's order. */
function useBotsOn(machine: WorkMachine) {
  const { bots } = useClawtrateState();
  return bots.filter((bot) => machine.bots.some((each) => each.id === bot.id));
}

function State({ tone, word }: { tone?: "ok"; word: string }) {
  return (
    <span className="settings-card-state" data-testid="machine-state">
      <span className="settings-card-dot" data-tone={tone} aria-hidden="true" />
      {word}
    </span>
  );
}

/** A computer that runs the bots, as the list shows it after the computer they live on. */
export function WorkRow({ machine, onOpen }: { machine: WorkMachine; onOpen: () => void }) {
  const state = workState(machine);
  const names = useBotsOn(machine).map((bot) => bot.name);
  return (
    <div className="settings-card-row mh-row" data-machine="work">
      <span className="other-mark" aria-hidden="true">
        <ServerIcon />
      </span>
      <button type="button" className="mh-open" onClick={onOpen}>
        <span className="settings-card-title">{machine.name}</span>
        <small>
          {W.workHere(names)}
          <span className="mh-sub">
            {" "}
            <span className="mh-sub-word">
              {"· "}
              <span className="settings-card-dot" data-tone={state.tone} aria-hidden="true" />
              {state.word}
            </span>
          </span>
        </small>
      </button>
      <span className="mh-end">
        <State {...state} />
      </span>
      <ChevronIcon className="mh-chev" aria-hidden="true" />
    </div>
  );
}

/** Its page: its state, the bots that work there, and Remove. */
export function WorkPage({
  machine,
  home,
  onRemove,
}: {
  machine: WorkMachine;
  home: string;
  onRemove: () => void;
}) {
  const bots = useBotsOn(machine);
  return (
    <div className="settings-cards mh-cards" data-testid="work-machine-page">
      <div className="facts settings-card">
        <div className="settings-card-row">
          {machine.connected ? (
            <State tone="ok" word={W.connectedWord} />
          ) : (
            <span className="settings-card-text">
              <span className="settings-card-title">{W.notConnected}</span>
              <small>{lastSeen(machine.lastSeenAt)}</small>
            </span>
          )}
        </div>
      </div>
      <h4 className="b-group">{W.botsHere}</h4>
      <div className="facts settings-card" data-testid="work-machine-bots">
        {bots.length === 0 ? (
          <div className="settings-card-row">
            <small>{W.noBotsHere}</small>
          </div>
        ) : (
          bots.map((bot) => (
            <div key={bot.id} className="settings-card-row">
              <span className="settings-card-title">{bot.name}</span>
            </div>
          ))
        )}
      </div>
      <button
        type="button"
        className="button mh-remove"
        data-tone="danger"
        data-size="sm"
        onClick={onRemove}
      >
        {W.removeCode(machine.name, home)}
      </button>
    </div>
  );
}

/**
 * Remove: it takes effect at once, while the computer is away too, and chooses no subscription.
 * It names the bots that need one on the engine's computer, and each bot's row says what it runs
 * on there after, as the engine lists it.
 */
export function WorkRemoveSheet({
  machine,
  home,
  onRemoved,
  onClose,
}: {
  machine: WorkMachine;
  home: string;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const { bots, accounts } = useClawtrateState();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void bridge.send({ type: "refreshAccounts" }).catch(() => {});
  }, [bridge]);
  const rows = bots.flatMap((bot) => {
    const listed = machine.bots.find((each) => each.id === bot.id);
    if (!listed) return [];
    const { subscription } = listed;
    const account =
      subscription === null
        ? null
        : accounts.accounts.find((each) => each.id === `${each.provider}:${subscription}`);
    const runsOn =
      subscription === null
        ? null
        : account
          ? subscriptionName(account, accounts.accounts)
          : subscription;
    return [{ id: bot.id, name: bot.name, runsOn }];
  });
  const lacking = rows.filter((row) => row.runsOn === null).map((row) => row.name);
  const line =
    rows.length === 0
      ? W.noBotsThere(machine.name, home)
      : `${lacking.length > 0 ? W.needSubscription(lacking, home) : W.workAtHome(rows.length, home)} ${W.foldersStay(rows.length, machine.name)}`;
  const remove = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    bridge
      .invoke({ type: "workMachineRemove", machineId: machine.id })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setBusy(false);
        if (answer.kind === "removed") onRemoved();
        else setFailed(true);
      });
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="work-remove-title"
      describedBy="work-remove-line"
      onClose={onClose}
      testId="work-machine-remove"
      role="alertdialog"
    >
      <div className="b-confirm">
        <h2 id="work-remove-title" tabIndex={-1}>
          {W.removeCodeTitle(machine.name, home)}
        </h2>
        <p id="work-remove-line">{line}</p>
        {rows.length > 0 && (
          <div className="facts settings-card mh-work-bots" data-testid="work-remove-bots">
            {rows.map((row) => (
              <div key={row.id} className="settings-card-row">
                <span className="settings-card-text">
                  <span className="settings-card-title">{row.name}</span>
                  <small>{row.runsOn ?? W.noSubscription}</small>
                </span>
              </div>
            ))}
          </div>
        )}
        {failed && (
          <p className="form-error" role="alert">
            {W.removeWorkFailed(machine.name)}
          </p>
        )}
        <div className="b-actions">
          <button type="button" className="button" data-b-focus onClick={onClose}>
            {W.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy || undefined}
            onClick={remove}
          >
            {busy ? W.removing : failed ? W.tryAgain : W.remove}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** The command the joining computer runs, with what the code came with; null with no address. */
const joinCommand = (code: Extract<WorkCode, { kind: "made" }>) =>
  code.host === null
    ? null
    : `clawtrate-engine work on && clawtrate-engine work join --address wss://${code.host} --engine ${code.engineId}${code.pin ? ` --pin ${code.pin}` : ""}`;

/**
 * Add a computer: a code another computer joins with, good once for 5 minutes, and where to use
 * it there; then setting one up over SSH, as before.
 */
export function AddPage({ home, onSsh }: { home: string; onSsh: () => void }) {
  const bridge = useBridge();
  const [code, setCode] = useState<WorkCode | null>(null);
  const [asking, setAsking] = useState(false);
  const { copied, copy } = useCopied();
  const make = () => {
    if (asking) return;
    setAsking(true);
    bridge
      .invoke({ type: "workCode" })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setAsking(false);
        setCode(answer);
      });
  };
  const made = code?.kind === "made" ? code : null;
  const command = made && joinCommand(made);
  return (
    <div className="settings-cards mh-cards" data-testid="add-computer">
      <div className="facts settings-card" data-testid="work-code">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">{W.workTitle}</span>
            {code?.kind === "failed" ? (
              <small role="alert">{W.codeFailed}</small>
            ) : made ? (
              <small>{W.goodOnce(clockTime(made.expiresAt))}</small>
            ) : (
              <small>{W.workLine(home)}</small>
            )}
          </span>
          {!made && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={asking || undefined}
              onClick={make}
            >
              {asking ? W.making : code ? W.tryAgain : W.makeCode}
            </button>
          )}
        </div>
        {made && (
          <div className="settings-card-row mh-work-code">
            <div className="fr-code" data-face="code">
              <code data-testid="work-code-text">{made.code}</code>
              <button
                type="button"
                className="button"
                data-variant="primary"
                onClick={() => void copy(made.code)}
              >
                <CopyFace copied={copied}>{FIRST_RUN_WORDS.copy}</CopyFace>
              </button>
            </div>
            {command === null ? (
              <small>{W.noAddress(home)}</small>
            ) : (
              <>
                <small>{W.joinThere}</small>
                <Code line={command} />
              </>
            )}
          </div>
        )}
      </div>
      <div className="facts settings-card">
        <div className="settings-card-row mh-row">
          <button type="button" className="mh-open" onClick={onSsh}>
            <span className="settings-card-title">{W.sshTitle}</span>
            <small>{W.sshLine}</small>
          </button>
          <ChevronIcon className="mh-chev" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
