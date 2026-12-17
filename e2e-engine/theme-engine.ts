// A web host on an engine of its own, in this process, for the theme designer and `/theme`: its
// scripted Claude Code and Codex each list one model and answer a question (`askOnce`) only when
// the check says, and keep every question they were asked. A bot's turn says the agent's own
// commands, `theme` among them, and one line; every turn's words are kept. With `copilot`, the
// engine also offers GitHub Copilot, scripted the same way, which answers no question. No real
// agent program is started.
import { randomBytes } from "node:crypto";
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
  type AskOnceAnswer,
  type AskOnceInput,
  type ScriptStep,
} from "../packages/agents/src/index.ts";
import { startEngine } from "../packages/engine/src/start.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { AGENTS, offerUnreleased } from "../packages/engine/src/wire/frames.ts";
import { CALL_SCOPES } from "../packages/engine/src/wire/scopes.ts";

const model = (id: string, name: string): AgentModel => ({
  id,
  name,
  isDefault: true,
  efforts: [],
  fast: false,
});

/** The one model each agent that can be asked lists. */
export const MODELS: Readonly<Record<string, AgentModel>> = {
  claude: model("sonnet", "Sonnet"),
  codex: model("gpt-6-luna", "Luna"),
};
/** Copilot's, which can't be asked a question. */
export const COPILOT_MODEL = model("gpt-5-mini", "GPT-5 mini");

/** What a bot's turn says, after telling the agent's own commands. */
export const BOT_SAYS = "Hello from the scripted bot.";

/** A question one of the agents was asked, and its end, which the check gives. */
export type Asked = {
  agent: string;
  input: AskOnceInput;
  /** Ends it with what the program printed: text, as a program's answer always is. */
  answer(text: string): void;
  /** Aborted once the engine ends the question: Stop, the time limit, or the engine closing. */
  stopped(): boolean;
};

export type ThemeEngine = {
  url: string;
  /** Every question asked, in order. */
  asked: Asked[];
  /** The words of every turn a bot was given, in order. */
  turns: string[];
  /** Makes the engine answer as one from before the call: it knows no `agent.ask.*`. */
  forgetTheCall(): void;
  /** The engine still takes questions but predates the advertised limits. */
  forgetLimits(): void;
  /** What went out on the wire, before the engine checked it. */
  questions: Record<string, unknown>[];
  /** Advance the question timers only. */
  advance(ms: number): void;
  /** Drop the host's connection with the question out, then reconnect. */
  reconnect(): Promise<void>;
  /** Drop the task record and request a new snapshot without reloading the window. */
  reloadTask(key: string): void;
  hasTask(key: string): boolean;
  /** Stops the host and its engine, and removes the engine's folder. */
  close(): Promise<void>;
};

const ASK_KINDS = ["agent.ask", "agent.ask.stop", "agent.ask.subscriptions"];

export async function startThemeEngine(
  options: {
    copilot?: boolean;
    beforeBotReply?: Promise<void>;
    limits?: { firstReplyMs: number; longTotalMs: number };
    /** The quality levels Claude Code's model lists, and its own default among them. */
    claudeLevels?: { efforts: string[]; defaultEffort: string };
  } = {},
): Promise<ThemeEngine> {
  const asked: Asked[] = [];
  const questions: Record<string, unknown>[] = [];
  const timers = new Set<{ at: number; run: () => void }>();
  let now = 0;
  let forgetLimits = false;
  const turns: string[] = [];
  const script: ScriptStep[] = [
    {
      type: "commands",
      commands: [
        { name: "theme", kind: "command", description: "The agent's own theme command." },
        { name: "review", kind: "command", description: "Review the changes." },
      ],
    },
    ...(options.beforeBotReply ? [{ type: "pause" as const, ms: 0 }] : []),
    { type: "say", pieces: [BOT_SAYS] },
  ];
  const adapterFor = (kind: string): AgentAdapter => {
    const scripted = new ScriptedAgent({ turns: [] });
    const listed =
      kind === "claude" && options.claudeLevels
        ? { ...MODELS.claude!, ...options.claudeLevels }
        : MODELS[kind];
    const shown = listed ?? (kind === "copilot" ? COPILOT_MODEL : undefined);
    return {
      kind: "scripted",
      capabilities: () => scripted.capabilities(),
      async openSession(input) {
        const played: ScriptStep[][] = [];
        const session = await new ScriptedAgent({
          turns: played,
          clock: { sleep: () => options.beforeBotReply ?? Promise.resolve() },
        }).openSession(input);
        return {
          subscribe: (listener) => session.subscribe(listener),
          startTurn(turn) {
            turns.push(turn.text);
            played.push(script);
            return session.startTurn(turn);
          },
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
      look: async () => ({ found: true, signedIn: true, models: shown ? [shown] : [] }),
      ...(listed && {
        reportsFirstOutput: true,
        acceptsAskImages: true,
        askOnce: (input: AskOnceInput) =>
          new Promise<AskOnceAnswer>((resolve) => {
            // Keep the resolver after Stop so a late reply can really reach the engine.
            input.onProgramStart?.();
            asked.push({
              agent: kind,
              input,
              answer: (text) => resolve({ answer: text }),
              stopped: () => input.signal?.aborted === true,
            });
          }),
      }),
    };
  };
  // The scopes this check takes away, put back as they were when it closes.
  const forgotten: [string, (typeof CALL_SCOPES)[string]][] = [];
  const dir = mkdtempSync(join(tmpdir(), "theme-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  const close = async () => {
    for (const each of stops) await each().catch(() => {});
    if (options.copilot) offerUnreleased(false);
    for (const [kind, scope] of forgotten.splice(0)) {
      (CALL_SCOPES as Record<string, typeof scope>)[kind] = scope;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  // Copilot is offered only where a check turns it on: for this engine, and off again at close.
  if (options.copilot) offerUnreleased(true);
  try {
    const ownerSecret = randomBytes(32).toString("base64url");
    const engine = await startEngine({
      ownerSecret,
      home: join(dir, "engine"),
      agents: new Map(AGENTS.map((kind) => [kind, adapterFor(kind)])),
      env: {},
      questionTimers: {
        ...options.limits,
        after(ms, run) {
          const timer = { at: now + ms, run };
          timers.add(timer);
          return () => timers.delete(timer);
        },
      },
    });
    stops.push(() => engine.close());
    const address = { port: engine.port, engineId: engine.engineId, ownerSecret };
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { ...address, dropped() {} },
    })) as EngineHostRuntime;
    stops.unshift(() => runtime.stop());
    const client = runtime.client as EngineClient;
    const call = client.call.bind(client);
    client.call = async (kind, payload) => {
      if (kind === "agent.ask") questions.push(payload);
      const value = await call(kind, payload);
      if (kind === "agent.ask.subscriptions" && forgetLimits) {
        return { subscriptions: (value as { subscriptions: string[] }).subscriptions };
      }
      return value;
    };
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
      asked,
      turns,
      questions,
      forgetLimits() {
        forgetLimits = true;
      },
      advance(ms) {
        now += ms;
        for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
          if (timer.at <= now && timers.delete(timer)) timer.run();
        }
      },
      reloadTask: (key) => client.reload(key),
      hasTask: (key) => client.record(key) !== undefined,
      async reconnect() {
        runtime.detach();
        await runtime.reattach(address);
      },
      forgetTheCall() {
        // A kind with no scope is refused as unknown, as an engine from before it answers.
        for (const kind of ASK_KINDS) {
          if (!Object.hasOwn(CALL_SCOPES, kind)) continue;
          forgotten.push([kind, CALL_SCOPES[kind]!]);
          delete (CALL_SCOPES as Record<string, unknown>)[kind];
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
