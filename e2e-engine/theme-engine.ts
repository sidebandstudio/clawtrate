// A web host on an engine of its own, in this process, for the theme designer: its scripted Claude
// Code and Codex each list one model and answer a question (`askOnce`) only when the check says,
// and keep every question they were asked. No real agent program is started.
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
} from "../packages/agents/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { CALL_SCOPES } from "../packages/engine/src/wire/scopes.ts";

const model = (id: string, name: string): AgentModel => ({
  id,
  name,
  isDefault: true,
  efforts: [],
  fast: false,
});

/** The one model each agent lists. */
export const MODELS: Readonly<Record<string, AgentModel>> = {
  claude: model("sonnet", "Sonnet"),
  codex: model("gpt-6-luna", "Luna"),
};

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
  /** Makes the engine answer as one from before the call: it knows no `agent.ask.*`. */
  forgetTheCall(): void;
  /** Stops the host and its engine, and removes the engine's folder. */
  close(): Promise<void>;
};

const ASK_KINDS = ["agent.ask", "agent.ask.stop", "agent.ask.subscriptions"];

export async function startThemeEngine(): Promise<ThemeEngine> {
  const asked: Asked[] = [];
  const adapterFor = (kind: string): AgentAdapter => {
    const scripted = new ScriptedAgent({ turns: [] });
    const listed = MODELS[kind];
    return {
      kind: "scripted",
      capabilities: () => scripted.capabilities(),
      openSession: (input) => scripted.openSession(input),
      look: async () => ({ found: true, signedIn: true, models: listed ? [listed] : [] }),
      ...(listed && {
        askOnce: (input: AskOnceInput) =>
          new Promise<AskOnceAnswer>((resolve, reject) => {
            input.signal?.addEventListener("abort", () => reject(new Error("stopped")));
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
    for (const [kind, scope] of forgotten.splice(0)) {
      (CALL_SCOPES as Record<string, typeof scope>)[kind] = scope;
    }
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
      asked,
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
