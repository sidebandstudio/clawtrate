// Earlier messages the engine finds too large to send in one answer, read in smaller pages
// through the session, against a real engine in this process.
import type { SQLInputValue } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import type { TranscriptItem } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { EngineRefusal } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";
import { team } from "./team.ts";

const KIB = 1024;

/** A run that only answers, with `kib` KiB of words. */
const answers = (kib = 0): readonly ScriptStep[] => [
  { type: "say", pieces: [`Done.${"x".repeat(kib * KIB)}`] },
];
/** A run that takes ten steps, `kib` KiB of output in all, then answers. */
const works = (kib: number, said = 0): readonly ScriptStep[] => [
  ...Array.from({ length: 10 }, (_, i): ScriptStep => {
    const detail = "y".repeat((kib * KIB) / 10);
    return {
      type: "work",
      id: `step-${i}`,
      kind: "command",
      title: "ls",
      detail,
      status: "completed",
    };
  }),
  ...answers(said),
];
const times = (count: number, turn: readonly ScriptStep[]) =>
  Array.from({ length: count }, () => turn);

/**
 * A chat whose runs are done: its key, its engine and the id of each of its messages, in order. Each
 * run ends before the next message goes, so every message stands right above its answer. The ids are
 * those the device that wrote it was sent as each came, which reads no earlier page.
 */
async function chat(turns: (readonly ScriptStep[])[]) {
  const { address } = await engine(turns);
  const writer = await peer(address);
  const botId = await bot(writer);
  const { key } = await writer.apply({ type: "createTask", botId, text: "Note 1", label: null });
  for (let n = 1; n <= turns.length; n += 1) {
    const text = `Note ${n}`;
    if (n > 1)
      await writer.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    await until(writer.client, (state) => {
      const runs = state.transcripts[key]?.runs ?? [];
      return runs.length === n && runs.at(-1)!.state === "completed";
    });
  }
  const ids = shown(writer, key);
  expect(ids).toHaveLength(2 * turns.length);
  return { key, address, ids };
}

/** A device that opens the chat fresh, with its newest page. */
async function reader(
  address: string,
  key: string,
  options: Parameters<typeof peer>[1] = {},
): Promise<Peer> {
  const me = await peer(address, options);
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  return me;
}

const shown = (me: Peer, key: string) => me.client.record(key)!.messages.map(({ id }) => id);
/** How many messages each read of an earlier page asked for. */
const asked = (me: Peer) =>
  me.sockets
    .flatMap(({ sent }) => sent)
    .filter((frame) => frame.kind === "task.history")
    .map((frame) => (frame.payload as { limit: number }).limit);

const MESSAGES = "This part of the chat is too large to show here.";
const STEPS = "The steps of this run are too large to show here.";
const wordsOf = (items: readonly TranscriptItem[]) =>
  items.map(({ blocks: [block] }) => (block?.kind === "text" ? block.text : ""));
/** The first message of each run the engine sent without its steps. */
const steplessRuns = (me: Peer, key: string) =>
  me.client
    .record(key)!
    .turns.filter((turn) => turn.stepsLeftOut)
    .map((turn) => turn.messageId);

/** Reads the page before for as long as one comes, as a reader who goes on scrolling up does. */
async function readAll(me: Peer, key: string) {
  for (let last; last !== me.client.record(key);) {
    last = me.client.record(key);
    await me.apply({ type: "loadEarlier", key });
  }
}

describe("an earlier page too large to send", () => {
  it.each([
    ["steps", works(5000), 10],
    ["steps and reply together", works(4050, 100), 10],
    ["reply", answers(4200), 0],
    ["reply in JSON", [{ type: "say", pieces: ['"\n'.repeat(1400 * KIB)] }] as const, 0],
  ])(
    "#5913: opening a chat keeps an older run whose %s are too large for history",
    async (_, run, steps) => {
      const { key, address, ids } = await chat([run, answers()]);
      const me = await reader(address, key);
      await readAll(me, key);
      expect(shown(me, key)).toEqual(ids);
      expect(steplessRuns(me, key)).toEqual([]);
      expect(me.client.record(key)!.items).toHaveLength(steps);
    },
  );

  it("#5905: long replies come in smaller pages, each message once and in order", async () => {
    const { key, address, ids } = await chat([...times(50, answers(84)), ...times(50, answers())]);
    const me = await reader(address, key);
    expect(shown(me, key)).toEqual(ids.slice(100));

    await me.apply({ type: "loadEarlier", key });
    expect(shown(me, key)).toEqual(ids.slice(50));
    const transcript = me.client.state.transcripts[key]!;
    expect(transcript.hasMore).toBe(true);
    const newest = transcript.items.at(-1);

    await me.apply({ type: "loadEarlier", key });
    expect(shown(me, key)).toEqual(ids);
    expect(me.client.state.transcripts[key]).toMatchObject({ hasMore: false });
    // What was shown before stays the same row, so the reader's place holds.
    expect(me.client.state.transcripts[key]!.items.at(-1)).toBe(newest);
    expect(asked(me)).toEqual([100, 50]);
  }, 60_000);

  it("#5905: runs with many large steps come with every step, and a size that fit is kept for the next page", async () => {
    const { key, address, ids } = await chat([
      ...times(25, answers()),
      ...times(25, works(200)),
      ...times(50, answers()),
    ]);
    const me = await reader(address, key);
    // An earlier engine refuses the first two reads instead of shortening the page itself.
    const read = vi
      .spyOn(me.client, "read")
      .mockRejectedValueOnce(new EngineRefusal("too large"))
      .mockRejectedValueOnce(new EngineRefusal("too large"));
    for (const from of [75, 50, 0]) {
      await me.apply({ type: "loadEarlier", key });
      expect(shown(me, key)).toEqual(ids.slice(from));
    }
    // Refused twice, then never again: the size that fit goes on, and grows once pages fit.
    expect(read.mock.calls.map(([, payload]) => payload.limit)).toEqual([100, 50, 25, 25, 50]);

    const { turns, items } = me.client.record(key)!;
    expect(new Set(turns.map(({ id }) => id)).size).toBe(turns.length);
    expect(turns).toHaveLength(100);
    // Each step once, and all ten of every run that took any.
    expect(new Set(items.map(({ turnId, id }) => `${turnId} ${id}`)).size).toBe(items.length);
    expect(items).toHaveLength(250);
  }, 60_000);

  it("#5905: a quoted message far up is reached page by page", async () => {
    const { key, address, ids } = await chat([...times(50, answers(170)), ...times(50, answers())]);
    const me = await reader(address, key);
    const quoted = ids[1]!;
    // As a jump to a quote does: the page before is read until the message is there.
    for (let first; first !== shown(me, key)[0] && !shown(me, key).includes(quoted);) {
      first = shown(me, key)[0];
      await me.apply({ type: "loadEarlier", key });
    }
    expect(shown(me, key)).toEqual(ids);
  }, 60_000);

  it("#5905: a run too large with its steps keeps its words and says so, and what is above it is read", async () => {
    const { key, address, ids } = await chat([
      ...times(9, answers()),
      works(5000),
      ...times(50, answers()),
    ]);
    const me = await reader(address, key);
    await me.apply({ type: "loadEarlier", key });
    // The run's own message and its answer, both, and never the runs before it without their steps.
    expect(shown(me, key)).toEqual(ids.slice(18));
    const items = me.client.state.transcripts[key]!.items;
    expect(wordsOf(items.slice(0, 3))).toEqual([STEPS, "Note 10", "Done."]);
    expect(steplessRuns(me, key)).toEqual([ids[18]]);
    // What its steps gave back isn't known, so nothing says that it gave nothing.
    expect(me.client.state.transcripts[key]!.runs[0]).toMatchObject({ gaveBack: true });
    expect(me.client.state.transcripts[key]).toMatchObject({ hasMore: true });
    expect(me.client.state.transcripts[key]!.earlierLimit).toBeUndefined();

    await readAll(me, key);
    expect(shown(me, key)).toEqual(ids);
    const all = me.client.state.transcripts[key]!;
    expect(all.items.map(({ id }) => id).filter((id) => !ids.includes(id))).toHaveLength(1);
    expect(wordsOf(all.items.slice(17, 21))).toEqual(["Done.", STEPS, "Note 10", "Done."]);
  }, 60_000);

  it("#5905: a message too large by itself gives its place to a line, and what is above it is read", async () => {
    const { key, address, ids } = await chat([
      ...times(9, answers()),
      answers(4200),
      ...times(50, answers()),
    ]);
    const me = await reader(address, key);
    await readAll(me, key);
    // Every message but that one, whose place has the line.
    expect(shown(me, key)).toEqual([...ids.slice(0, 19), ...ids.slice(20)]);
    const { items } = me.client.state.transcripts[key]!;
    expect(wordsOf(items.slice(18, 21))).toEqual(["Note 10", MESSAGES, "Note 11"]);
    // Find uses the system marker even once the engine has reached the start of the chat.
    expect(items[19]).toMatchObject({ role: "system", id: `too-large-messages:${ids[19]}` });
    expect(me.client.state.transcripts[key]!.hasMore).toBe(false);
    expect(me.client.state.transcripts[key]!.earlierLimit).toBeUndefined();
    expect(wordsOf(items).filter((words) => words === MESSAGES || words === STEPS)).toHaveLength(1);
  }, 60_000);

  it("#5905: with an engine that only says too large the chat says it ends there, and isn't asked again", async () => {
    const { key, address, ids } = await chat([
      ...times(9, answers()),
      works(5000),
      ...times(50, answers()),
    ]);
    const me = await reader(address, key, {
      // It names no message, and reads no wish to leave the steps out.
      reshape: (frame) => void delete frame.oldest,
      rewrite: (frame) => {
        if (frame.kind === "task.history") delete (frame.payload as { steps?: boolean }).steps;
      },
    });
    await readAll(me, key);
    expect(shown(me, key)).toEqual(ids.slice(20));
    const transcript = me.client.state.transcripts[key]!;
    // The one line both apps have for it, by `earlierLimit`, and no other.
    expect(wordsOf(transcript.items.slice(0, 1))).toEqual(["Note 11"]);
    expect(transcript).toMatchObject({ hasMore: true, earlierLimit: true });
    const before = asked(me).length;
    await me.apply({ type: "loadEarlier", key });
    expect(asked(me)).toHaveLength(before);
    expect(me.client.state.transcripts[key]).toBe(transcript);
  }, 60_000);

  it("#5905: a Member reads on past the owner's own lines beside a message too large", async () => {
    let ids: string[] = [];
    const { key, sam, owner } = await team(true, "member", (db, botId) => {
      const [first, reply] = db.prepare("SELECT * FROM messages ORDER BY ordinal").all();
      ids = [String(first!.id), String(reply!.id)];
      const add = (id: string, more: Record<string, string>) => {
        const ordinal = Number(reply!.ordinal) + ids.length;
        const all = { ...first, turn_id: null, command_id: null, text: id, ...more, id, ordinal };
        const names = Object.keys(all);
        const marks = names.map(() => "?").join(", ");
        db.prepare(`INSERT INTO messages (${names.join(", ")}) VALUES (${marks})`).run(
          ...Object.values(all as Record<string, SQLInputValue>),
        );
        ids.push(id);
      };
      const said = { people: ["Kit"], changes: [{ what: "instructions" }], since: 1, at: 1 };
      const line = JSON.stringify({ kind: "bot-changed", botId, ...said });
      const large = "x".repeat(4200 * KIB);
      add("line-above", { role: "system", line_json: line });
      add("large", { text: large });
      add("line-below", { role: "system", line_json: line });
      for (let n = 1; n <= 100; n += 1) add(`note-${n}`, {});
    });
    for (const me of [sam, owner]) {
      await me.apply({ type: "openSession", key });
      await until(me.client, (state) => state.transcripts[key]?.status === "ready");
      expect(shown(me, key)).toEqual(ids.slice(5));
      await readAll(me, key);
    }
    const lines = ["line-above", "large", "line-below"];
    expect(shown(sam, key)).toEqual(ids.filter((id) => !lines.includes(id)));
    expect(shown(owner, key)).toEqual(ids.filter((id) => id !== "large"));
    const words = wordsOf(sam.client.state.transcripts[key]!.items);
    expect(words.slice(0, 4)).toEqual(["Go", "Done.", MESSAGES, "note-1"]);
    expect(sam.client.state.transcripts[key]).toMatchObject({ hasMore: false });
  }, 60_000);
});
