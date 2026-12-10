// Settings › Machines, on the engine in the desktop app: where the bots live (tagged "Your bots"),
// the other machines with Switch, Add a machine, and a phone. A machine's row opens its page: its
// state, what its bots run on, a phone, and Details. A machine is this computer,
// the one added over SSH (`connection.machine.kept`), or the one added with a setup code
// (`connection.otherComputer`); the host holds each, and these screens draw what they are given.
import type { ConnectionState, FoundMachine, OtherComputer } from "@clawtrate/core";
import { useEffect, useState, type ReactNode } from "react";
import type { SectionView } from "../bots/AccountsSection.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { ConnectPhoneButton, phoneOffered } from "../ConnectPhone.tsx";
import { ThisMacPhoneCards, ThisMacSharing, wifiOffered } from "../ThisMacPhone.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { notAvailableWords } from "../NotAvailable.tsx";
import {
  CantReachCard,
  EndedCard,
  ForgetDialog,
  OtherPhone,
  otherState,
  OTHER_WORDS,
} from "../OtherComputer.tsx";
import { requestAgentsPage } from "./agents-page.ts";
import { FIRST_RUN_WORDS } from "./first-run-words.ts";
import { AddIcon, LaptopIcon, ServerIcon } from "./machine-icons.tsx";
import { MACHINES_WORDS as W } from "./machine-words.ts";
import { tailscaleName, WhereBotsLive } from "./WhereBotsLive.tsx";

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One machine as the section lists it. */
export type Machine = {
  kind: "here" | "ssh" | "code";
  name: string;
  /** Where the bots live: the app works with this one's bots now. */
  current: boolean;
  /** How it connects; null for this computer. */
  how: keyof typeof W.how | null;
  /** Its connection, where the app knows it: only the one in use, or one let go there. */
  state: "connected" | "trying" | "ended" | null;
};

/** The machines, the one where the bots live first. Before the merge, one other at a time. */
export function machinesOf(connection: ConnectionState, found: readonly FoundMachine[]): Machine[] {
  const here = hereOf(connection);
  const kept = connection.machine?.kept ?? null;
  const onMachine = kept?.current === true;
  // While the SSH machine is in use, `otherComputer` is that machine.
  const other = onMachine ? null : (connection.otherComputer ?? null);
  const live = otherState(connection);
  const list: Machine[] = [
    { kind: "here", name: here, current: !onMachine && !other?.current, how: null, state: null },
  ];
  if (kept)
    list.push({
      kind: "ssh",
      name: kept.name,
      current: onMachine,
      how: tailscaleName(kept.name, found) ? "tailscale" : "ssh",
      state: onMachine ? live : null,
    });
  if (other)
    list.push({
      kind: "code",
      name: other.name,
      current: other.current,
      how: "code",
      state: other.current ? live : null,
    });
  return [...list.filter((each) => each.current), ...list.filter((each) => !each.current)];
}

/** This computer as the app says it: "this Mac", "this PC". */
const hereOf = (connection: ConnectionState) =>
  connection.otherComputer?.here ?? connection.computer ?? "this computer";

function Mark({ kind }: { kind: Machine["kind"] }) {
  return (
    <span className="other-mark" aria-hidden="true">
      {kind === "here" ? <LaptopIcon /> : <ServerIcon />}
    </span>
  );
}

function Name({ machine }: { machine: Machine }) {
  return (
    <>
      {machine.kind === "here" ? sentence(machine.name) : machine.name}
      {machine.current && <span className="mh-tag">{W.yourBots}</span>}
    </>
  );
}

/** The state at a row's right end: a dot and its words. */
function State({ tone, children }: { tone?: "ok" | "danger"; children: ReactNode }) {
  return (
    <span className="settings-card-state" data-testid="machine-state">
      <span className="settings-card-dot" data-tone={tone} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Where the bots live: the words at its row's end, as the rail says them. */
function listState(machine: Machine) {
  if (machine.state === "connected") return <State tone="ok">{W.connectedWord}</State>;
  if (machine.state === "trying") return <State>{OTHER_WORDS.trying}</State>;
  if (machine.state === "ended") return <State tone="danger">{W.notConnected}</State>;
  return null;
}

/** Panel 9: the machines, Add a machine, and a phone for where the bots live. */
function MachinesList({
  machines,
  hereState,
  phones,
  onOpen,
  onAdd,
  onPhones,
}: {
  machines: readonly Machine[];
  /** This computer's own state, while the bots live here. */
  hereState: ReactNode;
  phones: boolean;
  onOpen: (machine: Machine) => void;
  onAdd: () => void;
  onPhones: () => void;
}) {
  const bridge = useBridge();
  const { bots } = useClawtrateState();
  const living = machines.find((each) => each.current)!;
  const use = (machine: Machine) =>
    void bridge.send(
      machine.kind === "ssh"
        ? { type: "machineUse", computer: "machine" }
        : { type: "otherComputerUse", computer: machine.kind === "code" ? "other" : "this" },
    );
  return (
    <div className="settings-cards mh-cards">
      <div className="facts settings-card" data-testid="machines">
        {machines.map((machine) => {
          // This computer has a page only while the bots live here.
          const opens = machine.kind !== "here" || machine.current;
          const line =
            machine.how === null
              ? `${machine.current && bots.length === 0 ? `${W.noBots} ` : ""}${W.hereOff(machine.name)}`
              : sentence(W.how[machine.how]);
          return (
            <div
              key={machine.kind}
              className="settings-card-row mh-row"
              data-machine={machine.kind}
            >
              <Mark kind={machine.kind} />
              {opens ? (
                <button type="button" className="mh-open" onClick={() => onOpen(machine)}>
                  <span className="settings-card-title">
                    <Name machine={machine} />
                  </span>
                  <small>{line}</small>
                </button>
              ) : (
                <span className="settings-card-text">
                  <span className="settings-card-title">
                    <Name machine={machine} />
                  </span>
                  <small>{line}</small>
                </span>
              )}
              {machine.current ? (
                machine.kind === "here" ? (
                  hereState
                ) : (
                  listState(machine)
                )
              ) : (
                <>
                  {machine.state === "ended" && listState(machine)}
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => use(machine)}
                  >
                    {W.switch}
                  </button>
                </>
              )}
              {opens && <ChevronIcon className="mh-chev" aria-hidden="true" />}
            </div>
          );
        })}
        <div className="settings-card-row mh-row">
          <span className="other-mark" aria-hidden="true">
            <AddIcon />
          </span>
          <button type="button" className="mh-open" onClick={onAdd}>
            <span className="settings-card-title">{W.add}</span>
            <small>{W.addLine}</small>
          </button>
          <ChevronIcon className="mh-chev" aria-hidden="true" />
        </div>
      </div>
      {phones && (
        <div className="facts settings-card">
          <div className="settings-card-row mh-row">
            <button type="button" className="mh-open" onClick={onPhones}>
              <span className="settings-card-title">{OTHER_WORDS.phones}</span>
              <small>{W.phonesLine(living.name)}</small>
            </button>
            <ChevronIcon className="mh-chev" aria-hidden="true" />
          </div>
        </div>
      )}
    </div>
  );
}

/** A row the engine doesn't answer yet: one grey line, which names it, and nothing to press. */
function NotYetRow() {
  return (
    <div className="b-row" data-testid="not-yet">
      <span className="b-row-main">
        <small>{notAvailableWords(W.phoneLater)}</small>
      </span>
    </div>
  );
}

/** A machine's page: its state, what its bots run on, a phone, Details, and Forget. */
export function MachinePage({
  machine,
  connection,
  here,
  hereState,
  other,
  onDetails,
  onForget,
  onClose,
}: {
  machine: Machine;
  connection: ConnectionState;
  here: string;
  hereState: ReactNode;
  /** The other computer as the connection gives it, for its cards. */
  other: OtherComputer | null;
  onDetails: (() => void) | null;
  onForget: () => void;
  /** Closes Settings, for the agents page. */
  onClose: () => void;
}) {
  const bridge = useBridge();
  const { engineAgents } = useClawtrateState();
  const live = machine.current && (machine.kind === "here" || machine.state === "connected");
  const state =
    machine.kind === "here" ? (
      <div className="facts settings-card">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{W.hereOn(here)}</span>
          </span>
          {machine.current && hereState}
        </div>
        {live && <AgentsRow onClose={onClose} agents={engineAgents?.length ?? 0} />}
      </div>
    ) : machine.state === "trying" && other ? (
      <CantReachCard other={other} />
    ) : machine.state === "ended" && other ? (
      <EndedCard other={other} />
    ) : machine.state === "connected" ? (
      <div className="facts settings-card">
        <div className="settings-card-row">
          <State tone="ok">{W.connected(W.how[machine.how!])}</State>
        </div>
        <AgentsRow onClose={onClose} agents={engineAgents?.length ?? 0} />
      </div>
    ) : machine.kind === "ssh" && machine.state === null ? (
      // Plain words: nothing is known of its connection while the app isn't working with it.
      <div className="facts settings-card">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title">{W.notInUse}</span>
          </span>
        </div>
      </div>
    ) : null;
  return (
    <div className="settings-cards mh-cards" data-testid="machine-page">
      {state}
      {live && (
        <>
          <h4 className="b-group">{OTHER_WORDS.phones}</h4>
          {machine.kind === "code" && other ? (
            <OtherPhone other={other} />
          ) : machine.kind === "here" && wifiOffered(bridge.info, connection) ? (
            // This Mac's own engine: a code for the same Wi-Fi, then Sharing under it.
            <>
              <ThisMacPhoneCards connection={connection} />
              <ThisMacSharing connection={connection} />
            </>
          ) : (
            <div className="facts settings-card">
              {machine.kind === "here" && phoneOffered(bridge.info ?? {}, connection) ? (
                <ConnectPhoneButton />
              ) : (
                <NotYetRow />
              )}
            </div>
          )}
        </>
      )}
      {onDetails && (
        <div className="facts settings-card">
          <div>
            <button type="button" className="b-open settings-card-row" onClick={onDetails}>
              <span className="settings-card-text">
                <span className="settings-card-title">{W.details}</span>
              </span>
              <span className="settings-card-open" aria-hidden="true">
                <ChevronIcon />
              </span>
            </button>
          </div>
        </div>
      )}
      {machine.kind === "code" && (
        <button
          type="button"
          className="button mh-remove"
          data-tone="danger"
          data-size="sm"
          onClick={onForget}
        >
          {OTHER_WORDS.forget(machine.name)}
        </button>
      )}
    </div>
  );
}

/** What the bots run on, the first run's page, opened again. */
function AgentsRow({ agents, onClose }: { agents: number; onClose: () => void }) {
  const { connection } = useClawtrateState();
  if (!connection.canAdmin || agents === 0) return null;
  return (
    <div>
      <button
        type="button"
        className="b-open settings-card-row"
        data-page="agents"
        onClick={() => {
          if (requestAgentsPage()) onClose();
        }}
      >
        <span className="settings-card-text">
          <span className="settings-card-title">{FIRST_RUN_WORDS.again}</span>
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}

type At =
  | { page: "list" }
  | { page: "machine"; kind: Machine["kind"] }
  | { page: "details"; kind: Machine["kind"] };

/**
 * The section's view, one level at a time: the list, a machine's page, and its Details. `hereState`
 * is this computer's state as Settings says it; `toNav` goes back to Settings' list.
 */
export function useEngineMachines({
  active,
  connection,
  hereState,
  toNav,
  onClose,
}: {
  active: boolean;
  connection: ConnectionState;
  hereState: ReactNode;
  toNav: ReactNode;
  onClose: () => void;
}): SectionView {
  const bridge = useBridge();
  const [at, setAt] = useState<At>({ page: "list" });
  const [forgetting, setForgetting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [found, setFound] = useState<readonly FoundMachine[]>([]);
  const keptName = connection.machine?.kept?.name ?? null;
  // How an SSH machine connects comes from where it was found: listed only, nothing dialled.
  useEffect(() => {
    if (!active || keptName === null) return;
    let current = true;
    bridge.invoke({ type: "machinesFound" }).then(
      (machines) => current && setFound(machines),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [active, bridge, keptName]);
  const here = hereOf(connection);
  const machines = machinesOf(connection, found);
  const shown = at.page === "list" ? null : machines.find((each) => each.kind === at.kind);
  // A machine no longer listed (forgotten) takes the page back to the list.
  const page = shown ? at : ({ page: "list" } as const);
  const other = connection.otherComputer ?? null;
  const back = (to: At, label: string) => (
    <button
      type="button"
      className="icon-button b-back"
      data-variant="quiet"
      aria-label={`Back to ${label}`}
      onClick={() => setAt(to)}
    >
      <BackIcon />
    </button>
  );
  const sheets = (
    <>
      {forgetting && shown?.kind === "code" && other && (
        <ForgetDialog other={other} onClose={() => setForgetting(false)} />
      )}
      {adding && (
        <WhereBotsLive
          here={here}
          run={connection.machine?.run ?? null}
          adding
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
  if (page.page === "list" || !shown)
    return {
      title: W.name,
      back: toNav,
      foot: null,
      body: (
        <>
          <MachinesList
            machines={machines}
            hereState={hereState}
            phones={machines[0]!.kind === "here" || machines[0]!.state === "connected"}
            onOpen={(machine) => setAt({ page: "machine", kind: machine.kind })}
            onAdd={() => setAdding(true)}
            onPhones={() => setAt({ page: "machine", kind: machines[0]!.kind })}
          />
          {sheets}
        </>
      ),
    };
  const name = shown.kind === "here" ? sentence(shown.name) : shown.name;
  const version = shown.current ? connection.serverVersion : null;
  if (page.page === "details")
    return {
      title: W.details,
      back: back({ page: "machine", kind: shown.kind }, name),
      foot: null,
      body: (
        <dl className="facts" data-testid="gateway-facts">
          <div>
            <dt>Version</dt>
            <dd>{version}</dd>
          </div>
        </dl>
      ),
    };
  return {
    title: (
      <span className="mh-head">
        <Mark kind={shown.kind} />
        <span className="mh-head-name">{name}</span>
        {shown.current && <span className="mh-tag">{W.yourBots}</span>}
      </span>
    ),
    back: back({ page: "list" }, W.name),
    foot: null,
    body: (
      <>
        <MachinePage
          machine={shown}
          connection={connection}
          here={here}
          hereState={hereState}
          other={shown.kind === "here" ? null : other}
          onDetails={version ? () => setAt({ page: "details", kind: shown.kind }) : null}
          onForget={() => setForgetting(true)}
          onClose={onClose}
        />
        {sheets}
      </>
    ),
  };
}
