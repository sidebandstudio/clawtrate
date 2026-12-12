// The first run's first page on the engine, "Where your bots live": the person's machines as found
// (listed only, nothing dialled until a press), this computer, and another machine by its SSH name
// or a setup code. Use ‹name› and Add set Clawtrate up there a step at a time; the host does it and
// the page draws `connection.machine.run` alone, each result only as the desk's line for its state.
// Once a run is done the app is on that machine, and the first run goes on there (`FirstRun`).
import type { FoundMachine, GatewayBefore, MachineRun } from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { CommandText } from "../CommandText.tsx";
import { useBridge } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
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
import { Welcome } from "./Welcome.tsx";
import "./first-run.css";
import "./setup.css";

/**
 * The machine found one of whose names is a gateway's host: the host itself first, then its first
 * label (a Tailscale name for its full address); at each, a machine Tailscale lists before one only
 * the settings name. An IP address matches only itself. The host comes unbracketed, as the desktop
 * host reads it: an IPv6 address is bare.
 */
export function gatewayMachine(host: string, found: readonly FoundMachine[]): FoundMachine | null {
  const full = host.toLowerCase();
  const short = /^[\d.]+$|:/.test(full) ? full : full.split(".")[0]!;
  const named = (name: string) =>
    found.filter((each) => each.names.some((one) => one.toLowerCase() === name));
  for (const name of [full, short]) {
    const matches = named(name);
    const match = matches.find((each) => each.from.includes("tailscale")) ?? matches[0];
    if (match) return match;
  }
  return null;
}

/** A name ssh reaches over Tailscale: one of a machine's found there, or a Tailscale address. */
export const tailscaleName = (name: string, found: readonly FoundMachine[]) =>
  isTailscaleHost(name) ||
  found.some((each) => each.names.includes(name) && each.from.includes("tailscale"));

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

/**
 * Panel 1: the machines found, this computer, and another machine. Nothing is picked, except for
 * an install that connected to an OpenClaw gateway (`before`): the gateway's machine comes first,
 * ready to press. One that isn't found goes to Add a machine with its name filled in; one running
 * Windows stays as it is, and this computer comes first, ready to press.
 */
export function MachinesList({
  here,
  found,
  before,
  onUse,
  onAdd,
  onThisMac,
  onAnother,
  onSkip,
}: {
  here: string;
  found: readonly FoundMachine[];
  before?: GatewayBefore | undefined;
  onUse: (name: string) => void;
  onAdd: (name: string) => void;
  onThisMac: () => void;
  onAnother: () => void;
  onSkip: () => void;
}) {
  const match = before?.at === "host" ? gatewayMachine(before.host, found) : null;
  const away = before?.at === "host" && !match?.windows ? (match?.name ?? before.host) : null;
  const hereFirst = before?.at === "here" || match?.windows === true;
  const usable = found.filter((each) => !each.windows && each.name !== away);
  const windows = found.filter((each) => each.windows);
  const hereRow = (
    <li className="fr-agent" data-machine="here">
      <div className="fr-row">
        <Mark>
          <LaptopIcon />
        </Mark>
        <div className="fr-grow">
          <p className="fr-name">{W.here(here)}</p>
          <p className="fr-line">{before?.at === "here" ? W.gatewayHere : W.hereLine(here)}</p>
        </div>
        <Button primary={hereFirst} onClick={onThisMac}>
          {W.choose(here)}
        </Button>
      </div>
    </li>
  );
  return (
    <div className="fr-page">
      <Welcome title={W.welcome} lead={W.lead} gateway={before !== undefined} />
      <div className="fr-part">
        <h3>{W.part}</h3>
        <span className="fr-note">{W.more}</span>
      </div>
      <ul className="fr-card">
        {away !== null && (
          <li className="fr-agent" data-machine={away} data-gateway="">
            <div className="fr-row" data-long-name={away.length > LONG_NAME ? "" : undefined}>
              <Mark>
                <ServerIcon />
              </Mark>
              <div className="fr-grow">
                <p className="fr-name">{away}</p>
                <p className="fr-line">{W.gatewayThere}</p>
              </div>
              <Button primary onClick={() => (match ? onUse(away) : onAdd(away))}>
                {W.choose(away)}
              </Button>
            </div>
          </li>
        )}
        {hereFirst && hereRow}
        {usable.map((each) => (
          <li key={each.name} className="fr-agent" data-machine={each.name}>
            <div className="fr-row" data-long-name={each.name.length > LONG_NAME ? "" : undefined}>
              <Mark>
                <ServerIcon />
              </Mark>
              <div className="fr-grow">
                <p className="fr-name">{each.name}</p>
                <p className="fr-line">{each.online === false ? W.offline : W.found(each.from)}</p>
              </div>
              <Button onClick={() => onUse(each.name)}>{W.choose(each.name)}</Button>
            </div>
          </li>
        ))}
        {!hereFirst && hereRow}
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
      <div className="fr-foot wbl-skip">
        <button type="button" className="fr-quiet" onClick={onSkip}>
          {W.skip}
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
// At phone width, a name past this many characters and its "Use <name>" leave neither room on one line.
const LONG_NAME = 12;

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
 * run is done or the sheet is closed. It opens on the run instead while one runs, or on `left`'s
 * once it stopped: a setup left while it ran.
 */
export function WhereBotsLive({
  here,
  run,
  adding = false,
  left = null,
  before,
  onThisMac = () => {},
  onClose,
}: {
  here: string;
  run: MachineRun | null;
  adding?: boolean;
  left?: string | null;
  /** Where the OpenClaw gateway this install connected to ran: its first launch on the engine. */
  before?: GatewayBefore | undefined;
  onThisMac?: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const openSetupCode = useOpenOtherComputer();
  const [found, setFound] = useState<readonly FoundMachine[]>([]);
  // A run under way when the page opens is shown as it goes.
  const [view, setShown] = useState<View>(
    run?.status === "running" || (run?.status === "stopped" && run.name === left)
      ? { at: "run", name: run.name }
      : adding
        ? { at: "add", name: "" }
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
    // The host starts none while another runs: that one is shown, not one that isn't happening.
    if (run?.status === "running" && run.name !== given)
      return setView({ at: "run", name: run.name });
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
  // Back, by its button or Escape: from a stop to where another machine can be chosen, with the
  // name kept in Settings; from a run to the machines, or out of Settings' Add. Setup carries on.
  const back = () => setView(words && adding ? { at: "add", name: shown.name } : { at: "list" });
  return (
    <>
      {running ? (
        <Dialog
          key="run"
          kind="page"
          labelledBy="machine-run-title"
          onClose={back}
          testId="machine-run"
        >
          <div className="fr-page">
            <div className="s-top">
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                onClick={back}
              >
                <BackIcon />
                {W.back}
              </button>
            </div>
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
            before={before}
            onUse={add}
            onAdd={(name) => setView({ at: "add", name })}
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
