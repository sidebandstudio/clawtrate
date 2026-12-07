#!/usr/bin/env node
// `clawtrate-engine --home <folder> --secret-fd <n>`: runs the engine for the app that starts it.
// Standard output carries one line, `{"port":…,"engineId":…}`, once it listens; the engine closes
// when its standard input ends or it is asked to stop.
import { createReadStream } from "node:fs";
import { arch, homedir, hostname, release, type } from "node:os";
import type { Readable, Writable } from "node:stream";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import engine from "../package.json" with { type: "json" };
import type { ImportFrom } from "./import/work.ts";
import type { Computer } from "./situation.ts";
import { startEngine, type Engine } from "./start.ts";

/** The owner's secret is refused past this many bytes. */
export const MAX_SECRET_BYTES = 1024;

export interface EngineArgs {
  home: string;
  /** Where the owner's secret is read from: never an argument, the environment or a file. */
  secretFd: number;
}

export function parseEngineArgs(argv: readonly string[]): EngineArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: { home: { type: "string" }, "secret-fd": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const { home, "secret-fd": fd } = values;
  if (home === undefined || home === "") throw new Error("--home <folder> is needed.");
  if (fd === undefined || !/^\d{1,9}$/.test(fd)) throw new Error("--secret-fd <n> is needed.");
  const secretFd = Number(fd);
  // 0 to 2 are the engine's own: its standard input says when to stop.
  if (secretFd < 3) throw new Error("--secret-fd must be 3 or more.");
  return { home, secretFd };
}

/**
 * Reads the owner's secret from `fd`, a pipe the parent passes, up to its first line break or its
 * end, and closes it. A terminal is refused: the secret is never typed.
 */
export function readSecret(
  fd: number,
  isTerminal: (fd: number) => boolean = isatty,
): Promise<string> {
  if (isTerminal(fd)) {
    return Promise.reject(new Error("The owner's secret comes from a pipe, never a terminal."));
  }
  return new Promise((resolve, reject) => {
    const stream = createReadStream("", { fd, autoClose: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const tooLong = () => new Error("The owner's secret is too long.");
    const finish = (error?: Error): void => {
      failure ??= error;
      stream.destroy();
    };
    // Settled once the descriptor is closed.
    stream.on("close", () => {
      const secret = Buffer.concat(chunks).toString("utf8").replace(/\r$/, "");
      if (failure === undefined && Buffer.byteLength(secret) > MAX_SECRET_BYTES)
        failure = tooLong();
      if (failure !== undefined) reject(failure);
      else resolve(secret);
    });
    stream.on("data", (chunk: string | Buffer) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const end = bytes.indexOf(0x0a);
      chunks.push(end === -1 ? bytes : bytes.subarray(0, end));
      size += end === -1 ? bytes.length : end;
      // Room for a line's "\r", taken off before the length counts.
      if (size > MAX_SECRET_BYTES + 1) finish(tooLong());
      else if (end !== -1) finish();
    });
    stream.on("end", () => finish());
    stream.on("error", (error) => finish(error));
  });
}

export interface RunEngineOptions {
  argv: readonly string[];
  agents: ReadonlyMap<string, AgentAdapter>;
  env: Readonly<Record<string, string>>;
  /** Where other products' homes are looked for; without it, importing is not available. */
  importFrom?: ImportFrom;
  stdin: Readable;
  stdout: Writable;
  computer?: Computer;
}

export interface RunningEngine {
  engine: Engine;
  /** Resolves once standard input has ended and the engine has closed. */
  closed: Promise<void>;
}

/** Starts the engine as `argv` says, tells `stdout` where it listens, and closes it when `stdin` ends. */
export async function runEngine(options: RunEngineOptions): Promise<RunningEngine> {
  const { home, secretFd } = parseEngineArgs(options.argv);
  const ownerSecret = await readSecret(secretFd);
  const { agents, env, importFrom, stdin, computer } = options;
  const engine = await startEngine({
    home,
    ownerSecret,
    agents,
    env,
    ...(importFrom === undefined ? {} : { importFrom }),
    ...(computer && { computer }),
  });
  const { port, engineId } = engine;
  options.stdout.write(`${JSON.stringify({ port, engineId })}\n`);
  const closed = new Promise<void>((resolve, reject) => {
    const close = (): void => void engine.close().then(resolve, reject);
    // An input that ended before the engine listened has nothing more to say.
    if (stdin.readableEnded || stdin.destroyed) return close();
    stdin.once("end", close).once("close", close).resume();
  });
  return { engine, closed };
}

/** The environment as the agents' programs get it: this process's own, its values set. */
export const ownEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

const SYSTEM_NAMES: Readonly<Record<string, string>> = { Darwin: "macOS", Windows_NT: "Windows" };

/** This computer: its host name, operating system with its version, and processor architecture. */
export function thisComputer(): Computer {
  const kernel = `${type()} ${release()}`;
  const name = SYSTEM_NAMES[type()];
  return {
    host: hostname(),
    os: name === undefined ? kernel : `${name} (${kernel})`,
    arch: arch(),
  };
}

async function main(): Promise<void> {
  const fail = (error: unknown): never => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  };
  const started: { running?: Promise<RunningEngine> } = {};
  // First, so a stop asked for while the engine starts still closes what it started.
  const stop = (): void =>
    void started.running?.then(({ engine }) => engine.close()).then(() => process.exit(0), fail);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  // The only place the agents' real programs can be reached from.
  const agents = new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: engine.version })],
    ["claude", new ClaudeAdapter()],
  ]);
  const running = (started.running = runEngine({
    argv: process.argv.slice(2),
    agents,
    env: ownEnvironment(process.env),
    // The only place the person's own home folder is named.
    importFrom: { home: homedir(), env: { ...process.env } },
    stdin: process.stdin,
    stdout: process.stdout,
    computer: thisComputer(),
  }));
  const { closed } = await running.catch(fail);
  await closed.catch(fail);
  process.exit(0);
}

if (import.meta.main) await main();
