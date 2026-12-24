// Provider accounts per bot (docs/design/bots.md, sections 4 to 11 and 20):
// the gateway's accounts as each bot sees them, the sign-ins the gateway can
// start, each bot's binding and the evidence for a lock, and the writes that
// create a bot on an account or change it.
//
// Nothing here receives, keeps or logs a provider's credential. Two things the
// person types pass through on their way to the gateway and are kept nowhere:
// a one-time code pasted into a sign-in, and an API key. They are arguments of
// one request each; no field of the state, no collection and no error message
// holds them.

import { MAX_CUT_PATHS } from "./bounds.ts";
import { openClawAtLeast } from "./gateway-version.ts";
import type { FoundAccounts } from "./found-accounts.ts";
import { type FastMode } from "./fast-mode.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import type { ClawtrateState, EngineAgent, ReadStamp } from "./types.ts";

// Bounds --------------------------------------------------------------------------

/** Accounts listed across every bot's view. */
export const MAX_ACCOUNTS = 64;
/** Sign-in methods the gateway can start. */
export const MAX_SIGNIN_METHODS = 32;
/** Providers that take an API key. */
export const MAX_KEY_PROVIDERS = 64;
/** Models in the gateway's catalogue. */
export const MAX_CATALOG_MODELS = 128;
/**
 * Models of one provider in its full list (`view: "all"`), as kept. The gateway
 * sends the whole list in one answer, with no pages; a longer list is kept to
 * this many and says how many it had (`ModelList.total`).
 */
export const MAX_PROVIDER_MODELS = 1024;
/** Effort levels per model. */
export const MAX_EFFORT_LEVELS = 12;
/** Accounts a stored order lists, as kept. */
export const MAX_ORDER_IDS = 16;
/** Fallback models a bot's model lists, as kept. */
export const MAX_FALLBACKS = 16;
/** A gateway frame can carry more backups than the editor can edit. Keep the list whole. */
export const MAX_DEFAULT_BACKUPS_JSON = 26_214_400;
/** Bots whose lock a sign-in re-checks. */
export const MAX_LOCK_CHECKS = 32;
/** A label: trimmed, 1 to 32 characters (bots.md section 22). */
export const MAX_LABEL_CHARS = 32;

// Types ---------------------------------------------------------------------------

/** How an account was made, as far as Clawtrate knows: only from a sign-in it started. */
export type AccountKind = "subscription" | "key" | "gateway";

export type GatewayAccount = {
  /** The profile id on the gateway, `<provider>:<name>`. */
  id: string;
  provider: string;
  /** The gateway's display name for it; sent to admin connections only. */
  label: string | null;
  /** The storage type: `oauth`, `token` or `api_key`. Not how it is billed. */
  type: string | null;
  /**
   * `ok`, `expiring`, `expired`, `missing` or `static`; on the engine also `not-found`, its
   * agent's program not on the computer, where `missing` is signed out, `unchecked`, no look at it
   * finished, and `unknown`, its program there with nothing to say whether it is signed in.
   */
  status: string | null;
  expiresAt: number | null;
  kind: AccountKind;
  /**
   * How Clawtrate made it: a key typed into Clawtrate ("typed"), a sign-in it
   * started ("sign-in"), or not known (null: an account added on the
   * gateway, or a key whose record doesn't say where it was entered).
   */
  made: "typed" | "sign-in" | null;
  /**
   * The bot whose own store keeps it, when no bot's refreshed view lists it
   * as inherited; null when it is in the shared store, which every bot sees.
   */
  keptBy: string | null;
  /**
   * Per-bot status for each bot whose own store keeps a saved copy of this id,
   * present when more than one bot keeps its own copy or a bot's own saved copy
   * reports a different status from the shared row.
   */
  keptStatuses?: Record<string, string | null>;
  logoutSupported: boolean;
  /** The row's title, where the host names the account itself; else its provider and label. */
  title?: string;
  /** The row's grey line, with `title`; else its kind and who uses it. */
  detail?: string;
  /** On the engine: the plan's short name as its agent reports it ("max", "plus"), when it does. */
  plan?: string;
  /** On the engine, for one a person can rename: the longest name the engine takes. */
  nameMax?: number;
  /** On the engine, on the one subscription of its agent that new bots start on. */
  startsHere?: true;
  /** On the engine, on one whose folder has moved or changed until the person confirms it. */
  homeChanged?: true;
  /** On the engine, while a turn on it last stopped on its usage limit: when that resets, if said. */
  out?: { until: number | null };
  /**
   * On the engine, a named one's own sign-in, as its program's last finished look of its own folder
   * found it: `unchecked` until one has finished. Absent on an agent's own, whose `status` is its
   * agent's, and from an engine that doesn't say.
   */
  ownSignIn?: "ready" | "not-signed-in" | "not-found" | "unchecked" | "unknown";
  /** With `ownSignIn` `not-signed-in`: its program couldn't be reached, so it isn't confirmed. */
  ownSignedOutBecause?: "unreachable";
  /** With `ownSignIn`: one added in Clawtrate that the engine knows was never signed in. */
  neverSignedIn?: true;
  /**
   * On the engine, a named one's own sign-in that the engine started, as an agent's row has its
   * agent's: while its program runs; how the last one ended, absent before one has; and that
   * one's own mark, absent from an engine that gives none (#4119).
   */
  ownSigningIn?: true;
  ownLastSignIn?: NonNullable<EngineAgent["lastSignIn"]>;
  ownLastSignInId?: string;
  /** On the engine, the engine's own id of the subscription, as a run names the one it ran on. */
  subscription?: string;
};

/**
 * On the engine, what became of a removed subscription's folder: removed (`deleted`), nothing at
 * its path (`gone`), left whole (`kept`, or `given`, the person's own), not checked (`unchecked`),
 * or not known yet (`unknown`). `home` is where it is on the engine's computer.
 */
export type FolderRemoval = {
  outcome: "deleted" | "gone" | "kept" | "given" | "unchecked" | "unknown";
  home?: string;
};

/** What the person does in a sign-in, predicted from the method; the steps decide. */
/**
 * `token`: a Claude plan's setup token, pasted into the steps screen and sent to the gateway's
 * setup sign-in (`openclaw.setup.auth.start`, #932).
 */
export type SignInFlow = "code" | "paste" | "host" | "domain" | "key" | "token";

export type SignInMethod = {
  /** The `authChoice` to pass: `<pluginId>/<choiceId>`. */
  id: string;
  provider: string;
  /** The gateway's own name for the method's provider (`groupLabel`), when it sends one. */
  providerLabel: string | null;
  label: string;
  hint: string | null;
  /** The gateway's kind: `device-code`, `oauth` or `secret`. */
  kind: string;
  flow: SignInFlow;
  /** What `SIGN_IN_BILLING` says of it: a plan, billed per token, or nothing known. */
  billing: SignInBilling;
};

/** What the app knows of how a sign-in is paid for: a plan, per token, or (null) nothing. */
export type SignInBilling = "plan" | "per-token" | null;

/**
 * The gateway's sign-ins whose billing the app knows, each by its exact id with the providers the
 * gateway lists it under, and each only where OpenClaw's own text or the provider's own public
 * page says so. `plan`: signing in this way never charges per token unless extra usage is on with
 * the provider, turned on by the person or by the team or organisation that pays for their seat.
 * `per-token`: the sign-in saves a key billed per token. `team`: a plan whose team or organisation
 * seat starts with paid usage past its allowance on, which the app can't tell at sign-in: its
 * sign-in screen says so. The plans' order here is the order their tiles are drawn in. A typed key
 * is never here; any sign-in not here, one the app doesn't know included, is neither.
 */
export const SIGN_IN_BILLING: ReadonlyMap<
  string,
  { providers: readonly string[]; billing: "plan" | "per-token"; team?: true }
> = new Map<string, { providers: readonly string[]; billing: "plan" | "per-token"; team?: true }>([
  // "Sign in with Codex auth for ChatGPT/Codex subscription use" (OpenClaw, providers/openai.md).
  ["openai/openai", { providers: ["openai"], billing: "plan" }],
  ["openai/openai-device-code", { providers: ["openai"], billing: "plan" }],
  ["openai/openai-token-sharing", { providers: ["openai"], billing: "plan" }],
  // "on your Google AI Ultra plan at no extra cost" (providers/google.md, 2026.12.1 on).
  ["google/google-ai-ultra", { providers: ["google"], billing: "plan" }],
  // A monthly allowance; extra usage only on a budget the person sets (GitHub's Copilot billing
  // for individuals). For an organisation or enterprise, paid usage past the allowance starts on
  // and the organisation pays (GitHub's billing for organisations and enterprises). The app can't
  // tell a team seat from a personal plan at sign-in, so both stay plans.
  ["github-copilot/github-copilot", { providers: ["github-copilot"], billing: "plan", team: true }],
  [
    "github-copilot/github-copilot-enterprise",
    { providers: ["github-copilot"], billing: "plan", team: true },
  ],
  // "Grok OAuth with an eligible SuperGrok or X Premium subscription" (providers/xai.md).
  ["xai/xai-oauth", { providers: ["xai"], billing: "plan" }],
  // "MiniMax Coding Plan via OAuth, no API key required" (providers/minimax.md).
  ["minimax/minimax-global-oauth", { providers: ["minimax-portal"], billing: "plan" }],
  ["minimax/minimax-cn-oauth", { providers: ["minimax-portal"], billing: "plan" }],
  // "OpenCode Go is a separate paid subscription" (providers/opencode-go.md). A Teams plan starts
  // with Extra Usage on (opencode.ai, Go's usage beyond limits); a team seat can't be told from a
  // personal plan at sign-in, so it stays a plan.
  ["opencode-go/opencode-go-console", { providers: ["opencode-go"], billing: "plan", team: true }],
  // It "exchanges the code for an OpenRouter API key" (providers/openrouter.md), and OpenRouter
  // bills a key's use per token (openrouter.ai/pricing).
  ["openrouter/openrouter-oauth", { providers: ["openrouter"], billing: "per-token" }],
]);

/** What `SIGN_IN_BILLING` says of the gateway's sign-in `id` for `provider`, exactly. */
export function signInBilling(provider: string, id: string): SignInBilling {
  const known = SIGN_IN_BILLING.get(id);
  return known?.providers.includes(provider) ? known.billing : null;
}

/**
 * Whether `SIGN_IN_BILLING` says the gateway's sign-in `id` for `provider`, exactly, is a plan whose
 * team or organisation may be billed past its allowance.
 */
export function signInTeamBilled(provider: string, id: string): boolean {
  const known = SIGN_IN_BILLING.get(id);
  return known?.team === true && known.providers.includes(provider);
}

/** A listed sign-in's place in `SIGN_IN_BILLING`: the order the plans' tiles are drawn in. */
export const signInRank = (id: string): number => {
  const at = [...SIGN_IN_BILLING.keys()].indexOf(id);
  return at < 0 ? Infinity : at;
};

export type KeyProvider = {
  provider: string;
  /** The gateway already has a key for it: a new one replaces it. */
  hasKey: boolean;
  /** A sign-in method of kind `secret` that takes the key, when the gateway offers one. */
  method: string | null;
};

export type CatalogModel = {
  /** The alias projected by the gateway's catalog. */
  alias?: string;
  provider: string;
  id: string;
  name: string | null;
  available: boolean;
  levels: string[];
  defaultLevel: string | null;
  /** `supportsFastMode`: false where fast mode is confirmed to do nothing; absent for unknown. */
  supportsFast?: boolean;
  /** On the engine, its agent's default: the name of the model the agent marks as its default. */
  today?: string;
};

/**
 * One provider's full list (`models.list {view: "all", provider}`), the answer to one
 * "View more" (bots.md section 9). It is given to the screen that asked and kept nowhere.
 */
export type ModelList =
  | {
      status: "ready";
      /**
       * Up to `MAX_PROVIDER_MODELS`, in the gateway's order but with the ones the picker
       * doesn't have first, so a list cut short keeps the rows the menu adds; only what the
       * menu uses of each.
       */
      models: ListedModel[];
      /** How many the gateway listed, which can be more than are given. */
      total: number;
      /**
       * The gateway answered while still finding this provider's models
       * (`pendingProviders`) or after a refresh that failed (`refreshFailed`).
       */
      partial: boolean;
    }
  /** `unsupported`: the gateway refused `view: "all"`. */
  | { status: "unsupported" | "error"; error: string };

/** The most new, or gone, models a refresh names; the rest are counted. */
export const MAX_REFRESH_NAMES = 5;
/** The longest model id a refresh names, cleaned to one line. */
export const MAX_REFRESH_NAME_CHARS = 64;

export type RefreshOutcome = "ready" | "auth-rejected" | "unavailable" | null;

/**
 * What one Refresh of a provider's models found (`models.list {agentId, provider, refresh:
 * true}`): the picker's rows for the provider before and after, compared, and what the gateway
 * said of the provider. Given to the screen that asked and kept nowhere; the rows themselves go
 * into the state's `models`.
 */
export type ModelRefresh =
  | {
      status: "done";
      provider: string;
      /** The first `MAX_REFRESH_NAMES` models the menu lists now and didn't before, cleaned. */
      added: string[];
      addedCount: number;
      /** The first `MAX_REFRESH_NAMES` it listed before and doesn't now, cleaned. */
      removed: string[];
      removedCount: number;
      /**
       * Every model the menu showed at the press that the gateway no longer lists, as its ids: at
       * most the menu's bound. Not a model a cut pushed out of the menu while the gateway still
       * lists it.
       */
      removedIds: string[];
      /**
       * What the gateway reported for the provider (`providerOutcomes`): asked again and answered
       * (`ready`), asked and refused the account (`auth-rejected`), asked and failed or timed out
       * (`unavailable`), or not asked again (null): its list is the one the gateway already had.
       */
      outcome: RefreshOutcome;
      /**
       * Every model the gateway lists for the provider is one its config declares
       * (`models.providers`): the config's list is the whole list.
       */
      configured: boolean;
      /**
       * The gateway checks OpenClaw's model list online every 6 hours (`models.catalogRefresh`);
       * null when its config couldn't be read.
       */
      hostedList: boolean | null;
      /**
       * The menu showed the provider cut at its bound before: how many models the gateway listed
       * then and lists now. Nothing is named new then, since the cut hid some.
       */
      counts: { before: number; now: number } | null;
      /**
       * The menu showed the provider whole before, and this refresh left some of its models out at
       * the bound: how many the menu shows of the ones the gateway lists now.
       */
      cut: { shown: number; now: number } | null;
      /** The gateway answered while still finding the provider's models (`pendingProviders`). */
      partial: boolean;
      /** The gateway's refresh of its catalogue failed (`refreshFailed`): try again. */
      failed: boolean;
    }
  | { status: "error"; error: string };

/**
 * The models the gateway's config lets a bot use, as the Model menu needs it: null when nothing
 * limits them. The bot's own `modelPolicy.allow`, else `agents.defaults.modelPolicy.allow`, else
 * the old `agents.defaults.models` while the config is unmigrated. The gateway lists, and lets a
 * task switch to, only what it names; with no wildcard in it, a bot's own model and the default
 * can still be others, and with one they run on the first model it allows
 * (docs/research/model-catalog.md, section 8). `whole` is the providers a `<provider>/*` entry
 * leaves whole, which both versions read alike. Whether any entry is a wildcard depends on the
 * version: `wildcards` as 2026.10.6 reads them (`<provider>/…/*`), `prefixWildcards` as
 * 2026.11.10 does, which also reads a prefix (`openai/gpt-*`) and so finds every one 2026.10.6
 * finds.
 */
export type ModelAllowlist = { whole: string[]; wildcards: boolean; prefixWildcards: boolean };

/** The longest model id Clawtrate sends. */
export const MAX_MODEL_ID_CHARS = 512;
/** The longest model reference Put back offers, in JSON characters as the state bounds it. */
export const MAX_PUT_BACK_MODEL_CHARS = 512;

/**
 * Why a model id can't be sent, or null when it can: one rule for the field that takes a typed
 * id and for the bridge that carries every model id to the gateway.
 */
export function modelIdProblem(
  id: string,
): "empty" | "long" | "space" | "control" | "pattern" | null {
  if (id.length === 0) return "empty";
  if (id.length > MAX_MODEL_ID_CHARS) return "long";
  if ([...id].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f))
    return "control";
  // A space would split it, and an `@` would name an account.
  if (/[\s@]/.test(id)) return "space";
  // A `*` makes a model list's entry a pattern (both versions read a trailing one so, and
  // 2026.11.10 a prefix): a model chosen by its id never carries one (#799).
  if (id.includes("*")) return "pattern";
  return null;
}

/** A row of a full list: only what the Model menu uses of it. */
export type ListedModel = Pick<CatalogModel, "id" | "levels" | "defaultLevel">;

/** A provider whose rows the picker kept fewer of than the gateway listed. */
export type PickerCut = { provider: string; total: number };

/** The order the gateway keeps for a bot and the provider of its model. */
export type StoredOrder = {
  ids: string[];
  /** The bot's own store holds it. */
  stored: boolean;
  /** The gateway's configuration controls the provider's order (`profileOrderLocked`). */
  configured: string | null;
};

export type LockEvidence = {
  /**
   * The last read: `matched` (a one-account order naming the bound account),
   * `multi` (it lists the bound account and others), `other` (it names only
   * another account of the provider), `configured` (an order the gateway's
   * settings give, not one the bot's own store holds: never a lock), `none`
   * (no order), `failed` (the read failed), `unavailable` (the gateway answered
   * that its account status is unavailable), `unread`. Only a stored order
   * counts as the bot's own (`profileOrderStored`).
   */
  status:
    | "unread"
    | "reading"
    | "matched"
    | "multi"
    | "other"
    | "configured"
    | "none"
    | "failed"
    | "unavailable";
  /** The last read that answered. */
  checkedAt: number | null;
  /** The last read that matched. */
  lastMatchAt: number | null;
  /** A read found the order no longer matching after one that did. */
  lostAt: number | null;
  /**
   * Where the read that gave this evidence stands among the engine's reads and sends, in the order
   * they began; null until a read. Reads are ordered by it, never by the
   * clock, which can give two of them the same millisecond.
   */
  readSeq: number | null;
  /**
   * The newest read begun that has been applied here, one that failed included (`readSeq` of a
   * read shown, or of a failure said): a read begun before it publishes nothing.
   */
  attemptSeq: number | null;
  /**
   * The newest read of the bot sent, stamped as it is sent, whatever becomes of it (still out,
   * failed, discarded, or applied): a press sends only when no read began after its own, or the
   * newest one began is the one applied here as a reading (`readSeq`).
   */
  startedSeq: number | null;
  /**
   * The gateway the read that gave this evidence was answered by, as its connection named it;
   * null when that wasn't known. Only a read of the gateway a press was sent to settles it.
   */
  readGateway: string | null;
  /**
   * The read that gave this evidence listed the binding's provider: only then does its missing
   * order mean there is none. False until a read, and for a read that didn't list it.
   */
  providerRead: boolean;
  error: string | null;
};

/** On the engine, the model an account offers first: none named, so the agent runs its own default. */
export const DEFAULT_MODEL = "default";

/**
 * Whether the chat `key` of `botId` has a model of its own, which its runs go by whatever its bot
 * has. "Change model" on a run and Get help's line on it both go by this (#5230).
 */
export const chatsOwnModel = (
  state: Pick<ClawtrateState, "tasksByBot">,
  botId: string | undefined,
  key: string | undefined,
): boolean =>
  botId !== undefined &&
  key !== undefined &&
  state.tasksByBot[botId]?.find((each) => each.key === key)?.modelOverride !== undefined;

export type BotBinding = {
  botId: string;
  /** The bot's own model as configured, with its account suffix; null when it has none. */
  primary: string | null;
  provider: string | null;
  model: string | null;
  /**
   * On the engine, for an agent that runs only on a model chosen for the subscription the bot is on:
   * whether `model` is one. `needed`: it isn't, so a run asks for one and no menu shows it as chosen.
   * Not there for an agent that picks one itself. No menu offers `DEFAULT_MODEL` where it is.
   */
  modelChoice?: "made" | "needed";
  account: string | null;
  /**
   * `account`: its model names an account; `gateway`: its own model with no
   * account ("Gateway chooses"); `default-model`: no model of its own;
   * `waiting`: the saved file has no model for the bot and isn't applied yet,
   * and no binding was read from the applied revision.
   */
  mode: "account" | "gateway" | "default-model" | "waiting";
  /** The fallback list on the gateway; null when the bot's model sets none. */
  fallbacks: string[] | null;
  /** Clawtrate set an account and the gateway's model no longer names it. */
  suffixLost: boolean;
  /** The account the model names is not among the gateway's accounts. */
  accountMissing: boolean;
  /** Its effort, `thinkingDefault`, when the bot sets one. */
  effort: string | null;
  /**
   * On the engine, the levels its model offers now, by its own subscription's list where that has
   * one; absent where no list of its agent's is known.
   */
  levels?: string[];
  /** Its fast mode, `fastModeDefault`, when the bot sets one. */
  fast?: FastMode | null;
  order: StoredOrder | null;
  evidence: LockEvidence;
  /** Clawtrate created the bot and the empty fallback list did not land. */
  fallbacksUnwritten: boolean;
};

export type SignInStage =
  | "starting"
  | "waiting"
  | "entering"
  | "checking"
  | "connected"
  | "failed"
  | "expired"
  | "cancelled"
  | "ended"
  | "unconfirmed"
  /** It finished, and the read after it failed: where the account landed is not known. */
  | "unverified"
  /** It finished, and no new account appeared: the gateway may have refreshed one it has. */
  | "refreshed"
  /**
   * It finished, and more than one new account of the provider appeared while
   * it ran, without the gateway saying which is its: the person chooses.
   */
  | "several"
  | "busy";

/** What a step of the gateway's sign-in shows. Never the person's answer. */
export type SignInStep = {
  id: string;
  type: string;
  title: string | null;
  message: string | null;
  url: string | null;
  code: string | null;
  expiresInMinutes: number | null;
  placeholder: string | null;
  sensitive: boolean;
};

export type LockCheck = {
  botId: string;
  account: string;
  /**
   * What the read after the sign-in showed of a bot that was locked: `kept`,
   * still exactly the bound account; `widened`, an order that names it and
   * more; `changed`, an order that no longer names it alone; `unchecked`, the
   * read failed or the gateway said its status is unavailable, so nothing is
   * known of the order now.
   */
  outcome: "kept" | "widened" | "changed" | "unchecked";
};

export type SignInResult = {
  /** Accounts of the provider that were not there before the sign-in. */
  added: string[];
  /**
   * Where the first of them is visible: to every bot, or to one; `unknown` when the bot's own read
   * showed it but the other bot's read, which tells where, couldn't be had (#1008).
   */
  landed: "shared" | "kept" | "unknown" | null;
  keptBy: string | null;
  /** The read after the sign-in failed. */
  readFailed: boolean;
  locks: LockCheck[];
  /**
   * The bot's own model before and after, when the sign-in changed it: the gateway's setup
   * sign-in sets the bot's model as it connects the account (#932). Put back writes `before`.
   */
  modelChange: { before: string | null; after: string | null } | null;
  /**
   * The bot's own model as read after a sign-in whose end Clawtrate couldn't confirm (`unsure`);
   * null when it wasn't read or the bot has no model of its own.
   */
  model: string | null;
};

export type SignInState = {
  /** The gateway's session id, chosen here; not a secret. */
  id: string;
  method: string;
  provider: string;
  label: string;
  flow: SignInFlow;
  /** The bot the sign-in was started for. */
  forBot: string;
  /** Known before it starts: the account will be kept by `forBot` only. */
  keptOnly: boolean;
  stage: SignInStage;
  step: SignInStep | null;
  /** The gateway's words when it ended without saving, or saved without confirming. */
  error: string | null;
  cancelling: boolean;
  /** The gateway refused to cancel: it is saving. */
  saving: boolean;
  startedAt: number;
  /** The read after it ended; null until it is done. */
  result: SignInResult | null;
  /** The person's own key went in through this sign-in: it is named "Key saved". */
  byKey: boolean;
  /** The provider's accounts before it started: what the read after it compares against. */
  known: string[];
  /** A cancel was asked for and the gateway's answer did not say whether it took. */
  cancelUnknown: boolean;
  /**
   * It ended where Clawtrate can't tell whether the account connected: the gateway sent a step it
   * can't read, or went on without asking until Clawtrate stopped following it.
   */
  unsure: boolean;
  /**
   * The id the screen that started it sent (`startSignIn`'s `signInId`): how that screen tells
   * its own sign-in from one begun on another screen or device. Absent when none was sent.
   */
  request?: string;
};

/**
 * A step of creating a bot that did not land: its name written into its
 * `IDENTITY.md`, which ends OpenClaw's first-run questions (`identity`),
 * Clawtrate's record of its account (`preference`), its model with the empty
 * fallback list and effort (`fallbacks`), the gateway's bot list showing it
 * (`listed`), its first task, and the job New bot was given, in its instructions (`job`).
 */
export type MissingStep =
  | "identity"
  | "job"
  | "preference"
  | "fallbacks"
  | "listed"
  | "task"
  | "account-model";

export type BotCreationState = {
  name: string;
  /** The job its create sent, cleaned: what tells a starter's creation from another of its name. */
  job?: string;
  /**
   * `partial`: the bot exists, and a later step did not land (`missing`); it is
   * finished by its id (`finishBot`), never by creating again.
   */
  status: "creating" | "checking" | "failed" | "created" | "partial";
  slow: boolean;
  botId: string | null;
  error: string | null;
  accountCheck?: "checking" | "unusable" | "unchecked";
  /**
   * The first bot's account: the one its attempt is made with (kept through a retry), and on a
   * partial creation the one the new conversation's catalogue refused.
   */
  accountChecked?: string;
  /** What a partial creation lacks, each finished by the bot's id. */
  missing: MissingStep[];
  /**
   * The gateway's answer did not settle whether the bot was made, and no new
   * bot of that name was found: the next Create looks for it again first.
   */
  uncertain: boolean;
  /**
   * The gateway refused the bot because a bot of the same id is still being removed
   * (`deletion-pending`, #1648): that id, which Finish removing names before Create again.
   */
  pendingRemoval?: string;
  /**
   * Made on the person's Claude plan (#1657): Finish, once it makes the bot whole, moves it onto
   * the plan as the Create it finishes would have.
   */
  onPlan?: true;
};

/** The last write to a bot's settings or an account, for the line that says how it went. */
export type AccountWrite = {
  what: "account" | "model" | "fallbacks" | "label" | "disconnect" | "key";
  target: string;
  /** `unverified`: the gateway took it, and the read after it did not show it. */
  status: "saving" | "saved" | "failed" | "unverified";
  error: string | null;
  at: number;
};

/**
 * The models every bot uses unless it has its own (gateway-settings.md section 4.1), as one
 * `config.get` read them. `null` for a setting means it is absent from the config.
 */
export type ModelDefaults = {
  /** `agents.defaults.model.primary`. */
  primary: string | null;
  /** The complete configured backup list, including lists longer than the editor supports. */
  fallbacks: string[] | null;
  /** `agents.defaults.thinkingDefault`. */
  thinking: string | null;
  /** `agents.defaults.fastModeDefault`: the gateway's own fast mode default. */
  fast?: FastMode | null;
  /** `gateway.reload.mode` is "off": every change restarts OpenClaw (section 7). */
  reloadOff: boolean;
  /** The list did not fit in a gateway frame's worth of retained state. */
  backupsUnread?: boolean;
  /**
   * The config doesn't write the backup list itself (an `$include` on the way to it, or something
   * other than a list where it stands), so it can't be edited here; read from `config.get`'s
   * `parsed`. Absent when the list is written in the config, or when the read had no `parsed`.
   */
  backupsFrom?: DefaultsBackupsSource;
};

/**
 * Where an indirect backup list comes from: a file the config includes (`$include`), a variable
 * (`${NAME}`), or another form. `from` is the included file's plain name (never its path) or the
 * variable's name, cut to `MAX_BACKUPS_SOURCE_CHARS`; null when there is no plain name to say.
 */
export type DefaultsBackupsSource = { kind: "file" | "variable" | "other"; from: string | null };

/** The longest file name or variable name kept for an indirect backup list. */
export const MAX_BACKUPS_SOURCE_CHARS = 80;

/** The settings a Models change sets: each is written, or `null` to take it out of the config. */
export type DefaultsValues = {
  primary?: string | null;
  fallbacks?: string[] | null;
  thinking?: string | null;
};

/** What a Models save chooses: the default model and thinking; backups change by `edit` alone. */
export type ChosenDefaults = Omit<DefaultsValues, "fallbacks">;

/** A single edit of the backup list, applied to the list from a fresh gateway read. */
export type DefaultsBackupEdit = { operation: "add" | "remove"; model: string };

/**
 * The last change made in Settings › Models from this device, with what it put back
 * (gateway-settings.md sections 6 and 7). Kept in the state only: Put back is this device's.
 */
export type DefaultsChange = {
  id?: string;
  canPutBack?: boolean;
  backupEdit?: DefaultsBackupEdit;
  /**
   * `held`: it restarts OpenClaw and waits for Save and restart. `saving`: sent. `restarting`:
   * written; OpenClaw restarts to apply it. `saved`: read back as written. `changedSince`: read
   * back holding another value. `notApplied`: saved, and OpenClaw applies it when it next
   * restarts (reload off on 2026.11.10). `unconfirmed`: not read back in time. `failed`: refused.
   */
  status:
    | "held"
    | "saving"
    | "restarting"
    | "saved"
    | "changedSince"
    | "notApplied"
    | "unconfirmed"
    | "failed";
  /** The values before, as the read before the write showed them; only the settings changed. */
  before: DefaultsValues;
  /** The values written. */
  after: DefaultsValues;
  /** What the read-back found instead, for `changedSince`. */
  current: DefaultsValues | null;
  /** It restarts OpenClaw. */
  restart: boolean;
  /** This change is a Put back of the one before it. */
  putBack: boolean;
  error: string | null;
  at: number;
  /** The gateway it was written to. */
  gatewayId: string | null;
  /** What was cut to its bound, such as `current.fallbacks` past 16 backups another device left. */
  cut?: string[];
};

export type AccountsState = {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  readAt: number | null;
  /** Where the accounts shown were read (`ReadStamp`): a change made from them carries it. */
  readOn: ReadStamp | null;
  /** The read was made with admin access, so labels were sent. */
  labels: boolean;
  /** `agents.defaults.model.primary`. */
  defaultModel: string | null;
  /** The defaults Settings › Models shows, from the same read; null before one. */
  defaults: ModelDefaults | null;
  /** The last change made there from this device. */
  defaultsChange: DefaultsChange | null;
  /** Shared accounts that every bot's current auth read shows it can use. */
  defaultModelAccounts?: string[];
  /** A sign-in for `main` lands in the gateway's standard shared store. */
  mainShared: boolean;
  accounts: GatewayAccount[];
  methods: SignInMethod[];
  keyProviders: KeyProvider[];
  models: CatalogModel[];
  /** The model list is read after the accounts. First bot setup waits for both reads. */
  modelsStatus?: "loading" | "ready" | "error";
  /** One candidate per account provider, chosen before the ordinary picker is capped. */
  firstBotModels?: { provider: string; model: string }[];
  /** Providers whose picker rows were cut at `MAX_CATALOG_MODELS`, with how many it listed. */
  modelsCut: PickerCut[];
  /** The config's model list as every bot's menu can say it or null. */
  modelAllowlist: ModelAllowlist | null;
  bindings: BotBinding[];
  signIn: SignInState | null;
  creation: BotCreationState | null;
  write: AccountWrite | null;
  /**
   * The bots whose own model (or the default they run on) their model list doesn't allow, so a
   * task they start is refused (#799): read with the config, as the version the gateway reports
   * reads the list. At most one per bot the gateway lists.
   */
  modelsRefused: RefusedBotModel[];
  /** The last model Clawtrate added to a bot's model list, for its line and Undo (#799). */
  allowed: ModelAllowed | null;
  /** What the gateway's finder found on the connection it was asked on (`found-accounts.ts`). */
  found?: FoundAccounts | null;
};

/** A bot whose own model its model list refuses for the tasks it starts (#799). */
export type RefusedBotModel = {
  botId: string;
  provider: string;
  model: string;
  /**
   * Why Clawtrate offers no Allow for it, or null when it does: `full`, the list is past the
   * entries it writes back whole; `long`, the model id is past what it carries; `layout`, the
   * list is the old `agents.defaults.models` of a config never migrated, which it doesn't change.
   */
  why: "full" | "long" | "layout" | null;
};

/**
 * A model Clawtrate put on the model list that governs a bot (#799), in the same write as the
 * model itself or by "Allow <model>": the line that says so, and its Undo, which takes that one
 * entry out again while the config is as the addition left it.
 */
export type ModelAllowed = {
  /** This addition's own id: an Undo sent for another addition, even of the same entry, does nothing. */
  id: string;
  /** The gateway it was written on, by its identity: Undo acts only there. Null when unnamed. */
  gatewayId: string | null;
  botId: string;
  provider: string;
  model: string;
  /** The exact entry written, `<provider>/<model>`. */
  entry: string;
  /** The list it went on, which Undo takes it out of: the bot's own, or the gateway's default. */
  scope: "bot" | "gateway";
  /**
   * The config revision (`config.get`'s `hash`) read right after the addition, and what its Undo
   * is held to: once the config has changed since, by anyone, Undo is no longer offered. Null
   * until a read shows the addition made.
   */
  revision: string | null;
  /**
   * `unconfirmed`: sent, and the gateway's answer, or the read after it, didn't come, so whether it
   * was made isn't known yet; a read that shows the entry there, where it wasn't, makes it `added`.
   * `added`: made. `undoing`: Undo under way. `undone`: taken out. `changed`: the config has changed
   * since the addition, so Undo isn't offered. `failed`: Undo's write failed, with `error`; Undo
   * stays offered. `not-added`: a read after an unconfirmed write found its entry missing.
   */
  status: "unconfirmed" | "added" | "undoing" | "undone" | "changed" | "failed" | "not-added";
  error: string | null;
  at: number;
};

export const initialAccountsState: AccountsState = {
  status: "idle",
  error: null,
  readAt: null,
  readOn: null,
  labels: false,
  defaultModel: null,
  defaults: null,
  defaultsChange: null,
  mainShared: false,
  accounts: [],
  methods: [],
  keyProviders: [],
  models: [],
  modelsCut: [],
  modelAllowlist: null,
  bindings: [],
  signIn: null,
  creation: null,
  write: null,
  modelsRefused: [],
  allowed: null,
};

export const unreadEvidence: LockEvidence = {
  status: "unread",
  checkedAt: null,
  lastMatchAt: null,
  lostAt: null,
  readSeq: null,
  attemptSeq: null,
  startedSeq: null,
  readGateway: null,
  providerRead: false,
  error: null,
};

// Model references -----------------------------------------------------------------

export type ModelRef = { provider: string; model: string; account: string | null };

/** `<provider>/<model>@<account>` or `<provider>/<model>`. */
export function parseModelRef(value: string | null | undefined): ModelRef | null {
  if (!value) return null;
  const slash = value.indexOf("/");
  if (slash <= 0) return null;
  const provider = value.slice(0, slash);
  const rest = value.slice(slash + 1);
  const at = rest.lastIndexOf("@");
  // An account id always names its provider: `<provider>:<name>`.
  if (at > 0 && rest.slice(at + 1).startsWith(`${provider}:`)) {
    return { provider, model: rest.slice(0, at), account: rest.slice(at + 1) };
  }
  return rest ? { provider, model: rest, account: null } : null;
}

export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.model}${ref.account ? `@${ref.account}` : ""}`;
}

/** The provider an account id names. */
export function accountProvider(id: string): string {
  const colon = id.indexOf(":");
  return colon > 0 ? id.slice(0, colon) : id;
}

// Words for providers ----------------------------------------------------------------

const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI",
  xai: "xAI",
  anthropic: "Anthropic",
  "github-copilot": "GitHub Copilot",
  minimax: "MiniMax",
  "minimax-portal": "MiniMax",
  "opencode-go": "OpenCode Go",
  // The engine's agent, which the iPhone names by its provider.
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  google: "Google",
  mistral: "Mistral",
};

/** A provider's name in text. */
export function providerName(provider: string): string {
  return (
    // Its own names only: an id such as `constructor` is not one of them.
    (Object.hasOwn(PROVIDER_NAMES, provider) ? PROVIDER_NAMES[provider] : undefined) ??
    (provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider)
  );
}

// Reading the gateway's answers --------------------------------------------------------

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/** One account as one bot's view lists it. */
export type ViewProfile = {
  id: string;
  provider: string;
  type: string | null;
  status: string | null;
  source: string | null;
  label: string | null;
  expiresAt: number | null;
  logoutSupported: boolean;
};

/** One bot's `models.authStatus` answer, as read. */
export type BotView = {
  profiles: ViewProfile[];
  /**
   * The providers the answer lists, within `MAX_ACCOUNTS`, the bot's own provider always among
   * them. A provider not here was not read: its missing order says nothing, so it is never taken
   * as "no order".
   */
  providers: string[];
  orders: Record<string, StoredOrder>;
  /** Providers with a key configured or saved: `apiKey` set, or an `api_key` profile. */
  keyed: string[];
  capabilities: RawRecord[];
  /** The gateway answered that its account status is unavailable: nothing here is a reading. */
  unavailable: string | null;
};

const KNOWN_FLOWS: Record<string, SignInFlow> = {
  "openai/openai-token-sharing": "host",
  "github-copilot/github-copilot-enterprise": "domain",
};

/** A Claude plan's setup token: the gateway's setup sign-in for Anthropic's `setup-token` choice. */
export const SETUP_TOKEN_METHOD = "anthropic/setup-token";
export const SETUP_TOKEN_SIGN_IN_ENABLED = false;

/**
 * The setup-token sign-in, when the gateway lists Anthropic and offers its setup sign-in in the
 * hello's methods: `models.authStatus` lists no sign-in for it (#900), but the setup method takes
 * the `setup-token` choice on both versions.
 */
export function setupTokenMethods(capabilities: RawRecord[], offersSetup: boolean): SignInMethod[] {
  if (!offersSetup || !capabilities.some((each) => str(each.provider) === "anthropic")) return [];
  return [
    {
      id: SETUP_TOKEN_METHOD,
      provider: "anthropic",
      providerLabel: "Anthropic",
      label: "Claude plan setup token",
      hint: null,
      kind: "secret",
      flow: "token",
      billing: null,
    },
  ];
}

/** The sign-ins the gateway can start, from `providerCapabilities[].loginOptions[]`. */
export function readMethods(capabilities: RawRecord[]): SignInMethod[] {
  const methods: SignInMethod[] = [];
  for (const capability of capabilities) {
    const provider = str(capability.provider);
    if (!provider) continue;
    for (const raw of Array.isArray(capability.loginOptions) ? capability.loginOptions : []) {
      const option = asRecord(raw);
      const id = str(option?.id);
      if (!option || !id || id === SETUP_TOKEN_METHOD || methods.length >= MAX_SIGNIN_METHODS)
        continue;
      const kind = str(option.kind) ?? "oauth";
      const flow: SignInFlow =
        KNOWN_FLOWS[id] ?? (kind === "device-code" ? "code" : kind === "secret" ? "key" : "paste");
      methods.push({
        id,
        provider,
        providerLabel: str(option.groupLabel),
        label: str(option.label) ?? id,
        hint: str(option.hint),
        kind,
        flow,
        // A typed key is never a plan's sign-in.
        billing: kind === "secret" ? null : signInBilling(provider, id),
      });
    }
  }
  return methods;
}

/** Providers that take a key, and the sign-in that takes it when the gateway offers one. */
export function readKeyProviders(view: BotView | undefined): KeyProvider[] {
  if (!view) return [];
  const out: KeyProvider[] = [];
  for (const capability of view.capabilities) {
    const provider = str(capability.provider);
    if (!provider || capability.apiKeySupported !== true || out.length >= MAX_KEY_PROVIDERS)
      continue;
    const secret = (Array.isArray(capability.loginOptions) ? capability.loginOptions : [])
      .map(asRecord)
      .find((option) => option?.kind === "secret" && option.id !== SETUP_TOKEN_METHOD);
    out.push({
      provider,
      hasKey: view.keyed.includes(provider),
      method: str(secret?.id),
    });
  }
  return out;
}

/** Resolve the aliases OpenClaw exposes through the model catalog without changing stored refs. */
export function resolveDefaultsModel(
  ref: string | null,
  models: readonly CatalogModel[],
): ModelRef | null {
  if (!ref) return null;
  const parsed = parseModelRef(ref);
  if (parsed && models.some((m) => m.provider === parsed.provider && m.id === parsed.model))
    return parsed;
  const key = (parsed?.model ?? ref).trim().toLowerCase();
  const aliased = models.findLast(
    (m) => m.alias?.toLowerCase() === key && (!parsed || m.provider === parsed.provider),
  );
  return aliased
    ? { provider: aliased.provider, model: aliased.id, account: parsed?.account ?? null }
    : parsed;
}

/** Why a Models change whose earlier values were cut to their bound can't be put back. */
export const PUT_BACK_CUT =
  "What this change replaced is too long for Clawtrate to keep, so it can't be put back.";

/**
 * Whether part of a Models change record was cut to its bound (`cut`), so that a value there is a
 * digest and not what the gateway had. A full list of cut paths may have let one go.
 */
export function defaultsCut(
  change: DefaultsChange,
  part: "before" | "after" | "backupEdit",
): boolean {
  const cut = change.cut ?? [];
  return (
    cut.length >= MAX_CUT_PATHS ||
    cut.some((path) => path === part || path.startsWith(`${part}.`) || path.startsWith(`${part}[`))
  );
}

/** Credential statuses the gateway reports as usable, including non-expiring API keys. */
export function usableDefaultsAccount(status: string | null): boolean {
  return status === "ok" || status === "expiring" || status === "static";
}

/** The word a bot's account row carries, from what was read. */
export type AccountWord =
  | "bound"
  | "locked"
  | "stale"
  | "no-account"
  | "gateway"
  | "default-model"
  | "waiting";

export function accountWord(binding: BotBinding): AccountWord {
  if (binding.mode === "waiting") return "waiting";
  if (binding.mode === "default-model") return "default-model";
  if (binding.mode === "gateway") return "gateway";
  if (binding.accountMissing) return "no-account";
  const evidence = binding.evidence;
  if (evidence.status === "matched") return "locked";
  // A read that failed keeps the last confirmation, with its time.
  if (
    (evidence.status === "failed" || evidence.status === "unavailable") &&
    evidence.lastMatchAt !== null &&
    evidence.lostAt === null
  )
    return "locked";
  if (evidence.status === "other" && binding.order?.stored) return "stale";
  return "bound";
}

/** A one-account order the gateway still keeps for a bot with no fixed account (row 36). */
export function retainedOrder(binding: BotBinding): string | null {
  if (binding.mode !== "gateway" || !binding.order?.stored) return null;
  return binding.order.ids.length === 1 ? binding.order.ids[0]! : null;
}

/**
 * Whether the gateway's command line changes a bot's account order only while the gateway is
 * stopped. From OpenClaw 2026.10.10, `models auth order set`, `clear` and `get` refuse while a
 * gateway owns the state and change nothing ("This command is offline-only … stop the Gateway
 * through its service owner, wait for ownership to release, then rerun this exact command");
 * 2026.10.9 and earlier run them beside the running gateway. The gateway offers no call that
 * sets a one-account order on either (`models.authOrderSet` takes every account or none), and
 * sends nothing that says which kind its command line is, so its reported version tells.
 */
export function orderNeedsStoppedGateway(serverVersion: string | null): boolean {
  return openClawAtLeast(serverVersion, 2026, 10, 10);
}

/** A label as kept: trimmed, at most 32 characters. */
export function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * A label as a person reads it, to compare two: trimmed, runs of white space
 * as one, without case. Two labels with the same key read the same.
 */
export function labelKey(label: string): string {
  return normalizeLabel(label).toLowerCase();
}

/** Why a label cannot be saved for an account, or null. Labels are compared without case. */
export function labelProblem(
  accounts: readonly GatewayAccount[],
  profileId: string,
  label: string,
): string | null {
  const value = normalizeLabel(label);
  const account = accounts.find((each) => each.id === profileId);
  const provider = account?.provider ?? accountProvider(profileId);
  const others = accounts.filter((each) => each.provider === provider && each.id !== profileId);
  if (value.length === 0) {
    return others.length > 0
      ? `You have another ${providerName(provider)} account. A label tells them apart.`
      : null;
  }
  if (value.length > MAX_LABEL_CHARS) return `A label has at most ${MAX_LABEL_CHARS} characters.`;
  const taken = others.find(
    (each) => each.label !== null && labelKey(each.label) === labelKey(value),
  );
  if (taken)
    return `Another ${providerName(provider)} account is called ${taken.label}. Choose a different label.`;
  return null;
}
