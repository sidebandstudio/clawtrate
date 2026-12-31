// An agent's open requests as the cards a task shows: a question card, or an approval card.
import {
  type ApprovalAction,
  type ApprovalCard,
  type ApprovalDecision,
  type ApprovalStatus,
  fitFileName,
  shownExactly,
  MAX_BOT_MESSAGE_FILES,
  type MessageFile,
  type QuestionCard,
  type QuestionStatus,
} from "@clawtrate/core";
import {
  ALLOW_RUN,
  allowedOf,
  ruledOut,
  type BotRules,
  CHECK_AGAIN,
  type AgentRequest,
  type AskedFile,
  type RequestAction,
  SETTING_CARD,
} from "@clawtrate/engine/wire";

/** A question card's one question: what its answer is sent under. */
export const ANSWER = "answer";

/** A card's id: a request's id is the agent's, unique only within its turn. */
export const cardId = (request: Pick<AgentRequest, "turnId" | "id">): string =>
  `${request.turnId}:${request.id}`;

/** The setting a card asks to change, from its id: its setting's, what it is of, and its own. */
export const settingAsked = (requestId: string): { setting?: string } =>
  requestId.startsWith(SETTING_CARD)
    ? { setting: settingId(requestId.slice(SETTING_CARD.length)) }
    : {};

/** A setting's id, without what it is of: "uses-mac", of "uses-mac:ada". */
export const settingId = (key: string): string => key.split(":", 1)[0]!;

const QUESTION_STATUS: Record<string, QuestionStatus> = {
  open: "pending",
  answered: "answered",
  skipped: "dismissed",
};

/** The option chosen, or the text typed, as the engine stored it. */
export function answerWords(request: AgentRequest): string | null {
  const answer = request.answer as { optionId?: unknown; text?: unknown } | null;
  if (typeof answer?.text === "string") return answer.text;
  const chosen = request.options.find((option) => option.id === answer?.optionId);
  return chosen?.label ?? null;
}

/** Each option chosen, by its label, or the words typed: what an answered card shows. */
function answersGiven(request: AgentRequest): string[] | null {
  const { optionIds } = (request.answer ?? {}) as { optionIds?: unknown };
  if (Array.isArray(optionIds))
    return request.options.filter(({ id }) => optionIds.includes(id)).map(({ label }) => label);
  const words = answerWords(request);
  return words === null ? null : [words];
}

export function questionCard(request: AgentRequest): QuestionCard {
  const answers = request.status === "answered" ? answersGiven(request) : null;
  const several = request.several === true;
  return {
    id: cardId(request),
    runId: request.turnId,
    status: QUESTION_STATUS[request.status] ?? "closed",
    questions: [
      {
        id: ANSWER,
        header: "",
        question: request.prompt,
        options: request.options
          .map((option, index) => ({
            index,
            label: option.label,
            description: option.description ?? null,
            value: option.id,
          }))
          // Declining goes with none of the others: the card's own Dismiss does it.
          .filter(({ value }) => !several || value !== "decline"),
        optionsOmitted: 0,
        multiSelect: several,
        // An approval drawn as a question is answered by its options alone.
        allowsOther: request.kind === "question" && request.optionsOnly !== true,
        ...(request.secret === true && { secret: true }),
      },
    ],
    createdAt: request.createdAt,
    expiresAt: null,
    answers: answers === null ? null : { [ANSWER]: answers },
    submitting: false,
    error: null,
    raw: request,
    ordinary: true,
    sent: null,
    settledBy: [],
    ...(request.delivery !== undefined && { delivery: request.delivery }),
    ...(request.answeredAt !== undefined && { answeredAt: request.answeredAt }),
    ...(request.you !== undefined && { you: request.you }),
    ...(request.canAnswer !== undefined && { canAnswer: request.canAnswer }),
  };
}

/**
 * What each approval option the agents give means on the screen, by the option's id: Codex's
 * (`accept`, `acceptForSession`, `decline`) and its older ones (`approved`, `approved_for_session`,
 * `denied`), Claude Code's (`allow_once`, `always_allow`, `decline`). The engine's options carry an
 * id and a label only, so the id is what tells. Its own `CHECK_AGAIN` goes ahead and allows nothing.
 */
const DECISIONS: Readonly<Record<string, ApprovalDecision>> = {
  accept: "allow-once",
  approved: "allow-once",
  allow_once: "allow-once",
  [CHECK_AGAIN]: "allow-once",
  acceptForSession: "allow-always",
  approved_for_session: "allow-always",
  always_allow: "allow-always",
  decline: "deny",
  denied: "deny",
};
/** "Decline and stop" (Codex's `cancel` and `abort`): it denies, and is never sent for a Deny. */
const STOPS = new Set(["cancel", "abort"]);
const ORDER: readonly ApprovalDecision[] = ["allow-run", "allow-once", "allow-always", "deny"];

const decisionOf = (optionId: string): ApprovalDecision | undefined =>
  Object.hasOwn(DECISIONS, optionId) ? DECISIONS[optionId] : undefined;

/**
 * Whether a request is drawn as an approval card: an approval whose every option is one the table
 * knows and one of which denies. Any other is drawn as a question with the agent's own labels.
 */
export function drawnAs(request: AgentRequest): AgentRequest["kind"] {
  if (
    request.kind === "approval" &&
    (request.action?.computer ||
      request.action?.mail ||
      request.action?.macControl ||
      request.stopAsking)
  )
    return "approval";
  const known = request.options.every(
    (option) => decisionOf(option.id) !== undefined || STOPS.has(option.id),
  );
  const denies = request.options.some((option) => decisionOf(option.id) === "deny");
  return request.kind === "approval" && known && denies ? "approval" : "question";
}

/** The option that turns a bot's Ask before changes off, on the card it asks with. */
const STOP_ASKING = "stop_asking";
/** The option that gives a bot control of its Mac, on the card it asks with. */
const GIVE_CONTROL = "give_control";

/** What a card on which a bot asks for a setting of its own is allowed with; none for any other. */
const settingOption = (request: AgentRequest): string | undefined =>
  request.stopAsking !== undefined
    ? STOP_ASKING
    : request.action?.macControl !== undefined
      ? GIVE_CONTROL
      : undefined;

/**
 * The request's own option for a decision, or undefined when it offers none. "Always allow" is the
 * engine's own answer on an exact action (`RequestAction.exact`): its option is the one that allows
 * once, sent with `always`. Only a request for this Mac's consent offers its own.
 */
export function optionFor(
  request: AgentRequest,
  decision: ApprovalDecision,
  rules?: BotRules,
): string | undefined {
  // An email: Send, or Don't send; never for good.
  if (request.action?.mail !== undefined) {
    const id = decision === "allow-once" ? "send" : decision === "deny" ? "decline" : undefined;
    return request.options.find((option) => option.id === id)?.id;
  }
  // A bot's own setting, as it asks: changed, or kept; there is no "always" of it.
  const setting = settingOption(request);
  if (setting !== undefined) {
    const id = decision === "allow-once" ? setting : decision === "deny" ? "decline" : undefined;
    return request.options.find((option) => option.id === id)?.id;
  }
  // Only the card for this Mac has a yes that lasts for one run.
  if (decision === "allow-run")
    return request.action?.computer === "consent"
      ? request.options.find((option) => option.id === ALLOW_RUN)?.id
      : undefined;
  const engines = decision === "allow-always" && !request.action?.computer;
  // Shared cards, including the phone, never offer a generic Always on Read.
  // The desktop can separately echo a scope that was displayed in full.
  if (engines && request.action?.kind === "tool" && request.action.tool === "Read")
    return undefined;
  if (engines) {
    const allowed = allowedOf(request.action);
    if (!allowed || request.ruleAsked || ruledOut(rules, allowed)) return undefined;
  }
  const wanted = engines ? "allow-once" : decision;
  return request.options.find((option) => decisionOf(option.id) === wanted)?.id;
}

/** An approval the engine answered from the bot's allowed actions: it shows no card. */
export const answeredByStanding = (request: AgentRequest): boolean =>
  (request.answer as { standing?: unknown } | null)?.standing === true;

/** The decision the option chosen made, a "Decline and stop" being a Deny. */
export function chosen(request: AgentRequest): ApprovalDecision | null {
  const answer = request.answer as { optionId?: unknown; always?: unknown } | null;
  const optionId = answer?.optionId;
  if (typeof optionId !== "string") return null;
  if (request.action?.mail !== undefined && optionId === "send") return "allow-once";
  if (optionId === settingOption(request)) return "allow-once";
  if (request.action?.computer === "consent" && optionId === ALLOW_RUN) return "allow-run";
  if (answer?.always === true) return "allow-always";
  return STOPS.has(optionId) ? "deny" : (decisionOf(optionId) ?? null);
}

function approvalStatus(request: AgentRequest): ApprovalStatus {
  if (request.status === "open") return "pending";
  if (request.status === "skipped") return "denied";
  const decision = request.status === "answered" ? chosen(request) : null;
  if (decision === null) return "closed";
  return decision === "deny" ? "denied" : "allowed";
}

/** A file's name with every character it has: one that would not show as its code, a long one cut. */
export const shownFileName = (name: string): string => fitFileName(shownExactly(name));

/**
 * The files a bot sends another bot with a message, as every card lists them. One with an id was
 * sent: `readChatFile` reads it by that id. One without is only its name, and its size once known.
 */
export const sentFilesOf = (files: readonly AskedFile[] | undefined): { files?: MessageFile[] } =>
  files === undefined || files.length === 0
    ? {}
    : {
        files: files.slice(0, MAX_BOT_MESSAGE_FILES).map(({ id, name, type, size }) => ({
          artifactId: id ?? null,
          name: shownFileName(name),
          mimeType: type ?? null,
          sizeBytes: size ?? null,
        })),
      };

/** The type of a bot's interactive page, which runs where it is drawn. */
const PAGE_TYPE = "application/vnd.clawtrate.page";

/**
 * Whether the engine keeps the copies of an email's files: while its card waits, from the Send that
 * answers it, and once the email was sent or may have been.
 */
export function mailCopiesKept({ status, answer, action }: AgentRequest): boolean {
  const state = action?.mail?.state;
  if (state === "sending" || state === "sent" || state === "unconfirmed") return true;
  const send = (answer as { optionId?: unknown } | null)?.optionId === "send";
  return state === "waiting" && (status === "open" || (status === "answered" && send));
}

/**
 * What a request asks to do, as its card shows it. An email's files are listed each by its whole
 * name, never cut, and its size, with its id only while the engine keeps the copy: while the card
 * waits or the email goes, and once it was sent or may have been.
 */
function shownAction(request: AgentRequest, action: RequestAction): ApprovalAction {
  const { mail, ...rest } = action;
  if (mail === undefined) return rest;
  const { files, ...words } = mail;
  const kept = mailCopiesKept(request);
  const shown = files?.map(({ id, name, type, size }) => ({
    artifactId: kept ? id : null,
    name: shownExactly(name),
    // Its type is from its bytes, never one that runs in the card (`interactivePage`).
    mimeType: type === PAGE_TYPE ? "application/octet-stream" : type,
    sizeBytes: size,
  }));
  return { ...rest, mail: { ...words, ...(shown && { files: shown }) } };
}

/** The computer an "Always allow" was given on, when it was another than the engine's own. */
function givenOn({ answer }: AgentRequest): { on?: string } {
  const on = (answer as { on?: unknown } | null)?.on;
  return typeof on === "string" ? { on } : {};
}

export function approvalCard(
  request: AgentRequest,
  botId: string | null,
  rules?: BotRules,
): ApprovalCard {
  const no = request.byOwner === true ? optionFor(request, "deny") : undefined;
  const asked = settingAsked(request.id);
  // An engine from before calls a setting's no "Decline"; every such card says it alike.
  const declineLabel =
    asked.setting === undefined
      ? request.options.find((option) => option.id === no)?.label
      : "Don't allow";
  return {
    id: cardId(request),
    kind: "plugin",
    status: approvalStatus(request),
    decision: request.status === "answered" ? chosen(request) : null,
    reason: null,
    sessionKey: request.taskId,
    agentId: botId,
    runId: request.turnId,
    toolCallId: request.itemId ?? null,
    stepId: null,
    runEnded: false,
    createdAt: request.createdAt,
    expiresAt: null,
    resolvedAt: null,
    resolvedBy: null,
    resolver: null,
    inferred: false,
    outcomeUnknown: false,
    applicationStatus: null,
    allowedDecisions: ORDER.filter((decision) => optionFor(request, decision, rules) !== undefined),
    unavailableDecisions: [],
    parentSessionKey: null,
    relation: null,
    exec: null,
    plugin: {
      title: request.prompt,
      description: null,
      // The whole text the prompt shows only the first words of, opened from the card.
      detail: request.text ?? null,
      ...(request.textCut === true && { detailCut: true }),
      ...sentFilesOf(request.files),
      ...(request.routineTarget && { routineTarget: request.routineTarget }),
      ...(request.toBot !== undefined && { toBot: request.toBot }),
      severity: null,
      pluginId: null,
      toolName: null,
    },
    // A draft is what its card shows; the request is any engine tool's otherwise, with no action.
    ...(request.action?.draft !== undefined
      ? {
          draft: request.action.draft,
          ...(request.action.accessEnded === true && { accessEnded: true as const }),
        }
      : request.action && {
          action: { ...shownAction(request, request.action), ...givenOn(request) },
        }),
    ...(request.ownerOnly === true && { ownerOnly: true }),
    ...(request.accountsClosed === true && { accountsClosed: true }),
    ...(request.byOwner === true && { byOwner: true }),
    ...(request.mailState !== undefined && { mailState: request.mailState }),
    ...(request.ruleAsked === true && { ruleAsked: true }),
    ...asked,
    ...(declineLabel !== undefined && { declineLabel }),
    ...(request.t3Code !== undefined && { t3Code: request.t3Code }),
    ...(request.stopAsking !== undefined && { stopAsking: request.stopAsking }),
    ...(request.you !== undefined && { you: request.you }),
    ...(request.canAnswer !== undefined && { canAnswer: request.canAnswer }),
    systemAgent: null,
    scope: null,
    decisionDigest: "",
    decisionCut: false,
    submitting: false,
    submittingDecision: null,
    attempt: 0,
    inFlight: [],
    unknownAt: null,
    unknownDeny: false,
    readingAt: null,
    sent: [],
    settledBy: [],
    error: null,
    decisionError: null,
    stillOpen: false,
    raw: request,
  };
}
