// The kept computer's and the kept machine's stores, which start-up reads before the window is
// made: with nothing saved they do not ask the system's secure storage, which can wait on the
// person; with a file there, they read it exactly as before. Every box here is a fake: no real
// secure storage is touched.

import type { SecretBox } from "@clawtrate/core/node";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sealedMachineStore, type KeptMachine } from "../src/host/machines.ts";
import { sealedComputerStore, type KeptComputer } from "../src/host/other-computer.ts";
import { tempDir } from "../../../test/temp-dir.ts";

/** A box that seals by XOR, says it is available as `available` says, and counts each ask. */
function box(available: () => Promise<boolean> = async () => true, decrypts = true) {
  const asked = { available: 0 };
  const fake: SecretBox = {
    available: () => {
      asked.available += 1;
      return available();
    },
    encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
    decrypt: async (data) => {
      if (!decrypts) throw new Error("the key is not the one it was sealed with");
      return Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8");
    },
  };
  return { box: fake, asked };
}

/** A wait that never ends, as secure storage's can while it waits on the person. */
const never = () => new Promise<boolean>(() => {});

/** Whether `promise` settles within a few turns of the event loop. */
async function settles(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  for (let n = 0; n < 5; n++) await new Promise((resolve) => setImmediate(resolve));
  return done;
}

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

  it("reads nothing kept, and asks no secure storage, when no file is saved", async () => {
    const path = join(tempDir("kept-"), "store");
    const { box: waiting, asked } = box(never);
    const load = store(path, waiting).load();
    expect(await settles(load)).toBe(true);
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
    const { box: waiting, asked } = box(never);
    expect(await settles(store(path, waiting).load())).toBe(false);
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
    const { box: waiting, asked } = box(never);
    expect(await settles(store(join(folder, "not-a-folder", "store"), waiting).load())).toBe(false);
    expect(asked.available).toBe(1);
  });

  it("gives back what it holds for this run, without secure storage, though no file is saved", async () => {
    const path = join(tempDir("kept-"), "store");
    const only = store(path, box(async () => false).box);
    await only.save(kept);
    expect(await only.load()).toEqual(kept);
    expect(await store(path, null).load()).toBeNull();
  });
});
