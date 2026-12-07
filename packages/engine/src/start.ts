// Puts the engine together in its home: the record, the bots, the turns, the worker and the socket.
import type { AgentAdapter } from "@clawtrate/agents";
import {
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBotResolver,
} from "./bots/work.ts";
import { openHome, type EngineHome } from "./home.ts";
import { EngineRecord } from "./record.ts";
import { ENGINE_RULES } from "./rules.ts";
import { openDatabase } from "./schema.ts";
import { startEngineServer, type EngineServer } from "./server.ts";
import { Live } from "./turns/live.ts";
import { createTurnRunner, type TurnClock, type TurnRunner } from "./turns/runner.ts";
import type { Command, CommitResult } from "./types.ts";
import type { Worker } from "./worker.ts";

export interface StartEngineOptions {
  /** The engine's folder, made when missing. One engine at a time may run in it. */
  home: string;
  /** Gives the app that started the engine every scope. */
  ownerSecret: string;
  host?: string;
  port?: number;
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  /** The adapter for each agent kind a bot can run on. */
  agents: ReadonlyMap<string, AgentAdapter>;
  clock?: TurnClock;
}

export interface Engine {
  port: number;
  engineId: string;
  /** Stops everything it started, the agents' sessions included. Safe to call again. */
  close(): Promise<void>;
}

const SYSTEM_CLOCK: TurnClock = {
  now: Date.now,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/**
 * The record, which stops taking commands once the engine is closing, apart from the worker's
 * reports. So a turn cut short by the close is left running in the record, and the next start
 * stops it with its line, as after any other restart.
 */
class EngineHomeRecord extends EngineRecord {
  closing = false;

  override commit(command: Command): CommitResult {
    if (this.closing) throw new Error("The engine is closing.");
    return super.commit(command);
  }
}

/** Starts the engine in `options.home` and resolves once its socket is listening. */
export async function startEngine(options: StartEngineOptions): Promise<Engine> {
  const { home: folder, ownerSecret, agents, clock = SYSTEM_CLOCK } = options;
  if (typeof folder !== "string" || folder === "") throw new Error("The engine needs a home.");
  if (typeof ownerSecret !== "string") throw new Error("The engine needs the owner's secret.");
  if (!(agents instanceof Map)) throw new Error("The engine needs its agents.");

  let home: EngineHome | undefined;
  let record: EngineHomeRecord | undefined;
  let runner: TurnRunner | undefined;
  let worker: Worker | undefined;
  let server: EngineServer | undefined;

  const shutDown = async (): Promise<void> => {
    try {
      await server?.close();
      if (record !== undefined) record.closing = true;
      // No new work is taken; the work in hand ends with its agent's session.
      const stopped = worker?.stop();
      await runner?.close();
      await stopped;
    } finally {
      record?.close();
      home?.release();
    }
  };

  try {
    home = openHome(folder, clock);
    const { botsRoot } = home;
    record = new EngineHomeRecord(openDatabase(home.recordPath), {});
    checkBots({ record, botsRoot, at: clock.now() });
    const live = new Live();
    const resolveBot = createBotResolver({ record, botsRoot, rules: ENGINE_RULES });
    runner = createTurnRunner({ record, agents, resolveBot, live, clock });
    worker = record.startWorker({
      handlers: { ...runner.handlers, ...botEffectHandlers(botsRoot) },
      now: clock.now,
      wait: (ms) => new Promise((resolve) => clock.after(ms, resolve)),
    });
    server = await startEngineServer({
      record,
      ownerSecret,
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.port === undefined ? {} : { port: options.port }),
      ...(options.allowedHosts === undefined ? {} : { allowedHosts: options.allowedHosts }),
      ...(options.allowedOrigins === undefined ? {} : { allowedOrigins: options.allowedOrigins }),
      readers: botReaders({ record, botsRoot }),
      callers: botCallers({ record, botsRoot }),
      clock,
      live,
    });
  } catch (error) {
    await shutDown();
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    port: server.port,
    engineId: record.engineId,
    close: () => (closing ??= shutDown()),
  };
}
