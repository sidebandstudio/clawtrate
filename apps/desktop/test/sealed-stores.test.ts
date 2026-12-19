// The kept computer's and the kept machine's stores, which start-up reads before the window is
// made: with nothing saved they do not ask the system's secure storage, which can wait on the
// person; with a file there, they read it exactly as before. Every box here is a fake: no real
// secure storage is touched.

import type { SecretBox } from "@clawtrate/core/node";
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sealedMachineStore, type KeptMachine } from "../src/host/machines.ts";
import { sealedComputerStore, type KeptComputer } from "../src/host/other-computer.ts";
import { tempDir } from "../../../test/temp-dir.ts";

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
        save(value: unknown): Promise<void>;
      }
    )(path, sealer);

  it("#654: Forget removes a recognized pairing and its unfinished write even after storage becomes unavailable", async () => {
    const path = join(tempDir("kept-"), "store");
    let unlocked = true;
    const { box: sealer, asked } = box(async () => {
      if (!unlocked) throw new Error("unavailable");
      return true;
    });
    await store(path, sealer).save(kept);
    const running = store(path, sealer);
    expect(await running.load()).toEqual(kept);
    writeFileSync(`${path}.next`, readFileSync(path));
    const count = asked.available;
    unlocked = false;
    await running.save(null);
    expect(asked.available).toBe(count);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.next`)).toBe(false);
    expect(await store(path, box().box).load()).toBeNull();
  });

  it("#654: a memory-only pairing never updates or forgets an unreadable profile when storage returns", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const saved = readFileSync(path);
    let ready = false;
    const running = store(path, box(async () => ready).box);
    expect(await running.load()).toBeNull();
    const temporary = { ...kept, device: { id: "other", token: "temporary" } };
    await running.save(temporary);
    ready = true;
    const renamed = { ...temporary, name: "workshop", current: !kept.current };
    await running.save(renamed);
    expect(await running.load()).toEqual(renamed);
    expect(readFileSync(path)).toEqual(saved);
    await running.save(null);
    expect(readFileSync(path)).toEqual(saved);
    expect(await store(path, box().box).load()).toEqual(kept);
  });

  it("#654: a file this launch could not unseal survives Forget but an explicit new pairing can replace it", async () => {
    const path = join(tempDir("kept-"), "store");
    await store(path, box().box).save(kept);
    const saved = readFileSync(path);
    const running = store(path, box(async () => true, false).box);
    expect(await running.load()).toBeNull();
    await running.save(null);
    expect(readFileSync(path)).toEqual(saved);
    const fresh = { ...kept, device: { id: "replacement", token: "sealed-again" } };
    await running.save(fresh);
    expect(await store(path, box().box).load()).toEqual(fresh);
    expect(existsSync(`${path}.next`)).toBe(false);
  });

  it("#654: an unavailable replacement retires the previous pairing this launch had opened", async () => {
    const path = join(tempDir("kept-"), "store");
    let ready = true;
    const running = store(path, box(async () => ready).box);
    await running.save(kept);
    ready = false;
    const temporary = { ...kept, device: { id: "replacement", token: "only-now" } };
    await running.save(temporary);
    expect(await running.load()).toEqual(temporary);
    expect(await store(path, box().box).load()).toBeNull();
  });

  it("#654: Forget waits for a save in progress and reading waits for Forget", async () => {
    const path = join(tempDir("kept-"), "store");
    const gate = heldAnswer();
    const { box: sealer, whenAsked } = box(gate.available);
    const running = store(path, sealer);
    const saving = running.save(kept);
    await whenAsked;
    const forgetting = running.save(null);
    const reading = running.load();
    gate.answer(true);
    await Promise.all([saving, forgetting]);
    expect(await reading).toBeNull();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.next`)).toBe(false);
  });

  it("#654: a blocked removal reports failure and the same store can retry", async () => {
    const path = join(tempDir("kept-"), "store");
    const running = store(path, box().box);
    await running.save(kept);
    mkdirSync(`${path}.next`);
    await expect(running.save(null)).rejects.toThrow();
    expect(await store(path, box().box).load()).toEqual(kept);
    rmdirSync(`${path}.next`);
    await running.save(null);
    expect(await store(path, box().box).load()).toBeNull();
  });

  it("#654: an unrelated pairing written in place of this one survives stale updates and Forget", async () => {
    const path = join(tempDir("kept-"), "store");
    const running = store(path, box().box);
    await running.save(kept);
    const fresh = { ...kept, device: { id: "new-profile", token: "replacement" } };
    await store(path, box().box).save(fresh);
    expect(await running.load()).toBeNull();
    await expect(running.save({ ...kept, current: !kept.current })).rejects.toThrow();
    await expect(running.save(null)).rejects.toThrow();
    expect(await store(path, box().box).load()).toEqual(fresh);
  });

  it("#654: only the expected fields go to disk and failed encryption leaves no plaintext", async () => {
    const path = join(tempDir("kept-"), "store");
    const sealer = box().box;
    const running = store(path, sealer);
    await running.save({ ...kept, extra: "ignore", device: { ...kept.device, extra: "unwanted" } });
    const sealed = readFileSync(path);
    expect(JSON.parse(await sealer.decrypt(sealed))).toEqual(kept);
    sealer.encrypt = async () => {
      throw new Error("storage failure");
    };
    await expect(running.save({ ...kept, current: !kept.current })).rejects.toThrow();
    expect(readFileSync(path)).toEqual(sealed);
    expect(existsSync(`${path}.next`)).toBe(false);
  });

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
    // Windows reports ENOENT for a path through a file. A NUL provokes an actual path error there.
    const unreadable =
      process.platform === "win32"
        ? join(folder, "bad\0name")
        : join(folder, "not-a-folder", "store");
    const load = store(unreadable, waiting).load();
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
});
