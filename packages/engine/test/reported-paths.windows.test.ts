import { execFileSync, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import type * as Promises from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type * as Threads from "node:worker_threads";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as holdWindows from "../src/bots/hold-windows.ts";
import { changeNamer, LINK_LOOKUPS, NAME_LOOKUPS, type NamedReport } from "../src/turns/changes.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";

// Each path the file system is asked about while a test keeps them; and paths a test has another
// entry looked at for, as when a name comes to mean another entry.
const asked = vi.hoisted(() => ({
  paths: undefined as string[] | undefined,
  instead: new Map<string, string>(),
  reading: undefined as ((at: string, opening?: boolean) => void) | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const kept = <T extends (path: Fs.PathLike, ...rest: never[]) => unknown>(call: T): T =>
    ((path: Fs.PathLike, ...rest: never[]) => {
      asked.paths?.push(String(path));
      asked.reading?.(String(path));
      return call(path, ...rest);
    }) as T;
  const look = original.lstatSync as (path: Fs.PathLike, ...rest: never[]) => unknown;
  const calls = {
    lstatSync: kept(((path: Fs.PathLike, ...rest: never[]) =>
      look(asked.instead.get(String(path)) ?? path, ...rest)) as typeof original.lstatSync),
    statSync: kept(original.statSync),
    realpathSync: Object.assign(kept(original.realpathSync), {
      native: kept(original.realpathSync.native),
    }),
  };
  return { ...original, ...calls, default: { ...original, ...calls } };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof Promises>();
  const opendir: typeof original.opendir = (path, options) => {
    asked.reading?.(String(path), true);
    return original.opendir(path, options);
  };
  return { ...original, opendir, default: { ...original, opendir } };
});

/** The paths the file system was asked about while `run` ran. */
function askedWhile(run: () => void): string[] {
  asked.paths = [];
  onTestFinished(() => void (asked.paths = undefined));
  run();
  const paths = asked.paths;
  asked.paths = undefined;
  return paths;
}

/**
 * The folder's short (8.3) spelling as Windows gives it, the path itself where none is made. The
 * path goes to PowerShell as a value, never as code.
 */
const shortOf = (folder: string): string =>
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:FOLDER).ShortPath",
    ],
    { encoding: "utf8", env: { ...process.env, FOLDER: folder } },
  ).trim();

/**
 * What cmd's `type` prints of the file at `path`, as Windows itself opens it. The path goes to cmd
 * in a variable, quoted, never as a command.
 */
const typed = (path: string): string =>
  spawnSync(process.env.ComSpec ?? "cmd.exe", ['/d /c type "%FILE%"'], {
    encoding: "utf8",
    env: { ...process.env, FILE: path },
    windowsVerbatimArguments: true,
  }).stdout;

/** A bot's folder with a long name, a folder beside it, and how a session there names a path. */
function place() {
  const parent = realpathSync.native(tempDir("engine-names-"));
  const folder = join(parent, "a-long-bot-folder");
  const away = join(parent, "a-long-away-folder");
  mkdirSync(folder);
  mkdirSync(join(away, "deeper~1"), { recursive: true });
  const named = changeNamer(folder, []);
  return { parent, folder, away, name: (path: string) => named({ path, kind: "changed" }) };
}

const inside = (path: string) => ({ path, kind: "changed" });
const outside = (path: string) => ({ path, kind: "changed", outside: true });

function useFolderHelper(script: string): void {
  vi.resetModules();
  vi.doMock("node:worker_threads", async (load) => {
    const threads = await load<typeof Threads>();
    return {
      ...threads,
      Worker: class extends threads.Worker {
        constructor(code: string, options: Threads.WorkerOptions) {
          super(code, {
            ...options,
            workerData: Buffer.from(script, "utf16le").toString("base64"),
          });
        }
      },
    };
  });
  onTestFinished(() => {
    vi.doUnmock("node:worker_threads");
    vi.resetModules();
  });
}

/** As an engine opens, once its helper is ready. */
async function readyReads(helper: typeof holdWindows) {
  const close = helper.prepareFolderReads();
  await helper.afterFolderRequests(() => undefined);
  return close;
}

describe.runIf(process.platform === "win32")("the Windows folder helper", () => {
  it("#2111 F-033: gives a cold search its full walk and shares the helper with another search", async () => {
    const { createBot, searchBotFolder, WORKSPACE_SEARCH_MAX_MS } =
      await import("../src/bots/index.ts");
    const root = tempDir("engine-search-");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    writeFileSync(join(root, id, "report.txt"), "");
    let time = 0;
    const first = searchBotFolder(root, id, "report", 10, { now: () => time });
    // The helper hasn't answered yet. Starting it can take longer than the whole walk.
    time += WORKSPACE_SEARCH_MAX_MS + 1;
    const second = searchBotFolder(root, id, "report", 10);
    const found = { hits: [{ path: "report.txt", name: "report.txt" }], complete: true };
    expect(await Promise.all([first, second])).toEqual([found, found]);
  });

  it("#2111: listing and searching keep the folder open through the last file lookup", async () => {
    const helper = await import("../src/bots/hold-windows.ts");
    const { createBot, listBotFolder, searchBotFolder } = await import("../src/bots/index.ts");
    const root = tempDir("engine-list-");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const folder = join(root, id, "notes");
    const file = join(folder, "plan.md");
    mkdirSync(folder);
    writeFileSync(file, "plan");
    const close = await readyReads(helper);
    const { holdFolder } = helper;
    const calls: string[] = [];
    const hold = vi.spyOn(helper, "holdFolder").mockImplementation(async (folders) => {
      const end = await holdFolder(folders);
      if (!end || folders.at(-1)?.path !== folder) return end;
      calls.push("held");
      return async () => {
        calls.push("end");
        return end();
      };
    });
    asked.reading = (at, opening) => {
      if (at === folder && opening) calls.push("folder");
      if (at === file) calls.push("file");
    };
    try {
      expect(await listBotFolder(root, id, "notes", null, 10)).toMatchObject({
        entries: [{ name: "plan.md", size: 4 }],
      });
      expect(calls).toEqual(["held", "folder", "folder", "file", "file", "end"]);
      calls.length = 0;
      expect(await searchBotFolder(root, id, "plan", 10)).toMatchObject({
        hits: [{ path: "notes/plan.md" }],
      });
      expect(calls).toEqual(["held", "folder", "file", "end"]);
    } finally {
      asked.reading = undefined;
      hold.mockRestore();
      await close();
    }
  });

  it("#2111: pages past consecutive unchecked files and returns only a listed name as the next mark", async () => {
    const helper = await import("../src/bots/hold-windows.ts");
    const { createBot, listBotFolder } = await import("../src/bots/index.ts");
    const root = tempDir("engine-pages-");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const folder = join(root, id, "notes");
    mkdirSync(folder);
    const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    for (const name of names) writeFileSync(join(folder, name), "plan");
    const close = await readyReads(helper);
    const check = vi
      .spyOn(helper, "checkFolderFile")
      .mockImplementation(async (_folders, name) => name === "c" || name === "f");
    try {
      const page = (after: string | null) => listBotFolder(root, id, "notes", after, 1);
      const first = await page(null);
      expect(first).toMatchObject({ entries: [{ name: "c", path: "notes/c" }], next: "c" });
      const second = await page(first.next);
      expect(second).toMatchObject({ entries: [{ name: "f", path: "notes/f" }], next: "f" });
      expect(await page(second.next)).toEqual({ entries: [], next: null });
      expect(check.mock.calls.map(([, name]) => name)).toEqual(names);
    } finally {
      check.mockRestore();
      await close();
    }
  });

  it("#2111: the workspace page used for @ suggestions and search omit files the helper cannot check", async () => {
    const root = tempDir("engine-checked-");
    const skipped = "first.txt";
    const kept = "second.txt";
    useFolderHelper(`
      [Console]::Out.WriteLine('ready')
      while ($null -ne ($line = [Console]::In.ReadLine())) {
        $words = $line.Split(' ')
        $result = 1
        if ($words[0] -eq 'check' -and $words[-1] -eq '${Buffer.from(skipped, "utf16le").toString("base64")}') { $result = 0 }
        [Console]::Out.WriteLine("$($words[1]) $result")
      }
    `);
    const helper = await import("../src/bots/hold-windows.ts");
    const { botPathFacts, createBot, listBotFolder, searchBotFolder } =
      await import("../src/bots/index.ts");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const folder = join(root, id, "notes");
    mkdirSync(folder);
    for (const file of [skipped, kept]) writeFileSync(join(folder, file), "plan");
    const close = await readyReads(helper);
    try {
      expect(botPathFacts(root, id, [`notes/${skipped}`, `notes/${kept}`])).toMatchObject([
        { unsure: true },
        { size: 4 },
      ]);
      const wait = vi.spyOn(Atomics, "wait");
      try {
        expect(await listBotFolder(root, id, "notes", null, 10)).toMatchObject({
          entries: [{ name: kept, kind: "file" }],
          next: null,
        });
        expect(await listBotFolder(root, id, "notes", null, 1)).toMatchObject({
          entries: [{ name: kept, kind: "file" }],
          next: null,
        });
        expect(await searchBotFolder(root, id, ".txt", 1)).toEqual({
          hits: [{ path: `notes/${kept}`, name: kept }],
          complete: false,
        });
        expect(wait).not.toHaveBeenCalled();
      } finally {
        wait.mockRestore();
      }
    } finally {
      await close();
    }
  });

  it("#2111: the first preview after an idle stop waits for a slow startup off the engine thread", async () => {
    const root = realpathSync.native(tempDir("engine-idle-"));
    const resume = join(root, "resume");
    writeFileSync(resume, "");
    useFolderHelper(`
      while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(10) }
      [Console]::Out.WriteLine('ready')
      while ($null -ne ($line = [Console]::In.ReadLine())) {
        $key = $line.Split(' ')[1]
        [Console]::Out.WriteLine("$key 1")
      }
    `);
    const helper = await import("../src/bots/hold-windows.ts");
    const { createBot } = await import("../src/bots/index.ts");
    const { botReaders } = await import("../src/bots/work.ts");
    const { id: botId } = createBot(root, { id: "bot-1", name: "Bot", agent: "codex" });
    const path = "report.txt";
    writeFileSync(join(root, botId, path), "one");
    const readers = botReaders({ record: testRecord(recordPath()), botsRoot: root });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const close = await readyReads(helper);
    vi.advanceTimersByTime(10_001);
    vi.useRealTimers();
    unlinkSync(resume);
    const wait = vi.spyOn(Atomics, "wait");
    try {
      const preview = readers["bot.workspace.file"]!({ botId, path }, new AbortController().signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(wait).not.toHaveBeenCalled();
      writeFileSync(resume, "");
      expect(await preview).toMatchObject({ value: { bytes: "b25l" } });
    } finally {
      wait.mockRestore();
      writeFileSync(resume, "");
      await close();
    }
  });

  it("#2111: a cold turn starts the helper before its report and keeps it through idle gaps", async () => {
    const root = realpathSync.native(tempDir("engine-reports-"));
    const starts = join(root, "starts");
    const resume = join(root, "resume");
    writeFileSync(resume, "");
    useFolderHelper(`
      [IO.File]::AppendAllText('${starts.replaceAll("'", "''")}', 's')
      while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(10) }
      [Console]::Out.WriteLine('ready')
      while ($null -ne ($line = [Console]::In.ReadLine())) {
        $key = $line.Split(' ')[1]
        [Console]::Out.WriteLine("$key 1")
      }
    `);
    const helper = await import("../src/bots/hold-windows.ts");
    const { prepareReports } = helper;
    const { changeNamer } = await import("../src/turns/changes.ts");
    const name = changeNamer(root, []);
    const change = { path: "notes.md", kind: "changed" as const };
    writeFileSync(join(root, change.path), "Plan");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const close = await readyReads(helper);
    const wait = vi.spyOn(Atomics, "wait");
    try {
      vi.advanceTimersByTime(10_001);
      unlinkSync(resume);
      const ready = prepareReports();
      await vi.waitFor(() => expect(readFileSync(starts, "utf8")).toBe("ss"), { timeout: 3000 });
      expect(wait).not.toHaveBeenCalled();
      writeFileSync(resume, "");
      const first = await ready;
      const second = await prepareReports();
      try {
        first();
        vi.advanceTimersByTime(10_001);
        expect(name.report([change], "item").changes).toEqual([change]);
        expect(readFileSync(starts, "utf8")).toBe("ss");
      } finally {
        second();
      }
      vi.advanceTimersByTime(10_001);
      const last = await prepareReports();
      last();
      expect(readFileSync(starts, "utf8")).toBe("sss");
    } finally {
      wait.mockRestore();
      writeFileSync(resume, "");
      await close();
    }
  });

  for (const [when, request] of [
    ["disconnect during the first hold", 1],
    ["a late nested hold", 3],
    ["a late release", 4],
  ] as const) {
    it(`#2111 F-033: stops on ${when} and closes the handle even after answering`, async () => {
      const root = realpathSync.native(tempDir("engine-search-"));
      const held = join(root, "held");
      const resume = join(root, "resume");
      // Hold an exclusive file until the matching end. Delay one reply until the test
      // lets it through, so the engine must answer while the child still has the file.
      useFolderHelper(`
        [Console]::Out.WriteLine('ready')
        $n = 0
        while ($null -ne ($line = [Console]::In.ReadLine())) {
          $op, $key = $line.Split(' ')[0,1]
          # Only count folder holds and releases when choosing which reply to delay.
          if ($op -eq 'check') { [Console]::Out.WriteLine("$key 1"); continue }
          if ($op -eq 'folder') {
            $held = [IO.File]::Create('${held.replaceAll("'", "''")}')
            $opened = $key
          }
          $n++
          if ($n -eq ${request}) {
            [IO.File]::WriteAllText('${join(root, "waiting").replaceAll("'", "''")}', 'waiting')
            while (![IO.File]::Exists('${resume.replaceAll("'", "''")}')) { [Threading.Thread]::Sleep(10) }
          }
          if ($op -eq 'end' -and $key -eq $opened) { $held.Dispose() }
          [Console]::Out.WriteLine("$key 1")
        }
      `);
      const helper = await import("../src/bots/hold-windows.ts");
      const { holdFolder } = helper;
      const { createBot } = await import("../src/bots/index.ts");
      const { botReaders, taskFileReaders } = await import("../src/bots/work.ts");
      const { id: botId } = createBot(root, { id: "bot-1", name: "Bot", agent: "codex" });
      const path = "report.txt";
      writeFileSync(join(root, botId, path), "one");
      mkdirSync(join(root, botId, "nested"));
      writeFileSync(join(root, botId, "nested", path), "two");
      const dbPath = recordPath();
      const record = testRecord(dbPath);
      const taskId = taskIdOf(createTask(record));
      const db = new DatabaseSync(dbPath);
      try {
        db.prepare(
          "INSERT INTO task_changes (task_id, path, outside, change, turn_id, changed_at) VALUES (?, ?, 0, 'made', 'turn', 1)",
        ).run(taskId, path);
      } finally {
        db.close();
      }
      const readers = botReaders({ record, botsRoot: root });
      const tasks = taskFileReaders({ record, botsRoot: root });
      const connection = new AbortController();
      const other = new AbortController().signal;
      const close = await readyReads(helper);
      // Follow the real release of the stalled folder. In the nested cases the root
      // has already closed by the time the helper signals that it is waiting.
      const released = Promise.withResolvers<boolean>();
      const depth = request === 1 ? 1 : 2;
      const hold = vi.spyOn(helper, "holdFolder").mockImplementation(async (folders) => {
        const end = await holdFolder(folders);
        if (!end || folders.length !== depth) return end;
        return async () => {
          const confirmed = await end();
          released.resolve(confirmed);
          return confirmed;
        };
      });
      const wait = vi.spyOn(Atomics, "wait");
      try {
        const search = readers["bot.workspace.search"]!(
          { botId, query: "report" },
          connection.signal,
        );
        await vi.waitFor(() => expect(readFileSync(join(root, "waiting"), "utf8")).toBe("waiting"));
        // A second connection can queue its reads without blocking this one or needing a retry.
        const otherReads = Promise.all([
          readers["bot.workspace.file"]!({ botId, path }, other),
          tasks["task.files.file"]!({ taskId, path }, other),
          tasks["task.files"]!({ taskId }, other),
        ]);
        if (request === 1) connection.abort();
        let answer: Awaited<typeof search> | undefined;
        void Promise.resolve(search).then((result) => (answer = result));
        const hits = request === 1 ? [] : [{ name: path, path }];
        await vi.waitFor(() => expect(answer).toEqual({ value: { hits, complete: false } }), {
          timeout: request === 1 ? 500 : 3000,
        });
        expect(wait).not.toHaveBeenCalled();
        expect(() => readFileSync(held)).toThrow(expect.objectContaining({ code: "EBUSY" }));
        writeFileSync(resume, "");
        const timeout = setTimeout(() => released.reject(new Error("No folder release")), 5_000);
        expect(await released.promise.finally(() => clearTimeout(timeout))).toBe(true);
        expect(readFileSync(held)).toHaveLength(0);
        expect(await otherReads).toMatchObject([
          { value: { bytes: "b25l" } },
          { value: { bytes: "b25l" } },
          { value: { files: [{ size: 3 }] } },
        ]);
        const check = vi.spyOn(helper, "verifyPaths").mockReturnValue(() => false);
        try {
          expect(await tasks["task.files"]!({ taskId }, other)).toEqual({
            value: { files: [], unchecked: 1, complete: true, next: null },
          });
          expect(await tasks["task.files.file"]!({ taskId, path }, other)).toEqual({
            refused: "The bot can't read this file.",
          });
        } finally {
          check.mockRestore();
        }
        expect(await tasks["task.files"]!({ taskId }, other)).toMatchObject({
          value: { files: [{ size: 3 }] },
        });
      } finally {
        hold.mockRestore();
        wait.mockRestore();
        writeFileSync(resume, "");
        await close();
      }
    });
  }

  for (const mode of ["refusal", "bad reply", "timeout", "shutdown"] as const) {
    it(`#2111 F-033: the helper releases its file on ${mode} without blocking the engine`, async () => {
      const root = tempDir("engine-holder-");
      const file = join(root, "held");
      // A real child keeps the file open even after stdin closes. Replacing only its
      // script exercises the worker, the pipe and the child's process handle.
      const script = `
        $held = [IO.File]::Create('${file.replaceAll("'", "''")}')
        [Console]::Out.WriteLine('ready')
        if ($null -ne ($request = [Console]::In.ReadLine())) {
          $id = $request.Split(' ')[1]
          if ('${mode}' -eq 'bad reply') { [Console]::Out.WriteLine('bad') }
          if ('${mode}' -eq 'refusal') { [Console]::Out.WriteLine("$id 0") }
        }
        Start-Sleep -Seconds 12
      `;
      useFolderHelper(script);
      const helper = await import("../src/bots/hold-windows.ts");
      const { createBot, searchBotFolder } = await import("../src/bots/index.ts");
      const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
      writeFileSync(join(root, id, "report.txt"), "");
      const close = await readyReads(helper);
      const wait = vi.spyOn(Atomics, "wait");
      try {
        expect(lstatSync(file).isFile()).toBe(true);
        expect(() => readFileSync(file)).toThrow();
        if (mode !== "shutdown") {
          const stopped = { hits: [], complete: false };
          expect(await searchBotFolder(root, id, "report", 10)).toEqual(stopped);
          if (mode !== "refusal") {
            // Failure must free the file even while the engine stays open. A second
            // search during the retry delay still has no verified result.
            await vi.waitFor(() => expect(readFileSync(file)).toHaveLength(0));
            expect(await searchBotFolder(root, id, "report", 10)).toEqual(stopped);
          }
          expect(wait).not.toHaveBeenCalled();
        }
      } finally {
        wait.mockRestore();
        await close();
      }
      unlinkSync(file);
    });
  }

  it("#6068: with a real helper that starts slowly, a turn's file stays closed until it is ready, then opens", async () => {
    vi.resetModules();
    // The engine's own script, twelve seconds late: past the five that the turn waits.
    vi.doMock("node:worker_threads", async (load) => {
      const threads = await load<typeof Threads>();
      return {
        ...threads,
        Worker: class extends threads.Worker {
          constructor(code: string, options: Threads.WorkerOptions) {
            const script = Buffer.from(String(options.workerData), "base64").toString("utf16le");
            super(code, {
              ...options,
              workerData: Buffer.from(
                `[Threading.Thread]::Sleep(12000)\n${script}`,
                "utf16le",
              ).toString("base64"),
            });
          }
        },
      };
    });
    onTestFinished(() => {
      vi.doUnmock("node:worker_threads");
      vi.resetModules();
    });
    const { prepareFolderReads, prepareReports } = await import("../src/bots/hold-windows.ts");
    const { changeNamer } = await import("../src/turns/changes.ts");
    const { botPathFacts, createBot, listBotFolder } = await import("../src/bots/index.ts");
    const { botReaders } = await import("../src/bots/work.ts");
    const root = realpathSync.native(tempDir("engine-slow-"));
    const { id: botId } = createBot(root, { id: "bot-1", name: "Bot", agent: "codex" });
    const folder = join(root, botId);
    const away = tempDir("engine-slow-away-");
    const path = "report.txt";
    writeFileSync(join(folder, path), "one");
    writeFileSync(join(away, "secret.txt"), "two");
    symlinkSync(away, join(folder, "link"), "junction");
    const readers = botReaders({ record: testRecord(recordPath()), botsRoot: root });
    const close = prepareFolderReads();
    const release = await prepareReports();
    const wait = vi.spyOn(Atomics, "wait");
    try {
      const facts = () => botPathFacts(root, botId, [path]);
      const { dev, ino } = lstatSync(join(folder, path), { bigint: true });
      const id = `${dev}:${ino}`;
      const unchecked = [{ size: null, linked: false, unsure: true, unchecked: true, id }];
      expect(facts()).toEqual(unchecked);
      const { changes } = changeNamer(folder, []).report(
        [
          { path, kind: "changed" },
          { path: "link/secret.txt", kind: "changed" },
        ],
        "item",
      );
      expect(changes).toEqual([
        { path, kind: "changed", unchecked: id },
        { path: "secret.txt", kind: "changed", outside: true },
      ]);
      expect(wait).not.toHaveBeenCalled();
      // The preview and the folder wait for the helper, and only then give the file.
      const reads = Promise.all([
        readers["bot.workspace.file"]!({ botId, path }, new AbortController().signal),
        listBotFolder(root, botId, "", null, 10),
      ]);
      expect(facts()).toEqual(unchecked);
      const [preview, list] = await reads;
      expect(preview).toMatchObject({ value: { bytes: "b25l" } });
      expect(list.entries).toContainEqual(expect.objectContaining({ path, size: 3 }));
      expect(facts()).toEqual([{ size: 3, linked: false, id }]);
    } finally {
      wait.mockRestore();
      release();
      await close();
    }
  }, 40_000);

  it("#6068: the checks of one folder's files end after thirty seconds in all", async () => {
    const helper = await import("../src/bots/hold-windows.ts");
    const { createBot, listBotFolder } = await import("../src/bots/index.ts");
    const root = tempDir("engine-slow-page-");
    const { id } = createBot(root, { name: "Ada", job: "", agent: "codex" });
    const folder = join(root, id, "notes");
    mkdirSync(folder);
    const names = Array.from({ length: 20 }, (_, at) => `${String(at).padStart(2, "0")}.md`);
    for (const name of names) writeFileSync(join(folder, name), "plan");
    const close = await readyReads(helper);
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const check = vi.spyOn(helper, "checkFolderFile").mockImplementation(async () => {
      now += 4_000;
      return true;
    });
    try {
      const { entries } = await listBotFolder(root, id, "notes", null, 20);
      expect(entries.map(({ name }) => name)).toEqual(names.slice(0, 8));
      expect(check).toHaveBeenCalledTimes(8);
    } finally {
      check.mockRestore();
      clock.mockRestore();
      await close();
    }
  });
});

describe.runIf(process.platform === "win32")("a reported path on Windows", () => {
  // As while a run reports: the helper answers each check, so a path in the folder has no
  // `unchecked`. The tests above closed this same helper, and a closed one answers nothing.
  beforeAll(async () => {
    const close = await readyReads(holdWindows);
    const release = await holdWindows.prepareReports();
    expect(await holdWindows.onceHelperAnswers(() => true), "the helper gave no answer").toBe(true);
    return async () => {
      release();
      await close();
    };
  }, 40_000);

  it("#2111: names the bot's folder by its short name, and with each folder above it in another case", () => {
    const { folder, name } = place();
    const short = shortOf(folder);
    expect(short, "this disk makes no short names").not.toBe(folder);
    expect(name(`${short}\\notes.md`)).toEqual(inside("notes.md"));
    const drive = folder.charAt(0).toLowerCase();
    expect(name(`${drive}${folder.slice(1).toUpperCase()}\\Out\\Notes.md`)).toEqual(
      inside("Out/Notes.md"),
    );
  });

  it("#2111: names the folder by its short name when it is given through a link to the folder above it", () => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const real = join(parent, "a-long-real-folder");
    mkdirSync(join(real, "bot"), { recursive: true });
    symlinkSync(real, join(parent, "linked"), "junction");
    const short = shortOf(real);
    expect(short, "this disk makes no short names").not.toBe(real);
    // The bot's folder is a real one; its two names part at the folder above it, each with its own
    // entry there.
    const named = changeNamer(join(parent, "linked", "bot"), [join(real, "bot")]);
    expect(named({ path: `${short}\\bot\\notes.md`, kind: "changed" })).toEqual(inside("notes.md"));
  });

  it("#2111: names a path by another name of the bot's folder only while that name leads to the folder, looked up once a report and never through a link", () => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const first = join(parent, "first");
    const second = join(parent, "second");
    const via = join(parent, "via");
    mkdirSync(join(first, "bot"), { recursive: true });
    symlinkSync(first, via, "junction");
    // The bot's folder through a link to the folder above it, and its other name, the link resolved.
    const folder = join(via, "bot");
    const other = realpathSync.native(folder);
    expect(other).toBe(join(first, "bot"));
    const own = lstatSync(folder, { bigint: true }).ino;
    // A short (8.3) name of the folder above the other name, whether or not this volume makes them.
    const short = join(parent, "FIRST~1");
    onTestFinished(() => asked.instead.clear());
    asked.instead.set(short, first);
    // Each folder from a path's root down to the path, as a walk looks at them.
    const down = (path: string): string[] =>
      dirname(path) === path ? [] : [...down(dirname(path)), path];
    // The other name told: each folder on its way, then each above it again from the top once the
    // walk ends.
    const told = [...down(other), ...down(first)];
    const walked = (name: string) => [folder, join(folder, name), folder];
    const named = changeNamer(folder, [other]);
    const report = (item: string, ...paths: string[]) => {
      const changes = paths.map((path) => ({ path, kind: "changed" }));
      let made: NamedReport | undefined;
      const looked = askedWhile(() => (made = named.report(changes, item)));
      return { ...(made as NamedReport), looked };
    };
    // While it leads to the folder, it is looked up once in a report, and by a short name of the
    // folder above it, which is looked up there.
    const r1 = report("i1", join(other, "a.md"), join(other, "b.md"), join(short, "bot", "c.md"));
    expect(r1.changes).toEqual(["a.md", "b.md", "c.md"].map(inside));
    expect(r1.looked).toEqual([
      ...told,
      ...walked("a.md"),
      ...walked("b.md"),
      ...[short, via, short, first],
      ...walked("c.md"),
    ]);
    // Its parts count toward those a session looks at: with just as many left, it is looked up, and
    // the path's walk is past them; then it is not, and a path by it is outside.
    const spent = changeNamer(folder, [other]);
    for (let left = LINK_LOOKUPS - down(other).length; left > 0; left -= 1000) {
      const parts = Array.from({ length: Math.min(left, 1000) }, () => "x");
      expect(spent({ path: join(folder, ...parts), kind: "made" })?.outside).toBeUndefined();
    }
    let past: unknown[] = [];
    const last = () => spent({ path: join(other, "a.md"), kind: "changed" });
    expect(askedWhile(() => (past = [last(), last()]))).toEqual(told);
    expect(past).toEqual([outside("a.md"), outside("a.md")]);
    // The folder above the bot's takes another name and the link leads there, so the bot's folder
    // stays the same; another folder takes the other name.
    rmdirSync(via);
    renameSync(first, second);
    symlinkSync(second, via, "junction");
    mkdirSync(join(first, "bot"), { recursive: true });
    expect(lstatSync(folder, { bigint: true }).ino).toBe(own);
    // For the same item, it is looked up once in a report, and a path by it in any spelling is
    // outside; one by the bot's folder is in it.
    const r2 = report(
      "i1",
      join(other, "a.md"),
      join(other, "d.md"),
      join(short, "bot", "c.md"),
      join(folder, "e.md"),
    );
    expect(r2.changes).toEqual([outside("a.md"), outside("d.md"), outside("c.md"), inside("e.md")]);
    expect(r2.looked).toEqual([...told, ...walked("e.md")]);
    let leads: boolean[] = [];
    expect(askedWhile(() => (leads = [r2.leads(other), r2.leads(folder)]))).toEqual([]);
    expect(leads).toEqual([false, true]);
    // Asked of a report that gave no path by it, as for its detail, it is looked up then, once.
    const r3 = report("i2");
    expect(r3.looked).toEqual([]);
    expect(askedWhile(() => (leads = [r3.leads(other), r3.leads(other)]))).toEqual(told);
    expect(leads).toEqual([false, false]);
    // A link to the bot's folder's own takes the place of the folder above it: nothing past the link
    // is looked at, and a path by it is outside.
    rmdirSync(join(first, "bot"));
    rmdirSync(first);
    symlinkSync(second, first, "junction");
    const r4 = report("i3", join(other, "a.md"));
    expect(r4.changes).toEqual([outside("a.md")]);
    expect(r4.looked).toEqual(down(first));
  });

  it("#2111: looks up a name only in the folders above the bot's, never through a link, and at most a few a session", () => {
    const { parent, folder, away, name } = place();
    // A link named as a short name, to the bot's own folder.
    symlinkSync(folder, join(parent, "linked~1"), "junction");
    const otherDrive = folder.startsWith("Z") ? "Y" : "Z";
    // Another drive or computer is not looked at at all.
    const elsewhere = [`${otherDrive}:\\x~1\\a.md`, "\\\\server.invalid\\share\\x~1\\a.md"];
    expect(askedWhile(() => elsewhere.forEach(name))).toEqual([]);
    const reported = [
      `${away}\\deeper~1\\a.md`,
      `${shortOf(away)}\\deeper~1\\b.md`,
      `${parent}\\linked~1\\c.md`,
      ...Array.from({ length: 10_000 }, (_, n) => `${parent}\\X${n}~1\\d.md`),
    ];
    let named: unknown[] = [];
    const paths = askedWhile(() => (named = reported.map(name)));
    expect(named.slice(0, 3)).toEqual([outside("a.md"), outside("b.md"), outside("c.md")]);
    expect(named.every((each) => (each as { outside?: true }).outside)).toBe(true);
    // Each is an entry of a folder above the bot's, never one below a folder the report names.
    const above = new Set<string>();
    for (let at = folder; dirname(at) !== at; at = dirname(at)) above.add(dirname(at));
    expect(paths.filter((path) => !above.has(dirname(path)))).toEqual([]);
    expect(paths.length).toBeLessThanOrEqual(2 * NAME_LOOKUPS);
  });

  it("#2111: looks up again, once in each later report, a name found to be the bot's folder or one above it, and names a path by it outside once it is another entry", () => {
    const { parent, folder, away } = place();
    onTestFinished(() => asked.instead.clear());
    // The bot's folder in another case, which a folder beside it may come to have where the folder
    // above tells case apart; by a short name, which may come to be another's; and the folder above
    // it in another case.
    const cased = join(parent, "A-LONG-BOT-FOLDER");
    const short = join(parent, "A-LONG~1");
    const above = join(dirname(parent), basename(parent).toUpperCase());
    // The short name is the bot's folder's, whether or not this volume makes short names.
    asked.instead.set(short, folder);
    const named = changeNamer(folder, []);
    const reported = [
      join(cased, "a.md"),
      join(cased, "b.md"),
      join(short, "c.md"),
      join(above, basename(folder), "d.md"),
      join(folder, "e.md"),
    ].map((path) => ({ path, kind: "changed" }));
    const report = (item: string) => {
      let changes: unknown[] = [];
      const paths = askedWhile(() => (changes = named.report(reported, item).changes));
      const names = paths.filter((path) => [cased, short, above].includes(path));
      return { changes, paths, names };
    };
    for (const item of ["r1", "r2"]) {
      const { changes, names } = report(item);
      expect(changes).toEqual(["a.md", "b.md", "c.md", "d.md", "e.md"].map(inside));
      expect(names).toEqual([cased, short, above]);
    }
    // Each name comes to be a folder beside the bot's, which stays in its place.
    for (const name of [cased, short, above]) asked.instead.set(name, away);
    const beside = [...["a.md", "b.md", "c.md", "d.md"].map(outside), inside("e.md")];
    const r3 = report("r3");
    expect(r3.changes).toEqual(beside);
    // Each name is looked up once more and nothing past it is looked at; the bot's folder as it is
    // stored is never looked up.
    const walked = [folder, join(folder, "e.md"), folder];
    expect(r3.paths).toEqual([cased, folder, short, folder, above, parent, ...walked]);
    // Once another entry, a name stays so for the session.
    asked.instead.clear();
    const r4 = report("r4");
    expect(r4.changes).toEqual(beside);
    expect(r4.paths).toEqual(walked);
  });

  it("#2111: looks up again a name found to be the bot's folder only within the parts a session looks at, and past them names a path by it outside", () => {
    const { parent, folder } = place();
    const cased = join(parent, "A-LONG-BOT-FOLDER");
    const named = changeNamer(folder, []);
    const report = (item: string) => {
      let changes: unknown[] = [];
      const reported = [{ path: join(cased, "a.md"), kind: "changed" }];
      const paths = askedWhile(() => (changes = named.report(reported, item).changes));
      return { changes, paths };
    };
    expect(report("r1")).toEqual({
      changes: [inside("a.md")],
      paths: [cased, folder, folder, join(folder, "a.md"), folder],
    });
    // All but one of the parts a session looks at, the one walked above included.
    for (let left = LINK_LOOKUPS - 2; left > 0; left -= 1000) {
      const parts = Array.from({ length: Math.min(left, 1000) }, () => "x");
      expect(named({ path: join(folder, ...parts), kind: "made" })?.outside).toBeUndefined();
    }
    // The last part goes to looking the name up again, so the path's walk is past them.
    expect(report("r2")).toEqual({ changes: [outside("a.md")], paths: [cased, folder] });
    // From then on the name is not looked up, and the path is outside.
    expect(report("r3")).toEqual({ changes: [outside("a.md")], paths: [] });
  });

  it("#2111: looks for a link only along a path in the bot's folder, never through one, and along at most so many parts a session", () => {
    const { folder, away, name } = place();
    symlinkSync(away, join(folder, "junction"), "junction");
    mkdirSync(join(folder, "out"));
    let named: unknown[] = [];
    const reported = [
      `${folder}\\junction\\deeper~1\\a.md`,
      `${folder}\\JUNCTION\\b.md`,
      `${folder}\\out\\c.md`,
      // A path with a part that may name a stream is outside, and nothing is looked at for it.
      `${folder}\\out\\d.md:hidden\\e.md`,
    ];
    const paths = askedWhile(() => (named = reported.map(name)));
    expect(named).toEqual([outside("a.md"), outside("b.md"), inside("out/c.md"), outside("e.md")]);
    const at = (...parts: string[]) => join(folder, ...parts);
    // The bot's folder is looked at before each walk; it and a folder on the way again once the
    // walk ends.
    expect(paths).toEqual([
      ...[folder, at("junction")],
      ...[folder, at("JUNCTION")],
      ...[folder, at("out"), at("out", "c.md"), folder, at("out")],
    ]);
    // Past the most parts a session, a path in the folder is outside and nothing is looked at.
    const fresh = changeNamer(folder, []);
    const deep = join(folder, ...Array.from({ length: 1000 }, () => "x"));
    const fits = Math.floor(LINK_LOOKUPS / 1000);
    const looked = askedWhile(
      () => (named = Array.from({ length: fits + 1 }, () => fresh({ path: deep, kind: "made" }))),
    );
    expect(named.slice(0, fits).some((each) => (each as { outside?: true }).outside)).toBe(false);
    expect(named.at(-1)).toEqual({ path: "x", kind: "made", outside: true });
    expect(looked).toEqual(Array.from({ length: fits }, () => [folder, at("x"), folder]).flat());
  });

  it("#2111: looks at nothing for a path with a drive's root written into one of its names, and names it outside", () => {
    const { folder, name } = place();
    mkdirSync(join(folder, "out"));
    let named: unknown[] = [];
    const reported = [
      "out\\prefix C:\\Users\\ExampleFixture\\back.txt",
      "out/prefix c:/Profiles/ExampleFixture/slash.txt",
      `${folder}\\out\\prefix C:\\Users\\ExampleFixture\\..\\..\\..\\undone.txt`,
      `${folder}/out/prefixC:/Profiles/ExampleFixture/glued.txt`,
      `\\\\?\\${folder}\\out\\prefix C:\\Users\\ExampleFixture\\verbatim.txt`,
    ];
    expect(askedWhile(() => (named = reported.map(name)))).toEqual([]);
    expect(named).toEqual(
      ["back.txt", "slash.txt", "undone.txt", "glued.txt", "verbatim.txt"].map(outside),
    );
    // A drive's top is where a path may begin.
    expect(name(`${folder}\\out\\kept.txt`)).toEqual(inside("out/kept.txt"));
    expect(name(`\\\\?\\${folder}\\out\\kept.txt`)).toEqual(inside("out/kept.txt"));
  });

  it("#2111: keeps a path an item reported through a link outside for that item in the link's other (8.3) name, once the link is gone", () => {
    const parent = realpathSync.native(tempDir("engine-names-"));
    const folder = join(parent, "bot");
    const away = join(parent, "away");
    mkdirSync(folder);
    mkdirSync(away);
    const link = join(folder, "a-long-junction-name");
    symlinkSync(away, link, "junction");
    const short = join(folder, basename(shortOf(link)));
    expect(short, "this disk makes no short names").not.toBe(link);
    expect(lstatSync(short).isSymbolicLink()).toBe(true);
    const named = changeNamer(folder, []);
    // A session of its own, whose item gives both names while the link is there.
    const confirmed = changeNamer(folder, []);
    const outsideFor = (item: string, path: string, namer = named) =>
      namer({ path, kind: "changed" }, item)?.outside === true;
    // Reported through the link: by its long name for one item, by its short one for another.
    expect(outsideFor("long", join(link, "note.md"))).toBe(true);
    expect(outsideFor("short", join(short, "note.md"))).toBe(true);
    // The other name, looked up beside the first, is the same entry, and so outside unwalked.
    expect(outsideFor("both", join(link, "note.md"), confirmed)).toBe(true);
    let both = false;
    const told = askedWhile(() => (both = outsideFor("both", join(short, "note.md"), confirmed)));
    expect(both).toBe(true);
    expect(told).toEqual([folder, link, short, folder]);
    // The link goes, then the bot's own folder takes its name and the same short one.
    rmdirSync(link);
    for (const made of [false, true]) {
      if (made) {
        mkdirSync(link);
        expect(basename(shortOf(link))).toBe(basename(short));
      }
      let sticky: boolean[] = [];
      const paths = askedWhile(
        () =>
          (sticky = [
            outsideFor("long", join(short, "note.md")),
            outsideFor("short", join(link, "note.md")),
          ]),
      );
      expect(sticky).toEqual([true, true]);
      // The other name is looked up beside the item's, never past it: a name not there tells
      // nothing, and the bot's own folder by both names is one entry, found once.
      expect(paths).toEqual(made ? [folder, link, short, folder] : [folder, link, folder, short]);
      // Found to be one entry while the link was there, each name stays outside, unlooked at.
      const kept = askedWhile(
        () =>
          (sticky = [
            outsideFor("both", join(short, "note.md"), confirmed),
            outsideFor("both", join(link, "note.md"), confirmed),
          ]),
      );
      expect(sticky).toEqual([true, true]);
      expect(kept).toEqual([]);
      // Another item, and another file of the same item, are in the folder.
      expect(outsideFor("other", join(short, "note.md"))).toBe(false);
      expect(outsideFor("long", join(short, "other.md"))).toBe(false);
      expect(outsideFor("short", join(link, "other.md"))).toBe(false);
    }
  });

  it("#2111: names a path outside in each spelling Windows may read as another name, the first through a live link included, and for its item in its plain spelling once the link is gone or replaced", () => {
    const { folder, away } = place();
    writeFileSync(join(away, "a.md"), "not the bot's");
    const junction = join(folder, "junction");
    const link = join(folder, "link.md");
    symlinkSync(away, junction, "junction");
    symlinkSync(join(away, "a.md"), link, "file");
    // Windows reads the file outside through a folder's or a file's stream, and through a folder's
    // name with a period at its end, which a lookup by that name does not find.
    expect(readFileSync(join(folder, "junction::$INDEX_ALLOCATION", "a.md"), "utf8")).toBe(
      "not the bot's",
    );
    expect(readFileSync(`${link}::$DATA`, "utf8")).toBe("not the bot's");
    expect(typed(join(folder, "junction.", "a.md"))).toBe("not the bot's");
    expect(lstatSync(join(folder, "junction."), { throwIfNoEntry: false })).toBeUndefined();
    // Each spelling, and the plain path it may name.
    const spellings = [
      ["junction.\\a.md", "junction\\a.md"],
      ["junction \\a.md", "junction\\a.md"],
      ["junction::$INDEX_ALLOCATION\\a.md", "junction\\a.md"],
      ["junction:$I30:$INDEX_ALLOCATION\\a.md", "junction\\a.md"],
      ["Junction. .\\A.md . :hidden:$DATA", "junction\\a.md"],
      ["link.md.", "link.md"],
      ["link.md ", "link.md"],
      ["link.md::$DATA", "link.md"],
      ["LINK.MD:hidden", "link.md"],
    ] as const;
    const named = changeNamer(folder, []);
    const name = (path: string, item?: string) =>
      named({ path: join(folder, path), kind: "changed" }, item);
    // Named as the agent spelled it.
    const nameOf = (path: string) => outside(path.slice(path.lastIndexOf("\\") + 1));
    // While the links are there, each item reports its file first in one spelling, and the item
    // "plain" in the plain one. Nothing is looked at for a spelling.
    let first: unknown[] = [];
    const looked = askedWhile(() => (first = spellings.map(([path], at) => name(path, `s${at}`))));
    expect(first).toEqual(spellings.map(([path]) => nameOf(path)));
    expect(looked).toEqual([]);
    expect(name("junction\\a.md", "plain")).toEqual(outside("a.md"));
    expect(name("link.md", "plain")).toEqual(outside("link.md"));
    // A plain path beside them is in the folder, for those items too.
    mkdirSync(join(folder, "out"));
    expect(name("out\\c.md", "s0")).toEqual(inside("out/c.md"));
    expect(name("out\\c.md", "plain")).toEqual(inside("out/c.md"));
    rmdirSync(junction);
    unlinkSync(link);
    for (const made of [false, true]) {
      // The links are gone, then the bot's own folder and file take their names.
      if (made) {
        mkdirSync(junction);
        writeFileSync(link, "the bot's own");
      }
      // Each item names its file outside in the plain spelling, and "plain" in each spelling. Only a
      // plain spelling in another case than the item's is looked up, beside it: not there, it tells
      // nothing; there, the same entry, and nothing is looked at past a name not there.
      let sticky: unknown[] = [];
      const paths = askedWhile(
        () =>
          (sticky = [
            ...spellings.map(([, plain], at) => name(plain, `s${at}`)),
            ...spellings.map(([path]) => name(path, "plain")),
          ]),
      );
      expect(sticky).toEqual([
        ...spellings.map(([, plain]) => nameOf(plain)),
        ...spellings.map(([path]) => nameOf(path)),
      ]);
      const [upper, lower] = [join(folder, "Junction"), join(folder, "LINK.MD")];
      expect(paths).toEqual(
        made
          ? [
              ...[folder, upper, junction, folder],
              ...[folder, upper, join(upper, "A.md")],
              ...[folder, lower, link, folder],
            ]
          : [folder, upper, folder, lower],
      );
      // Another item and none name the plain paths in the folder, and so do the items another file.
      for (const item of ["other", undefined]) {
        expect(name("junction\\a.md", item)).toEqual(inside("junction/a.md"));
        expect(name("link.md", item)).toEqual(inside("link.md"));
      }
      expect(name("junction\\b.md", "s0")).toEqual(inside("junction/b.md"));
      expect(name("junction\\b.md", "plain")).toEqual(inside("junction/b.md"));
      expect(name("other.md", "s5")).toEqual(inside("other.md"));
      // A spelling is outside with no item too: no lookup can tell what Windows reads by it.
      for (const [path] of spellings) expect(name(path)).toEqual(nameOf(path));
    }
  });

  it("#2111: names outside, in a report, each spelling of a path that another spelling there names outside for its item", () => {
    const { folder } = place();
    mkdirSync(join(folder, "out"));
    const named = changeNamer(folder, []);
    const reported = ["out\\c.md", "OUT\\C.MD", "out.\\c.md", "out\\d.md"].map((path) => ({
      path: join(folder, path),
      kind: "changed",
    }));
    let changes: unknown[] = [];
    const paths = askedWhile(() => (changes = named.report(reported, "i1").changes));
    // A part with a period at its end may be read as the plain one: nothing is looked at for it,
    // and each spelling before it of the same path is outside too. The one in another case is
    // looked up beside it, part by part: the same folder, then a file not there, which tells nothing.
    expect(changes).toEqual([
      outside("c.md"),
      outside("C.MD"),
      outside("c.md"),
      inside("out/d.md"),
    ]);
    const at = (...parts: string[]) => join(folder, ...parts);
    expect(paths).toEqual([
      ...[folder, at("out"), at("out", "c.md"), folder, at("out")],
      ...[folder, at("OUT"), at("OUT", "C.MD"), folder, at("OUT")],
      ...[folder, at("out"), at("out", "d.md"), folder, at("out")],
      ...[folder, at("out"), at("OUT"), folder],
      ...[folder, at("out"), at("out", "c.md")],
    ]);
  });

  it("#2111: compares an item's paths through a link in another spelling within what a session looks at", () => {
    const { folder, away } = place();
    symlinkSync(away, join(folder, "link"), "junction");
    const named = changeNamer(folder, []);
    const outsideFor = (path: string, item?: string) =>
      named({ path: join(folder, path), kind: "changed" }, item)?.outside === true;
    // Many paths of one depth through the link, two parts looked at for each.
    const kept = 1000;
    for (let n = 0; n < kept; n += 1) expect(outsideFor(`link\\${n}.md`, "i1")).toBe(true);
    // A path with a short name the item gives is compared with each, part for part, and is none
    // of them; past what a session looks at, it is outside.
    const fits = Math.floor((LINK_LOOKUPS - 2 * kept) / (2 * kept + 2));
    let found: boolean[] = [];
    const paths = askedWhile(
      () => (found = Array.from({ length: fits + 1 }, () => outsideFor("OTHER~1\\x.md", "i1"))),
    );
    expect(found.slice(0, fits)).not.toContain(true);
    expect(found.at(-1)).toBe(true);
    expect(paths).toEqual(
      Array.from({ length: fits }, () => [folder, join(folder, "OTHER~1"), folder]).flat(),
    );
  });

  it("#2111: names a path inside beside one its item reported through a link when the folder holds their names as two entries, in either order, each report and once the link is gone", () => {
    const { folder, away } = place();
    writeFileSync(join(away, "notes.md"), "not the bot's");
    const at = (...parts: string[]) => join(folder, ...parts);
    // A folder named as a short name may be, beside a junction; and a folder beside a junction
    // whose name differs from it only by case, each looked up as a folder that tells case apart
    // holds them: `DRAFTS` is the junction `linked`, and `Drafts` the folder.
    for (const name of ["OTHER~1", "Drafts"]) {
      mkdirSync(at(name));
      writeFileSync(at(name, "notes.md"), "the bot's own");
    }
    symlinkSync(away, at("junction"), "junction");
    symlinkSync(away, at("linked"), "junction");
    onTestFinished(() => asked.instead.clear());
    asked.instead.set(at("DRAFTS"), at("linked"));
    const named = changeNamer(folder, []);
    const report = (item: string, ...names: string[]) =>
      named.report(
        names.map((name) => ({ path: at(name, "notes.md"), kind: "changed" })),
        item,
      ).changes;
    const ordinary = [inside("OTHER~1/notes.md"), inside("Drafts/notes.md")];
    const linkFirst = ["junction", "OTHER~1", "DRAFTS", "Drafts"];
    const plainFirst = ["OTHER~1", "junction", "Drafts", "DRAFTS"];
    let named1: unknown[] = [];
    let named2: unknown[] = [];
    const paths = askedWhile(() => {
      named1 = report("i1", ...linkFirst);
      named2 = report("i2", ...plainFirst);
    });
    expect(named1).toEqual([outside("notes.md"), ordinary[0], outside("notes.md"), ordinary[1]]);
    expect(named2).toEqual([ordinary[0], outside("notes.md"), ordinary[1], outside("notes.md")]);
    // A path in the folder is walked as ever. Before, and as the report ends, the name it shares a
    // place with is looked up beside the link's name, once for each pair, and nothing past a link.
    const walk = (name: string) => [folder, at(name), at(name, "notes.md"), folder, at(name)];
    const pair = (one: string, other: string) => [folder, at(one), at(other), folder];
    const [junction, short, linked, plain] = ["junction", "OTHER~1", "DRAFTS", "Drafts"];
    expect(paths).toEqual([
      ...[folder, at(junction)],
      ...pair(junction, short),
      ...walk(short),
      ...[folder, at(linked)],
      ...pair(linked, plain),
      ...walk(plain),
      ...pair(linked, short),
      ...walk(short),
      ...[folder, at(junction)],
      ...walk(plain),
      ...[folder, at(linked)],
    ]);
    // Reported again, the paths in the folder are walked as before and nothing else is looked at.
    let again: unknown[] = [];
    expect(askedWhile(() => (again = report("i1", ...linkFirst)))).toEqual([
      ...walk(short),
      ...walk(plain),
    ]);
    expect(again).toEqual(named1);
    // The links go: each item's paths through them stay outside, and the others in the folder.
    rmdirSync(at("junction"));
    rmdirSync(at("linked"));
    for (const [item, names, was] of [
      ["i1", linkFirst, named1],
      ["i2", plainFirst, named2],
    ] as const) {
      expect(askedWhile(() => (again = report(item, ...names)))).toEqual([
        ...walk(short),
        ...walk(plain),
      ]);
      expect(again).toEqual(was);
    }
    // Another item names each in the folder.
    expect(report("i3", "OTHER~1", "Drafts")).toEqual(ordinary);
  });

  it("#2111: takes a `..` back from the text, as Windows opens the path, looking at nothing past a link it takes back", () => {
    const { folder, away } = place();
    writeFileSync(join(away, "draft.txt"), "not the bot's");
    writeFileSync(join(folder, "draft.txt"), "the bot's own");
    symlinkSync(join(away, "deeper~1"), join(folder, "junction"), "junction");
    const spelled = `${folder}\\junction\\..\\draft.txt`;
    expect(typed(spelled)).toBe("the bot's own");
    const named = changeNamer(folder, []);
    let name: unknown;
    const looked = askedWhile(() => (name = named({ path: spelled, kind: "changed" }, "i1")));
    expect(name).toEqual(inside("draft.txt"));
    expect(looked).toEqual([folder, join(folder, "draft.txt"), folder]);
  });

  it("#2111: never names a file of a folder beside the bot's, told apart from it only by case, as the bot's", () => {
    const parent = tempDir("engine-names-");
    execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", parent, "enable"], {
      stdio: "ignore",
    });
    mkdirSync(join(parent, "bot"));
    mkdirSync(join(parent, "BOT"));
    const named = changeNamer(join(parent, "bot"), []);
    expect(named({ path: join(parent, "BOT", "notes.md"), kind: "made" })).toEqual({
      path: "notes.md",
      kind: "made",
      outside: true,
    });
    expect(named({ path: join(parent, "bot", "notes.md"), kind: "made" })).toEqual({
      path: "notes.md",
      kind: "made",
    });
  });
});
