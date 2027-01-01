// A web host on an engine of its own, in this process, for a check that needs to hear what the
// engine gave its agent: the web host's scripted agents (apps/desktop/src/engine/scripted-agents.ts),
// each turn playing the script its message picks, with what each session was opened with, each
// turn was given and each stop it was asked for kept. A turn that waits ("wait") waits until the check lets it end. Given
// `commands`, every turn first reports them, as an agent's program reports its skills and commands;
// given `tools`, the tools its session has, and `unheld`, those no rule can take away. Given `answer`, a turn whose message, and what its
// session was opened with, it answers plays what it returns instead of the web host's script. Given
// `resumes`, its agent can carry a conversation on in a new session.
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptFor } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  deniedWords,
  notHeldLine,
  RulesNotHeldError,
  ScriptedAgent,
  type AgentAdapter,
  type AgentCommand,
  type OpenSessionInput,
  type ScriptStep,
} from "../packages/agents/src/index.ts";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { briefWords } from "./brief-words.ts";

export type RecordingEngine = {
  url: string;
  /** The engine's folder, each bot's own folder under its `bots/`. */
  home: string;
  /** What each session was opened with: the engine's instructions, the bot's memory in them. */
  instructions: string[];
  /** The conversation each session was opened to carry on; undefined for a new one. */
  resumed: (string | undefined)[];
  /** Each turn's text, as the agent was given it. */
  turns: string[];
  /** What the engine gave each turn beside its text; undefined for nothing. */
  contexts: (string | undefined)[];
  /** How many times the engine asked the agent to stop a turn. */
  interrupts(): number;
  /** How many turns wait now. */
  waiting(): number;
  /** Ends every turn that waits now. */
  release(): void;
  /** Interrupt just the host connection. The engine and its Undo receipts stay alive. */
  drop(): void;
  redial(): void;
  stop(): Promise<void>;
};

export async function startRecordingEngine(
  more: {
    commands?: readonly AgentCommand[];
    tools?: readonly string[];
    /** Tool servers the agent has and can't hold a rule for: no session opens with one denied. */
    unheld?: readonly string[];
    resumes?: true;
    /**
     * The script a turn plays, chosen by the check from its message, what its session was opened
     * with and, for another bot's message, that bot's own words; undefined for the host's.
     */
    answer?: (
      text: string,
      opened: string,
      words: string,
      session: OpenSessionInput,
    ) => readonly ScriptStep[] | undefined;
    /** A folder of the check's own for the engine, kept when it stops, to start it again there. */
    dir?: string;
  } = {},
): Promise<RecordingEngine> {
  const instructions: string[] = [];
  const resumed: (string | undefined)[] = [];
  const turns: string[] = [];
  const contexts: (string | undefined)[] = [];
  let interrupts = 0;
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));
  let waiting = 0;
  const clock = {
    sleep: () => {
      waiting += 1;
      return held;
    },
  };
  const reports: ScriptStep[] = [
    ...(more.commands === undefined
      ? []
      : [{ type: "commands" as const, commands: more.commands }]),
    ...(more.tools === undefined
      ? []
      : [{ type: "tools" as const, tools: more.tools, unheld: more.unheld ?? [] }]),
  ];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => ({
      ...new ScriptedAgent({ turns: [] }).capabilities(),
      ...(more.resumes && { canResumeAfterRestart: true }),
    }),
    async openSession(input) {
      const cannot = (more.unheld ?? []).filter((each) => input.rules?.deny.includes(each));
      if (cannot.length > 0)
        throw new RulesNotHeldError(notHeldLine("Codex", cannot.map(deniedWords)), cannot);
      instructions.push(input.instructions);
      resumed.push(input.resumeSessionId);
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({
        ...{ turns: script, clock },
        ...(more.resumes && { sessionId: `conversation-${resumed.length}` }),
      }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn.text);
          contexts.push(turn.context);
          const answered = more.answer?.(turn.text, input.instructions, briefWords(turn), input);
          script.push([...reports, ...(answered ?? scriptFor(turn.text))]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn() {
          interrupts += 1;
          return session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const dir = more.dir ?? mkdtempSync(join(tmpdir(), "recording-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  const stop = async () => {
    release();
    for (const each of stops) await each().catch(() => {});
    if (more.dir === undefined) rmSync(dir, { recursive: true, force: true });
  };
  try {
    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: {
        home: join(dir, "engine"),
        agents: new Map(AGENTS.map((kind) => [kind, adapter])),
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
      instructions,
      resumed,
      turns,
      contexts,
      interrupts: () => interrupts,
      waiting: () => waiting,
      release() {
        waiting = 0;
        release();
        held = new Promise<void>((resolve) => (release = resolve));
      },
      drop: () => (runtime.client as EngineClient).pause(),
      redial: () => (runtime.client as EngineClient).retry(),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
