// The engine's first-run page, "What your bots run on": each agent's program on the engine's
// computer as the engine last looked at it, and the next step for it, done from here. Set up runs
// its maker's installer through the engine, once, to its end; Sign in starts the program's own
// sign-in there, of which the page reads nothing. Ready comes only from the engine's look. One row
// is open at a time; after Set up both, the next opens once the first is Ready.
import {
  firstChoice,
  type AgentInstallEnd,
  type EngineAgent,
  type EngineAgentKind,
  type GatewayAccount,
} from "@clawtrate/core";
import { useState, type ReactNode } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { ENGINE_AGENT_LOGOS } from "../agent-logos.ts";
import { Creature } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { copyText } from "../clipboard.ts";
import { AGENT_FACTS, FIRST_RUN_WORDS as W, INSTALL_ENDS } from "./first-run-words.ts";
import "./first-run.css";

type Failure = Extract<AgentInstallEnd, { result: "failed" }>["reason"];

/**
 * What the page did for a row: an install it started and how it ended (`pending` until it
 * answers), and a sign-in it started (`started` until the engine shows it running, then
 * `running` until it ends; `failed` when it couldn't start). How one ended is the engine's
 * record (`lastSignIn`).
 */
interface Done {
  install?: "pending" | Failure | undefined;
  signIn?: "pending" | "started" | "running" | "failed" | undefined;
  command?: boolean;
}

const HERO = firstChoice("clawling", "blue");

function Button({
  primary,
  onClick,
  disabled,
  children,
}: {
  primary: boolean;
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

function Code({ line }: { line: string }) {
  return (
    <div className="fr-code">
      <code>{line}</code>
      <Button primary={false} onClick={() => void copyText(line)}>
        {W.copy}
      </Button>
    </div>
  );
}

function Step({
  n,
  at,
  title,
  line,
  action,
  children,
}: {
  n: number;
  at: "now" | "done" | "later";
  title: ReactNode;
  line?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="fr-step" data-at={at}>
      <span className="fr-num" aria-hidden="true">
        {at === "done" ? "✓" : n}
      </span>
      <div className="fr-grow">
        <p className="fr-title">{title}</p>
        {line && <p className="fr-line">{line}</p>}
        {children}
      </div>
      {action}
    </li>
  );
}

/** The rows' order, as the page draws them. */
const ORDER: readonly EngineAgentKind[] = ["claude", "codex"];

export function FirstRun({
  agents: given,
  accounts,
  computer,
  onStart,
  onClose,
}: {
  agents: readonly EngineAgent[];
  accounts: readonly GatewayAccount[];
  /** Where the bots run, as the app says it: "this Mac", "this PC", or the computer's name. */
  computer: string;
  onStart: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const agents = [...given].sort((a, b) => ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent));
  const [open, setOpen] = useState<EngineAgentKind | null>(null);
  /** After Set up both: the rows still to open, in order. */
  const [queue, setQueue] = useState<EngineAgentKind[]>([]);
  const [done, setDone] = useState<Partial<Record<EngineAgentKind, Done>>>({});
  const mark = (agent: EngineAgentKind, change: Done) =>
    setDone((was) => ({ ...was, [agent]: { ...was[agent], ...change } }));
  const find = (agent: EngineAgentKind) => agents.find((each) => each.agent === agent);

  // A sign-in the page started shows as waiting until the engine says it runs, then until it ends.
  for (const each of agents) {
    const was = done[each.agent]?.signIn;
    if (each.signingIn && (was === "pending" || was === "started"))
      mark(each.agent, { signIn: "running" });
    else if (was === "running" && !each.signingIn) mark(each.agent, { signIn: undefined });
  }
  // An open row that is Ready closes; after Set up both, the next one opens at its step.
  if (open !== null && find(open)?.state === "ready") {
    setOpen(queue.find((each) => each !== open && find(each)?.state !== "ready") ?? null);
    setQueue(queue.filter((each) => each !== open));
  }

  const install = (agent: EngineAgentKind) => {
    setOpen(agent);
    const row = find(agent);
    // Never a second one while one runs, from here or elsewhere; where the engine can't, the
    // open row shows the maker's command.
    if (done[agent]?.install === "pending" || row?.installing) return;
    if (!row?.canInstall || row.installUnfinished) return;
    mark(agent, { install: "pending" });
    bridge.invoke({ type: "installAgent", agent }).then(
      (end) => mark(agent, { install: end.result === "failed" ? end.reason : undefined }),
      () => mark(agent, { install: "cannot-start" }),
    );
  };
  const signIn = (agent: EngineAgentKind) => {
    setOpen(agent);
    // Where the engine starts no sign-in, the open row says to sign in inside the program.
    if (!find(agent)?.canSignIn) return;
    mark(agent, { signIn: "pending" });
    bridge.invoke({ type: "signInAgent", agent }).then(
      (start) =>
        mark(agent, {
          signIn:
            start.result === "already"
              ? undefined
              : start.result === "failed"
                ? "failed"
                : "started",
        }),
      () => mark(agent, { signIn: "failed" }),
    );
  };
  const cancel = (agent: EngineAgentKind) => {
    mark(agent, { signIn: undefined });
    void bridge.invoke({ type: "stopAgentSignIn", agent }).catch(() => {});
  };
  const checkAgain = (agent: EngineAgentKind) => {
    void bridge
      .invoke({ type: "refreshAccounts" })
      .catch(() => {})
      .then(() => mark(agent, { install: undefined, signIn: undefined }));
  };
  const bothAtOnce = agents.filter((each) => each.state === "not-found" && each.canInstall);
  const setUpBoth = () => {
    setQueue(bothAtOnce.map((each) => each.agent));
    for (const each of bothAtOnce) install(each.agent);
    setOpen(bothAtOnce[0]!.agent);
  };

  const ready = agents.some((each) => each.state === "ready");
  /** The one white button before one is Ready: the open row's step, else the first row's. */
  const lead = ready
    ? null
    : (open ?? agents.find((each) => each.state !== "looking" && each.state !== "ready")?.agent);

  const plan = (agent: EngineAgentKind) =>
    accounts.find((each) => each.id === `${agent}:${agent}`)?.title ?? AGENT_FACTS[agent].plan;

  const openSteps = (row: EngineAgent): ReactNode => {
    const { agent } = row;
    const facts = AGENT_FACTS[agent];
    const mine = done[agent] ?? {};
    const primary = lead === agent;
    const shell = computer === "this PC" ? "PowerShell" : "Terminal";
    if (row.state === "not-found") {
      const installing = row.installing || mine.install === "pending" || mine.install === "busy";
      const byHand = !row.canInstall || mine.install === "not-supported";
      const unfinished = row.installUnfinished || mine.install === "unfinished";
      const ended = mine.install === undefined ? undefined : INSTALL_ENDS[mine.install as Failure];
      let first: ReactNode;
      if (installing)
        first = (
          <Step
            n={1}
            at="now"
            title={<span className="fr-shim">{W.installing(facts.name)}</span>}
            line={
              <>
                {W.installingLine(facts.maker)}{" "}
                <button
                  type="button"
                  className="fr-link"
                  aria-expanded={mine.command === true}
                  onClick={() => mark(agent, { command: !mine.command })}
                >
                  {mine.command ? W.hideCommand : W.showCommand}
                </button>
              </>
            }
          >
            {mine.command && row.installCommand && <Code line={row.installCommand} />}
          </Step>
        );
      else if ((byHand || unfinished) && row.installCommand)
        first = (
          <Step
            n={1}
            at="now"
            title={W.install(facts.name)}
            line={
              byHand
                ? W.cantInstall(computer, facts.maker, shell)
                : W.unfinished(facts.maker, shell)
            }
          >
            <Code line={row.installCommand} />
            <div className="fr-acts">
              <Button primary={primary} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      else if (mine.install === "timed-out")
        first = (
          <Step n={1} at="now" title={W.slow} line={W.slowLine}>
            <div className="fr-acts">
              <Button primary={primary} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      else
        first = (
          <Step
            n={1}
            at="now"
            title={W.didntInstall(facts.name)}
            line={`${ended?.(facts.name, computer) ?? ""} ${W.tryOrRun(facts.name, shell)}`.trim()}
          >
            {row.installCommand && <Code line={row.installCommand} />}
            <div className="fr-acts">
              <Button primary={primary} onClick={() => install(agent)}>
                {W.tryAgain}
              </Button>
              <Button primary={false} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      return (
        <>
          {first}
          <Step
            n={2}
            at="later"
            title={W.signIn}
            line={installing ? W.signInLater(facts.account) : undefined}
          />
        </>
      );
    }
    const waiting = row.signingIn || mine.signIn === "pending" || mine.signIn === "started";
    let second: ReactNode;
    if (!row.canSignIn)
      second = (
        <Step n={2} at="now" title={W.signIn} line={W.signInThere(facts.name)}>
          <div className="fr-acts">
            <Button primary={primary} onClick={() => checkAgain(agent)}>
              {W.checkAgain}
            </Button>
          </div>
        </Step>
      );
    else if (waiting)
      second = (
        <Step n={2} at="now" title={W.signingIn(facts.name)} line={W.signingInLine}>
          <div className="fr-acts">
            <span className="fr-state" role="status">
              <i className="fr-dot" data-tone="wait" />
              {W.waitingFor(facts.name)}
            </span>
            <span className="fr-sp" />
            <Button primary={false} onClick={() => cancel(agent)}>
              {W.cancel}
            </Button>
          </div>
        </Step>
      );
    // Stopped, out of time or failed to start: the engine's record says so, whoever pressed.
    else if (mine.signIn === "failed" || (row.lastSignIn !== null && row.lastSignIn !== "finished"))
      second = (
        <Step n={2} at="now" title={W.signInDidnt} line={W.signInDidntLine(facts.name)}>
          <div className="fr-acts">
            <Button primary={primary} onClick={() => signIn(agent)}>
              {W.signIn}
            </Button>
            <Button primary={false} onClick={() => checkAgain(agent)}>
              {W.checkAgain}
            </Button>
          </div>
        </Step>
      );
    else
      second = (
        <Step
          n={2}
          at="now"
          title={W.signIn}
          line={W.signInLine(facts.name)}
          action={
            <Button primary={primary} onClick={() => signIn(agent)}>
              {W.signIn}
            </Button>
          }
        />
      );
    return (
      <>
        <Step n={1} at="done" title={W.installed} />
        {second}
      </>
    );
  };

  const rowOf = (row: EngineAgent) => {
    const { agent, state } = row;
    const facts = AGENT_FACTS[agent];
    const mine = done[agent] ?? {};
    // A row with nothing under way and nothing to say shows its Set up again.
    const idle =
      state === "not-found" &&
      row.canInstall &&
      !row.installing &&
      !row.installUnfinished &&
      mine.install === undefined;
    const isOpen = open === agent && state !== "ready" && state !== "looking" && !idle;
    const step = row.state === "not-found" ? 1 : 2;
    let line: ReactNode;
    let end: ReactNode = null;
    if (state === "looking") line = <span className="fr-shim">{W.looking(computer)}</span>;
    else if (isOpen) line = W.step(step);
    else if (state === "ready") {
      line = plan(agent);
      end = (
        <span className="fr-state fr-ready" role="status">
          <i className="fr-dot" data-tone="ok" />
          {W.ready}
        </span>
      );
    } else if (state === "not-found") {
      line = ready ? W.notHere(computer) : W.planNotHere(AGENT_FACTS[agent].plan, computer);
      end = (
        <Button primary={lead === agent} onClick={() => install(agent)}>
          {W.setUp}
        </Button>
      );
    } else if (state === "not-signed-in") {
      line = W.notSignedIn;
      end = (
        <Button primary={lead === agent} onClick={() => signIn(agent)}>
          {W.signIn}
        </Button>
      );
    } else {
      line = W.unchecked(facts.name);
      end = (
        <Button primary={lead === agent} onClick={() => checkAgain(agent)}>
          {W.checkAgain}
        </Button>
      );
    }
    return (
      <li key={agent} className="fr-agent" data-agent={agent} data-state={state}>
        <div className="fr-row">
          <AgentLogo logo={ENGINE_AGENT_LOGOS[agent]} className="fr-mark" />
          <div className="fr-grow">
            <p className="fr-name">{facts.name}</p>
            <p className="fr-line">{line}</p>
          </div>
          {end}
        </div>
        {isOpen && <ol className="fr-steps">{openSteps(row)}</ol>}
      </li>
    );
  };

  return (
    <Dialog kind="page" labelledBy="first-run-title" onClose={onClose} testId="first-run">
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
          {bothAtOnce.length > 1 && !ready && open === null && (
            <Button primary={false} onClick={setUpBoth}>
              {W.setUpBoth}
            </Button>
          )}
        </div>
        <ul className="fr-card">{agents.map(rowOf)}</ul>
        <div className="fr-foot">
          {ready ? (
            <p className="fr-line">{W.set}</p>
          ) : (
            <button type="button" className="fr-quiet" onClick={onClose}>
              {W.skip}
            </button>
          )}
          <span className="fr-sp" />
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={!ready}
            onClick={onStart}
          >
            {W.start}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
