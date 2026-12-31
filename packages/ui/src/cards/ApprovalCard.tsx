// Approval cards (conversation.md section 12). A safety surface: Deny is
// always there, an allow is offered only when the request offers it, never
// again while a decision's outcome is unknown, and never while the text
// decided on was cut and has not been read whole.

import {
  allowedActionOf,
  decisionRefusal,
  type AllowedAction,
  type ApprovalCard as Approval,
  type ApprovalDecision,
  type Bot,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useCardEnv, useMinuteClock, type CardEnv } from "./context.tsx";
import {
  allowLabel,
  approvalLine,
  approvalView,
  decisionPhase,
  expiryLine,
  whoAllows,
  resolvedView,
  sendableDecisions,
  type ApprovalView,
} from "./model.ts";
import {
  CardFoot,
  ChevronIcon,
  CopyButton,
  Fields,
  useRawDisclosure,
  WarningIcon,
  type RawContent,
} from "./parts.tsx";
import { SaveDraftCardView, DraftLetter } from "./SaveDraftCard.tsx";
import { MacBlockedCard } from "./MacBlockedCard.tsx";
import { macAwayLine, macBlockOf } from "./mac-blocked-words.ts";
import { MAIL_TITLES, mailLineForOthers } from "./mail-words.ts";
import { MailCardView } from "./MailCard.tsx";
import { ConversationSent, MessageFiles } from "./MessageFiles.tsx";
import { settlingRaw } from "./raw.ts";
import { copyWhat } from "./raw-format.ts";
import { allowedOn, atStart, availableMac, engineMachine, machineName } from "../format.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { aboutItsMac, macAllowedLine, macAsk, macScope } from "../needs-you/words.ts";
import { nameOf, unmarkedAllowWords } from "../others-chat-words.ts";
import { wasAllowedLine } from "../bots/rule-words.ts";
import { RoutineSummary } from "../routines/RoutineSummary.tsx";
import { useBridge, useClawtrateSelector, useClawtrateState } from "../bridge.tsx";
import { hasMacLevel, MAC_LEVEL_WORDS } from "../bots/MacLevel.tsx";
import { ADD_RECORDING_APP, OPENING_SETTINGS } from "../recording-settings.ts";
import { allowedFull } from "@clawtrate/engine/ask-words";
import { SettingLinkButton } from "../bots/SettingLink.tsx";
import { requestBotSettings } from "../bots/settings-request.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { refusalWords } from "../live.ts";
import { DecideButton } from "./DecideButton.tsx";
import { cardStands, formChangedByHand, rememberBack } from "./still.ts";

/**
 * A resolved card's fold, kept by the approval's id. The live drawing and the
 * history row are different places in the tree, so the card is re-created
 * when its run settles into history (F-163); without this the reader's open
 * card collapses under them.
 */
const openFolds = new Map<string, boolean>();
const MAX_OPEN_FOLDS = 64;

function rememberFold(id: string, open: boolean): void {
  openFolds.delete(id);
  openFolds.set(id, open);
  while (openFolds.size > MAX_OPEN_FOLDS) openFolds.delete(openFolds.keys().next().value as string);
}

/**
 * The pending card that held focus as it was drawn away, for its settled card drawn in the same
 * commit. On the engine a settled card leaves the end of the conversation for where it arrived
 * (`placeCards`), so a new component draws it (#4165).
 */
let focusLeaving: string | null = null;

/** The list method whose items carry the same record as the requested event. */
const LIST_NAMES: Record<Approval["kind"], string> = {
  exec: "exec.approval.list",
  plugin: "plugin.approval.list",
  "system-agent": "openclaw.approval.list",
};

const EVENT_NAMES: Record<Approval["kind"], string> = {
  exec: "exec.approval.requested",
  plugin: "plugin.approval.requested",
  "system-agent": "openclaw.approval.requested",
};

function approvalRaw(card: Approval, on?: string): RawContent {
  const record = card.raw as Record<string, unknown> | null;
  const label =
    record && typeof record === "object" && "presentation" in record
      ? "The approval snapshot, as the gateway sent it (approval.get)"
      : on === undefined
        ? `The request record, as the gateway sent it (${EVENT_NAMES[card.kind]} or ${LIST_NAMES[card.kind]})`
        : `The request record, as ${on} sent it`;
  const ids = [
    { label: "Approval", value: card.id },
    ...(card.toolCallId ? [{ label: "Tool call", value: card.toolCallId }] : []),
    ...(card.runId ? [{ label: "Run", value: card.runId }] : []),
    ...(card.sessionKey ? [{ label: "Session", value: card.sessionKey }] : []),
  ];
  const notes: string[] = [];
  if (record === null) notes.push("The request was too long for this app to keep as received.");
  const settling = settlingRaw(card.status !== "pending", card.settledBy, card.sent, on);
  notes.push(...settling.notes);
  return {
    state: "loaded",
    events: [
      ...(record === null ? [] : [[label, record] as [string, unknown]]),
      ...settling.events,
    ],
    ids,
    ...(notes.length ? { notes } : {}),
  };
}

/**
 * The whole text of a cut request, read through the engine: each field the
 * request carries, kept apart (`decisionText`), and the digest to allow it with.
 */
type WholeText = { fields: Record<string, string | string[] | null>; digest: string };

/** Labels for the fields `readApprovalText` returns, in the order they are shown. */
const WHOLE_FIELDS: Array<[string, string]> = [
  ["command", "Command"],
  ["commandArgv", "Arguments"],
  ["cwd", "Folder"],
  ["title", "Title"],
  ["description", "Description"],
  ["detail", "Detail"],
];

/** One field of the request, exactly as carried, with a copy button that can fall back to selecting it. */
function ExactBlock({ label, text }: { label: string; text: string }) {
  const code = useRef<HTMLElement>(null);
  return (
    <div className="command-line">
      <code ref={code}>{text}</code>
      <CopyButton what={copyWhat(label)} text={text} selectTarget={() => code.current} />
    </div>
  );
}

/** Arguments one by one, so their boundaries survive. */
function ArgumentList({ args }: { args: string[] }) {
  return (
    <ol className="request-args" aria-label="Arguments">
      {args.map((arg, index) => (
        <li key={index}>
          <code>{arg}</code>
        </li>
      ))}
    </ol>
  );
}

function FullRequest({
  view,
  card,
  whole,
  open,
  onToggle,
}: {
  view: ApprovalView;
  card: Approval;
  whole: WholeText | null;
  open: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const rows = view.rows.filter((row) => !row.list && !(whole && row.label === "Folder"));
  return (
    <details
      className="request-full"
      open={open}
      onToggle={(event) => onToggle?.((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <span className="when-closed">{view.engine ? "Details" : "Show full request"}</span>
        <span className="when-open">{view.engine ? "Hide details" : "Hide full request"}</span>
        <ChevronIcon className="chevron" />
      </summary>
      <div className="request-inset" data-whole={whole ? "true" : undefined}>
        {whole ? (
          WHOLE_FIELDS.map(([key, label]) => {
            const value = whole.fields[key];
            if (value === null || value === undefined || value.length === 0) return null;
            return (
              <div key={key} className="request-field">
                <p className="code-label">{label}</p>
                {Array.isArray(value) ? (
                  <ArgumentList args={value} />
                ) : (
                  <ExactBlock label={label} text={value} />
                )}
              </div>
            );
          })
        ) : (
          <>
            {view.exact && <ExactBlock label={view.exact.label} text={view.exact.text} />}
            {view.argv && (
              <>
                <p className="code-label">Arguments</p>
                <ArgumentList args={view.argv} />
              </>
            )}
          </>
        )}
        {card.decisionCut && !whole && (
          <p className="request-cause">
            This shows the first part of a longer request. Read it whole before allowing it.
          </p>
        )}
        <Fields rows={rows} />
      </div>
    </details>
  );
}

/** What a yes sends, whole and as it will be sent; a long one scrolls inside. */
function SentWhole({ view }: { view: ApprovalView }) {
  if (view.message === null) return null;
  return (
    <article className="mail-letter" aria-label="The message">
      <p className="mail-body">{view.message}</p>
      <Fields rows={view.rows} />
    </article>
  );
}

/** Who may ask the bot again after a no to its Mac card, and where: never this reader where they can't write. */
function askAgain(env: CardEnv, bot: string): string {
  const { scopes, onlyReads } = env.connection;
  if (!env.othersChat && !onlyReads && scopes.includes("operate")) return `ask ${bot} again here`;
  return env.whose
    ? `${nameOf(env.whose)} can ask ${bot} again here, or you can start a new chat`
    : `someone who can write here can ask ${bot} again`;
}

/**
 * How the card for a bot's Mac ended: what was decided, for which bot, on which Mac and for how
 * long. It says "in Clawtrate", as macOS gives its own permissions apart from this one.
 */
function macResult(
  card: Approval,
  machine: string,
  checking: boolean,
  env: CardEnv,
): string | null {
  if (card.action?.computer !== "consent") return null;
  const { macAccess, reinstallFor } = card.action;
  const bot = env.bot?.name ?? "the bot";
  // A yes to a bot on View only is one to looking.
  const use = card.action.macLevel === "view" ? "see" : "use";
  // Allow can precede installation or the final Mac check. Neither has succeeded yet. A restart
  // leaves such a card as it is for good, so the line shows only while its turn can still be
  // running the check.
  if (card.status === "allowed" && macAccess === "checking")
    return checking ? `Getting ${machine} ready…` : null;
  if (reinstallFor !== undefined) {
    if (card.status === "denied") return "Computer use stopped.";
    if (card.status !== "allowed" || macAccess !== "granted") return null;
    // It may have been turned off since: what the bot could do then, never that it still can.
    return `Clawtrate was installed on ${machine} again. ${reinstallFor} could already ${use} it in every task.`;
  }
  if (card.status === "denied")
    return `Access to ${machine} wasn't allowed. To change that, ${askAgain(env, bot)}.`;
  if (card.status !== "allowed") return `${atStart(bot)}'s request to ${use} ${machine} is closed.`;
  return macAllowedLine(card, bot, machine);
}

/** The card with the bot's Mac named as this device knows it (`macAsk`). */
const named = (card: Approval, on: string | undefined): Approval =>
  card.plugin?.title && aboutItsMac(card)
    ? { ...card, plugin: { ...card.plugin, title: macAsk(card.plugin.title, on) } }
    : card;

/**
 * The bot whose card can ask for less: one that would click and type too, on an engine that knows
 * View only, for whoever may change its Mac access. Installing again gives nothing new.
 */
function mayNarrow(card: Approval, env: CardEnv): Bot | undefined {
  const { bot, connection } = env;
  const asksControl = card.action?.computer === "consent" && card.action.macLevel !== "view";
  if (!asksControl || installsAgain(card) || card.you?.answer === false) return undefined;
  return bot && hasMacLevel(bot) && availableMac(connection) !== undefined ? bot : undefined;
}

/** When each choice on the card for a bot's Mac ends, and what a bot on View only is: behind its "i". */
function macChoices(card: Approval, env: CardEnv, machine: string): string[] {
  const bot = env.bot?.name ?? "the bot";
  const always = card.allowedDecisions.includes("allow-always");
  const said: string[] = [];
  if (!always || card.allowedDecisions.includes("allow-run"))
    said.push(`Allow for this run ends when ${bot} is done.`);
  if (always) said.push("Allow for this task and Always allow last until you turn them off.");
  if (card.action?.macLevel === "view")
    said.push(
      `${atStart(bot)} is on View only, so it can’t click or type. ${MAC_LEVEL_WORDS.note(machine)}`,
    );
  return said;
}

/** What "Always allow" let the bot do, with the computer it was given on when that is another. */
function AlwaysAllowed({ name, action }: { name: string; action: AllowedAction }) {
  const computer = useClawtrateSelector(
    ({ workMachines }) => workMachines?.find((each) => each.id === action.on)?.name,
  );
  return <>{wasAllowedLine(name, action, computer)}</>;
}

function ScheduleApproval({ card }: { card: Approval }) {
  const state = useClawtrateState();
  const bot = state.bots.find(({ id }) => id === card.agentId);
  if (!bot || !card.plugin?.routineTarget) return null;
  return (
    <RoutineSummary
      state={state}
      bot={bot}
      newTask={card.plugin.routineTarget === "new-task"}
      taskKey={card.sessionKey ?? undefined}
    />
  );
}

export function ApprovalCardView({ card, domId }: { card: Approval; domId: string }) {
  const env = useCardEnv();
  const run = env.runOf(card.runId);
  const on =
    (card.action?.macControl && availableMac(env.connection)) || engineMachine(env.connection);
  const view = approvalView(named(card, allowedOn(env.connection)), env.bots, env.bot, on);
  const section = useRef<HTMLElement>(null);
  const resolvedLine = useRef<HTMLElement>(null);
  const focusInside = useRef(false);
  const wasPending = useRef(card.status === "pending");
  const raw = useRawDisclosure();
  const details = useRef<HTMLDetailsElement>(null);
  // Re-open what the reader had open, when the card is re-created for its
  // history row. The fold is taken from the DOM as this card unmounts, so a
  // reconciliation that beats the toggle event still keeps the reader's place.
  useLayoutEffect(() => {
    const element = details.current;
    if (openFolds.get(card.id) === true && element && !element.open) element.open = true;
    return () => {
      if (element) rememberFold(card.id, element.open);
    };
  });

  // When the card resolves while focus is inside it, focus moves to the resolved card's line.
  useLayoutEffect(() => {
    const handed = focusLeaving === card.id;
    if (card.status !== "pending" && (handed || (wasPending.current && focusInside.current))) {
      resolvedLine.current?.focus();
    }
    wasPending.current = card.status === "pending";
  }, [card.status, card.id]);
  // Layout cleanups run before the card leaves the page, so focus is still inside it here. The
  // handover lasts only to the end of this commit.
  useLayoutEffect(
    () => () => {
      if (!wasPending.current || !focusInside.current) return;
      focusLeaving = card.id;
      queueMicrotask(() => (focusLeaving = null));
    },
    [card.id],
  );

  const track = {
    onFocus: () => (focusInside.current = true),
    onBlur: (event: React.FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        focusInside.current = false;
      }
    },
  };

  if (card.action?.mail)
    return (
      <MailCardView
        card={card}
        mail={card.action.mail}
        domId={domId}
        track={track}
        resultRef={resolvedLine}
      />
    );

  // An email from someone else's account: how it ended, and that its person was asked.
  if (card.mailState && card.status !== "pending")
    return (
      <section
        className="card request"
        data-kind="approval"
        data-state={card.mailState}
        data-testid="mail-card"
        id={domId}
        aria-labelledby={`${domId}-title`}
        {...track}
      >
        <header className="request-head">
          <h2 className="request-title" id={`${domId}-title`}>
            {MAIL_TITLES[card.mailState]}
          </h2>
        </header>
        <p
          className="request-summary mail-line"
          role="status"
          tabIndex={-1}
          ref={(node) => {
            resolvedLine.current = node;
          }}
        >
          {mailLineForOthers(card.plugin?.title ?? "", card.mailState)}
        </p>
      </section>
    );

  if (card.draft && card.status === "pending")
    return (
      <SaveDraftCardView
        card={card}
        draft={card.draft}
        domId={domId}
        section={section}
        track={track}
      />
    );

  const block = macBlockOf(card.action);
  if (block)
    return (
      <MacBlockedCard
        card={card}
        block={block}
        domId={domId}
        section={section}
        track={track}
        resultRef={resolvedLine}
      />
    );

  if (card.action?.computer) {
    const mac = availableMac(env.connection);
    const remote = !env.connection.scopes.includes("owner") ? mac : undefined;
    const consent = card.action.computer === "consent";
    const install = consent && card.action.installClawtrate === true && mac !== undefined;
    const reinstallFor = card.action.reinstallFor;
    const machine = mac ?? machineName(env.connection);
    const scope = macScope(card.action.macLevel, allowedOn(env.connection));
    if (card.status !== "pending") {
      const checking = env.connected && (run?.state === "running" || run?.state === "waiting");
      const result = macResult(card, machine, checking, env);
      if (!result) return null;
      return (
        <p
          className="request-ended"
          id={domId}
          role="status"
          tabIndex={-1}
          ref={(node) => {
            resolvedLine.current = node;
          }}
        >
          {result}
        </p>
      );
    }
    const asks = consent && reinstallFor === undefined;
    const choices = asks && mac !== undefined && card.you?.answer !== false;
    const about = [
      ...(install && !asks
        ? [`Allowing access also installs Clawtrate on ${mac}. It runs without opening a window.`]
        : []),
      ...(install && asks ? ["Clawtrate runs without opening a window."] : []),
      ...(choices ? macChoices(card, env, machine) : []),
    ];
    const away = remote !== undefined && !env.connected;
    const narrows = mayNarrow(card, env);
    return (
      <section
        className="card request"
        data-kind="approval"
        data-state="pending"
        id={domId}
        ref={section}
        data-testid="approval-card"
        aria-labelledby={`${domId}-title`}
        {...track}
      >
        <header className="request-head">
          <h2 className="request-title mac-title" id={`${domId}-title`}>
            {consent
              ? macAsk(card.plugin?.title ?? "", allowedOn(env.connection))
              : card.plugin?.title}
          </h2>
          {about.length > 0 && (
            <InfoTip
              id={`${domId}-about`}
              about={choices ? "this access" : "installing Clawtrate"}
            />
          )}
        </header>
        {about.length > 0 && <InfoCard id={`${domId}-about`}>{about.join(" ")}</InfoCard>}
        {reinstallFor !== undefined && (
          <p className="request-summary mac-away">
            {reinstallFor} can already {scope}. Allow installs Clawtrate on it again.
          </p>
        )}
        {card.action.computer === "accessibility" && env.bot?.macLevel === "view" && (
          <p className="request-summary">
            {MAC_LEVEL_WORDS.needsAccessibility(env.bot.name, machine)}
          </p>
        )}
        {remote && away ? (
          <p className="request-summary mac-away">{macAwayLine(remote)}</p>
        ) : (
          remote &&
          !consent && (
            <p className="request-summary mac-away">
              Use Screen Sharing if you’re away from {remote}.
            </p>
          )
        )}
        {asks && !away && (
          <>
            <p className="request-summary">{`${scope[0]!.toUpperCase()}${scope.slice(1)}`}</p>
            {install && (
              <p className="request-summary mac-away">Allow installs Clawtrate on {mac}.</p>
            )}
            {narrows && (
              <p className="request-summary mac-away">
                {MAC_LEVEL_WORDS.view} holds for {narrows.name} in every task until you change it.
                It allows nothing by itself: {narrows.name} asks again to see the screen.
              </p>
            )}
          </>
        )}
        {card.you?.answer === false ? (
          <>
            <p className="request-ended">{whoAllows(card, machine)}</p>
            {card.you.decline && installsAgain(card) && (
              <ComputerActions card={card} remote={remote} install={install} stopOnly />
            )}
          </>
        ) : (
          mac && <ComputerActions card={card} remote={remote} install={install} />
        )}
      </section>
    );
  }

  const allowed = card.decision === "allow-always" ? allowedActionOf(card.action) : null;
  if (card.status === "allowed" && view.engine && allowed) {
    const bot = env.bot;
    return (
      <p
        className="request-always"
        data-testid="approval-card"
        data-state="allowed"
        id={domId}
        role="status"
        tabIndex={-1}
        ref={(node) => {
          resolvedLine.current = node;
        }}
      >
        <AlwaysAllowed name={bot?.name ?? "The bot"} action={allowed} />{" "}
        {bot && (
          <button
            type="button"
            className="link-button"
            onClick={() => requestBotSettings(bot.id, "rules")}
          >
            Rules
          </button>
        )}
      </p>
    );
  }

  if (card.status !== "pending") {
    const outcome = resolvedView(card, env.bots, env.bot, run, on);
    const when = card.resolvedAt ?? card.expiresAt;
    return (
      <details
        className="card request"
        data-kind="approval"
        data-state={card.status}
        data-resolved=""
        id={domId}
        data-testid="approval-card"
        ref={details}
        {...track}
      >
        <summary ref={resolvedLine}>
          <span className="tag" data-tone={outcome.tone ?? undefined}>
            {outcome.tag}
          </span>
          <span
            className="request-line"
            data-whole={view.asked === null ? undefined : true}
            title={approvalLine(card, view)}
          >
            {approvalLine(card, view)}
          </span>
          <time className="request-when">
            {when
              ? new Date(when).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
              : ""}
          </time>
          <ChevronIcon className="chevron" />
        </summary>
        <div className="request-resolved-body">
          <p>
            {outcome.sentence}
            {outcome.winner ? ` ${outcome.winner}` : ""}
          </p>
          {outcome.saved && <p>{outcome.saved}</p>}
          <MessageFiles taskKey={env.taskKey} files={card.plugin?.files} sender={null} />
          <ConversationSent toBot={card.plugin?.toBot} />
          <SentWhole view={view} />
          {card.draft && <DraftLetter draft={card.draft} />}
          {!view.saysAll && !view.ownSetting && (
            <FullRequest view={view} card={card} whole={null} open />
          )}
          <CardFoot disclosure={raw} raw={approvalRaw(card, on)} />
        </div>
      </details>
    );
  }

  return (
    <PendingApproval
      card={card}
      view={view}
      domId={domId}
      section={section}
      track={track}
      raw={raw}
    />
  );
}

/** Whether the card asks to install Clawtrate again for a bot that has its Mac: it has a Stop. */
const installsAgain = ({ action }: Approval): boolean =>
  action?.installClawtrate === true && action.reinstallFor !== undefined;

function ComputerActions({
  card,
  remote,
  install,
  stopOnly = false,
}: {
  card: Approval;
  remote: string | undefined;
  install: boolean;
  /** The engine takes this person's no and not their yes: Stop alone (`installsAgain`). */
  stopOnly?: boolean;
}) {
  const env = useCardEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  // A press leaves the buttons focusable: turning one off drops the focus it has, and the card's
  // line then has none to take.
  const off = { disabled: !env.connected, "aria-disabled": busy || undefined };
  const press = async (write: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await write();
      if (card.action?.computer === "recording") setOpened(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const send = (decision: ApprovalDecision) =>
    press(() =>
      env.invoke({
        type: "resolveApproval",
        key: env.taskKey,
        approvalId: card.id,
        ...(install && decision !== "deny" && { installClawtrate: true as const }),
        decision,
        expiresInDays: null,
        shownDigest: null,
      }),
    );
  const consent = card.action?.computer === "consent";
  const narrows = mayNarrow(card, env);
  const reinstall = installsAgain(card);
  // Only a card that offers Always allow can grant access beyond the run (computer.confirm). An
  // engine from before the yes for one run offers none there.
  const always = card.allowedDecisions.includes("allow-always");
  const run = consent && !reinstall && card.allowedDecisions.includes("allow-run");
  const allow = always ? "Allow for this task" : "Allow for this run";
  return (
    <>
      <div className="request-actions">
        {!stopOnly && run && (
          <DecideButton
            data-decision="allow-run"
            type="button"
            className="button"
            data-variant="primary"
            {...off}
            onClick={() => void send("allow-run")}
          >
            Allow for this run
          </DecideButton>
        )}
        {!stopOnly && card.allowedDecisions.includes("allow-once") && (
          <DecideButton
            data-decision="allow-once"
            type="button"
            className="button"
            data-variant={run ? undefined : "primary"}
            {...off}
            onClick={() => void send("allow-once")}
          >
            {reinstall
              ? "Allow"
              : consent
                ? allow
                : remote
                  ? `Open Settings on ${remote}`
                  : "Open System Settings"}
          </DecideButton>
        )}
        {consent && !reinstall && always && (
          <DecideButton
            data-decision="allow-always"
            type="button"
            className="button"
            {...off}
            onClick={() => void send("allow-always")}
          >
            Always allow
          </DecideButton>
        )}
        {consent && card.you?.decline !== false && (
          <DecideButton
            data-decision="deny"
            type="button"
            className="button"
            {...off}
            onClick={() => void send("deny")}
          >
            {reinstall ? "Stop" : "Don't allow"}
          </DecideButton>
        )}
        {narrows && <ViewOnly bot={narrows} off={off} press={press} />}
      </div>
      {card.action?.computer === "recording" && (busy || (opened && !failed)) && (
        <p className="request-summary" role="status">
          {busy ? OPENING_SETTINGS : ADD_RECORDING_APP}
        </p>
      )}
      {failed && (
        <p className="request-ended" role="alert">
          This request couldn't go through.
        </p>
      )}
    </>
  );
}

/**
 * The bot's level in Settings › Computer use, lowered from its card. The engine closes this card and
 * asks again, for the screen alone. Last in the row: on that card nothing stands here, so a double
 * press can't answer it.
 */
function ViewOnly({
  bot,
  off,
  press,
}: {
  bot: Bot;
  off: { disabled: boolean; "aria-disabled": true | undefined };
  press: (write: () => Promise<unknown>) => Promise<void>;
}) {
  const env = useCardEnv();
  const bridge = useBridge();
  const lower = async () => {
    const stamp = await screenStamp(bridge, shownStamp(env.connection));
    await env.invoke({ type: "setBotMacLevel", botId: bot.id, level: "view", stamp });
  };
  return (
    <DecideButton type="button" className="button" {...off} onClick={() => void press(lower)}>
      {MAC_LEVEL_WORDS.view}
    </DecideButton>
  );
}

function PendingApproval({
  card,
  view,
  domId,
  section,
  track,
  raw,
}: {
  card: Approval;
  view: ApprovalView;
  domId: string;
  section: React.RefObject<HTMLElement | null>;
  track: { onFocus: () => void; onBlur: (event: React.FocusEvent) => void };
  raw: ReturnType<typeof useRawDisclosure>;
}) {
  const env = useCardEnv();
  const now = useMinuteClock();
  const [formOpen, setFormOpen] = useState(false);
  const [chosen, setChosen] = useState<ApprovalDecision | null>(null);
  // The field starts from the gateway's default lifetime for the grant, when it sets one.
  const [days, setDays] = useState(() =>
    view.form.defaultDays === null ? "" : String(view.form.defaultDays),
  );
  const [whole, setWhole] = useState<WholeText | null>(null);
  // Allow needs the whole text on screen: read, and its disclosure open.
  // A message to another bot is on screen whole from the start: the card lists all that goes.
  const [fullOpen, setFullOpen] = useState(
    card.plugin?.toBot !== undefined && card.plugin.detail !== null,
  );
  const [reading, setReading] = useState<"idle" | "loading" | "failed">("idle");
  const [checking, setChecking] = useState(false);
  const daysValue = days.trim() === "" ? null : Number(days);
  const daysInvalid =
    daysValue !== null && (!Number.isInteger(daysValue) || daysValue < 1 || daysValue > 3650);

  const alwaysButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  // The form opened or closed by a press gives the keyboard on as it is drawn, never a frame later:
  // a key pressed straight after goes on from there (#531).
  const formPressed = useRef(false);
  useLayoutEffect(() => {
    if (formPressed.current) {
      formPressed.current = false;
      (formOpen ? saveButton : alwaysButton).current?.focus();
    } else if (!formOpen) return;
    if (section.current) formChangedByHand(section.current);
  }, [formOpen, daysInvalid, section]);
  const phase = decisionPhase(card);
  /** Why the engine didn't take the last press. It records none on the card, as a gateway does. */
  const [refused, setRefused] = useState<{ words: string; lost: boolean } | null>(null);
  // The engine takes an allow of such a card from its owner's own app alone: here it only declines.
  const elsewhere = card.ownerOnly === true ? allowedOn(env.connection) : undefined;
  // With several people, or a card for the owner, the engine says whether it takes the yes, and the
  // no, of the person here. One that says nothing takes a card for the owner from them alone.
  const owner = env.connection.scopes.includes("owner");
  const others = !(card.you?.answer ?? (card.byOwner !== true || owner));
  const mayDecline = card.you?.decline !== false;
  // What a bot asks to change is one of its settings: only who may change that may allow it.
  const mayChange = card.action?.macControl
    ? availableMac(env.connection) !== undefined
    : env.connection.canManage;
  const notHere = view.ownSetting && !mayChange ? view.ownSetting.notHere : null;
  // On a device that is nobody's yet, how it comes to allow it is the one line there.
  const unmarked = notHere !== null && env.connection.onlyReads === true;
  const sendable: ReadonlySet<ApprovalDecision> =
    elsewhere || notHere || others
      ? new Set(mayDecline ? ["deny"] : [])
      : sendableDecisions(card, whole !== null && fullOpen, env.connection, view.readScope);
  const name = env.bot?.name ?? "The bot";
  // Without approval access nothing here decides: no button, no shortcut, no command.
  const away = env.connection.engine === true && !env.connected;
  const mayDecide = env.connection.canApprove && !away;
  const readOnly = env.connected && !mayDecide;

  const decide = (decision: ApprovalDecision) => {
    if (!mayDecide) return;
    // The engine's rule: a second decision while one is on its way is only ever a first Deny.
    if (!sendable.has(decision) || decisionRefusal(card, decision) !== null) return;
    setChosen(decision);
    setRefused(null);
    void env
      .invoke({
        type: "resolveApproval",
        key: env.taskKey,
        approvalId: card.id,
        decision,
        ...(decision === "allow-always" && view.readScope && { readScope: view.readScope }),
        expiresInDays: decision === "allow-always" && view.form.days ? daysValue : null,
        shownDigest: decision !== "deny" && whole ? whole.digest : null,
      })
      .catch((error: unknown) => {
        if (env.connection.engine !== true) return;
        const words = refusalWords(error instanceof Error ? error.message : String(error));
        // The desktop app passes only an error's words, so they say that no answer came.
        setRefused({ words, lost: /didn't confirm/.test(words) });
      });
  };

  const readWhole = () => {
    setReading("loading");
    env
      .invoke({ type: "readApprovalText", key: env.taskKey, approvalId: card.id })
      .then((result) => {
        setWhole({ fields: result.text, digest: result.digest });
        // Fetching is not showing: the whole text opens in the card, and Allow follows it.
        setFullOpen(true);
        setReading("idle");
      })
      .catch(() => setReading("failed"));
  };

  const checkAgain = () => {
    setChecking(true);
    void env
      .invoke({ type: "checkApproval", key: env.taskKey, approvalId: card.id })
      .catch(() => undefined)
      .finally(() => setChecking(false));
  };

  const openForm = () => {
    formPressed.current = true;
    setFormOpen(true);
  };
  const closeForm = () => {
    formPressed.current = true;
    setFormOpen(false);
  };

  // ⌘↵ inside the card is Allow once, or Allow and save with the form open. Deny has no shortcut.
  const onKeyDown = (event: KeyboardEvent) => {
    // A key pressed while an input method composes the days is its own: nothing is decided on it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      // A held key decides nothing (#5578): the buttons' own repeats are stopped in held-keys.ts.
      if (event.repeat || phase !== "choose" || !mayDecide) return;
      if (!cardStands(event.currentTarget)) return;
      if (formOpen) {
        if (!daysInvalid) decide("allow-always");
      } else if (view.once) decide("allow-once");
      return;
    }
    if (event.key === "Escape" && formOpen && phase !== "sending") {
      event.stopPropagation();
      closeForm();
    }
  };

  const sending = phase === "sending";
  const denySending = card.inFlight.some((each) => each.decision === "deny");
  const denyButton = (
    <DecideButton
      type="button"
      className="button"
      data-size="sm"
      data-decision="deny"
      disabled={away}
      aria-disabled={decisionRefusal(card, "deny") !== null || undefined}
      onClick={() => decide("deny")}
    >
      {denySending ? "Sending…" : (card.declineLabel ?? (view.engine ? "Don't allow" : "Deny"))}
    </DecideButton>
  );

  // The bridge passes only words. An older engine adds a direction after the refusal.
  const full = allowedFull(name);
  const rulesBot =
    chosen === "allow-always" &&
    env.connected &&
    env.connection.canManage &&
    !env.connection.onlyReads &&
    (refused?.words === full || refused?.words === `${full} Remove one in Rules first.`)
      ? env.bot
      : null;
  /** The line where the form's sentence, or the decision's outcome, goes. */
  const outcomeLine = (sentence: ReactNode): ReactNode =>
    sending ? (
      <p className="standing-outcome" aria-busy="true">
        Sending your decision…
      </p>
    ) : phase === "refused" ? (
      <div className="standing-error" role="alert">
        <b>The gateway refused this decision.</b> {card.error}
        {card.stillOpen ? " The request is still open." : ""}
      </div>
    ) : refused !== null ? (
      <div className="standing-error" role="alert">
        {refused.lost ? (
          <>
            <b>The engine didn't confirm your decision.</b> It may or may not have been applied.
          </>
        ) : (
          <>
            <b>Couldn't send your decision.</b> {rulesBot ? full : refused.words}
            {rulesBot && (
              <>
                {" "}
                <button
                  type="button"
                  className="link-button"
                  onClick={() => requestBotSettings(rulesBot.id, "rules")}
                >
                  Rules
                </button>
              </>
            )}
          </>
        )}
      </div>
    ) : phase === "unknown" ? (
      <div className="standing-note" role="status">
        <WarningIcon />
        <span>
          <b>No answer from the gateway says what happened.</b> Your decision may or may not have
          been applied.
        </span>
      </div>
    ) : (
      sentence
    );

  // A refused decision this view sent can be tried again; one refused before this view
  // was opened leaves the ordinary choices beside the refusal.
  const retrying =
    phase === "refused" && chosen !== null && chosen !== "deny" && sendable.has(chosen);
  /** The buttons for a decision that failed: try again, or check. */
  const afterFailure =
    phase === "unknown" ? (
      <button
        type="button"
        className="button"
        data-variant="primary"
        disabled={away || checking}
        onClick={checkAgain}
      >
        {checking ? "Checking…" : "Check again"}
      </button>
    ) : retrying && chosen ? (
      <>
        <DecideButton
          type="button"
          className="button"
          data-variant="primary"
          disabled={away}
          onClick={() => decide(chosen)}
        >
          Try again
        </DecideButton>
        {chosen === "allow-always" && sendable.has("allow-once") && (
          <DecideButton
            type="button"
            className="button"
            disabled={away}
            onClick={() => decide("allow-once")}
          >
            Allow once instead
          </DecideButton>
        )}
      </>
    ) : null;

  const externalDisk = card.action?.readScope === "once" && card.action.externalDisk;
  const allowOnce = view.once && sendable.has("allow-once") && (
    <DecideButton
      type="button"
      className="button"
      data-variant="primary"
      data-decision="allow-once"
      disabled={away}
      aria-disabled={sending || undefined}
      onClick={() => decide("allow-once")}
    >
      {sending && chosen === "allow-once"
        ? "Sending…"
        : externalDisk
          ? "Allow once"
          : allowLabel({ always: sendable.has("allow-always") })}
    </DecideButton>
  );
  const alwaysAllow = view.always && sendable.has("allow-always") && !sending && (
    <DecideButton
      ref={alwaysButton}
      type="button"
      className="button"
      aria-expanded={view.engine ? undefined : formOpen}
      data-decision="allow-always"
      data-read={view.readScope?.kind}
      disabled={away}
      aria-disabled={sending || undefined}
      onClick={() => !sending && (view.engine ? decide("allow-always") : openForm())}
    >
      {view.alwaysAny ?? (view.engine ? "Always allow" : "Always allow…")}
    </DecideButton>
  );

  const failureOrSending = phase !== "choose" || refused !== null;
  const failed = phase === "unknown" || retrying;
  const formShown = formOpen && view.always;
  // An agent's own reason has no line breaks, and is said to be the bot's: any others are the engine's.
  const reasons = view.reason?.split("\n").map((line, at) => (
    <p className="request-reason" data-leads={view.asked?.command || undefined} key={at}>
      {view.reasonLabel && `${view.reasonLabel}: `}
      {line}
    </p>
  ));

  return (
    <section
      ref={section}
      className="card request"
      data-kind="approval"
      data-state="pending"
      data-pending="true"
      data-cut={(card.decisionCut && !(whole && fullOpen)) || undefined}
      id={domId}
      tabIndex={-1}
      role="region"
      aria-label={`${view.title}${view.title.endsWith("?") ? " Needs your answer." : `${view.title.endsWith(".") ? "" : "."} Needs approval.`}`}
      data-testid="approval-card"
      onKeyDown={onKeyDown}
      {...track}
    >
      <header className="request-head">
        <h2 className="request-title">{view.title}</h2>
        {/* The title says it already; the call is behind Details, but for what stands below. */}
        {!view.engine && (
          <span className="tag" data-tone="warn">
            Needs approval
          </span>
        )}
      </header>
      {!view.engine && (
        <p className="request-summary">
          {view.summary.lead}
          {view.summary.code && (
            <code className="request-code" title={view.summary.codeFull ?? undefined}>
              {view.summary.code}
            </code>
          )}
          {view.summary.middle}
          {view.summary.machine && <b>{view.summary.machine}</b>}
          {view.summary.code && view.summary.lead ? "." : ""}
        </p>
      )}
      {/* What a command is for comes before it: the reason says it to who doesn't read code. */}
      {view.asked?.command && reasons}
      {/* Text alone: nothing here opens it. */}
      {view.asked && (
        <p className="request-asked" data-address={view.asked.address || undefined}>
          <code>
            {view.asked.command ? (
              <span className="request-command">{view.asked.text}</span>
            ) : (
              view.asked.text
            )}
          </code>
        </p>
      )}
      {card.plugin?.routineTarget && <ScheduleApproval card={card} />}
      <MessageFiles taskKey={env.taskKey} files={card.plugin?.files} sender={null} />
      <ConversationSent toBot={card.plugin?.toBot} />
      {!view.asked?.command && reasons}
      {card.stopAsking &&
        card.agentId &&
        env.connected &&
        mayChange &&
        !env.connection.onlyReads &&
        env.connection.gatewayId && (
          <SettingLinkButton
            link={{ engine: env.connection.gatewayId, botId: card.agentId, part: "ask-first" }}
          />
        )}
      {externalDisk && (
        <p className="request-reason">
          On an external disk, {env.bot?.name ?? "the bot"} asks each time.
        </p>
      )}
      {view.ruleLine && <p className="request-reason">{view.ruleLine}</p>}
      {view.askerLine && <p className="request-asker">{view.askerLine}</p>}
      {view.warnings.length > 0 && (
        <ul className="request-warnings">
          {view.warnings.map((warning) => (
            <li key={warning}>
              <WarningIcon />
              {warning}
            </li>
          ))}
        </ul>
      )}
      {card.runEnded && (
        <p className="request-ended">
          {name}'s run has ended. This request is still open, and you can still answer it.
        </p>
      )}
      <SentWhole view={view} />
      {!view.saysAll && !view.ownSetting && (
        <FullRequest view={view} card={card} whole={whole} open={fullOpen} onToggle={setFullOpen} />
      )}
      {readOnly ? (
        <p className="request-ended">
          You can read this request but not answer it from this device.
        </p>
      ) : (
        <>
          {card.decisionCut && !whole && (
            <div className="standing-note" role="note">
              <WarningIcon />
              <span>
                <b>This request is longer than this app keeps.</b>{" "}
                {reading === "failed"
                  ? "Couldn't read it whole. Only Deny is offered until it is read."
                  : "Only Deny is offered until you read it whole."}{" "}
                <button
                  type="button"
                  className="unfold"
                  aria-expanded={false}
                  disabled={away || reading === "loading"}
                  onClick={readWhole}
                >
                  {reading === "loading" ? "Reading…" : "Read the whole request"}
                  <ChevronIcon className="unfold-chevron" />
                </button>
              </span>
            </div>
          )}
          {elsewhere && !unmarked && (
            <p className="request-ended">This can only be allowed in Clawtrate on {elsewhere}.</p>
          )}
          {notHere && (
            <p className="request-ended">
              {unmarked ? unmarkedAllowWords(env.connection) : notHere}
            </p>
          )}
          {others && !elsewhere && !notHere && (
            <p className="request-ended">
              {whoAllows(card, allowedOn(env.connection) ?? machineName(env.connection))}
            </p>
          )}
          {view.ends && <p className="request-foot">{view.ends}</p>}
          {!formShown && (
            <>
              {failureOrSending && outcomeLine(null)}
              <div className="request-actions" data-row="main">
                {failed ? afterFailure : allowOnce}
                {!failed && alwaysAllow}
                <span className="spacer" />
                {mayDecline && denyButton}
              </div>
            </>
          )}
          {formShown && (
            <div className="standing" role="group" aria-label="Always allow">
              <dl className="standing-grid">
                {view.form.rows.map((row) => (
                  <div key={row.label} className="standing-row">
                    <dt>{row.label}</dt>
                    <dd>
                      {row.list ? (
                        <ArgumentList args={row.list} />
                      ) : row.mono ? (
                        <code className="tool-name">{row.value}</code>
                      ) : (
                        row.value
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {outcomeLine(<p className="standing-outcome">{view.form.sentence}</p>)}
              {view.form.days && phase === "choose" && (
                <>
                  <label className="days">
                    Lasts
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      step={1}
                      inputMode="numeric"
                      placeholder="default"
                      aria-label="Number of days"
                      aria-invalid={daysInvalid}
                      aria-describedby={daysInvalid ? `${domId}-days` : undefined}
                      value={days}
                      onChange={(event) => setDays(event.target.value)}
                    />
                    days
                  </label>
                  {daysInvalid && (
                    <p className="days-error" id={`${domId}-days`}>
                      Between 1 and 3650 days.
                    </p>
                  )}
                </>
              )}
              <div className="request-actions">
                {failed ? (
                  afterFailure
                ) : (
                  <DecideButton
                    ref={saveButton}
                    type="button"
                    className="button"
                    data-variant="primary"
                    disabled={away || daysInvalid}
                    aria-disabled={sending || undefined}
                    onClick={() => decide("allow-always")}
                  >
                    {sending && chosen === "allow-always" ? "Sending…" : "Allow and save"}
                  </DecideButton>
                )}
                {phase !== "unknown" && (
                  <button
                    type="button"
                    className="button"
                    data-variant="quiet"
                    aria-disabled={sending || undefined}
                    onClick={(event) => {
                      if (sending) return;
                      if (event.detail > 0) rememberBack(event.currentTarget);
                      closeForm();
                    }}
                  >
                    Back
                  </button>
                )}
                <span className="spacer" />
                {denyButton}
              </div>
            </div>
          )}
        </>
      )}
      {expiryLine(card, now) && <p className="request-foot">{expiryLine(card, now)}</p>}
      <CardFoot disclosure={raw} raw={approvalRaw(card, engineMachine(env.connection))} />
    </section>
  );
}
