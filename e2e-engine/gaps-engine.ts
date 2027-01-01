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
//
// Started with `relay`, each session's tool server is a stand-in of the test's own in front of the
// engine's (`ToolRelay`): it passes every call to the engine and back unchanged and keeps what each
// call was and what it returned, holds a call of `NEVER_ANSWERS` open with no answer ever, and can
// end the agent's wait on a call as an agent's program does when its time for a tool runs out.
// The agent then writes a reply from what a call returned, and plays the scripts that need it.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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
  type RequestAction,
  type ScriptStep,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { briefWords } from "./brief-words.ts";

/** The command the agent offers by name at every turn, so "/" lists it. */
export const STATUS_COMMAND: AgentCommand = {
  name: "status",
  kind: "command",
  description: "Show the session's status",
};

/** What the standing approval asks to run, exactly as the agent would run it. */
export const SPRINKLER = {
  kind: "command",
  command: "sprinkler --zone back",
  reason: "The back beds are dry.",
  exact: true,
} as const satisfies RequestAction;

/**
 * The folders "read notes in <folder>" reads notes.txt in, as an agent's program reports each: where
 * it is, and the identity of it and of each folder above it, nearest first. "May again" is another
 * folder put where May was.
 */
const FOLDERS: Record<string, { path: string; ids: string[] }> = {
  May: { path: "/work/May", ids: ["1:3", "1:2", "1:1"] },
  drafts: { path: "/work/May/drafts", ids: ["1:9", "1:3", "1:2", "1:1"] },
  June: { path: "/work/June", ids: ["1:4", "1:2", "1:1"] },
  "May again": { path: "/work/May", ids: ["1:8", "1:2", "1:1"] },
};
/** What the bot ends that turn with, whether it was let to read or not. */
export const doneWith = (folder: string) => `That is all for ${folder}.`;

/** The job the made bot is given, as the person chose it. */
export const MADE_JOB = "Keeps the allotment's watering log.";
/** The link a call of the coder's tool returns. */
export const CODER_LINK = "https://coding-agent.example/threads/41";

const approval = (
  id: string,
  prompt: string,
  options: { id: string; label: string }[],
  action?: RequestAction,
): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt,
  options,
  ...(action && { action }),
});

const tool = (id: string, name: string, input: Record<string, unknown>): ScriptStep => ({
  type: "tool",
  id,
  tool: name,
  input,
});

const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });

/** The script a turn of this file's agents plays, by the words of its text. */
export function gapScript(text: string): ScriptStep[] {
  // "start a task to …, then message Kestrel about …": both of the engine's starts in one turn.
  const both = /\bstart a task to (.+?), then message (\S+) about (.+)$/i.exec(text);
  if (both !== null)
    return [
      tool("start-1", "start_task", { handoff: "background", message: both[1]!, title: both[1]! }),
      tool("message-1", "message_bot", { bot: both[2]!, message: both[3]!.trim() }),
      say(`I started a task and messaged ${both[2]}.`),
    ];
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
  // Words before each of its actions, as a bot says what it is about to do.
  if (/\bsay it first\b/i.test(text))
    return [
      say("First I look at the barrel."),
      approval("barrel", "Empty the rain barrel?", [
        { id: "accept", label: "Allow" },
        { id: "decline", label: "Decline" },
      ]),
      {
        type: "work",
        id: "empty",
        kind: "command",
        title: "barrel --empty",
        status: "completed",
      },
      say("Now I write it down."),
      tool("start-note", "start_task", {
        handoff: "background",
        message: "note the barrel",
        title: "note the barrel",
      }),
      say("The barrel is empty and noted."),
    ];
  if (/\bstanding approval\b/i.test(text))
    return [
      approval(
        "sprinkler",
        "Run the sprinkler?",
        [
          { id: "accept", label: "Yes" },
          { id: "acceptForSession", label: "Yes, and don't ask again this session" },
          { id: "decline", label: "No" },
        ],
        SPRINKLER,
      ),
      say("The sprinkler ran."),
    ];
  const reads = /\bread notes in (.+)$/i.exec(text)?.[1];
  const folder = reads === undefined ? undefined : FOLDERS[reads];
  if (reads !== undefined && folder !== undefined)
    return [
      approval(
        "notes",
        `Read: ${folder.path}/notes.txt`,
        [
          { id: "allow_once", label: "Allow" },
          { id: "decline", label: "Decline" },
        ],
        {
          kind: "tool",
          tool: "Read",
          place: { name: "notes.txt", folder: folder.path, asGiven: true },
          readScope: { kind: "read_folder", path: folder.path },
          readFolders: folder.ids,
        },
      ),
      say(doneWith(reads)),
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
  if (/\bpick a listed trail\b/i.test(text))
    return [
      {
        ...{ type: "ask", id: "listed", kind: "question", prompt: "Which listed trail is next?" },
        options: [
          { id: "lake", label: "Lake loop" },
          { id: "ridge", label: "Ridge trail" },
        ],
        optionsOnly: true,
      },
      say("Mapped the listed trail."),
    ];
  if (/\basks? for the gate key\b/i.test(text))
    return [
      { type: "ask", id: "key", kind: "question", prompt: "What is the gate key?", secret: true },
      say("The gate is open."),
    ];
  if (text.includes("new bot without a tool call"))
    return [say("I can make a bot only in my main chat. [Open main chat](clawtrate-chat:main)")];
  // Asked outside the bot's main conversation, where the engine refuses it.
  if (/\bnew bot from this task\b/i.test(text))
    return [
      tool("make-here", "make_bot", { name: "Bittern", job: MADE_JOB }),
      say("I can make a new bot only from my main chat."),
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

/** A tool of the stand-in tool server's own that it never answers: its call waits for ever. */
export const NEVER_ANSWERS = "watch_build";

/** The question the bot can't go on without, and what the bot says once it stops waiting. */
export const NEEDED = {
  question: "Which route should I plan for Saturday?",
  options: ["Lake loop", "Ridge trail"],
  waiting: "I'll wait for your answer before I plan the route.",
} as const;

/** What a bot says after a late answer to `NEEDED`, the option the person chose. */
export const planning = (choice: string) => `Got it: ${choice}. Planning that now.`;

/**
 * The scripts only an engine with a relay plays, by the words of the turn and the links it was
 * given; undefined for the rest. A script that reads a linked task ends at the call: its reply is
 * written from the call's result (`replyFrom`), once the relay has it.
 */
function relayScript(turn: TurnInput): ScriptStep[] | undefined {
  const { text } = turn;
  if (/\bnever-ending call\b/i.test(text))
    return [tool("watch", NEVER_ANSWERS, { build: "nightly" })];
  if (/\bneeded question\b/i.test(text))
    return [
      tool("route", "ask_question", { question: NEEDED.question, options: [...NEEDED.options] }),
      say(NEEDED.waiting),
      ...(text.includes("keep working") ? [{ type: "pause" as const, ms: 1 }] : []),
    ];
  // A late answer, as the engine sends it (packages/engine/src/turns/commands.ts, answerAsMessage).
  const late = /^Answer to "(.+)": (.+)$/.exec(text);
  if (late?.[1] === NEEDED.question) return [say(planning(late[2]!))];
  // Words of the person's own the bot repeats, so a task holds them in its answer.
  const level = /\bnote the pond level (\S+?)\.?$/i.exec(text);
  if (level !== null) return [say(`The pond is at ${level[1]}.`)];
  const link = turn.links?.[0];
  if (/\bread the linked task\b/i.test(text) && link !== undefined)
    return [tool("read", "read_task", { task_id: link.taskId })];
  return undefined;
}

/** The reply the bot writes from what `read_task` returned: the task's last answer, word for word. */
function replyFrom(result: string): string {
  const { messages } = JSON.parse(result) as { messages: { role: string; text: string }[] };
  const answer = messages.findLast((message) => message.role !== "person");
  return answer === undefined
    ? "That task has no answer yet."
    : `That task's last answer: ${answer.text}`;
}

/** One tool call the agent made through the relay. */
export type RelayedCall = {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  /** The text of the engine's result, once it came. */
  result?: string;
  /** Whether the agent was ever answered: by the engine, or told its wait ran out. */
  answered: boolean;
  /** When the agent's side of the call closed, answered or not. */
  closedAt?: number;
};

export type ToolRelay = {
  /** Every call of a tool, in the order the agent made them. */
  readonly calls: RelayedCall[];
  /**
   * The agent stops waiting on each call of `tool` running now, as its program does when its time
   * for a tool runs out: the call to the engine is dropped, and the agent is told it timed out.
   * How many calls it ended.
   */
  stopWaiting(tool: string): number;
};

/** The headers of the agent's call the engine's tool server reads. */
const PASSED = ["content-type", "accept", "authorization", "mcp-protocol-version"];

/** The text parts of a `tools/call` answer's result, joined; undefined for an error. */
function resultText(body: string): string | undefined {
  try {
    const answer = JSON.parse(body) as {
      result?: { content?: { type?: string; text?: string }[] };
    };
    const parts = answer.result?.content;
    if (parts === undefined) return undefined;
    return parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n");
  } catch {
    return undefined;
  }
}

/**
 * The stand-in tool server, on a port of the system's choosing. `route` names the engine's tool
 * server a session's token goes to; `returned` hears each result before the agent does.
 */
async function startRelay(returned: (token: string, call: RelayedCall) => void) {
  const routes = new Map<string, string>();
  const calls: RelayedCall[] = [];
  /** Each forwarded call the agent waits on now, with how to end that wait. */
  const waits = new Set<{ call: RelayedCall; drop: () => void }>();
  const relay = async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    const target = routes.get(token);
    if (target === undefined) return void response.writeHead(401).end();
    const message = JSON.parse(body) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    const call: RelayedCall | undefined =
      message.method === "tools/call"
        ? {
            tool: String(message.params?.name),
            input: message.params?.arguments ?? {},
            answered: false,
          }
        : undefined;
    if (call !== undefined) {
      calls.push(call);
      response.once("close", () => (call.closedAt ??= Date.now()));
    }
    // Held open: nothing ever answers it, and only the agent can end it.
    if (call?.tool === NEVER_ANSWERS) return;
    const answer = (status: number, type: string | null, text: string) => {
      if (response.writableEnded || response.destroyed) return;
      if (call !== undefined) call.answered = true;
      response.writeHead(status, type === null ? {} : { "content-type": type }).end(text);
    };
    const upstream = new AbortController();
    const wait =
      call === undefined
        ? undefined
        : {
            call,
            drop: () => {
              upstream.abort();
              const error = { code: -32001, message: "Request timed out" };
              answer(
                200,
                "application/json",
                JSON.stringify({ jsonrpc: "2.0", id: message.id, error }),
              );
            },
          };
    if (wait !== undefined) waits.add(wait);
    try {
      const headers = Object.fromEntries(
        PASSED.flatMap((name) => {
          const value = request.headers[name];
          return typeof value === "string" ? [[name, value]] : [];
        }),
      );
      const engine = await fetch(target, {
        method: "POST",
        headers,
        body,
        signal: upstream.signal,
      });
      const text = await engine.text();
      const result = resultText(text);
      if (call !== undefined && result !== undefined) {
        call.result = result;
        returned(token, call);
      }
      answer(engine.status, engine.headers.get("content-type"), text);
    } catch (error) {
      if (!upstream.signal.aborted) throw error;
    } finally {
      if (wait !== undefined) waits.delete(wait);
    }
  };
  const server = createServer((request, response) => {
    response.shouldKeepAlive = false;
    relay(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((listening) => server.once("listening", listening));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    route: (token: string, url: string) => routes.set(token, url),
    relay: {
      calls,
      stopWaiting(tool) {
        const ending = [...waits].filter((wait) => wait.call.tool === tool);
        for (const wait of ending) wait.drop();
        return ending.length;
      },
    } satisfies ToolRelay,
    close: () =>
      new Promise<void>((closed) => {
        server.closeAllConnections();
        server.close(() => closed());
      }),
  };
}

export type GapsEngineOptions = {
  /** Each session's tool server is the stand-in in front of the engine's (`ToolRelay`). */
  relay?: boolean;
};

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
  /** How many times the engine asked an agent to stop a turn. */
  interrupts(): number;
  /** The stand-in tool server, when it was started with one. */
  relay: ToolRelay | null;
  stop(): Promise<void>;
};

export async function startGapsEngine(options: GapsEngineOptions = {}): Promise<GapsEngine> {
  const turns: TurnInput[] = [];
  let failing = 0;
  let interrupts = 0;
  /** By a session's token: the script of the turn it runs now, which a result can add to. */
  const playing = new Map<string, ScriptStep[]>();
  const relay =
    options.relay === true
      ? await startRelay((token, call) => {
          // The agent writes its reply from what the call returned, before it reads on.
          if (call.tool === "read_task" && call.result !== undefined)
            playing.get(token)?.push(say(replyFrom(call.result)));
        })
      : null;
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
      const server = input.toolServer;
      const token = server?.bearerToken ?? "";
      if (relay !== null && server !== undefined) relay.route(token, server.url);
      // The engine's tickets go with the calls the relay passes on, so it marks them its own.
      const opened =
        relay === null || server === undefined
          ? input
          : { ...input, toolServer: { ...server, url: relay.url } };
      const session = await new ScriptedAgent({ turns: script, clock }).openSession(opened);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn);
          const steps =
            (relay === null ? undefined : relayScript(turn)) ?? gapScript(briefWords(turn));
          // The scripted agent reads the turn's script a step at a time, so a step added to it
          // while a call runs is played after that call.
          const now: ScriptStep[] = [{ type: "commands", commands: [STATUS_COMMAND] }, ...steps];
          playing.set(token, now);
          script.push(now);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => {
          interrupts += 1;
          return session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "gaps-engine-"));
  const stops: (() => Promise<unknown>)[] = [];
  const stop = async () => {
    release();
    await relay?.close();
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
      interrupts: () => interrupts,
      relay: relay?.relay ?? null,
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
