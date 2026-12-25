// OpenCode through ACP: `opencode acp`, and how it asks its questions.
//
// OpenCode asks with a form whose questions are fields `q0`, `q1`, …, each a string with a title
// and, for a choice, `oneOf` entries; a `qN_custom` field beside one takes the person's own words.
// The reading is written from T3 Code's (packages/provider-acp-registry/src/server/opencodeAcp.ts,
// commit c1c461d0, MIT): the same form it recognises, and the same content it sends back.

import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { posix, win32 } from "node:path";
import type {
  AgentModel,
  PermissionMode,
  ProgramLaunch,
  RequestAnswer,
  RequestOption,
} from "../adapter.ts";
import type { LaunchHost } from "../codex/launch.ts";
import { OWN_TOOLS, TOOL_SERVER_NAME } from "../engine-tools.ts";
import { pathOf } from "../find.ts";
import { cleanText, NOT_ONE_LINE } from "../text.ts";
import { TRIED } from "../tried.ts";
import { ASK_LABEL_MAX_CHARS, type FormQuestion, type QuestionForm } from "./asks.ts";
import { setsForNpm, type AcpAgent, type FreeLimit } from "./launch.ts";
import { LOCAL_HOST, LOCAL_USER } from "./local-access.ts";
import {
  chatAgents,
  endsWith,
  theirNo,
  withTheirNo,
  type OpenCodeRule,
  type OpenCodeRules,
} from "./opencode-rules.ts";
import { isRecord, text } from "./protocol.ts";

const QUESTION_ID = /^q\d+$/;
const COMPANION = "_custom";
/** The companion field says only this of itself: it carries words, never a title to show. */
const COMPANION_SAYS = ["Type your own answer", "Add your own answer"];

const nonEmpty = (value: unknown): string | undefined => {
  const given = text(value)?.trim();
  return given ? given : undefined;
};

/** A string field with a title: a question, with its choices when it has `oneOf`. */
function question(
  field: unknown,
): { title: string; prompt: string; choices?: RequestOption[] } | undefined {
  if (!isRecord(field) || field.type !== "string") return undefined;
  const title = nonEmpty(field.title);
  if (title === undefined) return undefined;
  const prompt = nonEmpty(field.description) ?? title;
  if (!("oneOf" in field)) {
    // A choice in a shape this reading does not know is left to the generic card.
    if ("enum" in field || "anyOf" in field || "items" in field) return undefined;
    return { title, prompt };
  }
  if (!Array.isArray(field.oneOf)) return undefined;
  const choices: RequestOption[] = [];
  for (const entry of field.oneOf) {
    const value = isRecord(entry) ? text(entry.const) : undefined;
    const label = isRecord(entry) ? nonEmpty(entry.title) : undefined;
    if (value === undefined || label === undefined) return undefined;
    choices.push({ id: value, label: cleanText(label, ASK_LABEL_MAX_CHARS) || value });
  }
  return { title, prompt, choices };
}

const isCompanion = (field: unknown): boolean =>
  isRecord(field) &&
  field.type === "string" &&
  COMPANION_SAYS.includes(text(field.description) ?? "");

/**
 * OpenCode's question form, read; undefined for any other form, which the generic card shows.
 * Only a form with at least one choice is OpenCode's.
 */
export function openCodeQuestions(request: unknown): QuestionForm | undefined {
  if (!isRecord(request) || request.mode !== "form") return undefined;
  const schema = request.requestedSchema;
  if (!isRecord(schema) || !isRecord(schema.properties)) return undefined;
  const properties = schema.properties;
  const questions: (FormQuestion & { readonly companion: boolean })[] = [];
  let withChoices = 0;
  for (const [id, field] of Object.entries(properties)) {
    if (!QUESTION_ID.test(id)) {
      const owner = id.endsWith(COMPANION) ? id.slice(0, -COMPANION.length) : undefined;
      if (owner === undefined || !QUESTION_ID.test(owner) || !Object.hasOwn(properties, owner))
        return undefined;
      continue;
    }
    const companion = Object.hasOwn(properties, `${id}${COMPANION}`);
    if (companion && !isCompanion(properties[`${id}${COMPANION}`])) return undefined;
    const read = question(field);
    if (read === undefined) return undefined;
    const options = read.choices ?? [];
    if (options.length > 0) withChoices += 1;
    questions.push({
      id,
      prompt: read.prompt,
      options,
      freeText: companion || options.length === 0,
      companion,
    });
  }
  if (withChoices === 0) return undefined;
  return {
    questions,
    content(answers: readonly RequestAnswer[]): Record<string, string> {
      const content: Record<string, string> = {};
      for (const [index, asked] of questions.entries()) {
        const answer = answers[index];
        if (answer === undefined) continue;
        if ("optionId" in answer) content[asked.id] = answer.optionId;
        // The person's own words go to the companion, or to a question with no choices.
        else content[asked.companion ? `${asked.id}${COMPANION}` : asked.id] = answer.text;
      }
      return content;
    },
  };
}

/** The variable OpenCode reads a configuration from, merged over the person's own files. */
export const OPENCODE_BINDING_VARIABLE = "OPENCODE_CONFIG_CONTENT";

/**
 * OpenCode's own agents that run as primary ones. Its subagents are left out of the `mode` table,
 * as OpenCode makes every agent named there a primary one.
 */
export const OPENCODE_PRIMARY_AGENTS: readonly string[] = [
  "build",
  "plan",
  "compaction",
  "title",
  "summary",
];

/** OpenCode's own agents, each of which can name a model of its own. */
export const OPENCODE_AGENTS: readonly string[] = [
  "build",
  "plan",
  "general",
  "explore",
  "compaction",
  "title",
  "summary",
];

/** Those a person's own chat can run on. */
const OPENCODE_CHAT_AGENTS: readonly string[] = ["build", "plan"];
/** Those that only write a chat's title or sum it up. */
const OPENCODE_SILENT_AGENTS: readonly string[] = ["compaction", "title", "summary"];

/**
 * The agent a bot that asks first runs as: one the binding makes itself, by the bot's rules in the
 * bot's order, whatever agents the person set up.
 */
export const OPENCODE_ASKING_AGENT = "clawtrate-asks-first";
/** The agents that have rules of the binding's for such a bot. */
const OPENCODE_HELD_AGENTS = [
  OPENCODE_ASKING_AGENT,
  ...OPENCODE_AGENTS.filter((name) => !OPENCODE_CHAT_AGENTS.includes(name)),
];

/**
 * Every model call of this OpenCode process on `model` ("provider/model"): the main and the small
 * model, each of its own agents, only that provider, and only that model of it, so an agent of the
 * person's that names another model finds none. Nothing in the person's files changes.
 *
 * For a bot that asks first only its own agent has its rules, with `theirs`, what the person
 * forbids, behind them: the person's own agents and the rules for every agent stay as they are, so
 * OpenCode still says what those are. What it runs for itself beside a chat has no tools.
 */
export function openCodeBinding(
  model: string,
  permissionMode?: PermissionMode,
  engineAsks: readonly string[] = [],
  theirs: readonly OpenCodeRule[] = [],
): Record<string, string> | undefined {
  // OpenCode reads `{env:…}` and `{file:…}` in its configuration, this one included: an id is
  // untrusted text, and one with a brace (or a character that is not one line) is not bound.
  if (/[{}]/u.test(model) || NOT_ONE_LINE.test(model)) return undefined;
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return undefined;
  const provider = model.slice(0, slash);
  const offered = permissionMode === undefined ? undefined : OPENCODE_PERMISSIONS[permissionMode];
  if (permissionMode !== undefined && offered === undefined) return undefined;
  // The engine asks about these tools of its own itself, as the call comes to it: each by its whole
  // name, so another server's tool whose name begins the same way still asks. The server under the
  // engine's name is always the engine's: as a session opens, OpenCode puts the one it is given in
  // place of any it has by that name, and when it can't reach it, it has no tools of that name.
  const own = engineAsks.map((tool) => [`${TOOL_SERVER_NAME}_${tool}`, "allow"]);
  const asks = permissionMode === "ask";
  const ours: OpenCodeRules | undefined = offered && { ...offered, ...Object.fromEntries(own) };
  const permission = ours && withTheirNo(ours, theirs, isEngineTool);
  const all = { model, ...(permission === undefined ? {} : { permission }) };
  const heldOf = (name: string) =>
    !asks
      ? all
      : OPENCODE_CHAT_AGENTS.includes(name)
        ? { model }
        : OPENCODE_SILENT_AGENTS.includes(name)
          ? { model, permission: { "*": "deny" } }
          : all;
  const agent: Record<string, object> = Object.fromEntries(
    OPENCODE_AGENTS.map((name) => [name, heldOf(name)]),
  );
  if (asks) agent[OPENCODE_ASKING_AGENT] = { ...all, mode: "primary" };
  // OpenCode merges an older `mode` table into its agents after this binding: its own primary
  // agents are named there too, so a person's `mode` entry for one of them keeps the model.
  const mode = Object.fromEntries(OPENCODE_PRIMARY_AGENTS.map((name) => [name, heldOf(name)]));
  const binding = {
    model,
    small_model: model,
    share: "disabled",
    enabled_providers: [provider],
    provider: { [provider]: { whitelist: [model.slice(slash + 1)] } },
    ...(asks || permission === undefined ? {} : { permission }),
    agent,
    mode,
  };
  return {
    [OPENCODE_BINDING_VARIABLE]: inert(binding),
    // Nothing in the folder it works in is read as its setup: not its settings, agents, commands
    // or plugins, which could undo the binding or what it asks.
    [OPENCODE_NO_FOLDER_SETUP]: "1",
  };
}

/** The binding as text in which OpenCode finds nothing to fill in, whatever a person's rule says. */
function inert(binding: object): string {
  const braces = (value: unknown): unknown =>
    typeof value === "string"
      ? value.replaceAll("{", BRACE)
      : isRecord(value)
        ? Object.fromEntries(
            Object.entries(value).map(([key, each]) => [key.replaceAll("{", BRACE), braces(each)]),
          )
        : Array.isArray(value)
          ? value.map(braces)
          : value;
  return JSON.stringify(braces(binding)).replaceAll(BRACE, "\\u007b");
}
/** Stands for a brace until the text around it is written. */
const BRACE = "\u{e000}";

/** A folder with its links resolved, as OpenCode keeps a conversation's; as it is when it is gone. */
function realFolder(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Whether OpenCode's name for a tool is one of the engine's own server. */
const isEngineTool = (name: string) => name.startsWith(`${TOOL_SERVER_NAME}_`);

/**
 * `/agent`, the conversation and `/config`, read: whether the agent a bot that asks first runs as
 * has the binding's rules, all of them, in their order and with none after them but what OpenCode
 * adds itself: that it may reach the files it cuts long output into. A conversation's own rules
 * count after its agent's, so it has none, and it is of the folder that was asked about: a newer
 * OpenCode works on it in the folder it began in, whichever it is opened for. OpenCode reads the
 * person's settings once a start: when they forbid something else than the binding was made with,
 * `theirs`, what they forbid. Undefined when an answer isn't what was asked.
 */
export function openCodeRulesInForce(
  [answer, conversation, config]: readonly unknown[],
  { cwd, env }: Pick<ProgramLaunch, "cwd" | "env">,
  theirs: readonly OpenCodeRule[] = [],
): boolean | { readonly theirs: readonly OpenCodeRule[] } | undefined {
  if (!Array.isArray(answer) || !isRecord(conversation) || !text(conversation.id)) return undefined;
  if (!isRecord(config) || !isRecord(config.agent)) return undefined;
  const chats = chatAgents(answer, OPENCODE_HELD_AGENTS, config.default_agent);
  const homes = [env.HOME ?? "", homedir()];
  const now = theirNo(config, answer, chats, homes);
  if (now === undefined) return undefined;
  if (JSON.stringify(now) !== JSON.stringify(theirs)) return { theirs: now };
  if (realFolder(text(conversation.directory) ?? "") !== realFolder(cwd)) return false;
  const more = conversation.permission ?? [];
  if (!Array.isArray(more) || more.length > 0) return false;
  const { agent } = JSON.parse(env[OPENCODE_BINDING_VARIABLE] ?? "{}") as {
    agent?: Record<string, { permission?: OpenCodeRules }>;
  };
  const given = agent?.[OPENCODE_ASKING_AGENT]?.permission;
  const own = answer.find((each) => isRecord(each) && each.name === OPENCODE_ASKING_AGENT);
  const rules: unknown = isRecord(own) ? own.permission : undefined;
  if (given === undefined || !Array.isArray(rules) || !rules.every(isRecord)) return false;
  const last = rules.findLastIndex(
    ({ permission, action }) => permission !== "external_directory" || action !== "allow",
  );
  return endsWith(rules.slice(0, last + 1), given, homes);
}

/** The variable that keeps OpenCode from sharing a chat, whatever else says to. */
export const OPENCODE_NO_SHARING = "OPENCODE_DISABLE_SHARE";

/** The variable that keeps OpenCode from reading any setup from the folder it works in. */
export const OPENCODE_NO_FOLDER_SETUP = "OPENCODE_DISABLE_PROJECT_CONFIG";

/**
 * The tools that change something, or reach out, each named so that a person's own rule for it
 * is replaced, never kept beside the bot's.
 */
const OPENCODE_ACTING_TOOLS = [
  "bash",
  "edit",
  "write",
  "patch",
  "multiedit",
  "webfetch",
  "websearch",
  "codesearch",
  "task",
  "lsp",
] as const;

/**
 * What OpenCode asks, for each mode it is given. Its rules are read in order and the last that
 * matches decides. `ask`: everything asks but reading and its own lists, as the engine's asks-first
 * mode says, and a file that keeps secrets by its name, as OpenCode itself has it; the bot has no
 * helpers. `full-access`: nothing asks.
 */
export const OPENCODE_PERMISSIONS: Partial<Record<PermissionMode, OpenCodeRules>> = {
  ask: {
    "*": "ask",
    ...Object.fromEntries(OPENCODE_ACTING_TOOLS.map((tool) => [tool, "ask"])),
    // OpenCode says nothing over ACP of a question a helper asks, so the bot does the work itself.
    task: "deny",
    // It stays the agent it is for the whole of its work.
    plan_enter: "deny",
    plan_exit: "deny",
    read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
    glob: "allow",
    grep: "allow",
    list: "allow",
    skill: "allow",
    todoread: "allow",
    todowrite: "allow",
    question: "allow",
    external_directory: "allow",
    // The engine's own tools that reach only the person or the bot itself, as OpenCode names a
    // tool server's tools; any other of its tools asks.
    ...Object.fromEntries([...OWN_TOOLS].map((tool) => [`${TOOL_SERVER_NAME}_${tool}`, "allow"])),
    // The engine asks once itself before the first use of the computer (`runsWithNoCard`).
    [`${TOOL_SERVER_NAME}_computer`]: "allow",
  },
  "full-access": {
    "*": "allow",
    ...Object.fromEntries(OPENCODE_ACTING_TOOLS.map((tool) => [tool, "allow"])),
  },
};

/** A variable by its name: exactly on POSIX, where names are case-sensitive; any case on Windows. */
const variable = (env: Readonly<Record<string, string>>, name: string, windows: boolean) =>
  Object.entries(env).find(([key]) =>
    windows ? key.toUpperCase() === name.toUpperCase() : key === name,
  )?.[1];

/**
 * OpenCode reads an administrator's setup after the binding, which can change where a call goes:
 * the first such file there is, by its path alone. Its folder is the one OpenCode names for this
 * system, or the one its variable names.
 */
export function openCodeOverride(
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
  user: () => string = () => userInfo().username,
): string | undefined {
  const windows = host.platform === "win32";
  const join = windows ? win32.join : posix.join;
  const test = variable(env, "OPENCODE_TEST_MANAGED_CONFIG_DIR", windows);
  // A folder named relative to wherever the program runs can't be checked from here: refused.
  if (test !== undefined && !(windows ? win32.isAbsolute(test) : posix.isAbsolute(test)))
    return test;
  const folder =
    test ??
    (windows
      ? join(variable(env, "ProgramData", windows) ?? "C:\\ProgramData", "opencode")
      : host.platform === "darwin"
        ? "/Library/Application Support/opencode"
        : "/etc/opencode");
  const files = [join(folder, "opencode.json"), join(folder, "opencode.jsonc")];
  if (host.platform === "darwin") {
    const plist = "ai.opencode.managed.plist";
    let name: string | undefined;
    try {
      name = user();
    } catch {
      name = undefined;
    }
    if (name) files.push(join("/Library/Managed Preferences", name, plist));
    files.push(join("/Library/Managed Preferences", plist));
  }
  return files.find((file) => host.exists(file));
}

/** The most lines of `opencode models` read; a list past it is cut there. */
const MODEL_LINES_MAX = 500;

/**
 * `opencode models`, read: one model a line, as "provider/model". Every line must be one, and
 * only a model the binding can hold OpenCode to is kept; none is OpenCode's own default, which a
 * bot never runs on unchosen. Undefined when a line is anything else.
 */
export function openCodeModels(stdout: string): readonly AgentModel[] | undefined {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const models: AgentModel[] = [];
  const seen = new Set<string>();
  for (const id of lines.slice(0, MODEL_LINES_MAX)) {
    if (!/^[^\s/]+\/\S+$/u.test(id)) return undefined;
    if (openCodeBinding(id) === undefined || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: id, isDefault: false, efforts: [], fast: false });
  }
  return models;
}

/** OpenCode's own provider, the one that has its free models. */
const OWN_PROVIDER = "opencode";

/**
 * `opencode models opencode --verbose`, read: which of OpenCode's own models cost nothing. Each
 * model is its id on a line, then what OpenCode knows of it as JSON over the lines after it; only
 * its prices for input and output are taken, undefined where they can't be read. Output that is cut
 * short names none. OpenCode itself offers its models with no price to a
 * person who isn't signed in. Another provider's prices say nothing: a local model has none, and
 * one on a ChatGPT plan is given as 0.
 */
export function openCodeFree(stdout: string): ReadonlyMap<string, boolean | undefined> {
  const free = new Map<string, boolean | undefined>();
  const lines = stdout.split(/\r?\n/u);
  for (const [at, id] of lines.entries()) {
    if (!id.startsWith(`${OWN_PROVIDER}/`) || lines[at + 1] !== "{") continue;
    const end = lines.indexOf("}", at);
    if (end < 0) return new Map();
    free.set(id, undefined);
    let told: unknown;
    try {
      told = JSON.parse(lines.slice(at + 1, end + 1).join("\n"));
    } catch {
      continue;
    }
    const cost = isRecord(told) && isRecord(told.cost) ? told.cost : {};
    if (typeof cost.input === "number" && typeof cost.output === "number")
      free.set(id, cost.input === 0 && cost.output === 0);
  }
  return free;
}

/** Shells OpenCode runs no command in. */
const NO_COMMANDS_IN = ["fish", "nu"];

/** The shell OpenCode runs a bot's commands in: the person's own, or the system's. */
function commandShell(env: Readonly<Record<string, string>>, host: LaunchHost): string {
  const { SHELL: own } = env;
  if (own && posix.isAbsolute(own) && !NO_COMMANDS_IN.includes(posix.basename(own).toLowerCase()))
    if (host.exists(own)) return own;
  if (host.platform === "darwin") return "/bin/zsh";
  const folders = pathOf(env).split(":").filter(posix.isAbsolute);
  return folders.map((each) => posix.join(each, "bash")).find(host.exists) ?? "/bin/sh";
}

/** npm's variable for the check of what it installs. */
const NPM_AUDIT = "npm_config_audit";

/**
 * The shell of a bot whose commands can ask first: `commandShell`, without what only OpenCode's
 * start is given.
 * It keeps that shell's name, by which OpenCode tells the bot how to write a command.
 */
const openCodeShell: NonNullable<AcpAgent["ownFile"]> = ({ env, permissionMode }, host) => {
  if (permissionMode === "full-access" || host.platform === "win32") return undefined;
  const shell = commandShell(env, host);
  const audit = setsForNpm(env, NPM_AUDIT) ? "" : ` ${NPM_AUDIT}`;
  const words = [
    "#!/bin/sh",
    `unset OPENCODE_SERVER_USERNAME OPENCODE_SERVER_PASSWORD${audit}`,
    `exec '${shell.replaceAll("'", "'\\''")}' "$@"`,
  ];
  return { name: posix.basename(shell), words: `${words.join("\n")}\n` };
};

/** The binding `env` holds, with `shell` as the one commands run in. */
function withShell(
  env: Readonly<Record<string, string>>,
  shell: string | undefined,
): Record<string, string> {
  const binding = env[OPENCODE_BINDING_VARIABLE];
  if (binding === undefined || shell === undefined) return {};
  return { [OPENCODE_BINDING_VARIABLE]: JSON.stringify({ ...JSON.parse(binding), shell }) };
}

/** What one start of OpenCode is given of its own. */
const openCodeStart: NonNullable<AcpAgent["ownStart"]> = ({
  access: { port, password },
  env,
  file,
}) => ({
  // Each value is a word of its own, which every version reads the same way.
  args: [
    "--hostname",
    LOCAL_HOST,
    "--no-mdns",
    ...(port === undefined ? [] : ["--port", String(port)]),
  ],
  env: {
    ...withShell(env, file),
    ...(password === undefined
      ? {}
      : { OPENCODE_SERVER_USERNAME: LOCAL_USER, OPENCODE_SERVER_PASSWORD: password }),
  },
});

/** A wait shorter than this is no time to tell a person: OpenCode goes on by itself. */
const SHORT_WAIT_MS = 60_000;
/** The longest OpenCode waits; a time past it is none. */
const LONGEST_WAIT_MS = 2 ** 31;
/** From this try on, a limit OpenCode was given no time for stands. */
const TRIES_WITH_NO_TIME = 3;

/**
 * `/session/status`, read: each conversation in the folder by its id, with what it is doing.
 * OpenCode's free models are used up when the conversation `id` is there and it, or one it
 * started, waits to try again for that very reason. Any other wait is an ordinary one. `next` is
 * when it would try again: the reset, or, when it was given none, its own short waits.
 */
export function openCodeFreeLimit(answer: unknown, id: string, now: number): FreeLimit | undefined {
  if (!isRecord(answer) || !Object.hasOwn(answer, id)) return undefined;
  for (const status of Object.values(answer)) {
    if (!isRecord(status) || status.type !== "retry") continue;
    if (!isRecord(status.action) || status.action.reason !== "free_tier_limit") continue;
    const { next, attempt } = status;
    const wait = typeof next === "number" ? next - now : 0;
    if (wait > LONGEST_WAIT_MS) return {};
    if (wait >= SHORT_WAIT_MS) return { until: now + wait };
    if (typeof attempt === "number" && attempt >= TRIES_WITH_NO_TIME) return {};
  }
  return undefined;
}

/** A terminal's escape sequence, taken out whole. */
// eslint-disable-next-line no-control-regex
const ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

/**
 * `opencode auth list`, read: whether it lists any provider, a credential it keeps or one its
 * environment gives, each a line marked `●`. Only those marks are counted; nothing of a line is
 * kept. Undefined when the output isn't that list: no credentials heading, or no count of them.
 */
export function openCodeSignedIn(stdout: string): boolean | undefined {
  const lines = stdout
    .replace(ESCAPE, "")
    .split(/\r?\n/u)
    .map((line) => line.trim());
  const heading = lines.some((line) => /^\S+\s+Credentials(\s|$)/u.test(line));
  const counted = lines.some((line) => /^\S+\s+\d+ credentials?$/u.test(line));
  if (!heading || !counted) return undefined;
  return lines.some((line) => line.startsWith("●"));
}

export const OPENCODE: AcpAgent = {
  kind: "opencode",
  name: "OpenCode",
  program: "opencode",
  args: ["acp"],
  // On its first start OpenCode installs a package of its own, and npm's check of it can keep
  // OpenCode from answering for minutes.
  npmSettings: { [NPM_AUDIT]: "false" },
  // No chat is put on a page of OpenCode's, also when the person's own OpenCode shares every chat.
  // The binding says so too, for a version from before the variable (1.1.26).
  everyStart: { [OPENCODE_NO_SHARING]: "1" },
  canResumeAfterRestart: true,
  // The binding and everything else here were proven on OpenCode 1.x; 2.x shares its name.
  majors: [TRIED.opencode],
  bind: openCodeBinding,
  permissionModes: ["ask", "full-access"],
  sessionModes: { ask: OPENCODE_ASKING_AGENT },
  asksWithout: ["helpers"],
  rulesInForce: {
    paths: (cwd, id) =>
      ["/agent", `/session/${encodeURIComponent(id)}`, "/config"].map(
        (path) => `${path}?directory=${encodeURIComponent(cwd)}`,
      ),
    read: openCodeRulesInForce,
  },
  // Its "Always allow" answers later asks until OpenCode ends, and nobody could see or end that
  // here: only the one-time choices are offered.
  permissionKinds: ["allow_once", "reject_once"],
  bindingOverride: openCodeOverride,
  questionForm: openCodeQuestions,
  freeLimit: {
    of: (model) => model.startsWith(`${OWN_PROVIDER}/`),
    path: (cwd) => `/session/status?directory=${encodeURIComponent(cwd)}`,
    read: openCodeFreeLimit,
  },
  ownCommands: "words",
  ownStart: openCodeStart,
  from: { runs: "1.0.216", asks: "1.14.34" },
  ownFile: openCodeShell,
  waitsForAnswer: true,
  signInList: { args: ["auth", "list"], read: openCodeSignedIn },
  modelList: {
    args: ["models"],
    read: openCodeModels,
    free: {
      of: (id) => id.startsWith(`${OWN_PROVIDER}/`),
      args: ["models", OWN_PROVIDER, "--verbose"],
      read: openCodeFree,
    },
  },
  // Only an id of OpenCode's own shape, as one argument; never anything that reads as an option.
  removeConversation: (id) =>
    /^ses_[A-Za-z0-9]+$/u.test(id) ? ["session", "delete", id] : undefined,
};
