// F-319: a download saves exactly the bytes the reader supplied, and a failed
// write is read back before anything is said about the file that was there.
// The main process's own `save` handler runs here as the app registers it,
// with Electron's modules replaced: what a page hands it is written exactly,
// and it holds no more than a reader sends, for one dialog at a time.
import { MAX_SAVE_BYTES, NOT_OPEN_IN_VIEW } from "@clawtrate/core";
import { fileTooLarge, NOT_CONNECTED } from "@clawtrate/engine-client";
import { MAX_SENT_FILE_BYTES } from "@clawtrate/engine/wire";
import { execFileSync } from "node:child_process";
import type { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs/promises";
import { link, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  ALREADY_SAVING,
  chosenFolder,
  downloadMark,
  HANDED_SAVE_STALLED,
  MARK_TIMEOUT_MS,
  MAX_REMEMBERED_BYTES,
  safeFileName,
  saveFailure,
  untilStopped,
  writeExactly,
  writeNew,
  writePieces,
  type Mark,
  type NewFileFs,
  type RunProgram,
  type SaveFs,
  type WriteMark,
} from "../src/main/save.ts";
import type * as Save from "../src/main/save.ts";
import type * as LowPower from "../src/main/low-power.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof Fs>();
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) };
});

/**
 * Each file the main process marked as a download, in order, with what it held then: its own mark
 * stands in here.
 */
const marks = vi.hoisted(() => [] as Array<{ path: string; held: Buffer | null }>);
/** What happens while the next file is marked. */
const marking = vi.hoisted(() => ({
  during: undefined as (() => void) | undefined,
  /** The marking of the next file gets stuck, and is given up. */
  stuck: false,
}));
vi.mock("../src/main/save.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Save>()),
  markDownloaded: async (path: string) => {
    const fs = await import("node:fs");
    marks.push({ path, held: fs.existsSync(path) ? fs.readFileSync(path) : null });
    marking.during?.();
    marking.during = undefined;
    const stuck = marking.stuck;
    marking.stuck = false;
    return !stuck;
  },
}));
/** The mark as it is, for its own checks. */
const { markDownloaded } = await vi.importActual<typeof Save>("../src/main/save.ts");

type Chosen = { canceled: boolean; filePath?: string };
type ChosenFolder = { canceled: boolean; filePaths: string[] };
const electron = vi.hoisted(() => ({
  apply: vi.fn(async (): Promise<unknown> => undefined),
  handlers: new Map<string, (event: unknown, raw?: unknown, origin?: unknown) => unknown>(),
  dialogs: [] as Array<{ options: { defaultPath: string }; answer: (chosen: Chosen) => void }>,
  /** The folder pickers shown and not answered yet. */
  pickers: [] as Array<{ options: unknown; answer: (chosen: ChosenFolder) => void }>,
  appDir: "",
  window: null as null | (EventEmitter & { webContents: EventEmitter; hide(): void }),
  quit: vi.fn(),
  stop: vi.fn(),
  /** The data folder a refused start under the test runner chose. */
  userData: [] as string[],
  /** The engine's answer for a handed file a page asks to save. */
  handed: null as null | ((stamp: unknown, taskId: string, fileId: string) => unknown),
  /** The files the system's file manager was asked to show. */
  shown: [] as string[],
  /** The same for a workspace file, named by where it is. */
  workFile: null as null | ((stamp: unknown, file: unknown) => unknown),
}));
// Startup reads no Low Power Mode here: the watch runs no tool, even on a Mac.
vi.mock("../src/main/low-power.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof LowPower>()),
  watchLowPower: () => () => {},
}));

const { EventEmitter: Emitter } = await vi.hoisted(() => import("node:events"));
const appEvents = new Emitter();
vi.mock("electron", () => {
  // Electron's own, which Node lacks: the start asks how long the app took to be ready.
  process.getCreationTime = () => null;
  const app = {
    setName() {},
    enableSandbox() {},
    setAppUserModelId() {},
    getVersion: () => "1.0.0",
    getSystemLocale: () => "en-US",
    getAppPath: () => electron.appDir,
    getPath: () => electron.appDir,
    setPath: (_name: string, path: string) => electron.userData.push(path),
    whenReady: async () => {},
    isPackaged: true,
    on: appEvents.on.bind(appEvents),
    quit: electron.quit,
    requestSingleInstanceLock: () => true,
    setBadgeCount() {},
  };
  class BrowserWindow extends Emitter {
    constructor() {
      super();
      electron.window = this;
    }
    static getAllWindows = () => [];
    static fromWebContents = () => null;
    webContents = Object.assign(new Emitter(), {
      id: -1,
      send() {},
      isCrashed: () => false,
      isDestroyed: () => false,
    });
    hide = vi.fn();
    isNormal = () => false;
    isFullScreen = () => false;
    isVisible = () => false;
    setMenuBarVisibility() {}
    loadFile() {}
    loadURL() {}
    isDestroyed = () => false;
  }
  return {
    app,
    autoUpdater: { on() {}, removeListener() {} },
    BrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 24, width: 1440, height: 840 } }),
      getAllDisplays: () => [],
    },
    dialog: {
      showSaveDialog: (options: { defaultPath: string }) =>
        new Promise<Chosen>((answer) => electron.dialogs.push({ options, answer })),
      showOpenDialog: (options: unknown) =>
        new Promise<ChosenFolder>((answer) => electron.pickers.push({ options, answer })),
    },
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, raw?: unknown, origin?: unknown) => unknown) =>
        electron.handlers.set(channel, fn),
      on() {},
    },
    nativeImage: {
      createFromBitmap: () => ({}),
      createFromBuffer: () => ({ addRepresentation() {}, setTemplateImage() {} }),
    },
    Menu: {
      buildFromTemplate: () => ({}),
      setApplicationMenu() {},
      getApplicationMenu: () => null,
    },
    Tray: class {
      setTitle() {}
      setContextMenu() {}
      destroy() {}
    },
    nativeTheme: { shouldUseDarkColors: false, on() {}, off() {} },
    powerMonitor: { on() {}, removeListener() {} },
    // Subscriptions to macOS notifications, as the Low Power Mode watch makes them: none is posted here.
    systemPreferences: {
      isTrustedAccessibilityClient: () => false,
      getUserDefault: () => false,
      subscribeLocalNotification: () => 0,
      unsubscribeLocalNotification() {},
      subscribeNotification: () => 0,
      unsubscribeNotification() {},
    },
    session: {
      defaultSession: {
        flushStorageData() {},
        setSpellCheckerLanguages() {},
        webRequest: { onBeforeRequest() {} },
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
    },
    shell: { openExternal() {}, showItemInFolder: (path: string) => electron.shown.push(path) },
  };
});
vi.mock("../src/host/runtime.ts", async () => {
  // The engine's state as it is at start, as the real client's is.
  const { initialState } = await import("@clawtrate/core");
  return {
    selectInstance: () => undefined,
    startHostRuntime: async () => ({
      client: {
        state: initialState,
        handlingEvent: () => false,
        store: { subscribe: () => () => {} },
        stop() {},
        setSetup() {},
        // The engine's word that a code was redeemed, followed for Connect a phone.
        onDevicePaired: () => () => {},
        // Another device marked as the person's own, said once (#4146).
        onDeviceMarked: () => () => {},
        // Another device that joined as this person, said once.
        onDeviceJoined: () => () => {},
        // What a bot asks of the person's computers, carried out by the app (#3873).
        carryComputers: () => () => {},
        // What a bot asks of the app's own settings, carried out by the app (#3873).
        carryAppSettings: () => () => {},
      },
      info: {},
      policy: {},
      // Each page's session has one task open.
      session: () => ({
        apply: electron.apply,
        openTasks: () => new Set(["task-1"]),
        dispose() {},
      }),
      handedFile: (stamp: unknown, taskId: string, fileId: string) =>
        electron.handed!(stamp, taskId, fileId),
      workFile: async (stamp: unknown, file: unknown) => electron.workFile!(stamp, file),
    }),
  };
});

// The engine's process isn't what this test is about: its start is the runtime above.
vi.mock("../src/engine/process.ts", async (importOriginal) => {
  const { startHostRuntime } = await import("../src/host/runtime.ts");
  return {
    ...(await importOriginal<object>()),
    startDesktopEngine: () => ({
      started: (startHostRuntime as unknown as () => Promise<unknown>)(),
      stop: electron.stop,
    }),
  };
});

const real: SaveFs = { readFile, writeFile, rename, rm, stat };
/** A save whose check isn't about the mark: it marks nothing. */
const noMark: Mark = async () => {};
const dirs: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-save-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 37 + 11) & 255);

describe("saving a file the Work pane holds", () => {
  it("F-319: writes exactly the bytes, under the chosen name, over an earlier file too", async () => {
    const dir = folder();
    const target = join(dir, "usage.png");
    writeFileSync(target, "older bytes");
    expect(await writeExactly(real, target, bytes, noMark)).toEqual({
      status: "saved",
      name: "usage.png",
    });
    expect(new Uint8Array(readFileSync(target))).toEqual(bytes);
  });

  it("#6634: a large export fails verification if another writer appends during readback", async () => {
    const target = join(folder(), "sets.csv");
    const disk = {
      ...real,
      open,
      async stat(path: string) {
        const info = await stat(path);
        if (path === target && info.size === MAX_REMEMBERED_BYTES + 1)
          writeFileSync(path, "extra", { flag: "a" });
        return info;
      },
    };
    const pieces = (async function* () {
      const chunk = new Uint8Array(1024 * 1024);
      for (let i = 0; i < MAX_REMEMBERED_BYTES; i += chunk.length) yield chunk;
      yield Uint8Array.of(1);
    })();
    expect(await writePieces(disk, target, null, pieces, noMark)).toMatchObject({
      status: "failed",
      target: "unknown",
    });
  });

  it("#6117: an export replaces the old file once another program lets go, without writing it twice", async () => {
    const dir = folder();
    const target = join(dir, "plan.clawtrate-bot.json");
    writeFileSync(target, "earlier");
    const move = vi.fn<SaveFs["rename"]>(rename);
    for (const code of ["EBUSY", "EPERM", "EACCES"]) {
      move.mockRejectedValueOnce(Object.assign(new Error("held"), { code }));
    }
    const mark = vi.fn(noMark);
    expect(await writeExactly({ ...real, rename: move }, target, bytes, mark)).toEqual({
      status: "saved",
      name: basename(target),
    });
    expect(move).toHaveBeenCalledTimes(4);
    expect(mark).toHaveBeenCalledTimes(1);
    for (const [from, to] of move.mock.calls) {
      expect([from, to]).toEqual([mark.mock.calls[0]![0], target]);
    }
    expect(readFileSync(target).equals(bytes)).toBe(true);
    expect(readdirSync(dir)).toEqual([basename(target)]);
  });

  it("#6117: a file that stays open keeps its bytes and the save explains how to try again without naming a path", async () => {
    const dir = folder();
    const target = join(dir, "plan.txt");
    writeFileSync(target, "earlier");
    const move = vi.fn<SaveFs["rename"]>(async (from, to) => {
      throw Object.assign(new Error(`EBUSY: rename ${from} to ${to}`), { code: "EBUSY" });
    });
    const pieces = (async function* () {
      yield bytes;
    })();
    const result = await writePieces(
      { ...real, open, rename: move },
      target,
      bytes.length,
      pieces,
      noMark,
    );
    expect(result).toEqual({
      status: "failed",
      message: "Another program may have this file open. Close it there and try again.",
      target: "unchanged",
    });
    expect(move).toHaveBeenCalledTimes(6);
    expect(readFileSync(target, "utf8")).toBe("earlier");
    expect(readdirSync(dir)).toEqual(["plan.txt"]);
  });

  it("#6117: a save succeeds when creating its part file changes the folder's reported birth time", async () => {
    const dir = folder();
    const target = join(dir, "plan.txt");
    writeFileSync(target, "earlier");
    const disk: SaveFs = {
      ...real,
      async stat(path) {
        const info = await stat(path);
        if (path === dir) {
          // Some disks report the last change as the birth time.
          info.ctimeMs = readdirSync(dir).some((name) => name.endsWith(".part")) ? 2 : 1;
          info.birthtimeMs = info.ctimeMs;
        }
        return info;
      },
    };
    expect(await writeExactly(disk, target, bytes, noMark)).toEqual({
      status: "saved",
      name: "plan.txt",
    });
    expect(readFileSync(target).equals(bytes)).toBe(true);
    expect(readdirSync(dir)).toEqual(["plan.txt"]);
  });

  it("#6117: cleanup leaves the moved folder's part file and its namesake in the replacement folder alone", async () => {
    const dir = join(folder(), "chosen");
    const moved = dir + "-old";
    mkdirSync(dir);
    const target = join(dir, "plan.txt");
    writeFileSync(target, "earlier");
    let part = "";
    const result = await writeExactly(real, target, bytes, async (path) => {
      part = basename(path);
      renameSync(dir, moved);
      mkdirSync(dir);
      writeFileSync(path, "unrelated");
    });
    expect(result).toEqual({
      status: "failed",
      message: "The file or its folder changed. Choose where to save it again.",
      target: "unknown",
    });
    expect(readFileSync(join(moved, "plan.txt"), "utf8")).toBe("earlier");
    expect(readFileSync(join(moved, part)).equals(bytes)).toBe(true);
    expect(readdirSync(dir)).toEqual([part]);
    expect(readFileSync(join(dir, part), "utf8")).toBe("unrelated");
  });

  it.each(["edited", "replaced", "removed", "created", "folder changed"])(
    "#6117: a retry keeps what changed while the file was held (%s)",
    async (change) => {
      const dir = join(folder(), "chosen");
      mkdirSync(dir);
      const target = join(dir, "plan.txt");
      if (change !== "created") writeFileSync(target, "before");
      const move = vi
        .fn<SaveFs["rename"]>((from, to) => rename(from, to))
        .mockImplementationOnce(async () => {
          if (change === "folder changed") {
            renameSync(dir, dir + "-old");
            mkdirSync(dir);
          } else if (change === "removed") rmSync(target);
          else if (change === "replaced") {
            writeFileSync(target + ".new", "before");
            renameSync(target + ".new", target);
          } else writeFileSync(target, "edited");
          throw Object.assign(new Error("held"), { code: "EBUSY" });
        });
      const result = await writeExactly({ ...real, rename: move }, target, bytes, noMark);
      expect(result).toMatchObject({
        status: "failed",
        message: "The file or its folder changed. Choose where to save it again.",
      });
      expect(move).toHaveBeenCalledOnce();
      if (change === "removed" || change === "folder changed") expect(readdirSync(dir)).toEqual([]);
      else {
        expect(readFileSync(target, "utf8")).toBe(change === "replaced" ? "before" : "edited");
        expect(readdirSync(dir)).toEqual(["plan.txt"]);
      }
    },
  );

  it.each(["replaced", "deleted", "folder moved"])(
    "#6117: a retry checks again if the original changed during the read (%s)",
    async (change) => {
      const dir = join(folder(), "chosen");
      mkdirSync(dir);
      const target = join(dir, "plan.txt");
      writeFileSync(target, "before");
      const move = vi
        .fn<SaveFs["rename"]>((from, to) => rename(from, to))
        .mockRejectedValueOnce(Object.assign(new Error("held"), { code: "EBUSY" }));
      let reads = 0;
      const disk: SaveFs = {
        ...real,
        rename: move,
        async readFile(path) {
          const old = await readFile(path);
          if (++reads === 2) {
            if (change === "deleted") rmSync(target);
            else if (change === "folder moved") {
              renameSync(dir, dir + "-old");
              mkdirSync(dir);
              renameSync(join(dir + "-old", "plan.txt"), target);
            } else {
              writeFileSync(target + ".new", "newer");
              renameSync(target + ".new", target);
            }
          }
          return old;
        },
      };
      expect(await writeExactly(disk, target, bytes, noMark)).toMatchObject({
        status: "failed",
        message: "The file or its folder changed. Choose where to save it again.",
      });
      expect(move).toHaveBeenCalledOnce();
      if (change === "deleted") expect(readdirSync(dir)).toEqual([]);
      else expect(readFileSync(target, "utf8")).toBe(change === "replaced" ? "newer" : "before");
    },
  );

  it.each(["released", "edited", "still held"])(
    "#6117: a lock that starts after the first read needs another successful check before replacement (%s)",
    async (state) => {
      const dir = folder();
      const target = join(dir, "plan.txt");
      writeFileSync(target, "before");
      const held = Object.assign(new Error(`busy: ${target}`), { code: "EBUSY" });
      let reads = 0;
      const move = vi.fn<SaveFs["rename"]>(async (from, to) => {
        if (reads === 1) throw held;
        expect(reads).toBeGreaterThanOrEqual(3);
        await rename(from, to);
      });
      const disk: SaveFs = {
        ...real,
        rename: move,
        async readFile(path) {
          if (++reads === 2 || (reads > 2 && state === "still held")) {
            if (state === "edited") writeFileSync(path, "edited");
            throw held;
          }
          return readFile(path);
        },
      };
      const result = await writeExactly(disk, target, bytes, noMark);
      if (state === "released") {
        expect(result).toEqual({ status: "saved", name: "plan.txt" });
        expect(readFileSync(target).equals(bytes)).toBe(true);
      } else {
        expect(move).toHaveBeenCalledOnce();
        expect(result).toMatchObject({
          status: "failed",
          message:
            state === "edited"
              ? "The file or its folder changed. Choose where to save it again."
              : "Another program may have this file open. Close it there and try again.",
        });
        expect(readFileSync(target, "utf8")).toBe(state === "edited" ? "edited" : "before");
      }
      expect(readdirSync(dir)).toEqual(["plan.txt"]);
    },
  );

  it.each(["EIO", "EACCES"])(
    "#6117: an initial stat failure never shows the file path (%s)",
    async (code) => {
      const dir = folder();
      const target = join(dir, "plan.txt");
      writeFileSync(target, "before");
      const disk: SaveFs = {
        ...real,
        async stat(path) {
          if (path === target) throw Object.assign(new Error(`${code}: stat ${path}`), { code });
          return stat(path);
        },
      };
      expect(await writeExactly(disk, target, bytes, noMark)).toEqual({
        status: "failed",
        message:
          code === "EACCES"
            ? "Another program may have this file open. Close it there and try again."
            : "Couldn't check the file. Choose where to save it again.",
        target: "unknown",
      });
      expect(readFileSync(target, "utf8")).toBe("before");
      expect(readdirSync(dir)).toEqual(["plan.txt"]);
    },
  );

  it("#6117: one save at a time can replace a given file, and a retry keeps a later save", async () => {
    const dir = folder();
    const target = join(dir, "plan.txt");
    writeFileSync(target, "earlier");
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const move = vi
      .fn<SaveFs["rename"]>((from, to) => rename(from, to))
      .mockImplementationOnce(async () => {
        held.resolve();
        await release.promise;
        throw Object.assign(new Error("held"), { code: "EBUSY" });
      });
    const first = writeExactly({ ...real, rename: move }, target, bytes, noMark);
    await held.promise;
    const cancel = new AbortController();
    const waiting = Promise.withResolvers<void>();
    const ended = vi.fn();
    const cancelled = writeExactly(
      real,
      target,
      bytes,
      async () => waiting.resolve(),
      cancel.signal,
    ).then(ended);
    await waiting.promise;
    const ready = Promise.withResolvers<void>();
    const data = Buffer.from("later");
    const second = writePieces(
      { ...real, open, rename: move },
      target,
      data.length,
      (async function* () {
        yield data;
      })(),
      async () => ready.resolve(),
    );
    try {
      await ready.promise;
      cancel.abort();
      await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
      expect(await writeExactly(real, join(dir, "other.txt"), bytes, noMark)).toEqual({
        status: "saved",
        name: "other.txt",
      });
      expect(move).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      await Promise.all([first, cancelled, second]);
    }
    expect(await second).toEqual({ status: "saved", name: "plan.txt" });
    expect(await first).toMatchObject({ status: "failed" });
    expect(readFileSync(target, "utf8")).toBe("later");
    expect(readdirSync(dir).sort()).toEqual(["other.txt", "plan.txt"]);
  });

  it("F-319: a failed write that left the earlier file says it is unchanged only after reading it back", async () => {
    const dir = folder();
    const target = join(dir, "notes.md");
    writeFileSync(target, "earlier");
    const failing: SaveFs = { ...real, rename: async () => Promise.reject(new Error("disk full")) };
    expect(await writeExactly(failing, target, bytes, noMark)).toEqual({
      status: "failed",
      message: "disk full",
      target: "unchanged",
    });
    expect(readFileSync(target, "utf8")).toBe("earlier");
  });

  it("#7070: a save the system refused says why and what to do, never in the system's own words", async () => {
    const dir = folder();
    const coded = (code: string) =>
      Object.assign(new Error(`${code}: as the system says it, open '${dir}/a.md'`), { code });
    const said = async (code: string) => {
      const failing: SaveFs = { ...real, writeFile: async () => Promise.reject(coded(code)) };
      const result = await writeExactly(failing, join(dir, "a.md"), bytes, noMark);
      expect(result).toMatchObject({ status: "failed", target: "absent" });
      return (result as { message: string }).message;
    };
    expect(await said("ENOSPC")).toBe(
      "There isn't enough room on the disk. Free some space, then save it again.",
    );
    expect(await said("EDQUOT")).toBe(
      "You've used up your space on that disk. Free some of it, then save it again.",
    );
    for (const code of ["EROFS", "ENOENT", "ENAMETOOLONG", "EBUSY", "EIO", "EFBIG"])
      expect(await said(code)).not.toMatch(new RegExp(`${code}|as the system|a\\.md`));
    expect(saveFailure(coded("EACCES"), "darwin")).toBe(
      "Clawtrate isn't allowed to write there. Choose where to save it again.",
    );
    // Windows says the same of a file another program holds open.
    expect(saveFailure(coded("EPERM"), "win32")).toBe(
      "Another program may have this file open. Close it there and try again.",
    );
    // What the app or the engine said is said as it is.
    expect(saveFailure(new Error(HANDED_SAVE_STALLED))).toBe(HANDED_SAVE_STALLED);
    // The system's words without their code, as the engine passes them on, are left out too.
    for (const words of ["gone from /private", "gone from C:\\Users", "Bot moss: EACCES."])
      expect(saveFailure(new Error(words))).toBe("The file didn't load.");
  });

  it("F-319: a write that failed and left something else says it may be incomplete", async () => {
    const dir = folder();
    const target = join(dir, "notes.md");
    writeFileSync(target, "earlier");
    const partial: SaveFs = {
      ...real,
      rename: async () => {
        writeFileSync(target, "half");
        throw new Error("interrupted");
      },
    };
    expect(await writeExactly(partial, target, bytes, noMark)).toMatchObject({
      status: "failed",
      target: "unknown",
    });
  });

  it("F-319: nothing there before and nothing after is said as nothing saved", async () => {
    const dir = folder();
    const failing: SaveFs = {
      ...real,
      writeFile: async () => Promise.reject(new Error("read-only")),
    };
    expect(await writeExactly(failing, join(dir, "a.md"), bytes, noMark)).toMatchObject({
      status: "failed",
      target: "absent",
    });
  });

  it("stops a save of pieces when none comes in time, and leaves nothing of it", async () => {
    const dir = folder();
    const never = (async function* () {
      await new Promise(() => {});
      yield new Uint8Array(0);
    })();
    const result = await writePieces(
      { ...real, open },
      join(dir, "a.bin"),
      4,
      untilStopped(never, new AbortController().signal, 10),
      noMark,
    );
    expect(result).toEqual({ status: "failed", message: HANDED_SAVE_STALLED, target: "absent" });
    expect(HANDED_SAVE_STALLED).toBe("The file stopped arriving.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("#4313: a saved file is marked before it takes its name, over an older file too", async () => {
    const dir = folder();
    const target = join(dir, "notes.md");
    writeFileSync(target, "older");
    const seen: Array<{ name: string; held: string; there: string }> = [];
    const mark: Mark = async (path) => {
      seen.push({
        name: basename(path),
        held: readFileSync(path, "utf8"),
        there: readFileSync(target, "utf8"),
      });
    };
    const data = new TextEncoder().encode("newer");
    expect(await writeExactly(real, target, data, mark)).toEqual({
      status: "saved",
      name: "notes.md",
    });
    expect(
      await writePieces(
        { ...real, open },
        target,
        6,
        (async function* () {
          yield new TextEncoder().encode("pie");
          yield new TextEncoder().encode("ces");
        })(),
        mark,
      ),
    ).toEqual({ status: "saved", name: "notes.md" });
    // Each time the file beside it, whole, while the older file still stood under the name.
    expect(seen).toEqual([
      { name: expect.stringMatching(/^\.[0-9a-f]{12}\.part$/), held: "newer", there: "older" },
      { name: expect.stringMatching(/^\.[0-9a-f]{12}\.part$/), held: "pieces", there: "newer" },
    ]);
    expect(readFileSync(target, "utf8")).toBe("pieces");
    expect(readdirSync(dir)).toEqual(["notes.md"]);
  });

  it("#4313: a file saves under a name of 255 bytes", async () => {
    const dir = folder();
    const name = `${"a".repeat(251)}.bin`;
    expect(Buffer.byteLength(name)).toBe(255);
    expect(safeFileName(name)).toBe(name);
    expect(await writeExactly(real, join(dir, name), bytes, noMark)).toEqual({
      status: "saved",
      name,
    });
    const other = `${"b".repeat(251)}.bin`;
    const pieces = (async function* () {
      yield bytes;
    })();
    expect(
      await writePieces({ ...real, open }, join(dir, other), bytes.length, pieces, noMark),
    ).toEqual({
      status: "saved",
      name: other,
    });
    expect(readdirSync(dir).sort()).toEqual([name, other]);
    expect(new Uint8Array(readFileSync(join(dir, other)))).toEqual(bytes);
  });

  it("offers a plain file name, never a folder", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("a\u0000b:c.md")).toBe("a_b_c.md");
    expect(safeFileName("..")).toBe("file");
    expect(safeFileName(42)).toBe("file");
  });

  it("#4313: a saved name never starts with a dot", () => {
    expect(safeFileName(".env")).toBe("env");
    expect(safeFileName("...notes.txt")).toBe("notes.txt");
    expect(safeFileName(" . plan.md")).toBe("plan.md");
    expect(safeFileName("folder/.profile")).toBe("profile");
    expect(safeFileName("\uFEFF.txt")).toBe("txt");
    expect(safeFileName(". .")).toBe("file");
  });

  it("#4313: a saved name holds only characters that show, in their written order", () => {
    // Direction marks, overrides and isolates, zero-width characters and other format characters.
    expect(safeFileName("notes\u202Edraft.txt")).toBe("notesdraft.txt");
    expect(safeFileName("\u2066report\u2069\u200E.pdf")).toBe("report.pdf");
    expect(safeFileName("a\u200Bb\u200Dc\u00ADd.md")).toBe("abcd.md");
    // Letters and signs drawn as nothing, one of them ahead of a dot.
    expect(safeFileName("\u3164.env")).toBe("env");
    expect(safeFileName("plan\u2800\uFFA0\u115F.md")).toBe("plan.md");
    // Line and paragraph separators, and lone halves of a pair.
    expect(safeFileName("a\u2028b\u2029c\uD800.md")).toBe("abc.md");
    // Every control character, a line break and the C1 range included, shows as "_".
    expect(safeFileName("line\nbreak\u0085.txt")).toBe("line_break_.txt");
    expect(safeFileName("\u202E\u200B")).toBe("file");
  });

  it("#4313: a run of spaces in a saved name is one space, so its ending stays in view", () => {
    expect(safeFileName(`invoice.pdf${" ".repeat(60)}.txt`)).toBe("invoice.pdf .txt");
    expect(safeFileName("a \u00A0\u3000 b.md")).toBe("a b.md");
  });

  it("#4313: a long saved name is cut by bytes between characters, and keeps its extension", () => {
    const accented = safeFileName(`${"é".repeat(200)}.pdf`);
    expect(accented).toBe(`${"é".repeat(124)}….pdf`);
    expect(Buffer.byteLength(accented)).toBe(255);
    const faces = safeFileName(`${"😀".repeat(100)}.txt`);
    expect(faces).toBe(`${"😀".repeat(62)}….txt`);
    expect(Buffer.byteLength(faces)).toBeLessThanOrEqual(255);
    expect(safeFileName(`${"a".repeat(255)}.md`)).toBe(`${"a".repeat(249)}….md`);
    expect(safeFileName(`${"b".repeat(255)}`)).toBe("b".repeat(255));
  });

  it("#4313: files saved from a chat are marked as downloads by xattr, the path its own argument, on macOS", async () => {
    const runs: Array<{ program: string; args: string[]; timeoutMs: number }> = [];
    const run: RunProgram = async (program, args, timeoutMs) => {
      runs.push({ program, args, timeoutMs });
    };
    const path = "/Volumes/Disk/-plan (1) $x.txt";
    const at = Date.UTC(2026, 11, 22, 12);
    await markDownloaded(path, run, "darwin", at);
    expect(runs).toEqual([
      {
        program: "/usr/bin/xattr",
        args: ["-w", "-s", "--", "com.apple.quarantine", downloadMark(at), path],
        timeoutMs: MARK_TIMEOUT_MS,
      },
    ]);
    expect(downloadMark(at)).toBe(`0081;${(at / 1000).toString(16)};Clawtrate;`);
    await markDownloaded(path, run, "linux");
    expect(runs).toHaveLength(1);
  });

  it("a file saved on Windows carries Windows' mark of a download, written to the file itself", async () => {
    const written: string[][] = [];
    const never: RunProgram = async () => {
      throw new Error("no program is run");
    };
    const mark = (path: string, platform: NodeJS.Platform) =>
      markDownloaded(path, never, platform, undefined, undefined, async (...given) => {
        written.push(given);
      });
    const path = "D:\\Plans\\plan (1).docx";
    expect(await mark(path, "win32")).toBe(true);
    expect(written).toEqual([[`${path}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n"]]);
    // Another computer's folder can hold it. A Linux disk would keep it as a file of its own.
    await mark("\\\\studio\\plans\\plan.docx", "win32");
    expect(written).toHaveLength(2);
    for (const linux of ["\\\\wsl.localhost\\Ubuntu\\plan.docx", "\\\\WSL$\\Ubuntu\\plan.docx"])
      expect(await mark(linux, "win32")).toBe(true);
    await mark("/srv/plan.docx", "linux");
    expect(written).toHaveLength(2);
  });

  it("a file is saved on Windows where the drive can't keep the mark, or never answers for it", async () => {
    const target = join(folder(), "plan.txt");
    writeFileSync(target, "an older plan");
    const give = (write: WriteMark, limitMs?: number) =>
      writeExactly(real, target, Buffer.from("the plan"), (path) =>
        markDownloaded(path, undefined, "win32", undefined, limitMs, write),
      );
    const saved = { status: "saved", name: "plan.txt" };
    const refuses = async () => {
      throw Object.assign(new Error("invalid name"), { code: "EINVAL" });
    };
    expect(await give(refuses)).toEqual(saved);
    expect(readFileSync(target, "utf8")).toBe("the plan");
    expect(await give(() => new Promise(() => {}), 5)).toEqual(saved);
    expect(readFileSync(target, "utf8")).toBe("the plan");
  });

  it("a file saved on Windows over an older one is marked before it replaces that one, and a save cut off marks nothing", async () => {
    const dir = folder();
    const target = join(dir, "plan.txt");
    writeFileSync(target, "older");
    const seen: Array<{ marked: string; held: string; there: string }> = [];
    const mark: Mark = (path) =>
      markDownloaded(path, undefined, "win32", undefined, undefined, async (at) => {
        seen.push({
          marked: at.slice(dir.length + 1),
          held: readFileSync(path, "utf8"),
          there: readFileSync(target, "utf8"),
        });
      });
    const give = (cutOff: boolean) =>
      writePieces(
        { ...real, open },
        target,
        6,
        (async function* () {
          yield new TextEncoder().encode("pie");
          if (cutOff) throw new Error("The disk went away.");
          yield new TextEncoder().encode("ces");
        })(),
        mark,
      );
    expect(await give(true)).toMatchObject({ status: "failed", target: "unchanged" });
    expect(seen).toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("older");
    expect(readdirSync(dir)).toEqual(["plan.txt"]);
    expect(await give(false)).toEqual({ status: "saved", name: "plan.txt" });
    expect(seen).toEqual([
      {
        marked: expect.stringMatching(/^\.[0-9a-f]{12}\.part:Zone\.Identifier$/u),
        held: "pieces",
        there: "older",
      },
    ]);
    expect(readFileSync(target, "utf8")).toBe("pieces");
    expect(readdirSync(dir)).toEqual(["plan.txt"]);
  });

  it("#4313: a file system that can't hold the mark keeps the file, and a stuck mark is given up", async () => {
    await expect(
      markDownloaded("/a.txt", async () => Promise.reject(new Error("not supported")), "darwin"),
    ).resolves.toBe(true);
    await expect(
      markDownloaded(
        "/a.txt",
        () => {
          throw new Error("no such program");
        },
        "darwin",
      ),
    ).resolves.toBe(true);
    vi.useFakeTimers();
    try {
      let ended = false;
      const stuck = markDownloaded("/a.txt", () => new Promise(() => {}), "darwin");
      void stuck.then(() => (ended = true));
      await vi.advanceTimersByTimeAsync(MARK_TIMEOUT_MS - 1);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await stuck).toBe(false);
      expect(ended).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.runIf(process.platform === "darwin")(
    "#4313: on macOS, a file saved in a folder carries the download mark",
    async () => {
      const dir = folder();
      const target = join(dir, "saved.txt");
      writeFileSync(target, "saved");
      // A busy computer may start the program late: this check waits longer than a save does.
      await markDownloaded(target, undefined, undefined, undefined, 60_000);
      const mark = execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", target], {
        encoding: "utf8",
      }).trim();
      expect(mark).toMatch(/^0081;[0-9a-f]+;Clawtrate;$/);
      expect(readFileSync(target, "utf8")).toBe("saved");
    },
  );
});

describe("saving a file into a folder", () => {
  const everything: NewFileFs = { ...real, open, link };
  /** A disk with no hard links, as an external one may be. */
  const noLinks: NewFileFs = {
    ...everything,
    link: async () => {
      throw Object.assign(new Error("operation not supported"), { code: "ENOTSUP" });
    },
  };
  async function* inPieces(data: Uint8Array) {
    yield data.subarray(0, data.length >> 1);
    yield data.subarray(data.length >> 1);
  }
  const saved = (fs: NewFileFs, dir: string, name: string, data: Uint8Array, mark = noMark) =>
    writeNew(fs, dir, name, data.length, inPieces(data), mark);

  for (const [disk, fs] of [
    ["a disk with hard links", everything],
    ["a disk without them", noLinks],
  ] as const) {
    it(`#8096: moving a folder after the file takes its name keeps that save and stops the next on ${disk}`, async () => {
      const parent = folder();
      const dir = join(parent, "chosen");
      const moved = join(parent, "moved");
      mkdirSync(dir);
      const check = await chosenFolder(fs, dir);
      let decoy = "";
      const moveAfter = (finish: NewFileFs["link"]) => async (from: string, to: string) => {
        await finish(from, to);
        renameSync(dir, moved);
        mkdirSync(dir);
        decoy = from;
        writeFileSync(decoy, "another file");
      };
      const moving = { ...fs, link: moveAfter(fs.link), rename: moveAfter(fs.rename) };
      await expect(
        writeNew(moving, dir, "plan.pdf", bytes.length, inPieces(bytes), noMark, check),
      ).resolves.toBe("plan.pdf");
      expect(readFileSync(join(moved, "plan.pdf")).equals(bytes)).toBe(true);
      expect(readFileSync(decoy, "utf8")).toBe("another file");
      await expect(
        writeNew(fs, dir, "next.pdf", bytes.length, inPieces(bytes), noMark, check),
      ).rejects.toThrow("folder changed");
      expect(readdirSync(dir)).toEqual([basename(decoy)]);
    });

    it(`#4313: a file saved into a folder never replaces one there, but takes the next free name, on ${disk}`, async () => {
      const dir = folder();
      writeFileSync(join(dir, "plan.pdf"), "the person's own");
      symlinkSync(join(dir, "nowhere"), join(dir, "plan 2.pdf"));
      expect(await saved(fs, dir, "plan.pdf", bytes)).toBe("plan 3.pdf");
      expect(await saved(fs, dir, "notes.md", bytes)).toBe("notes.md");
      expect(readFileSync(join(dir, "plan.pdf"), "utf8")).toBe("the person's own");
      expect(existsSync(join(dir, "nowhere"))).toBe(false);
      expect(readFileSync(join(dir, "plan 3.pdf")).equals(bytes)).toBe(true);
      expect(readdirSync(dir).sort()).toEqual(["notes.md", "plan 2.pdf", "plan 3.pdf", "plan.pdf"]);
    });

    it(`#4313: saves at once under one name each keep their own bytes, on ${disk}`, async () => {
      const dir = folder();
      const each = [1, 2, 3, 4].map((seed) => bytes.map((byte) => (byte + seed) & 255));
      const names = await Promise.all(each.map((data) => saved(fs, dir, "plan.pdf", data)));
      expect([...names].sort()).toEqual(["plan 2.pdf", "plan 3.pdf", "plan 4.pdf", "plan.pdf"]);
      for (const [at, name] of names.entries())
        expect(readFileSync(join(dir, name)).equals(each[at]!)).toBe(true);
      expect(readdirSync(dir)).toHaveLength(4);
    });

    it(`#4313: a name the disk holds to be one with another is taken, on ${disk}`, async () => {
      const dir = folder();
      writeFileSync(join(dir, "Plan.pdf"), "earlier");
      // What this disk says of names that differ in capitals alone.
      const same = existsSync(join(dir, "plan.pdf"));
      expect(await saved(fs, dir, "plan.pdf", bytes)).toBe(same ? "plan 2.pdf" : "plan.pdf");
      expect(readFileSync(join(dir, "Plan.pdf"), "utf8")).toBe("earlier");
    });

    it(`#4313: a file that can't all be written leaves nothing in the folder, on ${disk}`, async () => {
      const dir = folder();
      writeFileSync(join(dir, "plan.pdf"), "earlier");
      const stopped = async function* () {
        yield bytes;
        throw new Error("The disk went away.");
      };
      await expect(
        writeNew(fs, dir, "plan.pdf", bytes.length * 2, stopped(), noMark),
      ).rejects.toThrow("The disk went away.");
      await expect(
        writeNew(fs, dir, "plan.pdf", bytes.length + 1, inPieces(bytes), noMark),
      ).rejects.toThrow("incomplete");
      await expect(
        writeNew(fs, dir, "plan.pdf", bytes.length - 1, inPieces(bytes), noMark),
      ).rejects.toThrow("didn't load");
      expect(readdirSync(dir)).toEqual(["plan.pdf"]);
      expect(readFileSync(join(dir, "plan.pdf"), "utf8")).toBe("earlier");
    });

    it(`#4313: a file saved into a folder is whole and marked before it takes its name, on ${disk}`, async () => {
      const dir = folder();
      const seen: Array<{ named: string[]; held: number }> = [];
      const name = await saved(fs, dir, "plan.pdf", bytes, async (path) => {
        const named = readdirSync(dir).filter((each) => !each.endsWith(".part"));
        seen.push({ named, held: readFileSync(path).length });
      });
      expect(name).toBe("plan.pdf");
      expect(seen).toEqual([{ named: [], held: bytes.length }]);
    });
  }

  it("#4313: a save that dies at any point on a disk without hard links leaves no cut file under its name", async () => {
    const left = new Set<string>();
    for (let last = 0, done = false; !done; last += 1) {
      const dir = folder();
      const opened: Array<{ close(): Promise<void> }> = [];
      let calls = 0;
      // The process is gone after `last` calls to the disk: the next is not made, a write is made
      // half, and nothing comes after it, no cleaning up either.
      const alive = () => (calls += 1) <= last;
      const step = <T>(run: () => Promise<T>) =>
        alive() ? run() : Promise.reject<T>(new Error("The process is gone."));
      const dying: NewFileFs = {
        readFile: (path) => step(() => noLinks.readFile(path)),
        writeFile: (path, data, options) => step(() => noLinks.writeFile(path, data, options)),
        rename: (from, to) => step(() => noLinks.rename(from, to)),
        rm: (path, options) => step(() => noLinks.rm(path, options)),
        stat: (path) => step(() => noLinks.stat(path)),
        link: (from, to) => step(() => noLinks.link(from, to)),
        open: async (path, flags, mode) => {
          const file = await step(() => open(path, flags, mode));
          opened.push(file);
          return {
            write: async (data, offset, length) => {
              if (alive()) return file.write(data, offset, length);
              if (calls === last + 1) await file.write(data, offset, length >> 1);
              throw new Error("The process is gone.");
            },
            stat: () => step(() => file.stat()),
            close: () => step(() => file.close()),
          };
        },
      };
      done = await saved(dying, dir, "plan.pdf", bytes).then(
        () => true,
        () => false,
      );
      for (const file of opened) await file.close();
      const target = join(dir, "plan.pdf");
      const held = existsSync(target) ? readFileSync(target) : null;
      left.add(
        held === null
          ? "nothing"
          : held.length === 0
            ? "an empty file"
            : held.equals(bytes)
              ? "the whole file"
              : "a cut file",
      );
    }
    expect([...left].sort()).toEqual(["an empty file", "nothing", "the whole file"]);
  });

  it("#4313: what another program puts under the name meanwhile is kept, on a disk without hard links", async () => {
    const writes = (path: string) => writeFileSync(path, "theirs");
    const replaces = (path: string) => {
      writeFileSync(`${path}.new`, "");
      renameSync(`${path}.new`, path);
    };
    for (const [put, theirs] of [
      [writes, "theirs"],
      [replaces, ""],
    ] as const) {
      const dir = folder();
      let first = true;
      const meanwhile: NewFileFs = {
        ...noLinks,
        // Between the claim and the look at it that comes just before the move.
        stat: async (path) => {
          if (first && basename(path) === "plan.pdf") {
            first = false;
            put(path);
          }
          return stat(path);
        },
      };
      await expect(saved(meanwhile, dir, "plan.pdf", bytes)).rejects.toThrow(
        "took the file's name",
      );
      expect(first).toBe(false);
      expect(readFileSync(join(dir, "plan.pdf"), "utf8")).toBe(theirs);
      expect(readdirSync(dir)).toEqual(["plan.pdf"]);
    }
  });

  it("#4313: a move that fails on a disk without hard links takes back its own empty file alone", async () => {
    for (const theirs of [null, "theirs"]) {
      const dir = folder();
      const failing: NewFileFs = {
        ...noLinks,
        rename: async (_from, to) => {
          if (theirs !== null) writeFileSync(to, theirs);
          throw new Error("no space left");
        },
      };
      await expect(saved(failing, dir, "plan.pdf", bytes)).rejects.toThrow("no space left");
      expect(readdirSync(dir)).toEqual(theirs === null ? [] : ["plan.pdf"]);
      if (theirs !== null) expect(readFileSync(join(dir, "plan.pdf"), "utf8")).toBe(theirs);
    }
  });
});

/** What the page is told of a saved file's place: a receipt and the button's words, and no more. */
const PLACE = {
  id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
  showLabel: expect.stringMatching(/^Show in (Finder|File Explorer|folder)$/) as string,
};
const placed = (name: string) => ({ status: "saved", name, place: PLACE });

describe("the main process's save handler", () => {
  let id = 0;
  /** A window's page, as the handler sees its sender. */
  const page = () => Object.assign(new Emitter(), { id: (id += 1) });
  const save = (sender: EventEmitter, name: string, data: unknown) =>
    Promise.resolve().then(
      () =>
        electron.handlers.get("clawtrate:save")!({ sender }, { name, data }) as Promise<unknown>,
    );
  const dialogOpened = () => vi.waitFor(() => expect(electron.dialogs.length).toBe(1));
  const answer = (chosen: Chosen) => electron.dialogs.shift()!.answer(chosen);
  /** A byte of every value, a byte-order mark and a long pattern: what a reader may supply. */
  const supplied = () =>
    Uint8Array.from([
      ...Array.from({ length: 256 }, (_, i) => i),
      239,
      187,
      191,
      ...Array.from({ length: 70_000 }, (_, i) => (i * 37 + 11) & 255),
    ]);

  beforeAll(async () => {
    electron.appDir = folder();
    process.env.CLAWTRATE_DATA_DIR = join(electron.appDir, "gateway");
    await import("../src/main/index.ts");
    await vi.waitFor(() => expect(electron.handlers.has("clawtrate:save")).toBe(true));
  });
  afterEach(() => {
    while (electron.dialogs.length) answer({ canceled: true });
  });
  afterAll(() => {
    for (const dir of electron.userData.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("F-319: writes exactly the bytes the page handed over, where the dialog chose", async () => {
    const dir = folder();
    const bytes = supplied();
    const pending = save(page(), "../usage.png", bytes.slice().buffer);
    await dialogOpened();
    expect(electron.dialogs[0]!.options.defaultPath).toBe(join(electron.appDir, "usage.png"));
    answer({ canceled: false, filePath: join(dir, "chosen.png") });
    expect(await pending).toEqual(placed("chosen.png"));
    expect(readFileSync(join(dir, "chosen.png")).equals(bytes)).toBe(true);
  });

  it("#4313: files saved from a chat are marked as downloads; nothing is marked when nothing was saved", async () => {
    const dir = folder();
    marks.length = 0;
    const saved = save(page(), "a.bin", supplied().buffer);
    await dialogOpened();
    answer({ canceled: false, filePath: join(dir, "a.bin") });
    expect(await saved).toEqual(placed("a.bin"));
    // The file beside it, holding every byte, before it took the name.
    expect(marks).toHaveLength(1);
    expect(dirname(marks[0]!.path)).toBe(dir);
    expect(marks[0]!.held?.equals(supplied())).toBe(true);
    expect(readdirSync(dir)).toEqual(["a.bin"]);
    const cancelled = save(page(), "b.bin", supplied().buffer);
    await dialogOpened();
    answer({ canceled: true });
    expect(await cancelled).toEqual({ status: "cancelled" });
    const failed = save(page(), "c.bin", supplied().buffer);
    await dialogOpened();
    answer({ canceled: false, filePath: join(dir, "missing", "c.bin") });
    expect(await failed).toMatchObject({ status: "failed", target: "absent" });
    expect(marks).toHaveLength(1);
  });

  it("F-319: refuses more than the largest content a reader sends, before any dialog", async () => {
    await expect(save(page(), "big.bin", new ArrayBuffer(MAX_SAVE_BYTES + 1))).rejects.toThrow(
      /more than any of the gateway's readers sends/,
    );
    expect(electron.dialogs).toHaveLength(0);
  });

  it("F-319: holds the bytes once, for one dialog at a time; a cancelled dialog releases them", async () => {
    const one = page();
    const handed = new ArrayBuffer(MAX_SAVE_BYTES);
    const first = save(one, "a.bin", handed);
    await dialogOpened();
    // Moved out of the request: the handler's copy is the only one.
    expect(handed.byteLength).toBe(0);
    await expect(save(one, "b.bin", new ArrayBuffer(1))).rejects.toThrow(/waiting to be saved/);
    await expect(save(page(), "c.bin", new ArrayBuffer(1))).rejects.toThrow(/waiting to be saved/);
    expect(electron.dialogs).toHaveLength(1);
    answer({ canceled: true });
    expect(await first).toEqual({ status: "cancelled" });
    const again = save(one, "d.bin", new ArrayBuffer(1));
    await dialogOpened();
    answer({ canceled: true });
    expect(await again).toEqual({ status: "cancelled" });
  });

  it("F-319: a failed write releases the bytes", async () => {
    const one = page();
    const failed = save(one, "a.bin", new ArrayBuffer(3));
    await dialogOpened();
    answer({ canceled: false, filePath: join(folder(), "missing", "a.bin") });
    expect(await failed).toMatchObject({ status: "failed", target: "absent" });
    const again = save(one, "b.bin", new ArrayBuffer(1));
    await dialogOpened();
    answer({ canceled: true });
    await again;
  });

  it("F-319: a page reloaded while its dialog is open never has the next page's bytes written there", async () => {
    const sender = page();
    const before = save(sender, "old.bin", Uint8Array.from([1, 1, 1]).buffer);
    await dialogOpened();
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    // The same window's next page saves while the old dialog is still open.
    const after = save(sender, "new.bin", Uint8Array.from([2, 2]).buffer);
    await vi.waitFor(() => expect(electron.dialogs).toHaveLength(2));
    const dir = folder();
    answer({ canceled: false, filePath: join(dir, "old.bin") });
    expect(await before).toEqual({ status: "cancelled" });
    expect(existsSync(join(dir, "old.bin"))).toBe(false);
    answer({ canceled: false, filePath: join(dir, "new.bin") });
    expect(await after).toEqual(placed("new.bin"));
    expect([...readFileSync(join(dir, "new.bin"))]).toEqual([2, 2]);
  });

  it("F-319: a window or page that goes while its dialog is open has its bytes dropped and nothing written", async () => {
    for (const goes of [
      (sender: EventEmitter) => sender.emit("destroyed"),
      (sender: EventEmitter) => sender.emit("render-process-gone"),
      (sender: EventEmitter) =>
        sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
    ]) {
      const sender = page();
      const pending = save(sender, "a.bin", new ArrayBuffer(8));
      await dialogOpened();
      goes(sender);
      // Released at once: another page may save while that dialog is still open.
      const other = save(page(), "b.bin", new ArrayBuffer(1));
      await vi.waitFor(() => expect(electron.dialogs).toHaveLength(2));
      const target = join(folder(), "a.bin");
      answer({ canceled: false, filePath: target });
      expect(await pending).toEqual({ status: "cancelled" });
      expect(existsSync(target)).toBe(false);
      answer({ canceled: true });
      await other;
    }
  });

  describe("a file a bot handed over, on the engine", () => {
    const TASK = "task-1";
    const STAMP = { gatewayId: "engine-a", target: 1 };
    /** A page with the task open: its session is made by its first command. */
    const opened = async (sender: EventEmitter = page()) => {
      const { origin } = (await electron.handlers.get("clawtrate:hello")!({ sender })) as {
        origin: string;
      };
      await electron.handlers.get("clawtrate:command")!(
        { sender },
        { type: "openSession", key: TASK },
        origin,
      );
      return sender;
    };
    it("#6634: an app export streams every page through the save dialog and leaves a failed export untouched", async () => {
      const sender = await opened();
      const target = join(folder(), "entries.json");
      const save = () =>
        electron.handlers.get("clawtrate:saveAppExport")!(
          { sender },
          {
            name: "entries.json",
            appId: "a",
            collection: null,
            stamp: STAMP,
          },
        );
      marks.length = 0;
      for (const changed of [1, 2]) {
        electron.apply
          .mockResolvedValueOnce({
            app: { collections: [] },
            records: [{ id: "a" }],
            changed: 1,
            next: "a",
          })
          .mockResolvedValueOnce({ records: [{ id: "b" }], changed, next: null });
        const result = save();
        await dialogOpened();
        answer({ canceled: false, filePath: target });
        expect(await result).toMatchObject(
          changed === 1 ? { status: "saved" } : { status: "failed", target: "unchanged" },
        );
        expect(marks).toHaveLength(1);
        expect(marks[0]!.held).toEqual(readFileSync(target));
        expect(electron.apply).toHaveBeenLastCalledWith({
          type: "exportApp",
          appId: "a",
          stamp: STAMP,
          after: "a",
        });
        expect(JSON.parse(readFileSync(target, "utf8")).records).toEqual([
          { id: "a" },
          { id: "b" },
        ]);
      }
    });

    const saveHanded = (sender: EventEmitter, request: Record<string, unknown>) =>
      Promise.resolve().then(
        () =>
          electron.handlers.get("clawtrate:saveHanded")!({ sender }, request) as Promise<unknown>,
      );
    const named = (name = "report.bin", fileId = "file-1") => ({
      taskId: TASK,
      fileId,
      name,
      stamp: STAMP,
    });
    const piece = (length: number, seed: number) =>
      Uint8Array.from({ length }, (_, i) => (i * 13 + seed) & 255);
    /** The engine serves a file of `size` as these pieces; "wait" holds the read until `go`. */
    function serving(size: number, pieces: Array<Uint8Array | Error | "wait">) {
      const asked: unknown[] = [];
      let reads = 0;
      let go = () => {};
      const waiting = new Promise<void>((resolve) => (go = resolve));
      electron.handed = (stamp, taskId, fileId) => {
        asked.push({ stamp, taskId, fileId });
        return {
          size,
          async *pieces() {
            for (const next of pieces) {
              reads += 1;
              if (next === "wait") await waiting;
              else if (next instanceof Error) throw next;
              else yield next;
            }
          },
        };
      };
      return { asked, reads: () => reads, go: () => go() };
    }

    it("writes a file of several pieces byte for byte, then moves it where the dialog chose", async () => {
      const pieces = [piece(512 * 1024, 1), piece(512 * 1024, 2), piece(4321, 3)];
      const whole = Buffer.concat(pieces);
      const { asked } = serving(whole.length, pieces);
      const dir = folder();
      const pending = saveHanded(await opened(), { ...named("../report.bin"), extra: 1 });
      await dialogOpened();
      expect(electron.dialogs[0]!.options.defaultPath).toBe(join(electron.appDir, "report.bin"));
      answer({ canceled: false, filePath: join(dir, "chosen.bin") });
      expect(await pending).toEqual(placed("chosen.bin"));
      expect(readFileSync(join(dir, "chosen.bin")).equals(whole)).toBe(true);
      expect(readdirSync(dir)).toEqual(["chosen.bin"]);
      expect(asked).toEqual([{ stamp: STAMP, taskId: TASK, fileId: "file-1" }]);
    });

    it("leaves no file beside the target and the target as it was, whatever stops it", async () => {
      const cases: Array<{
        why: string;
        size: number;
        pieces: Array<Uint8Array | Error | "wait">;
        during?: (sender: EventEmitter) => void;
        said: unknown;
      }> = [
        {
          why: "a failure part way",
          size: 8,
          pieces: [piece(4, 1), new Error("The disk went away.")],
          said: { status: "failed", message: "The disk went away.", target: "unchanged" },
        },
        {
          why: "the engine closing",
          size: 8,
          pieces: [piece(4, 1), new Error(NOT_CONNECTED)],
          said: { status: "failed", message: NOT_CONNECTED, target: "unchanged" },
        },
        {
          why: "fewer bytes than its size",
          size: 8,
          pieces: [piece(4, 1)],
          said: {
            status: "failed",
            message: "The file's content arrived incomplete.",
            target: "unchanged",
          },
        },
        {
          why: "bytes past its size",
          size: 6,
          pieces: [piece(4, 1), piece(4, 2), piece(4, 3)],
          said: { status: "failed", message: "The file didn't load.", target: "unchanged" },
        },
        {
          why: "the window closing",
          size: 8,
          pieces: [piece(4, 1), "wait", piece(4, 2)],
          during: (sender) => sender.emit("destroyed"),
          said: { status: "cancelled" },
        },
      ];
      for (const { why, size, pieces, during, said } of cases) {
        const served = serving(size, pieces);
        const dir = folder();
        const target = join(dir, "kept.bin");
        writeFileSync(target, "earlier");
        const sender = await opened();
        const pending = saveHanded(sender, named());
        await dialogOpened();
        answer({ canceled: false, filePath: target });
        if (during) {
          await vi.waitFor(() => expect(served.reads()).toBe(2));
          during(sender);
          served.go();
        }
        expect(await pending, why).toEqual(said);
        expect(readdirSync(dir), why).toEqual(["kept.bin"]);
        expect(readFileSync(target, "utf8"), why).toBe("earlier");
      }
    });

    it("#4313: a file a bot handed over, once saved, is marked as a download", async () => {
      const pieces = [piece(9, 4)];
      serving(9, pieces);
      const dir = folder();
      marks.length = 0;
      const pending = saveHanded(await opened(), named(".plan\u202Edraft.md"));
      await dialogOpened();
      expect(electron.dialogs[0]!.options.defaultPath).toBe(join(electron.appDir, "plandraft.md"));
      answer({ canceled: false, filePath: join(dir, "plandraft.md") });
      expect(await pending).toEqual(placed("plandraft.md"));
      expect(marks).toHaveLength(1);
      expect(dirname(marks[0]!.path)).toBe(dir);
      expect(marks[0]!.held?.equals(Buffer.from(pieces[0]!))).toBe(true);
      expect(readdirSync(dir)).toEqual(["plandraft.md"]);
      const failing = serving(8, [piece(4, 1), new Error("The disk went away.")]);
      const stopped = saveHanded(await opened(), named());
      await dialogOpened();
      answer({ canceled: false, filePath: join(dir, "kept.bin") });
      expect(await stopped).toMatchObject({ status: "failed", target: "absent" });
      expect(failing.reads()).toBe(2);
      expect(marks).toHaveLength(1);
    });

    it("#6117: closing the window stops a pending retry for an export or a file a bot sent", async () => {
      for (const handed of [false, true]) {
        const dir = folder();
        const target = join(dir, "kept.bin");
        writeFileSync(target, "earlier");
        const sender = await opened();
        if (handed) serving(4, [piece(4, 1)]);
        const pending = handed
          ? saveHanded(sender, named())
          : save(sender, "plan.clawtrate-bot.json", supplied().buffer);
        await dialogOpened();
        vi.mocked(rename).mockImplementationOnce(async () => {
          sender.emit("destroyed");
          throw Object.assign(new Error("held"), { code: "EBUSY" });
        });
        answer({ canceled: false, filePath: target });
        expect(await pending).toEqual({ status: "cancelled" });
        expect(readdirSync(dir)).toEqual(["kept.bin"]);
        expect(readFileSync(target, "utf8")).toBe("earlier");
      }
    });

    it("#4313: a window that closes while its file is marked leaves the target as it was", async () => {
      serving(4, [piece(4, 1)]);
      const dir = folder();
      const target = join(dir, "kept.bin");
      writeFileSync(target, "earlier");
      const sender = await opened();
      const pending = saveHanded(sender, named());
      await dialogOpened();
      marking.during = () => sender.emit("destroyed");
      answer({ canceled: false, filePath: target });
      expect(await pending).toEqual({ status: "cancelled" });
      expect(readdirSync(dir)).toEqual(["kept.bin"]);
      expect(readFileSync(target, "utf8")).toBe("earlier");
    });

    it("reads nothing when the dialog is cancelled", async () => {
      const served = serving(4, [piece(4, 1)]);
      const pending = saveHanded(await opened(), named());
      await dialogOpened();
      answer({ canceled: true });
      expect(await pending).toEqual({ status: "cancelled" });
      expect(served.reads()).toBe(0);
    });

    it("takes no path and no bytes from the page, and only a file of a task it has open", async () => {
      const pieces = [piece(10, 7)];
      serving(10, pieces);
      const dir = folder();
      const elsewhere = join(dir, "elsewhere.bin");
      const pending = saveHanded(await opened(), {
        ...named("notes.txt"),
        path: elsewhere,
        filePath: elsewhere,
        data: Uint8Array.from([9, 9, 9]).buffer,
      });
      await dialogOpened();
      expect(electron.dialogs[0]!.options.defaultPath).toBe(join(electron.appDir, "notes.txt"));
      answer({ canceled: false, filePath: join(dir, "chosen.txt") });
      expect(await pending).toEqual(placed("chosen.txt"));
      expect(readFileSync(join(dir, "chosen.txt")).equals(Buffer.from(pieces[0]!))).toBe(true);
      expect(existsSync(elsewhere)).toBe(false);
      await expect(saveHanded(await opened(), { ...named(), taskId: "task-2" })).rejects.toThrow(
        NOT_OPEN_IN_VIEW,
      );
      await expect(saveHanded(page(), named())).rejects.toThrow(NOT_OPEN_IN_VIEW);
      await expect(saveHanded(await opened(), { ...named(), fileId: 7 })).rejects.toThrow(
        "invalid file",
      );
      expect(electron.dialogs).toHaveLength(0);
    });

    it("#6742: a file of the workspace, or of a task the page has open, saves whole from the engine by where it is, never by what the page holds", async () => {
      const pieces = [piece(512 * 1024, 1), piece(512 * 1024, 2), piece(33, 3)];
      const whole = Buffer.concat(pieces);
      const asked: unknown[] = [];
      electron.workFile = (stamp, file) => {
        asked.push({ stamp, file });
        return {
          name: "counts.csv",
          size: whole.length,
          async *pieces() {
            yield* pieces;
          },
        };
      };
      const saveWork = (sender: EventEmitter, file: unknown) =>
        Promise.resolve().then(
          () =>
            electron.handlers.get("clawtrate:saveWorkFile")!(
              { sender },
              { file, stamp: STAMP, name: "../counts.csv", data: piece(9, 9).buffer },
            ) as Promise<unknown>,
        );
      const sender = await opened();
      const places = [
        { kind: "workspace", botId: "ada", path: "out/counts.csv" },
        { kind: "task", key: TASK, path: "out/counts.csv" },
      ];
      for (const place of places) {
        const dir = folder();
        const pending = saveWork(sender, place);
        await dialogOpened();
        expect(electron.dialogs[0]!.options.defaultPath).toBe(join(electron.appDir, "counts.csv"));
        // A second press while this one is under way fails nothing.
        expect(await saveWork(sender, place)).toEqual({ status: "busy", message: ALREADY_SAVING });
        answer({ canceled: false, filePath: join(dir, "counts.csv") });
        expect(await pending).toEqual(placed("counts.csv"));
        expect(readFileSync(join(dir, "counts.csv")).equals(whole)).toBe(true);
        expect(asked.shift()).toEqual({ stamp: STAMP, file: place });
        asked.length = 0;
      }
      await expect(saveWork(sender, { ...places[1], key: "task-2" })).rejects.toThrow(
        NOT_OPEN_IN_VIEW,
      );
      for (const wrong of [null, { kind: "workspace", path: "a" }, { kind: "task", key: TASK }])
        await expect(saveWork(sender, wrong)).rejects.toThrow("invalid file");
      expect(asked).toEqual([]);
      // Why the engine gives no such file, before any dialog.
      electron.workFile = () => {
        throw new Error("That file is gone.");
      };
      expect(await saveWork(sender, places[0])).toEqual({
        status: "failed",
        message: "That file is gone.",
        target: "absent",
      });
      expect(electron.dialogs).toHaveLength(0);
    });

    it("refuses a file past the engine's limit before any dialog", async () => {
      const served = serving(MAX_SENT_FILE_BYTES + 1, []);
      expect(await saveHanded(await opened(), named("huge.bin"))).toEqual({
        status: "failed",
        message: fileTooLarge("huge.bin"),
        target: "absent",
      });
      expect(electron.dialogs).toHaveLength(0);
      expect(served.reads()).toBe(0);
    });

    it("saves a file once at a time: a second save of it while one runs is answered busy, not failed", async () => {
      serving(4, [piece(4, 1)]);
      const sender = await opened();
      const first = saveHanded(sender, named());
      await dialogOpened();
      expect(await saveHanded(sender, named())).toEqual({
        status: "busy",
        message: "This file is already being saved.",
      });
      expect(ALREADY_SAVING).toBe("This file is already being saved.");
      expect(electron.dialogs).toHaveLength(1);
      answer({ canceled: true });
      expect(await first).toEqual({ status: "cancelled" });
      const again = saveHanded(sender, named());
      await dialogOpened();
      answer({ canceled: true });
      expect(await again).toEqual({ status: "cancelled" });
    });

    describe("#8996: the button beside a save's words", () => {
      /** The app's own page, as the window shows it: the only one that may ask. */
      function appPage() {
        const { webContents } = electron.window!;
        const url = pathToFileURL(join(import.meta.dirname, "../src/renderer/index.html")).href;
        const mainFrame = { url, detached: false };
        Object.assign(webContents, { mainFrame, setWindowOpenHandler() {} });
        appEvents.emit("web-contents-created", {}, webContents);
        webContents.emit("did-navigate", {}, url);
        return { sender: webContents, senderFrame: mainFrame };
      }
      const show = (asks: unknown, id: unknown) =>
        Promise.resolve().then(() => electron.handlers.get("clawtrate:showPicture")!(asks, id));
      const idOf = (result: unknown) => (result as { place: { id: string } }).place.id;
      beforeEach(() => void electron.shown.splice(0));

      it.each(["held bytes", "a handed file", "a file of a bot's folder", "an app export"])(
        "#8996: after a save of %s, it shows the file that save wrote",
        async (kind) => {
          const sender = await opened();
          const dir = folder();
          const target = join(dir, "chosen.bin");
          serving(4, [piece(4, 1)]);
          electron.workFile = () => ({
            ...{ name: "chosen.bin", size: 4 },
            async *pieces() {
              yield piece(4, 1);
            },
          });
          const asked = { stamp: STAMP, name: "chosen.bin" };
          const call = (channel: string, raw: unknown) =>
            electron.handlers.get(channel)!({ sender }, raw) as Promise<unknown>;
          if (kind === "an app export")
            electron.apply.mockResolvedValueOnce({
              ...{ app: { collections: [] }, records: [], changed: 1, next: null },
            });
          const pending =
            kind === "held bytes"
              ? save(sender, "chosen.bin", piece(4, 1).buffer)
              : kind === "a handed file"
                ? saveHanded(sender, named())
                : kind === "an app export"
                  ? call("clawtrate:saveAppExport", { ...asked, appId: "a", collection: null })
                  : call("clawtrate:saveWorkFile", {
                      ...{ ...asked, file: { kind: "workspace", botId: "ada", path: "x.bin" } },
                    });
          await dialogOpened();
          answer({ canceled: false, filePath: target });
          const result = await pending;
          expect(result).toEqual(placed("chosen.bin"));
          // The page learns the name and a receipt, never where the file is.
          expect(JSON.stringify(result)).not.toContain(dir);
          expect(await show(appPage(), idOf(result))).toBe(true);
          expect(electron.shown).toEqual([target]);
        },
      );

      it("#8996: several files at once have one, which shows the first of them still there", async () => {
        electron.handed = (_stamp, _taskId, fileId) => {
          if (fileId === "lost") throw new Error("The file didn't load.");
          return {
            ...{ name: `${fileId}.txt`, size: 4 },
            async *pieces() {
              yield piece(4, 1);
            },
          };
        };
        const dir = folder();
        const pending = electron.handlers.get("clawtrate:saveHandedFiles")!(
          { sender: await opened() },
          { taskId: TASK, fileIds: ["lost", "a", "b"], stamp: STAMP },
        ) as Promise<unknown>;
        await vi.waitFor(() => expect(electron.pickers).toHaveLength(1));
        electron.pickers.shift()!.answer({ canceled: false, filePaths: [dir] });
        const id = idOf(await pending);
        expect(await show(appPage(), id)).toBe(true);
        rmSync(join(dir, "a.txt"));
        expect(await show(appPage(), id)).toBe(true);
        rmSync(join(dir, "b.txt"));
        expect(await show(appPage(), id)).toBe(false);
        expect(electron.shown).toEqual([join(dir, "a.txt"), join(dir, "b.txt")]);
      });

      it("#8996: a save that failed, was cancelled or found the same file there has none", async () => {
        const dir = folder();
        const target = join(dir, "same.bin");
        const bytes = piece(4, 1);
        const ends = async (chosen: Chosen) => {
          const pending = save(page(), "same.bin", bytes.slice().buffer);
          await dialogOpened();
          answer(chosen);
          const result = await pending;
          expect(result).not.toHaveProperty("place");
          return result;
        };
        expect(await ends({ canceled: true })).toEqual({ status: "cancelled" });
        const missing = join(dir, "missing", "same.bin");
        expect(await ends({ canceled: false, filePath: missing })).toMatchObject({
          ...{ status: "failed", target: "absent" },
        });
        // Another program puts the same bytes there first.
        marking.during = () => writeFileSync(target, bytes);
        expect(await ends({ canceled: false, filePath: target })).toMatchObject({
          ...{ status: "failed", target: "saved-anyway" },
        });
      });

      it("#8996: only the app's page can ask, by a receipt and never by a path", async () => {
        const target = join(folder(), "chosen.bin");
        const pending = save(page(), "chosen.bin", piece(4, 1).buffer);
        await dialogOpened();
        answer({ canceled: false, filePath: target });
        const id = idOf(await pending);
        const own = appPage();
        await expect(show({ ...own, sender: page() }, id)).rejects.toThrow("not the app's page");
        await expect(show({ ...own, senderFrame: { ...own.senderFrame } }, id)).rejects.toThrow(
          "not the app's page",
        );
        for (const other of [target, [target], { id }, null, ""])
          expect(await show(own, other)).toBe(false);
        expect(electron.shown).toEqual([]);
        // The place outlives the page that saved: only what the page kept of it goes with a reload.
        expect(await show(appPage(), id)).toBe(true);
      });
    });

    describe("several at once, into one folder", () => {
      type Handed = { name: string; pieces: Array<Uint8Array | Error | "wait">; size?: number };
      /** The engine serves these files by id, as `serving` serves one; any other isn't in the task. */
      function servingAll(handed: Record<string, Handed>) {
        const read: string[] = [];
        let go = () => {};
        const waiting = new Promise<void>((resolve) => (go = resolve));
        electron.handed = (stamp, taskId, fileId) => {
          expect({ stamp, taskId }).toEqual({ stamp: STAMP, taskId: TASK });
          const file = handed[fileId];
          if (!file) throw new Error("The file didn't load.");
          const whole = file.pieces.filter((each) => each instanceof Uint8Array);
          return {
            name: file.name,
            size: file.size ?? whole.reduce((sum, each) => sum + each.length, 0),
            async *pieces() {
              for (const next of file.pieces) {
                read.push(fileId);
                if (next === "wait") await waiting;
                else if (next instanceof Error) throw next;
                else yield next;
              }
            },
          };
        };
        return { read, go: () => go() };
      }
      const saveAll = (sender: EventEmitter, fileIds: unknown, more: object = {}) =>
        Promise.resolve().then(
          () =>
            electron.handlers.get("clawtrate:saveHandedFiles")!(
              { sender },
              { taskId: TASK, fileIds, stamp: STAMP, ...more },
            ) as Promise<unknown>,
        );
      const pickerOpened = () => vi.waitFor(() => expect(electron.pickers).toHaveLength(1));
      const choose = (dir: string | null) =>
        electron.pickers
          .shift()!
          .answer(
            dir === null
              ? { canceled: true, filePaths: [] }
              : { canceled: false, filePaths: [dir] },
          );
      afterEach(() => {
        while (electron.pickers.length) choose(null);
        marking.stuck = false;
      });

      it("#4313: several files are saved into the one folder chosen, starting in Downloads", async () => {
        const one = [piece(512 * 1024, 1), piece(99, 2)];
        const two = [piece(700, 3)];
        servingAll({ a: { name: "plan.pdf", pieces: one }, b: { name: "notes.md", pieces: two } });
        const dir = folder();
        const pending = saveAll(await opened(), ["a", "b"]);
        await pickerOpened();
        expect(electron.pickers[0]!.options).toEqual({
          defaultPath: electron.appDir,
          title: "Choose where to save 2 files.",
          message: "Choose where to save 2 files.",
          properties: ["openDirectory", "createDirectory"],
        });
        choose(dir);
        const said = await pending;
        expect(said).toEqual({
          status: "done",
          files: [
            { status: "saved", name: "plan.pdf" },
            { status: "saved", name: "notes.md" },
          ],
          place: PLACE,
        });
        expect(JSON.stringify(said)).not.toContain(dir);
        expect(readFileSync(join(dir, "plan.pdf")).equals(Buffer.concat(one))).toBe(true);
        expect(readFileSync(join(dir, "notes.md")).equals(Buffer.concat(two))).toBe(true);
        expect(readdirSync(dir).sort()).toEqual(["notes.md", "plan.pdf"]);
        expect(electron.dialogs).toHaveLength(0);
      });

      it("#4313: names that become one, and the same file twice, each get a name of their own", async () => {
        servingAll({
          a: { name: "a:b.md", pieces: [piece(5, 1)] },
          b: { name: "a_b.md", pieces: [piece(5, 2)] },
          c: { name: ".env", pieces: [piece(5, 3)] },
          d: { name: "env", pieces: [piece(5, 4)] },
          e: { name: "../../away/plan\u202Efdp.sh", pieces: [piece(5, 5)] },
        });
        const dir = folder();
        writeFileSync(join(dir, "env"), "the person's own");
        const pending = saveAll(await opened(), ["a", "b", "c", "d", "e", "a"]);
        await pickerOpened();
        choose(dir);
        expect(await pending).toEqual({
          status: "done",
          files: ["a_b.md", "a_b 2.md", "env 2", "env 3", "planfdp.sh", "a_b 3.md"].map((name) => ({
            status: "saved",
            name,
          })),
          place: PLACE,
        });
        expect(readFileSync(join(dir, "env"), "utf8")).toBe("the person's own");
        expect([...readFileSync(join(dir, "a_b 3.md"))]).toEqual([...piece(5, 1)]);
        expect(readdirSync(dir)).toHaveLength(7);
      });

      it("#4313: each of several files is marked as a download before it takes its name", async () => {
        servingAll({
          a: { name: "a.bin", pieces: [piece(5, 1)] },
          b: { name: "b.bin", pieces: [piece(6, 2)] },
        });
        const dir = folder();
        marks.length = 0;
        const pending = saveAll(await opened(), ["a", "b"]);
        await pickerOpened();
        choose(dir);
        await pending;
        expect(marks.map((mark) => mark.held && [...mark.held])).toEqual([
          [...piece(5, 1)],
          [...piece(6, 2)],
        ]);
        for (const mark of marks) expect(basename(mark.path)).toMatch(/^\.[0-9a-f]+\.part$/);
      });

      it("#4313: after a mark that got stuck, the rest of the files are saved without waiting for theirs", async () => {
        servingAll({
          a: { name: "a.bin", pieces: [piece(5, 1)] },
          b: { name: "b.bin", pieces: [piece(5, 2)] },
          c: { name: "c.bin", pieces: [piece(5, 3)] },
        });
        const dir = folder();
        marks.length = 0;
        marking.stuck = true;
        const pending = saveAll(await opened(), ["a", "b", "c"]);
        await pickerOpened();
        choose(dir);
        await pending;
        expect(marks).toHaveLength(1);
        expect(readdirSync(dir).sort()).toEqual(["a.bin", "b.bin", "c.bin"]);
      });

      it("#4313: a file that fails leaves nothing, the others are saved, and each is counted truly", async () => {
        const served = servingAll({
          a: { name: "a.bin", pieces: [piece(5, 1)] },
          part: {
            name: "part.bin",
            size: 9,
            pieces: [
              piece(5, 1),
              Object.assign(new Error("ENOSPC: no space left on device, write '/private/x'"), {
                code: "ENOSPC",
              }),
            ],
          },
          lost: {
            name: "lost.bin",
            size: 9,
            pieces: [piece(5, 1), new Error("gone from /private")],
          },
          huge: { name: "huge.bin", size: MAX_SENT_FILE_BYTES + 1, pieces: [piece(5, 1)] },
          z: { name: "z.bin", pieces: [piece(5, 2)] },
        });
        const dir = folder();
        const pending = saveAll(await opened(), ["a", "part", "lost", "huge", "missing", "z"]);
        await pickerOpened();
        choose(dir);
        // Each says why, never in a file system's own words, which name the folder.
        expect(await pending).toEqual({
          status: "done",
          files: [
            { status: "saved", name: "a.bin" },
            {
              status: "failed",
              message: "There isn't enough room on the disk. Free some space, then save it again.",
            },
            { status: "failed", message: "The file didn't load." },
            { status: "failed", message: fileTooLarge("huge.bin") },
            { status: "failed", message: "The file didn't load." },
            { status: "saved", name: "z.bin" },
          ],
          place: PLACE,
        });
        expect(readdirSync(dir).sort()).toEqual(["a.bin", "z.bin"]);
        expect(served.read).not.toContain("huge");
      });

      it("#4313: when none of several can be read, that is said with no picker", async () => {
        servingAll({});
        expect(await saveAll(await opened(), ["a", "b"])).toEqual({
          status: "done",
          files: [
            { status: "failed", message: "The file didn't load." },
            { status: "failed", message: "The file didn't load." },
          ],
        });
        expect(electron.pickers).toHaveLength(0);
      });

      it("#7509: a batch stops if a different folder takes the chosen folder’s name", async () => {
        const served = servingAll({
          first: { name: "first.txt", pieces: [piece(6, 1)] },
          second: { name: "second.txt", pieces: ["wait", piece(5, 2)] },
          last: { name: "last.txt", pieces: [piece(4, 3)] },
        });
        const dir = join(folder(), "chosen");
        mkdirSync(dir);
        const pending = saveAll(await opened(), ["first", "second", "last"]);
        await pickerOpened();
        choose(dir);
        await vi.waitFor(() => expect(served.read).toContain("second"));
        let other = "";
        // The stream is closed by the time the mark is applied, even on Windows.
        marking.during = () => {
          const temp = marks.at(-1)!.path;
          renameSync(dir, dir + "-moved");
          mkdirSync(dir);
          other = basename(temp);
          writeFileSync(temp, "unrelated");
        };
        served.go();
        const message = "The file or its folder changed. Choose where to save it again.";
        expect(await pending).toEqual({
          status: "done",
          files: [
            { status: "saved", name: "first.txt" },
            { status: "failed", message },
            { status: "failed", message },
          ],
          place: PLACE,
        });
        expect(served.read).not.toContain("last");
        expect(readdirSync(dir)).toEqual([other]);
        expect(readFileSync(join(dir, other), "utf8")).toBe("unrelated");
        expect(readFileSync(join(dir + "-moved", "first.txt"))).toEqual(Buffer.from(piece(6, 1)));
      });

      it("#4313: a closed folder picker reads and writes nothing", async () => {
        const served = servingAll({ a: { name: "a.bin", pieces: [piece(5, 1)] } });
        const pending = saveAll(await opened(), ["a", "a"]);
        await pickerOpened();
        choose(null);
        expect(await pending).toEqual({ status: "cancelled" });
        expect(served.read).toEqual([]);
      });

      it("#4313: a file being saved is refused in a second save, alone or among several", async () => {
        servingAll({
          a: { name: "a.bin", pieces: [piece(5, 1)] },
          b: { name: "b.bin", pieces: [piece(5, 2)] },
          c: { name: "c.bin", pieces: [piece(5, 3)] },
        });
        const sender = await opened();
        const first = saveAll(sender, ["a", "b"]);
        await pickerOpened();
        const busy = { status: "busy", message: ALREADY_SAVING };
        expect(await saveAll(sender, ["a", "b"])).toEqual(busy);
        expect(await saveAll(sender, ["c", "b"])).toEqual(busy);
        expect(await saveHanded(sender, named("a.bin", "a"))).toEqual(busy);
        expect(electron.pickers).toHaveLength(1);
        expect(electron.dialogs).toHaveLength(0);
        choose(null);
        await first;
        // The refused save held none of its own.
        const again = saveAll(sender, ["c", "b"]);
        await pickerOpened();
        choose(null);
        expect(await again).toEqual({ status: "cancelled" });
      });

      it("#4313: takes no name, path or folder from the page, and only files of a task it has open", async () => {
        servingAll({ a: { name: "a.bin", pieces: [piece(5, 1)] } });
        const dir = folder();
        const elsewhere = folder();
        const pending = saveAll(await opened(), ["a"], {
          names: ["evil.sh"],
          folder: elsewhere,
          path: elsewhere,
          defaultPath: elsewhere,
        });
        await pickerOpened();
        expect(electron.pickers[0]!.options).toMatchObject({ defaultPath: electron.appDir });
        choose(dir);
        expect(await pending).toEqual({
          status: "done",
          files: [{ status: "saved", name: "a.bin" }],
          place: PLACE,
        });
        expect(readdirSync(elsewhere)).toEqual([]);
        await expect(saveAll(await opened(), ["a"], { taskId: "task-2" })).rejects.toThrow(
          NOT_OPEN_IN_VIEW,
        );
        await expect(saveAll(page(), ["a"])).rejects.toThrow(NOT_OPEN_IN_VIEW);
        for (const ids of [[], "a", ["a", 7], [{ name: "a" }], Array(201).fill("a"), undefined])
          await expect(saveAll(await opened(), ids)).rejects.toThrow("invalid files");
        expect(electron.pickers).toHaveLength(0);
      });

      it("#4313: a window that goes part way keeps what was saved, and leaves nothing half written", async () => {
        const served = servingAll({
          a: { name: "a.bin", pieces: [piece(5, 1)] },
          b: { name: "b.bin", size: 10, pieces: [piece(5, 2), "wait", piece(5, 3)] },
          c: { name: "c.bin", pieces: [piece(5, 4)] },
        });
        const dir = folder();
        const sender = await opened();
        const pending = saveAll(sender, ["a", "b", "c"]);
        await pickerOpened();
        choose(dir);
        await vi.waitFor(() => expect(served.read).toEqual(["a", "b", "b"]));
        sender.emit("destroyed");
        expect(await pending).toEqual({ status: "cancelled" });
        served.go();
        expect(readdirSync(dir)).toEqual(["a.bin"]);
        expect(served.read).not.toContain("c");
        // A page gone while the picker was open has nothing written for it.
        const other = await opened();
        const closed = saveAll(other, ["a"]);
        await pickerOpened();
        other.emit("destroyed");
        const untouched = folder();
        choose(untouched);
        expect(await closed).toEqual({ status: "cancelled" });
        expect(readdirSync(untouched)).toEqual([]);
      });
    });

    /** A fresh app so that each case can close its own window or finish its own quit. */
    async function start(os: "darwin" | "win32", withEngine = true) {
      const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
      Object.defineProperty(process, "platform", { ...platform, value: os });
      onTestFinished(() => {
        Object.defineProperty(process, "platform", platform);
      });
      vi.resetModules();
      if (!withEngine) {
        // The host is available, but this launch owns no engine process to stop.
        const { startHostRuntime } = await import("../src/host/runtime.ts");
        const runtime = await (startHostRuntime as unknown as () => Promise<unknown>)();
        const engine = await import("../src/engine/process.ts");
        const start = vi.spyOn(engine, "startSayingWhy").mockResolvedValueOnce(runtime);
        onTestFinished(() => start.mockRestore());
      }
      appEvents.removeAllListeners();
      electron.handlers.clear();
      electron.quit.mockClear();
      electron.stop.mockClear();
      electron.appDir = folder();
      process.env.CLAWTRATE_DATA_DIR = join(electron.appDir, "gateway");
      await import("../src/main/index.ts");
      await vi.waitFor(() => expect(electron.handlers.has("clawtrate:link:take")).toBe(true));
      return electron.window!;
    }

    it.each(["export", "handed file"])(
      "#6117: a chosen %s keeps saving when the Mac window closes during marking or a retry",
      async (kind) => {
        const win = await start("darwin");
        const sender = await opened(win.webContents);
        const handed = kind === "handed file";
        const expected = handed ? piece(4, 1) : supplied();
        for (const action of ["mark", "close", "hide", "minimize"] as const) {
          const dir = folder();
          const target = join(dir, "kept.bin");
          writeFileSync(target, "earlier");
          if (handed) serving(expected.length, [expected]);
          const pending = handed
            ? saveHanded(sender, named())
            : save(sender, "plan.clawtrate-bot.json", expected.slice().buffer);
          await dialogOpened();
          const preventDefault = vi.fn();
          if (action === "mark") marking.during = () => win.emit("close", { preventDefault });
          else {
            vi.mocked(rename).mockImplementationOnce(async () => {
              win.emit(action, { preventDefault });
              throw Object.assign(new Error("held"), { code: "EBUSY" });
            });
          }
          answer({ canceled: false, filePath: target });
          expect(await pending).toEqual(placed("kept.bin"));
          expect(readFileSync(target).equals(expected)).toBe(true);
          expect(readdirSync(dir)).toEqual(["kept.bin"]);
          if (action === "close" || action === "mark") {
            expect(preventDefault).toHaveBeenCalledOnce();
            expect(win.hide).toHaveBeenCalled();
            win.emit("show");
          } else expect(preventDefault).not.toHaveBeenCalled();
        }
      },
    );

    it.each(["export", "handed file"])(
      "#6117: quitting the Mac app stops a chosen %s before a busy rename can retry",
      async (kind) => {
        const win = await start("darwin");
        const sender = await opened(win.webContents);
        const dir = folder();
        const target = join(dir, "kept.bin");
        writeFileSync(target, "earlier");
        serving(4, [piece(4, 1)]);
        const pending =
          kind === "handed file"
            ? saveHanded(sender, named())
            : save(sender, "plan.clawtrate-bot.json", supplied().buffer);
        await dialogOpened();
        vi.mocked(rename).mockImplementationOnce(async () => {
          appEvents.emit("before-quit", { preventDefault: vi.fn() });
          throw Object.assign(new Error("held"), { code: "EBUSY" });
        });
        answer({ canceled: false, filePath: target });
        expect(await pending).toEqual({ status: "cancelled" });
        expect(readFileSync(target, "utf8")).toBe("earlier");
        expect(readdirSync(dir)).toEqual(["kept.bin"]);
        await vi.waitFor(() => expect(electron.quit).toHaveBeenCalledOnce());
      },
    );

    it.each(["navigate", "close", "cancel"])(
      "#6117: leaving an unanswered Mac save dialog starts no write for either kind of file (%s)",
      async (action) => {
        const win = await start("darwin");
        for (const handed of [false, true]) {
          const sender = await opened(win.webContents);
          const dir = folder();
          const served = serving(4, [piece(4, 1)]);
          const pending = handed
            ? saveHanded(sender, named())
            : save(sender, "plan.clawtrate-bot.json", supplied().buffer);
          await dialogOpened();
          marks.length = 0;
          if (action === "close") win.emit("close", { preventDefault: vi.fn() });
          answer({ canceled: action === "cancel", filePath: join(dir, "kept.bin") });
          if (action === "navigate")
            sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
          expect(await pending).toEqual({ status: "cancelled" });
          expect(marks).toHaveLength(0);
          expect(served.reads()).toBe(0);
          expect(readdirSync(dir)).toEqual([]);
          if (action === "close") win.emit("show");
        }
      },
    );

    it("#6117: a file already arriving keeps saving when the Mac window is put away", async () => {
      const win = await start("darwin");
      const sender = await opened(win.webContents);
      const served = serving(8, [piece(4, 1), "wait", piece(4, 2)]);
      const dir = folder();
      const target = join(dir, "kept.bin");
      const pending = saveHanded(sender, named());
      await dialogOpened();
      answer({ canceled: false, filePath: target });
      await vi.waitFor(() => expect(served.reads()).toBe(2));
      win.emit("close", { preventDefault: vi.fn() });
      expect(win.hide).toHaveBeenCalledOnce();
      served.go();
      expect(await pending).toEqual(placed("kept.bin"));
      expect(readFileSync(target)).toEqual(Buffer.concat([piece(4, 1), piece(4, 2)]));
      expect(readdirSync(dir)).toEqual(["kept.bin"]);
    });

    it.each(["finished", "stuck", "without an engine"])(
      "#6117: Windows quit gives a cancelled save time to clean up with a deadline (%s)",
      async (cleanup) => {
        const win = await start("win32", cleanup !== "without an engine");
        const dir = folder();
        const target = join(dir, "kept.bin");
        writeFileSync(target, "earlier");
        const pending = save(win.webContents, "plan.clawtrate-bot.json", supplied().buffer);
        await dialogOpened();
        const held = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const removing = Promise.withResolvers<void>();
        const remove = vi.mocked(rm).getMockImplementation()!;
        vi.mocked(rm).mockImplementationOnce(async (...args) => {
          removing.resolve();
          await release.promise;
          return remove(...args);
        });
        vi.mocked(rename).mockImplementationOnce(async () => {
          held.resolve();
          throw Object.assign(new Error("held"), { code: "EBUSY" });
        });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          answer({ canceled: false, filePath: target });
          await held.promise;
          // Let the retry start waiting. A close must wake it without advancing the clock.
          await new Promise((resolve) => setImmediate(resolve));
          if (cleanup === "finished") win.webContents.emit("destroyed");
          const preventDefault = vi.fn();
          appEvents.emit("before-quit", { preventDefault });
          await removing.promise;
          await new Promise((resolve) => setImmediate(resolve));
          expect(preventDefault).toHaveBeenCalledOnce();
          expect(electron.stop).toHaveBeenCalledTimes(cleanup === "without an engine" ? 0 : 1);
          expect(electron.quit).not.toHaveBeenCalled();
          if (cleanup !== "stuck") {
            release.resolve();
            expect(await pending).toEqual({ status: "cancelled" });
          } else {
            await vi.advanceTimersByTimeAsync(500);
          }
          await new Promise((resolve) => setImmediate(resolve));
          expect(electron.quit).toHaveBeenCalledOnce();
        } finally {
          vi.useRealTimers();
          release.resolve();
          await pending;
        }
        expect(readFileSync(target, "utf8")).toBe("earlier");
        expect(readdirSync(dir)).toEqual(["kept.bin"]);
      },
    );

    it("#6117: quit never waits for an open save dialog or writes its late answer", async () => {
      const win = await start("win32");
      const dir = folder();
      const pending = save(win.webContents, "plan.clawtrate-bot.json", supplied().buffer);
      await dialogOpened();
      appEvents.emit("before-quit", { preventDefault: vi.fn() });
      await vi.waitFor(() => expect(electron.stop).toHaveBeenCalledOnce());
      await new Promise((resolve) => setImmediate(resolve));
      expect(electron.quit).toHaveBeenCalledOnce();
      answer({ canceled: false, filePath: join(dir, "late.json") });
      expect(await pending).toEqual({ status: "cancelled" });
      expect(readdirSync(dir)).toEqual([]);
    });
  });
});
