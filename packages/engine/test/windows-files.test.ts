// Exercise the real worker and pipes. A small child in place of PowerShell can refuse a
// single file, stop answering, or ignore EOF without touching any attachment.
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import * as Threads from "node:worker_threads";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as Server from "../src/server.ts";
import { startEngine } from "../src/start.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createUploads, MAX_CONNECTION_UPLOADS } from "../src/tools/uploads.ts";
import {
  changeWindowsFile,
  prepareWindowsFiles,
  retainWindowsFiles,
} from "../src/tools/windows-files.ts";
import { ARCHIVED } from "../src/turns/commands.ts";
import { MAX_SENT_FILE_BYTES, MAX_TASK_FILE_BYTES } from "../src/wire/frames.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, SECRET } from "./socket.ts";

const workers: Threads.Worker[] = [];
let command: { shell: string; args: string[] } | undefined;
vi.mock("node:worker_threads", async (original) => {
  const threads = await original<typeof Threads>();
  return {
    ...threads,
    Worker: class extends threads.Worker {
      constructor(source: string, options: Threads.WorkerOptions) {
        super(source, { ...options, workerData: { ...options.workerData, ...command } });
        workers.push(this);
      }
    },
  };
});

// Start and close real engine records without opening a listener.
vi.mock("../src/server.ts", async (original) => ({
  ...(await original<typeof Server>()),
  startEngineServer: async () => ({ port: 0, close: async () => {} }),
}));

beforeEach(() => {
  if (process.platform !== "win32") vi.spyOn(realpathSync, "native").mockReturnValue("/");
});

afterEach(() => {
  vi.restoreAllMocks();
  workers.length = 0;
  command = undefined;
});

function ownHelper() {
  const release = retainWindowsFiles();
  onTestFinished(release);
  return release;
}

const change = () => changeWindowsFile({ path: "unused", file: "file", folder: "folder" });
const unavailable = expect.objectContaining({ code: "EIO" });

/** Record the child that answered, so ending just its worker cannot pass for stopping it. */
function helper(replies: (number | string)[], { ready = "READY", delay = 0, replyDelay = 0 } = {}) {
  const file = join(tempDir("engine-pipe-"), "pid");
  const calls = file + "-requests";
  const script = `
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(file)}, String(process.pid));
    const replies = ${JSON.stringify(replies)};
    setTimeout(() => console.log(${JSON.stringify(ready)}), ${delay});
    require("node:readline").createInterface({ input: process.stdin }).on("line", () => {
      fs.appendFileSync(${JSON.stringify(calls)}, "x");
      if (replies.length) setTimeout(() => console.log(replies.shift()), ${replyDelay});
    });
    // Stay alive even after EOF. The test's child will end on its own if a check fails.
    setTimeout(() => process.exit(1), 10000);
  `;
  command = { shell: process.execPath, args: ["-e", script] };
  const stopped = () => {
    const pid = Number(readFileSync(file, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(workers[0]?.threadId).toBe(-1);
  };
  return Object.assign(stopped, {
    started: () => existsSync(file),
    requests: () => (existsSync(calls) ? readFileSync(calls, "utf8").length : 0),
  });
}

function uploads() {
  const home = tempDir("engine-begin-");
  const record = testRecord();
  const taskId = taskIdOf(createTask(record));
  const owner = new AbortController();
  const files = createFileStore(home);
  const uploads = createUploads({ home, record, files, clock: manualClock(), sweep() {} });
  onTestFinished(() => uploads.close());
  const begin = (payload = {}, signal = owner.signal) =>
    uploads.callers["file.put.begin"]!({ taskId, name: "notes.txt", size: 1, ...payload }, signal);
  return { home, begin, close: uploads.close, record, taskId };
}

it.runIf(process.platform === "win32")(
  "#2112: simultaneous uploads share a slow start and recheck the task and available places",
  async () => {
    const release = ownHelper();
    const child = helper(Array(MAX_CONNECTION_UPLOADS).fill(1), { delay: 4_100 });
    const { begin, home, record, close } = uploads();
    const archived = taskIdOf(createTask(record, "second"));
    const wait = vi.spyOn(Atomics, "wait");
    const attempts = Array.from({ length: MAX_CONNECTION_UPLOADS + 1 }, () => begin());
    const other = begin({ taskId: archived });
    record.commit({ id: "archive", kind: "task.archive", payload: { taskId: archived }, at: 2000 });
    await setImmediate();
    expect(workers).toHaveLength(1);
    expect(wait).not.toHaveBeenCalled();
    expect(readdirSync(home)).toEqual([]);
    expect(child.requests()).toBe(0);

    const answers = await Promise.all(attempts);
    expect(answers.filter((answer) => "value" in answer)).toHaveLength(MAX_CONNECTION_UPLOADS);
    expect(answers.at(-1)).toEqual({
      refused: `At most ${MAX_CONNECTION_UPLOADS} files go up at once. Wait for one.`,
    });
    expect(await other).toEqual({ refused: ARCHIVED });
    expect(child.requests()).toBe(MAX_CONNECTION_UPLOADS);
    expect(wait).toHaveBeenCalledTimes(MAX_CONNECTION_UPLOADS);
    expect(wait.mock.calls[0]?.[3]).toBeLessThanOrEqual(2_000);
    expect(workers).toHaveLength(1);
    close();
    await release();
    child();
  },
);

it.runIf(process.platform === "win32")(
  "#2112: simultaneous connections cannot reserve the same task bytes during startup",
  async () => {
    const release = ownHelper();
    const child = helper([1]);
    const { begin, record, taskId, close } = uploads();
    const size = MAX_SENT_FILE_BYTES;
    const first = begin({ size });
    const second = begin({ size }, new AbortController().signal);
    for (let i = 0; i < MAX_TASK_FILE_BYTES / size - 1; i++) {
      const result = record.commit({
        id: `put-${i}`,
        kind: "file.put",
        payload: { taskId, name: "notes.txt", type: "text/plain", size, hash: "a".repeat(64) },
        at: 2000 + i,
      });
      expect(result.receipt.error).toBeNull();
    }
    expect(await first).toHaveProperty("value.uploadId");
    expect(await second).toEqual({ refused: "This task has no room for more files." });
    expect(child.requests()).toBe(1);
    close();
    await release();
    child();
  },
);

it.runIf(process.platform === "win32")(
  "#2112: a helper that misses its readiness deadline leaves staging untouched",
  async () => {
    const release = ownHelper();
    const child = helper([], { delay: 9_000 });
    const { home, begin } = uploads();
    // Shorten only the worker's startup deadline. No file may travel in this message.
    const post = Threads.Worker.prototype.postMessage;
    vi.spyOn(Threads.Worker.prototype, "postMessage").mockImplementationOnce(function (
      this: Threads.Worker,
      request,
    ) {
      expect(request).toEqual({ until: expect.any(Number) });
      post.call(this, { until: performance.now() + 1_500 });
    });
    await expect(begin()).rejects.toThrow(unavailable);
    await expect(begin()).rejects.toThrow(unavailable);
    expect(workers).toHaveLength(1);
    await release();
    child();
    expect(child.requests()).toBe(0);
    expect(readdirSync(home)).toEqual([]);
  },
);

it.runIf(process.platform === "win32")(
  "#2112: a synchronous change shares a launch already awaited by an upload",
  async () => {
    const release = ownHelper();
    const child = helper([1, 1]);
    const { begin, close } = uploads();
    const pending = begin();
    change();
    expect(await pending).toHaveProperty("value.uploadId");
    expect(workers).toHaveLength(1);
    expect(child.requests()).toBe(2);
    close();
    await release();
    child();
  },
);

it.runIf(process.platform === "win32")(
  "#2112: invalid, disconnected and closed uploads never launch the helper",
  async () => {
    const { home, begin, close } = uploads();
    expect(await begin({ name: "" })).toHaveProperty("refused");
    expect(await begin({ size: -1 })).toHaveProperty("refused");
    expect(await begin({ taskId: "gone" })).toHaveProperty("refused");
    expect(await begin({}, AbortSignal.abort())).toHaveProperty("refused");
    close();
    expect(await begin()).toHaveProperty("refused");
    expect(readdirSync(home)).toEqual([]);
    expect(workers).toHaveLength(0);
  },
);

it.runIf(process.platform === "win32")(
  "#2112: disconnect and close cancel their waits synchronously and the last owner stops startup",
  async () => {
    const first = ownHelper();
    const last = ownHelper();
    const child = helper([], { delay: 9_000 });
    const a = uploads();
    const b = uploads();
    const connection = new AbortController();
    const pending = a.begin();
    const disconnected = b.begin({}, connection.signal);
    const remaining = b.begin();
    await vi.waitFor(() => expect(child.started()).toBe(true), { timeout: 5_000 });
    const post = vi.spyOn(workers[0]!, "postMessage");
    a.close();
    connection.abort();
    const closing = { refused: "The engine is closing." };
    expect(await pending).toEqual(closing);
    expect(await disconnected).toEqual(closing);
    await first();
    expect(post).not.toHaveBeenCalled();
    b.close();
    expect(post).toHaveBeenCalledWith(null);
    expect(await remaining).toEqual(closing);
    await last();
    child();
    expect(child.requests()).toBe(0);
    expect(readdirSync(a.home)).toEqual([]);
    expect(readdirSync(b.home)).toEqual([]);
  },
);

it.runIf(process.platform === "win32")(
  "#2112: a failed helper launch refuses every waiting begin before creating a file",
  async () => {
    const release = ownHelper();
    command = { shell: join(tempDir("engine-missing-"), "absent.exe"), args: [] };
    const { home, begin } = uploads();
    const wait = vi.spyOn(Atomics, "wait");
    const attempts = [begin(), begin()];
    await Promise.all(attempts.map((result) => expect(result).rejects.toThrow(unavailable)));
    await expect(begin()).rejects.toThrow(unavailable);
    expect(wait).not.toHaveBeenCalled();
    expect(workers).toHaveLength(1);
    expect(readdirSync(home)).toEqual([]);
    await release();
    expect(workers[0]?.threadId).toBe(-1);
  },
);

const publish = () =>
  changeWindowsFile(
    { path: "temporary", folder: "folder", file: "1:2:123456700" },
    { path: "published", folder: "store" },
    { hash: "f".repeat(64), size: 1 },
  );

it("#2112: publication uses the creation time reported by the original file handle", async () => {
  const release = ownHelper();
  const stopped = helper(["1:1714147023123456700"]);
  expect(publish()).toBe("1:2:1714147023123456700");
  await release();
  stopped();
});

it.each(["1", "1:0", "1:1234567890123456789012", "1:2:3"])(
  "#2112: the worker refuses a publication result with a missing or invalid creation time (%s)",
  async (answer) => {
    const release = ownHelper();
    const stopped = helper([answer, "1:1714147023123456700"]);
    expect(publish).toThrow(unavailable);
    expect(publish).toThrow(unavailable);
    expect(stopped.requests()).toBe(1);
    await release();
    stopped();
  },
);

it("#2112: a result before READY cannot authorize a change", async () => {
  const release = ownHelper();
  const child = helper([1], { ready: "1" });
  expect(change).toThrow(unavailable);
  await release();
  child();
  expect(child.requests()).toBe(0);
});

it.runIf(process.platform === "win32")(
  "#2112: a malformed first change is never repeated by another waiting begin",
  async () => {
    const release = ownHelper();
    const child = helper(["bad", 1]);
    const { home, begin } = uploads();
    const answers = await Promise.allSettled([begin(), begin()]);
    expect(answers).toEqual([
      { status: "rejected", reason: unavailable },
      { status: "rejected", reason: unavailable },
    ]);
    await release();
    child();
    expect(child.requests()).toBe(1);
    expect(readdirSync(join(home, "uploads"))).toHaveLength(1);
  },
);

it.runIf(process.platform === "win32")(
  "#2112: a delayed change after readiness times out once and is never replayed",
  async () => {
    const release = ownHelper();
    const child = helper([1], { replyDelay: 2_500 });
    await prepareWindowsFiles(new AbortController().signal);
    const wait = vi.spyOn(Atomics, "wait");
    expect(change).toThrow(unavailable);
    expect(change).toThrow(unavailable);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait.mock.results[0]?.value).not.toBe("timed-out");
    await release();
    child();
    expect(child.requests()).toBe(1);
  },
);

it("#2112: shutdown still stops a live file helper if the worker misses its stop message", async () => {
  const release = ownHelper();
  const stopped = helper([1]);
  change();
  expect(stopped.requests()).toBe(1);
  vi.spyOn(workers[0]!, "postMessage").mockImplementation(() => {});
  await release();
  stopped();
});

it("#2112: a stuck worker must exit before the last release finishes", async () => {
  const release = ownHelper();
  // Hold the startup and stop messages. No child is started in this worker.
  vi.spyOn(Threads.Worker.prototype, "postMessage").mockImplementation(() => {});
  vi.spyOn(Atomics, "wait").mockReturnValueOnce("timed-out");
  expect(change).toThrow(unavailable);
  const worker = workers[0]!;
  const exited = vi.fn();
  worker.once("exit", exited);
  await release();
  expect(exited).toHaveBeenCalledOnce();
  expect(worker.threadId).toBe(-1);
});

it("#2112: a failed launch wakes the caller and a batch waits only once", async () => {
  const release = ownHelper();
  command = { shell: join(tempDir("engine-missing-"), "absent.exe"), args: [] };
  const wait = vi.spyOn(Atomics, "wait");
  for (let i = 0; i < 16; i++) expect(change).toThrow(unavailable);
  expect(workers).toHaveLength(1);
  expect(wait).toHaveBeenCalledTimes(1);
  expect(wait.mock.calls[0]?.[3]).toBeLessThanOrEqual(4_000);
  expect(wait.mock.results[0]?.value).not.toBe("timed-out");
  await release();
  expect(workers[0]?.threadId).toBe(-1);
});

it("#2112: a synchronous launch error wakes the caller and a fresh engine can retry", async () => {
  const release = ownHelper();
  command = { shell: "invalid\0path", args: [] };
  const wait = vi.spyOn(Atomics, "wait");
  expect(change).toThrow(unavailable);
  expect(wait.mock.results[0]?.value).not.toBe("timed-out");
  await setImmediate();
  expect(change).toThrow(unavailable);
  expect(wait).toHaveBeenCalledTimes(1);
  await release();
  ownHelper();
  helper([1]);
  change();
  expect(workers).toHaveLength(2);
});

it("#2112: the worker cancels a stalled change before the engine's guard expires", async () => {
  const release = ownHelper();
  const stopped = helper([1]);
  change();
  const wait = vi.spyOn(Atomics, "wait");
  expect(change).toThrow(unavailable);
  expect(change).toThrow(unavailable);
  expect(wait).toHaveBeenCalledTimes(1);
  expect(wait.mock.calls[0]?.[3]).toBeLessThanOrEqual(2_000);
  expect(wait.mock.results[0]?.value).not.toBe("timed-out");
  await release();
  stopped();
});

it("#2112: the engine cancels a request even when its own wait expires first", async () => {
  const release = ownHelper();
  const stopped = helper([1]);
  change();
  vi.spyOn(Atomics, "wait").mockReturnValueOnce("timed-out");
  expect(change).toThrow(unavailable);
  await release();
  stopped();
});

it("#2112: busy and refused files leave the helper available until its last owner closes", async () => {
  const first = ownHelper();
  const last = ownHelper();
  const stopped = helper([2, 3, 1]);
  expect(change).toThrow(expect.objectContaining({ code: "EBUSY" }));
  expect(change).toThrow(expect.objectContaining({ code: "EPERM" }));
  await first();
  change();
  expect(workers).toHaveLength(1);
  await last();
  stopped();
});

it.runIf(process.platform === "win32")(
  "#2112: closing the last Windows engine waits for its file worker",
  async () => {
    const start = async () => {
      const engine = await startEngine({
        home: tempDir("engine-worker-"),
        ownerSecret: SECRET,
        agents: new Map(),
        env: {},
      });
      onTestFinished(() => engine.close());
      return engine;
    };
    const first = await start();
    const last = await start();
    const folder = tempDir("engine-file-");
    const path = join(folder, "notes");
    writeFileSync(path, "notes");
    const identity = (name: string) => {
      const { dev, ino, birthtimeNs } = lstatSync(name, { bigint: true });
      return `${dev}:${ino}:${birthtimeNs}`;
    };
    const listening = process.stderr.listenerCount("error");
    await prepareWindowsFiles(new AbortController().signal);
    changeWindowsFile({ path, folder: identity(folder), file: identity(path) });
    expect(process.stderr.listenerCount("error")).toBe(listening);
    expect(workers).toHaveLength(1);
    await first.close();
    await first.close();
    expect(workers[0]?.threadId).toBeGreaterThan(0);
    await last.close();
    expect(workers[0]?.threadId).toBe(-1);
  },
  90_000,
);
