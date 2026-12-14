// Stand-ins for `ssh`, `ssh-keygen` and `tailscale`: one Node script, installed under each name in
// a temporary folder that is the whole `PATH` the transport is given, so no real one can be found.
// Each records its arguments in `calls.jsonl` and answers as its `FAKE_<NAME>` variable says.
// Nothing here dials anything, or reads a real `~/.ssh`.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  /**
   * Writes its standard error at once and the rest this many milliseconds later, as `ssh` does
   * while a server's banner holds the sign-in; with `listen`, listens then.
   */
  afterMs?: number;
  /** Writes each text to its standard error that many milliseconds after it starts. */
  drip?: [number, string][];
}

const SCRIPT = String.raw`
const { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { basename, dirname, join } = require("node:path");
const dir = process.env.FAKE_DIR;
const program = basename(process.argv[1]);
const args = process.argv.slice(2);
const said = JSON.parse(process.env["FAKE_" + program.toUpperCase().replace("-", "_")] || "{}");
process.on("SIGTERM", () => {
  appendFileSync(join(dir, "ended"), program + "\n");
  process.exit(said.termCode ?? 143);
});
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ program, args, input }) + "\n");
  for (const [ms, text] of said.drip || []) setTimeout(() => process.stderr.write(text), ms);
  if (program === "ssh-keygen") return keygen();
  if (args.includes("-L")) seen();
  if (said.listen) return listen();
  if (said.afterMs !== undefined) return later();
  if (said.plainFile) writeFileSync(socketPath(), "");
  if (said.stdout) process.stdout.write(said.stdout);
  if (said.stderr) process.stderr.write(said.stderr);
  if (said.flood) process.stdout.write("x".repeat(said.flood));
  if (said.hang || said.plainFile) return setInterval(() => {}, 1000);
  process.exitCode = said.code ?? 0;
});
function keygen() {
  const host = args[args.indexOf("-F") + 1];
  const file = args[args.indexOf("-f") + 1];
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
  setTimeout(() => {
    createServer((socket) => socket.end()).listen(socketPath(), () => {
      if (said.exitAfterMs !== undefined) setTimeout(() => process.exit(0), said.exitAfterMs);
    });
  }, said.afterMs ?? 0);
}
function later() {
  if (said.stderr) process.stderr.write(said.stderr);
  setTimeout(() => {
    if (said.stdout) process.stdout.write(said.stdout);
    process.exitCode = said.code ?? 0;
  }, said.afterMs);
}
`;

export interface Fakes {
  /** The folder the stand-ins are in, and their records. */
  readonly dir: string;
  /** A home of the test's own. */
  readonly home: string;
  /** The environment for the transport; `PATH` is the stand-ins' folder alone. */
  env(said?: { ssh?: Behaviour; tailscale?: Behaviour }): NodeJS.ProcessEnv;
  /** Each call the stand-ins saw, in order. */
  calls(): { program: string; args: string[]; input: string }[];
  /** The stand-ins that were ended by TERM, one name a line. */
  ended(): string[];
  /** For each `ssh -L`, its folder's mode and whether the socket's path was free when it started. */
  forwards(): { mode: number; free: boolean }[];
}

export function fakes(names: readonly string[] = ["ssh", "ssh-keygen", "tailscale"]): Fakes {
  const root = tempDir("ctm-");
  const dir = join(root, "bin");
  const home = join(root, "home");
  mkdirSync(dir);
  mkdirSync(home);
  for (const name of names) installFake(join(dir, name));
  const lines = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  return {
    dir,
    home,
    env: (said = {}) => ({
      PATH: dir,
      HOME: home,
      TMPDIR: process.env.TMPDIR,
      FAKE_DIR: dir,
      FAKE_SSH: JSON.stringify(said.ssh ?? {}),
      FAKE_TAILSCALE: JSON.stringify(said.tailscale ?? {}),
    }),
    calls: () => lines(join(dir, "calls.jsonl")).map((line) => JSON.parse(line)),
    ended: () => lines(join(dir, "ended")),
    forwards: () => lines(join(dir, "forward.jsonl")).map((line) => JSON.parse(line)),
  };
}

/** Writes the stand-in at `path`, run by this test's own Node. */
export function installFake(path: string): void {
  writeFileSync(path, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(path, 0o755);
}
