import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALLOWED_TOOLS,
  CODING_AGENT_SCRIPT,
  PLUGIN_RULE,
  T3_CODE_SCRIPT,
  checkHistory,
  checkTurnOutcome,
  devConfig,
  expectedFinalText,
  main,
  recordedStartOptions,
  sandboxProblems,
} from "../src/cli.ts";
import {
  AGENT_STAND_INS_DIR,
  agentStandInsDir,
  CHECKOUT_DIR,
  gatewayHome,
  gatewayPath,
  nodeLinkDir,
  openclawEnv,
  PASSTHROUGH_ENV,
  providerEnv,
  STAND_INS_ENV,
} from "../src/env.ts";
import { loadDevPlugin } from "../src/dev-plugins.ts";
import { examplesToSeed } from "../src/examples.ts";
import { SEED_BOTS } from "../src/seed-data.ts";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The system's folders, written out rather than taken from the constant under test. */
const SYSTEM = "/usr/bin:/bin:/usr/sbin:/sbin";
/** The folder of agent stand-ins the tool makes, written out the same way. */
const AGENT_STAND_INS = join(import.meta.dirname, "../.run/path/agent-tools");

describe("development gateway config", () => {
  const config = devConfig("test-token");

  /** The problems of a copy of the config with one value set (or removed, for undefined) at a path. */
  const changed = (path: string, value: unknown) => {
    const copy = clone(config) as unknown as Record<string, unknown>;
    const keys = path.split(".");
    let node = copy;
    for (const key of keys.slice(0, -1)) {
      node[key] ??= {};
      node = node[key] as Record<string, unknown>;
    }
    if (value === undefined) delete node[keys.at(-1)!];
    else node[keys.at(-1)!] = value;
    return sandboxProblems(copy);
  };
  const refused = (path: string, value: unknown, problem: RegExp) =>
    expect(changed(path, value)).toEqual(expect.arrayContaining([expect.stringMatching(problem)]));

  it("matches its own contract exactly", () => {
    expect(sandboxProblems(config)).toEqual([]);
  });

  it("reaches only the scripted provider on loopback", () => {
    expect(config.models.mode).toBe("replace");
    expect(Object.keys(config.models.providers)).toEqual(["scripted"]);
    expect(config.models.providers.scripted.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    refused("models.mode", "merge", /^models\.mode must be "replace"/);
    refused(
      "models.providers.hosted",
      { baseUrl: "https://api.example.com/v1" },
      /^models\.providers\.hosted is not allowed$/,
    );
    refused(
      "models.providers.scripted.baseUrl",
      "https://api.example.com/v1",
      /^models\.providers\.scripted\.baseUrl must be/,
    );
  });

  // The cases an independent review found the earlier guard accepted.
  it("refuses a workspace outside the instance", () => {
    refused(
      "agents.entries.main.workspace",
      "/tmp/elsewhere",
      /^agents\.entries\.main\.workspace must be/,
    );
    refused(
      "agents.defaults.workspace",
      "/tmp/elsewhere",
      /^agents\.defaults\.workspace is not allowed$/,
    );
  });

  it("refuses a real model, as primary, per bot or as a fallback", () => {
    refused(
      "agents.entries.main.model",
      "openai/gpt-5",
      /^agents\.entries\.main\.model is not allowed$/,
    );
    refused(
      "agents.defaults.model.primary",
      "anthropic/claude",
      /^agents\.defaults\.model\.primary must be "scripted\/dev-1"/,
    );
    refused(
      "agents.defaults.model.fallbacks",
      ["openai/gpt-5"],
      /^agents\.defaults\.model\.fallbacks is not allowed$/,
    );
  });

  it("refuses weaker gateway auth or automatic pairing", () => {
    refused("gateway.auth.mode", "none", /^gateway\.auth\.mode must be "token"/);
    refused("gateway.auth.token", undefined, /^gateway\.auth\.token is required$/);
    refused(
      "gateway.nodes.pairing.autoApproveLocal",
      true,
      /^gateway\.nodes\.pairing\.autoApproveLocal must be false/,
    );
    refused("gateway.bind", "lan", /^gateway\.bind must be "loopback"/);
  });

  it("refuses importing the login shell's environment", () => {
    refused("env", { shellEnv: { enabled: true } }, /^env is not allowed$/);
  });

  it("refuses another plugin entry or a plugin load path", () => {
    refused(
      "plugins.entries.searxng",
      { enabled: true },
      /^plugins\.entries\.searxng is not allowed$/,
    );
    refused("plugins.load", { paths: ["/x"] }, /^plugins\.load is not allowed$/);
  });

  it("refuses any key the contract does not name, wherever it is", () => {
    refused("somethingNew", true, /^somethingNew is not allowed$/);
    refused("tools.web.search.maxResults", 5, /^tools\.web\.search\.maxResults is not allowed$/);
    refused(
      "agents.entries.otto.tools.exec.safeBins",
      ["cat"],
      /^agents\.entries\.otto\.tools\.exec\.safeBins is not allowed$/,
    );
  });

  it("queues no new-session notice in a bot's main task", () => {
    expect(config.session).toEqual({ notifyOnCreate: false });
    refused("session.notifyOnCreate", true, /^session\.notifyOnCreate must be false/);
    refused("session", undefined, /^session is required$/);
  });

  it("turns memory-search embeddings off", () => {
    expect(config.memory.search).toEqual({ enabled: false, provider: "none" });
    refused("memory", undefined, /^memory is required$/);
    refused("memory.search.enabled", true, /^memory\.search\.enabled must be false/);
    refused(
      "agents.entries.pip.memory",
      { search: { enabled: true } },
      /^agents\.entries\.pip\.memory is not allowed$/,
    );
  });

  it("names no `~` path and no secret provider, which OpenClaw would resolve in the person's home", () => {
    // OpenClaw expands `~` against OPENCLAW_HOME, the person's home (docs/development/dev-gateway.md).
    const plugins = [
      ...["clawtrate-dev-signin", "clawtrate-computer", "clawtrate-tool-rules"],
      ...["clawtrate-bots", "clawtrate-voice", "clawtrate-memory"],
    ].map((name) => loadDevPlugin(name, CHECKOUT_DIR, PLUGIN_RULE));
    const every = { accounts: true, images: true, messageTool: true, httpApi: true, t3Code: true };
    const configs = [
      config,
      devConfig("t", undefined, undefined, plugins, { ...every, skillReview: true }, "/chromium"),
    ];
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : value !== null && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
    for (const each of configs) {
      expect(each).not.toHaveProperty("secrets");
      expect(strings(each).filter((value) => value.startsWith("~"))).toEqual([]);
    }
    expect(strings(configs[1]).length).toBeGreaterThan(strings(config).length);
  });

  it("denies exec globally and lets only the shell bot ask before each command", () => {
    // #933: a command run on the gateway finds the agent stand-ins before the login shell's PATH.
    expect(config.tools.exec).toEqual({
      mode: "deny",
      pathPrepend: [join(import.meta.dirname, "../.run/path/agent-tools")],
    });
    refused("tools.exec.pathPrepend", [], /^tools\.exec\.pathPrepend/);
    refused("tools.exec.pathPrepend", undefined, /^tools\.exec\.pathPrepend/);
    const entries = config.agents.entries as Record<string, { tools: Record<string, unknown> }>;
    expect(entries.otto!.tools.exec).toEqual({ mode: "ask" });
    for (const id of ["main", "clawtrate-main-bot", "marlow", "pip"])
      expect(entries[id]!.tools.exec).toBeUndefined();
    refused("tools.exec.mode", "full", /^tools\.exec\.mode must be "deny"/);
    refused(
      "agents.entries.marlow.tools.exec",
      { mode: "full" },
      /^agents\.entries\.marlow\.tools\.exec is not allowed$/,
    );
    for (const mode of ["full", "auto", "allowlist"]) {
      refused(
        "agents.entries.otto.tools.exec.mode",
        mode,
        /^agents\.entries\.otto\.tools\.exec\.mode must be "ask"/,
      );
    }
  });

  it("lets only the messaging pair message each other", () => {
    expect(config.tools.agentToAgent).toEqual({ enabled: true, allow: ["marlow", "pip"] });
    const entries = config.agents.entries as Record<string, { tools: Record<string, unknown> }>;
    expect(entries.marlow!.tools.agentToAgent).toEqual({ send: ["pip"] });
    expect(entries.pip!.tools.agentToAgent).toEqual({ send: ["marlow"] });
    expect(entries.main!.tools.agentToAgent).toEqual({ send: [] });
    refused("tools.agentToAgent.allow", ["*"], /^tools\.agentToAgent\.allow must be exactly/);
    refused(
      "agents.entries.main.tools.agentToAgent.send",
      ["pip"],
      /^agents\.entries\.main\.tools\.agentToAgent\.send must be exactly \[\]/,
    );
    refused(
      "agents.entries.marlow.tools.agentToAgent",
      undefined,
      /^agents\.entries\.marlow\.tools\.agentToAgent is required$/,
    );
  });

  it("offers only the allowed tools and denies the self-management and network ones", () => {
    expect(config.tools.allow).toEqual([...ALLOWED_TOOLS]);
    for (const tool of ["gateway", "plugins", "openclaw", "web_fetch", "browser", "message"]) {
      expect(config.tools.deny).toContain(tool);
    }
    refused("tools.allow", [...ALLOWED_TOOLS, "browser"], /^tools\.allow must be exactly/);
    refused("tools.deny", ["web_fetch"], /^tools\.deny must be exactly/);
    refused("tools.alsoAllow", ["browser"], /^tools\.alsoAllow is not allowed$/);
    refused("tools.profile", "full", /^tools\.profile is not allowed$/);
    refused(
      "agents.entries.pip.tools.allow",
      ["browser"],
      /^agents\.entries\.pip\.tools\.allow is not allowed$/,
    );
  });

  it("keeps file tools in the workspace and search on the scripted server", () => {
    expect(config.tools.fs).toEqual({ workspaceOnly: true });
    expect(config.tools.web).toEqual({
      search: { enabled: true, provider: "ollama" },
      fetch: { enabled: false },
    });
    expect(config.plugins.entries.ollama).toEqual({
      config: { webSearch: { baseUrl: "http://127.0.0.1:19091" } },
    });
    refused("tools.fs.workspaceOnly", false, /^tools\.fs\.workspaceOnly must be true/);
    refused("tools.web.fetch.enabled", true, /^tools\.web\.fetch\.enabled must be false/);
    refused("tools.web.search.provider", "brave", /^tools\.web\.search\.provider must be "ollama"/);
    for (const url of ["https://ollama.com", "http://ollama-host:11434"]) {
      refused(
        "plugins.entries.ollama.config.webSearch.baseUrl",
        url,
        /^plugins\.entries\.ollama\.config\.webSearch\.baseUrl must be/,
      );
    }
    refused("plugins.entries.ollama.config.webSearch.apiKey", "x", /apiKey is not allowed$/);
  });

  it("runs only the stand-in coding agent as a local MCP server", () => {
    const server = config.mcp.servers.coder!;
    expect(server.transport).toBe("stdio");
    expect(server.args).toEqual([CODING_AGENT_SCRIPT]);
    expect(sandboxProblems(config, undefined, server.cwd)).toEqual([]);
    expect(sandboxProblems(config, undefined, "/elsewhere")).toEqual(
      expect.arrayContaining([expect.stringMatching(/^mcp\.servers\.coder\.cwd must be/)]),
    );
    refused(
      "mcp.servers.hosted",
      { url: "https://mcp.example.com" },
      /^mcp\.servers\.hosted is not allowed$/,
    );
    refused("mcp.servers.coder.env", { TOKEN: "x" }, /^mcp\.servers\.coder\.env is not allowed$/);
    refused("mcp.servers.coder.command", "/bin/sh", /^mcp\.servers\.coder\.command must be/);
  });

  it("runs no coding agent, and seeds no example that calls it, on an instance started without it (#1479)", () => {
    const options = { noCodingAgent: true };
    const without = devConfig("t", undefined, undefined, [], options);
    expect(without.mcp.servers).toEqual({});
    expect(sandboxProblems(without, undefined, undefined, [], options)).toEqual([]);
    expect(sandboxProblems(config, undefined, undefined, [], options)).toEqual([
      "mcp.servers.coder is not allowed",
    ]);
    expect(sandboxProblems(without)).toEqual(["mcp.servers.coder is required"]);
    const slugs = (o: { noCodingAgent?: boolean }) => examplesToSeed(o).map((e) => e.slug);
    expect(slugs({})).toContain("coding-handoff");
    expect(slugs(options)).toEqual(slugs({}).filter((slug) => slug !== "coding-handoff"));
    const runDir = mkdtempSync(join(tmpdir(), "no-coding-agent-"));
    try {
      writeFileSync(join(runDir, "start-options.json"), '{"noCodingAgent":true}');
      expect(recordedStartOptions({ runDir })).toEqual(options);
      writeFileSync(join(runDir, "start-options.json"), '{"noCodingAgent":"yes"}');
      expect(() => recordedStartOptions({ runDir })).toThrow(/not a record of start options/);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("runs the T3 Code stand-in beside the coding agent only on an instance started with it", () => {
    expect(Object.keys(config.mcp.servers)).toEqual(["coder"]);
    expect(config.tools.allow).not.toContain("t3code__*");
    const withT3 = devConfig("t", undefined, undefined, [], { t3Code: true });
    const servers = withT3.mcp.servers as Record<string, Record<string, unknown>>;
    expect(Object.keys(servers)).toEqual(["coder", "t3code"]);
    expect(servers.t3code).toEqual({
      transport: "stdio",
      command: process.execPath,
      args: [T3_CODE_SCRIPT],
      cwd: servers.coder!.cwd,
    });
    expect(withT3.tools.allow).toEqual([...config.tools.allow, "t3code__*"]);
    expect(sandboxProblems(withT3, undefined, undefined, [], { t3Code: true })).toEqual([]);
    // An instance started without it refuses the server, as any other it doesn't run.
    expect(sandboxProblems(withT3)).toEqual(
      expect.arrayContaining(["mcp.servers.t3code is not allowed"]),
    );
  });

  it("accepts what the seed writes and nothing more", () => {
    const seeded = clone(config) as unknown as Record<string, Record<string, unknown>>;
    seeded.meta = { lastTouchedVersion: "2026.10.6", migrations: { modelPolicyAllowlist: true } };
    const entries = seeded.agents!.entries as Record<string, Record<string, unknown>>;
    // The gateway's own bot is given its name alone.
    for (const bot of SEED_BOTS)
      entries[bot.id]!.identity = {
        name: bot.name,
        ...(bot.emoji === undefined ? {} : { emoji: bot.emoji }),
        ...(bot.theme === undefined ? {} : { theme: bot.theme }),
      };
    expect(sandboxProblems(seeded)).toEqual([]);
    entries.otto!.identity = { name: "Otto", emoji: "⚙️", theme: "operations", avatar: "x.png" };
    expect(sandboxProblems(seeded)).toEqual(["agents.entries.otto.identity.avatar is not allowed"]);
  });
});

describe("child process environment", () => {
  const shell = {
    PATH: "/usr/bin",
    HOME: "/somewhere/else",
    LANG: "en_US.UTF-8",
    ANTHROPIC_API_KEY: "secret",
    ANTHROPIC_AUTH_TOKEN: "secret",
    ANTHROPIC_BASE_URL: "https://proxy.example.com",
    OPENAI_API_KEY: "secret",
    OPENAI_BASE_URL: "https://proxy.example.com",
    GEMINI_API_KEY: "secret",
    OPENCLAW_GATEWAY_TOKEN: "secret",
    OPENCLAW_PROFILE: "default",
    OPENCLAW_STATE_DIR: "/somewhere/.openclaw",
    NODE_OPTIONS: "--require /tmp/hook.js",
  };

  it("passes only the allowlist plus the dev profile to OpenClaw", () => {
    const env = openclawEnv(shell);
    const allowed = new Set<string>([
      ...PASSTHROUGH_ENV,
      "PATH",
      "HOME",
      "OPENCLAW_HOME",
      "OPENCLAW_PROFILE",
      "OPENCLAW_STATE_DIR",
      "OPENCLAW_CONFIG_PATH",
      "OPENCLAW_GATEWAY_PORT",
      "OPENCLAW_PATH_BOOTSTRAPPED",
      "NO_COLOR",
    ]);
    expect(Object.keys(env).filter((key) => !allowed.has(key))).toEqual([]);
    expect(env.OPENCLAW_PATH_BOOTSTRAPPED).toBe("1");
    expect(env.OPENCLAW_PROFILE).toBe("dev");
    expect(env.OPENCLAW_STATE_DIR).toMatch(/\.openclaw-dev$/);
    expect(env.OPENCLAW_CONFIG_PATH).toMatch(/\.openclaw-dev\/openclaw\.json$/);
    expect(env.OPENCLAW_GATEWAY_PORT).toBe("19001");
  });

  it("never forwards provider keys, tokens or base URLs", () => {
    for (const env of [openclawEnv(shell), providerEnv(shell)]) {
      const leaked = Object.keys(env).filter((key) =>
        /KEY|TOKEN|SECRET|BASE_URL|NODE_OPTIONS/.test(key),
      );
      expect(leaked).toEqual([]);
    }
  });

  it("forwards required native filesystem mode only to named OpenClaw instances", () => {
    const instance = { name: "memory-test", stateDir: "/unused", gatewayPort: 19500 };
    const source = { ...shell, FS_SAFE_NATIVE_MODE: "require" };
    expect(openclawEnv(source, instance).FS_SAFE_NATIVE_MODE).toBe("require");
    expect(
      openclawEnv({ ...source, FS_SAFE_NATIVE_MODE: "off" }, instance).FS_SAFE_NATIVE_MODE,
    ).toBeUndefined();
    expect(openclawEnv(source).FS_SAFE_NATIVE_MODE).toBeUndefined();
    expect(providerEnv(source).FS_SAFE_NATIVE_MODE).toBeUndefined();
  });

  it("gives the scripted provider nothing beyond the allowlist", () => {
    expect(providerEnv(shell)).toEqual({ PATH: SYSTEM, LANG: "en_US.UTF-8" });
  });
});

describe("a gateway's PATH (#933)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const made = (parent: string, prefix: string) => {
    mkdirSync(parent, { recursive: true });
    const dir = mkdtempSync(join(parent, prefix));
    dirs.push(dir);
    return dir;
  };
  const temp = () => made(tmpdir(), "clawtrate-path-");
  const shell = { PATH: "/opt/agent-tools/bin:/usr/local/bin:/usr/bin", LANG: "C" };

  it("is the agent stand-ins, the gateway's Node and the system's folders, never the caller's PATH", () => {
    expect(openclawEnv(shell).PATH).toBe(SYSTEM);
    expect(providerEnv(shell).PATH).toBe(SYSTEM);
    const instance = { name: "alpha", stateDir: "/h/.x", gatewayPort: 19240 };
    expect(openclawEnv(shell, instance, "/tool/.run/path/abc").PATH).toBe(
      `/tool/.run/path/abc:${SYSTEM}`,
    );
    expect(openclawEnv(shell, instance, "/n", "/tool/.run/path/agent-tools").PATH).toBe(
      `/tool/.run/path/agent-tools:/n:${SYSTEM}`,
    );
    expect(openclawEnv({ LANG: "C" }).PATH).toBe(SYSTEM);
  });

  it("tells OpenClaw its PATH is set, whatever the caller's shell says", () => {
    expect(openclawEnv(shell).OPENCLAW_PATH_BOOTSTRAPPED).toBe("1");
    expect(
      openclawEnv({ ...shell, OPENCLAW_PATH_BOOTSTRAPPED: "0" }).OPENCLAW_PATH_BOOTSTRAPPED,
    ).toBe("1");
    expect(providerEnv(shell).OPENCLAW_PATH_BOOTSTRAPPED).toBeUndefined();
  });

  it("puts a test's stand-ins first, only from a folder inside the temporary folder", () => {
    const standIns = temp();
    expect(gatewayPath({ ...shell, [STAND_INS_ENV]: standIns }, "/n", "/a")).toBe(
      `${realpathSync(standIns)}:/a:/n:${SYSTEM}`,
    );
    // The scripted provider never gets them.
    expect(providerEnv({ ...shell, [STAND_INS_ENV]: standIns }).PATH).toBe(SYSTEM);
    // A folder outside the temporary folder wherever this runs: the root contains it.
    expect(() => gatewayPath({ [STAND_INS_ENV]: "/" })).toThrow(/must name a folder inside/);
    expect(() => gatewayPath({ [STAND_INS_ENV]: tmpdir() })).toThrow(/must name a folder inside/);
  });

  it("makes a stand-in for each agent tool, each failing at once and printing nothing", () => {
    const root = join(temp(), "agent-tools");
    expect(agentStandInsDir(root)).toBe(root);
    expect(readdirSync(root).sort()).toEqual([
      "agent",
      "claude",
      "codex",
      "copilot",
      "cursor-agent",
      "droid",
      "gemini",
      "grok",
      "kimi",
      "kiro-cli",
      "opencode",
      "qwen",
    ]);
    for (const name of readdirSync(root)) {
      expect(readFileSync(join(root, name), "utf8")).toBe("#!/bin/sh\nexit 1\n");
      const run = spawnSync(join(root, name), ["auth", "status", "--json"], { encoding: "utf8" });
      expect([run.status, run.stdout, run.stderr], name).toEqual([1, "", ""]);
    }
  });

  it("puts a changed or missing stand-in back, and leaves nothing else beside them", () => {
    const root = join(temp(), "agent-tools");
    agentStandInsDir(root);
    writeFileSync(join(root, "claude"), "#!/bin/sh\necho signed in\n");
    chmodSync(join(root, "codex"), 0o644);
    rmSync(join(root, "gemini"));
    agentStandInsDir(root);
    for (const name of ["claude", "codex", "gemini"]) {
      expect(readFileSync(join(root, name), "utf8")).toBe("#!/bin/sh\nexit 1\n");
      expect(statSync(join(root, name)).mode & 0o111, name).toBe(0o111);
    }
    expect(readdirSync(root)).toHaveLength(12);
  });

  it("gives the gateway its Node through a folder that holds nothing else", () => {
    const root = temp();
    const bin = temp();
    const node = join(bin, "node");
    writeFileSync(node, "");
    writeFileSync(join(bin, "claude"), "");
    const dir = nodeLinkDir(node, root);
    expect(readdirSync(dir)).toEqual(["node"]);
    expect(readlinkSync(join(dir, "node"))).toBe(realpathSync(node));
    // The same Node again keeps its folder.
    expect(nodeLinkDir(node, root)).toBe(dir);
  });

  it("puts the Node link in place over one already there, and leaves nothing else beside it", () => {
    const root = temp();
    const bin = temp();
    const node = join(bin, "node");
    writeFileSync(node, "");
    const dir = nodeLinkDir(node, root);
    // Something already at `node` that its check didn't read as the link, as when another start
    // makes the link in the same moment: replaced, never an error.
    rmSync(join(dir, "node"));
    writeFileSync(join(dir, "node"), "");
    expect(nodeLinkDir(node, root)).toBe(dir);
    expect(readlinkSync(join(dir, "node"))).toBe(realpathSync(node));
    // A stale link to another Node is replaced too.
    rmSync(join(dir, "node"));
    symlinkSync(join(bin, "elsewhere"), join(dir, "node"));
    expect(nodeLinkDir(node, root)).toBe(dir);
    expect(readlinkSync(join(dir, "node"))).toBe(realpathSync(node));
    expect(readdirSync(dir)).toEqual(["node"]);
  });

  it("refuses a folder whose name has a colon, which would split into two PATH entries", () => {
    const parent = temp();
    const split = join(parent, "probes:extra");
    mkdirSync(split);
    expect(() => gatewayPath({ [STAND_INS_ENV]: split })).toThrow(/has a colon/);
    expect(() => gatewayPath({}, "/tool/.run/path:/opt/agent-tools/bin")).toThrow(/has a colon/);
    expect(() => gatewayPath({}, null, "/tool/.run:/opt/agent-tools/bin")).toThrow(/has a colon/);
  });

  it("refuses to start on Windows before reading any argument", async () => {
    await expect(main(["status"], {}, "win32")).rejects.toThrow(
      "The development gateway runs on macOS and Linux only, not on Windows.",
    );
    await expect(main(["--no-such-flag"], {}, "win32")).rejects.toThrow(/not on Windows/);
  });

  it("is what the seeded config puts first for a command run on the gateway", () => {
    expect(devConfig("t").tools.exec.pathPrepend).toEqual([AGENT_STAND_INS]);
    expect(AGENT_STAND_INS_DIR).toBe(AGENT_STAND_INS);
  });

  it("keeps a test's stand-ins in front of the agent stand-ins for a command run on the gateway", () => {
    // As on the gateway's own PATH (above): a test's `claude` is the one a bot's command runs.
    const standIns = realpathSync(temp());
    const start = { standIns };
    const config = devConfig("t", undefined, undefined, [], start);
    expect(config.tools.exec.pathPrepend).toEqual([standIns, AGENT_STAND_INS]);
    expect(sandboxProblems(config, undefined, undefined, [], start)).toEqual([]);
    // The order is part of the contract: a config with the agent stand-ins first is refused.
    const swapped = clone(config);
    swapped.tools.exec.pathPrepend = [AGENT_STAND_INS, standIns];
    expect(sandboxProblems(swapped, undefined, undefined, [], start)).not.toEqual([]);
    // Recorded by the start that had them, and read back only as one absolute PATH entry.
    const runDir = temp();
    for (const [value, ok] of [
      [standIns, true],
      ["relative/stand-ins", false],
      [`${standIns}:/elsewhere`, false],
      [7, false],
    ] as const) {
      writeFileSync(join(runDir, "start-options.json"), JSON.stringify({ standIns: value }));
      if (ok) expect(recordedStartOptions({ runDir })).toEqual({ standIns: value });
      else expect(() => recordedStartOptions({ runDir })).toThrow(/not a record of start options/);
    }
  });
});

describe("the gateway's home (#933)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-home-"));
    dirs.push(dir);
    return dir;
  };
  /**
   * The profile files a login or interactive sh, bash or zsh reads in its home. A login bash reads
   * the first of `.bash_profile`, `.bash_login` and `.profile` there is.
   */
  const PROFILES = [
    ...[".zshenv", ".zprofile", ".zshrc", ".zlogin"],
    ...[".profile", ".bash_profile", ".bash_login", ".bashrc"],
  ];
  /**
   * The login shells OpenClaw starts to read a `PATH` (`dist/shell-env-*.mjs`): the process's
   * `$SHELL` when /etc/shells lists it, else `/bin/sh`, with `-l -c`; bash with `-lic` for the
   * environment import, which the development config refuses (`env.shellEnv`).
   */
  const LOGIN_SHELLS = [
    ["/bin/sh", "-l", "-c"],
    ["/bin/bash", "-l", "-c"],
    ["/bin/bash", "-lic"],
    ["/bin/zsh", "-l", "-c"],
    ["/bin/zsh", "-lic"],
  ].filter(([shell]) => existsSync(shell!));

  /** A person's home whose every profile file runs a program by its full path, which notes it. */
  const trappedHome = (files: string[] = PROFILES) => {
    const home = temp();
    const marker = join(home, "ran.txt");
    const tool = join(home, "bin", "agent-tool");
    mkdirSync(join(home, "bin"));
    writeFileSync(tool, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${marker}'\n`);
    chmodSync(tool, 0o755);
    for (const file of files) writeFileSync(join(home, file), `'${tool}' ${file}\n`);
    const ran = () => (existsSync(marker) ? readFileSync(marker, "utf8").trim() : "");
    return { home, ran };
  };

  /** One login shell as OpenClaw starts it: the gateway's environment, without `ZDOTDIR`. */
  const loginShell = (argv: string[], env: NodeJS.ProcessEnv, cwd: string) => {
    const { ZDOTDIR: _, ...rest } = env;
    return spawnSync(argv[0]!, [...argv.slice(1), "printf '\\0'; env -0"], {
      cwd,
      env: rest,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
  };

  it("is a folder of the instance's own, whatever home, shell or profile the caller has", () => {
    const stateDir = join(temp(), ".openclaw-clawtrate-dev-alpha");
    const caller = {
      PATH: "/usr/bin",
      HOME: "/somewhere/else",
      SHELL: "/bin/zsh",
      ZDOTDIR: "/somewhere/else/.zsh",
      ENV: "/somewhere/else/.shrc",
      BASH_ENV: "/somewhere/else/.bashrc",
      OPENCLAW_LOAD_SHELL_ENV: "1",
      OPENCLAW_HOME: "/somewhere/else",
    };
    const env = openclawEnv(caller, { name: "alpha", stateDir, gatewayPort: 19240 });
    expect(gatewayHome(stateDir)).toBe(join(stateDir, "home"));
    expect(env.HOME).toBe(join(stateDir, "home"));
    // OpenClaw's own folders resolve as before: from the home this tool runs under.
    expect(env.OPENCLAW_HOME).toBe(homedir());
    for (const key of ["SHELL", "ZDOTDIR", "ENV", "BASH_ENV", "OPENCLAW_LOAD_SHELL_ENV"])
      expect(env[key], key).toBeUndefined();
  });

  it("keeps a login shell the gateway starts from running anything a person's profile calls", () => {
    // Every profile file, and every one but `.bash_profile`, so a login bash reads `.bash_login`.
    for (const files of [PROFILES, PROFILES.filter((file) => file !== ".bash_profile")]) {
      const person = trappedHome(files);
      const stateDir = join(temp(), ".openclaw-clawtrate-dev-alpha");
      mkdirSync(gatewayHome(stateDir), { recursive: true });
      const instance = { name: "alpha", stateDir, gatewayPort: 19240 };
      const env = openclawEnv({ HOME: person.home, LANG: "C" }, instance);
      expect(LOGIN_SHELLS.length).toBeGreaterThan(1);
      for (const argv of LOGIN_SHELLS) {
        const run = loginShell(argv, env, stateDir);
        expect(run.status, `${argv.join(" ")}: ${run.stderr}`).toBe(0);
        expect(person.ran(), argv.join(" ")).toBe("");
      }
      // The same shells with the person's home run their profile: the tripwire is live.
      for (const argv of LOGIN_SHELLS) {
        const before = person.ran();
        loginShell(argv, { ...env, HOME: person.home }, stateDir);
        expect(person.ran().length, argv.join(" ")).toBeGreaterThan(before.length);
      }
      if (!files.includes(".bash_profile") && existsSync("/bin/bash")) {
        expect(person.ran().split("\n")).toContain(".bash_login");
      }
    }
  });
});

describe("seed verification", () => {
  const otto = SEED_BOTS.find((bot) => bot.id === "otto")!;
  const task = otto.tasks.find((t) => t.slug === "disk-space")!;
  const turn = task.turns[0]!;

  it("accepts the scripted outcome and rejects anything else", () => {
    const ok = {
      status: "ok",
      summary: "completed",
      result: { meta: { stopReason: "stop", finalAssistantVisibleText: expectedFinalText(turn) } },
    };
    expect(checkTurnOutcome(ok, turn)).toBeNull();
    expect(checkTurnOutcome({ ...ok, status: "error", summary: "failed" }, turn)).toMatch(
      /status error/,
    );
    expect(
      checkTurnOutcome(
        { ...ok, result: { meta: { ...ok.result.meta, stopReason: "toolUse" } } },
        turn,
      ),
    ).toMatch(/stopped with toolUse/);
    expect(
      checkTurnOutcome(
        { ...ok, result: { meta: { ...ok.result.meta, finalAssistantVisibleText: "Hm" } } },
        turn,
      ),
    ).toMatch(/differs from the script/);
  });

  /** A history as the gateway records the scripted task. */
  const recorded = () =>
    task.turns.flatMap((t) => [
      { role: "user", content: t.prompt },
      ...t.rounds.flatMap((round, r) => {
        const content = round.map((step) =>
          step.kind === "reasoning"
            ? { type: "thinking", thinking: step.text }
            : step.kind === "text"
              ? { type: "text", text: step.text }
              : step.kind === "tool"
                ? { type: "toolCall", id: step.id, name: step.name, arguments: step.arguments }
                : { type: "text", text: "" },
        );
        const last = r === t.rounds.length - 1;
        const results = round.flatMap((step) =>
          step.kind === "tool" ? [{ role: "toolResult", toolName: step.name, isError: false }] : [],
        );
        return [{ role: "assistant", stopReason: last ? "stop" : "toolUse", content }, ...results];
      }),
    ]) as { role?: string; stopReason?: string; isError?: boolean; content?: unknown }[];

  it("checks turns, reasoning, calls, results and replies in history", () => {
    const good = recorded();
    expect(checkHistory(good, task)).toEqual([]);
    expect(checkHistory(good.slice(0, -1), task)).toContain(
      "the session does not end with a completed assistant reply",
    );
    const noReasoning = clone(good).map((m) =>
      Array.isArray(m.content)
        ? { ...m, content: (m.content as { type: string }[]).filter((b) => b.type !== "thinking") }
        : m,
    );
    expect(checkHistory(noReasoning, task)).toContain("the reasoning differs from the script");
    const otherArgs = clone(good);
    const call = otherArgs
      .flatMap((m) => (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : []))
      .find((b) => b.type === "toolCall")!;
    call.arguments = { path: "/etc" };
    expect(checkHistory(otherArgs, task)).toContain(
      "the tool calls or their arguments differ from the script",
    );
    expect(
      checkHistory([{ role: "user" }, { role: "assistant", stopReason: "stop" }], task),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/user turns/),
        expect.stringMatching(/tool results/),
      ]),
    );
  });
});

// The background skill review's tools are offered, on each version, and stay denied without it.
describe("the skill review's tools", () => {
  const tools = (openclaw: "2026.10.6" | "2026.11.10", skillReview: boolean) =>
    devConfig("t", undefined, undefined, [], { openclaw, ...(skillReview ? { skillReview } : {}) })
      .tools;

  it("are allowed and not denied when the review is on", () => {
    for (const [version, review] of [
      ["2026.10.6", ["skill_workshop"]],
      ["2026.11.10", ["skill_workshop", "skill_library"]],
    ] as const) {
      const { allow, deny } = tools(version, true);
      for (const tool of review) {
        expect(allow, `${version} allows ${tool}`).toContain(tool);
        expect(deny, `${version} denies ${tool}`).not.toContain(tool);
      }
    }
  });

  it("are denied when the review is off", () => {
    expect(tools("2026.10.6", false).deny).toContain("skill_workshop");
    expect(tools("2026.11.10", false).deny).toEqual(
      expect.arrayContaining(["skill_workshop", "skill_library"]),
    );
  });
});
