// Get help with no model (#1649, F-653): one press from a connection failure, to checks that need
// no bot and no account. Each check is one line of fixed words; its reason, where it came from and
// what the gateway said are behind its "i". The one repair reconnects on the route already chosen
// and reads again. Nothing here reaches a provider.
// Opened from a bot's failure (step 2, F-654), it adds that bot's account, sign-in, model, last
// attempt and routine, each with the app's own repair opened for the person: Change model, Change
// account, Connect an account (the gateway's own sign-in), or reading the accounts again. Its
// AI prompt (#1756, F-677) shows exactly what it would copy, then copies it. The recent failed
// attempts to connect (F-688) are one step away, with their codes.
// On an engine its checks are the engine's own facts (`help.check`). Each repair there is the app's
// own button elsewhere, with the same function, offered only to someone who may make it; anyone
// else reads who can, or where, in its place.

import type { EngineAgentKind, HelpCheck, HelpFix, HelpState, HelpSubject } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState, useCommand } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { selectContents } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import {
  ATTEMPT_WORDS,
  attemptDetails,
  HELP_WORDS,
  helpPrompt,
  OUTCOME_WORDS,
  REPAIR_WORDS,
  systemName,
  type HelpPromptFacts,
} from "./help-prompt.ts";
import { requestProvidersPage } from "./bots/providers-page.ts";
import { requestBotSettings } from "./bots/settings-request.ts";
import { ENGINE_AGENT_NAMES } from "./bots/words.ts";
import { OTHER_WORDS, useWait } from "./OtherComputer.tsx";
import { requestAgentsPage } from "./setup/agents-page.ts";
import { stampTime } from "./format.ts";
import { ChevronIcon, CloseIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
export { GetHelpButton, HelpProvider, useOpenHelp } from "./help-context.tsx";

/** Whether the repair has something to do: the connection, or a restart, isn't fine. */
export function repairOffered(help: HelpState): boolean {
  return help.checks.some(
    (each) =>
      (each.id === "connection" && each.outcome !== "ok") ||
      (each.id === "restart" && (each.outcome === "problem" || each.outcome === "waiting")),
  );
}

/** What the panel says it is doing, or how the repair ended. */
function statusWords(help: HelpState | null): string {
  if (!help || help.status === "checking") return HELP_WORDS.checking;
  if (help.status === "repairing") return "Reconnecting to your gateway…";
  return help.repair ? REPAIR_WORDS[help.repair] : "";
}

/** The agent a repair's subscription (`<agent>:<subscription>`) runs on. */
const agentOf = (account: string): string => account.slice(0, account.indexOf(":"));

/** Each repair's button, as the app's own pickers are named; `restart`, its own engine stopped. */
function fixLabel(check: HelpCheck, fix: HelpFix, restart: boolean): string {
  if (fix === "model") return "Change model";
  if (fix === "account") return "Change account";
  if (fix === "connect") return check.id === "sign-in" ? "Sign in again" : "Connect an account";
  if (fix === "sign-in") return "Sign in";
  if (fix === "install") {
    const agent = agentOf(check.account ?? "");
    return `Install ${ENGINE_AGENT_NAMES[agent] ?? agent}`;
  }
  if (fix === "subscription") return "Change subscription";
  if (fix === "confirm-folder") return "Confirm folder";
  if (fix === "reconnect") return restart ? OTHER_WORDS.restartEngine : "Reconnect";
  return "Read again";
}

function CheckRow({
  check,
  onFix,
  restart = false,
  busy = false,
}: {
  check: HelpCheck;
  /** Opens the check's repair; absent where the panel offers none. */
  onFix?: ((check: HelpCheck, fix: HelpFix) => void) | undefined;
  /** This computer's own engine stopped answering: its Reconnect is Restart engine. */
  restart?: boolean;
  /** A repair pressed is still being made. */
  busy?: boolean;
}) {
  const id = `help-${check.id}`;
  const fix = check.fix;
  return (
    <li className="help-check" data-outcome={check.outcome} data-testid={id}>
      <span className="help-mark" aria-hidden="true" />
      <span className="help-line">
        <span className="visually-hidden">{OUTCOME_WORDS[check.outcome]}: </span>
        {check.line}
        <InfoTip id={`${id}-why`} about={check.line} describes={false} />
      </span>
      {fix && onFix && (
        <span className="help-fix">
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-disabled={busy || undefined}
            data-testid={`${id}-fix`}
            onClick={() => onFix(check, fix)}
          >
            {fixLabel(check, fix, restart)}
          </button>
        </span>
      )}
      {!fix && check.instead && (
        <span className="help-fix help-instead" data-testid={`${id}-instead`}>
          {check.instead}
        </span>
      )}
      <InfoCard id={`${id}-why`} block>
        <p>{check.reason}</p>
        {check.causes && (
          <p className="help-causes">Possible causes, not confirmed: {check.causes}</p>
        )}
        <p className="help-source">{HELP_WORDS.from(check.source)}</p>
        {check.words !== null && (
          <p className="help-words" data-testid={`${id}-words`}>
            What the gateway said: “{check.words}”
          </p>
        )}
      </InfoCard>
    </li>
  );
}

/** The panel itself, over either screen. Opening it checks; closing it drops what it found. */
export function GetHelp({
  onClose,
  subject,
  build,
}: {
  onClose: () => void;
  subject?: HelpSubject | undefined;
  /** The running build's date and commit, for the AI prompt, where the host gives them. */
  build?: HelpPromptFacts["build"];
}) {
  const send = useCommand();
  const { info } = useBridge();
  const { connection, help } = useClawtrateState();
  const onEngine = info.engine === true || connection.engine === true;
  const connected = connection.status === "connected";
  // Connecting to an engine again can start its state afresh, and the panel's checks with it. The
  // window can miss the moment between two such starts, but each has a target of its own.
  const { target } = connection;
  const gone = !help;
  const was = useRef<{ connected: boolean; target: number; gone: boolean } | null>(null);
  const closing = useRef(false);
  // Checks as the panel opens. On an engine it checks again once the connection comes or goes, or
  // its checks are gone, so what it says stays true of the connection there is.
  useEffect(() => {
    const before = was.current;
    was.current = { connected, target, gone };
    const again =
      before === null ||
      (onEngine &&
        !closing.current &&
        (before.connected !== connected || before.target !== target || (gone && !before.gone)));
    if (!again) return;
    void send(subject ? { type: "helpCheck", subject } : { type: "helpCheck" }).catch(() => {});
    // The subject is the one the panel opened with: a later one opens a new panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, onEngine, connected, target, gone]);
  const close = () => {
    closing.current = true;
    void send({ type: "helpClose" }).catch(() => {});
    onClose();
  };
  return (
    <Dialog kind="confirm" labelledBy="help-title" onClose={close} testId="get-help-panel">
      <HelpSheet onClose={close} build={build} />
    </Dialog>
  );
}

/** What the panel shows: its checks, what it is doing, and its buttons; or the AI prompt. */
export function HelpSheet({
  onClose,
  build,
}: {
  onClose: () => void;
  build?: HelpPromptFacts["build"];
}) {
  const send = useCommand();
  const bridge = useBridge();
  const { info } = bridge;
  const state = useClawtrateState();
  const help = state.help ?? null;
  // The prompt as it was when the person asked for it: what the preview shows is what is copied.
  const [prompt, setPrompt] = useState<string | null>(null);
  // Back returns focus to the button that opened the prompt.
  const promptButton = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (prompt !== null || !back.current) return;
    back.current = false;
    promptButton.current?.focus();
  }, [prompt]);
  const [confirming, setConfirming] = useState(false);
  const busy = !help || help.status !== "ready" || confirming;
  const botId = help?.subject?.botId ?? null;
  const onEngine = info.engine === true || state.connection.engine === true;
  const { status } = state.connection;
  // The window's own wait: its Restart engine where the status strip shows it, else Reconnect.
  const wait = useWait(state.connection);
  // Said only while it tries: not once the host gave up, or its own engine stopped answering.
  const trying =
    onEngine &&
    (status === "connecting" || status === "reconnecting") &&
    wait.stage !== "unreached" &&
    wait.stage !== "stopped";
  const said = trying ? OTHER_WORDS.trying : statusWords(help);
  const restart =
    state.connection.engine === true &&
    wait.stage === "unreached" &&
    state.connection.wait === undefined;
  // Why a repair was refused, said until the next check. Set while drawing, as state that follows
  // the checks is.
  const [refused, setRefused] = useState<string | null>(null);
  const checked = help?.checkedAt ?? null;
  const [checkedAt, setCheckedAt] = useState(checked);
  if (checkedAt !== checked) {
    setCheckedAt(checked);
    setRefused(null);
  }
  // A picker opens in the bot's settings, once the panel is out of the way; reading again reads
  // the bot's accounts with the app's own read, then checks. On an engine, each repair is what the
  // same button elsewhere does: the agent's page at its row (the failed run's Sign in and Set up),
  // a named subscription's own page (Settings' Sign in), the bot's Runs on sheet, Settings'
  // Confirm, or the status strip's Reconnect and Restart engine.
  const onFix = (check: HelpCheck, fix: HelpFix) => {
    if (busy) return;
    setRefused(null);
    if (fix === "read-again") {
      void send({ type: "helpReadAgain" }).catch(() => {});
      return;
    }
    if (fix === "reconnect") {
      // One that works is never dropped to dial again, nor a try under way.
      if (restart) wait.tryNow();
      else if (status === "connected") void send({ type: "helpCheck" }).catch(() => {});
      else if (status !== "connecting") void send({ type: "retry" }).catch(() => {});
      return;
    }
    const account = check.account;
    if (fix === "confirm-folder") {
      if (account === undefined) return;
      // Settings' own Confirm: one press, one write; refused, the panel says why.
      setConfirming(true);
      void bridge
        .invoke({ type: "confirmAccountHome", profileId: account })
        .then(
          () => send({ type: "helpCheck" }).catch(() => {}),
          (failure: unknown) =>
            setRefused(failure instanceof Error ? failure.message : String(failure)),
        )
        .finally(() => setConfirming(false));
      return;
    }
    if (fix === "sign-in" || fix === "install") {
      if (account === undefined) return;
      const agent = agentOf(account);
      onClose();
      // The agent's own subscription signs in on its page; a named one on its own page.
      if (fix === "sign-in" && account !== `${agent}:${agent}`) requestProvidersPage(account);
      else requestAgentsPage(agent as EngineAgentKind);
      return;
    }
    if (botId === null) return;
    onClose();
    requestBotSettings(botId, fix === "subscription" ? "runs-on" : fix);
  };
  if (prompt !== null)
    return (
      <PromptSheet
        prompt={prompt}
        onBack={() => {
          back.current = true;
          setPrompt(null);
        }}
        onClose={onClose}
      />
    );
  const openPrompt = () => {
    if (!help || busy) return;
    setPrompt(
      helpPrompt({
        info,
        build,
        os: systemName(globalThis.navigator as Parameters<typeof systemName>[0]),
        connection: state.connection,
        setup: state.setup,
        help,
      }),
    );
  };
  return (
    <div className="b-sheet get-help" aria-busy={busy}>
      <header className="b-head">
        <span />
        <h2 id="help-title" tabIndex={-1}>
          {HELP_WORDS.title}
        </h2>
        <button
          type="button"
          className="icon-button b-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="b-body">
        <p className="help-lead">
          {onEngine
            ? HELP_WORDS.engineLead
            : botId === null || help?.subject?.desktop
              ? "These checks look at this device and your gateway. They use no bot and no account, and send nothing anywhere else."
              : "These checks look at this device, your gateway and this bot's settings. They send nothing to the bot's provider, and nothing anywhere else."}
        </p>
        {help && help.checks.length > 0 && (
          <ul className="help-checks" data-testid="help-checks">
            {help.checks.map((check, index) => (
              <CheckRow
                // An engine checks each of its programs under one id.
                key={`${check.id}:${index}`}
                check={check}
                restart={restart}
                busy={confirming}
                onFix={
                  botId === null &&
                  (check.fix === "model" ||
                    check.fix === "account" ||
                    check.fix === "connect" ||
                    check.fix === "subscription")
                    ? undefined
                    : onFix
                }
              />
            ))}
          </ul>
        )}
        {help && help.attempts.length > 0 && (
          <details className="b-disclosure help-attempts" data-testid="help-attempts">
            <summary>
              <ChevronIcon />
              Recent attempts to connect
            </summary>
            <ol className="b-disclosure-body help-attempt-list">
              {help.attempts.map((each, index) => (
                <li key={index} className="help-attempt">
                  <span className="help-attempt-kind">{ATTEMPT_WORDS[each.kind]}</span>
                  <time dateTime={new Date(each.at).toISOString()}>{stampTime(each.at)}</time>
                  <span className="help-attempt-details">{attemptDetails(each)}</span>
                </li>
              ))}
            </ol>
          </details>
        )}
        <p className="help-status" role="status" aria-live="polite" data-testid="help-status">
          {(!busy && refused) || said}
        </p>
      </div>
      <footer className="b-foot b-actions">
        {help && repairOffered(help) && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-b-focus
            aria-disabled={busy || undefined}
            data-testid="help-repair"
            onClick={() => {
              if (!busy) void send({ type: "helpRepair" }).catch(() => {});
            }}
          >
            Reconnect and check again
          </button>
        )}
        <button
          type="button"
          className="button"
          aria-disabled={busy || undefined}
          data-testid="help-check"
          onClick={() => {
            if (busy) return;
            setRefused(null);
            void send({ type: "helpCheck" }).catch(() => {});
          }}
        >
          {HELP_WORDS.checkAgain}
        </button>
        {/* Its prompt describes a gateway's connection, which an engine has none of. */}
        {!onEngine && (
          <button
            type="button"
            className="button"
            aria-disabled={busy || undefined}
            data-testid="help-prompt"
            ref={promptButton}
            onClick={openPrompt}
          >
            Copy AI prompt…
          </button>
        )}
      </footer>
    </div>
  );
}

/** The AI prompt, exactly as it will be copied, with Copy prompt and Back. */
function PromptSheet({
  prompt,
  onBack,
  onClose,
}: {
  prompt: string;
  onBack: () => void;
  onClose: () => void;
}) {
  const [said, setSaid] = useState("");
  const text = useRef<HTMLPreElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => copyButton.current?.focus(), []);
  const { copied, copy: copyNow } = useCopied();
  const copy = async () => {
    const result = await copyNow(prompt);
    if (result === "copied") setSaid("Copied. Paste it into the AI assistant you use.");
    else {
      if (text.current) selectContents(text.current);
      setSaid("The prompt is selected. Copy it with your keyboard.");
    }
  };
  return (
    <div className="b-sheet get-help" data-testid="help-prompt-sheet">
      <header className="b-head">
        <span />
        <h2 id="help-title" tabIndex={-1}>
          AI prompt
        </h2>
        <button
          type="button"
          className="icon-button b-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="b-body">
        <p className="help-lead">
          This is exactly what Copy prompt copies; Clawtrate took out the addresses, names, ids and
          credentials it recognised, so read it before you share it.
        </p>
        <pre
          ref={text}
          className="help-prompt-text"
          tabIndex={0}
          aria-label="AI prompt"
          data-testid="help-prompt-text"
        >
          {prompt}
        </pre>
        <p
          className="help-status"
          role="status"
          aria-live="polite"
          data-testid="help-prompt-status"
        >
          {said}
        </p>
      </div>
      <footer className="b-foot b-actions">
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-b-focus
          data-testid="help-prompt-copy"
          ref={copyButton}
          onClick={() => void copy()}
        >
          <CopyFace copied={copied}>Copy prompt</CopyFace>
        </button>
        <button type="button" className="button" data-testid="help-prompt-back" onClick={onBack}>
          Back
        </button>
      </footer>
    </div>
  );
}
