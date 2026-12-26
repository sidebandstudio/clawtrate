// A computer that works for another engine checks that engine's key, however it connects, before it
// sends its work code or its sign-in. The engine here is reached at made-up addresses that lead to
// this computer's own; what each was dialled at, and every byte said there, is written down.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type * as Ws from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { engineKey, type LanMaterial } from "../src/lan/key.ts";
import {
  JOINED_FILE,
  joinHome,
  leaveHome,
  readWork,
  RECONNECT_MAX_MS,
  runWorkCommand,
  setWork,
  startWork,
} from "../src/work.ts";
import { testRecord } from "./helpers.ts";
import { proxyTo } from "./key-session.ts";
import { manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

/** Where each made-up host leads, or one path of it: a port of this computer's. */
const leads = vi.hoisted(() => new Map<string, number>());
/** The path of each connection made to a made-up host, in order. */
const dialled = vi.hoisted((): string[] => []);
vi.mock("ws", async (original) => {
  const ws = await original<typeof Ws>();
  class Elsewhere extends ws.WebSocket {
    constructor(address: string, options: Ws.ClientOptions = {}) {
      const { protocol, host, pathname } = new URL(address);
      if (protocol !== "wss:" || !leads.has(host))
        return new ws.WebSocket(address, options) as never;
      dialled.push(pathname);
      const port = leads.get(host + pathname) ?? leads.get(host);
      super(`ws://127.0.0.1:${port}${pathname}`, { ...options, headers: { host } });
    }
  }
  return { ...ws, WebSocket: Elsewhere, default: Elsewhere };
});
afterEach(() => {
  leads.clear();
  dialled.length = 0;
});

const HOST = "home.example.net";
const ADDRESS = `wss://${HOST}`;
const NAME = "Spare laptop";
const ANOTHER = "That address answered as another engine than the code's. Nothing was joined.";
let ids = 0;

async function call(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `call-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id) return frame.value;
  }
}

function newKey(): LanMaterial {
  const made = engineKey(tempDir("work-key-"), {
    keyKept: () => ({ had: false, pin: undefined }),
    keepKey: () => {},
  }).now();
  if ("refused" in made) throw new Error(made.refused);
  return made;
}

/**
 * An engine at `host`, behind a proxy that writes down what passes, with the key `shows` now, or
 * none; `older`: one from before the key. `code` makes a work code for `host`, and `machines` is who works for it.
 */
async function home({ host = HOST, older = false } = {}) {
  const record = testRecord();
  const first = newKey();
  const at: { shows: LanMaterial | undefined } = { shows: first };
  const key = {
    now: () => at.shows ?? { refused: "None." },
    renew: () => at.shows ?? { refused: "None." },
    onRead: () => {},
  };
  const server = await serve(record, { clock: manualClock(), ...(!older && { key }) });
  const me = await owner(server.port);
  const proxy = await proxyTo(server.port, host);
  leads.set(host, proxy.port);
  const machines = async () => (await call(me, "read", "machines.list")) as Frame[];
  return {
    at,
    first,
    machines,
    port: server.port,
    proxied: proxy.port,
    engineId: record.engineId,
    /** Whether `text` passed in the open. */
    said: (text: string) => proxy.saw().includes(text),
    linked: (id: string) =>
      vi.waitFor(async () =>
        expect(await machines()).toContainEqual(expect.objectContaining({ id, connected: true })),
      ),
    code: async (to: string | null = host) =>
      ((await call(me, "call", "machine.code.create", { host: to })) as { code: string }).code,
  };
}

function newWork(): string {
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  return work;
}
const kept = (work: string) =>
  JSON.parse(readFileSync(join(work, JOINED_FILE), "utf8")) as Record<string, string>;
const write = (work: string, change: Record<string, unknown>) =>
  writeFileSync(join(work, JOINED_FILE), JSON.stringify({ ...kept(work), ...change }));

/** `work` running until the test ends, on a clock moved by hand, and what it logged. */
function working(work: string) {
  const stop = new AbortController();
  const clock = manualClock();
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  const signal = stop.signal;
  const { done } = startWork({ home: work, agents: new Map(), env: {}, signal, clock, log });
  const end = async () => {
    stop.abort();
    await done;
  };
  onTestFinished(end);
  return { clock, lines, end };
}

describe("#4551: a computer that works for another engine checks that engine's key", () => {
  it("#4551: it checks the key its work code came with before it sends the code, and keeps it", async () => {
    const at = await home();
    const work = newWork();
    const code = await at.code();
    const address = `${ADDRESS}#key=${at.at.shows!.pin}`;
    expect(await joinHome(work, { address, engineId: at.engineId }, code, NAME)).toBe(true);
    expect(kept(work)).toMatchObject({ address: ADDRESS, key: at.at.shows!.pin });
    expect(dialled).toEqual(["/key"]);
    expect(at.said(code)).toBe(false);

    working(work);
    await at.linked(kept(work).id!);
    expect(dialled).toEqual(["/key", "/key"]);
    expect(at.said(kept(work).token!)).toBe(false);
  });

  it("#4551: an engine that shows another key, or none, is not sent the code, and nothing is joined", async () => {
    const at = await home();
    const { pin } = newKey();
    const work = newWork();
    const code = await at.code();
    const there = { address: `${ADDRESS}#key=${pin}`, engineId: at.engineId };
    await expect(joinHome(work, there, code, NAME)).rejects.toThrow(ANOTHER);
    at.at.shows = undefined;
    await expect(joinHome(work, there, code, NAME)).rejects.toThrow("The home didn't answer.");
    expect(readWork(work).home).toBeUndefined();
    expect(dialled).toEqual(["/key", "/key"]);
    // The code is still good: nobody was sent it.
    await joinHome(work, { address: ADDRESS, engineId: at.engineId }, code, NAME);
    expect(await at.machines()).toMatchObject([{ name: NAME }]);
  });

  it("#4551: with a key kept, its sign-in waits until that key is shown, and the computer keeps its place", async () => {
    const at = await home();
    const { shows } = at.at;
    const work = newWork();
    const address = `${ADDRESS}#key=${shows!.pin}`;
    await joinHome(work, { address, engineId: at.engineId }, await at.code(), NAME);
    const before = kept(work);
    at.at.shows = newKey();
    const { clock, lines } = working(work);
    await vi.waitFor(() =>
      expect(lines).toContain(
        "The engine there is not the one this computer joined; it was not linked.",
      ),
    );
    at.at.shows = undefined;
    const tries = dialled.length;
    await vi.waitFor(() => {
      clock.advance(RECONNECT_MAX_MS);
      expect(dialled.length).toBeGreaterThan(tries + 1);
    });
    expect(new Set(dialled)).toEqual(new Set(["/key"]));
    expect(await at.machines()).toMatchObject([{ id: before.id, connected: false }]);
    expect(kept(work)).toEqual(before);

    at.at.shows = shows;
    await vi.waitFor(async () => {
      clock.advance(RECONNECT_MAX_MS);
      expect(await at.machines()).toMatchObject([{ id: before.id, connected: true }]);
    });
  });

  it("#4551: a computer that joined before this goes on, and keeps the key once the engine it joined shows it", async () => {
    const at = await home();
    const work = newWork();
    await joinHome(work, { address: ADDRESS, engineId: at.engineId }, await at.code(), NAME);
    expect(kept(work)).not.toHaveProperty("key");
    const first = working(work);
    await vi.waitFor(() => expect(kept(work).key).toBe(at.at.shows!.pin));
    await at.linked(kept(work).id!);
    await first.end();
    expect(dialled).toEqual(["/ws", "/ws", "/key"]);

    working(work);
    await at.linked(kept(work).id!);
    expect(dialled.slice(3)).toEqual(["/key"]);
  });

  it("#4551: nothing is kept of an engine from before the key, nor of one whose key is not shown at its address", async () => {
    const older = await home({ older: true });
    const work = newWork();
    await joinHome(work, { address: ADDRESS, engineId: older.engineId }, await older.code(), NAME);
    const first = working(work);
    await older.linked(kept(work).id!);
    await first.end();
    expect(kept(work)).not.toHaveProperty("key");
    expect(dialled).toEqual(["/ws", "/ws"]);

    // The address passes only `/ws` on to its engine.
    const at = await home({ host: "other.example.net" });
    leads.set("other.example.net/key", older.proxied);
    const passing = newWork();
    const there = { address: "wss://other.example.net", engineId: at.engineId };
    await joinHome(passing, there, await at.code(), NAME);
    for (const round of [1, 2]) {
      const { end } = working(passing);
      await vi.waitFor(() => expect(dialled.filter((path) => path === "/key")).toHaveLength(round));
      await at.linked(kept(passing).id!);
      await end();
    }
    expect(kept(passing)).not.toHaveProperty("key");
  });

  it("#4551: this computer's own address keeps no key, and a key its code came with is checked for the code", async () => {
    const at = await home();
    const work = newWork();
    const own = `ws://127.0.0.1:${at.port}`;
    const code = await at.code(null);
    const other = { address: `${own}#key=${newKey().pin}`, engineId: at.engineId };
    await expect(joinHome(work, other, code, NAME)).rejects.toThrow(ANOTHER);
    const its = { address: `${own}#key=${at.at.shows!.pin}`, engineId: at.engineId };
    await joinHome(work, its, code, NAME);
    working(work);
    await at.linked(kept(work).id!);
    expect(kept(work)).toMatchObject({ address: own });
    expect(kept(work)).not.toHaveProperty("key");
  });

  it("#4551: a join kept with the key still in its address is read with that key", async () => {
    const at = await home();
    const work = newWork();
    await joinHome(work, { address: ADDRESS, engineId: at.engineId }, await at.code(), NAME);
    write(work, { address: `${ADDRESS}#key=${at.at.shows!.pin}` });
    expect(readWork(work).home).toMatchObject({ address: ADDRESS, key: at.at.shows!.pin });
    dialled.length = 0;
    working(work);
    await at.linked(kept(work).id!);
    expect(dialled).toEqual(["/key"]);
  });
});

describe("#4551: the engine a computer joined has a new key", () => {
  /** A computer that joined, and its engine with a new key since. */
  async function renewed() {
    const at = await home();
    const work = newWork();
    const address = `${ADDRESS}#key=${at.at.shows!.pin}`;
    await joinHome(work, { address, engineId: at.engineId }, await at.code(), NAME);
    const before = kept(work);
    at.at.shows = newKey();
    const { pin } = at.at.shows;
    return { at, work, before, pin, there: `${ADDRESS}#key=${pin}` };
  }

  it("#4551: the command a new code comes with brings the new key, and the computer keeps its place", async () => {
    const { at, work, before, pin, there } = await renewed();
    const said: string[] = [];
    const stdout = new PassThrough().on("data", (chunk) => said.push(String(chunk)));
    const stdin = new PassThrough();
    stdin.end(`${await at.code()}\n`);
    await runWorkCommand({
      argv: ["join", "--address", there, "--engine", at.engineId, "--home", work],
      personHome: tempDir("engine-work-"),
      agents: new Map(),
      env: {},
      stdin,
      stdout,
      signal: new AbortController().signal,
    });
    expect(said.join("")).toContain("This computer joined the engine.");
    expect(kept(work)).toEqual({ ...before, key: pin });
    working(work);
    await at.linked(before.id!);
    expect(await at.machines()).toHaveLength(1);
  });

  it("#4551: a Leave the engine hadn't confirmed is told first, then the code makes a new place", async () => {
    const { at, work, before, pin, there } = await renewed();
    expect(await leaveHome(work)).toBe(false);
    expect(readWork(work).home).toMatchObject({ id: before.id, leaving: true });
    await joinHome(work, { address: there, engineId: at.engineId }, await at.code(), NAME);
    expect(kept(work)).toMatchObject({ key: pin });
    expect(kept(work)).not.toHaveProperty("leaving");
    expect(await at.machines()).toMatchObject([{ id: kept(work).id }]);
    expect(kept(work).id).not.toBe(before.id);
  });

  it("#4551: where the place kept isn't taken any more, the one the code made is kept", async () => {
    const { at, work, before, pin, there } = await renewed();
    write(work, { token: `${"B".repeat(42)}E` });
    await joinHome(work, { address: there, engineId: at.engineId }, await at.code(), NAME);
    expect(kept(work)).toMatchObject({ key: pin });
    expect(kept(work).id).not.toBe(before.id);
  });

  it("#4551: without a code the key kept stays, whatever the engine shows or its welcome names", async () => {
    const { at, work, before, there } = await renewed();
    const { clock, lines, end } = working(work);
    await vi.waitFor(() => {
      clock.advance(RECONNECT_MAX_MS);
      expect(lines.length).toBeGreaterThan(1);
    });
    await end();
    expect(kept(work)).toEqual(before);
    const stdin = new PassThrough();
    stdin.end();
    const [stdout, signal] = [new PassThrough(), new AbortController().signal];
    const argv = ["join", "--address", there, "--engine", at.engineId, "--home", work];
    await expect(
      runWorkCommand({ argv, personHome: work, agents: new Map(), env: {}, stdin, stdout, signal }),
    ).rejects.toThrow("Give the work code on standard input.");
    expect(kept(work)).toEqual(before);

    // Its own key at `/key` again, and the new one named in the welcome.
    const [named, shown] = [at.at.shows!, at.first];
    Object.defineProperty(at.at, "shows", { get: () => ({ ...shown, pin: named.pin }) });
    working(work);
    await at.linked(before.id!);
    expect(kept(work)).toEqual({ ...before, ...(kept(work).name && { name: kept(work).name }) });
  });

  it("#4551: a new key that isn't shown at the address is not taken, and the code stays good", async () => {
    const { at, work, before, there } = await renewed();
    const code = await at.code();
    const wrong = { address: `${ADDRESS}#key=${newKey().pin}`, engineId: at.engineId };
    await expect(joinHome(work, wrong, code, NAME)).rejects.toThrow(ANOTHER);
    expect(kept(work)).toEqual(before);
    await joinHome(work, { address: there, engineId: at.engineId }, code, NAME);
    expect(kept(work).id).toBe(before.id);
  });

  it("#4551: a new key is not taken with a code the engine doesn't take", async () => {
    const { at, work, before, there } = await renewed();
    const code = await at.code();
    const its = { address: there, engineId: at.engineId };
    await expect(joinHome(work, its, "ABCDEFGHIJKLMNOPQRST", NAME)).rejects.toThrow(
      "The home didn't take that code.",
    );
    expect(kept(work)).toEqual(before);
    // One used already is not taken either.
    await joinHome(newWork(), its, code, "Another");
    await expect(joinHome(work, its, code, NAME)).rejects.toThrow(
      "The home didn't take that code.",
    );
    expect(kept(work)).toEqual(before);
  });

  it("#4551: with the key it has, or for another engine, a computer that joined is told to leave first", async () => {
    const { at, work, before } = await renewed();
    const code = await at.code();
    for (const [address, engineId] of [
      [`${ADDRESS}#key=${before.key}`, at.engineId],
      [ADDRESS, at.engineId],
      [`${ADDRESS}#key=${newKey().pin}`, "00000000-0000-4000-8000-00000000000a"],
    ] as const) {
      dialled.length = 0;
      await expect(joinHome(work, { address, engineId }, code, NAME)).rejects.toThrow(
        "This computer works for another engine already. Leave it first.",
      );
      expect(dialled).toEqual([]);
    }
    expect(kept(work)).toEqual(before);
  });
});
