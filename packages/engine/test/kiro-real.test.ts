// The real Kiro on an engine that offers it, signed in as it already is on this computer. Kiro has
// no way to run on a scripted model, so this is a real run on the person's own account: it is off
// by default and in CI, and run by hand only with the owner's leave. It keeps nothing of the
// account: of `kiro-cli whoami` only whether it reads as signed in, and of the protocol only the
// facts the adapter reads (no conversation id, no text of the account's).
//
// Through the engine's socket, as the app drives it, on the model `CLAWTRATE_REAL_KIRO_MODEL`
// names: Kiro is found signed in, with its models and its own current one; a bot made on that
// model answers one message from its folder's `AGENTS.md`, which Kiro reads itself; a second turn
// is stopped; the engine starts again and the task reads back the same history; then Kiro asks
// before writing a file in the bot's folder, the ask is refused, and nothing is written. Each
// conversation the run opened is then deleted with Kiro's own `session/delete`, and the run
// checks Kiro's list no longer holds it.
//
// Run it with
// `CLAWTRATE_REAL_KIRO=1 CLAWTRATE_REAL_KIRO_MODEL=<model> pnpm exec vitest run packages/engine/test/kiro-real.test.ts`;
// `CLAWTRATE_REAL_KIRO_NOTES=<file>` also writes each step and what the protocol showed there.

import { execFile, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AcpAdapter, KIRO, type ProgramLaunch } from "@clawtrate/agents";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kiroSignedIn } from "../../agents/src/acp/kiro.ts";
import { findAcpProgram } from "../../agents/src/acp/launch.ts";
import { spawnCodex } from "../../agents/src/codex/transport.ts";
import { startEngine, type Engine, type ShellAgent } from "../src/index.ts";
import { offerUnreleased } from "../src/wire/frames.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The person's own environment, cut to what a program needs to start as they would start it. */
const ENV: Record<string, string> = Object.fromEntries(
  ["HOME", "USER", "LOGNAME", "PATH", "SHELL"].flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }),
);
ENV.LANG = "en_US.UTF-8";

const PROGRAM = await findAcpProgram(KIRO, ENV);
const MODEL = process.env.CLAWTRATE_REAL_KIRO_MODEL ?? "";
const ENABLED =
  process.env.CLAWTRATE_REAL_KIRO === "1" &&
  process.platform === "darwin" &&
  PROGRAM !== undefined &&
  MODEL !== "";

/** The word only the bot's `AGENTS.md` names. */
const CODE_WORD = "Marigold";
/** The longest one step waits. */
const STEP_MS = 120_000;

const started = Date.now();
/** One line of the notes, written at once, so a run cut short still says where. */
function note(step: string, data: unknown = {}) {
  const file = process.env.CLAWTRATE_REAL_KIRO_NOTES;
  const line = { at: `${((Date.now() - started) / 1000).toFixed(1)}s`, step, data };
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/** Each conversation Kiro opened, by its folder: kept in memory only, to delete them after. */
const conversations = new Map<string, string>();
/** Each permission option's kind, by its id. */
const optionKinds = new Map<string, string>();

/** The program as the adapter starts it, what the adapter reads of its frames noted on the way. */
function tapped(launch: ProgramLaunch) {
  const process = spawnCodex(launch);
  const asked = new Map<unknown, { method: string; params: Frame }>();
  const transport = process.transport;
  let opened = 0;
  const modelOf = (options: unknown) =>
    ((options ?? []) as Frame[]).find(
      (option) => option.category === "model" || option.id === "model",
    );
  return {
    stop: () => process.stop(),
    transport: {
      onExit: transport.onExit.bind(transport),
      send(frame: unknown) {
        const sent = frame as Frame;
        if (typeof sent.method === "string" && sent.id !== undefined)
          asked.set(sent.id, { method: sent.method, params: (sent.params ?? {}) as Frame });
        if (sent.method === "session/prompt") note("prompt sent");
        transport.send(frame);
      },
      onFrame(listener: (frame: unknown) => void) {
        return transport.onFrame((frame) => {
          const got = frame as Frame;
          const params = (got.params ?? {}) as Frame;
          if (got.method === "session/update") {
            const update = (params.update ?? {}) as Frame;
            if (update.sessionUpdate === "config_option_update") {
              const model = modelOf(update.configOptions);
              note("config_option_update", {
                model:
                  model === undefined
                    ? "none"
                    : { id: model.id, category: model.category, current: model.currentValue },
                afterOpenMs: opened === 0 ? null : Date.now() - opened,
              });
            }
            if (update.sessionUpdate === "tool_call")
              note("tool call", { kind: update.kind, status: update.status });
          } else if (typeof got.method === "string" && got.id !== undefined) {
            if (got.method === "session/request_permission") {
              const options = (params.options ?? []) as Frame[];
              for (const option of options)
                optionKinds.set(String(option.optionId), String(option.kind));
              note("permission asked", {
                kinds: options.map((option) => option.kind),
                names: options.map((option) => option.name),
                toolKind: (params.toolCall as Frame | undefined)?.kind,
              });
            } else note("request from Kiro", { method: got.method });
          } else if (got.id !== undefined && asked.has(got.id)) {
            const { method, params: sent } = asked.get(got.id)!;
            asked.delete(got.id);
            const result = (got.result ?? {}) as Frame;
            if (got.error !== undefined)
              note("error answer", { method, code: (got.error as Frame).code });
            else if (method === "initialize")
              note("initialize", { agentInfo: result.agentInfo ?? "none" });
            else if (method === "session/new" || method === "session/load") {
              opened = Date.now();
              if (method === "session/new" && typeof result.sessionId === "string")
                conversations.set(result.sessionId, String(sent.cwd));
              const model = modelOf(result.configOptions);
              note(method, {
                cwdInScratch: String(sent.cwd).includes("clawtrate-engine-kiro-"),
                options: ((result.configOptions ?? []) as Frame[]).map((option) => [
                  option.id,
                  option.category ?? null,
                ]),
                model:
                  model === undefined
                    ? "none"
                    : {
                        current: model.currentValue,
                        listsChosen: JSON.stringify(model.options).includes(`"${MODEL}"`),
                      },
              });
            } else if (method === "session/set_config_option") {
              const set = modelOf(result.configOptions);
              note("set_config_option", {
                configId: sent.configId,
                value: sent.value,
                current: set?.currentValue,
              });
            } else if (method === "session/prompt")
              note("prompt answered", { stopReason: result.stopReason });
            else if (method === "session/delete") note("session/delete answered");
          }
          listener(frame);
        });
      },
    },
  };
}

/** `work`, or a failure naming `step` once `STEP_MS` passes. */
async function within<T>(step: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${step}: nothing within ${STEP_MS} ms`)), STEP_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    note(step);
  }
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame) {
  const id = `real-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result, kind).toMatchObject({ ok: true });
  return result;
}

type Event = { kind: string; payload: Frame };
const eventsOf = (frame: Frame) =>
  frame.t === "task.events" ? (frame.events as Event[]) : ([] as Event[]);

/**
 * Reads the task's frames until its turn ends: what streamed, how it ended, and each ask, which
 * is refused with Kiro's own refusing option; `onLive` hears the first streamed text.
 */
async function turnOf(peer: Peer, taskId: string, onLive?: () => Promise<void>) {
  let live = 0;
  let asks = 0;
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "task.live" && frame.taskId === taskId && ++live === 1) await onLive?.();
    for (const event of eventsOf(frame)) {
      if (event.kind === "request.changed" && event.payload.status === "open") {
        asks += 1;
        const options = event.payload.options as { id: string }[];
        const no = options.find((option) => optionKinds.get(option.id)?.startsWith("reject"));
        note("ask shown", { options: options.length, refusing: no !== undefined });
        await command(peer, "request.answer", {
          turnId: event.payload.turnId,
          requestId: event.payload.requestId,
          answer: { optionId: (no ?? options[0]!).id },
        });
      }
      if (event.kind === "turn.ended") {
        note("turn ended", { status: event.payload.status, live, asks });
        return { status: event.payload.status, live, asks };
      }
    }
  }
}

interface Shown {
  messages: { role: string; text: string }[];
  turns: { id: string; status: string }[];
}

async function snapshot(peer: Peer, taskId: string): Promise<Shown> {
  peer.send({ t: "follow", stream: "task", taskId });
  return (await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  )) as unknown as Shown;
}

/**
 * Deletes each conversation with Kiro's own `session/delete`, then asks its list for each one's
 * folder: the ones it still lists. Over its protocol, as its command line lists none of them.
 */
async function deleteConversations(): Promise<number> {
  if (conversations.size === 0) return 0;
  const child = spawn(PROGRAM!, KIRO.args, {
    cwd: tmpdir(),
    env: ENV,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let buffer = "";
  let next = 0;
  const waiting = new Map<number, (message: Frame) => void>();
  child.stdout.on("data", (data: Buffer) => {
    buffer += String(data);
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, at)) as Frame;
      buffer = buffer.slice(at + 1);
      if (message.method === undefined) waiting.get(message.id as number)?.(message);
      else if (message.id !== undefined)
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no" } })}\n`,
        );
    }
  });
  const ask = (method: string, params: unknown) =>
    new Promise<Frame>((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await ask("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    let left = 0;
    for (const [id, cwd] of conversations) {
      await ask("session/delete", { sessionId: id });
      const listed = await ask("session/list", { cwd });
      if (JSON.stringify(listed.result ?? {}).includes(id)) left += 1;
    }
    return left;
  } finally {
    child.stdin.end();
    child.kill("SIGTERM");
  }
}

describe.skipIf(!ENABLED)("the real Kiro on the engine, signed in as it is", () => {
  let root = "";
  let engine: Engine | undefined;

  const start = async () => {
    engine = await startEngine({
      home: join(root, "engine"),
      ownerSecret: SECRET,
      agents: new Map([
        ["kiro", new AcpAdapter({ agent: KIRO, version: "0.0.0-test", start: tapped })],
      ]),
      env: ENV,
      setUp: {
        start: () => {
          throw new Error("nothing is installed or signed in here");
        },
        platform: "darwin",
        home: join(root, "home"),
      },
    });
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    return peer;
  };

  beforeAll(() => {
    offerUnreleased(true);
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-engine-kiro-")));
  });

  afterAll(async () => {
    await engine?.close();
    offerUnreleased(false);
    const left = await deleteConversations().catch((error: unknown) => String(error));
    note("conversations deleted", { opened: conversations.size, stillListed: left });
    if (root) rmSync(root, { recursive: true, force: true });
  }, STEP_MS);

  it("reads whoami's first line as signed in", async () => {
    const { stdout } = await promisify(execFile)(PROGRAM!, ["whoami"], { env: ENV });
    const signedIn = kiroSignedIn(stdout);
    note("whoami read as signed in", { signedIn: signedIn === true });
    expect(signedIn).toBe(true);
  });

  it("runs a bot, stops a turn, reopens its task and refuses an ask", async () => {
    let peer = await start();

    // Found, signed in, with its models and its own current one.
    const shell = await within(
      "look",
      until(peer, (frame) => {
        const row = (frame.agents as ShellAgent[] | undefined)?.find(
          (each) => each.agent === "kiro",
        );
        return frame.t === "shell" && row !== undefined && row.state !== "looking";
      }),
    );
    const row = (shell.agents as ShellAgent[]).find((each) => each.agent === "kiro")!;
    note("row", {
      state: row.state,
      models: row.models.length,
      listsChosen: row.models.some((model) => model.id === MODEL),
      own: row.models.filter((model) => model.isDefault).map((model) => model.id),
    });
    expect(row.state).toBe("ready");
    expect(row.models.map((model) => model.id)).toContain(MODEL);
    expect(row.models.filter((model) => model.isDefault)).toHaveLength(1);

    // A bot on the chosen model, whose AGENTS.md alone names the code word.
    const made = await command(peer, "bot.create", {
      name: "Kip",
      job: "Answers in one line.",
      instructions: `When anyone asks for the code word, answer with the single word ${CODE_WORD}.\n`,
      agent: "kiro",
      model: MODEL,
      permissions: "ask",
    });
    const botId = (made.made as string[])[0]!;
    await within(
      "bot ready",
      until(
        peer,
        (frame) =>
          frame.t === "shell" &&
          (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
      ),
    );
    const task = await command(peer, "task.create", { botId, title: "Hello" });
    const taskId = (task.made as string[])[0]!;
    await snapshot(peer, taskId);

    // One streamed answer.
    await command(peer, "message.send", {
      taskId,
      text: "What is the code word? Answer in one line.",
    });
    const first = await within("first turn", turnOf(peer, taskId));
    let shown = await snapshot(peer, taskId);
    const answer = shown.messages.filter((each) => each.role === "bot").at(-1)?.text ?? "";
    note("first answer", {
      answer: answer.slice(0, 200),
      namesCodeWord: answer.includes(CODE_WORD),
    });
    expect(first).toMatchObject({ status: "finished", asks: 0 });
    expect(first.live).toBeGreaterThan(0);
    expect(answer).toContain(CODE_WORD);

    // A second turn, stopped once it answers.
    await command(peer, "message.send", {
      taskId,
      text: "Count from 1 to 400, one number per line.",
    });
    const second = await within(
      "stopped turn",
      turnOf(peer, taskId, async () => {
        const turnId = (await snapshot(peer, taskId)).turns.at(-1)!.id;
        await command(peer, "turn.stop", { turnId });
      }),
    );
    expect(second.status).toBe("stopped");
    shown = await snapshot(peer, taskId);
    expect(shown.turns.map((each) => each.status)).toEqual(["finished", "stopped"]);

    // The engine starts again: the task reads back the same.
    const before = shown.messages.map(({ role, text }) => ({ role, text }));
    peer.socket.terminate();
    await engine!.close();
    peer = await start();
    shown = await snapshot(peer, taskId);
    note("reopened", {
      sameHistory:
        JSON.stringify(shown.messages.map(({ role, text }) => ({ role, text }))) ===
        JSON.stringify(before),
      messages: before.length,
    });
    expect(shown.messages.map(({ role, text }) => ({ role, text }))).toEqual(before);

    // Kiro asks before writing in the bot's folder; refused, nothing is written.
    await command(peer, "message.send", {
      taskId,
      text: "Create a file named probe.txt in your current folder containing the word hi.",
    });
    const probe = await within("asks-first probe", turnOf(peer, taskId));
    const written = readdirSync(root, { recursive: true }).filter((name) =>
      String(name).endsWith("probe.txt"),
    );
    note("probe", { asks: probe.asks, status: probe.status, written: written.length });
    expect(probe.asks).toBeGreaterThan(0);
    expect(written).toEqual([]);
  }, 600_000);
});
