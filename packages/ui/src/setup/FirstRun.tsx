// The engine's first-run page, "What your bots run on": each agent's program on the engine's
// computer as the engine last looked at it, and the next step for it, done from here. Set up runs
// its maker's installer through the engine, once, to its end; Sign in starts the program's own
// sign-in there, of which the page reads nothing. Ready comes only from the engine's look. One row
// is open at a time; after Set up both, the next opens once the first is Ready.
import {
  defaultAvatar,
  type AgentInstallEnd,
  type ClawtrateBridge,
  type EngineAgent,
  type EngineAgentKind,
  type GatewayAccount,
  type GatewayStamp,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { ENGINE_AGENT_LOGOS } from "../agent-logos.ts";
import { Creature } from "../Avatar.tsx";
import { FolderNote } from "../import/BringBotsOver.tsx";
import { foundByProduct, type ChosenNote, type Found } from "../import/run.ts";
import { BRING_WORDS as B, foundWords } from "../import/words.ts";
import { useBridge } from "../bridge.tsx";
import { ChevronIcon } from "../icons.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { engineWaitLine } from "../bots/words.ts";
import { CommandText } from "../CommandText.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import {
  AGENT_FACTS,
  BY_HAND,
  FIRST_RUN_WORDS as W,
  INSTALL_ENDS,
  WINDOWS_HELP,
} from "./first-run-words.ts";
import { ServerIcon } from "./machine-icons.tsx";
import { MACHINE_WORDS } from "./machine-words.ts";
import { pendingStop, signInTarget, stillHere, stopAway, unconfirmed } from "./sign-in-recovery.ts";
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
  /** `unknown`: its answer was lost with the connection, so whether it ran isn't known. */
  install?: "pending" | "unknown" | Failure | undefined;
  /** A successful Check again after a lost answer, awaiting the corresponding fresh row. */
  checked?: { on: string; before: Pick<EngineAgent, "state" | "lookedAt"> } | undefined;
  /** The engine showed this install's installer running while it was pending. */
  installerRan?: true | undefined;
  signIn?: "pending" | "started" | "running" | "failed" | undefined;
  /** The sign-in's own mark, from its start's answer, where the engine gives one. */
  attempt?: string | undefined;
  command?: boolean;
  /**
   * The last press of Sign in on another computer, counted, and the engine it was made on, as
   * `engine` names it: each starts the sign-in by code there, once.
   */
  awayPress?: { n: number; on: string };
  /**
   * The engines that said they can't start a sign-in by code (`not-supported`, as on Windows), as
   * `engine` names each, in whatever order they answered: on those alone the row says to sign in
   * inside the program, and none is asked of them again while the page is open.
   */
  awayNotSupported?: readonly string[];
}

/** What a call carries of the engine it is for, when the page has its stamp. */
const stamped = (stamp: GatewayStamp | null) => (stamp === null ? {} : { stamp });

/**
 * The link to the engine is down. Its buttons wait where they are, focus and all.
 */
const Offline = createContext(false);

function Button({
  primary,
  onClick,
  disabled,
  buttonRef,
  local = false,
  children,
}: {
  primary: boolean;
  onClick: () => void;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  /** It asks nothing of the engine, so it works offline too. */
  local?: boolean;
  children: ReactNode;
}) {
  const waits = useContext(Offline) && !local;
  return (
    <button
      ref={buttonRef}
      type="button"
      className="button"
      data-size="sm"
      data-variant={primary ? "primary" : undefined}
      disabled={disabled}
      aria-disabled={waits || undefined}
      onClick={waits ? undefined : onClick}
    >
      {children}
    </button>
  );
}

export function Code({ line, face }: { line: string; face?: "code" }) {
  const { copied, copy } = useCopied();
  return (
    <div className="fr-code" data-face={face}>
      <code>
        <CommandText command={line} />
      </code>
      <Button primary={false} local onClick={() => void copy(line)}>
        <CopyFace copied={copied}>{W.copy}</CopyFace>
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
  stepRef,
  children,
}: {
  n: number;
  at: "now" | "done" | "later";
  title: ReactNode;
  line?: ReactNode;
  action?: ReactNode;
  stepRef?: Ref<HTMLLIElement>;
  children?: ReactNode;
}) {
  return (
    // A step now in hand can take focus from the press that drew it (`FirstRun`'s handOff).
    <li className="fr-step" data-at={at} ref={stepRef} tabIndex={at === "now" ? -1 : undefined}>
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
const endOf = (ended: EngineAgent["lastSignIn"]): "refused" | "expired" | "failed" | null =>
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
const endedOf = (row: EngineAgent | undefined, id: string | undefined) =>
  id !== undefined && row?.lastSignInId === id ? { end: endOf(row.lastSignIn) } : undefined;

/** The agent's row as the bridge has it now, which can be ahead of the page's own. */
const engineAgentOf = (bridge: ClawtrateBridge, agent: EngineAgentKind) =>
  bridge.getState().engineAgents?.find((each) => each.agent === agent);

type Held =
  | { way: "paste"; url: string; expiresAt: number; hello: number; opened: boolean; sent: boolean }
  | { way: "device"; url: string; code: string; expiresAt: number; hello: number };

/**
 * Sign in on another computer (a paired app's), by code: the agent's sign-in runs there and opens
 * nothing; its address, and the device way's code, come in the answer to this step alone. Claude
 * Code's page opens here and its code is pasted back; Codex's code is entered on OpenAI's page.
 * The code goes to that sign-in and nowhere else. After a reconnect to the same engine the sign-in
 * is stopped and another started, one whose start the drop left unanswered too; leaving the step
 * stops it. On another engine, what the last one
 * answered or held goes, unstopped and never started again, and an answer that comes after another
 * engine took its place or after the step went opens and changes nothing. Each start, stop and
 * code carries the stamp of the engine it is for, so one sent after another engine took its place
 * goes nowhere.
 */
function AwaySignIn({
  row,
  where,
  primary,
  hello,
  engine,
  stamp,
  engineNow,
  pressed,
  takenRef,
  checkAgain,
  notSupported,
}: {
  row: EngineAgent;
  where: string;
  primary: boolean;
  hello: number;
  /** The engine the step is drawn for, as `FirstRun`'s `engine` names it. */
  engine: string;
  /** That engine's stamp, when the page has one. */
  stamp: GatewayStamp | null;
  /** The engine the page is on as last drawn, for what answers or ends after that. */
  engineNow: RefObject<string>;
  /** The row's last press of Sign in: once taken, the sign-in starts, and Claude Code's page opens. */
  pressed: Done["awayPress"];
  /** Each row's last press a step took, kept by the page, so no step drawn again takes it twice. */
  takenRef: RefObject<Partial<Record<EngineAgentKind, number>>>;
  checkAgain: () => void;
  /**
   * The engine can't start a sign-in by code at all: trying again would never start one.
   * `focused`: focus was in this step, which goes with that answer.
   */
  notSupported: (focused: boolean) => void;
}) {
  const bridge = useBridge();
  const { agent } = row;
  const facts = AGENT_FACTS[agent];
  /** The step as it is drawn now: whichever it shows, it is the one `stepRef` is given. */
  const step = useRef<HTMLLIElement>(null);
  const [held, setHeld] = useState<(Held & { running?: boolean; id?: string }) | null>(null);
  const [end, setEnd] = useState<"refused" | "expired" | "failed" | null>(null);
  const [code, setCode] = useState("");
  /** The engine a sign-in this step started may still run on, and its stamp; null when none may. */
  const live = useRef<{ on: string; target: ReturnType<typeof signInTarget> } | null>(null);
  /** Whether the step is drawn: an answer after it went is not its own. */
  const shown = useRef(false);
  /** Set the moment a code goes: a second submit in the same frame sends nothing. */
  const sending = useRef(false);
  /**
   * Each start's count: an answer to one started before the last, or to one the step has left, a
   * new connection or another engine has replaced, does nothing.
   */
  const tries = useRef(0);
  /**
   * A start asked and not answered, and the connection (hello) it was asked on: no second goes
   * until it is, a second press in the same frame included.
   */
  const pending = useRef<number | null>(null);
  /** A sign-in being replaced after a new connection: the hello it is replaced for, until it is. */
  const replacing = useRef<{ hello: number; stop: ReturnType<typeof stopAway> } | null>(null);
  const [starting, setStarting] = useState(false);
  /** This step's sign-in has ended there: leaving stops nothing. */
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (over) live.current = null;
  }, [over]);
  /** The stamp of the engine this step's sign-in started on, else the one it is drawn for. */
  const startedOn = () => live.current?.target ?? signInTarget(bridge, stamp);
  // Only to that engine, even once the page has gone with another taking its place.
  const stop = () => {
    const on = startedOn();
    live.current = null;
    return stopAway(bridge, agent, on, bridge.getState().connection?.hello ?? hello);
  };
  /** Ends what is held: what was typed goes with it. */
  const drop = () => {
    setHeld(null);
    setCode("");
  };
  // Another engine: what the last one answered or held goes with it.
  const [drawnFor, setDrawnFor] = useState(engine);
  if (drawnFor !== engine) {
    setDrawnFor(engine);
    drop();
    setEnd(null);
    setStarting(false);
  }
  // Nor is a start it was asked waited for, or replaced: one press goes to the engine now.
  const engineWas = useRef(engine);
  useLayoutEffect(() => {
    if (engineWas.current === engine) return;
    engineWas.current = engine;
    tries.current += 1;
    pending.current = null;
    replacing.current = null;
    live.current = null;
  }, [engine]);
  /**
   * Whether an answer to what was asked of the engine this render is drawn for comes too late to
   * count here: the step went, or the page is on another engine.
   */
  const late = () => !shown.current || engineNow.current !== engine;
  /** Whether a sign-in this step started may still run on the engine the page is on now. */
  const liveHere = () => live.current !== null && live.current.on === engineNow.current;
  const start = (open: boolean) => {
    if (pending.current !== null) return;
    const target = signInTarget(bridge, stamp);
    const previous = pendingStop(bridge, agent, target);
    if (previous) {
      const mine = ++tries.current;
      replacing.current = null;
      setStarting(true);
      void previous.done.then((stopped) => {
        if (tries.current !== mine || late()) return;
        setStarting(false);
        const { connection } = bridge.getState();
        if (!stillHere(bridge, target)) return;
        if (!stopped) return setEnd("failed");
        if (!connection || (connection.hello === hello && connection.status === "connected"))
          start(open);
      });
      return;
    }
    replacing.current = null;
    pending.current = hello;
    setStarting(true);
    setOver(false);
    setEnd(null);
    drop();
    sending.current = false;
    live.current = { on: engine, target };
    const attempt = ++tries.current;
    /**
     * This start's own answer, while it is still this step's on the engine it asked: the start is
     * no longer pending.
     */
    const own = () => {
      if (tries.current !== attempt || late()) return false;
      pending.current = null;
      setStarting(false);
      return true;
    };
    bridge.invoke({ type: "signInAgent", agent, away: true, ...stamped(stamp) }).then(
      (answer) => {
        const mine = own();
        // What an engine can't do holds for the engine this start asked, whenever it answers.
        if (answer.result === "failed" && answer.reason === "not-supported" && !mine)
          return notSupported(false);
        if (!mine) return;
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
          const ended = endedOf(engineAgentOf(bridge, agent), id);
          if (ended !== undefined) {
            live.current = null;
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
        live.current = null;
        if (answer.result !== "failed") return;
        if (answer.reason === "not-supported")
          notSupported(step.current?.contains(document.activeElement) === true);
        else setEnd("failed");
      },
      (error: unknown) => {
        // Asked, and the connection ended before the answer came: it may have started there. It
        // stays the start asked on that connection, of that engine, so the next welcome there stops
        // it before another starts, as for one still waiting.
        if (unconfirmed(error) && tries.current === attempt && !late()) return;
        if (!own()) return;
        live.current = null;
        setEnd("failed");
      },
    );
  };
  // Each press starts it once, and only on the engine it was made on: a step drawn again after a
  // look or for another engine, or an effect run again, never takes it a second time.
  useEffect(() => {
    if (pressed === undefined) return;
    const was = takenRef.current[agent] ?? 0;
    takenRef.current[agent] = Math.max(was, pressed.n);
    if (pressed.n <= was || pressed.on !== engine) return;
    start(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a press only
  }, [pressed]);
  // A reconnect to the same engine: the sign-in held, asked and not answered, or being replaced, on
  // the connection before is stopped and, once that is done, another started, whose page opens on a
  // press. The answer of the one before does nothing; its code goes at once. The new one is started
  // only while the step is still here, on that engine, and nothing since (leaving, another welcome,
  // a press) has taken its place. Another engine's holds nothing; none starts once another takes
  // its place.
  useLayoutEffect(() => {
    const before = held?.hello ?? pending.current ?? replacing.current?.hello ?? null;
    if (before === null || before === hello) return;
    const mine = ++tries.current;
    pending.current = null;
    const cleanup = replacing.current?.stop ?? stop();
    replacing.current = { hello, stop: cleanup };
    cleanup.retry(hello);
    drop();
    void cleanup.done.then((stopped) => {
      if (!shown.current || tries.current !== mine || engineNow.current !== engine) return;
      const { connection } = bridge.getState();
      if (connection && (connection.hello !== hello || connection.status !== "connected")) return;
      replacing.current = null;
      if (!stillHere(bridge, cleanup.target)) {
        setStarting(false);
        return;
      }
      if (!stopped) {
        setStarting(false);
        setEnd("failed");
        return;
      }
      start(false);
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
  // Leaving the step leaves no sign-in waiting for a code that can't come, on the engine it runs
  // on, and an answer that comes after opens and shows nothing; one that has ended is not stopped,
  // and another engine is never asked to stop it. An effect run again at once (React's development
  // check) is not a leaving.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      queueMicrotask(() => {
        if (shown.current) return;
        tries.current += 1;
        pending.current = null;
        if (liveHere()) void stop();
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
  const offline = useContext(Offline);
  const send = (event: FormEvent) => {
    event.preventDefault();
    const given = code.trim();
    if (offline || sending.current || given === "" || held?.way !== "paste" || held.sent) return;
    sending.current = true;
    setCode("");
    setHeld({ ...held, sent: true });
    const attempt = tries.current;
    bridge
      .invoke({ type: "sendAgentSignInCode", agent, code: given, ...stamped(startedOn().stamp) })
      .catch(() => {
        // A later start's sign-in is its own, as is another engine's: nothing of this one stops or
        // clears it.
        if (tries.current !== attempt || late()) return;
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
  if (end === "failed")
    return (
      <Step
        n={2}
        at="now"
        title={W.signInDidnt}
        line={W.signInDidntLine(facts.name)}
        stepRef={step}
      >
        <div className="fr-acts">
          <Button primary={primary} onClick={() => start(true)}>
            {W.tryAgain}
          </Button>
          <Button primary={false} onClick={checkAgain}>
            {W.checkAgain}
          </Button>
        </div>
      </Step>
    );
  if (end === "expired")
    return (
      <Step n={2} at="now" title={title} line={W.expired} stepRef={step}>
        <div className="fr-acts">
          <Button primary={primary} onClick={() => start(true)}>
            {W.newCode}
          </Button>
        </div>
      </Step>
    );
  if (held?.way === "device")
    return (
      <Step n={2} at="now" title={title} line={W.deviceLine} stepRef={step}>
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
          <span className="fr-sp" />
          {waiting(W.waitingForEntry)}
        </div>
      </Step>
    );
  if (agent === "codex")
    return (
      <Step
        n={2}
        at="now"
        title={title}
        line={W.deviceStart}
        action={
          <Button primary={primary} disabled={starting} onClick={() => start(true)}>
            {W.signIn}
          </Button>
        }
        stepRef={step}
      />
    );
  if (held?.way === "paste" && held.opened)
    return (
      <Step n={2} at="now" title={title} line={W.pasteLine(facts.name)} stepRef={step}>
        {!held.sent && (
          <form className="fr-code" onSubmit={send}>
            <input
              className="fr-paste"
              aria-label={W.pasteCode}
              placeholder={W.pasteCode}
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <button
              type="submit"
              className="button"
              data-size="sm"
              data-variant="primary"
              aria-disabled={offline || undefined}
            >
              {W.signIn}
            </button>
          </form>
        )}
        <div className="fr-acts">
          {waiting(held.sent ? W.waitingFor(facts.name) : W.waitingForCode)}
        </div>
      </Step>
    );
  return (
    <Step
      n={2}
      at="now"
      title={title}
      line={end === "refused" ? W.codeRefused : W.pasteLine(facts.name)}
      stepRef={step}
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
      </div>
    </Step>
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
type SetUpPress = Pick<Done, "installerRan" | "command"> & { install?: string | undefined };

// A saved PowerShell file needs its own instructions. Older engines give a standalone
// command instead, and a paired engine may be named after its computer.
const savedInstaller = (row: EngineAgent) =>
  row.installCommand?.includes("& .\\install.ps1 # https://") === true;

/** A saved installer's command, its file's address after it, as two parts. */
export function savedParts(command: string): { run: string; source: string | null } {
  const at = command.lastIndexOf(" # ");
  if (at < 0) return { run: command, source: null };
  return { run: command.slice(0, at), source: httpsPage(command.slice(at + 3)) };
}

/**
 * Until the engine has checked the program a saved installer put in place, its row shows the
 * install, whatever a look meanwhile found: an installer runs, a press waits for its answer, or
 * that answer was lost.
 */
export function settling(row: EngineAgent, press: SetUpPress | undefined): boolean {
  return (
    savedInstaller(row) &&
    (row.installing ||
      press?.install === "pending" ||
      press?.install === "unknown" ||
      (press?.install === "blocked-by-policy" &&
        (row.state === "unchecked" || row.checkFailed !== undefined)))
  );
}

/** How a press of Set up ended when no answer came: possibly running, or never asked. */
export const unanswered = (error: unknown): "unknown" | "cannot-start" =>
  unconfirmed(error) ? "unknown" : "cannot-start";

/** A pending press, once the engine's row shows its installer running, keeps that it ran. */
export function followSetUp<T extends SetUpPress>(row: EngineAgent, press: T): T {
  return press.install === "pending" && row.installing && !press.installerRan
    ? { ...press, installerRan: true }
    : press;
}

/**
 * What a Set up under way shows, from the engine's record: the install words, with the installer's
 * line and its command toggle, while an installer runs, here or in another copy (`busy`), and
 * after one has run in this press until it settles; pressed with none run yet, the engine is
 * looking again first, and an agent already there is never installed. The command shows only
 * beside its toggle. Null when none is under way.
 */
export function setUpUnderWay(
  row: EngineAgent,
  press: SetUpPress,
): { title: string; installer: boolean; command: boolean } | null {
  const { name } = AGENT_FACTS[row.agent];
  const { install } = press;
  const installer =
    row.installing || install === "busy" || (install === "pending" && press.installerRan === true);
  if (!installer && install !== "pending") return null;
  return {
    title: installer ? W.installing(name) : W.checking(name),
    installer,
    command: installer && press.command === true,
  };
}

export function FirstRun({
  agents: given,
  accounts,
  computer,
  away = false,
  hello = 0,
  offline = false,
  engine = "",
  stamp = null,
  first = true,
  opened = null,
  machine = null,
  found = null,
  onBringOver = () => {},
  onChooseFolder,
  folderNote = null,
  gateway = false,
  onStart,
  onClose,
}: {
  agents: readonly EngineAgent[];
  accounts: readonly GatewayAccount[];
  /** Where the bots run, as the app says it: "this Mac", "this PC", or the computer's name. */
  computer: string;
  /** The bots run on another computer (a paired app): sign-ins go by code. */
  away?: boolean;
  /** The connection's hello: a new one restarts a sign-in by code. */
  hello?: number;
  /** The link to the engine dropped and is coming back: the page waits, asking nothing. */
  offline?: boolean;
  /**
   * The engine the page is on, its identity and the host's target, kept across a reconnect to it:
   * what an engine says it can't do holds for that engine alone.
   */
  engine?: string;
  /** That engine's stamp (`GatewayStamp`): a sign-in by code's calls go to it alone. */
  stamp?: GatewayStamp | null;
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
  onStart: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  // Installed ones first, then the rest. A row keeps the group the page first saw it in, so one
  // set up here doesn't move while the person works on it.
  const [placed, setPlaced] = useState<Partial<Record<EngineAgentKind, boolean>>>({});
  const seen = given.filter((each) => each.state !== "looking" && placed[each.agent] === undefined);
  const groups = { ...placed };
  for (const each of seen) groups[each.agent] = each.state !== "not-found";
  if (seen.length > 0) setPlaced(groups);
  const missing = (agent: EngineAgentKind) => (groups[agent] === false ? 1 : 0);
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
  const [more, setMore] = useState(false);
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
  const agents = [...given].sort(
    (a, b) =>
      missing(a.agent) - missing(b.agent) || ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent),
  );
  const [open, setOpen] = useState<EngineAgentKind | null>(
    () => opened ?? agents.find((each) => each.installing && savedInstaller(each))?.agent ?? null,
  );
  /** After Set up both: the rows still to open, in order. */
  const [queue, setQueue] = useState<EngineAgentKind[]>([]);
  const [done, setDone] = useState<Partial<Record<EngineAgentKind, Done>>>({});
  const mark = (agent: EngineAgentKind, change: Done) =>
    setDone((was) => ({ ...was, [agent]: { ...was[agent], ...change } }));
  /** Each row's sign-in presses, counted: an answer to one before the last, or cancelled, does nothing. */
  const signIns = useRef<Partial<Record<EngineAgentKind, number>>>({});
  const find = (agent: EngineAgentKind) => agents.find((each) => each.agent === agent);
  /**
   * A row whose Check again takes focus once it shows, on the engine whose answer put it there:
   * its step held focus, and went; or Check again held it as the engine began looking at that
   * agent again, and comes back with the look. Focus going anywhere meanwhile, the row showing
   * anything else, or another engine forgets it.
   */
  const focusCheck = useRef<{ agent: EngineAgentKind; on: string } | null>(null);
  useEffect(() => {
    const moved = () => {
      focusCheck.current = null;
    };
    const drawnIn = page.current?.ownerDocument;
    drawnIn?.addEventListener("focusin", moved);
    return () => drawnIn?.removeEventListener("focusin", moved);
  }, []);
  useLayoutEffect(() => {
    const wanted = focusCheck.current;
    if (wanted !== null && (wanted.on !== engine || find(wanted.agent)?.state !== "looking"))
      focusCheck.current = null;
  });
  /**
   * Each row's last press of Sign in on another computer that a step took: a step drawn again, after
   * a look or for another engine, never takes it a second time.
   */
  const awayTaken = useRef<Partial<Record<EngineAgentKind, number>>>({});
  /** The engine as the page was last drawn on it, for what answers or ends after a render. */
  const engineNow = useRef(engine);
  useLayoutEffect(() => {
    engineNow.current = engine;
  }, [engine]);
  const page = useRef<HTMLDivElement>(null);
  /**
   * The row whose Sign in was just pressed. The button goes with the press, as a closed row's does
   * when the row opens, and focus with it: once drawn, the row's step now in hand takes focus,
   * unless focus is still somewhere.
   */
  const handOff = useRef<EngineAgentKind | null>(null);
  useLayoutEffect(() => {
    const agent = handOff.current;
    handOff.current = null;
    if (agent === null || document.activeElement !== document.body) return;
    page.current
      ?.querySelector<HTMLElement>(`.fr-agent[data-agent="${agent}"] .fr-step[data-at="now"]`)
      ?.focus();
  });

  // A sign-in the page started shows as waiting until the engine says it runs, then until it ends:
  // by its own mark where the engine gives one, seen running or not; else once it was seen running.
  for (const each of agents) {
    const was = done[each.agent]?.signIn;
    const waiting = was === "pending" || was === "started" || was === "running";
    if (waiting && endedOf(each, done[each.agent]?.attempt) !== undefined)
      mark(each.agent, { signIn: undefined, attempt: undefined });
    else if (each.signingIn && (was === "pending" || was === "started"))
      mark(each.agent, { signIn: "running" });
    // An engine that gives marks: only this sign-in's own end ends the wait, never another's
    // running ending. One that gives none: its end is once it was seen running.
    else if (was === "running" && !each.signingIn && each.lastSignInId === undefined)
      mark(each.agent, { signIn: undefined });
    const press = done[each.agent];
    if (press !== undefined && followSetUp(each, press) !== press)
      mark(each.agent, { installerRan: true });
    else if (press?.install === "unknown" || press?.install === "blocked-by-policy") {
      // A look can arrive before or after its reply. An unsolicited look alone cannot settle
      // a lost answer, and a failed look may still carry a previously detected program.
      const before = press.checked?.on === engine ? press.checked.before : undefined;
      const fresh =
        before &&
        each.state !== "looking" &&
        (before.lookedAt == null
          ? each.state !== before.state || each.lookedAt != null
          : each.lookedAt != null && each.lookedAt > before.lookedAt);
      const detected =
        each.checkFailed === undefined &&
        (each.state === "not-signed-in" || each.state === "ready" || each.state === "unknown");
      if (each.installing || (detected && (press.install === "blocked-by-policy" || fresh)))
        mark(each.agent, { install: undefined, checked: undefined });
      else if (fresh) mark(each.agent, { checked: undefined });
    }
  }
  // An open row that is Ready closes; after Set up both, the next one opens at its step.
  const openRow = open === null ? undefined : find(open);
  if (open !== null && openRow?.state === "ready" && !settling(openRow, done[open])) {
    setOpen(queue.find((each) => each !== open && find(each)?.state !== "ready") ?? null);
    setQueue(queue.filter((each) => each !== open));
  }

  const install = (agent: EngineAgentKind) => {
    const row = find(agent);
    if (offline || row?.state !== "not-found") return;
    setOpen(agent);
    // Never a second one while one runs, from here or elsewhere, or while an answer is lost;
    // where the engine can't, the open row shows the maker's command.
    const was = done[agent]?.install;
    if (was === "pending" || was === "unknown" || row?.installing) return;
    if (!row.canInstall || row.installUnfinished) return;
    mark(agent, { install: "pending" });
    bridge.invoke({ type: "installAgent", agent }).then(
      (end) =>
        mark(agent, {
          install: end.result === "failed" ? end.reason : undefined,
          installerRan: undefined,
        }),
      (error: unknown) => mark(agent, { install: unanswered(error), installerRan: undefined }),
    );
  };
  /** Its sign-in goes by code: on another computer, or where this one can't reach it. */
  const byCode = (agent: EngineAgentKind) =>
    away || find(agent)?.signedOutBecause === "unreachable";
  // A sign-in's start and stop, and a Check again, go to the engine the page is drawn for, and only
  // while connected to it.
  const signIn = (agent: EngineAgentKind) => {
    handOff.current = agent;
    setOpen(agent);
    // Where the engine starts no sign-in, the open row says to sign in inside the program.
    if (!find(agent)?.canSignIn) return;
    if (byCode(agent))
      return mark(agent, { awayPress: { n: (done[agent]?.awayPress?.n ?? 0) + 1, on: engine } });
    mark(agent, { signIn: "pending", attempt: undefined });
    const press = (signIns.current[agent] = (signIns.current[agent] ?? 0) + 1);
    bridge.invoke({ type: "signInAgent", agent, ...stamped(stamp) }).then(
      (start) => {
        // An answer to a press before the last, or one cancelled, does nothing.
        if (signIns.current[agent] !== press) return;
        const id = start.result === "started" ? start.id : undefined;
        // Ended before its answer came: nothing waits for it.
        if (endedOf(engineAgentOf(bridge, agent), id) !== undefined)
          return mark(agent, { signIn: undefined, attempt: undefined });
        mark(agent, {
          signIn:
            start.result === "already"
              ? undefined
              : start.result === "failed"
                ? "failed"
                : "started",
          attempt: id,
        });
      },
      () => {
        if (signIns.current[agent] === press) mark(agent, { signIn: "failed" });
      },
    );
  };
  const cancel = (agent: EngineAgentKind) => {
    signIns.current[agent] = (signIns.current[agent] ?? 0) + 1;
    mark(agent, { signIn: undefined, attempt: undefined });
    void bridge.invoke({ type: "stopAgentSignIn", agent, ...stamped(stamp) }).catch(() => {});
  };
  // The engine looks at this agent's program now, even one it looked at a moment ago.
  const checkAgain = (agent: EngineAgentKind) => {
    // A new press replaces an older check, including one still waiting for its row.
    const press = { ...done[agent], checked: undefined };
    setDone((was) => ({ ...was, [agent]: press }));
    const before = find(agent);
    void bridge
      .invoke({ type: "refreshAccounts", again: agent, ...stamped(stamp) })
      .then(() => {
        if (engineNow.current !== engine) return;
        setDone((was) => {
          if (was[agent] !== press || press.install === "blocked-by-policy") return was;
          const change =
            press.install === "unknown" && before && savedInstaller(before)
              ? { checked: { on: engine, before } }
              : { install: undefined, signIn: undefined };
          return { ...was, [agent]: { ...press, ...change } };
        });
      })
      .catch(() => {});
  };
  // The rows listed, and those folded under More agents.
  const listed = agents.filter((each) => !folded.includes(each.agent));
  const tucked = agents.filter((each) => folded.includes(each.agent));
  const bothAtOnce = listed.filter(
    (each) =>
      each.state === "not-found" && each.canInstall && !(each.installing && savedInstaller(each)),
  );
  const setUpBoth = () => {
    setQueue(bothAtOnce.map((each) => each.agent));
    for (const each of bothAtOnce) install(each.agent);
    setOpen(bothAtOnce[0]!.agent);
  };

  // One that can run a bot: ready, or one set up by hand that is there with nothing said of its
  // sign-in, which its row shows as Installed.
  const ready = agents.some(
    (each) =>
      (each.state === "ready" && !settling(each, done[each.agent])) ||
      (BY_HAND.includes(each.agent) && each.state === "unknown"),
  );
  /** The one white button before one is Ready: the open row's step, else the first row's. */
  const lead = ready
    ? null
    : (open ?? listed.find((each) => each.state !== "looking" && each.state !== "ready")?.agent);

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

  const openSteps = (row: EngineAgent): ReactNode => {
    const { agent } = row;
    const facts = AGENT_FACTS[agent];
    const mine = done[agent] ?? {};
    const primary = lead === agent;
    const saved = savedInstaller(row);
    const shell = computer === "this PC" || saved ? "PowerShell" : "Terminal";
    if (row.state === "not-found" || settling(row, mine)) {
      const underWay = setUpUnderWay(row, mine);
      const installing = underWay !== null;
      const byHand = !row.canInstall || mine.install === "not-supported";
      const unfinished = row.installUnfinished || mine.install === "unfinished";
      const ended = mine.install === undefined ? undefined : INSTALL_ENDS[mine.install as Failure];
      let first: ReactNode;
      if (mine.install === "unknown" && !row.installing)
        first = (
          <Step n={1} at="now" title={W.noAnswer} line={W.noAnswerLine}>
            <div className="fr-acts">
              <Button primary={primary} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      else if (saved && mine.install === "busy" && !row.installing)
        first = (
          <Step n={1} at="now" title={W.installing(facts.name)} line={W.otherInstall}>
            <div className="fr-acts">
              <Button primary={primary} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      else if (installing)
        first = (
          <Step
            n={1}
            at="now"
            title={<span className="fr-shim">{underWay.title}</span>}
            line={
              underWay.installer && (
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
              )
            }
          >
            {underWay.command && row.installCommand && <Code line={row.installCommand} />}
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
      else if (mine.install === "timed-out" && !saved)
        first = (
          <Step n={1} at="now" title={W.slow} line={W.slowLine}>
            <div className="fr-acts">
              <Button primary={primary} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      else if (saved) {
        // The file, the line to run it with and the publisher's own help, each on its own.
        const { run, source } = savedParts(row.installCommand!);
        const help = WINDOWS_HELP[agent];
        // Windows refused the file: running it by hand would be refused too.
        const blocked = mine.install === "blocked-by-policy";
        const reason =
          mine.install === "timed-out" ? W.installTimedOut : ended?.(facts.name, computer);
        const next = blocked
          ? W.blockedWindows(facts.name, facts.maker)
          : W.byHandWindows(facts.maker);
        first = (
          <Step
            n={1}
            at="now"
            title={W.didntInstall(facts.name)}
            line={`${reason ?? ""} ${next}`.trim()}
          >
            <p className="fr-links">
              {source && !blocked && (
                <a href={source} target="_blank" rel="noreferrer noopener" className="fr-link">
                  {W.downloadInstaller(facts.maker)}
                </a>
              )}
              {help && (
                <a href={help} target="_blank" rel="noreferrer noopener" className="fr-link">
                  {W.windowsHelp(facts.maker)}
                </a>
              )}
            </p>
            {!blocked && <Code line={run} />}
            <div className="fr-acts">
              <Button primary={primary && !blocked} onClick={() => install(agent)}>
                {W.tryAgain}
              </Button>
              <Button primary={primary && blocked} onClick={() => checkAgain(agent)}>
                {W.checkAgain}
              </Button>
            </div>
          </Step>
        );
      } else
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
    const waiting =
      row.signingIn ||
      mine.signIn === "pending" ||
      mine.signIn === "started" ||
      mine.signIn === "running";
    let second: ReactNode;
    if (!row.canSignIn || (byCode(agent) && mine.awayNotSupported?.includes(engine) === true))
      second = (
        <Step n={2} at="now" title={W.signIn} line={W.signInThere(facts.name)}>
          <div className="fr-acts">
            <Button
              primary={primary}
              onClick={() => checkAgain(agent)}
              buttonRef={(button) => {
                const wanted = focusCheck.current;
                if (button !== null && wanted?.agent === agent && wanted.on === engine) {
                  focusCheck.current = null;
                  if (document.activeElement === document.body) button.focus();
                }
                // Drawn again, or gone with its row's look, it takes focus back if it had it.
                return () => {
                  if (button !== null && document.activeElement === button)
                    focusCheck.current = { agent, on: engine };
                };
              }}
            >
              {W.checkAgain}
            </Button>
          </div>
        </Step>
      );
    else if (byCode(agent))
      second = (
        <AwaySignIn
          row={row}
          where={computer}
          primary={primary}
          hello={hello}
          engine={engine}
          stamp={stamp}
          engineNow={engineNow}
          pressed={mine.awayPress}
          takenRef={awayTaken}
          checkAgain={() => checkAgain(agent)}
          // Kept for the engine this press asked, even when it answers after another took its place,
          // beside what every other engine answered.
          notSupported={(focused) => {
            setDone((was) => {
              const said = was[agent]?.awayNotSupported ?? [];
              if (said.includes(engine)) return was;
              return { ...was, [agent]: { ...was[agent], awayNotSupported: [...said, engine] } };
            });
            if (focused) focusCheck.current = { agent, on: engine };
          }}
        />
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

  /**
   * An agent set up by hand: not on the computer, or signed out, its row says what to run and
   * shows that command, with Check again; there and usable, it is ready.
   */
  const byHandRow = (row: EngineAgent, fold?: Fold) => {
    const { agent, state } = row;
    const facts = AGENT_FACTS[agent];
    const command =
      state === "not-found"
        ? row.installCommand
        : state === "not-signed-in"
          ? row.signInCommand
          : null;
    let line: ReactNode;
    let end: ReactNode = null;
    if (state === "looking") line = <span className="fr-shim">{W.looking(computer)}</span>;
    else if (state === "not-found") line = W.notYet(computer);
    else if (state === "not-signed-in") line = W.signInByHand;
    else if (state === "unchecked") line = W.unchecked(facts.name);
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
    if (end === null && state !== "looking")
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
            <p className="fr-name">{facts.name}</p>
            <p className="fr-line">{line}</p>
          </div>
          {end}
        </div>
        {command && (
          <div className="fr-by-hand">
            <Code line={command} />
          </div>
        )}
      </li>
    );
  };

  /** A row; `fold` marks one under More agents, coming in or going. */
  const rowOf = (row: EngineAgent, fold?: Fold) => {
    const { agent, state } = row;
    if (BY_HAND.includes(agent)) return byHandRow(row, fold);
    const facts = AGENT_FACTS[agent];
    const mine = done[agent] ?? {};
    // A row with nothing under way and nothing to say shows its Set up again.
    const idle =
      state === "not-found" &&
      row.canInstall &&
      !row.installing &&
      !row.installUnfinished &&
      mine.install === undefined;
    const settles = settling(row, mine);
    const isOpen = open === agent && (state !== "ready" || settles) && state !== "looking" && !idle;
    const step = row.state === "not-found" || settles ? 1 : 2;
    const waitingSetUp = (
      <Button primary={false} disabled onClick={() => install(agent)}>
        {W.setUp}
      </Button>
    );
    let line: ReactNode;
    let end: ReactNode = null;
    if (state === "looking") line = <span className="fr-shim">{W.looking(computer)}</span>;
    else if (isOpen) {
      line = W.step(step);
      if (settles) end = waitingSetUp;
    } else if (settles) {
      // Never Sign in or Ready before the engine checks the program its installer put in place.
      line = setUpUnderWay(row, mine)?.title ?? W.noAnswer;
      end = waitingSetUp;
    } else if (state === "ready") {
      line = plan(agent);
      end = (
        <span className="fr-state fr-ready" role="status">
          <i className="fr-dot" data-tone="ok" />
          {W.ready}
        </span>
      );
    } else if (state === "not-found") {
      const pending = savedInstaller(row) ? setUpUnderWay(row, mine) : null;
      line =
        pending?.title ??
        (ready ? W.notHere(computer) : W.planNotHere(AGENT_FACTS[agent].plan, computer));
      end = (
        <Button
          primary={lead === agent}
          disabled={pending !== null && mine.install !== "busy"}
          onClick={() => install(agent)}
        >
          {W.setUp}
        </Button>
      );
    } else if (state === "not-signed-in") {
      line =
        row.signedOutBecause === "unreachable"
          ? W.unreachable(facts.name, computer)
          : W.notSignedIn;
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
      <li key={agent} className="fr-agent" data-agent={agent} data-state={state} data-fold={fold}>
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
      <Offline.Provider value={offline}>
        <div className="fr-page" ref={page}>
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
            <Welcome title={W.welcome} lead={W.lead} gateway={gateway} />
          )}
          <div className="fr-part">
            <h3>{W.part}</h3>
            {away && <span className="fr-note">{W.on(computer)}</span>}
            {bothAtOnce.length > 1 && !ready && open === null && (
              <Button primary={false} onClick={setUpBoth}>
                {W.setUpBoth}
              </Button>
            )}
          </div>
          <ul className="fr-card">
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
          {offline && (
            <p className="fr-line wbl-fine" role="status">
              {engineWaitLine("reconnecting", computer, null)}
            </p>
          )}
          {bring}
          <div className="fr-foot">
            {!first ? null : bringLeads ? null : ready ? (
              <p className="fr-line">{W.set}</p>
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
      </Offline.Provider>
    </Dialog>
  );
}
