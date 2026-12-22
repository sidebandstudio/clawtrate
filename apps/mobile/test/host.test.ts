import type { MenuRow } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import {
  itemName,
  STATE_SERVICE,
  type KeychainOptions,
  type SecureStoreLike,
} from "../src/host/keychain.ts";
import {
  createSocketFactory,
  type PinnedSockets,
  type WebSocketConstructor,
} from "../src/host/socket.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { createKeychainStore } from "../src/host/store.ts";
import { shownRows } from "../src/presentation/composer-menus.ts";

/** A Keychain of generic-password items, keyed by service and name, as expo-secure-store keeps them. */
function fakeKeychain() {
  const items = new Map<string, string>();
  const calls: Array<{ op: string; key: string; options: KeychainOptions }> = [];
  const id = (key: string, options: KeychainOptions) => `${options.keychainService}/${key}`;
  const keychain: SecureStoreLike & { items: Map<string, string>; calls: typeof calls } = {
    items,
    calls,
    async getItemAsync(key, options) {
      calls.push({ op: "get", key, options });
      return items.get(id(key, options)) ?? null;
    },
    async setItemAsync(key, value, options) {
      calls.push({ op: "set", key, options });
      // expo-secure-store refuses any other character in a key.
      if (!/^[\w.-]+$/.test(key)) throw new Error(`invalid key ${key}`);
      items.set(id(key, options), value);
    },
    async deleteItemAsync(key, options) {
      calls.push({ op: "delete", key, options });
      items.delete(id(key, options));
    },
  };
  return keychain;
}

const ACCESSIBLE = 7;
const GATEWAY = "wss://gateway.example";

it("F-071: the phone host scrubs a library skill before display and excludes a row whose command or attachment identifiers carry a saved credential", () => {
  const secrets = createSecrets();
  // A device credential, under the key the host learns secrets from.
  secrets.learn(
    `deviceToken:${encodeURIComponent(GATEWAY)}:device-1:operator`,
    JSON.stringify({ token: "sample-device-token", grantedScopes: ["operator.write"] }),
  );
  const row: MenuRow = {
    kind: "your-skill",
    name: "moon-phase",
    description: "Read sample-device-token",
    insert: "/skill s_moon",
    attach: { skillId: "moon", revision: "first" },
  };
  expect(
    shownRows(
      [
        row,
        { ...row, insert: "/skill sample-device-token" },
        { ...row, attach: { skillId: "sample-device-token", revision: "first" } },
        { ...row, attach: { skillId: "moon", revision: "sample-device-token" } },
      ],
      "",
      secrets.redact,
    ),
  ).toEqual([{ ...row, description: "Read " + REDACTED }]);
});

describe("the iOS host's store", () => {
  it("keeps every value core stores in the Keychain, one item per key, readable only on this device", async () => {
    const keychain = fakeKeychain();
    const store = createKeychainStore(keychain, ACCESSIBLE);
    const tokenKey = `deviceToken:${encodeURIComponent("ws://127.0.0.1:19201")}:abc:operator`;
    await store.set("connection", '{"url":"ws://127.0.0.1:19201","token":"bootstrap"}');
    await store.set(tokenKey, '{"token":"device"}');
    expect(await store.get("connection")).toBe(
      '{"url":"ws://127.0.0.1:19201","token":"bootstrap"}',
    );
    expect(await store.get(tokenKey)).toBe('{"token":"device"}');
    expect(await store.get("missing")).toBeNull();
    await store.delete("connection");
    expect(await store.get("connection")).toBeNull();
    expect(await store.get(tokenKey)).toBe('{"token":"device"}');
    expect(keychain.calls.every((call) => call.options.keychainService === STATE_SERVICE)).toBe(
      true,
    );
    expect(keychain.calls.every((call) => call.options.keychainAccessible === ACCESSIBLE)).toBe(
      true,
    );
  });

  it("names items with letters, digits, dots, dashes and underscores only, one name per key", () => {
    const keys = [
      "connection",
      "deviceToken:ws%3A%2F%2Fa:1:operator",
      "deviceToken:ws%3A%2F%2Fb:1:operator",
      "ä:/",
    ];
    const names = keys.map(itemName);
    for (const name of names) expect(name).toMatch(/^[\w.-]+$/);
    expect(new Set(names).size).toBe(keys.length);
  });
});

describe("the iOS host's socket factory", () => {
  const url = "wss://garden.local:4410/ws";
  const pin = "A".repeat(43);

  function pinnedHost() {
    const plain = vi.fn();
    const listeners = new Set<Parameters<PinnedSockets["addListener"]>[1]>();
    let id = 0;
    const native = {
      addListener: (_, receive) => {
        listeners.add(receive);
        return { remove: () => listeners.delete(receive) };
      },
      openPinnedSocket: vi.fn(async () => {}),
      sendSetupSocket: vi.fn(async () => {}),
      closeSetupSocket: vi.fn(async () => {}),
    } satisfies PinnedSockets;
    const factory = createSocketFactory(plain as unknown as WebSocketConstructor, {
      native,
      newId: () => String(++id),
    });
    const emit = (event: Parameters<Parameters<PinnedSockets["addListener"]>[1]>[0]) => {
      for (const receive of listeners) receive(event);
    };
    return { native, plain, listeners, factory, emit };
  }

  it("#4216: a failed key check or cancellation sends no hello and cannot unlock a later socket", async () => {
    const { factory, emit, native, plain, listeners } = pinnedHost();
    const first = factory(url, pin);
    first.onopen = () => first.send("pair");
    expect(() => first.send("pair")).toThrow();
    expect(native.openPinnedSocket).toHaveBeenCalledWith("1", url, pin);
    emit({ id: "1", kind: "failed" });
    expect(first.readyState).toBe(3);
    const second = factory(url, pin);
    second.onopen = () => second.send("resume");
    emit({ id: "1", kind: "open" });
    second.close();
    emit({ id: "2", kind: "open" });
    await vi.waitFor(() => expect(listeners.size).toBe(0));
    expect(native.sendSetupSocket).not.toHaveBeenCalled();
    expect(native.closeSetupSocket).toHaveBeenCalledWith("2");
    expect(plain).not.toHaveBeenCalled();
  });

  it("#4216: only this connection's verified open allows a hello and a native error closes it", async () => {
    const { factory, emit, native, listeners } = pinnedHost();
    const socket = factory(url, pin);
    const received = vi.fn();
    socket.onmessage = received;
    socket.onopen = () => socket.send("pair");
    emit({ id: "1", kind: "message", data: "early" });
    emit({ id: "1", kind: "open" });
    emit({ id: "1", kind: "open" });
    emit({ id: "1", kind: "message", data: "welcome" });
    expect(native.sendSetupSocket.mock.calls).toEqual([["1", "pair"]]);
    expect(received.mock.calls).toEqual([[{ data: "welcome" }]]);
    native.sendSetupSocket.mockRejectedValueOnce(new Error());
    socket.send("next");
    await vi.waitFor(() => expect(socket.readyState).toBe(3));
    expect(listeners.size).toBe(0);
    expect(native.closeSetupSocket).toHaveBeenCalledWith("1");
  });

  it("#4216: a pin never falls back to a plain socket when native support is missing or fails", async () => {
    const { factory, native, plain, listeners } = pinnedHost();
    const old = createSocketFactory(plain as unknown as WebSocketConstructor);
    expect(() => old(url, pin)).toThrow();
    expect(() => factory("ws://localhost:4410/ws", pin)).toThrow();
    expect(() => factory(url, "bad")).toThrow();
    native.openPinnedSocket.mockImplementationOnce(() => {
      throw new Error();
    });
    const socket = factory(url, pin);
    await vi.waitFor(() => expect(socket.readyState).toBe(3));
    expect(plain).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("opens React Native's WebSocket at the gateway's address", () => {
    const opened: string[] = [];
    class Socket {
      readyState = 0;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      constructor(url: string) {
        opened.push(url);
      }
      send() {}
      close() {}
    }
    const factory = createSocketFactory(Socket as unknown as WebSocketConstructor);
    const socket = factory("wss://gateway.example:443");
    expect(socket).toBeInstanceOf(Socket);
    factory("ws://127.0.0.1:19201");
    expect(opened).toEqual(["wss://gateway.example:443", "ws://127.0.0.1:19201"]);
  });

  it("opens nothing for another scheme", () => {
    const Socket = vi.fn();
    const factory = createSocketFactory(Socket as unknown as WebSocketConstructor);
    for (const url of [
      "http://127.0.0.1:19201",
      "https://gateway.example",
      "file:///etc/hosts",
      "127.0.0.1:19201",
    ])
      expect(() => factory(url)).toThrow(/ws: or wss:/);
    expect(Socket).not.toHaveBeenCalled();
  });
});

describe("the iOS host's credential scrubbing", () => {
  it("scrubs a short token the connect form accepted", () => {
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token: "Rv7q" }));
    expect(secrets.redact("Gateway refused Rv7q")).toBe(`Gateway refused ${REDACTED}`);
  });

  it("scrubs a longer token whole when a shorter known token is its prefix", () => {
    const secrets = createSecrets();
    const bootstrap = "check-prefix";
    const device = `${bootstrap}-sentinel-tail`;
    secrets.learn("connection", JSON.stringify({ token: bootstrap }));
    secrets.learn("deviceToken:sample", JSON.stringify({ token: device }));
    expect(secrets.redact(device)).toBe(REDACTED);
    expect(secrets.redact(`${bootstrap} and ${device}`)).toBe(`${REDACTED} and ${REDACTED}`);
  });

  it("scrubs a token with a quote or a backslash in JSON text too, as it is written there (#1269)", () => {
    const secrets = createSecrets();
    const token = 'pass"word\\tail';
    secrets.learn("connection", JSON.stringify({ token }));
    const json = JSON.stringify({ args: { password: token } });
    expect(json).not.toContain(token);
    expect(secrets.redact(json)).toBe(`{"args":{"password":"${REDACTED}"}}`);
    expect(secrets.redact(`said ${token}`)).toBe(`said ${REDACTED}`);
  });

  it("scrubs a token the gateway's redaction shortened around an ellipsis (#1944)", () => {
    const secrets = createSecrets();
    // Made up, and put together here: "AKID" six characters in looks like a vendor key's start.
    const token = ["Qx7pZm", "AKIDn3", "Rt5uVw8y", "Ab3dEf6g", "pL2e"].join("");
    secrets.learn("connection", JSON.stringify({ token }));
    // The stretch from "AKID" kept its first 6 and last 4, so 12 of the token's start show.
    const cut = `${token.slice(0, 12)}…${token.slice(-4)}`;
    expect(secrets.redact(`The setup token was ${cut}.`)).toBe(`The setup token was ${REDACTED}.`);
    // A stretch from the token's start keeps 6; one past its end, or from before it, one side.
    expect(secrets.redact(`${token.slice(0, 6)}…${token.slice(-4)}`)).toBe(REDACTED);
    expect(secrets.redact(`was ${token.slice(0, 10)}…9xQ2 then`)).toBe(`was ${REDACTED}…9xQ2 then`);
    expect(secrets.redact(`was QQ7v…${token.slice(-8)}.`)).toBe(`was QQ7v…${REDACTED}.`);
    // An ellipsis next to other words, or fewer of the token's characters, is left alone.
    expect(secrets.redact("Loading… pL2e is a word here")).toBe("Loading… pL2e is a word here");
    expect(secrets.redact(`${token.slice(0, 5)}… and …${token.slice(-3)}`)).toBe(
      `${token.slice(0, 5)}… and …${token.slice(-3)}`,
    );
  });

  it("scrubs every held token whole before any shortened piece, so a piece of one never takes part of another (#1944)", () => {
    const pair = ["abcdef-middle-WXYZ", "WXYZ12345678"];
    for (const order of [pair, [...pair].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      const shown = secrets.redact("…WXYZ12345678 and abcdef…WXYZ");
      expect(shown).toBe(`…${REDACTED} and ${REDACTED}`);
      for (const piece of ["WXYZ", "1234", "abcdef"]) expect(shown).not.toContain(piece);
    }
  });

  it("finds every shortened and edge piece in the text as the gateway sent it, so one taken out never hides another (#1944)", () => {
    const shared = [
      ["Qx7pZm", "AKIDn3", "Rt5uVw8y", "Ab3dEf6g", "pL2e"].join(""),
      "AKIDn3-more-padding-than-the-other-secret-WXYZ",
    ];
    const edge = ["AKIDn3-more-padding-than-the-other-secret-WXYZ", "other-secret-Qx7pZmAKIDn3"];
    for (const order of [shared, [...shared].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      expect(secrets.redact("was Qx7pZmAKIDn3…pL2e then")).toBe(`was ${REDACTED} then`);
    }
    for (const order of [edge, [...edge].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      expect(secrets.excerpt("Qx7pZmAKIDn3… more")).toBe(`${REDACTED}… more`);
    }
  });
});
