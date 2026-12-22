// A correction replaces what a bot remembered (#3736): on an engine whose bots run on the scripted
// agent, each turn playing the script its message picks, the bot saves an item and then replaces
// it with its `replace_memory` tool. Each check holds what each session was opened with to what
// the engine says it gives, the item to its scope, and Undo to what the item reads now.
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import type { MemoryChange, MemoryEntry, TurnContext } from "../src/wire/frames.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const THURSDAY = "The piano tuner comes Thursday morning.";
const FRIDAY = "The piano tuner comes Friday at 2 PM.";

const SCOPES = { "for you": "bot", "about me": "personal", here: "task" } as const;

/** The script a message picks: "remember for you: …", "correct about me: … => …", else a line. */
function scriptFor(text: string): ScriptStep[] {
  const said: ScriptStep = { type: "say", pieces: ["Noted."] };
  const saved = /^remember (for you|about me|here): (.+)$/.exec(text);
  if (saved) {
    const scope = SCOPES[saved[1] as keyof typeof SCOPES];
    return [
      { type: "tool", id: "remember", tool: "remember", input: { scope, text: saved[2] } },
      said,
    ];
  }
  const corrected = /^correct (for you|about me|here): (.+) => (.+)$/.exec(text);
  if (corrected) {
    const scope = SCOPES[corrected[1] as keyof typeof SCOPES];
    const input = { scope, item: corrected[2], text: corrected[3] };
    return [{ type: "tool", id: "replace", tool: "replace_memory", input }, said];
  }
  return [said];
}

/** An engine whose agents play `scriptFor`, keeping what each session was opened with. */
async function setUp() {
  const home = join(tempDir("memory-replace-"), "home");
  const opened: string[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opened.push(input.instructions);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(scriptFor(turn.text));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const agents = new Map<string, AgentAdapter>([
    ["codex", adapter],
    ["claude", adapter],
  ]);
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents,
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => engine.close());
  return { home, opened, peer: await owner(engine.port) };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function ask(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `f-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(
    peer,
    (each) => each.id === id && (each.t === "result" || each.t === "answer"),
  );
  if (frame.ok !== true) return { refused: frame.reason as string };
  return (t === "command" ? frame : frame.value) as Frame;
}

async function bot(peer: Peer, name: string) {
  peer.send({ t: "follow", stream: "shell" });
  const made = (await ask(peer, "command", "bot.create", { name, job: "Plans.", agent: "codex" }))
    .made as string[];
  const botId = made[0]!;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  return botId;
}

async function task(peer: Peer, botId: string, title: string) {
  return ((await ask(peer, "command", "task.create", { botId, title })).made as string[])[0]!;
}

/** Sends `text` in the task and waits for its turn to end: the turn's id and its items' events. */
async function turn(peer: Peer, taskId: string, text: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  await ask(peer, "command", "message.send", { taskId, text });
  const items: Frame[] = [];
  for (;;) {
    const frame = await until(peer, (each) => each.t === "task.events");
    for (const event of frame.events as { kind: string; payload: Frame }[]) {
      if (event.kind === "item.changed") items.push(event.payload);
      if (event.kind === "turn.ended") return { turnId: event.payload.turnId as string, items };
    }
  }
}

/**
 * What the turn sending `text` in the task was given: what the sessions it opened were opened with,
 * together, or, when it opened none, what the session it went on in was opened with. A session is
 * kept while what a new one would be given is the same, so each test's last session is the task's.
 */
async function given(e: Awaited<ReturnType<typeof setUp>>, taskId: string, text: string) {
  const before = e.opened.length;
  const done = await turn(e.peer, taskId, text);
  const opened = e.opened.length > before ? e.opened.slice(before) : e.opened.slice(-1);
  return { ...done, text: opened.join("\n") };
}

/** The work item of a turn's `replace_memory` call: what its receipt names the change by. */
const rowOf = (done: { items: Frame[] }) =>
  done.items.findLast((item) => item.engineTool === "replace_memory")?.itemId as string;

const memory = async (peer: Peer, botId: string) =>
  ((await ask(peer, "read", "bot.memory", { botId })) as { items: MemoryEntry[] }).items;

describe("a correction in a conversation", () => {
  it("#3736: replaces the item in its scope: a new task of the same bot gets the new value, another bot never sees a bot-only change, and a bot with the profile off gets neither", async () => {
    const e = await setUp();
    const ada = await bot(e.peer, "Ada");
    const bo = await bot(e.peer, "Bo");
    const cy = await bot(e.peer, "Cy");
    await ask(e.peer, "command", "bot.update", { botId: cy, usesProfile: false });
    const plan = await task(e.peer, ada, "Plan");

    await turn(e.peer, plan, `remember for you: ${THURSDAY}`);
    await turn(e.peer, plan, `remember about me: I live in Lisbon.`);
    const fixed = await turn(e.peer, plan, `correct for you: ${THURSDAY} => ${FRIDAY}`);
    // Its last change is the call's end.
    expect(fixed.items.findLast((item) => item.engineTool === "replace_memory")).toMatchObject({
      status: "completed",
      engineTitle: FRIDAY,
    });
    await turn(e.peer, plan, "correct about me: I live in Lisbon. => I live in Porto.");
    // One item each, in its own scope: the old ones are no longer listed.
    expect((await memory(e.peer, ada)).map(({ scope, text }) => `${scope}: ${text}`)).toEqual([
      "personal: I live in Porto.",
      `bot: ${FRIDAY}`,
    ]);

    // The same task reopened, and a new task of the same bot.
    for (const where of [plan, await task(e.peer, ada, "Next week")]) {
      const { text } = await given(e, where, "When does the piano tuner come?");
      expect(text).toContain(FRIDAY);
      expect(text).toContain("I live in Porto.");
      expect(text).not.toContain(THURSDAY);
      expect(text).not.toContain("Lisbon");
    }
    // Another bot that uses the profile gets the profile's change alone.
    const other = await given(e, await task(e.peer, bo, "Ask"), "When does the piano tuner come?");
    expect(other.text).toContain("I live in Porto.");
    expect(other.text).not.toContain("The piano tuner comes");
    expect(other.text).not.toContain("Lisbon");
    // A bot with the profile off gets neither.
    const off = await given(e, await task(e.peer, cy, "Ask"), "When does the piano tuner come?");
    for (const neither of ["Porto", "Lisbon", "The piano tuner comes"])
      expect(off.text).not.toContain(neither);
  });

  it("#3736: what the engine says the next turn gets is what it was sent, the correction in it and the old value not", async () => {
    const e = await setUp();
    const ada = await bot(e.peer, "Ada");
    const plan = await task(e.peer, ada, "Plan");
    await turn(e.peer, plan, `remember here: ${THURSDAY}`);
    const fixed = await turn(e.peer, plan, `correct here: ${THURSDAY} => ${FRIDAY}`);
    const change = (await ask(e.peer, "read", "bot.memory.change", {
      botId: ada,
      turnId: fixed.turnId,
      itemId: rowOf(fixed),
      text: FRIDAY,
    })) as unknown as MemoryChange;
    expect(change).toMatchObject({
      scope: "task",
      taskId: plan,
      was: { text: THURSDAY, source: { by: "bot", botId: ada, taskId: plan } },
      text: FRIDAY,
      source: { by: "bot", botId: ada, taskId: plan, turnId: fixed.turnId },
      state: "done",
      current: FRIDAY,
      reaches: true,
    });
    const preview = (await ask(e.peer, "read", "task.context", {
      botId: ada,
      taskId: plan,
    })) as unknown as TurnContext;
    const { text } = await given(e, plan, "When is it due?");
    expect(text).toBe(preview.parts.map((part) => part.text).join(""));
    expect(preview.parts.find((part) => part.scope === "task")?.text).toContain(FRIDAY);
    expect(text).not.toContain(THURSDAY);
  });

  it("#3736: Undo puts the old value back for the next turn, and is refused after a newer edit, which it names", async () => {
    const e = await setUp();
    const ada = await bot(e.peer, "Ada");
    const plan = await task(e.peer, ada, "Plan");
    await turn(e.peer, plan, `remember for you: ${THURSDAY}`);
    const first = await turn(e.peer, plan, `correct for you: ${THURSDAY} => ${FRIDAY}`);
    const undo = (done: { turnId: string; items: Frame[] }) =>
      ask(e.peer, "call", "bot.memory.revert", {
        botId: ada,
        turnId: done.turnId,
        itemId: rowOf(done),
        text: FRIDAY,
      });

    expect(await undo(first)).toEqual({});
    const back = await given(e, plan, "When is it due?");
    expect(back.text).toContain(THURSDAY);
    expect(back.text).not.toContain(FRIDAY);
    expect(await undo(first)).toEqual({ refused: "That memory is already back." });

    // Corrected again; then a newer edit from another device, before Undo.
    const second = await turn(e.peer, plan, `correct for you: ${THURSDAY} => ${FRIDAY}`);
    const item = (await memory(e.peer, ada)).find((each) => each.text === FRIDAY)!;
    const LATER = "The piano tuner comes Friday at 3 PM.";
    expect(
      await ask(e.peer, "call", "bot.memory.item", { botId: ada, id: item.id, text: LATER }),
    ).toEqual({});
    expect(await undo(second)).toEqual({
      refused: `That memory changed since: it now says “${LATER}”, so nothing was put back.`,
    });
    const change = (await ask(e.peer, "read", "bot.memory.change", {
      botId: ada,
      turnId: second.turnId,
      itemId: rowOf(second),
      text: FRIDAY,
    })) as unknown as MemoryChange;
    expect(change).toMatchObject({
      was: { text: THURSDAY },
      text: FRIDAY,
      state: "changed",
      current: LATER,
    });
    const after = await given(e, plan, "When is it due?");
    expect(after.text).toContain(LATER);
    expect(after.text).not.toContain(THURSDAY);
  });

  it("#3736: a bot's replacement of an item changed since it was given it changes nothing, and the bot is told what it reads now", async () => {
    const e = await setUp();
    const ada = await bot(e.peer, "Ada");
    const plan = await task(e.peer, ada, "Plan");
    await turn(e.peer, plan, `remember for you: ${THURSDAY}`);
    const item = (await memory(e.peer, ada)).find((each) => each.text === THURSDAY)!;
    const SATURDAY = "The piano tuner comes Saturday at 9 AM.";
    await ask(e.peer, "call", "bot.memory.item", { botId: ada, id: item.id, text: SATURDAY });

    const stale = await turn(e.peer, plan, `correct for you: ${THURSDAY} => ${FRIDAY}`);
    const call = stale.items.findLast((each) => each.engineTool === "replace_memory");
    expect(call).toMatchObject({ status: "failed" });
    expect(call?.engineTitle).toBeUndefined();
    expect(JSON.stringify(call?.detail)).toContain(`it now says “${SATURDAY}”`);
    expect((await memory(e.peer, ada)).map((each) => each.text)).toEqual([SATURDAY]);
  });
});
