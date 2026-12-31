// A chat longer than a transcript keeps, read back to its first message and down again, through the
// session against a real engine in this process.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AttachmentStore, MAX_HISTORY_ITEMS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { FILE_SENT } from "../src/commands/files.ts";
import { COPY_NOT_LOOKED_FOR } from "../src/commands/retry.ts";
import { createEngineSession, ENGINE_ATTACHMENTS } from "../src/index.ts";
import { engine, until } from "./engine.ts";
import {
  chat,
  COUNT,
  countOf,
  done,
  expectWhole,
  goesOn,
  goesUp,
  longChat,
  NEWEST,
  parts,
  reader,
  readOn,
  shown,
} from "./long-chat.ts";

describe("a chat longer than a transcript keeps", () => {
  it("#5979: reading up reaches the first message and keeps the newest ones", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    await readOn(me, key, "up", () => expectWhole(me, key, ids));

    const { older, newest } = parts(me, key);
    expect(older[0]).toBe(ids[0]);
    expect(newest).toEqual(ids.slice(-NEWEST));
    expect(goesUp(me, key)).toBe(false);
    // Not all of it is held: what is said of a whole chat isn't said of this one.
    expect(chat(me, key)).toMatchObject({ hasMore: true, earlierLimit: true });
  }, 60_000);

  it("#5979: reading down again ends at the newest message, nothing missing and nothing twice", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    await readOn(me, key, "up");
    await readOn(me, key, "down", () => expectWhole(me, key, ids));

    const all = shown(me, key);
    expect(all).toEqual(ids.slice(-all.length));
    expect(all.length).toBeGreaterThan(NEWEST);
    // What was let go above is there to be read again.
    expect(goesUp(me, key)).toBe(true);
  }, 60_000);

  it("#5979: a reader who went back to the end reads up from there", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    await readOn(me, key, "up");
    const before = parts(me, key).newest.length;
    await me.apply({ type: "loadEarlier", key, way: "newest" });
    expectWhole(me, key, ids);
    expect(parts(me, key).newest.length).toBeGreaterThan(before);
  }, 60_000);

  it("#5979: an answer that comes while older messages are read is at the end, once", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    await readOn(me, key, "up");
    const { older } = parts(me, key);

    await me.apply({ type: "sendMessage", key, text: "And now?", mode: "auto", attachmentIds: [] });
    await until(me.client, (state) => state.transcripts[key]!.runs.at(-1)?.state === "completed");
    expect(parts(me, key).older).toEqual(older);
    const now = [...ids, ...shown(me, key).slice(-2)];
    expect(new Set(now).size).toBe(COUNT + 2);

    await readOn(me, key, "down", () => expectWhole(me, key, now));
    expect(shown(me, key).at(-1)).toBe(now.at(-1));
  }, 60_000);

  it("#5979: a reaction to a message that was let go is there once it is read again", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    const other = await reader(address, key);
    await readOn(me, key, "up");
    const messageId = ids.at(-NEWEST - 20)!;
    expect(shown(me, key)).not.toContain(messageId);

    await other.apply({ type: "loadEarlier", key });
    await other.apply({ type: "setReaction", key, messageId, emoji: "👍", remove: false });
    await until(other.client, (state) => state.transcripts[key]!.reactions?.[messageId]);
    expect(shown(me, key)).not.toContain(messageId);

    await readOn(me, key, "down");
    expect(shown(me, key)).toContain(messageId);
    expect(chat(me, key).reactions?.[messageId]).toMatchObject([{ emoji: "👍", mine: true }]);
  }, 60_000);

  it("#5979: a message whose answer was lost goes once, also when it was let go meanwhile", async () => {
    const { ids, ...at } = await longChat();
    const { key } = at;
    const me = await reader(at.address, key);
    const other = await reader(at.address, key);
    await readOn(me, key, "up");

    // The engine takes it, and nothing it says of it reaches this reader.
    me.hold.when = () => true;
    const text = "Water the beds";
    const sending = me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
    const taken = await until(other.client, (state) =>
      state.transcripts[key]!.items.find(
        ({ blocks: [b] }) => b?.kind === "text" && b.text === text,
      ),
    );
    await until(other.client, (state) => state.transcripts[key]!.runs.at(-1)?.endedAt);
    me.hold.when = null;
    const now = await goesOn(at, me, COUNT + 200);
    expect(ids).not.toContain(taken.id);
    expect(now.ids).toContain(taken.id);

    await sending;
    expect(shown(me, key)).not.toContain(taken.id);
    expect(chat(me, key).gapBefore).toBeDefined();
    expect(chat(me, key).outbox).toEqual([]);
    await now.close();
    expect(countOf(at.home, text)).toBe(1);
  }, 60_000);

  it("#5979: a message sent again while its copy is let go isn't sent a second time", async () => {
    const { ids, ...at } = await longChat();
    const { key } = at;
    const me = await reader(at.address, key);
    await readOn(me, key, "up");
    const again = { type: "sendAgain", key, messageId: ids[0]! } as const;
    const { messageId: copy } = await me.apply(again);
    await until(me.client, (state) => state.transcripts[key]!.runs.at(-1)?.endedAt);
    const now = await goesOn(at, me, COUNT + 200);
    expect(shown(me, key)).toContain(ids[0]);
    expect(shown(me, key)).not.toContain(copy);

    expect(await me.apply(again)).toMatchObject({ messageId: copy });
    // Nor does it stand at the foot as if it went once more.
    expect(chat(me, key).outbox).toEqual([]);
    await now.close();
    expect(countOf(at.home, "Note 1")).toBe(2);
  }, 60_000);

  it("#5979: far up, Send again says why it was refused, goes once it may, and then no second time", async () => {
    const { ids, ...at } = await longChat();
    const { key } = at;
    let refuses = true;
    const me = await reader(at.address, key, {
      rewrite: (frame) => {
        if (refuses && frame.kind === "message.send")
          (frame.payload as Record<string, unknown>).replyTo = "no-such-message";
      },
    });
    await readOn(me, key, "up");
    const again = { type: "sendAgain", key, messageId: ids[0]! } as const;
    for (let press = 0; press < 2; press += 1)
      await expect(me.apply(again)).rejects.toThrow("That message is not in this task.");
    // Each id a press goes under is refused for good: this one goes under an id of its own.
    refuses = false;
    const { messageId: copy } = await me.apply(again);
    await until(me.client, (state) => state.transcripts[key]!.runs.at(-1)?.endedAt);
    const now = await goesOn(at, me, COUNT + 300);
    expect(shown(me, key)).not.toContain(copy);
    expect(await me.apply(again)).toEqual({ messageId: copy });
    expect(chat(me, key).outbox).toEqual([]);
    await now.close();
    expect(countOf(at.home, "Note 1")).toBe(2);
  }, 60_000);

  it("#5979: far up, Send again that couldn't look for a copy sends nothing, and the next press goes", async () => {
    const { ids, ...at } = await longChat();
    const { key } = at;
    let refuses = true;
    const me = await reader(at.address, key, {
      rewrite: (frame) => {
        if (refuses && frame.kind === "message.send")
          (frame.payload as Record<string, unknown>).replyTo = "no-such-message";
      },
      // Each page looked through for a copy is too large to send, down to one message.
      reshape: (frame) => {
        const { through, messages } = (frame.value ?? {}) as {
          through?: number;
          messages?: { id: string }[];
        };
        if (!refuses || through === undefined) return;
        delete frame.value;
        Object.assign(frame, { ok: false, reason: "too large", oldest: messages![0]!.id, through });
      },
    });
    await readOn(me, key, "up");
    const again = { type: "sendAgain", key, messageId: ids[0]! } as const;
    await expect(me.apply(again)).rejects.toThrow(COPY_NOT_LOOKED_FOR);
    expect(chat(me, key).outbox).toEqual([]);
    refuses = false;
    const { messageId: copy } = await me.apply(again);
    await until(me.client, () => shown(me, key).includes(copy));
    await at.close();
    expect(countOf(at.home, "Note 1")).toBe(2);
  }, 60_000);

  it("#5979: a file sent with a message that was let go doesn't go a second time with an old draft", async () => {
    const at = await longChat();
    const { key } = at;
    const me = await reader(at.address, key);
    const store = new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS });
    const window = createEngineSession(me.client, { attachments: store });
    await window.apply({ type: "openSession", key });
    const words = "Sow in rows";
    const own = store.add({ fileName: "seeds.txt", mimeType: "text/plain" }, words.length, () =>
      Buffer.from(words).toString("base64"),
    );
    const send = { type: "sendMessage", key, mode: "auto", text: "Then this" } as const;
    const { messageId } = await window.apply({ ...send, attachmentIds: [own.id] });
    const [file] = (
      await until(me.client, () =>
        me.client.record(key)!.messages.find((each) => each.id === messageId),
      )
    ).files;
    for (let n = 0; n < NEWEST; n += 1)
      await me.apply({ ...send, text: `Later ${n}`, attachmentIds: [] });
    await until(me.client, (state) =>
      state.transcripts[key]!.runs.every(({ endedAt }) => endedAt !== null),
    );
    await readOn(me, key, "up");
    expect(shown(me, key)).not.toContain(messageId);

    const { id, name, type, size } = file!;
    const kept = { id, fileName: name, mimeType: type, sizeBytes: size };
    const draft = { ...send, attachmentIds: [id], engineFiles: [kept] };
    await expect(window.apply(draft)).rejects.toThrow(FILE_SENT);
  }, 60_000);

  // Up to twice the usual newest messages stay for what waits; past that the oldest waiting go.
  for (const [waiting, listed] of [
    [NEWEST + 5, NEWEST + 5],
    [2 * NEWEST + 10, 2 * NEWEST],
  ] as const)
    it(`#5979: with ${waiting} messages waiting behind an open question, it and ${listed} of them stay while older ones are read`, async () => {
      const { key, address } = await longChat([
        [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }],
      ]);
      const me = await reader(address, key);
      const say = (text: string) =>
        me.apply({ type: "sendMessage", key, text, mode: "queue", attachmentIds: [] });
      await say("Plant them");
      const asked = await until(
        me.client,
        (state) =>
          state.transcripts[key]!.questions.length === 1 &&
          state.transcripts[key]!.runs.find(({ state }) => state !== "completed"),
      );
      for (let n = 0; n < waiting; n += 1) await say(`Later ${n}`);
      const { outbox } = chat(me, key);
      expect(outbox).toHaveLength(waiting);
      await readOn(me, key, "up", () =>
        expect(chat(me, key).items.length + chat(me, key).outbox.length).toBeLessThanOrEqual(
          MAX_HISTORY_ITEMS,
        ),
      );
      expect(chat(me, key).outbox.map(({ text }) => text)).toEqual(
        outbox.slice(-listed).map(({ text }) => text),
      );
      expect(chat(me, key).questions).toMatchObject([{ status: "pending" }]);
      expect(chat(me, key).runs.map(({ id }) => id)).toContain(asked.id);
      await readOn(me, key, "down");
      expect(chat(me, key).questions).toHaveLength(1);
      expect(chat(me, key).outbox).toHaveLength(waiting);
      expect(me.client.record(key)!.messages.some(({ text }) => text === "Plant them")).toBe(true);
    }, 60_000);

  it("#5979: a reconnect keeps an earlier page even before the chat has let anything go", async () => {
    const at = await longChat();
    const { key } = at;
    const me = await reader(at.address, key);
    await me.apply({ type: "loadEarlier", key });
    expect(chat(me, key).gapBefore).toBeUndefined();
    const read = shown(me, key).slice(0, 20);
    const gone = read.shift()!;
    const { ids } = await goesOn(at, me, COUNT + 200, [gone]);
    await until(me.client, () => !shown(me, key).includes(gone));
    expectWhole(me, key, ids);
    expect(parts(me, key).older).toEqual(expect.arrayContaining(read));
    await readOn(me, key, "down", () => expectWhole(me, key, ids));
  }, 60_000);

  it("#5979: a new newest page after a reconnect leaves the reader where they were, though messages there are gone", async () => {
    const at = await longChat();
    const { key } = at;
    const me = await reader(at.address, key);
    await readOn(me, key, "up");
    const { older } = parts(me, key);
    // The first and the last message of what they read, and one between.
    const gone = [older[0]!, older[70]!, older.at(-1)!];
    const { ids: now } = await goesOn(at, me, COUNT + 200, gone);
    await until(me.client, () => !shown(me, key).some((id) => gone.includes(id)));

    expectWhole(me, key, now);
    const left = older.filter((id) => !gone.includes(id));
    expect(parts(me, key).older).toEqual(expect.arrayContaining(left));
    expect(goesUp(me, key)).toBe(false);
    await readOn(me, key, "down", () => expectWhole(me, key, now));
  }, 60_000);

  it("#5979: a message too large to send leaves its line on the way down too, and is passed", async () => {
    const { ids, ...at } = await longChat();
    await at.close();
    const db = new DatabaseSync(join(at.home, "record.sqlite"));
    const large = ids.at(-NEWEST - 30)!;
    db.prepare("UPDATE messages SET text = ? WHERE id = ?").run("x".repeat(4200 * 1024), large);
    db.close();
    const { address } = await engine([done], { home: at.home });
    const me = await reader(address, at.key);
    await readOn(me, at.key, "up");
    await readOn(me, at.key, "down");
    const all = shown(me, at.key);
    const line = all.indexOf(`too-large-messages:${large}`);
    expect(all.slice(line - 1, line + 2)).toEqual([
      ids.at(-NEWEST - 31),
      `too-large-messages:${large}`,
      ids.at(-NEWEST - 29),
    ]);
    expect(all.filter((id) => ids.includes(id))).toEqual(
      ids.slice(ids.indexOf(all[0]!)).filter((id) => id !== large),
    );
  }, 60_000);

  it("#5979: a reader that doesn't ask for it stops at what a transcript keeps, as before", async () => {
    const { key, ids, address } = await longChat();
    const me = await reader(address, key);
    for (let reads = 0; reads < 5; reads += 1) await me.apply({ type: "loadEarlier", key });
    expect(shown(me, key)).toEqual(ids.slice(-MAX_HISTORY_ITEMS));
    expect(chat(me, key).gapBefore).toBeUndefined();
  }, 60_000);

  for (const [who, options] of [
    ["an app that doesn't read back", { readsBack: false }],
    [
      "an engine from before",
      {
        reshape: (frame: Record<string, unknown>) => {
          if (frame.t === "welcome") delete frame.historyBelow;
        },
      },
    ],
  ] as const) {
    it(`#5979: with ${who} the chat ends at what a transcript keeps, and says so`, async () => {
      const { key, ids, address } = await longChat();
      const me = await reader(address, key, options);
      for (let reads = 0; reads < 5; reads += 1)
        await me.apply({ type: "loadEarlier", key, way: "up" });
      expect(shown(me, key)).toEqual(ids.slice(-MAX_HISTORY_ITEMS));
      expect(chat(me, key)).toMatchObject({ hasMore: true, earlierLimit: true });
      expect(goesUp(me, key)).toBe(false);
      expect(chat(me, key).gapBefore).toBeUndefined();
    }, 60_000);
  }
});
