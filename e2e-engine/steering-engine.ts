// A web host on an engine of its own, in this process, whose scripted agents can steer: the web
// host's scripted agents made with `canSteer` (apps/desktop/src/engine/scripted-agents.ts), so a
// message sent into a running turn steers it, and a "steer me" turn says what it was steered with.
// The shared engine's agents cannot steer, and other specs count on that.
//
// It keeps what the agent was given: each turn's text and each steer's words, the second also as a
// promise a check can wait on. It can hold the next session the engine opens, as an agent's program
// can take its time to start, or the next turn an open session is given, so a check can act while
// the engine runs a turn its agent does not have yet. It can refuse the next steer, as a program
// that won't take one now does. Its record is read once it has closed (the
// engine holds it while it runs), by the engine's own order of events.

import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { scriptedAgents } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import type { AgentAdapter } from "../packages/agents/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";

/** One event of the engine's record. */
export type RecordEvent = {
  sequence: number;
  kind: string;
  taskId: string | null;
  payload: Record<string, unknown>;
};

export type SteeringEngine = {
  url: string;
  /** Each turn's text, as the agent was given it, in order. */
  turns: string[];
  /** The words of each steer the agent was given, in order. */
  steers: string[];
  /** Resolves once the agent has been given a steer of these words. */
  steered(text: string): Promise<void>;
  /** Holds the next session the engine opens; it opens once the function returned is called. */
  holdNextOpening(): () => void;
  /** Holds the next turn a session is given; the agent has it once the function returned is called. */
  holdNextStart(): () => void;
  /** The agent refuses the next steer it is given; the steers after it are taken. */
  refuseNextSteer(): void;
  /** Stops the web host and closes the engine; its record stays until `stop`. */
  close(): Promise<void>;
  /** Every event of the closed engine's record, in the engine's order. */
  events(): RecordEvent[];
  /** Closes the engine, then removes its folder. */
  stop(): Promise<void>;
};

export async function startSteeringEngine(): Promise<SteeringEngine> {
  const turns: string[] = [];
  const steers: string[] = [];
  const waiting = new Map<string, () => void>();
  let hold: Promise<void> | null = null;
  let holdStart: Promise<void> | null = null;
  let refuse = false;
  const scripted = scriptedAgents({ canSteer: true }).get(AGENTS[0]!)!;
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => scripted.capabilities(),
    async openSession(input) {
      const held = hold;
      hold = null;
      if (held !== null) await held;
      const session = await scripted.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        async startTurn(turn) {
          const held = holdStart;
          holdStart = null;
          if (held !== null) await held;
          turns.push(turn.text);
          return session.startTurn(turn);
        },
        async steerTurn(steer) {
          if (refuse) {
            refuse = false;
            throw new Error("The agent can't take a steer now.");
          }
          await session.steerTurn(steer);
          steers.push(steer.text);
          waiting.get(steer.text)?.();
        },
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "steering-engine-"));
  const home = join(dir, "engine");
  const stops: (() => Promise<unknown>)[] = [];
  let closed = false;
  const close = async () => {
    for (const each of stops.splice(0)) await each().catch(() => {});
    closed = true;
  };
  const stop = async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { home, agents: new Map(AGENTS.map((kind) => [kind, adapter])), env: {} },
    })) as EngineHostRuntime;
    stops.push(() => runtime.stop());
    const token = createAccessToken();
    const host = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    return {
      url: `http://127.0.0.1:${port}/?token=${token}`,
      turns,
      steers,
      steered: (text) =>
        steers.includes(text)
          ? Promise.resolve()
          : new Promise((resolve) => waiting.set(text, resolve)),
      holdNextOpening() {
        let open = () => {};
        hold = new Promise<void>((resolve) => (open = resolve));
        return open;
      },
      holdNextStart() {
        let start = () => {};
        holdStart = new Promise<void>((resolve) => (start = resolve));
        return start;
      },
      refuseNextSteer() {
        refuse = true;
      },
      close,
      events() {
        if (!closed) throw new Error("the engine's record is read once it has closed");
        const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
        try {
          const rows = db
            .prepare("SELECT sequence, kind, task_id, payload_json FROM events ORDER BY sequence")
            .all() as {
            sequence: number;
            kind: string;
            task_id: string | null;
            payload_json: string;
          }[];
          return rows.map((row) => ({
            sequence: row.sequence,
            kind: row.kind,
            taskId: row.task_id,
            payload: JSON.parse(row.payload_json) as Record<string, unknown>,
          }));
        } finally {
          db.close();
        }
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
