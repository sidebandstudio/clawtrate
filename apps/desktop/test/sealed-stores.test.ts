// The kept computer's and the kept machine's stores, which start-up reads before the window is
// made: with nothing saved they do not ask the system's secure storage, which can wait on the
// person; with a file there, they read it exactly as before. Every box here is a fake: no real
// secure storage is touched.

import type { EngineSocket } from "@clawtrate/engine-client";
import type { SecretBox } from "@clawtrate/core/node";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type * as Files from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sealedMachineStore, type KeptMachine } from "../src/host/machines.ts";
import { sealedComputerStore, type KeptComputer } from "../src/host/other-computer.ts";
import { tempDir } from "../../../test/temp-dir.ts";

// A file held open elsewhere can still be read while its deletion is refused.
const lockedFiles = vi.hoisted(() => new Set<string>());
const interrupted = vi.hoisted(() => ({
  rename: vi.fn<(from: string) => boolean>(),
  removing: vi.fn<() => Promise<void>>(),
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof Files>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (interrupted.rename(from)) {
        lockedFiles.add(from);
        throw new Error("Cannot rename");
      }
      return fs.rename(from, to);
    },
    rm: async (path: string, options?: Parameters<typeof fs.rm>[1]) => {
      if (lockedFiles.has(path)) {
        await interrupted.removing();
        throw Object.assign(new Error("Busy"), { code: "EBUSY" });
      }
      return fs.rm(path, options);
    },
  };
});

/**
 * A box that seals by XOR, says it is available as `available` says, and counts each ask;
 * `whenAsked` settles at the first ask.
 */
function box(available: () => Promise<boolean> = async () => true, decrypts = true) {
  const asked = { available: 0 };
  let heard = () => {};
  const whenAsked = new Promise<void>((resolve) => (heard = resolve));
  const fake: SecretBox = {
    available: () => {
      asked.available += 1;
      heard();
      return available();
    },
    encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
    decrypt: async (data) => {
      if (!decrypts) throw new Error("the key is not the one it was sealed with");
      return Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8");
    },
  };
  return { box: fake, asked, whenAsked };
}

/** Secure storage's answer, held until the test gives it, as it can wait on the person. */
function heldAnswer() {
  let answer = (_: boolean) => {};
  const asked = new Promise<boolean>((resolve) => (answer = resolve));
  return { available: () => asked, answer };
}

/** A wait that never ends. */
const never = () => new Promise<boolean>(() => {});

/** Which comes first: secure storage being asked, or `load` settling. */
const first = (whenAsked: Promise<void>, load: Promise<unknown>) =>
  Promise.race([whenAsked.then(() => "asked" as const), load.then(() => "loaded" as const)]);

/**
 * Whether `promise` settled within `ms` of real time: long enough for the file system on a busy
 * machine, and no assertion depends on how quickly it answers.
 */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const settled = promise.then(
    () => true as const,
    () => true as const,
  );
  try {
    return await Promise.race([settled, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Once asked, a load that waits on secure storage is still waiting after this. */
const STILL_WAITING_MS = 200;

const computer: KeptComputer = {
  host: "studio.example.net",
  device: { id: "device-1", token: "token-1" },
  name: null,
  current: true,
};
const machine: KeptMachine = {
  name: "studio",
  device: { id: "device-2", token: "token-2" },
  current: false,
};

const stores = [
  ["the kept computer's store", sealedComputerStore, computer],
  ["the kept machine's store", sealedMachineStore, machine],
] as const;

describe.each(stores)("%s", (_, make, kept) => {
  const store = (path: string, sealer: SecretBox | null) =>
    (
      make as (
        path: string,
        box: SecretBox | null,
      ) => {
        load(): Promise<unknown>;
        save(value: unknown): Promise<boolean>;
      }
    )(path, sealer);

  it("reads nothing kept, and asks no secure storage, when no file is saved", async () => {
    const path = join(tempDir("kept-"), "store");
    const { box: waiting, asked, whenAsked } = box(never);
    const load = store(path, waiting).load();
    expect(await first(whenAsked, load)).toBe("loaded");
    expect(await load).toBeNull();
    expect(asked.available).toBe(0);
  });

  it("reads what a first launch saved, at the next launch", async () => {
    const path = join(tempDir("kept-"), "store");
    const { box: sealer } = box();
    await store(path, sealer).save(kept);
    expect(readFileSync(path).toString("utf8")).not.toContain("token");
    expect(await store(path, sealer).load()).toEqual(kept);
  });

  it("still asks secure storage when a file is saved, and waits for its answer", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const held = heldAnswer();
    const { box: waiting, asked, whenAsked } = box(held.available);
    const load = store(path, waiting).load();
    // Asked first, however long the file system takes; still waiting until it answers.
    expect(await first(whenAsked, load)).toBe("asked");
    expect(await settlesWithin(load, STILL_WAITING_MS)).toBe(false);
    held.answer(true);
    expect(await load).toEqual(kept);
    expect(asked.available).toBe(1);
  });

  it("keeps a saved file, as it is, when secure storage is not available", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const before = readFileSync(path);
    const { box: locked, asked } = box(async () => false);
    const unavailable = store(path, locked);
    expect(await unavailable.load()).toBeNull();
    expect(asked.available).toBe(1);
    // Nothing written or removed while it is not available: the saved profile stays.
    await unavailable.save(null);
    expect(readFileSync(path)).toEqual(before);
    expect(await store(path, box().box).load()).toEqual(kept);
  });

  it("reads nothing from a file it cannot unseal, and leaves the file", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const before = readFileSync(path);
    expect(await store(path, box(async () => true, false).box).load()).toBeNull();
    expect(readFileSync(path)).toEqual(before);
  });

  it("does not take a file it cannot look at for one that is not there", async () => {
    // A file where its folder should be: looking at the path fails, but not as "not found".
    const folder = tempDir("kept-");
    writeFileSync(join(folder, "not-a-folder"), "");
    const held = heldAnswer();
    const { box: waiting, asked, whenAsked } = box(held.available);
    const load = store(join(folder, "not-a-folder", "store"), waiting).load();
    expect(await first(whenAsked, load)).toBe("asked");
    expect(await settlesWithin(load, STILL_WAITING_MS)).toBe(false);
    held.answer(true);
    expect(await load).toBeNull();
    expect(asked.available).toBe(1);
  });

  it("keeps what it saves only for this run, and writes no file, when secure storage is not available", async () => {
    for (const sealer of [box(async () => false).box, null]) {
      const path = join(tempDir("kept-"), "store");
      const only = store(path, sealer);
      await only.save(kept);
      expect(existsSync(path), "no file at the path").toBe(false);
      expect(existsSync(`${path}.next`), "no file beside it").toBe(false);
      expect(await only.load()).toEqual(kept);
    }
  });

  it("#4191: keeps a file it cannot unseal as a sealed, private copy when it saves, and reads it back once it can", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const before = readFileSync(path);
    const failing = store(path, box(async () => true, false).box);
    expect(await failing.load()).toBeNull();
    const added = { ...kept, current: true, device: { id: "device-9", token: "token-9" } };
    expect(await failing.save(added)).toBe(true);
    const copies = readdirSync(dirname(path)).filter((name) => name !== "store");
    expect(copies).toHaveLength(1);
    const copy = join(dirname(path), copies[0]!);
    expect(readFileSync(copy)).toEqual(before);
    for (const at of [path, copy]) {
      expect(readFileSync(at).toString("utf8"), at).not.toContain("token");
      if (process.platform !== "win32") expect(statSync(at).mode & 0o777, at).toBe(0o600);
    }
    // Opened again: the one added in use, the earlier one after it, not in use.
    expect(await store(path, box().box).load()).toEqual({
      ...added,
      others: [{ ...kept, current: false }],
    });
  });

  it("#4191: reads nothing kept when no file is saved, and keeps no copy at its first save", async () => {
    const path = join(tempDir("kept-"), "store");
    const only = store(path, box().box);
    expect(await only.load()).toBeNull();
    await only.save(kept);
    expect(readdirSync(dirname(path))).toEqual(["store"]);
  });
});

describe("checking the list before removing a device", () => {
  const kept = { ...computer, engineId: "study" };
  const pending = async (path: string) => {
    const queue = sealedComputerStore(path, box().box).cancelled!;
    const slot = queue.reserve("Study");
    if ("waiting" in slot) throw new Error("Full too soon");
    slot.remember({
      engineId: kept.engineId,
      key: "A".repeat(43),
      deviceId: kept.device.id,
      token: kept.device.token,
    });
    await queue.flush();
  };

  it("#6058: a reservation or a saved sign-in shows no notice and a forgotten computer moves its notice to the list", async () => {
    const store = sealedComputerStore(join(tempDir("kept-"), "store"), null);
    const queue = store.cancelled!;
    const slot = queue.reserve("Study", "ssh");
    if ("waiting" in slot) throw new Error("Full too soon");
    const page = () => "study-page";
    expect(queue.pending(page)).toEqual([]);
    slot.remember({
      engineId: kept.engineId,
      key: "A".repeat(43),
      deviceId: kept.device.id,
      token: kept.device.token,
    });
    expect(queue.pending(page)).toEqual([]);
    slot.release();
    expect(queue.pending(page)).toEqual([{ homeId: "study-page" }]);
    expect(queue.pending(() => undefined)).toEqual([{ computer: "Study" }]);
    await store.save(kept);
    expect(queue.pending(page)).toEqual([]);
  });

  it.each(["final", "temporary", "both"])(
    "#6058: a confirmed removal retries only file cleanup when deletion fails for %s",
    async (which) => {
      const dir = tempDir("kept-");
      const path = join(dir, "store");
      await pending(path);
      const file = join(dir, readdirSync(dir)[0]!);
      const next = file + ".1ec14dd6-e8c5-4fc7-a12c-e7942d7bce44";
      if (which === "temporary") renameSync(file, next);
      if (which === "both") copyFileSync(file, next);
      const { box: sealer, asked } = box();
      const queue = sealedComputerStore(path, sealer).cancelled!;
      const shown = Promise.withResolvers<void>();
      const stop = queue.follow(shown.resolve);
      let calls = 0;
      const retry = () =>
        queue.retry(
          kept.engineId,
          () => {
            if (++calls > 1) throw new Error("Offline");
            const socket: EngineSocket = {
              readyState: 1,
              onopen: null,
              onclose: null,
              onerror: null,
              onmessage: null,
              send() {
                this.onmessage?.({
                  data: JSON.stringify({ t: "refused", reason: "revoked" }),
                } as never);
              },
              close() {},
            };
            queueMicrotask(() => socket.onopen?.(undefined as never));
            return socket;
          },
          1000,
          AbortSignal.timeout(5000),
        );
      try {
        await shown.promise;
        expect(queue.pending(() => undefined)).toEqual([{}]);
        lockedFiles.add(file);
        lockedFiles.add(next);
        await retry();
        expect(readdirSync(dir)).toHaveLength(which === "both" ? 2 : 1);
        await retry();
        expect(queue.pending(() => undefined)).toEqual([]);
        expect(calls).toBe(1);
      } finally {
        lockedFiles.clear();
        stop();
      }
      const reads = asked.available;
      await retry();
      expect(calls).toBe(1);
      expect(asked.available).toBe(reads);
      expect(readdirSync(dir)).toEqual([]);
      // Cleanup finished. Reusing the stand-in's id must not suppress a new record.
      await pending(path);
      await retry();
      expect(calls).toBe(2);
      expect(queue.pending(() => undefined)).toEqual([{}]);
    },
  );

  it("#6058: quit clears an unlocked removal while another device's deletion is stalled", async () => {
    const dir = tempDir("kept-");
    const queue = sealedComputerStore(join(dir, "store"), box().box).cancelled!;
    const save = async (deviceId: string) => {
      const slot = queue.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      const entry = { engineId: kept.engineId, deviceId, key: "A".repeat(43), token: "stand-in" };
      slot.remember(entry);
      slot.release();
      await queue.flush();
      const file = readdirSync(dir)
        .map((name) => join(dir, name))
        .find((path) => !lockedFiles.has(path))!;
      lockedFiles.add(file);
      return { entry, file };
    };
    const removing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    interrupted.removing.mockImplementationOnce(async () => {
      removing.resolve();
      await release.promise;
    });
    let flushed: Promise<void> | undefined;
    try {
      const first = await save("first");
      const second = await save("second");
      const stalled = queue.forget(first.entry);
      await removing.promise;
      await queue.forget(second.entry);
      expect(existsSync(second.file)).toBe(true);
      lockedFiles.delete(second.file);
      flushed = queue.flush();
      await vi.waitFor(() => expect(existsSync(second.file)).toBe(false));
      expect(existsSync(first.file)).toBe(true);
      lockedFiles.delete(first.file);
      release.resolve();
      await Promise.all([stalled, flushed]);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      lockedFiles.clear();
      release.resolve();
      interrupted.removing.mockReset();
      await flushed;
    }
  });

  it.each(["before", "during"])(
    "#6058: a confirmed deletion that failed %s quit is retried once unlocked so reopening shows no notice",
    async (when) => {
      const dir = tempDir("kept-");
      const path = join(dir, "store");
      await pending(path);
      const file = join(dir, readdirSync(dir)[0]!);
      const start = () => sealedComputerStore(path, box().box).cancelled!;
      const queue = start();
      const removing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      interrupted.removing.mockImplementationOnce(async () => {
        removing.resolve();
        await release.promise;
      });
      lockedFiles.add(file);
      try {
        const forgotten = queue.forget({
          engineId: kept.engineId,
          key: "A".repeat(43),
          deviceId: kept.device.id,
          token: kept.device.token,
        });
        await removing.promise;
        if (when === "before") {
          release.resolve();
          await forgotten;
        }
        expect(existsSync(file)).toBe(true);
        lockedFiles.delete(file);
        const flushed = queue.flush();
        release.resolve();
        await flushed;
      } finally {
        release.resolve();
        lockedFiles.delete(file);
        interrupted.removing.mockReset();
      }
      const reopened = start();
      const shown = Promise.withResolvers<void>();
      const stop = reopened.follow(shown.resolve);
      try {
        expect(await settlesWithin(shown.promise, STILL_WAITING_MS)).toBe(false);
        expect(reopened.pending(() => undefined)).toEqual([]);
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        stop();
      }
    },
  );

  it.each(["after", "during"])(
    "#6058: confirmation %s a failed temporary deletion leaves only file cleanup to retry",
    async (when) => {
      const dir = tempDir("kept-");
      const path = join(dir, "store");
      const { box: sealer } = box();
      const queue = sealedComputerStore(path, sealer).cancelled!;
      const slot = queue.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      const entry = {
        engineId: kept.engineId,
        deviceId: kept.device.id,
        token: kept.device.token,
        key: "A".repeat(43),
      };
      // A second device on the same engine needs its own confirmation.
      const other = queue.reserve("Study");
      if ("waiting" in other) throw new Error("Full too soon");
      other.remember({ ...entry, deviceId: "other", token: "other-session", via: "lan" });
      other.release();
      await queue.flush();
      const before = readdirSync(dir);
      expect(before).toHaveLength(1);
      const removing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      interrupted.rename.mockImplementationOnce((from) => dirname(from) === dir);
      interrupted.removing.mockImplementationOnce(async () => {
        removing.resolve();
        await release.promise;
      });
      const dial = vi.fn(() => {
        throw new Error("Offline");
      });
      const retry = () => queue.retry(kept.engineId, dial, 1000, AbortSignal.timeout(5000));
      try {
        slot.remember(entry);
        slot.release();
        await removing.promise;
        const [file] = lockedFiles;
        expect(JSON.parse(await sealer.decrypt(readFileSync(file!)))).toEqual(entry);
        if (when === "after") {
          release.resolve();
          await queue.flush();
        }
        const forgotten = queue.forget(entry);
        const flushed = queue.flush();
        if (when === "during") expect(await settlesWithin(flushed, STILL_WAITING_MS)).toBe(false);
        release.resolve();
        await Promise.all([forgotten, flushed]);
        await retry();
        expect(queue.pending((_engine, _key, via) => via)).toEqual([{ homeId: "lan" }]);
        expect(dial).not.toHaveBeenCalled();
        expect(existsSync(file!)).toBe(true);
      } finally {
        release.resolve();
        lockedFiles.clear();
        interrupted.rename.mockReset();
        interrupted.removing.mockReset();
        await queue.flush();
      }
      await retry();
      expect(dial).not.toHaveBeenCalled();
      expect(readdirSync(dir)).toEqual(before);
    },
  );

  it.each(["available", "decrypt"])(
    "#6058: cancelling a retry releases a sealed read stalled in %s",
    async (step) => {
      const path = join(tempDir("kept-"), "store");
      await pending(path);
      const { box: sealer } = box();
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const wait = async () => {
        reading.resolve();
        await release.promise;
      };
      const queue = sealedComputerStore(path, {
        ...sealer,
        async available() {
          if (step === "available") await wait();
          return true;
        },
        async decrypt(bytes) {
          if (step === "decrypt") await wait();
          return sealer.decrypt(bytes);
        },
      }).cancelled!;
      const stop = new AbortController();
      const dial = vi.fn(() => {
        throw new Error("Offline");
      });
      const retry = queue.retry(kept.engineId, dial, 1000, stop.signal);
      try {
        await reading.promise;
        stop.abort();
        expect(await settlesWithin(retry, STILL_WAITING_MS)).toBe(true);
      } finally {
        release.resolve();
        await retry;
      }
      expect(dial).not.toHaveBeenCalled();
      expect(queue.pending(() => undefined)).toEqual([]);
    },
  );

  it("#6058: after a locked start a failed matching retry shows the removal until confirmed", async () => {
    const path = join(tempDir("kept-"), "store");
    await pending(path);
    let available = false;
    const { box: sealer, whenAsked } = box(async () => available);
    const queue = sealedComputerStore(path, sealer).cancelled!;
    let changes = 0;
    const stop = queue.follow(() => changes++);
    try {
      await whenAsked;
      available = true;
      const retry = (key: string) =>
        queue.retry(
          kept.engineId,
          () => {
            throw new Error("Offline");
          },
          1000,
          AbortSignal.timeout(5000),
          key,
        );
      await retry("B".repeat(43));
      expect(changes).toBe(0);
      const key = "A".repeat(43);
      await retry(key);
      expect(queue.pending(() => undefined)).toEqual([{}]);
      expect(changes).toBe(1);
      await queue.forget({
        engineId: kept.engineId,
        key,
        deviceId: kept.device.id,
        token: kept.device.token,
      });
      expect(changes).toBe(2);
      expect(queue.pending(() => undefined)).toEqual([]);
    } finally {
      stop();
    }
  });

  it("#6058: confirmation during a delayed startup read cannot bring back the removal notice", async () => {
    const path = join(tempDir("kept-"), "machine");
    await pending(path);
    const { box: sealer } = box();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let first = true;
    const queue = sealedMachineStore(path, {
      ...sealer,
      async decrypt(bytes) {
        if (first) {
          first = false;
          reading.resolve();
          await release.promise;
        }
        return sealer.decrypt(bytes);
      },
    }).cancelled!;
    const changed = Promise.withResolvers<void>();
    const stop = queue.follow(changed.resolve);
    try {
      await reading.promise;
      const dial = () => {
        const socket: EngineSocket = {
          readyState: 1,
          onopen: null,
          onclose: null,
          onerror: null,
          onmessage: null,
          send(data) {
            const frame = JSON.parse(data);
            const reply =
              frame.t === "hello"
                ? { t: "welcome", engineId: kept.engineId, protocol: frame.protocol }
                : { t: "answer", id: frame.id, ok: false, reason: "No such device." };
            this.onmessage?.({ data: JSON.stringify(reply) } as never);
          },
          close() {},
        };
        queueMicrotask(() => socket.onopen?.(undefined as never));
        return socket;
      };
      await queue.retry(kept.engineId, dial, 1000, AbortSignal.timeout(5000));
      expect(readdirSync(dirname(path))).toEqual([]);
      release.resolve();
      expect(await settlesWithin(changed.promise, STILL_WAITING_MS)).toBe(false);
      expect(queue.pending(() => undefined)).toEqual([]);
    } finally {
      release.resolve();
      stop();
    }
  });

  it("#6058: a slow retry cannot restore a notice after another connection confirmed removal", async () => {
    const path = join(tempDir("kept-"), "store");
    await pending(path);
    const { box: sealer } = box();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const queue = sealedComputerStore(path, {
      ...sealer,
      async decrypt(bytes) {
        reading.resolve();
        await release.promise;
        return sealer.decrypt(bytes);
      },
    }).cancelled!;
    let dials = 0;
    const retry = queue.retry(
      kept.engineId,
      () => {
        dials++;
        throw new Error("Offline");
      },
      1000,
      AbortSignal.timeout(5000),
    );
    await reading.promise;
    await queue.forget({
      engineId: kept.engineId,
      key: "A".repeat(43),
      deviceId: kept.device.id,
      token: kept.device.token,
    });
    release.resolve();
    await retry;
    expect(dials).toBe(0);
    expect(queue.pending(() => undefined)).toEqual([]);
  });

  it("#6058: a locked launch protects the device a later write restores from a copy", async () => {
    const dir = tempDir("kept-");
    const path = join(dir, "store");
    await sealedComputerStore(`${path}.unopened-1`, box().box).save(kept);
    await pending(path);
    let available = false;
    const store = sealedComputerStore(path, box(async () => available).box);
    expect(await store.load()).toBeNull();
    available = true;
    let dials = 0;
    const retry = () =>
      store.cancelled!.retry(
        kept.engineId,
        () => {
          dials++;
          throw new Error("Must not remove the saved device");
        },
        1000,
        AbortSignal.timeout(5000),
      );
    await retry();
    expect(dials).toBe(0);
    expect(await store.save(null)).toBe(true);
    expect(await store.load()).toEqual({ ...kept, current: false });
    await retry();
    expect(dials).toBe(0);
    expect(store.cancelled!.pending(() => undefined)).toEqual([]);
    expect(readdirSync(dir)).toEqual(["store"]);
  });

  it("#6058: a cancelled removal shares the first copy read with startup and Try now reads again", async () => {
    const dir = tempDir("kept-");
    const path = join(dir, "store");
    const { box: sealer } = box();
    await sealedComputerStore(`${path}.unopened-1`, sealer).save(kept);
    await pending(path);
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const store = sealedComputerStore(path, {
      ...sealer,
      async decrypt(bytes) {
        const text = await sealer.decrypt(bytes);
        if ("host" in JSON.parse(text)) {
          reading.resolve();
          await release.promise;
        }
        return text;
      },
    });
    const stop = new AbortController();
    const retry = store.cancelled!.retry(
      kept.engineId,
      () => {
        throw new Error("Must not dial");
      },
      1000,
      stop.signal,
    );
    await reading.promise;
    stop.abort();
    await retry;
    const load = store.load();
    try {
      expect(await settlesWithin(load, STILL_WAITING_MS)).toBe(false);
    } finally {
      release.resolve();
    }
    const restored = { ...kept, current: false };
    expect(await load).toEqual(restored);
    await store.save(await load);
    const later = sealedComputerStore(path, sealer);
    expect(await later.load()).toEqual(restored);
    await later.save({ ...restored, called: "Office" });
    expect(await store.load()).toEqual({ ...restored, called: "Office" });
  });

  it.each([
    ["list", "now"],
    ["list", "after restart"],
    ["copy", "now"],
    ["copy", "after restart"],
  ])("#6058: an unreadable %s allows only a known SSH cancellation %s", async (file, when) => {
    const dir = tempDir("kept-");
    const path = join(dir, "machine");
    const other = join(dir, "other");
    const { box: sealer } = box();
    writeFileSync(file === "list" ? other : `${other}.unopened-1`, "unreadable");
    await pending(path);
    const queue = sealedMachineStore(path, sealer).cancelled!;
    const store = sealedComputerStore(other, sealer, queue);
    expect(await store.load()).toBeNull();
    const code = queue.reserve("Study", "code");
    if ("waiting" in code) throw new Error("Full too soon");
    code.remember({
      engineId: kept.engineId,
      key: "A".repeat(43),
      deviceId: "code-device",
      token: "code-session",
    });
    const slot = queue.reserve("Study", "ssh");
    if ("waiting" in slot) throw new Error("Full too soon");
    slot.remember({
      engineId: kept.engineId,
      key: "A".repeat(43),
      deviceId: "new-device",
      token: "new-session",
    });
    await queue.flush();
    const sent: string[] = [];
    const dial = () => {
      const socket: EngineSocket = {
        readyState: 1,
        onopen: null,
        onclose: null,
        onerror: null,
        onmessage: null,
        send(data) {
          sent.push(JSON.parse(data).credential);
          this.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "revoked" }) } as never);
        },
        close() {},
      };
      queueMicrotask(() => socket.onopen?.(undefined as never));
      return socket;
    };
    const removals =
      when === "now"
        ? queue
        : sealedComputerStore(other, sealer, sealedMachineStore(path, sealer).cancelled).cancelled!;
    await removals.retry(kept.engineId, dial, 1000, AbortSignal.timeout(5000));
    expect(sent).toEqual(["new-session"]);
    expect(readdirSync(dir).filter((name) => name.startsWith("machine.cancelled-"))).toHaveLength(
      2,
    );
  });

  it.each(["finishes", "is cancelled"])(
    "#6058: a removal racing the first list decryption waits until it %s",
    async (end) => {
      const dir = tempDir("kept-");
      const path = join(dir, "store");
      const { box: sealer } = box();
      await sealedComputerStore(path, sealer).save(kept);
      await pending(path);
      const reading = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const removal = Promise.withResolvers<void>();
      const store = sealedComputerStore(path, {
        ...sealer,
        async decrypt(bytes) {
          const text = await sealer.decrypt(bytes);
          if ("host" in JSON.parse(text)) {
            reading.resolve();
            await release.promise;
          } else removal.resolve();
          return text;
        },
      });
      const load = store.load();
      await reading.promise;
      const stop = new AbortController();
      let dials = 0;
      const retry = store.cancelled!.retry(
        kept.engineId,
        () => {
          dials++;
          throw new Error("Must not remove the saved device");
        },
        1000,
        stop.signal,
      );
      try {
        await removal.promise;
        expect(await settlesWithin(retry, STILL_WAITING_MS)).toBe(false);
        if (end === "is cancelled") {
          stop.abort();
          expect(await settlesWithin(retry, STILL_WAITING_MS)).toBe(true);
        }
      } finally {
        release.resolve();
        await Promise.all([load, retry]);
      }
      expect(await load).toEqual(kept);
      expect(dials).toBe(0);
      expect(readdirSync(dir).length).toBe(end === "is cancelled" ? 2 : 1);
    },
  );
});
