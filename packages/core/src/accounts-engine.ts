// The accounts engine: reads and writes of bots.md sections 3 to 11, run by
// the client on its connection. Its state is `ClawtrateState.accounts`. The
// collections it keeps are its own properties, registered in `owners.ts`.
//
// What the person types into a sign-in or the API key path is an argument of
// one request and is kept nowhere: not in the state, not in a field here, not
// in an error. `withoutSecret` takes it out of anything the gateway answers.

import { cleanJob, NEEDS_A_JOB, writeJob } from "./bot-job.ts";
import {
  CLAUDE_CODE_SOURCE_REFUSED,
  CLAUDE_PROVIDER,
  claudeCodeRoute,
  pickClaudeModel,
  restoredAsBefore,
  routedAsWritten,
  routedThroughProgram,
  undoClaudeCodeRoute,
  type ClaudeCodeUndo,
  type ClaudeCodeChange,
} from "./claude-code.ts";
import { openClawAtLeast } from "./gateway-version.ts";
import {
  ACCOUNT_READ_CONCURRENCY,
  ACCOUNT_LANDED_WAIT_MS,
  ACCOUNT_STATUS_WAIT_MS,
  accountProvider,
  catalogModel,
  endingOf,
  evaluateOrder,
  FIRST_BOT_ACCOUNT_CHECK_MS,
  FIRST_BOT_PROBE_MS,
  formatModelRef,
  INTENT_PREF_PREFIX,
  isBusy,
  KIND_PREF_PREFIX,
  KIND_RECORDS,
  type KindRecord,
  labelProblem,
  MAX_ACCOUNTS,
  MAX_ALLOWLIST_ENTRIES,
  MAX_LOCK_CHECKS,
  MAX_PREF_ID_CHARS,
  MAX_SECRET_CHARS,
  MAX_SECRET_JSON_CHARS,
  modelIdProblem,
  mergeAccounts,
  modelForAccount,
  normalizeLabel,
  parseModelRef,
  prefBotId,
  prefProfileId,
  providerNotListed,
  readBotView,
  readAccountProbe,
  unavailableReason,
  unconfirmedOrder,
  readCatalog,
  readFirstBotModels,
  readPickerCuts,
  readProviderCatalog,
  type ModelList,
  checksHostedList,
  declaredModels,
  MAX_CATALOG_MODELS,
  MAX_KEY_PROVIDERS,
  MAX_REFRESH_ERROR_CHARS,
  effectiveAllowlist,
  limitsProvider,
  readModelAllowlist,
  readModelRefresh,
  REFRESH_MODELS_MS,
  type ModelRefresh,
  readIntent,
  readKeyProviders,
  readMethods,
  readModelConfig,
  readDefaultsOfAnswer,
  readModelDefaults,
  validDefaultsAnswer,
  defaultsValues,
  sameDefaults,
  defaultsPatch,
  defaultsModelOf,
  resolveDefaultsModel,
  usableDefaultsAccount,
  defaultsCut,
  PUT_BACK_CUT,
  MAX_FALLBACKS,
  type DefaultsChange,
  type DefaultsBackupEdit,
  type ChosenDefaults,
  type ModelDefaults,
  type DefaultsValues,
  MAX_SIGNIN_METHODS,
  SETUP_AUTH_START,
  SETUP_TOKEN_METHOD,
  SETUP_TOKEN_SIGN_IN_ENABLED,
  setupTokenMethods,
  readStep,
  SIGNIN_WAIT_MS,
  MAX_SIGNIN_SECRETS,
  serializedLength,
  secretForms,
  wholeForms,
  SLOW_CREATE_MS,
  unreadEvidence,
  withoutSecret,
  initialAccountsState,
  type AccountsState,
  type MissingStep,
  type AccountWrite,
  type BindingIntent,
  type BotBinding,
  type BotCreationState,
  type ModelAllowed,
  type RefusedBotModel,
  type BotView,
  type LockCheck,
  type ModelRef,
  MAX_PUT_BACK_MODEL_CHARS,
  ORDER_CLEAR_WAIT_MS,
  UNLOCK_NEWER_READ_WAIT_MS,
  type OrderClear,
  type SignInResult,
  type SignInState,
  type StoredOrder,
} from "./accounts.ts";
import {
  ACTIVATE_MS,
  claudeCodeOn,
  type ClaudeCodeSwitch,
  FIND_MS,
  readClaudeCode,
  readFound,
  SETUP_ACTIVATE,
  SETUP_DETECT,
} from "./found-accounts.ts";
import {
  GatewayProtocolRequestError,
  GatewayProtocolRequestTimeoutError,
} from "@openclaw/gateway-client/browser";
import { isKeepablePicture } from "./avatar.ts";
import {
  PICTURE_METHOD,
  PICTURE_READ_MS,
  PICTURE_READS,
  PICTURE_REFUSED,
  pictureRead,
  pictureRefusal,
  type PictureSettingsRead,
} from "./bot-picture.ts";
import { entryPatch, settingsChanged } from "./bot-name-write.ts";
import { answerLost } from "./task-actions.ts";
import {
  allowAddition,
  allowRemoval,
  botModelRef,
  holdsAddition,
  listHasEntry,
  ownModelRefusal,
  type AllowAddition,
  type AllowRef,
  type NoAllow,
} from "./model-allow.ts";
import { cleanLine } from "./gateway-names.ts";
import { readFastMode } from "./fast-mode.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import type { ReadAgainOptions } from "./read-again.ts";
import { sameStamp, type GatewayStamp, type ReadStamp } from "./types.ts";

/** What the engine needs from the client. */
/** Why the accounts read shows no answer: its connection ended before it finished. */
export const ACCOUNTS_READ_CUT_OFF = "The connection ended before the accounts were read.";
export const ACCOUNTS_CONFIG_CHANGED =
  "OpenClaw's settings changed while the accounts were read. Try again.";

export type AccountsContext = {
  request(
    method: string,
    params: unknown,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<unknown>;
  /**
   * Read, and ask again while the gateway answers that it isn't ready and `current()` holds
   * (`readAgain`, with the client's waits).
   */
  readAgain<T>(
    read: () => Promise<T>,
    current: () => boolean,
    options?: ReadAgainOptions<T>,
  ): Promise<T>;
  /**
   * Read, and ask again only while the gateway refuses it as superseded and `current()` holds
   * (`askedAgainWhenSuperseded`, with the client's wait).
   */
  supersededAgain<T>(read: () => Promise<T>, current: () => boolean): Promise<T>;
  /**
   * Run a change of a bot's instructions in the client's one line of such changes
   * (`oneGuidesChangeAtATime`). A new bot's job is then never read or written while another of
   * this client's own saves of a bot's instructions is under way, which the gateway can refuse as
   * an unsafe workspace file (#1741). Absent, the change runs at once.
   */
  guideTurn?<T>(run: () => Promise<T>): Promise<T>;
  /** How long a Refresh may take from the press, whole: `REFRESH_MODELS_MS` unless a test sets it. */
  refreshMs?: number;
  /** The monotonic clock a Refresh's deadline is measured on: `performance.now()` unless a test sets it. */
  clock?: () => number;
  /** How long a Models change waits for OpenClaw to come back after a restart, unless a test sets it. */
  restartWaitMs?: number;
  get(): AccountsState;
  update(change: (accounts: AccountsState) => AccountsState): void;
  /** The bots the client lists: ids, names, which is the default, and their pictures. */
  bots(): Array<{ id: string; name: string; isDefault: boolean; avatarUrl: string | null }>;
  connected(): boolean;
  /** Changes when the socket opens or closes, including reconnects to the same gateway. */
  socketEpoch?: () => number;
  /** The connection holds `operator.admin`. */
  admin(): boolean;
  /** The latest hello's `features.methods` lists `method`; false when it lists none. */
  offers(method: string): boolean;
  /** The OpenClaw version reported in hello: how it reads a model list (#799), restart timing. */
  serverVersion?(): string | null;
  setupTokenSignIn?(): boolean;
  /** Read the bot list again (`agents.list`). */
  refreshBots(): Promise<void>;
  /** The connected gateway's identity (`gateway.identity.get`), or null when it names none. */
  gateway(): Promise<string | null>;
  /** The identity the connection has read so far, without asking: null until it is known. */
  gatewayNow(): string | null;
  /** Where a read made now is made: the identity, the target and the connection's hello. */
  readStamp(): ReadStamp;
  /** The host's target now (`ConnectionState.target`). */
  target(): number;
  /** Give a new bot its first, empty task, "Main" (bots.md section 3), and read the task list. */
  createMainTask(botId: string): Promise<void>;
  now(): number;
  randomId(): string;
  log(message: string): void;
  /** Text the gateway sent, with every credential the client holds taken out. */
  scrub?(text: string): string;
};

/** One bot's order a read failed to read: as `readFailed` says it on the binding. */
type BotReadFailure = {
  botId: string;
  /** The number its chunk was sent with. */
  seq: number;
  status: "failed" | "unavailable";
  error: string;
};

/**
 * One bot write, its optional gateway identity and the host's target its screen was read under
 * (`GatewayStamp`), and the reset count it began on.
 */
type WriteMark = {
  gatewayId: string | null;
  target: number | null;
  resets: number;
  retired: boolean;
};

/** The gateway a bot write is bound to: its identity, and the host's target when a screen read it. */
type WriteBinding = { gatewayId: string; target: number | null };

/** A bot write retired because its gateway is no longer the one connected. */
class WriteRetired extends Error {
  /**
   * A bot made before the write was cut off with no gateway saying who it is, and what of it is
   * left: kept for that gateway's Finish, should it come back.
   */
  unfinished: { name: string; botId: string; missing: MissingStep[] } | null = null;
  /**
   * A Create whose answer was lost, cut off while it looked for the bot it may have made with no
   * gateway saying who it is: kept as in doubt, with its list of bots from before, for that gateway.
   */
  doubtful = false;
  /** No gateway said who it is, so the one asked may yet come back. */
  readonly unknown: boolean;
  constructor(unknown = false) {
    super("The gateway changed before the bot was finished, so nothing more was sent.");
    this.name = "WriteRetired";
    this.unknown = unknown;
  }
}

/** The new conversation's catalogue answered, and offers no model for the chosen account. */
class AccountModelRefused extends Error {}

/**
 * A catalogue answer that can say no: it has rows, its refresh didn't fail, and it isn't still
 * finding the provider's models. One that is only incomplete leaves the account to be checked again.
 */
function catalogueComplete(answer: unknown, provider: string): boolean {
  const reply = asRecord(answer);
  const rows = reply?.models;
  const pending = reply?.pendingProviders;
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    reply?.refreshFailed !== true &&
    !(Array.isArray(pending) && pending.includes(provider))
  );
}

/** A sign-in's confirmation that was stopped or no longer belongs to it: nothing more is sent. */
class ConfirmationEnded extends Error {
  constructor() {
    super("The sign-in's confirmation ended.");
    this.name = "ConfirmationEnded";
  }
}

/** The other bot's read still out when `ACCOUNT_LANDED_WAIT_MS` ended: let go, not failed. */
class LandedLetGo extends Error {
  constructor() {
    super("The read that says where the account landed was let go.");
    this.name = "LandedLetGo";
  }
}

/**
 * A confirmation's read the gateway didn't answer before the bound: taken as one that isn't
 * ready (#1253), so it settles as "Signed in, not confirmed" with Clawtrate's words.
 */
const noAnswerInTime = () => ({
  providers: [],
  unavailable: {
    code: "CLAWTRATE_NO_ANSWER_IN_TIME",
    message: "The gateway didn't answer in time.",
  },
});

/** How often Unlock looks again for a newer read's answer while it waits (`newerRead`). */
const NEWER_READ_POLL_MS = 20;

/** The reads that confirm a sign-in, and what ends them (`beginConfirmation`). */
type Confirmation = {
  /** Stopped by the person's Cancel: it ends as not confirmed. */
  cancelled: () => boolean;
  /** Milliseconds left of `ACCOUNT_STATUS_WAIT_MS`. */
  left: () => number;
  stopped: () => boolean;
  waits: AbortSignal;
  owned: () => boolean;
  race: <T>(sent: Promise<T>) => Promise<T>;
  end: () => void;
};

/** A creation's steps after the bot is made, in the order they are written: one string, not a collection kept. */
const STEP_ORDER = "identity job preference fallbacks listed task account-model";

/** A write needs admin; the access bar asks for it (bots.md section 2). */
export class AdminNeededError extends Error {
  constructor(what: string) {
    super(`${what} needs admin access.`);
    this.name = "AdminNeededError";
  }
}

/** The picture write never went out, or the gateway denied it before publication. */
export class PictureSaveRefused extends Error {
  constructor(reason: unknown) {
    super(errorText(reason), { cause: reason });
    this.name = "PictureSaveRefused";
  }
}

export type CreateBotInput = {
  name: string;
  /** A `data:image/png` picture: the chosen creature with its choice inside (`avatar.ts`), or an uploaded one. */
  avatar: string | null;
  /** The account, or null for "Let the gateway choose". */
  account: string | null;
  provider: string;
  model: string;
  effort: string | null;
  /** First setup confirms a model against the new task's selected shared account. */
  verifyAccountModel?: boolean;
  /** What the person said the bot is for (New bot): written into its instructions (`bot-job.ts`). */
  job?: string;
  /** Made on the person's Claude plan (#1657): a retry adopts only a creation made the same way. */
  onPlan?: true;
};

/** What a creation was asked to make, and how: a retry in doubt adopts only the same draft. */
const draftOf = (input: CreateBotInput, name: string) =>
  JSON.stringify([
    name,
    input.onPlan === true,
    input.provider,
    input.model,
    input.account,
    input.effort,
    input.job === undefined ? null : cleanJob(input.job),
    input.avatar,
  ]);

/** A creation of that name is in doubt, and this press isn't its very draft: nothing is sent. */
/**
 * The caller's last word before one write (#1657): awaited right before each request of `method`,
 * after every other wait. A throw there is a request not sent.
 */
type LastWord = { method: string; ready: () => Promise<void> };

async function lastWord(last: LastWord): Promise<void> {
  try {
    await last.ready();
  } catch (error) {
    if (error instanceof Error) Object.defineProperty(error, NOT_SENT, { value: true });
    throw error;
  }
}

export const mayExistAlready = (name: string) =>
  `A bot named ${name} may already have been made. Check your bots, then try again.`;

/** Why a Refresh's answer is not given: it would be another gateway's, or another connection's. */
const MODELS_GATEWAY_CHANGED = "The gateway changed while its models were looked for.";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Why the gateway's activation of Claude Code didn't switch the bot, from its `status`
 * (`SetupInferenceFailureStatus`), never its own words, which tell the person to run a command.
 */
function activationProblem(status: unknown): string {
  switch (status) {
    case "auth":
      return "Claude Code on the gateway's computer isn't signed in, or its sign-in has expired.";
    case "rate_limit":
    case "billing":
      return "Claude Code's plan is at its limit for now.";
    case "timeout":
      return "Claude Code on the gateway's computer didn't answer in time.";
    default:
      return "Claude Code on the gateway's computer didn't answer the gateway's test.";
  }
}
/** Where a bot's Edit picture read is kept: the gateway its stamp names, and the bot. */
const pictureSlot = (binding: WriteBinding | undefined, botId: string) =>
  `${binding?.gatewayId ?? ""}\u0000${botId.toLowerCase()}`;
const entryOf = (config: RawRecord | null, botId: string) =>
  asRecord(asRecord(asRecord(asRecord(config?.config)?.agents)?.entries)?.[botId]);
const providerOf = (entry: RawRecord | null) =>
  parseModelRef(readModelConfig(entry?.model).primary)?.provider ?? null;

function declaresSeparateMainStore(config: RawRecord | null, main: RawRecord | null): boolean {
  if (typeof main?.agentDir !== "string") return false;
  const path = typeof config?.path === "string" ? config.path.replaceAll("\\", "/") : "";
  // Onboarding can write the standard main directory explicitly. Check its full path
  // against this gateway's config directory, so a separate store with the same name stays separate.
  return (
    !/^(?:\/|[A-Za-z]:\/).+\/openclaw\.json$/.test(path) ||
    main.agentDir.replaceAll("\\", "/") !== path.replace(/openclaw\.json$/, "agents/main/agent")
  );
}

/** The most steps one sign-in is followed through before Clawtrate stops it. */
export const MAX_SIGNIN_STEPS = 64;
const MAX_SIGNIN_CANCEL_ID_CHARS = 512;

/**
 * A held change to the backup list ends once the list shown can't be written here (it comes from
 * elsewhere, or is too long): nothing was sent, and Save and restart would only be refused.
 */
function endHeldBackups(accounts: AccountsState): AccountsState {
  const change = accounts.defaultsChange;
  const defaults = accounts.defaults;
  if (change?.status !== "held" || !defaults) return accounts;
  if (!change.backupEdit && !("fallbacks" in change.after)) return accounts;
  const fixed =
    defaults.backupsFrom !== undefined ||
    defaults.backupsUnread === true ||
    (defaults.fallbacks?.length ?? 0) > MAX_FALLBACKS;
  return fixed ? { ...accounts, defaultsChange: null } : accounts;
}

/** Said when confirming a held Models change sent nothing: it can be tried again as it is. */
export const DEFAULTS_NOT_SENT = "Nothing reached OpenClaw, so nothing changed. Try again.";

export class AccountsEngine {
  /** How each account was made, from Clawtrate's own record of the sign-ins it started. */
  private readonly kinds = new Map<string, KindRecord>();
  /** Each bot's settings as its Edit picture opened on them, on a gateway without the plugin. */
  private readonly pictureReads = new Map<string, PictureSettingsRead>();
  /** What Clawtrate set for each bot it created or changed. */
  private readonly intents = new Map<string, BindingIntent>();
  /** Bots created here whose empty fallback list did not land. */
  private readonly unwritten = new Set<string>();
  /**
   * The applied `config.get` revision (`appliedConfigHash`) each bot's current binding was read
   * from, so an unapplied removal keeps that binding only while the gateway still runs it (#1279).
   */
  private readonly bindingRevisions = new Map<string, string>();
  /**
   * The bots there before the first Create of the bot being made: kept while
   * that Create's answer is in doubt, so a retry adopts only a bot that was not.
   */
  private readonly before: string[] = [];
  /** What the Create under way, or the last one, writes, so Finish can write what is missing. */
  private planned: {
    name: string;
    botId: string | null;
    ref: ModelRef;
    effort: string | null;
    /** Finish moved the bot to another account: an effort set for the old one is removed. */
    clearEffort?: boolean;
    verifyAccountModel?: boolean;
    /** The first bot's account check was asked: its result names what the check left it on. */
    checked?: true;
    intent: BindingIntent;
    /** A picture was chosen in New bot, and the gateway keeps it with the bot. */
    picture: boolean;
    /** The job New bot was given, cleaned: written into the bot's instructions. */
    job?: string;
    /** Made on the person's Claude plan: a retry in doubt must be too. */
    onPlan?: true;
    /** The draft and the way it was made (`draftOf`): what a retry on the plan must be. */
    draft?: string;
  } | null = null;
  private readonly ctx: AccountsContext;
  /**
   * How many times the engine has been reset. A bot write under way is bound to the gateway it
   * was asked of and checks its own requests, recovery reads and changes to the state against
   * it; a reset since it began retires it.
   */
  private resets = 0;
  /** Accounts reads that published a config the running gateway had applied (#799). */
  private appliedReads = 0;
  /**
   * Times a write published the refused models from the read after it (#799): an accounts read
   * begun before one of them publishes none of its own, which would be older.
   */
  private refusalWrites = 0;
  /**
   * The default model, backups and thinking on screen come from one config read. Every read that
   * can show them is numbered as it is sent; its values are shown only while no read sent after it
   * has been shown (`showsDefaults`). The change record is replaced only by its own save.
   */
  private defaultsReads = 0;
  /** The number of the read whose defaults are shown. */
  private defaultsShown = 0;
  /** The gateway, by identity, the refused models in the state were read from (#799). */
  private refusedOn: string | null = null;
  /**
   * Where among the engine's reads (`nextSeq`) the addition's record was last set (#799): only an
   * accounts read begun after it settles the record from what it read.
   */
  private allowedSeq = 0;
  /** The default bot's picker read under way, which Create waits for. */
  private pickerRead: Promise<unknown> | null = null;
  /** The bound write whose Create the state's creation and the slow timer belong to. */
  private creating: WriteMark | null = null;
  /** The gateway the state's creation was asked of: it is kept, and finished, only there. */
  private creationGateway: string | null = null;
  /** The host's target that creation's screen was read under. */
  private creationTarget: number | null = null;
  /** The partial creation a Finish has claimed while its gateway may still be identifying itself. */
  private finishing: AccountsState["creation"] = null;
  private loading: Promise<void> | null = null;
  /** The connection the gateway's finder was last asked on: it is asked once a connection. */
  private findAsked: string | null = null;
  /**
   * The engine's reads of an order and its sends of a clear, numbered as each begins: what orders
   * them (`LockEvidence.readSeq`, `OrderClear.sentSeq`), since the clock can give two the same
   * millisecond. A number, not a collection.
   */
  private seq = 0;
  /** The settings in the newest account read published: where that read began (`seq`), and on what. */
  private settingsRead: { seq: number; on: ReadStamp; answer: RawRecord } | null = null;
  /** The one Unlock or Clear under way: its bot and provider. */
  private clearing: { botId: string; provider: string } | null = null;
  private loadAgain = false;
  /** The Refresh under way (#565), which a second press of the same provider shares. */
  private refreshing: {
    provider: string;
    stamp: GatewayStamp;
    promise: Promise<ModelRefresh>;
  } | null = null;
  /** Aborts the sign-in's waiting request when it is cancelled or the connection goes. */
  private signInAbort: AbortController | null = null;
  /**
   * The reads that confirm a finished sign-in (#1008), by its id: aborted when they no longer
   * belong to it (closed, replaced, the connection or the gateway gone) or when the person
   * cancels them (`cancelled`).
   */
  private confirming: { id: string; stop: (cancelled: boolean) => void } | null = null;
  /** A viewer can cancel its start request before it has seen the gateway wizard's ID. */
  private signInCancel: { attempt: string; request: string } | null = null;
  /** The cancel ID the last attempt was started with: a later attempt that reuses it isn't named by it. */
  private lastCancelRequest: string | null = null;
  /** Each read after a sign-in takes the next number; only the newest one publishes. */
  private signInReads = 0;
  /**
   * The bot's own model when the setup sign-in under way started, by that sign-in's id, and the
   * gateway it was started on: only that gateway's session is ended and its saved token removed.
   */
  private modelBefore: { id: string; model: string | null; gateway: string | null } | null = null;
  /**
   * A setup sign-in forgotten or replaced before its end was confirmed, kept until its session is
   * ended and its saved token removed, on the gateway it ran on (#2045). Its removal under way is
   * `leftoverDrop`: a new setup session opens after it.
   */
  private leftover: { id: string; botId: string; known: string[]; gateway: string } | null = null;
  private leftoverDrop: Promise<void> = Promise.resolve();
  /** A cancel during setup admission waits for this request, then cancels that session. */
  private setupStarting: { id: string; reply: Promise<unknown> } | null = null;
  /**
   * What the person typed into the sign-in under way (a key, a pasted code or
   * address), in the forms the gateway may echo it, held only while that
   * sign-in lasts: every string the gateway sends back is scrubbed of them
   * before it enters the state or a log line. Forgotten when the sign-in ends.
   */
  private readonly secrets: string[] = [];
  /**
   * An unsure sign-in whose typed values are forgotten, and the model its read published while
   * they were held: a later read (Check again) can't scrub, so it says only that model.
   */
  private scrubbedModel: { id: string; model: string | null } | null = null;
  private slowTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: AccountsContext) {
    this.ctx = ctx;
  }

  // Reading ---------------------------------------------------------------------------

  /** Read everything the account screens show; one read at a time, one more after it if asked. */
  load(): Promise<void> {
    if (this.loading) {
      this.loadAgain = true;
      return this.loading;
    }
    const refreshing = this.refreshing?.promise;
    this.loading = (async () => {
      try {
        // Never alongside a Refresh: the gateway refuses the picker beside the account reads.
        if (refreshing) await refreshing.catch(() => {});
        do {
          this.loadAgain = false;
          await this.readAll();
        } while (this.loadAgain);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /**
   * Ask the gateway's finder what model accounts its computer already has (`found-accounts.ts`):
   * only with admin, only when the hello lists the method, and once a connection. A finder that
   * fails or doesn't answer in time leaves nothing found and says nothing.
   */
  async findAccounts(): Promise<void> {
    const { ctx } = this;
    if (!ctx.connected() || !ctx.admin() || !ctx.offers(SETUP_DETECT)) return;
    const resets = this.resets;
    const asked = ctx.readStamp();
    const key = `${asked.target} ${asked.connectedAt}`;
    if (this.findAsked === key) return;
    this.findAsked = key;
    try {
      const answer = await ctx.request(SETUP_DETECT, {}, { timeoutMs: FIND_MS });
      // Rows are kept for the gateway that found them, by its identity, on this connection only.
      const gatewayId = ctx.gatewayNow() ?? (await ctx.gateway());
      const now = ctx.readStamp();
      if (
        resets !== this.resets ||
        gatewayId === null ||
        now.target !== asked.target ||
        now.connectedAt !== asked.connectedAt ||
        (asked.gatewayId !== null && asked.gatewayId !== gatewayId)
      )
        return;
      const rows = readFound(answer);
      const claudeCode = ctx.offers(SETUP_ACTIVATE) ? readClaudeCode(answer) : null;
      ctx.update((a) => ({ ...a, found: { on: { ...now, gatewayId }, rows, claudeCode } }));
    } catch {
      // Slow, refused or failed: nothing found, nothing said.
    }
  }

  /**
   * Switch `botId` to Claude Code's sign-in on the gateway's computer (#934), through the gateway's
   * own activation: it runs one test turn through Claude Code and sets the bot's model only when
   * that answers. The bot's model is read before and after, so the screen says what changed.
   * Nothing is kept to undo it: activation takes no config revision and its answer doesn't say what
   * it replaced, so a model someone saved just before it can't be told from the one read here
   * (docs/research/claude-code-sign-in.md). `shownOn`: the hello of the connection the offer was
   * shown on.
   */
  async switchToClaudeCode(
    botId: string,
    shownOn: number | null,
    beforeSend: (sent: boolean) => void,
  ): Promise<ClaudeCodeSwitch> {
    this.requireAdmin("Connecting an account");
    const stamp = this.ctx.readStamp();
    // Only on the connection whose find showed the offer: after a reconnect, the press sends nothing.
    if (stamp.connectedAt !== shownOn)
      throw new Error(
        "The connection changed since the gateway found Claude Code. Nothing was sent.",
      );
    const model = claudeCodeOn(this.ctx.get().found, stamp);
    if (!model || !this.ctx.offers(SETUP_ACTIVATE))
      throw new Error("The gateway didn't find Claude Code on its computer.");
    const { ctx, check } = this.checked(beforeSend);
    const read = async () => asRecord(await ctx.request("config.get", {}));
    const primaryIn = (answer: RawRecord | null) =>
      readModelConfig(
        asRecord(asRecord(asRecord(asRecord(answer?.config)?.agents)?.entries)?.[botId])?.model,
      ).primary;
    const was = primaryIn(await read());
    let problem: string | null = null;
    let switched: boolean | null = false;
    // What activation sets unless its answer names another: the finder's model, on Anthropic.
    let key = `${CLAUDE_PROVIDER}/${model.slice(model.indexOf("/") + 1)}`;
    try {
      const answer = asRecord(
        await ctx.request(
          SETUP_ACTIVATE,
          { kind: "claude-cli", agentId: botId, modelRef: model },
          { timeoutMs: ACTIVATE_MS },
        ),
      );
      switched = answer?.ok === true;
      if (switched && typeof answer?.modelRef === "string") key = answer.modelRef;
      if (!switched) problem = activationProblem(answer?.status);
    } catch (error) {
      // Stopped before it went: a result, not a rejection, so no host's wording of it matters.
      if (
        error instanceof Error &&
        (error.name === "NotSentError" || Object.hasOwn(error, NOT_SENT))
      )
        return {
          switched: false,
          problem: "Nothing reached the gateway, so nothing changed.",
          modelChange: null,
        };
      if (isRefusal(error))
        problem = isBusy(errorText(error))
          ? "The gateway is busy with another setup. Try again when it finishes."
          : "The gateway didn't finish switching the bot over.";
      else {
        switched = null;
        problem = "The gateway didn't answer.";
      }
    }
    // A refusal changed nothing: what the settings show now is someone else's doing.
    if (switched === false) return { switched, problem, modelChange: null };
    // Said only within the bound a model change on the screen has.
    const change = (after: string | null) =>
      [was, after].every((each) => (each?.length ?? 0) <= MAX_PUT_BACK_MODEL_CHARS)
        ? { before: was, after }
        : null;
    try {
      check();
    } catch (error) {
      // The gateway's own yes stands without the read after; without it, the switch is unknown.
      return switched
        ? { switched, problem, modelChange: change(key) }
        : { switched, problem: errorText(error), modelChange: null };
    }
    const answered = this.seq;
    await this.load();
    // Read after the refresh, so an activation that lands while it runs still shows. Unread, the
    // refresh's own settings stand, when it began after the answer on this connection.
    const refreshed = this.settingsRead;
    const after =
      (await read().catch(() => null)) ??
      (refreshed &&
      refreshed.seq > answered &&
      refreshed.on.target === stamp.target &&
      refreshed.on.connectedAt === stamp.connectedAt
        ? refreshed.answer
        : null);
    // Unread after, only the gateway's own yes says the bot has the model activation sets.
    if (!after) return { switched, problem, modelChange: switched ? change(key) : null };
    const now = primaryIn(after);
    // The bot runs on Claude Code's sign-in only while its model is activation's, run by Claude Code.
    const landed = now === key && routedThroughProgram(after, botId);
    if (switched === true && !landed)
      return {
        switched,
        problem:
          "Claude Code answered the gateway's test, but the bot's settings have changed since.",
        modelChange: change(now),
      };
    return { switched, problem, modelChange: landed ? change(key) : null };
  }

  private async readAll(): Promise<void> {
    const { ctx } = this;
    if (!ctx.connected()) return;
    // A reset since the read began (another gateway) retires it: nothing it read is published.
    const resets = this.resets;
    // Where this read is made: its requests all go now, and a close ends every one of them.
    const readOn = ctx.readStamp();
    // A read is asked again only on the connection it began on, for the same gateway.
    const current = () => {
      const now = ctx.readStamp();
      return (
        resets === this.resets &&
        ctx.connected() &&
        now.target === readOn.target &&
        now.connectedAt === readOn.connectedAt
      );
    };
    ctx.update((a) => ({
      ...a,
      status: a.status === "ready" ? "ready" : "loading",
      modelsStatus: "loading",
      error: null,
    }));
    // Where these reads stand among the engine's reads (`nextSeq`), and when they began.
    const seq = this.nextSeq();
    const startedAt = ctx.now();
    // A write that publishes refusals from a later read, while this one is out, has the newer.
    const refusalWrites = this.refusalWrites;
    let configSeq = 0;
    const bots = ctx.bots();
    // Each bot whose order this read failed to read, as a failed Check now would say it.
    const failed: BotReadFailure[] = [];
    // Each bot's request, by the number its chunk took as it was sent (`readViews`).
    const sent = new Map<string, number>();
    let configFailed = false;
    try {
      // Every read asked is answered before the account read ends, a failed one too: a Refresh
      // waiting for it never asks the picker beside a read still out (#565).
      let failure: { error: unknown } | null = null;
      const settle = <T>(read: Promise<T>) =>
        read.catch((error: unknown) => {
          failure ??= { error };
          return null;
        });
      // Each config read beside a chunk's statuses, numbered as it is sent; a failure here, not a
      // status's, leaves every bot's order unread.
      const readConfig = () => {
        configSeq = this.nextDefaultsRead();
        configFailed = false;
        return ctx.request("config.get", {}).then(asRecord, (error) => {
          configFailed = true;
          throw error;
        });
      };
      // Each bot's reading is shown as it arrives, whatever becomes of the others': a press on the
      // bot is held back only by a read of its own still out or failed.
      const arrived = (
        botId: string,
        view: BotView,
        own: number,
        entry: RawRecord | null,
        applied: boolean,
        appliedHash: string | null,
      ) => {
        if (resets !== this.resets) return;
        const gateway = answeredBy(readOn, ctx.readStamp());
        ctx.update((a) =>
          settleClear(
            this.patchBinding(a, botId, (b) =>
              b.evidence.attemptSeq !== null && b.evidence.attemptSeq > own
                ? b
                : this.binding(
                    botId,
                    entry,
                    view,
                    b,
                    startedAt,
                    own,
                    gateway,
                    applied,
                    appliedHash,
                  ),
            ),
          ),
        );
      };
      const [result, prefs] = await Promise.all([
        settle(
          this.readViews(
            bots.length > 0 ? bots.map((bot) => bot.id) : [""],
            failed,
            sent,
            readConfig,
            current,
            arrived,
          ),
        ),
        ctx.request("users.prefs.get", {}).then(asRecord, () => null),
      ]);
      if (failure) throw (failure as { error: unknown }).error;
      if (result === null) return;
      const { views, config } = result;
      // Checked before the preferences are read: another gateway's must never refill the maps
      // the reset cleared.
      if (resets !== this.resets) return;
      if (config) this.settingsRead = { seq, on: readOn, answer: config };
      this.readPrefs(prefs);
      const at = ctx.now();
      // Read before the gateway named itself on this connection, and named since: the read is its.
      const now = ctx.readStamp();
      const read =
        readOn.gatewayId === null &&
        now.target === readOn.target &&
        now.connectedAt === readOn.connectedAt
          ? { ...readOn, gatewayId: now.gatewayId }
          : readOn;
      // The gateway each bot's order was read from: known only on the connection it began on.
      const gateway = answeredBy(readOn, now);
      // Only a config the running gateway has applied says what it refuses now, and only while no
      // write has published refusals from a later read since this one began (#799).
      const refusals = appliedConfig(config) && refusalWrites === this.refusalWrites;
      if (config && appliedConfig(config)) this.appliedReads += 1;
      if (refusals) this.refusedOn = read.gatewayId;
      const showDefaults = this.showsDefaults(configSeq);
      ctx.update((a) => {
        // The catalog is kept only for the same gateway, named on both reads: one read on
        // another (an answer at the same address after a reconnect) is never shown beside this
        // read's stamp. The picker below reads this one's.
        const same =
          read.gatewayId !== null && a.readOn !== null && a.readOn.gatewayId === read.gatewayId;
        const composed = this.compose(
          a,
          config,
          views,
          same ? a.models : [],
          at,
          startedAt,
          seq,
          gateway,
          sent,
        );
        // A read sent after this one is shown: its defaults are newer.
        const defaults = showDefaults ? {} : { defaults: a.defaults, defaultModel: a.defaultModel };
        const shown = showDefaults ? endHeldBackups(composed) : composed;
        return settleClear({
          ...shown,
          ...defaults,
          // Otherwise the refusals read before stay (for the bots still listed).
          modelsRefused: refusals
            ? this.refusedIn(config, composed.bindings)
            : a.modelsRefused.filter((each) =>
                composed.bindings.some((b) => b.botId === each.botId),
              ),
          // Read from a config asked for after the addition's record was last set, or not at all.
          allowed:
            seq > this.allowedSeq ? settledAllowed(a.allowed, config, read.gatewayId) : a.allowed,
          ...(same ? {} : { modelsCut: initialAccountsState.modelsCut }),
          readOn: read,
        });
      });
      // The default bot's picker, the Model menu's rows (section 9), asked once the accounts are
      // published and in the same read, so it never overlaps another account read or what a
      // read is awaited for (a new bot's first task): the gateway refuses it alongside the reads
      // above ("Chat metadata access changed while preparing its metadata"). Not published after
      // a reset; a failed read keeps the rows there are.
      const defaultBot = bots.find((bot) => bot.isDefault)?.id ?? bots[0]?.id;
      // Kept while it is out: Create waits for it rather than overlap it (section 4).
      const picker = ctx
        .readAgain(
          () => ctx.request("models.list", defaultBot ? { agentId: defaultBot } : {}),
          current,
        )
        .catch(() => null);
      this.pickerRead = picker;
      const answer = await picker;
      if (this.pickerRead === picker) this.pickerRead = null;
      if (!current()) return;
      if (!Array.isArray(asRecord(answer)?.models)) {
        ctx.update((a) => ({ ...a, modelsStatus: "error" }));
        return;
      }
      const models = readCatalog(answer);
      const modelsCut = readPickerCuts(answer);
      ctx.update((a) => ({
        ...a,
        models,
        modelsCut,
        modelsStatus: "ready",
        firstBotModels: readFirstBotModels(answer, a.accounts, a.defaultModel),
      }));
    } catch (error) {
      // A failure of a read for another gateway is not this one's to show.
      if (resets !== this.resets) return;
      // Each bot whose order went unread says so on its own page, as after a failed Check now, and
      // the failure is the bot's newest attempt: a press begun before it sends nothing after it.
      // A config read that failed, or a connection that ended, left every bot's order unread.
      const cut = !current();
      const shared = cut || configFailed;
      const said = cut ? ACCOUNTS_READ_CUT_OFF : this.scrub(errorText(error));
      for (const bot of bots) {
        const own = failed.find((each) => each.botId === bot.id);
        if (own) this.readFailed(ctx, bot.id, own.seq, own.status, cut ? said : own.error);
        else if (shared) this.readFailed(ctx, bot.id, sent.get(bot.id) ?? seq, "failed", said);
      }
      // Its connection ended: the gateway's words from it are not published (they may echo what
      // was typed, and the sign-in's typed values are already forgotten). The screen says the
      // read didn't finish instead of waiting on it.
      if (cut) {
        ctx.update((a) =>
          a.status === "loading" ? { ...a, status: "error", error: ACCOUNTS_READ_CUT_OFF } : a,
        );
        return;
      }
      // While a sign-in lasts, its typed values are taken out of whatever comes back.
      const message = this.scrub(errorText(error));
      ctx.update((a) => ({ ...a, status: "error", error: message }));
    }
  }

  /**
   * One provider's full list for "View more" (section 9): `models.list {view: "all",
   * provider}` for the default bot, the same scope as the picker, read each time it is asked
   * for and given to the screen that asked. Nothing of it is kept. Its answer is refused, not
   * given, when the gateway was reset (another gateway) while it was read.
   */
  async readModelList(provider: string): Promise<ModelList> {
    const { ctx } = this;
    if (!ctx.connected()) throw new Error("Not connected to a gateway.");
    const resets = this.resets;
    const bots = ctx.bots();
    const defaultBot = bots.find((bot) => bot.isDefault)?.id ?? bots[0]?.id ?? "main";
    let list: ModelList;
    try {
      const answer = await ctx.request("models.list", {
        agentId: defaultBot,
        view: "all",
        provider,
      });
      const known = new Set(
        ctx
          .get()
          .models.filter((m) => m.provider === provider)
          .map((m) => m.id),
      );
      list = { status: "ready", ...readProviderCatalog(answer, provider, known) };
    } catch (error) {
      const refused =
        error instanceof GatewayProtocolRequestError && error.code === "INVALID_REQUEST";
      list = { status: refused ? "unsupported" : "error", error: this.scrub(errorText(error)) };
    }
    if (resets !== this.resets) throw new Error("The gateway changed while its models were read.");
    return list;
  }

  /**
   * Refresh in the Model menu (#565): ask the gateway to look for one provider's models again,
   * `models.list {agentId, provider, refresh: true}` (read access) for the default bot, the
   * picker's scope, and put the answer's rows in place of the provider's picker rows. Only a
   * person's press asks; a second press while one runs shares its answer. The answer is the
   * screen's alone, and is refused, not given, unless the gateway and connection `stamp` names
   * are the ones it was asked on and still are when it comes back.
   */
  refreshModels(provider: string, stamp: GatewayStamp): Promise<ModelRefresh> {
    const running = this.refreshing;
    if (running) {
      // Shared only with a press for the same provider on the same gateway and target.
      if (running.provider === provider && sameStamp(running.stamp, stamp)) return running.promise;
      if (running.provider === provider) return Promise.reject(new Error(MODELS_GATEWAY_CHANGED));
      return Promise.reject(
        new Error("Clawtrate is already looking for another provider's models."),
      );
    }
    const promise: Promise<ModelRefresh> = this.lookAgain(provider, stamp).finally(() => {
      if (this.refreshing?.promise === promise) this.refreshing = null;
      if (this.pickerRead === waited) this.pickerRead = null;
    });
    // Create waits for the whole refresh, its config read included, rather than overlap it.
    const waited = promise.catch(() => null);
    this.pickerRead = waited;
    this.refreshing = { provider, stamp, promise };
    return promise;
  }

  private async lookAgain(provider: string, stamp: GatewayStamp): Promise<ModelRefresh> {
    const { ctx } = this;
    // What is new or gone is against the menu the person pressed in: taken now, before any wait,
    // so an account read the refresh waits for can't bring a model in first and hide it.
    const pressed = ctx.get();
    const before = pressed.models.filter((m) => m.provider === provider).map((m) => m.id);
    const cutBefore = pressed.modelsCut.find((c) => c.provider === provider)?.total ?? null;
    // One deadline for the whole press: the wait for an account read, the config read and the
    // gateway's look share it, and nothing is asked once it has passed.
    // Measured on a monotonic clock, so a corrected wall clock (a time sync or a manual change)
    // can't stretch or cut it. That clock keeps counting while the device sleeps, so a refresh
    // that sleeps past its time is late on wake.
    // Every host has `performance.now()`, though React Native's types don't declare it.
    const clock =
      ctx.clock ?? (() => (globalThis as { performance?: { now(): number } }).performance!.now());
    const deadline = clock() + (ctx.refreshMs ?? REFRESH_MODELS_MS);
    const left = () => deadline - clock();
    const late: ModelRefresh = { status: "error", error: "The gateway didn't answer in time." };
    // An account read under way finishes first: the gateway refuses the picker beside it.
    const loading = this.loading;
    if (loading) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = await Promise.race([
        loading.then(
          () => true,
          () => true,
        ),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, left()));
        }),
      ]);
      clearTimeout(timer);
      if (!done) return late;
    }
    const resets = this.resets;
    const readOn = ctx.readStamp();
    const gone = () => {
      const now = ctx.readStamp();
      return (
        resets !== this.resets ||
        !ctx.connected() ||
        !sameStamp(now, readOn) ||
        now.connectedAt !== readOn.connectedAt
      );
    };
    // The menu's rows were read on this gateway, and the press was made on it.
    const shown = ctx.get().readOn;
    if (!ctx.connected() || !sameStamp(stamp, readOn) || !sameStamp(shown, readOn))
      throw new Error(MODELS_GATEWAY_CHANGED);
    const bots = ctx.bots();
    const defaultBot = bots.find((bot) => bot.isDefault)?.id ?? bots[0]?.id ?? "main";
    let answer: unknown;
    let config: RawRecord | null;
    try {
      // The config says whether the gateway declares the provider's models, and which models
      // its list for bots names; asked first, as the picker is never asked beside it.
      // Each request reads the time left once, both to decide whether to ask and as its timeout,
      // so none is sent once the deadline has passed.
      let ms = left();
      if (ms <= 0) return late;
      // A config read given up on was given the time left, so the deadline has passed, though
      // the clock may read a millisecond or more earlier than the request's timer.
      let timedOut = false;
      config = await ctx.request("config.get", {}, { timeoutMs: ms }).then(asRecord, (error) => {
        timedOut = error instanceof GatewayProtocolRequestTimeoutError;
        return null;
      });
      if (gone()) throw new Error(MODELS_GATEWAY_CHANGED);
      if (timedOut) return late;
      ms = left();
      if (ms <= 0) return late;
      const asked = ctx.request(
        "models.list",
        { agentId: defaultBot, provider, refresh: true },
        { timeoutMs: ms },
      );
      answer = await asked;
    } catch (error) {
      if (gone()) throw new Error(MODELS_GATEWAY_CHANGED, { cause: error });
      if (error instanceof Error && error.message === MODELS_GATEWAY_CHANGED) throw error;
      // A failure handled after the deadline is late too, though its own timer hadn't fired.
      const words =
        error instanceof GatewayProtocolRequestTimeoutError || left() <= 0
          ? "The gateway didn't answer in time."
          : this.scrub(errorText(error));
      return { status: "error", error: cleanLine(words, MAX_REFRESH_ERROR_CHARS) };
    }
    if (gone()) throw new Error(MODELS_GATEWAY_CHANGED);
    // An answer handled after the deadline, before its own timer fired, changes nothing.
    if (left() <= 0) return late;
    const found = readModelRefresh(
      answer,
      provider,
      before,
      declaredModels(config, provider),
      checksHostedList(config),
      // The rows are the default bot's picker, so its own list, or the default, filters them.
      limitsProvider(effectiveAllowlist(config, defaultBot), provider),
    );
    let result: ModelRefresh | null = null;
    ctx.update((a) => {
      // Only into the rows read on this same gateway.
      if (!sameStamp(a.readOn, readOn)) return a;
      const at = a.models.findIndex((m) => m.provider === provider);
      const others = a.models.filter((m) => m.provider !== provider);
      const kept = found.rows.slice(0, Math.max(0, MAX_CATALOG_MODELS - others.length));
      const models =
        at < 0
          ? [...others, ...kept]
          : [
              ...a.models.slice(0, at),
              ...kept,
              ...a.models.slice(at).filter((m) => m.provider !== provider),
            ];
      const cut = a.modelsCut.filter((c) => c.provider !== provider);
      if (kept.length < found.rows.length) cut.push({ provider, total: found.rows.length });
      result = found.compare(
        kept.map((m) => m.id),
        cutBefore,
      );
      return {
        ...a,
        models,
        modelsCut: cut.slice(0, MAX_KEY_PROVIDERS),
        ...(config ? { modelAllowlist: readModelAllowlist(config) } : {}),
      };
    });
    if (result === null) throw new Error(MODELS_GATEWAY_CHANGED);
    return result;
  }

  /**
   * Every bot's view, in chunks; each one read goes to `arrived` as it answers, and each bot whose
   * read fails or is unavailable goes in `failed`. Each chunk takes its number as it is sent, and
   * stamps its bots with it (`sent`): a later chunk goes out after the earlier ones settle, maybe
   * after a press's read before its send. Each chunk reads the config beside its statuses, and a
   * config read asked again sends them again with it, so a binding never pairs one revision's
   * model with another's order (#944). Returns the views and the config they were all read beside.
   */
  private async readViews(
    botIds: string[],
    failed: BotReadFailure[],
    sent: Map<string, number>,
    readConfig: () => Promise<RawRecord | null>,
    current: () => boolean,
    arrived: (
      botId: string,
      view: BotView,
      seq: number,
      entry: RawRecord | null,
      applied: boolean,
      appliedHash: string | null,
    ) => void,
  ): Promise<{ views: Map<string, BotView>; config: RawRecord | null }> {
    const views = new Map<string, BotView>();
    let config: RawRecord | null = null;
    // Every request of the chunk is answered before a failure ends the read, so nothing of it is
    // still out when a Refresh that waits for the read asks (#565); no later chunk starts.
    const readChunk = async (chunk: string[]) => {
      const { seq, settled, read } = await this.ctx.readAgain<{
        seq: number;
        settled: PromiseSettledResult<BotView>[];
        read: RawRecord | null;
      }>(() => {
        const { seq, out } = this.statusRead(this.ctx, chunk, () => {
          const settings = readConfig();
          // Awaited only once a status answers: a refusal before then would go unhandled. The
          // awaits below still see it.
          settings.catch(() => {});
          return Promise.allSettled(
            chunk.map((agentId) =>
              // A read refused while the gateway rebuilds its catalogue is asked again (2026.12.1).
              this.ctx
                .supersededAgain(
                  () =>
                    this.ctx.request("models.authStatus", {
                      ...(agentId ? { agentId } : {}),
                      refresh: true,
                    }),
                  current,
                )
                .then(async (answer) => {
                  const read = await settings;
                  const entry = entryOf(read, agentId);
                  // The bot's own provider first, so its account stays within the caps (#823).
                  const view = readBotView(answer, this.providerFor(agentId, entry, read));
                  if (read !== null && agentId && !view.unavailable)
                    arrived(
                      agentId,
                      view,
                      seq,
                      entry,
                      appliedConfig(read),
                      appliedConfigHashOf(read),
                    );
                  return view;
                }),
            ),
          ).then(async (settled) => ({ settled, read: await settings }));
        });
        for (const botId of chunk) sent.set(botId, seq);
        return out.then((each) => ({ ...each, seq }));
      }, current);
      config = read;
      let first: unknown = null;
      for (let j = 0; j < chunk.length; j += 1) {
        const botId = chunk[j]!;
        const each = settled[j]!;
        let view: BotView;
        try {
          if (each.status === "rejected") throw each.reason;
          view = each.value;
        } catch (error) {
          failed.push({ botId, seq, status: "failed", error: this.scrub(errorText(error)) });
          first ??= error;
          continue;
        }
        // Not a reading: the last good one stands, and the screens say why there is none.
        if (view.unavailable) {
          failed.push({ botId, seq, status: "unavailable", error: view.unavailable });
          first ??= new Error(
            `The gateway says its account status is unavailable (${view.unavailable}).`,
          );
          continue;
        }
        views.set(botId, view);
      }
      if (first !== null) throw first;
      return read?.hash;
    };
    // A few bots at a time. Sharing is decided only from refreshed answers (row 33).
    const chunks: { bots: string[]; hash: unknown }[] = [];
    for (let i = 0; i < botIds.length; i += ACCOUNT_READ_CONCURRENCY) {
      const bots = botIds.slice(i, i + ACCOUNT_READ_CONCURRENCY);
      chunks.push({ bots, hash: await readChunk(bots) });
    }
    // The page's default, refusals and limits come from one revision, so every bot's row must too:
    // a chunk that read another revision than the last is read again, once.
    const newest = chunks.at(-1)!.hash;
    for (const { bots, hash } of chunks) {
      if (hash !== newest && (await readChunk(bots)) !== newest)
        throw new Error(ACCOUNTS_CONFIG_CHANGED);
    }
    return { views, config };
  }

  private readPrefs(prefs: RawRecord | null): void {
    const entries = asRecord(prefs?.entries);
    if (!entries) return;
    for (const [key, value] of Object.entries(entries)) {
      // Each entry is bounded here, where it enters: an id Clawtrate could have written, a known value.
      if (key.startsWith(KIND_PREF_PREFIX) && KIND_RECORDS.includes(value as KindRecord)) {
        const id = prefProfileId(key.slice(KIND_PREF_PREFIX.length));
        if (id) this.remember(this.kinds, id, value as KindRecord, MAX_ACCOUNTS);
      } else if (key.startsWith(INTENT_PREF_PREFIX)) {
        const bot = prefBotId(key.slice(INTENT_PREF_PREFIX.length));
        const intent = readIntent(value);
        if (bot && intent) this.remember(this.intents, bot, intent, MAX_ACCOUNTS);
      }
    }
  }

  private remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value!);
  }

  /** The state from one read of config, every bot's view and the catalogue. */
  private compose(
    previous: AccountsState,
    config: RawRecord | null,
    views: Map<string, BotView>,
    catalog: AccountsState["models"],
    at: number,
    startedAt: number = at,
    seq: number | null = null,
    gateway: string | null = null,
    sent: ReadonlyMap<string, number> | null = null,
  ): AccountsState {
    const root = asRecord(config?.config) ?? {};
    const agents = asRecord(root.agents) ?? {};
    const entries = asRecord(agents.entries) ?? {};
    const defaults = asRecord(agents.defaults) ?? {};
    const defaultModel = readModelConfig(defaults.model).primary;
    const main = asRecord(entries.main);
    const mainShared =
      (views.has("main") || views.has("")) && !declaresSeparateMainStore(config, main);
    // With only canonical main, a saved credential is already in the store a new bot inherits.
    const accounts = mergeAccounts(
      views,
      this.kinds,
      mainShared && views.size === 1 ? (views.has("main") ? "main" : "") : null,
    );
    const modelDefaults = this.readDefaults(config);
    const roster = this.ctx.bots();
    const defaultModelAccounts = accounts
      .filter(
        (account) =>
          !account.keptBy &&
          roster.length > 0 &&
          roster.every((bot) => {
            const view = views.get(bot.id);
            return (
              view?.unavailable === null &&
              view.profiles.some(
                (profile) => profile.id === account.id && usableDefaultsAccount(profile.status),
              )
            );
          }),
      )
      .map((account) => account.id);
    const anyView = views.get("main") ?? [...views.values()][0];
    const bindings = [...views.keys()].filter(Boolean).map((botId) => {
      const before = previous.bindings.find((each) => each.botId === botId);
      // Numbered as its own request was sent.
      const own = sent?.get(botId) ?? seq;
      // A bot's order read since this one began, by Check now or a press, stays as it was read,
      // and so does a failure of one begun since.
      if (own !== null && before?.evidence.attemptSeq != null && before.evidence.attemptSeq > own)
        return before;
      return this.binding(
        botId,
        asRecord(entries[botId]),
        views.get(botId)!,
        before,
        startedAt,
        own,
        gateway,
        appliedConfig(config),
        appliedConfigHashOf(config),
      );
    });
    return {
      ...previous,
      status: "ready",
      error: null,
      readAt: at,
      labels: this.ctx.admin(),
      defaultModel,
      defaults: modelDefaults,
      defaultModelAccounts,
      // A read of the gateway's standard shared store (row 33).
      mainShared,
      accounts,
      methods: [
        ...readMethods(anyView?.capabilities ?? []),
        ...setupTokenMethods(
          anyView?.capabilities ?? [],
          this.setupTokenEnabled() && this.ctx.offers(SETUP_AUTH_START),
        ),
      ].slice(0, MAX_SIGNIN_METHODS),
      keyProviders: readKeyProviders(anyView),
      models: catalog,
      modelAllowlist: readModelAllowlist(config),
      bindings,
    };
  }

  /** The bots of `bindings` whose own model their model list refuses (#799), from `config`. */
  private refusedIn(config: RawRecord | null, bindings: BotBinding[]): RefusedBotModel[] {
    const version = this.ctx.serverVersion?.() ?? null;
    return bindings.flatMap(({ botId }) => {
      const refused = ownModelRefusal(config, botId, version);
      return refused ? [{ botId, ...refused }] : [];
    });
  }

  /**
   * The provider to keep ahead of the view cap for `botId`: its saved entry's provider, or the
   * retained binding's when an unapplied removal still matches the running gateway's revision.
   */
  private providerFor(
    botId: string,
    entry: RawRecord | null,
    config: RawRecord | null,
  ): string | null {
    const own = providerOf(entry);
    if (own || appliedConfig(config)) return own;
    const hash = appliedConfigHashOf(config);
    if (hash === null || this.bindingRevisions.get(botId) !== hash) return null;
    return this.ctx.get().bindings.find((each) => each.botId === botId)?.provider ?? null;
  }

  private binding(
    botId: string,
    entry: RawRecord | null,
    view: BotView,
    before: BotBinding | undefined,
    at: number,
    seq: number | null = null,
    gateway: string | null = null,
    applied = true,
    appliedHash: string | null = null,
  ): BotBinding {
    // An account counts for a bot only if that bot's own view lists it: one another bot keeps is not its.
    const listed = new Set(view.profiles.map((profile) => profile.id));
    const saved = readModelConfig(entry?.model);
    // A saved file the running gateway hasn't applied (`appliedConfigHash`) may lack a model the
    // gateway still runs. Keep an earlier binding only when it was read from that same applied
    // revision; otherwise say the change is waiting instead of naming a model (#1279).
    let primary = saved.primary;
    let fallbacks = saved.fallbacks;
    let waiting = false;
    if (applied) {
      if (appliedHash !== null)
        this.remember(this.bindingRevisions, botId, appliedHash, MAX_ACCOUNTS);
      else this.bindingRevisions.delete(botId);
    } else if (saved.primary === null) {
      if (
        before &&
        before.mode !== "waiting" &&
        appliedHash !== null &&
        this.bindingRevisions.get(botId) === appliedHash
      ) {
        primary = before.primary;
        fallbacks = before.fallbacks;
      } else {
        this.bindingRevisions.delete(botId);
        primary = null;
        fallbacks = null;
        waiting = true;
      }
    } else {
      this.bindingRevisions.delete(botId);
    }
    const ref = waiting ? null : parseModelRef(primary);
    const intent = this.intents.get(botId) ?? null;
    const mode: BotBinding["mode"] = waiting
      ? "waiting"
      : !ref
        ? "default-model"
        : ref.account
          ? "account"
          : "gateway";
    const order: StoredOrder | null = ref ? (view.orders[ref.provider] ?? null) : null;
    const base = {
      account: ref?.account ?? null,
      provider: ref?.provider ?? null,
      mode,
    };
    return {
      botId,
      primary,
      provider: base.provider,
      model: ref?.model ?? null,
      account: base.account,
      mode,
      fallbacks,
      suffixLost: mode === "gateway" && intent?.mode === "account",
      accountMissing: mode === "account" && !listed.has(base.account!),
      effort: typeof entry?.thinkingDefault === "string" ? entry.thinkingDefault : null,
      fast: readFastMode(entry?.fastModeDefault),
      order,
      evidence: evaluateOrder(
        before?.evidence ?? unreadEvidence,
        base,
        order,
        base.account !== null && listed.has(base.account),
        at,
        seq,
        gateway,
        ref !== null && view.providers.includes(ref.provider),
      ),
      // Clawtrate set this bot's account (its own record says so) and the gateway's model has no
      // explicit fallback list: the empty list it writes did not land, then or since a restart.
      fallbacksUnwritten:
        this.unwritten.has(botId) || (intent !== null && ref !== null && fallbacks === null),
    };
  }

  /**
   * Read one bot's order again ("Check now", the page's timer, after a
   * sign-in): `models.authStatus {agentId, refresh: true}` and its model. A
   * read that fails keeps the last confirmation and says when it was.
   */
  async checkLock(botId: string): Promise<void> {
    const { ctx } = this;
    const before = ctx.get().bindings.find((each) => each.botId === botId);
    if (!before) return this.load();
    ctx.update((a) =>
      this.patchBinding(a, botId, (b) => ({
        ...b,
        evidence: {
          ...b.evidence,
          status: b.evidence.checkedAt === null ? "reading" : b.evidence.status,
        },
      })),
    );
    // A failure is said on the binding by the read itself.
    await this.readOrder(botId, before, ctx).catch(() => {});
  }

  /**
   * A read that failed, or that the gateway answered as unavailable: said on the binding, unless a
   * read begun after it has been applied since, shown or failed. The last confirmation stands, with
   * its time, and the failure's number keeps any read begun before it from publishing over it.
   */
  private readFailed(
    ctx: AccountsContext,
    botId: string,
    seq: number,
    status: "failed" | "unavailable",
    error: string,
  ): void {
    ctx.update((a) =>
      this.patchBinding(a, botId, (b) =>
        // At its own number: this read was shown as it arrived, before the rest of its load failed.
        b.evidence.attemptSeq !== null && b.evidence.attemptSeq >= seq
          ? b
          : { ...b, evidence: { ...b.evidence, status, error, attemptSeq: seq } },
      ),
    );
  }

  /**
   * Another reader's read of one bot's account status (the machines page's inventory), sent by
   * `send` through `statusRead`: it is never applied here, so a press begun before it sends nothing
   * after it.
   */
  readStatus(botId: string, send: () => Promise<unknown>): Promise<unknown> {
    return this.statusRead(this.ctx, [botId], send).out;
  }

  /**
   * The one way a read of a bot's status goes out (`models.authStatus`, from every caller): its
   * number is taken, `send` issues its requests, and only then is the stamp published
   * (`startedSeq`). Nothing runs between the number and the send, so a read that a subscriber
   * starts from that publish takes a later number and goes out after this one: the stamps' order
   * is the order the reads were sent.
   */
  private statusRead<T>(
    ctx: AccountsContext,
    botIds: readonly string[],
    send: () => T,
  ): { seq: number; out: T } {
    const seq = this.nextSeq();
    const out = send();
    this.started(ctx, botIds, seq);
    return { seq, out };
  }

  /** Each of `botIds` has a read sent, numbered `seq`: stamped as sent, not as applied. */
  private started(ctx: AccountsContext, botIds: readonly string[], seq: number): void {
    ctx.update((a) => ({
      ...a,
      bindings: a.bindings.map((b) =>
        botIds.includes(b.botId) && (b.evidence.startedSeq ?? 0) < seq
          ? { ...b, evidence: { ...b.evidence, startedSeq: seq } }
          : b,
      ),
    }));
  }

  /**
   * One read of a bot's order and model, published as its binding, stamped with when it began.
   * An older read that answers after a newer one has published or failed publishes nothing: what
   * the page shows is never older than what it showed. Returns the bot's view, whether it was
   * published (`applied`), and the gateway that answered it (`answeredBy`), or null when the
   * gateway says its account status is unavailable (said on the binding). An answer with no
   * account status in it throws (`NO_ACCOUNT_STATUS`): it is a failed read, never an empty order.
   * A read that fails is said on the binding, as Check now says it, and thrown. The result carries
   * the read's number (`statusRead`).
   */
  private async readOrder(
    botId: string,
    before: BotBinding,
    ctx: AccountsContext,
    at: number = ctx.now(),
  ): Promise<{ view: BotView; applied: boolean; gateway: string | null; seq: number } | null> {
    const on = ctx.readStamp();
    const { seq, out } = this.statusRead(ctx, [botId], () =>
      Promise.all([
        // Asked again while the gateway refuses it as superseded (2026.12.1), on this connection.
        ctx.supersededAgain(
          () => ctx.request("models.authStatus", { agentId: botId, refresh: true }),
          () => ctx.connected(),
        ),
        ctx.request("config.get", {}).then(asRecord),
      ]),
    );
    let view: BotView;
    let config: RawRecord | null;
    let entry: RawRecord | null;
    try {
      let answer: unknown;
      [answer, config] = await out;
      entry = entryOf(config, botId);
      view = readBotView(answer, this.providerFor(botId, entry, config));
    } catch (error) {
      this.readFailed(ctx, botId, seq, "failed", this.scrub(errorText(error)));
      throw error;
    }
    if (view.unavailable) {
      this.readFailed(ctx, botId, seq, "unavailable", view.unavailable);
      return null;
    }
    const gateway = answeredBy(on, ctx.readStamp());
    let applied = false;
    ctx.update((a) => {
      const current = a.bindings.find((each) => each.botId === botId) ?? before;
      if (current.evidence.attemptSeq !== null && current.evidence.attemptSeq > seq) return a;
      applied = true;
      const next = this.binding(
        botId,
        entry,
        view,
        current,
        at,
        seq,
        gateway,
        appliedConfig(config),
        appliedConfigHashOf(config),
      );
      return settleClear({
        ...a,
        bindings: a.bindings.map((each) => (each.botId === botId ? next : each)),
      });
    });
    return { view, applied, gateway, seq };
  }

  /**
   * Unlock, or Clear a kept order (#660): the person's press, after its confirmation, with the id
   * its screen chose. The order is read first, and the press goes on only while the bot's own
   * stored order for `provider` still names `account` alone, the order the confirmation showed.
   * Then `models.authOrderSet {provider, agentId}` with no account ids (`operator.admin`), which
   * clears it on the running gateway on OpenClaw 2026.10.6 and 2026.11.10 alike, and the order
   * read again: the outcome is `cleared` only when that read finds no stored order. One press at a
   * time: another while one is under way sends nothing (for the same bot and provider it leaves
   * the first's line; for another it is refused). `beforeSend` as for `changeAccount`; after
   * another gateway (`reset`) nothing more is sent or published.
   */
  async clearOrder(
    id: string,
    botId: string,
    provider: string,
    account: string,
    kind: OrderClear["kind"],
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin(kind === "unlock" ? "Unlocking a bot" : "Clearing a bot's order");
    const under = this.clearing;
    if (under) {
      if (under.botId === botId && under.provider === provider) return;
      throw new Error("Another Unlock or Clear order is under way. Try again when it has ended.");
    }
    const mine = { botId, provider };
    this.clearing = mine;
    try {
      await this.pressClear(id, botId, provider, account, kind, beforeSend);
    } finally {
      if (this.clearing === mine) this.clearing = null;
    }
  }

  /**
   * Until the newest read of `botId` sent after read `after` has answered or failed, at most
   * `UNLOCK_NEWER_READ_WAIT_MS`, or `ended()` says the press no longer belongs here (#1234). A read
   * sent before `after` never delays it. The bound is its own timer, not the clock, so a clock set
   * back can't lengthen it; it looks again every `NEWER_READ_POLL_MS` and leaves no timer behind.
   * "none": no newer read was out. "answered": the one waited on ended, on a binding still here.
   * Anything else (the bound passed, the binding or its stamp gone, `ended()`) confirms nothing.
   */
  private async newerRead(
    botId: string,
    after: number,
    ended: () => boolean,
  ): Promise<"none" | "answered" | "expired" | "gone" | "ended"> {
    const { ctx } = this;
    const evidence = () => ctx.get().bindings.find((each) => each.botId === botId)?.evidence;
    const waitedOn = evidence()?.startedSeq ?? null;
    if (waitedOn === null || waitedOn <= after || (evidence()!.attemptSeq ?? 0) >= waitedOn)
      return "none";
    if (ended()) return "ended";
    let expired = false;
    const bound = setTimeout(() => (expired = true), UNLOCK_NEWER_READ_WAIT_MS);
    try {
      for (;;) {
        // The bound first: an answer applied after it passed, before this look, is too late.
        if (expired) return "expired";
        if (ended()) return "ended";
        const now = evidence();
        // The bot dropped from the list, the accounts read again without it: no answer to wait on.
        if (now?.startedSeq == null || now.startedSeq < waitedOn) return "gone";
        if ((now.attemptSeq ?? 0) >= now.startedSeq) return "answered";
        await new Promise<void>((resolve) => setTimeout(resolve, NEWER_READ_POLL_MS));
      }
    } finally {
      clearTimeout(bound);
    }
  }

  private async pressClear(
    id: string,
    botId: string,
    provider: string,
    account: string,
    kind: OrderClear["kind"],
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    const resets = this.resets;
    const base = this.ctx;
    const live = () => this.resets === resets;
    const gatewayId = base.gatewayNow();
    let sentSeq: number | null = null;
    let checkedSeq: number | null = null;
    let checkedAt: number | null = null;
    const publish = (patch: Pick<OrderClear, "status" | "error">) => {
      if (!live()) return;
      const error = patch.error === null ? null : this.scrub(patch.error).slice(0, 400);
      // An unsure ending meets the newest read the page shows in the same update: one begun since
      // the send that finds the order gone settles it, and the bot's evidence with it.
      base.update((a) =>
        settleClear({
          ...a,
          clear: {
            id,
            gatewayId,
            botId,
            provider,
            kind,
            account,
            ...patch,
            error,
            at: base.now(),
            sentSeq,
            checkedSeq,
            checkedAt,
          },
        }),
      );
    };
    const { ctx: checked, check } = this.checked(beforeSend);
    const ctx: AccountsContext = {
      ...checked,
      update: (change) => {
        if (live()) base.update(change);
      },
    };
    const holds = (view: BotView) => {
      const order = view.orders[provider];
      return order?.stored === true && order.ids.length === 1 && order.ids[0] === account;
    };
    publish({ status: "sending", error: null });
    const before = base.get().bindings.find((each) => each.botId === botId);
    if (!before) {
      publish({ status: "unsent", error: "The bot is no longer listed." });
      return;
    }
    let first: Awaited<ReturnType<AccountsEngine["readOrder"]>>;
    try {
      // A failure is said on the bot's page by the read itself, as Check now says it.
      first = await this.readOrder(botId, before, ctx);
    } catch (error) {
      publish({ status: "unsent", error: errorText(error) });
      return;
    }
    if (first === null) {
      publish({ status: "unsent", error: "The gateway says its account status is unavailable." });
      return;
    }
    const firstSeq = first.seq;
    // An answer that doesn't list the provider says nothing of its order: nothing is sent.
    if (!first.view.providers.includes(provider)) {
      publish({ status: "unsent", error: providerNotListed(provider) });
      return;
    }
    // A read of the bot sent after this one and still out: the press waits for it, at most
    // `UNLOCK_NEWER_READ_WAIT_MS`, and then decides on what it answered (#1234). Another gateway
    // since, or the connection's check failing, ends the wait at once. Only a newer read that
    // answered lets the press go on: any other ending sends nothing.
    let refusedBy: unknown = null;
    const waited = await this.newerRead(botId, firstSeq, () => {
      if (!live()) return true;
      try {
        check();
        return false;
      } catch (error) {
        refusedBy = error;
        return true;
      }
    });
    if (waited !== "none" && waited !== "answered") {
      publish({
        status: "unsent",
        error: refusedBy === null ? unconfirmedOrder(kind) : errorText(refusedBy),
      });
      return;
    }
    // A read begun after this one may have been shown meanwhile (Check now, a load, another
    // device's change): the press acts on the newest the page has, never on one it superseded.
    const latest = base.get().bindings.find((each) => each.botId === botId);
    if (
      latest?.evidence.attemptSeq != null &&
      latest.evidence.attemptSeq > firstSeq &&
      latest.evidence.startedSeq === latest.evidence.attemptSeq &&
      latest.provider === provider &&
      !latest.evidence.providerRead
    ) {
      publish({ status: "unsent", error: providerNotListed(provider) });
      return;
    }
    // Any read of the bot sent after this one (a load, Check now, a sign-in's read): only once the
    // newest of them has been applied here as a reading may the press go on. Still out or failed,
    // it confirmed nothing, so nothing is sent: what this rests on is when each read was sent,
    // never whether a failure was recorded.
    const started = latest?.evidence.startedSeq ?? null;
    if (started !== null && started > firstSeq && latest!.evidence.readSeq !== started) {
      publish({ status: "unsent", error: unconfirmedOrder(kind) });
      return;
    }
    // Any attempt begun after it, shown or failed, for any provider: the press goes on only while
    // what the page took last still shows the bot's own stored order for `provider` naming
    // `account` alone. A failed read may have moved the bot without a reading of that order.
    const newer =
      latest !== undefined &&
      Math.max(latest.evidence.attemptSeq ?? 0, latest.evidence.readSeq ?? 0) > firstSeq;
    const superseded =
      newer &&
      !(
        latest.provider === provider &&
        latest.evidence.providerRead &&
        latest.order?.stored === true &&
        latest.order.ids.length === 1 &&
        latest.order.ids[0] === account
      );
    if (!holds(first.view) || superseded) {
      publish({ status: "moved", error: null });
      return;
    }
    // Another gateway since (`reset`): nothing is sent, whatever the caller checks.
    if (!live()) return;
    try {
      // The host's check, at once before the send: a connection changed since is said as unsent.
      check();
    } catch (error) {
      publish({ status: "unsent", error: errorText(error) });
      return;
    }
    let refused: string | null = null;
    let lost: string | null = null;
    sentSeq = this.nextSeq();
    try {
      await ctx.request(
        "models.authOrderSet",
        { provider, agentId: botId },
        { timeoutMs: ORDER_CLEAR_WAIT_MS },
      );
    } catch (error) {
      if (isRefusal(error)) refused = errorText(error);
      else lost = errorText(error);
    }
    // Null when the read after failed, or the gateway said its status is unavailable.
    let after: Awaited<ReturnType<AccountsEngine["readOrder"]>> = null;
    const afterAt = base.now();
    let onConnection = true;
    try {
      // The connection the press was sent on, still: a read on another says nothing of this one.
      check();
    } catch (error) {
      // Nothing read: as Check now says a failed read.
      onConnection = false;
      this.readFailed(ctx, botId, this.nextSeq(), "failed", this.scrub(errorText(error)));
    }
    // Its number and time are the ones the line and the announcement name, one each. A failure is
    // said on the bot's page by the read itself.
    if (onConnection) after = await this.readOrder(botId, before, ctx, afterAt).catch(() => null);
    const afterSeq = after?.seq ?? null;
    // What the gateway's reads say of the order since the send: the read after it while the page
    // still shows it as its newest, answered by the gateway the press was sent to and listing the
    // provider; when the page took a newer one instead (before the read after, or between its
    // publishing and now), or the read after failed, the newest read the page shows, only when it
    // began after the send, is the newest attempt (none failed since) and is as good. Anything
    // else is no reading: the press can't say the order is gone.
    const now = base.get().bindings.find((each) => each.botId === botId)?.evidence;
    const newest = afterSeq !== null && now?.readSeq === afterSeq && now.attemptSeq === afterSeq;
    const decided = ((): { gone: boolean; seq: number; at: number | null } | null => {
      if (after?.applied && newest) {
        const { view, gateway } = after;
        if (gatewayId === null || gateway !== gatewayId || !view.providers.includes(provider))
          return null;
        return { gone: view.orders[provider]?.stored !== true, seq: after.seq, at: afterAt };
      }
      const b = base.get().bindings.find((each) => each.botId === botId);
      const e = b?.evidence;
      if (
        !b ||
        !e ||
        e.readSeq === null ||
        e.readSeq <= (sentSeq ?? Infinity) ||
        e.attemptSeq !== e.readSeq ||
        gatewayId === null ||
        e.readGateway !== gatewayId ||
        !e.providerRead ||
        b.provider !== provider
      )
        return null;
      return { gone: b.order?.stored !== true, seq: e.readSeq, at: e.checkedAt };
    })();
    // The gateway's read decides before its answer does: a refusal whose order is gone is cleared.
    if (decided?.gone) {
      checkedSeq = decided.seq;
      checkedAt = decided.at;
      // The person's own unlock: not a lock lost, so no "The lock is gone" for it, and no lock to
      // remember either, so a later read that fails doesn't bring "Locked, as of …" back.
      // Only while the page still shows that read: a newer one that confirmed a lock keeps it.
      ctx.update((a) =>
        this.patchBinding(a, botId, (b) =>
          b.evidence.readSeq === decided.seq && b.provider === provider
            ? { ...b, evidence: { ...b.evidence, lostAt: null, lastMatchAt: null } }
            : b,
        ),
      );
      publish({ status: "cleared", error: null });
    } else if (refused !== null) publish({ status: "refused", error: refused });
    else if (lost !== null) publish({ status: "unanswered", error: lost });
    else if (decided === null) publish({ status: "unread", error: null });
    else publish({ status: "kept", error: null });
  }

  /** The next number in the order reads and sends began (`seq`). */
  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private patchBinding(
    a: AccountsState,
    botId: string,
    change: (binding: BotBinding) => BotBinding,
  ): AccountsState {
    return {
      ...a,
      bindings: a.bindings.map((each) => (each.botId === botId ? change(each) : each)),
    };
  }

  // Access -------------------------------------------------------------------------------

  private requireAdmin(what: string): void {
    if (!this.ctx.connected()) throw new Error("Not connected to the gateway.");
    if (!this.ctx.admin()) throw new AdminNeededError(what);
  }

  // Sign-ins ---------------------------------------------------------------------------

  /** The bot a sign-in is started for: `main` when its sign-ins are shared, else the one named. */
  signInTarget(botId: string | null): string {
    const bots = this.ctx.bots();
    if (this.ctx.get().mainShared) return "main";
    return botId ?? bots.find((bot) => bot.isDefault)?.id ?? bots[0]?.id ?? "main";
  }

  private setupTokenEnabled(): boolean {
    return this.ctx.setupTokenSignIn?.() ?? SETUP_TOKEN_SIGN_IN_ENABLED;
  }

  /** Start one of the gateway's sign-ins (`models.authLogin`) and follow it (`wizard.next`). */
  async startSignIn(methodId: string, botId: string | null, cancelId?: string): Promise<void> {
    this.requireAdmin("Connecting an account");
    if (methodId === SETUP_TOKEN_METHOD && !this.setupTokenEnabled())
      throw new Error("Connecting a Claude plan isn't available in this version.");
    const method = this.ctx.get().methods.find((each) => each.id === methodId);
    if (!method) throw new Error("The gateway does not offer that sign-in.");
    const active = this.ctx.get().signIn;
    if (active && isActive(active)) throw new Error("A sign-in is already under way here.");
    const forBot = this.signInTarget(botId);
    await this.begin(
      {
        id: `clawtrate-${this.ctx.randomId()}`,
        method: method.id,
        provider: method.provider,
        label: method.label,
        flow: method.flow,
        forBot,
        keptOnly: !this.ctx.get().mainShared,
        stage: "starting",
        step: null,
        error: null,
        cancelling: false,
        saving: false,
        startedAt: this.ctx.now(),
        result: null,
        byKey: method.flow === "key",
        known: [],
        cancelUnknown: false,
        unsure: false,
      },
      null,
      false,
      cancelId,
    );
  }

  /**
   * Run a sign-in to its end or to a step that waits for the person. `key`
   * answers the first sensitive step of an API key sign-in, then is dropped.
   */
  private async begin(
    signIn: SignInState,
    key: string | null,
    untilEnd: boolean,
    cancelId?: string,
  ): Promise<void> {
    const { ctx } = this;
    this.endConfirmation();
    this.letGo(ctx.get().signIn);
    const named = cancelId && cancelId.length <= MAX_SIGNIN_CANCEL_ID_CHARS ? cancelId : null;
    // A cancel sent for an earlier attempt can arrive after this one starts: a reused ID names
    // neither, so it never ends the replacement.
    this.signInCancel =
      named && named !== this.lastCancelRequest ? { attempt: signIn.id, request: named } : null;
    if (named) this.lastCancelRequest = named;
    const before = this.accountsOf(signIn.provider);
    this.forgetSecrets();
    if (key !== null) this.holdSecret(key);
    ctx.update((a) => ({
      ...a,
      // The starting screen's own id, so it can tell this sign-in from another screen's.
      signIn: { ...signIn, known: before, ...(named ? { request: named } : {}) },
    }));
    try {
      if (signIn.flow === "token") {
        if (!(await this.startSetupSignIn(signIn))) return;
      } else
        await ctx.request("models.authLogin", {
          sessionId: signIn.id,
          authChoice: signIn.method,
          ...(ctx.bots().length > 0 ? { agentId: signIn.forBot } : {}),
        });
    } catch (error) {
      if (!isRefusal(error)) {
        this.setSignIn(signIn.id, {
          stage: "ended",
          error: ctx.connected() ? "The gateway didn’t confirm that the sign-in started." : null,
        });
        if (ctx.connected()) await this.afterSignIn(signIn.id, before);
        else this.forgetSecrets();
        return;
      }
      const message = this.scrub(errorText(error));
      const current = ctx.get().signIn;
      if (current?.id === signIn.id && isActive(current)) {
        this.setSignIn(signIn.id, { stage: isBusy(message) ? "busy" : "failed", error: message });
        if (this.modelBefore?.id === signIn.id) this.modelBefore = null;
        this.forgetSecrets();
      }
      return;
    }
    await this.paused((pause) => this.follow(signIn.id, null, key, before, pause), untilEnd);
  }

  private async startSetupSignIn(signIn: SignInState): Promise<boolean> {
    const { ctx } = this;
    // A token the earlier sign-in saved is told from this one's only before this one can save.
    this.dropLeftover();
    await this.leftoverDrop;
    const opened = ctx.readStamp();
    const config = asRecord(asRecord(await ctx.request("config.get", {}))?.config);
    const current = ctx.get().signIn;
    if (current?.id !== signIn.id || !isActive(current)) return false;
    const now = ctx.readStamp();
    if (
      !config ||
      !ctx.connected() ||
      !sameStamp(opened, now) ||
      opened.connectedAt !== now.connectedAt
    )
      throw new Error("Clawtrate could not read the bot's model on this connection.");

    const entries = asRecord(asRecord(config.agents)?.entries);
    const model = readModelConfig(asRecord(entries?.[signIn.forBot])?.model).primary;
    this.modelBefore = { id: signIn.id, model, gateway: now.gatewayId };
    const reply = ctx.request(SETUP_AUTH_START, {
      sessionId: signIn.id,
      authChoice: "setup-token",
      agentId: signIn.forBot,
    });
    const starting = { id: signIn.id, reply };
    this.setupStarting = starting;
    try {
      await reply;
      const admitted = ctx.get().signIn;
      return admitted?.id === signIn.id && isActive(admitted) && !admitted.cancelling;
    } finally {
      if (this.setupStarting === starting) this.setupStarting = null;
    }
  }

  /**
   * Run `follow` and resolve when it pauses for the person (a code to enter,
   * a field to fill) or ends; with `untilEnd`, only when it ends.
   */
  private paused(run: (pause: () => void) => Promise<void>, untilEnd = false): Promise<void> {
    return new Promise<void>((resolve) => {
      void run(untilEnd ? () => undefined : resolve).finally(resolve);
    });
  }

  /** Accounts of a provider as last read: what a sign-in is compared against. */
  private accountsOf(provider: string): string[] {
    return this.ctx
      .get()
      .accounts.filter((a) => a.provider === provider)
      .map((a) => a.id);
  }

  private setSignIn(id: string, patch: Partial<SignInState>): void {
    const clean = this.scrubbed(patch);
    this.ctx.update((a) => (a.signIn?.id === id ? { ...a, signIn: { ...a.signIn, ...clean } } : a));
  }

  /** Hold what the person typed, for the life of this sign-in, to take it out of what comes back. */
  private holdSecret(value: string): void {
    // Measured as it is kept: what `owners.ts` registers for each.
    const fits = (form: string) => serializedLength(form) <= MAX_SECRET_JSON_CHARS;
    const whole = wholeForms(value).filter(fits);
    const derived = secretForms(value).filter((form) => fits(form) && !whole.includes(form));
    // The whole value first, so nothing derived from it pushes it out; what is derived
    // (an address's query values) only while there is room.
    const kept = [...whole, ...this.secrets.filter((form) => !whole.includes(form))];
    for (const form of derived) if (!kept.includes(form)) kept.push(form);
    this.secrets.splice(0, this.secrets.length, ...kept.slice(0, MAX_SIGNIN_SECRETS));
  }

  /** Take one value's forms out of what is held: its use is over, while a sign-in may go on. */
  private releaseSecret(value: string): void {
    const forms = secretForms(value);
    const left = this.secrets.filter((form) => !forms.includes(form));
    this.secrets.splice(0, this.secrets.length, ...left);
  }

  /**
   * The sign-in is over: nothing it was given is held any more. An unsure one that still stands
   * keeps the model its read published, the only one a later read may say.
   */
  private forgetSecrets(): void {
    const signIn = this.ctx.get().signIn;
    if (this.secrets.length > 0 && signIn?.unsure)
      this.scrubbedModel = { id: signIn.id, model: signIn.result?.model ?? null };
    this.secrets.length = 0;
  }

  /** A text from the gateway without anything the person typed into the sign-in. */
  private scrub(text: string): string {
    let out = text;
    // Longest first, so a whole address goes before the code inside it.
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length))
      out = withoutSecret(out, secret);
    return out;
  }

  /** Every string a sign-in's patch carries from the gateway, scrubbed. */
  private scrubbed(patch: Partial<SignInState>): Partial<SignInState> {
    if (this.secrets.length === 0) return patch;
    const out: Partial<SignInState> = { ...patch };
    if (typeof out.error === "string") out.error = this.scrub(out.error);
    if (out.step) {
      const step: Record<string, unknown> = { ...out.step };
      for (const field of ["id", "title", "message", "url", "code", "placeholder"]) {
        const value = step[field];
        if (typeof value === "string") step[field] = this.scrub(value);
      }
      out.step = step as SignInState["step"];
    }
    // A model read back that carries what was typed is no model reference: it is left out.
    const model = out.result?.model;
    if (out.result && typeof model === "string" && this.scrub(model) !== model)
      out.result = { ...out.result, model: null };
    return out;
  }

  /** A log line, scrubbed of a sign-in's typed values. */
  private log(message: string): void {
    this.ctx.log(this.scrub(message));
  }

  /** The sign-in's next steps: `answer` goes with the first request only. */
  private async follow(
    id: string,
    answer: { stepId: string; value: unknown } | null,
    key: string | null,
    before: string[],
    pause: () => void = () => undefined,
  ): Promise<void> {
    const { ctx } = this;
    let pending = answer;
    let typed = key;
    // What the person typed last, only to take it out of what the gateway answers next.
    const stillMine = () => {
      const now = ctx.get().signIn;
      return now !== null && now.id === id && isActive(now);
    };
    for (let guard = 0; guard < MAX_SIGNIN_STEPS; guard += 1) {
      if (!stillMine()) return;
      const abort = new AbortController();
      this.signInAbort = abort;
      let next: RawRecord | null;
      try {
        next = asRecord(
          await ctx.request(
            "wizard.next",
            { sessionId: id, ...(pending ? { answer: pending } : {}) },
            // It waits while the gateway polls the provider: up to the sign-in's own limit.
            { timeoutMs: SIGNIN_WAIT_MS, signal: abort.signal },
          ),
        );
      } catch (error) {
        if (this.signInAbort === abort) this.signInAbort = null;
        if (!stillMine()) return;
        if (!ctx.connected()) {
          // A sign-in belongs to its connection and ends with it (row 6).
          this.setSignIn(id, { stage: "ended", step: null, error: null });
          this.forgetSecrets();
          return;
        }
        if (!isRefusal(error)) {
          this.setSignIn(id, {
            stage: "ended",
            step: null,
            error: "The gateway didn’t confirm that the sign-in finished.",
          });
          return await this.afterSignIn(id, before);
        }
        const message = this.scrub(errorText(error));
        this.setSignIn(id, { stage: endingOf("error", message), step: null, error: message });
        return await this.afterSignIn(id, before);
      } finally {
        pending = null;
      }
      if (this.signInAbort === abort) this.signInAbort = null;
      if (!stillMine()) return;
      if (next?.done === true) {
        const status = typeof next.status === "string" ? next.status : null;
        const error = typeof next.error === "string" ? this.scrub(next.error) : null;
        // A plan's setup sign-in that ends unconnected has its saved token removed after it (#932):
        // never "saved, not confirmed".
        const ending = endingOf(status, error);
        const stage =
          ending === "unconfirmed" && ctx.get().signIn?.flow === "token" ? "failed" : ending;
        this.setSignIn(id, {
          stage: stage === "connected" ? "checking" : stage,
          step: null,
          error,
        });
        return await this.afterSignIn(id, before);
      }
      const step = readStep(next?.step);
      if (!step) {
        // Its session may still be open: ended on this gateway, as the safety stop does. Whether
        // the account connected stays unsure either way.
        await ctx.request("wizard.cancel", { sessionId: id }).catch(() => undefined);
        if (!stillMine()) return;
        this.setSignIn(id, {
          stage: "failed",
          step: null,
          error: "The gateway sent a step Clawtrate can't read.",
          unsure: true,
        });
        return await this.afterSignIn(id, before);
      }
      // A note for the client is acknowledged; the gateway goes on.
      if (step.type === "note" || step.type === "action") {
        pending = { stepId: step.id, value: true };
        continue;
      }
      if (step.type === "progress") {
        this.setSignIn(id, { stage: "waiting", step });
        pause();
        continue;
      }
      if (step.type === "text") {
        if (step.sensitive && typed !== null) {
          // The person's own key, sent once and dropped.
          pending = { stepId: step.id, value: typed };
          typed = null;
          this.setSignIn(id, { stage: "checking", step: { ...step } });
          continue;
        }
        // A step asked again after an answer it refused: said so, in Clawtrate's own words.
        const refused = typeof next?.error === "string" ? this.scrub(next.error) : null;
        this.setSignIn(id, { stage: "entering", step, error: refused });
        pause();
        return;
      }
      // The setup sign-in asks, once its check has passed, whether the plan takes over from the
      // bot's Anthropic connection (#932). The person chose the plan for this bot, so it does; the
      // model change is said after it, with Put back.
      if (step.type === "confirm" && ctx.get().signIn?.flow === "token") {
        pending = { stepId: step.id, value: true };
        continue;
      }
      // A choice Clawtrate does not offer: end it rather than guess.
      await ctx.request("wizard.cancel", { sessionId: id }).catch(() => undefined);
      this.setSignIn(id, {
        stage: "failed",
        step: null,
        error:
          "The gateway asked for a choice Clawtrate can't make here. Sign in on the gateway's machine.",
      });
      return await this.afterSignIn(id, before);
    }
    // The safety stop: a sign-in that goes on this long without asking for anything ends here,
    // as failed, and like every end it forgets what it was given.
    if (!stillMine()) return;
    await ctx.request("wizard.cancel", { sessionId: id }).catch(() => undefined);
    this.setSignIn(id, {
      stage: "failed",
      step: null,
      unsure: true,
      error: `The gateway's sign-in went on for ${MAX_SIGNIN_STEPS} steps without asking for anything, so Clawtrate stopped following it. Check the accounts, or sign in on the gateway's machine.`,
    });
    await this.afterSignIn(id, before);
  }

  /**
   * Answer the step that waits for the person: a code or address pasted back,
   * or a company address. Sent once in the next `wizard.next` and kept nowhere.
   */
  async answerSignIn(value: string, setupToken = false): Promise<void> {
    const signIn = this.ctx.get().signIn;
    if ((setupToken || signIn?.flow === "token") && !this.setupTokenEnabled()) return;
    if (setupToken && signIn?.flow !== "token") return;
    if (!signIn || signIn.stage !== "entering" || !signIn.step)
      throw new Error("No sign-in is waiting for an answer.");
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_SECRET_CHARS)
      throw new Error("That can't be sent.");
    const stepId = signIn.step.id;
    this.holdSecret(value);
    // The accounts as they are now are this answer's baseline, for its read and for Check again.
    const before = this.accountsOf(signIn.provider);
    this.setSignIn(signIn.id, { stage: "checking", known: before });
    await this.paused((pause) => this.follow(signIn.id, { stepId, value }, null, before, pause));
  }

  /**
   * Cancel the sign-in under way (`wizard.cancel`). It is reported cancelled
   * only when the gateway says so; a refusal that says it is saving is "too
   * late to cancel"; any other answer leaves it unknown, and the accounts are
   * read again.
   */
  async cancelSignIn(id?: string, setupToken = false): Promise<{ cancelled: boolean }> {
    const signIn = this.ctx.get().signIn;
    if ((setupToken || signIn?.flow === "token") && !this.setupTokenEnabled())
      return { cancelled: false };
    if (setupToken && signIn?.flow !== "token") return { cancelled: false };
    const correlation = this.signInCancel;
    if (
      id !== undefined &&
      signIn?.id !== id &&
      (correlation?.request !== id || correlation.attempt !== signIn?.id)
    )
      return { cancelled: false };
    if (!signIn || !isActive(signIn)) return { cancelled: signIn?.stage === "cancelled" };
    if (signIn.cancelling) return { cancelled: false };
    // The gateway's sign-in has already ended (OpenClaw drops its session as it answers): only the
    // reads that confirm it are under way, and Cancel stops them here (#1008). Nothing is undone.
    if (this.confirming?.id === signIn.id) {
      this.confirming.stop(true);
      return { cancelled: false };
    }
    if (
      signIn.flow === "token" &&
      signIn.stage === "starting" &&
      this.modelBefore?.id !== signIn.id
    ) {
      // The config read is still pending. There is no gateway session to cancel.
      this.setSignIn(signIn.id, { stage: "cancelled", step: null });
      this.forgetSecrets();
      void this.afterSignIn(signIn.id, signIn.known);
      return { cancelled: true };
    }
    this.setSignIn(signIn.id, { cancelling: true, cancelUnknown: false });
    const starting = this.setupStarting;
    if (starting?.id === signIn.id) {
      const opened = this.ctx.readStamp();
      await starting.reply.catch(() => {});
      const current = this.ctx.get().signIn;
      const now = this.ctx.readStamp();
      if (
        current?.id !== signIn.id ||
        !this.ctx.connected() ||
        !sameStamp(opened, now) ||
        opened.connectedAt !== now.connectedAt
      )
        return { cancelled: false };
    }
    let answer: RawRecord | null = null;
    let failure: unknown = null;
    try {
      answer = asRecord(await this.ctx.request("wizard.cancel", { sessionId: signIn.id }));
    } catch (error) {
      failure = error;
    }
    if (answer?.status === "cancelled") {
      this.signInAbort?.abort();
      this.signInAbort = null;
      this.setSignIn(signIn.id, { stage: "cancelled", step: null, cancelling: false });
      void this.afterSignIn(signIn.id, signIn.known);
      return { cancelled: true };
    }
    const words = failure ? errorText(failure) : String(answer?.error ?? answer?.status ?? "");
    // Saving only when the gateway's own refusal says it is saving (row 6). Anything else, a
    // refusal for another reason or the sign-in still running past the cancel, is not known.
    if (isRefusal(failure) && /\bsav(e|ing)\b/i.test(words)) {
      this.setSignIn(signIn.id, { cancelling: false, saving: true });
    } else {
      this.setSignIn(signIn.id, {
        cancelling: false,
        cancelUnknown: true,
        error: words ? this.scrub(words) : null,
      });
      void this.load();
    }
    return { cancelled: false };
  }

  /**
   * The person's choice of which new account is the sign-in's, when several
   * appeared while it ran: that one is the sign-in's account from here on.
   */
  async chooseSignInAccount(profileId: string): Promise<void> {
    const signIn = this.ctx.get().signIn;
    if (
      !signIn ||
      (signIn.stage !== "several" && signIn.stage !== "unconfirmed") ||
      !signIn.result?.added.includes(profileId)
    )
      throw new Error("That account isn't one this sign-in may have made.");
    const account = this.ctx.get().accounts.find((each) => each.id === profileId);
    this.setSignIn(signIn.id, {
      // "Saved, not confirmed" stays what it is; it now names its account.
      stage: signIn.stage === "several" ? "connected" : "unconfirmed",
      result: {
        ...signIn.result,
        added: [profileId],
        landed: account ? (account.keptBy ? "kept" : "shared") : null,
        keptBy: account?.keptBy ?? null,
      },
    });
    await this.recordKind(profileId, kindOf(signIn));
  }

  /** Read again where a finished sign-in's account landed, after that read failed. */
  async recheckSignIn(): Promise<void> {
    const signIn = this.ctx.get().signIn;
    // One that ended where Clawtrate can't tell how has its accounts read again, and stays unsure.
    const unsure = signIn?.stage === "failed" && signIn.unsure;
    if (!signIn || (signIn.stage !== "unverified" && !unsure)) return;
    this.setSignIn(signIn.id, { stage: unsure ? "failed" : "checking", result: null });
    await this.afterSignIn(signIn.id, signIn.known);
  }

  /**
   * Forget a sign-in that has ended. One still under way is cancelled first,
   * and kept when the gateway did not confirm the cancel. With `id`, only that
   * sign-in: another one, started since, is left as it is.
   */
  async dismissSignIn(id?: string): Promise<{ dismissed: boolean }> {
    const signIn = this.ctx.get().signIn;
    if (id !== undefined && signIn?.id !== id) return { dismissed: false };
    // One whose gateway sign-in has ended and is only being confirmed is let go at once (#1008).
    const confirming = signIn !== null && this.confirming?.id === signIn.id;
    if (
      signIn &&
      isActive(signIn) &&
      !confirming &&
      !(await this.cancelSignIn(signIn.id)).cancelled
    )
      return { dismissed: false };
    if (confirming) this.endConfirmation();
    if (this.ctx.get().signIn?.id !== signIn?.id) return { dismissed: false };
    this.letGo(this.ctx.get().signIn);
    if (this.modelBefore?.id === signIn?.id) this.modelBefore = null;
    this.signInCancel = null;
    this.forgetSecrets();
    this.ctx.update((a) => ({ ...a, signIn: null }));
    return { dismissed: true };
  }

  /**
   * The confirmation of sign-in `id`, begun on `began`'s connection (#1008): `owned()` holds while
   * it still belongs to that sign-in, connection and gateway and hasn't been stopped; `race` ends
   * an await at once when it is stopped; `waits` ends its reads' waits then, or when
   * `ACCOUNT_STATUS_WAIT_MS` has passed since it began, the gateway's own hints included. The bound
   * covers the two reads; what comes after them takes its ordinary request time. `end()` leaves
   * no timer or listener.
   */
  private beginConfirmation(id: string, began: ReadStamp): Confirmation {
    const { ctx } = this;
    this.endConfirmation();
    const stop = new AbortController();
    let cancelled = false;
    const entry = {
      id,
      stop: (cancel: boolean) => {
        cancelled ||= cancel;
        stop.abort();
      },
    };
    this.confirming = entry;
    const waits = new AbortController();
    const endWaits = () => waits.abort();
    stop.signal.addEventListener("abort", endWaits, { once: true });
    const deadline = ctx.now() + ACCOUNT_STATUS_WAIT_MS;
    const bound = setTimeout(endWaits, ACCOUNT_STATUS_WAIT_MS);
    const owned = () => {
      const now = ctx.readStamp();
      return (
        !stop.signal.aborted &&
        ctx.connected() &&
        ctx.get().signIn?.id === id &&
        now.target === began.target &&
        now.connectedAt === began.connectedAt &&
        (began.gatewayId === null || now.gatewayId === null || now.gatewayId === began.gatewayId)
      );
    };
    const race = <T>(sent: Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        const ended = () => reject(new ConfirmationEnded());
        sent.then(
          (value) => {
            stop.signal.removeEventListener("abort", ended);
            resolve(value);
          },
          (error: unknown) => {
            stop.signal.removeEventListener("abort", ended);
            reject(error);
          },
        );
        if (stop.signal.aborted) ended();
        else stop.signal.addEventListener("abort", ended, { once: true });
      });
    return {
      cancelled: () => cancelled,
      left: () => deadline - ctx.now(),
      stopped: () => stop.signal.aborted,
      waits: waits.signal,
      owned,
      race,
      end: () => {
        clearTimeout(bound);
        stop.signal.removeEventListener("abort", endWaits);
        if (this.confirming === entry) this.confirming = null;
      },
    };
  }

  /**
   * The other bot's read's bound once the target has shown the new account (#1008):
   * `ACCOUNT_LANDED_WAIT_MS` from now, or what is left of the confirmation's if that is sooner.
   * Its waits end with the confirmation's too. `end()` leaves no timer or listener.
   */
  private landedBound(
    outer: AbortSignal,
    outerLeft: () => number,
  ): {
    left: () => number;
    waits: AbortSignal;
    cut: <T>(read: Promise<T>) => Promise<T>;
    end: () => void;
  } {
    const { ctx } = this;
    const deadline = ctx.now() + Math.min(ACCOUNT_LANDED_WAIT_MS, Math.max(0, outerLeft()));
    const waits = new AbortController();
    const endWaits = () => waits.abort();
    const timer = setTimeout(endWaits, Math.max(0, deadline - ctx.now()));
    if (outer.aborted) endWaits();
    else outer.addEventListener("abort", endWaits, { once: true });
    return {
      left: () => deadline - ctx.now(),
      waits: waits.signal,
      // A read still out when the bound ends is let go: whatever it answers later reaches nothing.
      cut: <T>(read: Promise<T>) =>
        new Promise<T>((resolve, reject) => {
          const letGo = () => reject(new LandedLetGo());
          read.then(
            (value) => {
              waits.signal.removeEventListener("abort", letGo);
              resolve(value);
            },
            (error: unknown) => {
              waits.signal.removeEventListener("abort", letGo);
              reject(error);
            },
          );
          if (waits.signal.aborted) letGo();
          else waits.signal.addEventListener("abort", letGo, { once: true });
        }),
      end: () => {
        clearTimeout(timer);
        outer.removeEventListener("abort", endWaits);
      },
    };
  }

  /** The confirmation under way no longer belongs to its sign-in: it stops and sends nothing more. */
  private endConfirmation(): void {
    this.confirming?.stop(false);
    this.confirming = null;
  }

  /**
   * After every sign-in, however it ended: read where the account is visible,
   * from the target bot's refreshed view and one other bot's, and re-check the
   * lock of every bot bound to that provider (bots.md sections 5, 6 and 10).
   */
  private async afterSignIn(id: string, before: string[]): Promise<void> {
    const { ctx } = this;
    const signIn = ctx.get().signIn;
    if (signIn?.id !== id) return;
    const turn = ++this.signInReads;
    const stamp = ctx.readStamp();
    const result: SignInResult = {
      added: [],
      landed: null,
      keptBy: null,
      readFailed: false,
      locks: [],
      modelChange: null,
      model: null,
    };
    // The reads that confirm it (#1008). This runs once the gateway has answered the sign-in, so
    // after its save. Each read goes out only while it still belongs to this sign-in on this
    // connection and gateway, one after the other; one the gateway answers as not ready, or
    // refuses with no reason (its account catalogue replaced under the read, OpenClaw 2026.11.10
    // and later), is asked again. The two reads, their attempts and waits fit in
    // `ACCOUNT_STATUS_WAIT_MS`; recording the account's kind and the lock checks after them take
    // their ordinary request time, as before.
    const confirmation = this.beginConfirmation(id, stamp);
    const { owned, race } = confirmation;
    try {
      const other = ctx.bots().find((bot) => bot.id !== signIn.forBot)?.id ?? null;
      // Neither read is shown as the bot's order, but one that fails is its newest attempt, as
      // a failed Check now: a press begun before it sends nothing after it.
      // A read's own bound: the confirmation's, or a shorter one inside it (`ACCOUNT_LANDED_WAIT_MS`).
      type Bound = { left: () => number; waits: AbortSignal };
      const whole: Bound = { left: confirmation.left, waits: confirmation.waits };
      const read = async (agentId: string, bound: Bound = whole) => {
        if (!owned()) throw new ConfirmationEnded();
        // Each attempt is its own read, numbered and stamped as it is sent: a press begun before
        // an attempt sends nothing after it (Unlock's guard), and a failure is said at the newest.
        let seq = 0;
        const out = ctx.readAgain(
          () => {
            if (!owned()) return Promise.reject(new ConfirmationEnded());
            const attempt = this.statusRead(ctx, [agentId], () =>
              // Each attempt has the time left, not a request's own 60 s: one the gateway never
              // answers (a gateway restarting) ends with the bound, as a read not ready (#1253).
              ctx
                .request(
                  "models.authStatus",
                  { ...(ctx.bots().length > 0 ? { agentId } : {}), refresh: true },
                  { timeoutMs: Math.max(1, bound.left()) },
                )
                .catch((error: unknown) => {
                  if (owned() && bound.left() <= 0) return noAnswerInTime();
                  throw error;
                }),
            );
            seq = attempt.seq;
            return attempt.out;
          },
          owned,
          {
            notReady: (answer) => unavailableReason(answer) !== null,
            stop: bound.waits,
          },
        );
        let view: BotView;
        try {
          view = readBotView(await race(out), signIn.provider);
        } catch (error) {
          if (!(error instanceof ConfirmationEnded))
            this.readFailed(ctx, agentId, seq, "failed", this.scrub(errorText(error)));
          throw error;
        }
        if (view.unavailable) this.readFailed(ctx, agentId, seq, "unavailable", view.unavailable);
        return view;
      };
      const unavailable = () => new Error("The gateway says its account status is unavailable.");
      const target = await read(signIn.forBot);
      if (target.unavailable) throw unavailable();
      const known = new Set(before);
      result.added = target.profiles
        .filter((p) => p.provider === signIn.provider && !known.has(p.id))
        .map((p) => p.id);
      // The target's own read, sent after the gateway answered the save, confirms it when it shows
      // an account that wasn't there before. The other bot's read only says where it landed: one
      // that can't be had to the end of its tries leaves that unsaid (#1008). Without a new account
      // in the target's read, the other bot's read failing still fails the confirmation.
      // Once the target has shown it, that read gets `ACCOUNT_LANDED_WAIT_MS` in all, inside the
      // confirmation's bound: the sheet doesn't wait out the whole bound for one line.
      let second: BotView | null = null;
      let unread = false;
      if (other) {
        const landed =
          result.added.length > 0 ? this.landedBound(confirmation.waits, confirmation.left) : null;
        try {
          const out = read(other, landed ?? whole);
          second = await (landed ? landed.cut(out) : out);
          if (second.unavailable) throw unavailable();
        } catch (error) {
          if (error instanceof ConfirmationEnded || result.added.length === 0) throw error;
          // Let go because the confirmation itself stopped: it ends as a stopped one does.
          if (!owned()) throw new ConfirmationEnded();
          second = null;
          unread = true;
        } finally {
          landed?.end();
        }
      }
      const first = result.added.length === 1 ? result.added[0] : undefined;
      if (first) {
        const shared = unread
          ? null
          : (second?.profiles.some((p) => p.id === first && p.source !== "saved") ??
            (signIn.forBot === "main" && !signIn.keptOnly && ctx.get().mainShared));
        result.landed = shared === null ? "unknown" : shared ? "shared" : "kept";
        result.keptBy = shared === false ? signIn.forBot : null;
        if (signIn.stage === "checking" || signIn.stage === "unconfirmed") {
          if (!owned()) throw new ConfirmationEnded();
          await race(this.recordKind(first, kindOf(signIn)));
        }
      }
      result.locks = await this.checkLocksOf(signIn.provider, confirmation);
    } catch (error) {
      // Cancelled, it ends as not confirmed; let go of otherwise, it publishes nothing.
      if (error instanceof ConfirmationEnded && !confirmation.cancelled()) return;
      result.readFailed = true;
    } finally {
      confirmation.end();
    }
    // Whether the account connected isn't known: what the bot's model is now is read, and said.
    if (signIn.unsure && !confirmation.stopped()) {
      result.model = await ctx
        .request("config.get", {})
        .then((snapshot) => {
          const entries = asRecord(asRecord(asRecord(snapshot)?.config)?.agents)?.entries;
          return readModelConfig(asRecord(asRecord(entries)?.[signIn.forBot])?.model).primary;
        })
        .catch(() => null);
      // With what was typed forgotten, only the model a scrubbed read showed is said again.
      const earlier = this.scrubbedModel?.id === id ? this.scrubbedModel : null;
      if (earlier && result.model !== earlier.model) result.model = null;
    }
    // A read begun since (a second Check again) is newer: this one's answer is dropped. So is one
    // whose connection closed meanwhile: it read another connection's gateway, and the read after
    // a reconnect is made again.
    if (ctx.get().signIn?.id !== id || turn !== this.signInReads) return;
    // On the same connection and target only an identity known on both sides and different is
    // another gateway's: one the gateway didn't name (or hasn't yet) never holds the sign-in.
    const now = ctx.readStamp();
    const otherGateway =
      stamp.target !== now.target ||
      (stamp.gatewayId !== null && now.gatewayId !== null && stamp.gatewayId !== now.gatewayId);
    if (!ctx.connected() || otherGateway || stamp.connectedAt !== now.connectedAt) return;
    const ended = ctx.get().signIn!;
    // "Connected" only when the read after it shows the account; otherwise what is known.
    const stage =
      ended.stage !== "checking"
        ? ended.stage
        : result.readFailed
          ? "unverified"
          : result.added.length > 1
            ? "several"
            : result.added.length === 1
              ? "connected"
              : "refreshed";
    // The accounts read again while what it was given is still held: its errors are scrubbed too.
    let overtaken = false;
    try {
      if (ended.flow === "token" && stage !== "connected") {
        const removed =
          (await this.dropSetupLeftovers(
            () => this.onSetupGateway(id) && ctx.get().signIn?.id === id,
            ended.forBot,
            result.added,
          )) ?? [];
        // A Check again begun while the leftovers were removed is newer: it publishes, not this.
        if (ctx.get().signIn?.id !== id || turn !== this.signInReads) {
          overtaken = true;
          return;
        }
        result.added = result.added.filter((profile) => !removed.includes(profile));
        if (result.added.length === 0) {
          result.landed = null;
          result.keptBy = null;
        }
      }
      this.setSignIn(id, { result, stage, saving: false, cancelling: false });
      await this.load();
      if (ended.flow === "token" && stage === "connected") this.noteModelChange(id);
    } finally {
      // An overtaken read, or one a Check again began after, leaves what is held to the newer
      // one, which finishes the sign-in.
      const newest = !overtaken && turn === this.signInReads;
      const current = newest ? ctx.get().signIn : null;
      if (newest && this.modelBefore?.id === id && (current?.id !== id || stage !== "unverified"))
        this.modelBefore = null;
      if (newest && current?.id === id) this.forgetSecrets();
    }
  }

  /**
   * A setup sign-in that did not connect may leave its saved token behind, inactive (OpenClaw
   * saves it before checking it). Removed again, so nothing of it stays on the gateway. Null when
   * that couldn't be finished: the read failed, or it no longer belongs to `owned`.
   */
  private async dropSetupLeftovers(
    owned: () => boolean,
    botId: string,
    added: string[],
  ): Promise<string[] | null> {
    if (!this.setupTokenEnabled()) return [];
    if (!owned()) return null;
    const candidates = added.filter((profile) => profile.startsWith("anthropic:setup-"));
    if (candidates.length === 0) return [];

    const { ctx } = this;
    const stamp = ctx.readStamp();
    try {
      // A lost answer can follow a successful activation. The gateway declares the active
      // profile in config and pins it on the bot. Never remove either kind of reference.
      const snapshot = asRecord(await ctx.request("config.get", {}));
      const config = asRecord(snapshot?.config);
      const now = ctx.readStamp();
      if (!config || !owned() || !sameStamp(stamp, now) || stamp.connectedAt !== now.connectedAt)
        return null;
      const profiles = asRecord(asRecord(config.auth)?.profiles) ?? {};
      const entries = asRecord(asRecord(config.agents)?.entries);
      const primary = readModelConfig(asRecord(entries?.[botId])?.model).primary;
      const account = parseModelRef(primary)?.account;
      const inactive = candidates.filter(
        (profile) => !Object.hasOwn(profiles, profile) && profile !== account,
      );
      if (inactive.length === 0) return [];
      await ctx.request("models.authLogout", {
        provider: "anthropic",
        profileIds: inactive,
        agentId: botId,
      });
      return inactive;
    } catch {
      this.log("a setup sign-in's saved token was not removed");
      return null;
    }
  }

  /** The connection is to the gateway the setup sign-in `id` was started on. */
  private onSetupGateway(id: string): boolean {
    const started = this.modelBefore;
    return (
      started?.id === id && started.gateway !== null && started.gateway === this.ctx.gatewayNow()
    );
  }

  /**
   * A sign-in about to be forgotten or replaced. One from setup that ended with its connection,
   * its end not confirmed, may still hold the gateway's session and a saved token: kept until
   * they are ended, now when connected, otherwise at the next greeting.
   */
  private letGo(signIn: SignInState | null): void {
    const started = this.modelBefore;
    if (
      !signIn ||
      signIn.flow !== "token" ||
      signIn.result !== null ||
      !(signIn.stage === "ended" || (signIn.stage === "failed" && signIn.unsure)) ||
      started?.id !== signIn.id ||
      started.gateway === null
    )
      return;
    this.leftover = {
      id: signIn.id,
      botId: signIn.forBot,
      known: signIn.known,
      gateway: started.gateway,
    };
    if (this.ctx.connected()) this.dropLeftover();
  }

  /**
   * The kept setup sign-in's session is ended and its saved token removed, on its own gateway. One
   * that can't be finished is kept, and tried again when that gateway greets or names itself, or
   * before a setup session opens.
   */
  private dropLeftover(): void {
    const { ctx } = this;
    const kept = this.leftover;
    if (!kept || !this.setupTokenEnabled() || !ctx.connected() || kept.gateway !== ctx.gatewayNow())
      return;
    // A setup session under way here may have saved its own token: its end comes first.
    const current = ctx.get().signIn;
    if (current && isActive(current) && this.modelBefore?.id === current.id) return;
    this.leftover = null;
    const owned = () => ctx.connected() && ctx.gatewayNow() === kept.gateway;
    let finished = false;
    this.leftoverDrop = (async () => {
      try {
        await ctx.request("wizard.cancel", { sessionId: kept.id }).catch(() => undefined);
        if (!owned()) return;
        const answer = await ctx.readAgain(
          () =>
            this.statusRead(ctx, [kept.botId], () =>
              ctx.request("models.authStatus", {
                ...(ctx.bots().length > 0 ? { agentId: kept.botId } : {}),
                refresh: true,
              }),
            ).out,
          owned,
          { notReady: (each) => unavailableReason(each) !== null },
        );
        const view = readBotView(answer, "anthropic");
        if (view.unavailable) return;
        const known = new Set(kept.known);
        const added = view.profiles
          .filter((p) => p.provider === "anthropic" && !known.has(p.id))
          .map((p) => p.id);
        const removed = await this.dropSetupLeftovers(owned, kept.botId, added);
        if (removed === null) return;
        finished = true;
        if (removed.length > 0 && ctx.get().status !== "idle") await this.load();
      } catch {
        this.log("a setup sign-in's saved token was not removed");
      } finally {
        if (!finished) this.leftover ??= kept;
      }
    })();
  }

  /** The bot's own model, as read after the sign-in, beside what it was before it. */
  private noteModelChange(id: string): void {
    const signIn = this.ctx.get().signIn;
    if (
      signIn?.id !== id ||
      !signIn.result ||
      this.modelBefore?.id !== id ||
      !this.onSetupGateway(id)
    )
      return;
    const before = this.modelBefore.model;
    const after = this.ctx.get().bindings.find((b) => b.botId === signIn.forBot)?.primary ?? null;
    if (after === before) return;
    // Put back sends both back through the bridge, and the state keeps them in its bound: each
    // is measured as that bound counts it, in JSON characters.
    const fits = (model: string | null) =>
      model === null || JSON.stringify(model).length <= MAX_PUT_BACK_MODEL_CHARS;
    if (!fits(before) || !fits(after)) return;
    this.setSignIn(id, { result: { ...signIn.result, modelChange: { before, after } } });
  }

  /**
   * Put back the bot's model a setup sign-in changed: only while the bot still has the model the
   * sign-in gave it (docs/design/gateway-settings.md); a later change is left as it is.
   */
  async putBackModel(
    botId: string,
    before: string | null,
    after: string | null,
    beforeSend: (sent: boolean) => void,
  ): Promise<void> {
    if (!this.setupTokenEnabled()) return;
    this.requireAdmin("Changing a bot's settings");
    const { ctx, check } = this.checked(beforeSend);
    const signInId = ctx.get().signIn?.id;
    await this.patch(
      (config) => {
        if (!config?.hash || typeof config.hash !== "string")
          throw new Error("The gateway didn't confirm the config revision.");
        const entries = asRecord(asRecord(asRecord(config.config)?.agents)?.entries);
        const entry = asRecord(entries?.[botId]);
        if (!entry || readModelConfig(entry.model).primary !== after)
          throw new Error("The bot's model has changed since, so it was left as it is.");
        // Keep the bot's own fallbacks when restoring its primary.
        const onlyPrimary = Object.keys(asRecord(entry.model) ?? {}).every(
          (key) => key === "primary",
        );
        return {
          agents: {
            entries: {
              [botId]: { model: before === null && onlyPrimary ? null : { primary: before } },
            },
          },
        };
      },
      [],
      ctx,
    );
    await this.load();
    check();
    const signIn = this.ctx.get().signIn;
    if (
      signIn?.id === signInId &&
      signIn?.forBot === botId &&
      signIn.result?.modelChange?.before === before &&
      signIn.result.modelChange.after === after
    )
      this.setSignIn(signIn.id, { result: { ...signIn.result, modelChange: null } });
  }

  /** Every bot bound to an account of `provider`: was it locked, and is it still? */
  private async checkLocksOf(provider: string, confirmation?: Confirmation): Promise<LockCheck[]> {
    const bound = this.ctx
      .get()
      .bindings.filter((b) => b.mode === "account" && b.provider === provider)
      .slice(0, MAX_LOCK_CHECKS);
    const checks: LockCheck[] = [];
    for (const binding of bound) {
      const wasLocked = binding.evidence.status === "matched";
      // A sign-in's lock checks belong to its confirmation, as its reads do (#1008).
      if (confirmation) {
        if (!confirmation.owned()) throw new ConfirmationEnded();
        await confirmation.race(this.checkLock(binding.botId));
      } else await this.checkLock(binding.botId);
      if (!wasLocked) continue;
      const status = this.ctx.get().bindings.find((b) => b.botId === binding.botId)
        ?.evidence.status;
      // "Widened" only when the read afterwards shows the order naming more than the account.
      checks.push({
        botId: binding.botId,
        account: binding.account!,
        outcome:
          status === "matched"
            ? "kept"
            : status === "multi"
              ? "widened"
              : status === "failed" || status === "unavailable" || status === undefined
                ? "unchecked"
                : "changed",
      });
    }
    return checks;
  }

  private async recordKind(profileId: string, kind: KindRecord): Promise<void> {
    if (!prefProfileId(profileId)) return;
    this.remember(this.kinds, profileId, kind, MAX_ACCOUNTS);
    await this.ctx
      .request("users.prefs.set", { entries: { [`${KIND_PREF_PREFIX}${profileId}`]: kind } })
      .catch((error: unknown) =>
        this.log(`could not record an account's kind: ${errorText(error)}`),
      );
  }

  /** Record what Clawtrate set for a bot; the write's error, or null when it landed or isn't kept. */
  private async recordIntent(
    botId: string,
    intent: BindingIntent,
    ctx: AccountsContext = this.ctx,
  ): Promise<unknown> {
    // An id too long to be one Clawtrate keeps is not recorded.
    if (!prefBotId(botId) || (intent.mode === "account" && !prefProfileId(intent.account)))
      return null;
    this.remember(this.intents, botId, intent, MAX_ACCOUNTS);
    try {
      await ctx.request("users.prefs.set", {
        entries: { [`${INTENT_PREF_PREFIX}${botId}`]: intent },
      });
      return null;
    } catch (error) {
      this.log(`could not record a bot's account: ${errorText(error)}`);
      return error;
    }
  }

  /**
   * Save an API key the person typed. It goes to the gateway once, through the
   * provider's key sign-in when the gateway offers one, otherwise through
   * `models.authSetApiKey`, and is kept nowhere.
   */
  async saveKey(
    provider: string,
    key: string,
    botId: string | null,
    request?: string,
  ): Promise<{ profileId: string | null }> {
    this.requireAdmin("Connecting an account");
    if (typeof key !== "string" || key.trim().length === 0 || key.length > MAX_SECRET_CHARS)
      throw new Error("Enter a key.");
    const target = this.ctx.get().keyProviders.find((each) => each.provider === provider);
    if (!target) throw new Error("The gateway doesn't take a key for that provider.");
    const method = target.method
      ? this.ctx.get().methods.find((m) => m.id === target.method)
      : null;
    if (method) {
      const id = `clawtrate-${this.ctx.randomId()}`;
      await this.begin(
        {
          id,
          method: method.id,
          provider,
          label: method.label,
          flow: "key",
          forBot: this.signInTarget(botId),
          keptOnly: !this.ctx.get().mainShared,
          stage: "starting",
          step: null,
          error: null,
          cancelling: false,
          saving: false,
          startedAt: this.ctx.now(),
          result: null,
          byKey: true,
          known: [],
          cancelUnknown: false,
          unsure: false,
        },
        key,
        true,
        request,
      );
      const after = this.ctx.get().signIn;
      return { profileId: after?.id === id ? (after.result?.added[0] ?? null) : null };
    }
    const forBot = this.signInTarget(botId);
    const before = this.accountsOf(provider);
    this.setWrite({
      what: "key",
      target: provider,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    // Held while this save lasts, like a sign-in's: every answer and log line is scrubbed of it.
    this.holdSecret(key);
    try {
      const answer = asRecord(
        await this.ctx.request("models.authSetApiKey", {
          provider,
          apiKey: key,
          ...(this.ctx.bots().length > 0 ? { agentId: forBot } : {}),
        }),
      );
      const named = typeof answer?.profileId === "string" ? answer.profileId : null;
      // Saved only when the read after it shows the account, as for every sign-in.
      await this.load();
      const read = this.ctx.get();
      const added = read.accounts
        .filter((a) => a.provider === provider && !before.includes(a.id))
        .map((a) => a.id);
      const shown =
        read.status !== "ready"
          ? null
          : named
            ? read.accounts.some((a) => a.id === named)
              ? named
              : null
            : added.length === 1
              ? added[0]!
              : null;
      if (shown) await this.recordKind(shown, "typed-key");
      this.setWrite({
        what: "key",
        target: provider,
        status: shown ? "saved" : "unverified",
        error: shown
          ? null
          : read.status !== "ready"
            ? `The gateway took the key, but reading its accounts afterwards failed${read.error ? `: ${read.error}` : ""}.`
            : "The gateway took the key, but its accounts don't show it yet.",
        at: this.ctx.now(),
      });
      return { profileId: shown };
    } catch (error) {
      const message = withoutSecret(errorText(error), key);
      this.setWrite({
        what: "key",
        target: provider,
        status: "failed",
        error: message,
        at: this.ctx.now(),
      });
      // No `cause`: the gateway's own error may carry the key; only its cleaned words leave.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(message);
    } finally {
      this.releaseSecret(key);
    }
  }

  private setWrite(write: AccountWrite | null): void {
    const clean = write?.error ? { ...write, error: this.scrub(write.error) } : write;
    this.ctx.update((a) => ({ ...a, write: clean }));
  }

  // Writes to config ---------------------------------------------------------------------

  /**
   * One merge patch of the gateway's config (`config.patch`, admin), then the
   * gateway applying it: `config.get` reports the new revision as applied. A patch derived from
   * the snapshot is sent with that same snapshot's hash.
   */
  private async patch(
    patch: RawRecord | ((before: RawRecord | null) => RawRecord),
    replacePaths: string[] = [],
    ctx: AccountsContext = this.ctx,
  ): Promise<void> {
    await this.patchFrom(
      (before) => ({ patch: typeof patch === "function" ? patch(before) : patch, replacePaths }),
      ctx,
    );
  }

  /**
   * A merge patch made from the config it is held to: `build` reads the same `config.get` answer
   * whose hash the patch carries, so what it adds was read in the config it changes; null sends
   * nothing. Returns what `build` made and the last config read: after the write, the applied one.
   * `onSent` runs as soon as the gateway has taken the patch, before the reads that confirm it, so
   * what the gateway took is kept even when a read after it fails; `onUnsure` when the patch went
   * and no answer said it was refused (a lost reply), so the gateway may have taken it.
   */
  private async patchFrom<T extends { patch: RawRecord; replacePaths: string[] }>(
    build: (config: RawRecord | null) => T | null,
    ctx: AccountsContext = this.ctx,
    onSent?: (sent: T) => void,
    onUnsure?: (sent: T) => void,
  ): Promise<{ sent: T | null; config: RawRecord | null; applied: boolean }> {
    const before = asRecord(await ctx.request("config.get", {}));
    const runs = (read: RawRecord | null) =>
      read?.configRevisionHash === undefined || read.appliedConfigHash === read.configRevisionHash;
    const sent = build(before);
    if (!sent) return { sent, config: before, applied: runs(before) };
    const baseHash = typeof before?.hash === "string" ? before.hash : undefined;
    try {
      await ctx.request("config.patch", {
        raw: JSON.stringify(sent.patch),
        ...(baseHash ? { baseHash } : {}),
        ...(sent.replacePaths.length > 0 ? { replacePaths: sent.replacePaths } : {}),
      });
    } catch (error) {
      if (!certainlyNotTaken(error)) onUnsure?.(sent);
      throw error;
    }
    onSent?.(sent);
    // A gateway that reports no revisions has nothing to wait for, and no read to trust.
    if (before?.configRevisionHash === undefined) return { sent, config: null, applied: false };
    const started = ctx.now();
    let now: RawRecord | null = null;
    // At most 20 seconds, and at most 100 reads whatever the clock says.
    for (let reads = 0; reads < 100 && ctx.now() - started < 20_000; reads += 1) {
      now = asRecord(await ctx.request("config.get", {}));
      const revised = now?.configRevisionHash !== before.configRevisionHash;
      if (revised && now?.appliedConfigHash === now?.configRevisionHash) break;
      // A patch that changed nothing leaves the revision as it was.
      if (!revised && (ctx.now() - started > 3_000 || reads >= 15)) break;
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 200));
    }
    // Only a read of a config the running gateway has applied says what it now does.
    const revised = now?.configRevisionHash !== before.configRevisionHash;
    return { sent, config: now, applied: revised && runs(now) };
  }

  /**
   * The refused models read again from a config read after a write (#799): only a read of a config
   * the running gateway has applied, never the write's answer alone.
   */
  private refusedAfter(config: RawRecord | null, applied: boolean): void {
    if (!config || !applied) return;
    this.refusalWrites += 1;
    this.refusedOn = this.ctx.gatewayNow();
    this.ctx.update((a) => ({ ...a, modelsRefused: this.refusedIn(config, a.bindings) }));
  }

  /**
   * The accounts read again after a write whose answer, or whose read after it, didn't come
   * (#799), until one read of a config the running gateway has applied is published: at most
   * `REREADS` times, `REREAD_MS` apart, and none after a reset.
   */
  private rereadSoon(resets: number, tries = REREADS): void {
    const before = this.appliedReads;
    void this.load()
      .catch(() => {})
      .then(() => {
        if (this.resets !== resets || this.appliedReads !== before || tries <= 1) return;
        setTimeout(() => this.rereadSoon(resets, tries - 1), REREAD_MS);
      });
  }

  /** A label, `auth.profiles.<id>.displayName` (row 9). */
  async setLabel(profileId: string, label: string): Promise<void> {
    this.requireAdmin("Changing a label");
    const value = normalizeLabel(label);
    const problem = labelProblem(this.ctx.get().accounts, profileId, value);
    if (problem) throw new Error(problem);
    if (value.length === 0) return;
    const account = this.ctx.get().accounts.find((a) => a.id === profileId);
    const config = asRecord(await this.ctx.request("config.get", {}));
    const existing = asRecord(
      asRecord(asRecord(asRecord(config?.config)?.auth)?.profiles)?.[profileId],
    );
    const entry: RawRecord = { displayName: value };
    // A profile the config does not list yet needs its provider and mode beside the label.
    if (!existing) {
      entry.provider = account?.provider ?? accountProvider(profileId);
      entry.mode =
        account?.type === "api_key" ? "api_key" : account?.type === "token" ? "token" : "oauth";
    }
    this.setWrite({
      what: "label",
      target: profileId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      await this.patch({ auth: { profiles: { [profileId]: entry } } });
      this.setWrite({
        what: "label",
        target: profileId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "label",
        target: profileId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.load();
  }

  /** Remove an account (`models.authLogout`), from the store that keeps it. */
  async disconnect(profileId: string): Promise<void> {
    this.requireAdmin("Disconnecting an account");
    const account = this.ctx.get().accounts.find((a) => a.id === profileId);
    if (!account) throw new Error("That account is no longer on the gateway.");
    this.setWrite({
      what: "disconnect",
      target: profileId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      await this.ctx.request("models.authLogout", {
        provider: account.provider,
        profileIds: [profileId],
        agentId: account.keptBy ?? this.signInTarget(null),
      });
      this.setWrite({
        what: "disconnect",
        target: profileId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "disconnect",
        target: profileId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.load();
  }

  // Bots ---------------------------------------------------------------------------------

  /**
   * Create a bot on an account, or with no fixed account (bots.md section 3):
   * `agents.create`, the record of what Clawtrate set for it, its model with
   * an empty fallback list and its effort through `config.patch`, the bot
   * list read back, then its first task. A create that got no answer is never
   * sent again: the bot list is read first for the one it may have made, and
   * only a bot that was not there before the first Create can be that one.
   */
  /**
   * Run a bot write bound to one gateway: what it sends, reads back and publishes goes only to a
   * connection whose identity is that gateway's, read and matched positively each time, as
   * across a reconnect to the same gateway. Another gateway, an unknown identity, or a reset,
   * retires it: nothing more is sent or published.
   */
  private async boundTo<T>(
    binding: WriteBinding | undefined,
    run: (ctx: AccountsContext, mark: WriteMark) => Promise<T>,
    dispatching?: () => void,
    guard?: () => void,
    last?: LastWord,
  ): Promise<T> {
    const base = this.ctx;
    // This write's own mark and context: another write, refused or not, never touches them.
    const mark: WriteMark = {
      gatewayId: binding?.gatewayId ?? null,
      target: binding?.target ?? null,
      resets: this.resets,
      retired: false,
    };
    // The host pointed at a gateway anew since the screen was read: another gateway, whatever
    // its identity says.
    const sameTarget = () => mark.target === null || base.target() === mark.target;
    const live = () => !mark.retired && this.resets === mark.resets;
    const check = async () => {
      if (!live()) throw new WriteRetired();
      if (!sameTarget()) {
        mark.retired = true;
        throw new WriteRetired();
      }
      // In-host callers can omit the identity. Their writes still end on reset.
      if (mark.gatewayId === null) return;
      const here = await base.gateway();
      if (!live() || here === null || here !== mark.gatewayId) {
        const unknown = live() && here === null;
        mark.retired = true;
        throw new WriteRetired(unknown);
      }
    };
    // The caller's guard, right before each request goes out: its refusal is a request not sent.
    const guarded = () => {
      try {
        guard?.();
      } catch (error) {
        if (error instanceof Error) Object.defineProperty(error, NOT_SENT, { value: true });
        throw error;
      }
    };
    const ctx: AccountsContext = {
      ...base,
      request: async (method, params, options) => {
        await check();
        // The caller's last word, the last thing awaited before this write: then the guard.
        if (last?.method === method) await lastWord(last);
        guarded();
        dispatching?.();
        return base.request(method, params, options);
      },
      refreshBots: async () => {
        await check();
        guarded();
        return base.refreshBots();
      },
      createMainTask: async (botId) => {
        await check();
        guarded();
        return base.createMainTask(botId);
      },
      update: (change) => {
        if (
          live() &&
          sameTarget() &&
          (mark.gatewayId === null || base.gatewayNow() === mark.gatewayId)
        )
          base.update(change);
      },
    };
    try {
      const result = await run(ctx, mark);
      if (!live()) throw new WriteRetired();
      return result;
    } catch (error) {
      if (error instanceof WriteRetired || !live()) {
        // Its Create, if still the one under way, ends with it: the gateway now connected can
        // be asked for a bot. A Create begun since is another write's, and is left alone.
        if (this.creating === mark) {
          this.creating = null;
          if (this.slowTimer) clearTimeout(this.slowTimer);
          this.slowTimer = null;
          // A bot made on a gateway that has only gone quiet is kept, with what is left, for its
          // Finish once it says who it is again (`onGateway`); another gateway, or a reset, drops it.
          const left = error instanceof WriteRetired ? error.unfinished : null;
          const doubtful = error instanceof WriteRetired && error.doubtful;
          base.update((a) =>
            a.creation?.status === "creating" || a.creation?.status === "checking"
              ? {
                  ...a,
                  // In doubt, it is kept as a Create to try again: that looks for the bot first,
                  // against the bots there before the first Create, and never makes a second.
                  creation: doubtful
                    ? {
                        ...a.creation,
                        status: "failed",
                        slow: false,
                        uncertain: true,
                        error: this.scrub(
                          `The connection to the gateway was lost before Clawtrate could tell whether ${a.creation.name} was made. Create again looks for it first.`,
                        ),
                      }
                    : left
                      ? {
                          name: left.name,
                          status: "partial",
                          slow: false,
                          botId: left.botId,
                          error: this.scrub(
                            `${left.name} was created, but the connection to its gateway was lost before it was finished.`,
                          ),
                          missing: left.missing,
                          uncertain: false,
                        }
                      : null,
                }
              : a,
          );
        }
        throw new Error(
          "The gateway changed before the bot was finished, so nothing more was sent.",
          { cause: error },
        );
      }
      throw error;
    }
  }

  /**
   * `guard`, when given, is asked right before each request goes out: a throw stops it there.
   * `ready`, when given, is awaited right before `agents.create` and before the guard: a throw is
   * a creation refused, with nothing sent.
   */
  async createBot(
    input: CreateBotInput,
    binding?: WriteBinding,
    guard?: () => void,
    ready?: () => Promise<void>,
  ): Promise<CreatedBot> {
    requireModelId(input.model);
    // The picker read already under way is answered before anything is written: a new bot's
    // writes and first task never overlap it (the gateway refuses them alongside each other).
    await this.pickerRead;
    // And a Refresh under way, whole: an account read can take the picker's place in the wait
    // while the refresh it held back is still to ask (#565).
    await this.refreshing?.promise.catch(() => {});
    return this.boundTo(
      binding,
      (ctx, mark) => this.create(ctx, input, mark),
      undefined,
      guard,
      ready ? { method: "agents.create", ready } : undefined,
    );
  }

  private async create(
    ctx: AccountsContext,
    input: CreateBotInput,
    mark: WriteMark,
  ): Promise<CreatedBot> {
    this.requireAdmin("Creating a bot");
    const name = input.name.trim() || "New bot";
    // A job given is kept as the person's text, cleaned; one that cleans to nothing makes no bot.
    const job = input.job === undefined ? undefined : cleanJob(input.job);
    if (job === "") throw new Error(NEEDS_A_JOB);
    const previous = ctx.get().creation;
    if (previous?.status === "creating" || previous?.status === "checking")
      throw new Error("A bot is already being created.");
    if (previous?.status === "partial" && previous.botId)
      throw new Error(`${previous.name} exists already: finish it rather than create it again.`);
    if (
      previous?.status === "failed" &&
      previous.uncertain &&
      (previous.name !== name || this.planned?.name !== name)
    )
      throw new Error(`Check whether ${previous.name} was created before making another bot.`);
    const draft = draftOf(input, name);
    // In doubt, a creation is looked for and adopted only by a press made the same way; on the
    // plan, only by its very draft. An ordinary retry sends the first attempt's plan, as before.
    const doubted = previous?.status === "failed" && previous.uncertain ? this.planned : null;
    if (
      doubted &&
      ((doubted.onPlan === true) !== (input.onPlan === true) ||
        (input.onPlan === true && doubted.draft !== draft))
    )
      throw new Error(mayExistAlready(name));
    const retryPlan = previous?.status === "failed" && previous.uncertain ? this.planned : null;
    let ref: ModelRef = retryPlan?.ref ?? {
      provider: input.provider,
      model: input.model,
      account: input.account,
    };
    if (input.account && accountProvider(input.account) !== input.provider)
      throw new Error("That account belongs to another provider.");
    // An explicit picture must be one the gateway can keep and Clawtrate can read back;
    // null leaves the bot to the Clawling its id gives.
    if (input.avatar !== null && !isKeepablePicture(input.avatar))
      throw new Error("That picture can't be kept.");
    const avatar = input.avatar;
    // The bots there before: kept from the first Create of this name while its answer is in doubt.
    const retrying = retryPlan !== null;
    // The state's bot list, which holds at most MAX_BOTS.
    if (!retrying) this.before.splice(0, this.before.length, ...ctx.bots().map((bot) => bot.id));
    this.planned = retryPlan ?? {
      name,
      botId: null,
      ref,
      effort: input.effort,
      ...(input.verifyAccountModel ? { verifyAccountModel: true, checked: true as const } : {}),
      intent: input.account ? { mode: "account", account: input.account } : { mode: "gateway" },
      picture: avatar !== null,
      ...(job ? { job } : {}),
      ...(input.onPlan ? { onPlan: true as const } : {}),
      draft,
    };
    this.creating = mark;
    this.creationGateway = mark.gatewayId;
    this.creationTarget = mark.target;
    ctx.update((a) => ({
      ...a,
      creation: {
        name,
        status: "creating",
        slow: false,
        botId: null,
        error: null,
        ...(input.verifyAccountModel && !retrying ? { accountCheck: "checking" as const } : {}),
        // First setup's attempt names its account, a retry's too: the sheet shows the account the
        // retry sends, which is the first attempt's.
        ...(input.verifyAccountModel && ref.account ? { accountChecked: ref.account } : {}),
        missing: [],
        uncertain: false,
        ...(input.onPlan ? { onPlan: true as const } : {}),
      },
    }));
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => {
      ctx.update((a) =>
        a.creation && (a.creation.status === "creating" || a.creation.status === "checking")
          ? { ...a, creation: { ...a.creation, slow: true } }
          : a,
      );
    }, SLOW_CREATE_MS);
    const assertCreating = () => {
      if (this.creating !== mark) throw new WriteRetired();
    };
    const failed = (
      error: unknown,
      uncertain: boolean,
      accountCheck?: "unusable" | "unchecked",
    ): never => {
      assertCreating();
      const unidentified =
        accountCheck &&
        mark.gatewayId !== null &&
        this.ctx.gatewayNow() === null &&
        this.ctx.target() === mark.target;
      // The check ended with the host's target moved on (a Disconnect, the Mac going to sleep):
      // nothing was written, and the bound update would be dropped, leaving the Create "creating"
      // and every later one refused. It is released here, as a check that couldn't finish.
      const moved = accountCheck && mark.target !== null && this.ctx.target() !== mark.target;
      return this.creationFailed(
        unidentified || moved ? this.ctx : ctx,
        error,
        uncertain,
        accountCheck,
      );
    };
    if (input.verifyAccountModel && !retrying) {
      const check = await this.checkFirstBotAccount(ctx, ref);
      assertCreating();
      if (check.status === "unusable")
        return failed(new Error("This account can’t run a model here."), false, "unusable");
      if (check.status === "unchecked")
        return failed(new Error("Clawtrate couldn’t check this account."), false, "unchecked");
      if (check.status === "usable") {
        ref = { ...ref, model: check.model.id };
        const effort =
          input.effort && check.model.levels.includes(input.effort)
            ? input.effort
            : check.model.defaultLevel;
        this.planned = { ...this.planned, ref, effort, verifyAccountModel: false };
      }
      ctx.update((a) => {
        if (!a.creation) return a;
        const { accountCheck: _checked, ...creation } = a.creation;
        return { ...a, creation };
      });
    }
    let botId: string | null = null;
    // After an answer that settled nothing, the bot may exist: look before asking again.
    if (retrying) botId = await this.findMade(ctx, name, mark);
    if (!botId) {
      try {
        const answer = asRecord(
          await ctx.request("agents.create", {
            name,
            model: formatModelRef(ref),
            ...(avatar ? { avatar } : {}),
          }),
        );
        botId = typeof answer?.agentId === "string" ? answer.agentId : null;
      } catch (error) {
        // Only a refusal that establishes nothing was written ends here. Anything else (no
        // answer, a dropped connection, "saved but not applied") may have made the bot.
        if (isCertainRefusal(error)) return failed(error, false);
        // Stopped by the caller's guard before it went out: nothing was asked, nothing made.
        if (error instanceof Error && Object.hasOwn(error, NOT_SENT)) return failed(error, false);
        botId = await this.findMade(ctx, name, mark);
        if (!botId) return failed(error, true);
      }
    }
    if (!botId) return failed(new Error("The gateway did not say which bot it made."), true);
    assertCreating();
    this.planned = { ...this.planned, botId };
    return this.withConfirmed(
      await this.complete(
        ctx,
        name,
        botId,
        [
          "identity",
          ...(this.planned.job ? ["job" as const] : []),
          "preference",
          "fallbacks",
          "listed",
          "task",
          ...(this.planned.verifyAccountModel ? ["account-model" as const] : []),
        ],
        mark,
      ),
    );
  }

  /**
   * `made`, naming what the first bot's account check left it on once that check has passed. The
   * check (before the bot was made or after) and a Finish on another account correct the plan.
   */
  private withConfirmed(made: CreatedBot): CreatedBot {
    const plan = this.planned;
    if (!plan?.checked || plan.botId !== made.botId || made.missing.includes("account-model"))
      return made;
    const { account, provider, model } = plan.ref;
    return { ...made, confirmed: { account, provider, model, effort: plan.effort } };
  }

  /** Check the chosen account once, before making a bot or conversation. */
  private async checkFirstBotAccount(ctx: AccountsContext, ref: ModelRef) {
    if (!ref.account) return { status: "unchecked" } as const;
    const began = ctx.readStamp();
    const current = () => ctx.connected() && answeredBy(began, ctx.readStamp()) !== null;
    const clock = () => (ctx.clock ? ctx.clock() : ctx.now());
    const deadline = clock() + FIRST_BOT_ACCOUNT_CHECK_MS;
    const agentId = ctx.bots().find((bot) => bot.isDefault)?.id ?? ctx.bots()[0]?.id;
    const scope = agentId ? { agentId } : {};
    let answer: unknown;
    try {
      answer = await ctx.request(
        "models.probe",
        { ...scope, provider: ref.provider, profileId: ref.account, timeoutMs: FIRST_BOT_PROBE_MS },
        { timeoutMs: FIRST_BOT_ACCOUNT_CHECK_MS },
      );
    } catch (error) {
      if (
        current() &&
        error instanceof GatewayProtocolRequestError &&
        (error.code === "UNKNOWN_METHOD" ||
          /^unknown method:?\s+models\.probe\b/i.test(error.message))
      )
        return { status: "missing-method" } as const;
      return { status: "unchecked" } as const;
    }
    if (!current()) return { status: "unchecked" } as const;
    const checked = readAccountProbe(answer, ref);
    if (checked.status !== "usable") return checked;
    const remaining = deadline - clock();
    if (remaining < 1) return { status: "unchecked" } as const;
    try {
      const catalogue = await ctx.request(
        "models.list",
        { ...scope, provider: ref.provider },
        { timeoutMs: Math.floor(remaining) },
      );
      const model = catalogModel(catalogue, ref.provider, checked.model);
      return model && current()
        ? ({ status: "usable", model } as const)
        : ({ status: "unchecked" } as const);
    } catch {
      return { status: "unchecked" } as const;
    }
  }

  /**
   * Change a bot's picture (bots.md section 8; `bot-picture.ts`), in this order: check access
   * and the picture, `clawtrate-bots.picture.set` with it and `expected`, the digest of the
   * picture Edit picture showed, the bot list read again, and a comparison. `confirmed` is
   * whether that list shows the picture sent. A refusal is said in the person's words.
   */
  async setBotPicture(
    botId: string,
    avatar: string,
    expected: string | null,
    binding?: WriteBinding,
    read?: string | null,
  ): Promise<{ confirmed: boolean }> {
    let dispatched = false;
    try {
      return await this.boundTo(
        binding,
        (ctx) => this.writePicture(ctx, botId, avatar, expected, pictureSlot(binding, botId), read),
        () => {
          dispatched = true;
        },
      );
    } catch (error) {
      if (!dispatched && !(error instanceof AdminNeededError)) throw new PictureSaveRefused(error);
      throw error;
    }
  }

  /**
   * Read the settings for Edit picture as it opens, on a gateway whose hello doesn't list the
   * plugin's method: `read` is their hash, which its Save sends back to be written under. Null
   * where the plugin saves, or without admin, where nothing is saved.
   */
  async readBotPicture(botId: string, binding?: WriteBinding): Promise<{ read: string | null }> {
    const slot = pictureSlot(binding, botId);
    this.pictureReads.delete(slot);
    if (this.ctx.offers(PICTURE_METHOD) || !this.ctx.admin()) return { read: null };
    return this.boundTo(binding, async (ctx) => {
      const read = pictureRead(await ctx.request("config.get", {}), botId);
      if (read === null) return { read: null };
      this.remember(this.pictureReads, slot, read, MAX_ACCOUNTS);
      return { read: read.hash };
    });
  }

  private async writePicture(
    ctx: AccountsContext,
    botId: string,
    avatar: string,
    expected: string | null,
    slot: string,
    read: string | null | undefined,
  ): Promise<{ confirmed: boolean }> {
    this.requireAdmin("Changing a bot's picture");
    if (!isKeepablePicture(avatar)) throw new Error("That picture can't be kept.");
    const refused = (reason: keyof typeof PICTURE_REFUSED, cause?: unknown) =>
      new PictureSaveRefused(new Error(PICTURE_REFUSED[reason], { cause }));
    // No plugin: the settings write, held to the read Edit picture opened on (`readBotPicture`).
    const held = ctx.offers(PICTURE_METHOD) ? undefined : this.pictureReads.get(slot);
    if (!ctx.offers(PICTURE_METHOD)) {
      // A caller that opens on no settings read (the iPhone) is told, as before, and sends nothing.
      if (read === undefined) throw refused("missing");
      if (held === undefined || read === null || held.hash !== read)
        throw refused("config-changed");
      if (held.key === null) throw refused("bot");
      if (!held.uploads) throw refused("uploads-disabled");
      if (held.elsewhere) throw refused("picture-elsewhere");
      if (held.picture !== expected) {
        // The list read again, so the pane shows the picture it was changed to.
        await ctx.refreshBots().catch(() => null);
        throw refused("picture-changed");
      }
    }
    try {
      if (held === undefined) await ctx.request(PICTURE_METHOD, { bot: botId, expected, avatar });
      else
        await ctx.request("config.patch", {
          raw: entryPatch(held.key!, { identity: { avatar } }),
          baseHash: held.hash,
        });
    } catch (error) {
      if (held !== undefined && settingsChanged(error)) {
        this.pictureReads.delete(slot);
        throw refused("config-changed", error);
      }
      // Each of these is a refusal before anything is written: the plugin's own (its reason said
      // in the person's words), a gateway without the method, a missing scope, or never sent.
      const said = pictureRefusal(error);
      if (said !== null) {
        // The list read again, so the pane shows the picture it was changed to.
        if (said === PICTURE_REFUSED["picture-changed"]) await ctx.refreshBots().catch(() => null);
        throw new PictureSaveRefused(new Error(said, { cause: error }));
      }
      if (
        (error instanceof GatewayProtocolRequestError &&
          error.gatewayCode === "FORBIDDEN" &&
          asRecord(error.details)?.code === "MISSING_SCOPE") ||
        (error instanceof Error && error.name === "NotSentError")
      )
        throw new PictureSaveRefused(error);
      // Sent and unanswered: it may be saved, so the list read below says whether it shows it.
      if (error instanceof WriteRetired || !answerLost(error)) throw error;
    }
    // Written under that hash: the read is spent, and the next Edit picture reads again.
    this.pictureReads.delete(slot);
    // The gateway took the picture. A list that can't be read now leaves it unconfirmed, not unsaved.
    // Each OpenClaw after 2026.10.6 applies its written settings up to a second or two later, so
    // a list that doesn't show the picture yet is read again a few times before it is unconfirmed.
    for (let read = 1; ; read += 1) {
      try {
        await ctx.refreshBots();
      } catch {
        return { confirmed: false };
      }
      if (ctx.bots().find((bot) => bot.id === botId)?.avatarUrl === avatar)
        return { confirmed: true };
      if (read >= PICTURE_READS) return { confirmed: false };
      await new Promise<void>((resolve) => setTimeout(resolve, PICTURE_READ_MS * 2 ** (read - 1)));
    }
  }

  /**
   * Write what the plan of a Create still lacks for `botId`, in order: its name
   * in its identity file, ending OpenClaw's first-run questions, the record of
   * what Clawtrate set, the model with its empty fallback list and effort, the
   * bot list read back showing it, the first task. What does not land is
   * reported, and finished by the bot's id.
   */
  private async complete(
    ctx: AccountsContext,
    name: string,
    botId: string,
    steps: MissingStep[],
    mark: WriteMark,
  ): Promise<CreatedBot> {
    const plan = this.planned?.botId === botId ? this.planned : null;
    // What this write records of the bot's fallback list counts only while it owns the creation:
    // after a reset, or once a newer Create owns it, a late answer leaves the record alone.
    const owns = () => this.creating === mark;
    const missing: MissingStep[] = [];
    const errors: string[] = [];
    const failed = (step: MissingStep, words: string, error?: unknown) => {
      missing.push(step);
      const why = error === undefined ? "" : `: ${errorText(error)}`;
      errors.push(`${words}${why}`);
      this.log(`${botId}: ${words}${why}`);
    };
    // Cut off with no gateway saying who it is: the bot is made, and this step, those after it
    // and those that failed before are what its Finish will write.
    const cut = (error: WriteRetired, step: MissingStep) => {
      if (error.unknown)
        error.unfinished = {
          name,
          botId,
          missing: [
            ...missing,
            ...steps.filter((s) => STEP_ORDER.indexOf(s) >= STEP_ORDER.indexOf(step)),
          ],
        };
      return error;
    };
    if (steps.includes("identity")) {
      try {
        await this.endFirstRun(ctx, botId, name, plan?.picture ?? false);
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "identity");
        failed("identity", "OpenClaw's first-run questions were not turned off", error);
      }
    }
    if (steps.includes("job") && plan?.job) {
      try {
        const job = plan.job;
        const write = () => writeJob((method, params) => ctx.request(method, params), botId, job);
        await (ctx.guideTurn ? ctx.guideTurn(write) : write());
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "job");
        failed("job", "its job was not saved", error);
      }
    }
    if (steps.includes("preference") && plan) {
      const error = await this.recordIntent(botId, plan.intent, ctx);
      if (error instanceof WriteRetired) throw cut(error, "preference");
      if (error !== null)
        failed("preference", "Clawtrate's record of its account was not saved", error);
    }
    if (steps.includes("fallbacks")) {
      try {
        if (plan)
          await this.writeModel(
            botId,
            plan.ref,
            plan.effort,
            ctx,
            owns,
            true,
            plan.clearEffort === true,
          );
        else
          await this.patch(
            { agents: { entries: { [botId]: { model: { fallbacks: [] } } } } },
            [`agents.entries.${botId}.model.fallbacks`],
            ctx,
          );
        if (owns()) this.unwritten.delete(botId);
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "fallbacks");
        if (owns()) {
          this.unwritten.add(botId);
          if (this.unwritten.size > MAX_ACCOUNTS)
            this.unwritten.delete(this.unwritten.values().next().value!);
        }
        failed(
          "fallbacks",
          plan?.effort
            ? "its model with an empty fallback list and its effort were not written"
            : "its model with an empty fallback list was not written",
          error,
        );
      }
    }
    if (steps.includes("listed")) {
      // "Created" only once the gateway's bot list shows it.
      let shown = false;
      let readError: unknown;
      try {
        await ctx.refreshBots();
        shown = ctx.bots().some((bot) => bot.id === botId);
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "listed");
        readError = error;
      }
      if (!shown)
        failed(
          "listed",
          readError === undefined
            ? "the gateway's bot list doesn't show it yet"
            : "reading the gateway's bot list afterwards failed",
          readError,
        );
    }
    if (steps.includes("task")) {
      try {
        await ctx.createMainTask(botId);
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "task");
        failed("task", "its first task was not made", error);
      }
    }
    // Whether the catalogue said no for the account, rather than a check that didn't complete
    // (a timeout, a dropped request): only a refusal needs another account to finish.
    let refused = false;
    if (steps.includes("account-model")) {
      try {
        if (!plan || missing.includes("task"))
          throw new Error("The first conversation is not ready.");
        await this.confirmFirstBotModel(ctx, botId, plan.ref, plan.effort, owns);
      } catch (error) {
        if (error instanceof WriteRetired) throw cut(error, "account-model");
        refused = error instanceof AccountModelRefused;
        failed("account-model", "the gateway could not confirm a model for its account", error);
      }
    }
    return this.settleCreation(ctx, name, botId, missing, errors, mark, refused);
  }

  /** Project the selected account into the new empty conversation for one catalogue read. */
  private async confirmFirstBotModel(
    ctx: AccountsContext,
    botId: string,
    ref: ModelRef,
    effort: string | null,
    owns: () => boolean,
  ): Promise<void> {
    const key = `agent:${botId}:main`;
    let failed = false;
    let failure: unknown;
    try {
      await ctx.request("sessions.patch", { key, model: formatModelRef(ref) });
      const answer = await ctx.request("models.list", { sessionKey: key, provider: ref.provider });
      const selected = modelForAccount(answer, ref);
      if (!selected)
        throw catalogueComplete(answer, ref.provider)
          ? new AccountModelRefused("Choose another account or check again.")
          : new Error("The gateway's catalogue wasn't complete yet: check again.");
      if (selected.id !== ref.model) {
        const next = { ...ref, model: selected.id };
        const nextEffort = selected.defaultLevel ?? null;
        await this.writeModel(botId, next, nextEffort, ctx, owns, true, true);
        if (owns() && this.planned?.botId === botId) {
          this.planned.ref = next;
          this.planned.effort = nextEffort;
        }
      } else if (effort && !selected.levels.includes(effort)) {
        await this.writeModel(botId, ref, selected.defaultLevel, ctx, owns, true, true);
        // Finish writes what the check corrected, not the effort it refused.
        if (owns() && this.planned?.botId === botId)
          this.planned.effort = selected.defaultLevel ?? null;
      }
    } catch (error) {
      failed = true;
      failure = error;
    }
    // The conversation follows its bot's settings after this read. The catalogue's refusal is kept
    // apart from this clean-up: one that fails too still leaves the refused account needing another.
    try {
      await ctx.request("sessions.patch", { key, model: null });
    } catch (error) {
      if (!(failure instanceof AccountModelRefused)) throw error;
    }
    if (failed) throw failure;
  }

  /**
   * End OpenClaw's first run for a bot Clawtrate named. A new workspace gets `BOOTSTRAP.md`, which
   * has the bot ask what to call it, make itself a picture and save both over what was chosen
   * here. The gateway has no method that removes it, and none that creates a bot without it and
   * still seeds `AGENTS.md` and the other starting files. It ends it itself once `IDENTITY.md`
   * differs from its template: before the next turn is put together, it records the first run
   * as done and removes `BOOTSTRAP.md` (`docs/research/bot-self-management.md`, R35 to R37). So
   * Clawtrate writes the name there, with `agents.files.set` held to the file it read. With no
   * `BOOTSTRAP.md` there is no first run to end, and nothing is written.
   *
   * The picture stays in the bot's settings, where the gateway keeps it and where it takes
   * precedence over the file; the file says it was chosen and is not a copy of it, which would
   * be up to 32 KB in every turn.
   */
  private async endFirstRun(
    ctx: AccountsContext,
    botId: string,
    name: string,
    picture: boolean,
  ): Promise<void> {
    const read = async (file: string) => {
      const answer = asRecord(
        asRecord(await ctx.request("agents.files.get", { agentId: botId, name: file }))?.file,
      );
      if (!answer) throw new Error(`The gateway did not return ${file}.`);
      return answer;
    };
    if ((await read("BOOTSTRAP.md")).missing === true) return;
    const identity = await read("IDENTITY.md");
    const held =
      identity.missing === true
        ? { expectedMissing: true }
        : typeof identity.hash === "string" && /^[a-f0-9]{64}$/i.test(identity.hash)
          ? { expectedHash: identity.hash }
          : null;
    if (!held) throw new Error("The gateway did not return IDENTITY.md's revision.");
    const result = asRecord(
      await ctx.request("agents.files.set", {
        agentId: botId,
        name: "IDENTITY.md",
        content: identityFile(name, picture),
        ...held,
      }),
    );
    if (result?.ok !== true) throw new Error("The gateway did not confirm IDENTITY.md was saved.");
  }

  /** The creation's end: created, or partial with what it lacks. */
  private async settleCreation(
    ctx: AccountsContext,
    name: string,
    botId: string,
    missing: MissingStep[],
    errors: string[],
    mark: WriteMark,
    refused = false,
  ): Promise<CreatedBot> {
    // The timer is the Create's that owns the creation: one retired by a reset, settling late,
    // leaves the timer of a Create begun since.
    if (this.creating === mark) {
      if (this.slowTimer) clearTimeout(this.slowTimer);
      this.slowTimer = null;
    }
    // Settled while the connection hasn't said which gateway it is: the result is kept, for the
    // gateway it was asked of (another saying who it is drops it), so the Create is never left
    // "creating" and its Finish is there once that gateway says who it is.
    const unidentified =
      this.creating === mark &&
      !mark.retired &&
      mark.resets === this.resets &&
      mark.gatewayId !== null &&
      this.ctx.gatewayNow() === null;
    const account = this.planned?.ref.account;
    (unidentified ? this.ctx : ctx).update((a) => ({
      ...a,
      creation: {
        name,
        status: missing.length > 0 ? "partial" : "created",
        slow: false,
        botId,
        error:
          errors.length > 0
            ? this.scrub(`${name} was created, but ${errors.join(", and ")}.`)
            : null,
        missing,
        // Named only when the catalogue refused it: Finish then needs another account. A check
        // that didn't complete is tried again on the same account.
        ...(refused && missing.includes("account-model") && account
          ? { accountChecked: account }
          : {}),
        uncertain: false,
        // Made on the plan, by this creation's own record: kept through a Finish.
        ...(this.planned?.onPlan || a.creation?.onPlan ? { onPlan: true as const } : {}),
      },
    }));
    await this.load();
    return { botId, missing };
  }

  /**
   * The bot a create may have made: once connected, read the list and find a
   * bot of that name that was not there before the first Create of it. Never
   * one that was. Only a successful read without a match returns null.
   */
  private async findMade(
    ctx: AccountsContext,
    name: string,
    mark: WriteMark,
  ): Promise<string | null> {
    ctx.update((a) => (a.creation ? { ...a, creation: { ...a.creation, status: "checking" } } : a));
    const before = new Set(this.before);
    // Until a read of the list succeeds, within the deadline: an answer lost to a dropped
    // connection is often followed by a reconnect, and a read made during it is not an answer.
    for (let tries = 0; tries < 150; tries += 1) {
      if (ctx.connected()) {
        try {
          await ctx.refreshBots();
          return ctx.bots().find((bot) => bot.name === name && !before.has(bot.id))?.id ?? null;
        } catch (error) {
          // Retired: bound to a gateway no longer connected, so nothing more is read for it.
          if (error instanceof WriteRetired) {
            error.doubtful = error.unknown;
            throw error;
          }
          // Not read: try again once the connection is back.
        }
      }
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 200));
    }
    // No list was read. Keep the original Create in doubt, including while its gateway is
    // unidentified. A reset, a different gateway, or a newer Create has replaced the owner.
    if (this.creating !== mark) throw new WriteRetired();
    const target = ctx.gatewayNow() === null ? this.ctx : ctx;
    return this.creationFailed(
      target,
      new Error("The gateway's bot list could not be read."),
      true,
    );
  }

  /**
   * Finish a bot whose creation is partial, by its id: write what is missing
   * (the record of its account, its model with the empty fallback list and
   * effort, the bot list showing it, the first task), never create it again.
   */
  async finishBot(botId: string, binding?: WriteBinding, account?: string): Promise<CreatedBot> {
    // Bound to the gateway it was asked of, or else the creation's: never finished on another.
    const creation =
      this.creationGateway === null
        ? undefined
        : { gatewayId: this.creationGateway, target: this.creationTarget };
    return this.boundTo(binding ?? creation, (ctx, mark) => this.finish(ctx, botId, mark, account));
  }

  private async finish(
    ctx: AccountsContext,
    botId: string,
    mark: WriteMark,
    account?: string,
  ): Promise<CreatedBot> {
    this.requireAdmin("Creating a bot");
    const creation = ctx.get().creation;
    if (!creation || creation.status !== "partial" || creation.botId !== botId)
      throw new Error("That bot has nothing left to finish.");
    if (this.finishing === creation) throw new Error("That bot is already being finished.");
    const steps = [...creation.missing];
    // Another account for a check left to Finish: the one the catalogue refused (named in
    // `accountChecked`) always needs one; after a check that didn't complete, Finish tries the
    // same account again unless another is chosen.
    const other = account !== undefined && account !== this.planned?.ref.account;
    if (
      steps.includes("account-model") &&
      !steps.includes("task") &&
      (creation.accountChecked !== undefined || other)
    ) {
      const shared = ctx.get().accounts.find((row) => row.id === account && row.keptBy === null);
      const candidate = ctx.get().firstBotModels?.find((row) => row.provider === shared?.provider);
      if (!account || account === creation.accountChecked || !candidate || !this.planned)
        throw new Error("Choose another account to finish this bot.");
      this.planned = {
        ...this.planned,
        ref: { ...candidate, account },
        effort: null,
        clearEffort: true,
        intent: { mode: "account", account },
      };
      steps.push("preference", "fallbacks");
    }
    this.finishing = creation;
    this.creating = mark;
    try {
      ctx.update((a) =>
        a.creation ? { ...a, creation: { ...a.creation, status: "creating", error: null } } : a,
      );
      return this.withConfirmed(await this.complete(ctx, creation.name, botId, steps, mark));
    } finally {
      if (this.finishing === creation) this.finishing = null;
    }
  }

  /**
   * A connection said which gateway it is. A creation asked of another gateway is that
   * gateway's alone: it is not shown, kept or finished here. The same gateway back keeps it.
   */
  onGateway(gatewayId: string): void {
    // A kept setup sign-in waits for its gateway to name itself, which the connection publishes
    // just after this.
    if (this.leftover?.gateway === gatewayId)
      void Promise.resolve().then(() => this.dropLeftover());
    // An Unlock's line is about the gateway it was pressed for, even one at the same address.
    const clear = this.ctx.get().clear;
    if (clear && clear.gatewayId !== gatewayId) this.ctx.update((a) => ({ ...a, clear: null }));
    // So is a Models change's line, kept unconfirmed when its gateway was slow to come back.
    const change = this.ctx.get().defaultsChange;
    if (change && change.gatewayId !== null && change.gatewayId !== gatewayId)
      this.ctx.update((a) => ({ ...a, defaultsChange: null }));
    // Refused models are the gateway's they were read from (#799): another's, or ones read before
    // the gateway named itself, go, and this one's are read.
    if (this.refusedOn !== gatewayId && this.ctx.get().modelsRefused.length > 0) {
      this.refusalWrites += 1;
      this.ctx.update((a) => ({ ...a, modelsRefused: [] }));
      if (this.ctx.get().status !== "idle") void this.load();
    }
    if (this.creationGateway === null || this.creationGateway === gatewayId) return;
    this.creationGateway = null;
    this.creationTarget = null;
    this.creating = null;
    this.finishing = null;
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = null;
    this.ctx.update((a) => (a.creation ? { ...a, creation: null } : a));
  }

  private creationFailed(
    ctx: AccountsContext,
    error: unknown,
    uncertain: boolean,
    accountCheck?: "unusable" | "unchecked",
  ): never {
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = null;
    const name = ctx.get().creation?.name ?? "the bot";
    const pendingRemoval = uncertain ? null : deletionPendingOf(error);
    ctx.update((a) => ({
      ...a,
      creation: a.creation
        ? {
            ...withoutPendingRemoval(a.creation),
            status: "failed",
            slow: false,
            uncertain,
            ...(accountCheck ? { accountCheck } : {}),
            ...(pendingRemoval !== null ? { pendingRemoval } : {}),
            error: uncertain
              ? `The gateway's answer did not say whether ${name} was made (${errorText(error)}). Create again looks for it first.`
              : errorText(error),
          }
        : null,
    }));
    throw error instanceof Error ? error : new Error(String(error));
  }

  /** Forget a creation that has settled. */
  dismissCreation(failedOnly = false): void {
    this.ctx.update((a) =>
      a.creation &&
      ((a.creation.status === "failed" && !a.creation.uncertain) ||
        (!failedOnly &&
          (a.creation.status === "created" ||
            // The person chose to open the bot as it is; its Account page still says what is missing.
            a.creation.status === "partial")))
        ? { ...a, creation: null }
        : a,
    );
  }

  /**
   * The bot's model with its account and `fallbacks: []`, and its effort, in one patch. `allow`:
   * the person chose this model (#799), so the same patch puts it on the list that refuses it; an
   * effort alone changes no list.
   */
  private async writeModel(
    botId: string,
    ref: ModelRef,
    effort: string | null,
    ctx: AccountsContext = this.ctx,
    owns: () => boolean = () => true,
    allow = true,
    /** With no effort, remove one the bot has (a merge patch's null) instead of leaving it. */
    clearEffort = false,
  ): Promise<void> {
    const entry: RawRecord = { model: { primary: formatModelRef(ref), fallbacks: [] } };
    if (effort) entry.thinkingDefault = effort;
    else if (clearEffort) entry.thinkingDefault = null;
    const model = { agents: { entries: { [botId]: entry } } };
    const paths = [`agents.entries.${botId}.model.fallbacks`];
    const version = ctx.serverVersion?.() ?? null;
    // What this write publishes is its gateway's only while no reset has come since it began.
    const resets = this.resets;
    // The addition's record, once the gateway took the write or may have.
    let recorded: string | null = null;
    try {
      // The model goes on the list that limits the bot in the same write (#799), so a task the
      // bot starts on it isn't refused; and with it nothing is written if the model is refused.
      // A list Clawtrate doesn't change gets nothing: the bot's settings then say why.
      const chosen = { provider: ref.provider.toLowerCase(), model: ref.model };
      const { config, applied } = await this.patchFrom(
        (read) => {
          const added = allow ? allowAddition(read, botId, chosen, version) : null;
          return added !== null && typeof added === "object"
            ? {
                patch: mergePatch(model, added.patch),
                replacePaths: [...paths, ...added.replacePaths],
                added,
              }
            : { patch: model, replacePaths: paths, added: null };
        },
        ctx,
        // Kept once the gateway took it, before the reads that confirm it. An effort alone
        // leaves the line as it was.
        (sent) => {
          if (allow && this.resets === resets) recorded = this.allowedBy(botId, chosen, sent.added);
        },
        // Its answer didn't come: the record says so until a read shows whether it was made.
        (sent) => {
          if (allow && sent.added && this.resets === resets)
            recorded = this.allowedBy(botId, chosen, sent.added, "unconfirmed");
        },
      );
      if (owns()) this.unwritten.delete(botId);
      if (this.resets === resets) {
        if (recorded) this.bindRevision(recorded, config);
        this.refusedAfter(config, applied);
      }
    } catch (error) {
      if (recorded && this.resets === resets) this.rereadSoon(resets);
      throw error;
    }
  }

  /** "Try again" for a created bot whose empty fallback list did not land. */
  async retryFallbacks(botId: string): Promise<void> {
    await this.removeFallbacks(botId);
  }

  /**
   * The context a bot setting writes through: `beforeSend` runs before each request, told
   * whether this setting has sent a write yet, and `check` runs it between steps.
   */
  private checked(
    beforeSend?: (sent: boolean) => void,
    last?: LastWord,
  ): {
    ctx: AccountsContext;
    check: () => void;
  } {
    if (!beforeSend && !last) return { ctx: this.ctx, check: () => {} };
    const base = this.ctx;
    let wrote = false;
    const check = () => beforeSend?.(wrote);
    return {
      check,
      ctx: {
        ...base,
        request: async (method, params, options) => {
          // The caller's last word, the last thing awaited before this write: then the check.
          if (last?.method === method) await lastWord(last);
          try {
            check();
          } catch (error) {
            // Refused here, before anything was sent.
            if (error instanceof Error) Object.defineProperty(error, NOT_SENT, { value: true });
            throw error;
          }
          if (method !== "config.get" && method !== "models.authStatus") wrote = true;
          return base.request(method, params, options);
        },
      },
    };
  }

  /**
   * Change a bot's account, or to no fixed account, with its model and effort (section 11).
   * `beforeSend` runs before each request: the host's check that the screen's gateway is here.
   */
  async changeAccount(
    botId: string,
    account: string | null,
    provider: string,
    model: string,
    effort: string | null,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    requireModelId(model);
    if (account && accountProvider(account) !== provider)
      throw new Error("That account belongs to another provider.");
    this.setWrite({
      what: "account",
      target: botId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      const { ctx, check } = this.checked(beforeSend);
      await this.writeModel(botId, { provider, model, account }, effort, ctx);
      // Before the record is kept here as well as sent: the gateway it is for is still the one.
      check();
      await this.recordIntent(
        botId,
        account ? { mode: "account", account } : { mode: "gateway" },
        ctx,
      );
      // After the last answer: a change whose gateway has gone meanwhile is not shown as saved.
      check();
      this.setWrite({
        what: "account",
        target: botId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "account",
        target: botId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.checkLock(botId);
  }

  /** The bot's model and effort, keeping its account. `beforeSend` as for `changeAccount`. */
  // Claude Code (#1657) ------------------------------------------------------------------

  /**
   * The model a bot made on the plan is made with: a Claude model the gateway lists, as
   * `useClaudeCode` chooses one for a bot with none of its own. Throws when there is none.
   */
  async claudeModelForNewBot(): Promise<string> {
    const model = pickClaudeModel(
      await this.ctx.request("models.list", { view: "all", provider: CLAUDE_PROVIDER }),
      null,
    );
    if (!model) throw new Error("The gateway lists no Claude models for a bot.");
    return model;
  }

  /**
   * Point one bot at Claude Code on the gateway's Mac: an Anthropic model the gateway lists for it
   * (`pickClaudeModel`), with no fallbacks and the `claude-cli` runtime, in one write held to the
   * config it was made from (`claudeCodeRoute`). Once the gateway has taken the write, the change
   * comes back whatever happens after, for Undo: `applied` is `yes` when a read of the config the
   * running gateway applied runs the bot as written, `no` when the read shows it not applied yet,
   * and `unknown` when the read after it failed. A write the gateway refused throws, with nothing
   * to undo.
   */
  async useClaudeCode(
    botId: string,
    beforeSend?: (sent: boolean) => void,
    ready?: () => Promise<void>,
  ): Promise<{ change: ClaudeCodeChange; applied: "yes" | "no" | "unknown" }> {
    this.requireAdmin("Changing a bot's settings");
    // The caller's last word right before the write, after the catalog and the config reads.
    const { ctx, check } = this.checked(
      beforeSend,
      ready ? { method: "config.patch", ready } : undefined,
    );
    const binding = this.ctx.get().bindings.find((b) => b.botId === botId);
    const current =
      binding?.provider && binding.model ? `${binding.provider}/${binding.model}` : null;
    const model = pickClaudeModel(
      await ctx.request("models.list", { agentId: botId, view: "all", provider: CLAUDE_PROVIDER }),
      current,
    );
    if (!model) throw new Error("The gateway lists no Claude models for this bot.");
    let refused: "bot" | "name" | "size" | "source" | null = null;
    // Kept from the moment the gateway took the write (or may have), so it outlives a failed read.
    let taken: ClaudeCodeChange | null = null;
    let result: { config: RawRecord | null; applied: boolean } | null = null;
    try {
      result = await this.patchFrom(
        (read) => {
          const route = claudeCodeRoute(read, botId, model);
          if ("refused" in route) {
            refused = route.refused;
            return null;
          }
          return route;
        },
        ctx,
        (sent) => void (taken = sent.change),
        (sent) => void (taken = sent.change),
      );
    } catch (error) {
      if (taken === null) throw error;
    }
    if (refused === "bot") throw new Error("The gateway's settings don't have this bot.");
    if (refused === "size") throw new Error("This bot's model setting is too large to undo.");
    if (refused === "source") throw new Error(CLAUDE_CODE_SOURCE_REFUSED);
    const change = taken as ClaudeCodeChange | null;
    if (refused || !change) throw new Error("This bot or its model can't be written as a setting.");
    this.rereadSoon(this.resets);
    const read = result as { config: RawRecord | null; applied: boolean } | null;
    // A gateway that went away after taking it: the change stands, and whether it applied isn't known.
    let gone = false;
    try {
      check();
    } catch {
      gone = true;
    }
    if (!read || gone || !read.config) return { change, applied: "unknown" };
    return {
      change,
      applied: read.applied && routedAsWritten(read.config, change) ? "yes" : "no",
    };
  }

  /**
   * Undo of `useClaudeCode`: each setting the write made goes back only while it is still what the
   * write put there (`undoClaudeCodeRoute`); `kept` names those changed since, left as they are.
   * `restored` only when a read of the config the running gateway applied after it has the bot's
   * settings as they were before the write.
   */
  async undoClaudeCode(
    change: ClaudeCodeChange,
    beforeSend?: (sent: boolean) => void,
  ): Promise<ClaudeCodeUndo> {
    this.requireAdmin("Changing a bot's settings");
    const { ctx, check } = this.checked(beforeSend);
    let undo: ReturnType<typeof undoClaudeCodeRoute> | null = null;
    const { config, applied } = await this.patchFrom((read) => {
      undo = undoClaudeCodeRoute(read, change);
      return undo.patch ? { patch: undo.patch, replacePaths: undo.replacePaths } : null;
    }, ctx);
    check();
    this.rereadSoon(this.resets);
    const made = undo as ReturnType<typeof undoClaudeCodeRoute> | null;
    const kept = made?.kept ?? [];
    return {
      kept,
      restored: kept.length === 0 && applied && restoredAsBefore(config, change),
      // Read from the config as it resolves now: a gateway default may still route the model.
      throughProgram: routedThroughProgram(config, change.botId),
    };
  }

  async setModel(
    botId: string,
    model: string,
    effort: string | null,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    requireModelId(model);
    const binding = this.ctx.get().bindings.find((b) => b.botId === botId);
    if (!binding?.provider) throw new Error("Choose an account first.");
    this.setWrite({
      what: "model",
      target: botId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      const { ctx, check } = this.checked(beforeSend);
      // Only a model the person chose goes on a list: the same model with another effort doesn't.
      await this.writeModel(
        botId,
        { provider: binding.provider, model, account: binding.account },
        effort,
        ctx,
        undefined,
        model !== binding.model,
      );
      // After the last answer: a change whose gateway has gone meanwhile is not shown as saved.
      check();
      this.setWrite({
        what: "model",
        target: botId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "model",
        target: botId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.checkLock(botId);
  }

  /**
   * The bot's effort alone (#799), for the model the Effort menu was drawn for (`shown`): only
   * while the bot still runs on that model, read in the same config the patch is held to;
   * otherwise nothing is written. Never its model, never a model list. `beforeSend` as for
   * `changeAccount`.
   */
  async setEffort(
    botId: string,
    shown: { provider: string; model: string },
    effort: string,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    this.setWrite({
      what: "model",
      target: botId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      const { ctx, check } = this.checked(beforeSend);
      let moved = false;
      await this.patchFrom((read) => {
        const entries = asRecord(asRecord(asRecord(read?.config)?.agents)?.entries);
        const now = parseModelRef(readModelConfig(asRecord(entries?.[botId])?.model).primary);
        moved = now?.provider !== shown.provider || now.model !== shown.model;
        return moved
          ? null
          : {
              patch: { agents: { entries: { [botId]: { thinkingDefault: effort } } } },
              replacePaths: [],
            };
      }, ctx);
      check();
      if (moved)
        throw new Error(
          "The bot's model has changed since this was shown, so nothing was changed.",
        );
      this.setWrite({
        what: "model",
        target: botId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "model",
        target: botId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.checkLock(botId);
  }

  /**
   * The bot's fast mode alone (`fast-mode.ts`): `agents.entries.<bot>.fastModeDefault`, never
   * `agents.defaults` and never a model's `params`. Writes what was pressed, `true` or `false`,
   * once; nothing when the bot's own value already is that. The bot's shown value is taken from
   * the config read that confirmed the write. `beforeSend` as for `changeAccount`.
   */
  async setFastMode(
    botId: string,
    on: boolean,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    this.setWrite({
      what: "model",
      target: botId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      const { ctx, check } = this.checked(beforeSend);
      const own = (read: RawRecord | null) => entryOf(read, botId)?.fastModeDefault;
      const { config } = await this.patchFrom(
        (read) =>
          own(read) === on
            ? null
            : {
                patch: { agents: { entries: { [botId]: { fastModeDefault: on } } } },
                replacePaths: [],
              },
        ctx,
      );
      check();
      // A later read that fails leaves the binding as it was: what was saved shows now.
      if (own(config) === on)
        ctx.update((a) => this.patchBinding(a, botId, (b) => ({ ...b, fast: on })));
      this.setWrite({
        what: "model",
        target: botId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "model",
        target: botId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.checkLock(botId);
  }

  // A model on a bot's model list (#799) -------------------------------------------------

  /**
   * The record of what one write put on a bot's list, `added` once the gateway took it, or
   * `unconfirmed` when its answer didn't come; its revision comes from the read after it
   * (`bindRevision`) or a later accounts read (`settledAllowed`). A write for the bot that added none
   * ends the line. Returns the record's id, or null when there is none.
   */
  private allowedBy(
    botId: string,
    ref: AllowRef,
    added: AllowAddition | null,
    status: "added" | "unconfirmed" = "added",
  ): string | null {
    // The gateway this was written on, by its identity: Undo acts only there.
    const gatewayId = this.ctx.gatewayNow();
    const id = this.ctx.randomId();
    let kept: string | null = null;
    this.ctx.update((a) => {
      // A write that added nothing ends the line for that bot, unless it saved the very model the
      // line names again (a retry after a failed read): that entry is still the line's, and so
      // is its Undo.
      if (!added) {
        const same = a.allowed?.provider === ref.provider && a.allowed.model === ref.model;
        if (a.allowed?.botId === botId && same) kept = a.allowed.id;
        return a.allowed?.botId === botId && !same ? { ...a, allowed: null } : a;
      }
      kept = id;
      const allowed: ModelAllowed = {
        id,
        gatewayId,
        botId,
        provider: ref.provider,
        model: ref.model,
        entry: added.entry,
        scope: added.place,
        revision: null,
        status,
        error: null,
        at: this.ctx.now(),
      };
      return { ...a, allowed };
    });
    this.allowedSeq = this.nextSeq();
    return kept;
  }

  /**
   * An addition's revision, from the read right after it: the config's `hash` there, which its
   * Undo is held to. A read that doesn't show the entry on its list leaves it for a later one.
   */
  private bindRevision(id: string, config: RawRecord | null): void {
    const hash = typeof config?.hash === "string" ? config.hash : null;
    if (hash === null) return;
    this.ctx.update((a) => {
      const allowed = a.allowed;
      if (allowed?.id !== id || allowed.revision !== null) return a;
      if (!holdsAddition(config, allowed.botId, { entry: allowed.entry, place: allowed.scope }))
        return a;
      return { ...a, allowed: { ...allowed, status: "added", revision: hash } };
    });
    this.allowedSeq = this.nextSeq();
  }

  /**
   * "Allow <model>": the model the button names (`shown`, as the refusal resolved it) onto the list
   * that refuses it, only while the bot's model, resolved as the gateway resolves it, is still that
   * model and its list, read now, still refuses it; otherwise nothing is written and the refusals
   * are read again, so the line shows what is true now. A write whose answer didn't come is
   * `unconfirmed` until the accounts, read again, show whether it was made. Admin only; nothing
   * asks for wider access.
   */
  async allowModel(
    botId: string,
    shown: AllowRef,
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    const { ctx, check } = this.checked(beforeSend);
    const version = ctx.serverVersion?.() ?? null;
    const resets = this.resets;
    const read: { ref: AllowRef | null; why: NoAllow | null } = { ref: null, why: null };
    let recorded: string | null = null;
    let result: { config: RawRecord | null; applied: boolean };
    try {
      result = await this.patchFrom(
        (config) => {
          read.ref = botModelRef(config, botId);
          if (read.ref?.provider !== shown.provider || read.ref.model !== shown.model) return null;
          const added = allowAddition(config, botId, read.ref, version);
          if (added === null || typeof added === "object") return added;
          read.why = added;
          return null;
        },
        ctx,
        // Kept once the gateway took it, before the reads that confirm it, for this gateway only.
        (sent) => {
          if (this.resets === resets && read.ref) recorded = this.allowedBy(botId, read.ref, sent);
        },
        (sent) => {
          if (this.resets === resets && read.ref)
            recorded = this.allowedBy(botId, read.ref, sent, "unconfirmed");
        },
      );
    } catch (error) {
      // The gateway took it, or may have: the line says which, and a read again settles it.
      if (recorded && this.resets === resets) {
        this.rereadSoon(resets);
        return;
      }
      throw error;
    }
    check();
    if (this.resets === resets) {
      if (recorded) this.bindRevision(recorded, result.config);
      this.refusedAfter(result.config, result.applied);
    }
    if (read.ref?.provider !== shown.provider || read.ref?.model !== shown.model)
      throw new Error("The bot's model has changed since this was shown, so nothing was changed.");
    if (read.why !== null) throw new Error(NO_ALLOW_WORDS[read.why]);
  }

  /**
   * Undo of the line: the one entry its addition put on a list, taken out of that very list, only
   * while the config is the revision read right after the addition (`ModelAllowed.revision`), and
   * held to it by its hash: once anyone has changed the config since, nothing is written and the
   * record is `changed`. Only for the addition the screen shows (`shown.id`), and only on the
   * gateway it was written on (`gatewayId`): another addition, even of the same entry, or another
   * gateway at the same address writes nothing. Nothing else is written: not the bot's earlier
   * model, and not an entry left as the list's last, which would lift the limit.
   */
  async undoAllowed(
    shown: { botId: string; id: string },
    beforeSend?: (sent: boolean) => void,
  ): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    const allowed = this.ctx.get().allowed;
    if (!allowed || allowed.botId !== shown.botId || allowed.id !== shown.id)
      throw new Error("That change is no longer the latest one here, so nothing was undone.");
    if (allowed.gatewayId === null || allowed.gatewayId !== this.ctx.gatewayNow())
      throw new Error("That change was made on another gateway, so nothing was undone.");
    if (allowed.status === "undoing" || allowed.status === "undone") return;
    const revision = allowed.revision;
    if ((allowed.status !== "added" && allowed.status !== "failed") || revision === null)
      throw new Error("That change can't be undone here now, so nothing was undone.");
    const resets = this.resets;
    const settle = (status: ModelAllowed["status"], error: string | null = null) => {
      if (this.resets !== resets) return;
      this.ctx.update((a) =>
        a.allowed?.id === allowed.id
          ? { ...a, allowed: { ...a.allowed, status, error, at: this.ctx.now() } }
          : a,
      );
    };
    const current = () =>
      this.resets === resets &&
      this.ctx.gatewayNow() === allowed.gatewayId &&
      this.ctx.get().allowed?.id === allowed.id;
    const { ctx, check } = this.checked(beforeSend);
    settle("undoing");
    const outcome = { taken: false, changed: false, unsure: false };
    try {
      const { config, applied } = await this.patchFrom(
        (read) => {
          // Checked again once read: the addition shown is still the record, and the config is
          // still the revision it left, so nothing changed while the read was out either.
          const removal =
            read?.hash === revision && this.ctx.get().allowed?.id === allowed.id
              ? allowRemoval(read, allowed.botId, { entry: allowed.entry, place: allowed.scope })
              : null;
          outcome.changed = removal === null;
          return removal;
        },
        ctx,
        () => {
          outcome.taken = true;
          settle("undone");
        },
        () => {
          outcome.unsure = true;
        },
      );
      check();
      if (outcome.changed) settle("changed");
      if (this.resets === resets) {
        this.refusedAfter(config, applied);
        // Taken, and no read of the running gateway yet: the accounts are read again for it.
        if (outcome.taken && !applied) this.rereadSoon(resets);
      }
    } catch (error) {
      // The gateway took it and a read after it failed: it is out, as the gateway answered, and
      // what it refuses now comes from a read of the running gateway, made again.
      if (outcome.taken) {
        this.log(`undo of ${allowed.entry} for ${allowed.botId}: the read after it failed`);
        if (this.resets === resets) this.rereadSoon(resets);
        return;
      }
      // Read back the original list on the same gateway without resending the patch.
      if (outcome.unsure) {
        const back = await this.readBack(ctx, revision, current);
        if (!current()) return;
        if (back) {
          const present = listHasEntry(back, allowed.botId, {
            entry: allowed.entry,
            place: allowed.scope,
          });
          settle(present ? "changed" : "undone");
          this.refusedAfter(back, true);
          return;
        }
      }
      settle("failed", this.scrub(errorText(error)));
      throw error;
    }
  }

  /** After a lost Undo reply, look for a new, applied revision on the same gateway. */
  private async readBack(
    ctx: AccountsContext,
    revision: string,
    current: () => boolean,
  ): Promise<RawRecord | null> {
    for (let tries = 0; tries < REREADS; tries += 1) {
      if (tries > 0) await new Promise<void>((resolve) => setTimeout(() => resolve(), REREAD_MS));
      if (!current()) break;
      const read = await ctx.request("config.get", {}).then(asRecord, () => null);
      if (
        read &&
        asRecord(read.config) &&
        typeof read.hash === "string" &&
        read.hash !== revision &&
        appliedConfig(read)
      )
        return read;
    }
    return null;
  }

  /** "Remove fallbacks": the bot's model keeps its account; its fallback list becomes empty. */
  async removeFallbacks(botId: string, beforeSend?: (sent: boolean) => void): Promise<void> {
    this.requireAdmin("Changing a bot's settings");
    this.setWrite({
      what: "fallbacks",
      target: botId,
      status: "saving",
      error: null,
      at: this.ctx.now(),
    });
    try {
      const { ctx, check } = this.checked(beforeSend);
      await this.patch(
        { agents: { entries: { [botId]: { model: { fallbacks: [] } } } } },
        [`agents.entries.${botId}.model.fallbacks`],
        ctx,
      );
      check();
      this.unwritten.delete(botId);
      this.setWrite({
        what: "fallbacks",
        target: botId,
        status: "saved",
        error: null,
        at: this.ctx.now(),
      });
    } catch (error) {
      this.setWrite({
        what: "fallbacks",
        target: botId,
        status: "failed",
        error: errorText(error),
        at: this.ctx.now(),
      });
      throw error;
    }
    await this.checkLock(botId);
  }

  // Settings › Models: the defaults every bot uses (gateway-settings.md sections 4.1, 6, 7) ------

  /** Change one default or apply a backup edit to the list from the hash-bearing read. */
  async setDefaults(
    values: ChosenDefaults,
    restart: boolean,
    beforeSend?: (sent: boolean) => void,
    edit?: DefaultsBackupEdit,
    changeId?: string,
  ): Promise<void> {
    this.requireAdmin("Changing the default model");
    // Backups change one at a time: a whole list could drop one another device added.
    if ("fallbacks" in values) throw new Error("Backup models change one at a time.");
    const held = changeId === undefined ? null : this.currentDefaultsChange(changeId, "held");
    if (changeId !== undefined && !held)
      throw new Error("This change is no longer waiting to save.");
    // A held change saves what it holds: its values and its own backup edit, nothing new.
    if (held && edit) throw new Error("A change waiting to save can't take another backup edit.");
    if (held && (defaultsCut(held, "after") || defaultsCut(held, "backupEdit")))
      throw new Error("This change is too long for Clawtrate to keep, so it can't be saved here.");
    if (!held) this.checkDefaults(values, edit);
    await this.writeDefaults(
      held?.after ?? values,
      restart,
      held,
      beforeSend,
      held ? held.backupEdit : edit,
    );
  }

  /** Put back the record the viewer saw, while its settings still hold what it wrote. */
  async putBackDefaults(
    beforeSend?: (sent: boolean) => void,
    changeId?: string,
    restart = false,
  ): Promise<void> {
    this.requireAdmin("Changing the default model");
    const last = this.currentDefaultsChange(changeId, "saved");
    if (!last || last.canPutBack === false)
      throw new Error("This change is no longer available to put back.");
    // A cut value is a digest, not a model: it is never written back.
    if (defaultsCut(last, "before")) throw new Error(PUT_BACK_CUT);
    await this.writeDefaults(last.before, restart, last, beforeSend);
  }

  private currentDefaultsChange(id: string | undefined, status: DefaultsChange["status"]) {
    const change = this.ctx.get().defaultsChange;
    return id !== undefined && change?.id === id && change.status === status ? change : null;
  }

  /** The values a person can set here: models the gateway lists, a level the model offers. */
  private checkDefaults(
    values: DefaultsValues,
    edit?: DefaultsBackupEdit,
    defaultPrimary = this.ctx.get().defaults?.primary ?? null,
  ): void {
    const state = this.ctx.get();
    const listed = (ref: string, forBackup = false) => {
      const parsed = parseModelRef(ref);
      if (!parsed) return false;
      if (
        !state.models.some(
          (m) => m.available && m.provider === parsed.provider && m.id === parsed.model,
        )
      )
        return false;
      if (parsed.account !== null)
        return state.accounts.some(
          (a) =>
            a.id === parsed.account &&
            !a.keptBy &&
            usableDefaultsAccount(a.status) &&
            state.defaultModelAccounts?.includes(a.id),
        );
      return (
        !forBackup ||
        state.accounts.some(
          (a) =>
            a.provider === parsed.provider &&
            !a.keptBy &&
            usableDefaultsAccount(a.status) &&
            state.defaultModelAccounts?.includes(a.id),
        )
      );
    };
    const keptByOne = (ref: string) => {
      const account = parseModelRef(ref)?.account;
      return state.accounts.some((a) => a.id === account && a.keptBy);
    };
    if (!edit && Object.keys(values).length === 0) throw new Error("Nothing to change.");
    if (values.primary && keptByOne(values.primary))
      throw new Error("That account is one bot's own, so the other bots can't use it.");
    if (values.primary !== undefined && (values.primary === null || !listed(values.primary)))
      throw new Error("Choose a model available to every bot.");
    if (edit?.operation === "add" && !listed(edit.model, true))
      throw new Error("Choose a backup model available to every bot.");
    if (values.thinking !== undefined && values.thinking !== null) {
      const primary = resolveDefaultsModel(values.primary ?? defaultPrimary, state.models);
      const model = state.models.find(
        (m) => m.provider === primary?.provider && m.id === primary?.model,
      );
      if (!model?.levels.includes(values.thinking))
        throw new Error("The default model doesn't offer that thinking level.");
    }
  }

  /** Every comparison and the replacement list come from the read that supplies baseHash. */
  private async writeDefaults(
    requested: DefaultsValues,
    restartPressed: boolean,
    previous: DefaultsChange | null,
    beforeSend?: (sent: boolean) => void,
    edit?: DefaultsBackupEdit,
  ): Promise<void> {
    const ctx = this.ctx;
    const gatewayId = ctx.gatewayNow();
    const resets = this.resets;
    const target = ctx.target();
    const retired = () => {
      const here = ctx.gatewayNow();
      return (
        this.resets !== resets ||
        ctx.target() !== target ||
        (gatewayId !== null && here !== null && here !== gatewayId)
      );
    };
    const named = () => gatewayId === null || ctx.gatewayNow() === gatewayId;
    const active = () => !previous || ctx.get().defaultsChange?.id === previous.id;
    const assertReady = () => {
      beforeSend?.(false);
      if (retired() || !named() || !ctx.connected())
        throw new Error("The connection changed before saving.");
      if (!active()) throw new Error("This change is no longer available.");
    };
    assertReady();
    const readSeq = this.nextDefaultsRead();
    const read = asRecord(await ctx.request("config.get", {}));
    assertReady();
    if (!read?.config || read.valid === false || typeof read.hash !== "string" || !read.hash)
      throw new Error("OpenClaw didn't provide a configuration revision to save against.");
    const found = this.readDefaults(read);
    const authored = Object.hasOwn(read, "parsed") ? readModelDefaults(read.parsed) : found;
    const undoing = previous?.status === "saved" || previous?.putBack === true;
    if (!undoing) this.checkDefaults(edit ? {} : requested, edit, found.primary);
    const editingBackups = edit !== undefined || "fallbacks" in requested;
    const list = found.fallbacks ?? [];
    if (editingBackups && (found.backupsUnread || list.length > MAX_FALLBACKS)) {
      this.showDefaults(found, readSeq);
      throw new Error("Lists with more than 16 backup models can't be edited here.");
    }
    // Every backup this change keeps is sent back as the config writes it: a substitution another
    // device wrote in one entry stays theirs. Entries match the resolved list one for one. The
    // screen offers no edit for a list it shows as coming from elsewhere (`backupsFrom`): the
    // same check. This read is shown, so the screen says so at once and a held edit of it ends.
    const written = authored.fallbacks ?? [];
    if (editingBackups && (written.length !== list.length || found.backupsFrom !== undefined)) {
      this.showDefaults(found, readSeq);
      throw new Error(
        "OpenClaw supplies the backup list indirectly. The backup list can't be edited here.",
      );
    }
    const asWritten = (fallbacks: string[] | null): string[] | null => {
      if (!fallbacks) return fallbacks;
      const left = list.map((ref, i) => ({ ref, as: written[i]! }));
      return fallbacks.map((ref) => {
        const at = left.findIndex((each) => each.ref === ref);
        return at < 0 ? ref : left.splice(at, 1)[0]!.as;
      });
    };
    let after = requested;
    if (edit) {
      const key = (ref: string) => {
        const parsed = resolveDefaultsModel(ref, ctx.get().models);
        return parsed ? `${parsed.provider}/${parsed.model}` : ref;
      };
      // The model as the catalog names it, with the account the edit was checked for.
      const named = (ref: string) => {
        const parsed = resolveDefaultsModel(ref, ctx.get().models);
        return parsed ? formatModelRef(parsed) : ref;
      };
      const exists = list.some((ref) => key(ref) === key(edit.model));
      if (edit.operation === "add" && !exists && list.length >= MAX_FALLBACKS)
        throw new Error(`At most ${MAX_FALLBACKS} backup models.`);
      if (
        edit.operation === "add" &&
        !exists &&
        found.primary &&
        key(found.primary) === key(edit.model)
      )
        throw new Error("Choose a backup different from the default model.");
      // Rows are named by what they resolve to: two alike can't be told apart, so neither goes.
      if (edit.operation === "remove" && list.filter((ref) => ref === edit.model).length > 1)
        throw new Error(
          "This model is in the list more than once, so Clawtrate can't tell which to remove.",
        );
      const index = list.indexOf(edit.model);
      const fallbacks =
        edit.operation === "remove" && index >= 0
          ? list.toSpliced(index, 1)
          : edit.operation === "add" && !exists
            ? [...list, named(edit.model)]
            : found.fallbacks;
      after = { fallbacks };
    }
    const fields = Object.keys(after) as Array<keyof DefaultsValues>;
    const before = defaultsValues(found, fields);
    const expected = previous?.status === "saved" ? previous.after : previous?.before;
    // Put back, and a held change confirmed later, also compare what is written: a substitution
    // another device wrote since, which resolves to the same model, is still theirs. (A held change
    // made over a substitution, `canPutBack` false, compared only what it resolves to.)
    const rewritten =
      previous !== null &&
      (previous.status === "saved" || previous.canPutBack !== false) &&
      expected !== undefined &&
      !sameDefaults(expected, defaultsValues(authored, fields));
    if (
      previous &&
      expected &&
      (!sameDefaults(expected, before) || rewritten) &&
      (!edit || undoing)
    ) {
      this.publishDefaults(
        found,
        { ...previous, status: "changedSince", current: before, at: ctx.now() },
        readSeq,
      );
      return;
    }
    const unchanged = sameDefaults(before, after);
    const rawModel = defaultsModelOf(read.config);
    // A merge patch treats a scalar model as an empty object. Carry its primary when this patch
    // introduces fallbacks, and compare it when reading back. The Undo only owns the backup list.
    const preservePrimary = editingBackups && typeof rawModel === "string" && !("primary" in after);
    if (preservePrimary && found.primary !== authored.primary)
      throw new Error(
        "OpenClaw supplies the default model indirectly. The backup list can't be edited here.",
      );
    const readBackValues = preservePrimary ? { ...after, primary: found.primary } : after;
    const patchValues =
      "fallbacks" in readBackValues
        ? { ...readBackValues, fallbacks: asWritten(readBackValues.fallbacks ?? null) }
        : readBackValues;
    const restart = !unchanged && (found.reloadOff || (await this.restartBound(ctx, fields)));
    assertReady();
    // The accounts may have changed during the lookup.
    if (!undoing) this.checkDefaults(edit ? {} : requested, edit, found.primary);
    const change: DefaultsChange = {
      id: ctx.randomId(),
      status: "saving",
      before,
      after,
      current: null,
      restart,
      putBack: undoing,
      canPutBack: !unchanged && sameDefaults(before, defaultsValues(authored, fields)),
      ...(edit ? { backupEdit: edit } : {}),
      error: null,
      at: ctx.now(),
      gatewayId,
    };
    if (restart && !restartPressed) {
      this.publishDefaults(found, { ...change, status: "held" }, readSeq);
      return;
    }
    this.setDefaultsChange(change);
    let acknowledged = false;
    let noop = false;
    let sent = false;
    try {
      beforeSend?.(false);
      sent = true;
      const reply = asRecord(
        await ctx.request("config.patch", {
          raw: JSON.stringify(edit && unchanged ? {} : defaultsPatch(patchValues)),
          baseHash: read.hash,
          ...(editingBackups ? { replacePaths: ["agents.defaults.model.fallbacks"] } : {}),
        }),
      );
      acknowledged = true;
      noop = reply?.noop === true;
    } catch (error) {
      if (
        !sent ||
        isCertainRefusal(error) ||
        (error instanceof Error && error.name === "NotSentError")
      ) {
        const said = errorText(error);
        const stale = /changed since last load|config changed/i.test(said);
        const epoch = ctx.socketEpoch?.();
        const latestSeq = this.nextDefaultsRead();
        const latest =
          stale && ctx.connected() && named() && !retired()
            ? await ctx.request("config.get", {}).then(asRecord, () => null)
            : null;
        const unsent = !sent || (error instanceof Error && error.name === "NotSentError");
        if (unsent && previous?.status === "held") {
          // Nothing reached OpenClaw: the same change waits for Save and restart again.
          if (!retired() && ctx.get().defaultsChange?.id === change.id)
            this.setDefaultsChange(previous);
          throw new Error(DEFAULTS_NOT_SENT, { cause: error });
        }
        // The re-read's values are shown by their read's number, whoever has the line now; the
        // failed record only while this change still has it.
        const fresh =
          validDefaultsAnswer(latest) &&
          !retired() &&
          ctx.connected() &&
          named() &&
          epoch === ctx.socketEpoch?.()
            ? this.readDefaults(latest)
            : null;
        if (!retired() && ctx.get().defaultsChange?.id === change.id) {
          const failed: DefaultsChange = {
            ...change,
            status: "failed",
            error: stale
              ? "Changed on another device. Choose the change again to save."
              : this.scrub(said),
            at: ctx.now(),
          };
          if (fresh) this.publishDefaults(fresh, failed, latestSeq, change.id);
          else this.setDefaultsChange(failed);
        } else if (fresh) this.showDefaults(fresh, latestSeq);
        throw error;
      }
    }
    if (retired()) return;
    if (restart && !noop && acknowledged && named() && ctx.get().defaultsChange?.id === change.id)
      this.setDefaultsChange({ ...change, status: "restarting", at: ctx.now() });
    await this.readBackDefaults(
      change,
      readBackValues,
      read.configRevisionHash,
      acknowledged,
      noop,
      retired,
      named,
    );
  }

  /** Whether any setting changed restarts OpenClaw, by `config.schema.lookup`'s `reloadKind`. */
  private async restartBound(
    ctx: AccountsContext,
    fields: Array<keyof DefaultsValues>,
  ): Promise<boolean> {
    const paths = new Set(
      fields.map((f) =>
        f === "thinking" ? "agents.defaults.thinkingDefault" : "agents.defaults.model",
      ),
    );
    for (const path of paths) {
      const kind = await ctx.request("config.schema.lookup", { path }).then(
        (answer) => asRecord(answer)?.reloadKind,
        () => undefined,
      );
      // A kind that can't be read is treated as a restart (section 7).
      if (kind !== "hot" && kind !== "none") return true;
    }
    return false;
  }

  /** Reconcile on the original gateway. Each answer belongs to the socket that read it. */
  private async readBackDefaults(
    change: DefaultsChange,
    expected: DefaultsValues,
    revisionBefore: unknown,
    acknowledged: boolean,
    noop: boolean,
    retired: () => boolean,
    named: () => boolean,
  ): Promise<void> {
    const ctx = this.ctx;
    const { restart } = change;
    const started = ctx.now();
    const version = ctx.serverVersion?.();
    const restartMs =
      ctx.restartWaitMs ?? (version && !openClawAtLeast(version, 2026, 11, 10) ? 360_000 : 60_000);
    let goneAt: number | null = null;
    let pending: { defaults: ModelDefaults; epoch: number | undefined; seq: number } | null = null;
    const pause = () => new Promise<void>((done) => setTimeout(done, restart ? 500 : 200));
    const fields = Object.keys(change.after) as Array<keyof DefaultsValues>;
    for (let reads = 0; reads < 2_000; reads += 1) {
      if (retired()) return;
      if (ctx.now() - (goneAt ?? started) > (restart ? restartMs : 20_000)) break;
      if (!ctx.connected() || !named()) {
        goneAt ??= ctx.now();
        pending = null;
        await pause();
        continue;
      }
      const epoch = ctx.socketEpoch?.();
      const seq = this.nextDefaultsRead();
      const read = await ctx.request("config.get", {}).then(asRecord, () => null);
      if (retired()) return;
      if (
        read &&
        validDefaultsAnswer(read) &&
        ctx.connected() &&
        named() &&
        epoch === ctx.socketEpoch?.()
      ) {
        const found = this.readDefaults(read);
        // Another change is the screen's now (a newer save, or one refused): this save's values
        // still reach the screen, unless a read sent after this one is shown; its line doesn't.
        if (ctx.get().defaultsChange?.id !== change.id) {
          this.showDefaults(found, seq);
          return;
        }
        // A read sent after this one is on screen: the line follows what is shown, so this
        // read decides nothing and the next one is sent.
        if (seq < this.defaultsShown) {
          pending = null;
          await pause();
          continue;
        }
        const matches =
          !(found.backupsUnread && "fallbacks" in expected) &&
          sameDefaults(
            expected,
            defaultsValues(found, Object.keys(expected) as Array<keyof DefaultsValues>),
          );
        const revision = read.configRevisionHash;
        const reported = typeof revision === "string";
        const changed = revision !== revisionBefore;
        const settledRevision = !reported || changed || (noop && matches);
        const applied =
          read.configRevisionHash === undefined ||
          (reported && read.appliedConfigHash === revision);
        pending =
          reported && settledRevision && matches && !applied
            ? { defaults: found, epoch, seq }
            : null;
        if (settledRevision && applied && (acknowledged || matches)) {
          const at = ctx.now();
          this.publishDefaults(
            found,
            matches
              ? {
                  ...change,
                  status: "saved",
                  canPutBack: change.canPutBack === true && acknowledged && !noop,
                  at,
                }
              : { ...change, status: "changedSince", current: defaultsValues(found, fields), at },
            seq,
            change.id,
          );
          return;
        }
      }
      await pause();
    }
    if (retired() || ctx.get().defaultsChange?.id !== change.id) return;
    const at = ctx.now();
    if (
      pending &&
      pending.seq >= this.defaultsShown &&
      ctx.connected() &&
      named() &&
      ctx.socketEpoch?.() === pending.epoch
    ) {
      this.publishDefaults(
        pending.defaults,
        { ...change, status: "notApplied", at },
        pending.seq,
        change.id,
      );
    } else {
      this.setDefaultsChange({ ...change, status: "unconfirmed", at });
    }
  }

  /** A number for a config read about to be sent, in the order reads are sent. */
  private nextDefaultsRead(): number {
    this.defaultsReads += 1;
    return this.defaultsReads;
  }

  /** Whether read `seq` may show its defaults: no read sent after it has been shown. */
  private showsDefaults(seq: number): boolean {
    if (seq < this.defaultsShown) return false;
    this.defaultsShown = seq;
    return true;
  }

  /** The defaults a `config.get` answer shows, with no credential in where a list comes from. */
  private readDefaults(answer: unknown): ModelDefaults {
    return readDefaultsOfAnswer(answer, (text) => this.scrub(this.ctx.scrub?.(text) ?? text));
  }

  /** The defaults from read `seq`, if it is the newest shown. */
  private showDefaults(defaults: ModelDefaults, seq: number): void {
    if (!this.showsDefaults(seq)) return;
    this.ctx.update((a) => endHeldBackups({ ...a, defaults, defaultModel: defaults.primary }));
  }

  /** The change record (only while `activeId` is the screen's), and read `seq`'s defaults. */
  private publishDefaults(
    defaults: ModelDefaults,
    change: DefaultsChange,
    seq: number,
    activeId?: string,
  ): void {
    const show = this.showsDefaults(seq);
    this.ctx.update((a) => {
      const next = {
        ...a,
        ...(show ? { defaults, defaultModel: defaults.primary } : {}),
        defaultsChange:
          activeId === undefined || a.defaultsChange?.id === activeId ? change : a.defaultsChange,
      };
      return show ? endHeldBackups(next) : next;
    });
  }

  private setDefaultsChange(change: DefaultsChange): void {
    this.ctx.update((a) => ({ ...a, defaultsChange: change }));
  }

  // The connection -------------------------------------------------------------------------

  /**
   * After a hello: a sign-in from the last connection has ended with it; read again.
   * `reload: false`: a reconnect made only to check again (Get help's repair) ends any active
   * sign-in locally and sends nothing. The repair calls `confirmEnded` once its checks are done.
   */
  onHello({ reload = true }: { reload?: boolean } = {}): void {
    const signIn = this.ctx.get().signIn;
    if (signIn?.flow === "token" && !this.setupTokenEnabled()) {
      this.modelBefore = null;
      this.setupStarting = null;
      this.signInCancel = null;
      this.forgetSecrets();
      this.ctx.update((accounts) => ({ ...accounts, signIn: null }));
    } else if (signIn && isActive(signIn)) {
      this.setSignIn(signIn.id, { stage: "ended", step: null, cancelling: false, saving: false });
    }
    if (!reload) return;
    // Only once a screen has asked: the accounts are read for the screens that show them.
    if (!this.confirmEnded() && this.ctx.get().status !== "idle") void this.load();
  }

  /**
   * Confirm a sign-in that ended with the last connection, or one that ended unsure (it stays
   * failed) whose read the closed connection dropped. False when there is none. A setup sign-in
   * let go before its end was confirmed is ended here too.
   */
  confirmEnded(): boolean {
    this.dropLeftover();
    const ended = this.ctx.get().signIn;
    if (
      !(ended?.stage === "ended" || (ended?.stage === "failed" && ended.unsure)) ||
      (ended.result !== null && !ended.result.readFailed)
    )
      return false;
    // The gateway's setup session isn't bound to a connection (#932): it is ended here, then
    // what it may have saved is removed; never on another gateway answering at the address.
    const cancelled =
      ended.result === null &&
      this.setupTokenEnabled() &&
      ended.flow === "token" &&
      this.onSetupGateway(ended.id)
        ? this.ctx
            .request("wizard.cancel", { sessionId: ended.id })
            .then(() => undefined)
            .catch(() => undefined)
        : Promise.resolve();
    void cancelled.then(() => this.afterSignIn(ended.id, ended.known));
    return true;
  }

  /** The connection went: what waits on it is let go. */
  onClose(): void {
    this.signInAbort?.abort();
    this.signInAbort = null;
    this.endConfirmation();
    const signIn = this.ctx.get().signIn;
    if (signIn && isActive(signIn))
      this.setSignIn(signIn.id, { stage: "ended", step: null, cancelling: false, saving: false });
    // A sign-in ends with its connection: what it was given goes with it.
    this.forgetSecrets();
  }

  /** Another gateway: nothing read from this one is kept. */
  reset(): void {
    this.modelBefore = null;
    this.setupStarting = null;
    this.signInCancel = null;
    // A write under way belongs to the gateway it was asked of: retired, it sends nothing more.
    this.resets += 1;
    this.findAsked = null;
    // An Unlock's line is about the gateway it was pressed for.
    if (this.ctx.get().clear) this.ctx.update((a) => ({ ...a, clear: null }));
    // A model list's line and its refusals are the gateway's they were read from (#799).
    if (this.ctx.get().allowed || this.ctx.get().modelsRefused.length > 0)
      this.ctx.update((a) => ({ ...a, allowed: null, modelsRefused: [] }));
    this.refusedOn = null;
    this.clearing = null;
    this.creating = null;
    this.creationGateway = null;
    this.creationTarget = null;
    this.finishing = null;
    this.onClose();
    this.kinds.clear();
    this.intents.clear();
    this.pickerRead = null;
    this.unwritten.clear();
    this.bindingRevisions.clear();
    this.pictureReads.clear();
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = null;
  }
}

/**
 * A model id the person chose, under the one rule the typed field and the bridge use
 * (`modelIdProblem`), before anything is asked of the gateway: never a pattern (#799).
 */
function requireModelId(model: string): void {
  if (modelIdProblem(model) !== null) throw new Error("invalid model");
}

/**
 * An addition's record after an accounts read of the config (#799), on the gateway it was made on.
 * One not confirmed, or made with no revision read after it, counts as made once a read shows its
 * entry on its list (the read the write was based on didn't have it: `allowAddition` adds only an
 * entry that list refuses), bound to that read's revision. If a read finds the entry missing,
 * the outcome stays visible. A made one whose config has changed since is `changed`: Undo
 * is no longer offered.
 */
function settledAllowed(
  allowed: ModelAllowed | null,
  config: RawRecord | null,
  gatewayId: string | null,
): ModelAllowed | null {
  if (
    !allowed ||
    !config ||
    !asRecord(config.config) ||
    allowed.gatewayId === null ||
    allowed.gatewayId !== gatewayId
  )
    return allowed;
  const hash = typeof config.hash === "string" ? config.hash : null;
  if (
    allowed.status === "unconfirmed" ||
    (allowed.status === "added" && allowed.revision === null)
  ) {
    const addition = { entry: allowed.entry, place: allowed.scope };
    if (holdsAddition(config, allowed.botId, addition))
      return hash === null ? allowed : { ...allowed, status: "added", revision: hash };
    if (allowed.status === "unconfirmed") {
      if (!appliedConfig(config) || listHasEntry(config, allowed.botId, addition)) return allowed;
      return { ...allowed, status: "not-added" };
    }
    return { ...allowed, status: "changed" };
  }
  if ((allowed.status === "added" || allowed.status === "failed") && hash !== allowed.revision)
    return { ...allowed, status: "changed" };
  return allowed;
}

/** Whether a `config.get` answer is the config the running gateway has applied. */
function appliedConfig(config: RawRecord | null): boolean {
  return (
    config?.configRevisionHash === undefined ||
    config.appliedConfigHash === config.configRevisionHash
  );
}

/** The revision hash the running gateway has applied, when `config.get` names one within bounds. */
function appliedConfigHashOf(config: RawRecord | null): string | null {
  const hash = config?.appliedConfigHash;
  return typeof hash === "string" && hash.length > 0 && hash.length <= MAX_PREF_ID_CHARS
    ? hash
    : null;
}

/** One JSON merge patch made of two: objects merged key by key, anything else from `b`. */
function mergePatch(a: RawRecord, b: RawRecord): RawRecord {
  const out: RawRecord = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const left = asRecord(out[key]);
    const right = asRecord(value);
    out[key] =
      left && right && !Array.isArray(left) && !Array.isArray(right)
        ? mergePatch(left, right)
        : value;
  }
  return out;
}

/**
 * The gateway a read was answered by: the identity its connection named, when the read ended on
 * the connection it began on; null when that identity wasn't known, or the connection changed.
 */
function answeredBy(began: ReadStamp, ended: ReadStamp): string | null {
  if (ended.target !== began.target || ended.connectedAt !== began.connectedAt) return null;
  if (began.gatewayId !== null && ended.gatewayId !== began.gatewayId) return null;
  return ended.gatewayId;
}

/**
 * An Unlock or Clear that ended unsure (`unanswered`, `unread`, `kept`), settled by the read the
 * page shows when that read began after its send, was answered by the gateway the press was sent
 * to, and finds no stored order for its provider: the press becomes `cleared` with that read's
 * number and time, and the bot's evidence forgets the lock at once, so the page never shows
 * "Unlocked" beside "The lock is gone". A change with no press behind it keeps its warning, and a
 * read of a gateway not yet named, or of another, settles nothing, nor does one a newer attempt
 * has failed after.
 */
function settleClear(a: AccountsState): AccountsState {
  const clear = a.clear;
  if (
    !clear ||
    clear.sentSeq === null ||
    (clear.status !== "unanswered" && clear.status !== "unread" && clear.status !== "kept")
  )
    return a;
  const binding = a.bindings.find((each) => each.botId === clear.botId);
  const seq = binding?.evidence.readSeq ?? null;
  if (
    !binding ||
    seq === null ||
    seq <= clear.sentSeq ||
    // The newest attempt for the bot: one that failed since leaves the press as it was.
    binding.evidence.attemptSeq !== seq ||
    clear.gatewayId === null ||
    binding.evidence.readGateway !== clear.gatewayId ||
    !binding.evidence.providerRead ||
    binding.provider !== clear.provider ||
    binding.order?.stored === true
  )
    return a;
  return {
    ...a,
    clear: {
      ...clear,
      status: "cleared",
      error: null,
      checkedSeq: seq,
      checkedAt: binding.evidence.checkedAt,
    },
    bindings: a.bindings.map((each) =>
      each === binding
        ? { ...each, evidence: { ...each.evidence, lostAt: null, lastMatchAt: null } }
        : each,
    ),
  };
}

/** A sign-in still under way on the gateway. */
export function isActive(signIn: SignInState): boolean {
  return (
    ["starting", "waiting", "entering", "checking"].includes(signIn.stage) && signIn.result === null
  );
}

/** What Clawtrate records for an account a sign-in made, from how the sign-in went. */
function kindOf(signIn: SignInState): KindRecord {
  // A key typed here; a browser sign-in that saves a key (OpenRouter's); a subscription.
  return signIn.byKey || signIn.flow === "key"
    ? "typed-key"
    : signIn.provider === "openrouter"
      ? "sign-in-key"
      : "subscription";
}

/** Why an Allow press wrote nothing on a list Clawtrate doesn't change (#799). */
const NO_ALLOW_WORDS: Record<NoAllow, string> = {
  full: `This gateway's model list has ${MAX_ALLOWLIST_ENTRIES} entries or more, more than Clawtrate writes back, so it wasn't changed.`,
  long: "The model's id is longer than Clawtrate carries, so the list wasn't changed.",
  layout:
    "This gateway's model list is set up in a way Clawtrate doesn't change, so it wasn't changed.",
};

/** The mark on the error of a request refused before it was sent (`checked`). */
const NOT_SENT = "clawtrateNotSent";

/** How many times, and how far apart, the accounts are read again after an unconfirmed write. */
const REREADS = 3;
const REREAD_MS = 1_000;

/** A request the gateway certainly didn't take: refused by it, or never sent. */
function certainlyNotTaken(error: unknown): boolean {
  return (
    isCertainRefusal(error) ||
    (error instanceof Error && (error.name === "NotSentError" || Object.hasOwn(error, NOT_SENT)))
  );
}

/** The gateway answered and refused: the request was not applied. */
function isRefusal(error: unknown): boolean {
  return error instanceof GatewayProtocolRequestError;
}

/** Refusals that establish the request was not applied; anything else may have been. */
const CERTAIN_REFUSALS = new Set([
  "INVALID_REQUEST",
  "INVALID_PARAMS",
  "BAD_REQUEST",
  "FORBIDDEN",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
]);

/**
 * A create refused because a bot of that id is still being removed (`deletion-pending`): the id,
 * or null for any other failure. All three versions word it `agent "<id>" deletion cleanup is
 * still pending`, as `INVALID_REQUEST`.
 */
export function deletionPendingOf(error: unknown): string | null {
  if (!(error instanceof GatewayProtocolRequestError)) return null;
  const named = /\bagent "([^"]{1,256})" deletion cleanup is still pending\b/.exec(error.message);
  return named ? named[1]! : null;
}

/** A creation as it was, without the removal an earlier refusal named. */
function withoutPendingRemoval(creation: BotCreationState): BotCreationState {
  const { pendingRemoval: _gone, ...rest } = creation;
  return rest;
}

export function isCertainRefusal(error: unknown): boolean {
  return error instanceof GatewayProtocolRequestError && CERTAIN_REFUSALS.has(error.code);
}

/** A bot the gateway made, and what of its creation did not land. */
export type CreatedBot = {
  botId: string;
  missing: MissingStep[];
  /**
   * The account, model and effort the first bot's account check left it on, which may differ
   * from those asked for. Given here because the bot list that shows them can reach an interface
   * after this result.
   */
  confirmed?: { account: string | null; provider: string; model: string; effort: string | null };
};

/**
 * The `IDENTITY.md` of a bot Clawtrate named: its name as a `- Name:` line, which the gateway
 * reads, and words for the bot. A picture is named, never copied, in a line the gateway doesn't
 * read as one.
 */
export function identityFile(name: string, picture: boolean): string {
  const line = name.replace(/\s+/g, " ").trim();
  return [
    "# IDENTITY.md - Who Am I?",
    "",
    `- **Name:** ${line}`,
    ...(picture
      ? [
          "- **Picture:** chosen in Clawtrate when you were made; the gateway keeps it with your settings.",
        ]
      : []),
    "",
    // No name here: the gateway's identity writers replace only the `- Name:` line, so a name
    // repeated in prose would contradict a rename in every turn.
    picture
      ? "Your name and picture were chosen in Clawtrate when you were made. Keep both. Don't make or save another picture unless the person asks for one."
      : "Your name was chosen in Clawtrate when you were made. Keep it unless the person asks for another.",
    "",
    "When the person gives you a new name, change only the `- Name:` line above. Clawtrate shows it as your name after your turn; there is nothing for the person to confirm. Don't change the gateway's settings for it.",
    "",
  ].join("\n");
}
