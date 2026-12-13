// A web host on an engine of its own, in this process, whose scripted agents list models as an
// agent's program does: each agent kind's look answers found, signed in, and the models this
// check gives it, which it can change between looks. Each turn keeps what the engine asked it to
// run on (its `choice`). A turn's script is picked by its message: "think" reasons, runs a command
// and answers; "wait" says a line and waits until the check lets it end; anything else says hello.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentModel,
  type ScriptStep,
  type TurnChoice,
} from "../packages/agents/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";

/** What a "think" turn says last. */
export const THOUGHT_REPLY = "The beds are dry, so I watered them.";
/** The reasoning a "think" turn shares. */
export const THOUGHT = "The soil looks dry; check the beds first.";
/** What any other turn says. */
export const HELLO = "Hello from the model check.";

const PAUSE: ScriptStep = { type: "pause", ms: 10 * 60_000 };

function scriptFor(text: string): ScriptStep[] {
  const wait = /\bwait\b/i.test(text);
  if (/\bthink\b/i.test(text))
    return [
      {
        type: "work",
        id: "thought-1",
        kind: "thinking",
        title: "Thinking",
        detail: THOUGHT,
        status: "completed",
      },
      { type: "work", id: "command-1", kind: "command", title: "ls beds", status: "running" },
      {
        type: "work",
        id: "command-1",
        kind: "command",
        title: "ls beds",
        detail: "north\nsouth",
        status: "completed",
      },
      ...(wait ? [PAUSE] : []),
      { type: "say", pieces: [THOUGHT_REPLY] },
    ];
  if (wait) return [{ type: "say", pieces: ["Working on it."] }, PAUSE];
  return [{ type: "say", pieces: [HELLO] }];
}

export type ModelEngine = {
  url: string;
  /** The engine's folder: its `record.sqlite`, and each bot's folder under `bots/`. */
  home: string;
  /** What the next look at `agent` lists. */
  setModels(agent: string, models: readonly AgentModel[]): void;
  /** Each turn the agents were given, in order: its text and what it was asked to run on. */
  turns: { text: string; choice: TurnChoice | undefined }[];
  /** How many turns have started and wait now. */
  waiting(): number;
  /** Ends every turn that waits now. */
  release(): void;
  /** Stops the host and its engine, which leaves its record to be read. Safe to call again. */
  stop(): Promise<void>;
  /** Stops them, and removes the engine's folder. */
  close(): Promise<void>;
};

export async function startModelEngine(
  models: Readonly<Record<string, readonly AgentModel[]>>,
): Promise<ModelEngine> {
  const listed = new Map(Object.entries(models));
  const turns: ModelEngine["turns"] = [];
  let waiting = 0;
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));
  const clock = {
    sleep: async () => {
      waiting += 1;
      try {
        await held;
      } finally {
        waiting -= 1;
      }
    },
  };
  const adapterFor = (kind: string): AgentAdapter => ({
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async () => ({ found: true, signedIn: true, models: listed.get(kind) ?? [] }),
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: script, clock }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push({ text: turn.text, choice: turn.choice });
          script.push(scriptFor(turn.text));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "model-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  let stopped: Promise<void> | null = null;
  const stop = () =>
    (stopped ??= (async () => {
      release();
      for (const each of stops) await each().catch(() => {});
    })());
  const close = async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        home: join(dir, "engine"),
        agents: new Map(AGENTS.map((kind) => [kind, adapterFor(kind)])),
        env: {},
      },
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
      home: join(dir, "engine"),
      setModels: (agent, next) => listed.set(agent, next),
      turns,
      waiting: () => waiting,
      release() {
        release();
        held = new Promise<void>((resolve) => (release = resolve));
      },
      stop,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
