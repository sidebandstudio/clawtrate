// Whether the engine can tell its own tool's call from the real Claude Code or Codex: one short
// run of one of them, signed in as it already is on this computer, on a scratch engine of its own,
// with that agent's proof switched on for this run only (Claude Code's ticket, Codex's receipt).
// Off by default and in CI, and run by hand only with the owner's leave, for one message.
//
// The bot is asked to call `read_task` once, which reads its own task and changes nothing, and
// to answer in one word. Then only the task's items are read back: each one's kind, status, title,
// and what the engine marked on it. Nothing here reads, keeps or prints a sign-in, an account, a
// saved conversation or a usage figure: the look reads no models, and the notes hold the items'
// fields alone.
//
// Run it with
// `CLAWTRATE_REAL_ENGINE_CALLS=claude CLAWTRATE_REAL_ENGINE_CALLS_MODEL=<model> pnpm exec vitest run packages/engine/test/engine-calls-real.test.ts`
// (or `=codex`); `CLAWTRATE_REAL_ENGINE_CALLS_NOTES=<file>` also writes what each step saw.

import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClaudeAdapter,
  CodexAdapter,
  programOnPath,
  type AgentAdapter,
  type AgentSession,
} from "@clawtrate/agents";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startEngine, type Engine, type ShellAgent } from "../src/index.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** The person's own environment, cut to what a program needs to start as they would start it. */
const ENV: Record<string, string> = Object.fromEntries(
  ["HOME", "USER", "LOGNAME", "PATH", "SHELL"].flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }),
);
ENV.LANG = "en_US.UTF-8";

const AGENT = process.env.CLAWTRATE_REAL_ENGINE_CALLS ?? "";
const MODEL = process.env.CLAWTRATE_REAL_ENGINE_CALLS_MODEL ?? "";
const PROGRAM =
  AGENT === "claude" || AGENT === "codex" ? await programOnPath(AGENT, ENV) : undefined;
const ENABLED =
  (AGENT === "claude" || AGENT === "codex") &&
  process.platform === "darwin" &&
  PROGRAM !== undefined &&
  MODEL !== "";

/** The task's name: the title the engine should give the call. */
const TASK = "Harbour notes";
/** The longest one step waits. */
const STEP_MS = 180_000;

const started = Date.now();
/** One line of the notes, written at once, so a run cut short still says where. */
function note(step: string, data: unknown = {}) {
  const file = process.env.CLAWTRATE_REAL_ENGINE_CALLS_NOTES;
  const line = { at: `${((Date.now() - started) / 1000).toFixed(1)}s`, step, data };
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/** How many prompts went to the program: one at most. */
let prompts = 0;

/**
 * The agent's adapter with its proof on, its looks reading the sign-in only, never the models, and
 * its sessions held to one prompt.
 */
function oneRun(): AgentAdapter {
  const real: AgentAdapter =
    AGENT === "claude"
      ? new ClaudeAdapter({ engineTickets: true })
      : new CodexAdapter({ version: "0.0.0-test", engineReceipts: true });
  return {
    kind: real.kind,
    capabilities: () => real.capabilities(),
    ...(real.look === undefined
      ? {}
      : { look: (input) => real.look!({ ...input, readModels: () => false }) }),
    async openSession(input) {
      const session = await real.openSession(input);
      const held: AgentSession = {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          if (prompts >= 1) throw new Error("this run sends one prompt");
          prompts += 1;
          note("prompt sent");
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
      return held;
    },
  } as AgentAdapter;
}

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

/** An item as the notes keep it: nothing of the call's input or output. */
const shownItem = (item: Frame) => ({
  id: item.id,
  kind: item.kind,
  status: item.status,
  title: item.title,
  engineTool: item.engineTool ?? null,
  engineTitle: item.engineTitle ?? null,
});

/**
 * The task's item changes until its turn ends, as their fields alone; an ask is never answered
 * (the bot runs with full access), so one stops the run.
 */
async function itemsUntilEnd(peer: Peer, taskId: string) {
  const changes: ReturnType<typeof shownItem>[] = [];
  for (;;) {
    const frame = await peer.next();
    if (frame.t !== "task.events" || frame.taskId !== taskId) continue;
    for (const event of frame.events as { kind: string; payload: Frame }[]) {
      if (event.kind === "item.changed") {
        const shown = shownItem({ id: event.payload.itemId, ...event.payload });
        changes.push(shown);
        note("item changed", shown);
      }
      if (event.kind === "request.changed" && event.payload.status === "open")
        throw new Error("the agent asked something: this run answers nothing");
      if (event.kind === "turn.ended") {
        note("turn ended", { status: event.payload.status });
        return { changes, status: event.payload.status as string };
      }
    }
  }
}

describe.skipIf(!ENABLED)(`the real ${AGENT} calling the engine's own tool once`, () => {
  let root = "";
  let engine: Engine | undefined;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-engine-calls-")));
  });

  afterAll(async () => {
    await engine?.close();
    note("prompts sent", { prompts });
    if (root) rmSync(root, { recursive: true, force: true });
  }, STEP_MS);

  it("marks the call the engine answered with read_task and the task's name, and no other", async () => {
    engine = await startEngine({
      home: join(root, "engine"),
      ownerSecret: SECRET,
      agents: new Map([[AGENT, oneRun()]]),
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

    // Found and signed in, by a look that reads no models. Only its state is noted.
    const shell = await within(
      "look",
      until(peer, (frame) => {
        const row = (frame.agents as ShellAgent[] | undefined)?.find(
          (each) => each.agent === AGENT,
        );
        return frame.t === "shell" && row !== undefined && row.state !== "looking";
      }),
    );
    const row = (shell.agents as ShellAgent[]).find((each) => each.agent === AGENT)!;
    note("row", { state: row.state });
    expect(row.state).toBe("ready");

    const made = await command(peer, "bot.create", {
      name: "Tess",
      job: "Reads its own task when asked.",
      agent: AGENT,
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
    const task = await command(peer, "task.create", { botId, title: TASK });
    const taskId = (task.made as string[])[0]!;
    peer.send({ t: "follow", stream: "task", taskId });
    await until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);

    // The one message.
    await command(peer, "message.send", {
      taskId,
      text:
        "Call the clawtrate tool read_task once, with no arguments, to read this task. " +
        "Then answer with the single word Done. Use no other tool.",
    });
    const { changes, status } = await within("the one turn", itemsUntilEnd(peer, taskId));
    expect(status).toBe("finished");
    expect(prompts).toBe(1);

    // What the record keeps of the items, read back.
    peer.send({ t: "unfollow", stream: "task", taskId });
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(
      peer,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    const items = (shown.items as Frame[]).map(shownItem);
    note("items kept", items);
    const marked = items.filter((item) => item.engineTool !== null);
    expect(marked).toEqual([
      expect.objectContaining({
        kind: "tool_call",
        status: "completed",
        engineTool: "read_task",
        engineTitle: TASK,
      }),
    ]);
    const call = marked[0]!;
    const seen = changes.filter((change) => change.id === call.id);
    if (AGENT === "codex") {
      // Codex: plain while it runs, marked once done, in that same change.
      expect(
        seen.filter((change) => change.status === "running" && change.engineTool !== null),
      ).toEqual([]);
    } else {
      // Claude Code: marked while it runs, before its handler answers.
      expect(
        seen.some((change) => change.status === "running" && change.engineTool === "read_task"),
      ).toBe(true);
    }

    // The call's kept input carries no proof.
    const turnId = (shown.turns as Frame[])[0]!.id;
    const id = `item-${++ids}`;
    peer.send({ t: "read", id, kind: "task.item", payload: { taskId, turnId, itemId: call.id } });
    const read = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
    const kept = JSON.stringify(
      ((read.value as Frame | undefined)?.item as Frame | undefined)?.input ?? null,
    );
    note("input keeps no proof", { clean: !kept.includes("clawtrate_ticket") });
    expect(kept).not.toContain("clawtrate_ticket");
  });
});
