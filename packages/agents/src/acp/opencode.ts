// OpenCode through ACP: `opencode acp`, and how it asks its questions.
//
// OpenCode asks with a form whose questions are fields `q0`, `q1`, …, each a string with a title
// and, for a choice, `oneOf` entries; a `qN_custom` field beside one takes the person's own words.
// The reading is written from T3 Code's (packages/provider-acp-registry/src/server/opencodeAcp.ts,
// commit c1c461d0, MIT): the same form it recognises, and the same content it sends back.

import { userInfo } from "node:os";
import { posix, win32 } from "node:path";
import type { AgentModel, RequestAnswer, RequestOption } from "../adapter.ts";
import type { LaunchHost } from "../codex/launch.ts";
import { cleanText, NOT_ONE_LINE } from "../text.ts";
import { ASK_LABEL_MAX_CHARS, type FormQuestion, type QuestionForm } from "./asks.ts";
import type { AcpAgent } from "./launch.ts";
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
export function openCodeBinding(model: string): Record<string, string> | undefined {
  // OpenCode reads `{env:…}` and `{file:…}` in its configuration, this one included: an id is
  // untrusted text, and one with a brace (or a character that is not one line) is not bound.
  if (/[{}]/u.test(model) || NOT_ONE_LINE.test(model)) return undefined;
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return undefined;
  const provider = model.slice(0, slash);
  const agent = Object.fromEntries(OPENCODE_AGENTS.map((name) => [name, { model }]));
  // OpenCode merges an older `mode` table into its agents after this binding: its own primary
  // agents are named there too, so a person's `mode` entry for one of them keeps the model.
  const mode = Object.fromEntries(OPENCODE_PRIMARY_AGENTS.map((name) => [name, { model }]));
  const binding = {
    model,
    small_model: model,
    enabled_providers: [provider],
    provider: { [provider]: { whitelist: [model.slice(slash + 1)] } },
    agent,
    mode,
  };
  return { [OPENCODE_BINDING_VARIABLE]: JSON.stringify(binding) };
}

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

export const OPENCODE: AcpAgent = {
  kind: "opencode",
  name: "OpenCode",
  program: "opencode",
  args: ["acp"],
  canResumeAfterRestart: true,
  // The binding and everything else here were proven on OpenCode 1.x; 2.x shares its name.
  majors: [1],
  bind: openCodeBinding,
  bindingOverride: openCodeOverride,
  questionForm: openCodeQuestions,
  modelList: { args: ["models"], read: openCodeModels },
};
