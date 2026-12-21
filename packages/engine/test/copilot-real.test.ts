// The real GitHub Copilot on an engine that offers it, signed in as it already is on this computer.
// It has no way to run on a scripted model while signed in, so this is a real run on the person's
// own account: off by default and in CI, and run by hand only with the owner's leave, for one
// message. It keeps nothing of the account: of the protocol only the facts the adapter reads (no
// conversation id, no text of the account's), and of the chosen model only whether Copilot lists
// it at the price the owner agreed to.
//
// It sends one prompt and no more: the program is held to one, and only on the model the person
// who runs it names, at exactly the price they name, as Copilot's own list states it for this
// session. Anything else and nothing is sent. Its looks read the sign-in by loading a conversation that
// can't exist, and never the models, so the only conversation it opens is the bot's.
//
// Through the engine's socket, as the app drives it: Copilot is found signed in; a bot on the agreed
// model answers one message from its folder's `AGENTS.md`, which Copilot reads itself; the engine
// starts again and the task reads back the same history from the engine's record, with nothing
// sent. Copilot offers no command that removes a conversation, so the one the run opened stays in
// its own list; the notes count it.
//
// Run it with
// `CLAWTRATE_REAL_COPILOT=1 CLAWTRATE_REAL_COPILOT_MODEL=<model> CLAWTRATE_REAL_COPILOT_PRICE=<as listed, e.g. 1x> pnpm exec vitest run packages/engine/test/copilot-real.test.ts`;
// `CLAWTRATE_REAL_COPILOT_NOTES=<file>` also writes each step and what the protocol showed there.

import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpAdapter, COPILOT, type AgentAdapter, type ProgramLaunch } from "@clawtrate/agents";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

const PROGRAM = await findAcpProgram(COPILOT, ENV);
/** The model the owner agreed to, and the price Copilot's list must state for it. */
const MODEL = process.env.CLAWTRATE_REAL_COPILOT_MODEL ?? "";
const PRICE = process.env.CLAWTRATE_REAL_COPILOT_PRICE ?? "";
const ENABLED =
  process.env.CLAWTRATE_REAL_COPILOT === "1" &&
  process.platform === "darwin" &&
  PROGRAM !== undefined &&
  MODEL !== "" &&
  PRICE !== "";

/** The word only the bot's `AGENTS.md` names. */
const CODE_WORD = "Marigold";
/** The longest one step waits. */
const STEP_MS = 120_000;

const started = Date.now();
/** One line of the notes, written at once, so a run cut short still says where. */
function note(step: string, data: unknown = {}) {
  const file = process.env.CLAWTRATE_REAL_COPILOT_NOTES;
  const line = { at: `${((Date.now() - started) / 1000).toFixed(1)}s`, step, data };
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/** How many conversations Copilot opened; it offers no command that removes one. */
let opened = 0;
/** How many prompts went to Copilot: one at most. */
let prompts = 0;
/** Whether this session's list states the chosen model at its agreed price: none read yet. */
let agreed: boolean | undefined;
/** Each permission option's kind, by its id. */
const optionKinds = new Map<string, string>();

const modelOf = (options: unknown) =>
  ((options ?? []) as Frame[]).find(
    (option) => option.category === "model" || option.id === "model",
  );

/** Whether `options` list the chosen model at exactly its agreed price. */
function atAgreedPrice(options: unknown): boolean {
  const listed = ((modelOf(options)?.options ?? []) as Frame[]).find(
    (option) => option.value === MODEL,
  );
  const price = (listed?._meta as Frame | undefined)?.copilotUsage;
  return typeof price === "string" && price.trim() === PRICE;
}

/** Whether `options` drop the chosen model, or state another price for it than the agreed one. */
function otherPrice(options: unknown): boolean {
  const listed = ((modelOf(options)?.options ?? []) as Frame[]).find(
    (option) => option.value === MODEL,
  );
  if (listed === undefined) return true;
  const price = (listed._meta as Frame | undefined)?.copilotUsage;
  return price !== undefined && (typeof price !== "string" || price.trim() !== PRICE);
}

/**
 * The program as the adapter starts it, what the adapter reads of its frames noted on the way. A
 * prompt goes only on the agreed model at its agreed price, and only once.
 */
function tapped(launch: ProgramLaunch) {
  const process = spawnCodex(launch);
  const asked = new Map<unknown, { method: string; params: Frame }>();
  const transport = process.transport;
  return {
    stop: () => process.stop(),
    transport: {
      onExit: transport.onExit.bind(transport),
      send(frame: unknown) {
        const sent = frame as Frame;
        if (sent.method === "session/prompt") {
          if (agreed !== true) throw new Error("the model is not listed at the agreed price");
          if (prompts >= 1) throw new Error("this run sends one prompt");
          prompts += 1;
          note("prompt sent");
        }
        if (typeof sent.method === "string" && sent.id !== undefined)
          asked.set(sent.id, { method: sent.method, params: (sent.params ?? {}) as Frame });
        transport.send(frame);
      },
      onFrame(listener: (frame: unknown) => void) {
        return transport.onFrame((frame) => {
          const got = frame as Frame;
          const params = (got.params ?? {}) as Frame;
          if (got.method === "session/update") {
            const update = (params.update ?? {}) as Frame;
            if (update.sessionUpdate === "config_option_update") {
              // A later list that names another price, or drops the model, stops the run.
              if (modelOf(update.configOptions) !== undefined)
                agreed = agreed === true && !otherPrice(update.configOptions);
              note("config_option_update", { agreed });
            }
            if (update.sessionUpdate === "tool_call")
              note("tool call", { kind: update.kind, status: update.status });
          } else if (typeof got.method === "string" && got.id !== undefined) {
            if (got.method === "session/request_permission") {
              const options = (params.options ?? []) as Frame[];
              for (const option of options)
                optionKinds.set(String(option.optionId), String(option.kind));
              note("permission asked", { kinds: options.map((option) => option.kind) });
            } else note("request from Copilot", { method: got.method });
          } else if (got.id !== undefined && asked.has(got.id)) {
            const { method, params: sent } = asked.get(got.id)!;
            asked.delete(got.id);
            const result = (got.result ?? {}) as Frame;
            if (got.error !== undefined)
              note("error answer", {
                method,
                code: (got.error as Frame).code,
                message: String((got.error as Frame).message ?? "").slice(0, 200),
              });
            else if (method === "initialize")
              note("initialize", {
                version: (result.agentInfo as Frame | undefined)?.version ?? "none",
              });
            else if (method === "session/new") {
              opened += 1;
              agreed = atAgreedPrice(result.configOptions);
              note(method, {
                cwdInScratch: String(sent.cwd).includes("clawtrate-engine-copilot-"),
                current: modelOf(result.configOptions)?.currentValue,
                chosenAtAgreedPrice: agreed,
              });
            } else if (method === "session/set_config_option")
              note("set_config_option", {
                configId: sent.configId,
                value: sent.value,
                current: modelOf(result.configOptions)?.currentValue,
              });
            else if (method === "session/prompt")
              note("prompt answered", { stopReason: result.stopReason });
          }
          listener(frame);
        });
      },
    },
  };
}

/**
 * Copilot's adapter, its looks reading only the sign-in: by loading a conversation that can't
 * exist, which opens none. Models are never read, so no look opens a conversation of its own.
 */
function signInOnly(): AgentAdapter {
  const real = new AcpAdapter({ agent: COPILOT, version: "0.0.0-test", start: tapped });
  return {
    kind: real.kind,
    capabilities: () => real.capabilities(),
    look: (input) => real.look({ ...input, readModels: () => false }),
    openSession: (input) => real.openSession(input),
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
 * is refused with Copilot's own refusing option; `onLive` hears the first streamed text.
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

describe.skipIf(!ENABLED)("the real GitHub Copilot on the engine, signed in as it is", () => {
  let root = "";
  let engine: Engine | undefined;

  const start = async () => {
    engine = await startEngine({
      home: join(root, "engine"),
      ownerSecret: SECRET,
      agents: new Map([["copilot", signInOnly()]]),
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
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-engine-copilot-")));
  });

  afterAll(async () => {
    await engine?.close();
    offerUnreleased(false);
    note("conversations left in Copilot's own list", { opened, prompts });
    if (root) rmSync(root, { recursive: true, force: true });
  }, STEP_MS);

  it("answers one message on the agreed model, and its task reads back the same", async () => {
    let peer = await start();

    // Found and signed in, by a look that opens no conversation.
    const shell = await within(
      "look",
      until(peer, (frame) => {
        const row = (frame.agents as ShellAgent[] | undefined)?.find(
          (each) => each.agent === "copilot",
        );
        return frame.t === "shell" && row !== undefined && row.state !== "looking";
      }),
    );
    const row = (shell.agents as ShellAgent[]).find((each) => each.agent === "copilot")!;
    note("row", { state: row.state });
    expect(row.state).toBe("ready");
    expect(opened).toBe(0);

    // A bot on the agreed model, whose AGENTS.md alone names the code word.
    const made = await command(peer, "bot.create", {
      name: "Cora",
      job: "Answers in one line.",
      instructions: `When anyone asks for the code word, answer with the single word ${CODE_WORD}.\n`,
      agent: "copilot",
      model: MODEL,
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
    // Titled, so the engine asks no agent to name it.
    const task = await command(peer, "task.create", { botId, title: "Hello" });
    const taskId = (task.made as string[])[0]!;
    await snapshot(peer, taskId);

    // The one message, and its answer.
    await command(peer, "message.send", {
      taskId,
      text: "What is the code word? Answer in one line.",
    });
    const first = await within("the one turn", turnOf(peer, taskId));
    let shown = await snapshot(peer, taskId);
    const answer = shown.messages.filter((each) => each.role === "bot").at(-1)?.text ?? "";
    note("answer", {
      status: first.status,
      answer: answer.slice(0, 200),
      namesCodeWord: answer.includes(CODE_WORD),
    });
    expect(first).toMatchObject({ status: "finished", asks: 0 });
    expect(answer).toContain(CODE_WORD);
    expect({ opened, prompts }).toEqual({ opened: 1, prompts: 1 });

    // The engine starts again: the task reads back the same from its record, and nothing is sent.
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
    expect({ opened, prompts }).toEqual({ opened: 1, prompts: 1 });
  }, 600_000);
});
