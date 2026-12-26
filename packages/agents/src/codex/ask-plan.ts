// What Codex is started with for a bot that asks before changes: hooks of Clawtrate's before each
// command and each tool of a tool server, which Codex runs only once they are trusted by their own
// fingerprint, and the settings that let a tool run without a question, set to ask. Codex is asked
// for all of that, and started again when it differs from its start's.

import { RulesNotTakenError } from "../find.ts";
import { HOOK_SERVER_NAME, HOOK_SERVER_TOKEN_VARIABLE } from "./hook-server.ts";

/** The oldest Codex a bot that asks before changes runs on. */
export const CODEX_ASKS_FROM = "0.173.0";

/** The tool the hook before a command calls. */
export const HOLD_COMMAND = "hold_command";
/** The one the hook before a tool of a tool server calls. */
export const CHECK_TOOL = "check_tool";
/** The one the hook on a question of Codex's calls. */
export const ASK_FIRST = "ask_first";

/** How long a hook may wait for its answer, in seconds: one can wait for a person. */
const HOOK_TIMEOUT_S = 86_400;

/** A table of Codex's settings, as its files have it. */
export type Table = Readonly<Record<string, unknown>>;

export interface AskPlan {
  /** Our hooks' fingerprints, by the key Codex gives each. */
  readonly trusted: Readonly<Record<string, string>>;
  /** The person's hooks to leave off, where their settings have all hooks off. */
  readonly off: readonly string[];
  /** Codex's features set for this start. */
  readonly features: Readonly<Record<string, boolean>>;
  /** The person has a hook before a tool too: Codex says on its error output when each ends. */
  readonly traces: boolean;
  /** The person has a hook that answers Codex's questions: one of ours answers beside it. */
  readonly answers: boolean;
  /** What their settings let run without a question, by table, set to ask. */
  readonly back: Table;
}

export const FIRST_PLAN: AskPlan = {
  ...{ trusted: {}, off: [], features: {}, traces: false },
  ...{ answers: false, back: {} },
};

export const samePlan = (a: AskPlan, b: AskPlan): boolean =>
  JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const ordered = ({ trusted, off, features, traces, answers, back }: AskPlan) => [
  Object.entries(trusted).sort(),
  [...off].sort(),
  Object.entries(features).sort(),
  ...[traces, answers, back],
];

/** Codex, as it was started, needs another start before the bot can ask: with `plan`. */
export class AskPlanError extends Error {
  override readonly name = "AskPlanError";
  readonly plan: AskPlan;
  constructor(plan: AskPlan) {
    super("Codex has to be started again to ask in Clawtrate");
    this.plan = plan;
  }
}

/** Codex didn't take our hooks. */
export const hooksNotTaken = (): RulesNotTakenError =>
  new RulesNotTakenError(
    "rulesNotTaken",
    "Codex didn't take the rules for Ask before changes, so nothing was sent. Its hooks may be switched off.",
  );
/** A setting stronger than ours lets a tool run without a question. */
export const allowedAbove = (): RulesNotTakenError =>
  new RulesNotTakenError(
    "rulesOverruled",
    "An administrator's settings let Codex use a tool without asking, so Ask before changes doesn't work here.",
  );

/** A value as Codex's `-c` settings take it: TOML, whose strings a JSON string is one of. */
const toml = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(toml).join(",")}]`
    : typeof value === "object" && value !== null
      ? `{${Object.entries(value)
          .map(([key, each]) => `${JSON.stringify(key)}=${toml(each)}`)
          .join(",")}}`
      : JSON.stringify(value);

const callOf = (tool: string, input: Record<string, string>) => ({
  type: "mcp_tool",
  server: HOOK_SERVER_NAME,
  tool,
  input,
  timeout: HOOK_TIMEOUT_S,
  onFailure: "block",
});

const BEFORE_A_COMMAND = {
  matcher: "^Bash$",
  hooks: [
    callOf(HOLD_COMMAND, {
      call: "${tool_use_id}",
      turn: "${turn_id}",
      cwd: "${cwd}",
      command: "${tool_input.command}",
    }),
  ],
};

const BEFORE_A_TOOL = {
  matcher: "^mcp__",
  hooks: [
    callOf(CHECK_TOOL, {
      call: "${tool_use_id}",
      turn: "${turn_id}",
      name: "${tool_name}",
      input: "${tool_input}",
    }),
  ],
};
const ON_A_QUESTION = {
  hooks: [
    callOf(ASK_FIRST, {
      turn: "${turn_id}",
      cwd: "${cwd}",
      name: "${tool_name}",
      input: "${tool_input}",
    }),
  ],
};

/** The settings for a start of `plan`, its hooks answered from the server at `url`. */
export function askSettings(plan: AskPlan, url: string): string[] {
  const state = {
    ...Object.fromEntries(plan.off.map((key) => [key, { enabled: false }])),
    ...Object.fromEntries(
      Object.entries(plan.trusted).map(([key, hash]) => [key, { trusted_hash: hash }]),
    ),
  };
  return [
    // Each as one table, which adds to theirs: a name in it can hold a dot.
    ...Object.entries(plan.back).map(([name, table]) => `${name}=${toml(table)}`),
    `mcp_servers.${HOOK_SERVER_NAME}.url=${toml(url)}`,
    `mcp_servers.${HOOK_SERVER_NAME}.bearer_token_env_var=${toml(HOOK_SERVER_TOKEN_VARIABLE)}`,
    `mcp_servers.${HOOK_SERVER_NAME}.enabled=true`,
    `mcp_servers.${HOOK_SERVER_NAME}.tool_timeout_sec=${HOOK_TIMEOUT_S}`,
    // As the engine's own token (`codexLaunch`): the commands the agent runs don't get it.
    `shell_environment_policy.set.${HOOK_SERVER_TOKEN_VARIABLE}=""`,
    ...Object.entries(plan.features).map(([name, on]) => `features.${name}=${on}`),
    `hooks.PreToolUse=${toml([BEFORE_A_COMMAND, BEFORE_A_TOOL])}`,
    ...(plan.answers ? [`hooks.PermissionRequest=${toml([ON_A_QUESTION])}`] : []),
    ...(Object.keys(state).length === 0 ? [] : [`hooks.state=${toml(state)}`]),
  ].flatMap((setting) => ["-c", setting]);
}

/** A hook as `hooks/list` names it. */
export interface ListedHook {
  readonly key: string;
  readonly eventName: string;
  readonly handlerType: string;
  readonly server?: string;
  readonly tool?: string;
  readonly async?: boolean;
  readonly source: string;
  readonly enabled: boolean;
  readonly isManaged: boolean;
  readonly currentHash: string;
  readonly trustStatus: string;
}

/** Codex's settings by the file or place each part comes from, the strongest first. */
export interface ConfigLayers {
  readonly layers?:
    | readonly {
        readonly name?: { readonly type?: string };
        readonly config?: unknown;
        readonly disabledReason?: string | null;
      }[]
    | null;
}

const isOurs = (hook: ListedHook) =>
  hook.source === "sessionFlags" &&
  hook.handlerType === "mcpTool" &&
  hook.server === HOOK_SERVER_NAME;
const runs = (hook: ListedHook) =>
  hook.enabled && (hook.trustStatus === "trusted" || hook.trustStatus === "managed");

/**
 * Ways of running a command that weigh each program it starts by itself, so a line would not go by
 * one answer. Codex has let go of them; where the person's settings have one on, it is off here.
 */
const PER_PROGRAM = ["shell_zsh_fork", "unified_exec_zsh_fork"];
/** Codex asks before a bot types into a program that runs outside the sandbox. */
const ASKS_ABOUT_INPUT = "write_stdin_approval";

const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** `strong` laid over `weak`, table by table, as Codex lays one file over another. */
const over = (weak: unknown, strong: unknown): unknown =>
  isTable(weak) && isTable(strong)
    ? {
        ...weak,
        ...Object.fromEntries(
          Object.entries(strong).map(([name, value]) => [name, over(weak[name], value)]),
        ),
      }
    : strong;

type Layer = NonNullable<ConfigLayers["layers"]>[number];
const isOwn = ({ name }: Layer) => name?.type === "sessionFlags";
/** The settings of these layers as one. */
const merged = (settings: ConfigLayers, which: (layer: Layer) => boolean): Table =>
  (settings.layers ?? [])
    .filter((layer) => layer.disabledReason == null && which(layer))
    .reduceRight<Table>((under, { config }) => over(under, config ?? {}) as Table, {});

/** Where Codex's settings say how a tool is asked about: its servers', its apps', its plugins'. */
const TOOL_TABLES = ["mcp_servers", "apps", "plugins"];
const MODES = new Set(["default_tools_approval_mode", "approval_mode"]);

/** What in `table` lets a tool run without the person, set to ask them; undefined when nothing does. */
function setToAsk(table: Table): Table | undefined {
  const back = Object.entries(table).flatMap(([name, value]): [string, unknown][] => {
    if (isTable(value)) {
      const its = setToAsk(value);
      return its === undefined ? [] : [[name, its]];
    }
    if (MODES.has(name) && value === "approve") return [[name, "auto"]];
    return name === "approvals_reviewer" && value !== "user" ? [[name, "user"]] : [];
  });
  return back.length === 0 ? undefined : Object.fromEntries(back);
}
const toolTables = (settings: Table): Table =>
  Object.fromEntries(TOOL_TABLES.map((name) => [name, settings[name] ?? {}]));

/** Whether a tool is still let run without a question, with all of Codex's settings together. */
export const letsToolsRun = (settings: ConfigLayers): boolean =>
  setToAsk(toolTables(merged(settings, () => true))) !== undefined;

/** The person's own tool servers in Codex's settings, by name. */
export const serversIn = (settings: ConfigLayers): string[] => {
  const { mcp_servers: servers } = merged(settings, (layer) => !isOwn(layer));
  return isTable(servers) ? Object.keys(servers) : [];
};

/**
 * What Codex has to be started with, from what it says of its settings and hooks when started with
 * `now`. The same as `now` once all of it holds.
 */
export function nextPlan(
  now: AskPlan,
  settings: ConfigLayers,
  hooks: readonly ListedHook[],
): AskPlan {
  const theirs = merged(settings, (layer) => !isOwn(layer));
  const feature = (name: string): unknown =>
    isTable(theirs.features) ? theirs.features[name] : undefined;
  const hooksOff = feature("hooks") === false || feature("codex_hooks") === false;
  const own = hooks.filter(isOurs);
  const others = hooks.filter((hook) => !isOurs(hook));
  const off = hooksOff ? others.filter(({ isManaged }) => !isManaged).map(({ key }) => key) : [];
  /** Theirs that Codex waits for at `event`. */
  const waitedFor = (event: string) =>
    others.some(
      (hook) =>
        hook.eventName === event && hook.async !== true && !off.includes(hook.key) && runs(hook),
    );
  return {
    trusted:
      own.length > 0 && own.every(runs)
        ? now.trusted
        : Object.fromEntries(own.map(({ key, currentHash }) => [key, currentHash])),
    off,
    features: {
      ...(hooksOff && { hooks: true }),
      ...Object.fromEntries(
        PER_PROGRAM.filter((name) => feature(name) === true).map((name) => [name, false]),
      ),
      ...(feature(ASKS_ABOUT_INPUT) === false && { [ASKS_ABOUT_INPUT]: true }),
    },
    traces: waitedFor("preToolUse"),
    answers: waitedFor("permissionRequest"),
    back: setToAsk(toolTables(theirs)) ?? {},
  };
}

/** Whether each hook of ours that `plan` needs is there, on and trusted, and none it leaves off runs. */
export const holdsAsking = (plan: AskPlan, hooks: readonly ListedHook[]): boolean =>
  !hooks.some((hook) => plan.off.includes(hook.key) && runs(hook)) &&
  [HOLD_COMMAND, CHECK_TOOL, ...(plan.answers ? [ASK_FIRST] : [])].every((tool) =>
    hooks.some((hook) => isOurs(hook) && hook.tool === tool && runs(hook)),
  );
