// A web host on an engine of its own, in this process, whose scripted agents play the scripts the
// cards' checks need, picked by the words of each turn's text: approvals with and without a rule
// to keep, a question, a message to another bot and a bot made with the engine's own tools
// (`message_bot`, `ask_question`, `make_bot`, called over the engine's tool server as an agent's
// program calls them), and calls of another tool server's tools as the agent reports them. Any
// other text plays the web host's own script (apps/desktop/src/engine/scripted-agents.ts).
//
// It keeps what each turn was given (its text, the engine's note ahead of it, whether it ran one of
// the agent's commands), can refuse the next session openings as a missing agent's program does,
// and holds every pause until the check lets it go, so nothing waits on a clock.

import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptFor } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCommand,
  type ScriptStep,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";

/** The command the agent offers by name at every turn, so "/" lists it. */
export const STATUS_COMMAND: AgentCommand = {
  name: "status",
  kind: "command",
  description: "Show the session's status",
};

/** The job the made bot is given, as the person chose it. */
export const MADE_JOB = "Keeps the allotment's watering log.";
/** The link a call of the coder's tool returns. */
export const CODER_LINK = "https://coding-agent.example/threads/41";

const approval = (
  id: string,
  prompt: string,
  options: { id: string; label: string }[],
): ScriptStep => ({ type: "ask", id, kind: "approval", prompt, options });

const tool = (id: string, name: string, input: Record<string, unknown>): ScriptStep => ({
  type: "tool",
  id,
  tool: name,
  input,
});

const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });

/** The script a turn of this file's agents plays, by the words of its text. */
export function gapScript(text: string): ScriptStep[] {
  // "message Kestrel about …": the words after "about" go to that bot with `message_bot`, and
  // are the other bot's to act on, so this is matched first.
  const message = /\bmessage (\S+) about (.+)$/i.exec(text);
  if (message !== null)
    return [
      tool("message-1", "message_bot", { bot: message[1]!, message: message[2]!.trim() }),
      say(`I messaged ${message[1]}.`),
    ];
  if (/\bone-off approval\b/i.test(text))
    return [
      approval("barrel", "Empty the rain barrel?", [
        { id: "accept", label: "Allow" },
        { id: "decline", label: "Decline" },
      ]),
      say("The barrel is empty."),
    ];
  if (/\bstanding approval\b/i.test(text))
    return [
      approval("sprinkler", "Run the sprinkler?", [
        { id: "accept", label: "Yes" },
        { id: "acceptForSession", label: "Yes, and don't ask again this session" },
        { id: "decline", label: "No" },
      ]),
      say("The sprinkler ran."),
    ];
  if (/\bpick a trail\b/i.test(text))
    return [
      {
        type: "ask",
        id: "trail",
        kind: "question",
        prompt: "Which trail should I map?",
        options: [
          { id: "lake", label: "Lake loop" },
          { id: "ridge", label: "Ridge trail" },
        ],
      },
      say("Mapped the trail you chose."),
    ];
  if (/\bmake a bot\b/i.test(text))
    return [
      tool("ask-name", "ask_question", {
        question: "What should the new bot be called?",
        options: ["Bittern", "Avocet"],
      }),
      tool("ask-job", "ask_question", { question: "What is it for?", options: [MADE_JOB] }),
      tool("make", "make_bot", { name: "Bittern", job: MADE_JOB }),
      say("Bittern is made."),
    ];
  if (/\bcall the coder\b/i.test(text))
    return [
      {
        type: "work",
        id: "coder-send",
        kind: "tool_call",
        title: "coder: send_message",
        detail: `Sent. The thread is at ${CODER_LINK}`,
        status: "completed",
      },
      say("The coder has it."),
    ];
  if (/\bfailing call\b/i.test(text))
    return [
      {
        type: "work",
        id: "coder-checks",
        kind: "tool_call",
        title: "coder: run_checks",
        detail: "Error: the checks could not start.",
        status: "failed",
      },
      say("The checks didn't start."),
    ];
  // A call that takes its time: it ends once the check lets the pause go.
  if (/\bslow call\b/i.test(text))
    return [
      { type: "work", id: "coder-slow", kind: "tool_call", title: "coder: run_checks" },
      { type: "pause", ms: 1 },
      {
        type: "work",
        id: "coder-slow",
        kind: "tool_call",
        title: "coder: run_checks",
        detail: "All 12 checks passed.",
        status: "completed",
      },
      say("The checks passed."),
    ];
  // A call that never ends by itself: only Stop ends its turn.
  if (/\blong call\b/i.test(text))
    return [
      { type: "work", id: "coder-watch", kind: "tool_call", title: "coder: watch_build" },
      { type: "pause", ms: 1 },
    ];
  return scriptFor(text);
}

export type GapsEngine = {
  url: string;
  /** Each turn as the agent was given it, in order. */
  turns: TurnInput[];
  /** The next `count` session openings fail, as they do when the agent's program is missing. */
  failOpenings(count: number): void;
  /** How many of the agents' pauses have been reached and wait now. */
  pausing(): number;
  /** Lets every pause waiting now go on. */
  release(): void;
  stop(): Promise<void>;
};

export async function startGapsEngine(): Promise<GapsEngine> {
  const turns: TurnInput[] = [];
  let failing = 0;
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));
  let pausing = 0;
  // A pause counts as reached when the script sleeps, and stops counting once it is let go.
  const clock = {
    sleep: () => {
      pausing += 1;
      return held.then(() => {
        pausing -= 1;
      });
    },
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      if (failing > 0) {
        failing -= 1;
        throw new Error("The agent's program is not on this computer.");
      }
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: script, clock }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn);
          script.push([{ type: "commands", commands: [STATUS_COMMAND] }, ...gapScript(turn.text)]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "gaps-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  const stop = async () => {
    release();
    for (const each of stops) await each().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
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
      turns,
      failOpenings(count) {
        failing = count;
      },
      pausing: () => pausing,
      release() {
        release();
        held = new Promise<void>((resolve) => (release = resolve));
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
