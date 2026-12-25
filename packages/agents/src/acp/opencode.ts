// OpenCode through ACP: `opencode acp`, and how it asks its questions.
//
// OpenCode asks with a form whose questions are fields `q0`, `q1`, …, each a string with a title
// and, for a choice, `oneOf` entries; a `qN_custom` field beside one takes the person's own words.
// The reading is written from T3 Code's (packages/provider-acp-registry/src/server/opencodeAcp.ts,
// commit c1c461d0, MIT): the same form it recognises, and the same content it sends back.

import { userInfo } from "node:os";
import { posix, win32 } from "node:path";
import type { AgentModel, PermissionMode, RequestAnswer, RequestOption } from "../adapter.ts";
import type { LaunchHost } from "../codex/launch.ts";
import { OWN_TOOLS, TOOL_SERVER_NAME } from "../engine-tools.ts";
import { pathOf } from "../find.ts";
import { cleanText, NOT_ONE_LINE } from "../text.ts";
import { TRIED } from "../tried.ts";
import { ASK_LABEL_MAX_CHARS, type FormQuestion, type QuestionForm } from "./asks.ts";
import { setsForNpm, type AcpAgent, type FreeLimit } from "./launch.ts";
import { LOCAL_HOST, LOCAL_USER } from "./local-access.ts";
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

/**
 * Every model call of this OpenCode process on `model` ("provider/model"): the main and the small
 * model, each of its own agents, only that provider, and only that model of it, so an agent of the
 * person's that names another model finds none. Nothing in the person's files changes.
 */
export function openCodeBinding(
  model: string,
  permissionMode?: PermissionMode,
  engineAsks: readonly string[] = [],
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
  const permission = offered && { ...offered, ...Object.fromEntries(own) };
  const held = { model, ...(permission === undefined ? {} : { permission }) };
  const agent = Object.fromEntries(OPENCODE_AGENTS.map((name) => [name, held]));
  // OpenCode merges an older `mode` table into its agents after this binding: its own primary
  // agents are named there too, so a person's `mode` entry for one of them keeps the model.
  const mode = Object.fromEntries(OPENCODE_PRIMARY_AGENTS.map((name) => [name, held]));
  const binding = {
    model,
    small_model: model,
    enabled_providers: [provider],
    provider: { [provider]: { whitelist: [model.slice(slash + 1)] } },
    ...(permission === undefined ? {} : { permission }),
    agent,
    mode,
  };
  return {
    [OPENCODE_BINDING_VARIABLE]: JSON.stringify(binding),
    // Nothing in the folder it works in is read as its setup: not its settings, agents, commands
    // or plugins, which could undo the binding or what it asks.
    [OPENCODE_NO_FOLDER_SETUP]: "1",
  };
}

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
 * mode says. `full-access`: nothing asks.
 */
export const OPENCODE_PERMISSIONS: Partial<Record<PermissionMode, Record<string, string>>> = {
  ask: {
    "*": "ask",
    ...Object.fromEntries(OPENCODE_ACTING_TOOLS.map((tool) => [tool, "ask"])),
    read: "allow",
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
  canResumeAfterRestart: true,
  // The binding and everything else here were proven on OpenCode 1.x; 2.x shares its name.
  majors: [TRIED.opencode],
  bind: openCodeBinding,
  permissionModes: ["ask", "full-access"],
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
