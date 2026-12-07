// Get help with no model (#1649, F-653): one press from a connection or setup failure, or from
// the gateway menu, to checks that need no bot and no account. Each check is one line of fixed
// words; its reason, where it came from and what the gateway said are behind its "i". The one
// repair reconnects on the route already chosen and reads again. Nothing here reaches a provider.
// Opened from a bot's failure (step 2, F-654), it adds that bot's account, sign-in, model, last
// attempt and routine, each with the app's own repair opened for the person: Change model, Change
// account, Connect an account (the gateway's own sign-in), or reading the accounts again. Its
// AI prompt (#1756, F-677) shows exactly what it would copy, then copies it. The recent failed
// attempts to connect (F-688) are one step away, with their codes.

import type { ClawtrateBridge, HelpCheck, HelpFix, HelpState, HelpSubject } from "@clawtrate/core";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState, useCommand } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { copyText, selectContents } from "./clipboard.ts";
import {
  ATTEMPT_WORDS,
  attemptDetails,
  helpPrompt,
  OUTCOME_WORDS,
  REPAIR_WORDS,
  systemName,
  type HelpPromptFacts,
} from "./help-prompt.ts";
import { requestBotSettings } from "./bots/settings-request.ts";
import { stampTime } from "./format.ts";
import { ChevronIcon, CloseIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";

/** Opens Get help, about a bot's failure when given one; null outside the app (a page that can't). */
type OpenHelpFn = (subject?: HelpSubject) => void;
const OpenHelp = createContext<OpenHelpFn | null>(null);

export function HelpProvider({ open, children }: { open: OpenHelpFn; children: ReactNode }) {
  return <OpenHelp.Provider value={open}>{children}</OpenHelp.Provider>;
}

/** The function that opens Get help, or null where the app offers none. */
export const useOpenHelp = () => useContext(OpenHelp);

/** "Get help", beside a failure's own Try again. Nothing where the app offers no Help. */
export function GetHelpButton({
  size = "sm",
  subject,
  quiet = true,
}: {
  size?: "sm" | "lg";
  /** The bot whose failure this button is under, with that run or routine. */
  subject?: HelpSubject;
  /** False where it sits on a card: there it is an ordinary button, with its fill. */
  quiet?: boolean;
}) {
  const open = useOpenHelp();
  if (!open) return null;
  return (
    <button
      type="button"
      className="button"
      data-size={size}
      data-variant={quiet ? "quiet" : undefined}
      data-testid="get-help"
      onClick={() => open(subject)}
    >
      Get help
    </button>
  );
}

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
  if (!help || help.status === "checking") return "Checking…";
  if (help.status === "repairing") return "Reconnecting to your gateway…";
  return help.repair ? REPAIR_WORDS[help.repair] : "";
}

/** Each repair's button, as the app's own pickers are named. */
function fixLabel(check: HelpCheck, fix: HelpFix): string {
  if (fix === "model") return "Change model";
  if (fix === "account") return "Change account";
  if (fix === "connect") return check.id === "sign-in" ? "Sign in again" : "Connect an account";
  return "Read again";
}

function CheckRow({
  check,
  onFix,
}: {
  check: HelpCheck;
  /** Opens the check's repair; absent where the panel offers none. */
  onFix?: ((fix: HelpFix) => void) | undefined;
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
            data-testid={`${id}-fix`}
            onClick={() => onFix(fix)}
          >
            {fixLabel(check, fix)}
          </button>
        </span>
      )}
      <InfoCard id={`${id}-why`} block>
        <p>{check.reason}</p>
        {check.causes && (
          <p className="help-causes">Possible causes, not confirmed: {check.causes}</p>
        )}
        <p className="help-source">From: {check.source}</p>
        {check.words !== null && (
          <p className="help-words" data-testid={`${id}-words`}>
            What the gateway said: “{check.words}”
          </p>
        )}
      </InfoCard>
    </li>
  );
}

/** Whether two Help subjects name the same failure (or both are the menu's panel). */
function sameHelpSubject(a: HelpSubject | null, b: HelpSubject | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.botId === b.botId &&
    a.routine === b.routine &&
    a.desktop === b.desktop &&
    a.run?.key === b.run?.key &&
    a.run?.runId === b.run?.runId
  );
}

/** Whether `now` is still the ready check that Read again started from. */
function sameHelpCheck(started: HelpState, now: HelpState | null): boolean {
  if (!now || now.status !== "ready") return false;
  return (
    now.checkedAt === started.checkedAt &&
    now.origin.gatewayId === started.origin.gatewayId &&
    now.origin.target === started.origin.target &&
    sameHelpSubject(now.subject, started.subject)
  );
}

/**
 * Read the bot's accounts again, then re-run Help's checks only while the panel and check that
 * started the refresh are still current (#1761): a late answer after Help closed or after another
 * check started sends nothing.
 */
export async function readHelpAgain(
  bridge: Pick<ClawtrateBridge, "getState" | "send">,
  started: HelpState,
  stillCurrent: () => boolean = () => true,
): Promise<void> {
  await bridge.send({ type: "refreshAccounts" }).catch(() => {});
  if (!stillCurrent() || !sameHelpCheck(started, bridge.getState().help ?? null)) return;
  await bridge.send({ type: "helpCheck" }).catch(() => {});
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
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    void send(subject ? { type: "helpCheck", subject } : { type: "helpCheck" }).catch(() => {});
    return () => {
      open.current = false;
    };
    // The subject is the one the panel opened with: a later one opens a new panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send]);
  const close = () => {
    open.current = false;
    void send({ type: "helpClose" }).catch(() => {});
    onClose();
  };
  return (
    <Dialog kind="confirm" labelledBy="help-title" onClose={close} testId="get-help-panel">
      <HelpSheet onClose={close} build={build} isOpen={() => open.current} />
    </Dialog>
  );
}

/** What the panel shows: its checks, what it is doing, and its buttons; or the AI prompt. */
export function HelpSheet({
  onClose,
  build,
  isOpen,
}: {
  onClose: () => void;
  build?: HelpPromptFacts["build"];
  /** Whether the enclosing GetHelp panel is still open (guards a late Read again). */
  isOpen?: () => boolean;
}) {
  const bridge = useBridge();
  const { info } = bridge;
  const send = useCommand();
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
  // A Read again refresh belongs to this open panel and the check that started it (#1761):
  // closing Help, unmounting, or starting another check drops a late answer.
  const live = useRef(true);
  const turn = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      turn.current += 1;
    };
  }, []);
  const close = () => {
    live.current = false;
    turn.current += 1;
    onClose();
  };
  const busy = !help || help.status !== "ready";
  const said = statusWords(help);
  const botId = help?.subject?.botId ?? null;
  // A picker opens in the bot's settings, once the panel is out of the way; reading again reads
  // the bot's accounts with the app's own read, then checks.
  const onFix = (fix: HelpFix) => {
    if (busy || !help) return;
    if (fix === "read-again") {
      const started = (turn.current += 1);
      void readHelpAgain(
        bridge,
        help,
        () => live.current && (isOpen?.() ?? true) && turn.current === started,
      );
      return;
    }
    if (botId === null) return;
    close();
    requestBotSettings(botId, fix);
  };
  if (prompt !== null)
    return (
      <PromptSheet
        prompt={prompt}
        onBack={() => {
          back.current = true;
          setPrompt(null);
        }}
        onClose={close}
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
          Get help
        </h2>
        <button
          type="button"
          className="icon-button b-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={close}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="b-body">
        <p className="help-lead">
          {botId === null || help?.subject?.desktop
            ? "These checks look at this device and your gateway. They use no bot and no account, and send nothing anywhere else."
            : "These checks look at this device, your gateway and this bot's settings. They send nothing to the bot's provider, and nothing anywhere else."}
        </p>
        {help && help.checks.length > 0 && (
          <ul className="help-checks" data-testid="help-checks">
            {help.checks.map((check) => (
              <CheckRow
                key={check.id}
                check={check}
                onFix={botId === null && check.fix !== "read-again" ? undefined : onFix}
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
          {said}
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
              if (busy) return;
              turn.current += 1;
              void send({ type: "helpRepair" }).catch(() => {});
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
            turn.current += 1;
            void send({ type: "helpCheck" }).catch(() => {});
          }}
        >
          Check again
        </button>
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
  const copy = async () => {
    const result = await copyText(prompt);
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
          Copy prompt
        </button>
        <button type="button" className="button" data-testid="help-prompt-back" onClick={onBack}>
          Back
        </button>
      </footer>
    </div>
  );
}
