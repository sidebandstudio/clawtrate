// At a plain ws:// address to another computer, the amber warning is the transport risk alone.
// A grey line says what Clawtrate will ask for there, from the client's own scopes for the
// address where it can tell, and the rest sits behind its "i": what read access means, and from a
// Tailscale address how to get full control. After connecting, the read-only bar and Settings say
// what Clawtrate asks for, never why the gateway granted what it did (#1880).
import {
  initialState,
  scopesAskedAt,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { asksReadAtPlain } from "../src/access.ts";
import { AccessBar } from "../src/AccessBar.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  ASKS_READ_LINE,
  ConnectForm,
  NEW_ASKS_READ_LINE,
  PLAIN_ASKS_WHY,
  READ_MEANS,
  TAILSCALE_FULL_LINE,
} from "../src/ConnectScreen.tsx";
import { PROFILE_LINE, TAILSCALE_COMMAND, tailscaleHost } from "../src/tailscale.ts";

const full: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
// A private address is built from its parts: no tracked file carries one (`test/addresses.test.ts`).
const ip = (...parts: number[]) => parts.join(".");
const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const LAN = "ws://openclaw-box.lan:18789";
const READ = ["operator.read"];
const WRITE = ["operator.read", "operator.write"];

function provide(info: HostInfo, child: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(BridgeProvider, { bridge: { info } as ClawtrateBridge, children: child }),
  );
}

/** The form with `typed` in the address field, over a connection at `at` asking for `asked`. */
function form(typed: string, { info = full, at = typed, asked = [] as string[] } = {}): string {
  return provide(
    info,
    createElement(ConnectForm, {
      info,
      connection: { ...initialState.connection, gatewayUrl: at, requestedScopes: asked },
      draft: { address: typed, token: null },
      setDraft: () => {},
    }),
  );
}

const button = (html: string) => /<button type="submit"[^>]*>([^<]*)<\/button>/.exec(html)?.[1];
const warning = (html: string) =>
  /<p class="form-warning"[^>]*data-testid="plain-address-warning">(.*?)<\/p>/.exec(html)?.[1];
/** The grey line, without its "i". */
const line = (html: string) =>
  /<div class="asks-read" data-testid="asks-read"><p>(.*?) <button/.exec(html)?.[1];
/** What sits behind the "i": the card, hidden until it opens. */
const card = (html: string) => {
  const at = html.indexOf('<div class="info-tip-card" id="asks-read-');
  return at < 0 ? null : html.slice(at);
};

describe("F-002: the address form at a plain ws:// address", () => {
  it("keeps the amber warning for the unprotected connection alone", () => {
    const html = form(LAN);
    expect(warning(html)).toBe(
      "This connection isn&#x27;t protected: unless the network between the two computers protects it, anyone on the path can read it, the gateway token included, and take over the session. Use a secure address (wss://) if the gateway has one.",
    );
    // The access line is grey, outside the warning, above Connect.
    expect(html.indexOf('data-testid="asks-read"')).toBeGreaterThan(
      html.indexOf('data-testid="plain-address-warning"'),
    );
    expect(html.indexOf('data-testid="asks-read"')).toBeLessThan(
      html.indexOf('<div class="actions">'),
    );
    for (const url of ["wss://gateway.example", "ws://127.0.0.1:18789", "ws://localhost:18789"]) {
      expect(form(url), url).not.toContain('data-testid="plain-address-warning"');
      expect(form(url), url).not.toContain('data-testid="asks-read"');
    }
  });

  it("says what a new pairing asks for where it can't tell what this device saved", () => {
    // Another address than the connection's: a pairing saved there may hold more.
    for (const html of [form(LAN), form(LAN, { at: "wss://gateway.example", asked: WRITE })]) {
      expect(line(html)).toBe(NEW_ASKS_READ_LINE);
      expect(button(html)).toBe("Connect a gateway");
    }
    expect(NEW_ASKS_READ_LINE).toBe("A new pairing at this address asks for read access only.");
  });

  it("says Connect read-only where the client asks for read at this address, in any spelling", () => {
    for (const typed of [LAN, "ws://OpenClaw-Box.LAN:18789/", ` ${LAN} `]) {
      const html = form(typed, { at: LAN, asked: READ });
      expect(button(html), typed).toBe("Connect read-only");
      expect(line(html), typed).toBe(escaped(ASKS_READ_LINE));
    }
  });

  it("says nothing of read-only where a saved write grant is reached by an equivalent address", () => {
    for (const [typed, at] of [
      [LAN, LAN],
      ["ws://OpenClaw-Box.LAN:18789/", LAN],
      [`  ${LAN}/  `, LAN],
      ["ws://openclaw-box.lan:80/", "ws://openclaw-box.lan"],
    ] as const) {
      const html = form(typed, { at, asked: WRITE });
      expect(button(html), typed).toBe("Connect a gateway");
      expect(html, typed).not.toContain('data-testid="asks-read"');
      // The connection isn't protected all the same.
      expect(warning(html), typed).toBeTruthy();
    }
  });

  it("puts what read access means, and from a Tailscale address the way to full control, behind the i", () => {
    expect(TAILSCALE_COMMAND).toBe(
      "openclaw config set gateway.bind loopback && openclaw config set gateway.tailscale.mode serve && openclaw gateway restart",
    );
    for (const url of [
      `ws://${ip(100, 64, 0, 1)}:18789`,
      `ws://${ip(100, 127, 255, 254)}:18789`,
      "ws://box.tail1234.ts.net:18789",
    ]) {
      const html = form(url);
      const behind = card(html);
      expect(html, url).toContain('aria-label="About read access"');
      expect(behind, url).toContain('role="note" hidden=""');
      expect(behind, url).toContain(escaped(READ_MEANS));
      expect(behind, url).toContain(escaped(PLAIN_ASKS_WHY));
      expect(behind, url).toContain(escaped(TAILSCALE_FULL_LINE));
      expect(behind, url).toContain(`<code>${escaped(TAILSCALE_COMMAND)}</code>`);
      expect(behind, url).toContain('aria-label="Copy command"');
      expect(behind, url).toContain(escaped(PROFILE_LINE));
      // Nothing of it before the card: the line and the warning stay short.
      expect(html.slice(0, html.indexOf(behind!)), url).not.toContain(TAILSCALE_COMMAND);
    }
    for (const url of [
      `ws://${ip(192, 168, 1, 20)}:18789`,
      "ws://100.128.0.1:18789",
      "ws://100.63.255.255:18789",
      "ws://gateway.example:18789",
    ])
      expect(form(url), url).not.toContain('data-testid="tailscale-way"');
    // Where a secure address would ask for read too, it offers neither the reason nor the way.
    const readHost = form(`ws://${ip(100, 64, 0, 1)}:18789`, {
      info: { ...full, fullControl: false },
    });
    expect(card(readHost)).toContain(escaped(READ_MEANS));
    expect(readHost).not.toContain(escaped(PLAIN_ASKS_WHY));
    expect(readHost).not.toContain('data-testid="tailscale-way"');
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

describe("F-002: what Connect asks for, as the client decides it", () => {
  it("is the connection's own scopes at its address in any spelling Connect saves the same", () => {
    const connection = { gatewayUrl: LAN, requestedScopes: WRITE };
    for (const typed of [LAN, `${LAN}/`, "WS://OPENCLAW-BOX.LAN:18789", ` ${LAN}`])
      expect(scopesAskedAt(typed, connection), typed).toEqual(WRITE);
    expect(
      scopesAskedAt("ws://box.example:80/", {
        gatewayUrl: "ws://box.example",
        requestedScopes: READ,
      }),
    ).toEqual(READ);
  });

  it("is unknown at another address, before the client has chosen, and for an address it refuses", () => {
    const connection = { gatewayUrl: LAN, requestedScopes: WRITE };
    for (const typed of ["ws://openclaw-box.lan:18790", "wss://openclaw-box.lan:18789", "", "nope"])
      expect(scopesAskedAt(typed, connection), typed).toBeNull();
    expect(scopesAskedAt(LAN, { gatewayUrl: LAN, requestedScopes: [] })).toBeNull();
    expect(scopesAskedAt(LAN, { gatewayUrl: null, requestedScopes: WRITE })).toBeNull();
  });
});

describe("F-002: a connection at a plain ws:// address says what Clawtrate asks for there", () => {
  const connected = (
    gatewayUrl: string,
    requestedScopes: string[] = READ,
    scopes: string[] = READ,
  ): ConnectionState => ({
    ...initialState.connection,
    status: "connected",
    gatewayUrl,
    requestedScopes,
    scopes,
    canWrite: scopes.includes("operator.write"),
  });
  const bar = (connection: ConnectionState, info: HostInfo = full) =>
    provide(info, createElement(AccessBar, { bot: "Otto", connection, info }));

  it("gives the read-only bar one grey line, with the way to full control behind its i", () => {
    expect(ASKS_READ_LINE).toBe("Clawtrate asks this gateway for read access only.");
    const lan = bar(connected(LAN));
    expect(line(lan)).toBe(escaped(ASKS_READ_LINE));
    expect(card(lan)).toContain(escaped(PLAIN_ASKS_WHY));
    expect(lan).not.toContain('data-testid="tailscale-way"');
    const tailnet = bar(connected(`ws://${ip(100, 101, 102, 103)}:18789`));
    expect(line(tailnet)).toBe(escaped(ASKS_READ_LINE));
    expect(card(tailnet)).toContain(`<code>${escaped(TAILSCALE_COMMAND)}</code>`);
    // Not drawn as a warning, and never a cause for the gateway's grant.
    expect(lan).not.toContain("form-warning");
    expect(lan).not.toContain("because its address");
  });

  it("says it only where the client asked for no write at a plain ws:// address", () => {
    // A saved grant asking for more than read: not "read access only", whatever was granted.
    expect(asksReadAtPlain(connected(LAN, ["operator.read", "operator.approvals"]), full)).toBe(
      false,
    );
    // A saved grant asked for write, and the gateway granted read alone: the ask wasn't read.
    expect(asksReadAtPlain(connected(LAN, WRITE, READ), full)).toBe(false);
    expect(bar(connected(LAN, WRITE, READ))).not.toContain('data-testid="asks-read"');
    for (const url of ["wss://gateway.example", "ws://127.0.0.1:18789"])
      expect(bar(connected(url)), url).not.toContain('data-testid="asks-read"');
    // Where a secure address would ask for read too, the line would add nothing.
    expect(asksReadAtPlain(connected(LAN), { ...full, fullControl: false })).toBe(false);
    expect(asksReadAtPlain(connected(LAN), { ...full, readOnly: true })).toBe(false);
    expect(asksReadAtPlain(connected(LAN, []), full)).toBe(false);
    expect(asksReadAtPlain(connected(LAN), full)).toBe(true);
  });
});
