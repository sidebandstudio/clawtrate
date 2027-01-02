// The first run's first page on the engine, "Where your bots live": the person's machines as found
// (listed only, nothing dialled until a press), this computer, and another machine by its SSH name
// or a setup code. Use ‹name› and Add set Clawtrate up there a step at a time; the host does it and
// the page draws `connection.machine.run` alone, each result only as the desk's line for its state.
// Once a run is done the app is on that machine, and the first run goes on there (`FirstRun`).
import {
  type FoundMachine,
  type GatewayBefore,
  type JoinWait,
  type MachineRun,
  MAX_SSH_NAME_CHARS,
} from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { CopyFace, useCopied } from "../copied.tsx";
import { composing } from "../held-keys.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { botsInApp } from "../background-engine.ts";
import { BackgroundEngineCard } from "../BackgroundEngine.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { waitingJoin } from "../join-words.ts";
import { JoinButtons, JoinWaiting } from "../JoinWait.tsx";
import {
  AddedNote,
  isTailscaleHost,
  Line,
  OtherWays,
  SshChoices,
  THIS_WINDOW,
  useEnterLink,
  useOpenOtherComputer,
  useSetupElsewhere,
  useTurnedAway,
} from "../OtherComputer.tsx";
import { Code } from "./FirstRun.tsx";
import { AddIcon, LaptopIcon, ServerIcon } from "./machine-icons.tsx";
import {
  MACHINE_STEPS,
  MACHINE_WORDS as W,
  stoppedAt,
  stopWords,
  unknownStop,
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

/** Whether the look is over and named no computer to use: Add a computer starts with a code then. */
export const namesNone = (found: readonly FoundMachine[] | null): boolean =>
  found?.every((each) => each.windows) === true;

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
  label,
  onClick,
  disabled,
  children,
}: {
  primary?: boolean;
  /** Its name, where its words alone are another button's too. */
  label?: string;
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
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * Panel 1: the machines found, this computer, and another machine. Nothing is picked, except this
 * computer where no other to use was found (`alone`), and except for an install that connected to an
 * OpenClaw gateway (`before`): the gateway's machine comes first, ready to press. One that isn't
 * found goes to Add a machine with its name filled in; one running Windows keeps its row, with a
 * setup code as its way on, and this computer comes first, ready to press.
 */
export function MachinesList({
  here,
  inApp,
  found,
  alone = false,
  before,
  onUse,
  onAdd,
  onThisMac,
  onAnother,
  onSetupCode,
  onSkip,
}: {
  here: string;
  /** Its bots run in this app, not in the background. */
  inApp: boolean;
  found: readonly FoundMachine[];
  /** The look for machines is over and brought none to use, and nothing above has a main button. */
  alone?: boolean;
  before?: GatewayBefore | undefined;
  onUse: (name: string) => void;
  onAdd: (name: string) => void;
  onThisMac: () => void;
  onAnother: () => void;
  onSetupCode: () => void;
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
          <p className="fr-line">
            {before?.at === "here" ? W.gatewayHere : W.hereLine(here, inApp)}
          </p>
        </div>
        <Button primary={hereFirst || (alone && away === null)} onClick={onThisMac}>
          {W.choose(here)}
        </Button>
      </div>
    </li>
  );
  return (
    <div className="fr-page">
      <Welcome title={W.welcome} lead={W.lead} gateway={before !== undefined} />
      <BackgroundEngineCard size="sm" />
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
                <p className="fr-line">{W.gatewayHere}</p>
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
          <li key={each.name} className="fr-agent" data-machine={each.name}>
            {/* Its button is long: at phone width it goes under the line. */}
            <div className="fr-row" data-long-name="">
              <Mark>
                <ServerIcon />
              </Mark>
              <div className="fr-grow">
                <p className="fr-name">{each.name}</p>
                <p className="fr-line">{W.windows}</p>
              </div>
              <Button label={W.connectByCodeTo(each.name)} onClick={onSetupCode}>
                {W.connectByCode}
              </Button>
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
 * (its ring in the error colour), or plain words for a machine Clawtrate can't set up over SSH.
 * Either way Add is greyed until the name changes. `busy`: why Add started nothing while another
 * change runs, which leaves Add to press again.
 */
export function AddMachine({
  name,
  said,
  busy = null,
  onName,
  onAdd,
  onSetupCode,
  onClose,
}: {
  name: string;
  said: { words: string; refused: boolean } | null;
  busy?: string | null;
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
            if (composing(event)) return;
            // The press that opened this form, still held, starts no setup (#5578).
            if (event.key === "Enter" && !event.repeat) onAdd();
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
      {busy !== null && (
        <p className="wbl-said" role="alert" data-testid="setup-elsewhere">
          {busy}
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
  more,
}: {
  n: number;
  at: "now" | "done" | "later";
  title?: ReactNode;
  line?: ReactNode;
  more?: ReactNode;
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
        {more}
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

/** Panel 2: the four steps, as the run is now. `join`: its wait for a yes there, with its buttons. */
export function RunSteps({
  run,
  here,
  join,
  onCancel = () => {},
  onEnter = () => {},
}: {
  run: MachineRun;
  here: string;
  join?: JoinWait | undefined;
  onCancel?: () => void;
  onEnter?: (link?: string) => void;
}) {
  const { name, results } = run;
  const index = Math.max(0, MACHINE_STEPS.indexOf(run.step as (typeof MACHINE_STEPS)[number]));
  const at = (step: number) =>
    step < index ? ("done" as const) : step === index ? ("now" as const) : ("later" as const);
  const user = textOf(results.reach, "user");
  const kept = results.keepRunning;
  const phone = kept?.state === "running" && (kept as { phone?: unknown }).phone != null;
  const titles = W.steps(name, here);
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
          />
          <Step
            n={2}
            at={at(1)}
            title={titles[1]![at(1)]}
            line={at(1) === "later" ? undefined : W.installingLine}
          />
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
          />
          <Step
            n={4}
            at={at(3)}
            title={titles[3]![at(3)]}
            more={
              join && (
                <>
                  <JoinWaiting join={join} computer={name} />
                  <div className="fr-acts">
                    <JoinButtons join={join} onCancel={onCancel} onEnter={onEnter} size="sm" />
                  </div>
                </>
              )
            }
          />
        </ol>
      </li>
    </ul>
  );
}

function CopySshKey({ identity }: { identity: NonNullable<StopWords["sshKey"]> }) {
  const { copied, copy } = useCopied();
  const [failed, setFailed] = useState(false);
  const press = async () => setFailed((await copy(identity.line)) !== "copied");
  return (
    <>
      <Button primary onClick={() => void press()}>
        <CopyFace copied={copied}>{identity.label}</CopyFace>
      </Button>
      {failed && (
        <p role="alert" className="form-error">
          {W.keyCopyFailed}
        </p>
      )}
    </>
  );
}

/** Panel 5: what stopped the run, then the one thing to do. */
export function RunStopped({
  words,
  titleId,
  onAgain,
  onCheck,
  onConnected,
}: {
  words: StopWords;
  titleId: string;
  onAgain: () => void;
  onCheck: (target: string) => void;
  onConnected?: (() => void) | undefined;
}) {
  const infoId = useId();
  const { button, sshKey } = words;
  const offersCode = words.checkSsh || words.byCode;
  const oneLine = !words.line && !words.code && !button;
  return (
    <ul className="fr-card">
      <li className="fr-agent">
        {/* One line is centred on its icon; more lines start level with its top. */}
        <div className={oneLine ? "fr-row" : "fr-row wbl-top"}>
          <Mark>
            <ServerIcon />
          </Mark>
          <div className="fr-grow">
            <h2 className="fr-name wbl-title" id={titleId} tabIndex={-1} data-b-focus>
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
            {sshKey?.file && <p className="fr-line">{sshKey.file}</p>}
            {sshKey && (
              <>
                <div className="fr-acts">
                  <CopySshKey key={sshKey.line} identity={sshKey} />
                  <Button onClick={onAgain}>{W.checkAgain}</Button>
                </div>
                <details className="b-disclosure other-ways">
                  <summary>
                    <ChevronIcon />
                    {W.keyWhere}
                  </summary>
                  <div className="b-disclosure-body">
                    <p>{sshKey.place}</p>
                  </div>
                </details>
              </>
            )}
            {button && (
              <div className="fr-acts">
                {offersCode && (
                  <SshChoices
                    target={words.checkSsh}
                    primaryCode={!!words.byCode}
                    onCheck={onCheck}
                    onConnected={onConnected}
                  />
                )}
                {!sshKey && (
                  <Button primary={!words.byCode} onClick={onAgain}>
                    {W[button]}
                  </Button>
                )}
              </div>
            )}
            {button && offersCode && <p className="fr-line">{W.codeRequiresApp}</p>}
            {words.others && <OtherWays others={words.others} />}
          </div>
        </div>
      </li>
    </ul>
  );
}

type View =
  | { at: "list" }
  | { at: "add"; name: string }
  /**
   * `seen`: it was under way here, so how a run of that name ended is how this one did. `refused`:
   * the host took no such Add, so none begins, unless one is seen all the same.
   */
  | { at: "run"; name: string; seen?: true; refused?: true };

/** A setup left while it ran: Add a computer opens on it again, wherever it is opened from. */
let left: string | null = null;

/** Whether Add a computer opens on `run`: under way, or the one left while it ran, now stopped. */
export const opensOnRun = (run: MachineRun | null | undefined): boolean =>
  run?.again !== true &&
  (run?.status === "running" || (run?.status === "stopped" && run.name === left));

/**
 * Panels 1, 2, 4 and 5, until a run is done. `run` is the connection's; `here` is this computer
 * as the app says it. Use this Mac goes on to the first run here; Skip for now closes it.
 * `adding`: Settings › Machines' Add a machine, which opens on the Add sheet and closes once the
 * run is done or the sheet is closed. It opens on the run instead while one runs, or on the one
 * `left` once it stopped. `name`: what the Add sheet opens with, for that computer alone.
 */
export function WhereBotsLive({
  here,
  run: latest,
  adding = false,
  name: opensWith = "",
  before,
  onThisMac = () => {},
  onClose,
}: {
  here: string;
  run: MachineRun | null;
  adding?: boolean;
  name?: string;
  /** Where the OpenClaw gateway this install connected to ran: its first launch on the engine. */
  before?: GatewayBefore | undefined;
  onThisMac?: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const openSetupCode = useOpenOtherComputer();
  const enterLink = useEnterLink();
  // A Connect again is its computer's own page's: this one shows an Add's run only.
  const run = latest?.again ? null : latest;
  const elsewhere = useSetupElsewhere();
  const { busyLine, why, turnAway, clear } = useTurnedAway();
  /** Null until the look is over. */
  const [found, setFound] = useState<readonly FoundMachine[] | null>(null);
  // A run under way when the page opens is shown as it goes.
  const [view, setShown] = useState<View>(
    run && opensOnRun(run) && (run.status === "running" || ["", left].includes(opensWith))
      ? { at: "run", name: run.name, seen: true }
      : adding
        ? { at: "add", name: opensWith }
        : { at: "list" },
  );
  const its = view.at === "run" && run?.name === view.name ? run : null;
  const cancelled = its?.status === "stopped" && its.results.connect?.state === "join-cancelled";
  if (view.at === "run" && !view.seen && its?.status === "running")
    setShown({ ...view, seen: true });
  // One whose wait for a yes was cancelled is over with nothing to say: another can be chosen, with
  // its name kept, whatever is added elsewhere since.
  if (view.at === "run" && view.seen && cancelled)
    setShown(adding ? { at: "add", name: view.name } : { at: "list" });
  const close = () => {
    left = run?.status === "running" ? run.name : null;
    onClose();
  };
  const setView = (next: View) => (adding && next.at === "list" ? close() : setShown(next));
  // Keep the welcome in place by reusing the list's offset inside the dialog. On Windows the
  // dialog itself starts below the title row.
  const [top, setTop] = useState<number | null>(null);
  // Listed once, from the person's own settings: nothing is dialled.
  useEffect(() => {
    let current = true;
    bridge.invoke({ type: "machinesFound" }).then(
      (machines) => current && setFound(machines),
      () => current && setFound([]),
    );
    return () => {
      current = false;
    };
  }, [bridge]);
  const add = (name: string) => {
    const given = name.trim();
    if (given === "") return;
    const list = document.querySelector('[data-testid="where-bots-live"] > .fr-page');
    const dialog = list?.parentElement;
    if (list && dialog)
      setTop(Math.max(0, list.getBoundingClientRect().top - dialog.getBoundingClientRect().top));
    // The host starts none while another runs: this window's own is shown, not one that isn't
    // happening. Any other change is said on the form, with the name kept.
    if (run?.status === "running" && !elsewhere) return setView({ at: "run", name: run.name });
    if (busyLine !== null) {
      turnAway();
      return setView({ at: "add", name });
    }
    clear();
    setView({ at: "run", name: given });
    const refused = () =>
      setShown((now) => (now.at === "run" && now.name === given ? { ...now, refused: true } : now));
    bridge.invoke({ type: "machineAdd", name: given, by: THIS_WINDOW }).then((answer) => {
      // One that began is `started`, however it ends.
      if (answer?.state === "stopped") return refused();
      if (answer?.state !== "busy") return;
      turnAway();
      setShown((now) =>
        now.at === "run" && now.name === given ? { at: "add", name: given } : now,
      );
    }, refused);
  };
  const mine = cancelled ? null : its;
  // Kept, but not switched to, its bots not here yet: said here, and the sheet stays until they are.
  const unopened = mine?.status === "done" && mine.opened === false;
  const { botHomes, connection } = useClawtrateState();
  const home = unopened
    ? botHomes?.find((each) => each.kind === "ssh" && (each.ownName ?? each.name) === mine.name)
    : undefined;
  const done = unopened ? home?.connected === true : adding && mine?.status === "done";
  useEffect(() => {
    if (!done) return;
    left = null;
    onClose();
  }, [done, onClose]);
  const stop = mine?.status === "stopped" ? stoppedAt(mine) : null;
  const notBegun = view.at === "run" && view.refused && !view.seen && mine?.status !== "running";
  const words = notBegun
    ? unknownStop(view.name)
    : mine?.status !== "stopped"
      ? null
      : stop
        ? stopWords(mine, stop, here, tailscaleName(mine.name, found ?? []))
        : unknownStop(mine.name);
  // A name ssh can't use, or a Windows machine: said under the field, where another can be typed.
  // One longer than any is said as it is typed: the bridge refuses it, so its Add starts nothing.
  const tooLong = view.at === "add" && view.name.trim().length > MAX_SSH_NAME_CHARS;
  const field =
    view.at === "add"
      ? { name: view.name, said: tooLong ? { words: W.badName, refused: true } : null }
      : null;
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
          <div className="fr-page" style={adding || top === null ? undefined : { marginTop: top }}>
            <div className={adding ? "s-top" : "s-top wbl-back"}>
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
            {/* The list's welcome, where it was, while setup runs. */}
            {!adding && <Welcome title={W.welcome} lead={W.lead} gateway={before !== undefined} />}
            {words ? (
              <>
                {!adding && (
                  <div className="fr-part">
                    <h3>{W.part}</h3>
                  </div>
                )}
                <RunStopped
                  words={words}
                  titleId="machine-run-title"
                  onAgain={() => add(shown.name)}
                  onCheck={(name) => {
                    clear();
                    setView({ at: "add", name });
                  }}
                  onConnected={adding ? close : undefined}
                />
              </>
            ) : (
              <>
                <div className={adding ? "fr-part wbl-first" : "fr-part"}>
                  <h2 id="machine-run-title" tabIndex={-1} className="wbl-part" data-b-focus>
                    {W.part}
                  </h2>
                </div>
                <RunSteps
                  run={shown}
                  here={here}
                  join={
                    mine?.status === "running"
                      ? waitingJoin(connection.machine?.setup?.join)
                      : undefined
                  }
                  onCancel={() => void bridge.invoke({ type: "otherComputerCancel" })}
                  onEnter={(link) =>
                    enterLink("otherComputerCancel", link, undefined, adding ? close : undefined)
                  }
                />
                {!unopened && <p className="fr-line wbl-fine">{W.leave}</p>}
                <AddedNote home={home} name={unopened ? (home?.name ?? shown.name) : undefined} />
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
            inApp={botsInApp(connection)}
            found={found ?? []}
            alone={namesNone(found) && connection.backgroundEngine === undefined}
            before={before}
            onUse={add}
            onAdd={(name) => {
              clear();
              setView({ at: "add", name });
            }}
            onThisMac={onThisMac}
            onAnother={() => {
              clear();
              const overSsh = () => setView({ at: "add", name: "" });
              // The gateway's own machine is one this computer knows.
              if (namesNone(found) && before?.at !== "host")
                openSetupCode("", undefined, undefined, overSsh);
              else overSsh();
            }}
            onSetupCode={() => openSetupCode("", undefined, undefined, false)}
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
            busy={refused.said === null ? why : null}
            onName={(name) => {
              clear();
              setView({ at: "add", name });
            }}
            onAdd={() => {
              // Greyed until the name changes: the same name says the same again.
              if (refused.said === null) add(refused.name);
            }}
            // In Settings, a code that connects closes Add a machine too, as a finished setup does.
            // While the words for a Windows machine stand here (`said`, no refusal), it offers no SSH.
            onSetupCode={() =>
              openSetupCode(
                "",
                adding ? close : undefined,
                undefined,
                refused.said?.refused === false ? false : undefined,
              )
            }
            onClose={() => setView({ at: "list" })}
          />
        </Dialog>
      )}
    </>
  );
}
