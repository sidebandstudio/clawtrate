// A plain ws:// address to another computer says before Connect that it connects read-only, and
// from a Tailscale address how to get full control; a connection made that way says why it is
// read-only in the read-only bar and Settings (#1880).
import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainReadOnly } from "../src/access.ts";
import { AccessBar } from "../src/AccessBar.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  ConnectScreen,
  PLAIN_READ_ONLY,
  PLAIN_READ_ONLY_LINE,
  TAILSCALE_FULL_LINE,
} from "../src/ConnectScreen.tsx";
import { PROFILE_LINE, TAILSCALE_COMMAND, tailscaleHost } from "../src/tailscale.ts";

const full: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
// A private address is built from its parts: no tracked file carries one (`test/addresses.test.ts`).
const ip = (...parts: number[]) => parts.join(".");
const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function provide(info: HostInfo, child: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(BridgeProvider, { bridge: { info } as ClawtrateBridge, children: child }),
  );
}

function form(
  url: string,
  info: HostInfo = full,
  connection: Partial<ConnectionState> = {},
): string {
  return provide(
    info,
    createElement(ConnectScreen, {
      info,
      connection: { ...initialState.connection, gatewayUrl: url, ...connection },
      discovery: initialState.discovery,
    }),
  );
}

const button = (html: string) => /<button type="submit"[^>]*>([^<]*)<\/button>/.exec(html)?.[1];

describe("F-002: a plain ws:// address says it connects read-only", () => {
  it("labels Connect read-only only for ws:// to another computer", () => {
    expect(button(form("ws://openclaw-box.lan:18789"))).toBe("Connect read-only");
    expect(button(form(`ws://${ip(100, 101, 102, 103)}:18789`))).toBe("Connect read-only");
    for (const url of [
      "wss://gateway.example",
      "wss://openclaw-box.tail1234.ts.net",
      "ws://127.0.0.1:18789",
      "ws://localhost:18789",
      "",
    ])
      expect(button(form(url)), url).toBe("Connect a gateway");
    // A build that pairs read-only everywhere says the same of a plain address.
    const plain = form("ws://openclaw-box.lan:18789", { ...full, fullControl: false });
    expect(button(plain)).toBe("Connect read-only");
  });

  it("doesn't say read-only where this device's saved pairing at the address holds write", () => {
    const url = "ws://openclaw-box.lan:18789";
    const held = form(url, full, {
      requestedScopes: ["operator.read", "operator.write"],
    });
    expect(button(held)).toBe("Connect a gateway");
    expect(held).not.toContain(escaped(PLAIN_READ_ONLY));
    expect(held).toContain("Use a secure address (wss://) if the gateway has one.");
  });

  it("says in the warning what read-only means, keeping the unprotected-connection words", () => {
    const html = form("ws://openclaw-box.lan:18789");
    expect(PLAIN_READ_ONLY).toBe(
      "Over ws:// this device connects read-only: it can follow your bots, but can't send without another approval on the gateway, and can't make bots or connect accounts.",
    );
    expect(html).toContain(escaped(PLAIN_READ_ONLY));
    expect(html).toContain(
      "anyone on the path can read it, the gateway token included, and take over the session. Use a secure address (wss://) if the gateway has one.",
    );
    expect(html.indexOf(escaped(PLAIN_READ_ONLY))).toBeLessThan(
      html.indexOf('<div class="actions">'),
    );
  });

  it("shows the way to full control for a Tailscale address, and only there", () => {
    expect(TAILSCALE_COMMAND).toBe(
      "openclaw config set gateway.bind loopback && openclaw config set gateway.tailscale.mode serve && openclaw gateway restart",
    );
    for (const url of [
      `ws://${ip(100, 64, 0, 1)}:18789`,
      `ws://${ip(100, 127, 255, 254)}:18789`,
      "ws://box.tail1234.ts.net:18789",
    ]) {
      const html = form(url);
      expect(html, url).toContain(escaped(TAILSCALE_FULL_LINE));
      expect(html, url).toContain(`<code>${escaped(TAILSCALE_COMMAND)}</code>`);
      expect(html, url).toContain('aria-label="Copy command"');
      expect(html, url).toContain(escaped(PROFILE_LINE));
    }
    for (const url of [
      `ws://${ip(192, 168, 1, 20)}:18789`,
      "ws://100.128.0.1:18789",
      "ws://100.63.255.255:18789",
      "ws://gateway.example:18789",
      "wss://box.tail1234.ts.net",
    ])
      expect(form(url), url).not.toContain('data-testid="tailscale-way"');
    // Where a secure address would ask for read too, it offers no way to full control.
    expect(form(`ws://${ip(100, 64, 0, 1)}:18789`, { ...full, fullControl: false })).not.toContain(
      'data-testid="tailscale-way"',
    );
  });

  it("knows a Tailscale host by its address range or its ts.net name", () => {
    for (const host of [
      ip(100, 64, 0, 0),
      ip(100, 100, 100, 100),
      ip(100, 127, 255, 255),
      "box.tail1234.ts.net",
      "BOX.TAIL1234.TS.NET.",
    ])
      expect(tailscaleHost(host), host).toBe(true);
    for (const host of [
      "100.63.0.1",
      "100.128.0.1",
      ip(10, 0, 0, 1),
      ip(192, 168, 1, 20),
      "ts.net.example",
      "gateway.example",
    ])
      expect(tailscaleHost(host), host).toBe(false);
  });
});

describe("F-002: a read-only connection over ws:// says why", () => {
  const connected = (gatewayUrl: string, canWrite = false): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    gatewayUrl,
    scopes: canWrite ? ["operator.read", "operator.write"] : ["operator.read"],
    canWrite,
  });
  const bar = (connection: ConnectionState, info: HostInfo = full) =>
    provide(info, createElement(AccessBar, { bot: "Otto", connection, info }));

  it("says it in the read-only bar, with the Tailscale way for a Tailscale address", () => {
    expect(PLAIN_READ_ONLY_LINE).toBe(
      "This connection is read-only because its address is plain ws://. At a secure address (wss://), Clawtrate can ask for full control.",
    );
    const lan = bar(connected("ws://openclaw-box.lan:18789"));
    expect(lan).toContain(escaped(PLAIN_READ_ONLY_LINE));
    expect(lan).not.toContain('data-testid="tailscale-way"');
    const tailnet = bar(connected(`ws://${ip(100, 101, 102, 103)}:18789`));
    expect(tailnet).toContain(escaped(PLAIN_READ_ONLY_LINE));
    expect(tailnet).toContain(`<code>${escaped(TAILSCALE_COMMAND)}</code>`);
  });

  it("says nothing of the kind where ws:// isn't why", () => {
    for (const url of ["wss://gateway.example", "ws://127.0.0.1:18789"])
      expect(bar(connected(url)), url).not.toContain(escaped(PLAIN_READ_ONLY_LINE));
    expect(
      bar(connected("ws://openclaw-box.lan:18789"), { ...full, fullControl: false }),
    ).not.toContain(escaped(PLAIN_READ_ONLY_LINE));
    expect(plainReadOnly(connected("ws://openclaw-box.lan:18789", true), full)).toBe(false);
    expect(
      plainReadOnly({ ...connected("ws://openclaw-box.lan:18789"), status: "reconnecting" }, full),
    ).toBe(false);
    expect(
      plainReadOnly(connected("ws://openclaw-box.lan:18789"), { ...full, readOnly: true }),
    ).toBe(false);
    expect(plainReadOnly(connected("ws://openclaw-box.lan:18789"), full)).toBe(true);
  });
});
