// Settings › Computers, its list: where the bots live (each computer with its icon, how it is
// reached, its bots and its state, and the computers that run the bots of the one in use), then
// what is paired with that computer. A computer's row opens its page (`MachinesSection.tsx`), which
// has Switch and everything else it has; Add computer stands beside the page's title.
import type { Bot, ListedDevice, WorkMachine } from "@clawtrate/core";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BackgroundEngineCard } from "../BackgroundEngine.tsx";
import { letsPhonesIn } from "../access.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { homeInside } from "../computer-title.ts";
import { ChevronIcon, PhoneIcon, PlusIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { loadingWord, machineView, OTHER_WORDS, useWait } from "../OtherComputer.tsx";
import { Code } from "../setup/FirstRun.tsx";
import { MACHINES_WORDS as W } from "../setup/machine-words.ts";
import { LaptopIcon, ServerIcon } from "../setup/machine-icons.tsx";
import {
  entryKey,
  hereOffOf,
  howLine,
  IPhoneDownload,
  listState,
  Name,
  phonesLineOf,
  stateOf,
  SubState,
  type Machine,
  type Removed,
} from "../setup/MachinesSection.tsx";
import { WorkRow } from "../setup/WorkMachines.tsx";
import { botListStamp } from "../stamp.ts";
import {
  PageAction,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
} from "./parts.tsx";
import "./computers.css";

export const computersWords = {
  live: "Where your bots live",
  pairedWith: (name: string) => `Paired with ${name}`,
  noBots: "No bots yet",
  more: (count: number) => `and ${count} more`,
  paired: "Paired",
  add: "Add computer",
  // A row's line before its bots: this computer where the bots live, and one reached over SSH.
  thisDevice: "This device",
  ssh: "SSH",
  foot: "Open a computer to check its connection or switch to it.",
};

/**
 * The bots a computer's row names: the ones shown now for the computer in use once its engine has
 * answered with its list (`answered`), else those another's own record last gave. Null when nothing
 * is known of them, which the row then leaves out: none is said only of an engine that said so.
 */
export function botsOf(
  machine: Machine,
  shown: readonly Bot[],
  homes:
    | readonly { id: string; connected: boolean; connecting?: true; bots: readonly Bot[] }[]
    | undefined,
  answered: boolean,
): readonly Bot[] | null {
  if (machine.current) return answered ? shown : null;
  const home = homes?.find((each) => each.id === machine.homeId);
  if (!home || (home.bots.length === 0 && (!home.connected || home.connecting))) return null;
  return home.bots;
}

/**
 * The devices paired with the computer in use, other than this app, read as the page opens and
 * again on another connection, only where this app may manage them there (as its page's list
 * does). Null while nothing is paired, or nothing could be read; nothing is kept past the page.
 */
export function usePaired(canManage: boolean, connectedOn: string): ListedDevice[] | null {
  const bridge = useBridge();
  const [read, setRead] = useState<{ on: string; devices: ListedDevice[] } | null>(null);
  useEffect(() => {
    if (!canManage) return;
    let open = true;
    bridge.invoke({ type: "pairedDevices" }).then(
      (answer) => {
        if (open && answer.kind === "listed")
          setRead({
            on: connectedOn,
            devices: answer.devices.filter((device) => device.id !== answer.self),
          });
      },
      () => {},
    );
    return () => {
      open = false;
    };
  }, [bridge, canManage, connectedOn]);
  return canManage && read?.on === connectedOn && read.devices.length > 0 ? read.devices : null;
}

/** The most bots a row names; past it, the first ones and how many more. */
const NAMED = 6;
/** A computer's bots as its row and its page name them, or that there are none yet. */
export function botsNamed(bots: readonly Bot[] | null): string | null {
  if (bots === null) return null;
  if (bots.length === 0) return computersWords.noBots;
  const names = bots.map((bot) => bot.name);
  if (names.length <= NAMED) return names.join(", ");
  return `${names.slice(0, NAMED - 1).join(", ")} ${computersWords.more(names.length - NAMED + 1)}`;
}
/** The same, after a row's line. */
export function botsLine(bots: readonly Bot[] | null): string | null {
  const named = botsNamed(bots);
  return named === null ? null : ` · ${named}`;
}

/** Add a computer, beside the page's title; the keyboard comes back to it from a computer added. */
export function AddComputer({ added, onAdd }: { added: boolean; onAdd: () => void }) {
  return (
    <button
      type="button"
      className="button mh-add"
      data-variant="primary"
      autoFocus={added}
      onClick={onAdd}
    >
      <PlusIcon aria-hidden="true" />
      {computersWords.add}
    </button>
  );
}

export function ComputersList({
  machines,
  here,
  work,
  hereState,
  phones,
  removed,
  from = null,
  onOpen,
  onWork,
  onPhone,
  add,
}: {
  machines: readonly Machine[];
  /** This computer, as a sentence names it. */
  here: string;
  /** The computers that run the bots of the one where they live now, listed after it. */
  work: readonly WorkMachine[];
  /** This computer's own state, while the bots live here. */
  hereState: ReactNode;
  phones: boolean;
  removed: Removed | null;
  /** Back from this computer's page (`entryKey`): the keyboard comes back to its row. */
  from?: string | null;
  onOpen: (machine: Machine) => void;
  onWork: (machine: WorkMachine) => void;
  /** Your iPhone, with nothing paired: the page of the computer the bots live on, its code made. */
  onPhone: () => void;
  /** Add computer, beside the title. */
  add: ReactNode;
}) {
  const bridge = useBridge();
  const infoId = useId();
  const { connection, discovery, bots, botHomes } = useClawtrateState();
  const wait = useWait(connection);
  // Once the host stopped trying it, not connected, its bots shown or not.
  const waiting = connection.otherComputer?.current
    ? connection.wait?.gaveUp
      ? W.notConnected
      : loadingWord(machineView({ connection, discovery }, wait.now, wait.trying))
    : null;
  const living = machines.find((each) => each.current)!;
  // The computer the bots live on, as its phones' line names it: this Mac is this Mac, either side.
  const livingName = living.kind === "here" || living.thisMac ? here : living.name;
  const answered = botListStamp(connection, discovery) !== null;
  // Retry goes once its computer answers: the keyboard, left nowhere, goes to that computer's row.
  const retried = useRef<{ button: Element; row: Element | null } | null>(null);
  useEffect(() => {
    const was = retried.current;
    if (!was || was.button.isConnected) return;
    retried.current = null;
    if (document.activeElement === document.body)
      was.row?.querySelector<HTMLElement>(".mh-open")?.focus();
  });
  const paired = usePaired(
    connection.canManage,
    `${connection.gatewayId} ${connection.target} ${connection.hello}`,
  );
  // What is paired is shown to who may read it; connecting a phone, to who may let one in.
  const phoneGroup = phones && (paired || letsPhonesIn(connection));
  return (
    <div className="cp-list">
      <SettingsPage>
        {add && <PageAction>{add}</PageAction>}
        <BackgroundEngineCard />
        {removed && (
          <p className="settings-note mh-removed" role="status" data-testid="machine-removed">
            {removed.line}
            {(removed.lingerOffCommand || removed.tailscaleOff) && (
              <>
                <InfoTip id={infoId} about={removed.line} />
                <InfoCard id={infoId} block>
                  {/* What the line speaks of comes first. */}
                  {removed.tailscaleOff && (
                    <>
                      {removed.tailscaleOff.line}
                      {removed.tailscaleOff.commands.map((command) => (
                        <Code key={command} line={command} />
                      ))}
                    </>
                  )}
                  {removed.lingerOffCommand && (
                    <>
                      {W.lingering}
                      <Code line={removed.lingerOffCommand} />
                    </>
                  )}
                </InfoCard>
              </>
            )}
          </p>
        )}
        {/* The page's one grey sentence closes its last group. */}
        <SettingsGroup heading={computersWords.live} foot={phoneGroup ? null : computersWords.foot}>
          <SettingsCard testId="machines">
            {machines.map((machine) => {
              const { homeId } = machine;
              const waitingHere = machine.current ? waiting : null;
              const named = botsLine(botsOf(machine, bots, botHomes, answered));
              const sub =
                // While the bots live here its state is Settings' own, which stays at the row's end.
                machine.kind === "here" && machine.current ? null : (
                  <SubState
                    machine={machine}
                    waiting={waitingHere}
                    own={machine.thisMac === true || named !== null}
                  />
                );
              // This Mac's background side's state is on a line of its own at phone width.
              const line = machine.thisMac ? (
                `${W.keepsWorking}${named ?? "."}`
              ) : (
                <>
                  {(machine.how === "ssh" ? computersWords.ssh : howLine(machine)) ??
                    (machine.current ? (
                      computersWords.thisDevice
                    ) : (
                      <>
                        {hereOffOf(machine, connection)}
                        {/* No full stop where bots or its state follow on the same line. */}
                        {named === null &&
                          (stateOf(machine, null) ? <span className="mh-stop">.</span> : ".")}
                      </>
                    ))}
                  {named}
                </>
              );
              const words = (
                <>
                  <span className="sp-title">
                    <Name machine={machine} />
                  </span>
                  <span className="sp-line">
                    {line}
                    {sub}
                  </span>
                </>
              );
              return (
                <Fragment key={homeId ?? `${machine.kind} ${machine.name}`}>
                  <div className="sp-row mh-row" data-machine={machine.kind}>
                    <span className="sp-icon" data-tile="" aria-hidden="true">
                      {machine.kind === "here" || machine.thisMac ? <LaptopIcon /> : <ServerIcon />}
                    </span>
                    <button
                      type="button"
                      className="mh-open sp-words"
                      autoFocus={from === entryKey(machine)}
                      onClick={() => onOpen(machine)}
                    >
                      {words}
                    </button>
                    {machine.current ? (
                      machine.kind === "here" ? (
                        hereState
                      ) : (
                        listState(machine, waiting)
                      )
                    ) : (
                      <>
                        {listState(machine, null)}
                        {/* One whose session ended, or that didn't show its key, is connected again
                            from its page, never here. */}
                        {machine.state === "offline" &&
                          homeId &&
                          !machine.connecting &&
                          !machine.keyFound && (
                            <button
                              type="button"
                              className="button"
                              data-size="sm"
                              aria-label={`Retry ${homeInside(machine)}`}
                              onClick={({ currentTarget: button }) => {
                                retried.current = { button, row: button.closest(".mh-row") };
                                void bridge.send({ type: "retryBotHome", homeId });
                              }}
                            >
                              Retry
                            </button>
                          )}
                      </>
                    )}
                    <ChevronIcon className="mh-chev sp-chevron" aria-hidden="true" />
                  </div>
                  {machine.current &&
                    work.map((each) => (
                      <WorkRow key={each.id} machine={each} onOpen={() => onWork(each)} />
                    ))}
                </Fragment>
              );
            })}
          </SettingsCard>
        </SettingsGroup>
        {phoneGroup &&
          (paired ? (
            // What is paired, by name: a press opens the computer's page, where each is listed.
            <SettingsGroup
              heading={computersWords.pairedWith(livingName)}
              foot={computersWords.foot}
            >
              <SettingsCard>
                <SettingsOpenRow
                  icon={<PhoneIcon />}
                  tile
                  title={OTHER_WORDS.phones}
                  line={paired.map((device) => device.name).join(", ")}
                  value={computersWords.paired}
                  onOpen={() => onOpen(living)}
                  testId="settings-your-phone"
                />
              </SettingsCard>
            </SettingsGroup>
          ) : (
            <SettingsGroup foot={computersWords.foot}>
              <SettingsCard>
                <SettingsOpenRow
                  icon={<PhoneIcon />}
                  tile
                  title={W.yourPhone}
                  line={phonesLineOf(living, here)}
                  onOpen={onPhone}
                  testId="settings-your-phone"
                />
              </SettingsCard>
            </SettingsGroup>
          ))}
        <div className="sp-group">
          <IPhoneDownload />
        </div>
      </SettingsPage>
    </div>
  );
}
