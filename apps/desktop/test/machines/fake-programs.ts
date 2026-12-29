// Stand-ins for `ssh`, `ssh-keygen` and `tailscale`: one Node script, installed under each name in
// a temporary folder that is the whole `PATH` the transport is given, so no real one can be found.
// Each records its arguments in `calls.jsonl` and answers as its `FAKE_<NAME>` variable says.
// Nothing here dials anything, or reads a real `~/.ssh`.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tempDir } from "../../../../test/temp-dir.ts";

/** What a stand-in does, from its `FAKE_<NAME>` variable. */
export interface Behaviour {
  stdout?: string;
  stderr?: string;
  /** Bytes of `x` written to standard output. */
  flood?: number;
  code?: number;
  /** Stays running until it is ended. */
  hang?: boolean;
  /** `ssh -L`: makes the forward's Unix socket, then stays running. */
  listen?: boolean;
  /** `ssh -L`: makes a plain file where the socket goes, then stays running. */
  plainFile?: boolean;
  /** With `listen`: exits by itself this many milliseconds after listening. */
  exitAfterMs?: number;
  /** The code it exits with when ended by TERM; 143 when not given. */
  termCode?: number;
  /** Print this banner, then wait for the test to release the sign-in. */
  hold?: string;
  /**
   * On a call that takes a new key: what it writes to the file it is told to keep it in, before
   * the rest.
   */
  key?: string;
  /** Starts a program of its own that holds its standard error, and stays when this one is ended. */
  holder?: boolean;
  /** Writes each text to its standard error that many milliseconds after it starts. */
  drip?: [number, string][];
  /** Asks this on its standard error, then prints each line it is told, and exits at the end of input. */
  asks?: string;
}

const SCRIPT = String.raw`
const { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { connect, createServer } = require("node:net");
const { basename, dirname, join } = require("node:path");
const dir = process.env.FAKE_DIR;
const program = basename(process.argv[1], ".exe");
const args = process.argv.slice(2);
const said = JSON.parse(process.env["FAKE_" + program.toUpperCase().replace("-", "_")] || "{}");
process.on("SIGTERM", () => {
  appendFileSync(join(dir, "ended"), program + "\n");
  process.exit(said.termCode ?? 143);
});
let input = "";
if (said.asks) {
  process.stderr.write(said.asks);
  process.stdin.on("data", (chunk) => process.stdout.write(chunk));
}
if (program === "taskkill") {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ program, args, input }) + "\n");
  if (said.code) process.exit(said.code);
  process.kill(Number(args[args.indexOf("/PID") + 1]), "SIGTERM");
} else if (args.includes("-W")) {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ program, args, input }) + "\n");
  held(through);
} else process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ program, args, input }) + "\n");
  for (const [ms, text] of said.drip || []) setTimeout(() => process.stderr.write(text), ms);
  if (program === "ssh-keygen") return keygen();
  if (args.includes("-L")) seen();
  const takes = args.find((arg) => arg.startsWith("UserKnownHostsFile="));
  if (takes) {
    const file = takes.slice("UserKnownHostsFile=".length).replace(/^"(.*)"$/, "$1");
    const mode = statSync(dirname(file)).mode & 0o777;
    const given = existsSync(file);
    appendFileSync(join(dir, "taken.jsonl"), JSON.stringify({ file, mode, free: !given }) + "\n");
    if (given) {
      const known = { file, mode: statSync(file).mode & 0o777, folder: mode, text: readFileSync(file, "utf8") };
      appendFileSync(join(dir, "known.jsonl"), JSON.stringify(known) + "\n");
    }
    if (said.holder) {
      const { pid } = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: ["ignore", "ignore", "inherit"] });
      writeFileSync(join(dir, "holder"), String(pid));
    }
    if (said.key !== undefined) writeFileSync(file, said.key);
  }
  held(proceed);
});
function held(then) {
  if (!said.hold) return then();
  process.stderr.write(said.hold);
  const gate = setInterval(() => {
    if (!existsSync(join(dir, "release"))) return;
    clearInterval(gate);
    then();
  }, 5);
}
// ssh -W: its standard input and output are the connection.
function through() {
  if (said.stderr) process.stderr.write(said.stderr);
  const [host, port] = args[args.indexOf("-W") + 1].split(":");
  const far = connect({ host, port, allowHalfOpen: true });
  process.stdin.pipe(far).pipe(process.stdout);
  far.on("end", () => process.stdout.end(() => process.exit(said.code ?? 0)));
  far.on("error", () => {
    process.stderr.write("channel 0: open failed: connect failed: Connection refused\r\nstdio forwarding failed\r\n");
    process.exit(255);
  });
}
function proceed() {
  if (said.listen) return listen();
  if (said.plainFile) writeFileSync(socketPath(), "");
  if (said.stdout) process.stdout.write(said.stdout);
  if (said.stderr) process.stderr.write(said.stderr);
  if (said.flood) process.stdout.write("x".repeat(said.flood));
  if (said.hang || said.plainFile) return setInterval(() => {}, 1000);
  process.exitCode = said.code ?? 0;
}
function keygen() {
  if (args.includes("-l")) {
    const [host, type, blob] = readFileSync(args[args.indexOf("-f") + 1], "utf8").trim().split(" ");
    const print = createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64").replace(/=+$/, "");
    process.stdout.write("256 SHA256:" + print + " " + host + " (" + type.replace("ssh-", "").toUpperCase() + ")\n");
    return;
  }
  const host = args[args.indexOf("-F") + 1];
  const file = args[args.indexOf("-f") + 1];
  let shut = false;
  try { readFileSync(file); } catch (error) { shut = error.code === "EACCES"; }
  if (shut) {
    process.stderr.write("do_known_hosts: hostkeys_foreach: Permission denied\n");
    return (process.exitCode = 255);
  }
  if (!existsSync(file)) {
    process.stderr.write("ssh-keygen: " + file + ": No such file or directory\n");
    return (process.exitCode = 255);
  }
  const line = readFileSync(file, "utf8").split("\n").find((l) => l.split(" ")[0].split(",").includes(host));
  if (line === undefined) return (process.exitCode = 1);
  process.stdout.write("# Host " + host + " found: line 1\n" + line + "\n");
}
function socketPath() {
  return args[args.indexOf("-L") + 1].split(":")[0];
}
// What the forward's folder was when ssh started: its mode, and whether the socket's path was free.
function seen() {
  const path = socketPath();
  const mode = statSync(dirname(path)).mode & 0o777;
  appendFileSync(join(dir, "forward.jsonl"), JSON.stringify({ mode, free: !existsSync(path) }) + "\n");
}
function listen() {
  if (said.stderr) process.stderr.write(said.stderr);
  createServer((socket) => socket.end()).listen(socketPath(), () => {
    if (said.exitAfterMs !== undefined) setTimeout(() => process.exit(0), said.exitAfterMs);
  });
}
`;

export interface Fakes {
  /** The folder the stand-ins are in, and their records. */
  readonly dir: string;
  /** A home of the test's own. */
  readonly home: string;
  /**
   * The environment for the transport; `PATH` is the stand-ins' folder alone. On Windows, `Path`,
   * and the system's own folder has a `taskkill` that ends one program.
   */
  env(said?: { ssh?: Behaviour; tailscale?: Behaviour; taskkill?: Behaviour }): NodeJS.ProcessEnv;
  /** Each call the stand-ins saw, in order. */
  calls(): { program: string; args: string[]; input: string }[];
  /** Allow the program to continue after its banner. */
  release(): void;
  /** Holds each program started from now on at its banner again. */
  hold(): void;
  /** The stand-ins that were ended by TERM, one name a line. */
  ended(): string[];
  /** For each call that takes a new key, its file, that folder's mode, and whether it was free. */
  taken(): { file: string; mode: number; free: boolean }[];
  /** For each call given the keys it goes by: their file, its mode and its folder's, and what it held. */
  known(): { file: string; mode: number; folder: number; text: string }[];
  /** For each `ssh -L`, its folder's mode and whether the socket's path was free when it started. */
  forwards(): { mode: number; free: boolean }[];
}

export function fakes(
  names: readonly string[] = ["ssh", "ssh-keygen", "tailscale"],
  windows = false,
): Fakes {
  const root = tempDir("ctm-");
  // A temporary folder inside an ES module package would make Node reject ssh.exe.
  writeFileSync(join(root, "package.json"), '{"type":"commonjs"}');
  const dir = join(root, "bin");
  const home = join(root, "home");
  mkdirSync(dir);
  mkdirSync(home);
  for (const name of names) installFake(join(dir, windows ? `${name}.exe` : name));
  if (windows) {
    mkdirSync(join(root, "System32"));
    installFake(join(root, "System32", "taskkill.exe"));
  }
  const lines = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return {
    dir,
    home,
    env: (said = {}) => ({
      ...(windows ? { Path: dir, SYSTEMROOT: root } : { PATH: dir }),
      HOME: home,
      TMPDIR: process.env.TMPDIR,
      FAKE_DIR: dir,
      FAKE_SSH: JSON.stringify(said.ssh ?? {}),
      FAKE_TAILSCALE: JSON.stringify(said.tailscale ?? {}),
      FAKE_TASKKILL: JSON.stringify(said.taskkill ?? {}),
    }),
    calls: () => lines(join(dir, "calls.jsonl")).map((line) => JSON.parse(line)),
    release: () => writeFileSync(join(dir, "release"), ""),
    hold: () => rmSync(join(dir, "release"), { force: true }),
    ended: () => lines(join(dir, "ended")),
    taken: () => lines(join(dir, "taken.jsonl")).map((line) => JSON.parse(line)),
    known: () => lines(join(dir, "known.jsonl")).map((line) => JSON.parse(line)),
    forwards: () => lines(join(dir, "forward.jsonl")).map((line) => JSON.parse(line)),
  };
}

/** Writes the stand-in at `path`, run by this test's own Node. */
export function installFake(path: string): void {
  writeFileSync(path, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(path, 0o755);
}
