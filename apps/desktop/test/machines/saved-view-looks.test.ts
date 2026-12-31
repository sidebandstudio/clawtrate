// How often the saved views look at the disk and write to it (#7208): counted at the file system,
// never timed. The files themselves are in saved-view.test.ts.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  pairingId,
  SAVED_LOOK_AGAIN,
  SAVED_WRITE_MS,
  savedTranscript,
  savedViews,
  type Pairing,
  type SavedViews,
} from "../../src/host/saved-view.ts";

/** What was asked of the disk; while `held` is set, a write waits for it. */
const disk = vi.hoisted(() => ({
  looks: 0,
  writes: [] as string[],
  held: null as Promise<void> | null,
}));
vi.mock("node:fs/promises", async (actual) => {
  const real = await actual<typeof FsPromises>();
  return {
    ...real,
    stat: async (path: string) => {
      disk.looks += 1;
      return real.stat(path);
    },
    writeFile: async (path: string, data: Uint8Array, options: object) => {
      disk.writes.push(path);
      await disk.held;
      return real.writeFile(path, data, options);
    },
  };
});
beforeEach(() => {
  Object.assign(disk, { looks: 0, writes: [], held: null });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => void vi.useRealTimers());

/** No sealing at all: what is written can be read here. */
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text: string) => Buffer.from(text),
  decrypt: async (data: Uint8Array) => Buffer.from(data).toString(),
};
const HERE: Pairing = { kind: "machine", device: "device-1" };
const OTHER: Pairing = { kind: "computer", device: "device-2" };

/** The computer's live state with `keys` as its tasks, and what each open chat says. */
const live = (keys: string[], open: Record<string, string>): ClawtrateState => ({
  ...initialState,
  connection: { ...initialState.connection, status: "connected", gatewayId: "engine-1" },
  discovery: {
    ...initialState.discovery,
    botsRead: { gatewayId: "engine-1", target: 1, connectedAt: 1 },
  },
  bots: [
    {
      id: "otto",
      name: "Otto",
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault: false,
    },
  ],
  tasksByBot: {
    otto: keys.map((key) => ({
      key,
      botId: "otto",
      sessionId: "s",
      title: key,
      preview: null,
      updatedAt: 1,
      status: "running",
      unread: false,
    })),
  },
  transcripts: Object.fromEntries(
    Object.entries(open).map(([key, text]) => [
      key,
      savedTranscript(key, [
        { id: "a1", role: "assistant", timestamp: 1, blocks: [{ kind: "text", text }] },
      ]),
    ]),
  ),
});
const folder = (dir: string, pairing = HERE) => join(dir, pairingId(pairing));
/** The records in a pairing's folder, by the task each is of. */
const kept = (dir: string, pairing = HERE) =>
  new Map(
    (existsSync(folder(dir, pairing)) ? readdirSync(folder(dir, pairing)) : [])
      .filter((name) => name !== "sidebar")
      .map((name) => {
        const path = join(folder(dir, pairing), name);
        const record = JSON.parse(readFileSync(path, "utf8")) as { task: string; items: unknown };
        return [record.task, { path, said: JSON.stringify(record.items) }] as const;
      }),
  );
/** Whether it is the folder's own version, written once and holding no record. */
const isVersion = (path: string) => basename(path) === "version";
const chats = (count: number) => Array.from({ length: count }, (_, at) => `t${at}`);

it("#7208: with 200 chats kept, answering in one looks at them once, then never again within the limit", async () => {
  const dir = tempDir("looks-");
  const keys = chats(200);
  const before = savedViews(dir, box);
  before.keep(HERE, live(keys, Object.fromEntries(keys.map((key) => [key, "Hi"]))), "t0");
  await before.flush();
  disk.looks = 0;

  const views = savedViews(dir, box);
  for (let second = 0; second < 60; second++) {
    views.keep(HERE, live(keys, { t0: "Hi".padEnd(second + 3, ".") }), "t0");
    await views.flush();
  }
  // Each chat and the sidebar, counted as the app started.
  expect(disk.looks).toBe(201);
  expect(kept(dir).size).toBe(200);
  expect(kept(dir).get("t0")!.said).toContain("Hi".padEnd(62, "."));
});

it("#7208: past the limit the coldest chat still goes first, on any computer, and the looks stop again", async () => {
  const dir = tempDir("looks-");
  const views = savedViews(dir, box, { totalBytes: 40_000 });
  const say = async (pairing: Pairing, keys: string[], key: string, size: number) => {
    views.keep(pairing, live(keys, { [key]: "x".repeat(size) }), key);
    await views.flush();
  };
  await say(OTHER, ["cold"], "cold", 15_000);
  utimesSync(kept(dir, OTHER).get("cold")!.path, 1_000, 1_000);
  await say(HERE, ["a", "b"], "a", 15_000);
  utimesSync(kept(dir).get("a")!.path, 2_000, 2_000);
  expect(disk.looks).toBe(0);
  await say(HERE, ["a", "b"], "b", 15_000);
  expect([...kept(dir, OTHER).keys()]).toEqual([]);
  expect([...kept(dir).keys()].sort()).toEqual(["a", "b"]);
  const { looks } = disk;
  expect(looks).toBeGreaterThan(0);
  // What went no longer counts, so this fits.
  await say(HERE, ["a", "b"], "b", 16_000);
  expect(disk.looks).toBe(looks);
});

it("#7208: a removed computer's copies, and a deleted task's, no longer count", async () => {
  const dir = tempDir("looks-");
  const views = savedViews(dir, box, { totalBytes: 40_000 });
  const say = async (pairing: Pairing, keys: string[], open: Record<string, string>) => {
    views.keep(pairing, live(keys, open), null);
    await views.flush();
  };
  const large = "x".repeat(20_000);
  await say(OTHER, ["a"], { a: large });
  await views.clear(OTHER);
  await say(HERE, ["a", "b"], { a: large });
  // "a" was deleted there.
  await say(HERE, ["b"], {});
  await say(HERE, ["b"], { b: large });
  expect(disk.looks).toBe(0);
  expect([...kept(dir).keys()]).toEqual(["b"]);
});

it("#7208: while the disk is slow one write waits, with the newest words, and a quit writes the last", async () => {
  const dir = tempDir("looks-");
  const views = savedViews(dir, box);
  let free = () => {};
  disk.held = new Promise((resolve) => (free = resolve));
  const answers = async (from: number, to: number) => {
    for (let second = from; second <= to; second++) {
      views.keep(HERE, live(["t0"], { t0: `Second ${second}.` }), "t0");
      await vi.advanceTimersByTimeAsync(SAVED_WRITE_MS);
    }
  };
  await answers(1, 1);
  await vi.waitFor(() => expect(disk.writes).toHaveLength(1));
  await answers(2, 10);
  expect(disk.writes).toHaveLength(1);
  // Said last, with the quit right after it.
  views.keep(HERE, live(["t0"], { t0: "The end." }), "t0");
  const quit = views.flush();
  disk.held = null;
  free();
  await quit;
  expect(kept(dir).get("t0")!.said).toContain("The end.");
  // The one under way and the one that waited. The first of a folder also writes its version.
  expect(disk.writes.filter((path) => !path.includes("sidebar") && !isVersion(path))).toHaveLength(
    2,
  );
});

it("#6447: ten saves write the folder's version once, before any record, and a second start writes it never", async () => {
  const dir = tempDir("looks-");
  const say = async (views: SavedViews, pairing: Pairing, from: number) => {
    for (let second = from; second < from + 10; second++) {
      views.keep(pairing, live(["t0"], { t0: `Second ${second}.` }), "t0");
      await views.flush();
    }
  };
  const views = savedViews(dir, box);
  await say(views, HERE, 0);
  expect(disk.writes.map(isVersion).indexOf(true)).toBe(0);
  expect(disk.writes.filter(isVersion)).toHaveLength(1);
  // A removed computer doesn't take it along.
  await views.clear(HERE);
  await say(views, OTHER, 10);
  expect(disk.writes.filter(isVersion)).toHaveLength(1);
  disk.writes = [];
  await say(savedViews(dir, box), OTHER, 20);
  expect(disk.writes.length).toBeGreaterThan(0);
  expect(disk.writes.filter(isVersion)).toEqual([]);
  expect(kept(dir, OTHER).get("t0")!.said).toContain("Second 29.");
});

it("#7208: files removed by somebody else make no other chat go", async () => {
  const dir = tempDir("looks-");
  const views = savedViews(dir, box, { totalBytes: 40_000 });
  const keys = ["a", "b", "c"];
  for (const key of ["a", "b"]) {
    views.keep(HERE, live(keys, { [key]: "x".repeat(15_000) }), key);
    await views.flush();
  }
  rmSync(kept(dir).get("a")!.path);
  views.keep(HERE, live(keys, { c: "x".repeat(15_000) }), "c");
  await views.flush();
  expect([...kept(dir).keys()].sort()).toEqual(["b", "c"]);
});

it("#7208: a file somebody else made larger is counted within SAVED_LOOK_AGAIN writes", async () => {
  const dir = tempDir("looks-");
  const views = savedViews(dir, box, { totalBytes: 40_000 });
  const keys = ["a", "b"];
  const say = async (key: string, text: string) => {
    views.keep(HERE, live(keys, { [key]: text }), key);
    await views.flush();
  };
  await say("a", "Hi");
  const { path } = kept(dir).get("a")!;
  writeFileSync(path, "x".repeat(50_000));
  utimesSync(path, 1_000, 1_000);
  for (let at = 0; at < SAVED_LOOK_AGAIN; at++) await say("b", `Second ${at}.`);
  expect(existsSync(path)).toBe(false);
  expect([...kept(dir).keys()]).toEqual(["b"]);
});
