#!/usr/bin/env node
// `clawtrate-engine --home <folder> --secret-fd <n>`: runs the engine for the app that starts it.
// Standard output carries one line, `{"port":…,"engineId":…}`, once it listens; the engine closes
// when its standard input ends or it is asked to stop.
//
// `clawtrate-engine code --port <n> --secret-fd <n> [--host <name[:port]>]`: asks the engine
// running on this computer for a one-time code that lets a device in, and prints one line,
// `{"code":…,"expiresAt":…,"host":…}`.
import { createReadStream } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { isatty } from "node:tty";
import { parseArgs } from "node:util";
import type { AgentAdapter } from "@clawtrate/agents";
import type { ImportFrom } from "./import/work.ts";
import { WebSocket } from "ws";
import { realEngineOptions } from "./real.ts";
import type { Computer } from "./situation.ts";
import { startEngine, type Engine } from "./start.ts";
import { ENGINE_PROTOCOL } from "./wire/frames.ts";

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
  return { home, secretFd: secretFdOf(fd) };
}

function secretFdOf(fd: string | undefined): number {
  if (fd === undefined || !/^\d{1,9}$/.test(fd)) throw new Error("--secret-fd <n> is needed.");
  const secretFd = Number(fd);
  // 0 to 2 are the engine's own: its standard input says when to stop.
  if (secretFd < 3) throw new Error("--secret-fd must be 3 or more.");
  return secretFd;
}

export interface CodeArgs {
  /** The engine's port on 127.0.0.1. */
  port: number;
  secretFd: number;
  /** The name and port the device will reach the engine by; checked by the engine. */
  host?: string;
}

export function parseCodeArgs(argv: readonly string[]): CodeArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      port: { type: "string" },
      "secret-fd": { type: "string" },
      host: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const { port, "secret-fd": fd, host } = values;
  if (port === undefined || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65_535) {
    throw new Error("--port <n> is needed.");
  }
  return { port: Number(port), secretFd: secretFdOf(fd), ...(host === undefined ? {} : { host }) };
}

/** `code` gives up when the engine has not answered by then. */
export const CODE_DEADLINE_MS = 10_000;

/**
 * Says hello to the engine on 127.0.0.1 at `port` with the owner's secret and asks it for a
 * one-time code; resolves with what it answered, or rejects with a plain reason.
 */
function askForCode(args: CodeArgs, secret: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${args.port}/ws`);
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.terminate();
      fn();
    };
    const fail = (reason: string): void => settle(() => reject(new Error(reason)));
    const deadline = setTimeout(() => fail("The engine did not answer."), CODE_DEADLINE_MS);
    socket.on("open", () => {
      socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: secret }));
    });
    socket.on("message", (data) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(String(data)) as Record<string, unknown>;
      } catch {
        return fail("The engine sent what this command cannot read.");
      }
      if (frame.t === "refused") {
        return fail(
          frame.reason === "credential"
            ? "The engine did not take the owner's secret."
            : `The engine refused this command (${String(frame.reason)}).`,
        );
      }
      if (frame.t === "welcome") {
        const payload = args.host === undefined ? {} : { host: args.host };
        const call = { t: "call", id: "code", kind: "device.code.create", payload };
        return socket.send(JSON.stringify(call));
      }
      if (frame.t !== "answer" || frame.id !== "code") return;
      if (frame.ok !== true) return fail(`The engine made no code: ${String(frame.reason)}`);
      settle(() => resolve(frame.value));
    });
    socket.on("error", () => fail(`No engine answered on port ${args.port}.`));
    socket.on("close", () => fail("The engine closed the connection."));
  });
}

export interface RunCodeOptions {
  argv: readonly string[];
  stdout: Writable;
  stderr: Writable;
}

/** `clawtrate-engine code …`: prints the code's line and resolves 0, or a reason and 1. */
export async function runCode(options: RunCodeOptions): Promise<number> {
  try {
    const args = parseCodeArgs(options.argv);
    const secret = await readSecret(args.secretFd);
    const { code, expiresAt, host } = (await askForCode(args, secret)) as Record<string, unknown>;
    options.stdout.write(`${JSON.stringify({ code, expiresAt, host })}\n`);
    return 0;
  } catch (error) {
    options.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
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

async function main(): Promise<void> {
  if (process.argv[2] === "code") {
    const argv = process.argv.slice(3);
    process.exit(await runCode({ argv, stdout: process.stdout, stderr: process.stderr }));
  }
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
  const running = (started.running = runEngine({
    argv: process.argv.slice(2),
    ...realEngineOptions(process.env),
    stdin: process.stdin,
    stdout: process.stdout,
  }));
  const { closed } = await running.catch(fail);
  await closed.catch(fail);
  process.exit(0);
}

if (import.meta.main) await main();
