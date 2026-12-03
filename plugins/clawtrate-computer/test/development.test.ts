// Taking control registers only on a named development instance the dev-gateway
// tool started. A gateway configured as the README describes, with a valid
// managed profile for each bot, gets watching only: no take, input or release
// method. Each instance here is built in a temporary home, as the tool leaves
// one: the state folder, its marker naming this process, and the plugin's copy
// inside the folder.

import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { developmentInstanceProblem as signinCheck } from "../../clawtrate-dev-signin/index.js";
import { developmentInstanceProblem as computerCheck } from "../lib/development.js";
import { BASE_CONFIG, BROWSER_CONFIG } from "./harness.ts";

const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const temps: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Plugin = { register(api: unknown): void };
let loads = 0;
async function load(dir: string): Promise<Plugin> {
  loads += 1;
  const url = `${pathToFileURL(join(dir, "index.js")).href}?load=${loads}`;
  return ((await import(url)) as { default: Plugin }).default;
}

/** A gateway's plugin api, configured as the README says, that counts what is registered. */
function gateway() {
  const registered: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  return {
    registered,
    warnings,
    notes,
    api: {
      pluginConfig: BASE_CONFIG,
      config: BROWSER_CONFIG,
      runtime: { config: { current: () => BROWSER_CONFIG } },
      logger: {
        info: (m: string) => notes.push(m),
        warn: (m: string) => warnings.push(m),
        error() {},
      },
      registerGatewayMethod: (name: string) => registered.push(`method ${name}`),
      registerHttpRoute: (route: { path: string }) => registered.push(`route ${route.path}`),
      registerService: () => registered.push("service"),
      on: (name: string) => registered.push(`hook ${name}`),
    },
  };
}

function instance(name = "computer") {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-computer-dev-")));
  temps.push(home);
  const stateDir = join(home, `.openclaw-clawtrate-dev-${name}`);
  const copy = join(stateDir, "clawtrate-plugins", "clawtrate-computer");
  mkdirSync(copy, { recursive: true });
  cpSync(join(PLUGIN_DIR, "index.js"), join(copy, "index.js"));
  cpSync(join(PLUGIN_DIR, "lib"), join(copy, "lib"), { recursive: true });
  writeFileSync(
    join(stateDir, ".clawtrate-dev-gateway"),
    JSON.stringify({
      createdBy: "clawtrate tools/dev-gateway",
      instance: name,
      gatewayPid: process.pid,
    }),
  );
  // As the dev-gateway tool runs the gateway: the person's home as OPENCLAW_HOME, a home of the
  // instance's own as HOME.
  vi.stubEnv("HOME", join(stateDir, "home"));
  vi.stubEnv("OPENCLAW_HOME", home);
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  vi.stubEnv("OPENCLAW_PROFILE", `clawtrate-dev-${name}`);
  return { home, stateDir, copy };
}

/** What a gateway that is not a development instance gets: watching, and no way to take control. */
const WATCHING = [
  "method clawtrate-computer.tabs",
  "method clawtrate-computer.view.open",
  "method clawtrate-computer.view.renew",
  "method clawtrate-computer.health",
  "route /clawtrate-computer/stream",
  "hook before_tool_call",
  "hook agent_end",
  "hook after_tool_call",
  "service",
];
const CONTROL = [
  "method clawtrate-computer.control.take",
  "method clawtrate-computer.control.release",
  "method clawtrate-computer.input",
];

describe("taking control on development gateways only (issue #29)", () => {
  it("a gateway configured normally gets watching only, with no take, input or release, and the log says why", async () => {
    // An ordinary gateway: its own state folder and profile, and a valid configuration.
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-computer-home-")));
    temps.push(home);
    mkdirSync(join(home, ".openclaw"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("OPENCLAW_STATE_DIR", join(home, ".openclaw"));
    vi.stubEnv("OPENCLAW_PROFILE", "");
    const g = gateway();
    (await load(PLUGIN_DIR)).register(g.api);
    expect([...g.registered].sort()).toEqual([...WATCHING].sort());
    expect(g.notes).toEqual([
      expect.stringMatching(
        /^clawtrate-computer: watching only, taking control is off here: .* is not a named development instance's/,
      ),
    ]);
    expect(g.warnings).toEqual([]);
  });

  it("so does the checkout's own copy inside a development instance, or one with another gateway's marker", async () => {
    instance();
    const outside = gateway();
    (await load(PLUGIN_DIR)).register(outside.api);
    expect([...outside.registered].sort()).toEqual([...WATCHING].sort());
    expect(outside.notes).toEqual([expect.stringMatching(/outside the instance's state folder/)]);
    vi.unstubAllEnvs();
    const { stateDir, copy } = instance("other");
    writeFileSync(
      join(stateDir, ".clawtrate-dev-gateway"),
      JSON.stringify({
        createdBy: "clawtrate tools/dev-gateway",
        instance: "other",
        gatewayPid: process.pid + 1,
      }),
    );
    const other = gateway();
    (await load(copy)).register(other.api);
    expect([...other.registered].sort()).toEqual([...WATCHING].sort());
    expect(other.notes).toEqual([expect.stringMatching(/is not the gateway the tool started/)]);
  });

  it("registers taking control too in an instance the tool started", async () => {
    const { copy } = instance();
    const g = gateway();
    (await load(copy)).register(g.api);
    expect([g.notes, g.warnings]).toEqual([[], []]);
    expect([...g.registered].sort()).toEqual([...WATCHING, ...CONTROL].sort());
  });

  it("checks exactly as the development sign-in plugin does", () => {
    const body = (f: (...args: never[]) => unknown) => f.toString();
    expect(body(computerCheck)).toBe(body(signinCheck));
  });
});
