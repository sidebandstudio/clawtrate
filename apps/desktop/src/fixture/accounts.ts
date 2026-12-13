// The fixture's provider accounts (docs/design/bots.md): the accounts, the
// sign-ins a gateway can start, each bot's binding and lock evidence, and
// answers to the account commands that follow the engine's states closely
// enough for interface checks. Every account, label, link and code is made up.
//
// Address parameters:
//   access=read|write|admin   what the connection may do (default: the scene's)
//   accounts=none|loading|error|partial   no account yet, still loading, a failed read, or
//                             Marlow's and Pip's reads failed while the others answered
//   lock=locked|bound|stale|gone|failed|multi|old|gateway|retained|none|watching|differs|lost|unwritten
//        |configured|unavailable|elsewhere|waiting
//                             the open bot's binding and evidence
//   signin=<stage>            where a sign-in that starts goes: waiting (default),
//                             failed, expired, cancelled, ended, busy, unconfirmed, saving,
//                             checking (an answer stays checking), unverified (the read after
//                             it failed), cancel-unknown (the cancel's answer says nothing),
//                             several (two new accounts appeared while it ran)
//   keyread=fail              a key saved directly whose read afterwards fails
//   keyfails=1                xAI's key goes through a sign-in that refuses it
//   plugin=1                  a plugin's provider the app has no name or logo for, with two sign-ins
//   ultra=1                   the gateway also offers Google's AI Ultra plan sign-in (2026.12.1 on)
//   passkey=1                 OpenAI also offers a sign-in the app's list doesn't hold
//   claudelate=1              the check of Claude Code answers when the test calls answerClaudeCheck()
//   plan=1                    the gateway offers its plan's setup token beside the key (#932);
//                             otherwise, as the app ships, Claude takes a key alone. A pasted
//                             token shorter than 20 characters is refused, as a malformed one is
//   saved=1                   a sign-in that ended uncleanly left an account behind
//   kept=1                    the gateway has no main bot with a shared store
//   create=failed|slow|checking|partial|account-model   how New bot's Create goes
//   create=failed-once   the first Create is refused as create=failed is, and the next makes it
//   create=account-unchecked-once   the first Create's account check doesn't finish, as
//                    create=account-unchecked; the next passes and makes the bot
//   create=pending   the gateway refuses the bot: one of the same id is still being removed
//                    (#1648); Finish removing ends it, and Create then makes the bot
//   finish=release|release-failed   New bot's Finish answers, or is refused, on releaseFinish()
//   admin=grant               a request for admin access is approved after a moment, or on
//                             release if a test holds answers
//   defacct=1                 the gateway's default model names an account (openai:work)
//   catalog=slow|fail|unsupported|big|latepicker|pickercut|partial|trimmed|xaimore
//                             how "View more" and the picker load (bots.md section 9): the full
//                             list held until releaseCatalog() (xAI's then also lists gpt-5.5),
//                             failing once, refused, longer than kept, the picker held until
//                             releasePicker(), the picker cut with more OpenAI models listed,
//                             a first full list the gateway answers while still finding models,
//                             one cut short to rows the picker has, with 70 more left out,
//                             or xAI's full list with grok-4.8, which its picker lacks
//   model=<id>                the open bot's model
//   effort=none               the open bot keeps no effort
//   openclaw=behind|beta      the gateway reports a newer OpenClaw than it runs: 2026.11.6, or
//                             2026.11.10-beta.1 on the beta channel
//   refresh=new|many|gone|pushed|asked|config|refused|unreached|pending|failed|cut|error|slow
//                             what the Model menu's Refresh finds (#565): two new OpenAI models,
//                             seven, one gone, one new that pushes a listed one past the bound, nothing new from a provider asked again, nothing
//                             from one the gateway's config lists, a provider that refused the
//                             account, one that didn't answer, one still being looked for, a
//                             refresh the gateway says failed, a list cut at its bound that grew,
//                             a gateway that didn't answer in time, or two new ones held until
//                             releaseRefresh(); without it, nothing new from a provider the
//                             gateway didn't ask again
//   allowlist=1               the gateway's config names the models bots may use
//   version=<version>         the OpenClaw version the gateway runs (default 2026.10.6), such as
//                             2026.11.10, which changes a bot's account order only while stopped
//   models=<state>            Settings › Models (gateway-settings.md section 4.1): held (a change
//                             that waits for Save and restart, with the gateway's reload off) or
//                             since (the read-back found another device's value), or refused
//                             (a change is refused before it is sent, as for another gateway),
//                             long (17 backups), cut (a saved change whose earlier value was
//                             too long to keep) or indirect (the backups come from a file the
//                             config includes; indirectlong: one with an 80-character name)
//   found=1                   the gateway's finder answers a moment after it is asked: an
//                             Anthropic key in its environment, Codex with a credential saved
//                             and Ollama running (made up); found=slow: it answers on
//                             releaseFound() only
//   claudecode=1              the finder also lists Claude Code on the gateway's computer, and a
//                             bot's Connect offers its sign-in on Claude's tile (#934); the switch
//                             answers that the bot moved to it, and the catalog names both models;
//                             claudecode=auth: that Claude Code isn't signed in; claudecode=lost:
//                             no answer, though the settings show the bot moved; since: it moved,
//                             and another device set GPT-5.5 mini before the read after; dropped:
//                             the connection closed after the switch was sent; hostlost: the
//                             host's reply to it was lost with the link
//   modelsave=hold            a Models save is never answered, as while OpenClaw restarts;
//                             fail: it fails before it is sent, and the change stays held
//   clear=<status>            how Unlock or Clear order ends (default cleared): refused, unanswered,
//                             kept, unread, moved (the order is Home's alone), unsent, or hold
//                             (sending until releaseClear(), then cleared)

import { isUpdateRunScene, type UpdateRunScene } from "./openclaw-update.ts";
import { GATEWAY_ID } from "./bridge-fixture.ts";
import {
  ADMIN_SCOPES,
  CONNECTION_CHANGED_AFTER_SEND,
  HostReplyLost,
  INTERACTIVE_SCOPES,
  gatewayStamp,
  initialAccountsState,
  INSTRUCTION_FILES,
  instructionOf,
  sha256Hex,
  utf8Bytes,
  withSection,
  type InstructionFile,
  labelChangedElsewhere,
  renamedElsewhere,
  runTag,
  type DefaultsValues,
  sameStamp,
  type AccountsState,
  type FoundAccount,
  type BotBinding,
  type CatalogModel,
  MAX_PROVIDER_MODELS,
  SETUP_TOKEN_SIGN_IN_ENABLED,
  type ModelList,
  type ModelRefresh,
  type BridgeCommand,
  type ClawtrateState,
  type GatewayAccount,
  type LockEvidence,
  type MissingStep,
  type SignInState,
  signInBilling,
  PICTURE_REFUSED,
} from "@clawtrate/core";

export type AccountParams = {
  access: "read" | "write" | "admin" | null;
  accounts: "ready" | "none" | "loading" | "error" | "partial";
  lock: string | null;
  signin: string | null;
  /** `none`: a code the gateway shows comes with no page address. */
  signinurl: string | null;
  /** The label the gateway gives the account a sign-in adds, if any. */
  newlabel: string | null;
  /** The gateway also offers a Claude sign-in in the browser, with a code pasted back. */
  claudepaste: boolean;
  saved: boolean;
  kept: boolean;
  create: string | null;
  /**
   * One starter bot's Create (#1879), as `<how>:<name>`: `hold` never answers, `fail` is refused
   * by the gateway, `partial` makes it without its first task. Every other bot is made as
   * `create` says.
   */
  starter: string | null;
  /** Every bot's job as Settings reads it (#1444); none when absent. */
  job: string | null;
  /** Every bot has no job, as one made before #1444 has none. */
  nojob: boolean;
  /** How many of the first job reads fail, as a gateway that drops the read would (#1996). */
  jobfail: number;
  /**
   * Juniper's main conversation after a request for a new bot (F-628): `made` (Wren made, with
   * Open and Undo), `written` (made, and written to since), or `refused` (from a routine's run).
   */
  newbot: string | null;
  /**
   * `refused`: New bot's first message is refused, so the conversation says it wasn't sent.
   * `waits`: it is never answered, as one held behind a question is, so an offer's ask waits.
   */
  firstmsg: string | null;
  /** Claude Code on the gateway's Mac and the host's moves onto it (#1657, `claude-code.ts`). */
  claude: string | null;
  /** The host's check of Claude Code answers only once `answerClaudeCheck()` is called. */
  claudelate: boolean;
  /** OpenAI also offers a sign-in the app's list doesn't hold, `openai/openai-passkey`. */
  passkey: boolean;
  /** `nosignins=1`: the gateway offers no sign-in and takes no key. */
  nosignins: boolean;
  admin: string | null;
  bot: string | null;
  /** The gateway's default model names an account. */
  defacct: boolean;
  /** The two OpenAI accounts' labels: "none" for neither, "same" for one label shared. */
  labels: "none" | "same" | null;
  /** xAI's key goes through a sign-in on the gateway, which refuses it. */
  keyfails: boolean;
  /** A plugin adds a provider Clawtrate has no name or logo for. */
  plugin: boolean;
  /** The gateway also offers Google's AI Ultra plan sign-in, as 2026.12.1 and later do. */
  ultra: boolean;
  /** The gateway offers its setup sign-in, and with it a Claude plan's setup token (#932). */
  plan: boolean;
  /** A key saved directly whose read afterwards fails; Check again reads it. */
  keyread: boolean;
  /**
   * How Edit picture's save ends: never answered, refused, answered with a list that differs, or
   * answered when the page calls `releasePictureSave()`; or refused, as the desktop app's host
   * refuses it across its IPC, for a picture changed since (`changed`), a bot the settings don't
   * name (`nobot`) or settings changed since (`config`). Saved through the settings by default:
   * this gateway has no bots plugin.
   */
  picturesave:
    "hold" | "refused" | "unconfirmed" | "release" | "changed" | "nobot" | "config" | null;
  /**
   * How a name or label typed where a bot is shown is answered (bots.md section 25): never, when
   * the page answers it (`heldSaves.get(text)(refused)`, so held saves land in the order a test
   * chooses), refused by the gateway, or changed elsewhere first (the bot is then called "Juniper
   * Two", or labelled "Writing").
   */
  botedit: "hold" | "release" | "refused" | "elsewhere" | null;
  /**
   * A bot's instructions (F-040): how a save is answered (refused as changed elsewhere, its answer
   * lost, refused by the gateway, never), or AGENTS.md too long to edit. `unknownlanded`: the
   * save lands but its answer is lost, and the read after it (Check again) waits for
   * `releaseInstructionsCheck()`.
   */
  instructions: "changed" | "unknown" | "unknownlanded" | "refused" | "hold" | "long" | null;
  /** New bot's Finish answered, or refused, when the page calls `releaseFinish()`. */
  finish: "release" | "release-failed" | null;
  /** How "View more" and the picker load. */
  catalog: string | null;
  /** The open bot's model. */
  model: string | null;
  /** The open bot keeps no effort. */
  noEffort: boolean;
  /** The gateway reports a newer OpenClaw than it runs: a stable release, or a beta. */
  openclaw: "behind" | "beta" | null;
  /** What the Model menu's Refresh finds. */
  refresh: string | null;
  /** The gateway's config names the models bots may use (`agents.defaults.models`). */
  allowlist: boolean;
  /** An update of OpenClaw under way or ended, or a gateway that can't update itself (F-589). */
  openclawRun: UpdateRunScene | null;
  /** The OpenClaw version the gateway runs, when the address names one. */
  version: string | null;
  /** How Unlock or Clear order ends, when the address names it. */
  clear: string | null;
  /** Settings › Models' last change, when the address names one: held or since. */
  models: "held" | "since" | "refused" | "long" | "cut" | "indirect" | "indirectlong" | null;
  /** A Models save is never answered. */
  modelsHold: boolean;
  /** A Models save fails before it is sent, as when the connection changes. */
  modelsFail: boolean;
  /** What the gateway's finder answers, and when. */
  found: "1" | "slow" | null;
  /** The finder lists Claude Code, and how switching a bot to it ends. */
  claudeCode: "1" | "auth" | "lost" | "since" | "dropped" | "hostlost" | null;
  /**
   * The open bot's model and its model list (#799): `refused`, the list doesn't allow the bot's
   * own model; `added`, Clawtrate has just added it, with Undo.
   */
  modellist: "refused" | "added" | null;
  /** How Undo of that line ends: refused by the host before any write, or its write failed. */
  undo: "refused" | "failed" | null;
};

export function accountParams(params: URLSearchParams): AccountParams {
  const access = params.get("access");
  const accounts = params.get("accounts");
  return {
    access: access === "read" || access === "write" || access === "admin" ? access : null,
    accounts:
      accounts === "none" ||
      accounts === "loading" ||
      accounts === "error" ||
      accounts === "partial"
        ? accounts
        : "ready",
    lock: params.get("lock"),
    signin: params.get("signin"),
    signinurl: params.get("signinurl"),
    newlabel: params.get("newlabel"),
    claudepaste: params.get("claudepaste") === "1",
    saved: params.get("saved") === "1",
    kept: params.get("kept") === "1",
    create: params.get("create"),
    starter: params.get("starter"),
    job: params.get("job"),
    nojob: params.get("nojob") === "1",
    jobfail: Number(params.get("jobfail") ?? 0),
    newbot: params.get("newbot"),
    firstmsg: params.get("firstmsg"),
    claude: params.get("claude"),
    claudelate: params.get("claudelate") === "1",
    passkey: params.get("passkey") === "1",
    nosignins: params.get("nosignins") === "1",
    admin: params.get("admin"),
    bot: params.get("bot"),
    defacct: params.get("defacct") === "1",
    keyfails: params.get("keyfails") === "1",
    plugin: params.get("plugin") === "1",
    ultra: params.get("ultra") === "1",
    plan: params.has("plan") ? params.get("plan") === "1" : SETUP_TOKEN_SIGN_IN_ENABLED,
    keyread: params.get("keyread") === "fail",
    picturesave:
      (["hold", "refused", "unconfirmed", "release", "changed", "nobot", "config"] as const).find(
        (each) => params.get("picturesave") === each,
      ) ?? null,
    instructions:
      (["changed", "unknown", "unknownlanded", "refused", "hold", "long"] as const).find(
        (each) => each === params.get("instructions"),
      ) ?? null,
    botedit:
      (["hold", "release", "refused", "elsewhere"] as const).find(
        (each) => params.get("botedit") === each,
      ) ?? null,
    finish:
      params.get("finish") === "release" || params.get("finish") === "release-failed"
        ? (params.get("finish") as "release" | "release-failed")
        : null,
    labels:
      params.get("labels") === "none" || params.get("labels") === "same"
        ? (params.get("labels") as "none" | "same")
        : null,
    catalog: params.get("catalog"),
    model: params.get("model"),
    noEffort: params.get("effort") === "none",
    openclaw:
      params.get("openclaw") === "behind" || params.get("openclaw") === "beta"
        ? (params.get("openclaw") as "behind" | "beta")
        : null,
    refresh: params.get("refresh"),
    allowlist: params.get("allowlist") === "1",
    modellist:
      params.get("modellist") === "refused" || params.get("modellist") === "added"
        ? (params.get("modellist") as "refused" | "added")
        : null,
    undo:
      params.get("undo") === "refused" || params.get("undo") === "failed"
        ? (params.get("undo") as "refused" | "failed")
        : null,
    openclawRun: isUpdateRunScene(params.get("openclawRun"))
      ? (params.get("openclawRun") as UpdateRunScene)
      : null,
    version: /^\d{4}\.\d{1,2}\.\d{1,3}$/.test(params.get("version") ?? "")
      ? params.get("version")
      : null,
    clear: params.get("clear"),
    models: ["held", "since", "refused", "long", "cut", "indirect", "indirectlong"].includes(
      params.get("models") ?? "",
    )
      ? (params.get("models") as AccountParams["models"])
      : null,
    modelsHold: params.get("modelsave") === "hold",
    modelsFail: params.get("modelsave") === "fail",
    found:
      params.get("found") === "1" || params.get("found") === "slow"
        ? (params.get("found") as "1" | "slow")
        : null,
    claudeCode:
      (["1", "auth", "lost", "since", "dropped", "hostlost"] as const).find(
        (each) => each === params.get("claudecode"),
      ) ?? null,
  };
}

/** What the fixture's finder finds: made up, as `readFound` reads OpenClaw's candidates. */
const FOUND_ROWS: FoundAccount[] = [
  {
    kind: "anthropic-api-key",
    provider: "anthropic",
    where: "key",
    model: "anthropic/claude-opus-5-5",
    label: "Anthropic API key",
  },
  {
    kind: "codex-cli",
    provider: "openai",
    where: "codex",
    model: "openai/gpt-6-astra",
    label: "Codex",
  },
  {
    kind: "provider-auto:ollama",
    provider: "ollama",
    where: "local",
    model: "ollama/qwen3:8b",
    label: "Ollama",
  },
];

export const NO_ACCOUNT_PARAMS: AccountParams = {
  access: null,
  accounts: "ready",
  lock: null,
  signin: null,
  signinurl: null,
  newlabel: null,
  claudepaste: false,
  saved: false,
  kept: false,
  create: null,
  starter: null,
  job: null,
  nojob: false,
  jobfail: 0,
  newbot: null,
  firstmsg: null,
  claude: null,
  claudelate: false,
  nosignins: false,
  passkey: false,
  admin: null,
  bot: null,
  defacct: false,
  labels: null,
  keyfails: false,
  plugin: false,
  ultra: false,
  plan: SETUP_TOKEN_SIGN_IN_ENABLED,
  keyread: false,
  picturesave: null,
  botedit: null,
  instructions: null,
  finish: null,
  catalog: null,
  model: null,
  noEffort: false,
  openclaw: null,
  refresh: null,
  allowlist: false,
  openclawRun: null,
  version: null,
  clear: null,
  models: null,
  modelsHold: false,
  modelsFail: false,
  found: null,
  claudeCode: null,
  modellist: null,
  undo: null,
};

/** The fixture's endings of an Unlock or Clear that keep the order, with the words each carries. */
const CLEAR_WORDS: Partial<Record<NonNullable<AccountsState["clear"]>["status"], string | null>> = {
  refused: "auth profile order is temporarily unavailable",
  unanswered: "gateway request timeout for models.authOrderSet",
  kept: null,
  unread: null,
  unsent: "The gateway says its account status is unavailable.",
};

const MINUTE = 60_000;
/** When the fixture's accounts were read: after its connection was made (`connectedAt` is 1 s ago). */
const READ_AGO = 500;
const DAY = 86_400_000;

const account = (
  id: string,
  label: string | null,
  type: string,
  kind: GatewayAccount["kind"],
  extra: Partial<GatewayAccount> = {},
): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label,
  type,
  status: type === "api_key" ? "static" : "ok",
  expiresAt: null,
  kind,
  made: kind === "subscription" ? "sign-in" : kind === "key" ? "typed" : null,
  keptBy: null,
  logoutSupported: true,
  ...extra,
});

const evidence = (patch: Partial<LockEvidence>): LockEvidence => ({
  status: "none",
  checkedAt: null,
  lastMatchAt: null,
  lostAt: null,
  readSeq: null,
  attemptSeq: null,
  startedSeq: null,
  readGateway: null,
  providerRead: true,
  error: null,
  ...patch,
});

const binding = (botId: string, patch: Partial<BotBinding>): BotBinding => ({
  botId,
  primary: null,
  provider: null,
  model: null,
  account: null,
  mode: "default-model",
  fallbacks: null,
  suffixLost: false,
  accountMissing: false,
  effort: null,
  order: null,
  evidence: evidence({}),
  fallbacksUnwritten: false,
  ...patch,
});

const bound = (
  botId: string,
  ref: string,
  effort: string,
  now: number,
  patch: Partial<BotBinding> = {},
) => {
  const [provider, rest] = ref.split("/") as [string, string];
  const [model, acct] = rest.split("@") as [string, string | undefined];
  return binding(botId, {
    primary: ref,
    provider,
    model,
    account: acct ?? null,
    mode: acct ? "account" : "gateway",
    fallbacks: [],
    effort,
    evidence: evidence({ status: "none", checkedAt: now - READ_AGO }),
    ...patch,
  });
};

/** The accounts and bindings every fixture scene has, read at `now`. */
/** The accounts every bot sees: not one a single bot keeps. */
const sharedAccountIds = (accounts: AccountsState["accounts"]) =>
  accounts.filter((account) => !account.keptBy).map((account) => account.id);

export function fixtureAccounts(now: number, params: AccountParams): AccountsState {
  if (params.accounts === "loading") return { ...initialAccountsState, status: "loading" };
  if (params.accounts === "error")
    return {
      ...initialAccountsState,
      status: "error",
      error: "models.authStatus timed out after 60 seconds.",
    };
  const none = params.accounts === "none";
  const accounts: GatewayAccount[] = none
    ? []
    : [
        account("openai:work", params.labels === "none" ? null : "Work", "oauth", "subscription"),
        account(
          "openai:home",
          params.labels === "none" ? null : params.labels === "same" ? "work" : "Home",
          "oauth",
          "subscription",
        ),
        account("xai:personal", "Personal", "oauth", "subscription"),
        account("github-copilot:github", null, "token", "subscription", {
          status: "expiring",
          expiresAt: now + 3 * DAY,
        }),
        account("anthropic:manual", "Lab key", "api_key", "key"),
        account("anthropic:pip", "Pip's key", "api_key", "key", { keptBy: "pip" }),
      ];
  const locked = evidence({
    status: "matched",
    checkedAt: now - READ_AGO,
    lastMatchAt: now - READ_AGO,
  });
  const bindings: BotBinding[] = none
    ? [
        bound("main", "openai/gpt-5.5", "medium", now),
        bound("clawtrate-main-bot", "openai/gpt-5.5", "medium", now),
        bound("marlow", "openai/gpt-5.5", "low", now),
        bound("otto", "openai/gpt-5.5", "medium", now),
        bound("pip", "openai/gpt-5.5-mini", "low", now),
        binding("quartermaster", {}),
      ]
    : [
        bound("main", "openai/gpt-5.5", "medium", now),
        bound("clawtrate-main-bot", "openai/gpt-5.5", "medium", now),
        bound("marlow", "openai/gpt-5.5@openai:work", "low", now),
        bound("otto", "openai/gpt-5.5@openai:work", "medium", now, {
          order: { ids: ["openai:work"], stored: true, configured: null },
          evidence: locked,
        }),
        bound("pip", "openai/gpt-5.5-mini@openai:home", "low", now),
        binding("quartermaster", {}),
      ];
  // Two bots' reads refused as the gateway words it, with its state path (#1292); the others answered.
  const partial = params.accounts === "partial";
  const refused = (botId: string) =>
    `Error: prepared model runtime publication was superseded for /made-up/state/agents/${botId}/agent`;
  if (partial)
    for (const [at, each] of bindings.entries())
      if (each.botId === "marlow" || each.botId === "pip")
        bindings[at] = {
          ...each,
          evidence: { ...each.evidence, status: "failed", error: refused(each.botId) },
        };
  const state: AccountsState = {
    ...initialAccountsState,
    status: partial ? "error" : "ready",
    ...(partial ? { error: refused("marlow") } : {}),
    readAt: now - READ_AGO,
    labels: params.access === "admin",
    defaultModel: params.defacct ? "openai/gpt-5.5@openai:work" : "openai/gpt-5.5",
    // Settings › Models (gateway-settings.md section 4.1): the same default, with one backup.
    defaults: {
      primary: params.defacct ? "openai/gpt-5.5@openai:work" : "openai/gpt-5.5",
      fallbacks:
        params.models === "long"
          ? Array.from({ length: 17 }, (_, i) => `openai/backup-${i + 1}`)
          : ["openai/gpt-5.5-mini@openai:home"],
      thinking: null,
      reloadOff: params.models === "held",
      ...(params.models === "indirect"
        ? { backupsFrom: { kind: "file" as const, from: "backups.json5" } }
        : params.models === "indirectlong"
          ? { backupsFrom: { kind: "file" as const, from: `${"b".repeat(74)}.json5` } }
          : {}),
    },
    defaultsChange:
      params.models === null ||
      params.models === "refused" ||
      params.models === "long" ||
      params.models === "indirect" ||
      params.models === "indirectlong"
        ? null
        : {
            id: "fixture-models-change",
            status:
              params.models === "held"
                ? "held"
                : params.models === "cut"
                  ? "saved"
                  : "changedSince",
            before: { primary: "openai/gpt-5.5" },
            after: { primary: "openai/gpt-5.5-mini@openai:home" },
            current: params.models === "since" ? { primary: "openai/gpt-5.5@openai:work" } : null,
            // What it replaced was longer than Clawtrate keeps: no Put back.
            ...(params.models === "cut" ? { canPutBack: true, cut: ["before.primary"] } : {}),
            restart: params.models === "held",
            putBack: false,
            error: null,
            at: now,
            gatewayId: null,
          },
    modelAllowlist: params.allowlist
      ? { whole: [], wildcards: false, prefixWildcards: false }
      : null,
    mainShared: !params.kept,
    defaultModelAccounts: sharedAccountIds(accounts),
    accounts,
    methods: [
      {
        id: "xai/xai-oauth",
        provider: "xai",
        providerLabel: "xAI (Grok)",
        label: "xAI",
        hint: "SuperGrok or X Premium",
        kind: "device-code",
        flow: "code",
        billing: signInBilling("xai", "xai/xai-oauth"),
      },
      {
        id: "openai/openai-device-code",
        provider: "openai",
        providerLabel: "OpenAI",
        label: "ChatGPT",
        hint: "Plus, Pro or Business",
        kind: "device-code",
        flow: "code",
        billing: signInBilling("openai", "openai/openai-device-code"),
      },
      {
        id: "openai/openai",
        provider: "openai",
        providerLabel: "OpenAI",
        label: "ChatGPT in the browser",
        hint: "Plus, Pro or Business",
        kind: "oauth",
        flow: "paste",
        billing: signInBilling("openai", "openai/openai"),
      },
      ...(params.passkey
        ? [
            {
              id: "openai/openai-passkey",
              provider: "openai",
              providerLabel: "OpenAI",
              label: "Sign in with a passkey",
              hint: null,
              kind: "oauth",
              flow: "paste" as const,
              billing: signInBilling("openai", "openai/openai-passkey"),
            },
          ]
        : []),
      {
        id: "openai/openai-token-sharing",
        provider: "openai",
        providerLabel: "OpenAI",
        label: "Sign in with ChatGPT",
        hint: "on the gateway's machine",
        kind: "oauth",
        flow: "host",
        billing: signInBilling("openai", "openai/openai-token-sharing"),
      },
      {
        id: "github-copilot/github-copilot",
        provider: "github-copilot",
        providerLabel: "Copilot",
        label: "GitHub Copilot",
        hint: "Copilot subscription",
        kind: "device-code",
        flow: "code",
        billing: signInBilling("github-copilot", "github-copilot/github-copilot"),
      },
      {
        id: "github-copilot/github-copilot-enterprise",
        provider: "github-copilot",
        providerLabel: "Copilot",
        label: "GitHub Copilot Enterprise",
        hint: "Your company's GitHub",
        kind: "device-code",
        flow: "domain",
        billing: signInBilling("github-copilot", "github-copilot/github-copilot-enterprise"),
      },
      ...(params.ultra
        ? [
            {
              id: "google/google-ai-ultra",
              provider: "google",
              providerLabel: "Google",
              label: "Sign in with Google (AI Ultra)",
              hint: "Use your Google AI Ultra plan",
              kind: "oauth",
              flow: "paste" as const,
              billing: signInBilling("google", "google/google-ai-ultra"),
            },
          ]
        : []),
      {
        id: "minimax/minimax-global-oauth",
        provider: "minimax-portal",
        providerLabel: "MiniMax",
        label: "MiniMax",
        hint: "Coding plan",
        kind: "device-code",
        flow: "code",
        billing: signInBilling("minimax-portal", "minimax/minimax-global-oauth"),
      },
      {
        id: "minimax/minimax-cn-oauth",
        provider: "minimax-portal",
        providerLabel: "MiniMax",
        label: "MiniMax China",
        hint: "Coding plan",
        kind: "device-code",
        flow: "code",
        billing: signInBilling("minimax-portal", "minimax/minimax-cn-oauth"),
      },
      {
        id: "opencode-go/opencode-go-console",
        provider: "opencode-go",
        providerLabel: "OpenCode Go",
        label: "OpenCode Go",
        hint: "Go plan",
        kind: "oauth",
        flow: "paste",
        billing: signInBilling("opencode-go", "opencode-go/opencode-go-console"),
      },
      {
        id: "openrouter/openrouter-oauth",
        provider: "openrouter",
        providerLabel: "OpenRouter",
        label: "OpenRouter",
        hint: "Credits",
        kind: "oauth",
        flow: "paste",
        billing: signInBilling("openrouter", "openrouter/openrouter-oauth"),
      },
      // claudepaste=1: a Claude sign-in in the browser, under the tile that also takes a key.
      ...(params.claudepaste
        ? [
            {
              id: "anthropic/claude-browser",
              provider: "anthropic",
              providerLabel: null,
              label: "Claude in the browser",
              hint: null,
              kind: "oauth",
              flow: "paste" as const,
              billing: null,
            },
          ]
        : []),
      // A Claude plan's setup token, through the gateway's setup sign-in.
      ...(params.plan
        ? [
            {
              id: "anthropic/setup-token",
              provider: "anthropic",
              providerLabel: "Anthropic",
              label: "Claude plan setup token",
              hint: null,
              kind: "secret",
              flow: "token" as const,
              billing: null,
            },
          ]
        : []),
      // A plugin's provider Clawtrate has no name or logo for: shown under the gateway's name.
      ...(params.plugin
        ? [
            {
              id: "nimbus/nimbus-device",
              provider: "nimbus",
              providerLabel: "Nimbus Cloud",
              label: "Nimbus device login",
              hint: null,
              kind: "device-code",
              flow: "code" as const,
              billing: signInBilling("nimbus", "nimbus/nimbus-device"),
            },
            {
              id: "nimbus/nimbus-browser",
              provider: "nimbus",
              providerLabel: "Nimbus Cloud",
              label: "Nimbus in the browser",
              hint: null,
              kind: "oauth",
              flow: "paste" as const,
              billing: signInBilling("nimbus", "nimbus/nimbus-browser"),
            },
          ]
        : []),
      ...(params.keyfails
        ? [
            {
              id: "xai/xai-api-key",
              provider: "xai",
              providerLabel: "xAI (Grok)",
              label: "xAI API key",
              hint: null,
              kind: "api-key",
              flow: "key" as const,
              billing: signInBilling("xai", "xai/xai-api-key"),
            },
          ]
        : []),
    ],
    keyProviders: [
      { provider: "openai", hasKey: false, method: null },
      { provider: "anthropic", hasKey: !none, method: null },
      { provider: "xai", hasKey: false, method: params.keyfails ? "xai/xai-api-key" : null },
      { provider: "openrouter", hasKey: false, method: null },
    ],
    models: [
      ...(params.claudeCode
        ? [
            {
              provider: "anthropic",
              id: "claude-opus-5-5",
              name: "Claude Opus 5.5",
              available: true,
              levels: ["off", "low", "medium", "high"],
              defaultLevel: "medium",
            },
          ]
        : []),
      {
        provider: "openai",
        id: "gpt-5.5",
        name: params.claudeCode ? "GPT-5.5" : null,
        available: true,
        levels: ["off", "low", "medium", "high"],
        defaultLevel: "medium",
      },
      {
        provider: "openai",
        id: "gpt-5.5-mini",
        name: null,
        available: true,
        levels: ["low", "medium"],
        defaultLevel: "low",
      },
      {
        provider: "openai",
        id: "gpt-5.5-codex",
        name: null,
        available: false,
        levels: ["low", "medium", "high"],
        defaultLevel: "medium",
      },
      {
        provider: "xai",
        id: "grok-4.7",
        name: null,
        available: true,
        levels: ["low", "high"],
        defaultLevel: "low",
      },
      {
        provider: "xai",
        id: "grok-build-0.1",
        name: null,
        available: true,
        levels: [],
        defaultLevel: null,
      },
      {
        provider: "anthropic",
        id: "claude-sonnet-5.5",
        name: null,
        available: true,
        levels: ["off", "low", "medium", "high"],
        defaultLevel: "medium",
      },
      {
        provider: "github-copilot",
        id: "gpt-5.5",
        name: null,
        available: true,
        levels: ["low", "medium", "high"],
        defaultLevel: "medium",
      },
    ],
    bindings,
  };
  const model = params.model;
  const own = model
    ? {
        ...state,
        bindings: state.bindings.map((b) =>
          b.botId === (params.bot ?? "otto")
            ? { ...b, model, ...(params.noEffort ? { effort: null } : {}) }
            : b,
        ),
      }
    : state;
  if (params.modellist) {
    // The bot's model as the rest of the address leaves it.
    const locked = withLock(own, params, now);
    const botId = params.bot ?? "otto";
    const binding = locked.bindings.find((b) => b.botId === botId);
    const ref = { provider: binding?.provider ?? "openai", model: binding?.model ?? "gpt-5.5" };
    return params.modellist === "refused"
      ? { ...locked, modelsRefused: [{ botId, ...ref, why: null }] }
      : { ...locked, allowed: allowedLine(botId, ref, now) };
  }
  // The picker arrives after the accounts, when the page calls releasePicker().
  if (params.catalog === "latepicker") return withLock({ ...own, models: [] }, params, now);
  if (params.catalog === "pickercut")
    return withLock({ ...own, modelsCut: [{ provider: "openai", total: 140 }] }, params, now);
  if (params.nosignins) return withLock({ ...own, methods: [], keyProviders: [] }, params, now);
  return withLock(own, params, now);
}

/** The line after a model went on a bot's model list (#799): the gateway's default list. */
function allowedLine(
  botId: string,
  ref: { provider: string; model: string },
  at: number,
): AccountsState["allowed"] {
  const entry = `${ref.provider}/${ref.model}`;
  return {
    id: `allowed-${at}`,
    // The fixture's one gateway: the line is shown only there.
    gatewayId: GATEWAY_ID,
    botId,
    ...ref,
    entry,
    scope: "gateway",
    revision: "0".repeat(64),
    status: "added",
    error: null,
    at,
  };
}

/**
 * A provider's full list, in the gateway's order, which is not the picker's:
 * models only it has sit between the picker's (bots.md section 9).
 */
function fullList(picker: CatalogModel[], provider: string, params: AccountParams) {
  // A late xAI list that also lists the OpenAI model a bot has: it must not replace a choice.
  if (provider === "xai" && params.catalog === "slow")
    return [...picker, { ...picker[0]!, id: "gpt-5.5" }];
  // xAI's full list with a model only it has, with its own levels.
  if (provider === "xai" && params.catalog === "xaimore")
    return [
      ...picker,
      { ...picker[0]!, id: "grok-4.8", levels: ["low", "medium", "high"], defaultLevel: "medium" },
    ];
  if (provider !== "openai") return picker;
  const extra = (id: string, available: boolean, levels: string[]): CatalogModel => ({
    provider,
    id,
    name: null,
    available,
    levels,
    defaultLevel: levels[Math.floor((levels.length - 1) / 2)] ?? null,
  });
  const by = (id: string) => picker.find((m) => m.id === id)!;
  const list = [
    by("gpt-5.5"),
    extra("gpt-5.4", true, ["low", "medium", "high"]),
    by("gpt-5.5-mini"),
    extra("gpt-5.4-mini", true, ["low", "medium"]),
    by("gpt-5.5-codex"),
    // Marked unavailable by the gateway: "View more" shows it like any other.
    extra("gpt-5.5-pro", false, ["medium", "high"]),
  ];
  if (params.catalog !== "big") return list;
  const many = Array.from({ length: MAX_PROVIDER_MODELS - list.length }, (_, i) =>
    extra(`gpt-test-${String(i + 1).padStart(4, "0")}`, true, []),
  );
  return [...list, ...many];
}

/**
 * Answer `loadModelCatalog` as the engine does, in the states the address asks for: the
 * answer is the command's result, kept nowhere.
 */
function loadCatalog(
  command: Extract<BridgeCommand, { type: "loadModelCatalog" }>,
  params: AccountParams,
  later: (ms: number, run: () => void) => void,
): Promise<ModelList> {
  const { provider } = command;
  const answer = (): ModelList => {
    const fixture = globalThis as unknown as { catalogTries?: number };
    fixture.catalogTries = (fixture.catalogTries ?? 0) + 1;
    if (params.catalog === "unsupported")
      return { status: "unsupported", error: "invalid models.list params" };
    if (params.catalog === "fail" && fixture.catalogTries === 1)
      return { status: "error", error: "The gateway did not answer." };
    const picker = fixtureAccounts(Date.now(), NO_ACCOUNT_PARAMS).models.filter(
      (m) => m.provider === provider,
    );
    // A partial first answer: the gateway is still finding the provider's models. A trimmed
    // one: what came is only rows the picker has, and 70 more were left out.
    const partial = params.catalog === "partial" && fixture.catalogTries === 1;
    const trimmed = params.catalog === "trimmed";
    const rows = partial || trimmed ? picker : fullList(picker, provider, params);
    // As the engine sends it: the rows the picker lacks first, only what the menu uses of each.
    const known = new Set(picker.map((m) => m.id));
    const models = [
      ...rows.filter((m) => !known.has(m.id)),
      ...rows.filter((m) => known.has(m.id)),
    ].map(({ id, levels, defaultLevel }) => ({ id, levels, defaultLevel }));
    return {
      status: "ready",
      models,
      total: params.catalog === "big" ? 1500 : trimmed ? models.length + 70 : models.length,
      partial,
    };
  };
  return new Promise((resolve) => {
    if (params.catalog === "slow")
      (globalThis as unknown as { releaseCatalog: () => void }).releaseCatalog = () =>
        resolve(answer());
    else later(100, () => resolve(answer()));
  });
}

/**
 * Answer `refreshModels` as the engine does, in the state the address asks for: the rows it
 * finds go into the accounts' models, and what changed is the command's result.
 */
function refreshCatalog(
  command: Extract<BridgeCommand, { type: "refreshModels" }>,
  params: AccountParams,
  get: () => AccountsState,
  put: (change: (a: AccountsState) => AccountsState) => void,
  later: (ms: number, run: () => void) => void,
): Promise<ModelRefresh> {
  const { provider } = command;
  const row = (id: string): CatalogModel => ({
    provider,
    id,
    name: null,
    available: true,
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
  });
  const kind = params.refresh ?? "none";
  const nothing: ModelRefresh = {
    status: "done",
    provider,
    added: [],
    addedCount: 0,
    removed: [],
    removedCount: 0,
    removedIds: [],
    outcome: null,
    configured: false,
    hostedList: true,
    counts: null,
    cut: null,
    partial: false,
    failed: false,
  };
  const answer = (): ModelRefresh => {
    switch (kind) {
      case "new":
      case "slow":
      case "many": {
        const ids =
          kind === "many"
            ? [
                "gpt-6.2-sol",
                "gpt-6.2-astra",
                "gpt-6.2-luna",
                "gpt-6.2-terra",
                "gpt-6.2-nova",
              ].concat(["gpt-6.2-mini", "gpt-6.2-nano"])
            : ["gpt-6.2-sol", "gpt-6.2-astra"];
        // As the engine does: the provider's rows replaced, and only what it lacked is new.
        const had = new Set(
          get()
            .models.filter((m) => m.provider === provider)
            .map((m) => m.id),
        );
        const added = ids.filter((id) => !had.has(id));
        put((a) => ({
          ...a,
          models: [
            ...a.models.filter((m) => m.provider !== provider || !ids.includes(m.id)),
            ...ids.map(row),
          ],
        }));
        return { ...nothing, added: added.slice(0, 5), addedCount: added.length, outcome: "ready" };
      }
      case "gone": {
        // Gone once: a second refresh finds nothing more gone.
        const had = get().models.some((m) => m.provider === provider && m.id === "gpt-5.5-mini");
        put((a) => ({
          ...a,
          models: a.models.filter((m) => !(m.provider === provider && m.id === "gpt-5.5-mini")),
        }));
        return had
          ? {
              ...nothing,
              removed: ["gpt-5.5-mini"],
              removedCount: 1,
              removedIds: ["gpt-5.5-mini"],
              outcome: "ready",
            }
          : { ...nothing, outcome: "ready" };
      }
      case "pushed": {
        // A new model first, and the list now past the bound: gpt-5.5-mini, still listed, is
        // pushed out of the menu, and nothing is gone.
        const ids = [
          "gpt-6.2-sol",
          ...get()
            .models.filter((m) => m.provider === provider)
            .map((m) => m.id),
        ];
        put((a) => ({
          ...a,
          models: [
            ...a.models.filter((m) => m.provider !== provider),
            ...ids.filter((id) => id !== "gpt-5.5-mini").map(row),
          ],
          modelsCut: [
            ...a.modelsCut.filter((c) => c.provider !== provider),
            { provider, total: ids.length },
          ],
        }));
        return {
          ...nothing,
          added: ["gpt-6.2-sol"],
          addedCount: 1,
          cut: { shown: ids.length - 1, now: ids.length },
          outcome: "ready",
        };
      }
      case "asked":
        return { ...nothing, outcome: "ready" };
      case "config":
        return { ...nothing, configured: true };
      case "refused":
        return { ...nothing, outcome: "auth-rejected" };
      case "unreached":
        return { ...nothing, outcome: "unavailable" };
      case "pending":
        return { ...nothing, partial: true };
      case "failed":
        return { ...nothing, failed: true };
      case "cut":
        return { ...nothing, outcome: "ready", counts: { before: 140, now: 141 } };
      case "error":
        return { status: "error", error: "The gateway didn't answer in time." };
      default:
        return nothing;
    }
  };
  return new Promise((resolve) => {
    if (kind === "slow")
      (globalThis as unknown as { releaseRefresh: () => void }).releaseRefresh = () =>
        resolve(answer());
    else later(300, () => resolve(answer()));
  });
}

/** The open bot's binding in the state the address names. */
function withLock(state: AccountsState, params: AccountParams, now: number): AccountsState {
  const id = params.bot ?? "otto";
  const lock = params.lock;
  if (!lock) return state;
  const patch = (change: Partial<BotBinding>) => ({
    ...state,
    bindings: state.bindings.map((b) => (b.botId === id ? { ...b, ...change } : b)),
  });
  const work = "openai/gpt-5.5@openai:work";
  const at = now - READ_AGO;
  switch (lock) {
    case "locked":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: true, configured: null },
        evidence: evidence({ status: "matched", checkedAt: at, lastMatchAt: at }),
      });
    case "bound":
    case "watching":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "stale":
      return patch({
        primary: "openai/gpt-5.5@openai:home",
        account: "openai:home",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: true, configured: null },
        evidence: evidence({ status: "other", checkedAt: at, lastMatchAt: at - 2 * MINUTE }),
      });
    case "gone":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: null,
        evidence: evidence({
          status: "none",
          checkedAt: at,
          lastMatchAt: at - 11 * MINUTE,
          lostAt: at,
        }),
      });
    case "failed":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: true, configured: null },
        evidence: evidence({
          status: "failed",
          checkedAt: at - 11 * MINUTE,
          lastMatchAt: at - 11 * MINUTE,
          error: "models.authStatus timed out",
        }),
      });
    case "multi":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work", "openai:home"], stored: true, configured: null },
        evidence: evidence({ status: "multi", checkedAt: at }),
      });
    case "old":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: true, configured: null },
        evidence: evidence({
          status: "matched",
          checkedAt: now - 9 * MINUTE,
          lastMatchAt: now - 9 * MINUTE,
        }),
      });
    case "waiting":
      return patch({
        primary: null,
        account: null,
        provider: null,
        model: null,
        mode: "waiting",
        fallbacks: null,
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "gateway":
      return patch({
        primary: "openai/gpt-5.5",
        account: null,
        provider: "openai",
        model: "gpt-5.5",
        mode: "gateway",
        order: null,
        fallbacks: [],
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "retained":
      return patch({
        primary: "openai/gpt-5.5",
        account: null,
        provider: "openai",
        model: "gpt-5.5",
        mode: "gateway",
        order: { ids: ["openai:work"], stored: true, configured: null },
        fallbacks: [],
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "lost":
      return patch({
        primary: "openai/gpt-5.5",
        account: null,
        provider: "openai",
        model: "gpt-5.5",
        mode: "gateway",
        suffixLost: true,
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "none":
      return patch({
        primary: "openai/gpt-5.5@openai:gone",
        account: "openai:gone",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        accountMissing: true,
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "configured":
      // An order the gateway's settings give OpenAI's accounts: not Otto's own, so never a lock.
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: false, configured: "auth-config" },
        evidence: evidence({ status: "configured", checkedAt: at }),
      });
    case "unavailable":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        order: { ids: ["openai:work"], stored: true, configured: null },
        evidence: evidence({
          status: "unavailable",
          checkedAt: at - 11 * MINUTE,
          lastMatchAt: at - 11 * MINUTE,
          error: "PREPARED_MODEL_AUTH_UNAVAILABLE",
        }),
      });
    case "elsewhere":
      // Bound to an account only Pip's own store keeps: Otto cannot use it.
      return patch({
        primary: "anthropic/claude-sonnet-5.5@anthropic:pip",
        account: "anthropic:pip",
        provider: "anthropic",
        model: "claude-sonnet-5.5",
        mode: "account",
        accountMissing: true,
        order: { ids: ["anthropic:pip"], stored: true, configured: null },
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "differs":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        fallbacks: ["anthropic/claude-sonnet-5.5"],
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    case "unwritten":
      return patch({
        primary: work,
        account: "openai:work",
        provider: "openai",
        model: "gpt-5.5",
        mode: "account",
        fallbacksUnwritten: true,
        order: null,
        evidence: evidence({ status: "none", checkedAt: at }),
      });
    default:
      return state;
  }
}

/** The connection with the access the address names. */
export function withAccess(state: ClawtrateState, params: AccountParams): ClawtrateState {
  if (!params.access) return state;
  const scopes =
    params.access === "admin"
      ? [...ADMIN_SCOPES]
      : params.access === "write"
        ? [...INTERACTIVE_SCOPES]
        : ["operator.read"];
  return {
    ...state,
    connection: {
      ...state.connection,
      scopes,
      requestedScopes: scopes,
      canWrite: params.access !== "read",
      canAnswer: params.access !== "read",
      canApprove: params.access !== "read",
      canAdmin: params.access === "admin",
    },
  };
}

const REQUEST = "3f9a2c71-5b0e-4d6a-9c18-7e2f0a4b6d93";

/** Each bot's instruction files in this fixture, made on first read: made-up text (the one too long to edit without Clawtrate's section). */
const instructionFiles = new Map<string, Record<InstructionFile, string | null>>();
/** Bots whose save landed with its answer lost; their next read waits (`instructions=unknownlanded`). */
const landedUnanswered = new Set<string>();
/** Bots whose first save met another writer's version (`instructions=changed`). */
const changedOnce = new Set<string>();
function fixtureInstructions(botId: string, long: boolean): Record<InstructionFile, string | null> {
  let files = instructionFiles.get(botId);
  if (!files) {
    const rules = long
      ? "Keep each answer short and say what you changed.\n".repeat(1_600)
      : "# How you work\n\nKeep answers short. Say what you changed and what you left.\nAsk before you delete anything.\n";
    files = {
      "AGENTS.md": long ? rules : withSection(rules),
      "SOUL.md": "Calm, plain and kind.\n",
    };
    instructionFiles.set(botId, files);
  }
  return files;
}

/** The read a "Check again" makes, when the read after a direct key save failed (`keyread=fail`). */
let pendingRead: (() => void) | null = null;
/** Sign-ins started so far: each gets an id of its own, as the gateway's do. */
let signIns = 0;

/**
 * The account commands, answered on the fixture's state. Returns undefined
 * for a command that is not one of them.
 */
/** New bot's `create=pending`: whether Finish removing has ended the earlier bot's removal. */
let pendingFinished = false;
/** New bot's `create=failed-once` and `create=account-unchecked-once`: whether a Create has been refused yet. */
let refusedOnce = false;

export function accountCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  params: AccountParams,
  deferred: (run: () => void, ms: number) => void,
): Promise<unknown> | undefined {
  const accounts = () => get().accounts;
  // As the host does on each read: Models offers the shared accounts there are now.
  const put = (change: (a: AccountsState) => AccountsState) => {
    const next = change(accounts());
    set({
      ...get(),
      accounts:
        next.accounts === accounts().accounts
          ? next
          : { ...next, defaultModelAccounts: sharedAccountIds(next.accounts) },
    });
  };
  const later = (ms: number, run: () => void) => setTimeout(run, ms);
  const signIn = (patch: Partial<SignInState>) =>
    put((a) => (a.signIn ? { ...a, signIn: { ...a.signIn, ...patch } } : a));
  // Where a sign-in landed: with `kept=1` in the store of the bot it was started for.
  const keeper = () => (params.kept ? (accounts().signIn?.forBot ?? "otto") : null);
  const result = (added: string[]) => ({
    added,
    landed: params.kept ? ("kept" as const) : ("shared" as const),
    keptBy: keeper(),
    readFailed: false,
    locks: [],
    modelChange: null,
    model: null,
  });
  switch (command.type) {
    case "requestAccess": {
      if (command.tier !== "admin") return undefined;
      const upgrade = (patch: Partial<ClawtrateState["connection"]["upgrade"]>) =>
        set({
          ...get(),
          connection: { ...get().connection, upgrade: { ...get().connection.upgrade, ...patch } },
        });
      upgrade({
        status: "requesting",
        scopes: [...ADMIN_SCOPES],
        requestId: null,
        approveCommand: null,
        error: null,
      });
      // Only a request still being made goes to pending: an approval released first stands.
      later(400, () => {
        if (get().connection.upgrade.status === "requesting")
          upgrade({
            status: "pending",
            requestId: REQUEST,
            approveCommand: `openclaw devices approve ${REQUEST}`,
          });
      });
      // The owner's approval is an answer a test can hold, to look at the pending state first.
      if (params.admin === "grant")
        deferred(() => {
          upgrade({ status: "approved" });
          set(
            withAccess(
              { ...get(), accounts: { ...accounts(), labels: true } },
              { ...params, access: "admin" },
            ),
          );
        }, 1000);
      return Promise.resolve();
    }
    case "loadModelCatalog":
      if (params.catalog === "latepicker")
        (globalThis as unknown as { releasePicker: () => void }).releasePicker = () =>
          put((a) => ({ ...a, models: fixtureAccounts(Date.now(), NO_ACCOUNT_PARAMS).models }));
      return loadCatalog(command, params, later);
    case "refreshModels":
      return refreshCatalog(command, params, accounts, put, later);
    case "findAccounts": {
      if (!params.found && !params.claudeCode) return Promise.resolve();
      const { gatewayId, target, connectedAt } = get().connection;
      const answer = () =>
        put((a) => ({
          ...a,
          found: {
            on: { gatewayId, target, connectedAt },
            rows: params.found ? FOUND_ROWS : [],
            claudeCode: params.claudeCode ? "claude-cli/claude-opus-5-5" : null,
          },
        }));
      if (params.found === "slow")
        (globalThis as unknown as { releaseFound: () => void }).releaseFound = answer;
      else later(600, answer);
      return Promise.resolve();
    }
    case "refreshAccounts":
      pendingRead?.();
      pendingRead = null;
      // The picker arrives on its own after the accounts, when the page releases it.
      if (params.catalog === "latepicker")
        (globalThis as unknown as { releasePicker: () => void }).releasePicker = () =>
          put((a) => ({ ...a, models: fixtureAccounts(Date.now(), NO_ACCOUNT_PARAMS).models }));
      return Promise.resolve();
    case "checkLock":
      put((a) => ({
        ...a,
        bindings: a.bindings.map((b) =>
          b.botId === command.botId && !["failed", "unavailable"].includes(b.evidence.status)
            ? {
                ...b,
                evidence: {
                  ...b.evidence,
                  checkedAt: Date.now(),
                  ...(b.evidence.status === "matched" ? { lastMatchAt: Date.now() } : {}),
                },
              }
            : b,
        ),
      }));
      return Promise.resolve();
    case "startSignIn": {
      const method = accounts().methods.find((m) => m.id === command.methodId)!;
      const base: SignInState = {
        // The caller's id when it sent one, as the gateway's sign-in is told apart by it; each
        // sign-in its own id either way.
        id: command.signInId ?? `fixture-signin-${(signIns += 1)}`,
        ...(command.signInId === undefined ? {} : { request: command.signInId }),
        method: method.id,
        provider: method.provider,
        label: method.label,
        flow: method.flow,
        forBot: params.kept
          ? (command.botId ?? (get().bots.length === 1 ? get().bots[0]?.id : null) ?? "otto")
          : "main",
        keptOnly: params.kept,
        stage: "starting",
        step: null,
        error: null,
        cancelling: false,
        saving: false,
        startedAt: Date.now(),
        result: null,
        byKey: false,
        known: [],
        cancelUnknown: false,
        unsure: false,
      };
      put((a) => ({ ...a, signIn: base }));
      const stage = params.signin ?? "waiting";
      later(300, () => {
        if (stage === "busy")
          return signIn({
            stage: "busy",
            error: "OpenClaw setup is already in progress; try again when it finishes.",
          });
        if (stage === "starting") return;
        if (stage === "connected" || stage === "reconnected") {
          // The person approves on the provider's page a moment later.
          signIn({
            stage: "waiting",
            step: {
              id: "code",
              type: "progress",
              title: null,
              message: null,
              url: "https://sign-in.example/device",
              code: "QK4F-7PZD",
              expiresInMinutes: 15,
              placeholder: null,
              sensitive: false,
            },
          });
          later(500, () => {
            if (stage === "connected") return connected();
            const connection = get().connection;
            // This reconnect attempt: the connection as it publishes it. A retry, a disconnect or
            // another connection since publishes another, and is left as it is.
            const attempt = { ...connection, status: "reconnecting" as const };
            set({ ...get(), connection: attempt });
            signIn({ stage: "ended", step: null });
            later(1_000, () => {
              if (get().connection !== attempt) return;
              const connectedAt = (connection.connectedAt ?? Date.now()) + 1;
              const state = get();
              set({
                ...state,
                connection: { ...connection, connectedAt },
                accounts: {
                  ...state.accounts,
                  readOn: { ...gatewayStamp(connection), connectedAt },
                },
              });
              connected(true);
            });
          });
          return;
        }
        if (stage === "several") {
          // Two new accounts while it ran, the gateway naming neither: the person chooses.
          const ids = [`${method.provider}:other`, `${method.provider}:second`];
          put((a) => ({
            ...a,
            accounts: [
              ...a.accounts,
              ...ids.map((id) => account(id, null, "oauth", "subscription")),
            ],
          }));
          return signIn({ stage: "several", step: null, result: result(ids) });
        }
        if (stage === "unverified")
          return signIn({
            stage: "unverified",
            result: { ...result([]), readFailed: true },
          });
        if (stage === "cancel-unknown")
          return signIn({
            stage: "waiting",
            cancelUnknown: true,
            error: "The gateway did not answer the cancel within 60 seconds.",
            step: {
              id: "code",
              type: "progress",
              title: null,
              message: null,
              url: "https://sign-in.example/device",
              code: "QK4F-7PZD",
              expiresInMinutes: 15,
              placeholder: null,
              sensitive: false,
            },
          });
        // signin=unsure: a step Clawtrate can't read, and the read after it finds an account.
        if (stage === "unsure")
          return signIn({
            stage: "failed",
            unsure: true,
            error: "The gateway sent a step Clawtrate can't read.",
            result: result([`${method.provider}:second`]),
          });
        if (["failed", "expired", "cancelled", "ended", "unconfirmed"].includes(stage)) {
          return signIn({
            stage: stage as SignInState["stage"],
            error:
              stage === "failed"
                ? `${method.label} refused the sign-in: the code was not accepted.`
                : stage === "unconfirmed"
                  ? "Your sign-in was saved, but the connection update could not be confirmed. Send /login refresh in chat to try again."
                  : null,
            result: result(
              params.saved || stage === "unconfirmed" ? [`${method.provider}:second`] : [],
            ),
          });
        }
        if (method.flow === "paste")
          return signIn({
            stage: "entering",
            step: {
              id: "paste",
              type: "text",
              title: null,
              message: null,
              url: "https://sign-in.example/authorize?state=fixture",
              code: null,
              expiresInMinutes: null,
              placeholder: "Paste here",
              sensitive: true,
            },
          });
        if (method.flow === "token") {
          const current = accounts().signIn;
          if (current?.id !== base.id || current.stage !== "starting") return;
          return signIn({
            stage: "entering",
            step: {
              id: "setup-token",
              type: "text",
              title: null,
              message: "Paste Anthropic setup-token",
              url: null,
              code: null,
              expiresInMinutes: null,
              placeholder: null,
              sensitive: false,
            },
          });
        }
        if (method.flow === "domain")
          return signIn({
            stage: "entering",
            step: {
              id: "domain",
              type: "text",
              title: "GitHub Enterprise address",
              message:
                "Enter your company's GitHub address. The gateway then shows a code to enter there.",
              url: null,
              code: null,
              expiresInMinutes: null,
              placeholder: "github.example.com",
              sensitive: false,
            },
          });
        if (method.flow === "host")
          return signIn({
            stage: "waiting",
            step: {
              id: "host",
              type: "progress",
              title: null,
              message:
                "On a computer that isn't the gateway, forward its port first: ssh -N -L 8080:127.0.0.1:8080 gateway-host. Then open the sign-in page in that computer's browser.",
              url: "https://sign-in.example/authorize?state=host",
              code: null,
              expiresInMinutes: null,
              placeholder: null,
              sensitive: false,
            },
          });
        signIn({
          stage: "waiting",
          saving: stage === "saving",
          step: {
            id: "code",
            type: "progress",
            title: null,
            message: null,
            // signinurl=none: the gateway shows the code with no page address.
            url: params.signinurl === "none" ? null : "https://sign-in.example/device",
            code: "QK4F-7PZD",
            expiresInMinutes: 15,
            placeholder: null,
            sensitive: false,
          },
        });
      });
      return Promise.resolve();
    }
    case "answerSignIn": {
      const current = accounts().signIn;
      if (current?.step && !current.step.sensitive && current.flow === "domain") {
        signIn({
          stage: "waiting",
          step: {
            ...current.step,
            type: "progress",
            code: "QK4F-7PZD",
            expiresInMinutes: 15,
            url: "https://github.example.com/login/device",
            sensitive: false,
          },
        });
        return Promise.resolve();
      }
      // Longer than core lets an answer be: refused before anything is sent, as core refuses it.
      if (command.value.length > 8192) return Promise.reject(new Error("That can't be sent."));
      // signin=reask: the gateway refuses a pasted code and asks for it again, on a new step.
      if (params.signin === "reask" && current?.step?.sensitive && current.flow === "paste") {
        signIn({ stage: "entering", error: "refused", step: { ...current.step } });
        return Promise.resolve();
      }
      // A plan's setup token: one too short is refused on the same step; one taken connects the
      // plan and gives the bot an Anthropic model, as the gateway's setup sign-in does.
      if (current?.flow === "token") {
        // Only the step that waits for it takes it: one arriving after Cancel changes nothing.
        if (current.stage !== "entering" || !current.step) return Promise.resolve();
        if (command.value.trim().length < 20) {
          signIn({ stage: "entering", error: "refused" });
          return Promise.resolve();
        }
        signIn({ stage: "checking", error: null });
        later(400, () => planConnected(current.id));
        return Promise.resolve();
      }
      signIn({ stage: "checking" });
      // signin=checking: the gateway is still finishing, for a picture of that stage.
      if (params.signin !== "checking") later(400, () => connected());
      return Promise.resolve();
    }
    case "cancelSignIn":
      if (command.signInId !== undefined && accounts().signIn?.id !== command.signInId)
        return Promise.resolve({ cancelled: false });
      // signin=cancel-unknown: the gateway's answer to the cancel says nothing.
      if (params.signin === "cancel-unknown") {
        signIn({ cancelUnknown: true });
        return Promise.resolve({ cancelled: false });
      }
      signIn({
        stage: "cancelled",
        step: null,
        result: result(params.saved ? ["openai:second"] : []),
      });
      return Promise.resolve({ cancelled: true });
    case "dismissSignIn": {
      const current = accounts().signIn;
      if (command.signInId !== undefined && current?.id !== command.signInId)
        return Promise.resolve({ dismissed: false });
      if (params.signin === "cancel-unknown" && current && current.result === null)
        return Promise.resolve({ dismissed: false });
      put((a) => ({ ...a, signIn: null }));
      return Promise.resolve({ dismissed: true });
    }
    case "chooseSignInAccount": {
      const chosen = accounts().accounts.find((x) => x.id === command.profileId);
      signIn({
        stage: "connected",
        result: {
          ...result([command.profileId]),
          landed: chosen?.keptBy ? "kept" : "shared",
          keptBy: chosen?.keptBy ?? null,
        },
      });
      return Promise.resolve();
    }
    case "recheckSignIn": {
      // Its answer is this sign-in's only: one dismissed or replaced meanwhile is left alone.
      const checked = accounts().signIn?.id;
      signIn({ stage: "checking", result: null });
      later(300, () => {
        const current = accounts().signIn;
        if (current && current.id === checked && current.stage === "checking") connected();
      });
      return Promise.resolve();
    }
    case "saveApiKey": {
      const keyed = accounts().keyProviders.find((k) => k.provider === command.provider);
      if (keyed?.method) {
        // A key's sign-in on the gateway, which refuses the key.
        const method = accounts().methods.find((m) => m.id === keyed.method)!;
        put((a) => ({
          ...a,
          signIn: {
            id: "fixture-key",
            ...(command.signInId === undefined ? {} : { request: command.signInId }),
            method: method.id,
            provider: method.provider,
            label: method.label,
            flow: "key",
            forBot: "main",
            keptOnly: false,
            stage: "checking",
            step: null,
            error: null,
            cancelling: false,
            saving: false,
            startedAt: Date.now(),
            result: null,
            byKey: true,
            known: [],
            cancelUnknown: false,
            unsure: false,
          },
        }));
        later(300, () => signIn({ stage: "failed", error: "xAI refused the key." }));
        return Promise.resolve({ profileId: null });
      }
      const id = `${command.provider}:manual`;
      const add = () =>
        put((a) => ({
          ...a,
          accounts: a.accounts.some((x) => x.id === id)
            ? a.accounts
            : [...a.accounts, account(id, null, "api_key", "key")],
        }));
      if (params.keyread) {
        // The gateway took it; the read after it failed. Check again reads it, and finds it.
        pendingRead = add;
        put((a) => ({
          ...a,
          write: {
            what: "key",
            target: command.provider,
            status: "unverified",
            error:
              "The gateway took the key, but reading its accounts afterwards failed: models.authStatus timed out.",
            at: Date.now(),
          },
        }));
        return Promise.resolve({ profileId: null });
      }
      add();
      return Promise.resolve({ profileId: id });
    }
    case "setAccountLabel":
      put((a) => ({
        ...a,
        accounts: a.accounts.map((x) =>
          x.id === command.profileId ? { ...x, label: command.label.trim() } : x,
        ),
      }));
      return Promise.resolve();
    case "disconnectAccount":
      // As the host does (`requireSameGateway`): a confirmation from before the target moved,
      // with no connection open, or for another gateway, removes nothing.
      if (command.stamp.target !== get().connection.target)
        return Promise.reject(
          new Error(
            "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
          ),
        );
      if (get().connection.status !== "connected")
        return Promise.reject(new Error("Not connected to the gateway."));
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      put((a) => ({
        ...a,
        accounts: a.accounts.filter((x) => x.id !== command.profileId),
        bindings: a.bindings.map((b) =>
          b.account === command.profileId ? { ...b, accountMissing: true } : b,
        ),
      }));
      return Promise.resolve();
    case "createBot": {
      // As the host does: nothing is sent for a gateway other than the one connected.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      const name = command.name.trim() || "New bot";
      const starter = params.starter?.endsWith(`:${name}`)
        ? params.starter.slice(0, -name.length - 1)
        : null;
      if (starter === "hold" || starter === "fail") {
        put((a) => ({
          ...a,
          creation: {
            name,
            status: starter === "hold" ? "creating" : "failed",
            slow: false,
            botId: null,
            error: starter === "fail" ? "The gateway didn't answer in time." : null,
            missing: [],
            uncertain: false,
          },
        }));
        return starter === "hold"
          ? new Promise(() => {})
          : new Promise((_, reject) =>
              later(500, () => reject(new Error("The gateway didn't answer in time."))),
            );
      }
      const check =
        (command.account?.endsWith(":second") || command.account?.endsWith(":unusable")) &&
        (params.create === "account-unusable" ||
          params.create === "account-unchecked" ||
          (params.create === "account-unchecked-once" && !refusedOnce))
          ? params.create === "account-unusable"
            ? "unusable"
            : "unchecked"
          : null;
      put((a) => ({
        ...a,
        creation: {
          name,
          status: params.create === "checking" ? "checking" : "creating",
          slow: false,
          botId: null,
          error: null,
          missing: [],
          uncertain: false,
          ...(check ? { accountCheck: "checking" as const } : {}),
          // As the engine does for first setup: the account the attempt was made with.
          ...(command.verifyAccountModel && command.account
            ? { accountChecked: command.account }
            : {}),
        },
      }));
      if (params.create === "slow") {
        later(300, () =>
          put((a) => (a.creation ? { ...a, creation: { ...a.creation, slow: true } } : a)),
        );
        return new Promise(() => {});
      }
      // create=release: the answer comes when the page calls `releaseCreate()`.
      const answer = (run: () => void) =>
        params.create === "release" || params.create === "release-failed"
          ? ((globalThis as unknown as { releaseCreate: () => void }).releaseCreate = run)
          : check
            ? deferred(run, 500)
            : later(500, run);
      // As the host does (`forgetGatewayState`): what a gateway answers after another has
      // replaced it changes nothing kept; only the reply goes back.
      const asked = get().connection.gatewayId;
      return new Promise((resolve, reject) =>
        answer(() => {
          if (get().connection.gatewayId !== asked) {
            if (params.create === "release-failed") reject(new Error("Could not create the bot."));
            else resolve({ botId: "made-elsewhere", missing: [] });
            return;
          }
          // The first Create only: Finish removing ends the removal, and the next one makes it.
          if (params.create === "pending" && !pendingFinished) {
            const pending = name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "");
            put((a) =>
              a.creation
                ? {
                    ...a,
                    creation: {
                      ...a.creation,
                      status: "failed",
                      error: `agent "${pending}" deletion cleanup is still pending`,
                      uncertain: false,
                      pendingRemoval: pending,
                    },
                  }
                : a,
            );
            reject(new Error(`agent "${pending}" deletion cleanup is still pending`));
            return;
          }
          if (
            check ||
            params.create === "failed" ||
            params.create === "release-failed" ||
            params.create === "uncertain" ||
            (params.create === "failed-once" && !refusedOnce)
          ) {
            refusedOnce = true;
            put((a) =>
              a.creation
                ? {
                    ...a,
                    creation: {
                      ...a.creation,
                      status: "failed",
                      error: "refused",
                      uncertain: params.create === "uncertain",
                      ...(check && command.account
                        ? { accountCheck: check, accountChecked: command.account }
                        : {}),
                    },
                  }
                : a,
            );
            reject(new Error("Could not create the bot."));
            return;
          }
          const id =
            name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "") || "new-bot";
          const ref = `${command.provider}/${command.model}${command.account ? `@${command.account}` : ""}`;
          // create=partial-first: only first setup's bot, which asks for the account check.
          const partly =
            params.create === "partial" ||
            starter === "partial" ||
            (params.create === "partial-first" && command.verifyAccountModel === true);
          const missing: MissingStep[] = partly
            ? ["task"]
            : params.create === "partial-identity"
              ? ["identity"]
              : // create=account-model: a gateway without the probe, whose catalogue read for
                // the new conversation didn't complete; Finish checks it again.
                params.create === "account-model"
                ? ["account-model"]
                : [];
          const state = get();
          set({
            ...state,
            bots: [
              ...state.bots,
              {
                id,
                name,
                emoji: null,
                avatarUrl: command.avatar,
                theme: null,
                model: ref,
                isDefault: false,
              },
            ],
            tasksByBot: { ...state.tasksByBot, [id]: [] },
            accounts: {
              ...state.accounts,
              creation: {
                name,
                // create=partial: the bot exists, and its first task was not made.
                // create=partial-identity: the bot exists, and its name was not written into
                // its IDENTITY.md, so OpenClaw's first-run questions are still on.
                status: missing.length > 0 ? "partial" : "created",
                slow: false,
                botId: id,
                error: partly
                  ? `${name} was created, but its first task was not made: the gateway did not answer.`
                  : params.create === "partial-identity"
                    ? `${name} was created, but OpenClaw's first-run questions were not turned off: the gateway did not answer.`
                    : null,
                missing,
                uncertain: false,
              },
              bindings: [
                ...state.accounts.bindings,
                bound(id, ref, command.effort ?? "medium", Date.now()),
              ],
            },
          });
          resolve({ botId: id, missing });
        }),
      );
    }
    case "finishBot": {
      // As the host does: nothing is sent for a gateway other than the one connected.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      const asked = get().connection.gatewayId;
      const done = () => {
        // What a gateway answers after another has replaced it changes nothing kept.
        if (get().connection.gatewayId !== asked) return;
        put((a) =>
          a.creation
            ? { ...a, creation: { ...a.creation, status: "created", missing: [], error: null } }
            : a,
        );
      };
      if (params.finish === null) {
        done();
        return Promise.resolve({ botId: command.botId, missing: [] });
      }
      // A second Finish cannot take the answer already held for the first caller.
      const fixture = globalThis as unknown as { releaseFinish?: () => void };
      if (fixture.releaseFinish)
        return Promise.reject(new Error("That bot is already being finished."));
      return new Promise((resolve, reject) => {
        const release = () => {
          if (fixture.releaseFinish !== release) return;
          delete fixture.releaseFinish;
          if (params.finish === "release-failed") {
            reject(new Error("Could not finish the bot."));
            return;
          }
          done();
          resolve({ botId: command.botId, missing: [] });
        };
        fixture.releaseFinish = release;
      });
    }
    case "finishBotDelete": {
      if (params.create !== "pending") return undefined;
      return new Promise((resolve) =>
        later(400, () => {
          pendingFinished = true;
          resolve({ kind: "finished", nothingLeft: false });
        }),
      );
    }
    case "dismissBotCreation":
      put((a) => ({ ...a, creation: null }));
      return Promise.resolve();
    case "switchToClaudeCode": {
      const { botId } = command;
      const before = accounts().bindings.find((b) => b.botId === botId)?.primary ?? null;
      const ending = params.claudeCode;
      // As the client does: only on the connection whose find showed the offer.
      if (command.connectedAt !== get().connection.connectedAt)
        return Promise.reject(
          new Error(
            "The connection changed since the gateway found Claude Code. Nothing was sent.",
          ),
        );
      // As activation writes it, then, for `since`, another device's model over it.
      const after = ending === "since" ? "openai/gpt-5.5-mini" : "anthropic/claude-opus-5-5";
      return new Promise((resolve, reject) =>
        later(800, () => {
          if (ending === "hostlost") return reject(new HostReplyLost());
          if (ending === "auth")
            return resolve({
              switched: false,
              problem:
                "Claude Code on the gateway's computer isn't signed in, or its sign-in has expired.",
              modelChange: null,
            });
          if (ending === "dropped")
            return resolve({
              switched: null,
              problem: CONNECTION_CHANGED_AFTER_SEND,
              modelChange: null,
            });
          const [provider, model] = after.split("/") as [string, string];
          put((a) => ({
            ...a,
            bindings: a.bindings.map((b) =>
              b.botId === botId
                ? { ...b, primary: after, provider, model, account: null, mode: "gateway" }
                : b,
            ),
          }));
          resolve({
            switched: ending === "lost" ? null : true,
            problem:
              ending === "lost"
                ? "The gateway didn't answer."
                : ending === "since"
                  ? "Claude Code answered the gateway's test, but the bot's settings have changed since."
                  : null,
            modelChange: { before, after },
          });
        }),
      );
    }
    case "putBackModel": {
      // The model the setup sign-in gave the bot, put back; the line then says so.
      put((a) => ({
        ...a,
        signIn: a.signIn?.result
          ? { ...a.signIn, result: { ...a.signIn.result, modelChange: null } }
          : a.signIn,
      }));
      return Promise.resolve();
    }
    case "changeBotAccount":
    case "setBotModel": {
      put((a) => ({
        ...a,
        bindings: a.bindings.map((b) => {
          if (b.botId !== command.botId) return b;
          const accountId = command.type === "changeBotAccount" ? command.account : b.account;
          const provider = command.type === "changeBotAccount" ? command.provider : b.provider!;
          const ref = `${provider}/${command.model}${accountId ? `@${accountId}` : ""}`;
          const next = bound(b.botId, ref, command.effort ?? b.effort ?? "medium", Date.now(), {
            order: b.order,
          });
          // The order the gateway keeps is not changed by a change of account.
          const ids = b.order?.ids ?? [];
          const status: LockEvidence["status"] =
            !accountId || ids.length === 0
              ? "none"
              : ids.length === 1 && ids[0] === accountId
                ? "matched"
                : ids.includes(accountId)
                  ? "multi"
                  : ids.length === 1
                    ? "other"
                    : "none";
          return { ...next, evidence: { ...b.evidence, status, checkedAt: Date.now() } };
        }),
      }));
      // Under a model list that refuses the bot's model, the model goes on it in the same write.
      if (params.modellist) {
        const provider =
          command.type === "changeBotAccount"
            ? command.provider
            : (accounts().bindings.find((b) => b.botId === command.botId)?.provider ?? "openai");
        put((a) => ({
          ...a,
          modelsRefused: a.modelsRefused.filter((each) => each.botId !== command.botId),
          allowed: allowedLine(command.botId, { provider, model: command.model }, Date.now()),
        }));
      }
      return Promise.resolve();
    }
    case "setBotEffort": {
      // As the engine does: only for the model the menu was drawn for, and only the effort.
      const binding = accounts().bindings.find((b) => b.botId === command.botId);
      if (binding?.provider !== command.provider || binding.model !== command.model)
        return Promise.reject(
          new Error("The bot's model has changed since this was shown, so nothing was changed."),
        );
      put((a) => ({
        ...a,
        bindings: a.bindings.map((b) =>
          b.botId === command.botId ? { ...b, effort: command.effort } : b,
        ),
      }));
      return Promise.resolve();
    }
    case "setBotFastMode": {
      // As the engine does, against a gateway default that is off: on writes it, off clears it.
      put((a) => ({
        ...a,
        bindings: a.bindings.map((b) =>
          b.botId === command.botId ? { ...b, fast: command.on ? true : null } : b,
        ),
      }));
      return Promise.resolve();
    }
    case "allowBotModel": {
      const refused = accounts().modelsRefused.find((each) => each.botId === command.botId);
      // As the engine does: only for the model the button named.
      if (refused && (refused.provider !== command.provider || refused.model !== command.model))
        return Promise.reject(
          new Error("The bot's model has changed since this was shown, so nothing was changed."),
        );
      if (refused)
        put((a) => ({
          ...a,
          modelsRefused: a.modelsRefused.filter((each) => each.botId !== command.botId),
          allowed: allowedLine(command.botId, refused, Date.now()),
        }));
      return Promise.resolve();
    }
    case "undoModelAllowed": {
      const allowed = accounts().allowed;
      // As the engine does: only for the line the screen shows.
      if (allowed?.botId !== command.botId || allowed.id !== command.id)
        return Promise.reject(
          new Error("That change is no longer the latest one here, so nothing was undone."),
        );
      if (params.undo === "refused")
        return Promise.reject(new Error("The gateway this screen showed is no longer connected."));
      if (params.undo === "failed") {
        const error = "gateway request timeout for config.patch";
        put((a) => ({ ...a, allowed: { ...allowed, status: "failed", error, at: Date.now() } }));
        return Promise.reject(new Error(error));
      }
      if (allowed.status === "added" || allowed.status === "failed")
        put((a) => ({
          ...a,
          modelsRefused: [
            ...a.modelsRefused.filter((each) => each.botId !== allowed.botId),
            { botId: allowed.botId, provider: allowed.provider, model: allowed.model, why: null },
          ],
          allowed: { ...allowed, status: "undone", at: Date.now() },
        }));
      return Promise.resolve();
    }
    case "setBotPicture": {
      // As the host does: nothing is sent for a gateway other than the one connected.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      if (params.picturesave === "hold") return new Promise(() => {});
      if (params.picturesave === "refused")
        return Promise.reject(new Error("agents.update: INVALID_REQUEST (a gateway's own words)"));
      if (params.picturesave === "unconfirmed") return Promise.resolve({ confirmed: false });
      // As the desktop app's renderer gets a refusal: Electron's words, then the host's error.
      const across = (words: string) =>
        Promise.reject(
          new Error(
            `Error invoking remote method 'clawtrate:command': PictureSaveRefused: ${words}`,
          ),
        );
      if (params.picturesave === "changed") return across(PICTURE_REFUSED["picture-changed"]);
      if (params.picturesave === "nobot") return across(PICTURE_REFUSED.bot);
      if (params.picturesave === "config") return across(PICTURE_REFUSED["config-changed"]);
      const save = () => {
        const state = get();
        set({
          ...state,
          bots: state.bots.map((bot) =>
            bot.id === command.botId ? { ...bot, avatarUrl: command.avatar } : bot,
          ),
        });
        return { confirmed: true };
      };
      if (params.picturesave === "release")
        return new Promise((resolve) => {
          (globalThis as unknown as { releasePictureSave: () => void }).releasePictureSave = () =>
            resolve(save());
        });
      return Promise.resolve(save());
    }
    case "readBotPicture":
      // This gateway has no bots plugin: Edit picture opens on its settings.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(new Error("This bot was read on another gateway."));
      return Promise.resolve({ read: "fixture-settings-1" });
    case "readBotInstructions":
    case "writeBotInstruction": {
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This bot was read on another gateway, so nothing was sent."),
        );
      const files = fixtureInstructions(command.botId, params.instructions === "long");
      const read = (name: InstructionFile) =>
        instructionOf(
          {
            agentId: command.botId,
            file:
              files[name] === null
                ? { name, missing: true }
                : {
                    name,
                    missing: false,
                    hash: sha256Hex(utf8Bytes(files[name]!)),
                    content: files[name],
                    updatedAtMs: Date.now(),
                  },
          },
          command.botId,
          name,
        );
      if (command.type === "readBotInstructions") {
        if (params.instructions === "unknownlanded" && landedUnanswered.delete(command.botId))
          return new Promise((resolve) => {
            (
              globalThis as unknown as { releaseInstructionsCheck: () => Promise<void> }
            ).releaseInstructionsCheck = () => {
              resolve(INSTRUCTION_FILES.map(read));
              return new Promise((done) => setTimeout(done, 0));
            };
          });
        return Promise.resolve(INSTRUCTION_FILES.map(read));
      }
      if (params.instructions === "hold") return new Promise(() => {});
      if (params.instructions === "refused")
        return Promise.reject(
          new Error("agents.files.set: INVALID_REQUEST (a gateway's own words)"),
        );
      if (params.instructions === "unknownlanded") {
        files[command.name] = command.content;
        landedUnanswered.add(command.botId);
        return Promise.resolve({ outcome: "unknown", error: "The gateway didn't answer." });
      }
      if (params.instructions === "unknown")
        return Promise.resolve({ outcome: "unknown", error: "The gateway didn't answer." });
      const now = files[command.name];
      const held =
        command.expectedHash === null
          ? now === null
          : now !== null && sha256Hex(utf8Bytes(now)) === command.expectedHash;
      if (params.instructions === "changed" && held && !changedOnce.has(command.botId)) {
        // Another writer first: the gateway's version is someone else's now.
        changedOnce.add(command.botId);
        files[command.name] = `${now ?? ""}Answer in the language you were asked in.\n`;
        return Promise.resolve({ outcome: "changed", file: read(command.name) });
      }
      if (!held) return Promise.resolve({ outcome: "changed", file: read(command.name) });
      files[command.name] = command.content;
      return Promise.resolve({ outcome: "written", file: read(command.name), at: Date.now() });
    }
    case "renameBot":
    case "setBotLabel": {
      // As the host does: nothing is sent for a gateway other than the one connected.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This bot was read on another gateway, so nothing was sent."),
        );
      if (params.botedit === "hold") return new Promise(() => {});
      const state = get();
      const bot = state.bots.find((each) => each.id === command.botId);
      if (!bot) return Promise.reject(new Error("This bot is no longer on the gateway."));
      const refusal = `${command.type === "renameBot" ? "agents.update" : "config.patch"}: INVALID_REQUEST (a gateway's own words)`;
      if (params.botedit === "refused") return Promise.reject(new Error(refusal));
      // `release`: held until the page answers it, saved or refused, by the text sent.
      const answer = <T>(text: string, save: () => T) =>
        params.botedit === "release"
          ? new Promise<T>((resolve, reject) => {
              const page = globalThis as unknown as {
                heldSaves?: Map<string, (refused: boolean) => void>;
              };
              (page.heldSaves ??= new Map()).set(text, (refused) =>
                refused ? reject(new Error(refusal)) : resolve(save()),
              );
            })
          : Promise.resolve(save());
      if (command.type === "renameBot") {
        const name = command.name.replace(/\s+/g, " ").trim();
        if (params.botedit === "elsewhere" && command.seen !== "Juniper Two") {
          set({
            ...state,
            bots: state.bots.map((each) =>
              each.id === bot.id ? { ...each, name: "Juniper Two" } : each,
            ),
          });
          return Promise.reject(new Error(renamedElsewhere(command.seen, "Juniper Two")));
        }
        return answer(name, () => {
          const now = get();
          const from = now.bots.find((each) => each.id === bot.id)?.name ?? bot.name;
          const run = runTag(`fixture\n${bot.id}\n${name}`);
          const at = Date.now();
          set({
            ...now,
            bots: now.bots.map((each) => (each.id === bot.id ? { ...each, name } : each)),
            botNames: [
              ...(now.botNames ?? []).filter((each) => each.botId !== bot.id),
              {
                botId: bot.id,
                from,
                to: name,
                stamp: command.stamp,
                run,
                whose: "person",
                source: null,
                status: "renamed",
                reason: null,
                after: null,
                error: null,
              },
            ],
            botNameRecord: {
              stamp: command.stamp,
              changes: [
                ...(now.botNameRecord?.changes ?? []),
                {
                  bot: bot.id,
                  field: "name",
                  from,
                  to: name,
                  at,
                  run,
                  whose: "person",
                  source: null,
                  file: runTag(from),
                  done: at,
                },
              ],
            },
          });
        });
      }
      const label = command.label.replace(/\s+/g, " ").trim() || null;
      if (params.botedit === "elsewhere" && command.seen !== "Writing") {
        set({
          ...state,
          bots: state.bots.map((each) =>
            each.id === bot.id ? { ...each, theme: "Writing" } : each,
          ),
        });
        return Promise.reject(new Error(labelChangedElsewhere("Writing")));
      }
      return answer(label ?? "", () => {
        const now = get();
        set({
          ...now,
          bots: now.bots.map((each) => (each.id === bot.id ? { ...each, theme: label } : each)),
        });
        return { label, confirmed: true };
      });
    }
    case "clearBotOrder": {
      // As the engine ends a press (`clearOrder`): the state from the read after it.
      // As the host does (`requireSameGateway`): a press confirmed for another gateway sends nothing.
      if (!sameStamp(command.stamp, gatewayStamp(get().connection)))
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      const end = params.clear ?? "cleared";
      // The gateway it was pressed for: a held press released on another writes nothing.
      const asked = get().connection.gatewayId;
      const outcome = (status: NonNullable<AccountsState["clear"]>["status"]) => {
        const now = Date.now();
        put((a) => ({
          ...a,
          clear: {
            id: command.press,
            gatewayId: asked,
            botId: command.botId,
            provider: command.provider,
            kind: command.kind,
            account: command.account,
            status,
            error: CLEAR_WORDS[status] ?? null,
            at: now,
            sentSeq: status === "sending" ? null : 1,
            checkedSeq: status === "cleared" ? 2 : null,
            checkedAt: status === "cleared" ? now : null,
          },
        }));
      };
      const order = (ids: string[] | null) =>
        put((a) => ({
          ...a,
          bindings: a.bindings.map((b) =>
            b.botId === command.botId
              ? {
                  ...b,
                  order: ids ? { ids, stored: true, configured: null } : null,
                  evidence: {
                    ...b.evidence,
                    status: ids ? "other" : "none",
                    checkedAt: Date.now(),
                    lostAt: null,
                    // The press's own read, as the engine numbers it (`clearShown`).
                    readSeq: 2,
                    attemptSeq: 2,
                    startedSeq: 2,
                    readGateway: asked,
                    providerRead: true,
                  },
                }
              : b,
          ),
        }));
      outcome("sending");
      if (end === "hold")
        return new Promise<void>((resolve) => {
          (globalThis as unknown as { releaseClear: () => void }).releaseClear = () => {
            if (get().connection.gatewayId === asked) {
              order(null);
              outcome("cleared");
            }
            resolve();
          };
        });
      if (end === "moved") {
        order(["openai:home"]);
        outcome("moved");
      } else if (end in CLEAR_WORDS) outcome(end as keyof typeof CLEAR_WORDS);
      else {
        order(null);
        outcome("cleared");
      }
      return Promise.resolve();
    }
    case "setModelDefaults": {
      // As the host does when another gateway is here (`requireSameGateway`): nothing is sent.
      if (params.models === "refused")
        return Promise.reject(
          new Error("This change was made for another gateway, so nothing was sent."),
        );
      if (params.modelsHold) return new Promise(() => {});
      if (params.modelsFail)
        return Promise.reject(new Error("The connection changed before saving."));
      // Applied and read back as written: the fixture's gateway is the only writer.
      const current = accounts();
      const held = current.defaultsChange;
      if (command.changeId && (held?.id !== command.changeId || held.status !== "held"))
        return Promise.reject(new Error("This change is no longer waiting to save."));
      const list = current.defaults?.fallbacks ?? [];
      const values: DefaultsValues = command.edit
        ? {
            fallbacks:
              command.edit.operation === "add"
                ? [...list, command.edit.model]
                : list.filter((ref) => ref !== command.edit?.model),
          }
        : command.changeId && held
          ? held.after
          : command.values;
      const before: DefaultsValues = {};
      for (const key of Object.keys(values) as Array<keyof DefaultsValues>)
        before[key] = (accounts().defaults?.[key] ?? null) as never;
      put((a) => ({
        ...a,
        defaultModel: values.primary ?? a.defaultModel,
        defaults: a.defaults ? { ...a.defaults, ...values } : a.defaults,
        defaultsChange: {
          id: `fixture-models-${Date.now()}`,
          status: "saved",
          before,
          after: values,
          current: null,
          restart: false,
          putBack: false,
          error: null,
          at: Date.now(),
          gatewayId: null,
        },
      }));
      return Promise.resolve();
    }
    case "putBackModelDefaults": {
      const last = accounts().defaultsChange;
      if (!last || last.status !== "saved" || last.id !== command.changeId)
        return Promise.reject(new Error("This change is no longer available to put back."));
      put((a) => ({
        ...a,
        defaultModel: last.before.primary ?? a.defaultModel,
        defaults: a.defaults ? { ...a.defaults, ...last.before } : a.defaults,
        defaultsChange: {
          ...last,
          id: `fixture-models-${Date.now()}`,
          before: last.after,
          after: last.before,
          putBack: true,
          at: Date.now(),
        },
      }));
      return Promise.resolve();
    }
    case "removeBotFallbacks":
      put((a) => ({
        ...a,
        bindings: a.bindings.map((b) =>
          b.botId === command.botId ? { ...b, fallbacks: [], fallbacksUnwritten: false } : b,
        ),
      }));
      return Promise.resolve();
    default:
      return undefined;
  }

  function planConnected(signInId: string) {
    const current = accounts().signIn;
    if (current?.id !== signInId || current.stage !== "checking") return;
    const id = "anthropic:setup-fixture";
    const before = accounts().bindings.find((b) => b.botId === current.forBot)?.primary ?? null;
    const after = `anthropic/claude-sonnet-5-5@${id}`;
    put((a) => ({
      ...a,
      accounts: a.accounts.some((x) => x.id === id)
        ? a.accounts
        : [...a.accounts, account(id, null, "token", "subscription")],
      signIn: a.signIn
        ? {
            ...a.signIn,
            stage: "connected",
            step: null,
            result: { ...result([id]), modelChange: { before, after } },
          }
        : null,
    }));
  }

  function connected(recovered = false) {
    const current = accounts().signIn;
    if (!current) return;
    const id = `${current.provider}:second`;
    put((a) => ({
      ...a,
      accounts: a.accounts.some((x) => x.id === id)
        ? a.accounts
        : [
            ...a.accounts,
            account(
              id,
              params.newlabel,
              current.flow === "key" ? "api_key" : "oauth",
              "subscription",
              params.kept ? { keptBy: current.forBot } : {},
            ),
          ],
      signIn: a.signIn
        ? {
            ...a.signIn,
            stage: recovered ? "ended" : "connected",
            step: null,
            result: result([id]),
          }
        : null,
    }));
  }
}
