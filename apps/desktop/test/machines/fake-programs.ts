// Stand-ins for `ssh`, `ssh-keygen` and `tailscale`: one Node script, installed under each name in
// a temporary folder that is the whole `PATH` the transport is given, so no real one can be found.
// Each records its arguments in `calls.jsonl` and answers as its `FAKE_<NAME>` variable says.
// Nothing here dials anything but the stand-in's own listener, or reads a real `~/.ssh`.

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
  /** `ssh -L`: listens on the forward's local port, then stays running. */
  listen?: boolean;
  /** With `listen`: exits by itself this many milliseconds after listening. */
  exitAfterMs?: number;
  /** With `listen`: the first call says the port is taken and exits 255. */
  bindLostOnce?: boolean;
}

const SCRIPT = String.raw`
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { basename, join } = require("node:path");
const dir = process.env.FAKE_DIR;
const program = basename(process.argv[1]);
const args = process.argv.slice(2);
const said = JSON.parse(process.env["FAKE_" + program.toUpperCase().replace("-", "_")] || "{}");
process.on("SIGTERM", () => {
  appendFileSync(join(dir, "ended"), program + "\n");
  process.exit(143);
});
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({ program, args, input }) + "\n");
  if (program === "ssh-keygen") return keygen();
  if (said.listen) return listen();
  if (said.stdout) process.stdout.write(said.stdout);
  if (said.stderr) process.stderr.write(said.stderr);
  if (said.flood) process.stdout.write("x".repeat(said.flood));
  if (said.hang) return setInterval(() => {}, 1000);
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
function listen() {
  const once = join(dir, "bind-lost");
  const port = Number(args[args.indexOf("-L") + 1].split(":")[1]);
  if (said.bindLostOnce && !existsSync(once)) {
    writeFileSync(once, "");
    process.stderr.write("bind [127.0.0.1]:" + port + ": Address already in use\n");
    return (process.exitCode = 255);
  }
  createServer((socket) => socket.end()).listen(port, "127.0.0.1", () => {
    if (said.exitAfterMs !== undefined) setTimeout(() => process.exit(0), said.exitAfterMs);
  });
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
  };
}

/** Writes the stand-in at `path`, run by this test's own Node. */
export function installFake(path: string): void {
  writeFileSync(path, `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(path, 0o755);
}
