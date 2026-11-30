// Connect a phone (F-506, docs/design/setup.md §12): a limited code made by the gateway after the
// host's dialog, what it leads to, what became of it, and that it is never kept.

import { describe, expect, it } from "vitest";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import { ClawtrateClient } from "../src/client.ts";
import {
  isLoopbackOnlyRefusal,
  MAX_PHONE_CODE_NAME_CHARS,
  PHONE_CODE_HOLDING,
  phoneCodeAddress,
  phoneCodeConfirmation,
  phoneCodeOf,
  phoneCodeUseOf,
} from "../src/phone-code.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { gatewayStamp, type GatewayStamp } from "../src/types.ts";
import { FAST, identifiedGateway, URL_A } from "./client-harness.ts";
import { GatewayError, memoryStorage, testHost, tokenKey, until } from "./fake-gateway.ts";

/** Plainly made up: not the shape of a real code. */
const CODE = "made-up-phone-code-for-tests-only";
const NOW = 1_800_000_000_000;
const answer = (extra: Record<string, unknown> = {}) => ({
  setupId: "setup-1",
  setupCode: CODE,
  access: "limited",
  expiresAtMs: NOW + 600_000,
  gatewayUrl: "wss://gateway.example",
  auth: "token",
  urlSource: "gateway.publicOrigin",
  ...extra,
});

describe("F-506: the gateway's answer, as a code to show", () => {
  it("a limited code with an encrypted address is shown, and its QR carries the code and its ceiling", () => {
    const made = phoneCodeOf(answer(), NOW);
    expect(made).toEqual({
      kind: "made",
      code: {
        setupId: "setup-1",
        text: CODE,
        qr: JSON.stringify({ setupCode: CODE, access: "limited" }),
        expiresAtMs: NOW + 600_000,
        address: { kind: "encrypted", host: "gateway.example" },
      },
    });
  });

  it("names a Tailscale name, an encrypted address and a local address apart", () => {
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
    expect(phoneCodeAddress("ws://studio.local:18789")).toEqual({
      kind: "local",
      host: "studio.local",
    });
  });

  it("a code for this computer's own loopback address is not shown", () => {
    for (const url of ["ws://127.0.0.1:18789", "ws://localhost:18789", "ws://[::1]:18789"])
      expect(phoneCodeOf(answer({ gatewayUrl: url }), NOW)).toEqual({ kind: "loopback" });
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
    for (const setupCode of [undefined, "", "has space", "x".repeat(4097), 42])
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
    expect(phoneCodeUseOf({})).toEqual({ used: false });
    expect(phoneCodeUseOf(null)).toEqual({ used: false });
    expect(phoneCodeUseOf({ completion: { setupId: "setup-1" } })).toEqual({ used: false });
  });

  it("names the device that used it, as it reported itself, and whether delivery is certain", () => {
    expect(
      phoneCodeUseOf({
        completion: {
          setupId: "s",
          deviceId: "dev-1",
          deviceName: "Pat's phone",
          access: "limited",
        },
      }),
    ).toEqual({ used: true, deviceId: "dev-1", name: "Pat's phone", uncertain: false });
    expect(phoneCodeUseOf({ deliveryUncertain: { deviceId: "dev-2" } })).toEqual({
      used: true,
      deviceId: "dev-2",
      name: null,
      uncertain: true,
    });
  });

  it("a reported name loses control and format characters and is cut to its bound", () => {
    const use = phoneCodeUseOf({
      completion: { deviceId: "d", deviceName: `a\u0000b‮c\n${"y".repeat(100)}` },
    });
    expect(use.used && use.name).toBe(`a bc ${"y".repeat(MAX_PHONE_CODE_NAME_CHARS - 6)}…`);
    expect(use.used && use.name!.length).toBe(MAX_PHONE_CODE_NAME_CHARS);
  });
});

describe("F-506: the words before a code is made", () => {
  it("the host's dialog names the gateway and says what holding the code means", () => {
    expect(phoneCodeConfirmation("gateway.example")).toEqual({
      message: "Make a code to connect a phone to gateway.example?",
      detail:
        "Anyone who has this code in the next 10 minutes can connect without your approval, send to your bots and approve their commands. Show it only to your own phone.",
      confirm: "Make Code",
    });
    expect(PHONE_CODE_HOLDING).toBe(phoneCodeConfirmation("x").detail);
  });
});

async function adminClient(scopes: readonly string[] = ADMIN_SCOPES) {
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

describe("F-506: the client asks the gateway, and keeps nothing", () => {
  it("asks for a limited code without a picture, and the code reaches no state, storage or log", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupCode"] = () => answer({ expiresAtMs: Date.now() + 600_000 });
    const made = await client.makePhoneCode(gatewayStamp(client.state.connection));
    expect(made.kind).toBe("made");
    expect(gateway.calls("device.pair.setupCode")).toEqual([
      { bootstrapProfile: "limited", includeQr: false },
    ]);
    expect(everything()).not.toContain(CODE);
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
      expect(await client.makePhoneCode(gatewayStamp(client.state.connection))).toEqual({
        kind: "loopback",
      });
    }
    client.stop();
  });

  it("an answer that isn't a limited code is dropped and puts the code nowhere", async () => {
    const { client, gateway, everything } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupCode"] = () =>
      answer({ access: "full", expiresAtMs: Date.now() + 600_000 });
    expect((await client.makePhoneCode(gatewayStamp(client.state.connection))).kind).toBe(
      "refused",
    );
    expect(everything()).not.toContain(CODE);
    client.stop();
  });

  it("without admin, nothing is asked of the gateway", async () => {
    const { client, gateway } = await adminClient(INTERACTIVE_SCOPES);
    await expect(client.makePhoneCode(gatewayStamp(client.state.connection))).rejects.toThrow(
      "needs admin access",
    );
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    client.stop();
  });

  it("asks what became of a code by its id", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    gateway.handlers["device.pair.setupStatus"] = () => ({
      completion: { setupId: "setup-1", deviceId: "dev-1", deviceName: "Spare", access: "limited" },
    });
    expect(await client.readPhoneCodeUse("setup-1", gatewayStamp(client.state.connection))).toEqual(
      { used: true, deviceId: "dev-1", name: "Spare", uncertain: false },
    );
    expect(gateway.calls("device.pair.setupStatus")).toEqual([{ setupId: "setup-1" }]);
    client.stop();
  });
});

describe("F-506: the bridge", () => {
  it("only a host with its own dialog makes a code; a viewer can't ask the client directly", async () => {
    const { client, gateway } = await adminClient();
    await until(() => client.state.connection.canAdmin);
    const stamp = gatewayStamp(client.state.connection);
    const session = createBridgeSession(client, {});
    await expect(session.apply({ type: "makePhoneCode", stamp })).rejects.toThrow(
      "doesn't make codes for phones",
    );
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    const asked: GatewayStamp[] = [];
    const hosted = createBridgeSession(client, {
      setup: {
        look: async () => {},
        cancel: () => {},
        connect: async () => {},
        start: async () => {},
        install: async () => {},
        reset: () => {},
        phoneCode: async (given) => (asked.push(given), { kind: "cancelled" }),
      },
    });
    expect(await hosted.apply({ type: "makePhoneCode", stamp })).toEqual({ kind: "cancelled" });
    expect(asked).toEqual([stamp]);
    session.dispose();
    hosted.dispose();
    client.stop();
  });

  it("a setup id must be a bounded string", () => {
    const stamp = { gatewayId: "g", target: 1 };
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
