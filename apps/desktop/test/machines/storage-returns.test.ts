// A launch that can't use the system's secure storage reads nothing of what it kept, and leaves the
// files as they are. Secure storage can answer again later in that run, and the person can pair a
// computer then. These check that the computers kept before are still kept after that save: the
// computers' store on its own, then the app's host over real engines in this process, which stand
// in for computers paired by setup code and for a machine reached over SSH. Both lists' stores are
// also checked when secure storage answers but can't open the file. Every box here is a made-up
// sealing that can be told to say no: no real secure storage is touched.
import type { SecretBox } from "@clawtrate/core/node";
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { startEngine } from "@clawtrate/engine";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  sealedMachineStore,
  withMachines,
  type KeptMachine,
  type KeptMachines,
} from "../../src/host/machines.ts";
import {
  sealedComputerStore,
  UNOPENED_COPIES,
  withOtherComputer,
  type ComputerStore,
  type KeptComputer,
} from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { savedViews } from "../../src/host/saved-view.ts";
import { agents, boxTransport, engineBox, PKG, seedBox, until } from "./engine-box.ts";

/**
 * A sealing by XOR with `key` that secure storage says is there while `state.available` says so.
 * It refuses to open the next `state.unopenable` files it is given, whatever they hold. While
 * `state.answer` is pending it says nothing, as when the system waits for the person.
 */
function switchable(key = 0x5a) {
  const state = {
    available: true,
    refuse: false,
    asked: 0,
    decrypted: 0,
    encrypted: 0,
    refuseFrom: Infinity,
    unopenable: 0,
    hold: Promise.resolve() as Promise<unknown>,
    answer: null as Promise<unknown> | null,
  };
  const waiting: { n: number; started: () => void }[] = [];
  const box: SecretBox = {
    available: async () => {
      state.asked += 1;
      if (state.answer !== null) await state.answer;
      return state.available;
    },
    encrypt: async (text) => {
      const n = (state.encrypted += 1);
      for (const each of waiting.splice(0)) {
        if (n >= each.n) each.started();
        else waiting.push(each);
      }
      await state.hold;
      if (state.refuse || n >= state.refuseFrom) throw new Error("Secure storage refused.");
      return Buffer.from(text, "utf8").map((byte) => byte ^ key);
    },
    decrypt: async (data) => {
      state.decrypted += 1;
      if (state.unopenable > 0) {
        state.unopenable -= 1;
        throw new Error("Secure storage couldn't open it.");
      }
      const text = Buffer.from(Buffer.from(data).map((byte) => byte ^ key)).toString("utf8");
      // Another key's file reads as no JSON: refused, as a box refuses data that isn't its own.
      JSON.parse(text);
      return text;
    },
  };
  const encrypting = (n: number) =>
    new Promise<void>((started) =>
      state.encrypted >= n ? started() : waiting.push({ n, started }),
    );
  return { box, state, encrypting };
}

/** What the file at `path` holds, unsealed with `key`; null when there is none. */
const onDisk = (path: string, key = 0x5a) =>
  existsSync(path)
    ? (JSON.parse(Buffer.from(readFileSync(path).map((byte) => byte ^ key)).toString("utf8")) as {
        others?: KeptComputer[];
      } & KeptComputer)
    : null;

const computer = (n: number, current = false): KeptComputer => ({
  host: `studio-${n}.example.net`,
  device: { id: `device-${n}`, token: `token-${n}` },
  name: `Studio ${n}`,
  current,
  engineId: `engine-${n}`,
});

/** Two computers kept, then a store that loaded them while secure storage said no. */
async function skipped() {
  const path = join(tempDir("kept-"), "other-computer");
  const sealer = switchable();
  await sealedComputerStore(path, sealer.box).save({
    ...computer(1, true),
    others: [computer(2)],
  });
  const before = readFileSync(path);
  sealer.state.available = false;
  const store = sealedComputerStore(path, sealer.box);
  expect(await store.load()).toBeNull();
  expect(readFileSync(path)).toEqual(before);
  return { path, store, before, ...sealer };
}

describe("the computers' store, after a launch that couldn't read it", () => {
  it("#3872: the first save once secure storage answers keeps the computers kept before", async () => {
    const { path, store, before, state, box } = await skipped();
    // Still no answer: nothing is written.
    await store.save(computer(3, true));
    expect(readFileSync(path)).toEqual(before);
    state.available = true;
    await store.save(computer(3, true));
    // This run's computer first and in use; the earlier ones after it, exactly as kept.
    const kept = { ...computer(3, true), others: [computer(1), computer(2)] };
    expect(onDisk(path)).toEqual(kept);
    expect(await sealedComputerStore(path, box).load()).toEqual(kept);
  });

  it("#3872: later saves in that run keep them, and forgetting this run's computers leaves them", async () => {
    const { path, store, state, box } = await skipped();
    state.available = true;
    await store.save(computer(3, true));
    await store.save({ ...computer(3), others: [computer(4)] });
    expect(onDisk(path)).toEqual({
      ...computer(3),
      others: [computer(4), computer(1), computer(2)],
    });
    await store.save(computer(4));
    await store.save(null);
    expect(onDisk(path)).toEqual({ ...computer(1), others: [computer(2)] });
    expect(await sealedComputerStore(path, box).load()).toEqual({
      ...computer(1),
      others: [computer(2)],
    });
  });

  it("#3872: a computer paired again in that run takes its earlier pairing's place, which never comes back", async () => {
    const { path, store, state, box } = await skipped();
    state.available = true;
    const again = { ...computer(1, true), device: { id: "device-1b", token: "token-1b" } };
    await store.save(again);
    expect(onDisk(path)).toEqual({ ...again, others: [computer(2)] });
    await store.save(null);
    expect(onDisk(path)).toEqual(computer(2));
    expect(await sealedComputerStore(path, box).load()).toEqual(computer(2));
  });

  it("#3872: a computer paired in that run at another address doesn't take a carried one's place for its engine id alone", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    const elsewhere = { ...computer(9, true), host: "elsewhere.example.net", engineId: "engine-1" };
    await store.save(elsewhere);
    expect(onDisk(path)).toEqual({ ...elsewhere, others: [computer(1), computer(2)] });
  });

  it("#3872: a refused write changes nothing, and the next save still keeps them", async () => {
    const { path, store, before, state } = await skipped();
    state.available = true;
    state.refuse = true;
    await expect(store.save(computer(3, true))).rejects.toThrow("refused");
    expect(readFileSync(path)).toEqual(before);
    state.refuse = false;
    await store.save(computer(3, true));
    expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(1), computer(2)] });
  });

  it("#3872: saves asked together land in order, each keeping them", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    await Promise.all([
      store.save(computer(3, true)),
      store.save({ ...computer(3), others: [computer(4)] }),
      store.save(computer(4, true)),
    ]);
    expect(onDisk(path)).toEqual({ ...computer(4, true), others: [computer(1), computer(2)] });
  });

  it("#3872: a later load, as Try now makes to look up its own record, keeps carrying them", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    expect(await store.load()).toEqual({ ...computer(1, true), others: [computer(2)] });
    await store.save(computer(3, true));
    expect((await store.load())?.others).toEqual([computer(1), computer(2)]);
    await store.save(computer(3));
    expect(onDisk(path)).toEqual({ ...computer(3), others: [computer(1), computer(2)] });
  });

  it("#3872: a launch that could read takes the whole list, and a computer it drops isn't brought back", async () => {
    const { path, state, box } = await skipped();
    state.available = true;
    const read = sealedComputerStore(path, box);
    expect(await read.load()).toEqual({ ...computer(1, true), others: [computer(2)] });
    await read.save(computer(1, true));
    expect(onDisk(path)).toEqual(computer(1, true));
  });

  it("#3872: a computer paired again and then forgotten while secure storage said no never comes back", async () => {
    const again = { ...computer(1, true), device: { id: "device-1b", token: "token-1b" } };
    {
      const { path, store, state } = await skipped();
      await store.save(again);
      await store.save(null);
      state.available = true;
      await store.save(computer(3, true));
      expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(2)] });
    }
    // The same, with every save asked before the first one is written.
    const { path, store, state } = await skipped();
    const asked = [store.save(again), store.save(null)];
    state.available = true;
    asked.push(store.save(computer(3, true)));
    await Promise.all(asked);
    expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(2)] });
  });

  it("#3872: a record kept before engines had ids is carried as it was, even beside a computer at its address", async () => {
    const path = join(tempDir("kept-"), "other-computer");
    const sealer = switchable();
    // What a build before engine ids saved: one computer, no engine id and no others.
    const older = {
      host: "studio-1.example.net",
      device: computer(1).device,
      name: "Studio 1",
      current: true,
    };
    await writeFile(path, await sealer.box.encrypt(JSON.stringify(older)));
    sealer.state.available = false;
    const store = sealedComputerStore(path, sealer.box);
    expect(await store.load()).toBeNull();
    sealer.state.available = true;
    // Its address alone doesn't say it is the same engine: that is the engine's own id to say.
    const here = { ...computer(5, true), host: older.host };
    await store.save(here);
    expect(onDisk(path)).toEqual({ ...here, others: [{ ...older, current: false }] });
  });

  it("#3872: with no file saved, secure storage is asked nothing at launch and nothing is read before the first save", async () => {
    const path = join(tempDir("kept-"), "other-computer");
    const { box, state } = switchable();
    const store = sealedComputerStore(path, box);
    expect(await store.load()).toBeNull();
    expect(state.asked).toBe(0);
    await store.save(computer(3, true));
    expect(state).toMatchObject({ asked: 1, decrypted: 0 });
    expect(onDisk(path)).toEqual(computer(3, true));
  });

  it("#3872: a file another key sealed is still replaced by the first save, as at a launch that could read", async () => {
    for (const locked of [true, false]) {
      const path = join(tempDir("kept-"), "other-computer");
      await sealedComputerStore(path, switchable(0x33).box).save({
        ...computer(1, true),
        others: [computer(2)],
      });
      const { box, state } = switchable();
      state.available = !locked;
      const store = sealedComputerStore(path, box);
      expect(await store.load()).toBeNull();
      state.available = true;
      await store.save(computer(3, true));
      expect(onDisk(path), `locked at launch: ${locked}`).toEqual(computer(3, true));
    }
  });
});

const machine = (n: number, current = false): KeptMachine => ({
  name: `box-${n}`,
  device: { id: `box-device-${n}`, token: `box-token-${n}` },
  current,
  id: `machine-${n}`,
});

/** What the machines' file at `path` holds, unsealed. */
const machinesOnDisk = (path: string) => onDisk(path) as unknown as KeptMachines | null;

/** `list` kept over SSH as the file holds it, then a store that loaded it while secure storage said no. */
async function skippedMachines(list: object) {
  const path = join(tempDir("kept-"), "machine");
  const sealer = switchable();
  await writeFile(path, await sealer.box.encrypt(JSON.stringify(list)));
  sealer.state.available = false;
  const store = sealedMachineStore(path, sealer.box);
  expect(await store.load()).toBeNull();
  return { path, store, ...sealer };
}

describe("the store of the machines over SSH, after a launch that couldn't read it", () => {
  it("#4082: the first save once secure storage answers keeps the machines kept before, none of them in use", async () => {
    const before = { ...machine(1, true), others: [machine(2)] };
    const { path, store, state, box } = await skippedMachines(before);
    // Still no answer: nothing is written, and the save says so.
    expect(await store.save(machine(3, true))).toBe(false);
    expect(machinesOnDisk(path)).toEqual(before);
    state.available = true;
    expect(await store.save(machine(3, true))).toBe(true);
    const kept = { ...machine(3, true), others: [machine(1), machine(2)] };
    expect(machinesOnDisk(path)).toEqual(kept);
    expect(await sealedMachineStore(path, box).load()).toEqual(kept);
    // A later save in that run keeps them too, with none of its own left.
    await store.save(null);
    expect(machinesOnDisk(path)).toEqual({ ...machine(1), others: [machine(2)] });
  });

  it("#4082: an entry that can't be read is written back exactly", async () => {
    const damaged = {
      name: "box-9",
      device: { id: "box-device-9" },
      current: true,
      more: [1, null],
    };
    const { path, store, state } = await skippedMachines({
      ...machine(1, true),
      others: [damaged, machine(2)],
    });
    state.available = true;
    await store.save(machine(3, true));
    expect(machinesOnDisk(path)).toEqual({
      ...machine(3, true),
      others: [machine(1), machine(2), damaged],
    });
  });

  it("#4082: only a machine saved with the same id or the same pairing takes a carried one's place, never one with its name", async () => {
    const { path, store, state } = await skippedMachines({
      ...machine(1, true),
      others: [machine(2), machine(3)],
    });
    state.available = true;
    const sameId = { ...machine(4), id: "machine-1" };
    const samePairing = { ...machine(5), device: machine(2).device };
    const sameName = { ...machine(6, true), name: "box-3" };
    await store.save({ ...sameName, others: [sameId, samePairing] });
    expect(machinesOnDisk(path)).toEqual({
      ...sameName,
      others: [sameId, samePairing, machine(3)],
    });
  });
});

/** A list's store, either kind, as the tests below use it. */
type ListStore = { load(): Promise<unknown>; save(kept: unknown): Promise<boolean> };

const lists = [
  {
    what: "computers paired by setup code",
    file: "other-computer",
    make: sealedComputerStore as unknown as (path: string, box: SecretBox | null) => ListStore,
    entry: computer as (n: number, current?: boolean) => object,
  },
  {
    what: "machines over SSH",
    file: "machine",
    make: sealedMachineStore as unknown as (path: string, box: SecretBox | null) => ListStore,
    entry: machine as (n: number, current?: boolean) => object,
  },
] as const;

/** A list as its store hands it over: the first entry, with the others under it. */
const listed = (first: object, ...others: object[]) => ({
  ...first,
  ...(others.length === 0 ? {} : { others }),
});

/** The copies kept beside the file at `path`, oldest first. */
const copiesOf = (path: string) =>
  readdirSync(dirname(path))
    .filter((name) => name.startsWith(`${basename(path)}.unopened-`))
    .sort((a, b) => Number(a.split("-").pop()) - Number(b.split("-").pop()))
    .map((name) => join(dirname(path), name));

describe.each(lists)(
  "the store of the $what, when its file is there and can't be opened",
  (list) => {
    const { make, entry } = list;
    /** Two entries kept, the first in use, sealed by the box every launch here shares. */
    async function kept() {
      const path = join(tempDir("kept-"), list.file);
      const sealer = switchable();
      await make(path, sealer.box).save(listed(entry(1, true), entry(2)));
      return { path, before: readFileSync(path), ...sealer };
    }
    /** What a launch's first load reads, with its store. */
    async function launch(path: string, box: SecretBox) {
      const store = make(path, box);
      return { store, read: await store.load() };
    }

    it("#4191: opening fails once at the first load, a new one is saved, and the next launch has them all", async () => {
      const { path, before, state, box } = await kept();
      state.unopenable = 1;
      const first = await launch(path, box);
      expect(first.read).toBeNull();
      expect(await first.store.save(entry(3, true))).toBe(true);
      // The file as it was is kept beside the new one, exactly.
      expect(copiesOf(path).map((at) => readFileSync(at))).toEqual([before]);
      expect(onDisk(path)).toEqual(entry(3, true));
      const next = await launch(path, box);
      // This launch's in use, the earlier ones after it, none of them in use.
      expect(next.read).toEqual(listed(entry(3, true), entry(1), entry(2)));
    });

    it("#4191: opening fails once at the first save after a launch without secure storage, and the next launch has them all", async () => {
      const { path, before, state, box } = await kept();
      state.available = false;
      const first = await launch(path, box);
      expect(first.read).toBeNull();
      expect(await first.store.save(entry(3, true))).toBe(false);
      expect(readFileSync(path)).toEqual(before);
      state.available = true;
      state.unopenable = 1;
      expect(await first.store.save(entry(3, true))).toBe(true);
      expect(copiesOf(path).map((at) => readFileSync(at))).toEqual([before]);
      expect(onDisk(path)).toEqual(entry(3, true));
      expect((await launch(path, box)).read).toEqual(listed(entry(3, true), entry(1), entry(2)));
    });

    it("#4191: a file that never opens stays beside the new one, byte for byte, tried once at each launch", async () => {
      const path = join(tempDir("kept-"), list.file);
      // Sealed with a key that is gone: it never opens again.
      await make(path, switchable(0x33).box).save(listed(entry(1, true), entry(2)));
      const before = readFileSync(path);
      const { box, state } = switchable();
      let n = 3;
      for (const launchNo of [1, 2, 3]) {
        const tries = state.decrypted;
        const { store, read } = await launch(path, box);
        expect(read, `launch ${launchNo}`).toEqual(launchNo === 1 ? null : entry(n - 1, true));
        // The file, then the copy from the second launch on: each tried once, and only at the load.
        expect(state.decrypted - tries).toBe(launchNo === 1 ? 1 : 2);
        await store.save(entry(n, true));
        await store.save(listed(entry(n)));
        await store.save(entry(n, true));
        expect(state.decrypted - tries).toBe(launchNo === 1 ? 1 : 2);
        expect(copiesOf(path).map((at) => readFileSync(at))).toEqual([before]);
        expect(onDisk(path)).toEqual(entry(n, true));
        n += 1;
      }
    });

    it("#4191: a write refused, failing on the disk, or cut off by a quit leaves the file as it was, with no copy", async () => {
      const ways = {
        refused: (state: ReturnType<typeof switchable>["state"]) => {
          state.refuse = true;
          return () => (state.refuse = false);
        },
        "the disk": (_: unknown, path: string) => {
          // The new file can't be written beside it, as on a full disk.
          mkdirSync(`${path}.next`);
          return () => rmSync(`${path}.next`, { recursive: true });
        },
        "a quit": (state: ReturnType<typeof switchable>["state"]) => {
          state.hold = new Promise(() => {});
          return () => (state.hold = Promise.resolve());
        },
      };
      for (const [way, cut] of Object.entries(ways)) {
        const { path, before, state, box, encrypting } = await kept();
        state.unopenable = 1;
        const { store } = await launch(path, box);
        const after = cut(state, path);
        const started = encrypting(state.encrypted + 1);
        const saving = store.save(entry(3, true));
        await started;
        // A quit: that write never lands, and the next launch reads what is on disk.
        if (way !== "a quit") await expect(saving, way).rejects.toThrow();
        after();
        // The file is as it was, under its own name only.
        expect(readFileSync(path), way).toEqual(before);
        expect(copiesOf(path), way).toEqual([]);
        // The next launch opens it.
        const next = await launch(path, box);
        expect(next.read, way).toEqual(listed(entry(1, true), entry(2)));
        await next.store.save(listed(entry(4, true), entry(1), entry(2)));
        expect(copiesOf(path), way).toEqual([]);
        expect((await launch(path, box)).read, way).toEqual(
          listed(entry(4, true), entry(1), entry(2)),
        );
      }
    });

    it("#4191: after a write that failed, the next one in the same run keeps exactly one copy", async () => {
      const { path, before, state, box } = await kept();
      state.unopenable = 1;
      const { store } = await launch(path, box);
      state.refuse = true;
      await expect(store.save(entry(3, true))).rejects.toThrow();
      await expect(store.save(entry(3, true))).rejects.toThrow();
      expect(readFileSync(path)).toEqual(before);
      expect(copiesOf(path)).toEqual([]);
      state.refuse = false;
      expect(await store.save(entry(3, true))).toBe(true);
      expect(await store.save(listed(entry(4, true), entry(3)))).toBe(true);
      expect(copiesOf(path).map((at) => readFileSync(at))).toEqual([before]);
      expect(onDisk(path)).toEqual(listed(entry(4, true), entry(3)));
    });

    it("#4191: after a write that failed and a relaunch, one removed stays removed, and an entry that can't be used is saved once", async () => {
      const { path, state, box } = await kept();
      const odd = { odd: "kept as it is" };
      await writeFile(
        path,
        await box.encrypt(JSON.stringify(listed(entry(1, true), entry(2), odd))),
      );
      state.unopenable = 1;
      const { store } = await launch(path, box);
      state.refuse = true;
      await expect(store.save(entry(3, true))).rejects.toThrow();
      state.refuse = false;
      // The file fails to open once more. Then the first entry is removed once it is listed again.
      state.unopenable = 1;
      let removed = false;
      for (const launchNo of [1, 2, 3, 4]) {
        const next = await launch(path, box);
        const { others = [], ...first } = (next.read ?? {}) as { others?: object[] };
        const list = [first, ...others].filter((each) => Object.keys(each).length > 0);
        const isFirst = (each: object) =>
          JSON.stringify({ ...each, current: true }) === JSON.stringify(entry(1, true));
        if (removed) expect(list.some(isFirst), `launch ${launchNo}`).toBe(false);
        else removed = list.some(isFirst);
        const left = list.filter((each) => !isFirst(each));
        await next.store.save(left.length > 0 ? listed(left[0]!, ...left.slice(1)) : entry(4));
      }
      expect(removed).toBe(true);
      expect(copiesOf(path)).toEqual([]);
      expect(JSON.stringify(onDisk(path)).split(odd.odd)).toHaveLength(2);
    });

    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
      "#4191: with the folder impossible to list, a save says it wasn't kept and every file is as it was",
      async () => {
        const { path, state, box } = await kept();
        // A copy already waits, and the file can't be opened either.
        state.unopenable = 1;
        await (await launch(path, box)).store.save(entry(3, true));
        const [copy] = copiesOf(path);
        const was = [readFileSync(path), readFileSync(copy!)];
        state.unopenable = 2;
        const { store } = await launch(path, box);
        const folder = dirname(path);
        // Files in it can still be written and moved, but not listed.
        chmodSync(folder, 0o300);
        try {
          expect(await store.save(entry(4, true))).toBe(false);
        } finally {
          chmodSync(folder, 0o700);
        }
        expect(readdirSync(folder).sort()).toEqual([basename(path), basename(copy!)].sort());
        expect([readFileSync(path), readFileSync(copy!)]).toEqual(was);
        // Listed again, the next save goes through and keeps the file too.
        expect(await store.save(entry(4, true))).toBe(true);
        expect(copiesOf(path)).toHaveLength(2);
      },
    );

    it("#4191: a second file that can't be opened while a copy waits is kept too, and both come back", async () => {
      const { path, before, state, box } = await kept();
      state.unopenable = 1;
      await (await launch(path, box)).store.save(entry(3, true));
      const second = readFileSync(path);
      // The file and the copy both fail to open at the next launch.
      state.unopenable = 2;
      const next = await launch(path, box);
      expect(next.read).toBeNull();
      await next.store.save(entry(4, true));
      expect(copiesOf(path).map((at) => readFileSync(at))).toEqual([before, second]);
      const third = await launch(path, box);
      // The newest file's first, then the copies', the newer one first.
      expect(third.read).toEqual(listed(entry(4, true), entry(3), entry(1), entry(2)));
      await third.store.save(listed(entry(4, true), entry(3), entry(1), entry(2)));
      expect(copiesOf(path)).toEqual([]);
    });

    it(`#4191: at ${UNOPENED_COPIES} copies waiting, a file that can't be opened stays as it is and nothing is removed`, async () => {
      const { path, before, state, box } = await kept();
      for (let i = 0; i < UNOPENED_COPIES; i += 1) {
        state.unopenable = 1 + i;
        const { store } = await launch(path, box);
        await store.save(entry(10 + i, true));
      }
      const copies = copiesOf(path).map((at) => readFileSync(at));
      expect(copies).toHaveLength(UNOPENED_COPIES);
      expect(copies[0]).toEqual(before);
      const last = readFileSync(path);
      state.unopenable = 1 + UNOPENED_COPIES;
      const { store } = await launch(path, box);
      // Kept only while the app runs, as without secure storage.
      expect(await store.save(entry(99, true))).toBe(false);
      expect(readFileSync(path)).toEqual(last);
      expect(copiesOf(path).map((at) => readFileSync(at))).toEqual(copies);
    });

    it("#4191: no file is an empty list, and its first save keeps no copy", async () => {
      const path = join(tempDir("kept-"), list.file);
      const { box, state } = switchable();
      const { store, read } = await launch(path, box);
      expect(read).toBeNull();
      expect(state.asked).toBe(0);
      await store.save(entry(3, true));
      expect(copiesOf(path)).toEqual([]);
      expect(readdirSync(dirname(path))).toEqual([list.file]);
    });

    it("#4191: with every entry forgotten and no file left, a waiting copy is still tried at the next launch", async () => {
      const { path, state, box } = await kept();
      state.unopenable = 1;
      await (await launch(path, box)).store.save(null);
      expect(existsSync(path)).toBe(false);
      expect(copiesOf(path)).toHaveLength(1);
      expect((await launch(path, box)).read).toEqual(listed(entry(1), entry(2)));
    });

    it("#4191: a copy goes only once a save after it came back lands, and one removed then stays removed", async () => {
      const { path, state, box } = await kept();
      state.unopenable = 1;
      await (await launch(path, box)).store.save(entry(3, true));
      const next = await launch(path, box);
      expect(next.read).toEqual(listed(entry(3, true), entry(1), entry(2)));
      // Its first computer forgotten; the write refused, then landing.
      state.refuse = true;
      await expect(next.store.save(listed(entry(3, true), entry(2)))).rejects.toThrow();
      expect(copiesOf(path)).toHaveLength(1);
      state.refuse = false;
      await next.store.save(listed(entry(3, true), entry(2)));
      expect(copiesOf(path)).toEqual([]);
      expect((await launch(path, box)).read).toEqual(listed(entry(3, true), entry(2)));
    });

    it("#4218: one saved again after a launch without secure storage costs its earlier entry nothing until a save lands", async () => {
      const { path, before, state, box } = await kept();
      state.available = false;
      const { store } = await launch(path, box);
      state.available = true;
      // The same computer again: its save fails, so the host lets it go and lists it no more.
      state.refuse = true;
      await expect(store.save(entry(1, true))).rejects.toThrow();
      expect(readFileSync(path)).toEqual(before);
      state.refuse = false;
      await store.save(entry(3, true));
      expect(onDisk(path)).toEqual(listed(entry(3, true), entry(1), entry(2)));
      // Saved for good, it takes that entry's place, and forgetting it brings nothing back.
      await store.save(listed(entry(3, true), entry(1)));
      expect(onDisk(path)).toEqual(listed(entry(3, true), entry(1), entry(2)));
      await store.save(entry(3, true));
      expect(onDisk(path)).toEqual(listed(entry(3, true), entry(2)));
    });

    it("#4218: a used copy that is still there brings nothing back, and an entry that can't be used is saved once", async () => {
      const { path, state, box } = await kept();
      const odd = { odd: "kept as it is" };
      await writeFile(
        path,
        await box.encrypt(JSON.stringify(listed(entry(1, true), entry(2), odd))),
      );
      state.unopenable = 1;
      await (await launch(path, box)).store.save(entry(3, true));
      const [copy] = copiesOf(path);
      const bytes = readFileSync(copy!);
      const back = await launch(path, box);
      expect(back.read).toEqual(listed(entry(3, true), entry(1), entry(2)));
      // One of its computers removed, by the save that uses the copy.
      const left = listed(entry(3, true), entry(2));
      await back.store.save(left);
      for (const launchNo of [1, 2, 3]) {
        // There again, as when it couldn't be deleted or the app quit just before.
        await writeFile(copy!, bytes);
        const next = await launch(path, box);
        expect(next.read, `launch ${launchNo}`).toEqual(left);
        await next.store.save(left);
        expect(copiesOf(path)).toEqual([]);
        expect(JSON.stringify(onDisk(path)).split(odd.odd)).toHaveLength(2);
      }
    });

    // Guards what already held: a list that says which copies it used isn't left over for them.
    it("#4218: with every entry forgotten, neither a used copy nor the file is left", async () => {
      const { path, state, box } = await kept();
      state.unopenable = 1;
      await (await launch(path, box)).store.save(entry(3, true));
      const next = await launch(path, box);
      expect(copiesOf(path)).toHaveLength(1);
      await next.store.save(null);
      expect(readdirSync(dirname(path))).toEqual([]);
      expect((await launch(path, box)).read).toBeNull();
    });

    it("#4191: the copy and the new file are both sealed, and only this user can read them", async () => {
      const { path, state, box } = await kept();
      state.unopenable = 1;
      await (await launch(path, box)).store.save(entry(3, true));
      expect(copiesOf(path)).toHaveLength(1);
      for (const at of [path, ...copiesOf(path)]) {
        expect(readFileSync(at).toString("utf8"), at).not.toContain("token");
        if (process.platform !== "win32") expect(statSync(at).mode & 0o777, at).toBe(0o600);
      }
    });
  },
);

const SECRET = "owner-secret-3872-5d1e-8a0c-4f6b";

/** This Mac's engine, as the app runs it: one for each launch, stopped with it. */
const thisMac = () =>
  startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });

/** Another computer's engine with a bot, a setup code for it each time asked, and its devices. */
async function computerWith(name: string) {
  const engine = await startEngine({
    home: join(tempDir("computer-"), "home"),
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: name.toLowerCase(), os: "macOS 26.1", arch: "arm64" },
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  await seedBox(owner, name);
  return {
    id: owner.state.connection.gatewayId,
    name: owner.state.connection.gatewayName,
    url: `ws://127.0.0.1:${engine.port}/ws`,
    link: async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${engine.port}`, code);
    },
    devices: async () => ((await owner.read("devices.list", {})) as { id: string }[]).length,
    deviceIds: async () =>
      ((await owner.read("devices.list", {})) as { id: string }[]).map(({ id }) => id),
  };
}

/** One profile's data folder, and the made-up secure storage its launches share. */
const profile = () => {
  const dir = tempDir("profile-");
  return {
    machine: join(dir, "machine"),
    computer: join(dir, "other-computer"),
    views: join(dir, "machine-views"),
    ...switchable(),
  };
};
type Profile = ReturnType<typeof profile>;

/**
 * One launch of the app's host on `kept`, over a fresh engine for this Mac. `settle` waits for every
 * save asked of the computers' store so far, including any asked while it waits. `quit` stops the
 * host first, so no callback asks for another, then settles: the next launch reads them all. A save
 * asked after that fails the test.
 */
async function launch(
  kept: Profile,
  transport: ReturnType<typeof boxTransport>["transport"],
  open: (url: string) => EngineSocket = (url) => new WebSocket(url) as unknown as EngineSocket,
  sealer: SecretBox | null = kept.box,
  listWaitMs?: number,
) {
  const wait = listWaitMs === undefined ? {} : { listWaitMs };
  let saving: Promise<unknown> = Promise.resolve();
  let stopped = false;
  let late = 0;
  const inner = sealedComputerStore(kept.computer, sealer);
  const store: ComputerStore = {
    load: () => inner.load(),
    save(next) {
      if (stopped) late += 1;
      const written = inner.save(next);
      saving = Promise.all([saving, written.catch(() => {})]);
      return written;
    },
  };
  const computers = await withOtherComputer({
    local: await thisMac(),
    store,
    open,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    ...wait,
  });
  // Only pairing writes count toward encrypting() or wait on a held pairing save.
  // The other stores share availability and can still flush when the host stops.
  const background = sealer && { ...switchable().box, available: sealer.available };
  const runtime = await withMachines({
    computers,
    transport,
    store: sealedMachineStore(kept.machine, background),
    views: savedViews(kept.views, background, { writeMs: 5 }),
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    ...wait,
  });
  const settle = async () => {
    for (let seen: Promise<unknown> | null = null; seen !== saving;) await (seen = saving);
  };
  let halting: Promise<void> | null = null;
  /** Stops the host without waiting for its saves. */
  const halt = () => (halting ??= runtime.stop().then(() => void (stopped = true)));
  let quitting: Promise<void> | null = null;
  const quit = () =>
    (quitting ??= (async () => {
      await halt();
      await settle();
    })());
  onTestFinished(async () => {
    await quit();
    expect(late, "saves asked after the host stopped").toBe(0);
  });
  return { runtime, quit, settle, halt };
}

/** The homes a launch shows once each is connected and each other computer's has its bots. */
const homesOnce = (runtime: Awaited<ReturnType<typeof launch>>["runtime"], kinds: string[]) =>
  until(runtime.client.store, (state) => {
    const homes = state.botHomes ?? [];
    return (
      homes.length === kinds.length &&
      homes.every((home) => home.connected && (home.kind === "here" || home.bots.length > 0)) &&
      homes
    );
  }).then((homes) => {
    expect(homes.map((home) => home.kind).sort()).toEqual([...kinds].sort());
    return homes;
  });

/** A socket that opens and is refused at its hello, as an engine refuses a session it can't read. */
function refusedSocket(): EngineSocket {
  const socket = {
    readyState: 0,
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null as (() => void) | null,
    onerror: null,
    send() {
      queueMicrotask(() => {
        socket.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "malformed" }) });
        socket.readyState = 3;
        socket.onclose?.();
      });
    },
    close() {
      socket.readyState = 3;
    },
  };
  queueMicrotask(() => {
    socket.readyState = 1;
    socket.onopen?.();
  });
  return socket as unknown as EngineSocket;
}

/**
 * Sockets to `url`, each told apart by the credential its hello carries. A session in `refuse` is
 * turned away as an engine refuses one it can't read; one in `answer` hears its welcome name that
 * engine id instead; `drop` ends a session's socket, as a dropped connection does.
 */
function relay(url: string) {
  const refuse = new Set<string>();
  const answer = new Map<string, string>();
  const live = new Map<string, WebSocket>();
  const sockets = new Map<string, WebSocket[]>();
  const open = (dial: string): EngineSocket => {
    const real = new WebSocket(dial);
    if (dial !== url) return real as unknown as EngineSocket;
    let credential = "";
    let refused = false;
    const outer = {
      get readyState() {
        return refused ? 3 : real.readyState;
      },
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      onerror: null as (() => void) | null,
      send(data: string) {
        const frame = JSON.parse(data) as { t?: string; credential?: string };
        if (frame.t === "hello") {
          credential = frame.credential ?? "";
          live.set(credential, real);
          sockets.set(credential, [...(sockets.get(credential) ?? []), real]);
          if (refuse.has(credential)) {
            refused = true;
            real.close();
            queueMicrotask(() => {
              outer.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "malformed" }) });
              outer.onclose?.();
            });
            return;
          }
        }
        real.send(data);
      },
      close: (code?: number) => real.close(code),
    };
    real.onopen = () => outer.onopen?.();
    real.onmessage = (event) => {
      let data = String(event.data);
      const engineId = answer.get(credential) ?? answer.get("*");
      const frame = JSON.parse(data) as { t?: string };
      if (engineId !== undefined && frame.t === "welcome")
        data = JSON.stringify({ ...frame, engineId });
      outer.onmessage?.({ data });
    };
    real.onclose = () => {
      if (!refused) outer.onclose?.();
    };
    real.onerror = () => outer.onerror?.();
    return outer as unknown as EngineSocket;
  };
  return {
    open,
    refuse,
    answer,
    sockets,
    drop: (credential: string) => live.get(credential)?.close(),
  };
}

/** Each computer the profile keeps, the first and then the others. */
const recordsOf = (kept: Profile) => {
  const saved = onDisk(kept.computer);
  if (saved === null) return [];
  const { others = [], ...first } = saved;
  return [first, ...others];
};

/** Each computer kept: its pairing, the engine it is of, and whether it still has a session there. */
const sessionsOf = (kept: Profile) =>
  recordsOf(kept).map((each) => [each.device.id, each.engineId, each.device.token !== ""]);

/** The code homes a launch shows once every one of them is let in. */
const codeHomesOnce = (runtime: Awaited<ReturnType<typeof launch>>["runtime"]) =>
  until(runtime.client.store, (state) => {
    const code = (state.botHomes ?? []).filter((home) => home.kind === "code");
    return code.length > 0 && code.every((home) => home.connected) && code;
  });

type Host = Awaited<ReturnType<typeof launch>>;
/** The home of the pairing with `device` in a launch. */
const homeIdOf = (host: Host, device: string) =>
  [...host.runtime.pairings()].find(([, each]) => each === device)?.[0];
/** The home in use. */
const currentHome = (host: Host) =>
  host.runtime.client.state.botHomes?.find((home) => home.current)?.id;
/** Once the pairing with `device` is let in. */
const connectedOnce = (host: Host, device: string) =>
  until(host.runtime.client.store, (state) =>
    (state.botHomes ?? []).some((home) => home.id === homeIdOf(host, device) && home.connected),
  );

/**
 * A computer paired by code, kept as a build before engine ids kept it, then a launch that
 * couldn't use secure storage and paired it again once secure storage answered. Both are kept.
 */
async function olderAndNewer(kept: Profile, a: Awaited<ReturnType<typeof computerWith>>) {
  const ssh = boxTransport(await engineBox()).transport;
  const first = await launch(kept, ssh);
  expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
  await homesOnce(first.runtime, ["here", "code"]);
  await first.quit();
  const older = await asOlderBuild(kept);
  kept.state.available = false;
  const second = await launch(kept, ssh);
  kept.state.available = true;
  expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
  await second.quit();
  const newer = recordsOf(kept).find((each) => each.device.id !== older.device.id)!;
  expect(newer).toMatchObject({ engineId: a.id, current: true });
  return { ssh, older, newer };
}

/** Rewrites the profile's computers as a build before engine ids kept them: its first alone. */
async function asOlderBuild(kept: Profile) {
  const { others: _, engineId: __, ...first } = onDisk(kept.computer)!;
  await writeFile(kept.computer, await kept.box.encrypt(JSON.stringify(first)));
  return first;
}

describe("the app's host, after a launch that couldn't use secure storage", () => {
  it("#3872: computers paired by setup code and the machine over SSH kept before are all back after pairing another once it answers", async () => {
    const box = await engineBox();
    await seedBox(box.owner, "Bo");
    const ssh = boxTransport(box).transport;
    const [a, b, c] = await Promise.all([
      computerWith("Ada"),
      computerWith("Bea"),
      computerWith("Cy"),
    ]);
    const kept = profile();

    const first = await launch(kept, ssh);
    first.runtime.add("box");
    await until(
      first.runtime.client.store,
      (state) => state.connection.machine?.run?.status === "done",
    );
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "ssh", "code", "code"]);
    await first.quit();
    const machineFile = readFileSync(kept.machine);
    expect(onDisk(kept.computer)?.others).toHaveLength(1);

    // Started while secure storage says no: neither the computers nor the machine is read.
    kept.state.available = false;
    const second = await launch(kept, ssh);
    expect(second.runtime.client.state.botHomes).toBeUndefined();
    // It answers again in that run, and the person pairs a third computer and goes back.
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    await second.runtime.use("this");
    await second.quit();
    expect(readFileSync(kept.machine)).toEqual(machineFile);

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(3);
    expect(third.runtime.client.state.connection.machine?.kept).toMatchObject({ name: "box" });
    const homes = await homesOnce(third.runtime, ["here", "ssh", "code", "code", "code"]);
    const engines = homes.filter((home) => home.kind === "code").map((home) => home.gatewayId);
    expect(engines.sort()).toEqual([a.id, b.id, c.id].sort());
    // Each still on the session it was paired with: no new device anywhere.
    expect([
      await a.devices(),
      await b.devices(),
      await c.devices(),
      (await box.devices()).length,
    ]).toEqual([1, 1, 1, 1]);
  });

  it("#4082: machines over SSH kept before are all back after adding another once it answers", async () => {
    const box = await engineBox();
    await seedBox(box.owner, "Bo");
    const ssh = boxTransport(box).transport;
    const kept = profile();
    /** Adds the machine `name` in a launch, and waits for its run to end. */
    const add = async ({ runtime }: Host, name: string) => {
      runtime.add(name);
      const run = await until(runtime.client.store, (state) => {
        const ran = state.connection.machine?.run;
        return ran?.name === name && ran.status !== "running" && ran;
      });
      expect(run.status).toBe("done");
    };
    const first = await launch(kept, ssh);
    await add(first, "box");
    await add(first, "mini");
    await first.quit();

    kept.state.available = false;
    const second = await launch(kept, ssh);
    expect(second.runtime.client.state.connection.machine).toBeUndefined();
    kept.state.available = true;
    await add(second, "studio");
    await second.quit();

    const third = await launch(kept, ssh);
    const list = third.runtime.client.state.connection.machine?.list;
    expect(list?.map((each) => [each.name, each.current])).toEqual([
      ["studio", true],
      ["box", false],
      ["mini", false],
    ]);
    // Each still on the session it was let in with.
    await homesOnce(third.runtime, ["here", "ssh", "ssh", "ssh"]);
    expect(await box.devices()).toHaveLength(3);
  });

  it("#3872: what that run pairs again or forgets stays that way, and nothing it never showed is lost", async () => {
    const box = await engineBox();
    const ssh = boxTransport(box).transport;
    const [a, b, c] = await Promise.all([
      computerWith("Ada"),
      computerWith("Bea"),
      computerWith("Cy"),
    ]);
    const kept = profile();

    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code", "code"]);
    await first.quit();

    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    // A third computer, the first one paired again, then both forgotten.
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const shown = await homesOnce(second.runtime, ["here", "code", "code"]);
    for (const home of shown) if (home.kind === "code") await second.runtime.forget(home.id);
    expect(await c.devices()).toBe(0);
    await second.quit();

    const third = await launch(kept, ssh);
    // The computer paired again is gone with its new pairing: its first one isn't brought back.
    expect(third.runtime.pairings().size).toBe(1);
    const homes = await homesOnce(third.runtime, ["here", "code"]);
    expect(homes.find((home) => home.kind === "code")?.gatewayId).toBe(b.id);
  });
  it("#3872: Try now after a refused connection, and the next save, keep the computers kept before", async () => {
    const ssh = boxTransport(await engineBox()).transport;
    const [a, c] = await Promise.all([computerWith("Ada"), computerWith("Cy")]);
    const kept = profile();
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();

    kept.state.available = false;
    let refusing = false;
    const sockets: WebSocket[] = [];
    const second = await launch(kept, ssh, (url) => {
      if (refusing && url === c.url) return refusedSocket();
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket as unknown as EngineSocket;
    });
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    // Its engine refuses it from now on: dropped, it is refused, and Try now reads its record again.
    refusing = true;
    for (const socket of sockets) if (socket.url === c.url) socket.close();
    await until(
      second.runtime.client.store,
      (state) => state.connection.error?.code === "MALFORMED",
    );
    const [home] = second.runtime.pairings().keys();
    await second.runtime.retryBotHome(home!);
    await second.runtime.use("this");
    await second.quit();

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(2);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([a.id, c.id].sort());
  }, 30_000);

  it("#3872: a computer paired again and forgotten before secure storage answers doesn't come back", async () => {
    const ssh = boxTransport(await engineBox()).transport;
    const [a, b, c] = await Promise.all([
      computerWith("Ada"),
      computerWith("Bea"),
      computerWith("Cy"),
    ]);
    const kept = profile();
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code", "code"]);
    await first.quit();

    kept.state.available = false;
    const second = await launch(kept, ssh);
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const shown = await homesOnce(second.runtime, ["here", "code"]);
    await second.runtime.forget(shown.find((home) => home.kind === "code")!.id);
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    await second.quit();

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(2);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([b.id, c.id].sort());
  }, 30_000);

  it("#3872: a computer kept before engines had ids and paired again stays its own entry, saves the id it learns, and is let go only by Forget", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);

    // Both let in on one engine id: nothing proves they are one computer, so both stay, neither is
    // revoked, and the newer one stays in use.
    const third = await launch(kept, ssh);
    const homes = await codeHomesOnce(third.runtime);
    expect(homes.map((home) => home.gatewayId)).toEqual([a.id, a.id]);
    expect(third.runtime.client.state.connection.otherComputer?.current).toBe(true);
    expect(homeIdOf(third, newer.device.id)).toBe(currentHome(third));
    await third.quit();
    expect((await a.deviceIds()).sort()).toEqual([older.device.id, newer.device.id].sort());
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId, each.current])).toEqual([
      [newer.device.id, a.id, true],
      [older.device.id, a.id, false],
    ]);

    // The person forgets the older entry: that one is revoked and gone; the other stays.
    const fourth = await launch(kept, ssh);
    await codeHomesOnce(fourth.runtime);
    await fourth.runtime.forget(homeIdOf(fourth, older.device.id)!);
    await fourth.quit();
    expect(await a.deviceIds()).toEqual([newer.device.id]);
    const fifth = await launch(kept, ssh);
    expect([...fifth.runtime.pairings().values()]).toEqual([newer.device.id]);
  }, 40_000);

  it("#3872: an older record let in while its newer pairing is turned away saves the id it learns, and a later launch turns away another engine for it", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const turnedAway = relay(a.url);
    turnedAway.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, turnedAway.open);
    await connectedOnce(third, older.device.id);
    await third.quit();
    expect(recordsOf(kept).find((each) => each.device.id === older.device.id)?.engineId).toBe(a.id);

    // Another engine answers for it at the next launch: it is turned away there, not taken.
    const swapped = relay(a.url);
    swapped.answer.set(older.device.token, "another-engine");
    const fourth = await launch(kept, ssh, swapped.open);
    await connectedOnce(fourth, newer.device.id);
    await until(fourth.runtime.client.store, () =>
      [...fourth.runtime.pairings().values()].every((device) => device !== older.device.id),
    );
    await fourth.quit();
    // Never taken for that engine: it keeps its own engine's id and has no session to use again. It
    // stays in the list, not connected, until it is removed.
    expect(sessionsOf(kept)).toEqual([
      [newer.device.id, a.id, true],
      [older.device.id, a.id, false],
    ]);
  }, 40_000);

  it("#4269: once another engine answers at a computer's address, its entry says so, also after a relaunch", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const codeHome = ({ runtime }: Host) =>
      runtime.client.state.botHomes?.find((home) => home.kind === "code");
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();

    const swapped = relay(a.url);
    swapped.answer.set("*", "another-engine");
    const second = await launch(kept, ssh, swapped.open);
    await until(second.runtime.client.store, () => codeHome(second)?.ended);
    expect(codeHome(second)).toMatchObject({ replaced: true });
    await second.quit();

    const third = await launch(kept, ssh);
    expect(codeHome(third)).toMatchObject({ ended: true, replaced: true });
    // A new code there connects it again, and nothing of that is left.
    expect(await third.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await until(third.runtime.client.store, () => codeHome(third)?.connected);
    expect(codeHome(third)).not.toHaveProperty("replaced");
    await third.quit();
  }, 40_000);

  it("#3872: the newer pairing let in later in the same launch leaves the older one connected, and nothing moves", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const later = relay(a.url);
    later.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, later.open);
    await connectedOnce(third, older.device.id);
    later.refuse.clear();
    await third.runtime.retryBotHome(homeIdOf(third, newer.device.id)!);
    expect((await codeHomesOnce(third.runtime)).map((home) => home.gatewayId)).toEqual([
      a.id,
      a.id,
    ]);
    expect(currentHome(third)).toBe(homeIdOf(third, newer.device.id));
    await third.quit();
    expect((await a.deviceIds()).sort()).toEqual([older.device.id, newer.device.id].sort());
    expect(recordsOf(kept).map((each) => each.device.id)).toEqual([
      newer.device.id,
      older.device.id,
    ]);
  }, 40_000);

  it("#3872: an older record of another engine stays its own computer and keeps the id it learns", async () => {
    const [a, b] = await Promise.all([computerWith("Ada"), computerWith("Bea")]);
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();
    const older = await asOlderBuild(kept);
    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    expect(await second.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await second.quit();

    const third = await launch(kept, ssh);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([a.id, b.id].sort());
    await third.quit();
    expect(recordsOf(kept).find((each) => each.device.id === older.device.id)?.engineId).toBe(a.id);
    expect([await a.devices(), await b.devices()]).toEqual([1, 1]);
  }, 40_000);

  it("#3872: once the older record's engine is known, another engine answering for it is turned away", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const swapped = relay(a.url);
    swapped.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, swapped.open);
    await until(third.runtime.client.store, (state) =>
      (state.botHomes ?? []).some((home) => home.kind === "code" && home.connected),
    );
    // Its connection drops, and another engine answers in its place.
    swapped.answer.set(older.device.token, "another-engine");
    swapped.drop(older.device.token);
    await until(third.runtime.client.store, () =>
      [...third.runtime.pairings().values()].every((device) => device !== older.device.id),
    );
    await third.quit();
    expect(sessionsOf(kept)).toEqual([
      [newer.device.id, a.id, true],
      [older.device.id, a.id, false],
    ]);
  }, 40_000);

  it("#3872: pairing a computer again while one of its two pairings is turned away replaces the first, once the new one is on disk", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const turnedAway = relay(a.url);
    turnedAway.refuse.add(newer.device.token);

    // The older one let in and put in use: saved first, with the id it learned.
    const third = await launch(kept, ssh, turnedAway.open);
    await connectedOnce(third, older.device.id);
    expect(third.runtime.useBotHome(homeIdOf(third, older.device.id)!)).toBe(true);
    await third.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId, each.current])).toEqual([
      [older.device.id, a.id, true],
      [newer.device.id, a.id, false],
    ]);

    // Still turned away, it is paired again: the new pairing takes the place of the first kept for
    // that engine, the one in use, and is in use; the turned-away one stays.
    const fourth = await launch(kept, ssh, turnedAway.open);
    await connectedOnce(fourth, older.device.id);
    expect(await fourth.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const paired = [...fourth.runtime.pairings().values()].find(
      (device) => device !== older.device.id && device !== newer.device.id,
    )!;
    await connectedOnce(fourth, paired);
    expect([...fourth.runtime.pairings().values()].sort()).toEqual(
      [newer.device.id, paired].sort(),
    );
    expect(currentHome(fourth)).toBe(homeIdOf(fourth, paired));
    await fourth.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.current])).toEqual([
      [paired, true],
      [newer.device.id, false],
    ]);
    // The new pairing reached the disk, so the one it replaced was let go there.
    for (let tries = 0; tries < 50 && (await a.deviceIds()).includes(older.device.id); tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect((await a.deviceIds()).sort()).toEqual([newer.device.id, paired].sort());

    // Both reachable, then once more: the same two, the new pairing in use.
    for (let reopen = 0; reopen < 2; reopen++) {
      const next = await launch(kept, ssh);
      expect([...next.runtime.pairings().values()].sort()).toEqual(
        [newer.device.id, paired].sort(),
      );
      expect((await codeHomesOnce(next.runtime)).map((home) => home.gatewayId)).toEqual([
        a.id,
        a.id,
      ]);
      expect(currentHome(next)).toBe(homeIdOf(next, paired));
      await next.quit();
    }
  }, 40_000);

  for (const way of ["writes nothing", "refuses the write", "holds the write"] as const)
    it(`#3872: pairing again while secure storage ${way} revokes nothing until the new pairing is on disk`, async () => {
      const a = await computerWith("Ada");
      const kept = profile();
      const { ssh, older, newer } = await olderAndNewer(kept, a);
      const third = await launch(kept, ssh);
      await codeHomesOnce(third.runtime);
      await third.settle();
      const held = Promise.withResolvers<void>();
      if (way === "writes nothing") kept.state.available = false;
      if (way === "refuses the write") kept.state.refuse = true;
      if (way === "holds the write") kept.state.hold = held.promise;
      const writes = kept.state.encrypted;
      const pairing = third.runtime.connect(await a.link());
      if (way === "writes nothing") expect(await pairing).toEqual({ kind: "connected" });
      if (way === "holds the write") await kept.encrypting(writes + 1);
      let paired = "";
      if (way === "refuses the write") {
        // Its write refused, the add lets its own pairing go there, and the earlier two stay.
        expect(await pairing).toMatchObject({ kind: "failed" });
        expect((await a.deviceIds()).sort()).toEqual([older.device.id, newer.device.id].sort());
      } else {
        paired = (await a.deviceIds()).find(
          (device) => device !== older.device.id && device !== newer.device.id,
        )!;
        // Let in before anything reached the disk: both earlier sessions still work there.
        expect((await a.deviceIds()).sort()).toEqual(
          [older.device.id, newer.device.id, paired].sort(),
        );
        if (way === "holds the write") {
          held.resolve();
          expect(await pairing).toEqual({ kind: "connected" });
        }
        await connectedOnce(third, paired);
      }
      await third.quit();
      kept.state.available = true;
      kept.state.refuse = false;

      const fourth = await launch(kept, ssh);
      const survivors =
        way === "holds the write" ? [older.device.id, paired] : [older.device.id, newer.device.id];
      expect([...fourth.runtime.pairings().values()].sort()).toEqual(survivors.sort());
      expect((await codeHomesOnce(fourth.runtime)).map((home) => home.gatewayId)).toEqual([
        a.id,
        a.id,
      ]);
      await fourth.quit();
      // Once the new pairing was on disk, and only then, the one it replaced was let go there.
      if (way === "holds the write") {
        for (let tries = 0; tries < 50 && (await a.deviceIds()).includes(newer.device.id); tries++)
          await new Promise((done) => setTimeout(done, 100));
        expect((await a.deviceIds()).sort()).toEqual([older.device.id, paired].sort());
      } else expect((await a.deviceIds()).includes(older.device.id)).toBe(true);
    }, 40_000);

  it("#3872: two endpoints answering with one engine id both stay, neither is revoked, and the one in use stays in use", async () => {
    const [a, b] = await Promise.all([computerWith("Ada"), computerWith("Bea")]);
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();
    const older = await asOlderBuild(kept);
    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await second.quit();
    const newer = recordsOf(kept).find((each) => each.device.id !== older.device.id)!;

    // B's endpoint answers with A's engine id. The older record there is put in use.
    const sameId = relay(b.url);
    sameId.answer.set(older.device.token, a.id!);
    const third = await launch(kept, ssh, sameId.open);
    await codeHomesOnce(third.runtime);
    expect(third.runtime.useBotHome(homeIdOf(third, older.device.id)!)).toBe(true);
    const homes = await codeHomesOnce(third.runtime);
    expect(homes.map((home) => home.gatewayId)).toEqual([a.id, a.id]);
    expect(currentHome(third)).toBe(homeIdOf(third, older.device.id));
    await third.quit();
    expect([await a.deviceIds(), await b.deviceIds()]).toEqual([
      [newer.device.id],
      [older.device.id],
    ]);
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId, each.current])).toEqual([
      [older.device.id, a.id, true],
      [newer.device.id, a.id, false],
    ]);

    // B answers with its own id at the next launch: the id it saved turns that away.
    const fourth = await launch(kept, ssh);
    await connectedOnce(fourth, newer.device.id);
    // It is in use, so the window says so; its session there counts as ended here.
    await until(
      fourth.runtime.client.store,
      (state) => state.connection.error?.message === "Another engine answered.",
    );
    expect([...fourth.runtime.pairings().values()]).toEqual([newer.device.id]);
    await fourth.quit();
    expect(sessionsOf(kept)).toEqual([
      [older.device.id, a.id, false],
      [newer.device.id, a.id, true],
    ]);
    expect(await b.deviceIds()).toEqual([older.device.id]);
  }, 40_000);

  it("#3872: a pairing made while an older record of its engine is kept shows and saves its engine's name from its first connection", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    // The newer pairing turned away, so the older record is still kept, and let in, when the new
    // pairing first connects.
    const turnedAway = relay(a.url);
    turnedAway.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, turnedAway.open);
    await connectedOnce(third, older.device.id);
    const shown: { id: string; name: string; connected: boolean }[][] = [];
    const stop = third.runtime.client.store.subscribe(() =>
      shown.push(
        (third.runtime.client.state.botHomes ?? []).map(({ id, name, connected }) => ({
          id,
          name,
          connected,
        })),
      ),
    );
    expect(await third.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const paired = [...third.runtime.pairings().values()].find(
      (device) => device !== older.device.id && device !== newer.device.id,
    )!;
    await connectedOnce(third, paired);
    stop();
    const home = homeIdOf(third, paired)!;
    const whenConnected = shown.flat().filter((each) => each.id === home && each.connected);
    expect(whenConnected.length).toBeGreaterThan(0);
    // Its engine's name, told apart from the older record's with the same name by a short id.
    for (const { name } of whenConnected) expect(name.startsWith(a.name!)).toBe(true);
    await third.quit();
    expect(recordsOf(kept).find((each) => each.device.id === paired)?.name).toBe(a.name);

    const fourth = await launch(kept, ssh);
    const before = fourth.runtime.client.state.botHomes ?? [];
    expect(
      before.find((each) => each.id === homeIdOf(fourth, paired))?.name.startsWith(a.name!),
    ).toBe(true);
  }, 40_000);
  it("#3872: without secure storage, pairing a computer again lets the earlier pairing go there and stops its client", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const watched = relay(a.url);
    const host = await launch(kept, ssh, watched.open, null);
    expect(await host.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const [first] = [...host.runtime.pairings().values()];
    await connectedOnce(host, first!);
    const [firstCredential] = [...watched.sockets.keys()].filter((each) => each !== "");
    expect(await host.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const [second] = [...host.runtime.pairings().values()];
    expect(second).not.toBe(first);
    await connectedOnce(host, second!);
    for (let tries = 0; tries < 50 && (await a.deviceIds()).includes(first!); tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect(await a.deviceIds()).toEqual([second]);
    // The earlier pairing's client is stopped: every socket it opened is closed.
    const earlier = watched.sockets.get(firstCredential!)!;
    for (let tries = 0; tries < 50 && earlier.some((each) => each.readyState !== 3); tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect(earlier.map((each) => each.readyState)).toEqual(earlier.map(() => 3));
    await host.quit();
    expect(existsSync(kept.computer)).toBe(false);
  }, 40_000);

  it("#3872: pairing again at one address never takes the place of a computer at another address that reports the same engine id", async () => {
    const [a, b] = await Promise.all([computerWith("Ada"), computerWith("Bea")]);
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    // B's endpoint answers every session with A's engine id.
    const sameId = relay(b.url);
    sameId.answer.set("*", a.id!);
    const first = await launch(kept, ssh, sameId.open);
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    const [atB] = [...first.runtime.pairings().values()];
    await connectedOnce(first, atB!);
    await first.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId])).toEqual([[atB, a.id]]);

    // A launch that couldn't read, then A's first pairing once storage answers: B's record, at
    // another address with the same id, is kept.
    kept.state.available = false;
    const second = await launch(kept, ssh, sameId.open);
    kept.state.available = true;
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const atA = [...second.runtime.pairings().values()].find((each) => each !== atB)!;
    await second.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId])).toEqual([
      [atA, a.id],
      [atB, a.id],
    ]);

    // B put in use, so it comes first.
    const third = await launch(kept, ssh, sameId.open);
    await codeHomesOnce(third.runtime);
    expect(third.runtime.useBotHome(homeIdOf(third, atB!)!)).toBe(true);
    await third.quit();
    expect(recordsOf(kept)[0]!.device.id).toBe(atB);

    // A paired again: only A's pairing is replaced. The new one is in use, as asked; B stays.
    const fourth = await launch(kept, ssh, sameId.open);
    await codeHomesOnce(fourth.runtime);
    expect(await fourth.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const again = [...fourth.runtime.pairings().values()].find(
      (each) => each !== atA && each !== atB,
    )!;
    await connectedOnce(fourth, again);
    expect([...fourth.runtime.pairings().values()].sort()).toEqual([atB, again].sort());
    expect(currentHome(fourth)).toBe(homeIdOf(fourth, again));
    await fourth.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId, each.current])).toEqual([
      [again, a.id, true],
      [atB, a.id, false],
    ]);
    for (let tries = 0; tries < 50 && (await a.deviceIds()).includes(atA); tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect([await a.deviceIds(), await b.deviceIds()]).toEqual([[again], [atB]]);

    const fifth = await launch(kept, ssh, sameId.open);
    expect([...fifth.runtime.pairings().values()].sort()).toEqual([atB, again].sort());
    expect((await codeHomesOnce(fifth.runtime)).map((home) => home.gatewayId)).toEqual([
      a.id,
      a.id,
    ]);
    expect(currentHome(fifth)).toBe(homeIdOf(fifth, again));
  }, 40_000);

  it("#3872: a save already under way when a computer is paired again lets nothing go, and a save that writes nothing waits for one that is kept", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const host = await launch(kept, ssh);
    expect(await host.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const [first] = [...host.runtime.pairings().values()];
    await connectedOnce(host, first!);
    await host.settle();

    // A save starts and is held; it still lists the pairing about to be replaced.
    const held = Promise.withResolvers<void>();
    kept.state.hold = held.promise;
    const switching = host.runtime.use("this");
    await kept.encrypting(kept.state.encrypted + 1);
    const pairing = host.runtime.connect(await a.link());
    const fresh = () => [...host.runtime.pairings().values()].find((each) => each !== first);
    for (let tries = 0; tries < 50 && (await a.deviceIds()).length < 2; tries++)
      await new Promise((done) => setTimeout(done, 100));
    // The held save goes through; the new pairing's own save finds secure storage gone.
    kept.state.available = false;
    held.resolve();
    await switching;
    expect(await pairing).toEqual({ kind: "connected" });
    // Let the new connection's name save finish while secure storage is still gone.
    const replacement = fresh()!;
    await connectedOnce(host, replacement);
    await host.settle();
    expect(currentHome(host)).toBe(homeIdOf(host, replacement));
    expect((await a.deviceIds()).sort()).toEqual([first, replacement].sort());
    expect(recordsOf(kept).map((each) => each.device.id)).toEqual([first]);

    // Pairing already selected the other computer. Switch away to request a real save.
    kept.state.available = true;
    await host.runtime.use("this");
    expect(recordsOf(kept).map((each) => [each.device.id, each.current])).toEqual([
      [replacement, false],
    ]);
    await expect.poll(a.deviceIds, { timeout: 5_000 }).toEqual([replacement]);
    await host.quit();
    expect(recordsOf(kept).map((each) => each.device.id)).toEqual([replacement]);
  }, 40_000);

  it("#4218: pairing a computer again never costs its earlier pairing while the new one isn't saved", async () => {
    const [a, b] = await Promise.all([computerWith("Ada"), computerWith("Bea")]);
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();
    const earlier = await a.deviceIds();

    kept.state.available = false;
    const second = await launch(kept, ssh);
    // Secure storage is back, and the one save of the new pairing fails.
    kept.state.available = true;
    kept.state.refuse = true;
    expect(await second.runtime.connect(await a.link())).toMatchObject({ kind: "failed" });
    kept.state.refuse = false;
    // The new pairing is let go there, never the earlier one.
    expect(await a.deviceIds()).toEqual(earlier);
    expect(await second.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await second.quit();

    const third = await launch(kept, ssh);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((home) => home.kind === "code").map((home) => home.gatewayId);
    expect(engines.sort()).toEqual([a.id, b.id].sort());
    expect(await a.deviceIds()).toEqual(earlier);
  }, 30_000);

  /**
   * One computer by setup code and the machine `box` kept, the first of them in use, and what `more`
   * did after; then a launch secure storage keeps waiting.
   */
  async function waiting(more: (first: Host) => Promise<void> = async () => {}) {
    const box = await engineBox();
    await seedBox(box.owner, "Bo");
    const ssh = boxTransport(box).transport;
    const a = await computerWith("Ada");
    const kept = profile();
    const first = await launch(kept, ssh);
    first.runtime.add("box");
    await until(
      first.runtime.client.store,
      (state) => state.connection.machine?.run?.status === "done",
    );
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "ssh", "code"]);
    await more(first);
    await first.quit();
    const files = [readFileSync(kept.machine), readFileSync(kept.computer)];
    const answer = Promise.withResolvers<void>();
    kept.state.answer = answer.promise;
    const second = await launch(kept, ssh, undefined, undefined, 50);
    // Started on this Mac, connected, with neither list there yet.
    expect(second.runtime.client.state.connection.status).toBe("connected");
    expect(second.runtime.client.state.botHomes).toBeUndefined();
    return { a, box, ssh, kept, files, second, answer: () => answer.resolve() };
  }

  it("#4218: the app starts while secure storage waits for the person, and its computers appear once it answers", async () => {
    const { a, box, second, answer } = await waiting();
    expect(second.runtime.homesRead).toBe(false);
    answer();
    const homes = await homesOnce(second.runtime, ["here", "ssh", "code"]);
    expect(second.runtime.homesRead).toBe(true);
    // Nobody is moved: the app stays on the computer it opened on.
    expect(homes.find((home) => home.current)?.kind).toBe("here");
    // Each on the session it had, and usable as at any launch.
    expect([await a.devices(), (await box.devices()).length]).toEqual([1, 1]);
    const other = homes.find((home) => home.kind === "code")!.id;
    await until(second.runtime.client.store, () => second.runtime.useBotHome(other));
    expect(currentHome(second)).toBe(other);
  }, 30_000);

  /** The home of `kind` a launch lists first. */
  const homeOf = (host: Host, kind: string) =>
    host.runtime.client.state.botHomes!.find((home) => home.kind === kind)!.id;
  /** Switches to the home `id`, and waits for that to be written. */
  const switchTo = async (host: Host, id: string) => {
    await until(host.runtime.client.store, () => host.runtime.useBotHome(id));
    await host.runtime.written();
  };

  it("#4218: a list that comes late still says which computer was in use, so after a change that writes it an ordinary launch opens there", async () => {
    for (const kind of ["ssh", "code"] as const) {
      const bea = await computerWith("Bea");
      let used = "";
      const { ssh, kept, second, answer } = await waiting(async (first) => {
        used = homeOf(first, kind);
        if (kind === "code")
          expect(await first.runtime.connect(await bea.link())).toEqual({ kind: "connected" });
        else {
          first.runtime.add("mini");
          await until(first.runtime.client.store, ({ connection: { machine } }) => {
            return machine?.run?.name === "mini" && machine.run.status === "done";
          });
        }
        await switchTo(first, used);
      });
      answer();
      const homes = await homesOnce(second.runtime, ["here", "ssh", "code", kind]);
      expect(homes.find((home) => home.current)?.kind).toBe("here");
      // Another computer of that list is removed: the whole list is written.
      const other = homes.find((home) => home.kind === kind && home.id !== used)!.id;
      const { runtime } = second;
      expect(
        await (kind === "ssh" ? runtime.forgetHere(other) : runtime.forget(other)),
      ).toMatchObject({ state: "removed" });
      await second.quit();

      kept.state.answer = null;
      const third = await launch(kept, ssh);
      await homesOnce(third.runtime, ["here", "ssh", "code"]);
      expect(currentHome(third), kind).toBe(used);
      await third.quit();
    }
  }, 60_000);

  it("#4218: after a list that came late, the computer the person switches to is where the next launch opens", async () => {
    // box was in use: a switch to the computer by setup code.
    const box = await waiting((first) => switchTo(first, homeOf(first, "ssh")));
    box.answer();
    await homesOnce(box.second.runtime, ["here", "ssh", "code"]);
    const code = homeOf(box.second, "code");
    await switchTo(box.second, code);
    await box.second.quit();
    box.kept.state.answer = null;
    const next = await launch(box.kept, box.ssh);
    await homesOnce(next.runtime, ["here", "ssh", "code"]);
    expect(currentHome(next)).toBe(code);

    // The computer by setup code was in use: a switch to box, and back to this Mac.
    const ada = await waiting();
    ada.answer();
    await homesOnce(ada.second.runtime, ["here", "ssh", "code"]);
    await switchTo(ada.second, homeOf(ada.second, "ssh"));
    await switchTo(ada.second, homeOf(ada.second, "here"));
    await ada.second.quit();
    ada.kept.state.answer = null;
    const last = await launch(ada.kept, ada.ssh);
    const homes = await homesOnce(last.runtime, ["here", "ssh", "code"]);
    // By its kind: each launch here starts an engine of its own for this Mac, with an id of its own.
    expect(homes.find((home) => home.current)?.kind).toBe("here");
  }, 60_000);

  it("#4218: a code pasted before secure storage answers waits for the list, and takes the place of that computer in it", async () => {
    const { a, ssh, kept, second, answer } = await waiting();
    const pasted = second.runtime.connect(await a.link());
    await new Promise((done) => setTimeout(done, 100));
    // The code isn't used up while the list may hold that computer already.
    expect(await a.devices()).toBe(1);
    answer();
    expect(await pasted).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "ssh", "code"]);
    await second.quit();
    kept.state.answer = null;
    expect(recordsOf(kept).map((each) => each.engineId)).toEqual([a.id]);
    await homesOnce((await launch(kept, ssh)).runtime, ["here", "ssh", "code"]);
  }, 30_000);

  it("#4218: an Add pressed before secure storage answers sets up that computer in the list, never twice", async () => {
    const { box, second, answer } = await waiting();
    second.runtime.add("box");
    await new Promise((done) => setTimeout(done, 100));
    expect(second.runtime.client.state.connection.machine?.run ?? null).toBeNull();
    answer();
    const run = await until(second.runtime.client.store, (state) => {
      const ran = state.connection.machine?.run;
      return ran?.name === "box" && ran.status !== "running" && ran;
    });
    expect(run).toMatchObject({ name: "box", status: "done" });
    await homesOnce(second.runtime, ["here", "ssh", "code"]);
    expect(await box.devices()).toHaveLength(1);
  }, 30_000);

  it("#4218: a quit before secure storage answers ends at once and leaves both lists as they were", async () => {
    const { a, ssh, kept, files, second } = await waiting();
    const pasted = second.runtime.connect(await a.link());
    await second.quit();
    expect(await pasted).toMatchObject({ kind: "failed" });
    expect([readFileSync(kept.machine), readFileSync(kept.computer)]).toEqual(files);
    kept.state.answer = null;
    await homesOnce((await launch(kept, ssh)).runtime, ["here", "ssh", "code"]);
    expect(await a.devices()).toBe(1);
  }, 30_000);

  it("#3872: quitting waits for a pairing write that is held, and revokes neither device", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const host = await launch(kept, ssh);
    expect(await host.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const [first] = [...host.runtime.pairings().values()];
    await connectedOnce(host, first!);
    await host.settle();

    const held = Promise.withResolvers<void>();
    kept.state.hold = held.promise;
    const writes = kept.state.encrypted;
    const pairing = host.runtime.connect(await a.link());
    let halted = false;
    let halting: Promise<unknown> | undefined;
    try {
      await kept.encrypting(writes + 1);
      // Until its own save lands, the new pairing takes no place of the one before.
      expect([...host.runtime.pairings().values()]).toContain(first);
      expect(recordsOf(kept).map((each) => each.device.id)).toEqual([first]);
      halting = host.halt().then(() => (halted = true));
      await new Promise((done) => setTimeout(done, 100));
      expect(halted).toBe(false);
    } finally {
      held.resolve();
    }
    await halting;
    expect(await pairing).toEqual({ kind: "connected" });
    await host.quit();
    const [saved] = recordsOf(kept);
    expect(saved!.device.id).not.toBe(first);
    // Kept on disk as the app stopped, but nothing is let go once stopped: best effort, as documented.
    expect((await a.deviceIds()).sort()).toEqual([first, saved!.device.id].sort());
  }, 40_000);
});
