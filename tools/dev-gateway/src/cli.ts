// Development gateway control.
//
//   pnpm dev-gateway start     a fresh, seeded gateway: stop the tool's own gateway,
//                              delete its state, create it again empty, configure,
//                              start the scripted model and the gateway, then seed
//                              the sample bots and conversations
//   pnpm dev-gateway up        the same as start
//   pnpm dev-gateway seed      seed the running gateway again (verifies what exists)
//   pnpm dev-gateway approve   approve pending Clawtrate pairing requests
//   pnpm dev-gateway status    show what is running
//   pnpm dev-gateway stop      stop the processes this tool started
//   pnpm dev-gateway reset     stop, then delete the instance's state folder
//   pnpm dev-gateway list      the instances this tool created on this machine
//   pnpm dev-gateway prune     remove named instances nothing is running on, on the
//                              whole machine (deliberate maintenance; no --instance)
//
// The instance commands take `--instance <name>` (or CLAWTRATE_DEV_INSTANCE). Without
// one it addresses the default instance: `openclaw --dev`, ~/.openclaw-dev,
// ports 19001 and 19091. A named instance is `openclaw --profile
// clawtrate-dev-<name>` in ~/.openclaw-clawtrate-dev-<name>, on free ports the
// tool chooses at start and records. See instance.ts.
//
// State is never reused: OpenClaw keeps credentials in SQLite stores that a
// clean profile also has, so only a folder created empty by this start is safe.

import { addScriptedRoutines } from "./routines.ts";
import { FILES_BOT, seedWorkspaceFiles } from "./seed-files.ts";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, networkInterfaces } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  activityRefusal,
  ForeignStateError,
  forgetStoppedProcess,
  inUseRefusal,
  markerProblems,
  newRunId,
  ownIdentity,
  ownership,
  prepareFreshState,
  processIdentity,
  processState,
  processVerdict,
  readMarker,
  readOnlyIdentity,
  readRunRecord,
  recordPending,
  recordProcess,
  runMatches,
  StateInUseError,
  validPid,
  type Identify,
  type ProcessState,
  type RunRecord,
  type SpawnedRole,
} from "./state-guard.ts";
import {
  nodeCommandRequest,
  nodeDeviceRequest,
  SCRIPTED_NODE_NAME,
  scriptedNodeArgs,
  scriptedNodeDir,
  scriptedNodeEnv,
} from "./scripted-node.ts";
import {
  AGENT_STAND_INS_DIR,
  CHECKOUT_DIR,
  GATEWAY_PORT,
  IOS_STREAM_HOLD_FILE,
  MODEL_ID,
  MODEL_REF,
  OpenclawRunner,
  PROVIDER_ID,
  PROVIDER_PORT,
  assertInstanceStateDir,
  devStateDir,
  gatedSpawn,
  instancePaths,
  mayTrustCheckName,
  parseJsonOutput,
  providerEnv,
  refuseWindows,
  standInsDir,
  type Gated,
  type InstancePaths,
  type RunResult,
} from "./env.ts";
import { DESKTOP_RECORD_FILE } from "./scripted-desktop.ts";
import {
  BROWSER_PORT_OFFSET,
  DESKTOP_PORT_OFFSET,
  PAGES_PORT_OFFSET,
  T3_CODE_PORT_OFFSET,
  PROVIDER_PORT_OFFSET,
  isNamedInstancePort,
  profileArgs,
  selectInstance,
} from "./instance.ts";
import {
  describeOutcome,
  INSTALLABLE,
  INSTALLED_GRANTS,
  installPlugin,
  packCarried,
  recordFile,
} from "./install-plugin.ts";
import { instanceLockPath, portLockPath, withLock } from "./lock.ts";
import {
  OPENCLAW_VERSION,
  openclawProgram,
  openclawReady,
  PINNED_DIR,
  setupOpenclaw,
} from "./pinned.ts";
import {
  isOpenclawVersion,
  OPENCLAW_VERSIONS,
  shapeOf,
  type OpenclawVersion,
  type Shape,
} from "./versions.ts";
import {
  choosePorts,
  listInstances,
  NOT_CHECKED,
  portOpen,
  type InstanceEntry,
  type InstancePorts,
} from "./registry.ts";
import { CODING_AGENT_SERVER } from "./coding-agent-mcp.ts";
import { T3_CODE_SERVER } from "./t3-code-mcp.ts";
import { CODING_AGENT_IDLE_MS, childrenReport, readProcessTable } from "./children.ts";
import { IMAGE_API_KEY, IMAGE_MODEL_REF, IMAGE_PROVIDER_ID } from "./scripted-images.ts";
import { contractProblems, matching, optional, type Contract } from "./contract.ts";
import { accountStoreProblems } from "./account-stores.ts";
import { orderNeedsStoppedGateway } from "../../../packages/core/src/accounts.ts";
import {
  ACCOUNT_PROVIDERS,
  accountProfiles,
  accountsConfig,
  authContract,
  modelsContract,
  saveAccountCommand,
  SCRIPTED_ACCOUNTS,
} from "./accounts.ts";
import {
  BOT_BROWSER_CHOICES,
  checkedCopy,
  copyPlugin,
  loadDevPlugin,
  pluginCopy,
  pluginEntry,
  pluginSelectionProblem,
  trustedCodeNotice,
  type BotBrowsers,
  type DevPlugin,
  type PluginRule,
} from "./dev-plugins.ts";
import {
  MAIN_TASK_QUIET_MS,
  NOTICED_MAIN_TASKS,
  SEED_ANSWER_MS,
  SEED_CAPS,
  SEED_SCOPES,
  examplesToSeed,
  offeredInAnswer,
  seedExampleExplained,
  seedExamples,
  settleTasks,
  type OfferedTools,
} from "./examples.ts";
import { OFFERED_TOOLS_PATH } from "./fake-provider.ts";
import {
  CLI_DEFAULT_MS,
  GIVE_UP_PAUSE_MS,
  OperatorSession,
  realClock,
  unsettledApproval,
  type Approval,
  type Clock,
} from "./operator.ts";
import type { PluginOutcome } from "../../../packages/core/src/plugin-install.ts";
import {
  MESSAGING_PAIR,
  messagingPartner,
  SEED_BOTS,
  SHELL_BOT,
  sessionKeyFor,
  type SeedBot,
  type SeedTask,
  type SeedTurn,
} from "./seed-data.ts";
import { spawn, spawnSync } from "node:child_process";

export type DevConnection = {
  url: string;
  token: string;
  instance?: string | null;
  runId?: string;
};

/**
 * One instance as a command sees it: its paths, its guarded runner, the home it
 * is under and the checkout it acts for. `identify` and `listening` are the
 * process and port probes, replaceable in tests.
 */
export type DevInstance = InstancePaths & {
  home: string;
  checkout: string;
  runner: OpenclawRunner;
  identify: Identify;
  listening: (port: number) => Promise<boolean>;
  /** How long a stopped process's port may stay open after its PID is gone (`portReleased`). */
  portReleaseMs: number;
  /** Spawns the scripted model (the gateway goes through the runner). */
  spawn: typeof spawn;
};

export function openInstance(
  name: string | null,
  options: {
    home?: string;
    runRoot?: string;
    runner?: OpenclawRunner;
    checkout?: string;
    identify?: Identify;
    listening?: (port: number) => Promise<boolean>;
    portReleaseMs?: number;
    spawn?: typeof spawn;
  } = {},
): DevInstance {
  const home = options.home ?? homedir();
  const paths = instancePaths(name, {
    home,
    ...(options.runRoot ? { runRoot: options.runRoot } : {}),
  });
  const checkout = options.checkout ?? CHECKOUT_DIR;
  const identify = options.identify ?? processIdentity;
  const runner =
    options.runner ??
    new OpenclawRunner({
      instance: name,
      stateDir: paths.stateDir,
      runFile: paths.runFile,
      checkout,
      identify,
    });
  return {
    ...paths,
    home,
    checkout,
    runner,
    identify,
    listening: options.listening ?? portOpen,
    portReleaseMs: options.portReleaseMs ?? PORT_RELEASE_MS,
    spawn: options.spawn ?? spawn,
  };
}

const DEFAULT_PORTS: InstancePorts = { gatewayPort: GATEWAY_PORT, providerPort: PROVIDER_PORT };

/** The display name of the client the seed plays the user with. */
const SEED_CLIENT = "Clawtrate seed";

const label = (inst: { name: string | null }) =>
  inst.name === null ? "the default instance" : `instance "${inst.name}"`;

/** The flag a printed command needs to address the same instance. */
const instanceFlag = (inst: { name: string | null }) =>
  inst.name === null ? "" : ` --instance ${inst.name}`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function assertInside(path: string, dir: string): void {
  const rel = relative(dir, path);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Error(`refusing to write outside ${dir}: ${path}`);
}

/** Write a file whole and rename it into place; a link at the path is replaced, not followed. */
function writeFileAtomic(path: string, contents: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, contents, { mode: 0o600 });
  renameSync(temp, path);
}

function writeState(inst: DevInstance, state: RunRecord): void {
  mkdirSync(inst.runDir, { recursive: true });
  writeFileAtomic(inst.runFile, `${JSON.stringify(state, null, 2)}\n`);
}

export function readDevConnection(path: string): DevConnection | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as DevConnection;
}

async function waitFor(label: string, check: () => Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** The stand-in coding agent, run by the gateway as a stdio MCP server. */
export const CODING_AGENT_SCRIPT = fileURLToPath(new URL("./coding-agent-mcp.ts", import.meta.url));
/** The stand-in for T3 Code's tool server (`--with-t3-code`), run the same way. */
export const T3_CODE_SCRIPT = fileURLToPath(new URL("./t3-code-mcp.ts", import.meta.url));

/**
 * Each bot's tool policy. Exec stays denied for every bot but the shell bot,
 * which asks a person about every command it has no approved rule for. Only
 * the messaging pair may message each other.
 */
function botEntries(stateDir: string, browserBots: readonly string[] | null, firstBot = false) {
  const entries: Record<
    string,
    {
      workspace: string;
      agentDir?: string;
      tools: Record<string, unknown>;
      subagents?: { allowAgents: string[] };
    }
  > = {};
  for (const bot of SEED_BOTS) {
    if (firstBot && bot.id !== "main") continue;
    const partner = messagingPartner(bot.id);
    entries[bot.id] = {
      ...(firstBot ? { agentDir: join(stateDir, "agents", "main", "agent") } : {}),
      // Where `agents add` used to put them: the built-in bot in workspace/, the others in workspaces/<id>.
      workspace:
        bot.id === "main" ? join(stateDir, "workspace") : join(stateDir, "workspaces", bot.id),
      tools: {
        ...(bot.id === SHELL_BOT ? { exec: { mode: "ask" } } : {}),
        agentToAgent: { send: partner ? [partner] : [] },
        // With browsers of their own, only those bots get the browser tool.
        ...(browserBots && !browserBots.includes(bot.id) ? { deny: ["browser"] } : {}),
      },
      // A task it starts may go under its partner too (`#hand-off-to-partner`).
      ...(partner ? { subagents: { allowAgents: [partner] } } : {}),
    };
  }
  return entries;
}

/** The browser profile of a bot with a browser of its own. */
export const botProfile = (botId: string) => `bot-${botId}`;

/** The ports of an instance's own browsers and scripted pages (instance.ts). */
export function browserPorts(ports: InstancePorts, bots: readonly string[]) {
  return {
    pagesPort: ports.providerPort + PAGES_PORT_OFFSET,
    defaultCdpPort: ports.gatewayPort + BROWSER_PORT_OFFSET,
    botCdpPorts: bots.map((_, i) => ports.gatewayPort + BROWSER_PORT_OFFSET + 1 + i),
  };
}

/** The port of T3 Code's HTTP stand-in on an instance started with `--with-t3-code-sign-in`. */
export const t3CodePort = (ports: InstancePorts) => ports.gatewayPort + T3_CODE_PORT_OFFSET;
export const t3CodeAddress = (ports: InstancePorts) => `http://127.0.0.1:${t3CodePort(ports)}/mcp`;
/** The run folder's file naming that address, for a host of the same checkout. */
export const T3_CODE_ADDRESS_FILE = "t3-code-address";

/** The block offsets an instance with `count` bot browsers also needs free. */
export const browserPortOffsets = (count: number) => [
  PROVIDER_PORT_OFFSET + PAGES_PORT_OFFSET,
  ...Array.from({ length: count + 1 }, (_, i) => BROWSER_PORT_OFFSET + i),
];

/**
 * The Chromium the development browser runs: the one Playwright installed for
 * this checkout's end-to-end tests, never a browser of the machine's owner.
 */
export function developmentChromium(checkout: string = CHECKOUT_DIR): string {
  let path: string;
  try {
    const require = createRequire(join(checkout, "package.json"));
    const { chromium } = require("@playwright/test") as {
      chromium: { executablePath(): string };
    };
    path = chromium.executablePath();
  } catch (error) {
    throw new Error(`could not find Playwright's Chromium: ${String(error)}`, { cause: error });
  }
  if (!existsSync(path)) {
    throw new Error(
      `Playwright's Chromium is not installed (${path}). Run \`pnpm exec playwright install chromium\`.`,
    );
  }
  return path;
}

/**
 * The Chromium switches that confine a development browser: every
 * connection it opens, to any host, address, port or scheme, is made to the
 * instance's scripted pages on loopback instead (`--host-rules`), and WebRTC
 * may not send UDP around it. The scripted pages answer only their own pages
 * and refuse everything else. Crash reporting is off too: Chromium's crash
 * handler is a process of its own, outside these rules. (It still starts on
 * macOS, and exits with its browser.)
 */
export const confinementArgs = (pagesPort: number) => [
  `--host-rules=MAP * 127.0.0.1:${pagesPort}`,
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-breakpad",
];

/**
 * The browser setup for bots with browsers of their own, all written by the
 * tool from a plugin's `botBrowsers` declaration: one managed, headless
 * profile per bot on ports of the instance's block, the gateway's navigation
 * policy strict but for 127.0.0.1, no script evaluation, no import of a
 * system browser's cookies, Playwright's Chromium, and the confinement
 * switches above. Returns the gateway's `browser` block and the plugin's
 * config.
 */
export function browserConfig(
  ports: InstancePorts,
  declaration: BotBrowsers,
  executablePath: string,
  renewTimeoutMs: number = declaration.renewTimeoutMs,
) {
  const { pagesPort, defaultCdpPort, botCdpPorts } = browserPorts(ports, declaration.bots);
  const profiles: Record<string, { cdpPort: number }> = { openclaw: { cdpPort: defaultCdpPort } };
  const bots: Record<string, { profile: string; cdpUrl: string }> = {};
  declaration.bots.forEach((botId, i) => {
    profiles[botProfile(botId)] = { cdpPort: botCdpPorts[i]! };
    bots[botId] = { profile: botProfile(botId), cdpUrl: `http://127.0.0.1:${botCdpPorts[i]}` };
  });
  return {
    browser: {
      enabled: true,
      headless: true,
      // On Linux, Chromium's own sandbox needs user namespaces that CI runners and containers
      // do not give it, so the browser would not start; Playwright runs it without one there too.
      // The browser is confined to the scripted pages on loopback either way (`extraArgs`).
      noSandbox: process.platform === "linux",
      evaluateEnabled: false,
      allowSystemProfileImport: false,
      executablePath,
      defaultProfile: "openclaw",
      ssrfPolicy: { allowedHostnames: ["127.0.0.1"] },
      extraArgs: confinementArgs(pagesPort),
      profiles,
    },
    plugin: {
      bots,
      drainTimeoutMs: declaration.drainTimeoutMs,
      renewTimeoutMs,
    },
  };
}

/** The browser of `--with-browser`: no bot has one of its own (the timings go unused). */
const NO_BOT_BROWSERS: BotBrowsers = { bots: [], drainTimeoutMs: 2000, renewTimeoutMs: 6000 };

/** What a start adds to the base config, beyond plugins. */
export type StartOptions = {
  /**
   * The gateway's own browser without any plugin: its default managed profile, headless and
   * confined to the scripted pages, offered to every bot; named instances only.
   */
  browser?: boolean;
  /** The scripted provider accounts (accounts.ts); named instances only. */
  accounts?: boolean;
  /** Only the gateway's own bot, with scripted sign-in available and no saved credentials. */
  firstBot?: boolean;
  /**
   * Leave `gateway.nodes.pairing.autoApproveLocal` unset, at the gateway's own
   * default, instead of false; named instances only. For research into what
   * a first pairing on loopback does when nobody has changed the setting.
   */
  defaultLocalPairing?: boolean;
  /**
   * The bot-browser plugin's lease and view window instead of its declaration's, from the same
   * closed set (`BOT_BROWSER_CHOICES.renewTimeoutMs`); only with a plugin that declares browsers.
   */
  renewTimeoutMs?: number;
  /**
   * The gateway's LiteLLM image provider pointed at the scripted model, which answers with one
   * fixed picture (scripted-images.ts), and `image_generate` offered to every bot.
   */
  images?: boolean;
  /**
   * The `message` tool offered to every bot; named instances only. With no channel configured,
   * a send that names no channel or target is the gateway's reply in the bot's own task.
   */
  messageTool?: boolean;
  /**
   * The `computer` tool offered to every bot, and image input for the scripted model, which the
   * gateway requires before it offers that tool; named instances only. A bot drives a paired node
   * that declares `computer.act` and `screen.snapshot` (the app's own, packages/core/src/computer-node.ts).
   */
  computer?: boolean;
  /**
   * The gateway's OpenAI-compatible HTTP API (`POST /v1/chat/completions`), on the gateway's own
   * loopback port with its token; named instances only. Another tool's sessions come from it.
   */
  httpApi?: boolean;
  /**
   * The `skill_workshop` tool offered to every bot, so the gateway's background skill review
   * runs after a task's work; named instances only. The scripted model saves a skill in a
   * review only after `#learn` (scenarios.ts, `skillReviewReply`).
   */
  skillReview?: boolean;
  /**
   * No stand-in coding agent: no `mcp.servers.coder`, and no seeded example that calls it. The
   * gateway starts that server for each task's first turn, three processes and about 270 MB, and
   * the turn waits for it, up to 30 s on a loaded runner; the iPhone checks never call it (#1479).
   */
  noCodingAgent?: boolean;
  /**
   * The stand-in for T3 Code's tool server (t3-code-mcp.ts) as `mcp.servers.t3code`, its tools
   * offered to every bot; named instances only. The coding agent stays as it is beside it.
   */
  t3Code?: boolean;
  /**
   * T3 Code's HTTP stand-in (t3-code-http.ts) on a port of the instance's own block, and its tools
   * offered to every bot (`t3code__*` on the allowlist) with no server written: the app writes
   * `mcp.servers.t3code` at the stand-in's address, and the gateway signs in to it; named
   * instances only. Not with `t3Code`.
   */
  t3CodeSignIn?: boolean;
  /**
   * What listens on the instance's desktop port (`desktop.host.port`): the scripted desktop
   * signing in with an Apple account (`account`, the default) or a VNC password (`password`), or
   * nothing (`none`), for a real VNC server of your own on that port (README, "A real desktop").
   */
  desktop?: "account" | "password" | "none";
  /**
   * The plugins the desktop app carries that the start installed through its install engine
   * (`--install-plugin`, install-plugin.ts). The config doesn't name them when it is written; the
   * contract then accepts each one's entry as the engine leaves it: off or on, with its grants or
   * without, and nothing else.
   */
  installPlugins?: (typeof INSTALLABLE)[number][];
  /**
   * The npm beside the gateway's Node on its `PATH`, which `plugins.install` runs by name
   * (`--with-npm`, implied by `--install-plugin`): a folder in the instance's state with that one
   * link (env.ts, `giveNpm`), after the stand-ins. Absent, the gateway's `PATH` has no npm.
   */
  withNpm?: boolean;
  /**
   * The OpenClaw version the gateway runs, the start's program's (versions.ts); absent, the pin.
   * The config is written in that version's form, and its stamps are checked against it.
   */
  openclaw?: OpenclawVersion;
  /**
   * A test's own stand-ins (`DEV_GATEWAY_STAND_INS`, `standInsDir`), taken from the start's
   * environment: first on the `PATH` of a command a bot runs, as on the gateway's.
   */
  standIns?: string;
};

/** The config the development gateway runs with. Written fresh by every start. */
export function devConfig(
  token: string,
  ports: InstancePorts = DEFAULT_PORTS,
  stateDir: string = devStateDir(),
  plugins: DevPlugin[] = [],
  options: StartOptions = {},
  chromium?: string,
) {
  const form = shapeOf(options.openclaw ?? OPENCLAW_VERSION);
  const accounts =
    options.accounts || options.firstBot ? accountsConfig(ports.providerPort, stateDir) : null;
  const owner = plugins.find((plugin) => plugin.botBrowsers);
  const browsers = owner?.botBrowsers
    ? browserConfig(
        ports,
        owner.botBrowsers,
        chromium ?? developmentChromium(),
        options.renewTimeoutMs ?? owner.botBrowsers.renewTimeoutMs,
      )
    : options.browser
      ? // No bot of its own: the default profile alone, and no plugin config to give.
        browserConfig(ports, NO_BOT_BROWSERS, chromium ?? developmentChromium())
      : null;
  const entryOf = (plugin: DevPlugin) => {
    const entry = pluginEntry(plugin, stateDir, ports.providerPort);
    return plugin === owner && browsers
      ? { ...entry, config: { ...entry.config, ...browsers.plugin } }
      : entry;
  };
  return {
    gateway: {
      mode: "local",
      port: ports.gatewayPort,
      bind: "loopback",
      auth: { mode: "token", token },
      // Require explicit approval even on loopback, so the pairing flow is real,
      // unless this instance was started to see the gateway's own default.
      ...(options.defaultLocalPairing ? {} : { nodes: { pairing: { autoApproveLocal: false } } }),
      ...(options.httpApi ? { http: { endpoints: { chatCompletions: { enabled: true } } } } : {}),
    },
    discovery: { mdns: { mode: "off" } },
    // Host Desktop stays off until the app turns it on, and then attaches only to this
    // instance's own port: never to this computer's own screen sharing on its default port.
    desktop: { host: { enabled: false, port: ports.gatewayPort + DESKTOP_PORT_OFFSET } },
    update: { checkOnStart: false },
    // No skill-folder watcher: on macOS, closing it could hold a restart 15 s to minutes while
    // the system's file-event service was busy (#914).
    skills: { load: { watch: false } },
    // Everything the gateway itself fetches from beyond loopback (the plugin
    // catalog and its feed, plugin downloads, a remote tool server) goes
    // through this proxy, the instance's own scripted model, which refuses it
    // and logs what was asked for. Loopback still connects directly.
    proxy: { proxyUrl: `http://127.0.0.1:${ports.providerPort}` },
    models: {
      // Only the scripted provider exists; no ambient or bundled providers are merged in.
      mode: "replace",
      providers: {
        [PROVIDER_ID]: {
          baseUrl: `http://127.0.0.1:${ports.providerPort}/v1`,
          api: "openai-completions",
          ...(options.firstBot ? {} : { apiKey: "scripted-dev-provider" }),
          models: [
            {
              id: MODEL_ID,
              name: "Scripted dev model",
              reasoning: true,
              input: options.computer ? ["text", "image"] : ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 8192,
            },
          ],
        },
        // The scripted provider accounts' providers, on the same scripted model.
        ...accounts?.providers,
        // The stand-in image provider, for image_generate only: no chat model is listed for it.
        ...(options.images
          ? {
              [IMAGE_PROVIDER_ID]: {
                baseUrl: `http://127.0.0.1:${ports.providerPort}/v1`,
                apiKey: IMAGE_API_KEY,
                models: [],
              },
            }
          : {}),
      },
    },
    // Each scripted account's label; the credentials are in the account stores.
    ...(accounts ? { auth: options.firstBot ? { profiles: {} } : accounts.auth } : {}),
    ...(accounts ? { logging: accounts.logging } : {}),
    agents: {
      defaults: {
        model: { primary: MODEL_REF },
        thinkingDefault: "low",
        systemAgent: { agentId: "main" },
        // 2026.11.10 refuses the key.
        ...(form.heartbeat ? { heartbeat: { agentId: "main" } } : {}),
        ...(options.images ? { mediaModels: { image: { primary: IMAGE_MODEL_REF } } } : {}),
      },
      // The bots are declared here so their tool policy is part of the checked
      // config from the first start. Several bots need explicit ownership.
      ownership: "explicit",
      entries: botEntries(stateDir, owner?.botBrowsers?.bots ?? null, options.firstBot),
    },
    tools: {
      // Offer tools directly instead of behind tool_search/tool_call wrappers,
      // so scripted tool calls name the real tool.
      toolSearch: false,
      // With no policy the gateway runs model shell commands without asking.
      // This global policy is inherited by every bot without its own override,
      // including bots created later. Only the shell bot overrides it, with "ask".
      // A command it runs on the gateway gets the login shell's PATH in front of the gateway's
      // (both versions); the agent stand-ins go in front of that, inherited by every bot (#933),
      // after a test's own, which come first there as on the gateway's PATH.
      exec: {
        mode: "deny",
        pathPrepend: [...(options.standIns ? [options.standIns] : []), AGENT_STAND_INS_DIR],
      },
      // Bot-to-bot messages only between the pair; both ends must match.
      agentToAgent: { enabled: true, allow: [...MESSAGING_PAIR] },
      // File tools stay inside each bot's own workspace.
      fs: { workspaceOnly: true },
      web: {
        // Web search goes to the scripted model server, through the bundled
        // Ollama search provider's base URL; see the plugin entry below.
        search: { enabled: true, provider: "ollama" },
        // web_fetch cannot be limited to loopback, so it is off.
        fetch: { enabled: false },
      },
      // The only tools any bot is offered: those the scenarios use. A tool
      // the gateway adds later is off until it is listed here.
      allow: [
        ...ALLOWED_TOOLS,
        ...plugins.flatMap((plugin) => plugin.tools),
        ...(browsers ? ["browser"] : []),
        ...(options.images ? ["image_generate"] : []),
        ...(options.messageTool ? ["message"] : []),
        ...(options.computer ? ["computer"] : []),
        // A tool only the running version has that a scenario uses (versions.ts).
        ...form.extraAllowedTools,
        // 2026.11.10 adds skill_library beside skill_workshop itself (skillLibraryToolSplit).
        ...(options.skillReview ? form.skillReviewTools : []),
        ...(options.t3Code || options.t3CodeSignIn ? [`${T3_CODE_SERVER}__*`] : []),
      ],
      // Denied as well, so a change to the allowlist cannot bring them back:
      // tools that reach the network, manage the gateway or its installation,
      // drive a browser or another device, or send through a channel. With
      // bot browsers the browser tool is denied per bot instead (botEntries).
      // With the stand-in image provider, image_generate is offered instead, and
      // with the message tool, message, and with skill reviews, skill_workshop.
      deny: [...DENIED_TOOLS, ...form.extraDeniedTools].filter(
        (tool) =>
          !(browsers && tool === "browser") &&
          !(options.images && tool === "image_generate") &&
          !(options.messageTool && tool === "message") &&
          !(options.computer && tool === "computer") &&
          !(options.skillReview && form.skillReviewTools.includes(tool)),
      ),
    },
    // The stand-in coding agent: a local command server, no network, run in
    // the instance's own folder.
    mcp: {
      // The gateway starts the server for each task's first turn, since every bot may call
      // it, and by default keeps it until the task is deleted or the gateway stops: one
      // server for each task, three processes and about 270 MB each (#845). It ends a
      // server once its task has been idle this long, checking once a minute.
      sessionIdleTtlMs: CODING_AGENT_IDLE_MS,
      // MCP Apps, for show_board: the gateway serves them from its own sandbox listener on the
      // port after its own, which an instance's port block keeps free.
      apps: { enabled: true },
      servers: {
        ...(options.noCodingAgent
          ? {}
          : {
              [CODING_AGENT_SERVER]: {
                transport: "stdio",
                command: process.execPath,
                args: [CODING_AGENT_SCRIPT],
                cwd: stateDir,
              },
            }),
        ...(options.t3Code
          ? {
              [T3_CODE_SERVER]: {
                transport: "stdio",
                command: process.execPath,
                args: [T3_CODE_SCRIPT],
                cwd: stateDir,
              },
            }
          : {}),
      },
    },
    // No "Recent session creations" notice queued in a bot's main task for
    // every new task: the gateway's next turn there, which nobody sent, would
    // carry it. (Scheduled heartbeats are already off with the scheduler.)
    session: { notifyOnCreate: false },
    // Routines can be created and removed, but the scheduler never runs one,
    // so no job can run a turn, a script or a delivery (webhooks included).
    cron: { enabled: false, triggers: { enabled: false } },
    // Memory search is outside `models` and defaults to a hosted embeddings
    // provider. Off, with no provider, so nothing can reach a paid API.
    memory: { search: { enabled: false, provider: "none" } },
    plugins: {
      entries: {
        "memory-core": { config: { dreaming: { enabled: false } } },
        // Only the search half of the bundled Ollama plugin is used, on loopback.
        ollama: { config: { webSearch: { baseUrl: searchBaseUrl(ports) } } },
        // The project's own plugins named at start, each as its addition says.
        ...Object.fromEntries(plugins.map((plugin) => [plugin.id, entryOf(plugin)])),
      },
      // Each loaded from the instance's own copy of what was checked.
      ...(plugins.length > 0
        ? { load: { paths: plugins.map((plugin) => pluginCopy(stateDir, plugin.name)) } }
        : {}),
    },
    ...(browsers ? { browser: browsers.browser } : {}),
  };
}

/** Plugin entries that belong to the development config itself. */
export const RESERVED_PLUGIN_IDS = ["memory-core", "ollama"] as const;

/**
 * Every tool the installed gateway provides itself (`tools.catalog` of
 * OpenClaw 2026.10.6, plugins' tools included). A plugin may turn on only
 * tools it provides, never one of these.
 */
export const GATEWAY_TOOLS = [
  ...["ls", "read", "write", "edit", "apply_patch", "exec", "process", "code_execution"],
  ...["secrets", "web_search", "web_fetch", "x_search", "memory_search", "memory_get"],
  ...["presence", "sessions", "sessions_list", "sessions_history", "sessions_search"],
  ...["conversations_list", "conversations_send", "conversations_turn", "sessions_send"],
  ...["sessions_spawn", "github_identity_status", "github_publish", "agents_wait"],
  ...["sessions_yield", "subagents", "session_status", "suggest_task", "dismiss_task"],
  ...["browser", "screen", "theme", "dashboard", "terminal", "portal", "canvas"],
  ...["show_widget", "message", "heartbeat_respond", "automations", "gateway", "plugins"],
  ...["openclaw", "nodes", "computer", "mobile_ui", "decision_evaluate", "agents_list"],
  ...["get_goal", "create_goal", "update_goal", "progress_card", "ask_user"],
  ...["skill_workshop", "skills_search", "skills_read", "view_image", "image_generate"],
  ...["music_generate", "video_generate", "transcripts", "tts", "pdf", "dir_fetch"],
  ...["dir_list", "file_fetch", "file_write", "node_inference", "intent", "talk_voice"],
] as const;

/** The scripted model server also answers web searches. */
export function searchBaseUrl(ports: InstancePorts): string {
  return `http://127.0.0.1:${ports.providerPort}`;
}

/**
 * Denied for every bot: tools that reach the network (web_fetch, x_search,
 * code_execution, tts and the media generators), drive a browser, screen or
 * paired device (browser, canvas, screen, computer, nodes, mobile_ui and the
 * file-transfer plugin's node tools), run a model on a node (node_inference),
 * send through a chat channel (message, conversations_send, conversations_turn),
 * or publish (github_publish).
 */
export const ALLOWED_TOOLS = [
  "read",
  "write",
  // The gateway offers apply_patch with write whatever the list says; it is
  // listed so the list says what is offered. Workspace only, like write.
  "apply_patch",
  "edit",
  "ls",
  "exec",
  "web_search",
  "ask_user",
  "sessions_send",
  "sessions_list",
  // A bot starts a task of its own, reads it and waits on it; it never gets
  // more tools than the bot that started it.
  "sessions_spawn",
  "sessions_history",
  "subagents",
  "sessions_yield",
  "progress_card",
  "automations",
  `${CODING_AGENT_SERVER}__*`,
] as const;

export const DENIED_TOOLS = [
  "gateway",
  "plugins",
  "openclaw",
  "web_fetch",
  "x_search",
  "code_execution",
  "tts",
  "image_generate",
  "music_generate",
  "video_generate",
  "browser",
  "canvas",
  "screen",
  "computer",
  "nodes",
  "mobile_ui",
  "dir_fetch",
  "dir_list",
  "file_fetch",
  "file_write",
  "node_inference",
  "message",
  "conversations_send",
  "conversations_turn",
  "github_publish",
  // Offered even outside the allowlist unless denied; not needed here.
  "skills_read",
  "skills_search",
  "skill_workshop",
] as const;

/** What a plugin's contract addition is checked against. */
export const PLUGIN_RULE: PluginRule = {
  // Every listed version's own tools: a plugin may name none of them.
  gatewayTools: [
    ...new Set([
      ...GATEWAY_TOOLS,
      ...DENIED_TOOLS,
      ...OPENCLAW_VERSIONS.flatMap((version) => shapeOf(version).addedGatewayTools),
    ]),
  ],
  reserved: RESERVED_PLUGIN_IDS,
  seedBots: SEED_BOTS.map((bot) => bot.id),
  scriptedProviders: ACCOUNT_PROVIDERS,
};

/** Check the checkout's own plugins named at start and take each into memory. */
export function loadPlugins(
  inst: { checkout: string; name: string | null },
  names: string[],
): DevPlugin[] {
  const problem = pluginSelectionProblem(inst.name, names);
  if (problem) throw new Error(problem);
  const plugins = names.map((name) => loadDevPlugin(name, inst.checkout, PLUGIN_RULE));
  if (plugins.filter((plugin) => plugin.botBrowsers).length > 1) {
    throw new Error("only one plugin of an instance may give bots browsers of their own");
  }
  return plugins;
}

/**
 * The development config contract (contract.ts): exactly the generated
 * config, with the generated token, plus the fields seeding writes into each
 * bot's entry (its identity), and nothing else.
 */
export function devConfigContract(
  ports: InstancePorts = DEFAULT_PORTS,
  stateDir: string = devStateDir(),
  plugins: DevPlugin[] = [],
  options: StartOptions = {},
  chromium?: string,
): Contract {
  const form = shapeOf(options.openclaw ?? OPENCLAW_VERSION);
  const contract = structuredClone(
    devConfig("", ports, stateDir, plugins, options, chromium),
  ) as unknown as Record<string, Record<string, unknown>>;
  // With accounts, the gateway itself writes profile entries (labels, sign-ins,
  // the CLI's saves): scripted accounts only, each of a closed shape.
  if (options.accounts || options.firstBot) {
    (contract as Record<string, unknown>).auth = authContract();
    // A provider's list may grow by its later model (`LATER_MODELS`), as a check writes it.
    const providers = contract.models!.providers as Record<string, Record<string, unknown>>;
    providers.acme!.models = modelsContract("acme");
  }
  (contract.gateway!.auth as Record<string, unknown>).token = matching(
    "a token",
    (value) => typeof value === "string" && /^\S+$/.test(value),
  );
  const entries = (contract.agents!.entries as Record<string, Record<string, unknown>>) ?? {};
  for (const bot of SEED_BOTS) {
    // `agents set-identity` during the seed.
    const entry = entries[bot.id];
    if (!entry) continue;
    entry.identity = optional({
      name: bot.name,
      ...(bot.emoji === undefined ? {} : { emoji: bot.emoji }),
      ...(bot.theme === undefined ? {} : { theme: bot.theme }),
    });
  }
  // T3 Code's entry as the app writes it (packages/core/src/t3-code.ts), off or on, and only at
  // the instance's own stand-in.
  if (options.t3CodeSignIn) {
    const mcp = contract.mcp!.servers as Record<string, Contract>;
    mcp[T3_CODE_SERVER] = optional({
      enabled: matching("true or false", (value) => typeof value === "boolean"),
      url: t3CodeAddress(ports),
      transport: "streamable-http",
      auth: "oauth",
      toolFilter: { include: ["t3_thread_send"] },
    });
  }
  // A plugin the start installed through the app's engine: its entry as the engine writes it
  // (packages/core/src/plugin-install.ts, `entryShape`), off or on, with its grants or without.
  const pluginEntries = contract.plugins!.entries as Record<string, Contract>;
  for (const name of options.installPlugins ?? []) {
    pluginEntries[name] = optional({
      enabled: matching("true or false", (value) => typeof value === "boolean"),
      hooks: optional(INSTALLED_GRANTS[name].hooks),
      config: optional({}),
    });
  }
  // The app switches Host Desktop on (`desktop.host.enabled` alone); its port stays this
  // instance's scripted desktop, never this computer's own screen sharing.
  (contract.desktop!.host as Record<string, unknown>).enabled = matching(
    "true or false",
    (value) => typeof value === "boolean",
  );
  // The CLI stamps the version that last wrote the config, and the migrations
  // it considers applied, whenever it writes it.
  (contract as Record<string, unknown>).meta = optional({
    lastTouchedVersion: optional(form.version),
    lastTouchedAt: optional(matching("a time stamp", (value) => typeof value === "string")),
    migrations: optional(
      Object.fromEntries(form.migrations.map((migration) => [migration, optional(true)])),
    ),
  });
  return contract as unknown as Contract;
}

/**
 * The guarantees the development gateway must keep, as one closed contract:
 * only the scripted model; token auth on loopback with explicit pairing;
 * every workspace inside the instance; no memory-search embeddings; a shell
 * only for the shell bot and only with approval; messages only between the
 * messaging pair; only the stand-in MCP server; file tools in the workspace;
 * web search only to the scripted server; only the allowed tools; and no other
 * key at all. Returns what is wrong, one line per difference, with its path.
 */
export function sandboxProblems(
  config: unknown,
  ports?: InstancePorts,
  stateDir?: string,
  plugins: DevPlugin[] = [],
  options: StartOptions = {},
  chromium?: string,
): string[] {
  return contractProblems(config, devConfigContract(ports, stateDir, plugins, options, chromium));
}

/** The plugins this run of the instance was started with and their digests, beside its run file. */
const pluginsFile = (inst: DevInstance) => join(inst.runDir, "plugins.json");

function recordedPlugins(inst: DevInstance): DevPlugin[] {
  if (!existsSync(pluginsFile(inst))) return [];
  const recorded = JSON.parse(readFileSync(pluginsFile(inst), "utf8")) as unknown;
  if (
    !Array.isArray(recorded) ||
    !recorded.every((p) => p && typeof p.name === "string" && typeof p.digest === "string")
  ) {
    throw new Error(`${pluginsFile(inst)} is not a list of plugins and their digests`);
  }
  // The instance's copies, checked again against the digests recorded at start.
  return (recorded as { name: string; digest: string }[]).map(({ name, digest }) =>
    checkedCopy(name, digest, inst.stateDir, PLUGIN_RULE),
  );
}

/** Absent, or one of the bot-browser windows a declaration may choose. */
const renewChoice = (value: unknown) =>
  value === undefined || (BOT_BROWSER_CHOICES.renewTimeoutMs as readonly unknown[]).includes(value);

/** Absent, or a list of plugins `--install-plugin` takes, each once. */
const installChoice = (value: unknown) =>
  value === undefined ||
  (Array.isArray(value) &&
    value.length > 0 &&
    new Set(value).size === value.length &&
    value.every((name) => (INSTALLABLE as readonly unknown[]).includes(name)));

/** The form of the OpenClaw version an instance's gateway runs, as its start recorded it. */
export function instanceForm(inst: { runDir: string }): Shape {
  return shapeOf(recordedStartOptions(inst).openclaw ?? OPENCLAW_VERSION);
}

/** What this run of the instance was started with besides plugins, beside its run file. */
const startOptionsFile = (inst: DevInstance) => join(inst.runDir, "start-options.json");

/** A recorded test stand-ins folder: absent, or one absolute `PATH` entry, as `standInsDir` gave. */
const recordedStandIns = (value: unknown) =>
  value === undefined || (typeof value === "string" && isAbsolute(value) && !value.includes(":"));

export function recordedStartOptions(inst: { runDir: string }): StartOptions {
  const path = join(inst.runDir, "start-options.json");
  if (!existsSync(path)) return {};
  const recorded = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (
    recorded === null ||
    typeof recorded !== "object" ||
    Array.isArray(recorded) ||
    Object.keys(recorded).some(
      (key) =>
        key !== "accounts" &&
        key !== "firstBot" &&
        key !== "defaultLocalPairing" &&
        key !== "renewTimeoutMs" &&
        key !== "images" &&
        key !== "messageTool" &&
        key !== "computer" &&
        key !== "httpApi" &&
        key !== "skillReview" &&
        key !== "noCodingAgent" &&
        key !== "t3Code" &&
        key !== "t3CodeSignIn" &&
        key !== "browser" &&
        key !== "installPlugins" &&
        key !== "withNpm" &&
        key !== "desktop" &&
        key !== "openclaw" &&
        key !== "standIns",
    ) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).accounts) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).firstBot) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).defaultLocalPairing) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).images) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).messageTool) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).computer) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).httpApi) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).skillReview) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).noCodingAgent) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).t3Code) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).t3CodeSignIn) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).browser) ||
    !renewChoice((recorded as StartOptions).renewTimeoutMs) ||
    !installChoice((recorded as StartOptions).installPlugins) ||
    !["boolean", "undefined"].includes(typeof (recorded as StartOptions).withNpm) ||
    ![undefined, "password", "none"].includes((recorded as StartOptions).desktop) ||
    ((recorded as StartOptions).openclaw !== undefined &&
      !isOpenclawVersion((recorded as StartOptions).openclaw)) ||
    !recordedStandIns((recorded as StartOptions).standIns)
  ) {
    throw new Error(`${path} is not a record of start options`);
  }
  return recorded as StartOptions;
}

function assertSandboxed(
  inst: DevInstance,
  ports: InstancePorts,
  plugins: DevPlugin[] = recordedPlugins(inst),
  options: StartOptions = recordedStartOptions(inst),
): void {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(inst.configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read ${inst.configPath}: ${String(error)}. Run \`pnpm dev-gateway reset${instanceFlag(inst)}\`.`,
      { cause: error },
    );
  }
  const problems = sandboxProblems(config, ports, inst.stateDir, plugins, options);
  if (problems.length > 0) {
    throw new Error(
      `the development gateway config is not sandboxed:\n  - ${problems.join("\n  - ")}\nRun \`pnpm dev-gateway reset${instanceFlag(inst)}\` to recreate it.`,
    );
  }
}

/** Write a new config and bootstrap token into the state folder `start` just created. */
function writeFreshConfig(
  inst: DevInstance,
  ports: InstancePorts,
  runId: string,
  plugins: DevPlugin[] = [],
  options: StartOptions = {},
): DevConnection {
  const token = randomBytes(24).toString("base64url");
  const config = devConfig(token, ports, inst.stateDir, plugins, options);
  const onboard = options.firstBot
    ? inst.runner.runSync([
        "onboard",
        "--non-interactive",
        "--accept-risk",
        "--auth-choice",
        "skip",
        "--gateway-bind",
        "loopback",
        "--gateway-auth",
        "token",
        "--gateway-port",
        String(ports.gatewayPort),
        "--workspace",
        join(inst.stateDir, "workspace"),
        "--no-install-daemon",
        "--skip-health",
        "--skip-skills",
        "--json",
      ])
    : null;
  if (onboard && onboard.status !== 0) {
    throw new Error(`first-bot onboarding failed:\n${onboard.stdout}${onboard.stderr}`);
  }
  if (onboard) {
    const fresh = JSON.parse(readFileSync(inst.configPath, "utf8")) as {
      agents?: { entries?: Record<string, { agentDir?: string }> };
      auth?: { profiles?: Record<string, unknown> };
    };
    const entries = fresh.agents?.entries ?? {};
    if (
      Object.keys(entries).some((id) => id !== "main") ||
      entries.main?.agentDir !== config.agents.entries.main?.agentDir ||
      Object.keys(fresh.auth?.profiles ?? {}).length > 0
    ) {
      throw new Error(
        "The first-bot fixture no longer matches the onboarding roster and accounts.",
      );
    }
  }
  // Keep the roster and account store as onboard created them, with the dev tool's
  // model, network and tool policies in force before the gateway starts.
  writeFileSync(inst.configPath, `${JSON.stringify(config, null, 2)}\n`, {
    mode: 0o600,
  });
  const connection = {
    url: `ws://127.0.0.1:${ports.gatewayPort}`,
    token,
    instance: inst.name,
    runId,
  };
  mkdirSync(inst.runDir, { recursive: true });
  writeFileAtomic(inst.connectionFile, `${JSON.stringify(connection, null, 2)}\n`);
  // The contract first: `config validate` loads plugins, so nothing runs
  // before a config that breaks it is refused.
  assertSandboxed(inst, ports, plugins, options);
  const validation = inst.runner.runSync(["config", "validate"]);
  if (validation.status !== 0) {
    throw new Error(`generated config is invalid:\n${validation.stdout}${validation.stderr}`);
  }
  if (options.accounts && !options.firstBot) {
    // Each account saved the way the gateway's own command line saves one,
    // its made-up credential on stdin; the config must still keep the contract.
    for (const account of SCRIPTED_ACCOUNTS) {
      const { args, stdin } = saveAccountCommand(account);
      const saved = inst.runner.runSync(args, { input: stdin });
      if (saved.status !== 0) {
        throw new Error(`could not save account ${account.id}:\n${saved.stdout}${saved.stderr}`);
      }
    }
    // `paste-token` rewrites its profile entry without the label; put every
    // label back as generated.
    const written = JSON.parse(readFileSync(inst.configPath, "utf8")) as {
      auth?: { profiles?: Record<string, Record<string, unknown>> };
    };
    for (const [id, entry] of Object.entries(accountProfiles())) {
      const profile = written.auth?.profiles?.[id];
      if (profile) profile.displayName = entry.displayName;
    }
    writeFileAtomic(inst.configPath, `${JSON.stringify(written, null, 2)}\n`);
    assertSandboxed(inst, ports, plugins, options);
  }
  return connection;
}

/** Healthy means the guard allows OpenClaw and the gateway answers; a refusal spawns nothing. */
async function gatewayHealthy(inst: DevInstance): Promise<boolean> {
  return (await gatewayHealth(inst)).healthy;
}

/** The health check, with what it saw when the gateway is not healthy. */
async function gatewayHealth(inst: DevInstance): Promise<{ healthy: boolean; seen: string }> {
  const runner = inst.runner;
  const refusal = runner.refusal();
  if (refusal) return { healthy: false, seen: refusal };
  if (!(await inst.listening(runner.gatewayPort())))
    return { healthy: false, seen: "its port is not open" };
  const result = await runner.run(["gateway", "call", "health", "--json", "--timeout", "3000"]);
  const said = `${result.stdout}${result.stderr}`.trim().split("\n").at(-1) ?? "";
  return { healthy: result.status === 0, seen: `health exited ${result.status}: ${said}` };
}

/**
 * Ceilings on a condition, not waits. Locally the gateway starts in seconds; on GitHub's Xcode 27
 * runner, starts in the iOS workflow's logs took 59 to 254 s, and one ran out at 240 s (#537).
 * The scripted provider is a small Node server that listens in under a second locally; at the
 * runner's slowest seen ratio to local, 8 to 36 times, it needs up to about 25 s there, and it
 * once missed a limit of 10 s (#574).
 */
const GATEWAY_START_MS = 480_000;
const SCRIPTED_START_MS = 120_000;

/** A line of a process's output, cut to a readable length. */
const cut = (line: string, width = 300) =>
  line.length > width ? `${line.slice(0, width)}…` : line;

/** The last lines of a log, each cut to a readable length; "" when there is none. */
export function logTail(path: string, lines = 40, width = 300): string {
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .slice(-lines)
    .map((line) => cut(line, width))
    .join("\n");
}

/** Why a process a start waits for never answered: how long, whether it exited, what it last said. */
export function startProblem(problem: {
  what: string;
  waitedMs: number;
  exited: boolean;
  lastSeen: string | null;
  log: string;
  tail: string;
}): string {
  const seconds = Math.round(problem.waitedMs / 1000);
  return [
    problem.exited
      ? `${problem.what} exited after ${seconds} s, before it answered`
      : `timed out after ${seconds} s waiting for ${problem.what}, which is still running`,
    `  last health check: ${problem.lastSeen ?? "none"}`,
    logSection("its", problem.log, problem.tail),
  ].join("\n");
}

/** The end of a process's log, as a failure prints it under its first line. */
export function logSection(owner: string, log: string, tail: string): string {
  return tail
    ? `  the end of ${owner} log, ${log}:\n${tail.replace(/^/gm, "    ")}`
    : `  ${owner} log, ${log}, is empty`;
}

/**
 * Why a seed stopped: what failed, then the end of the gateway's and the scripted model's logs,
 * which the instance's reset removes, so a failed CI job still shows what the gateway was doing.
 */
export function seedProblem(problem: {
  /** What stopped: the seed, or a start's check after its gateway answered. */
  what?: string;
  error: string;
  logs: Array<{ owner: string; log: string; tail: string }>;
}): string {
  return [
    `${problem.what ?? "the seed"} stopped: ${problem.error}`,
    ...problem.logs.map(({ owner, log, tail }) => logSection(owner, log, tail)),
  ].join("\n");
}

/** Run `step`; if it fails, say what stopped with the end of the gateway's and the model's logs. */
async function withLogTails<T>(
  inst: DevInstance,
  what: string,
  step: () => Promise<T>,
): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const logs = [
      { owner: "the development gateway's", log: join(inst.runDir, "gateway.log") },
      { owner: "the scripted model's", log: join(inst.runDir, "provider.log") },
    ].map((each) => ({ ...each, tail: logTail(each.log) }));
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(seedProblem({ what, error: message, logs }), { cause: error });
  }
}

/** What a start watches while one of its processes comes up. */
export type StartWatch = {
  what: string;
  exited: () => boolean;
  health: () => Promise<{ healthy: boolean; seen: string }>;
  log: string;
};

/** Wait for a process a start began to answer. Stop as soon as it exits, and say why. */
export async function waitForStart(watch: StartWatch, timeoutMs: number): Promise<void> {
  const started = Date.now();
  let lastSeen: string | null = null;
  for (;;) {
    if (!watch.exited()) {
      // A probe can fail outright, for one when the process exits while it runs.
      const health = await watch.health().catch((error: unknown) => ({
        healthy: false,
        seen: `the health check failed: ${error instanceof Error ? error.message : String(error)}`,
      }));
      // A process that exited while its probe answered has not started.
      if (health.healthy && !watch.exited()) return;
      lastSeen = health.healthy ? "it answered as it exited" : cut(health.seen);
    }
    // Read again after the probe, which can end after the process exited.
    const exited = watch.exited();
    const waitedMs = Date.now() - started;
    if (exited || waitedMs >= timeoutMs) {
      const { what, log } = watch;
      const tail = logTail(log);
      throw new Error(startProblem({ what, waitedMs, exited, lastSeen, log, tail }));
    }
    await sleep(250);
  }
}

/** Whether the process a start recorded in a role has exited. */
function recordedExited(inst: DevInstance, role: "gateway" | "provider"): boolean {
  const marker = readMarker(inst.stateDir);
  return (
    processState(marker?.[`${role}Pid`], marker?.[`${role}Identity`], inst.identify) === "dead"
  );
}

/** The scripted provider's process, answering on one of its ports. */
function scriptedWatch(inst: DevInstance, what: string, port: number): StartWatch {
  return {
    what,
    exited: () => recordedExited(inst, "provider"),
    health: async () =>
      (await inst.listening(port))
        ? { healthy: true, seen: "" }
        : { healthy: false, seen: "its port is not open" },
    log: join(inst.runDir, "provider.log"),
  };
}

type ExecScope = {
  agentId?: string;
  mode?: { effective?: string };
  security?: { effective?: string };
  ask?: { effective?: string };
  askFallback?: { effective?: string };
};

/** What the gateway must report for a bot: denied, or for the shell bot, asking on every miss. */
export function execScopeProblem(scope: ExecScope): string | null {
  const got = `security ${scope.security?.effective ?? "unknown"}, ask ${scope.ask?.effective ?? "unknown"}`;
  if (scope.agentId === SHELL_BOT) {
    const asks =
      scope.mode?.effective === "ask" &&
      scope.security?.effective === "allowlist" &&
      scope.ask?.effective === "on-miss" &&
      scope.askFallback?.effective === "deny";
    return asks
      ? null
      : `exec for ${SHELL_BOT} must ask (allowlist, on-miss, fallback deny); it is ${got}`;
  }
  return scope.security?.effective === "deny"
    ? null
    : `exec for ${scope.agentId ?? "the default scope"} must be denied; it is ${got}`;
}

/**
 * OpenClaw's answer to `approvals get` when the gateway that owns the state changed under the
 * request, as it does while a restart settles (#1230). In 2026.10.6, 2026.11.10 and 2026.11.11 the
 * gateway's `exec.approvals.get` checks its owner when the request starts and again after its
 * read, and sends "Error: Gateway state owner or requester changed; rerun against the current
 * owner." from either. The CLI puts that in its own sentence after the state folder and port, and
 * ends it by which check it was: after the read, that the outcome may be partial (a read changes
 * nothing); at the start, that nothing was attempted. It prints the sentence as its one
 * `cli_error` on stdout, and again on stderr.
 */
const APPROVALS_OWNER_CHANGED =
  /^Gateway owning \/[^\n]* on local port \d{1,5} could not complete exec\.approvals\.get for default exec approvals: /;
const APPROVALS_OWNER_CHANGED_ENDS: readonly string[] = [
  "Error: Gateway state owner or requester changed; rerun against the current owner.. The outcome may be partial; inspect openclaw approvals get --json and the target before retrying. No local fallback was attempted.",
  "Error: Gateway state owner or requester changed; rerun against the current owner.. No local mutation was attempted. Update the Gateway or fix authentication and retry. To run offline, stop the Gateway through its service owner, wait for ownership to release, then rerun this exact command.",
];

/**
 * An `approvals get` that failed with that answer: its output holds exactly one top-level `ok:
 * false` failure, of any type, and that one is a `cli_error` whose message is the whole sentence.
 */
function isApprovalsOwnerChanged(error: unknown): boolean {
  const failures = commandFailures(error);
  if (failures.length !== 1 || failures[0]!.type !== "cli_error") return false;
  const message = failures[0]!.message;
  if (typeof message !== "string") return false;
  const head = APPROVALS_OWNER_CHANGED.exec(message);
  return head !== null && APPROVALS_OWNER_CHANGED_ENDS.includes(message.slice(head[0].length));
}

/** Ask the running gateway what exec policy each bot actually gets. */
export async function execPolicyProblems(inst: DevInstance): Promise<string[]> {
  // A read, so safe to try again.
  const snapshot = parseJsonOutput<{ effectivePolicy?: { scopes?: ExecScope[] } }>(
    await retryOnTransport(() => must(inst, ["approvals", "get", "--json"]), {
      what: "approvals get",
    }),
  );
  const scopes = snapshot.effectivePolicy?.scopes ?? [];
  if (scopes.length === 0) return ["the gateway reported no exec policy scopes"];
  const problems = scopes.flatMap((scope) => execScopeProblem(scope) ?? []);
  if (recordedStartOptions(inst).firstBot) {
    if (scopes.some((scope) => scope.agentId && scope.agentId !== "main")) {
      problems.push("a first-bot fixture must have only the gateway's own bot");
    }
  } else if (!scopes.some((scope) => scope.agentId === SHELL_BOT)) {
    problems.push(`the gateway reported no exec policy for ${SHELL_BOT}`);
  }
  return problems;
}

async function assertExecDenied(inst: DevInstance): Promise<void> {
  const problems = await execPolicyProblems(inst);
  if (problems.length > 0)
    throw new Error(`exec policy is not as configured:\n  - ${problems.join("\n  - ")}`);
}

/** Refuse, changing nothing, when processes this checkout cannot prove its own may run on it. */
function assertNotInUse(inst: DevInstance): void {
  const reason = inUseRefusal(
    inst.stateDir,
    inst.name,
    readRunRecord(inst.runFile),
    inst.checkout,
    inst.identify,
  );
  if (reason) throw new StateInUseError(reason);
}

/** The ports a listener on would mean the instance may still be in use. */
function instancePortsToCheck(inst: DevInstance): number[] {
  if (inst.name === null) return [GATEWAY_PORT, PROVIDER_PORT];
  const marker = readMarker(inst.stateDir);
  const ports = [marker?.gatewayPort, marker?.providerPort].filter(isNamedInstancePort);
  // A browser left running on the instance's ports also means it is in use.
  let bots: string[] = [];
  try {
    bots = recordedPlugins(inst).find((plugin) => plugin.botBrowsers)?.botBrowsers?.bots ?? [];
  } catch {
    // An unreadable record adds nothing; the processes are checked anyway.
  }
  let browser = false;
  try {
    browser = recordedStartOptions(inst).browser === true;
  } catch {
    // As above.
  }
  if ((bots.length > 0 || browser) && ports.length === 2) {
    const { pagesPort, defaultCdpPort, botCdpPorts } = browserPorts(
      { gatewayPort: ports[0]!, providerPort: ports[1]! },
      bots,
    );
    ports.push(pagesPort, defaultCdpPort, ...botCdpPorts);
  }
  return ports;
}

/**
 * Why the instance's folder must not be deleted, or null. Deleting needs proof
 * that nothing is running: a valid marker naming this instance, every recorded
 * process proven gone, and nothing listening on the instance's ports.
 */
async function deletionRefusal(inst: DevInstance): Promise<string | null> {
  if (ownership(inst.stateDir) !== "owned") return null;
  const busy = activityRefusal(inst.stateDir, inst.name, inst.identify);
  if (busy) return busy;
  for (const port of instancePortsToCheck(inst)) {
    if (await inst.listening(port)) {
      return `${label(inst)} (${inst.stateDir}) may still be in use: something is listening on its port ${port}. Nothing was changed.`;
    }
  }
  return null;
}

/**
 * Hold the instance's lifecycle lock, shared by start, stop, reset and prune.
 * A start holds it until its gateway is seeded, so others wait for that.
 */
function withInstanceLock<T>(inst: DevInstance, fn: () => Promise<T>): Promise<T> {
  return withLock(instanceLockPath(inst.home, inst.name), fn, {
    what: `the lifecycle lock of ${label(inst)}`,
    timeoutMs: 10 * 60_000,
  });
}

/**
 * Spawn one of the instance's processes so that a start killed at any instant
 * leaves a record of it: the intent is recorded first, the process is spawned
 * behind its gate, its PID and start time complete the record, and only then
 * may it run. A process that cannot be recorded is made to exit unrun.
 */
function spawnRecorded(
  inst: DevInstance,
  runId: string,
  role: SpawnedRole,
  spawnIt: () => Gated,
): void {
  recordPending(inst.stateDir, runId, role);
  const gated = spawnIt();
  gated.child.unref();
  try {
    recordProcess(inst.stateDir, runId, role, gated.child.pid, inst.identify);
  } catch (error) {
    gated.abort();
    throw error;
  }
  gated.release();
}

/**
 * Start the scripted node host (`scripted-node.ts`) on a healthy gateway, recorded
 * like the gateway, and pair it: its device request and then its command
 * approval, each found by what it must be and approved by id. Runs inside
 * `start`, under its lock.
 */
async function startScriptedNode(
  inst: DevInstance,
  runId: string,
  ports: InstancePorts,
): Promise<void> {
  const connection = readDevConnection(inst.connectionFile);
  if (!connection) throw new Error(`${label(inst)} has no connection file`);
  const dir = scriptedNodeDir(inst.stateDir);
  assertInside(dir, inst.stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nodeLog = openSync(join(inst.runDir, "node.log"), "w");
  spawnRecorded(inst, runId, "node", () =>
    inst.runner.spawnNodeGated(
      scriptedNodeArgs(ports.gatewayPort),
      scriptedNodeEnv(inst.stateDir, connection.token),
      { stdio: ["ignore", nodeLog, nodeLog] },
    ),
  );
  closeSync(nodeLog);
  const json = async (args: string[]) =>
    JSON.parse(await must(inst, [...args, "--json"])) as unknown;
  let device: { requestId: string; deviceId: string } | null = null;
  await waitFor(
    `${SCRIPTED_NODE_NAME}'s pairing request`,
    async () => (device = nodeDeviceRequest(await json(["devices", "list"]))) !== null,
    120_000,
  );
  await mustApprove(inst, "devices", device!.requestId, device!.deviceId);
  let request: string | null = null;
  await waitFor(
    `${SCRIPTED_NODE_NAME}'s command approval request`,
    async () =>
      (request = nodeCommandRequest(await json(["nodes", "pending"]), device!.deviceId)) !== null,
    120_000,
  );
  await mustApprove(inst, "nodes", request!, device!.deviceId);
}

const RUN_ID_PATTERN = /^[0-9a-f]{48}$/;

/**
 * The only way to start the gateway: on a state folder this command has just
 * created empty. The tool's own gateway is stopped and its state deleted first;
 * foreign state, and state whose processes this checkout cannot prove its own,
 * is refused untouched. Ends with a seeded, verified gateway. `runId` lets a
 * caller that must clean up later (the end-to-end tests) know it in advance.
 */
export async function start(
  inst: DevInstance,
  options: {
    seed?: boolean;
    runId?: string;
    plugins?: string[];
    accounts?: boolean;
    firstBot?: boolean;
    defaultLocalPairing?: boolean;
    /** A paired machine: the gateway's own node host (`scripted-node.ts`); named instances only. */
    node?: boolean;
    /** The bot-browser plugin's window (`StartOptions.renewTimeoutMs`). */
    renewTimeoutMs?: number;
    /** The stand-in image provider (`StartOptions.images`). */
    images?: boolean;
    /** The message tool for every bot (`StartOptions.messageTool`). */
    messageTool?: boolean;
    /** The computer tool for every bot (`StartOptions.computer`). */
    computer?: boolean;
    /** The gateway's HTTP API (`StartOptions.httpApi`). */
    httpApi?: boolean;
    /** The background skill review (`StartOptions.skillReview`). */
    skillReview?: boolean;
    /** No stand-in coding agent (`StartOptions.noCodingAgent`). */
    noCodingAgent?: boolean;
    /** The stand-in for T3 Code's tool server (`StartOptions.t3Code`). */
    t3Code?: boolean;
    /** T3 Code's tools with the app's own entry (`StartOptions.t3CodeSignIn`). */
    t3CodeSignIn?: boolean;
    iosT3ProofCa?: string;
    iosT3ProofOrigin?: string;
    /** The gateway's own browser without a plugin (`StartOptions.browser`). */
    browser?: boolean;
    /** Plugins the desktop app carries, installed through its install engine (install-plugin.ts). */
    installPlugins?: string[];
    /** The npm beside the gateway's Node on its `PATH` (`StartOptions.withNpm`). */
    withNpm?: boolean;
    /** What listens on the instance's desktop port (`StartOptions.desktop`). */
    desktop?: "account" | "password" | "none";
  } = {},
): Promise<void> {
  assertInstanceStateDir(inst.stateDir, inst.name, inst.home);
  if (options.node && inst.name === null) {
    throw new Error("the default instance never has a paired machine; use --instance <name>");
  }
  const runId = options.runId ?? newRunId();
  if (!RUN_ID_PATTERN.test(runId)) throw new Error("--run-id must be 48 lowercase hex digits");
  if ((options.accounts || options.firstBot) && inst.name === null) {
    throw new Error("the default instance never has scripted accounts; use --instance <name>");
  }
  if (options.defaultLocalPairing && inst.name === null) {
    throw new Error(
      "the default instance always requires explicit pairing; use --instance <name> with --default-local-pairing",
    );
  }
  if (options.messageTool && inst.name === null) {
    throw new Error("the default instance never offers the message tool; use --instance <name>");
  }
  if (options.computer && inst.name === null)
    throw new Error("the default instance never offers the computer tool; use --instance <name>");
  if (options.httpApi && inst.name === null) {
    throw new Error("the default instance never serves the HTTP API; use --instance <name>");
  }
  if (options.skillReview && inst.name === null) {
    throw new Error("the default instance never reviews tasks for skills; use --instance <name>");
  }
  if (options.t3Code && inst.name === null) {
    throw new Error("the default instance never has the T3 Code stand-in; use --instance <name>");
  }
  let iosT3ProofAuthority: string | undefined;
  if (options.iosT3ProofCa || options.iosT3ProofOrigin) {
    const origin = URL.parse(options.iosT3ProofOrigin ?? "");
    const ownAddress = Object.values(networkInterfaces()).some((interfaces) =>
      interfaces?.some(
        (address) =>
          !address.internal && address.family === "IPv4" && address.address === origin?.hostname,
      ),
    );
    // The iPhone check proves its stand-in this way; the hosted T3 Code check, the real one.
    if (
      !mayTrustCheckName(inst.name) ||
      (inst.name?.startsWith("ios-") && !options.t3CodeSignIn) ||
      !options.iosT3ProofCa ||
      !origin ||
      origin.protocol !== "https:" ||
      origin.origin !== options.iosT3ProofOrigin ||
      Number(origin.port) < 49152 ||
      !ownAddress
    ) {
      throw new Error(
        "The T3 Code proof needs a named iPhone instance, its CA and its local HTTPS fixture.",
      );
    }
    iosT3ProofAuthority = origin.host;
  }
  if (options.t3CodeSignIn && inst.name === null)
    throw new Error("the default instance never offers T3 Code's tools; use --instance <name>");
  if (options.t3CodeSignIn && options.t3Code)
    throw new Error(
      "--with-t3-code-sign-in leaves the t3code entry to the app; not with --with-t3-code",
    );
  if (options.installPlugins?.length && inst.name === null)
    throw new Error("the default instance loads no plugins; use --instance <name>");
  if (options.browser && inst.name === null)
    throw new Error("the default instance has no browser; use --instance <name>");
  if (!renewChoice(options.renewTimeoutMs)) {
    throw new Error(
      `--renew-timeout-ms must be one of ${BOT_BROWSER_CHOICES.renewTimeoutMs.join(", ")}`,
    );
  }
  for (const name of options.installPlugins ?? [])
    if (!(INSTALLABLE as readonly string[]).includes(name))
      throw new Error(
        `--install-plugin takes ${INSTALLABLE.join(", ")}, not ${JSON.stringify(name)}`,
      );
  const startOptions: StartOptions = {
    ...(options.accounts || options.firstBot ? { accounts: true } : {}),
    ...(options.firstBot ? { firstBot: true } : {}),
    ...(options.defaultLocalPairing ? { defaultLocalPairing: true } : {}),
    ...(options.renewTimeoutMs !== undefined ? { renewTimeoutMs: options.renewTimeoutMs } : {}),
    ...(options.images ? { images: true } : {}),
    ...(options.messageTool ? { messageTool: true } : {}),
    ...(options.computer ? { computer: true } : {}),
    ...(options.httpApi ? { httpApi: true } : {}),
    ...(options.skillReview ? { skillReview: true } : {}),
    ...(options.noCodingAgent ? { noCodingAgent: true } : {}),
    ...(options.t3Code ? { t3Code: true } : {}),
    ...(options.t3CodeSignIn ? { t3CodeSignIn: true } : {}),
    ...(options.browser ? { browser: true } : {}),
    ...(options.installPlugins?.length
      ? { installPlugins: [...new Set(options.installPlugins)] as (typeof INSTALLABLE)[number][] }
      : {}),
    ...(npmWanted(options) ? { withNpm: true } : {}),
    ...(options.desktop && options.desktop !== "account" ? { desktop: options.desktop } : {}),
  };
  // A test's stand-ins, refused here if they name a folder outside the temporary folder.
  const standIns = standInsDir(process.env);
  if (standIns) startOptions.standIns = standIns;
  // Refused before anything changes: a name that is not this checkout's own
  // plugin, or whose addition breaks the rule for plugins.
  const plugins = loadPlugins(inst, options.plugins ?? []);
  const both = plugins.find((plugin) =>
    (startOptions.installPlugins as string[] | undefined)?.includes(plugin.id),
  );
  if (both) {
    throw new Error(
      `${both.id} is loaded with --with-plugin and installed with --install-plugin; start with one of them`,
    );
  }
  const signIns = plugins.filter((plugin) => plugin.providers.length > 0);
  if (signIns.length > 0 && !startOptions.accounts) {
    throw new Error(
      `plugin ${signIns[0]!.name} declares sign-ins for the scripted account providers; start with --with-accounts`,
    );
  }
  const browserBots = plugins.find((plugin) => plugin.botBrowsers)?.botBrowsers?.bots ?? [];
  // A browser runs with a plugin's bot browsers, or with `--with-browser` alone.
  const browsing = browserBots.length > 0 || startOptions.browser === true;
  if (options.renewTimeoutMs !== undefined && browserBots.length === 0) {
    throw new Error("--renew-timeout-ms needs a plugin that gives bots browsers (--with-plugin)");
  }
  const browserPortsOf = (ports: InstancePorts) => {
    const { pagesPort, defaultCdpPort, botCdpPorts } = browserPorts(ports, browserBots);
    return [pagesPort, defaultCdpPort, ...botCdpPorts];
  };
  // Found before anything changes, so a missing Chromium refuses the start.
  if (browsing) developmentChromium(inst.checkout);
  const runner = inst.runner;
  await withInstanceLock(inst, async () => {
    if (ownership(inst.stateDir) === "foreign") throw new ForeignStateError(inst.stateDir);
    assertNotInUse(inst);
    await stopLocked(inst);
    const blocked = await deletionRefusal(inst);
    if (blocked) throw new StateInUseError(blocked);
    const selfIdentity = ownIdentity(inst.identify);
    // Ports are chosen and recorded in the new marker under one lock, so two
    // starts on this machine never take the same ones.
    const ports = await withLock(
      portLockPath(inst.home),
      async () => {
        const picked =
          inst.name === null
            ? DEFAULT_PORTS
            : await choosePorts(inst.name, inst.home, undefined, [
                ...browserPortOffsets(browserBots.length),
                DESKTOP_PORT_OFFSET,
                ...(startOptions.t3CodeSignIn ? [T3_CODE_PORT_OFFSET] : []),
              ]);
        for (const port of [
          picked.gatewayPort,
          picked.providerPort,
          picked.gatewayPort + DESKTOP_PORT_OFFSET,
          ...(browsing ? browserPortsOf(picked) : []),
          ...(startOptions.t3CodeSignIn ? [t3CodePort(picked)] : []),
        ]) {
          if (await inst.listening(port)) {
            throw new Error(`port ${port} is in use by a process this tool did not start`);
          }
        }
        prepareFreshState(
          inst.stateDir,
          runId,
          {
            instance: inst.name,
            ...picked,
            checkout: inst.checkout,
            startPid: process.pid,
            startIdentity: selfIdentity,
          },
          inst.identify,
        );
        return picked;
      },
      { what: "the dev-gateway port lock" },
    );
    writeState(inst, {
      runId,
      instance: inst.name,
      checkout: inst.checkout,
      ...ports,
      startedAt: new Date().toISOString(),
    });
    runner.freshRunId = runId;
    try {
      for (const plugin of plugins) {
        console.log(trustedCodeNotice(plugin));
        copyPlugin(plugin, inst.stateDir, PLUGIN_RULE);
      }
      if (startOptions.withNpm) runner.giveNpm();
      writeFileAtomic(
        pluginsFile(inst),
        `${JSON.stringify(plugins.map(({ name, digest }) => ({ name, digest })))}\n`,
      );
      // The config is written for the version the start's program is.
      startOptions.openclaw = runner.openclawVersion();
      writeFileAtomic(startOptionsFile(inst), `${JSON.stringify(startOptions)}\n`);
      writeFreshConfig(inst, ports, runId, plugins, startOptions);
      const providerLog = openSync(join(inst.runDir, "provider.log"), "w");
      spawnRecorded(inst, runId, "provider", () =>
        gatedSpawn(
          inst.spawn,
          process.execPath,
          [fileURLToPath(new URL("./provider-main.ts", import.meta.url))],
          {
            detached: true,
            stdio: ["ignore", providerLog, providerLog],
            env: {
              ...providerEnv(process.env, ports.providerPort),
              ...(inst.name?.startsWith("ios-")
                ? { SCRIPTED_STREAM_HOLD_FILE: join(inst.runDir, IOS_STREAM_HOLD_FILE) }
                : {}),
              // The background skill review's answers, on an instance that reviews.
              ...(startOptions.skillReview ? { SCRIPTED_SKILL_REVIEW: "1" } : {}),
              // The computer Host Desktop attaches to, on the port the config names.
              ...(startOptions.desktop === "none"
                ? {}
                : {
                    SCRIPTED_DESKTOP_PORT: String(ports.gatewayPort + DESKTOP_PORT_OFFSET),
                    SCRIPTED_DESKTOP_RECORD: join(inst.runDir, DESKTOP_RECORD_FILE),
                    SCRIPTED_DESKTOP_KIND: startOptions.desktop ?? "account",
                  }),
              // The pages the development browser may open, when there is one.
              ...(browsing
                ? { SCRIPTED_PAGES_PORT: String(browserPorts(ports, browserBots).pagesPort) }
                : {}),
              // T3 Code's stand-in, signed in to over HTTP (t3-code-http.ts).
              ...(startOptions.t3CodeSignIn
                ? { SCRIPTED_T3_CODE_PORT: String(t3CodePort(ports)) }
                : {}),
              ...(iosT3ProofAuthority ? { SCRIPTED_T3_HTTPS_AUTHORITY: iosT3ProofAuthority } : {}),
            },
          },
        ),
      );
      closeSync(providerLog);
      await waitForStart(
        scriptedWatch(inst, "the scripted provider", ports.providerPort),
        SCRIPTED_START_MS,
      );
      if (browsing) {
        const { pagesPort } = browserPorts(ports, browserBots);
        await waitForStart(scriptedWatch(inst, "the scripted pages", pagesPort), SCRIPTED_START_MS);
      }
      if (startOptions.t3CodeSignIn) {
        await waitForStart(
          scriptedWatch(inst, "T3 Code's stand-in", t3CodePort(ports)),
          SCRIPTED_START_MS,
        );
        // Where a host of this checkout finds it (`readDevConnection`), once the instance is proven.
        writeFileAtomic(join(inst.runDir, T3_CODE_ADDRESS_FILE), `${t3CodeAddress(ports)}\n`);
      }

      const gatewayLog = openSync(join(inst.runDir, "gateway.log"), "w");
      spawnRecorded(inst, runId, "gateway", () =>
        runner.spawnGated(
          ["gateway", "run", "--port", String(ports.gatewayPort), "--bind", "loopback"],
          { stdio: ["ignore", gatewayLog, gatewayLog] },
          options.iosT3ProofCa,
        ),
      );
      closeSync(gatewayLog);
    } finally {
      // From here on OpenClaw runs only while this start's gateway is alive.
      runner.freshRunId = null;
    }
    // The lock is held until the gateway is healthy, sandboxed and seeded, so
    // no other command acts on an instance that is still starting.
    await waitForStart(
      {
        what: "the development gateway",
        exited: () => recordedExited(inst, "gateway"),
        health: () => gatewayHealth(inst),
        log: join(inst.runDir, "gateway.log"),
      },
      GATEWAY_START_MS,
    );
    // The first read after the health check, which a gateway slow to settle can leave unanswered
    // (#647): tried again as the seed's reads are, and its failure shows the gateway's log.
    await withLogTails(inst, "the start's exec policy check", () => assertExecDenied(inst));
    if (options.node) await startScriptedNode(inst, runId, ports);
    const marker = readMarker(inst.stateDir);
    console.log(
      `Development gateway (${label(inst)}) ready on ws://127.0.0.1:${ports.gatewayPort}`,
    );
    console.log(`  profile         openclaw ${profileArgs(inst.name).join(" ")}`);
    console.log(`  state           ${inst.stateDir}`);
    console.log(
      `  scripted model  http://127.0.0.1:${ports.providerPort}/v1 (pid ${marker?.providerPid})`,
    );
    console.log(`  gateway         pid ${marker?.gatewayPid}, logs in ${inst.runDir}`);
    if (options.node) {
      console.log(`  machine         ${SCRIPTED_NODE_NAME}, node host pid ${marker?.nodePid}`);
    }
    if (startOptions.t3CodeSignIn) console.log(`  T3 Code         ${t3CodeAddress(ports)}`);
    if (browsing) {
      const { pagesPort, botCdpPorts } = browserPorts(ports, browserBots);
      console.log(`  scripted pages  http://127.0.0.1:${pagesPort}/scripted/pages/sign-in`);
      browserBots.forEach((bot, i) =>
        console.log(`  browser         ${bot}: profile ${botProfile(bot)}, port ${botCdpPorts[i]}`),
      );
    }
    // Pip's workspace holds a picture and a git checkout for the Work pane's Files tab,
    // seeded or not: the scenario check reads the picture on an unseeded instance.
    if (!options.firstBot) {
      const filesWorkspace = join(inst.stateDir, "workspaces", FILES_BOT);
      assertInside(filesWorkspace, inst.stateDir);
      seedWorkspaceFiles(filesWorkspace);
      // Unseeded starts are for checks that need a running gateway, not its data.
      if (options.seed !== false) await seed(inst);
    }
    for (const plugin of options.installPlugins ?? []) await installCarried(inst, plugin);
  });
}

/** Whether a start gives its gateway npm: asked for, or implied by an install. */
export const npmWanted = (options: { withNpm?: boolean; installPlugins?: string[] }) =>
  Boolean(options.withNpm || options.installPlugins?.length);

/** The scopes the install engine writes with: full control, as the app asks for at pairing. */
const INSTALL_SCOPES = ["operator.admin", "operator.read", "operator.write"];
/**
 * The install client's connect, its approval by the gateway's own command line included, as
 * e2e/plugin-install.spec.ts's: on a loaded machine that takes minutes, not 60 s.
 */
const INSTALL_CONNECT_MS = 240_000;

/** The install engine's records on an instance: in its own state folder, gone with it at a reset. */
export const installRecordsFile = (inst: { stateDir: string }) =>
  join(inst.stateDir, "clawtrate-plugin-installs.json");

/** How `installCarried` reaches the gateway: a paired client of its own, unpaired afterwards. */
export type InstallIo = {
  open(inst: DevInstance): Promise<OperatorSession>;
  unpair(inst: DevInstance, deviceId: string): Promise<unknown>;
};
const INSTALL_IO: InstallIo = {
  open: (inst) =>
    openOperator(inst, "Clawtrate plugin install", INSTALL_SCOPES, [], INSTALL_CONNECT_MS),
  unpair: (inst, deviceId) => must(inst, ["devices", "remove", deviceId]),
};

/**
 * Installs `plugin`, packed from the checkout, through the desktop app's install engine on a
 * paired admin connection of its own, which it unpairs afterwards (install-plugin.ts). The
 * engine's record of the attempt is kept in the instance's state folder, so a run that lost a
 * reply is resumed by the next one on the same instance (`install-plugin`), never started over.
 */
export async function installCarried(
  inst: DevInstance,
  plugin: string,
  io: InstallIo = INSTALL_IO,
): Promise<PluginOutcome> {
  const packed = packCarried(inst.checkout, join(inst.runDir, "carried-plugins"), plugin);
  const op = await io.open(inst);
  try {
    const outcome = await installPlugin(op, packed, recordFile(installRecordsFile(inst)));
    console.log(describeOutcome(plugin, op.serverVersion, outcome));
    if (outcome.kind !== "enabled") process.exitCode = 1;
    return outcome;
  } finally {
    await op.close();
    await io
      .unpair(inst, op.deviceId)
      .catch((error: unknown) =>
        console.log(`Could not unpair the install client: ${String(error)}`),
      );
  }
}

/**
 * `install-plugin <plugin>` on a running named instance: records the plugin with the start's
 * options first, so the config contract accepts its entry, then installs it or resumes the
 * attempt an earlier run left. All of it under the instance's lifecycle lock, as a start
 * installs: a stop or reset waits for it, and so does another install, whose record it would
 * otherwise read and write at the same time (#1401, 15).
 */
export async function installOnRunning(
  inst: DevInstance,
  plugin: string,
  io: InstallIo = INSTALL_IO,
): Promise<void> {
  if (inst.name === null)
    throw new Error("install-plugin is for a named instance; use --instance <name>");
  await withInstanceLock(inst, () => installOnRunningLocked(inst, plugin, io));
}

async function installOnRunningLocked(
  inst: DevInstance,
  plugin: string,
  io: InstallIo,
): Promise<void> {
  const refusal = inst.runner.refusal();
  if (refusal) throw new Error(refusal);
  if (recordedPlugins(inst).some((loaded) => loaded.id === plugin))
    throw new Error(
      `${plugin} is loaded with --with-plugin on ${label(inst)}; it can't be installed too`,
    );
  const options = recordedStartOptions(inst);
  if (!options.withNpm)
    throw new Error(`${label(inst)} has no npm; start it with --install-plugin or --with-npm`);
  const installed = new Set(options.installPlugins ?? []);
  installed.add(plugin as (typeof INSTALLABLE)[number]);
  writeFileAtomic(
    startOptionsFile(inst),
    `${JSON.stringify({ ...options, installPlugins: [...installed] })}\n`,
  );
  await installCarried(inst, plugin, io);
}

/**
 * Direct children of a process, each with its identity at the time it was
 * listed. A child that cannot be listed or identified is not signalled later.
 */
function childProcesses(pid: number, identify: Identify): { pid: number; identity: string }[] {
  const result = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8", timeout: 5000 });
  if (result.error || (result.status !== 0 && result.status !== 1)) {
    console.log(`Could not list the children of pid ${pid}; none of them will be signalled`);
    return [];
  }
  return result.stdout
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter(validPid)
    .flatMap((child) => {
      const found = identify(child);
      return found.state === "alive" ? [{ pid: child, identity: found.identity }] : [];
    });
}

type StopTarget = { role: string; pid: number; identity: string; port?: number };

/** How long a stopped process's port may stay open once its PID is gone. */
export const PORT_RELEASE_MS = 10_000;

/**
 * Wait until nothing listens on the port a stopped process held. Its PID can
 * look gone before its sockets are closed: a gateway killed while its threads
 * are busy can show as a zombie while its last threads still hold its
 * listening socket. Null once the port is closed; what is wrong, naming the
 * process and the port, when it is still open after `inst.portReleaseMs`.
 */
async function portReleased(inst: DevInstance, target: StopTarget): Promise<string | null> {
  if (target.port === undefined) return null;
  const deadline = Date.now() + inst.portReleaseMs;
  while (await inst.listening(target.port)) {
    if (Date.now() >= deadline) {
      return `the ${target.role} (pid ${target.pid}) has exited, but its port ${target.port} is still open after ${inst.portReleaseMs / 1000} s`;
    }
    await sleep(100);
  }
  return null;
}

/**
 * The development browser's processes on an instance: Chromium and its
 * helpers, found by an argument naming the instance's own browser folder
 * (`--user-data-dir=<state>/browser/…`, a helper's `--database=…`). A helper
 * can outlive the browser and leave the gateway's process tree, so it is
 * found by its arguments, not by its parent. A process that merely mentions
 * the folder otherwise is not one of them.
 */
export function browserProcesses(
  stateDir: string,
  rows: { pid: number; command: string }[],
): number[] {
  const folder = `${stateDir}/browser/`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const argument = new RegExp(`(?:^|\\s)--[a-z][a-z0-9-]*=${folder}`);
  return rows
    .filter((row) => row.pid !== process.pid && argument.test(row.command))
    .map((row) => row.pid);
}

/** Every process with its full command line, or null when `ps` cannot say. */
export function listProcesses(): { pid: number; command: string }[] | null {
  const result = spawnSync("ps", ["-axww", "-o", "pid=,command="], {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  return result.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), command: match[2]! }] : [];
  });
}

/** The process can exit after its identity was checked and before the signal arrives. */
function signalIfPresent(pid: number, signal: NodeJS.Signals): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** How long the browser's processes get to exit by themselves, then after each signal. */
export const BROWSER_EXIT_WAITS = { own: 10_000, term: 5_000, kill: 3_000 };

/**
 * Wait until none of the instance's browser processes is left: first for
 * them to exit with their browser, then stopping those still there, each by
 * PID and only while it is still the process that was listed. True once none
 * is left; false when that could not be confirmed.
 */
export async function settleBrowserProcesses(
  inst: { stateDir: string; name: string | null; identify: Identify },
  waits = BROWSER_EXIT_WAITS,
): Promise<boolean> {
  const find = () => {
    const rows = listProcesses();
    if (!rows) return null;
    return browserProcesses(inst.stateDir, rows).flatMap((pid) => {
      const found = inst.identify(pid);
      return found.state === "alive" ? [{ pid, identity: found.identity }] : [];
    });
  };
  let left = find();
  if (left === null) {
    console.log(`Could not list processes to find the browser of ${label(inst)}`);
    return false;
  }
  if (left.length === 0) return true;
  const waitGone = async (ms: number) => {
    const deadline = Date.now() + ms;
    while (left!.length > 0 && Date.now() < deadline) {
      await sleep(200);
      left = find() ?? left;
    }
  };
  const count = left.length;
  await waitGone(waits.own);
  let stopped = 0;
  for (const [signal, ms] of [
    ["SIGTERM", waits.term],
    ["SIGKILL", waits.kill],
  ] as const) {
    if (left.length === 0) break;
    for (const proc of left) {
      if (processState(proc.pid, proc.identity, inst.identify) === "alive") {
        if (signalIfPresent(proc.pid, signal)) stopped += 1;
      }
    }
    await waitGone(ms);
  }
  if (left.length > 0) {
    console.log(
      `Could not confirm that the browser processes of ${label(inst)} stopped (pids ${left.map((p) => p.pid).join(", ")})`,
    );
    return false;
  }
  console.log(
    stopped > 0
      ? `Stopped the browser's leftover processes of ${label(inst)} (${stopped} signals)`
      : `Waited for the browser's ${count} processes of ${label(inst)} to exit`,
  );
  return true;
}

/**
 * Stop one proven process: its identity is checked again right before every
 * signal, so a PID the system reused is never signalled. Its direct children
 * are listed while it is still the proven parent, and each is signalled only
 * if it is still that same process. Returns false when its end could not be
 * confirmed.
 */
async function stopProcess(target: StopTarget, identify: Identify): Promise<boolean> {
  const state = () => processState(target.pid, target.identity, identify);
  if (state() !== "alive") return state() === "dead";
  const children = childProcesses(target.pid, identify);
  if (state() !== "alive") return state() === "dead";
  signalIfPresent(target.pid, "SIGTERM");
  // A lookup can fail for a moment while a process exits, so the wait goes on
  // through "unknown"; only a process proven alive is ever killed.
  const settled = async (ms: number) => {
    const deadline = Date.now() + ms;
    let now = state();
    while (now !== "dead" && Date.now() < deadline) {
      await sleep(200);
      now = state();
    }
    return now;
  };
  let forced = false;
  if ((await settled(15_000)) === "alive") {
    forced = signalIfPresent(target.pid, "SIGKILL");
    await settled(5_000);
  }
  if (state() !== "dead") {
    console.log(
      `Signalled the ${target.role} (pid ${target.pid}) but could not confirm it stopped`,
    );
    return false;
  }
  console.log(
    `Stopped the ${target.role} (pid ${target.pid})${forced ? " after a forced kill" : ""}`,
  );
  for (const child of children) {
    if (
      processState(child.pid, child.identity, identify) === "alive" &&
      signalIfPresent(child.pid, "SIGTERM")
    ) {
      console.log(`Stopped a leftover child of the ${target.role} (pid ${child.pid})`);
    }
  }
  return true;
}

/**
 * Stop the processes of this checkout's run of the instance, with the
 * lifecycle lock held. A process is signalled only when the folder is the
 * tool's own, its marker is valid, the marker's run id, instance and checkout
 * agree with this checkout's run file, and the live process has the PID and
 * start time the marker recorded at spawn. Anything else is refused, says what
 * disagrees, and signals nothing.
 */
async function stopLocked(inst: DevInstance): Promise<void> {
  if (!lstatOrNull(inst.runFile)) {
    forgetStandInAddress(inst);
    console.log(
      `Nothing to stop: this checkout has no running processes on record for ${label(inst)}.`,
    );
    return;
  }
  const refuse = (why: string): never => {
    throw new StateInUseError(`Not stopping ${label(inst)}: ${why}. Nothing was signalled.`);
  };
  const run = readRunRecord(inst.runFile);
  if (!run) {
    refuse(
      `${inst.runFile} is not a run file this version of the tool wrote. ` +
        "Stop its processes yourself if they are still running, then delete it",
    );
  }
  const owner = ownership(inst.stateDir);
  if (owner === "foreign") throw new ForeignStateError(inst.stateDir);
  const marker = owner === "owned" ? readMarker(inst.stateDir)! : null;
  if (!marker || marker.runId !== run!.runId) {
    // The folder is gone or holds another run: the file proves nothing about
    // any process, so it is dropped and nothing is signalled.
    rmSync(inst.runFile, { force: true });
    forgetStandInAddress(inst);
    console.log(
      `Discarded this checkout's stale run file for ${label(inst)}: ` +
        `${marker ? "its folder now holds another run" : "its folder is gone"}. Nothing was signalled.`,
    );
    return;
  }
  const problems = markerProblems(marker, inst.name);
  if (problems.length > 0) refuse(`its marker cannot be trusted: ${problems.join("; ")}`);
  if (!runMatches(run, marker, inst.name, inst.checkout)) {
    refuse(
      `this checkout's run file and the marker disagree (run file: instance ${JSON.stringify(run!.instance)}, ` +
        `checkout ${run!.checkout}; marker: instance ${JSON.stringify(marker.instance ?? null)}, ` +
        `checkout ${marker.checkout}; this checkout: ${inst.checkout})`,
    );
  }
  const targets: StopTarget[] = [];
  /** Recorded processes already gone, perhaps ended by an earlier stop: only their ports are checked. */
  const exited: StopTarget[] = [];
  for (const role of ["node", "gateway", "provider"] as const) {
    // A start without `--with-node` records no node.
    if (role === "node" && marker.nodePid === undefined) continue;
    const pid = marker[`${role}Pid`];
    const identity = marker[`${role}Identity`];
    const verdict = processVerdict(pid, identity, inst.identify);
    if (verdict.state === "unknown") {
      refuse(
        `could not determine whether its ${role} (pid ${String(pid)}) is running: ${verdict.reason}`,
      );
    }
    if (verdict.state !== "alive" && verdict.state !== "dead") continue;
    // The node host listens on no port of its own.
    const port = role === "node" ? undefined : marker[`${role}Port`];
    const target = { role, pid: pid!, identity: identity!, ...(port ? { port } : {}) };
    (verdict.state === "alive" ? targets : exited).push(target);
  }
  // What the gateway holds at the end of its use, before it and its children go.
  const gateway = targets.find((target) => target.role === "gateway");
  if (gateway) reportChildren(gateway.pid, (line) => console.log(`  gateway ${line}`));
  let confirmed = true;
  const openPorts: string[] = [];
  // Stopped means its PID is gone and so is its listener: a reset checks the port next.
  // Only a process proven alive is signalled; one already gone has only its port waited for.
  for (const target of [...targets, ...exited]) {
    if (targets.includes(target) && !(await stopProcess(target, inst.identify))) {
      confirmed = false;
      continue;
    }
    const open = await portReleased(inst, target);
    if (open) openPorts.push(open);
  }
  if (openPorts.length > 0) confirmed = false;
  // The gateway's browser and its helpers go with it, but not always at once.
  if (confirmed) confirmed = await settleBrowserProcesses(inst);
  if (!confirmed) {
    throw new StateInUseError(
      `${label(inst)}: could not confirm that every process stopped; its records are kept.` +
        (openPorts.length > 0 ? ` ${openPorts.join("; ")}.` : ""),
    );
  }
  rmSync(inst.runFile, { force: true });
  forgetStandInAddress(inst);
}

/** T3 Code's stand-in goes with the run, so no later run finds its address. */
function forgetStandInAddress(inst: DevInstance): void {
  rmSync(join(inst.runDir, T3_CODE_ADDRESS_FILE), { force: true });
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Stop the processes this checkout started for the instance, once proven. Nothing else. */
export async function stop(inst: DevInstance): Promise<void> {
  await withInstanceLock(inst, () => stopLocked(inst));
}

/**
 * Stop, then delete the instance's state folder, if it is the tool's own, its
 * marker names this instance and nothing can still be running on it. Foreign
 * state is left alone. Only this one instance is affected. With `runId`, only
 * the folder of that run is removed.
 */
export async function reset(inst: DevInstance, options: { runId?: string } = {}): Promise<void> {
  assertInstanceStateDir(inst.stateDir, inst.name, inst.home);
  if (options.runId !== undefined && !RUN_ID_PATTERN.test(options.runId)) {
    throw new Error("--run-id must be 48 lowercase hex digits");
  }
  await withInstanceLock(inst, async () => {
    const owner = ownership(inst.stateDir);
    if (owner === "foreign") throw new ForeignStateError(inst.stateDir);
    if (owner === "owned" && options.runId !== undefined) {
      const runId = readMarker(inst.stateDir)!.runId;
      if (runId !== options.runId) {
        throw new StateInUseError(
          `${label(inst)} (${inst.stateDir}) holds another run than ${options.runId}. Nothing was changed.`,
        );
      }
    }
    assertNotInUse(inst);
    await stopLocked(inst);
    if (ownership(inst.stateDir) === "owned") {
      // Also a browser left by a gateway that is gone: nothing of it may outlive its folder.
      if (!(await settleBrowserProcesses(inst))) {
        throw new StateInUseError(
          `${label(inst)} (${inst.stateDir}): its browser's processes are still running. Nothing was deleted.`,
        );
      }
      const blocked = await deletionRefusal(inst);
      if (blocked) throw new StateInUseError(blocked);
      rmSync(inst.stateDir, { recursive: true });
      console.log(`Removed ${inst.stateDir}`);
    }
    rmSync(inst.connectionFile, { force: true });
    if (inst.name !== null) rmSync(inst.runDir, { recursive: true, force: true });
  });
}

/** The gateway's children, and a warning when its coding-agent servers last too long (#845). */
function reportChildren(gatewayPid: number, log: (line: string) => void): void {
  const { line, warning } = childrenReport(readProcessTable(), gatewayPid);
  log(`${"children".padEnd(12)}${line}`);
  if (warning) log(`${"warning".padEnd(12)}${warning}`);
}

/** Report what is running. OpenClaw is asked only when the guard allows it. */
export async function status(
  inst: DevInstance,
  log: (line: string) => void = console.log,
): Promise<void> {
  const runner = inst.runner;
  const connection = readDevConnection(inst.connectionFile);
  const owner = ownership(runner.stateDir);
  log(`instance    ${inst.name ?? "(default)"}`);
  log(`state dir   ${runner.stateDir} (${owner})`);
  if (connection)
    log(`desktop     127.0.0.1:${Number(new URL(connection.url).port) + DESKTOP_PORT_OFFSET}`);
  const marker = owner === "owned" ? readMarker(runner.stateDir) : null;
  for (const role of ["provider", "gateway", "node"] as const) {
    if (role === "node" && marker?.nodePid === undefined && marker?.nodePending !== true) continue;
    const pid = marker?.[`${role}Pid`];
    const state =
      marker?.[`${role}Pending`] === true
        ? "pending"
        : processState(pid, marker?.[`${role}Identity`], inst.identify);
    const shown =
      state === "alive"
        ? `running, pid ${pid}`
        : state === "unknown"
          ? `unknown (pid ${String(pid)})`
          : state === "pending"
            ? "being started"
            : "stopped";
    log(`${role.padEnd(12)}${shown}`);
    if (role === "gateway" && state === "alive") reportChildren(pid!, log);
  }
  const inUse = inUseRefusal(
    runner.stateDir,
    inst.name,
    readRunRecord(runner.runFile),
    inst.checkout,
    inst.identify,
  );
  if (inUse) log(`in use      ${inUse}`);
  const refusal = runner.refusal();
  if (refusal) log(`healthy     no (not checked: ${refusal})`);
  else log(`healthy     ${(await gatewayHealthy(inst)) ? "yes" : "no"}`);
  if (connection) log(`url         ${connection.url}`);
}

/** A failed OpenClaw command, named with its profile, and what it printed. */
const failure = (inst: DevInstance, args: string[], result: RunResult) =>
  new Error(
    `openclaw ${profileArgs(inst.name).join(" ")} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`,
  );

async function must(inst: DevInstance, args: string[]): Promise<string> {
  const result = await inst.runner.run(args);
  if (result.status !== 0) throw failure(inst, args, result);
  return result.stdout;
}

/**
 * OpenClaw's CLI gave up on the gateway: it timed out, lost the connection, or never finished
 * connecting. Its words don't say whether the gateway carried the request out (#907). Both pinned
 * versions end such a failure with "OpenClaw took too long to respond.", "Lost the connection to
 * OpenClaw." or "Couldn't connect to OpenClaw."; `devices list` and `gateway call` print a
 * `gateway_transport_error` instead, and the nodes commands a `cli_error` that says "gateway
 * timeout after <ms>ms" before the same line. A connection the gateway refuses, such as a token
 * mismatch, prints none of these.
 */
export function cliGaveUp(output: string): boolean {
  return (
    /OpenClaw took too long to respond|Lost the connection to OpenClaw|Couldn't connect to OpenClaw|gateway timeout after \d+ ?ms/.test(
      output,
    ) || isTransportFailure(output)
  );
}

/** The CLI's answer for a request id that isn't pending: unknown, or approved already. */
export function noPendingRequest(output: string): boolean {
  return /No pending device request matches|Unknown node pairing requestId/.test(output);
}

/**
 * One `openclaw <devices|nodes> approve <requestId>`, given `timeoutMs` for each of the two
 * gateway calls it makes (a pairing list, then the approve). Not approved, with what it printed,
 * when the CLI gave up on the gateway. On a `retry`, any failure is not approved, and the caller's
 * next look decides: the call that gave up may have approved the request ("not pending"), and when
 * the CLI's own pairing list times out it swallows that and sends the approve without the scopes
 * the request asks for, which the gateway refuses (2026.10.6 prints only "The CLI command
 * failed."). A real refusal, such as a token the gateway rejects, fails that look. A first call
 * for an id `listed` just before is not approved, too, when it says the request isn't pending.
 * Any other failure of a first call is a refusal and throws with the CLI's output, as do the
 * guard's refusal and a missing program, which the runner throws before OpenClaw runs.
 */
export async function approveCall(
  inst: DevInstance,
  kind: "devices" | "nodes",
  requestId: string,
  timeoutMs: number,
  retry: boolean,
  listed = false,
): Promise<Approval> {
  const args = [kind, "approve", requestId, "--timeout", String(Math.round(timeoutMs))];
  const result = await inst.runner.run(args);
  if (result.status === 0) return { approved: true };
  const output = `${result.stdout}${result.stderr}`;
  if (retry || cliGaveUp(output) || (listed && noPendingRequest(output))) {
    return { approved: false, output: failure(inst, args, result).message };
  }
  throw failure(inst, args, result);
}

/**
 * Where request `requestId` stands, read with the CLI given `timeoutMs`: still pending, approved
 * at or after `since` (a paired row for `id`, the device or node it is for, whose `approvedAtMs`
 * is that late), or gone. Devices come from `devices list`. Nodes come from the gateway's
 * `node.pair.list`, whose paired rows are nodes whose commands were approved; `nodes list` also
 * merges in every node whose device is paired.
 */
async function pairingState(
  inst: DevInstance,
  kind: "devices" | "nodes",
  requestId: string,
  id: string | undefined,
  timeoutMs: number,
  since: number,
): Promise<"pending" | "approved" | "gone"> {
  type Row = Record<string, unknown>;
  const ms = String(Math.round(timeoutMs));
  const args =
    kind === "devices"
      ? ["devices", "list", "--json", "--timeout", ms]
      : ["gateway", "call", "node.pair.list", "--params", "{}", "--json", "--timeout", ms];
  const list = parseJsonOutput<{ pending?: Row[]; paired?: Row[] }>(await must(inst, args));
  if ((list.pending ?? []).some((row) => row.requestId === requestId)) return "pending";
  const key = kind === "devices" ? "deviceId" : "nodeId";
  const approvedNow = (row: Row) =>
    id !== undefined &&
    row[key] === id &&
    typeof row.approvedAtMs === "number" &&
    row.approvedAtMs >= since;
  return (list.paired ?? []).some(approvedNow) ? "approved" : "gone";
}

/**
 * How one approval by id may take its time. The first approve call gives each of its two gateway
 * calls `firstApproveMs`, later ones `approveMs`, and each look `lookMs`; `startMs` is allowed for
 * the CLI's own start-up. After the first approve call, and the look after it, which always run,
 * a call starts only when it and the look it may need after it fit before the deadline.
 */
export type ApproveLimits = {
  limitMs: number;
  firstApproveMs: number;
  approveMs: number;
  lookMs: number;
  startMs: number;
};

/** The paired machine's approvals in `start`: 180 s, half a minute for each gateway call. */
export const NODE_APPROVAL: ApproveLimits = {
  limitMs: SEED_ANSWER_MS,
  firstApproveMs: 30_000,
  approveMs: 30_000,
  lookMs: CLI_DEFAULT_MS,
  startMs: 5_000,
};

/** How an approval by id ended: approved, or not, and why. A refusal throws. */
export type Settled = { approved: true } | { approved: false; why: string };

/**
 * Approve one pending request by id, for device or node `id`, read from a list just before. The
 * first approve call always runs. After a call that gave up it looks whether the gateway approved
 * (that first look always runs, too), and approves again, after a pause, only while the same
 * request is still pending; a look that gives up is made again after a pause. Calls after the first
 * two start only when they fit before `deadline` (see `ApproveLimits`). The id came from a list, so
 * a call saying the request isn't pending is looked at too: an earlier call, or another caller, may
 * have approved it. An approval counts from `since`, the start of the list that showed the request
 * pending, or from this attempt's start when no list is named.
 */
export async function approveById(
  inst: DevInstance,
  kind: "devices" | "nodes",
  requestId: string,
  id: string | undefined,
  options: { limits?: ApproveLimits; deadline?: number; clock?: Clock; since?: number } = {},
): Promise<Settled> {
  const limits = options.limits ?? NODE_APPROVAL;
  const clock = options.clock ?? realClock;
  const started = clock.now();
  const since = options.since ?? started;
  const deadline = options.deadline ?? started + limits.limitMs;
  const left = () => deadline - clock.now();
  const lookTakes = limits.lookMs + limits.startMs;
  const approveTakes = 2 * limits.approveMs + limits.startMs;
  const what = `${kind} request ${requestId}`;
  let calls = 0;
  let output = "";
  /** What the last look printed, while the looks after the last approve call have all given up. */
  let lookOutput = "";
  const unsettled = (more = ""): Settled => ({
    approved: false,
    why:
      [
        unsettledApproval(what, clock.now() - started, calls, output),
        ...(lookOutput ? [`The last look printed:\n${lookOutput.trim()}`] : []),
      ].join("\n") + more,
  });
  let result = await approveCall(inst, kind, requestId, limits.firstApproveMs, false, true);
  for (;;) {
    if (result.approved) return result;
    calls += 1;
    output = result.output;
    let state: "pending" | "approved" | "gone" | null = null;
    lookOutput = "";
    for (let looks = 0; state === null; looks += 1) {
      if (looks > 0) {
        if (left() < GIVE_UP_PAUSE_MS + lookTakes) return unsettled();
        await clock.sleep(GIVE_UP_PAUSE_MS);
      }
      try {
        state = await pairingState(inst, kind, requestId, id, limits.lookMs, since);
        lookOutput = "";
      } catch (error) {
        if (!cliGaveUp(String(error))) throw error;
        lookOutput = error instanceof Error ? error.message : String(error);
      }
    }
    if (state === "approved") return { approved: true };
    if (state === "gone") {
      return unsettled("\nThe request is no longer pending and was not approved.");
    }
    if (left() < GIVE_UP_PAUSE_MS + approveTakes + lookTakes) return unsettled();
    await clock.sleep(GIVE_UP_PAUSE_MS);
    result = await approveCall(inst, kind, requestId, limits.approveMs, true);
  }
}

/** `approveById` with the paired machine's limits, where anything but approved stops `start`. */
export async function mustApprove(
  inst: DevInstance,
  kind: "devices" | "nodes",
  requestId: string,
  id: string,
  clock?: Clock,
): Promise<void> {
  const settled = await approveById(inst, kind, requestId, id, clock ? { clock } : {});
  if (!settled.approved) throw new Error(settled.why);
}

/** A fixture RPC can take longer than the CLI's default on a loaded test runner. */
export async function callGateway<T>(
  inst: DevInstance,
  method: string,
  params: unknown,
): Promise<T> {
  return parseJsonOutput<T>(
    await must(inst, [
      "gateway",
      "call",
      method,
      "--params",
      JSON.stringify(params),
      "--json",
      "--timeout",
      "60000",
    ]),
  );
}

/** A gateway call that failed reaching or hearing from the gateway, not one the gateway refused. */
export function isTransportFailure(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  // The gateway client's own error, or the CLI's for a gateway it couldn't reach: commands
  // other than `gateway call`, such as `approvals get`, report that as a `cli_error`. They word
  // a connect the gateway didn't finish within the CLI's fixed 15 s as "gateway closed (4000):
  // connect timeout" (#883); `gateway call` reports the same as a transport error.
  return (
    /"type":\s*"gateway_transport_error"|Gateway not reachable at |gateway closed \(4000\): connect timeout/.test(
      text,
    ) || isConnectTimeout(error)
  );
}

/**
 * The CLI's own failure when its `connect` request to the gateway timed out (#1233). In OpenClaw
 * 2026.10.6, 2026.11.10 and 2026.11.11 the gateway client times that request out with
 * `GatewayClientRequestTimeoutError` and wraps it in an error whose message is its name and
 * words, and `gateway call` and `agent` print that message on stdout as their `cli_error`. They
 * send their own request only once the connect has finished, so it wasn't sent. A request that
 * timed out after the connect names its own method instead.
 */
const CONNECT_TIMED_OUT = "GatewayClientRequestTimeoutError: gateway request timeout for connect";

/**
 * A command that failed with `CONNECT_TIMED_OUT`: its output holds exactly one top-level `ok:
 * false` failure, of any type, and that one is a `cli_error` with exactly those words.
 */
function isConnectTimeout(error: unknown): boolean {
  const failures = commandFailures(error);
  return (
    failures.length === 1 &&
    failures[0]!.type === "cli_error" &&
    failures[0]!.message === CONNECT_TIMED_OUT
  );
}

/**
 * The waits between tries of a seed call the gateway didn't answer, about 3 minutes in all, each
 * try with its own 60 s timeout. On GitHub's Xcode runner the gateway answered the start's health
 * check and then, minutes later, timed out or refused the connection on the seed's first
 * `sessions.create` (#610).
 */
export const SEED_RETRY_DELAYS_MS: readonly number[] = [
  5_000, 10_000, 20_000, 40_000, 60_000, 60_000,
];

/**
 * `call`, tried again after each delay while it fails on transport, or while `approvals get` meets
 * the gateway's state owner changing (#1230); any other failure is thrown. Only for reads. A write
 * the gateway didn't answer may still be carried out, so the seed reads what it did before writing
 * again (`createSeedSession`, `runSeedTurn`).
 */
export async function retryOnTransport<T>(
  call: () => Promise<T>,
  options: {
    delays?: readonly number[];
    sleep?: (ms: number) => Promise<unknown>;
    log?: (line: string) => void;
    what?: string;
  } = {},
): Promise<T> {
  const delays = options.delays ?? SEED_RETRY_DELAYS_MS;
  const wait = options.sleep ?? sleep;
  const log = options.log ?? console.log;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const ownerChanged = isApprovalsOwnerChanged(error);
      if (!(ownerChanged || isTransportFailure(error)) || attempt >= delays.length) throw error;
      log(
        ownerChanged
          ? `  the gateway's state owner changed under ${options.what ?? "a call"}; asking again in ${delays[attempt]! / 1000} s`
          : `  the gateway didn't answer ${options.what ?? "a call"}; trying again in ${delays[attempt]! / 1000} s`,
      );
      await wait(delays[attempt]!);
    }
  }
}

/**
 * OpenClaw's two answers to a read of its agent database registry while another agent database is
 * being registered (#1075). In 2026.10.6, 2026.11.10 and 2026.11.11 the registry throws
 * `AgentDatabaseRegistryChangedError` with the first while a registration the read must wait for
 * has begun and not settled, and with the second when one settled during the read; `sessions.list`
 * and `chat.history` can meet either. It ends by itself when the registration settles, committed or
 * rolled back, and 2026.10.6's own session-store reads wait for that and read again. The gateway
 * sends the error as it sends any its handler throws: `UNAVAILABLE`, the class name before the
 * words, and no `retryable` of its own.
 */
export const REGISTRY_ANSWERS: readonly string[] = [
  "AgentDatabaseRegistryChangedError: Agent database registry ownership is changing during discovery",
  "AgentDatabaseRegistryChangedError: Agent database registry changed during discovery; retry the read.",
];

/**
 * The error a failed `gateway call` printed, as `must` throws it, or null. Only the CLI's own
 * failure counts: a top-level JSON object with `ok: false` whose `error` is a
 * `gateway_request_error`, so its code and message are read together. Other JSON in the output,
 * such as a warning with an `error` of its own, is skipped. With no such failure, or more than
 * one, it is null, and the failure is handled as it was before #1075.
 */
function gatewayError(error: unknown): Record<string, unknown> | null {
  const failures = commandFailures(error).filter(
    (failure) => failure.type === "gateway_request_error",
  );
  return failures.length === 1 ? failures[0]! : null;
}

/**
 * The `error` of each top-level JSON object with `ok: false` that a failed OpenClaw command
 * printed, as `must` throws it, in order; `{}` for one without an `error` object.
 */
function commandFailures(error: unknown): Record<string, unknown>[] {
  const text = error instanceof Error ? error.message : String(error);
  const failures: Record<string, unknown>[] = [];
  // Each top-level object begins a line: the command's line comes first, and its `--params`
  // don't begin one.
  const starts = /^\{/gm;
  for (let match = starts.exec(text); match; match = starts.exec(text)) {
    for (let end = text.indexOf("}", match.index); end >= 0; end = text.indexOf("}", end + 1)) {
      let answer: { ok?: unknown; error?: unknown } | null;
      try {
        answer = JSON.parse(text.slice(match.index, end + 1));
      } catch {
        continue;
      }
      if (answer?.ok === false)
        failures.push(
          typeof answer.error === "object" && answer.error !== null
            ? (answer.error as Record<string, unknown>)
            : {},
        );
      starts.lastIndex = end + 1;
      break;
    }
  }
  return failures;
}

/** A `gateway call` the gateway answered with one of `REGISTRY_ANSWERS`, as `must` throws it. */
export function isRegistryChanging(error: unknown): boolean {
  const failure = gatewayError(error);
  return (
    failure?.code === "UNAVAILABLE" &&
    typeof failure.message === "string" &&
    REGISTRY_ANSWERS.includes(failure.message)
  );
}

/**
 * How long one seed operation keeps reading again after `REGISTRY_ANSWERS`, from its first such
 * answer, and the waits it uses, one after the other across the operation's reads. 30 s is what
 * the seed gives that state, not how long it lasts: on the iPhone job that met it the gateway's
 * agent database opens took 1 to 5 s, one registration may wait up to OpenClaw's 10 s SQLite
 * admission limit, and a rollback, its settling and the next registration can add more.
 */
export const REGISTRY_ALLOWANCE_MS = 30_000;
export const REGISTRY_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

/**
 * Whether a read that failed with `error` is read again: after a wait when it is a registry answer
 * and the operation's allowance has room for the next wait, which this has waited out. Otherwise
 * false, and the failure is handled as it was before #1075.
 */
export type RegistryAllowance = (error: unknown, what: string) => Promise<boolean>;

/**
 * One seed operation's allowance for `REGISTRY_ANSWERS`: a create's read-back loop, a turn's
 * recovery loop, or a task's final check. It is made once for the operation and given to each of
 * its reads, so a later poll in the same loop doesn't get a fresh one. Its cost over the seed
 * without it: one operation takes at most `REGISTRY_ALLOWANCE_MS` longer, plus the reads it
 * repeats inside it, each after a call that had already answered. Nothing else changes: no read's
 * `--timeout`, transport handling, error or polling schedule. The seed's recovery loops have no
 * overall time bound, with or without it.
 */
export function registryAllowance(
  options: {
    sleep?: (ms: number) => Promise<unknown>;
    log?: (line: string) => void;
    now?: () => number;
  } = {},
): RegistryAllowance {
  const wait = options.sleep ?? sleep;
  const log = options.log ?? console.log;
  const now = options.now ?? Date.now;
  let first: number | null = null;
  let waits = 0;
  return async (error, what) => {
    if (!isRegistryChanging(error)) return false;
    first ??= now();
    const delay = REGISTRY_RETRY_DELAYS_MS[waits];
    if (delay === undefined || now() + delay - first > REGISTRY_ALLOWANCE_MS) return false;
    waits += 1;
    log(
      `  the gateway is registering an agent database; reading ${what} again in ${delay / 1000} s`,
    );
    await wait(delay);
    return true;
  };
}

/** `read`, read again while `allowance` says so; any other failure is thrown as it is. */
export async function readThroughRegistry<T>(
  read: () => Promise<T>,
  allowance: RegistryAllowance,
  what: string,
): Promise<T> {
  for (;;) {
    try {
      return await read();
    } catch (error) {
      if (!(await allowance(error, what))) throw error;
    }
  }
}

/**
 * A scripted turn's call that failed reaching or hearing from the gateway. The `agent` command
 * reports a gateway it couldn't reach as its own error, not the gateway client's.
 */
export function isTurnTransportFailure(error: unknown): boolean {
  if (isTransportFailure(error)) return true;
  const text = error instanceof Error ? error.message : String(error);
  // OpenClaw 2026.10.6 adds "Gateway agent call timed out" or "… connection closed" to a turn's
  // transport failure (`formatGatewayAgentTransportLossHint`); 2026.11.10 words it the same.
  return /Gateway not reachable at |Gateway agent call (?:timed out|connection closed)/.test(text);
}

/**
 * A failed call whose request never reached the gateway: it couldn't connect at all. A turn the
 * gateway accepted, or whose call timed out waiting for it, reached it and may still run.
 */
export function neverReachedGateway(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  if (/Gateway agent call timed out|\(accepted run /.test(text)) return false;
  return (
    /Gateway not reachable at |connect timeout|Opening handshake has timed out/.test(text) ||
    isConnectTimeout(error)
  );
}

/**
 * The gateway's answer to a turn whose preparation outlasted one of its worker tasks (#1119). In
 * OpenClaw 2026.10.6, 2026.11.10 and 2026.11.11 a worker task that doesn't settle within the
 * pool's own 60 s fails with `WorkerTaskError("worker task timed out", "timeout")`; the `agent`
 * handler answers it with `UNAVAILABLE` and the message with its code after " | ", and the command
 * prints that as its `cli_error`. No run comes of the request, but the person's message may or may
 * not have been staged in the task, and the gateway offers no read that proves it wasn't. So the
 * seed never sends the turn again; it stops and says so.
 */
export const TURN_WORKER_TIMED_OUT = "worker task timed out | timeout";

/**
 * A turn's `agent` command that failed with `TURN_WORKER_TIMED_OUT`: its output holds exactly one
 * top-level `ok: false` failure, of any type, and that one is a `cli_error` with exactly those
 * words. Output with more than one failure is ambiguous and matches nothing.
 */
export function isTurnWorkerTimeout(error: unknown): boolean {
  const failures = commandFailures(error);
  return (
    failures.length === 1 &&
    failures[0]!.type === "cli_error" &&
    failures[0]!.message === TURN_WORKER_TIMED_OUT
  );
}

/**
 * `error`, with what it means and what to do in front when it is `TURN_WORKER_TIMED_OUT`; any
 * other failure as it is.
 */
function explainTurnWorkerTimeout(error: unknown, what: string, reset: string): unknown {
  if (!isTurnWorkerTimeout(error)) return error;
  return new Error(
    `the gateway's worker timed out on ${what}: OpenClaw's own 60 s limit for a worker task, which a slow machine can reach. The turn's message may or may not have been staged, so the seed doesn't send it again. Reset this instance (\`${reset}\`) and seed it again; in CI, rerun the job (#1119).\n${error instanceof Error ? error.message : String(error)}`,
  );
}

/** A history message's text, from a plain string or its text blocks. */
function historyText(message: HistoryMessage): string {
  if (typeof message.content === "string") return message.content;
  return (Array.isArray(message.content) ? (message.content as Record<string, unknown>[]) : [])
    .flatMap((block) => (block.type === "text" ? [String(block.text)] : []))
    .join("");
}

/**
 * How far turn `index` (from 0) of a seeded task got, from the task's history: its message isn't
 * there, it is there and its reply isn't yet, or both are. The turns before it ended earlier, so
 * the history holds exactly `index` messages of the person's before it.
 */
export function turnLanding(
  messages: HistoryMessage[],
  index: number,
  turn: SeedTurn,
): { state: "absent" | "running" | "done" } | { problem: string } {
  const users = messages.flatMap((message, at) => (message.role === "user" ? [at] : []));
  if (users.length === index) return { state: "absent" };
  if (users.length !== index + 1)
    return { problem: `expected ${index + 1} messages of the person's, found ${users.length}` };
  const at = users.at(-1)!;
  if (historyText(messages[at]!).trim() !== turn.prompt.trim())
    return { problem: "the last message in the task isn't this turn's" };
  const last = messages.at(-1)!;
  if (last.role !== "assistant" || last.stopReason === "toolUse" || at === messages.length - 1)
    return { state: "running" };
  if (last.stopReason !== "stop") return { problem: `the turn ended with ${last.stopReason}` };
  if (historyText(last).trim() !== expectedFinalText(turn))
    return { problem: "the turn's reply differs from the script" };
  return { state: "done" };
}

/**
 * Run one scripted turn, and when the gateway doesn't answer, find out from the task's history
 * what happened before doing anything again (#627). A turn isn't safe to send twice: a slow but
 * running gateway may still be carrying out the first. So after each wait the history is read:
 * a turn whose reply is there is done; one whose message is there is waited for; one whose
 * message isn't there is sent again only when no try so far reached the gateway, since a message
 * that did may still land. Returns what is wrong with the turn's outcome, or null.
 */
export async function runSeedTurn(options: {
  turn: SeedTurn;
  index: number;
  send: () => Promise<AgentRunOutput>;
  history: () => Promise<HistoryMessage[]>;
  what: string;
  delays?: readonly number[];
  sleep?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
}): Promise<string | null> {
  const { turn, index, send, history } = options;
  const delays = options.delays ?? SEED_RETRY_DELAYS_MS;
  const wait = options.sleep ?? sleep;
  const log = options.log ?? console.log;
  const what = `turn ${index + 1} of ${options.what}`;
  let failure: unknown;
  try {
    return checkTurnOutcome(await send(), turn);
  } catch (error) {
    if (!isTurnTransportFailure(error)) throw error;
    failure = error;
  }
  let reached = !neverReachedGateway(failure);
  for (const delay of delays) {
    log(`  the gateway didn't answer ${what}; reading its task in ${delay / 1000} s`);
    await wait(delay);
    let messages: HistoryMessage[];
    try {
      messages = await history();
    } catch (error) {
      if (!isTransportFailure(error)) throw error;
      continue;
    }
    const landing = turnLanding(messages, index, turn);
    if ("problem" in landing) return landing.problem;
    if (landing.state === "done") return null;
    if (landing.state === "running") {
      reached = true;
      continue;
    }
    // Not there: sent again only if no try reached the gateway, which could still carry it out.
    if (reached) continue;
    try {
      return checkTurnOutcome(await send(), turn);
    } catch (error) {
      if (!isTurnTransportFailure(error)) throw error;
      failure = error;
      reached = !neverReachedGateway(error);
    }
  }
  throw failure;
}

/** A seeded task's fields, as the seed sends them to `sessions.create`. */
export type SeedSession = { key: string; agentId: string; label: string };

/** A task as `sessions.list` shows it. */
export type ListedSession = { key?: string; agentId?: string; label?: string };

/**
 * A `sessions.create` the gateway refused because the task, or its label, is there already. A
 * try that raced an earlier one, slow but not lost, is refused with "session changed before
 * sessions.create" and `SESSION_MUTATION_AUTHORIZATION_CHANGED` (#700).
 */
export function isCreateConflict(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /SESSION_MUTATION_AUTHORIZATION_CHANGED|session changed before sessions\.create|already exists|label already in use/.test(
    text,
  );
}

/** How a listed task differs from the seed's, or null when it is the seed's. */
export function sessionMismatch(row: ListedSession, session: SeedSession): string | null {
  const differences = [
    row.agentId === session.agentId
      ? null
      : `its bot is ${row.agentId ?? "missing"}, not ${session.agentId}`,
    row.label === session.label
      ? null
      : `its label is ${JSON.stringify(row.label ?? null)}, not ${JSON.stringify(session.label)}`,
  ].filter((difference) => difference !== null);
  return differences.length > 0 ? differences.join("; ") : null;
}

/**
 * Make a seeded task, and when the gateway doesn't answer or refuses, find out from its task
 * list what happened before doing anything again (#700). A slow `sessions.create` isn't lost: a
 * second one can race it, and the gateway then refuses the second. So the task is read back by
 * key: there with the seed's bot and label, it is done; there with others, the seed stops and
 * says how it differs, since a second `sessions.create` would relabel it. It isn't there: after a
 * call the gateway didn't answer, it is sent again; after a refusal, never, only read again until
 * the waits end.
 */
export async function createSeedSession(options: {
  session: SeedSession;
  create: () => Promise<unknown>;
  find: () => Promise<ListedSession | undefined>;
  delays?: readonly number[];
  sleep?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
}): Promise<void> {
  const { session, create, find } = options;
  const delays = options.delays ?? SEED_RETRY_DELAYS_MS;
  const wait = options.sleep ?? sleep;
  const log = options.log ?? console.log;
  const what = `sessions.create for ${session.key}`;
  /** Whether the seed's task is there; null when the gateway didn't answer the read. */
  const landed = async (): Promise<boolean | null> => {
    let row: ListedSession | undefined;
    try {
      row = await find();
    } catch (error) {
      if (!isTransportFailure(error)) throw error;
      return null;
    }
    if (!row) return false;
    const problem = sessionMismatch(row, session);
    if (problem)
      throw new Error(`${session.key} is on the gateway, but not as the seed makes it: ${problem}`);
    log(`  ${session.key} is on the gateway as the seed makes it; carrying on`);
    return true;
  };
  let failure: unknown;
  try {
    await create();
    return;
  } catch (error) {
    failure = error;
  }
  let refusal: unknown = null;
  /** A refusal is read back at once. */
  const refused = async (error: unknown): Promise<boolean> => {
    refusal = error;
    return (await landed()) === true;
  };
  if (isCreateConflict(failure)) {
    if (await refused(failure)) return;
  } else if (!isTransportFailure(failure)) {
    throw failure;
  }
  for (const delay of delays) {
    log(
      refusal
        ? `  the gateway refused ${what} and doesn't list the task; reading its tasks again in ${delay / 1000} s`
        : `  the gateway didn't answer ${what}; reading its tasks in ${delay / 1000} s`,
    );
    await wait(delay);
    const found = await landed();
    if (found) return;
    // Not read, or not there after a refusal: never sent again, only read.
    if (found === null || refusal) continue;
    try {
      await create();
      return;
    } catch (error) {
      if (isCreateConflict(error)) {
        if (await refused(error)) return;
        continue;
      }
      if (!isTransportFailure(error)) throw error;
      failure = error;
    }
  }
  if (refusal) {
    const reason = refusal instanceof Error ? refusal.message : String(refusal);
    throw new Error(`${what} was refused, and the gateway doesn't list ${session.key}: ${reason}`);
  }
  throw failure;
}

type AgentRow = { id: string; workspace?: string };

async function existingSessionKeys(inst: DevInstance, botId: string): Promise<Set<string>> {
  const out = await must(inst, ["sessions", "--agent", botId, "--json", "--limit", "all"]);
  const parsed = parseJsonOutput<{ sessions?: Array<{ key?: string }> }>(out);
  return new Set((parsed.sessions ?? []).flatMap((row) => (row.key ? [row.key] : [])));
}

/** Create or restyle a bot. These commands write the gateway config, so they run one at a time. */
async function configureBot(
  inst: DevInstance,
  bot: SeedBot,
  agents: Map<string, AgentRow>,
): Promise<void> {
  const workspace = agents.get(bot.id)?.workspace ?? join(inst.stateDir, "workspaces", bot.id);
  assertInside(workspace, inst.stateDir);
  if (!agents.has(bot.id)) {
    await must(inst, [
      "agents",
      "add",
      bot.id,
      "--non-interactive",
      "--workspace",
      workspace,
      "--model",
      MODEL_REF,
      "--json",
    ]);
  }
  mkdirSync(workspace, { recursive: true });
  // The gateway's own bot keeps OpenClaw's starting files.
  if (bot.instructions !== undefined) writeFileSync(join(workspace, "AGENTS.md"), bot.instructions);
  // One command per bot, not one `config.patch` for all of them: after that patch, two of four
  // iPhone jobs on GitHub's runner timed out on the next gateway call (#571).
  await must(inst, [
    "agents",
    "set-identity",
    "--agent",
    bot.id,
    "--name",
    bot.name,
    ...(bot.emoji === undefined ? [] : ["--emoji", bot.emoji]),
    ...(bot.theme === undefined ? [] : ["--theme", bot.theme]),
    "--json",
  ]);
}

export type AgentRunOutput = {
  status?: string;
  summary?: string;
  result?: {
    meta?: { aborted?: boolean; stopReason?: string; finalAssistantVisibleText?: string };
  };
};

/** The text a scripted turn ends with: the text steps of its last round. */
export function expectedFinalText(turn: SeedTurn): string {
  const last = turn.rounds.at(-1) ?? [];
  return last
    .flatMap((step) => (step.kind === "text" ? [step.text] : []))
    .join("")
    .trim();
}

/** `openclaw agent` waits for the run's terminal outcome; check that it is the one we scripted. */
export function checkTurnOutcome(output: AgentRunOutput, turn: SeedTurn): string | null {
  const meta = output.result?.meta;
  if (output.status !== "ok" || output.summary !== "completed") {
    return `run ended with status ${output.status ?? "?"} (${output.summary ?? "no summary"})`;
  }
  if (meta?.aborted) return "run was aborted";
  if (meta?.stopReason !== "stop")
    return `run stopped with ${meta?.stopReason ?? "no stop reason"}`;
  const actual = (meta.finalAssistantVisibleText ?? "").trim();
  const expected = expectedFinalText(turn);
  if (actual !== expected)
    return `final reply differs from the script: ${JSON.stringify(actual.slice(0, 80))}`;
  return null;
}

export type HistoryMessage = {
  role?: string;
  stopReason?: string;
  isError?: boolean;
  content?: unknown;
};

/** Check a seeded session's durable history against its script. Returns what is wrong. */
export function checkHistory(messages: HistoryMessage[], task: SeedTask): string[] {
  const problems: string[] = [];
  const users = messages.filter((m) => m.role === "user").length;
  if (users !== task.turns.length)
    problems.push(`expected ${task.turns.length} user turns, found ${users}`);
  const expectedTools = task.turns
    .flatMap((turn) => turn.rounds.flat())
    .filter((step) => step.kind === "tool").length;
  const results = messages.filter((m) => m.role === "toolResult");
  if (results.length !== expectedTools) {
    problems.push(`expected ${expectedTools} tool results, found ${results.length}`);
  }
  if (results.some((m) => m.isError)) problems.push("a tool call failed");
  // The scripted reasoning, calls and their arguments, and each turn's final text.
  const steps = task.turns.flatMap((turn) => turn.rounds.flat());
  const blocks = messages.flatMap((m) =>
    m.role === "assistant" && Array.isArray(m.content)
      ? (m.content as Record<string, unknown>[])
      : [],
  );
  const reasoning = blocks.flatMap((b) => (b.type === "thinking" ? [String(b.thinking)] : []));
  const scriptedReasoning = steps.flatMap((step) => (step.kind === "reasoning" ? [step.text] : []));
  if (reasoning.join("\n") !== scriptedReasoning.join("\n")) {
    problems.push("the reasoning differs from the script");
  }
  const calls = blocks.flatMap((b) =>
    b.type === "toolCall" ? [JSON.stringify([b.name, b.arguments])] : [],
  );
  const scriptedCalls = steps.flatMap((step) =>
    step.kind === "tool" ? [JSON.stringify([step.name, step.arguments])] : [],
  );
  if (JSON.stringify(calls) !== JSON.stringify(scriptedCalls)) {
    problems.push("the tool calls or their arguments differ from the script");
  }
  const texts = messages
    .filter((m) => m.role === "assistant" && m.stopReason === "stop")
    .map((m) =>
      (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [])
        .flatMap((b) => (b.type === "text" ? [String(b.text)] : []))
        .join("")
        .trim(),
    );
  if (JSON.stringify(texts) !== JSON.stringify(task.turns.map(expectedFinalText))) {
    problems.push("the replies differ from the script");
  }
  const last = messages.at(-1);
  if (last?.role !== "assistant" || last.stopReason !== "stop") {
    problems.push("the session does not end with a completed assistant reply");
  }
  return problems;
}

/**
 * Run a bot's scripted conversations. Sessions are independent, so bots run in parallel.
 * `existing` is the bot's task keys as the seed found them. `clock` is for tests.
 */
export async function seedConversations(
  inst: DevInstance,
  bot: SeedBot,
  existing: Set<string>,
  clock: {
    sleep?: (ms: number) => Promise<unknown>;
    log?: (line: string) => void;
    now?: () => number;
  } = {},
): Promise<void> {
  for (const task of bot.tasks) {
    const key = sessionKeyFor(bot.id, task.slug);
    const alreadySeeded = existing.has(key);
    // Made as Clawtrate makes a task, by an operator (`createdVia: "operator"`), so the sample
    // conversations count as the person's own; the turns then run in it as the gateway's owner.
    // A main conversation is the gateway's: its first message makes it.
    if (!alreadySeeded && !task.main) {
      const session = { key, agentId: bot.id, label: task.label };
      const allowance = registryAllowance(clock);
      await createSeedSession({
        session,
        create: () => callGateway(inst, "sessions.create", session),
        // The bot's tasks the gateway finds for the key, then the one with exactly that key.
        find: async () =>
          (
            await readThroughRegistry(
              () =>
                callGateway<{ sessions?: ListedSession[] }>(inst, "sessions.list", {
                  agentId: bot.id,
                  search: key,
                }),
              allowance,
              `sessions.list for ${key}`,
            )
          ).sessions?.find((row) => row.key === key),
        ...clock,
      });
    }
    for (const [index, turn] of (alreadySeeded ? [] : task.turns).entries()) {
      const send = async () => {
        let result: string;
        try {
          result = await must(inst, [
            "agent",
            "--agent",
            bot.id,
            "--session-key",
            key,
            "--message",
            turn.prompt,
            "--thinking",
            "low",
            "--json",
          ]);
        } catch (error) {
          throw explainTurnWorkerTimeout(
            error,
            `turn ${index + 1} of ${key}`,
            `pnpm dev-gateway reset${instanceFlag(inst)}`,
          );
        }
        return parseJsonOutput<AgentRunOutput>(result);
      };
      const allowance = registryAllowance(clock);
      const history = async () =>
        (
          await readThroughRegistry(
            () =>
              callGateway<{ messages?: HistoryMessage[] }>(inst, "chat.history", {
                sessionKey: key,
                limit: 200,
              }),
            allowance,
            `chat.history for ${key}`,
          )
        ).messages ?? [];
      const problem = await runSeedTurn({ turn, index, send, history, what: key, ...clock });
      if (problem) throw new Error(`${bot.name} / ${task.label}: ${problem}`);
    }
    // A read, so safe to try again.
    const allowance = registryAllowance(clock);
    const history = await retryOnTransport(
      () =>
        readThroughRegistry(
          () =>
            callGateway<{ messages?: HistoryMessage[] }>(inst, "chat.history", {
              sessionKey: key,
              limit: 200,
            }),
          allowance,
          `chat.history for ${key}`,
        ),
      { what: `chat.history for ${key}`, ...clock },
    );
    const problems = checkHistory(history.messages ?? [], task);
    if (problems.length > 0) {
      const advice = alreadySeeded
        ? ` (run \`pnpm dev-gateway start${instanceFlag(inst)}\` for a fresh gateway)`
        : "";
      throw new Error(`${bot.name} / ${task.label}: ${problems.join("; ")}${advice}`);
    }
    (clock.log ?? console.log)(
      `  ${bot.name}: ${task.label}${alreadySeeded ? " (already seeded, verified)" : ""}`,
    );
  }
}

/**
 * The seed's health check. After each probe that fails it looks again: a gateway the tool's guard
 * refuses, or whose port is closed, is gone, and the seed stops at once. One whose port is open but
 * whose health call doesn't answer within its 3 s is asked again after the seed's waits: on a
 * loaded Mac a gateway the start had just found healthy missed one such call (#883).
 */
export async function seedHealth(
  inst: DevInstance,
  options: {
    delays?: readonly number[];
    sleep?: (ms: number) => Promise<unknown>;
    log?: (line: string) => void;
    now?: () => number;
  } = {},
): Promise<void> {
  const delays = options.delays ?? SEED_RETRY_DELAYS_MS;
  const wait = options.sleep ?? sleep;
  const log = options.log ?? console.log;
  const now = options.now ?? Date.now;
  const started = now();
  /** Stops the seed when the gateway is gone. */
  const stopIfGone = async () => {
    // The guard refuses when the gateway's process has exited, or the state isn't the one this
    // checkout last started. Neither clears by waiting: the tool starts the gateway itself, and
    // nothing restarts it as the same process.
    const refusal = inst.runner.refusal();
    if (refusal)
      throw new Error(`the development gateway is gone, so waiting won't help: ${refusal}`);
    if (!(await inst.listening(inst.runner.gatewayPort()))) {
      throw new Error(
        `the development gateway is not running. Run \`pnpm dev-gateway start${instanceFlag(inst)}\` first.`,
      );
    }
  };
  let health = await gatewayHealth(inst);
  let tries = 1;
  for (;;) {
    if (health.healthy) return;
    await stopIfGone();
    const delay = delays[tries - 1];
    if (delay === undefined) break;
    log(`  the gateway didn't answer its health check; trying again in ${delay / 1000} s`);
    await wait(delay);
    health = await gatewayHealth(inst);
    tries += 1;
  }
  throw new Error(
    `the development gateway's port was open on the last look, but it didn't answer its health check in ${Math.round((now() - started) / 1000)} s (${tries} tries); last: ${health.seen}`,
  );
}

export async function seed(
  inst: DevInstance,
  options: Parameters<typeof seedHealth>[1] = {},
): Promise<void> {
  const refusal = inst.runner.refusal();
  if (refusal) throw new Error(refusal);
  await withLogTails(inst, "the seed", async () => {
    // Inside the diagnostics: a gateway that no longer answers its health call is one whose log
    // says why.
    await seedHealth(inst, options);
    await seedBotsAndTasks(inst);
  });
}

async function seedBotsAndTasks(inst: DevInstance): Promise<void> {
  const listed = parseJsonOutput<AgentRow[] | { agents: AgentRow[] }>(
    await must(inst, ["agents", "list", "--json"]),
  );
  const rows = Array.isArray(listed) ? listed : listed.agents;
  const agents = new Map(rows.map((row) => [row.id, row]));
  console.log("Seeding sample bots and conversations");
  for (const bot of SEED_BOTS) await configureBot(inst, bot, agents);
  // Configuring the bots rewrote the config; it must still keep every guarantee.
  assertSandboxed(inst, instancePorts(inst));
  await assertExecDenied(inst);
  // Each bot's tasks, read once: the examples are seeded only where their own task isn't there
  // yet, and nothing the conversations make has an example's key.
  const existing = new Map(
    await Promise.all(
      SEED_BOTS.map(async (bot) => [bot.id, await existingSessionKeys(inst, bot.id)] as const),
    ),
  );
  await Promise.all(SEED_BOTS.map((bot) => seedConversations(inst, bot, existing.get(bot.id)!)));
  await seedScenarioExamples(inst, existing);
  console.log("Seed complete");
}

/** The ports an instance runs on: fixed for the default instance, from its marker otherwise. */
export function instancePorts(inst: DevInstance): InstancePorts {
  if (inst.name === null) return DEFAULT_PORTS;
  const marker = readMarker(inst.stateDir);
  if (!marker?.gatewayPort || !marker.providerPort) {
    throw new Error(`${inst.stateDir} records no ports`);
  }
  return { gatewayPort: marker.gatewayPort, providerPort: marker.providerPort };
}

/**
 * Connect a paired operator client to the instance: a new device key, its
 * pairing request approved by id through the guarded runner. `timeoutMs` is
 * the whole connect's limit, the approval's CLI call included, and each
 * request's after it (60 s by default).
 */
export async function openOperator(
  inst: DevInstance,
  displayName: string,
  scopes: string[],
  caps: string[],
  timeoutMs?: number,
  clock?: Clock,
): Promise<OperatorSession> {
  const connection = readDevConnection(inst.connectionFile);
  if (!connection) throw new Error(`${label(inst)} has no connection file; start it first`);
  return OperatorSession.open({
    url: connection.url,
    token: connection.token,
    scopes,
    caps,
    displayName,
    approvePairing: (requestId, call) =>
      approveCall(inst, "devices", requestId, call.timeoutMs, call.retry),
    ...(timeoutMs === undefined ? {} : { timeoutMs, requestTimeoutMs: timeoutMs }),
    ...(clock ? { clock } : {}),
  });
}

/**
 * The finished examples of live situations. A paired client plays the user:
 * it sends each prompt, answers the question and resolves the approval. Runs
 * one example at a time, after the scripted tasks, then unpairs itself.
 */
async function seedScenarioExamples(
  inst: DevInstance,
  keys: ReadonlyMap<string, Set<string>>,
): Promise<void> {
  console.log(
    `Seeding live examples as the user, through a paired client "${SEED_CLIENT}" (scopes ${SEED_SCOPES.join(", ")})`,
  );
  // On a loaded hosted runner this connect took about 40 s of its 60, most of it the approval's
  // CLI call; on a loaded Mac one `sessions.patch` took the gateway 55 s (#883).
  const op = await openOperator(inst, SEED_CLIENT, SEED_SCOPES, SEED_CAPS, SEED_ANSWER_MS);
  // Read only to explain a failed coding-agent example; whatever it throws is ignored there.
  const offeredTools: OfferedTools = async (session, signal) => {
    const { providerPort } = instancePorts(inst);
    const url = `http://127.0.0.1:${providerPort}${OFFERED_TOOLS_PATH}?session=${encodeURIComponent(session)}`;
    const answer = await fetch(url, { signal });
    return offeredInAnswer(answer.status, await answer.json(), session);
  };
  try {
    await seedExamples(op, examplesToSeed(recordedStartOptions(inst)), {
      seeded: (example, key) => keys.get(example.botId)?.has(key) === true,
      seed: (example) => seedExampleExplained(op, example, console.log, offeredTools),
      log: console.log,
    });
    // The gateway runs turns of its own in a bot's main task, after the seed's (#576), in the
    // main tasks NOTICED_MAIN_TASKS names (#1066).
    console.log(
      `Waiting until ${NOTICED_MAIN_TASKS.join(", ")} ${NOTICED_MAIN_TASKS.length === 1 ? "has" : "have"} had no run for ${MAIN_TASK_QUIET_MS / 1000} s`,
    );
    await settleTasks(op, NOTICED_MAIN_TASKS);
  } finally {
    await op.close();
    // The seed's device is not left paired.
    await must(inst, ["devices", "remove", op.deviceId]).catch((error: unknown) =>
      console.log(`Could not unpair the seed client: ${String(error)}`),
    );
  }
}

type PendingDevice = {
  requestId: string;
  deviceId?: string;
  clientId?: string;
  displayName?: string;
};

/**
 * The `approve` command's limits (#907). The first list and the first approve call get the CLI's
 * own 10 s, as a single try always had; the command's clock starts when that list returns. Then,
 * within 50 s, a look after a call that gave up, and a second approve call and its look, each
 * gateway call given 4 s, with 3 s allowed for each CLI start-up and a 1 s pause before each retry.
 * Each approve call is two gateway calls, so with one request pending the worst run is the first
 * list (10 s and start-up) and 49 s after it: about 63 s with a 3 s start-up, inside an
 * end-to-end test's 90 s. The 50 s bound only the tries after a request's first: every pending
 * request has its first approve call and the look after it, as a single try always had, so each
 * further one adds up to 30 s (about 93 s for two, 123 s for three).
 */
export const APPROVE_COMMAND: ApproveLimits = {
  limitMs: 50_000,
  firstApproveMs: CLI_DEFAULT_MS,
  approveMs: 4_000,
  lookMs: 4_000,
  startMs: 3_000,
};

/**
 * Approve pending Clawtrate requests, or the one `requestId` names, in one run, and print
 * `Approved …` for each that is approved, also one approved by a call the CLI gave up on. Nothing
 * pending is not a failure. A request that is not approved when its time is up fails the command,
 * with what was tried, for how long, and the last output; so does a refusal, after the other
 * requests have had their turn. Returns the ids approved.
 */
export async function approve(
  inst: DevInstance,
  requestId?: string,
  options: { limits?: ApproveLimits; clock?: Clock; log?: (line: string) => void } = {},
): Promise<string[]> {
  const log = options.log ?? console.log;
  const limits = options.limits ?? APPROVE_COMMAND;
  const clock = options.clock ?? realClock;
  let deadline: number | null = null;
  let listed: { pending?: PendingDevice[] } | null = null;
  /** When the list that showed the requests pending started: an approval from then on counts. */
  let listedFrom = 0;
  const lookTakes = limits.lookMs + limits.startMs;
  for (let lists = 0; listed === null; lists += 1) {
    listedFrom = clock.now();
    try {
      // The first list has the CLI's own limit; one made again has a look's.
      const args = ["devices", "list", "--json"];
      if (lists > 0) args.push("--timeout", String(limits.lookMs));
      listed = parseJsonOutput<{ pending?: PendingDevice[] }>(await must(inst, args));
    } catch (error) {
      if (!cliGaveUp(String(error))) throw error;
      deadline ??= clock.now() + limits.limitMs;
      // Again only when it, the first approve call and the look after it still fit.
      const firstTakes = 2 * limits.firstApproveMs + limits.startMs;
      if (deadline - clock.now() < GIVE_UP_PAUSE_MS + lookTakes + firstTakes + lookTakes) {
        throw new Error(
          `Could not list the pending requests in ${lists + 1} tries.\n${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      await clock.sleep(GIVE_UP_PAUSE_MS);
    }
  }
  deadline ??= clock.now() + limits.limitMs;
  const pending = (listed.pending ?? []).filter((request) =>
    requestId ? request.requestId === requestId : request.displayName?.startsWith("Clawtrate"),
  );
  if (pending.length === 0) {
    log(requestId ? `No pending request ${requestId}` : "No pending Clawtrate requests");
    return [];
  }
  const approved: string[] = [];
  const failures: string[] = [];
  for (const request of pending) {
    const name = `${request.displayName ?? "device"} (${request.requestId})`;
    try {
      const settled = await approveById(inst, "devices", request.requestId, request.deviceId, {
        limits,
        deadline,
        clock,
        since: listedFrom,
      });
      if (settled.approved) {
        log(`Approved ${name}`);
        approved.push(request.requestId);
      } else {
        failures.push(`Not approved: ${name}\n${settled.why}`);
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  return approved;
}

export type ListedInstance = {
  name: string | null;
  stateDir: string;
  runId: string | null;
  gatewayPort: number | null;
  providerPort: number | null;
  gatewayPid: number | null;
  gatewayRunning: boolean;
  /** "unknown" when it could not be determined whether the recorded gateway runs. */
  gatewayState: ProcessState;
  /** Started from this checkout, by its marker. */
  thisCheckout: boolean;
  checkout: string | null;
};

function describeEntry(entry: InstanceEntry, checkout: string): ListedInstance {
  return {
    name: entry.name,
    stateDir: entry.stateDir,
    runId: typeof entry.marker.runId === "string" ? entry.marker.runId : null,
    gatewayPort: entry.gatewayPort ?? null,
    providerPort: entry.providerPort ?? null,
    gatewayPid: entry.marker.gatewayPid ?? null,
    gatewayRunning: entry.gatewayRunning,
    gatewayState: entry.gatewayState,
    thisCheckout: entry.marker.checkout === checkout,
    checkout: entry.marker.checkout ?? null,
  };
}

/** The instances this tool created on this machine, from their state folders' markers. */
export function list(
  options: {
    home?: string;
    checkout?: string;
    identify?: Identify;
    json?: boolean;
    log?: (line: string) => void;
  } = {},
): ListedInstance[] {
  const log = options.log ?? console.log;
  const rows = listInstances(options.home ?? homedir(), options.identify).map((entry) =>
    describeEntry(entry, options.checkout ?? CHECKOUT_DIR),
  );
  if (options.json) {
    log(JSON.stringify(rows, null, 2));
    return rows;
  }
  if (rows.length === 0) log("No development gateway instances on this machine.");
  for (const row of rows) {
    const gateway =
      row.gatewayState === "alive"
        ? `running, pid ${row.gatewayPid}`
        : row.gatewayState === "unknown"
          ? `unknown (pid ${String(row.gatewayPid)})`
          : "stopped";
    const owner = row.thisCheckout ? "this checkout" : (row.checkout ?? "unknown checkout");
    log(`${row.name ?? "(default)"}`);
    log(`  state     ${row.stateDir}`);
    log(`  ports     gateway ${row.gatewayPort ?? "?"}, scripted model ${row.providerPort ?? "?"}`);
    log(`  gateway   ${gateway}`);
    log(`  started   from ${owner}`);
  }
  return rows;
}

/**
 * Machine-wide maintenance: remove every named instance, whichever checkout
 * created it, that is proven idle (see `deletionRefusal`), each under its
 * lifecycle lock with its marker read again after the lock is taken. The
 * default instance is never removed. Tests never call this.
 */
export async function prune(
  options: {
    home?: string;
    runRoot?: string;
    identify?: Identify;
    listening?: (port: number) => Promise<boolean>;
    log?: (line: string) => void;
  } = {},
): Promise<string[]> {
  const log = options.log ?? console.log;
  const home = options.home ?? homedir();
  const removed: string[] = [];
  for (const entry of listInstances(home, NOT_CHECKED)) {
    if (entry.name === null) continue;
    const inst = openInstance(entry.name, {
      home,
      ...(options.runRoot ? { runRoot: options.runRoot } : {}),
      ...(options.identify ? { identify: options.identify } : {}),
      ...(options.listening ? { listening: options.listening } : {}),
    });
    await withInstanceLock(inst, async () => {
      if (ownership(inst.stateDir) !== "owned") return;
      const blocked = await deletionRefusal(inst);
      if (blocked) {
        log(`Kept ${blocked}`);
        return;
      }
      rmSync(inst.stateDir, { recursive: true });
      rmSync(inst.runDir, { recursive: true, force: true });
      log(`Removed instance "${entry.name}" (${inst.stateDir})`);
      removed.push(entry.name!);
    });
  }
  if (removed.length === 0) log("No stopped instances to remove.");
  return removed;
}

/** The instance's current config, read without following a link. */
function readConfigForLock(inst: DevInstance): unknown {
  const stat = lstatOrNull(inst.configPath);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${inst.configPath} is not a plain file; nothing was run`);
  }
  try {
    return JSON.parse(readFileSync(inst.configPath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`cannot read ${inst.configPath}: ${String(error)}; nothing was run`, {
      cause: error,
    });
  }
}

const LOCK_BOT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const LOCK_PROVIDER = /^[a-z][a-z0-9-]{0,63}$/;
const LOCK_PROFILE = /^[a-z][a-z0-9-]{0,63}:[A-Za-z0-9._@+-]{1,128}$/;

/** The OpenClaw version the instance's command line reports (`openclaw --version`), or null. */
export async function cliVersion(inst: DevInstance): Promise<string | null> {
  return /\b(\d{4}\.\d{1,2}\.\d{1,3})\b/.exec(await must(inst, ["--version"]))?.[1] ?? null;
}

/**
 * How the instance's command line changes a bot's account order: beside the
 * running gateway (`live`, OpenClaw before 2026.10.10), or only while the
 * gateway is stopped (`stopped`, 2026.10.10 on), as Clawtrate tells the
 * gateway's owner (`orderNeedsStoppedGateway`).
 */
export async function lockMode(inst: DevInstance): Promise<"live" | "stopped"> {
  return orderNeedsStoppedGateway(await cliVersion(inst)) ? "stopped" : "live";
}

/**
 * Wait until a gateway that answers health also admits the methods it holds
 * back while its startup sidecars finish (`chat.send`, `agent`,
 * `tools.effective` and others answer "… unavailable during gateway startup",
 * retryable): asked with `tools.effective`, which reads only.
 */
async function gatewayAdmitting(inst: DevInstance): Promise<void> {
  const deadline = Date.now() + GATEWAY_START_MS;
  const probe = ["gateway", "call", "tools.effective", "--params", '{"agentId":"main"}'];
  for (;;) {
    const result = await inst.runner.run([...probe, "--json", "--timeout", "3000"]);
    if (!`${result.stdout}${result.stderr}`.includes("unavailable during gateway startup")) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `${label(inst)}: still starting ${GATEWAY_START_MS / 1000} s after it was started again`,
      );
    }
    await sleep(500);
  }
}

/**
 * What a command that stopped the instance's gateway and could not start it again says: why,
 * that the gateway isn't running, and the commands that recover the instance.
 */
export function strandedMessage(inst: DevInstance, why: string): string {
  const flag = instanceFlag(inst);
  return (
    `${label(inst)}: ${why}. Its gateway was stopped and is not running again. ` +
    `\`pnpm dev-gateway reset${flag}\` removes the instance; \`pnpm dev-gateway start${flag}\` then starts it afresh.`
  );
}

/**
 * Stop the instance's gateway alone, run `offline` while it is stopped, and
 * start the gateway again on the same state, port and run, as the gateway's
 * owner does for a command OpenClaw runs only while the gateway is stopped.
 * Under the instance's lifecycle lock; the scripted model keeps running. The
 * gateway is started again whether or not `offline` succeeded. Where starting
 * it again isn't safe (its stop not confirmed, its port still held, its record
 * not cleared) or the start fails, the error says so and names the commands
 * that recover the instance (`strandedMessage`).
 */
async function withGatewayStopped<T>(inst: DevInstance, offline: () => Promise<T>): Promise<T> {
  return withInstanceLock(inst, async () => {
    const refusal = inst.runner.refusal();
    if (refusal) throw new Error(refusal);
    const marker = readMarker(inst.stateDir)!;
    const port = marker.gatewayPort!;
    const target: StopTarget = {
      role: "gateway",
      pid: marker.gatewayPid!,
      identity: marker.gatewayIdentity!,
      port,
    };
    if (!(await stopProcess(target, inst.identify))) {
      throw new StateInUseError(
        strandedMessage(
          inst,
          "could not confirm that its gateway stopped, so it isn't started again",
        ),
      );
    }
    // A port still open or a record not cleared means another start could collide: not safe to
    // start again here.
    const open = await portReleased(inst, target);
    if (open) throw new StateInUseError(strandedMessage(inst, open));
    try {
      forgetStoppedProcess(inst.stateDir, marker.runId, "gateway", inst.identify);
    } catch (error) {
      throw new StateInUseError(
        strandedMessage(inst, error instanceof Error ? error.message : String(error)),
      );
    }
    const runner = inst.runner;
    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    // OpenClaw may run on this run's state while its gateway is stopped, as during its start.
    runner.freshRunId = marker.runId;
    try {
      try {
        outcome = { ok: true, value: await offline() };
      } catch (error) {
        outcome = { ok: false, error };
      }
      const gatewayLog = openSync(join(inst.runDir, "gateway.log"), "a");
      try {
        spawnRecorded(inst, marker.runId, "gateway", () =>
          runner.spawnGated(["gateway", "run", "--port", String(port), "--bind", "loopback"], {
            stdio: ["ignore", gatewayLog, gatewayLog],
          }),
        );
      } finally {
        closeSync(gatewayLog);
      }
    } catch (error) {
      throw new StateInUseError(
        strandedMessage(
          inst,
          `its gateway could not be started again: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    } finally {
      runner.freshRunId = null;
    }
    try {
      await waitForStart(
        {
          what: "the development gateway",
          exited: () => recordedExited(inst, "gateway"),
          health: () => gatewayHealth(inst),
          log: join(inst.runDir, "gateway.log"),
        },
        GATEWAY_START_MS,
      );
    } catch (error) {
      throw new StateInUseError(
        strandedMessage(inst, error instanceof Error ? error.message : String(error)),
      );
    }
    await gatewayAdmitting(inst);
    await assertExecDenied(inst);
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  });
}

/** The guards `lockOrder` and `orderBesideGateway` share, before anything runs. */
async function assertLockable(
  inst: DevInstance,
  request: { bot: string; provider: string; profileId: string | null },
): Promise<void> {
  if (inst.name === null) {
    throw new Error(
      "lock and unlock act only on a named development instance; use --instance <name>",
    );
  }
  if (!LOCK_BOT.test(request.bot)) throw new Error(`not a bot id: ${JSON.stringify(request.bot)}`);
  if (!LOCK_PROVIDER.test(request.provider)) {
    throw new Error(`not a provider id: ${JSON.stringify(request.provider)}`);
  }
  if (request.profileId !== null) {
    if (
      !LOCK_PROFILE.test(request.profileId) ||
      !request.profileId.startsWith(`${request.provider}:`)
    ) {
      throw new Error(
        `not an account of ${request.provider}: ${JSON.stringify(request.profileId)}`,
      );
    }
  }
  const refusal = inst.runner.refusal();
  if (refusal) throw new Error(refusal);
  // Before anything runs: the stores this command would read and write, as
  // the instance's current config names them, are the instance's own.
  const problems = accountStoreProblems(inst.stateDir, readConfigForLock(inst), request.bot);
  if (problems.length > 0) {
    throw new Error(
      `refusing to ${request.profileId === null ? "unlock" : "lock"} ${request.bot} on ${label(inst)}:\n  - ${problems.join("\n  - ")}`,
    );
  }
  if (!(await gatewayHealthy(inst))) {
    throw new Error(
      `${label(inst)} is not running. Run \`pnpm dev-gateway start${instanceFlag(inst)}\` first.`,
    );
  }
}

/** The order command for a request: `set` with the account, or `clear`. */
function orderArgs(request: { bot: string; provider: string; profileId: string | null }) {
  const where = ["--provider", request.provider, "--agent", request.bot];
  return request.profileId === null
    ? ["models", "auth", "order", "clear", ...where]
    : ["models", "auth", "order", "set", ...where, request.profileId];
}

/**
 * The order command run beside the running gateway, without stopping it, as
 * a person who doesn't stop it first runs it; its exit status and output.
 * OpenClaw 2026.10.10 on refuses it there and changes nothing.
 */
export async function orderBesideGateway(
  inst: DevInstance,
  request: { bot: string; provider: string; profileId: string | null },
): Promise<{ status: number | null; output: string }> {
  await assertLockable(inst, request);
  const result = await inst.runner.run(orderArgs(request));
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/**
 * Set or clear a bot's stored one-account order for a provider, the "lock"
 * of docs/design/bots.md section 10, by running the gateway's own command
 * line (`openclaw models auth order set|clear`) on a named development
 * instance this checkout started and whose gateway is running, as the
 * gateway's owner does on its version (`lockMode`): beside the running
 * gateway, or with the gateway stopped first and started again afterwards.
 * Clawtrate the application never does this; the tool does, so that checks
 * can. Returns the order the command line reads back for the bot.
 */
export async function lockOrder(
  inst: DevInstance,
  request: { bot: string; provider: string; profileId: string | null },
): Promise<string[] | null> {
  await assertLockable(inst, request);
  const where = ["--provider", request.provider, "--agent", request.bot];
  const change = async () => {
    await must(inst, orderArgs(request));
    const read = parseJsonOutput<{ order?: string[] | null }>(
      await must(inst, ["models", "auth", "order", "get", ...where, "--json"]),
    );
    return read.order ?? null;
  };
  return (await lockMode(inst)) === "stopped" ? withGatewayStopped(inst, change) : change();
}

/**
 * Stop a named instance's running gateway and start it again on the same state and port: a real
 * restart, which closes every connection. With `account`, that scripted account is saved by the
 * gateway's own command line while the gateway is stopped, as an owner saves a named account
 * outside Clawtrate (OpenClaw 2026.11.10 refuses `--profile-id` beside a running gateway).
 * Clawtrate the application never does this; the tool does, so that checks can.
 */
export async function restartGateway(inst: DevInstance, account?: string): Promise<void> {
  if (inst.name === null) throw new Error("restart acts only on a named development instance");
  const saving = account === undefined ? null : SCRIPTED_ACCOUNTS.find((a) => a.id === account);
  if (saving === undefined) throw new Error(`not a scripted account: ${JSON.stringify(account)}`);
  const refusal = inst.runner.refusal();
  if (refusal) throw new Error(refusal);
  if (saving) {
    const store = "bot" in saving.store ? saving.store.bot : "main";
    const problems = accountStoreProblems(inst.stateDir, readConfigForLock(inst), store);
    if (problems.length > 0)
      throw new Error(`refusing to save ${saving.id}: ${problems.join("; ")}`);
  }
  if (!(await gatewayHealthy(inst))) throw new Error(`${label(inst)} is not running`);
  await withGatewayStopped(inst, async () => {
    if (!saving) return;
    const { args, stdin } = saveAccountCommand(saving);
    const saved = inst.runner.runSync(args, { input: stdin });
    if (saved.status !== 0) {
      throw new Error(`could not save account ${saving.id}:\n${saved.stdout}${saved.stderr}`);
    }
  });
}

const USAGE =
  "usage: pnpm dev-gateway setup   (OpenClaw 2026.10.6 for this tool; start does it when needed)\n" +
  "       pnpm dev-gateway <start|up|seed|routines|approve [requestId]|status|stop|reset> [--instance <name>] [--no-seed] [--first-bot] [--run-id <id>] [--with-accounts] [--default-local-pairing] [--with-node] [--with-images] [--with-message-tool] [--with-computer] [--with-http-api] [--with-skill-review] [--no-coding-agent] [--with-t3-code] [--with-browser] [--with-plugin <plugin>]... [--install-plugin <plugin>]... [--with-npm] [--renew-timeout-ms <ms>] [--desktop account|password|none]\n" +
  "       pnpm dev-gateway lock --instance <name> --agent <bot> --provider <provider> <profileId>\n" +
  "       pnpm dev-gateway unlock --instance <name> --agent <bot> --provider <provider>\n" +
  "       pnpm dev-gateway install-plugin --instance <name> <plugin>   (on a running instance; resumes an attempt it left)\n" +
  "       pnpm dev-gateway <list [--json]|prune>   (every instance on this machine)";

const desktopKind = (value: string) => {
  if (value !== "account" && value !== "password" && value !== "none")
    throw new Error(`--desktop takes account, password or none, not ${JSON.stringify(value)}`);
  return value;
};

export async function main(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  refuseWindows(platform);
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      instance: { type: "string" },
      json: { type: "boolean", default: false },
      "no-seed": { type: "boolean", default: false },
      "first-bot": { type: "boolean", default: false },
      "run-id": { type: "string" },
      "with-plugin": { type: "string", multiple: true },
      "install-plugin": { type: "string", multiple: true },
      "with-accounts": { type: "boolean", default: false },
      "with-browser": { type: "boolean", default: false },
      "with-node": { type: "boolean", default: false },
      "default-local-pairing": { type: "boolean", default: false },
      "renew-timeout-ms": { type: "string" },
      "with-images": { type: "boolean", default: false },
      "with-message-tool": { type: "boolean", default: false },
      "with-computer": { type: "boolean", default: false },
      "with-http-api": { type: "boolean", default: false },
      "with-skill-review": { type: "boolean", default: false },
      "no-coding-agent": { type: "boolean", default: false },
      "with-t3-code": { type: "boolean", default: false },
      "with-t3-code-sign-in": { type: "boolean", default: false },
      "ios-t3-proof-ca": { type: "string" },
      "ios-t3-proof-origin": { type: "string" },
      "with-npm": { type: "boolean", default: false },
      desktop: { type: "string" },
      agent: { type: "string" },
      provider: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  // The selector is validated before any command runs or any path is built.
  const selected = selectInstance(values.instance, env);
  const [command, ...rest] = positionals;
  // Start options are refused before any command runs, setup, list and prune included.
  if (command && command !== "start" && command !== "up") {
    for (const option of [
      "default-local-pairing",
      "first-bot",
      "with-images",
      "with-message-tool",
      "with-computer",
      "with-http-api",
      "with-skill-review",
      "no-coding-agent",
      "with-t3-code",
      "with-t3-code-sign-in",
      "ios-t3-proof-ca",
      "ios-t3-proof-origin",
      "with-browser",
      "with-npm",
      "renew-timeout-ms",
      "desktop",
    ] as const) {
      if (values[option] !== undefined && values[option] !== false)
        throw new Error(`--${option} is a start option; ${command} does not take it`);
    }
  }
  // Before any command runs, any version is probed or any instance changes: only start takes
  // it, only with plugins the desktop app carries, and never with the same plugin loaded.
  if (values["install-plugin"] && command !== "start" && command !== "up")
    throw new Error(`--install-plugin is a start option; ${command} does not take it`);
  const installing =
    command === "install-plugin" ? rest.slice(0, 1) : (values["install-plugin"] ?? []);
  if (command === "install-plugin" && installing.length === 0)
    throw new Error(`install-plugin takes the plugin to install: ${INSTALLABLE.join(", ")}`);
  for (const name of installing)
    if (!(INSTALLABLE as readonly string[]).includes(name))
      throw new Error(
        `--install-plugin takes ${INSTALLABLE.join(", ")}, not ${JSON.stringify(name)}`,
      );
  const both = installing.find((name) => (values["with-plugin"] ?? []).includes(name));
  if (both)
    throw new Error(
      `${both} is loaded with --with-plugin and installed with --install-plugin; start with one of them`,
    );
  if (command === "setup") {
    if (selected !== null)
      throw new Error("setup is for this checkout; it does not take --instance");
    if (env.OPENCLAW_BIN) {
      const { version } = openclawProgram(env);
      console.log(`OPENCLAW_BIN is OpenClaw ${version}; nothing to set up.`);
    } else await setupOpenclaw(PINNED_DIR, env);
    return;
  }
  if (command === "list" || command === "prune") {
    if (selected !== null) {
      throw new Error(
        `${command} covers every instance on this machine; it does not take --instance or CLAWTRATE_DEV_INSTANCE`,
      );
    }
    // `list` only reads markers and prints, so it alone may identify live processes everywhere.
    if (command === "list") list({ json: values.json, identify: readOnlyIdentity });
    else await prune();
    return;
  }
  const known = [
    "start",
    "up",
    "stop",
    "seed",
    "routines",
    "reset",
    "status",
    "approve",
    "lock",
    "unlock",
    "install-plugin",
  ];
  if (!command || !known.includes(command)) {
    console.log(USAGE);
    process.exitCode = command ? 1 : 0;
    return;
  }
  const renew = values["renew-timeout-ms"];
  const inst = openInstance(selected);
  const runId = values["run-id"];
  switch (command) {
    case "start":
    case "up":
      // The pinned OpenClaw, set up on first use; an OPENCLAW_BIN of an unlisted version is refused.
      if (!env.OPENCLAW_BIN && !openclawReady(env)) await setupOpenclaw(PINNED_DIR, env);
      openclawProgram(env);
      return start(inst, {
        seed: !values["no-seed"],
        ...(runId ? { runId } : {}),
        plugins: values["with-plugin"] ?? [],
        installPlugins: values["install-plugin"] ?? [],
        accounts: values["with-accounts"],
        browser: values["with-browser"],
        firstBot: values["first-bot"],
        defaultLocalPairing: values["default-local-pairing"],
        node: values["with-node"],
        images: values["with-images"],
        messageTool: values["with-message-tool"],
        computer: values["with-computer"],
        httpApi: values["with-http-api"],
        skillReview: values["with-skill-review"],
        noCodingAgent: values["no-coding-agent"],
        t3Code: values["with-t3-code"],
        t3CodeSignIn: values["with-t3-code-sign-in"],
        ...(values["ios-t3-proof-ca"] ? { iosT3ProofCa: values["ios-t3-proof-ca"] } : {}),
        ...(values["ios-t3-proof-origin"]
          ? { iosT3ProofOrigin: values["ios-t3-proof-origin"] }
          : {}),
        withNpm: values["with-npm"],
        ...(values.desktop !== undefined ? { desktop: desktopKind(values.desktop) } : {}),
        ...(renew !== undefined ? { renewTimeoutMs: Number(renew) } : {}),
      });
    case "stop":
      return stop(inst);
    case "seed":
      if (recordedStartOptions(inst).firstBot)
        throw new Error("A first-bot instance stays unseeded.");
      return seed(inst);
    case "install-plugin":
      return installOnRunning(inst, rest[0]!);
    case "routines": {
      const ids = await addScriptedRoutines(async (method, params) =>
        parseJsonOutput(
          await must(inst, [
            "gateway",
            "call",
            method,
            "--params",
            JSON.stringify(params),
            "--json",
          ]),
        ),
      );
      console.log(`Routines on ${label(inst)}: ${ids.join(", ")}`);
      return;
    }
    case "reset":
      return reset(inst, runId ? { runId } : {});
    case "status":
      return status(inst);
    case "approve":
      await approve(inst, rest[0]);
      return;
    case "lock":
    case "unlock": {
      const profileId = command === "lock" ? rest[0] : null;
      if (
        !values.agent ||
        !values.provider ||
        (command === "lock" ? rest.length !== 1 : rest.length !== 0)
      ) {
        throw new Error(USAGE);
      }
      const order = await lockOrder(inst, {
        bot: values.agent,
        provider: values.provider,
        profileId: profileId ?? null,
      });
      console.log(
        `${values.agent}'s stored order for ${values.provider} on ${label(inst)}: ${order ? JSON.stringify(order) : "none"}`,
      );
      return;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // A signal ends the command at its next step, never inside one: a check and
  // the change it allows are one synchronous step. A kill can land anywhere,
  // which is why every process is recorded before its gate opens
  // (`spawnRecorded`). Locks are released by the operating system when the
  // process exits.
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    process.once(signal, () => {
      console.error(`Interrupted by ${signal}.`);
      process.exit(code);
    });
  }
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
