// The engine's first-run page, "What your bots run on": each agent's program on the engine's
// computer as the engine last looked at it, and the next step for it, done from here. Set up runs
// its maker's installer through the engine, once, to its end; Sign in starts the program's own
// sign-in there, of which the page reads nothing. Ready comes only from the engine's look. One row
// is open at a time; after Set up both, the next opens once the first is Ready.
import {
  CONNECTION_CHANGED,
  defaultAvatar,
  helloStamp,
  randomId,
  type AccountsState,
  type GatewayStamp,
  type AgentInstallEnd,
  type AgentSignInStart,
  type ClawtrateBridge,
  type EngineAgent,
  type EngineAgentKind,
  type GatewayAccount,
  type InstallStep,
  type ProviderLimits,
  type SignInAccount,
} from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AgentLogo } from "../AgentLogo.tsx";
import { ENGINE_AGENT_LOGOS } from "../agent-logos.ts";
import { Creature } from "../Avatar.tsx";
import { agentUpdate, mayUpdateAgent, type updateByHand } from "./agent-update.ts";
import { FolderNote } from "../import/BringParts.tsx";
import { foundByProduct, type ChosenNote, type Found } from "../import/run.ts";
import { BRING_WORDS as B, foundWords } from "../import/words.ts";
import { useBridge, useClawtrateSelector, shallowEqual } from "../bridge.tsx";
import { providerName } from "../bots/runs-on-words.ts";
import { useUsedUpClock } from "../bots/used-up-clock.ts";
import { firstAnswer, onFirstPlan, savedFirstPlan } from "./first-answer.ts";
import { ChevronIcon } from "../icons.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { firstLimits } from "./first-limits.ts";
import { GetHelpButton } from "../help-context.tsx";
import { CommandText } from "../CommandText.tsx";
import { machineName } from "../format.ts";
import { CopyFace, CopySaid, useCopied } from "../copied.tsx";
import {
  AGENT_FACTS,
  BY_HAND,
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS as W,
  INSTALL_ENDS,
  NO_PAID_PLAN,
  openCodePrice,
  SIGN_IN_ACCOUNTS,
  UPDATE_WITH_GET,
  usesNpm,
  isBroken,
  leadsWithCommand,
  NOT_THE_APP,
  installs,
  isOff,
  onWindows,
  startsSignIn,
  stepLine,
  toSetUp,
} from "./first-run-words.ts";
import { anotherRuns, sameComputer, shownAttempt, useLocalStops } from "./local-sign-in-stop.ts";
import { ServerIcon } from "./machine-icons.tsx";
import { MACHINE_WORDS } from "./machine-words.ts";
import { sameSignIn } from "./run-sign-in.ts";
import { Welcome } from "./Welcome.tsx";
import "./first-run.css";

type Failure = Extract<AgentInstallEnd, { result: "failed" }>["reason"];

/**
 * What the page did for a row: an install it started and how it ended (`pending` until it
 * answers), and a sign-in it started (`started` until the engine shows it running, then
 * `running` until it ends; `failed` when it couldn't start). How one ended is the engine's
 * record (`lastSignIn`).
 */
interface Done {
  /** `no-answer`: the press was not answered, as when the engine started again meanwhile. */
  install?: "pending" | "no-answer" | Failure | undefined;
  /** The engine showed this install's installer running while it was pending. */
  installerRan?: true | undefined;
  /** The step its installer was at when it failed, where the engine knows it. */
  during?: InstallStep | undefined;
  signIn?: "pending" | "started" | "running" | "failed" | "no-key-store" | undefined;
  /** Why it couldn't start, in the engine's words, where it gives them. */
  signInLine?: string | undefined;
  /** The sign-in's own mark, from its start's answer, where the engine gives one. */
  attempt?: string | undefined;
  /** Its page's link, from the same answer: this page's alone, and gone with that sign-in. */
  link?: PageLink | undefined;
  /** What starts once the Cancel pressed for it is confirmed: the page again, or a code. */
  next?: Next | undefined;
  /** The person chose a code here, where its own page would sign in. */
  codeWay?: true | undefined;
  /** The connection's hello as it started: on a later one, only the engine's row says it runs. */
  hello?: number;
  /**
   * The person's Cancel of the sign-in of that press: its mark, once known, and the mark of the last
   * end before it.
   */
  cancelled?:
    | { press: number; id: string | undefined; before: EngineAgent["lastSignInId"] }
    | undefined;
  /** The mark of the sign-in under which the command to run instead was last on this page. */
  byHand?: string | undefined;
  /** The choice of OpenCode's models is pending, or why it was refused. */
  freeModels?: "pending" | { line: string | undefined } | undefined;
  /** Presses of Sign in on another computer: each starts the sign-in by code. */
  awayPress?: number;
  /** Check again was answered, and the agent hasn't been found, or updated, since. */
  missed?: boolean | undefined;
}

function Button({
  primary,
  label,
  onClick,
  disabled,
  children,
}: {
  primary: boolean;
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

export function Code({
  line,
  face,
  primary = false,
}: {
  line: string;
  face?: "code";
  primary?: boolean;
}) {
  const shown = useRef<HTMLElement>(null);
  const { copied, said, copy } = useCopied(shown);
  return (
    <>
      <div className="fr-code" data-face={face}>
        <code ref={shown}>
          <CommandText command={line} />
        </code>
        <Button primary={primary} onClick={() => void copy(line)}>
          <CopyFace copied={copied}>{W.copy}</CopyFace>
        </Button>
      </div>
      <CopySaid said={said} />
    </>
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
  /** None on a card of its own, as on a subscription's page in Settings. */
  n?: number | undefined;
  at: "now" | "done" | "later";
  title: ReactNode;
  line?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="fr-step" data-at={at}>
      {n !== undefined && (
        <span className="fr-num" aria-hidden="true">
          {at === "done" ? "✓" : n}
        </span>
      )}
      <div className="fr-grow">
        <p className="fr-title">{title}</p>
        {line && <p className="fr-line">{line}</p>}
        {children}
      </div>
      {action}
    </li>
  );
}

/** What the page doesn't lead with: closed until it is asked for. */
function OtherWays({
  line,
  onOpen,
  children,
}: {
  line?: ReactNode;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <details className="b-disclosure fr-other" onToggle={onOpen}>
      <summary>
        <ChevronIcon aria-hidden="true" />
        {W.otherWays}
      </summary>
      <div className="b-disclosure-body">
        {line && <p className="fr-line">{line}</p>}
        {children}
      </div>
    </details>
  );
}

/** The engine's address as a page to open: an https one only, never another scheme. */
function httpsPage(url: string): string | null {
  try {
    const page = new URL(url);
    return page.protocol === "https:" ? page.href : null;
  } catch {
    return null;
  }
}

/** An away sign-in under way, as its one answer gave it: held by this step alone, never kept. */
/** How a sign-in's end reads on the page: none for one that finished. */
export const endOf = (ended: EngineAgent["lastSignIn"]): "refused" | "expired" | "failed" | null =>
  ended === "code-refused"
    ? "refused"
    : ended === "expired"
      ? "expired"
      : ended === "finished"
        ? null
        : "failed";

/**
 * Whether the row says the sign-in `id` started has ended, and how: by its own mark, which its end
 * carries, so an earlier sign-in's end is never taken for it, whichever came first, its end or the
 * answer that started it. Undefined while it hasn't, or where the engine gives no mark.
 */
export const endedOf = (row: EngineAgent | undefined, id: string | undefined) =>
  id !== undefined && row?.lastSignInId === id ? { end: endOf(row.lastSignIn) } : undefined;

/** The agent's row as the bridge has it now, which can be ahead of the page's own. */
const engineAgentOf = (bridge: ClawtrateBridge, agent: EngineAgentKind) =>
  bridge.getState().engineAgents?.find((each) => each.agent === agent);

/** What an agent's row says of its own account's sign-in, and never of a named account's. */
const OWN_SIGN_IN = [
  "lastSignInId",
  "signingInId",
  "signedOutBecause",
  "signInSlow",
  "signInCommand",
] as const;

/** A named account's own sign-in as an agent's row has one, for first run's sign-in steps. */
const subscriptionRow = (row: EngineAgent, account: GatewayAccount): EngineAgent => {
  const agent = { ...row };
  // Its command would sign in the agent's own.
  for (const own of OWN_SIGN_IN) delete agent[own];
  return {
    ...agent,
    signingIn: account.ownSigningIn === true,
    lastSignIn: account.ownLastSignIn ?? null,
    ...(account.ownLastSignInId === undefined ? {} : { lastSignInId: account.ownLastSignInId }),
    ...(account.ownSigningInId === undefined ? {} : { signingInId: account.ownSigningInId }),
    ...(account.ownSignInSlow && { signInSlow: true as const }),
    ...(account.ownSignedOutBecause === undefined
      ? {}
      : { signedOutBecause: account.ownSignedOutBecause }),
  };
};

/**
 * That, with whether it is signed in and when it was looked at also its own: what says that a Cancel
 * of it came true. The agent's say nothing of it.
 */
const ownRow = (row: EngineAgent, account: GatewayAccount): EngineAgent => ({
  ...subscriptionRow(row, account),
  state:
    account.ownSignIn === "needs-plan" || account.ownSignIn === "ready"
      ? account.ownSignIn
      : "not-signed-in",
  lookedAt: account.ownLookedAt ?? null,
});

/** The row of the sign-in a step is of, as the bridge has it now: a named account's, or the agent's. */
function rowNow(
  bridge: ClawtrateBridge,
  row: EngineAgent,
  profileId: string | undefined,
): EngineAgent | undefined {
  if (profileId === undefined) return engineAgentOf(bridge, row.agent);
  const found = bridge.getState().accounts.accounts.find((each) => each.id === profileId);
  return found === undefined ? undefined : subscriptionRow(row, found);
}

/**
 * Why a start failed, as the page says it: the engine's line, but for one refused while another of
 * the agent's subscriptions signs in, which names that one as Settings does (#4119). An engine that
 * doesn't say which, or one no longer listed, leaves the engine's line.
 */
export function failedLine(
  bridge: ClawtrateBridge,
  agent: EngineAgentKind,
  start: Extract<AgentSignInStart, { result: "failed" }>,
): string | undefined {
  if (start.reason !== "signing-in" || start.subscription === undefined) return start.line;
  const { accounts } = bridge.getState().accounts;
  const other = accounts.find(
    (each) => each.provider === agent && each.subscription === start.subscription,
  );
  return other === undefined ? start.line : W.signingInFor(providerName(other, accounts));
}

/** The message of a sign-in's call that failed: the engine's refusal, in its words. */
const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : undefined);

type Held =
  | { way: "paste"; url: string; expiresAt: number; hello: number; opened: boolean; sent: boolean }
  | { way: "device"; url: string; code: string; expiresAt: number; hello: number };

/** The link of a sign-in's page on this computer: its start's one answer, held by the page alone. */
type PageLink = { id: string; url: string; takesCode: boolean };

/** The link in a start's answer; none for anything but an https page. */
function linkOf(start: AgentSignInStart): PageLink | undefined {
  if (start.result !== "started" || !("link" in start) || start.id === undefined) return undefined;
  const url = httpsPage(start.link ?? "");
  return url === null ? undefined : { id: start.id, url, takesCode: start.takesCode === true };
}

/** What a sign-in started over goes on as: its page again, or a code (Codex's). */
type Next = "again" | "code";

/**
 * Whether what follows a Cancel pressed to start over can start: not until the engine says that
 * one ended, and never where its stop wasn't confirmed, the account is signed in or another runs.
 */
function nextStep(
  row: EngineAgent,
  stop: { pending: boolean } | undefined,
  cancelled: string | undefined,
): "wait" | "start" | "drop" {
  if (stop) return stop.pending ? "wait" : "drop";
  if (row.state === "ready" || row.state === "needs-plan" || anotherRuns(row, cancelled))
    return "drop";
  return row.signingIn ? "wait" : "start";
}

/** An agent that needs nothing more here: signed in, or its own models are chosen. */
export const isReady = (row: EngineAgent | undefined): boolean =>
  row !== undefined && !isOff(row) && (row.state === "ready" || row.freeModels === "chosen");

/** The engine found models that need no account or offers a way to install OpenCode. */
const canOfferOwnModels = (row: EngineAgent): boolean =>
  row.agent === "opencode" &&
  (row.state === "not-found"
    ? row.canInstall || row.installCommand !== null
    : row.state === "unknown" && row.freeModels !== undefined && !isOff(row));

/** Update on the row of an agent too old there, as pressed here or running since elsewhere. */
function useAgentUpdate(row: EngineAgent | undefined, setNotSent: (value: boolean) => void) {
  const bridge = useBridge();
  const connection = useClawtrateSelector((state) => state.connection);
  const [press, setPress] = useState<"pending" | "failed" | null>(null);
  const work = useClawtrateSelector(
    (state) => ({ accounts: state.accounts, bots: state.bots, tasksByBot: state.tasksByBot }),
    shallowEqual,
  );
  const status = agentUpdate(row, work, press, UPDATE_WITH_GET);
  const { running, waits } = status;
  const waited = useRef(false);
  useEffect(() => {
    waited.current = waits !== undefined;
  }, [waits]);
  return {
    ...status,
    update: () => {
      if (row === undefined || running) return;
      setNotSent(false);
      setPress("pending");
      bridge.invoke({ type: "updateAgent", agent: row.agent, stamp: helloStamp(connection) }).then(
        (end) => setPress(end.result === "failed" ? "failed" : null),
        // Cut off while it waited: nothing was tried, and the row says whether it still waits.
        (error: unknown) => {
          const changed = messageOf(error)?.includes(CONNECTION_CHANGED);
          if (changed) setNotSent(true);
          setPress(changed || waited.current ? null : "failed");
        },
      );
    },
  };
}

// Only the maker's page, never an address or a command from the engine. OpenCode 2
// can't run a bot yet, so point to the same release as the engine's installer.
const DOWNLOADS: Record<EngineAgentKind, string> = {
  claude: "https://code.claude.com/docs/en/setup",
  codex: "https://developers.openai.com/codex/cli/",
  opencode: "https://github.com/anomalyco/opencode/releases/tag/v1.19.6",
  kiro: "https://kiro.dev/cli/",
  copilot: "https://github.com/github/copilot-cli/releases/latest",
};

/** One fresh look on return, only while the same computer's row still needs it. */
function GetAgent({ agent, primary }: { agent: EngineAgentKind; primary: boolean }) {
  const bridge = useBridge();
  const waiting = useRef<AbortController | null>(null);
  useEffect(() => () => waiting.current?.abort(), [agent, bridge]);
  const get = () => {
    waiting.current?.abort();
    const controller = new AbortController();
    waiting.current = controller;
    const { target, hello, gatewayId } = bridge.getState().connection;
    window.addEventListener(
      "focus",
      () => {
        const now = bridge.getState().connection;
        if (now.target === target && now.hello === hello && now.gatewayId === gatewayId)
          void bridge.invoke({ type: "refreshAccounts", fresh: true }).catch(() => {});
      },
      { once: true, signal: controller.signal },
    );
    window.open(DOWNLOADS[agent], "_blank", "noopener,noreferrer");
  };
  return (
    <Button primary={primary} onClick={get}>
      {W.get(AGENT_FACTS[agent].name)}
    </Button>
  );
}

function UpdateByHand({
  row,
  how,
  checkAgain,
  primary = false,
  stillOld = false,
}: {
  row: EngineAgent;
  how: ReturnType<typeof updateByHand>;
  checkAgain: () => void;
  primary?: boolean;
  /** Check again found the same copy as before. */
  stillOld?: boolean;
}) {
  const check = (
    <Button primary={false} onClick={checkAgain}>
      {W.checkAgain}
    </Button>
  );
  const still = stillOld && (
    <p className="fr-line" role="status">
      {W.oldCopyFirst}
    </p>
  );
  // On Windows the command that updates this copy is the one way: Get could put another beside it.
  if (how?.command !== undefined && onWindows(row.installCommand))
    return (
      <>
        <p className="fr-line">{how.line}</p>
        <Code line={how.command} primary={primary} />
        <div className="fr-acts">{check}</div>
        {still}
      </>
    );
  return (
    <>
      {how && how.command === undefined && <p className="fr-line">{how.line}</p>}
      {!row.canUpdate && (
        <div className="fr-acts">
          <GetAgent agent={row.agent} primary={primary} />
          {check}
        </div>
      )}
      {still}
      {how?.command !== undefined && (
        <OtherWays line={how.line}>
          <Code line={how.command} />
          {row.canUpdate && <div className="fr-acts">{check}</div>}
        </OtherWays>
      )}
    </>
  );
}

/**
 * Under a line that says an agent is too old: Update where the engine can, else the person's own
 * ways. A person who may not change what the computer runs sees neither.
 */
export function AgentUpdate({
  agent,
  className = "",
}: {
  agent: string | null | undefined;
  className?: string;
}) {
  const bridge = useBridge();
  const connection = useClawtrateSelector((state) => state.connection);
  const agents = useClawtrateSelector((state) => state.engineAgents);
  const row = agents?.find((each) => each.agent === agent);
  const [notSent, setNotSent] = useState(false);
  const { running, waits, failed, failure, label, byHand, update } = useAgentUpdate(
    row,
    setNotSent,
  );
  /**
   * The connection its Check again was answered on, until a look finds another copy: as `missed` on
   * the first run.
   */
  const [checked, setChecked] = useState<number | null>(null);
  if (checked !== null && row && row.state !== "looking" && row.sameCopy !== true) setChecked(null);
  const { hello } = connection;
  const checkAgain = () =>
    void bridge.invoke({ type: "refreshAccounts", fresh: true }).then(
      () => setChecked(hello),
      () => {},
    );
  if (row?.programNeeds === undefined || !mayUpdateAgent(connection)) return null;
  const get = !running && !row.canUpdate;
  const { name } = AGENT_FACTS[row.agent];
  return (
    <div className={`fr-update ${className}`.trim()} data-testid="agent-update">
      {running && (
        <p className="fr-line" role="status">
          {waits ?? <span className="fr-shim">{W.updating(name)}</span>}
        </p>
      )}
      {(failed || notSent) && (
        <p className="fr-line" role="alert">
          {notSent ? CONNECTION_CHANGED : failure}
        </p>
      )}
      {!running && !failed && row.updateLosesChats && (
        <p className="fr-line">{W.losesChats(name, connection.computer ?? "this computer")}</p>
      )}
      {label && (
        <div className="fr-acts">
          <Button primary={false} onClick={update}>
            {notSent ? W.tryAgain : label}
          </Button>
        </div>
      )}
      {(get || byHand) && (
        <UpdateByHand
          row={row}
          how={byHand}
          checkAgain={checkAgain}
          stillOld={checked === hello && row.sameCopy === true}
        />
      )}
    </div>
  );
}

/**
 * Under a line that says an agent doesn't start: the command that installs that copy again, and
 * Get help, as that may not be enough. On Windows its maker's page leads to another program first.
 */
function InstallAgain({
  row,
  primary,
  checkAgain,
  stillBroken,
}: {
  row: EngineAgent;
  primary: boolean;
  checkAgain: () => void;
  /** Check again found the same copy as before. */
  stillBroken: boolean;
}) {
  const command = row.installCommand;
  return (
    <div className="fr-by-hand">
      {command && (
        <>
          <p className="fr-line">{W.installAgain(row)}</p>
          <Code line={command} primary={primary} />
        </>
      )}
      <div className="fr-acts">
        {!onWindows(row.installCommand) && (
          <GetAgent agent={row.agent} primary={primary && !command} />
        )}
        <Button primary={false} onClick={checkAgain}>
          {W.checkAgain}
        </Button>
        <GetHelpButton quiet={false} />
      </div>
      {stillBroken && (
        <p className="fr-line" role="status">
          {W.oldCopyFirst}
        </p>
      )}
    </div>
  );
}

/** An agent's row while it is too old there to run any bot. */
function OldAgent({
  setNotSent,
  row,
  computer,
  primary,
  fold,
  checkAgain,
  stillOld,
}: {
  row: EngineAgent;
  computer: string;
  primary: boolean;
  fold: Fold | undefined;
  setNotSent: (value: boolean) => void;
  checkAgain: () => void;
  stillOld: boolean;
}) {
  const { agent, state } = row;
  const { name } = AGENT_FACTS[agent];
  const { running, waits, failed, failure, label, byHand, update } = useAgentUpdate(
    row,
    setNotSent,
  );
  return (
    <li className="fr-agent" data-agent={agent} data-state={state} data-fold={fold}>
      <div className="fr-row">
        <AgentLogo logo={ENGINE_AGENT_LOGOS[agent]} className="fr-mark" />
        <div className="fr-grow">
          <p className="fr-name">{name}</p>
          <p className="fr-line" role={running ? "status" : failed ? "alert" : undefined}>
            {running
              ? (waits ?? <span className="fr-shim">{W.updating(name)}</span>)
              : failed
                ? failure
                : W.updateFirst(name, computer)}
          </p>
          {!running && !failed && row.updateLosesChats && (
            <p className="fr-line">{W.losesChats(name, computer)}</p>
          )}
        </div>
        {label && (
          <Button primary={primary} onClick={update}>
            {label}
          </Button>
        )}
      </div>
      {((!running && !row.canUpdate) || byHand) && (
        <div className="fr-by-hand">
          <UpdateByHand
            row={row}
            how={byHand}
            checkAgain={checkAgain}
            primary={primary}
            stillOld={stillOld}
          />
        </div>
      )}
    </li>
  );
}

/** The agent's own sign-in command, behind Other ways, for a sign-in that didn't finish. */
function SignInCommand({ row, shell = "Terminal" }: { row: EngineAgent; shell?: string }) {
  if (!row.signInCommand) return null;
  return (
    <OtherWays line={W.runCommand(AGENT_FACTS[row.agent].maker, shell)}>
      <Code line={row.signInCommand} />
    </OtherWays>
  );
}

/**
 * A sign-in on this computer that waits for its page. Once the engine says it has waited a while,
 * that page may not have opened: its link, where the program printed one, another start, and, for the
 * agent's own account, the command to run. All of it goes as the program ends.
 */
function SigningIn({
  n,
  row,
  line,
  instead,
  link,
  attempt,
  shell,
  profileId,
  onCancel,
  onStartOver,
  onCommandShown,
}: {
  n?: number;
  row: EngineAgent;
  line: string;
  instead?: ReactNode;
  link: PageLink | undefined;
  /** The mark of the sign-in shown. */
  attempt: string | undefined;
  shell: string;
  profileId?: string;
  onCancel: () => void;
  onStartOver: (next: Next) => void;
  onCommandShown?: () => void;
}) {
  const { agent } = row;
  const { name } = AGENT_FACTS[agent];
  const slow = row.signInSlow === true;
  const status = useRef<HTMLSpanElement>(null);
  return (
    <Step {...(n !== undefined && { n })} at="now" title={W.signingIn(name)} line={line}>
      {instead}
      <div className="fr-acts" data-slow={slow || undefined}>
        <span ref={status} className="fr-state" role="status" tabIndex={-1}>
          <i className="fr-dot" data-tone="wait" />
          {W.waitingFor(name)}
        </span>
        {/* Its own sign-in's alone: never while the engine says another runs. */}
        {slow && link && link.id === row.signingInId ? (
          <PageAgain
            key={`page-${link.id}`}
            agent={agent}
            link={link}
            profileId={profileId}
            // The field goes with the code: the keyboard stays on what became of it.
            onSent={() => status.current?.focus()}
          />
        ) : null}
        {slow ? (
          <Button primary={false} onClick={() => onStartOver("again")}>
            {W.startAgain}
          </Button>
        ) : (
          <span className="fr-sp" />
        )}
        {/* Codex takes a code from any device's page; not yet on Windows (#8994). */}
        {slow && agent === "codex" && shell !== "PowerShell" && (
          <Button primary={false} onClick={() => onStartOver("code")}>
            {W.signInWithCode}
          </Button>
        )}
        {/* Another sign-in's is another button: a press begun on one never ends the next. */}
        <Button
          key={row.signingInId === undefined ? undefined : attempt}
          primary={false}
          onClick={onCancel}
        >
          {W.cancel}
        </Button>
      </div>
      {slow && row.signInCommand !== undefined && (
        <OtherWays
          key={attempt}
          line={W.runInstead(shell)}
          {...(onCommandShown && { onOpen: onCommandShown })}
        >
          <Code line={row.signInCommand} />
        </OtherWays>
      )}
    </Step>
  );
}

/** The waiting sign-in's page once more, and the code it can end on. */
function PageAgain({
  agent,
  link,
  profileId,
  onSent,
}: {
  agent: EngineAgentKind;
  link: PageLink;
  profileId: string | undefined;
  onSent: () => void;
}) {
  const bridge = useBridge();
  const { copied, said, copy } = useCopied();
  const [refused, setRefused] = useState(false);
  /** The page was opened from here, or its link copied: only that page shows a code. */
  const [used, setUsed] = useState(false);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [notTaken, setNotTaken] = useState(false);
  /** Set the moment a code goes: a second submit in the same frame sends nothing. */
  const sending = useRef(false);
  const open = async () => {
    setRefused(false);
    if (!bridge.openPage) window.open(link.url, "_blank", "noopener,noreferrer");
    else if (!(await bridge.openPage(link.url).catch(() => false))) return setRefused(true);
    setUsed(true);
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    const given = code.trim();
    if (sending.current || given === "") return;
    sending.current = true;
    setCode("");
    setSent(true);
    setNotTaken(false);
    onSent();
    bridge
      .invoke({
        type: "sendAgentSignInCode",
        agent,
        code: given,
        attempt: link.id,
        ...(profileId !== undefined && { profileId }),
      })
      .catch(() => {
        sending.current = false;
        setSent(false);
        setNotTaken(true);
      });
  };
  return (
    <div className="fr-page-again">
      <p className="fr-line" role="status">
        {W.noPageOpened}
      </p>
      <div className="fr-acts">
        <Button primary={false} onClick={() => void open()}>
          {W.openPageAgain}
        </Button>
        <Button
          primary={false}
          onClick={() => {
            setUsed(true);
            void copy(link.url);
          }}
        >
          <CopyFace copied={copied}>{W.copyLink}</CopyFace>
        </Button>
        <CopySaid said={said} />
      </div>
      {refused && (
        <p className="fr-line" role="alert">
          {W.browserDidntOpen}
        </p>
      )}
      {!link.takesCode && <p className="fr-line">{W.linkHereOnly}</p>}
      {notTaken && (
        <p className="fr-line" role="alert">
          {W.codeRefusedHere}
        </p>
      )}
      {link.takesCode && used && !sent && (
        <>
          <p className="fr-line">{W.codeFromPage}</p>
          <PasteCode code={code} onChange={setCode} onSubmit={send} />
        </>
      )}
    </div>
  );
}

/** Where the code a sign-in's page shows goes back in. */
function PasteCode({
  code,
  onChange,
  onSubmit,
}: {
  code: string;
  onChange: (code: string) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <form className="fr-code" onSubmit={onSubmit}>
      <input
        className="fr-paste"
        aria-label={W.pasteCode}
        placeholder={W.pasteCode}
        autoComplete="off"
        spellCheck={false}
        value={code}
        onChange={(event) => onChange(event.target.value)}
      />
      <button type="submit" className="button" data-size="sm" data-variant="primary">
        {W.signIn}
      </button>
    </form>
  );
}

/** Under a sign-in that didn't finish: what a retry does. */
const signInDidntLine = ({ agent, signsInBy }: EngineAgent): string =>
  signsInBy === undefined
    ? W.signInDidntOpens(AGENT_FACTS[agent].account)
    : W.signInDidntLine(AGENT_FACTS[agent].name);

/** A retry asks the engine to check the key store again before it starts anything. */
function NoKeyStore({
  retry,
  named = false,
  row,
  where,
  n,
  primary,
  checkAgain,
}: {
  retry: () => void;
  named?: boolean;
  row: EngineAgent;
  where: string;
  n: number | undefined;
  primary: boolean;
  checkAgain: () => void;
}) {
  return (
    <Step
      n={n}
      at="now"
      title={W.signInOn(where)}
      line={W.noKeyStore(AGENT_FACTS[row.agent].name, where)}
    >
      <div className="fr-acts">
        <Button primary={primary} onClick={retry}>
          {W.tryAgain}
        </Button>
        <Button primary={false} onClick={checkAgain}>
          {W.checkAgain}
        </Button>
        <GetHelpButton quiet={false} />
      </div>
      {!named && <SignInCommand row={row} />}
    </Step>
  );
}

/**
 * Sign in by code, on another computer (a paired app's) or where the agent has no other way: the
 * agent's sign-in runs there; its address, and the device way's code, come in the answer to this
 * step alone. Claude Code's page opens here and its code is pasted back; the others' code is entered
 * on the page it is for (`DEVICE_LINE`).
 * The code goes to that sign-in and nowhere else. A reconnect replaces it only where the engine
 * can stop that exact attempt. Leaving the step stops it.
 */
export function AwaySignIn({
  repair,
  row,
  where,
  primary,
  hello,
  pressed,
  onTaken,
  checkAgain,
  profileId,
  step = 2,
  instead,
  onBack,
}: {
  repair?: RunRepair | undefined;
  row: EngineAgent;
  where: string;
  primary: boolean;
  hello: number;
  /** Raised by each press of the row's Sign in: the sign-in starts, and Claude Code's page opens. */
  pressed: number;
  onTaken?: () => void;
  checkAgain: () => void;
  /** A named subscription of the agent, by its account: its sign-in, and not the agent's own. */
  profileId?: string;
  /** Its step's number; null on a card of its own. */
  step?: number | null;
  /** While it waits and once it didn't finish: another agent for who can't sign in here. */
  instead?: ReactNode;
  /**
   * Chosen in place of the sign-in whose page opens here: Cancel, with the mark of the one to end,
   * and one that failed, with why where the engine says it, go back to that one's own step.
   */
  onBack?: (back: { cancel: string | undefined } | { failed: string | undefined }) => void;
}) {
  const bridge = useBridge();
  const { agent } = row;
  const named = profileId === undefined ? {} : { profileId };
  const n = step ?? undefined;
  const facts = AGENT_FACTS[agent];
  const [held, setHeld] = useState<(Held & { running?: boolean; id?: string }) | null>(null);
  const [end, setEnd] = useState<"refused" | "expired" | "failed" | "no-key-store" | null>(null);
  /** Why the last start failed, in the engine's words, where it gives them. */
  const [why, setWhy] = useState<string | undefined>();
  const [code, setCode] = useState("");
  /** Whether a sign-in this step started may still run there. */
  const live = useRef(false);
  const page = useRef<{ ref?: string }>({});
  const origin = useRef<string | undefined>(undefined);
  const here = () => {
    const connection = bridge.getState().connection;
    if (connection?.clientId && connection.signInAttempts)
      return `${connection.clientId}:${connection.gatewayId}:${connection.target}`;
  };
  /** Set the moment a code goes: a second submit in the same frame sends nothing. */
  const sending = useRef(false);
  /** The kind of account chosen, for an agent that has to be told: a start again keeps it. */
  const account = useRef<SignInAccount | undefined>(undefined);
  /**
   * Each start's count: an answer to one started before the last, or to one the step has left or a
   * new connection has replaced, does nothing.
   */
  const tries = useRef(0);
  /**
   * A start asked and not answered, and the connection (hello) it was asked on: no second goes
   * until it is, a second press in the same frame included.
   */
  const pending = useRef<number | null>(null);
  /** A sign-in being replaced after a new connection: the hello it is replaced for, until it is. */
  const replacing = useRef<number | null>(null);
  const [starting, setStarting] = useState(false);
  /** This step's sign-in has ended there: leaving stops nothing. */
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (over) live.current = false;
  }, [over]);
  /** Whether the step is on screen; false once it has left. */
  const shown = useRef(false);
  const stop = () => {
    live.current = false;
    // Back still stops the code step, but another computer must never receive its stop.
    if (repair && !repair.canStop()) return Promise.resolve();
    return bridge
      .invoke({ type: "stopAgentSignIn", agent, away: true, ...named, ...page.current })
      .catch(() => {});
  };
  /** Ends what is held: what was typed goes with it. */
  const drop = () => {
    setHeld(null);
    setCode("");
  };
  const start = (open: boolean) => {
    if (pending.current !== null || (repair && !repair.current())) return;
    repair?.note();
    replacing.current = null;
    pending.current = hello;
    setStarting(true);
    setOver(false);
    setEnd(null);
    setWhy(undefined);
    drop();
    sending.current = false;
    live.current = true;
    const attempt = ++tries.current;
    /** This start's own answer, while it is still this step's: the start is no longer pending. */
    const own = () => {
      if (tries.current !== attempt || !shown.current) return false;
      if (repair && !repair.current()) return false;
      pending.current = null;
      setStarting(false);
      return true;
    };
    origin.current = here();
    page.current = bridge.getState().connection?.clientId ? { ref: randomId() } : {};
    const chosen =
      account.current === undefined ? page.current : { ...page.current, account: account.current };
    bridge.invoke({ type: "signInAgent", agent, away: true, ...named, ...chosen }).then(
      (answer) => {
        if (!own()) return;
        if (answer.result === "started" && "way" in answer) {
          // Only an https page is opened or linked; any other address ends it here.
          const url = httpsPage(answer.url);
          if (url === null) {
            setEnd("failed");
            void stop();
            return;
          }
          // Ended before its answer came: its page and code are never shown.
          const { id } = answer;
          repair?.note(answer);
          const ended = endedOf(rowNow(bridge, row, profileId), id);
          if (ended !== undefined) {
            live.current = false;
            setEnd(ended.end);
            return;
          }
          const mark = id === undefined ? {} : { id };
          if (answer.way === "paste") {
            if (open) window.open(url, "_blank", "noopener,noreferrer");
            const { expiresAt } = answer;
            setHeld({ way: "paste", url, expiresAt, hello, opened: open, sent: false, ...mark });
          } else {
            const { code, expiresAt } = answer;
            setHeld({ way: "device", url, code, expiresAt, hello, ...mark });
          }
          return;
        }
        live.current = false;
        if (answer.result === "already") repair?.note(answer);
        if (answer.result === "failed") {
          setEnd(answer.reason === "no-key-store" ? answer.reason : "failed");
          setWhy(failedLine(bridge, agent, answer));
        }
      },
      (failure) => {
        if (!own()) return;
        live.current = false;
        setEnd("failed");
        setWhy(messageOf(failure));
      },
    );
  };
  /** Ends the sign-in whose code shows, and goes back: another starts once that one is stopped. */
  const cancel = () => {
    repair?.note();
    const mine = ++tries.current;
    // The page it goes back to ends it, and says so until the engine confirms it.
    if (onBack && held?.id !== undefined && (!repair || repair.canStop())) {
      live.current = false;
      return onBack({ cancel: held.id });
    }
    drop();
    setStarting(true);
    void stop().then(() => {
      if (tries.current === mine) setStarting(false);
    });
  };
  useEffect(() => {
    if (end === "failed") onBack?.({ failed: why });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it fails
  }, [end]);
  // A look can unmount this step. Consume the press on its row before starting.
  const taken = useRef(0);
  useEffect(() => {
    if (pressed === taken.current) return;
    taken.current = pressed;
    if (!pressed) return;
    onTaken?.();
    // One that has to be told an account starts once it is chosen, below.
    if (row.signInAccounts === undefined) start(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a press only
  }, [pressed]);
  // A reconnect: the sign-in held, asked and not answered, or being replaced, on the connection
  // before is stopped and, once that is done, another started, whose page opens on a press. The
  // answer of the one before does nothing; its code goes at once. The new one is started only while
  // the step is still here and nothing since (leaving, another welcome, a press) has taken its place.
  useEffect(() => {
    const before = held?.hello ?? pending.current ?? replacing.current;
    if (before === null || before === hello) return;
    const mine = ++tries.current;
    pending.current = null;
    replacing.current = hello;
    setStarting(false);
    drop();
    if (!origin.current) {
      live.current = false;
      replacing.current = null;
      return;
    }
    void stop().then(() => {
      if (!shown.current || tries.current !== mine) return;
      replacing.current = null;
      if (origin.current === here()) start(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a new connection only
  }, [hello]);
  // Past its time the code is gone: the engine ends its sign-in too.
  const expiresAt = held?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => {
      drop();
      setEnd("expired");
      void stop();
    }, expiresAt - Date.now());
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- its own time alone
  }, [expiresAt]);
  // Leaving the step leaves no sign-in waiting for a code that can't come, and an answer that comes
  // after opens and shows nothing; one that has ended is not stopped. An effect run again at once
  // (React's development check) is not a leaving.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      queueMicrotask(() => {
        if (shown.current) return;
        tries.current += 1;
        pending.current = null;
        if (live.current) void stop();
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on leaving
  }, []);
  // The engine's record says how it ended: by the sign-in's own mark where the engine gives one,
  // seen running or not; else once it was seen running. Ended there; a stop on leaving finds none,
  // which is all it says.
  const ended = endedOf(row, held?.id);
  if (ended !== undefined) {
    setOver(true);
    drop();
    setEnd(ended.end);
  } else if (held !== null && held.id === undefined && row.signingIn && held.running !== true)
    setHeld({ ...held, running: true });
  else if (held?.running === true && !row.signingIn) {
    setOver(true);
    drop();
    setEnd(endOf(row.lastSignIn));
  }
  const send = (event: FormEvent) => {
    event.preventDefault();
    const given = code.trim();
    if (sending.current || given === "" || held?.way !== "paste" || held.sent) return;
    sending.current = true;
    setCode("");
    setHeld({ ...held, sent: true });
    const attempt = tries.current;
    bridge.invoke({ type: "sendAgentSignInCode", agent, code: given, ...named }).catch(() => {
      // A later start's sign-in is its own: nothing of this one stops or clears it.
      if (tries.current !== attempt) return;
      drop();
      setEnd("refused");
      void stop();
    });
  };
  const waiting = (words: string) => (
    <span className="fr-state" role="status">
      <i className="fr-dot" data-tone="wait" />
      {words}
    </span>
  );
  const title = W.signInOn(where);
  if (end === "no-key-store")
    return (
      <NoKeyStore
        named={profileId !== undefined}
        retry={() => start(true)}
        row={row}
        where={where}
        n={n}
        primary={primary}
        checkAgain={checkAgain}
      />
    );
  // Whose sign-in only its program's own answer ends: with none in time, it didn't finish.
  if (end === "failed" || (end === "expired" && row.signsInBy !== undefined))
    return (
      <Step
        n={n}
        at="now"
        title={W.signInDidnt}
        line={why ?? (profileId === undefined ? signInDidntLine(row) : W.signInDidntNamedLine)}
      >
        {instead}
        <div className="fr-acts">
          <Button
            primary={primary}
            onClick={() => (row.signInAccounts === undefined ? start(true) : setEnd(null))}
          >
            {W.tryAgain}
          </Button>
          <Button primary={false} onClick={checkAgain}>
            {W.checkAgain}
          </Button>
          <GetHelpButton quiet={false} />
        </div>
        {profileId === undefined && <SignInCommand row={row} />}
      </Step>
    );
  if (end === "expired")
    return (
      <Step n={n} at="now" title={title} line={W.expired}>
        <div className="fr-acts">
          <Button primary={primary} onClick={() => start(true)}>
            {W.newCode}
          </Button>
          {onBack && (
            <Button primary={false} onClick={() => onBack({ cancel: undefined })}>
              {W.cancel}
            </Button>
          )}
        </div>
      </Step>
    );
  const cancelCode = held && !(held.way === "paste" && held.sent) && (
    <Button primary={false} onClick={cancel}>
      {W.cancel}
    </Button>
  );
  if (held?.way === "device")
    return (
      <Step n={n} at="now" title={title} line={DEVICE_LINE[agent]}>
        <Code line={held.code} face="code" />
        <div className="fr-acts">
          <a
            className="button"
            data-size="sm"
            data-variant={primary ? "primary" : undefined}
            href={held.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            {W.openThePage}
          </a>
          {cancelCode}
          <span className="fr-sp" />
          {waiting(W.waitingForEntry)}
        </div>
      </Step>
    );
  if (row.signInAccounts !== undefined)
    return (
      <Step n={n} at="now" title={W.signInHow(facts.name)} line={DEVICE_START[agent]}>
        <div className="fr-acts">
          {row.signInAccounts.map((each) => (
            <Button
              key={each}
              primary={false}
              disabled={starting}
              onClick={() => {
                account.current = each;
                start(true);
              }}
            >
              {SIGN_IN_ACCOUNTS[each]}
            </Button>
          ))}
        </div>
      </Step>
    );
  if (DEVICE_START[agent] !== undefined)
    return (
      <Step
        n={n}
        at="now"
        title={title}
        line={DEVICE_START[agent]}
        action={
          <Button primary={primary} disabled={starting} onClick={() => start(true)}>
            {W.signIn}
          </Button>
        }
      />
    );
  if (held?.way === "paste" && held.opened)
    return (
      <Step n={n} at="now" title={title} line={W.pasteLine(facts.name)}>
        {!held.sent && <PasteCode code={code} onChange={setCode} onSubmit={send} />}
        {instead}
        <div className="fr-acts">
          {cancelCode}
          {waiting(held.sent ? W.waitingFor(facts.name) : W.waitingForCode)}
        </div>
      </Step>
    );
  return (
    <Step
      n={n}
      at="now"
      title={title}
      line={end === "refused" ? W.codeRefused : W.pasteLine(facts.name)}
    >
      <div className="fr-acts">
        <Button
          primary={primary}
          disabled={starting}
          onClick={() => {
            if (held?.way !== "paste" || end === "refused") return start(true);
            window.open(held.url, "_blank", "noopener,noreferrer");
            setHeld({ ...held, opened: true });
          }}
        >
          {W.openSignInPage}
        </Button>
        {cancelCode}
      </div>
    </Step>
  );
}

/** After Cancel here, until the engine confirms it: being stopped, or no answer came. */
function StopStep({
  n,
  pending,
  primary,
  checkAgain,
  cancel,
}: {
  n?: number;
  pending: boolean;
  primary: boolean;
  checkAgain: () => void;
  cancel: () => void;
}) {
  return (
    <Step
      {...(n !== undefined && { n })}
      at="now"
      title={<span role="status">{pending ? W.stoppingSignIn : W.stopUnconfirmed}</span>}
      line={pending ? undefined : W.stopUnconfirmedLine}
    >
      <div className="fr-acts">
        {!pending && (
          <Button primary={primary} onClick={checkAgain}>
            {W.checkAgain}
          </Button>
        )}
        <Button primary={false} disabled={pending} onClick={cancel}>
          {W.cancel}
        </Button>
      </div>
    </Step>
  );
}

/** The page holds a link whose sign-in isn't the one that runs now: seen running or not, it's over. */
const linkIsOver = (row: EngineAgent, link: PageLink | undefined): boolean =>
  link !== undefined && anotherRuns(row, link.id);

/** A sign-in the page started is over, or its row shows another: its link goes too. */
const GONE = { signIn: undefined, attempt: undefined, link: undefined } as const;

/** Where a command is run there: only Windows' own install lines, or its name, say it is a PC. */
const shellOn = (computer: string, rows: readonly EngineAgent[]): "PowerShell" | "Terminal" =>
  computer === "this PC" || rows.some((each) => onWindows(each.installCommand))
    ? "PowerShell"
    : "Terminal";

/** What the card's own presses left: as a first-run row's `Done` has it for its sign-in. */
type Mine = {
  signIn?: "pending" | "started" | "running" | "failed" | undefined;
} & Pick<Done, "signInLine" | "attempt" | "link" | "next" | "codeWay" | "awayPress">;

/**
 * A named subscription's sign-in, on its page in Settings › Providers (#4119): first run's
 * sign-in for one subscription of `row`'s agent, `account`. Its program's own page signs in on its
 * own folder; by code where first run's would. It waits as first run does, by the sign-in's own
 * mark, and the page's account says when it is signed in.
 */
export function SubscriptionSignIn({
  repair,
  row,
  account,
  computer,
  away,
  hello,
}: {
  repair?: RunRepair;
  /** The agent's row: whether the engine can start its sign-in. */
  row: EngineAgent;
  account: GatewayAccount;
  /** Where the bots run, as the app says it. */
  computer: string;
  /** The bots run on another computer (a paired app): the sign-in goes by code. */
  away: boolean;
  hello: number;
}) {
  const bridge = useBridge();
  const { agent } = row;
  const facts = AGENT_FACTS[agent];
  const profileId = account.id;
  const own = subscriptionRow(row, account);
  const [mine, setMine] = useState<Mine>({});
  const change = (next: Mine) => setMine((was) => ({ ...was, ...next }));
  /** Each press, counted: an answer to one before the last, or cancelled, does nothing. */
  const presses = useRef(0);
  /** The start not answered yet. */
  const starting = useRef<Promise<AgentSignInStart> | null>(null);
  const stops = useLocalStops(
    bridge,
    bridge.getState().connection,
    [ownRow(row, account)],
    profileId,
  );
  const stop = stops.of(agent);
  const was = mine.signIn;
  if (linkIsOver(own, mine.link)) change({ link: undefined });
  if ((was === "pending" || was === "started" || was === "running") && endedOf(own, mine.attempt))
    change(GONE);
  // Seen running, and another runs now: this page shows that one.
  else if (was === "running" && anotherRuns(own, mine.attempt)) change(GONE);
  else if (
    own.signingIn &&
    (was === "pending" || was === "started") &&
    !anotherRuns(own, mine.attempt)
  )
    change({ signIn: "running" });
  else if (was === "running" && !own.signingIn && own.lastSignInId === undefined)
    change({ signIn: undefined });
  const byCode = away || own.signedOutBecause === "unreachable" || mine.codeWay === true;
  const signIn = () => {
    if (starting.current || stop || (repair && !repair.current())) return;
    repair?.note();
    // Named here where the engine takes a name, so Cancel can say which one also before it answers.
    const attempt = own.signingInId === undefined ? undefined : randomId();
    change({ signIn: "pending", signInLine: undefined, attempt, link: undefined });
    const press = ++presses.current;
    const asked = bridge.invoke({
      type: "signInAgent",
      agent,
      profileId,
      ...(attempt && { attempt }),
    });
    starting.current = asked;
    asked.then(
      (start) => {
        if (presses.current !== press) return;
        starting.current = null;
        const id = start.result === "started" ? start.id : undefined;
        repair?.note(start);
        if (endedOf(rowNow(bridge, row, profileId), id) !== undefined)
          return change({ signIn: undefined });
        change({
          signIn:
            start.result === "already"
              ? undefined
              : start.result === "failed"
                ? "failed"
                : "started",
          signInLine: start.result === "failed" ? failedLine(bridge, agent, start) : undefined,
          attempt: id,
          link: linkOf(start),
        });
      },
      (failure) => {
        if (presses.current !== press) return;
        starting.current = null;
        change({ signIn: "failed", signInLine: messageOf(failure) });
      },
    );
  };
  const shown = shownAttempt(own, mine);
  /** Ends that sign-in or none: then the page says what runs now. */
  const end = (attempt: string | undefined) => {
    presses.current += 1;
    repair?.note();
    stops.cancel(ownRow(row, account), attempt, starting.current ?? undefined);
    starting.current = null;
    change(GONE);
  };
  const cancel = () => end(shown);
  const ending = useRef<string | undefined>(undefined);
  const startOver = (next: Next) => {
    ending.current = shown;
    cancel();
    change({ next });
  };
  useEffect(() => {
    if (mine.next === undefined) return;
    const then = nextStep(ownRow(row, account), stop, ending.current);
    if (then === "wait") return;
    change({ next: undefined });
    if (then === "drop") return;
    if (mine.next === "again") signIn();
    else change({ codeWay: true, awayPress: (mine.awayPress ?? 0) + 1 });
  });
  const checkAgain = () => {
    const now = bridge.getState().accounts.accounts.find((each) => each.id === profileId);
    if (now) stops.check(ownRow(row, now));
    if (repair) return repair.checkAgain();
    const before = presses.current;
    const on = bridge.getState().connection.hello;
    void bridge
      .invoke({ type: "refreshAccounts", named: true, fresh: true })
      .catch(() => {})
      .then(() => {
        if (sameSignIn(before, presses.current, on, bridge.getState().connection.hello))
          change({ signIn: undefined });
      });
  };
  const waiting = own.signingIn || was === "pending" || was === "started" || was === "running";
  const codeRefused = was !== "failed" && own.lastSignIn === "code-refused";
  let step: ReactNode;
  if (byCode)
    step = (
      <AwaySignIn
        row={own}
        repair={repair}
        where={computer}
        primary
        hello={hello}
        // Its own buttons start it, but for the code chosen beside the page's own sign-in.
        pressed={mine.awayPress ?? 0}
        onTaken={() => change({ awayPress: 0 })}
        checkAgain={checkAgain}
        profileId={profileId}
        step={null}
        {...(mine.codeWay && {
          onBack: (back) => {
            change({ codeWay: undefined });
            if ("failed" in back) change({ signIn: "failed", signInLine: back.failed });
            else if (back.cancel !== undefined) end(back.cancel);
          },
        })}
      />
    );
  else if (stop || mine.next)
    step = (
      <StopStep pending={stop?.pending ?? true} primary checkAgain={checkAgain} cancel={cancel} />
    );
  else if (waiting)
    step = (
      <SigningIn
        row={own}
        line={W.signingInHereLine}
        link={mine.link}
        attempt={shown}
        shell={shellOn(computer, [row])}
        profileId={profileId}
        onCancel={cancel}
        onStartOver={startOver}
      />
    );
  // Stopped, out of time or failed to start: the engine's record says so, whoever pressed.
  else if (was === "failed" || (own.lastSignIn !== null && own.lastSignIn !== "finished"))
    step = (
      <Step
        at="now"
        title={W.signInDidnt}
        line={
          codeRefused
            ? W.codeRefused
            : (was === "failed" && mine.signInLine) || W.signInDidntNamedLine
        }
      >
        <div className="fr-acts">
          <Button primary onClick={signIn}>
            {codeRefused ? W.openSignInPage : W.tryAgain}
          </Button>
          <Button primary={false} onClick={checkAgain}>
            {W.checkAgain}
          </Button>
          <GetHelpButton quiet={false} />
        </div>
      </Step>
    );
  else
    step = (
      <Step
        at="now"
        title={W.signIn}
        line={W.signInLine(facts.name)}
        action={
          <Button primary onClick={signIn}>
            {W.signIn}
          </Button>
        }
      />
    );
  return (
    <div className="facts settings-card b-sign-in" data-testid="subscription-sign-in">
      <p className="b-hint">{W.signInWithAccount(account.label ?? "")}</p>
      <ol className="fr-steps">{step}</ol>
    </div>
  );
}

/** The rows' order within each group, installed and not, as the page draws them. */
const ORDER: readonly EngineAgentKind[] = ["claude", "codex", "opencode", "kiro", "copilot"];

/** The agents always listed. Any other is listed once it is on the computer, else folded. */
const ALWAYS: readonly EngineAgentKind[] = ["claude", "codex"];

/** A row under More agents: coming in as it opens, or going as it closes. */
type Fold = "in" | "out";

/** How long the folded rows take to go when More agents closes; none under reduced motion. */
const FOLD_CLOSE_MS = 140;

/**
 * Which agents fold under More agents: any but `ALWAYS` that isn't on the computer, as its last
 * finished look found it (`here`), or that hasn't been looked at yet. A look under way keeps
 * where a row is.
 */
export function foldedAgents(
  rows: readonly Pick<EngineAgent, "agent" | "state">[],
  here: Partial<Record<EngineAgentKind, boolean>>,
): EngineAgentKind[] {
  return rows
    .filter((row) => !ALWAYS.includes(row.agent))
    .filter((row) =>
      row.state === "looking" ? here[row.agent] !== true : row.state === "not-found",
    )
    .map((row) => row.agent);
}

/** A Set up the page pressed, as `Done` keeps it. */
type SetUpPress = Pick<Done, "installerRan"> & { install?: string | undefined };

/**
 * A press as the engine's row has it since: a pending one, once its installer runs, keeps that it
 * ran. One that found another install running, or was never answered, says no more once the row
 * shows that install: the row then has the last word on how it ends. So does one that stopped
 * waiting, or found another running, once the row says that none runs any more.
 */
export function followSetUp<T extends SetUpPress>(row: EngineAgent, press: T): T {
  // The installer it waited on has ended without its program.
  if (row.installUnfinished && (press.install === "timed-out" || press.install === "busy"))
    return { ...press, install: undefined };
  if (!installs(row)) return press;
  if (press.install === "busy" || press.install === "no-answer")
    return { ...press, install: undefined };
  return press.install === "pending" && !press.installerRan
    ? { ...press, installerRan: true }
    : press;
}

/** How a press of Set up, or an install before it, came to nothing; undefined when none did. */
export const installEnd = (row: EngineAgent, install: Done["install"]): Failure | undefined => {
  const noted = row.installUnfinished ? "unfinished" : undefined;
  if (install === "no-answer") return noted ?? "cannot-start";
  // What this page's own press came to says more than the engine's note of an earlier one.
  return install === "pending" ? undefined : (install ?? noted);
};

/**
 * Before the installer starts, the engine checks whether the agent is already there.
 * Once it starts, keep the install step until the press settles.
 */
export function setUpUnderWay(
  row: EngineAgent,
  press: SetUpPress,
): { title: string; installer: boolean } | null {
  const { name, maker } = AGENT_FACTS[row.agent];
  const { install } = press;
  const installer = installs(row) || (install === "pending" && press.installerRan === true);
  if (!installer && install !== "pending") return null;
  return {
    title:
      row.installStep !== undefined
        ? W.installStep[row.installStep](name, maker, row.installSize)
        : installer
          ? W.installing(name)
          : W.checking(name),
    installer,
  };
}

/** A sign-in on home after Skip for now: how it stands, by its program's name, and Cancel. */
function HomeSignIn({
  name,
  says,
  waits,
  attempt,
  busy,
  onCancel,
}: {
  name: string;
  says: string;
  waits: boolean;
  /** The sign-in its Cancel is of: another one's is another button. */
  attempt: string | undefined;
  /** Its Cancel is asked and not answered yet. */
  busy: boolean;
  /** None once it is over. */
  onCancel: (() => void) | undefined;
}) {
  const said = useRef<HTMLSpanElement>(null);
  return (
    <div className="fr-acts" role="group" aria-label={name} data-testid="home-sign-in">
      <span ref={said} className="fr-state" role="status" tabIndex={-1}>
        {waits && <i className="fr-dot" data-tone="wait" />}
        {says}
      </span>
      {onCancel && (
        <Button
          key={attempt}
          primary={false}
          disabled={busy}
          onClick={() => {
            // Cancel goes with the wait: the keyboard stays on what became of it.
            said.current?.focus();
            onCancel();
          }}
        >
          {W.cancel}
        </Button>
      )}
    </div>
  );
}

type RunRepair = {
  account: GatewayAccount;
  status: EngineAgent["state"];
  /** Its last check was answered: one that failed found nothing. */
  answered: boolean;
  checkAgain: () => void;
  current: () => boolean;
  canStop: () => boolean;
  note: (answer?: AgentSignInStart) => void;
};

/** Where no computer is given: a page of its own, with no connection. */
const NOWHERE: GatewayStamp = { gatewayId: null, target: 0 };

export function FirstRun({
  refusal,
  repair,
  agents: given,
  accounts,
  setupAccounts = null,
  limits,
  computer,
  away = false,
  hello = 0,
  stamp,
  fromNewBot = false,
  first = true,
  opened = null,
  machine = null,
  found = null,
  onBringOver = () => {},
  onChooseFolder,
  folderNote = null,
  gateway = false,
  home,
  onStart: start,
  onClose: close,
}: {
  /** The shell keeps a refusal when a computer switch replaces all the rows. */
  refusal?: [boolean, (value: boolean) => void];
  repair?: RunRepair;
  agents: readonly EngineAgent[];
  accounts: readonly GatewayAccount[];
  /** The accounts and model list read on this connection, for setup and its prices. */
  setupAccounts?: AccountsState | null;
  limits?: ProviderLimits | undefined;
  /** Where the bots run, as the app says it: "this Mac", "this PC", or the computer's name. */
  computer: string;
  /** The bots run on another computer (a paired app): sign-ins go by code. */
  away?: boolean;
  /** The connection's hello: a new one restarts a sign-in by code. */
  hello?: number;
  /** The computer shown on this page. */
  stamp?: GatewayStamp;
  /** Closing setup returns to the subscription already selected for a new bot. */
  fromNewBot?: boolean;
  /** The first run, whose end is Start; opened again later, it ends with Done. */
  first?: boolean;
  /** The row open as the page opens: a chat's agent that couldn't answer. */
  opened?: EngineAgentKind | null;
  /**
   * The bots live on a machine set up over SSH, `computer` by name: the page opens on where they
   * live, with the line to keep them running past a sign-out when that machine wouldn't let
   * Clawtrate change it (`lingerCommand`).
   */
  machine?: { lingerCommand: string | null } | null;
  /** What the engine found to bring over, once it has looked. */
  found?: Found | null;
  onBringOver?: () => void;
  /** Choose folder, on this Mac's engine only, when its OpenClaw has no bots. */
  onChooseFolder?: (() => void) | undefined;
  /** What the last folder chosen brought instead of bots. */
  folderNote?: ChosenNote | null;
  /** The install connected to an OpenClaw gateway: its first launch on the engine. */
  gateway?: boolean;
  /**
   * Skipped: the page is out of sight, and its sign-ins that wait on this computer show on home,
   * in `slot`. `onWaiting` hears whether any does.
   */
  home?: { slot: HTMLElement | null; onWaiting: (waiting: boolean) => void } | undefined;
  onStart: (setUp: EngineAgentKind | null) => void;
  onClose: (setUp: EngineAgentKind | null) => void;
}) {
  const bridge = useBridge();
  const previewOn = first && !fromNewBot ? stamp?.gatewayId : null;
  const readPlan = () => (previewOn ? savedFirstPlan(previewOn) : null);
  const saved = useSyncExternalStore(onFirstPlan, readPlan, readPlan);
  const localRefusal = useState(false);
  const [notSent, setNotSent] = refusal ?? localRefusal;
  const [open, setOpen] = useState<EngineAgentKind | null>(opened);
  const [completed, setCompleted] = useState<EngineAgentKind | null>(null);
  const onStart = () => start(completed);
  const onClose = () => close(completed);
  // Offer account-free models first, then installed agents, then the rest. Keep a row in
  // its first group so installing it or enabling its own models doesn't move it under the pointer.
  const [placed, setPlaced] = useState<Partial<Record<EngineAgentKind, number>>>({});
  const seen = given.filter((each) => each.state !== "looking" && placed[each.agent] === undefined);
  const groups = { ...placed };
  for (const each of seen) {
    if (each.state === "not-found") groups[each.agent] = 1;
    else if (open === null && each.freeModels === "offered" && canOfferOwnModels(each))
      groups[each.agent] = -1;
    else groups[each.agent] = 0;
  }
  if (seen.length > 0) setPlaced(groups);
  const place = (agent: EngineAgentKind) => groups[agent] ?? 0;
  // Each agent's last finished look: on the computer or not. A row that is found moves up out of
  // More agents by itself; one that looks again stays where it is.
  const [here, setHere] = useState<Partial<Record<EngineAgentKind, boolean>>>({});
  const lookedAt = given.filter(
    (each) => each.state !== "looking" && here[each.agent] !== (each.state !== "not-found"),
  );
  const hereNow = { ...here };
  for (const each of lookedAt) hereNow[each.agent] = each.state !== "not-found";
  if (lookedAt.length > 0) setHere(hereNow);
  const folded = foldedAgents(given, hereNow);
  const none = given.length > 0 && given.every((each) => hereNow[each.agent] === false);
  // Once none was there, the lead stays until one is ready: it doesn't change as one is installed.
  const [settingUp, setSettingUp] = useState(false);
  if (none && !settingUp) setSettingUp(true);
  // Keep the last answer during a recheck, but never advertise a missing or unusable option.
  const [offersOwnModels, setOffersOwnModels] = useState(false);
  const openCode = given.find((each) => each.agent === "opencode");
  const price = openCodePrice(setupAccounts?.models ?? []);
  const free = price === "free";
  const ownLine = free ? W.freeNoAccount : price === "paid" ? W.priced : W.priceUnknown;
  const useModels = free ? W.useFreeModels : W.useOwnModels;
  const offersOpenCode =
    openCode?.state === "looking" ? offersOwnModels : given.some(canOfferOwnModels);
  if (offersOpenCode !== offersOwnModels) setOffersOwnModels(offersOpenCode);
  // Opened at the row of an agent that isn't there: unfolded.
  const [more, setMore] = useState(() => opened !== null && folded.includes(opened));
  /** While the folded rows go, after More agents closed. */
  const [closing, setClosing] = useState(false);
  const toggleMore = () => {
    if (!more) return setMore(true);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    setMore(false);
    if (still) return;
    setClosing(true);
    window.setTimeout(() => setClosing(false), FOLD_CLOSE_MS);
  };
  // Opened at an agent's row: that row in view, however many stand above it.
  const rows = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (opened !== null)
      rows.current
        ?.querySelector(`[data-agent="${opened}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [opened]);
  // An earlier engine can report the missing plan on the default account alone.
  const agents = given
    .map((row): EngineAgent =>
      row.state === "ready" &&
      accounts.some((each) => each.id === `${row.agent}:${row.agent}` && each.namesNoPaidPlan)
        ? { ...row, state: "needs-plan" }
        : row,
    )
    .sort(
      (a, b) => place(a.agent) - place(b.agent) || ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent),
    );
  /** After Set up both: the rows still to open, in order. */
  const [queue, setQueue] = useState<EngineAgentKind[]>([]);
  const [done, setDone] = useState<Partial<Record<EngineAgentKind, Done>>>({});
  const mark = (agent: EngineAgentKind, change: Done) =>
    setDone((was) => ({ ...was, [agent]: { ...was[agent], ...change } }));
  /** Each row's sign-in presses, counted: an answer to one before the last, or cancelled, does nothing. */
  const signIns = useRef<Partial<Record<EngineAgentKind, number>>>({});
  /** The starts not answered yet. */
  const starting = useRef(new Map<EngineAgentKind, Promise<AgentSignInStart>>());
  const shownOn = stamp ?? (repair ? bridge.getState().connection : NOWHERE);
  const stops = useLocalStops(bridge, shownOn, agents);
  const find = (agent: EngineAgentKind) => agents.find((each) => each.agent === agent);

  // Signing in can finish without a paid plan. Continue with the next program in either case.
  const doneHere = (row: EngineAgent | undefined) => isReady(row) || row?.state === "needs-plan";

  // A sign-in the page started shows as waiting until the engine says it runs, then until it ends:
  // by its own mark where the engine gives one, seen running or not; else once it was seen running.
  for (const each of agents) {
    if (done[each.agent]?.codeWay && doneHere(each)) mark(each.agent, { codeWay: undefined });
    if (
      done[each.agent]?.missed &&
      // A run's own check starts with the press, before the row says one runs.
      repair?.status !== "looking" &&
      each.state !== "not-found" &&
      each.state !== "looking" &&
      each.sameCopy !== true
    )
      mark(each.agent, { missed: undefined });
    const was = done[each.agent]?.signIn;
    if (linkIsOver(each, done[each.agent]?.link)) mark(each.agent, { link: undefined });
    const waiting = was === "pending" || was === "started" || was === "running";
    if (waiting && endedOf(each, done[each.agent]?.attempt) !== undefined) mark(each.agent, GONE);
    // Seen running, and another runs now: the row shows that one.
    else if (was === "running" && anotherRuns(each, done[each.agent]?.attempt))
      mark(each.agent, GONE);
    else if (
      each.signingIn &&
      (was === "pending" || was === "started") &&
      !anotherRuns(each, done[each.agent]?.attempt)
    )
      mark(each.agent, { signIn: "running" });
    // An engine that gives marks: only this sign-in's own end ends the wait, never another's
    // running ending. One that gives none: its end is once it was seen running.
    else if (was === "running" && !each.signingIn && each.lastSignInId === undefined)
      mark(each.agent, { signIn: undefined });
    // An engine that started again meanwhile kept neither the sign-in nor its end.
    else if (
      (was === "started" || was === "running") &&
      !each.signingIn &&
      done[each.agent]?.hello !== hello
    )
      mark(each.agent, GONE);
    const press = done[each.agent];
    const followed = press && followSetUp(each, press);
    if (followed !== undefined && followed !== press) mark(each.agent, followed);
  }
  if (open !== null && doneHere(find(open))) {
    if (fromNewBot && isReady(find(open))) setCompleted(open);
    setOpen(queue.find((each) => each !== open && !doneHere(find(each))) ?? null);
    setQueue(queue.filter((each) => each !== open));
  }

  const install = (agent: EngineAgentKind) => {
    setOpen(agent);
    const row = find(agent);
    // Never a second one while one runs, from here or elsewhere; where the engine can't, the
    // open row says so.
    if (done[agent]?.install === "pending" || (row && installs(row))) return;
    if (!row?.canInstall) return;
    setNotSent(false);
    mark(agent, { install: "pending" });
    bridge.invoke({ type: "installAgent", agent, stamp: helloStamp({ ...shownOn, hello }) }).then(
      (end) =>
        mark(agent, {
          install: end.result === "failed" ? end.reason : undefined,
          during: end.result === "failed" ? end.during : undefined,
          installerRan: undefined,
        }),
      (error: unknown) => {
        const changed = messageOf(error)?.includes(CONNECTION_CHANGED);
        if (changed) setNotSent(true);
        mark(agent, { install: changed ? undefined : "no-answer", installerRan: undefined });
      },
    );
  };
  /** Its sign-in goes by code: on another computer, where this one can't reach it, always, or as chosen. */
  const byCode = (agent: EngineAgentKind) =>
    away ||
    find(agent)?.signedOutBecause === "unreachable" ||
    find(agent)?.signsInBy === "code" ||
    done[agent]?.codeWay === true;
  /** A sign-in on this computer that waits: one the page started, or one the engine shows. */
  const waitsHere = (row: EngineAgent) => {
    const was = done[row.agent]?.signIn;
    return (
      !byCode(row.agent) &&
      !doneHere(row) &&
      (row.signingIn || was === "pending" || was === "started" || was === "running")
    );
  };
  // Installs and local sign-ins keep going when the page is left.
  if (open === null) {
    const left =
      agents.find((each) => each.state === "not-found" && installs(each)) ??
      agents.find((each) => waitsHere(each) && !stops.of(each.agent));
    if (left) setOpen(left.agent);
  }
  /** The person's own Cancel ended the last one, and nothing has ended or waits since. */
  const cancelledHere = (row: EngineAgent) => {
    const own = done[row.agent]?.cancelled;
    if (own === undefined || row.lastSignInId === undefined || done[row.agent]?.next) return false;
    if (stops.of(row.agent) || waitsHere(row) || doneHere(row)) return false;
    return own.id !== undefined && row.lastSignInId === own.id
      ? row.lastSignIn === "not-finished"
      : row.lastSignInId === own.before;
  };
  const signIn = (agent: EngineAgentKind) => {
    if (starting.current.has(agent) || (repair && !repair.current())) return;
    setOpen(agent);
    const row = find(agent);
    if (!row || !startsSignIn(row) || stops.of(agent)) return;
    if (byCode(agent)) return mark(agent, { awayPress: (done[agent]?.awayPress ?? 0) + 1 });
    // One waits already: the open row shows it, with its Cancel.
    if (waitsHere(row)) return;
    // Named here where the engine takes a name, so Cancel can say which one also before it answers.
    const attempt = row.signingInId === undefined ? undefined : randomId();
    mark(agent, { signIn: "pending", attempt, link: undefined, hello, cancelled: undefined });
    const press = (signIns.current[agent] = (signIns.current[agent] ?? 0) + 1);
    const asked = bridge.invoke({ type: "signInAgent", agent, ...(attempt && { attempt }) });
    starting.current.set(agent, asked);
    asked.then(
      (start) => {
        // An answer to a press before the last, or one cancelled, does nothing but name that one.
        if (signIns.current[agent] !== press)
          return setDone((was) => {
            const own = was[agent]?.cancelled;
            if (own?.press !== press || start.result !== "started") return was;
            return { ...was, [agent]: { ...was[agent], cancelled: { ...own, id: start.id } } };
          });
        starting.current.delete(agent);
        const id = start.result === "started" ? start.id : undefined;
        // Ended before its answer came: nothing waits for it.
        if (endedOf(engineAgentOf(bridge, agent), id) !== undefined) return mark(agent, GONE);
        mark(agent, {
          signIn:
            start.result === "already"
              ? undefined
              : start.result === "failed"
                ? start.reason === "no-key-store"
                  ? start.reason
                  : "failed"
                : "started",
          signInLine: start.result === "failed" ? failedLine(bridge, agent, start) : undefined,
          attempt: id,
          link: linkOf(start),
        });
      },
      (failure) => {
        if (signIns.current[agent] !== press) return;
        starting.current.delete(agent);
        mark(agent, { signIn: "failed", signInLine: messageOf(failure) });
      },
    );
  };
  const cancel = (agent: EngineAgentKind, attempt?: string) => {
    const row = find(agent);
    // Never another computer's: the page can be a moment behind.
    if (!row || (stamp && !sameComputer(stamp, bridge.getState().connection))) return;
    const id = attempt ?? shownAttempt(row, done[agent]);
    const press = signIns.current[agent] ?? 0;
    // Pressed again, it is still of the first one.
    const cancelled = stops.of(agent)
      ? done[agent]?.cancelled
      : { press, id, before: row.lastSignInId };
    stops.cancel(row, id, starting.current.get(agent));
    starting.current.delete(agent);
    signIns.current[agent] = press + 1;
    mark(agent, { ...GONE, cancelled });
  };
  const startOver = (agent: EngineAgentKind, next: Next) => {
    cancel(agent);
    mark(agent, { next });
  };
  useEffect(() => {
    for (const row of agents) {
      const { agent } = row;
      const own = done[agent];
      if (own?.next === undefined) continue;
      const then = nextStep(row, stops.of(agent), own.cancelled?.id);
      if (then === "wait") continue;
      mark(agent, { next: undefined });
      if (then === "drop") continue;
      if (own.next === "again") signIn(agent);
      else
        mark(agent, {
          codeWay: true,
          awayPress: (own.awayPress ?? 0) + 1,
          cancelled: undefined,
        });
    }
  });
  const chooseFreeModels = (agent: EngineAgentKind) => {
    mark(agent, { freeModels: "pending" });
    bridge.invoke({ type: "useFreeModels", ...(stamp && { stamp }) }).then(
      () => mark(agent, { freeModels: undefined }),
      (failure) => mark(agent, { freeModels: { line: messageOf(failure) } }),
    );
  };
  const checkAgain = (agent: EngineAgentKind) => {
    const row = engineAgentOf(bridge, agent);
    if (row) stops.check(row);
    if (repair) {
      mark(agent, { missed: true });
      return repair.checkAgain();
    }
    const before = signIns.current[agent];
    const on = bridge.getState().connection.hello;
    void bridge
      .invoke({ type: "refreshAccounts", fresh: true })
      .then(
        () => true,
        () => false,
      )
      .then((missed) => {
        if (sameSignIn(before, signIns.current[agent], on, bridge.getState().connection.hello))
          mark(agent, { install: undefined, signIn: undefined, missed });
      });
  };
  /** Check again was pressed and answered, and found no copy that starts. */
  const missedAgain = (row: EngineAgent) =>
    done[row.agent]?.missed === true && repair?.answered !== false;
  /** Check again found the very copy the look before it found. */
  const foundAgain = (row: EngineAgent) => missedAgain(row) && row.sameCopy === true;
  const openAgain = (row: EngineAgent) =>
    row.state === "not-found" &&
    missedAgain(row) &&
    onWindows(row.installCommand) && (
      <p className="fr-line" role="status">
        {foundAgain(row) ? W.oldCopyFirst : W.openAgain(machineName({ computer }))}
      </p>
    );
  // The rows listed, and those folded under More agents.
  const listed = agents.filter((each) => !folded.includes(each.agent));
  const tucked = agents.filter((each) => folded.includes(each.agent));
  const bothAtOnce = listed.filter(
    (each) =>
      each.state === "not-found" &&
      each.canInstall &&
      done[each.agent]?.install !== "not-supported" &&
      !BY_HAND.includes(each.agent) &&
      setUpUnderWay(each, done[each.agent] ?? {}) === null,
  );
  const setUpBoth = () => {
    setQueue(bothAtOnce.map((each) => each.agent));
    for (const each of bothAtOnce) install(each.agent);
    setOpen(bothAtOnce[0]!.agent);
  };

  // One that can run a bot: ready, or one set up by hand that is there with nothing said of its
  // sign-in, which its row shows as Installed. OpenCode with only its own models needs them chosen first.
  const usable = agents.filter(
    (each) =>
      isReady(each) ||
      (BY_HAND.includes(each.agent) &&
        each.state === "unknown" &&
        each.freeModels === undefined &&
        !isOff(each)),
  );
  const set = usable.length > 0;
  // One that named no paid plan holds nobody back: Claude Code doesn't always name one, and only a
  // run tells. Nothing says that all is set then.
  const ready = set || agents.some((each) => each.state === "needs-plan" && !isOff(each));
  const reached = firstLimits(limits);
  const now = useUsedUpClock(
    accounts,
    reached.map((each) => each.until),
  );
  const warnings = reached.filter(
    (each) => each.until > now && usable.some((row) => row.agent === each.provider),
  );
  const warningFor = (agent: EngineAgentKind) =>
    warnings
      .filter((each) => each.provider === agent)
      .map((each) => each.words)
      .join(" ");
  // One is ready: a look at the others later says nothing of setting one up.
  if (ready && settingUp) setSettingUp(false);
  // A choice beside a program in New bot goes straight to its steps. Keep the other
  // programs available to the checks for plans and sign-ins, even when only one is shown.
  const direct = fromNewBot && opened !== null ? find(opened) : undefined;
  const lead = direct
    ? direct.agent
    : ready
      ? null
      : (open ?? listed.find((each) => each.state !== "looking" && !doneHere(each))?.agent);

  // Bring your bots over: shown when bots are found; also when OpenClaw there has none, on a
  // machine's ready page or with Choose folder on this Mac. It opens once one agent is ready.
  // While it looks again, what it found before stays.
  const looked = found != null && found.status !== "idle" ? found : null;
  const byProduct = looked === null ? [] : foundByProduct(looked);
  const foundBots = byProduct.reduce((total, each) => total + each.bots, 0);
  const emptyOpenClaw =
    (machine !== null || onChooseFolder !== undefined) &&
    foundBots === 0 &&
    looked !== null &&
    looked.homes.some((home) => home.product === "openclaw" && home.bots?.length === 0);
  /** Bots found make Bring them over the main button, once one agent is ready. */
  const bringLeads = first && ready && foundBots > 0;
  const faces = (found?.homes ?? [])
    .flatMap((home) => home.bots?.filter((bot) => !bot.before) ?? [])
    .slice(0, 3);
  const bring = (foundBots > 0 || emptyOpenClaw) && (
    <>
      <div className="fr-part">
        <h3>{B.title}</h3>
        {!ready && <span className="fr-note">{B.afterOneIsReady}</span>}
      </div>
      <div className="fr-card bring-found" data-locked={ready ? undefined : ""}>
        <div className="fr-row" data-testid="bring-found">
          {foundBots > 0 && (
            <span className="bring-stack" aria-hidden="true">
              {faces.map((bot) => (
                <Creature key={bot.source} choice={defaultAvatar(bot.source)} />
              ))}
            </span>
          )}
          <div className="fr-grow">
            <p className="fr-name">
              {foundBots === 0
                ? B.noneFoundOn(computer)
                : machine !== null || gateway
                  ? `${foundWords(byProduct)} on ${computer}`
                  : foundWords(byProduct)}
            </p>
            {foundBots > 0 && (machine !== null || ready) && (
              <p className="fr-line">{machine !== null ? B.comeOverOn(computer) : B.copiesHere}</p>
            )}
            {foundBots === 0 && onChooseFolder && (
              <FolderNote note={folderNote} typed={machine !== null} />
            )}
          </div>
          {ready && foundBots > 0 && (
            <Button primary={bringLeads} onClick={onBringOver}>
              {B.bringThemOver}
            </Button>
          )}
          {ready && foundBots === 0 && onChooseFolder && (
            <Button primary={false} onClick={onChooseFolder}>
              {machine !== null ? B.typeFolder : B.chooseFolder}
            </Button>
          )}
        </div>
      </div>
    </>
  );

  /** The plan a ready row names; never the agent's own name again. */
  const plan = (agent: EngineAgentKind) => {
    const title = accounts.find((each) => each.id === `${agent}:${agent}`)?.title;
    return title === undefined || title === AGENT_FACTS[agent].name
      ? AGENT_FACTS[agent].plan
      : title;
  };

  const shell = shellOn(computer, agents);
  /** OpenCode's own sign-in, to any provider: its command behind Other ways, with `more` under it. */
  const ownSignIn = (row: EngineAgent, more?: ReactNode) =>
    row.signInCommand && (
      <OtherWays line={W.anotherProvider(shell)}>
        <Code line={row.signInCommand} />
        {more}
      </OtherWays>
    );

  const awaitingInstall = (row: EngineAgent) =>
    row.state === "not-found" &&
    row.canInstall &&
    !installs(row) &&
    !row.installUnfinished &&
    done[row.agent]?.install === undefined;

  // The way without a paid plan is only beside a Codex a person can use here: this page has its row.
  const codex = find("codex");
  const codexHere = codex !== undefined && !isOff(codex);

  const openSteps = (row: EngineAgent): ReactNode => {
    const { agent } = row;
    const facts = AGENT_FACTS[agent];
    const mine = done[agent] ?? {};
    const primary = lead === agent;
    if (row.state === "not-found") {
      const underWay = setUpUnderWay(row, mine);
      const installing = underWay !== null;
      const how = installEnd(row, mine.install);
      /** The maker's command, behind Other ways, with `more` under it. */
      const byCommand = (more?: ReactNode) =>
        row.installCommand && (
          <OtherWays line={W.runCommand(facts.maker, shell)}>
            <Code line={row.installCommand} />
            {more}
          </OtherWays>
        );
      let first: ReactNode;
      if (awaitingInstall(row))
        first = (
          <Step
            n={1}
            at="now"
            title={W.install(facts.name)}
            line={agent === "claude" ? W.notHere(computer) : toSetUp(agent, computer)}
            action={
              <Button
                primary={primary}
                label={W.install(facts.name)}
                onClick={() => install(agent)}
              >
                Install
              </Button>
            }
          />
        );
      else if (installing)
        first = (
          <Step
            n={1}
            at="now"
            title={<span className="fr-shim">{underWay.title}</span>}
            line={
              underWay.installer &&
              (row.installSlow ? W.installingLong : W.installingLine(facts.maker))
            }
          >
            {underWay.installer && row.installCommand && (
              <OtherWays key="installing">
                <Code line={row.installCommand} />
              </OtherWays>
            )}
          </Step>
        );
      else if (mine.install === "timed-out")
        first = (
          <Step n={1} at="now" title={W.slow} line={W.slowLine(mine.during)}>
            <div className="fr-acts">
              <Button primary={primary} onClick={() => install(agent)}>
                {W.tryAgain}
              </Button>
              <GetHelpButton quiet={false} />
            </div>
          </Step>
        );
      else
        first = (
          <Step
            n={1}
            at="now"
            title={how === "busy" ? W.beingInstalled(facts.name) : W.didntInstall(facts.name)}
            line={INSTALL_ENDS[how as Failure]?.(facts.name, computer, mine.during)}
          >
            <div className="fr-acts">
              <Button primary={primary} onClick={() => install(agent)}>
                {W.tryAgain}
              </Button>
              <GetHelpButton quiet={false} />
            </div>
            {byCommand(
              <div className="fr-acts">
                <Button primary={false} onClick={() => checkAgain(agent)}>
                  {W.checkAgain}
                </Button>
              </div>,
            )}
          </Step>
        );
      return (
        <>
          {first}
          <Step
            n={2}
            at="later"
            title={agent === "opencode" ? W.useOwnModels : W.signIn}
            line={installing && startsSignIn(row) ? W.signInLater(facts.account) : undefined}
          />
        </>
      );
    }
    const waiting =
      row.signingIn ||
      mine.signIn === "pending" ||
      mine.signIn === "started" ||
      mine.signIn === "running";
    const stop = stops.of(agent);
    const codeRefused = mine.signIn !== "failed" && row.lastSignIn === "code-refused";
    const instead = agent === "claude" && codexHere && <p className="fr-line">{NO_PAID_PLAN}</p>;
    let second: ReactNode;
    if (row.freeModels !== undefined) {
      const refused = typeof mine.freeModels === "object" && mine.freeModels.line;
      second = (
        <Step n={2} at="now" title={useModels} line={free ? undefined : ownLine}>
          <p className="fr-line">{W.freeModelsLine}</p>
          {fromNewBot && (
            <p className="fr-line">
              {free ? "Free models" : "These models"} will be available to all bots on {computer}.
            </p>
          )}
          {refused && (
            <p className="fr-line" role="alert">
              {refused}
            </p>
          )}
          <div className="fr-acts">
            <Button
              primary={primary}
              disabled={mine.freeModels === "pending"}
              onClick={() => chooseFreeModels(agent)}
            >
              {fromNewBot ? (free ? "Enable free models" : "Enable these models") : useModels}
            </Button>
          </div>
          {ownSignIn(
            row,
            <div className="fr-acts">
              <Button primary={false} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>,
          )}
        </Step>
      );
    } else if (!startsSignIn(row))
      second = (
        <Step n={2} at="now" title={W.signIn} line={W.signInThere(facts.name)}>
          <div className="fr-acts">
            <Button primary={primary} onClick={() => checkAgain(agent)}>
              {W.checkAgain}
            </Button>
            <GetHelpButton quiet={false} />
          </div>
          <SignInCommand row={row} shell={shell} />
        </Step>
      );
    else if (stop || mine.next)
      second = (
        <StopStep
          n={2}
          pending={stop?.pending ?? true}
          primary={primary}
          checkAgain={() => checkAgain(agent)}
          cancel={() => cancel(agent)}
        />
      );
    else if (byCode(agent))
      second = (
        <AwaySignIn
          row={row}
          where={computer}
          primary={primary}
          hello={hello}
          repair={repair}
          pressed={mine.awayPress ?? 0}
          onTaken={() => mark(agent, { awayPress: 0 })}
          instead={instead}
          checkAgain={() => checkAgain(agent)}
          {...(mine.codeWay && {
            onBack: (back) => {
              mark(agent, { codeWay: undefined });
              if ("failed" in back) mark(agent, { signIn: "failed", signInLine: back.failed });
              else if (back.cancel !== undefined) cancel(agent, back.cancel);
              else {
                const press = signIns.current[agent] ?? 0;
                mark(agent, { cancelled: { press, id: undefined, before: row.lastSignInId } });
              }
            },
          })}
        />
      );
    else if (waiting)
      second = (
        <SigningIn
          n={2}
          row={row}
          line={W.signingInLine}
          instead={instead}
          link={mine.link}
          attempt={shownAttempt(row, mine)}
          shell={shell}
          onCancel={() => cancel(agent)}
          onStartOver={(next) => startOver(agent, next)}
          onCommandShown={() => mark(agent, { byHand: row.signingInId ?? undefined })}
        />
      );
    // Run by hand, Codex's own sign-in ends the one that waited (`bind_server` in its login's
    // server.rs), and so would another try end the person's: the look leads.
    else if (
      agent === "codex" &&
      mine.byHand !== undefined &&
      mine.byHand === row.lastSignInId &&
      row.lastSignIn === "not-finished" &&
      mine.signIn !== "failed" &&
      !cancelledHere(row)
    )
      second = (
        <Step n={2} at="now" title={W.signInDidnt} line={W.signingInByHand}>
          <div className="fr-acts">
            <Button primary={primary} onClick={() => checkAgain(agent)}>
              {W.checkAgain}
            </Button>
            <Button primary={false} onClick={() => signIn(agent)}>
              {W.tryAgain}
            </Button>
            <GetHelpButton quiet={false} />
          </div>
        </Step>
      );
    else if (mine.signIn === "no-key-store")
      second = (
        <NoKeyStore
          retry={() => signIn(agent)}
          row={row}
          where={computer}
          n={2}
          primary={primary}
          checkAgain={() => checkAgain(agent)}
        />
      );
    // Stopped, out of time or failed to start: the engine's record says so, whoever pressed.
    else if (mine.signIn === "failed" || (row.lastSignIn !== null && row.lastSignIn !== "finished"))
      second = (
        <Step
          n={2}
          at="now"
          title={W.signInDidnt}
          line={
            cancelledHere(row)
              ? W.youCancelledIt
              : codeRefused
                ? W.codeRefused
                : (mine.signIn === "failed" && mine.signInLine) || signInDidntLine(row)
          }
        >
          {instead}
          <div className="fr-acts">
            <Button primary={primary} onClick={() => signIn(agent)}>
              {codeRefused ? W.openSignInPage : row.signsInBy === undefined ? W.signIn : W.tryAgain}
            </Button>
            <Button primary={false} onClick={() => checkAgain(agent)}>
              {W.checkAgain}
            </Button>
            <GetHelpButton quiet={false} />
          </div>
          <SignInCommand row={row} shell={shell} />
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
        <Step
          n={1}
          at="done"
          title={away ? W.installedOn(computer) : W.installed}
          line={row.version === undefined ? undefined : `${facts.name} ${row.version}`}
        />
        {second}
      </>
    );
  };

  /** An agent the engine can't set up here, or one too old for a bot. */
  const byHandRow = (row: EngineAgent, fold?: Fold) => {
    const { agent, state } = row;
    const facts = AGENT_FACTS[agent];
    const off = isOff(row);
    if (off && row.programUntried === undefined)
      return (
        <OldAgent
          setNotSent={setNotSent}
          key={agent}
          row={row}
          computer={computer}
          primary={lead === agent}
          fold={fold}
          checkAgain={() => checkAgain(agent)}
          stillOld={foundAgain(row)}
        />
      );
    const missing = state === "not-found";
    const signedOut = state === "not-signed-in" && !off;
    const signsIn = agent === "opencode" && signedOut;
    const command = missing ? row.installCommand : signedOut && !signsIn ? row.signInCommand : null;
    const leads = leadsWithCommand(row);
    const how =
      command &&
      ((leads && NOT_THE_APP[agent]) ||
        (usesNpm(command) ? (
          <>
            {W.needsNode}{" "}
            <a
              className="fr-link"
              href="https://nodejs.org"
              target="_blank"
              rel="noreferrer noopener"
            >
              {W.nodeSite}
            </a>{" "}
            {W.afterNode(facts.maker)}
          </>
        ) : (
          W.runCommand(facts.maker, shell)
        )));
    let line: ReactNode;
    let end: ReactNode = null;
    if (state === "looking") line = <span className="fr-shim">{W.looking(computer)}</span>;
    else if (missing)
      line = row.launcherRefused
        ? leads
          ? W.cantStartFound(facts.name, computer)
          : W.cantStartCopy(facts.name, computer, facts.maker)
        : W.cantInstall(computer, facts.maker);
    else if (off) line = W.untried(facts.name, row.programUntried!);
    else if (signsIn) line = W.noFreeModels;
    else if (signedOut) line = W.signInThere(facts.name);
    else if (state === "unchecked") line = uncheckedLine(row);
    else {
      // Ready, or there with nothing said of its sign-in: usable.
      line = plan(agent);
      end = (
        <span className="fr-state fr-ready" role="status">
          <i className="fr-dot" data-tone="ok" />
          {state === "ready" ? W.ready : W.installed}
        </span>
      );
    }
    if (
      end === null &&
      state !== "looking" &&
      (off || state !== "unchecked") &&
      !missing &&
      !signedOut
    )
      end = (
        <Button primary={lead === agent} onClick={() => checkAgain(agent)}>
          {W.checkAgain}
        </Button>
      );
    return (
      <li key={agent} className="fr-agent" data-agent={agent} data-state={state} data-fold={fold}>
        <div className="fr-row">
          <AgentLogo logo={ENGINE_AGENT_LOGOS[agent]} className="fr-mark" />
          <div className="fr-grow">
            <p className="fr-name">{leads ? W.install(facts.name) : facts.name}</p>
            <p className="fr-line">{line}</p>
          </div>
          {end}
        </div>
        {state === "unchecked" && !off && notChecked(row)}
        {(missing || signedOut) && (
          <div className="fr-by-hand">
            {leads && command && (
              <>
                <p className="fr-line">{how}</p>
                <Code line={command} primary={lead === agent} />
              </>
            )}
            <div className="fr-acts">
              {missing && !leads && <GetAgent agent={agent} primary={lead === agent} />}
              <Button primary={!missing && lead === agent} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
              {signedOut && <GetHelpButton quiet={false} />}
            </div>
            {openAgain(row)}
            {command && !leads && (
              <OtherWays key={state} line={how}>
                <Code line={command} />
              </OtherWays>
            )}
            {signsIn && ownSignIn(row)}
          </div>
        )}
      </li>
    );
  };

  const uncheckedLine = (row: EngineAgent) =>
    (row.checkFailed === "timed-out" ? W.uncheckedInTime : W.unchecked)(
      AGENT_FACTS[row.agent].name,
    );

  /** Under a row that couldn't be checked: two buttons beside its line leave a phone no room for it. */
  const notChecked = ({ agent }: EngineAgent) => (
    <div className="fr-by-hand">
      <div className="fr-acts">
        <Button primary={lead === agent} onClick={() => checkAgain(agent)}>
          {W.checkAgain}
        </Button>
        <GetHelpButton quiet={false} />
      </div>
    </div>
  );

  /** A row; `fold` marks one under More agents, coming in or going. */
  const rowOf = (row: EngineAgent, fold?: Fold) => {
    const { agent, state } = row;
    if (isBroken(row))
      return (
        <li key={agent} className="fr-agent" data-agent={agent} data-state={state} data-fold={fold}>
          <div className="fr-row">
            <AgentLogo logo={ENGINE_AGENT_LOGOS[agent]} className="fr-mark" />
            <div className="fr-grow">
              <p className="fr-name">{AGENT_FACTS[agent].name}</p>
              <p className="fr-line">{W.doesntStart(AGENT_FACTS[agent].name)}</p>
            </div>
          </div>
          <InstallAgain
            row={row}
            primary={lead === agent}
            checkAgain={() => checkAgain(agent)}
            stillBroken={foundAgain(row)}
          />
        </li>
      );
    // One the engine can install, or sign in to, is set up like any other for that step.
    const mine = done[agent] ?? {};
    const byEngine =
      installs(row) ||
      (state === "not-found" && row.canInstall && mine.install !== "not-supported") ||
      (state === "not-signed-in" && startsSignIn(row)) ||
      row.freeModels !== undefined;
    if (
      isOff(row) ||
      (!byEngine && (state === "not-found" || state === "not-signed-in" || BY_HAND.includes(agent)))
    )
      return byHandRow(row, fold);
    const facts = AGENT_FACTS[agent];
    const setUpLabel = `${W.setUp} ${facts.name}`;
    // In New bot, show the first step before Install is pressed. An unfinished
    // check still needs Check again, and a missing plan is never a sign-in step.
    const isOpen =
      (direct === row || (open === agent && !awaitingInstall(row))) &&
      !doneHere(row) &&
      state !== "looking" &&
      state !== "unchecked";
    // Set up both opens just one row. The other install still has a step of its own.
    const progress =
      state === "not-found" && !isOpen ? setUpUnderWay(row, done[agent] ?? {}) : null;
    const step = row.state === "not-found" ? 1 : 2;
    const warning = warningFor(agent);
    let line: ReactNode;
    let end: ReactNode = null;
    if (state === "looking") line = <span className="fr-shim">{W.looking(computer)}</span>;
    else if (isOpen) line = stepLine(agent, step);
    else if (progress) line = <span role="status">{progress.title}</span>;
    else if (isReady(row) && warning) {
      line = <span role="status">{warning}</span>;
    } else if (isReady(row)) {
      line =
        row.freeModels === "chosen" ? (free ? W.usesFreeModels : W.usesOwnModels) : plan(agent);
      end = (
        <span className="fr-state fr-ready" role="status">
          <i className="fr-dot" data-tone="ok" />
          {W.ready}
        </span>
      );
    } else if (state === "not-found") {
      line = toSetUp(agent, computer);
      end = (
        <Button primary={lead === agent} label={setUpLabel} onClick={() => install(agent)}>
          {W.setUp}
        </Button>
      );
    } else if (state === "not-signed-in" && stops.of(agent)) {
      line = stops.of(agent)?.pending ? W.stoppingSignIn : W.stopUnconfirmed;
      end = (
        <Button primary={lead === agent} label={setUpLabel} onClick={() => setOpen(agent)}>
          {W.setUp}
        </Button>
      );
    } else if (state === "not-signed-in") {
      line =
        row.signedOutBecause === "unreachable"
          ? W.unreachable(facts.name, computer)
          : `${toSetUp(agent)} ${W.notSignedIn}.`;
      end = (
        <Button primary={lead === agent} onClick={() => signIn(agent)}>
          {W.signIn}
        </Button>
      );
    } else if (row.freeModels === "offered" && canOfferOwnModels(row)) {
      line = ownLine;
      end = (
        <Button primary={lead === agent} label={setUpLabel} onClick={() => setOpen(agent)}>
          {W.setUp}
        </Button>
      );
    } else if (state === "needs-plan") {
      line = W.needsPlan;
      end = (
        <Button primary={lead === agent} onClick={() => checkAgain(agent)}>
          {W.checkAgain}
        </Button>
      );
    } else line = uncheckedLine(row);
    return (
      <li key={agent} className="fr-agent" data-agent={agent} data-state={state} data-fold={fold}>
        <div className="fr-row">
          <AgentLogo logo={ENGINE_AGENT_LOGOS[agent]} className="fr-mark" />
          <div className="fr-grow">
            <p className="fr-name">{facts.name}</p>
            <p className="fr-line">{line}</p>
            {state === "needs-plan" && agent === "claude" && codexHere && !isReady(codex) && (
              <p className="fr-line">{NO_PAID_PLAN}</p>
            )}
          </div>
          {end}
        </div>
        {state === "unchecked" && notChecked(row)}
        {openAgain(row) && <div className="fr-by-hand">{openAgain(row)}</div>}
        {isOpen && <ol className="fr-steps">{openSteps(row)}</ol>}
      </li>
    );
  };

  /** On home: one that waits, or whose Cancel the engine hasn't confirmed. */
  const onHome = (row: EngineAgent) =>
    waitsHere(row) || (!byCode(row.agent) && !doneHere(row) && stops.of(row.agent) !== undefined);
  const waitingRow = agents.find(onHome);
  const waitsOnHome = home !== undefined && waitingRow !== undefined;
  const onWaiting = home?.onWaiting;
  useLayoutEffect(() => onWaiting?.(waitsOnHome), [onWaiting, waitsOnHome]);
  // Resume shows the sign-in that waits, also one the page was not open for.
  if (waitsOnHome && !agents.some((row) => row.agent === open && onHome(row)))
    setOpen(waitingRow.agent);
  if (home !== undefined)
    return (
      home.slot &&
      createPortal(
        agents.flatMap((row) => {
          const stop = stops.of(row.agent);
          const waits = onHome(row);
          if (!waits && !cancelledHere(row)) return [];
          const { name } = AGENT_FACTS[row.agent];
          return [
            <HomeSignIn
              key={row.agent}
              name={name}
              says={
                !waits
                  ? W.youCancelled(name)
                  : stop === undefined
                    ? W.waitingFor(name)
                    : stop.pending
                      ? W.stoppingFor(name)
                      : W.mayStillRunFor(name)
              }
              waits={waits}
              attempt={
                row.signingInId === undefined
                  ? undefined
                  : stop
                    ? stop.attempt
                    : shownAttempt(row, done[row.agent])
              }
              busy={stop?.pending === true}
              onCancel={waits ? () => cancel(row.agent) : undefined}
            />,
          ];
        }),
        home.slot,
      )
    );

  // A failed run opens just its plan over the task. The agent's cached Ready can predate
  // that failure. Only the check belonging to this opening can expose the sign-in step.
  if (repair) {
    const { account, status } = repair;
    const row = agents[0]!;
    const name = providerName(account, accounts);
    const named = account.subscription !== row.agent;
    const signedOut = status === "not-signed-in" && !isOff(row);
    // A named plan cannot use the program's default sign-in.
    const showStep = signedOut && (!named || startsSignIn(row));
    return (
      <Dialog kind="page" labelledBy="run-plan-title" onClose={onClose} testId="run-sign-in">
        <div className="fr-page">
          <div className="fr-part">
            <h2 id="run-plan-title" tabIndex={-1} className="wbl-part">
              {name}
            </h2>
          </div>
          {showStep && named ? (
            <SubscriptionSignIn
              repair={repair}
              row={row}
              account={account}
              computer={computer}
              away={away}
              hello={hello}
            />
          ) : showStep ? (
            <ol className="fr-card">{openSteps(row)}</ol>
          ) : status === "unchecked" ? (
            <div className="fr-card">
              <div className="fr-row">
                <p className="fr-grow fr-line" role="status">
                  {isBroken(row) ? W.doesntStart(AGENT_FACTS[row.agent].name) : W.unchecked(name)}
                </p>
              </div>
              {isBroken(row) ? (
                <InstallAgain
                  row={row}
                  primary
                  checkAgain={() => checkAgain(row.agent)}
                  stillBroken={foundAgain(row)}
                />
              ) : (
                <div className="fr-by-hand">
                  <div className="fr-acts">
                    <Button primary onClick={repair.checkAgain}>
                      {W.checkAgain}
                    </Button>
                    <GetHelpButton quiet={false} />
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="fr-card fr-row">
              <p className="fr-grow fr-line" role="status">
                {status === "looking"
                  ? W.checking(name)
                  : status === "needs-plan"
                    ? W.needsPlan
                    : status === "ready"
                      ? W.ready
                      : W.notSignedIn}
              </p>
              {status !== "looking" && status !== "ready" && (
                <Button primary onClick={repair.checkAgain}>
                  {W.checkAgain}
                </Button>
              )}
            </div>
          )}
          <div className="fr-foot">
            <span className="fr-sp" />
            <Button primary={status === "ready"} onClick={onClose}>
              Back
            </Button>
          </div>
        </div>
      </Dialog>
    );
  }

  const refusalLine = notSent && (
    <p className="fr-line" role="alert">
      {CONNECTION_CHANGED}
    </p>
  );
  if (direct)
    return (
      <Dialog kind="page" labelledBy="first-run-title" onClose={onClose} testId="first-run">
        <div className="fr-page">
          <div className="fr-part">
            <h2 id="first-run-title" tabIndex={-1} className="wbl-part">
              {W.setUp} {AGENT_FACTS[direct.agent].name}
            </h2>
            {away && <span className="fr-note">{W.on(computer)}</span>}
          </div>
          {refusalLine}
          <ul className="fr-card" ref={rows}>
            {rowOf(direct)}
          </ul>
          <div className="fr-foot">
            <span className="fr-sp" />
            <Button primary={isReady(direct)} onClick={onClose}>
              {W.done}
            </Button>
          </div>
        </div>
      </Dialog>
    );

  return (
    <Dialog kind="page" labelledBy="first-run-title" onClose={onClose} testId="first-run">
      <div className="fr-page">
        {machine ? (
          <>
            <div className="fr-part wbl-first">
              <h2 id="first-run-title" tabIndex={-1} className="wbl-part">
                {MACHINE_WORDS.part}
              </h2>
              <span className="fr-state fr-ready">
                <i className="fr-dot" data-tone="ok" />
                {computer}
              </span>
            </div>
            {machine.lingerCommand !== null && (
              <div className="fr-card" data-testid="machine-linger">
                <div className="fr-row wbl-top">
                  <span className="fr-mark wbl-mark" aria-hidden="true">
                    <ServerIcon />
                  </span>
                  <div className="fr-grow">
                    <p className="fr-name">{MACHINE_WORDS.ready(computer)}</p>
                    <p className="fr-line">{MACHINE_WORDS.linger(computer)}</p>
                    <Code line={machine.lingerCommand} />
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <Welcome
            title={W.welcome}
            lead={
              none || (settingUp && !ready)
                ? W.leadNone(offersOpenCode, folded)
                : offersOpenCode
                  ? W.leadOpenCode
                  : W.lead
            }
            answer={
              first && !fromNewBot && !agents.some((row) => row.state === "looking")
                ? firstAnswer(usable, computer, setupAccounts, now, saved, warnings)
                : null
            }
            gateway={gateway}
          />
        )}
        <div className="fr-part">
          <h3>{W.part}</h3>
          {away && <span className="fr-note">{W.on(computer)}</span>}
          {bothAtOnce.length > 1 && !ready && open === null && (
            <Button primary={false} onClick={setUpBoth}>
              {agents.length > 2 ? W.setUpPair : W.setUpBoth}
            </Button>
          )}
        </div>
        {refusalLine}
        <ul className="fr-card" ref={rows}>
          {listed.map((row) => rowOf(row))}
          {tucked.length > 0 && (
            <li className="fr-more" data-testid="more-agents">
              <button
                type="button"
                className="fr-more-toggle"
                aria-expanded={more}
                onClick={toggleMore}
              >
                <span className="fr-grow">{W.moreAgents}</span>
                <ChevronIcon aria-hidden="true" />
              </button>
            </li>
          )}
          {(more || closing) && tucked.map((row) => rowOf(row, more ? "in" : "out"))}
        </ul>
        {bring}
        <div className="fr-foot">
          {!first ? null : bringLeads ? null : set ? (
            warnings.length === 0 && <p className="fr-line">{W.set}</p>
          ) : (
            <button type="button" className="fr-quiet" onClick={onClose}>
              {W.skip}
            </button>
          )}
          <span className="fr-sp" />
          {/* Someone who came to move bots: Start is a quiet Make a new bot beside Bring them over. */}
          {first && bringLeads ? (
            <button type="button" className="fr-quiet" onClick={onStart}>
              {B.makeANewBot}
            </button>
          ) : (
            <button
              type="button"
              className="button"
              data-variant="primary"
              disabled={first && !ready}
              onClick={first ? onStart : onClose}
            >
              {first ? W.start : W.done}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
