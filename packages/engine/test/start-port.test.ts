// The port the engine keeps for its next start, when a start fails after it chose one: the port kept
// before it stays, whichever step failed. Kept only once a start has done all it does.
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { controlPath } from "../src/control.ts";
import { openRecord } from "../src/record.ts";
import { EXPIRED_LOOK_MS } from "../src/record-copy.ts";
import { startEngine, type StartEngineOptions } from "../src/start.ts";
import { freePort, listenOn, manualClock, owner, SECRET, type Frame } from "./socket.ts";

const start = async (home: string, more: Partial<StartEngineOptions> = {}) => {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock: manualClock(),
    ...more,
  });
  onTestFinished(() => engine.close());
  return engine;
};

/** The port the record in `home`, which no engine holds, keeps. */
const keptIn = (home: string): number | undefined => {
  const record = openRecord(join(home, "record.sqlite"));
  try {
    return record.rememberedPort();
  } finally {
    record.close();
  }
};

/** As `serve` starts it: on the port it is given, else the last one, else `fallback`. */
const serving = (fallback: number): Partial<StartEngineOptions> => ({
  fixedPort: { fallback, free: () => Promise.resolve(true) },
});

/** A step of a start after its port is chosen, and what makes it fail. */
interface Failing {
  options?: Partial<StartEngineOptions>;
  says: string;
  undo?: () => void;
}

const STEPS: [string, (home: string, port: number) => Failing | Promise<Failing>][] = [
  [
    "its server's own port",
    (_, port) => {
      // Taken between the look at it and the engine's own listen.
      const free = async () => {
        const holder = await listenOn(port);
        onTestFinished(() => void holder?.close());
        return true;
      };
      return {
        options: { fixedPort: { fallback: port, free } },
        says: `Port ${port} is in use by another program`,
      };
    },
  ],
  [
    "the local network",
    async (home) => {
      // Left on, on a port another program holds, which the start says in a log that fails.
      const taken = await freePort();
      const holder = await listenOn(taken);
      onTestFinished(() => void holder?.close());
      const record = openRecord(join(home, "record.sqlite"));
      record.keepLan(true, taken);
      record.close();
      return {
        options: {
          lan: { bindHost: "127.0.0.1", addresses: () => ["127.0.0.1"], platform: "linux" },
          log: () => {
            throw new Error("The log is closed.");
          },
        },
        says: "The log is closed.",
      };
    },
  ],
  [
    "its control socket",
    (home) => {
      const path = controlPath(home);
      mkdirSync(path);
      return {
        options: { control: { platform: "linux" } },
        says: "is not a socket; it is left as it is.",
        undo: () => rmdirSync(path),
      };
    },
  ],
  [
    "the first of its work",
    () => {
      const clock = manualClock();
      return {
        options: {
          clock: {
            ...clock,
            after: (ms, run) => {
              if (ms === EXPIRED_LOOK_MS) throw new Error("No timer to give.");
              return clock.after(ms, run);
            },
          },
        },
        says: "No timer to give.",
      };
    },
  ],
  [
    "its chats, the last of its work",
    () => ({
      options: {
        chat: {
          get origin(): string {
            throw new Error("No address for its chats.");
          },
        },
      },
      says: "No address for its chats.",
    }),
  ],
];

describe("a start that fails after its port is chosen", () => {
  it.each(STEPS)(
    "#5610: at %s: the next start is on the port kept before it",
    async (_, failing) => {
      const home = join(tempDir("start-port-"), "home");
      const [kept, other] = [await freePort(), await freePort()];
      await (await start(home, serving(kept))).close();
      const { options, says, undo } = await failing(home, other);
      await expect(start(home, { ...serving(kept), ...options, port: other })).rejects.toThrow(
        says,
      );
      undo?.();
      expect(keptIn(home)).toBe(kept);
      const next = await start(home, serving(await freePort()));
      expect(next.port).toBe(kept);
    },
  );

  it("#5610: with a device removed meanwhile: the next start is on the port kept before it", async () => {
    const home = join(tempDir("start-port-"), "home");
    const [kept, other] = [await freePort(), await freePort()];
    await (await start(home, serving(kept))).close();
    const record = openRecord(join(home, "record.sqlite"));
    record.deviceRows().insert({
      id: "phone",
      name: "Phone",
      scopes: ["read"],
      tokenHash: "0".repeat(64),
      host: null,
      createdAt: 0,
      lastSeenAt: 0,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
    record.keepLan(true, await freePort());
    record.close();
    const path = controlPath(home);
    mkdirSync(path);
    let answer: Frame | undefined;
    const lan = {
      bindHost: "127.0.0.1",
      addresses: () => ["127.0.0.1"],
      platform: "linux" as const,
      // Asked as the local network comes back on, once the engine answers on its port.
      localName: async () => {
        const me = await owner(other);
        me.send({ t: "call", id: "1", kind: "device.revoke", payload: { deviceId: "phone" } });
        do answer = await me.next();
        while (answer.t !== "answer");
        return undefined;
      },
    };
    await expect(
      start(home, { ...serving(kept), port: other, lan, control: { platform: "linux" } }),
    ).rejects.toThrow("is not a socket");
    expect(answer).toMatchObject({ ok: true });
    rmdirSync(path);
    expect(keptIn(home)).toBe(kept);
    expect((await start(home, serving(other))).port).toBe(kept);
  });

  it("#5610: the first one of a home: no port is kept", async () => {
    const home = join(tempDir("start-port-"), "home");
    mkdirSync(home, { mode: 0o700 });
    const path = controlPath(home);
    mkdirSync(path);
    const [asked, usual] = [await freePort(), await freePort()];
    await expect(
      start(home, { ...serving(usual), port: asked, control: { platform: "linux" } }),
    ).rejects.toThrow("is not a socket");
    rmdirSync(path);
    expect(keptIn(home)).toBeUndefined();
    expect((await start(home, serving(usual))).port).toBe(usual);
  });

  it("#5610: with nothing that points at its port: the one kept is not forgotten", async () => {
    const home = join(tempDir("start-port-"), "home");
    const kept = await freePort();
    await (await start(home, serving(kept))).close();
    const path = controlPath(home);
    mkdirSync(path);
    await expect(start(home, { control: { platform: "linux" } })).rejects.toThrow(
      "is not a socket",
    );
    expect(keptIn(home)).toBe(kept);
  });
});

describe("a start that does all it does", () => {
  it("#5610: keeps the port it was given for the next one", async () => {
    const home = join(tempDir("start-port-"), "home");
    const [first, given] = [await freePort(), await freePort()];
    await (await start(home, serving(first))).close();
    await (await start(home, { ...serving(first), port: given })).close();
    expect(keptIn(home)).toBe(given);
    expect((await start(home, serving(first))).port).toBe(given);
  });
});
