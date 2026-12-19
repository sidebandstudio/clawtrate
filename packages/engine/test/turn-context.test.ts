// `task.context`: what a bot gets when its next turn starts, built by the code a turn builds it
// with. Each check runs a real turn on the scripted agent and holds the preview to what it got.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { TURN_MEMORY_MAX_BYTES, TURN_PROFILE_MAX_BYTES } from "../src/bots/index.ts";
import { botEffectHandlers, createBotResolver } from "../src/bots/work.ts";
import { startEngine } from "../src/index.ts";
import type { TurnContext } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];

async function setUp() {
  const home = join(tempDir("turn-context-"), "home");
  const agent = new ScriptedAgent({ turns: [say("Noted.")] });
  const agents = new Map<string, AgentAdapter>([["codex", agent]]);
  const clock = manualClock();
  const engine = await startEngine({ home, ownerSecret: SECRET, agents, env: {}, clock });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  return { home, agent, peer, ...(await botAndTask(peer, "Ada")) };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  if (result.ok !== true) throw new Error(JSON.stringify(result));
  return result;
}

async function read(peer: Peer, payload: Frame): Promise<TurnContext | { refused: unknown }> {
  const id = `r-${++ids}`;
  peer.send({ t: "read", id, kind: "task.context", payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  return answer.ok === true ? (answer.value as TurnContext) : { refused: answer.reason };
}

async function botAndTask(peer: Peer, name: string) {
  peer.send({ t: "follow", stream: "shell" });
  const { made } = await command(peer, "bot.create", { name, job: "Plans.", agent: "codex" });
  const botId = (made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  return { botId, taskId: (task.made as string[])[0] as string };
}

async function turn(peer: Peer, taskId: string, text: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  await command(peer, "message.send", { taskId, text });
  await until(
    peer,
    (frame) =>
      frame.t === "task.events" &&
      (frame.events as { kind: string }[]).some((event) => event.kind === "turn.ended"),
  );
}

const textOf = (context: TurnContext) => context.parts.map((part) => part.text).join("");

describe("previewing a task's next turn", () => {
  it("#3561: is exactly what the next turn's session opens with and its note, each memory scope labelled", async () => {
    const { home, agent, peer, botId, taskId } = await setUp();
    const folder = join(home, "bots", botId);
    mkdirSync(join(home, "profile"), { recursive: true });
    writeFileSync(join(home, "profile", "USER.md"), "- Accepted an internship.\n");
    writeFileSync(join(folder, "USER.md"), "- Prefers mornings.\n");
    writeFileSync(join(folder, "MEMORY.md"), "- Keeps a weekly plan.\n");
    mkdirSync(join(folder, "memory", "tasks"), { recursive: true });
    writeFileSync(join(folder, "memory", "tasks", `${taskId}.md`), "- Draft the cover letter.\n");

    const context = (await read(peer, { botId, taskId })) as TurnContext;
    expect(agent.opened).toEqual([]);
    expect(context.parts.map(({ kind, scope }) => (scope ? `${kind}:${scope}` : kind))).toEqual([
      "job",
      "frame",
      "memory:personal",
      "memory:bot",
      "memory:bot",
      "memory:task",
      "frame",
      "situation",
    ]);
    expect(context.parts.find((part) => part.scope === "task")?.text).toContain(
      "Draft the cover letter.",
    );
    // Codex loads the bot's AGENTS.md itself: it is named, not in the text.
    expect(context.loads).toEqual([{ name: "AGENTS.md", size: expect.any(Number) }]);
    expect(context.skills).toBeNull();

    await turn(peer, taskId, "What's next?");
    expect(agent.opened[0]?.instructions).toBe(textOf(context));
    expect(agent.started[0]?.context).toBe(context.note);
  });

  it("#3561: of the main task when none is named, says what the size limit left out", async () => {
    const { home, agent, peer, botId, taskId } = await setUp();
    // The profile takes at most its share, whatever is left of the limit.
    mkdirSync(join(home, "profile"), { recursive: true });
    writeFileSync(join(home, "profile", "USER.md"), `- ${"p".repeat(TURN_PROFILE_MAX_BYTES)}\n`);
    writeFileSync(
      join(home, "bots", botId, "MEMORY.md"),
      `- ${"a".repeat(TURN_MEMORY_MAX_BYTES)}\n`,
    );

    const context = (await read(peer, { botId })) as TurnContext;
    expect(context.taskId).not.toBe(taskId);
    const profile = context.parts.find((part) => part.scope === "personal");
    expect(profile).toMatchObject({ cut: true });
    expect(/p{100,}/.exec(profile!.text)![0].length).toBeLessThan(TURN_PROFILE_MAX_BYTES);
    expect(context.parts.find((part) => part.file === "MEMORY.md")).toMatchObject({ cut: true });
    expect(context.parts.find((part) => part.kind === "left-out")?.text).toBe(
      "[Left out to fit: the rest of the person's profile; the rest of MEMORY.md.]\n\n",
    );

    // An untitled task takes its first message as its title, which no preview can know.
    await command(peer, "task.rename", { taskId: context.taskId, title: "Main" });
    const named = (await read(peer, { botId })) as TurnContext;
    await turn(peer, context.taskId, "Hello");
    expect(agent.opened[0]?.instructions).toBe(textOf(named));
  });

  it("#3561: records nothing: the memory it reads is not taken in, as a turn's start takes it", async () => {
    const botsRoot = tempDir("turn-context-bots-");
    const record = testRecord(recordPath());
    const worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
    onTestFinished(() => worker.stop());
    const bot = { name: "Ada", job: "Plans.", agent: "codex" };
    const made = record.commit({ id: "c-1", kind: "bot.create", payload: bot, at: 1 });
    await worker.drain();
    const id = String(made.receipt.made[0]);
    writeFileSync(join(botsRoot, id, "MEMORY.md"), "- Keeps a weekly plan.\n");
    const resolver = createBotResolver({ record, botsRoot, rules: "" });
    const kept = () => record.memoryRows().kept(`bot/${id}/MEMORY.md`).size;
    const seen = await resolver.preview(id, "task-1");
    expect(seen?.instructions).toContain("Keeps a weekly plan.");
    expect(kept()).toBe(0);
    await resolver(id, "task-1");
    expect(kept()).toBe(1);
  });

  it("#3561: is refused for a task of another bot and for a bad read", async () => {
    const { peer, taskId } = await setUp();
    const other = await botAndTask(peer, "Grace");
    expect(await read(peer, { botId: other.botId, taskId })).toEqual({ refused: "No such task." });
    expect(await read(peer, { botId: 7 })).toEqual({ refused: "Bad read." });
  });
});
