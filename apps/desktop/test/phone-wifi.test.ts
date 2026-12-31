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
  NotAvailable,
  OutcomeUnknownError,
  parseEngineLink,
  PIN_PATTERN,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { createHash, createPublicKey } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { freePort, heldAfter } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  addressHost,
  backgroundTailscaleLook,
  phoneWifiCode,
  phoneWifiHost,
  type OwnerCalls,
  type OwnerEngine,
  type ShownView,
} from "../src/host/phone-wifi.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import {
  answerPhoneWifiCommand,
  openTailscaleCertificates,
  openTailscaleApp,
  tailscaleApp,
} from "../src/main/phone-wifi-commands.ts";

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

  it("#3617: says that a phone will wait to be marked, only where the engine does", async () => {
    for (const waits of [true, undefined, "yes"]) {
      const { engine } = engineOf({
        "lan.on": listening,
        "device.code.create": () => ({ ...made(), waitsForMark: waits }),
      });
      const answer = await answerPhoneWifiCommand({ type: "phoneWifiCode" }, engine, () => true);
      expect(answer.kind).toBe("made");
      expect("waitsForMark" in answer).toBe(waits === true);
    }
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

const ENGINE_ID = "engine-1";
const TAILNET = "desk-pc.pictures-only.ts.net";
const tunnelMade = (host = TAILNET) => ({
  code: "MADEUPCODEABCDEFGHIJ",
  host,
  expiresAt: 3_000,
  codeId: "code-tailscale",
});

/** The active machine can change without disconnecting this computer's client. */
function shownOf() {
  let local = true;
  const listeners = new Set<() => void>();
  const view: ShownView = {
    isLocal: () => local,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const show = (machine: "this" | "other") => {
    local = machine === "this";
    for (const listener of listeners) listener();
  };
  return { view, show, listeners };
}

/**
 * An engine with a tunnel, connected as its owner, answering each call as `answers` says; its
 * connection can be changed from the test, as a reconnect or another engine would change it.
 */
function tailscaleEngineOf(answers: Record<string, () => unknown>) {
  const { engine: _host, calls, paired, listeners } = engineOf({});
  const state = {
    connection: {
      status: "connected",
      engine: true,
      gatewayId: ENGINE_ID,
      target: 3,
      hello: 7,
      scopes: ["read", "operate", "manage", "owner"],
      tunnel: { looking: false, working: false, available: true, on: false },
    } as unknown as ClawtrateState["connection"],
  };
  const owner: OwnerEngine = {
    state,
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
  const window = shownOf();
  const engine = phoneWifiHost(owner, window.view);
  onTestFinished(() => engine.stop());
  const connection = (change: Record<string, unknown>) => {
    state.connection = { ...state.connection, ...change } as ClawtrateState["connection"];
  };
  return { engine, calls, paired, connection, window, state, owner };
}

const tailscaleCode = { type: "phoneTailscaleCode", engineId: ENGINE_ID } as const;
const tailscaleOffCommand = { type: "phoneTailscaleOff", engineId: ENGINE_ID } as const;

describe("#2112: With Tailscale, on the desktop host", () => {
  it("turns the engine's entry on, then makes a code for the host the engine saw it serve, and keeps its id", async () => {
    const { engine, calls, paired } = tailscaleEngineOf({
      "tunnel.on": () => ({ result: "on", host: TAILNET }),
      "device.code.create": () => tunnelMade(),
      "device.revoke": () => null,
    });
    const page = () => true;
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, page)).toEqual({
      kind: "made",
      link: `clawtrate://pair?host=${TAILNET}&code=MADEUPCODEABCDEFGHIJ`,
      expiresAtMs: 3_000,
      codeId: "code-tailscale",
    });
    // The entry first; the code only for the host the engine answered, never one of its own choice.
    expect(calls).toEqual([
      ["tunnel.on", {}],
      ["device.code.create", { host: TAILNET }],
    ]);
    // The phone that joined with it is the sheet's to remove.
    paired("code-tailscale", "device-tailscale");
    expect(
      await answerPhoneWifiCommand(
        { type: "phoneRemove", deviceId: "device-tailscale" },
        engine,
        page,
      ),
    ).toEqual({ kind: "removed" });
  });

  it.each([
    ...([
      "not-found",
      "not-signed-in",
      "not-running",
      "no-https",
      "version",
      "not-supported",
    ] as const),
    ...(["no-port", "pending", "slow", "failed"] as const),
  ])("says %s as the engine's tunnel says it, and makes no code", async (reason) => {
    const { engine, calls } = tailscaleEngineOf({
      "tunnel.on": () => ({ result: "failed", reason }),
      "device.code.create": () => tunnelMade(),
    });
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => true)).toEqual({
      kind: "failed",
      reason,
    });
    expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on"]);
  });

  it("never guesses a reason: one it doesn't know, a refusal, an engine before the tunnel and a lost answer", async () => {
    const answers: [() => unknown, string][] = [
      [() => ({ result: "failed", reason: "permission-denied" }), "failed"],
      [() => ({ result: "on" }), "failed"],
      [() => null, "failed"],
      [refuse("This engine does not set up a tunnel."), "refused"],
      [
        () => {
          throw new NotAvailable();
        },
        "refused",
      ],
      [
        () => {
          throw new OutcomeUnknownError();
        },
        "failed",
      ],
    ];
    for (const [answer, reason] of answers) {
      const { engine, calls } = tailscaleEngineOf({
        "tunnel.on": answer,
        "device.code.create": () => tunnelMade(),
      });
      expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => true)).toEqual({
        kind: "failed",
        reason,
      });
      // Sent once, and never again by itself.
      expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on"]);
    }
  });

  it("gives no code for another host than the one the engine saw, nor one the engine refused", async () => {
    for (const code of [
      () => tunnelMade("other.example.ts.net"),
      refuse("Sharing was turned off."),
    ]) {
      const { engine } = tailscaleEngineOf({
        "tunnel.on": () => ({ result: "on", host: TAILNET }),
        "device.code.create": code,
      });
      expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => true)).toMatchObject({
        kind: "failed",
      });
    }
  });

  it.each([
    ["gone", KEY_GONE],
    ["unreadable", KEY_UNREADABLE],
  ] as const)(
    "says a missing key as a kind, as for the same Wi-Fi, once the entry is on: %s",
    async (why, words) => {
      const { engine, calls } = tailscaleEngineOf({
        "tunnel.on": () => ({ result: "on", host: TAILNET }),
        "device.code.create": refuse(words),
      });
      expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => true)).toEqual({
        kind: "no-key",
        why,
      });
      // Nothing more: no key is made, the entry stays, and nothing is asked again by itself.
      expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on", "device.code.create"]);
    },
  );

  it.each<[string, Record<string, unknown>]>([
    ["another engine", { gatewayId: "engine-2" }],
    ["a connection not up", { status: "reconnecting" }],
    ["a connection without the owner's grant", { scopes: ["read", "operate", "manage"] }],
    ["an engine without a tunnel", { tunnel: undefined }],
    ["a gateway", { engine: false }],
  ])("asks nothing of %s", async (_name, change) => {
    const { engine, calls, connection } = tailscaleEngineOf({
      "tunnel.on": () => ({ result: "on", host: TAILNET }),
      "tunnel.off": () => ({ result: "off", removed: true }),
    });
    connection(change);
    for (const command of [tailscaleCode, tailscaleOffCommand])
      expect(await answerPhoneWifiCommand(command, engine, () => true)).toEqual({
        kind: "failed",
        reason: "refused",
      });
    expect(calls).toEqual([]);
  });

  it("makes no code once the engine changed or the page went while the entry was turned on", async () => {
    for (const change of ["engine", "page"] as const) {
      let here = true;
      const { engine, calls, connection } = tailscaleEngineOf({
        "tunnel.on": () => {
          if (change === "engine") connection({ gatewayId: "engine-2" });
          else here = false;
          return { result: "on", host: TAILNET };
        },
        "device.code.create": () => tunnelMade(),
      });
      expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => here)).toEqual({
        kind: "failed",
        reason: "refused",
      });
      expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on"]);
    }
    const { engine, calls } = tailscaleEngineOf({});
    expect(await answerPhoneWifiCommand(tailscaleCode, null, () => true)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, () => false)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toEqual([]);
  });

  it("asks one at a time: a second press while the first is under way is busy and sends nothing", async () => {
    let finish: (value: unknown) => void = () => {};
    const { engine, calls } = tailscaleEngineOf({
      "tunnel.on": () => new Promise((resolve) => (finish = resolve)),
      "device.code.create": () => tunnelMade(),
      "tunnel.off": () => ({ result: "off", removed: true }),
    });
    const page = () => true;
    const first = answerPhoneWifiCommand(tailscaleCode, engine, page);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, page)).toEqual({
      kind: "failed",
      reason: "busy",
    });
    expect(await answerPhoneWifiCommand(tailscaleOffCommand, engine, page)).toEqual({
      kind: "failed",
      reason: "busy",
    });
    finish({ result: "on", host: TAILNET });
    expect(await first).toMatchObject({ kind: "made" });
    expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on", "device.code.create"]);
    // Once it ended, the next is asked.
    expect(await answerPhoneWifiCommand(tailscaleOffCommand, engine, page)).toEqual({
      kind: "off",
    });
  });

  for (const step of ["tunnel.on", "device.code.create"] as const) {
    it.each([
      "switch away",
      "switch away and back",
      "reconnect",
      "change target",
      "turn off sharing",
    ])(
      `when we %s while waiting for ${step}, no code is returned or requested again`,
      async (change) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const callsBefore =
          step === "tunnel.on" ? ["tunnel.on"] : ["tunnel.on", "device.code.create"];
        const { engine, calls, paired, connection, window } = tailscaleEngineOf({
          "tunnel.on": async () => {
            if (step === "tunnel.on") await promise;
            return { result: "on", host: TAILNET };
          },
          "device.code.create": async () => {
            if (step === "device.code.create") await promise;
            return tunnelMade();
          },
          "sharing.off": () => null,
          "device.revoke": () => null,
        });
        const page = () => true;
        const asked = answerPhoneWifiCommand(tailscaleCode, engine, page);
        await vi.waitFor(() => expect(calls.at(-1)?.[0]).toBe(step));
        if (change.startsWith("switch")) window.show("other");
        if (change === "switch away and back") window.show("this");
        if (change === "reconnect") connection({ hello: 8 });
        if (change === "change target") connection({ target: 4 });
        if (change === "turn off sharing") {
          expect(await engine.sharingOff(page)).toEqual({ kind: "off" });
          callsBefore.push("sharing.off");
        }
        resolve();
        expect(await asked).toEqual({ kind: "failed", reason: "refused" });
        // No new code or route change. A late code's id never permits a removal.
        paired("code-tailscale", "device-tailscale");
        expect(await engine.remove("device-tailscale", page)).toEqual({ kind: "failed" });
        expect(calls.map(([kind]) => kind)).toEqual(callsBefore);
        if (change === "switch away") window.show("this");
        expect(await engine.tailscaleCode(ENGINE_ID, page)).toMatchObject({ kind: "made" });
      },
    );
  }

  it("refuses a code and Turn off on another machine, and stops following the view on close", async () => {
    const { engine, window, calls } = tailscaleEngineOf({});
    window.show("other");
    for (const command of [tailscaleCode, tailscaleOffCommand])
      expect(await answerPhoneWifiCommand(command, engine, () => true)).toEqual({
        kind: "failed",
        reason: "refused",
      });
    expect(calls).toEqual([]);
    expect(window.listeners.size).toBe(1);
    engine.stop();
    expect(window.listeners.size).toBe(0);
  });

  it("asks nothing for a code while sharing is going off, and asks again once it has", async () => {
    const off = Promise.withResolvers<null>();
    const { engine, calls } = tailscaleEngineOf({
      "tunnel.on": () => ({ result: "on", host: TAILNET }),
      "device.code.create": () => tunnelMade(),
      "sharing.off": () => off.promise,
    });
    const page = () => true;
    const going = answerPhoneWifiCommand({ type: "sharingOff" }, engine, page);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, page)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls.map(([kind]) => kind)).toEqual(["sharing.off"]);
    off.resolve(null);
    expect(await going).toEqual({ kind: "off" });
    expect(await answerPhoneWifiCommand(tailscaleCode, engine, page)).toMatchObject({
      kind: "made",
    });
  });

  it.each<[string, unknown, unknown]>([
    ["removed", { result: "off", removed: true }, { kind: "off" }],
    ["none was there", { result: "off", removed: false, entry: "none" }, { kind: "off" }],
    ["already gone", { result: "off", removed: false, entry: "gone" }, { kind: "off" }],
    [
      "changed since",
      { result: "off", removed: false, entry: "changed" },
      { kind: "left", entry: "changed" },
    ],
    [
      "not the engine's",
      { result: "off", removed: false, entry: "not-ours", command: "tailscale serve off" },
      { kind: "left", entry: "not-ours" },
    ],
    [
      "Tailscale not running",
      { result: "failed", reason: "not-running" },
      { kind: "failed", reason: "not-running" },
    ],
    ["slow", { result: "failed", reason: "slow" }, { kind: "failed", reason: "slow" }],
    [
      "a reason it doesn't know",
      { result: "failed", reason: "eperm" },
      { kind: "failed", reason: "failed" },
    ],
  ])("turns off only the engine's entry: %s", async (_name, off, answer) => {
    const { engine, calls } = tailscaleEngineOf({ "tunnel.off": () => off });
    expect(await answerPhoneWifiCommand(tailscaleOffCommand, engine, () => true)).toEqual(answer);
    // Never sharing turned off, nor a device removed.
    expect(calls).toEqual([["tunnel.off", {}]]);
  });

  it("#2112: Turn off is pending, never off, while Tailscale may still add the engine's entry", async () => {
    const { engine, calls } = tailscaleEngineOf({
      "tunnel.off": () => ({ result: "failed", reason: "pending" }),
    });
    expect(await answerPhoneWifiCommand(tailscaleOffCommand, engine, () => true)).toEqual({
      kind: "pending",
    });
    expect(calls).toEqual([["tunnel.off", {}]]);
  });

  it("#2112: a code that arrives while the app quits is not given, nor its phone kept for Remove", async () => {
    const code = Promise.withResolvers<unknown>();
    const { engine, calls, paired } = tailscaleEngineOf({
      "tunnel.on": () => ({ result: "on", host: TAILNET }),
      "device.code.create": () => code.promise,
      "device.revoke": () => null,
    });
    const asked = engine.tailscaleCode(ENGINE_ID, () => true);
    await vi.waitFor(() => expect(calls.at(-1)?.[0]).toBe("device.code.create"));
    engine.stop();
    code.resolve(tunnelMade());
    expect(await asked).toEqual({ kind: "failed", reason: "refused" });
    paired("code-tailscale", "device-tailscale");
    expect(await engine.remove("device-tailscale", () => true)).toEqual({ kind: "failed" });
    expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on", "device.code.create"]);
  });
});

describe("#2112: a new phone code on this computer", () => {
  const page = () => true;
  const address = "https://desk.example.net";
  const typed = { ...tunnelMade("desk.example.net"), codeId: "typed" };
  const on = { result: "on", host: TAILNET };

  it.each(["tunnel.on", "lan.on"])(
    "a typed address on a reopened sheet replaces the request waiting for %s",
    async (step) => {
      const route = Promise.withResolvers<unknown>();
      const { engine, calls, paired } = tailscaleEngineOf({
        [step]: () => route.promise,
        "device.code.create": () => typed,
        "device.revoke": () => null,
      });
      const pending = step === "lan.on" ? engine.code(page) : engine.tailscaleCode(ENGINE_ID, page);
      expect(await engine.addressCode(address, page)).toMatchObject({
        kind: "made",
        codeId: "typed",
      });
      route.resolve(step === "lan.on" ? listening() : on);
      expect((await pending).kind).toBe("failed");
      expect(calls).toEqual([
        [step, {}],
        ["device.code.create", { host: typed.host }],
      ]);
      paired("typed", "phone");
      expect(await engine.remove("phone", page)).toEqual({ kind: "removed" });
    },
  );

  const addressCode = { type: "phoneAddressCode", address } as const;
  it.each([
    { first: tailscaleCode, next: addressCode, old: tunnelMade(), fresh: typed },
    { first: addressCode, next: tailscaleCode, old: typed, fresh: tunnelMade() },
  ])(
    "a late answer to $first.type never replaces the next code or permits removal",
    async ({ first, next, old, fresh }) => {
      const late = Promise.withResolvers<unknown>();
      const { engine, calls, paired } = tailscaleEngineOf({
        "tunnel.on": () => on,
        "device.code.create": vi.fn().mockReturnValueOnce(late.promise).mockReturnValue(fresh),
        "device.revoke": () => null,
      });
      const pending = answerPhoneWifiCommand(first, engine, page);
      await vi.waitFor(() => expect(calls.at(-1)?.[0]).toBe("device.code.create"));
      expect(await answerPhoneWifiCommand(next, engine, page)).toMatchObject({
        kind: "made",
        codeId: fresh.codeId,
      });
      late.resolve(old);
      expect((await pending).kind).toBe("failed");
      paired(old.codeId, "old");
      expect(await engine.remove("old", page)).toEqual({ kind: "failed" });
      expect(
        calls.filter(([kind]) => kind === "device.code.create").map(([, args]) => args),
      ).toEqual([{ host: old.host }, { host: fresh.host }]);
      paired(fresh.codeId, "new");
      expect(await engine.remove("new", page)).toEqual({ kind: "removed" });
    },
  );

  for (const [method, step] of [
    ["Wi-Fi", "lan.on"],
    ["Wi-Fi", "device.code.create"],
    ["typed address", "device.code.create"],
  ] as const) {
    it.each([
      "switch away and back",
      "change target",
      "reconnect",
      "lose ownership",
      "change engine",
      "close the page",
      "turn off sharing",
    ])(`discards the ${method} request if we %s during ${step}`, async (change) => {
      const hold = Promise.withResolvers<void>();
      const code = method === "Wi-Fi" ? made() : typed;
      const { engine, calls, window, connection, paired } = tailscaleEngineOf({
        "lan.on": async () => {
          if (step === "lan.on") await hold.promise;
          return listening();
        },
        "device.code.create": async () => {
          await hold.promise;
          return code;
        },
        "sharing.off": () => null,
        "device.revoke": () => null,
      });
      let open = true;
      const caller = () => open;
      const pending =
        method === "Wi-Fi" ? engine.code(caller) : engine.addressCode(address, caller);
      await vi.waitFor(() => expect(calls.at(-1)?.[0]).toBe(step));
      if (change === "switch away and back") {
        window.show("other");
        window.show("this");
      }
      if (change === "change target") connection({ target: 4 });
      if (change === "reconnect") connection({ hello: 8 });
      if (change === "change engine") connection({ gatewayId: "engine-2" });
      if (change === "lose ownership") connection({ scopes: ["read"] });
      if (change === "close the page") open = false;
      if (change === "turn off sharing") await engine.sharingOff(page);
      hold.resolve();
      expect(await pending).toEqual({ kind: "failed" });
      paired(code.codeId, "phone");
      expect(await engine.remove("phone", page)).toEqual({ kind: "failed" });
      expect(calls.filter(([kind]) => kind === "device.code.create")).toHaveLength(
        step === "lan.on" ? 0 : 1,
      );
    });
  }

  it("asks only on this computer, including when it offers Wi-Fi without a tunnel", async () => {
    const { engine, calls, connection, window } = tailscaleEngineOf({
      "lan.on": listening,
      "device.code.create": vi.fn().mockReturnValueOnce(made()).mockReturnValue(typed),
    });
    connection({ tunnel: undefined });
    window.show("other");
    expect(await engine.code(page)).toEqual({ kind: "failed" });
    expect(await engine.addressCode(address, page)).toEqual({ kind: "failed" });
    expect(calls).toEqual([]);
    window.show("this");
    expect(await engine.code(page)).toMatchObject({ kind: "made" });
    expect(await engine.addressCode(address, page)).toMatchObject({ kind: "made" });
    expect(calls).toEqual([
      ["lan.on", {}],
      ["device.code.create", { lan: true }],
      ["device.code.create", { host: typed.host }],
    ]);
  });

  it.each(["off", "failed"])(
    "sharing shutdown blocks every method and lets a fresh request through after %s",
    async (result) => {
      const code = Promise.withResolvers<unknown>();
      const off = Promise.withResolvers<void>();
      const { engine, calls, paired } = tailscaleEngineOf({
        "device.code.create": () => code.promise,
        "sharing.off": () => off.promise,
        "device.revoke": () => null,
      });
      const pending = engine.addressCode(address, page);
      const stopping = engine.sharingOff(page);
      code.resolve(typed);
      expect(await pending).toEqual({ kind: "failed" });
      paired(typed.codeId, "phone");
      expect(await engine.remove("phone", page)).toEqual({ kind: "failed" });
      expect(await engine.code(page)).toEqual({ kind: "failed" });
      expect(await engine.addressCode(address, page)).toEqual({ kind: "failed" });
      expect(await engine.tailscaleCode(ENGINE_ID, page)).toEqual({
        kind: "failed",
        reason: "refused",
      });
      expect(calls.map(([kind]) => kind)).toEqual(["device.code.create", "sharing.off"]);
      if (result === "off") off.resolve();
      else off.reject(new Error());
      expect(await stopping).toEqual({ kind: result });
      expect(await engine.addressCode(address, page)).toMatchObject({ kind: "made" });
      expect(calls).toHaveLength(3);
    },
  );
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

/** Starts an engine on one home, its local network on loopback alone, with its owner's client. */
async function keyedEngine() {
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
  return { home, start };
}

describe("#4551: on a real engine that lost its key", () => {
  it("#4551: the Wi-Fi stays off until the person makes a new key, and then listens and makes codes by itself", async () => {
    const { home, start } = await keyedEngine();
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

const tailscaleLookCommand = { type: "phoneTailscaleLook", engineId: ENGINE_ID } as const;

describe("#5138: a screen's look at Tailscale, on the desktop host", () => {
  it("#5138: makes the engine look, once, and says only whether it could read Tailscale", async () => {
    const answers: [() => unknown, unknown][] = [
      [() => ({ tunnel: { looking: false, available: true, on: false } }), { kind: "looked" }],
      [() => ({ tunnel: { available: true, on: true, ours: false } }), { kind: "looked" }],
      // What it found is in the state; a reason the look gave is something it knows.
      [
        () => ({ tunnel: { available: false, reason: "not-running", on: false } }),
        { kind: "looked" },
      ],
      [() => ({ tunnel: { on: true, available: true } }), { kind: "looked" }],
      // Tailscale couldn't be read, or nothing came: nothing is known of the entry.
      [
        () => ({ tunnel: { available: false, reason: "failed", on: false } }),
        { kind: "failed", reason: "failed" },
      ],
      [() => null, { kind: "failed", reason: "failed" }],
      [() => ({ tunnel: {} }), { kind: "failed", reason: "failed" }],
      [
        () => {
          throw new OutcomeUnknownError();
        },
        { kind: "failed", reason: "failed" },
      ],
      // An engine that refuses it or doesn't know it.
      [refuse("This engine does not set up a tunnel."), { kind: "failed", reason: "refused" }],
      [
        () => {
          throw new NotAvailable();
        },
        { kind: "failed", reason: "refused" },
      ],
    ];
    for (const [answer, said] of answers) {
      const { engine, calls } = tailscaleEngineOf({ "tunnel.look": answer });
      expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, () => true)).toEqual(said);
      expect(calls).toEqual([["tunnel.look", {}]]);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["another engine", { gatewayId: "engine-2" }],
    ["a connection not up", { status: "reconnecting" }],
    ["a connection without the owner's grant", { scopes: ["read", "operate", "manage"] }],
    ["a person who can't manage the engine", { scopes: ["read", "operate"], canManage: false }],
    ["an engine without a tunnel", { tunnel: undefined }],
    ["a gateway", { engine: false }],
  ])("#5138: makes nothing look for %s", async (_name, change) => {
    const { engine, calls, connection } = tailscaleEngineOf({
      "tunnel.look": () => ({ tunnel: { available: true, on: true } }),
    });
    connection(change);
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, () => true)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toEqual([]);
  });

  it("#5138: makes nothing look from a window that shows another machine", async () => {
    const { engine, calls, window } = tailscaleEngineOf({
      "tunnel.look": () => ({ tunnel: { available: true, on: true } }),
    });
    window.show("other");
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, () => true)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toEqual([]);
    // Back on this computer, it looks.
    window.show("this");
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, () => true)).toEqual({
      kind: "looked",
    });
    expect(calls).toEqual([["tunnel.look", {}]]);
  });

  it("#5138: looks beside a Turn on under way, and turns nothing on or off itself", async () => {
    let finish: (value: unknown) => void = () => {};
    const { engine, calls } = tailscaleEngineOf({
      "tunnel.on": () => new Promise((resolve) => (finish = resolve)),
      "device.code.create": () => tunnelMade(),
      "tunnel.look": () => ({ tunnel: { available: true, on: false } }),
    });
    const page = () => true;
    const turning = answerPhoneWifiCommand(tailscaleCode, engine, page);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, page)).toEqual({
      kind: "looked",
    });
    finish({ result: "on", host: TAILNET });
    expect(await turning).toMatchObject({ kind: "made" });
    expect(calls.map(([kind]) => kind)).toEqual(["tunnel.on", "tunnel.look", "device.code.create"]);
    // A host without this computer's engine, or a page that went, refuses it.
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, null, page)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(await answerPhoneWifiCommand(tailscaleLookCommand, engine, () => false)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toHaveLength(3);
  });
});

describe("#5995: on a real engine that couldn't read its key", () => {
  it("#5995: Try again that finds another program on the port leaves that reason in the app's state, and the Wi-Fi is on once the port is free", async () => {
    const { home, start } = await keyedEngine();
    const page = () => true;
    const { port, free } = await heldAfter(async () => {
      const { owner, engine } = await start();
      const code = (await phoneWifiCode(owner, page)) as { link: string };
      owner.stop();
      await engine.close();
      return { port: Number(parseEngineLink(code.link)!.host.split(":")[1]) };
    });
    const path = join(home, "lan", "key.pem");
    const key = readFileSync(path);
    writeFileSync(path, "not a key");
    const { owner } = await start();
    const lan = { on: true, listening: false, port };
    expect(owner.state.connection.lan).toEqual({ ...lan, reason: "key-unreadable" });
    const phone = phoneWifiHost(owner);
    onTestFinished(() => phone.stop());
    const again = () => answerPhoneWifiCommand({ type: "phoneWifiOn" }, phone, page);
    expect(await again()).toEqual({ kind: "no-key", why: "unreadable" });
    writeFileSync(path, key);
    expect(await again()).toEqual({ kind: "port-taken", port });
    await until(owner.store, (state) => state.connection.lan?.reason === "port-taken");
    expect(owner.state.connection.lan).toEqual({ ...lan, reason: "port-taken" });
    await free();
    expect(await again()).toEqual({ kind: "on" });
    await until(owner.store, (state) => state.connection.lan?.listening);
    expect(owner.state.connection.lan).toEqual({ on: true, listening: true, port });
    expect(readFileSync(path)).toEqual(key);
  });
});

it("#8540: only the app can open Tailscale’s certificate page and a failed launch is reported", async () => {
  const open = vi.fn(async (_url: string) => {});
  expect(await openTailscaleCertificates(false, open)).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(await openTailscaleCertificates(true, open)).toBe(true);
  expect(open.mock.calls).toEqual([["https://login.tailscale.com/admin/dns"]]);
  open.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await openTailscaleCertificates(true, open)).toBe(false);
});

it("#8792: only the app opens the installed Tailscale client and a failed launch is reported", async () => {
  const open = vi.fn(async (_path: string) => "");
  const installed = () => tailscaleApp("darwin", {});
  expect(await openTailscaleApp(false, open, installed)).toBe(false);
  expect(await openTailscaleApp(true, open, () => undefined)).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(await openTailscaleApp(true, open, installed)).toBe(true);
  expect(open.mock.calls).toEqual([["/Applications/Tailscale.app"]]);
  open.mockResolvedValueOnce("Missing");
  expect(await openTailscaleApp(true, open, installed)).toBe(false);
  const inspect = (path: string) => ({
    isDirectory: () => !path.endsWith(".exe"),
    isFile: () => path.endsWith(".exe"),
    isSymbolicLink: () => false,
  });
  const env = { ProgramFiles: "C:\\Program Files" };
  expect(tailscaleApp("win32", env, inspect)).toBe(
    "C:\\Program Files\\Tailscale\\tailscale-ipn.exe",
  );
  expect(tailscaleApp("win32", { ProgramFiles: "." }, inspect)).toBeUndefined();
  expect(
    tailscaleApp("win32", env, (path) => ({ ...inspect(path), isSymbolicLink: () => true })),
  ).toBeUndefined();
});

it("#8792: a background session can only read availability on this computer while it is shown", async () => {
  const { state, owner, connection, calls } = tailscaleEngineOf({
    "tunnel.look": () => ({ tunnel: { available: true, on: false, host: "private.example" } }),
  });
  connection({ scopes: ["read"] });
  const device = { state, call: owner.call };
  const refused = { kind: "failed", reason: "refused" };
  expect(await backgroundTailscaleLook(device, ENGINE_ID, "other")).toEqual(refused);
  expect(await backgroundTailscaleLook(device, "other", "other")).toEqual(refused);
  expect(calls).toEqual([]);
  expect(await backgroundTailscaleLook(device, ENGINE_ID, ENGINE_ID)).toEqual({
    kind: "looked",
    available: true,
  });
  expect(calls).toEqual([["tunnel.look", {}]]);
});
