// A development gateway of a test's own for local connect's checks
// (docs/design/setup-effortless.md §3, "In development"): OpenClaw 2026.10.6
// from `OPENCLAW_BIN`, run with `--profile clawtrate` in a temporary home of
// its own, on a port of its own, with its token auth on loopback. It is
// started and stopped by its PID only. Nothing here reads, names or dials the
// account's own OpenClaw: the home, the state folder and the config are all
// inside the temporary folder, and the port is never OpenClaw's default.
// Also the stand-ins the boundary checks put in front of it.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const OPENCLAW_DEFAULT_PORT = 18789;
export const FOLDER = ".openclaw-clawtrate";

/** The OpenClaw program the checks run, or null: never a system-wide Homebrew copy. */
export function openclawBin(): string | null {
  const bin = process.env.OPENCLAW_BIN;
  if (!bin || process.env.CLAWTRATE_LOCAL_GATEWAY !== "1") return null;
  const real = realpathSync(bin);
  if (real.startsWith("/opt/homebrew/lib/node_modules/openclaw/"))
    throw new Error("OPENCLAW_BIN must be a copy of OpenClaw of the test's own.");
  return bin;
}

/** A free loopback port, never OpenClaw's default. */
export async function freePort(): Promise<number> {
  for (;;) {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    await new Promise((done) => server.close(done));
    if (port !== OPENCLAW_DEFAULT_PORT) return port;
  }
}

const reachable = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

/** Whether the gateway at `port` answers a WebSocket with its `connect.challenge`, sending nothing. */
const challenges = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(() => finish(false), 5_000);
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      socket.close();
      done(ready);
    };
    socket.onmessage = (event) => finish(String(event.data).includes('"connect.challenge"'));
    socket.onerror = () => finish(false);
  });

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export type DevGateway = {
  home: string;
  port: number;
  token: string;
  pid: number;
  /** OpenClaw's own command line against this instance, as `devices approve` needs. */
  run: (args: string[]) => { status: number | null; stdout: string };
  stop: () => Promise<void>;
  /** Stops it if running and deletes its home. */
  remove: () => Promise<void>;
};

/**
 * Starts the instance and waits until it listens. `approval`: the gateway's
 * local auto-approval off, as every development instance has it; otherwise
 * at OpenClaw's own default, as `--default-local-pairing` leaves it.
 * `elsewhere`: the gateway loads its settings from a file outside its profile
 * folder (OpenClaw's `OPENCLAW_CONFIG_PATH`), and the profile's own
 * `openclaw.json` says the same.
 */
export async function startGateway(
  bin: string,
  options: { approval: boolean; elsewhere?: boolean },
): Promise<DevGateway> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-local-gateway-")));
  chmodSync(home, 0o700);
  const state = join(home, FOLDER);
  mkdirSync(state, { mode: 0o700 });
  const port = await freePort();
  const token = randomBytes(24).toString("hex");
  const canonical = join(state, "openclaw.json");
  let config = canonical;
  if (options.elsewhere) {
    mkdirSync(join(home, "elsewhere"), { mode: 0o700 });
    config = join(home, "elsewhere", "openclaw.json");
  }
  const settings = JSON.stringify({
    gateway: {
      mode: "local",
      port,
      bind: "loopback",
      auth: { mode: "token", token },
      ...(options.approval ? { nodes: { pairing: { autoApproveLocal: false } } } : {}),
    },
    discovery: { mdns: { mode: "off" } },
    update: { checkOnStart: false },
  });
  for (const file of new Set([canonical, config])) writeFileSync(file, settings, { mode: 0o600 });
  const node = process.env.OPENCLAW_NODE ?? process.execPath;
  const env = {
    HOME: home,
    PATH: `${dirname(node)}:/usr/bin:/bin`,
    OPENCLAW_STATE_DIR: state,
    OPENCLAW_CONFIG_PATH: config,
    NO_COLOR: "1",
  };
  const profile = ["--profile", "clawtrate"];
  const log = openSync(join(home, "gateway.log"), "w");
  let child: ChildProcess | null = spawn(
    bin,
    [...profile, "gateway", "run", "--port", String(port), "--bind", "loopback"],
    { env, stdio: ["ignore", log, log] },
  );
  closeSync(log);
  let exited = false;
  child.once("exit", () => (exited = true));
  const stop = async () => {
    if (!child || exited) return;
    child.kill("SIGTERM");
    for (let waited = 0; !exited && waited < 15_000; waited += 100) await sleep(100);
    if (!exited) child.kill("SIGKILL");
    for (let waited = 0; (await reachable(port)) && waited < 15_000; waited += 100)
      await sleep(100);
    child = null;
  };
  const remove = async () => {
    await stop();
    rmSync(home, { recursive: true, force: true });
  };
  const run = (args: string[]) => {
    const result = spawnSync(bin, [...profile, ...args], {
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    return { status: result.status, stdout: result.stdout };
  };
  try {
    // A cold start has taken more than a minute on a busy machine. It listens, and answers a
    // WebSocket, before it has finished starting; it is ready once its health call answers, as
    // `pnpm dev-gateway` waits for it.
    const started = Date.now();
    for (;;) {
      if (exited || Date.now() - started > 240_000)
        throw new Error("the development gateway didn't start");
      if (
        (await challenges(port)) &&
        run(["gateway", "call", "health", "--json", "--timeout", "3000"]).status === 0
      )
        break;
      await sleep(250);
    }
  } catch (error) {
    await remove();
    throw error;
  }
  return {
    home,
    port,
    token,
    pid: child.pid!,
    run,
    stop,
    remove,
  };
}

/**
 * A program of the test's own, in a process of its own: a listener that counts
 * what it is sent. It may first load a native module and open files, read-only,
 * to look more like OpenClaw.
 */
const LISTENER = `
const fs = require("node:fs");
const net = require("node:net");
const [listen, target] = process.argv.slice(1, 3).map(Number);
const [load, ...hold] = process.argv.slice(3);
if (load) process.dlopen({ exports: {} }, load);
const held = hold.map((file) => fs.openSync(file, "r"));
let bytes = 0;
net.createServer((socket) => {
  socket.on("error", () => {});
  socket.on("data", (data) => { bytes += data.length; process.stdout.write("bytes " + bytes + "\\n"); });
  if (target) {
    const onward = net.connect(target, "127.0.0.1");
    onward.on("error", () => socket.destroy());
    socket.pipe(onward);
    onward.pipe(socket);
  }
  process.stdout.write("accepted\\n");
}).listen(listen, "127.0.0.1", () => process.stdout.write("ready\\n"));
`;

export type StandIn = { accepted: () => number; bytes: () => number; stop: () => Promise<void> };

/**
 * A listener at `port` in a process of its own, forwarding every byte to
 * `target` when given one. `wrap` runs it under another program
 * (`sandbox-exec`); `load` maps a native module into it first, and `hold`
 * keeps files open. It reports what it accepted and was sent.
 */
export async function standIn(
  port: number,
  target: number | null,
  options: { wrap?: string[]; load?: string; hold?: string[]; startMs?: number } = {},
): Promise<StandIn> {
  const [program, ...args] = [
    ...(options.wrap ?? []),
    process.execPath,
    "-e",
    LISTENER,
    String(port),
    String(target ?? 0),
    ...(options.load ? [options.load, ...(options.hold ?? [])] : []),
  ];
  const child = spawn(program!, args, { stdio: ["ignore", "pipe", "inherit"] });
  let accepted = 0;
  let bytes = 0;
  let ready = false;
  let exited = false;
  child.once("exit", () => (exited = true));
  child.stdout!.setEncoding("utf8").on("data", (text: string) => {
    for (const line of text.split("\n")) {
      if (line === "ready") ready = true;
      if (line === "accepted") accepted += 1;
      if (line.startsWith("bytes ")) bytes = Number(line.slice(6));
    }
  });
  const stop = async () => {
    if (exited) return;
    child.kill("SIGKILL");
    for (let waited = 0; !exited && waited < 5_000; waited += 50) await sleep(50);
  };
  for (let waited = 0; !ready; waited += 50) {
    if (exited || waited > (options.startMs ?? 20_000)) {
      // One that never got ready is stopped, and gone, before the test hears of it.
      await stop();
      throw new Error("the stand-in didn't start");
    }
    await sleep(50);
  }
  return { accepted: () => accepted, bytes: () => bytes, stop };
}

// A stand-in for the settings reader's parse worker (settings-parse.ts), written into a folder
// of the test's own. Each start adds a line to its `starts` file. `slow-once` gives no answer
// at its first start, as a worker still starting at its deadline on a busy computer, then
// parses as the real one does; `answers-once` parses at its first start and never answers again;
// `never` never answers; `real` parses as the real one does.
const EXTRACT = pathToFileURL(join(import.meta.dirname, "../../src/setup/settings-extract.ts"));

export type StandInWorker = { url: URL; starts: () => number };

export function standInParseWorker(
  dir: string,
  /** `lingers` answers, then keeps running until it is ended. */
  mode: "slow-once" | "answers-once" | "never" | "real" | "lingers",
): StandInWorker {
  const starts = join(dir, `parse-worker-${mode}.starts`);
  const once = join(dir, `parse-worker-${mode}.once`);
  if (mode === "slow-once" || mode === "answers-once") writeFileSync(once, "");
  const file = join(dir, `parse-worker-${mode}.mjs`);
  writeFileSync(
    file,
    `import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { extractSettings } from ${JSON.stringify(EXTRACT.href)};
appendFileSync(${JSON.stringify(starts)}, "start\\n");
const answer = () => parentPort.postMessage(extractSettings(workerData.text, workerData.profile));
if (${JSON.stringify(mode)} === "never") setInterval(() => {}, 1_000);
else if (${JSON.stringify(mode)} === "lingers") {
  answer();
  setInterval(() => {}, 1_000);
}
else if (${JSON.stringify(mode)} === "answers-once") {
  if (existsSync(${JSON.stringify(once)})) {
    unlinkSync(${JSON.stringify(once)});
    answer();
  } else setInterval(() => {}, 1_000);
} else if (existsSync(${JSON.stringify(once)})) {
  unlinkSync(${JSON.stringify(once)});
  setTimeout(answer, 60_000);
} else answer();
`,
  );
  return {
    url: pathToFileURL(file),
    starts: () => (existsSync(starts) ? readFileSync(starts, "utf8").split("\n").length - 1 : 0),
  };
}
