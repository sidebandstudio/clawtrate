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
// else reads who can, or where, in its place. When something is wrong with a bot, one that can
// answer is offered to take it over (`help-ask.ts`): its new chat opens in the panel's place.

import { helloStamp } from "@clawtrate/core";
import type { EngineAgentKind, HelpCheck, HelpFix, HelpState, HelpSubject } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState, useCommand } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { selectContents } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import {
  agentOf,
  ATTEMPT_WORDS,
  attemptDetails,
  fixLabel,
  HELP_WORDS,
  helpPrompt,
  OUTCOME_WORDS,
  REPAIR_WORDS,
  systemName,
  type HelpPromptFacts,
} from "./help-prompt.ts";
import { helpAsk, HELP_ASK_WORDS, limitNote } from "./help-ask.ts";
import {
  helpReport,
  offersReport,
  reportLink,
  REPORT_CONTACT,
  REPORT_WORDS,
} from "./help-report.ts";
import { helpCause, withReason } from "./help-reason.ts";
import { requestProvidersPage } from "./bots/providers-page.ts";
import { requestBotSettings } from "./bots/settings-request.ts";
import { requestRunModel } from "./task-model-request.ts";
import { OTHER_WORDS, useWait } from "./OtherComputer.tsx";
import { requestAgentsPage } from "./setup/agents-page.ts";
import { stampTime } from "./format.ts";
import { BackIcon, ChevronIcon, CloseIcon } from "./icons.tsx";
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

/** Whether a check has a button of its own here: a bot's settings open only for a bot. */
const offersFix = (check: HelpCheck, botId: string | null): boolean =>
  check.fix !== undefined &&
  (botId !== null || !["model", "account", "connect", "subscription"].includes(check.fix));

/** What the panel says it is doing, or how the repair ended. */
function statusWords(help: HelpState | null): string {
  if (!help || help.status === "checking") return HELP_WORDS.checking;
  if (help.status === "repairing") return "Reconnecting to your gateway…";
  return help.repair ? REPAIR_WORDS[help.repair] : "";
}

function CheckRow({
  check,
  note = null,
  onFix,
  restart = false,
  busy = false,
  primary = false,
  openRules,
}: {
  openRules?: (() => void) | undefined;
  check: HelpCheck;
  /** More of what was found, under the line. */
  note?: string | null;
  /** Opens the check's repair; absent where the panel offers none. */
  onFix?: ((check: HelpCheck, fix: HelpFix) => void) | undefined;
  /** This computer's own engine stopped answering: its Reconnect is Restart engine. */
  restart?: boolean;
  /** A repair pressed is still being made. */
  busy?: boolean;
  /** Its repair is the panel's one main button. */
  primary?: boolean;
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
      {note !== null && (
        <span className="help-fix help-instead" data-testid={`${id}-note`}>
          {note}
        </span>
      )}
      {fix && onFix && (
        <span className="help-fix">
          <button
            type="button"
            className="button"
            data-size="sm"
            data-variant={primary ? "primary" : undefined}
            aria-disabled={busy || undefined}
            data-testid={`${id}-fix`}
            onClick={() => onFix(check, fix)}
          >
            {restart && fix === "reconnect" ? OTHER_WORDS.restartEngine : fixLabel(check, fix)}
          </button>
        </span>
      )}
      {openRules && (
        <span className="help-fix">
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={openRules}
          >
            Open Rules
          </button>
        </span>
      )}
      {!openRules && !fix && check.instead && (
        <span className="help-fix help-instead" data-testid={`${id}-instead`}>
          {check.instead}
        </span>
      )}
      <InfoCard id={`${id}-why`} block>
        <p>
          {check.reason}
          {/* The engine names that computer only to a device that may remove it. */}
          {check.id === "computer" && check.outcome === "problem" && ` ${HELP_WORDS.goneForGood}`}
        </p>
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
  onOpenTask,
  subject,
  build,
}: {
  onClose: () => void;
  /** Opens a bot's new chat; absent where no chat can be shown. */
  onOpenTask?: ((botId: string, key: string) => void) | undefined;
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
      <HelpSheet onClose={close} onOpenTask={onOpenTask} build={build} />
    </Dialog>
  );
}

/** What the panel shows: its checks, what it is doing, and its buttons; or the AI prompt. */
export function HelpSheet({
  onClose,
  onOpenTask,
  build,
}: {
  onClose: () => void;
  onOpenTask?: ((botId: string, key: string) => void) | undefined;
  build?: HelpPromptFacts["build"];
}) {
  const send = useCommand();
  const bridge = useBridge();
  const { info } = bridge;
  const state = useClawtrateState();
  const help = state.help ?? null;
  // A fresh check must not change what the person is reading or editing.
  const [page, setPage] = useState<{ kind: "prompt" | "report"; text: string } | null>(null);
  // Back keeps what the person wrote until Get help closes.
  const edited = useRef<string | null>(null);
  const promptButton = useRef<HTMLButtonElement>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  const back = useRef<"prompt" | "report" | null>(null);
  useEffect(() => {
    if (page || !back.current) return;
    const button = back.current === "prompt" ? promptButton : reportButton;
    back.current = null;
    (button.current ?? document.getElementById("help-title"))?.focus();
  }, [page]);
  const [confirming, setConfirming] = useState(false);
  const [asking, setAsking] = useState(false);
  const busy = !help || help.status !== "ready" || confirming || asking;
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
  // a named subscription's own page (Settings' Sign in), the bot's Runs on sheet, the menu of the
  // model the run went by, Settings' Confirm, or the status strip's Reconnect and Restart engine.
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
        .invoke({
          type: "confirmAccountHome",
          profileId: account,
          stamp: helloStamp(state.connection),
        })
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
    if (fix === "model" && check.id === "attempt" && helpCause(state) === "free-models") {
      const now = bridge.getState();
      const bot = state.bots.find((each) => each.id === botId);
      if (
        !bot ||
        now.connection.gatewayId !== state.connection.gatewayId ||
        now.connection.target !== state.connection.target ||
        !now.connection.canManage ||
        now.connection.onlyReads ||
        now.connection.status !== "connected" ||
        !now.bots.some((each) => each.id === bot.id && each.createdAt === bot.createdAt)
      )
        return;
      onClose();
      requestRunModel(now, botId, help?.subject?.run?.key);
      return;
    }
    onClose();
    if (fix === "model") requestRunModel(state, botId, help?.subject?.run?.key);
    else requestBotSettings(botId, fix === "subscription" ? "runs-on" : fix);
  };
  // The note and the outgoing request use the same reason.
  const cause = helpCause(state);
  const rulesBot =
    cause === "rules" &&
    status === "connected" &&
    state.connection.canManage &&
    !state.connection.onlyReads &&
    state.bots.find((bot) => bot.id === botId);
  const openRules = rulesBot
    ? () => {
        const now = bridge.getState();
        if (
          now.connection.gatewayId !== state.connection.gatewayId ||
          now.connection.target !== state.connection.target ||
          now.connection.status !== "connected" ||
          !now.connection.canManage ||
          now.connection.onlyReads ||
          !now.bots.some((bot) => bot.id === rulesBot.id && bot.createdAt === rulesBot.createdAt)
        )
          return;
        onClose();
        requestBotSettings(rulesBot.id, "rules");
      }
    : undefined;
  const taker = onOpenTask ? helpAsk(state, cause) : null;
  // On an engine the panel has one main button: the first problem's own repair, else the bot to ask.
  const checks = help?.checks.map((check) => withReason(check, state)) ?? [];
  const main = onEngine
    ? checks.findIndex((each) => each.outcome === "problem" && offersFix(each, botId))
    : -1;
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  // The person's own message, in a new chat with the bot. One press, one chat; refused, the panel
  // says why. Closed meanwhile, the chat waits in the sidebar.
  const ask = () => {
    if (busy || taker === null || taker === "none") return;
    const { bot, text } = taker;
    setRefused(null);
    setAsking(true);
    void bridge
      .invoke({ type: "createTask", botId: bot.id, text, label: null })
      .then(
        ({ key }) => {
          if (!shown.current) return;
          onClose();
          onOpenTask?.(bot.id, key);
        },
        (failure: unknown) =>
          setRefused(failure instanceof Error ? failure.message : String(failure)),
      )
      .finally(() => setAsking(false));
  };
  if (page)
    return (
      <TextSheet
        kind={page.kind}
        initial={page.text}
        onBack={(text) => {
          if (text !== page.text) edited.current = text;
          back.current = page.kind;
          setPage(null);
        }}
        onClose={onClose}
      />
    );
  const openPrompt = () => {
    if (!help || busy) return;
    setPage({
      kind: "prompt",
      text: helpPrompt({
        info,
        build,
        os: systemName(globalThis.navigator as Parameters<typeof systemName>[0]),
        connection: state.connection,
        help,
      }),
    });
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
        {checks.length > 0 && (
          <ul className="help-checks" data-testid="help-checks">
            {checks.map((check, index) => (
              <CheckRow
                // An engine checks each of its programs under one id.
                key={`${check.id}:${index}`}
                check={check}
                openRules={
                  check.id === "attempt" && check.outcome === "problem" ? openRules : undefined
                }
                note={
                  onEngine && check.id === "subscription" && check.outcome === "problem"
                    ? limitNote(state)
                    : null
                }
                restart={restart}
                busy={confirming || asking}
                primary={index === main}
                onFix={offersFix(check, botId) ? onFix : undefined}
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
        {taker !== null && taker !== "none" && (
          <p className="help-none" id="help-ask-opens" data-testid="help-ask-opens">
            {HELP_ASK_WORDS.opens(
              taker.bot.name,
              taker.bot.id !== botId &&
                state.bots.find((each) => each.id === botId)?.name === taker.bot.name,
              cause,
            )}
          </p>
        )}
        {taker === "none" && (
          <p className="help-none" data-testid="help-ask-none">
            {HELP_ASK_WORDS.none(checks.some((each) => offersFix(each, botId)))}
          </p>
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
        {taker !== null && taker !== "none" && (
          <button
            type="button"
            className="button help-ask"
            data-variant={main === -1 ? "primary" : undefined}
            aria-disabled={busy || undefined}
            aria-describedby="help-ask-opens"
            data-testid="help-ask"
            onClick={ask}
          >
            {HELP_ASK_WORDS.ask(taker.bot.name)}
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
        {help && offersReport(help) && (
          <button
            type="button"
            className="button"
            aria-disabled={busy || undefined}
            data-testid="help-report"
            ref={reportButton}
            onClick={() => {
              if (!busy)
                setPage({
                  kind: "report",
                  text:
                    edited.current ??
                    helpReport(
                      help,
                      { ...info, ...(onEngine && { engine: true }) },
                      state.connection.serverVersion,
                    ),
                });
            }}
          >
            {REPORT_WORDS.title}
          </button>
        )}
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

function TextSheet({
  kind,
  initial,
  onBack,
  onClose,
}: {
  kind: "prompt" | "report";
  initial: string;
  onBack: (text: string) => void;
  onClose: () => void;
}) {
  const [said, setSaid] = useState("");
  const [text, setText] = useState(initial);
  const prompt = useRef<HTMLPreElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const link = kind === "report" ? reportLink(text) : null;
  useEffect(() => {
    if (!editor.current) return copyButton.current?.focus();
    const start = initial.indexOf("\n") + 1;
    editor.current.focus();
    editor.current.setSelectionRange(start, start);
  }, [initial]);
  const { copied, copy: copyNow } = useCopied();
  const [copyState, setCopyState] = useState<"copy" | "contact" | "manual" | null>(null);
  const copy = async (button: "copy" | "contact" = "copy") => {
    const result = await copyNow(text);
    // An edit or Back while the clipboard was busy cancels this handoff.
    if (link && editor.current?.value !== text) return false;
    setCopyState(result === "copied" ? button : button === "contact" ? "manual" : null);
    if (result === "copied") {
      setSaid(link ? REPORT_WORDS.copied : "Copied. Paste it into the AI assistant you use.");
      return true;
    }
    if (prompt.current) selectContents(prompt.current);
    editor.current?.focus();
    editor.current?.select();
    setSaid(
      button === "contact"
        ? REPORT_WORDS.contactManual
        : link
          ? "The report is selected. Copy it with your keyboard."
          : "The prompt is selected. Copy it with your keyboard.",
    );
    return false;
  };
  const contact = async () => {
    // A second press after manual copy must work even if clipboard access stays blocked.
    if (copyState === "manual") {
      setCopyState(null);
      setSaid("");
    } else if (!(await copy("contact"))) return;
    window.open(REPORT_CONTACT, "_blank", "noopener,noreferrer");
  };
  const github = async () => {
    if (!link || (link.paste && !(await copy()))) return;
    window.open(link.url, "_blank", "noopener,noreferrer");
  };
  return (
    <div className="b-sheet get-help" data-testid={`help-${kind}-sheet`}>
      <header className="b-head">
        {link ? (
          <button
            type="button"
            className="icon-button b-back"
            aria-label={REPORT_WORDS.back}
            title={REPORT_WORDS.back}
            data-testid="help-report-back"
            onClick={() => onBack(text)}
          >
            <BackIcon />
          </button>
        ) : (
          <span />
        )}
        <h2 id="help-title" tabIndex={-1}>
          {link ? REPORT_WORDS.title : "AI prompt"}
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
        {link ? (
          <>
            <p className="help-lead" id="help-report-edit">
              {REPORT_WORDS.edit}
            </p>
            <textarea
              ref={editor}
              className="input help-report-text"
              aria-label={REPORT_WORDS.field}
              aria-describedby="help-report-edit"
              value={text}
              spellCheck={false}
              onChange={(event) => {
                setText(event.target.value);
                setCopyState(null);
                setSaid("");
              }}
            />
          </>
        ) : (
          <>
            <p className="help-lead">
              This is exactly what Copy prompt copies; Clawtrate took out the addresses, names, ids
              and credentials it recognised, so read it before you share it.
            </p>
            <pre
              ref={prompt}
              className="help-prompt-text"
              tabIndex={0}
              aria-label="AI prompt"
              data-testid="help-prompt-text"
            >
              {text}
            </pre>
          </>
        )}
        <p
          className="help-status"
          role="status"
          aria-live="polite"
          data-testid={`help-${kind}-status`}
        >
          {said}
        </p>
      </div>
      <footer className={link ? "b-foot help-report-actions" : "b-foot b-actions"}>
        <button
          type="button"
          className="button"
          data-variant="primary"
          data-b-focus
          data-testid={`help-${kind}-copy`}
          aria-label={link ? REPORT_WORDS.copy : "Copy prompt"}
          ref={copyButton}
          onClick={() => void copy()}
        >
          <CopyFace copied={copied && copyState === "copy"}>
            {link ? REPORT_WORDS.copy : "Copy prompt"}
          </CopyFace>
        </button>
        {link ? (
          <>
            <div className="help-report-destination">
              <button
                type="button"
                className="button"
                aria-describedby="help-report-notice"
                onClick={() => void github()}
              >
                {REPORT_WORDS.github}
              </button>
              <p className="help-report-notice" id="help-report-notice">
                {REPORT_WORDS.notice} {link.paste && REPORT_WORDS.paste}
              </p>
            </div>
            <div className="help-report-destination">
              <button
                type="button"
                className="button"
                aria-label={REPORT_WORDS.contact}
                aria-describedby="help-report-private"
                onClick={() => void contact()}
              >
                <CopyFace copied={copied && copyState === "contact"}>
                  {REPORT_WORDS.contact}
                </CopyFace>
              </button>
              <p className="help-report-notice" id="help-report-private">
                {REPORT_WORDS.contactNotice}
              </p>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="button"
            data-testid="help-prompt-back"
            onClick={() => onBack(text)}
          >
            Back
          </button>
        )}
      </footer>
    </div>
  );
}
