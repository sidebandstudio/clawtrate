// A nearly full Mac keeps the version that works (#8386): what counts as too little room for the
// copy an update's first start makes, and what the update does until there is enough. Every figure
// here is made up: no test reads how full this machine is.
import type { UpdateRoom } from "@clawtrate/core";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { roomNeeded } from "../../../../packages/engine/src/record-room.ts";
import { NOTICES_FILE } from "../../src/main/notices.ts";
import {
  IMPORTANT_WAIT_MS,
  loadImportantFree,
  roomToUnpack,
  SCHEMA_REACH,
  updateRoom,
} from "../../src/main/update-room.ts";
import { parseFeed } from "../../src/main/update/feed.ts";
import type { UpdateInstaller } from "../../src/main/update/install.ts";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

const NOW = 134;
const NEXT = 135;

let dir: ReturnType<typeof tempDir>;
beforeEach(() => {
  dir = tempDir();
});

describe("the look at the room", () => {
  afterEach(() => dir.remove());

  const RECORD_BYTES = 5_000;
  const needed = roomNeeded(RECORD_BYTES);
  type Look = Parameters<typeof updateRoom>[0];
  const look = (more: Partial<Look> & { plain?: number } = {}) => {
    writeFileSync(join(dir.path, "record.sqlite"), Buffer.alloc(RECORD_BYTES - 1_000));
    writeFileSync(join(dir.path, "record.sqlite-wal"), Buffer.alloc(1_000));
    const { plain = needed - 2, ...rest } = more;
    return updateRoom({
      record: NEXT,
      running: NOW,
      home: dir.path,
      important: async () => needed - 1,
      free: () => plain,
      ...rest,
    });
  };

  it("#8386: holds only when both figures are too small, and gives the larger", async () => {
    expect(await look()).toEqual({ needed, free: needed - 1 });
    expect(await look({ important: async () => 10 })).toEqual({ needed, free: needed - 2 });
    expect(await look({ plain: needed })).toBeNull();
    expect(await look({ important: async () => needed })).toBeNull();
    // Full to the last byte, by both.
    expect(await look({ plain: 0, important: async () => 0 })).toEqual({ needed, free: 0 });
  });

  it("#8386: a number that isn't newer than this version's, or can't be right, holds nothing", async () => {
    const important = vi.fn(async () => 0);
    for (const record of [NOW, NOW - 1, 1, NOW + SCHEMA_REACH + 1, Number.MAX_SAFE_INTEGER])
      expect(await look({ record, plain: 0, important }), String(record)).toBeNull();
    // This version's own isn't known until its engine has said it once.
    expect(await look({ running: undefined, plain: 0, important })).toBeNull();
    expect(important).not.toHaveBeenCalled();
    expect(await look({ record: NOW + SCHEMA_REACH })).not.toBeNull();
  });

  it("#8386: without macOS's own figure the update goes on", async () => {
    expect(await look({ important: null })).toBeNull();
    // -1 is the module's word for none, and 0 is macOS's for a volume it has no figure for.
    for (const said of [-1, 0, Number.NaN, undefined, null, "10"])
      expect(await look({ important: async () => said }), String(said)).toBeNull();
    await expect(look({ important: () => Promise.reject(new Error("no")) })).rejects.toThrow();
  });

  it("#8386: macOS's figure is waited for one second, and then the update goes on", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const answered = vi.fn();
    void look({ important: () => new Promise(() => {}) }).then(answered);
    await vi.advanceTimersByTimeAsync(IMPORTANT_WAIT_MS - 1);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("#8386: macOS's figure is the module's in the app's Helpers, and none without it", async () => {
    const resources = "/app/Contents/Resources";
    const read = vi.fn(async () => 7);
    const important = loadImportantFree(resources, (module, file) => {
      expect(file).toBe(join("/app/Contents/Helpers", NOTICES_FILE));
      module.exports = { freeForImportantUse: read };
    })!;
    expect(await important("/home")).toBe(7);
    expect(read).toHaveBeenCalledExactlyOnceWith("/home");
    // A module from before the read, one that doesn't load, and a build with none.
    expect(loadImportantFree(resources, (module) => (module.exports = { keep() {} }))).toBeNull();
    expect(
      loadImportantFree(resources, () => {
        throw new Error("dlopen failed");
      }),
    ).toBeNull();
    expect(loadImportantFree(join(dir.path, "Resources"))).toBeNull();
  });

  it("#8386: a feed's number counts only as a whole number above 0, and never spoils the feed", () => {
    const read = (record: unknown) => {
      const feed = feedFor(
        "https://updates.example.test",
        "1.1.0",
        { size: 1, sha512: payload(1).sha512 },
        { record },
      );
      const result = parseFeed(
        JSON.stringify(feed),
        new URL("https://updates.example.test/feed.json"),
        "mac-arm64",
      );
      if (!result.ok) throw new Error(result.cause);
      return result.feed.record;
    };
    expect(read(135)).toBe(135);
    for (const none of [undefined, null, 0, -135, 135.5, 1e300, "135", [135], { schema: 135 }])
      expect(read(none), JSON.stringify(none)).toBeNull();
  });
});

describe("#9507: the room macOS needs to unpack an update", () => {
  afterEach(() => dir.remove());

  const FILE_BYTES = 400;
  const SIZES = [30_000, 0, 12_000];
  const needed = FILE_BYTES + 42_000;
  /** A ZIP of `FILE_BYTES` that lists files of `SIZES`; what they are packed to isn't read. */
  const archive = (spoil: (list: Buffer, end: Buffer) => void = () => {}) => {
    const list = Buffer.concat(
      SIZES.map((size, n) => {
        // Names, extra fields and comments of different lengths come after each entry.
        const entry = Buffer.alloc(46 + 3 * n);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt32LE(7, 20);
        entry.writeUInt32LE(size, 24);
        for (const field of [28, 30, 32]) entry.writeUInt16LE(n, field);
        return entry;
      }),
    );
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(FILE_BYTES - 22 - list.length, 16);
    spoil(list, end);
    const path = join(dir.path, "app.zip");
    const files = Buffer.alloc(FILE_BYTES - 22 - list.length);
    writeFileSync(path, Buffer.concat([files, list, end]));
    return { path, size: FILE_BYTES };
  };
  const look = (more: Partial<Parameters<typeof roomToUnpack>[0]> = {}) =>
    roomToUnpack({
      file: more.file ?? archive(),
      caches: "/caches",
      important: async () => needed - 1,
      free: () => needed - 1,
      ...more,
    });

  it("#9507: is the file once more and all it lists, unpacked, and only less than that is refused", async () => {
    const free = vi.fn(() => needed - 1);
    const important = vi.fn(async () => needed - 1);
    expect(await look({ free, important })).toBe(false);
    // Only the volume macOS unpacks on counts, whichever one the app is on.
    expect(free).toHaveBeenCalledExactlyOnceWith("/caches");
    expect(important).toHaveBeenCalledExactlyOnceWith("/caches");
    expect(await look({ free: () => needed })).toBe(true);
    expect(await look({ important: async () => needed })).toBe(true);
  });

  it("#9507: lets the update go on when the size or macOS's figure can't be known", async () => {
    const none = { free: () => 0, important: async () => 0 };
    expect(await look(none)).toBe(false);
    for (const spoil of [
      (_: Buffer, end: Buffer) => end.writeUInt32LE(0, 0),
      (_: Buffer, end: Buffer) => end.writeUInt32LE(1, 16),
      (_: Buffer, end: Buffer) => end.writeUInt32LE(0xffffffff, 12),
      (list: Buffer) => list.writeUInt32LE(0, 46),
      (list: Buffer) => list.writeUInt16LE(0xffff, 28),
    ])
      expect(await look({ ...none, file: archive(spoil) }), String(spoil)).toBe(true);
    expect(await look({ ...none, file: { ...archive(), size: 10 } })).toBe(true);
    expect(await look({ ...none, important: null })).toBe(true);
    expect(await look({ ...none, important: async () => undefined })).toBe(true);
  });
});

describe("the update while there is too little room", () => {
  let server: FeedServer;
  const fixture = payload(4000);
  const started: DesktopUpdateService[] = [];
  const SHORT: UpdateRoom = { needed: 3_000, free: 1_000 };
  /** What the look finds, by turns; the last one stays. */
  let finds: (UpdateRoom | null)[] = [];
  const room = vi.fn(async (_record: number) => (finds.length > 1 ? finds.shift()! : finds[0]!));

  /** The feed offers `version`; with `after`, the site answers only once that is over. */
  const offered = (
    version: string,
    extra: Record<string, unknown> = { record: NEXT },
    after?: Promise<void>,
  ) => {
    const feed = json(
      feedFor(
        server.origin,
        version,
        { size: fixture.body.length, sha512: fixture.sha512 },
        { track: "stable", ...extra },
      ),
    );
    server.route("/stable", (request, response) => {
      if (after) void after.then(() => feed(request, response));
      else feed(request, response);
    });
  };
  beforeEach(async () => {
    server = await feedServer();
    offered("1.1.0");
    server.route("/files/app.zip", bytes(fixture.body));
    finds = [SHORT];
    room.mockClear();
  });
  afterEach(async () => {
    for (const service of started.splice(0)) service.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 50));
    dir.remove();
    await server.close();
  });

  const installer = () => ({
    unavailable: null,
    completesOnQuit: true as const,
    inspect: vi.fn(async () => null),
    launch: vi.fn<UpdateInstaller["launch"]>(async (_file, _signal, hand) => {
      await hand();
      return null;
    }),
  });
  const preferences = () => createUpdatePreferenceStore(join(dir.path, "preferences.json"));
  const start = async (
    made: UpdateInstaller,
    more: Partial<Parameters<typeof DesktopUpdateService.start>[0]> = {},
  ) => {
    const service = await DesktopUpdateService.start({
      packaged: true,
      version: "1.0.0",
      platform: "darwin",
      arch: "arm64",
      downloadDir: join(dir.path, "updates"),
      releaseDate: null,
      changed: () => {},
      feeds: { stable: server.origin + "/stable", nightly: null },
      loopbackHttpForTests: { port: server.port },
      store: preferences(),
      installer: made,
      room,
      ...more,
    });
    started.push(service);
    return service;
  };
  /** A service with the update downloaded, and its offer. */
  async function ready(...args: Parameters<typeof start>) {
    const service = await start(...args);
    await service.setBackgroundDownload(true);
    await service.checkQuietly();
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
    const { state } = service.get();
    if (state.kind !== "verified") throw new Error(state.kind);
    return { service, id: state.offerId };
  }
  const downloads = () => server.requests.filter((path) => path === "/files/app.zip").length;

  it("#8386: too little room keeps the working version and says both figures", async () => {
    const made = installer();
    const pauseRuns = vi.fn(async () => {});
    const { service, id } = await ready(made, { pauseRuns });
    const asked = vi.fn(() => undefined);
    expect((await service.restart(id, asked)).outcome).toBe("accepted");
    expect(room).toHaveBeenCalledExactlyOnceWith(NEXT);
    expect(service.get()).toMatchObject({
      state: { kind: "verified", version: "1.1.0" },
      install: { kind: "restart-available", offerId: id, needsRoom: SHORT },
    });
    // Nothing was asked, no bot was stopped, and macOS has nothing to install at a quit.
    expect(asked).not.toHaveBeenCalled();
    expect(pauseRuns).not.toHaveBeenCalled();
    expect(made.launch).not.toHaveBeenCalled();
    expect(service.handedOff).toBe(false);
    expect(await preferences().get("attempt")).toBeNull();
  });

  it("#8386: the update goes in once there is room, without a new download", async () => {
    const made = installer();
    const { service, id } = await ready(made);
    await service.restart(id);
    expect(made.launch).not.toHaveBeenCalled();
    // Still too little, with other figures: said as they are now.
    finds = [{ needed: 3_000, free: 2_000 }];
    await service.restart(id);
    expect(service.get().install).toMatchObject({ needsRoom: { needed: 3_000, free: 2_000 } });
    finds = [null];
    await service.restart(id);
    expect(service.get().state.kind).toBe("handed-to-system");
    expect(made.launch).toHaveBeenCalledOnce();
    expect(downloads()).toBe(1);
  });

  it("#8386: with room again, a restart the person cancels leaves a plain Restart to Update", async () => {
    const { service, id } = await ready(installer());
    await service.restart(id);
    finds = [null];
    await service.restart(id, () => "cancel");
    expect(service.get().state.kind).toBe("verified");
    expect(service.get().install).toEqual({
      kind: "restart-available",
      offerId: id,
      completesOnQuit: true,
    });
  });

  it("#8386: a feed without the number, or a look that fails, updates as before", async () => {
    for (const [extra, look, looks] of [
      [{}, room, 0],
      [{ record: -1 }, room, 0],
      [{ record: NEXT }, vi.fn(() => Promise.reject(new Error("unread"))), 2],
    ] as const) {
      offered("1.1.0", extra);
      const made = installer();
      const { service, id } = await ready(made, { room: look });
      await service.restart(id);
      expect(service.get().state.kind, JSON.stringify(extra)).toBe("handed-to-system");
      expect(look).toHaveBeenCalledTimes(looks);
      service.shutdown();
      await preferences().forgetAttempt?.();
    }
  });

  it("#8386: room lost while the person answers stops it before macOS has it", async () => {
    const made = installer();
    const pauseRuns = vi.fn(async (_on: boolean) => {});
    const { service, id } = await ready(made, { pauseRuns });
    finds = [null, SHORT];
    await service.restart(id, () => "stop");
    expect(room).toHaveBeenCalledTimes(2);
    expect(service.get()).toMatchObject({
      state: { kind: "verified" },
      install: { kind: "restart-available", needsRoom: SHORT },
    });
    expect(made.launch).not.toHaveBeenCalled();
    expect(await preferences().get("attempt")).toBeNull();
    // The bots it paused go on.
    expect(pauseRuns).toHaveBeenLastCalledWith(false);
  });

  it("#8386: room lost that late leaves what the start said about an update that didn't go in", async () => {
    const time = "2026-11-01T00:00:00.000Z";
    const attempt = { target: "1.1.0", track: "stable", from: "1.0.0", time, phase: "handoff" };
    await preferences().set("attempt", JSON.stringify(attempt));
    const service = await start(installer());
    const { lastAttempt } = service.get();
    expect(lastAttempt).toMatchObject({ kind: "old-version-running", target: "1.1.0" });
    await service.checkQuietly();
    const { state } = service.get();
    if (state.kind !== "offered") throw new Error(state.kind);
    await service.download(state.offerId, true);
    finds = [null, SHORT];
    await service.restart(state.offerId, () => "stop");
    expect(service.get()).toMatchObject({ install: { needsRoom: SHORT } });
    expect(service.get().lastAttempt).toEqual(lastAttempt);
  });

  it("#8386: an idle Mac without room installs nothing, looks again each minute, and installs once there is room", async () => {
    const made = installer();
    const { service } = await ready(made);
    const idle = vi.fn(async () => true);
    const minute = () => service.installIfIdle(idle, () => undefined);
    expect(service.get().installsByItself).toBe(true);
    await minute();
    expect(service.get().install).toMatchObject({ needsRoom: SHORT });
    // What doesn't install by itself now doesn't say so.
    expect(service.get().installsByItself).toBeUndefined();
    const { revision } = service.get();
    idle.mockClear();
    await minute();
    // The same figures again change nothing on the screen.
    expect(service.get().revision).toBe(revision);
    expect(idle).not.toHaveBeenCalled();
    expect(made.launch).not.toHaveBeenCalled();
    finds = [null];
    await minute();
    expect(made.launch).toHaveBeenCalledOnce();
    expect(downloads()).toBe(1);
  });

  it.each(["ENOSPC", "EDQUOT"])(
    "#9443: a disk too full to write on (%s) keeps the checked update for the next press, without a new download",
    async (code) => {
      // The look finds enough, as it does where macOS can't use the last of what is free.
      finds = [null];
      const made = installer();
      const kept = preferences();
      const { set } = kept;
      let full = true;
      vi.spyOn(kept, "set").mockImplementation(async (key, value) => {
        if (key === "attempt" && full) throw Object.assign(new Error("write"), { code });
        await set(key, value);
      });
      const markQuit = vi.spyOn(kept, "markQuit");
      const pauseRuns = vi.fn(async (_on: boolean) => {});
      const { service, id } = await ready(made, { pauseRuns, store: kept });
      await service.restart(id, () => "stop");
      const waits = {
        state: { kind: "verified", offerId: id },
        install: { kind: "restart-available", offerId: id, needsRoom: { full: true } },
      };
      expect(service.get()).toMatchObject(waits);
      expect(made.launch).not.toHaveBeenCalled();
      // The bots it paused go on, and a quit now is no part of an update.
      expect(pauseRuns).toHaveBeenLastCalledWith(false);
      service.quitting();
      expect(markQuit).not.toHaveBeenCalled();
      // An idle Mac doesn't try it again each minute.
      made.inspect.mockClear();
      await service.installIfIdle(
        async () => true,
        () => undefined,
      );
      expect(made.inspect).not.toHaveBeenCalled();
      expect(service.get()).toMatchObject(waits);
      full = false;
      await service.restart(id, () => "stop");
      expect(made.launch).toHaveBeenCalledOnce();
      expect(service.get().install).not.toHaveProperty("needsRoom");
      expect(downloads()).toBe(1);
    },
  );

  it("#9507: without room to unpack the update it stays ready for the next press, and no bot is held", async () => {
    finds = [null];
    const made = installer();
    const pauseRuns = vi.fn(async (_on: boolean) => {});
    const hasRoom = vi.fn(async (_file: unknown): Promise<"full" | true> => "full");
    const { service, id } = await ready(made, { pauseRuns, hasRoom });
    const waits = {
      state: { kind: "verified", offerId: id },
      install: { kind: "restart-available", offerId: id, needsRoom: { full: true } },
    };
    await service.restart(id, () => "stop");
    expect(service.get()).toMatchObject(waits);
    expect(hasRoom).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ size: fixture.body.length }),
    );
    expect(made.launch).not.toHaveBeenCalled();
    expect(await preferences().get("attempt")).toBeNull();
    expect(pauseRuns).toHaveBeenLastCalledWith(false);
    // An idle Mac doesn't try it again each minute.
    await service.installIfIdle(
      async () => true,
      () => undefined,
    );
    expect(hasRoom).toHaveBeenCalledOnce();
    expect(service.get()).toMatchObject(waits);
    hasRoom.mockResolvedValue(true);
    await service.restart(id, () => "stop");
    expect(made.launch).toHaveBeenCalledOnce();
    expect(service.get().install).not.toHaveProperty("needsRoom");
    expect(downloads()).toBe(1);
  });

  it("#9507: a look at the room to unpack that fails updates as before", async () => {
    finds = [null];
    const made = installer();
    const { service, id } = await ready(made, {
      hasRoom: () => Promise.reject(new Error("unread")),
    });
    await service.restart(id);
    expect(made.launch).toHaveBeenCalledOnce();
  });

  it("#8386: with installing by itself off, the words go once there is room, and nothing installs", async () => {
    const made = installer();
    const { service, id } = await ready(made);
    await service.setIdleInstall(false);
    await service.restart(id);
    finds = [null];
    await service.installIfIdle(
      async () => true,
      () => undefined,
    );
    expect(service.get().install).not.toHaveProperty("needsRoom");
    expect(service.get().state.kind).toBe("verified");
    expect(made.launch).not.toHaveBeenCalled();
  });

  it("#8386: the look each minute never drops the hourly check: a newer version it finds shows at once", async () => {
    const { service } = await ready(installer());
    const minute = () =>
      service.installIfIdle(
        async () => false,
        () => undefined,
      );
    /** The version there is, once it is downloaded and held. */
    const held = async (version: string) => {
      await vi.waitFor(() =>
        expect(service.get()).toMatchObject({
          state: { kind: "verified", version },
          install: { kind: "restart-available" },
        }),
      );
      const { state } = service.get();
      if (state.kind !== "verified") throw new Error(state.kind);
      await service.restart(state.offerId);
      expect(service.get().install).toHaveProperty("needsRoom");
    };
    await held("1.1.0");
    // Other figures at every look, as on a Mac in use: each would be news for the screen.
    finds = [2_000, 1_500, 1_000, 500].map((free) => ({ needed: 3_000, free }));

    // The check is reading the feed when the minute comes: no look.
    let site = Promise.withResolvers<void>();
    offered("1.2.0", { record: NEXT }, site.promise);
    let check = service.checkQuietly();
    room.mockClear();
    await minute();
    expect(room).not.toHaveBeenCalled();
    site.resolve();
    await check;
    await held("1.2.0");

    // The look came first, and the check begins before it is over.
    const figures = Promise.withResolvers<UpdateRoom>();
    room.mockImplementationOnce(() => figures.promise);
    const { revision } = service.get();
    const look = minute();
    site = Promise.withResolvers<void>();
    offered("1.3.0", { record: NEXT }, site.promise);
    check = service.checkQuietly();
    figures.resolve({ needed: 3_000, free: 100 });
    await look;
    expect(service.get().revision).toBe(revision);
    site.resolve();
    await check;
    await held("1.3.0");
    // With no check going, the minute looks again.
    room.mockClear();
    await minute();
    expect(room).toHaveBeenCalledOnce();
  });

  it("#8386: a held update always has a way on: a newer version replaces it, and a new start knows nothing of it", async () => {
    const made = installer();
    const { service, id } = await ready(made);
    await service.restart(id);
    expect(service.get().install).toHaveProperty("needsRoom");
    offered("1.2.0", { record: NOW });
    await service.checkQuietly();
    await vi.waitFor(() =>
      expect(service.get().state).toMatchObject({ kind: "verified", version: "1.2.0" }),
    );
    expect(service.get().install).toMatchObject({ kind: "restart-available" });
    expect(service.get().install).not.toHaveProperty("needsRoom");
    const held = service.get().state;
    if (held.kind !== "verified") throw new Error(held.kind);
    await service.restart(held.offerId);
    expect(service.get().install).toHaveProperty("needsRoom");
    // Closed and opened: nothing of the wait was kept.
    service.shutdown();
    const next = await start(installer());
    expect(next.get()).toMatchObject({ state: { kind: "not-checked" }, lastAttempt: null });
    expect(JSON.stringify(next.get())).not.toContain("needsRoom");
  });
});
