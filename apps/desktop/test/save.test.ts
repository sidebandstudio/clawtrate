// F-319: a download saves exactly the bytes the reader supplied, and a failed
// write is read back before anything is said about the file that was there.
// The main process's own `save` handler runs here as the app registers it,
// with Electron's modules replaced: what a page hands it is written exactly,
// and it holds no more than a reader sends, for one dialog at a time.
import { MAX_SAVE_BYTES, NOT_OPEN_IN_VIEW } from "@clawtrate/core";
import { fileTooLarge, NOT_CONNECTED } from "@clawtrate/engine-client";
import { MAX_SENT_FILE_BYTES } from "@clawtrate/engine/wire";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ALREADY_SAVING,
  downloadMark,
  HANDED_SAVE_STALLED,
  MARK_TIMEOUT_MS,
  safeFileName,
  untilStopped,
  writeExactly,
  writePieces,
  type Mark,
  type RunProgram,
  type SaveFs,
} from "../src/main/save.ts";
import type * as Save from "../src/main/save.ts";
import type * as LowPower from "../src/main/low-power.ts";

/**
 * Each file the main process marked as a download, in order, with what it held then: its own mark
 * stands in here.
 */
const marks = vi.hoisted(() => [] as Array<{ path: string; held: Buffer | null }>);
/** What happens while the next file is marked. */
const marking = vi.hoisted(() => ({ during: undefined as (() => void) | undefined }));
vi.mock("../src/main/save.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Save>()),
  markDownloaded: async (path: string) => {
    const fs = await import("node:fs");
    marks.push({ path, held: fs.existsSync(path) ? fs.readFileSync(path) : null });
    marking.during?.();
    marking.during = undefined;
  },
}));
/** The mark as it is, for its own checks. */
const { markDownloaded } = await vi.importActual<typeof Save>("../src/main/save.ts");

type Chosen = { canceled: boolean; filePath?: string };
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, raw?: unknown, origin?: unknown) => unknown>(),
  dialogs: [] as Array<{ options: { defaultPath: string }; answer: (chosen: Chosen) => void }>,
  appDir: "",
  /** The data folder a refused start under the test runner chose. */
  userData: [] as string[],
  /** The engine's answer for a handed file a page asks to save. */
  handed: null as null | ((stamp: unknown, taskId: string, fileId: string) => unknown),
}));
// Startup reads no Low Power Mode here: the watch runs no tool, even on a Mac.
vi.mock("../src/main/low-power.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof LowPower>()),
  watchLowPower: () => () => {},
}));

vi.mock("electron", () => {
  const app = {
    setName() {},
    enableSandbox() {},
    setAppUserModelId() {},
    getVersion: () => "1.0.0",
    getAppPath: () => electron.appDir,
    getPath: () => electron.appDir,
    setPath: (_name: string, path: string) => electron.userData.push(path),
    whenReady: async () => {},
    isPackaged: true,
    on() {},
    quit() {},
    requestSingleInstanceLock: () => true,
    setBadgeCount() {},
  };
  class BrowserWindow {
    static getAllWindows = () => [];
    static fromWebContents = () => null;
    webContents = { send() {}, on() {}, isDestroyed: () => false };
    on() {}
    once() {}
    setMenuBarVisibility() {}
    loadFile() {}
    loadURL() {}
    isDestroyed = () => false;
  }
  return {
    app,
    autoUpdater: { on() {}, removeListener() {} },
    BrowserWindow,
    dialog: {
      showSaveDialog: (options: { defaultPath: string }) =>
        new Promise<Chosen>((answer) => electron.dialogs.push({ options, answer })),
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
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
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
      subscribeLocalNotification: () => 0,
      unsubscribeLocalNotification() {},
      subscribeNotification: () => 0,
      unsubscribeNotification() {},
    },
    session: {
      defaultSession: {
        setSpellCheckerLanguages() {},
        webRequest: { onBeforeRequest() {} },
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
      },
    },
    shell: { openExternal() {} },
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
      },
      info: {},
      policy: {},
      // Each page's session has one task open.
      session: () => ({
        apply: async () => undefined,
        openTasks: () => new Set(["task-1"]),
        computerViewer: () => null,
        dispose() {},
      }),
      handedFile: (stamp: unknown, taskId: string, fileId: string) =>
        electron.handed!(stamp, taskId, fileId),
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
      stop: async () => {},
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

  it("#4313: files saved from a chat are marked as downloads by xattr, the path its own argument, on macOS only", async () => {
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
    for (const platform of ["linux", "win32"] as const) await markDownloaded(path, run, platform);
    expect(runs).toHaveLength(1);
  });

  it("#4313: a file system that can't hold the mark keeps the file, and a stuck mark is given up", async () => {
    await expect(
      markDownloaded("/a.txt", async () => Promise.reject(new Error("not supported")), "darwin"),
    ).resolves.toBeUndefined();
    await expect(
      markDownloaded(
        "/a.txt",
        () => {
          throw new Error("no such program");
        },
        "darwin",
      ),
    ).resolves.toBeUndefined();
    vi.useFakeTimers();
    try {
      let ended = false;
      const stuck = markDownloaded("/a.txt", () => new Promise(() => {}), "darwin").then(() => {
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(MARK_TIMEOUT_MS - 1);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await stuck;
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

describe("the main process's save handler", () => {
  let id = 0;
  /** A window's page, as the handler sees its sender. */
  const page = () => Object.assign(new EventEmitter(), { id: (id += 1) });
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
    expect(await pending).toEqual({ status: "saved", name: "chosen.png" });
    expect(readFileSync(join(dir, "chosen.png")).equals(bytes)).toBe(true);
  });

  it("#4313: files saved from a chat are marked as downloads; nothing is marked when nothing was saved", async () => {
    const dir = folder();
    marks.length = 0;
    const saved = save(page(), "a.bin", supplied().buffer);
    await dialogOpened();
    answer({ canceled: false, filePath: join(dir, "a.bin") });
    expect(await saved).toEqual({ status: "saved", name: "a.bin" });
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
    expect(await after).toEqual({ status: "saved", name: "new.bin" });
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
    const opened = async () => {
      const sender = page();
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
      expect(await pending).toEqual({ status: "saved", name: "chosen.bin" });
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
      expect(await pending).toEqual({ status: "saved", name: "plandraft.md" });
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
      expect(await pending).toEqual({ status: "saved", name: "chosen.txt" });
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
  });
});
