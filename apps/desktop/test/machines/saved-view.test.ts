// What the app keeps of a machine's last view: bounded, sealed, read back only for the pairing and
// engine that wrote it, and gone with the pairing. A made-up sealing stands in for secure storage.
import {
  emptyActivity,
  GATEWAY_CUT_NOTE,
  textBlockCut,
  initialState,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { withSaved } from "../../src/host/machines.ts";
import {
  chatItems,
  pairingId,
  recentWindow,
  SAVED_TASK_GUARD,
  SAVED_WINDOW_BYTES,
  savedTranscript,
  SAVED_VERSION,
  savedViews,
  visibleItems,
  type Pairing,
} from "../../src/host/saved-view.ts";

// Refuse the whole removal before it can delete either the sidebar or the selected chat.
const refused = vi.hoisted(() => ({ rm: new Set<string>(), lstat: "" }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    async rm(...args: Parameters<typeof fs.rm>) {
      if (refused.rm.has(String(args[0])))
        throw Object.assign(new Error("Held"), { code: "EBUSY" });
      return fs.rm(...args);
    },
    async lstat(...args: Parameters<typeof fs.lstat>) {
      if (args[0] === refused.lstat) throw Object.assign(new Error("Denied"), { code: "EACCES" });
      return fs.lstat(...args);
    },
  };
});
afterEach(() => {
  refused.rm.clear();
  refused.lstat = "";
});

/** A stand-in for the system's secure storage: what it seals isn't the text. Counts its opens. */
const testBox = (available = true) => {
  const box = {
    opened: 0,
    /** The next seal fails, as a full disk would. */
    failNext: false,
    available: async () => available,
    encrypt: async (text: string) => {
      if (box.failNext) {
        box.failNext = false;
        throw new Error("The disk is full.");
      }
      return Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a);
    },
    decrypt: async (data: Uint8Array) => {
      box.opened += 1;
      return Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8");
    },
  };
  return box satisfies SecretBox;
};
const pauseSeal = (box: ReturnType<typeof testBox>) => {
  const sealing = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const encrypt = box.encrypt;
  box.encrypt = async (value) => {
    sealing.resolve();
    await resume.promise;
    return encrypt(value);
  };
  return { sealing: sealing.promise, resume: resume.resolve };
};
const unsealed = (path: string) =>
  JSON.parse(Buffer.from(readFileSync(path).map((byte) => byte ^ 0x5a)).toString("utf8")) as Record<
    string,
    unknown
  >;

const PAIRING: Pairing = { kind: "machine", device: "device-1" };
const ENGINE = "engine-1";

const text = (id: string, role: TranscriptItem["role"], words: string): TranscriptItem => ({
  id,
  role,
  timestamp: 1_700_000_000_000,
  blocks: [{ kind: "text", text: words }],
  model: null,
});
/** `turns` exchanges: a question and its answer each, `size` characters of answer. */
const turns = (count: number, size = 10) =>
  Array.from({ length: count }, (_, at) => [
    text(`u${at}`, "user", `Question ${at}`),
    text(`a${at}`, "assistant", `${at}`.padEnd(size, "x")),
  ]).flat();
const chat = (key: string, items: TranscriptItem[], status: Transcript["status"] = "ready") =>
  ({ ...savedTranscript(key, []), items, status }) as Transcript;

const bot: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: "https://example.com/otto.png",
  theme: "Keeps the studio",
  model: "codex/default",
  isDefault: false,
};
const task = (key: string): Task => ({
  key,
  botId: "otto",
  sessionId: "s",
  title: `Task ${key}`,
  preview: "The latest words",
  updatedAt: 1_700_000_000_000,
  status: "running",
  unread: true,
  waitingFor: "approval",
});

/** The machine's live state: connected to `engine`, its bot list read, with these chats open. */
function live(
  transcripts: Record<string, Transcript>,
  keys = Object.keys(transcripts),
  engine = ENGINE,
): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId: engine,
      gatewayUrl: "ws://127.0.0.1:4100/ws",
    },
    discovery: {
      ...initialState.discovery,
      botsRead: { gatewayId: engine, target: 1, connectedAt: 1 },
    },
    bots: [bot],
    tasksByBot: { otto: keys.map(task) },
    transcripts,
  };
}

const folder = (dir: string, pairing = PAIRING) => join(dir, pairingId(pairing));
const files = (dir: string, pairing = PAIRING) =>
  existsSync(folder(dir, pairing)) ? readdirSync(folder(dir, pairing)).sort() : [];

describe("a chat's kept window", () => {
  it("F-104 keeps the latest 10 user turns with their replies", () => {
    const kept = recentWindow(visibleItems(chat("t", turns(14))));
    expect(kept.map((item) => item.id)).toEqual(
      turns(14)
        .slice(8)
        .map((item) => item.id),
    );
  });

  it("F-104 keeps whole turns within 1 MiB, the oldest left out", () => {
    const kept = recentWindow(visibleItems(chat("t", turns(10, 300_000))));
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(SAVED_WINDOW_BYTES);
    expect(kept.map((item) => item.id)).toEqual(["u7", "a7", "u8", "a8", "u9", "a9"]);
    expect(kept.every((item) => item.blocks.every((block) => block.clipped === undefined))).toBe(
      true,
    );
  });

  it("F-104 marks an excerpt of a last answer too large alone, never a silent cut", () => {
    const kept = recentWindow(visibleItems(chat("t", turns(1, 3_000_000))));
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(SAVED_WINDOW_BYTES);
    const answer = kept.find((item) => item.id === "a0")!.blocks[0]!;
    expect(answer.clipped).toBe(true);
    expect(answer.text.endsWith(GATEWAY_CUT_NOTE)).toBe(true);
    expect(kept.find((item) => item.id === "u0")!.blocks[0]).toEqual({
      kind: "text",
      text: "Question 0",
    });
  });

  it("F-104 ends on a long chat of the bot's messages alone, leaving out the oldest whole", () => {
    const many = Array.from({ length: 30_000 }, (_, at) =>
      text(`a${at}`, "assistant", `Reply ${at} `.padEnd(60, "x")),
    );
    const started = performance.now();
    const kept = recentWindow(visibleItems(chat("t", many)));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThanOrEqual(SAVED_WINDOW_BYTES);
    expect(kept.at(-1)!.id).toBe("a29999");
    expect(kept.every((item) => item.blocks.every((block) => block.clipped === undefined))).toBe(
      true,
    );
    // One turn of many large replies: the oldest go whole, the question first of all.
    const turn = [
      text("u0", "user", "Tell me everything"),
      ...Array.from({ length: 20 }, (_, at) => text(`a${at}`, "assistant", "y".repeat(100_000))),
    ];
    const window = recentWindow(visibleItems(chat("t", turn)));
    expect(Buffer.byteLength(JSON.stringify(window))).toBeLessThanOrEqual(SAVED_WINDOW_BYTES);
    expect(window.at(-1)!.id).toBe("a19");
    expect(window.every((item) => item.blocks[0]!.clipped === undefined)).toBe(true);
  });

  it("F-104 grows while open within 4,194,304 code units, else keeps the recent window", () => {
    const items = visibleItems(chat("t", turns(30, 1_000)));
    expect(chatItems(items, "u5")[0]!.id).toBe("u5");
    expect(chatItems(items, "u5")).toHaveLength(50);
    // History read by scrolling up starts before where it began: never written.
    expect(chatItems(items, "missing")[0]!.id).toBe("u20");
    const large = visibleItems(chat("t", turns(30, 200_000)));
    expect(JSON.stringify(large.slice(10)).length).toBeGreaterThan(SAVED_TASK_GUARD);
    expect(chatItems(large, "u5")).toEqual(recentWindow(large));
  });

  it("F-104 keeps completed words only", () => {
    const items: TranscriptItem[] = [
      {
        ...text("u0", "user", "Here is the photo"),
        attachments: [{ name: "photo.png", mimeType: "image/png", bytes: 10 } as never],
      },
      {
        id: "a0",
        role: "assistant",
        timestamp: 1,
        model: "codex/default",
        runId: "run-done",
        messageId: "m-1",
        pictures: [{ id: "p" } as never],
        blocks: [
          { kind: "reasoning", text: "hidden reasoning" },
          { kind: "tool-call", callId: "c", name: "exec", args: '{"cmd":"ls"}' } as never,
          { kind: "text", text: "It is ready.", messageId: "m-1" },
        ],
      },
      { ...text("s0", "system", "A gateway line"), gatewayEvent: true },
      { ...text("a1", "assistant", "Half a sentence"), runId: "run-live" },
    ];
    const transcript = {
      ...chat("t", items),
      runs: [
        { id: "run-done", state: "completed" },
        { id: "run-live", state: "running" },
      ] as never,
    };
    expect(visibleItems(transcript)).toEqual([
      {
        id: "u0",
        role: "user",
        timestamp: 1_700_000_000_000,
        blocks: [{ kind: "text", text: "Here is the photo" }],
      },
      {
        id: "a0",
        role: "assistant",
        timestamp: 1,
        blocks: [{ kind: "text", text: "It is ready." }],
      },
    ]);
  });
});

describe("the saved views on disk", () => {
  it("F-104 writes versioned sealed records at once, the sidebar and each open chat", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }, ["a", "b"]), "a");
    await views.flush();
    const names = files(dir);
    expect(names).toHaveLength(2);
    expect(names.some((name) => name.endsWith(".next"))).toBe(false);
    const sidebar = unsealed(join(folder(dir), "sidebar"));
    expect(sidebar).toMatchObject({
      v: SAVED_VERSION,
      kind: "sidebar",
      engine: ENGINE,
      selected: "a",
    });
    // No status, unread mark, waiting, preview, session or picture from elsewhere.
    expect((sidebar.tasksByBot as Record<string, unknown[]>).otto![0]).toEqual({
      key: "a",
      botId: "otto",
      sessionId: null,
      title: "Task a",
      preview: null,
      updatedAt: 1_700_000_000_000,
      status: "idle",
      unread: false,
    });
    expect((sidebar.bots as Bot[])[0]!.avatarUrl).toBeNull();
    const record = readFileSync(
      join(
        folder(dir),
        names.find((name) => name !== "sidebar")!,
      ),
    );
    expect(record.includes(Buffer.from("Question 1"))).toBe(false);
  });

  it("F-104 keeps where the reader was, an older place with its chat, else the window's start", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const at = (item: string, offset = -40) => new Map([["a", { item, offset }]]);
    views.keep(PAIRING, live({ a: chat("a", turns(14)) }), "a", at("a10"));
    await views.flush();
    let view = await savedViews(dir, testBox()).load(PAIRING);
    expect(view!.place).toEqual({ item: "a10", offset: -40 });
    // Read up past the window: the place, older, is kept with what follows it.
    views.keep(PAIRING, live({ a: chat("a", turns(14)) }), "a", at("u1"));
    await views.flush();
    view = await savedViews(dir, testBox()).load(PAIRING);
    expect(view!.chat!.items[0]!.id).toBe("u1");
    expect(view!.place).toEqual({ item: "u1", offset: -40 });
    // At the end: no place.
    views.keep(PAIRING, live({ a: chat("a", turns(14)) }), "a", new Map([["a", null]]));
    await views.flush();
    expect((await savedViews(dir, testBox()).load(PAIRING))!.place).toBeNull();
    // A place too far back for the guard: the window's start.
    const large = savedViews(tempDir("views-"), testBox(), { writeMs: 5 });
    const big = live({ a: chat("a", turns(30, 200_000)) });
    large.keep(PAIRING, big, "a", at("u0"));
    await large.flush();
    view = await large.load(PAIRING);
    expect(view!.place).toEqual({ item: view!.chat!.items[0]!.id, offset: 0 });
    expect(view!.chat!.items[0]!.id).not.toBe("u0");
  });

  it("F-104 never keeps older pages read and scrolled past, only back to a place stopped at", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const all = turns(30);
    // The first page, then twenty turns before it read by scrolling up and back to the end.
    views.keep(PAIRING, live({ a: chat("a", all.slice(40)) }), "a", new Map([["a", null]]));
    await views.flush();
    views.keep(PAIRING, live({ a: chat("a", all) }), "a", new Map([["a", null]]));
    await views.flush();
    expect((await savedViews(dir, testBox()).load(PAIRING))!.chat!.items[0]!.id).toBe("u20");
  });

  it("F-104 holds a place on a message that isn't kept by the nearest kept one above it", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const tool: TranscriptItem = {
      id: "t0",
      role: "assistant",
      timestamp: 1,
      model: null,
      blocks: [{ kind: "tool-call", callId: "c", name: "exec", args: "{}" } as never],
    };
    const items = [...turns(1), tool, ...turns(2).slice(2)];
    views.keep(
      PAIRING,
      live({ a: chat("a", items) }),
      "a",
      new Map([["a", { item: "t0", offset: -30 }]]),
    );
    await views.flush();
    const view = (await savedViews(dir, testBox()).load(PAIRING))!;
    expect(view.chat!.items.map((item) => item.id)).toEqual(["u0", "a0", "u1", "a1"]);
    expect(view.place).toEqual({ item: "a0", offset: 0 });
  });

  it("F-104 never keeps a bot's message in the person's place as theirs", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const items: TranscriptItem[] = [
      { ...text("b0", "user", "Otto here: the gallery is ready."), sender: "bot" },
      { ...text("c0", "user", "Daily check-in: anything new?"), sender: "check-in" },
      text("a0", "assistant", "Noted."),
      text("u0", "user", "Thanks, send it over."),
    ];
    views.keep(PAIRING, live({ a: chat("a", items) }), "a");
    await views.flush();
    const kept = (await savedViews(dir, testBox()).load(PAIRING))!.chat!.items;
    expect(kept.map((item) => [item.id, item.role])).toEqual([
      ["a0", "assistant"],
      ["u0", "user"],
    ]);
  });

  it("F-104 keeps the mark of a text the state cut to its bound", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const long: TranscriptItem = {
      id: "a0",
      role: "assistant",
      timestamp: 1,
      model: null,
      blocks: [
        { kind: "reasoning", text: "hidden" },
        { kind: "text", text: "x".repeat(16_384) },
      ],
      cut: ["blocks[1].text"],
    };
    expect(visibleItems(chat("a", [long]))[0]!.cut).toEqual(["blocks[0].text"]);
    views.keep(PAIRING, live({ a: chat("a", [text("u0", "user", "Tell me"), long]) }), "a");
    await views.flush();
    const kept = (await savedViews(dir, testBox()).load(PAIRING))!.chat!.items[1]!;
    expect(kept.cut).toEqual(["blocks[0].text"]);
    expect(textBlockCut(kept, 0)).toBe(true);
  });

  it("F-104 moves a chat's start only once it was written", async () => {
    const dir = tempDir("views-");
    const box = testBox();
    const views = savedViews(dir, box, { writeMs: 5 });
    const at = (item: string | null) =>
      new Map([["a", item === null ? null : { item, offset: 0 }]]);
    views.keep(PAIRING, live({ a: chat("a", turns(14)) }), "a", at(null));
    await views.flush();
    // Read up to u1, but that write fails: back at the end, the window begins where it did.
    box.failNext = true;
    views.keep(PAIRING, live({ a: chat("a", turns(14)) }), "a", at("u1"));
    await views.flush();
    views.keep(PAIRING, live({ a: chat("a", turns(15)) }), "a", at(null));
    await views.flush();
    const view = await savedViews(dir, testBox()).load(PAIRING);
    expect(view!.chat!.items[0]!.id).toBe("u4");
  });

  it("F-104 keeps the open task's row within the sidebar's bounds", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    const keys = Array.from({ length: 150 }, (_, at) => `t${at}`);
    views.keep(PAIRING, live({ t140: chat("t140", turns(2)) }, keys), "t140");
    await views.flush();
    const view = (await savedViews(dir, testBox()).load(PAIRING))!;
    expect(view.tasksByBot.otto).toHaveLength(100);
    expect(view.tasksByBot.otto!.some((row) => row.key === "t140")).toBe(true);
    expect(view.chat!.sessionKey).toBe("t140");
  });

  it("F-104 keeps a chat opened again, unchanged, as the last to go", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5, totalBytes: 250_000 });
    const keys = ["a", "b", "c"];
    const named = new Map<string, string>();
    const name = (key: string) => {
      const found = files(dir).find((each) => each !== "sidebar" && !named.has(each))!;
      named.set(found, key);
      return found;
    };
    for (const [at, key] of ["a", "b"].entries()) {
      views.keep(PAIRING, live({ [key]: chat(key, turns(1, 100_000)) }, keys), key);
      await views.flush();
      utimesSync(join(folder(dir), name(key)), 1_000 + at, 1_000 + at);
    }
    // a opened again, as it was: touched, not written.
    views.keep(PAIRING, live({ a: chat("a", turns(1, 100_000)) }, keys), "a", new Map(), "a");
    await views.flush();
    views.keep(PAIRING, live({ c: chat("c", turns(1, 100_000)) }, keys), "c");
    await views.flush();
    name("c");
    const left = files(dir)
      .filter((each) => each !== "sidebar")
      .map((each) => named.get(each));
    expect(left.sort()).toEqual(["a", "c"]);
  });

  it("F-104 writes a chat again when its task comes back as it was", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    // Archived: no longer listed, its chat goes. Restored and opened as it was: kept again.
    views.keep(PAIRING, live({}, []), null);
    await views.flush();
    expect(files(dir)).toEqual(["sidebar"]);
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    expect(files(dir)).toHaveLength(2);
    expect((await savedViews(dir, testBox()).load(PAIRING))!.chat!.sessionKey).toBe("a");
  });

  it("F-150 says when the disk wouldn't let a pairing's records go", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    // Windows holds the working directory open. On POSIX, deny removal from its parent.
    const cwd = process.cwd();
    if (process.platform === "win32") process.chdir(folder(dir));
    else chmodSync(dir, 0o500);
    try {
      await expect(views.forget(PAIRING)).rejects.toThrow();
    } finally {
      if (process.platform === "win32") process.chdir(cwd);
      else chmodSync(dir, 0o700);
    }
    // Nothing of it is read again here, and the queue goes on.
    expect(await views.load(PAIRING)).toBeNull();
    await expect(views.clear(PAIRING)).resolves.toBeUndefined();
  });

  it("#654: a forgotten chat the disk held stays hidden when the app reopens", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    const before = files(dir);
    expect(before).toHaveLength(2);

    refused.rm.add(folder(dir));
    await expect(savedViews(dir, null).forget(PAIRING)).rejects.toMatchObject({ code: "EBUSY" });
    expect(files(dir)).toEqual(before);
    const box = testBox();
    expect(await savedViews(dir, box).load(PAIRING)).toBeNull();
    expect(box.opened).toBe(0);
    expect(readFileSync(join(dir, pairingId(PAIRING) + ".discard"))).toHaveLength(0);

    // A different pairing is still usable and gives the forgotten files another chance to go.
    const other: Pairing = { kind: "computer", device: PAIRING.device };
    refused.rm.clear();
    const next = savedViews(dir, box);
    next.keep(other, live({}), null);
    await next.flush();
    expect(readdirSync(dir)).toEqual([pairingId(other)]);
    expect(await next.load(other)).not.toBeNull();
  });

  it("#654: a replacement sidebar cannot bring back a chat left behind by a failed clear", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    refused.rm.add(folder(dir));
    await expect(views.clear(PAIRING)).rejects.toMatchObject({ code: "EBUSY" });
    expect(files(dir)).toHaveLength(2);
    const fresh = savedViews(dir, testBox());
    expect(await fresh.load(PAIRING)).toBeNull();

    // A new engine answers while the old files are still held.
    fresh.keep(PAIRING, live({}, ["a"], "engine-2"), "a");
    await fresh.flush();
    expect(unsealed(join(folder(dir), "sidebar")).engine).toBe(ENGINE);
    expect(await savedViews(dir, testBox()).load(PAIRING)).toBeNull();

    // Even when the same task and engine return, their old chat cannot accompany a new list.
    refused.rm.clear();
    fresh.keep(PAIRING, live({}, ["a"]), "a");
    await fresh.flush();
    expect(readdirSync(dir)).toEqual([pairingId(PAIRING)]);
    expect(files(dir)).toEqual(["sidebar"]);
    expect(await savedViews(dir, testBox()).load(PAIRING)).toMatchObject({
      selected: "a",
      chat: null,
    });
  });

  it("#654: a held chat from another engine stays hidden if its engine returns", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    // A sidebar and chat left by different engines. Neither the chat nor its folder can go.
    views.keep(PAIRING, live({}, ["a"], "engine-2"), "a");
    await views.flush();
    refused.rm.add(
      join(
        folder(dir),
        files(dir).find((name) => name.startsWith("t-"))!,
      ),
    );
    refused.rm.add(folder(dir));
    expect(await savedViews(dir, testBox()).load(PAIRING)).toBeNull();

    const fresh = savedViews(dir, testBox());
    fresh.keep(PAIRING, live({}, ["a"]), "a");
    await fresh.flush();
    const box = testBox();
    expect(await savedViews(dir, box).load(PAIRING)).toBeNull();
    expect(box.opened).toBe(0);
  });

  it("#654: an unreadable discard marker blocks both opening and replacing a saved chat", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    refused.lstat = join(dir, pairingId(PAIRING) + ".discard");
    const box = testBox();
    const fresh = savedViews(dir, box);
    expect(await fresh.load(PAIRING)).toBeNull();
    expect(box.opened).toBe(0);
    fresh.keep(PAIRING, live({}), null);
    await fresh.flush();
    refused.lstat = "";
    expect((await fresh.load(PAIRING))?.chat?.sessionKey).toBe("a");
  });

  it("#654: a linked pairing folder cannot expose a chat or lead cleanup outside the cache", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    const outside = join(tempDir("elsewhere-"), "copy");
    renameSync(folder(dir), outside);
    symlinkSync(outside, folder(dir), process.platform === "win32" ? "junction" : "dir");
    const before = readdirSync(outside).map((name) => readFileSync(join(outside, name)));
    const fresh = savedViews(dir, testBox(), { totalBytes: 0 });
    expect(await fresh.load(PAIRING)).toBeNull();
    await expect(fresh.clear(PAIRING)).rejects.toThrow();
    fresh.keep(PAIRING, live({}), null);
    await fresh.flush();
    expect(readdirSync(outside).map((name) => readFileSync(join(outside, name)))).toEqual(before);
  });

  it("#654: a chat still opening when its pairing is forgotten is never returned", async () => {
    const dir = tempDir("views-");
    const box = testBox();
    const views = savedViews(dir, box);
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();

    const opening = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const decrypt = box.decrypt;
    box.decrypt = async (bytes) => {
      const value = await decrypt(bytes);
      if (box.opened === 2) {
        opening.resolve();
        await resume.promise;
      }
      return value;
    };
    const reading = views.load(PAIRING);
    await opening.promise;
    await views.forget(PAIRING);
    resume.resolve();
    expect(await reading).toBeNull();
    expect(files(dir)).toEqual([]);
  });

  it("#654: a seal finishing after clear cannot suppress the next save of the same chat", async () => {
    const dir = tempDir("views-");
    const box = testBox();
    const { sealing, resume } = pauseSeal(box);
    const views = savedViews(dir, box);
    const state = live({ a: chat("a", turns(2)) });
    views.keep(PAIRING, state, "a");
    const writing = views.flush();
    await sealing;
    const clearing = views.clear(PAIRING);
    views.keep(PAIRING, state, "a");
    resume();
    await Promise.all([writing, clearing, views.flush()]);
    expect((await savedViews(dir, testBox()).load(PAIRING))?.chat?.sessionKey).toBe("a");
  });

  it("#654: clear hides the old view even while another write delays its removal", async () => {
    const dir = tempDir("views-");
    const box = testBox();
    const views = savedViews(dir, box);
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();

    const { sealing, resume } = pauseSeal(box);
    views.keep({ kind: "computer", device: "other" }, live({}), null);
    const writing = views.flush();
    await sealing;
    const clearing = views.clear(PAIRING);
    try {
      expect(await views.load(PAIRING)).toBeNull();
    } finally {
      resume();
      await Promise.all([writing, clearing]);
    }
  });

  it("#654: file names hide the pairing and task, and a chat copied from another profile stays hidden", async () => {
    const mine = tempDir("views-");
    const other = tempDir("views-");
    const pairing: Pairing = { kind: "computer", device: "device:example" };
    const key = "task:example/1";
    for (const dir of [mine, other]) {
      const views = savedViews(dir, testBox());
      views.keep(pairing, live({ [key]: chat(key, turns(1)) }), key);
      await views.flush();
    }
    const names = files(mine, pairing);
    const name = names.find((each) => each !== "sidebar")!;
    expect(readdirSync(mine)).toEqual([expect.stringMatching(/^[a-f0-9]{32}$/)]);
    expect(name).toMatch(/^t-[a-f0-9]{32}$/);
    for (const file of names) {
      const bytes = readFileSync(join(folder(mine, pairing), file));
      for (const value of [pairing.device, key, bot.name, "Question 0"])
        expect(bytes.includes(value)).toBe(false);
    }
    // Same engine, task and pairing. Only the profile differs.
    writeFileSync(
      join(folder(mine, pairing), name),
      readFileSync(join(folder(other, pairing), name)),
    );
    expect(await savedViews(mine, testBox()).load(pairing)).toMatchObject({
      selected: key,
      chat: null,
    });
    expect(files(mine, pairing)).toEqual(["sidebar"]);
  });

  it("#654: losing secure storage never opens an existing view or saves a plain replacement", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox());
    views.keep(PAIRING, live({ a: chat("a", turns(1)) }), "a");
    await views.flush();
    const records = () => files(dir).map((name) => readFileSync(join(folder(dir), name)));
    const before = records();
    expect(before).toHaveLength(2);

    const box = testBox(false);
    const unavailable = savedViews(dir, box);
    expect(await unavailable.load(PAIRING)).toBeNull();
    expect(box.opened).toBe(0);
    unavailable.keep(PAIRING, live({ b: chat("b", turns(2)) }), "b");
    await unavailable.flush();
    expect(records()).toEqual(before);

    // Forget still removes the sealed files without asking for the lost key.
    await unavailable.forget(PAIRING);
    expect(existsSync(folder(dir))).toBe(false);
    expect(await savedViews(dir, testBox()).load(PAIRING)).toBeNull();
  });

  it("F-104 reads only the sidebar and the chat it had open at launch", async () => {
    const dir = tempDir("views-");
    const box = testBox();
    const views = savedViews(dir, box, { writeMs: 5 });
    const many = Object.fromEntries(["a", "b", "c", "d"].map((key) => [key, chat(key, turns(3))]));
    views.keep(PAIRING, live(many), "c");
    await views.flush();
    expect(files(dir)).toHaveLength(5);
    box.opened = 0;
    const view = await savedViews(dir, box).load(PAIRING);
    expect(box.opened).toBe(2);
    expect(view).toMatchObject({ engineId: ENGINE, selected: "c", url: "ws://127.0.0.1:4100/ws" });
    expect(view!.chat!.sessionKey).toBe("c");
    expect(view!.chat!.items.map((item) => item.id)).toEqual(turns(3).map((item) => item.id));
  });

  it("F-104 evicts the coldest chats first past the total bound", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5, totalBytes: 250_000 });
    const made: string[] = [];
    for (const [at, key] of ["a", "b", "c"].entries()) {
      const before = files(dir);
      views.keep(PAIRING, live({ [key]: chat(key, turns(1, 100_000)) }, ["a", "b", "c"]), key);
      await views.flush();
      const name = files(dir).find((each) => each !== "sidebar" && !before.includes(each));
      if (name === undefined) continue;
      made.push(name);
      // Each used longer ago than the next.
      utimesSync(join(folder(dir), name), 1_000 + at, 1_000 + at);
    }
    // a, b and c at 100 KB each pass the bound: the coldest, a, went when c was written.
    expect(made).toHaveLength(3);
    expect(files(dir)).toEqual([made[1], made[2], "sidebar"].sort());
    const view = await savedViews(dir, testBox()).load(PAIRING);
    expect(view!.chat!.sessionKey).toBe("c");
  });

  it("F-150 writes nothing without secure storage", async () => {
    for (const box of [null, testBox(false)]) {
      const dir = tempDir("views-");
      const views = savedViews(dir, box, { writeMs: 5 });
      views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
      await views.flush();
      expect(readdirSync(dir)).toEqual([]);
      expect(await views.load(PAIRING)).toBeNull();
    }
  });

  it("F-150 refuses and removes corrupt records, another version's, profile's or pairing's", async () => {
    const write = async (dir: string, pairing = PAIRING) => {
      const views = savedViews(dir, testBox(), { writeMs: 5 });
      views.keep(pairing, live({ a: chat("a", turns(2)) }), "a");
      await views.flush();
    };
    // Corrupt.
    const corrupt = tempDir("views-");
    await write(corrupt);
    writeFileSync(join(folder(corrupt), "sidebar"), "not a record");
    expect(await savedViews(corrupt, testBox()).load(PAIRING)).toBeNull();
    expect(existsSync(folder(corrupt))).toBe(false);
    // A task row that doesn't read: the sidebar is refused and gone.
    const row = tempDir("views-");
    await write(row);
    writeFileSync(
      join(folder(row), "sidebar"),
      Buffer.from(
        JSON.stringify({
          ...unsealed(join(folder(row), "sidebar")),
          tasksByBot: { otto: [{ key: "a", botId: "otto", updatedAt: 1 }] },
        }),
        "utf8",
      ).map((byte) => byte ^ 0x5a),
    );
    expect(await savedViews(row, testBox()).load(PAIRING)).toBeNull();
    expect(existsSync(folder(row))).toBe(false);
    // Another version.
    const later = tempDir("views-");
    await write(later);
    const record = unsealed(join(folder(later), "sidebar"));
    const reseal = (path: string, value: unknown) =>
      writeFileSync(
        path,
        Buffer.from(JSON.stringify(value), "utf8").map((byte) => byte ^ 0x5a),
      );
    reseal(join(folder(later), "sidebar"), { ...record, v: SAVED_VERSION + 1 });
    expect(await savedViews(later, testBox()).load(PAIRING)).toBeNull();
    // One from before bots' rows in the person's place were told apart: refused, and gone.
    const before = tempDir("views-");
    await write(before);
    reseal(join(folder(before), "sidebar"), {
      ...unsealed(join(folder(before), "sidebar")),
      v: 1,
    });
    expect(await savedViews(before, testBox()).load(PAIRING)).toBeNull();
    expect(existsSync(folder(before))).toBe(false);
    // Another pairing's record, put where this pairing's would be.
    const other: Pairing = { kind: "machine", device: "device-2" };
    const swapped = tempDir("views-");
    await write(swapped, other);
    await write(swapped);
    reseal(join(folder(swapped), "sidebar"), unsealed(join(folder(swapped, other), "sidebar")));
    expect(await savedViews(swapped, testBox()).load(PAIRING)).toBeNull();
    // A computer paired by a code with the same session id is another pairing.
    expect(
      await savedViews(swapped, testBox()).load({ kind: "computer", device: "device-2" }),
    ).toBeNull();
    // Another profile's folder: copied in, it isn't this profile's.
    const mine = tempDir("views-");
    const theirs = tempDir("views-");
    await write(theirs);
    await write(mine);
    reseal(join(folder(mine), "sidebar"), unsealed(join(folder(theirs), "sidebar")));
    expect(await savedViews(mine, testBox()).load(PAIRING)).toBeNull();
    // A chat of another engine than the sidebar's is not shown.
    const replaced = tempDir("views-");
    await write(replaced);
    const name = files(replaced).find((each) => each !== "sidebar")!;
    reseal(join(folder(replaced), name), {
      ...unsealed(join(folder(replaced), name)),
      engine: "engine-2",
    });
    const view = await savedViews(replaced, testBox()).load(PAIRING);
    expect(view!.chat).toBeNull();
    expect(files(replaced)).toEqual(["sidebar"]);
  });

  it("F-150 removes everything on Forget, a late write included, and writes again only after clear", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    expect(files(dir)).toHaveLength(2);
    // A write asked for before Forget, landing after it.
    views.keep(PAIRING, live({ a: chat("a", turns(3)) }), "a");
    const forgotten = views.forget(PAIRING);
    views.keep(PAIRING, live({ a: chat("a", turns(4)) }), "a");
    await forgotten;
    await views.flush();
    expect(existsSync(folder(dir))).toBe(false);
    expect(await views.load(PAIRING)).toBeNull();
    // Replaced there: cleared now, kept again from the new engine.
    const other: Pairing = { kind: "computer", device: "device-9" };
    views.keep(other, live({ a: chat("a", turns(2)) }), "a");
    await views.flush();
    await views.clear(other);
    expect(existsSync(folder(dir, other))).toBe(false);
    views.keep(other, live({ a: chat("a", turns(2)) }, ["a"], "engine-2"), "a");
    await views.flush();
    expect((await views.load(other))!.engineId).toBe("engine-2");
  });

  it("F-150 lets a deleted task's chat go, and keeps none from a list not read", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)), b: chat("b", turns(2)) }), "a");
    await views.flush();
    expect(files(dir)).toHaveLength(3);
    views.keep(PAIRING, live({ b: chat("b", turns(2)) }, ["b"]), "b");
    await views.flush();
    expect(files(dir)).toHaveLength(2);
    // Before the bot list or while not connected: nothing.
    const quiet = tempDir("views-");
    const notRead = live({ a: chat("a", turns(2)) });
    const unread = savedViews(quiet, testBox(), { writeMs: 5 });
    unread.keep(PAIRING, { ...notRead, discovery: initialState.discovery }, "a");
    unread.keep(
      PAIRING,
      { ...notRead, connection: { ...notRead.connection, status: "reconnecting" } },
      "a",
    );
    await unread.flush();
    expect(readdirSync(quiet)).toEqual([]);
  });
});

describe("the kept view over the live state", () => {
  const view = {
    at: 1_700_000_000_000,
    engineId: ENGINE,
    url: "ws://127.0.0.1:4100/ws",
    bots: [{ ...bot, avatarUrl: null }],
    tasksByBot: { otto: [{ ...task("a"), status: "idle" as const, unread: false }] },
    selected: "a",
    chat: savedTranscript("a", visibleItems(chat("a", turns(2)))),
    place: { item: "a0", offset: -12 },
  };
  const opening: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, status: "connecting" },
    transcripts: { a: chat("a", [], "loading") },
  };

  it("F-003 shows the kept bots, tasks and chat before anything is read, marked, and nothing live", () => {
    const shown = withSaved(opening, view)!;
    expect(shown.bots).toEqual(view.bots);
    expect(shown.tasksByBot).toEqual(view.tasksByBot);
    expect(shown.transcripts.a).toBe(view.chat);
    expect(shown.connection).toEqual({
      ...opening.connection,
      saved: {
        at: view.at,
        tasks: ["a"],
        url: view.url,
        engineId: view.engineId,
        covers: Object.values(view.tasksByBot).flatMap((tasks) => tasks.map((task) => task.key)),
        place: view.place,
      },
    });
    expect(shown.discovery).toEqual(opening.discovery);
    expect(shown.transcripts.a!.approvals).toEqual(emptyActivity.approvals);
  });

  it("F-003 keeps the kept chat through the bot list until that task's own read", () => {
    const listed = live({ a: chat("a", [], "loading") });
    const shown = withSaved(listed, view)!;
    expect(shown.bots).toBe(listed.bots);
    expect(shown.transcripts.a).toBe(view.chat);
    expect(shown.connection.saved!.tasks).toEqual(["a"]);
    // Fresh data first: its own chat at once, its list once read.
    const fresh = chat("a", turns(3));
    expect(withSaved({ ...opening, transcripts: { a: fresh } }, view)!.transcripts.a).toBe(fresh);
    expect(
      withSaved({ ...opening, transcripts: { a: fresh } }, view)!.connection.saved!.tasks,
    ).toEqual([]);
    expect(withSaved(live({ a: fresh }), view)).toBeNull();
  });

  it("F-287 holds the open task with no kept words until its own read, through the bot list", () => {
    const bare = { ...view, chat: null, place: null };
    const before = withSaved(opening, bare)!;
    expect(before.connection.saved!.tasks).toEqual(["a"]);
    expect(before.transcripts.a!.status).toBe("loading");
    // The bot list, the history still on its way: held, nothing kept shown.
    const listed = withSaved(live({ a: chat("a", [], "loading") }), bare)!;
    expect(listed.connection.saved!.tasks).toEqual(["a"]);
    expect(listed.connection.saved!.place).toBeUndefined();
    expect(withSaved(live({}, ["a"]), bare)!.connection.saved!.tasks).toEqual(["a"]);
    // Its own answer, words, empty or an error: live.
    expect(withSaved(live({ a: chat("a", []) }), bare)).toBeNull();
    expect(withSaved(live({ a: chat("a", [], "error") }), bare)).toBeNull();
  });

  it("F-287 lets another task opened before the kept one answered go live on its own answer", () => {
    // B open before the list: the kept sidebar, with nothing of A held or shown.
    const switched = withSaved(opening, view, "b")!;
    expect(switched.connection.saved!.tasks).toEqual([]);
    expect(switched.transcripts.a).not.toBe(view.chat);
    // The list: everything live; A, never answering, holds nothing.
    expect(withSaved(live({ b: chat("b", [], "loading") }, ["a", "b"]), view, "b")).toBeNull();
  });

  it("F-150 lets a fresh empty list, a removed task or a reset apply at once", () => {
    expect(withSaved({ ...live({}), bots: [], tasksByBot: {} }, view)).toBeNull();
    expect(withSaved(live({ b: chat("b", turns(1)) }), view)).toBeNull();
  });
});

describe("a kept view as proof of whose an older build's draft was", () => {
  const opening: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, status: "connecting" },
  };

  it("F-287 proves nothing when this build kept it: its sidebar is marked, its mark covers no task", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }, ["a", "b"]), "a");
    await views.flush();
    expect(unsealed(join(folder(dir), "sidebar")).drafts).toBe("per-engine");
    const view = (await savedViews(dir, testBox()).load(PAIRING))!;
    expect(view.draftsPerEngine).toBe(true);
    const saved = withSaved(opening, view)!.connection.saved!;
    expect(saved.covers).toBeUndefined();
    // Every other use of its address is as it was.
    expect(saved.url).toBe("ws://127.0.0.1:4100/ws");
  });

  it("F-287 proves its tasks when an older build kept it: no mark on its sidebar", async () => {
    const dir = tempDir("views-");
    const views = savedViews(dir, testBox(), { writeMs: 5 });
    views.keep(PAIRING, live({ a: chat("a", turns(2)) }, ["a", "b"]), "a");
    await views.flush();
    // The sidebar as a build before per-engine drafts wrote it: the same record, unmarked.
    const path = join(folder(dir), "sidebar");
    const { drafts: _drafts, ...older } = unsealed(path);
    writeFileSync(
      path,
      Buffer.from(JSON.stringify(older), "utf8").map((byte) => byte ^ 0x5a),
    );
    const view = (await savedViews(dir, testBox()).load(PAIRING))!;
    expect(view.draftsPerEngine).toBeUndefined();
    expect(withSaved(opening, view)!.connection.saved!.covers).toEqual(["a", "b"]);
  });
});
