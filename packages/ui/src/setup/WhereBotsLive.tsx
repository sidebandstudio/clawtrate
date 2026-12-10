// The first run's first page on the engine, "Where your bots live": the person's machines as found
// (listed only, nothing dialled until a press), this computer, and another machine by its SSH name
// or a setup code. Use ‹name› and Add set Clawtrate up there a step at a time; the host does it and
// the page draws `connection.machine.run` alone, each result only as the desk's line for its state.
// Once a run is done the app is on that machine, and the first run goes on there (`FirstRun`).
import { firstChoice, type FoundMachine, type MachineRun } from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Creature } from "../Avatar.tsx";
import { CommandText } from "../CommandText.tsx";
import { useBridge } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { ChevronIcon, CloseIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { isTailscaleHost, useOpenOtherComputer } from "../OtherComputer.tsx";
import { Code } from "./FirstRun.tsx";
import { AddIcon, LaptopIcon, ServerIcon } from "./machine-icons.tsx";
import {
  MACHINE_STEPS,
  MACHINE_WORDS as W,
  stoppedAt,
  stopWords,
  unknownStop,
  type LinePart,
  type StopWords,
} from "./machine-words.ts";
import "./first-run.css";

const HERO = firstChoice("clawling", "blue");

/** A name ssh reaches over Tailscale: found there, or a Tailscale address. */
export const tailscaleName = (name: string, found: readonly FoundMachine[]) =>
  isTailscaleHost(name) ||
  found.some((each) => each.name === name && each.from.includes("tailscale"));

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

/** A line's words, a command among them in its own face. */
function Line({ parts }: { parts: readonly LinePart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        typeof part === "string" ? part : <code key={index}>{part.command}</code>,
      )}
    </>
  );
}

/** "Show what runs": the commands the host says a step runs there, unfolded in place. */
export function ShowRuns({ step, open: opened = false }: { step: string; open?: boolean }) {
  const bridge = useBridge();
  const [open, setOpen] = useState(opened);
  const [lines, setLines] = useState<readonly string[] | null>(null);
  const listId = useId();
  useEffect(() => {
    if (!open) return;
    let current = true;
    bridge.invoke({ type: "machineShown", step }).then(
      (shown) => current && setLines(shown),
      () => current && setLines([]),
    );
    return () => {
      current = false;
    };
  }, [bridge, open, step]);
  return (
    <>
      <button
        type="button"
        className="fr-link wbl-unfold"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
      >
        {W.showRuns}
        <ChevronIcon />
      </button>
      {open && lines !== null && lines.length > 0 && (
        <ol className="wbl-runs" id={listId}>
          {lines.map((line, index) => (
            <li key={index}>
              <code>
                <CommandText command={line} />
              </code>
            </li>
          ))}
        </ol>
      )}
    </>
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

/** One of panel 2's steps: done, now or later. */
function Step({
  n,
  at,
  title,
  line,
  children,
}: {
  n: number;
  at: "now" | "done" | "later";
  title?: ReactNode;
  line?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="fr-step" data-at={at}>
      <span className="fr-num" aria-hidden="true">
        {at === "done" ? "✓" : n}
      </span>
      <div className="fr-grow">
        {title && (
          <p className="fr-title">
            {at === "now" ? <span className="fr-shim">{title}</span> : title}
          </p>
        )}
        {line && <p className="fr-line">{line}</p>}
        {children}
      </div>
    </li>
  );
}

/** A result's field, when it is the package's checked text. */
const textOf = (result: unknown, field: string): string | null => {
  const value = (result as Record<string, unknown> | undefined)?.[field];
  return typeof value === "string" ? value : null;
};

/** Panel 2: the four steps, as the run is now. */
export function RunSteps({ run, here }: { run: MachineRun; here: string }) {
  const { name, results } = run;
  const index = Math.max(0, MACHINE_STEPS.indexOf(run.step as (typeof MACHINE_STEPS)[number]));
  const at = (step: number) =>
    step < index ? ("done" as const) : step === index ? ("now" as const) : ("later" as const);
  const user = textOf(results.reach, "user");
  const kept = results.keepRunning;
  const phone = kept?.state === "running" && (kept as { phone?: unknown }).phone != null;
  const titles = W.steps(name, here);
  const shown = (step: number) =>
    at(step) === "now" && <ShowRuns key={run.step} step={MACHINE_STEPS[step]!} />;
  return (
    <ul className="fr-card">
      <li className="fr-agent">
        <div className="fr-row">
          <Mark>
            <ServerIcon />
          </Mark>
          <div className="fr-grow">
            <p className="fr-name">{name}</p>
            <p className="fr-line">{W.step(index + 1)}</p>
          </div>
        </div>
        <ol className="fr-steps">
          <Step
            n={1}
            at={at(0)}
            title={titles[0]![at(0)]}
            line={
              at(0) === "now"
                ? W.connectingLine
                : at(0) === "done" && user
                  ? W.connectedLine(user)
                  : undefined
            }
          >
            {shown(0)}
          </Step>
          <Step
            n={2}
            at={at(1)}
            title={titles[1]![at(1)]}
            line={at(1) === "later" ? undefined : W.installingLine}
          >
            {shown(1)}
          </Step>
          <Step
            n={3}
            at={at(2)}
            title={titles[2]![at(2)]}
            line={
              kept?.state === "no-session"
                ? W.noSession(name)
                : phone
                  ? `${W.keepRunningLine(name)} ${W.phone}`
                  : W.keepRunningLine(name)
            }
          >
            {shown(2)}
          </Step>
          <Step n={4} at={at(3)} title={titles[3]![at(3)]}>
            {shown(3)}
          </Step>
        </ol>
      </li>
    </ul>
  );
}

/** Panel 5: what stopped the run, then the one thing to do. */
export function RunStopped({
  words,
  titleId,
  onAgain,
}: {
  words: StopWords;
  titleId: string;
  onAgain: () => void;
}) {
  const infoId = useId();
  const { button } = words;
  const oneLine = !words.line && !words.code && !button && !words.shown;
  return (
    <ul className="fr-card">
      <li className="fr-agent">
        {/* One line is centred on its icon; more lines start level with its top. */}
        <div className={oneLine ? "fr-row" : "fr-row wbl-top"}>
          <Mark>
            <ServerIcon />
          </Mark>
          <div className="fr-grow">
            <h2 className="fr-name wbl-title" id={titleId} tabIndex={-1}>
              {words.title}
              {words.info && <InfoTip id={infoId} about={words.title} />}
            </h2>
            {words.info && (
              <InfoCard id={infoId}>
                <Line parts={words.info} />
              </InfoCard>
            )}
            {words.line && (
              <p className="fr-line">
                <Line parts={words.line} />
              </p>
            )}
            {words.code && <Code line={words.code} />}
            {button && (
              <div className="fr-acts">
                <Button primary onClick={onAgain}>
                  {button === "installAgain" ? W.installAgain : W.tryAgain}
                </Button>
              </div>
            )}
            {words.shown && (
              <div className="fr-acts">
                <ShowRuns step={words.shown} open />
              </div>
            )}
          </div>
        </div>
      </li>
    </ul>
  );
}

type View = { at: "list" } | { at: "add"; name: string } | { at: "run"; name: string };

/**
 * Panels 1, 2, 4 and 5, until a run is done. `run` is the connection's; `here` is this computer
 * as the app says it. Use this Mac goes on to the first run here; Skip for now closes it.
 * `adding`: Settings › Machines' Add a machine, which opens on the Add sheet and closes once the
 * run is done or the sheet is closed.
 */
export function WhereBotsLive({
  here,
  run,
  adding = false,
  onThisMac = () => {},
  onClose,
}: {
  here: string;
  run: MachineRun | null;
  adding?: boolean;
  onThisMac?: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const openSetupCode = useOpenOtherComputer();
  const [found, setFound] = useState<readonly FoundMachine[]>([]);
  // A run under way when the page opens is shown as it goes.
  const [view, setShown] = useState<View>(
    adding
      ? { at: "add", name: "" }
      : run?.status === "running"
        ? { at: "run", name: run.name }
        : { at: "list" },
  );
  const setView = (next: View) => (adding && next.at === "list" ? onClose() : setShown(next));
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
  const done = adding && mine?.status === "done";
  useEffect(() => {
    if (done) onClose();
  }, [done, onClose]);
  const stop = mine?.status === "stopped" ? stoppedAt(mine) : null;
  const words =
    mine?.status !== "stopped"
      ? null
      : stop
        ? stopWords(mine, stop, here, tailscaleName(mine.name, found))
        : unknownStop(mine.name);
  // A name ssh can't use, or a Windows machine: said under the field, where another can be typed.
  const field = view.at === "add" ? { name: view.name, said: null } : null;
  const refused =
    view.at === "run" && words?.field
      ? { name: view.name, said: { words: words.title, refused: words.field === "refused" } }
      : field;
  // Add a machine is a sheet over the machines; a run takes the page.
  const running = view.at === "run" && !refused;
  const shown: MachineRun = mine ?? {
    name: view.at === "list" ? "" : view.name,
    step: "connected",
    status: "running",
    results: {},
  };
  return (
    <>
      {running ? (
        <Dialog
          key="run"
          kind="page"
          labelledBy="machine-run-title"
          onClose={onClose}
          testId="machine-run"
        >
          <div className="fr-page">
            {words ? (
              <RunStopped
                words={words}
                titleId="machine-run-title"
                onAgain={() => add(shown.name)}
              />
            ) : (
              <>
                <div className="fr-part wbl-first">
                  <h2 id="machine-run-title" tabIndex={-1} className="wbl-part">
                    {W.part}
                  </h2>
                </div>
                <RunSteps run={shown} here={here} />
                <p className="fr-line wbl-fine">{W.leave}</p>
              </>
            )}
          </div>
        </Dialog>
      ) : adding ? null : (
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
      )}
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
