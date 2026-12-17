// Get help on a failure itself (#1649, step 2): a message the gateway couldn't run, or a routine
// run that failed. Five checks for that bot, from what the client already holds: whether it has an
// account for its model, whether that account's sign-in is good, whether the account lists the
// model and the bot's tasks may use it, what the last attempt's typed result was, and a routine's
// last outcome. Nothing here asks a provider anything: where only a request to the provider could
// tell, the line says Clawtrate hasn't checked. Each repair is one the app already has, opened for
// the person (`HelpFix`), never done here.

import {
  parseModelRef,
  type AccountsState,
  type BotBinding,
  type GatewayAccount,
} from "./accounts.ts";
import { gatewayWords } from "./diagnostic-words.ts";
import type { HelpCheck, HelpFix } from "./diagnostics.ts";
import { asRecord } from "./mapping.ts";
import type { NotRunKind } from "./not-run.ts";
import type { FailureReason } from "./runs.ts";

/** What Help was opened from: a bot, and the run or routine that failed. */
export type HelpSubject = {
  botId: string;
  /** A message the gateway couldn't run, or a run that failed: its task and run. */
  run?: { key: string; runId: string };
  /** A routine whose run failed, by its id. */
  routine?: string;
  /**
   * A refused attempt at a computer's screen: Help checks for screen control instead of the
   * bot's account, sign-in and model, which the refusal says nothing about. `"node"` when the
   * refusal arrived wrapped from a connected machine, so `node.list` alone can't say yes.
   */
  desktop?: true | "node";
};

/** The failed run as the client holds it, in facts the checks read. */
export type AttemptFacts = {
  state: "running" | "completed" | "failed" | "stopped";
  /** The gateway failed the message before any run of it started. */
  beforeReply: boolean;
  /** Why, as `not-run.ts` reads the gateway's words; null when it isn't a known kind. */
  cause: NotRunKind | null;
  /** The gateway's own classification, from the live end (`RunError.reason`). */
  reason: FailureReason | null;
  /** The gateway ended it at a time limit of its own. */
  timedOut: boolean;
  /** What the gateway said, as it came: scrubbed before it is kept (`gatewayWords`). */
  words: string | null;
};

/** A routine's last run as the client holds it; null when the routine isn't in the list read. */
export type RoutineFacts = {
  status: "ok" | "error" | "skipped" | null;
  error: string | null;
} | null;

export type BotFacts = {
  botId: string;
  accounts: AccountsState;
  /** Null when Help wasn't opened from a run. */
  attempt: AttemptFacts | null;
  /** Undefined when Help wasn't opened from a routine. */
  routine?: RoutineFacts;
};

/**
 * The reason the gateway's fixed sentences give for a failure, where the live end's typed reason
 * isn't held (history keeps only the words), as a scripted provider answering 401, 402 and 429
 * made OpenClaw 2026.10.6 and 2026.11.10 write them, live and in history; a summary of every model
 * failing (`All models failed (N): provider/model: ... (reason)`) carries the reason in brackets
 * at its end (optionally followed by an auth re-authentication hint). A timeout's words weren't
 * measured: its typed reason and the gateway's own time-limit ending say it.
 */
const WORDS: ReadonlyArray<[RegExp, FailureReason]> = [
  [
    /\bAll models failed \(\d+\): [^\r\n]* \((?:auth|auth_permanent)\)(?:\. (?:Re-authenticate with:|Authenticate in Gemini CLI directly,)[^\r\n]*)?\s*$/m,
    "auth",
  ],
  [/\bAll models failed \(\d+\): [^\r\n]* \(billing\)\s*$/m, "billing"],
  [/\bAll models failed \(\d+\): [^\r\n]* \((?:rate_limit|overloaded)\)\s*$/m, "rate-limit"],
  [/\bAll models failed \(\d+\): [^\r\n]* \(timeout\)\s*$/m, "timeout"],
  [/\bCouldn['’]t sign in to the AI service\b/i, "auth"],
  [/\bhas auth issue\b/i, "auth"],
  [/\b(?:returned|reported) a billing (?:error|problem)\b/i, "billing"],
  [/\bRate limit reached\b/i, "rate-limit"],
  [/\bThe AI service needs a short break\b/i, "rate-limit"],
  [/\bRate-limit recovery stopped\b/i, "rate-limit"],
];

/** The reason a gateway's words give, or null when they give none Help knows. */
export function reasonFromWords(text: string | null | undefined): FailureReason | null {
  if (typeof text !== "string") return null;
  for (const [pattern, reason] of WORDS) if (pattern.test(text)) return reason;
  return null;
}

const ACCOUNTS_SOURCE =
  "Your gateway's accounts and this bot's settings, as Clawtrate last read them.";
const RUN_SOURCE =
  "How the gateway ended the last attempt: its own classification where it sent one, else its words.";

const check = (
  id: HelpCheck["id"],
  outcome: HelpCheck["outcome"],
  line: string,
  reason: string,
  source: string,
  fix: HelpFix | null = null,
  words: string | null = null,
): HelpCheck => ({ id, outcome, line, reason, source, words, ...(fix ? { fix } : {}) });

const unread = (id: HelpCheck["id"]) =>
  check(
    id,
    "unknown",
    "Clawtrate couldn't read this bot's accounts.",
    "The read of your gateway's accounts didn't finish. Reading it again may tell.",
    ACCOUNTS_SOURCE,
    "read-again",
  );

const waitingBinding = (id: HelpCheck["id"]) =>
  check(
    id,
    "waiting",
    "Waiting for the gateway to apply a change.",
    "OpenClaw's saved settings aren't applied yet, so Clawtrate can't tell which model this bot runs.",
    ACCOUNTS_SOURCE,
    "read-again",
  );

const bindingOf = (facts: BotFacts): BotBinding | null =>
  facts.accounts.bindings.find((each) => each.botId === facts.botId) ?? null;

/** The provider and model the bot runs on: its own, or the gateway's default. */
function modelOf(facts: BotFacts, binding: BotBinding) {
  if (binding.mode === "waiting") return null;
  if (binding.provider && binding.model)
    return { provider: binding.provider, model: binding.model };
  const ref = parseModelRef(facts.accounts.defaultModel);
  return ref ? { provider: ref.provider, model: ref.model } : null;
}

/** Check 7: whether the bot has an account for its model. */
export function accountCheck(facts: BotFacts): HelpCheck {
  const cause = facts.attempt?.cause ?? null;
  if (cause === "no-account")
    return check(
      "account",
      "problem",
      "Your gateway has no usable account for this model.",
      "The gateway said it found no account it can use for this model's provider.",
      RUN_SOURCE,
      "connect",
    );
  if (facts.accounts.status !== "ready") return unread("account");
  const binding = bindingOf(facts);
  if (!binding) return unread("account");
  if (binding.mode === "waiting") return waitingBinding("account");
  if (cause === "account-missing" || binding.accountMissing)
    return check(
      "account",
      "problem",
      "The account this bot is set to isn't on your gateway.",
      "The bot's model names an account your gateway doesn't have now.",
      ACCOUNTS_SOURCE,
      "account",
    );
  if (cause === "account-other-provider")
    return check(
      "account",
      "problem",
      "The account this bot is set to isn't for its model's provider.",
      "The gateway said the bot's account isn't set up for the provider of its model.",
      RUN_SOURCE,
      "account",
    );
  if (
    binding.mode === "account" &&
    binding.account !== null &&
    facts.accounts.accounts.some((each) => each.id === binding.account)
  )
    return check(
      "account",
      "ok",
      "This bot has an account for its model.",
      "Its model names one of your gateway's accounts, for that model's provider.",
      ACCOUNTS_SOURCE,
    );
  const model = modelOf(facts, binding);
  if (!model)
    return check(
      "account",
      "unknown",
      "Clawtrate couldn't tell which model this bot uses.",
      "Neither the bot nor your gateway's defaults name a model Clawtrate can read.",
      ACCOUNTS_SOURCE,
    );
  const has =
    facts.accounts.accounts.some((each) => each.provider === model.provider) ||
    facts.accounts.keyProviders.some((each) => each.provider === model.provider && each.hasKey);
  return has
    ? check(
        "account",
        "ok",
        "Your gateway has an account for this bot's model.",
        "The gateway chooses among its accounts for the model's provider; it has at least one.",
        ACCOUNTS_SOURCE,
      )
    : check(
        "account",
        "problem",
        "Your gateway has no usable account for this model.",
        "Your gateway has no account for the provider of this bot's model.",
        ACCOUNTS_SOURCE,
        "connect",
      );
}

const isUsableBy = (account: GatewayAccount, botId: string): boolean =>
  account.keptBy === null ||
  account.keptBy === botId ||
  (account.keptStatuses !== undefined && Object.hasOwn(account.keptStatuses, botId));

const statusForBot = (account: GatewayAccount, botId: string): string | null =>
  account.keptStatuses !== undefined && Object.hasOwn(account.keptStatuses, botId)
    ? (account.keptStatuses[botId] ?? null)
    : account.status;

/**
 * The account(s) whose sign-in governs `binding`, from what the gateway reported: the bot's own
 * bound account, the default model's `@account` when it runs on the default, or the model
 * provider's accounts usable by this bot narrowed by an explicit `profileOrder`. As OpenClaw
 * resolves an explicit order, ids missing from the bot's usable accounts are dropped, and an order
 * whose ids are all missing falls back to the stored usable accounts. Null when the gateway's
 * config chooses the provider's credential, which can be a key no stored account holds.
 */
function signInCandidates(facts: BotFacts, binding: BotBinding): GatewayAccount[] | null {
  const usable = (each: GatewayAccount) => isUsableBy(each, facts.botId);
  if (binding.mode === "account" && binding.account !== null) {
    return facts.accounts.accounts.filter((each) => each.id === binding.account && usable(each));
  }
  const defaultRef =
    binding.mode === "default-model" ? parseModelRef(facts.accounts.defaultModel) : null;
  if (defaultRef?.account) {
    return facts.accounts.accounts.filter((each) => each.id === defaultRef.account && usable(each));
  }
  const model = modelOf(facts, binding);
  if (!model) return [];
  const ofProvider = facts.accounts.accounts.filter(
    (each) => each.provider === model.provider && usable(each),
  );
  // `models.providers.<p>.apiKey` outranks every stored account's order.
  if (binding.order?.configured === "provider-config") return null;
  const orderIds = binding.order ? [...new Set(binding.order.ids)] : [];
  if (orderIds.length > 0) {
    const ordered = orderIds
      .map((id) => ofProvider.find((each) => each.id === id))
      .filter((each): each is GatewayAccount => each !== undefined);
    return ordered.length > 0 ? ordered : ofProvider;
  }
  return ofProvider;
}

/** Check 8: whether the gateway confirmed the sign-in, or it needs signing in again. */
export function signInCheck(facts: BotFacts): HelpCheck {
  const attempt = facts.attempt;
  const reason = attempt ? (attempt.reason ?? reasonFromWords(attempt.words)) : null;
  if (reason === "auth")
    return check(
      "sign-in",
      "problem",
      "This account needs you to sign in again.",
      "The provider refused the account's sign-in on the last attempt.",
      RUN_SOURCE,
      "connect",
    );
  if (attempt?.cause === "needs-api-key" || attempt?.cause === "needs-sign-in")
    return check(
      "sign-in",
      "problem",
      "This model needs another kind of account than the one this bot uses.",
      attempt.cause === "needs-api-key"
        ? "The model needs a provider API key, and the bot's account is a sign-in."
        : "The model needs a subscription sign-in, and the bot's account is an API key.",
      RUN_SOURCE,
      "account",
    );
  if (facts.accounts.status !== "ready") return unread("sign-in");
  const binding = bindingOf(facts);
  if (!binding) return unread("sign-in");
  if (binding.mode === "waiting") return waitingBinding("sign-in");
  const accounts = signInCandidates(facts, binding);
  if (accounts === null)
    return check(
      "sign-in",
      "unknown",
      "Clawtrate couldn't tell which account the gateway uses for this bot.",
      "The gateway's configuration sets the key for this bot's provider.",
      ACCOUNTS_SOURCE,
    );
  if (accounts.length === 0)
    return check(
      "sign-in",
      "unknown",
      "Clawtrate couldn't tell which account this bot uses.",
      "No account of your gateway's is the bot's, or one it can use.",
      ACCOUNTS_SOURCE,
    );
  const statuses = accounts.map((each) => statusForBot(each, facts.botId));
  if (statuses.every((status) => status === "expired" || status === "missing"))
    return check(
      "sign-in",
      "problem",
      "This account needs you to sign in again.",
      "The gateway reports the account's sign-in as expired or missing.",
      ACCOUNTS_SOURCE,
      "connect",
    );
  if (statuses.every((status) => status === "expiring"))
    return check(
      "sign-in",
      "note",
      "This account's sign-in expires soon.",
      "The gateway reports the account's sign-in as expiring.",
      ACCOUNTS_SOURCE,
      "connect",
    );
  if (
    statuses.every(
      (status) => status === "expired" || status === "missing" || status === "expiring",
    )
  )
    return check(
      "sign-in",
      "problem",
      "This account needs you to sign in again.",
      "Every account the gateway can pick for this bot has a sign-in that is expired, missing, or expiring.",
      ACCOUNTS_SOURCE,
      "connect",
    );
  if (statuses.every((status) => status === "ok" || status === "static"))
    return check(
      "sign-in",
      "ok",
      "The gateway confirmed the sign-in.",
      "The gateway reports the account's sign-in or key as saved and current.",
      ACCOUNTS_SOURCE,
    );
  const known = ["ok", "static", "expiring", "expired", "missing"];
  if (accounts.length > 1 && statuses.every((status) => status !== null && known.includes(status)))
    return check(
      "sign-in",
      "unknown",
      "Clawtrate couldn't tell which account the gateway uses for this bot.",
      "The gateway chooses among more than one account for this model's provider, and their sign-ins aren't in the same state.",
      ACCOUNTS_SOURCE,
    );
  return check(
    "sign-in",
    "unknown",
    "The gateway hasn't confirmed the sign-in yet.",
    "The gateway didn't report the account's sign-in in a form Clawtrate reads.",
    ACCOUNTS_SOURCE,
  );
}

/** Check 9: whether the account lists the model, and the bot's tasks may use it. */
export function modelCheck(facts: BotFacts): HelpCheck {
  if (facts.attempt?.cause === "model-unknown")
    return check(
      "model",
      "problem",
      "The gateway doesn't know this bot's model.",
      "The gateway said it has no model by that name.",
      RUN_SOURCE,
      "model",
    );
  if (facts.accounts.status !== "ready") return unread("model");
  const binding = bindingOf(facts);
  if (!binding) return unread("model");
  if (binding.mode === "waiting") return waitingBinding("model");
  if (facts.accounts.modelsRefused.some((each) => each.botId === facts.botId))
    return check(
      "model",
      "problem",
      "The gateway doesn't allow this model for this bot's tasks.",
      "The bot's model isn't on the model list that governs its tasks, so a task it starts is refused.",
      ACCOUNTS_SOURCE,
      "model",
    );
  const model = modelOf(facts, binding);
  const listed = model
    ? facts.accounts.models.find(
        (each) => each.provider === model.provider && each.id === model.model,
      )
    : undefined;
  if (listed?.available)
    return check(
      "model",
      "ok",
      "This model is listed for the bot's account.",
      "Your gateway's model list has it, and it is available.",
      ACCOUNTS_SOURCE,
    );
  if (listed)
    return check(
      "model",
      "problem",
      "This model isn't available with this bot's accounts now.",
      "Your gateway's model list has it, but marks it unavailable: none of its provider's accounts can be used for it now, which a refused or resting account also causes.",
      ACCOUNTS_SOURCE,
      "model",
    );
  return check(
    "model",
    "unknown",
    "Clawtrate couldn't find this model in the gateway's list.",
    "The list Clawtrate read doesn't name it, or wasn't read whole.",
    ACCOUNTS_SOURCE,
    "model",
  );
}

export const ATTEMPT_FAILURE_WORDS: Readonly<Record<FailureReason, string>> = {
  auth: "The provider refused the last attempt's sign-in.",
  billing: "The provider refused the last attempt for billing.",
  "rate-limit": "The provider limited the last attempt's requests.",
  timeout: "The last attempt timed out.",
};

/** Check 10: the last attempt's typed result, where the gateway gave one. */
export function attemptCheck(attempt: AttemptFacts, secrets: readonly string[] = []): HelpCheck {
  const words = gatewayWords(attempt.words, secrets);
  const reason = attempt.reason ?? reasonFromWords(attempt.words);
  const said = (outcome: HelpCheck["outcome"], line: string, why: string) =>
    check("attempt", outcome, line, why, RUN_SOURCE, null, words);
  if (attempt.state === "running")
    return said(
      "waiting",
      "The last attempt is still running.",
      "The gateway hasn't ended it yet.",
    );
  if (attempt.state === "completed")
    return said("ok", "The last attempt answered.", "The gateway ended it with a reply.");
  if (reason === "auth")
    return said(
      "problem",
      ATTEMPT_FAILURE_WORDS["auth"],
      "The gateway classified the failure as the account's sign-in being refused.",
    );
  if (reason === "billing")
    return said(
      "problem",
      ATTEMPT_FAILURE_WORDS["billing"],
      "The gateway classified the failure as billing. The account's balance or limits are with the provider; Clawtrate can't see them.",
    );
  if (reason === "rate-limit")
    return said(
      "waiting",
      ATTEMPT_FAILURE_WORDS["rate-limit"],
      "The gateway classified the failure as a rate limit. It usually clears by itself.",
    );
  if (reason === "timeout" || attempt.timedOut)
    return said(
      "problem",
      ATTEMPT_FAILURE_WORDS["timeout"],
      "The gateway ended it at a time limit.",
    );
  if (attempt.state === "stopped")
    return said("note", "The last attempt was stopped.", "It was stopped before it answered.");
  if (
    attempt.beforeReply &&
    attempt.cause !== null &&
    attempt.cause !== "other" &&
    attempt.cause !== "unsaid"
  )
    return said(
      "note",
      "The gateway didn't send the last message to the provider.",
      "It failed the message before any run of it started, for the reason the checks above name.",
    );
  return said(
    "unknown",
    "Clawtrate hasn't checked whether this account can answer.",
    "The gateway didn't say why the last attempt failed in a form Clawtrate reads, and only a request to the provider could tell. Help sends none.",
  );
}

/** Check 16: a routine's last run, as the gateway recorded it. */
export function routineCheck(routine: RoutineFacts, secrets: readonly string[] = []): HelpCheck {
  const source = "The routine's last run as the gateway recorded it.";
  if (routine === null)
    return check(
      "routine",
      "unknown",
      "Clawtrate couldn't read this routine's runs.",
      "The routine isn't in the list Clawtrate read.",
      source,
    );
  if (routine.status === "ok")
    return check(
      "routine",
      "ok",
      "The routine's last run finished.",
      "It ended without an error.",
      source,
    );
  if (routine.status === "skipped")
    return check(
      "routine",
      "note",
      "The routine's last run was skipped.",
      "The gateway didn't run it at its time.",
      source,
      null,
      gatewayWords(routine.error, secrets),
    );
  if (routine.status === null)
    return check(
      "routine",
      "unknown",
      "This routine hasn't run yet.",
      "The gateway records no run of it.",
      source,
    );
  const words = gatewayWords(routine.error, secrets);
  const reason = reasonFromWords(routine.error);
  const line =
    reason === "auth"
      ? "The routine's last run failed: the provider refused the account's sign-in."
      : reason === "billing"
        ? "The routine's last run failed: the provider refused it for billing."
        : reason === "rate-limit"
          ? "The routine's last run failed: the provider limited its requests."
          : reason === "timeout"
            ? "The routine's last run failed: it timed out."
            : words === null
              ? "The routine's last run failed. OpenClaw didn't say why."
              : "The routine's last run failed.";
  return check(
    "routine",
    "problem",
    line,
    words === null
      ? "The gateway recorded the run as failed, with no reason."
      : "The gateway recorded the run as failed, with its own words.",
    source,
    reason === "auth" ? "connect" : null,
    words,
  );
}

/**
 * What the gateway says about seeing and controlling a computer's screen (#1780), each part null
 * when its read failed. As OpenClaw 2026.10.6's `computer` tool chooses (`computer-tool` in its
 * dist): `node.list`'s machines that list both `computer.act` and `screen.snapshot`, connected now
 * or only paired, and the gateway's own provider, `computer.status {probe: false}`.
 */
export type DesktopFacts = {
  nodes: { connected: number; away: number } | null;
  own: { configured: boolean; available: boolean; error: string | null } | null;
  /** True when Help was opened from a machine's wrapped refusal, so `node.list` alone can't say yes. */
  fromNode?: boolean;
};

/** `node.list` and `computer.status` as they settled, read into `DesktopFacts`. */
export function readDesktopFacts(
  nodes: PromiseSettledResult<unknown>,
  status: PromiseSettledResult<unknown>,
): DesktopFacts {
  const rows = nodes.status === "fulfilled" ? asRecord(nodes.value)?.nodes : undefined;
  const able = Array.isArray(rows)
    ? rows.map(asRecord).filter((row) => {
        const commands = Array.isArray(row?.commands) ? row.commands : [];
        return commands.includes("computer.act") && commands.includes("screen.snapshot");
      })
    : null;
  const own = status.status === "fulfilled" ? asRecord(status.value) : null;
  return {
    nodes: able && {
      connected: able.filter((row) => row?.connected === true).length,
      away: able.filter((row) => row?.connected !== true && row?.paired === true).length,
    },
    own: own && {
      configured: own.configured === true,
      available: own.available === true,
      error: typeof own.error === "string" && own.error ? own.error : null,
    },
  };
}

/** Check 17: whether the gateway has something that can see and control a computer's screen. */
export function desktopCheck(facts: DesktopFacts, secrets: readonly string[] = []): HelpCheck {
  const source =
    "Your gateway's list of machines and the state of its own desktop, read when you opened Help or checked again.";
  const said = (outcome: HelpCheck["outcome"], line: string, reason: string, words?: string) =>
    check("desktop", outcome, line, reason, source, null, words ?? null);
  const yes = "Your gateway has something that can see and control a computer's screen.";
  const no = "Your gateway has nothing that can see and control a computer's screen.";
  const unknown =
    "Clawtrate couldn't tell whether your gateway can see and control a computer's screen.";
  const steps = "The Computer tab says how to turn it on.";
  const own = facts.own;
  if (own?.available) return said("ok", yes, "The gateway's own desktop is set up and running.");
  if (own?.configured && own.error)
    return said(
      "problem",
      no,
      `The gateway has a desktop of its own set up, but it couldn't start it. ${steps}`,
      gatewayWords(own.error, secrets) ?? undefined,
    );
  if (own?.configured)
    return said(
      "unknown",
      unknown,
      "The gateway has a desktop of its own set up, but it isn't running now, and only a bot's next use starts it.",
    );
  if (facts.nodes === null || own === null)
    return said(
      "unknown",
      unknown,
      "The gateway didn't answer one of the two reads that would tell.",
    );
  if (facts.nodes.connected > 0)
    return facts.fromNode
      ? said(
          "unknown",
          unknown,
          `A machine connected to your gateway lists screen control, but a machine just refused the call because its screen driver couldn't run. ${steps}`,
        )
      : said("ok", yes, "A machine connected to your gateway offers screen control.");
  return said(
    "problem",
    no,
    facts.nodes.away > 0
      ? `A machine that offers screen control is paired with your gateway, but isn't connected now. ${steps}`
      : `No machine connected to your gateway offers screen control, and the gateway has no desktop of its own set up. ${steps}`,
  );
}

/** The bot's checks, in order: account, sign-in, model, then the attempt and routine Help came from. */
export function botChecks(facts: BotFacts, secrets: readonly string[] = []): HelpCheck[] {
  const checks = [accountCheck(facts), signInCheck(facts), modelCheck(facts)];
  if (facts.attempt) checks.push(attemptCheck(facts.attempt, secrets));
  if (facts.routine !== undefined) checks.push(routineCheck(facts.routine, secrets));
  return checks;
}
