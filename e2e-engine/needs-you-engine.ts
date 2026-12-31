// An engine of its own, in this process, with two apps on it: two host runtimes, each with its own
// engine client and web host, as two devices are. Its scripted agents play the web host's scripts,
// and one more: "report your limits" reports a plan's figures, as an agent's program does when it
// learns them. The engine can be stopped under both apps, which then can't reach it.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptFor } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "../packages/agents/src/index.ts";
import { startEngine, type ComputerHost, type Engine } from "../packages/engine/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";

/** The share of its weekly limit the plan reports as used. */
export const USED_PERCENT = 38;
/** What the bot says once it has reported its limits. */
export const REPORTED = "Those are the plan's limits.";

/** A connector call the agent asks to make: its whole call is longer than the list carries. */
export const CONNECTOR = {
  prompt: "Send the reply to the allotment society?",
  tool: "mcp__mail__send",
  reason: `The society asked for the plot rota by Friday. ${"The rota lists every plot. ".repeat(12)}`,
} as const;
/** What the engine asks for the bot that calls its tool for this Mac. */
export const MAC_ASK = "Sedum wants to use this Mac";

/** A 1×1 picture, as a Mac's screenshot. */
const PICTURE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A stand-in for this Mac: ready, and it does what it is told; nothing reaches a real screen. */
const STAND_IN_MAC: ComputerHost = {
  async perform({ action }) {
    if (action === "check") return { status: "ready" };
    if (action === "screenshot") return { status: "picture", width: 1, height: 1, png: PICTURE };
    return { status: "confirmed" };
  },
  close() {},
};

function script(text: string): ScriptStep[] {
  if (/\bask to send the reply\b/i.test(text))
    return [
      {
        type: "ask",
        id: "connector",
        kind: "approval",
        prompt: CONNECTOR.prompt,
        options: [
          { id: "accept", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        action: { kind: "tool", tool: CONNECTOR.tool, reason: CONNECTOR.reason },
      },
      { type: "say", pieces: ["Sent."] },
    ];
  // The engine's own tool for this Mac: without the bot's leave, the engine asks the person.
  if (/\bask to use the mac\b/i.test(text))
    return [
      { type: "tool", id: "mac", tool: "computer", input: { action: "screenshot" } },
      { type: "say", pieces: ["Done on the Mac."] },
    ];
  if (/\breport your limits\b/i.test(text))
    return [
      {
        type: "limits",
        limits: {
          windows: [
            {
              id: "secondary",
              usedPercent: USED_PERCENT,
              windowMinutes: 10080,
              resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
            },
          ],
        },
      },
      { type: "say", pieces: [REPORTED] },
    ];
  // An answer longer than any window is tall.
  if (/\bcount the pots\b/i.test(text)) {
    const pots = Array.from({ length: 120 }, (_, n) => `Pot ${n + 1} is watered.`);
    return [{ type: "say", pieces: [pots.join("\n\n")] }];
  }
  return scriptFor(text);
}

export type NeedsYouEngine = {
  /** The first app's startup link: the page under test. */
  url: string;
  /** The second app's: another device on the same engine. */
  otherUrl: string;
  /** Stops the engine, leaving both apps up without it. */
  stopEngine(): Promise<void>;
  stop(): Promise<void>;
};

async function webHost(runtime: EngineHostRuntime, stops: (() => Promise<unknown>)[]) {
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
  return `http://127.0.0.1:${port}/?token=${token}`;
}

export async function startNeedsYouEngine(): Promise<NeedsYouEngine> {
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(script(turn.text));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const agents = new Map(AGENTS.map((kind) => [kind, adapter]));
  const dir = mkdtempSync(join(tmpdir(), "needs-you-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  let engine: Engine | null = null;
  const stopEngine = async () => {
    const running = engine;
    engine = null;
    await running?.close();
  };
  const stop = async () => {
    for (const each of stops) await each().catch(() => {});
    await stopEngine().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const ownerSecret = randomBytes(32).toString("base64url");
    engine = await startEngine({
      home: join(dir, "engine"),
      ownerSecret,
      agents,
      env: {},
      port: 0,
      computerHost: STAND_IN_MAC,
    });
    const { port, engineId } = engine;
    const app = async () => {
      const runtime = (await startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        engine: { port, ownerSecret, engineId, dropped() {} },
      })) as EngineHostRuntime;
      stops.unshift(() => runtime.stop());
      return webHost(runtime, stops);
    };
    return { url: await app(), otherUrl: await app(), stopEngine, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
