#!/usr/bin/env node
// `clawtrate-engine --home <folder> --secret-fd <n>`: runs the engine for the app that starts it.
// Standard output carries one line, `{"port":…,"engineId":…}`, once it listens; the engine closes
// when its standard input ends or it is asked to stop.
import { createReadStream } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { parseArgs } from "node:util";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import engine from "../package.json" with { type: "json" };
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

/** Reads the owner's secret from `fd`, up to its first line break or its end, and closes it. */
export function readSecret(fd: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const stream = createReadStream("", { fd, autoClose: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const finish = (error?: Error): void => {
      failure ??= error;
      stream.destroy();
    };
    // Settled once the descriptor is closed.
    stream.on("close", () => {
      if (failure !== undefined) reject(failure);
      else resolve(Buffer.concat(chunks).toString("utf8").replace(/\r$/, ""));
    });
    stream.on("data", (chunk: string | Buffer) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      const end = bytes.indexOf(0x0a);
      chunks.push(end === -1 ? bytes : bytes.subarray(0, end));
      size += end === -1 ? bytes.length : end;
      if (size > MAX_SECRET_BYTES) finish(new Error("The owner's secret is too long."));
      else if (end !== -1) finish();
    });
    stream.on("end", () => finish());
    stream.on("error", (error) => finish(error));
  });
}

export interface RunEngineOptions {
  argv: readonly string[];
  agents: ReadonlyMap<string, AgentAdapter>;
  stdin: Readable;
  stdout: Writable;
}

/** Starts the engine as `argv` says, tells `stdout` where it listens, and closes it when `stdin` ends. */
export async function runEngine(options: RunEngineOptions): Promise<Engine> {
  const { home, secretFd } = parseEngineArgs(options.argv);
  const ownerSecret = await readSecret(secretFd);
  const started = await startEngine({ home, ownerSecret, agents: options.agents });
  const { port, engineId } = started;
  options.stdout.write(`${JSON.stringify({ port, engineId })}\n`);
  const close = (): void => void started.close();
  options.stdin.once("end", close).once("close", close).resume();
  return started;
}

async function main(): Promise<void> {
  // The only place the agents' real programs can be reached from.
  const agents = new Map<string, AgentAdapter>([
    ["codex", new CodexAdapter({ version: engine.version })],
    ["claude", new ClaudeAdapter()],
  ]);
  let started: Engine;
  try {
    started = await runEngine({
      argv: process.argv.slice(2),
      agents,
      stdin: process.stdin,
      stdout: process.stdout,
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
  const exit = (): void =>
    void started.close().then(
      () => process.exit(0),
      (error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      },
    );
  process.stdin.once("end", exit);
  process.once("SIGTERM", exit);
  process.once("SIGINT", exit);
}

if (import.meta.main) await main();
