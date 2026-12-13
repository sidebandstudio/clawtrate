import type { MenuRow } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { createSocketFactory, type WebSocketConstructor } from "../src/host/socket.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { shownRows } from "../src/presentation/composer-menus.ts";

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

describe("the iOS host's socket factory", () => {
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
