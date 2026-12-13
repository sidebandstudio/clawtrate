// Connect a phone (F-506, docs/design/setup.md §12): a limited code made by the gateway after the
// host's dialog, what it leads to, what became of it, and that it is never kept.

import { describe, expect, it } from "vitest";
import { createBridgeSession, parseBridgeCommand, type BridgePolicy } from "../src/bridge.ts";
import { ClawtrateClient } from "../src/client.ts";
import { randomId, toBase64, utf8Bytes } from "../src/index.ts";
import {
  isLoopbackOnlyRefusal,
  PHONE_CODE_HOLDING,
  phoneCodeAddress,
  phoneCodeConfirmation,
  phoneCodeOf,
  phoneCodeUseOf,
  type PhoneCodeAnswer,
} from "../src/phone-code.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { MAX_PHONE_CODE_CHARS, MAX_PHONE_CODE_NAME_CHARS } from "../src/state-bounds.ts";
import type { PhoneStamp } from "../src/types.ts";
import { FAST, identifiedGateway, URL_A } from "./client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

const NOW = 1_800_000_000_000;
const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/**
 * A code made here for each test, of random made-up values, in the shape the phone's parser takes;
 * it belongs to no gateway. It is never a matcher's argument: checks compare it as a boolean.
 */
function madeUpCode(url = "wss://gateway.example", expiresAtMs = NOW + 600_000): string {
  const bootstrapToken = base64url(utf8Bytes(randomId().replace(/-/g, "")));
  return base64url(utf8Bytes(JSON.stringify({ url, bootstrapToken, expiresAtMs })));
}
const answer = (extra: Record<string, unknown> = {}, now = NOW) => ({
  setupId: "setup-1",
  setupCode: madeUpCode(
    typeof extra.gatewayUrl === "string" ? extra.gatewayUrl : "wss://gateway.example",
    now + 600_000,
  ),
  access: "limited",
  expiresAtMs: now + 600_000,
  gatewayUrl: "wss://gateway.example",
  auth: "token",
  urlSource: "gateway.publicOrigin",
  ...extra,
});

describe("F-506: the gateway's answer, as a code to show", () => {
  it("a limited code with an encrypted address is shown, and its QR carries the code and its ceiling", () => {
    const given = answer();
    const made = phoneCodeOf(given, NOW);
    if (made.kind !== "made") throw new Error(`not made: ${made.kind}`);
    // Named fields that are not secret; the code itself only as a computed boolean.
    expect(made.code.setupId).toBe("setup-1");
    expect(made.code.expiresAtMs).toBe(NOW + 600_000);
    expect(made.code.address).toEqual({ kind: "encrypted", host: "gateway.example" });
    expect(made.code.text === given.setupCode).toBe(true);
    expect(made.code.qr === JSON.stringify({ setupCode: given.setupCode, access: "limited" })).toBe(
      true,
    );
  });

  it("names a Tailscale name and an encrypted address apart; anything else is no address", () => {
    expect(phoneCodeAddress("wss://box.tailnet.example", "gateway.tailscale.mode=serve")).toEqual({
      kind: "tailscale",
      host: "box.tailnet.example",
    });
    expect(phoneCodeAddress("wss://box.tailnet.example", "gateway.publicOrigin")).toEqual({
      kind: "encrypted",
      host: "box.tailnet.example",
    });
    expect(phoneCodeAddress("wss://gateway.example/ws")).toEqual({
      kind: "encrypted",
      host: "gateway.example",
    });
    expect(phoneCodeAddress("ws://studio.local:18789")).toBe(null);
  });

  it("a code for this computer's own loopback address is not shown", () => {
    for (const url of ["ws://127.0.0.1:18789", "ws://localhost:18789", "ws://[::1]:18789"])
      expect(phoneCodeOf(answer({ gatewayUrl: url }), NOW).kind).toBe("loopback");
  });

  it("a code Clawtrate's own phone would refuse is never shown: the answer names the address kind", () => {
    // A plain local address, and an address that isn't valid: the phone refuses both.
    for (const gatewayUrl of ["ws://studio.local:18789", "ws://phone.local", "not a url"])
      expect(phoneCodeOf(answer({ gatewayUrl }), NOW).kind).toBe("unusable-address");
    // The address the gateway names is encrypted, but the code itself leads somewhere plain.
    expect(
      phoneCodeOf(answer({ setupCode: madeUpCode("ws://studio.local:18789") }), NOW).kind,
    ).toBe("unusable-address");
    // A code the phone can't read at all is no code.
    expect(phoneCodeOf(answer({ setupCode: "not-a-setup-code" }), NOW).kind).toBe("refused");
  });

  it("a code that isn't limited is never shown", () => {
    for (const access of ["full", "node", undefined, "LIMITED"])
      expect(phoneCodeOf(answer({ access }), NOW).kind).toBe("refused");
  });

  it("a code that has expired, says no expiry, or lives longer than OpenClaw's codes is not shown", () => {
    for (const expiresAtMs of [NOW, NOW - 1, undefined, Number.NaN, NOW + 12 * 60_000])
      expect(phoneCodeOf(answer({ expiresAtMs }), NOW).kind).toBe("refused");
  });

  it("an answer without a code, or a code with other characters, is not shown", () => {
    for (const setupCode of [undefined, "", "has space", "x".repeat(MAX_PHONE_CODE_CHARS + 1), 42])
      expect(phoneCodeOf(answer({ setupCode }), NOW).kind).toBe("refused");
    expect(phoneCodeOf(answer({ setupId: undefined }), NOW).kind).toBe("refused");
    expect(phoneCodeOf(null, NOW).kind).toBe("refused");
  });

  it("knows the loopback refusal on 2026.11.12 (typed) and on 2026.10.6 (words alone)", () => {
    expect(
      isLoopbackOnlyRefusal({
        message: "anything",
        details: { code: "DEVICE_PAIR_GATEWAY_LOOPBACK_ONLY" },
      }),
    ).toBe(true);
    expect(
      isLoopbackOnlyRefusal(
        new Error("Gateway is only bound to loopback. Set gateway.publicOrigin to …"),
      ),
    ).toBe(true);
    expect(isLoopbackOnlyRefusal(new Error("missing scope: operator.admin"))).toBe(false);
    expect(isLoopbackOnlyRefusal(null)).toBe(false);
  });
});

describe("F-506: what became of a code", () => {
  it("is unused until the gateway reports a device it let in", () => {
    expect(phoneCodeUseOf({}, "setup-1")).toEqual({ used: false });
    expect(phoneCodeUseOf(null, "setup-1")).toEqual({ used: false });
    expect(phoneCodeUseOf({ completion: { setupId: "setup-1" } }, "setup-1")).toEqual({
      used: false,
    });
  });

  it("an answer is taken only when it names this very code and a limited one", () => {
    const of = (fields: Record<string, unknown>) =>
      phoneCodeUseOf(
        { completion: { setupId: "setup-1", deviceId: "dev-1", access: "limited", ...fields } },
        "setup-1",
      ).used;
    expect(of({})).toBe(true);
    expect(of({ setupId: "setup-2" })).toBe(false);
    expect(of({ setupId: undefined })).toBe(false);
    expect(of({ access: "full" })).toBe(false);
    expect(of({ access: undefined })).toBe(false);
  });

  it("names the device that used it, as it reported itself, and whether delivery is certain", () => {
    expect(
      phoneCodeUseOf(
        {
          completion: {
            setupId: "s",
            deviceId: "dev-1",
            deviceName: "Pat's phone",
            access: "limited",
          },
        },
        "s",
      ),
    ).toEqual({ used: true, deviceId: "dev-1", name: "Pat's phone", uncertain: false });
    expect(
      phoneCodeUseOf(
        { deliveryUncertain: { setupId: "s", deviceId: "dev-2", access: "limited" } },
        "s",
      ),
    ).toEqual({
      used: true,
      deviceId: "dev-2",
      name: null,
      uncertain: true,
    });
  });

  it("a reported name loses control and format characters and is cut to its bound", () => {
    const use = phoneCodeUseOf(
      {
        completion: {
          setupId: "s",
          access: "limited",
          deviceId: "d",
          deviceName: `a\u0000b‮c\n${"y".repeat(100)}`,
        },
      },
      "s",
    );
    expect(use.used && use.name).toBe(`a bc ${"y".repeat(MAX_PHONE_CODE_NAME_CHARS - 6)}…`);
    expect(use.used && use.name!.length).toBe(MAX_PHONE_CODE_NAME_CHARS);
  });
});

describe("F-506: the words before a code is made", () => {
  it("the host's dialog names the gateway and says the whole of what a holder of the code gets", () => {
    expect(phoneCodeConfirmation("gateway.example")).toEqual({
      message: "Make a code to connect a phone to gateway.example?",
      detail:
        "Anyone who has this code in the next 10 minutes can connect as one of your devices without your approval, read your bots, tasks and conversations, send messages and stop runs, approve what a bot asks to run, answer its questions and read your voice settings with their keys. Show it only to your own phone.",
      confirm: "Make Code",
    });
    expect(PHONE_CODE_HOLDING).toBe(phoneCodeConfirmation("x").detail);
  });
});

describe("F-506: the screen says what the code itself says", () => {
  it("the address and expiry shown are the ones inside the code", () => {
    const made = phoneCodeOf(answer({ urlSource: "gateway.tailscale.mode=serve" }), NOW);
    expect(made.kind === "made" && made.code.address).toEqual({
      kind: "tailscale",
      host: "gateway.example",
    });
    expect(made.kind === "made" && made.code.expiresAtMs).toBe(NOW + 600_000);
  });

  it("a code that names another host than its answer is not shown", () => {
    const given = answer({ setupCode: madeUpCode("wss://other.example", NOW + 600_000) });
    expect(phoneCodeOf(given, NOW)).toEqual({ kind: "mismatch" });
  });

  it("a code that expires earlier, or later, than its answer says is not shown", () => {
    // Earlier inside the code than beside it.
    expect(phoneCodeOf(answer({ setupCode: madeUpCode(undefined, NOW + 60_000) }), NOW)).toEqual({
      kind: "mismatch",
    });
    // Later inside the code than beside it.
    expect(
      phoneCodeOf(
        answer({ setupCode: madeUpCode(undefined, NOW + 600_000), expiresAtMs: NOW + 300_000 }),
        NOW,
      ),
    ).toEqual({ kind: "mismatch" });
  });

  it("the answer's other addresses must be the code's", () => {
    expect(phoneCodeOf(answer({ gatewayUrls: ["wss://gateway.example"] }), NOW).kind).toBe("made");
    expect(phoneCodeOf(answer({ gatewayUrls: ["wss://second.example"] }), NOW)).toEqual({
      kind: "mismatch",
    });
  });
});

/** A marker made-up refusals carry: it must reach no answer, error or log line. */
const MARKER = "marker-of-the-gateway-words";
const refusing = () => {
  throw new GatewayError({ code: "INVALID_REQUEST", message: `echoed: ${MARKER}` });
};

async function adminClient(
  scopes: readonly string[] = ADMIN_SCOPES,
  clock: (() => number) | null = null,
) {
  const gateway = identifiedGateway();
  const logs: string[] = [];
  const storage = memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token: "device-token",
      grantedScopes: scopes,
      heldScopes: INTERACTIVE_SCOPES,
      adminHeld: scopes.includes("operator.admin"),
    }),
  });
  const host = {
    ...testHost(gateway, storage),
    log: (_l: string, line: string) => void logs.push(line),
    ...(clock ? { now: clock } : {}),
  };
  const client = new ClawtrateClient(host, FAST);
  const snapshots: string[] = [];
  client.store.subscribe((state) => snapshots.push(JSON.stringify(state)));
  await client.start();
  await until(() => client.state.connection.gatewayId !== null);
  const everything = () =>
    [...snapshots, ...logs, JSON.stringify([...storage.data.entries()])].join("\n");
  return { client, gateway, everything };
}

/** The connection a screen reads its stamp on: gateway, target and hello count. */
const stampOf = (client: ClawtrateClient): PhoneStamp => ({
  gatewayId: client.state.connection.gatewayId,
  target: client.state.connection.target,
  hello: client.state.connection.hello,
});

/** A page that is there for its first `checks` checks, then gone. */
const leavesAfter = (checks: number) => {
  let asked = 0;
  return () => ++asked <= checks;
};

/** A device the code `setup-1` let in by itself, as the gateway reports it. */
const usedBy = (deviceId: string) => () => ({
  completion: { setupId: "setup-1", deviceId, deviceName: "Spare", access: "limited" },
});

describe("F-506: the client asks the gateway, and keeps nothing", () => {
  it("asks for a limited code without a picture, and the code reaches no state, storage or log", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    const given = answer({}, Date.now());
    gateway.handlers["device.pair.setupCode"] = () => given;
    const made = await client.makePhoneCode(stampOf(client));
    expect(made.kind).toBe("made");
    expect(gateway.calls("device.pair.setupCode")).toEqual([
      { bootstrapProfile: "limited", includeQr: false },
    ]);
    expect(everything().includes(given.setupCode)).toBe(false);
    client.stop();
  });

  it("a loopback-only gateway gives the loopback answer, in either version's form", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    for (const details of [{ code: "DEVICE_PAIR_GATEWAY_LOOPBACK_ONLY" }, undefined]) {
      gateway.handlers["device.pair.setupCode"] = () => {
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: "Gateway is only bound to loopback. Set gateway.publicOrigin …",
          ...(details ? { details } : {}),
        });
      };
      expect(await client.makePhoneCode(stampOf(client))).toEqual({ kind: "loopback" });
    }
    client.stop();
  });

  it("an answer that isn't a limited code is dropped and puts the code nowhere", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    const given = answer({ access: "full" }, Date.now());
    gateway.handlers["device.pair.setupCode"] = () => given;
    expect((await client.makePhoneCode(stampOf(client))).kind).toBe("refused");
    expect(everything().includes(given.setupCode)).toBe(false);
    client.stop();
  });

  it("without admin, nothing is asked of the gateway, and the answer is a kind", async () => {
    const { client, gateway } = await adminClient(INTERACTIVE_SCOPES);
    expect(await client.makePhoneCode(stampOf(client))).toEqual({ kind: "failed" });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    client.stop();
  });

  it("asks what became of a code by its id", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = usedBy("dev-1");
    expect(await client.readPhoneCodeUse("setup-1", stampOf(client))).toEqual({
      kind: "read",
      use: { used: true, deviceId: "dev-1", name: "Spare", uncertain: false },
    });
    expect(gateway.calls("device.pair.setupStatus")).toEqual([{ setupId: "setup-1" }]);
    client.stop();
  });

  it("removes only the device the gateway names for exactly this code, and reads the list back", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = usedBy("dev-1");
    let paired = [{ deviceId: "dev-1" }];
    gateway.handlers["device.pair.remove"] = () => ((paired = []), {});
    gateway.handlers["device.pair.list"] = () => ({ pending: [], paired });
    // Another device than the one this code let in: nothing is removed.
    expect(await client.removePhoneCodeDevice("setup-1", "dev-2", stampOf(client))).toEqual({
      kind: "failed",
    });
    expect(gateway.calls("device.pair.remove")).toEqual([]);
    expect(await client.removePhoneCodeDevice("setup-1", "dev-1", stampOf(client))).toEqual({
      kind: "removed",
    });
    expect(gateway.calls("device.pair.remove")).toEqual([{ deviceId: "dev-1" }]);
    client.stop();
  });
});

describe("F-506: nothing of the gateway's words leaves the client", () => {
  it("refusals of all three come back as kinds, thrown nowhere and logged nowhere", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    for (const method of ["device.pair.setupCode", "device.pair.setupStatus", "device.pair.remove"])
      gateway.handlers[method] = refusing;
    gateway.handlers["device.pair.list"] = refusing;
    const answers = [
      await client.makePhoneCode(stampOf(client)),
      await client.readPhoneCodeUse("setup-1", stampOf(client)),
      await client.removePhoneCodeDevice("setup-1", "dev-1", stampOf(client)),
    ];
    expect(answers.map((each) => each.kind)).toEqual(["refused", "failed", "failed"]);
    expect(JSON.stringify(answers).includes(MARKER)).toBe(false);
    expect(everything().includes(MARKER)).toBe(false);
    client.stop();
  });

  it("through the bridge session too, and a host without its own dialog refuses all three", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = refusing;
    gateway.handlers["device.pair.setupCode"] = refusing;
    const stamp = stampOf(client);
    const plain = createBridgeSession(client, {});
    for (const command of [
      { type: "makePhoneCode", stamp },
      { type: "readPhoneCodeUse", setupId: "setup-1", stamp },
      { type: "removePhoneCodeDevice", setupId: "setup-1", deviceId: "dev-1", stamp },
    ] as const)
      await expect(plain.apply(command)).rejects.toThrow("doesn't make codes for phones");
    expect(gateway.calls("device.pair.setupStatus")).toEqual([]);
    const policy: BridgePolicy = {
      setup: {
        look: async () => {},
        cancel: () => {},
        connect: async () => {},
        start: async () => {},
        install: async () => {},
        reset: () => {},
        phoneCode: (given, caller) => client.makePhoneCode(given, caller),
      },
    };
    const hosted = createBridgeSession(client, policy);
    const answers = [
      await hosted.apply({ type: "makePhoneCode", stamp }),
      await hosted.apply({ type: "readPhoneCodeUse", setupId: "setup-1", stamp }),
      await hosted.apply({
        type: "removePhoneCodeDevice",
        setupId: "setup-1",
        deviceId: "dev-1",
        stamp,
      }),
    ];
    expect(answers.map((each) => each.kind)).toEqual(["refused", "failed", "failed"]);
    expect(JSON.stringify(answers).includes(MARKER)).toBe(false);
    expect(everything().includes(MARKER)).toBe(false);
    plain.dispose();
    hosted.dispose();
    client.stop();
  });
});

describe("F-506: a code belongs to one connection, counted", () => {
  it("two connections given the same clock value are told apart", async () => {
    const { client, gateway } = await adminClient(ADMIN_SCOPES, () => 1_000);
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupCode"] = () => answer({}, 1_000);
    gateway.handlers["device.pair.setupStatus"] = usedBy("dev-1");
    const before = stampOf(client);
    gateway.dropAll();
    await until(
      () => client.state.connection.canAdmin && client.state.connection.hello > before.hello,
    );
    // The same clock value at both hellos: only the count tells them apart.
    expect(client.state.connection.connectedAt).toBe(1_000);
    expect(await client.makePhoneCode(before)).toEqual({ kind: "ended" });
    expect(await client.readPhoneCodeUse("setup-1", before)).toEqual({ kind: "ended" });
    expect(await client.removePhoneCodeDevice("setup-1", "dev-1", before)).toEqual({
      kind: "ended",
    });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    expect(gateway.calls("device.pair.setupStatus")).toEqual([]);
    expect(gateway.calls("device.pair.remove")).toEqual([]);
    client.stop();
  });

  it("a code that comes back after its connection ended is dropped", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    const reply = deferred<unknown>();
    gateway.handlers["device.pair.setupCode"] = () => reply.promise;
    const asked = client.makePhoneCode(stampOf(client));
    await until(() => gateway.calls("device.pair.setupCode").length === 1);
    gateway.dropAll();
    const given = answer({}, Date.now());
    reply.resolve(given);
    expect(await asked).toEqual({ kind: "ended" });
    expect(everything().includes(given.setupCode)).toBe(false);
    client.stop();
  });
});

describe("F-506: the caller and the connection, checked as each request leaves", () => {
  it("a page that leaves during the wait before the code is asked for gets nothing, and nothing is asked", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupCode"] = () => answer({}, Date.now());
    // There for the check before the wait for the gateway's identity, gone after it.
    expect(await client.makePhoneCode(stampOf(client), leavesAfter(1))).toEqual({ kind: "gone" });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    // There when it is sent, gone when the answer comes: the code is dropped.
    expect(await client.makePhoneCode(stampOf(client), leavesAfter(3))).toEqual({ kind: "gone" });
    expect(gateway.calls("device.pair.setupCode")).toHaveLength(1);
    client.stop();
  });

  it("a page that leaves during any wait of a removal sends nothing after it", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = usedBy("dev-1");
    gateway.handlers["device.pair.remove"] = () => ({});
    gateway.handlers["device.pair.list"] = () => ({ pending: [], paired: [] });
    // The checks, in order: before and after the identity wait; before the status read is sent
    // and when it answers; before the removal is sent; before the read back is sent and when
    // it answers.
    for (const [checks, status, removed] of [
      [1, 0, 0],
      [2, 0, 0],
      [3, 1, 0],
      [4, 1, 0],
      [5, 1, 1],
      [6, 1, 1],
    ] as const) {
      const statusBefore = gateway.calls("device.pair.setupStatus").length;
      const removedBefore = gateway.calls("device.pair.remove").length;
      expect(
        await client.removePhoneCodeDevice(
          "setup-1",
          "dev-1",
          stampOf(client),
          leavesAfter(checks),
        ),
      ).toEqual({ kind: "gone" });
      expect(gateway.calls("device.pair.setupStatus").length - statusBefore).toBe(status);
      expect(gateway.calls("device.pair.remove").length - removedBefore).toBe(removed);
    }
    client.stop();
  });

  it("a connection replaced during a wait ends the command, and nothing more is sent", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = () => {
      gateway.dropAll();
      return usedBy("dev-1")();
    };
    gateway.handlers["device.pair.remove"] = () => ({});
    expect(await client.readPhoneCodeUse("setup-1", stampOf(client))).toEqual({ kind: "ended" });
    await until(() => client.state.connection.canAdmin);
    expect(await client.removePhoneCodeDevice("setup-1", "dev-1", stampOf(client))).toEqual({
      kind: "ended",
    });
    expect(gateway.calls("device.pair.remove")).toEqual([]);
    client.stop();
  });
});

describe("F-506: the client learns of every approval", () => {
  it("by the gateway's event, wherever the approval was made", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    const before = client.state.deviceRequests?.approvals ?? 0;
    gateway.emit("device.pair.resolved", { requestId: "r1", deviceId: "d1", decision: "approved" });
    await until(() => (client.state.deviceRequests?.approvals ?? 0) === before + 1);
    gateway.emit("device.pair.resolved", { requestId: "r2", deviceId: "d2", decision: "rejected" });
    gateway.emit("device.pair.requested", { requestId: "r3" });
    await sleep(50);
    expect(client.state.deviceRequests?.approvals).toBe(before + 1);
    client.stop();
  });

  it("by a list read that finds a device newly paired", async () => {
    const { client, gateway } = await adminClient();
    let paired: { deviceId: string }[] = [{ deviceId: "d1" }];
    gateway.handlers["device.pair.list"] = () => ({ pending: [], paired });
    await until(() => client.state.connection.canAdmin);
    await client.readDeviceRequests();
    const before = client.state.deviceRequests?.approvals ?? 0;
    paired = [{ deviceId: "d1" }, { deviceId: "d2" }];
    await client.readDeviceRequests();
    expect(client.state.deviceRequests?.approvals).toBe(before + 1);
    // The same list again changes nothing.
    await client.readDeviceRequests();
    expect(client.state.deviceRequests?.approvals).toBe(before + 1);
    client.stop();
  });
});

describe("F-506: the bridge", () => {
  it("asks the host's own object, so a method that reads its receiver works", async () => {
    const { client } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    class Host {
      readonly asked: PhoneStamp[] = [];
      look = async () => {};
      cancel = () => {};
      connect = async () => {};
      start = async () => {};
      install = async () => {};
      reset = () => {};
      async phoneCode(stamp: PhoneStamp): Promise<PhoneCodeAnswer> {
        this.asked.push(stamp);
        return { kind: "cancelled" };
      }
    }
    const setup = new Host();
    const hosted = createBridgeSession(client, { setup });
    const stamp = stampOf(client);
    expect(await hosted.apply({ type: "makePhoneCode", stamp })).toEqual({ kind: "cancelled" });
    expect(setup.asked).toEqual([stamp]);
    hosted.dispose();
    client.stop();
  });

  it("a setup id and a device id must be bounded strings, and a stamp carries its hello count", () => {
    const stamp = { gatewayId: "g", target: 1, hello: 5 };
    expect(() =>
      parseBridgeCommand({ type: "makePhoneCode", stamp: { gatewayId: "g", target: 1 } }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "makePhoneCode", stamp: { ...stamp, hello: 1.5 } }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "", stamp }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "removePhoneCodeDevice", deviceId: "dev-1", stamp }),
    ).toThrow();
    expect(
      parseBridgeCommand({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "dev-1", stamp }),
    ).toEqual({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "dev-1", stamp });
    expect(() => parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "", stamp })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "x".repeat(129), stamp }),
    ).toThrow();
    expect(parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "setup-1", stamp })).toEqual({
      type: "readPhoneCodeUse",
      setupId: "setup-1",
      stamp,
    });
  });
});
