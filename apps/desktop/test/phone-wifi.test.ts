// A phone on the same Wi-Fi as this Mac, on the desktop host: only the app's own page turns it on,
// makes its code, removes the phone that joined or turns sharing off; each refusal comes back as a
// kind; and, through a real engine in this process whose local network is loopback alone, the
// code's link carries the address and the engine's pin, which is nowhere else. Nothing here is
// published on Bonjour.
import type { ClawtrateState } from "@clawtrate/core";
import { startEngine, type LanSetUp } from "@clawtrate/engine";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { lanPortTaken } from "@clawtrate/engine/wire";
import {
  createEngineClient,
  EngineRefusal,
  parseEngineLink,
  PIN_PATTERN,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { freePort } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  addressHost,
  phoneWifiCode,
  phoneWifiHost,
  type OwnerCalls,
  type OwnerEngine,
} from "../src/host/phone-wifi.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { answerPhoneWifiCommand } from "../src/main/phone-wifi-commands.ts";

const SECRET = "owner-secret-3b9e-4c1d-8a2f-6e0b-77d4";
const ADDRESS = [192, 168, 1, 20].join(".");
const PIN = "madeupPIN".padEnd(42, "q") + "A";

/**
 * An engine that answers each call as `answers` says, and keeps what it was asked; `paired` says a
 * code was redeemed, as its notice does. `engine` is the host's side of the three on it.
 */
function engineOf(answers: Record<string, () => unknown>) {
  const calls: [string, Record<string, unknown>][] = [];
  const listeners = new Set<(paired: { codeId: string; deviceId: string }) => void>();
  const owner: OwnerEngine = {
    call: vi.fn(async (kind: string, payload: Record<string, unknown>) => {
      calls.push([kind, payload]);
      const answer = answers[kind];
      if (answer === undefined) throw new EngineRefusal("No such call.");
      return answer();
    }),
    onDevicePaired(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const engine = phoneWifiHost(owner);
  onTestFinished(() => engine.stop());
  const paired = (codeId: string, deviceId: string) => {
    for (const listener of listeners) listener({ codeId, deviceId });
  };
  return { engine, calls, paired, listeners };
}

const listening = () => ({ port: 4791, pin: PIN, addresses: [ADDRESS] });
const made = () => ({
  code: "MADEUPCODEABCDEFGHIJ",
  host: `${ADDRESS}:4791`,
  pin: PIN,
  expiresAt: 1_000,
  codeId: "code-1",
});
const refuse = (words: string) => () => {
  throw new EngineRefusal(words);
};

describe("a phone on the same Wi-Fi, on the desktop host", () => {
  it("turns only the Wi-Fi on for the Sharing card's Try again, and makes no code", async () => {
    const { engine, calls } = engineOf({ "lan.on": listening });
    const page = () => true;
    expect(await answerPhoneWifiCommand({ type: "phoneWifiOn" }, engine, page)).toEqual({
      kind: "on",
    });
    expect(calls).toEqual([["lan.on", {}]]);
    const { engine: taken } = engineOf({ "lan.on": refuse(lanPortTaken(4791)) });
    expect(await answerPhoneWifiCommand({ type: "phoneWifiOn" }, taken, page)).toEqual({
      kind: "port-taken",
      port: 4791,
    });
    expect(await answerPhoneWifiCommand({ type: "phoneWifiOn" }, engine, () => false)).toEqual({
      kind: "failed",
    });
  });

  it("reads a typed secure address as the engine names a host: https, a name, a port only if not 443", () => {
    expect(addressHost("https://Mac.Example.com")).toBe("mac.example.com");
    expect(addressHost(" https://mac.example.com/ ")).toBe("mac.example.com");
    expect(addressHost("https://mac.example.com:443")).toBe("mac.example.com");
    expect(addressHost("https://mac.example.com:8443")).toBe("mac.example.com:8443");
    for (const refused of [
      "http://mac.example.com",
      "mac.example.com",
      "https://mac.example.com/path",
      "https://mac.example.com?x=1",
      "https://mac.example.com#x",
      "https://someone:secret@mac.example.com",
      "wss://mac.example.com",
      "",
    ])
      expect(addressHost(refused), refused).toBeNull();
  });

  it("makes a code for the typed address by the engine's own host, with no pin, and keeps its id", async () => {
    const { engine, calls, paired } = engineOf({
      "device.code.create": () => ({
        code: "MADEUPCODEABCDEFGHIJ",
        host: "mac.example.com",
        expiresAt: 2_000,
        codeId: "code-typed",
      }),
      "device.revoke": () => null,
    });
    const page = () => true;
    const answer = await answerPhoneWifiCommand(
      { type: "phoneAddressCode", address: "https://mac.example.com" },
      engine,
      page,
    );
    expect(calls).toEqual([["device.code.create", { host: "mac.example.com" }]]);
    expect(answer).toEqual({
      kind: "made",
      link: "clawtrate://pair?host=mac.example.com&code=MADEUPCODEABCDEFGHIJ",
      expiresAtMs: 2_000,
      codeId: "code-typed",
    });
    // The phone that joined with it can be removed from its sheet.
    paired("code-typed", "device-typed");
    expect(
      await answerPhoneWifiCommand({ type: "phoneRemove", deviceId: "device-typed" }, engine, page),
    ).toEqual({ kind: "removed" });
    // An address that isn't one asks the engine nothing.
    const { engine: unasked, calls: none } = engineOf({});
    expect(
      await answerPhoneWifiCommand(
        { type: "phoneAddressCode", address: "http://mac.example.com" },
        unasked,
        page,
      ),
    ).toEqual({ kind: "failed" });
    expect(none).toEqual([]);
  });

  it("removes no device that didn't join with a code made here, and none twice", async () => {
    const { engine, calls, paired, listeners } = engineOf({
      "lan.on": listening,
      "device.code.create": made,
      "device.revoke": () => null,
    });
    const page = () => true;
    const remove = (deviceId: string) =>
      answerPhoneWifiCommand({ type: "phoneRemove", deviceId }, engine, page);
    // No code made here yet: a phone that joined with another's code is not this sheet's.
    paired("code-1", "device-1");
    expect(await remove("device-1")).toEqual({ kind: "failed" });
    await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, page);
    paired("code-elsewhere", "device-2");
    expect(await remove("device-2")).toEqual({ kind: "failed" });
    expect(await remove("device-never")).toEqual({ kind: "failed" });
    expect(calls.map(([kind]) => kind)).not.toContain("device.revoke");
    paired("code-1", "device-3");
    expect(await remove("device-3")).toEqual({ kind: "removed" });
    expect(await remove("device-3")).toEqual({ kind: "failed" });
    expect(calls.filter(([kind]) => kind === "device.revoke")).toHaveLength(1);
    // Stopped, it follows the engine's notices no more.
    engine.stop();
    expect(listeners.size).toBe(0);
  });

  it("answers only the app's own page, and asks this Mac's engine nothing otherwise", async () => {
    const { engine, calls } = engineOf({ "lan.on": listening, "device.code.create": made });
    for (const command of [
      { type: "phoneWifiCode" },
      { type: "phoneRemove", deviceId: "device-1" },
      { type: "sharingOff" },
    ] as const) {
      expect(await answerPhoneWifiCommand(command, engine, () => false)).toEqual({
        kind: "failed",
      });
      expect(await answerPhoneWifiCommand(command, null, () => true)).toEqual({ kind: "failed" });
    }
    expect(calls).toEqual([]);
  });

  it("makes no code once the page that asked is gone, even with the Wi-Fi turned on", async () => {
    const { engine, calls } = engineOf({ "lan.on": listening, "device.code.create": made });
    let asks = 0;
    // The page is there when the command comes and when the Wi-Fi is turned on, then gone.
    const caller = () => ++asks <= 2;
    expect(await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, caller)).toEqual({
      kind: "failed",
    });
    expect(calls.map(([kind]) => kind)).toEqual(["lan.on"]);
  });

  it("turns the Wi-Fi on, then makes a code for it whose link alone carries the pin", async () => {
    const { engine, calls } = engineOf({ "lan.on": listening, "device.code.create": made });
    const answer = await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, () => true);
    expect(calls).toEqual([
      ["lan.on", {}],
      ["device.code.create", { lan: true }],
    ]);
    expect(answer).toEqual({
      kind: "made",
      link: `clawtrate://pair?host=${encodeURIComponent(`${ADDRESS}:4791`)}&code=MADEUPCODEABCDEFGHIJ&pin=${PIN}`,
      expiresAtMs: 1_000,
      codeId: "code-1",
    });
  });

  it("says each refusal as a kind, never the engine's words", async () => {
    const cases = [
      [{ "lan.on": refuse(lanPortTaken(4791)) }, { kind: "port-taken", port: 4791 }],
      [{ "lan.on": refuse(lanPortTaken(5123)) }, { kind: "port-taken", port: 5123 }],
      // A sentence with a number in it that isn't that refusal.
      [{ "lan.on": refuse("Port 4791 is closed.") }, { kind: "failed" }],
      [
        { "lan.on": refuse("The local network is not available on Windows yet.") },
        { kind: "failed" },
      ],
      [{ "lan.on": () => ({ ...listening(), addresses: [] }) }, { kind: "no-network" }],
      [{ "lan.on": listening, "device.code.create": refuse("No address.") }, { kind: "failed" }],
      [{ "lan.on": listening, "device.code.create": () => ({ code: 1 }) }, { kind: "failed" }],
      // A pin the phone wouldn't read is never handed on.
      [
        { "lan.on": listening, "device.code.create": () => ({ ...made(), pin: "short" }) },
        { kind: "failed" },
      ],
    ] as const;
    for (const [answers, kind] of cases) {
      const { engine } = engineOf(answers as Record<string, () => unknown>);
      expect(await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, () => true)).toEqual(
        kind,
      );
    }
  });

  it("removes the phone that joined with a code made here, and turns sharing off, by the engine's own calls", async () => {
    const { engine, calls, paired } = engineOf({
      "lan.on": listening,
      "device.code.create": made,
      "device.revoke": () => null,
      "sharing.off": () => null,
    });
    const page = () => true;
    await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, page);
    paired("code-1", "device-1");
    expect(
      await answerPhoneWifiCommand({ type: "phoneRemove", deviceId: "device-1" }, engine, page),
    ).toEqual({ kind: "removed" });
    expect(await answerPhoneWifiCommand({ type: "sharingOff" }, engine, page)).toEqual({
      kind: "off",
    });
    expect(calls.slice(2)).toEqual([
      ["device.revoke", { deviceId: "device-1" }],
      ["sharing.off", {}],
    ]);
    const { engine: refusing, paired: pairedThere } = engineOf({
      "lan.on": listening,
      "device.code.create": made,
    });
    await answerPhoneWifiCommand({ type: "phoneWifiCode" }, refusing, page);
    pairedThere("code-1", "d");
    expect(
      await answerPhoneWifiCommand({ type: "phoneRemove", deviceId: "d" }, refusing, page),
    ).toEqual({ kind: "failed" });
    expect(await answerPhoneWifiCommand({ type: "sharingOff" }, refusing, page)).toEqual({
      kind: "failed",
    });
  });
});

describe("#4551: the engine's own key, which devices check, on the desktop host", () => {
  const page = () => true;

  it.each([
    [KEY_GONE, "gone"],
    [KEY_UNREADABLE, "unreadable"],
  ])(
    "#4551: a key that is missing is said as a kind, wherever it stops a code: %s",
    async (words, why) => {
      const { engine } = engineOf({ "lan.on": refuse(words), "device.code.create": refuse(words) });
      for (const command of [
        { type: "phoneWifiOn" },
        { type: "phoneWifiCode" },
        { type: "phoneAddressCode", address: "https://mac.example.com" },
      ] as const)
        expect(await answerPhoneWifiCommand(command, engine, page)).toEqual({
          kind: "no-key",
          why,
        });
      const { engine: on } = engineOf({ "lan.on": listening, "device.code.create": refuse(words) });
      expect(await answerPhoneWifiCommand({ type: "phoneWifiCode" }, on, page)).toEqual({
        kind: "no-key",
        why,
      });
    },
  );

  it("#4551: a code's link names the key the engine gave with it, and an older engine's names none", async () => {
    const linkOf = async (key?: string) => {
      const { engine } = engineOf({
        "device.code.create": () => ({
          ...made(),
          host: "mac.example.com",
          pin: undefined,
          ...(key && { key }),
        }),
      });
      const answer = await answerPhoneWifiCommand(
        { type: "phoneAddressCode", address: "https://mac.example.com" },
        engine,
        page,
      );
      return parseEngineLink((answer as { link: string }).link);
    };
    expect(await linkOf(PIN)).toMatchObject({ key: PIN });
    expect(await linkOf()).not.toHaveProperty("key");
  });

  it("#4551: Make a new key is asked of the engine only by the app's own page, and says made, by hand or failed", async () => {
    const renew = async (answer: () => unknown, caller = page) => {
      const { engine, calls } = engineOf({ "key.renew": answer });
      const said = await answerPhoneWifiCommand({ type: "engineKeyRenew" }, engine, caller);
      return { said, calls };
    };
    expect(await renew(() => ({ key: PIN }))).toEqual({
      said: { kind: "made" },
      calls: [["key.renew", {}]],
    });
    expect((await renew(() => ({ byHand: "sudo mv a b" }))).said).toEqual({
      kind: "by-hand",
      command: "sudo mv a b",
    });
    // An engine from before the call refuses it.
    expect((await renew(refuse("The engine does not know that."))).said).toEqual({
      kind: "failed",
    });
    expect(
      await renew(
        () => ({ key: PIN }),
        () => false,
      ),
    ).toEqual({
      said: { kind: "failed" },
      calls: [],
    });
  });
});

function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

describe("on a real engine, its local network on loopback alone", () => {
  it("turns the Wi-Fi on, makes a code whose link carries an address and the pin, and turns it off with sharing", async () => {
    const home = join(tempDir("phone-wifi-"), "home");
    // Nothing is published: the stand-in only says it was.
    const lan: LanSetUp = {
      bonjour: {
        publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
        close: async () => {},
      },
      addresses: () => ["127.0.0.1"],
      bindHost: "127.0.0.1",
      firstPort: 0,
    };
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      lan,
    });
    onTestFinished(() => engine.close());
    const owner = createEngineClient({
      credential: SECRET,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => owner.stop());
    void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
    await until(owner.store, (state) => state.connection.lan?.on === false);

    const answer = await phoneWifiCode(owner, () => true);
    expect(answer).toMatchObject({ kind: "made", codeId: expect.any(String) });
    const link = parseEngineLink((answer as { link: string }).link)!;
    expect(link.host).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(link.host).not.toBe(`127.0.0.1:${engine.port}`);
    expect(link.pin).toMatch(PIN_PATTERN);
    const key = createPublicKey(readFileSync(join(home, "lan", "key.pem")));
    const pin = createHash("sha256")
      .update(key.export({ type: "spki", format: "der" }))
      .digest("base64url");
    expect(link.pin).toBe(pin);
    expect(link.key).toBe(pin);
    // The shell says it listens, and nothing of the state carries the pin.
    const state = await until(owner.store, (now) => now.connection.lan?.listening && now);
    // To its owner, the port it keeps there too; never its addresses.
    expect(state.connection.lan).toEqual({
      on: true,
      listening: true,
      port: Number(link.host.split(":")[1]),
    });
    expect(JSON.stringify(state)).not.toContain(pin);

    expect(
      await answerPhoneWifiCommand({ type: "sharingOff" }, phoneWifiHost(owner), () => true),
    ).toEqual({
      kind: "off",
    });
    await until(owner.store, (now) => now.connection.lan?.on === false);
  });
});

describe("#4551: on a real engine that lost its key", () => {
  it("#4551: the Wi-Fi stays off until the person makes a new key, and then listens and makes codes by itself", async () => {
    const home = join(tempDir("phone-key-"), "home");
    const lan: LanSetUp = {
      bonjour: {
        publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
        close: async () => {},
      },
      addresses: () => ["127.0.0.1"],
      bindHost: "127.0.0.1",
      // Its next start takes the same one: no other test may be given it in between (#4773).
      firstPort: await freePort(),
    };
    const start = async () => {
      const engine = await startEngine({
        home,
        ownerSecret: SECRET,
        agents: new Map(),
        env: {},
        lan,
      });
      onTestFinished(() => engine.close());
      const owner = createEngineClient({
        credential: SECRET,
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => owner.stop());
      void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
      await until(owner.store, (state) => state.connection.lan);
      return { engine, owner };
    };
    const page = () => true;
    const before = await start();
    const first = await phoneWifiCode(before.owner, page);
    before.owner.stop();
    await before.engine.close();
    rmSync(join(home, "lan", "key.pem"));

    const { owner } = await start();
    expect(owner.state.connection.lan).toMatchObject({
      on: true,
      listening: false,
      reason: "no-certificate",
    });
    const phone = phoneWifiHost(owner);
    onTestFinished(() => phone.stop());
    const ask = (type: "phoneWifiCode" | "engineKeyRenew") =>
      answerPhoneWifiCommand({ type }, phone, page);
    expect(await ask("phoneWifiCode")).toEqual({ kind: "no-key", why: "gone" });
    expect(await ask("engineKeyRenew")).toEqual({ kind: "made" });
    await until(owner.store, (state) => state.connection.lan?.listening);
    const next = await ask("phoneWifiCode");
    const keyOf = (answer: unknown) => parseEngineLink((answer as { link: string }).link)!.key;
    expect(keyOf(next)).toMatch(PIN_PATTERN);
    expect(keyOf(next)).not.toBe(keyOf(first));
  });
});

describe("the phone that joined, on this Mac's own engine as the app runs it", () => {
  it("is the code's id and the phone's name once its code is redeemed, and turns no other code's sheet", async () => {
    const runtime = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.0",
      engine: { home: join(tempDir("phone-joined-"), "home"), agents: new Map(), env: {} },
    });
    onTestFinished(() => runtime.stop());
    const owner = runtime.client as unknown as OwnerCalls;
    // The engine's loopback address, where the client dialled it.
    const port = new URL(runtime.client.state.connection.gatewayUrl!).port;
    /** A phone that redeems `code` on this engine's loopback. */
    const redeem = (code: string, name: string) => {
      const phone = createEngineClient({
        pair: { code, name },
        onPaired() {},
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => phone.stop());
      void phone.connect({ url: `ws://127.0.0.1:${port}/ws` });
    };
    type Made = { code: string; codeId: string };
    const first = (await owner.call("device.code.create", {})) as Made;
    expect(runtime.client.state.connection.joined).toBeUndefined();
    redeem(first.code, "iPhone");
    const joined = await until(runtime.client.store, (state) => state.connection.joined);
    expect(joined).toEqual({ codeId: first.codeId, deviceId: expect.any(String), name: "iPhone" });
    expect(JSON.stringify(runtime.client.state)).not.toContain(first.code);

    // A second code redeemed: its notice is the latest, and the first code's sheet doesn't turn to it.
    const second = (await owner.call("device.code.create", {})) as Made;
    redeem(second.code, "iPad");
    const next = await until(
      runtime.client.store,
      (state) => state.connection.joined?.codeId === second.codeId && state.connection.joined,
    );
    expect(next.name).toBe("iPad");
    // The sheet turns only for the codeId it shows (`joinedWith`, tested with the screens): the
    // latest notice is the second code's, so the first code's sheet stays on its code.
    expect(next.codeId).not.toBe(first.codeId);
    expect(next.deviceId).not.toBe(joined.deviceId);
  });
});
