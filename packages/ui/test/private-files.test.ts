// What this device keeps of a sent message's files that were added beside a secret (#6804): which of
// them they were, and by what the engine gives back of the message, never what they are called.
import { sendAgainId, type BridgeCommand } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beforeAgain } from "../src/edit-waiting.ts";
import { forgetWords } from "../src/kept-drafts.ts";
import {
  endFinished,
  endPrivate,
  filesBack,
  markPrivate,
  movePrivate,
  privateSent,
} from "../src/private-files.ts";

const kept = new Map<string, string>();
let room = true;
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    get length() {
      return kept.size;
    },
    key: (at: number) => [...kept.keys()][at] ?? null,
    getItem: (name: string) => kept.get(name) ?? null,
    setItem: (name: string, value: string) => {
      if (!room) throw new Error("QuotaExceededError");
      kept.set(name, value);
    },
    removeItem: (name: string) => void kept.delete(name),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  kept.clear();
  room = true;
});

let engines = 0;
/** The draft of a chat of the test's own engine. */
const chat = () => `engine:private-${++engines}|t1`;
const SEND = `message-send:${"a".repeat(32)}`;
const LATER = `message-send:${"b".repeat(32)}`;
const FILES = ["beds.txt", "made-up-door.txt", "plan.txt"].map((fileName, at) => ({
  ...{ id: `f${at}`, fileName, mimeType: "text/plain", sizeBytes: 1 },
}));
/** Which files of the message `id` are private, by their names as the engine gives them. */
const privates = (key: string, id: string, sendId?: string | null) => {
  const files = filesBack(key, id, { attachments: FILES, ...(sendId !== undefined && { sendId }) });
  expect(files.map(({ besideSecret: _, ...info }) => info)).toEqual(FILES);
  return files.flatMap(({ fileName, besideSecret }) => (besideSecret ? [fileName] : []));
};
const DOOR = ["made-up-door.txt"];

describe("#6804: which of a sent message's files were added beside a secret", () => {
  it("is kept by place and ids alone, and only until the message is out of its chat", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    privateSent(key, SEND, "m1");
    expect([...kept.keys()]).toEqual([`clawtrate.draft-private-files.${key}|${SEND}`]);
    const [mark] = [...kept.values()];
    expect(JSON.parse(mark!)).toEqual({ at: expect.any(Number), files: [1], ids: ["m1"] });
    expect(privates(key, "m1", SEND)).toEqual(DOOR);
    endPrivate(key, "m1");
    expect([...kept]).toEqual([]);
    expect(privates(key, "m1", SEND)).toEqual([]);
  });

  it("is found by the id the message was sent under when the app ended before its answer", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    expect(privates(key, "m1", SEND)).toEqual(DOOR);
  });

  it("says nothing of another message, another chat or another engine", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    privateSent(key, SEND, "m1");
    expect(privates(key, "m2", LATER)).toEqual([]);
    expect(privates(key, "m2", null)).toEqual([]);
    expect(privates(key.replace("|t1", "|t2"), "m1", SEND)).toEqual([]);
    expect(privates(key.replace("|t1", "|t10"), "m1", SEND)).toEqual([]);
    expect(privates(chat(), "m1", SEND)).toEqual([]);
    endPrivate(key.replace("|t1", "|t2"), "m1");
    endPrivate(key, "m2");
    expect(privates(key, "m1", SEND)).toEqual(DOOR);
  });

  it("holds on an older engine, which names no command: by its answer, else for every file it may be", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    // Its answer never came, and nothing says that this isn't the message: none is named.
    expect(privates(key, "m1")).toEqual(FILES.map(({ fileName }) => fileName));
    privateSent(key, SEND, "m1");
    expect(privates(key, "m1")).toEqual(DOOR);
    // Known to be another message by then.
    expect(privates(key, "m2")).toEqual([]);
  });

  it("follows the message through Try again, also of one tried again before", async () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    const sentUnder: Record<string, string> = { m1: SEND };
    const asked: BridgeCommand[] = [];
    const bridge = {
      invoke: async (command: BridgeCommand) => {
        asked.push(command);
        const { messageId } = command as { messageId: string };
        return { text: "", attachments: FILES, sendId: sentUnder[messageId] };
      },
    } as unknown as Parameters<typeof beforeAgain>[0];
    // Neither the first answer nor what each try is given as its id was heard here.
    for (const [from, to] of [
      ["m1", "m2"],
      ["m2", "m3"],
      ["m3", "m4"],
    ] as const) {
      await beforeAgain(bridge, key, "t1", from);
      sentUnder[to] = sendAgainId(from, 1);
    }
    expect(asked).toHaveLength(3);
    expect(asked[0]).toMatchObject({ type: "takeBackMessage", key: "t1", look: true });
    expect(privates(key, "m4", sentUnder.m4)).toEqual(DOOR);
    // One of another message is none of these.
    expect(privates(key, "m9", sendAgainId("m8", 1))).toEqual([]);
    // Known already, or a chat with no such file: nothing is asked first.
    expect(beforeAgain(bridge, key, "t1", "m4")).toBeUndefined();
    expect(beforeAgain(bridge, chat(), "t1", "m1")).toBeUndefined();
    // Back in the box, it is that one alone: those it was tried again from are in the chat still.
    endPrivate(key, "m4");
    const ids = () => [...kept.values()].map((mark) => JSON.parse(mark).ids);
    expect(ids()).toEqual([["m1", "m2", "m3"]]);
    expect(privates(key, "m5", sendAgainId("m1", 2))).toEqual(DOOR);
    for (const id of ["m5", "m3", "m2"]) endPrivate(key, id);
    expect(ids()).toEqual([["m1"]]);
    // With the last of them it is gone.
    endPrivate(key, "m1");
    expect([...kept]).toEqual([]);
  });

  it("#6185: hides every file of messages sent again together, in a chat that has a private one", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    privateSent(key, SEND, "m2");
    // The private file is in the second message, and goes along with the first.
    expect(beforeAgain({} as never, key, "t1", "m1", true)).toBeUndefined();
    const all = FILES.map(({ fileName }) => fileName);
    expect(privates(key, "m3", sendAgainId("m1", 1))).toEqual(all);
    expect(privates(key, "m2", SEND)).toEqual(DOOR);
    expect(privates(key, "m9", sendAgainId("m8", 1))).toEqual([]);

    const none = chat();
    beforeAgain({} as never, none, "t1", "m1", true);
    expect(privates(none, "m3", sendAgainId("m1", 1))).toEqual([]);
  });

  it("is over at once for a message that never went, and lasts no longer for being tried again", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    endPrivate(key, SEND);
    expect([...kept]).toEqual([]);

    vi.useFakeTimers({ now: 1_000 });
    markPrivate(key, SEND, [1]);
    privateSent(key, SEND, "m1");
    vi.setSystemTime(1_000 + 29 * 24 * 60 * 60_000);
    expect(privates(key, "m2", sendAgainId("m1", 1))).toEqual(DOOR);
    endPrivate(key, "m2");
    expect(JSON.parse([...kept.values()][0]!).at).toBe(1_000);
    vi.setSystemTime(1_000 + 31 * 24 * 60 * 60_000);
    expect(privates(key, "m3", sendAgainId("m1", 2))).toEqual([]);
  });

  it("an answer to Try again's question that comes once another engine is shown says nothing of that one", async () => {
    const [one, two] = [chat(), chat()];
    markPrivate(one, SEND, [1]);
    markPrivate(two, LATER, [0]);
    const answer = Promise.withResolvers<unknown>();
    const asked = beforeAgain({ invoke: () => answer.promise } as never, one, "t1", "m1");
    // The other engine's chat has a message of the same id.
    privateSent(two, LATER, "m1");
    answer.resolve({ text: "", attachments: FILES, sendId: SEND });
    await asked;
    expect(privates(one, "m2", sendAgainId("m1", 1))).toEqual(DOOR);
    expect(privates(two, "m1", LATER)).toEqual(["beds.txt"]);
    expect(privates(two, "m3", SEND)).toEqual([]);
  });

  it("a Try again goes on when what it was sent under can't be read", async () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    const refused = () => Promise.reject(new Error("That message is not waiting."));
    for (const invoke of [refused, async () => null])
      await expect(beforeAgain({ invoke } as never, key, "t1", "m1")).resolves.toBeUndefined();
    expect(privates(key, "m1", SEND)).toEqual(DOOR);
  });

  it("ends once its run finished, with its chat, or after 30 days", () => {
    const key = chat();
    markPrivate(key, SEND, [1]);
    privateSent(key, SEND, "m1");
    endFinished(key, ["", "m2"]);
    expect(kept.size).toBe(1);
    endFinished(key, ["m2", "m1"]);
    expect(kept.size).toBe(0);

    markPrivate(key, SEND, [1]);
    forgetWords(key.slice("engine:".length, key.indexOf("|")), "t1");
    expect(kept.size).toBe(0);

    vi.useFakeTimers({ now: 1_000 });
    markPrivate(key, SEND, [1]);
    vi.setSystemTime(1_000 + 31 * 24 * 60 * 60_000);
    expect(privates(key, "m1", SEND)).toEqual([]);
    markPrivate(key, LATER, [0]);
    expect([...kept.keys()]).toEqual([`clawtrate.draft-private-files.${key}|${LATER}`]);
  });

  it("goes with a new bot's draft to the chat the engine lists for it", () => {
    const [from, to] = [chat(), chat()];
    markPrivate(from, SEND, [1]);
    movePrivate(from, to);
    expect(privates(from, "m1", SEND)).toEqual([]);
    expect(privates(to, "m1", SEND)).toEqual(DOOR);
  });

  it("holds in this window when the storage has no room for it", () => {
    const key = chat();
    room = false;
    markPrivate(key, SEND, [1]);
    expect(kept.size).toBe(0);
    expect(privates(key, "m1", SEND)).toEqual(DOOR);
    endPrivate(key, SEND);
    expect(privates(key, "m1", SEND)).toEqual([]);
  });
});
