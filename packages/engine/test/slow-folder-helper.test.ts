import { EventEmitter } from "node:events";
import type * as Threads from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Folder } from "../src/bots/files.ts";
import type * as HoldWindows from "../src/bots/hold-windows.ts";

// The Windows folder helper's times, with a stand-in for its worker, so they are checked on every
// system. `reported-paths.windows.test.ts` checks the real helper with a slow start.

/** A helper that says it is ready only when a test does, and then answers each request at once. */
class Helper extends EventEmitter {
  static all: Helper[] = [];
  /** What each answer takes, by the clock of `performance.now`. */
  static answerMs = 0;
  /** 2 allows a request and 1 refuses it, as the pipe's worker stores them. */
  static answer = 2;
  threadId = 1;
  asked: string[] = [];
  stopped = false;
  stderr = { resume: () => undefined };
  constructor() {
    super();
    Helper.all.push(this);
  }
  ref() {}
  unref() {}
  ready() {
    this.emit("message", "ready");
  }
  postMessage(request: "stop" | { line: string; slot: Int32Array }) {
    if (request === "stop") {
      this.stopped = true;
      this.threadId = -1;
      queueMicrotask(() => this.emit("exit"));
      return;
    }
    this.asked.push(request.line.split(" ")[0]!);
    now += Helper.answerMs;
    Atomics.store(request.slot, 0, Helper.answer);
    Atomics.notify(request.slot, 0);
  }
}

let now = 0;
const top = { path: "C:\\bot", whole: { dev: 1n, ino: 2n } } as unknown as Folder;
const entry = { dev: 1n, ino: 3n } as NonNullable<Folder["whole"]>;

/** Whether `promise` has settled once everything due now has run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.finally(() => (done = true));
  await vi.advanceTimersByTimeAsync(0);
  return done;
}

describe("the Windows folder helper, when PowerShell starts slowly", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  let helper: typeof HoldWindows;

  beforeEach(async () => {
    Helper.all = [];
    Helper.answerMs = 0;
    Helper.answer = 2;
    now = 0;
    vi.resetModules();
    vi.doMock("node:worker_threads", async (load) => ({
      ...(await load<typeof Threads>()),
      Worker: Helper,
    }));
    helper = await import("../src/bots/hold-windows.ts");
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(process, "platform", platform);
    vi.doUnmock("node:worker_threads");
    vi.resetModules();
  });

  it("#6068: a turn goes on after five seconds, and what it reports stays unchecked until the slow start ends", async () => {
    const turn = helper.prepareReports();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(await settled(turn)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const release = await turn;
    const check = () => helper.verifyPaths(top.path, top.whole!)!(["plan.md"], [entry]);
    const wait = vi.spyOn(Atomics, "wait");
    expect(check()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(24_000);
    expect(check()).toBeUndefined();
    // Neither report held the engine up or ended the start.
    expect(wait).not.toHaveBeenCalled();
    expect(Helper.all).toHaveLength(1);
    expect(Helper.all[0]).toMatchObject({ asked: [], stopped: false });
    Helper.all[0]!.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(check()).toBe(true);
    release();
  });

  it("#6068: a preview and a folder wait for the start the engine began", async () => {
    const opened = helper.prepareFolderReads();
    await vi.advanceTimersByTimeAsync(5_000);
    const close = await opened;
    const read = vi.fn(() => "read");
    const preview = helper.afterFolderRequests(read);
    const folder = helper.holdFolder([top]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(read).not.toHaveBeenCalled();
    expect(await settled(folder)).toBe(false);
    expect(Helper.all).toHaveLength(1);
    expect(Helper.all[0]).toMatchObject({ asked: [], stopped: false });
    Helper.all[0]!.ready();
    expect(await preview).toBe("read");
    expect(await (await folder)!()).toBe(true);
    expect(Helper.all[0]!.asked).toEqual(["folder", "end"]);
    await close();
    expect(Helper.all[0]!.stopped).toBe(true);
  });

  it("#6068: a turn that ends first leaves the helper its whole start, and it rests ten seconds once ready", async () => {
    const turn = helper.prepareReports();
    await vi.advanceTimersByTimeAsync(5_000);
    const release = await turn;
    await vi.advanceTimersByTimeAsync(2_500);
    release();
    await vi.advanceTimersByTimeAsync(12_500);
    expect(Helper.all[0]!.stopped).toBe(false);
    const folder = helper.holdFolder([top]);
    Helper.all[0]!.ready();
    expect(await (await folder)!()).toBe(true);
    expect(Helper.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(Helper.all[0]!.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(Helper.all[0]!.stopped).toBe(true);
  });

  it("#6068: with nobody waiting, one that gets ready rests after ten seconds and one that never does ends at thirty", async () => {
    const turn = async () => {
      const ready = helper.prepareReports();
      await vi.advanceTimersByTimeAsync(5_000);
      (await ready)();
    };
    await turn();
    await vi.advanceTimersByTimeAsync(15_000);
    Helper.all[0]!.ready();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(Helper.all[0]!.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(Helper.all[0]!.stopped).toBe(true);
    await turn();
    await vi.advanceTimersByTimeAsync(24_999);
    expect(Helper.all[1]!.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(Helper.all[1]!.stopped).toBe(true);
    expect(Helper.all).toHaveLength(2);
  });

  it("#6099: a close ends a helper that still starts, so a folder and a preview answer at once and start none after it", async () => {
    const opened = helper.prepareFolderReads();
    await vi.advanceTimersByTimeAsync(5_000);
    const close = await opened;
    const folder = helper.holdFolder([top]);
    const held = () => helper.holdPath([top], { name: "plan.md", entry });
    const preview = helper.afterFolderRequests(held);
    expect(await settled(folder)).toBe(false);
    // The rest of the engine waits for both before it is closed.
    const closed = close(Promise.all([folder, preview]));
    expect(await settled(closed)).toBe(true);
    expect([await folder, await preview]).toEqual([undefined, undefined]);
    expect(Helper.all[0]).toMatchObject({ asked: [], stopped: true });
    // Nor does a read or a run that comes later start one.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await helper.holdFolder([top])).toBeUndefined();
    expect(await helper.afterFolderRequests(held)).toBeUndefined();
    (await helper.prepareReports())();
    expect(Helper.all).toHaveLength(1);
    // The next engine in this process has its own.
    const next = helper.prepareFolderReads();
    Helper.all[1]!.ready();
    await (
      await next
    )();
    expect(Helper.all[1]!.stopped).toBe(true);
  });

  it("#6099: a close leaves a ready helper until the rest has ended, and one engine's close leaves another's", async () => {
    const first = helper.prepareFolderReads();
    Helper.all[0]!.ready();
    const close = await first;
    const closeOther = await helper.prepareFolderReads();
    await close();
    expect(Helper.all[0]!.stopped).toBe(false);
    const rest = Promise.withResolvers<void>();
    const closed = closeOther(rest.promise);
    const end = await helper.holdFolder([top]);
    expect(await end!()).toBe(true);
    expect(Helper.all[0]!.stopped).toBe(false);
    rest.resolve();
    await closed;
    expect(Helper.all[0]!.stopped).toBe(true);
    expect(Helper.all).toHaveLength(1);
  });

  it("#6099: an engine opened during another's close keeps a helper that was ready", async () => {
    const first = helper.prepareFolderReads();
    Helper.all[0]!.ready();
    const close = await first;
    const rest = Promise.withResolvers<void>();
    const closed = close(rest.promise);
    const closeNext = await helper.prepareFolderReads();
    const end = await helper.holdFolder([top]);
    expect(end).toBeDefined();
    rest.resolve();
    await closed;
    expect(Helper.all[0]!.stopped).toBe(false);
    expect(await end!()).toBe(true);
    await closeNext();
    expect(Helper.all[0]!.stopped).toBe(true);
    expect(Helper.all).toHaveLength(1);
  });

  it("#6099: an engine opened during another's close keeps the helper it started", async () => {
    const first = helper.prepareFolderReads();
    await vi.advanceTimersByTimeAsync(5_000);
    const close = await first;
    const rest = Promise.withResolvers<void>();
    const closed = close(rest.promise);
    const next = helper.prepareFolderReads();
    await vi.advanceTimersByTimeAsync(0);
    expect(Helper.all).toHaveLength(2);
    Helper.all[1]!.ready();
    const closeNext = await next;
    rest.resolve();
    await closed;
    expect(Helper.all[1]!.stopped).toBe(false);
    await closeNext();
    expect(Helper.all[1]!.stopped).toBe(true);
  });

  it("#6068: a start that never comes ends after thirty seconds, allows nothing and is not repeated for each file", async () => {
    const folder = helper.holdFolder([top]);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(await settled(folder)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await folder).toBeUndefined();
    expect(Helper.all[0]).toMatchObject({ asked: [], stopped: true });
    const verify = helper.verifyPaths(top.path, top.whole!)!;
    for (let at = 0; at < 200; at++) {
      expect(await helper.holdFolder([top])).toBeUndefined();
      expect(verify([`${at}.md`], [entry])).toBeUndefined();
    }
    expect(Helper.all).toHaveLength(1);
  });

  it("#6068: many slow answers in one report hold the engine up no longer than one may take", async () => {
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const turn = helper.prepareReports();
    Helper.all[0]!.ready();
    const release = await turn;
    Helper.answerMs = 1_000;
    const report = () => {
      const verify = helper.verifyPaths(top.path, top.whole!)!;
      return Array.from({ length: 200 }, (_, at) => verify([`${at}.md`], [entry]));
    };
    const some = [...Array(5).fill(true), ...Array(195).fill(undefined)];
    expect(report()).toEqual(some);
    expect(now).toBe(5_000);
    // The helper stays, and the next report has its own time.
    expect(Helper.all[0]!.stopped).toBe(false);
    expect(report()).toEqual(some);
    release();
  });

  it.each([
    ["is late", 0],
    ["is lost with the helper", -1],
  ])("#6068: an answer that %s is no answer, never a refusal", async (_, answer) => {
    const file = { name: "plan.md", entry };
    const start = async () => {
      const turn = helper.prepareReports();
      Helper.all.at(-1)!.ready();
      return turn;
    };
    vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
    let release = await start();
    Helper.answer = answer;
    expect(helper.verifyPaths(top.path, top.whole!)!(["plan.md"], [entry])).toBeUndefined();
    expect(Helper.all[0]!.stopped).toBe(true);
    release();
    // Nor is a file held without one, or a read kept whose release got none.
    release = await start();
    expect(helper.holdPath([top], file)).toBeUndefined();
    expect(Helper.all[1]).toMatchObject({ asked: ["file"], stopped: true });
    release();
    Helper.answer = 2;
    release = await start();
    const end = helper.holdPath([top], file)!;
    Helper.answer = answer;
    expect(end()).toBe(false);
    expect(Helper.all[2]).toMatchObject({ asked: ["file", "end"], stopped: true });
    release();
  });

  it("#6068: a refusal, or a path that is never one in the folder, is not taken for a missing answer", async () => {
    const turn = helper.prepareReports();
    Helper.all[0]!.ready();
    const release = await turn;
    const verify = helper.verifyPaths(top.path, top.whole!)!;
    expect(verify(["away.md"], [{ ...entry, dev: 9n }])).toBe(false);
    expect(verify([".."], [entry])).toBe(false);
    Helper.answer = 1;
    expect(verify(["plan.md"], [entry])).toBe(false);
    release();
  });
});
