// The first run's first page on the engine, "Where your bots live": the person's machines as found
// (listed only, nothing dialled until a press), this computer, and another machine by its SSH name
// or a setup code. Use ‹name› and Add set Clawtrate up there; the host does it, and the page reads
// `connection.machine.run` only for a name ssh can't use or a Windows machine, said under the field.
// Once a run is done the app is on that machine, and the first run goes on there (`FirstRun`).
import { firstChoice, type FoundMachine, type MachineRun } from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Creature } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { useOpenOtherComputer } from "../OtherComputer.tsx";
import { AddIcon, LaptopIcon, ServerIcon } from "./machine-icons.tsx";
import { MACHINE_WORDS as W, stoppedAt, stopWords } from "./machine-words.ts";
import "./first-run.css";

const HERO = firstChoice("clawling", "blue");

function Mark({ children }: { children: ReactNode }) {
  return (
    <span className="fr-mark wbl-mark" aria-hidden="true">
      {children}
    </span>
  );
}

function Button({
  primary = false,
  onClick,
  disabled,
  children,
}: {
  primary?: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      data-variant={primary ? "primary" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Panel 1: the machines found, this computer, and another machine. Nothing is picked. */
export function MachinesList({
  here,
  found,
  onUse,
  onThisMac,
  onAnother,
  onSkip,
}: {
  here: string;
  found: readonly FoundMachine[];
  onUse: (name: string) => void;
  onThisMac: () => void;
  onAnother: () => void;
  onSkip: () => void;
}) {
  const usable = found.filter((each) => !each.windows);
  const windows = found.filter((each) => each.windows);
  return (
    <div className="fr-page">
      <div className="fr-hero">
        <Creature choice={HERO} />
        <h2 id="first-run-title" tabIndex={-1}>
          {W.welcome}
        </h2>
        <p>{W.lead}</p>
      </div>
      <div className="fr-part">
        <h3>{W.part}</h3>
        <span className="fr-note">{W.more}</span>
      </div>
      <ul className="fr-card">
        {usable.map((each) => (
          <li key={each.name} className="fr-agent" data-machine={each.name}>
            <div className="fr-row">
              <Mark>
                <ServerIcon />
              </Mark>
              <div className="fr-grow">
                <p className="fr-name">{each.name}</p>
                <p className="fr-line">{W.found(each.from)}</p>
              </div>
              <Button onClick={() => onUse(each.name)}>{W.choose(each.name)}</Button>
            </div>
          </li>
        ))}
        <li className="fr-agent" data-machine="here">
          <div className="fr-row">
            <Mark>
              <LaptopIcon />
            </Mark>
            <div className="fr-grow">
              <p className="fr-name">{W.here(here)}</p>
              <p className="fr-line">{W.hereLine(here)}</p>
            </div>
            <Button onClick={onThisMac}>{W.choose(here)}</Button>
          </div>
        </li>
        {windows.map((each) => (
          <li key={each.name} className="fr-agent" data-machine={each.name} data-off="">
            <div className="fr-row">
              <Mark>
                <ServerIcon />
              </Mark>
              <div className="fr-grow">
                <p className="fr-name">{each.name}</p>
                <p className="fr-line">{W.windows}</p>
              </div>
            </div>
          </li>
        ))}
        <li className="fr-agent">
          <button type="button" className="fr-row wbl-open" onClick={onAnother}>
            <Mark>
              <AddIcon />
            </Mark>
            <span className="fr-grow">
              <span className="fr-name">{W.another}</span>
              <span className="fr-line">{W.anotherLine}</span>
            </span>
            <ChevronIcon className="wbl-chev" />
          </button>
        </li>
      </ul>
      <div className="fr-foot">
        <button type="button" className="fr-quiet" onClick={onSkip}>
          {W.skip}
        </button>
        <span className="fr-sp" />
        <button type="button" className="button" data-variant="primary" disabled>
          {W.start}
        </button>
      </div>
    </div>
  );
}

/**
 * Panel 4: the machine's SSH name, or a setup code. `said`: under the field, a refusal of the name
 * (its ring in the error colour), or plain words for a machine Clawtrate can't run bots on. Either
 * way Add is greyed until the name changes.
 */
export function AddMachine({
  name,
  said,
  onName,
  onAdd,
  onSetupCode,
  onClose,
}: {
  name: string;
  said: { words: string; refused: boolean } | null;
  onName: (name: string) => void;
  onAdd: () => void;
  onSetupCode: () => void;
  onClose: () => void;
}) {
  const ledeId = useId();
  const errorId = useId();
  return (
    <div className="b-confirm other-sheet">
      <div className="other-sheet-head">
        <h2 id="add-machine-title" tabIndex={-1}>
          {W.addTitle}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          title="Close"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <p id={ledeId}>{W.addLede}</p>
      <div className="other-field" data-refused={said?.refused ? "" : undefined}>
        <input
          type="text"
          aria-labelledby={ledeId}
          aria-invalid={said?.refused || undefined}
          aria-describedby={said ? errorId : undefined}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={name}
          data-b-focus
          onChange={(event) => onName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onAdd();
          }}
        />
      </div>
      {said && (
        <p
          className={said.refused ? "b-field-error" : "wbl-said"}
          id={errorId}
          role={said.refused ? "alert" : "status"}
        >
          {said.words}
        </p>
      )}
      <div className="b-actions other-sheet-foot wbl-add-foot">
        <button type="button" className="fr-quiet wbl-code" onClick={onSetupCode}>
          {W.setupCode}
          <ChevronIcon />
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          aria-disabled={name.trim() === "" || said !== null || undefined}
          onClick={onAdd}
        >
          {W.add}
        </button>
      </div>
      <p className="other-fine">{W.addFine}</p>
    </div>
  );
}

type View = { at: "list" } | { at: "add"; name: string } | { at: "run"; name: string };

/**
 * Panels 1 and 4, until a run is done. `run` is the connection's; `here` is this computer as the
 * app says it. Use this Mac goes on to the first run here; Skip for now closes it.
 */
export function WhereBotsLive({
  here,
  run,
  onThisMac,
  onClose,
}: {
  here: string;
  run: MachineRun | null;
  onThisMac: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const openSetupCode = useOpenOtherComputer();
  const [found, setFound] = useState<readonly FoundMachine[]>([]);
  const [view, setView] = useState<View>({ at: "list" });
  // Listed once, from the person's own settings: nothing is dialled.
  useEffect(() => {
    let current = true;
    bridge.invoke({ type: "machinesFound" }).then(
      (machines) => current && setFound(machines),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [bridge]);
  const add = (name: string) => {
    const given = name.trim();
    if (given === "") return;
    setView({ at: "run", name: given });
    void bridge.send({ type: "machineAdd", name: given });
  };
  const mine = view.at === "run" && run?.name === view.name ? run : null;
  const stop = mine?.status === "stopped" ? stoppedAt(mine) : null;
  const words = mine && stop ? stopWords(mine, stop) : null;
  // A name ssh can't use, or a Windows machine: said under the field, where another can be typed.
  const field = view.at === "add" ? { name: view.name, said: null } : null;
  const refused =
    view.at === "run" && words?.field
      ? { name: view.name, said: { words: words.title, refused: words.field === "refused" } }
      : field;
  // Add a machine is a sheet over the machines.
  return (
    <>
      <Dialog
        key="list"
        kind="page"
        labelledBy="first-run-title"
        onClose={onClose}
        testId="where-bots-live"
      >
        <MachinesList
          here={here}
          found={found}
          onUse={add}
          onThisMac={onThisMac}
          onAnother={() => setView({ at: "add", name: "" })}
          onSkip={onClose}
        />
      </Dialog>
      {refused && (
        <Dialog
          kind="confirm"
          labelledBy="add-machine-title"
          onClose={() => setView({ at: "list" })}
          testId="add-machine"
        >
          <AddMachine
            name={refused.name}
            said={refused.said}
            onName={(name) => setView({ at: "add", name })}
            onAdd={() => {
              // Greyed until the name changes: the same name says the same again.
              if (refused.said === null) add(refused.name);
            }}
            onSetupCode={() => openSetupCode()}
            onClose={() => setView({ at: "list" })}
          />
        </Dialog>
      )}
    </>
  );
}
