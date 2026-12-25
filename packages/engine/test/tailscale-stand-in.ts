// A stand-in for Tailscale's command line on Windows, as a real program at the full path its
// installer uses, in a Program Files folder of the test's own: Node's own `node.exe` under the name
// `tailscale.exe`, given its steps through `NODE_OPTIONS=--import`. Its answers follow Tailscale's
// documentation of `version`, `status --json`, `serve status --json`, `serve --bg` and
// `serve ... off`. What it serves is kept in a file beside it, so a restarted engine, or a test
// playing another program, sees and changes the same. Every answer carries `TAILSCALE_MARKER`.
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tempDir } from "../../../test/temp-dir.ts";
import { tailscaleStarter, type TunnelStarter } from "../src/tunnel/tunnel.ts";

/** Printed in every answer of the stand-in: none of it may be found anywhere after. */
export const TAILSCALE_MARKER = "TS_PRINTED_5e07";
export const TAILSCALE_NAME = "pc.tailnet.example";

export interface StandInState {
  version: string;
  backend: string;
  /** `status --json` exits with this. */
  statusCode: number;
  https: boolean;
  dnsName: string;
  /** What `serve status --json` prints, and the adds and removes change. */
  served: {
    TCP?: Record<string, Record<string, unknown>>;
    Web?: Record<string, { Handlers: Record<string, Record<string, unknown>> }>;
    Foreground?: Record<string, unknown>;
  };
  /** Commands, by their words before any `--` flag, that never end. */
  hang: string[];
  /** Commands whose answer is followed by spaces without end, until they are ended. */
  flood: string[];
  /** Commands that fail and change nothing, as a refused add does. */
  refuse: string[];
}

const STEPS = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
const args = [relative(process.cwd(), process.argv[1]), ...process.argv.slice(2)];
const marker = ${JSON.stringify(TAILSCALE_MARKER)};
appendFileSync(process.env.TS_STAND_CALLS, JSON.stringify({ pid: process.pid, args }) + "\\n");
const state = JSON.parse(readFileSync(process.env.TS_STAND_STATE, "utf8"));
const words = args.filter((arg) => !arg.startsWith("--") && !arg.includes("://")).join(" ");
const end = async (text, code = 0) => {
  await new Promise((done) => process.stdout.write(text, done));
  // Then spaces, which a reader would otherwise take with the answer, until it is ended.
  const spaces = " ".repeat(64 * 1024);
  while (state.flood.includes(words)) await new Promise((done) => process.stdout.write(spaces, done));
  process.exit(code);
};
if (state.hang.includes(words)) {
  // Node waits on this before it would load its first argument as a script.
  setInterval(() => {}, 1000);
  await new Promise(() => {});
} else if (state.refuse.includes(words)) {
  await end(marker, 1);
} else {
  const name = state.dnsName.replace(/\\.$/, "");
  const port = (args.find((arg) => arg.startsWith("--https=")) ?? "").slice(8);
  const served = state.served;
  const key = args.join(" ");
  if (key === "version") {
    await end(state.version + "\\n  tailscale commit: " + marker + "\\n  go version: go1.x\\n");
  } else if (key === "status --json") {
    const caps = state.https ? { https: null, [marker]: null } : { funnel: null };
    const self = { DNSName: state.dnsName, HostName: marker, CapMap: caps };
    await end(JSON.stringify({ BackendState: state.backend, Note: marker, Self: self }), state.statusCode);
  } else if (key === "serve status --json") {
    await end(JSON.stringify({ ...served, ETag: marker }));
  } else if (args[0] === "serve" && args[1] === "--bg" && port !== "") {
    served.TCP = { ...served.TCP, [port]: { HTTPS: true } };
    served.Web = { ...served.Web, [name + ":" + port]: { Handlers: { "/": { Proxy: args.at(-1) } } } };
    writeFileSync(process.env.TS_STAND_STATE, JSON.stringify(state));
    await end("Available within your tailnet: " + marker + "\\n");
  } else if (args[0] === "serve" && args.at(-1) === "off" && args.includes("--set-path=/")) {
    const site = served.Web?.[name + ":" + port];
    if (site !== undefined) delete site.Handlers["/"];
    if (site !== undefined && Object.keys(site.Handlers).length === 0) {
      delete served.Web[name + ":" + port];
      delete served.TCP?.[port];
    }
    writeFileSync(process.env.TS_STAND_STATE, JSON.stringify(state));
    await end("");
  } else {
    await end(marker, 1);
  }
}
`;

/**
 * Tailscale installed in `root`'s own Program Files folder: the environment that names it (to
 * give the engine's starter), and what the stand-in serves and was asked, read back from its files.
 */
export function windowsTailscaleStandIn(root: string, initial: Partial<StandInState> = {}) {
  const programFiles = join(root, "Program Files");
  const folder = join(programFiles, "Tailscale");
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "tailscale.exe");
  try {
    linkSync(process.execPath, program);
  } catch {
    // On another volume than Node.
    copyFileSync(process.execPath, program);
  }
  const steps = join(root, "tailscale-steps.mjs");
  writeFileSync(steps, STEPS);
  const statePath = join(root, "tailscale-state.json");
  const callsPath = join(root, "tailscale-calls.jsonl");
  writeFileSync(callsPath, "");
  const state: StandInState = {
    version: "1.104.5",
    backend: "Running",
    statusCode: 0,
    https: true,
    dnsName: `${TAILSCALE_NAME}.`,
    served: {},
    hang: [],
    flood: [],
    refuse: [],
    ...initial,
  };
  writeFileSync(statePath, JSON.stringify(state));
  const env: Record<string, string> = {
    ProgramW6432: programFiles,
    SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
    NODE_OPTIONS: `--import=${pathToFileURL(steps).href}`,
    TS_STAND_STATE: statePath,
    TS_STAND_CALLS: callsPath,
  };
  const read = (): StandInState => JSON.parse(readFileSync(statePath, "utf8")) as StandInState;
  return {
    env,
    programFiles,
    program,
    read,
    /** Changes what it says or serves from now on, as another program or a person would. */
    change(patch: (state: StandInState) => void): void {
      const now = read();
      patch(now);
      writeFileSync(statePath, JSON.stringify(now));
    },
    /** Every command it was given, in order, with the process that ran it. */
    calls(): { pid: number; args: string[] }[] {
      return readFileSync(callsPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { pid: number; args: string[] });
    },
  };
}

/** Another program's entry at `port`, as `serve status --json` shows it. */
export const otherEntry = (port: number, to = "http://127.0.0.1:8080") => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${TAILSCALE_NAME}:${port}`]: { Handlers: { "/": { Proxy: to } } } },
});

/** Whether the process `pid` still runs. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The stand-in program, and Tailscale's own starter for this system, given only its folder. */
export function tailscaleHere() {
  // By its real path: a junction above the temporary folder would make the Windows lookup refuse.
  const stand = windowsTailscaleStandIn(realpathSync.native(tempDir("tailscale-")));
  if (process.platform === "win32") return { stand, starter: tailscaleStarter(stand.env, "win32") };
  // Elsewhere the starter runs `tailscale` from the PATH it is given: this Node by that name, where
  // it is, as one built on shared libraries finds them only from there.
  const folder = join(stand.programFiles, "Tailscale");
  symlinkSync(process.execPath, join(folder, "tailscale"));
  const starter: TunnelStarter = tailscaleStarter({ ...stand.env, PATH: folder }, process.platform);
  return { stand, starter };
}
