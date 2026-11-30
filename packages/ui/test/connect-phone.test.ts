// F-506: Connect a phone in Settings, Gateway (docs/design/setup.md §12): what each screen says,
// what the phone will be able to do before a code is made, the code with what holding it means,
// the loopback screen, a used and an expired code, and which waiting devices can be approved here.
import {
  FULL_SCOPES,
  initialDeviceRequests,
  initialState,
  INTERACTIVE_SCOPES,
  PHONE_CODE_HOLDING,
  type ClawtrateBridge,
  type ClawtrateState,
  type DeviceRequest,
  type DeviceRequestsState,
  type HostInfo,
  type PhoneCode,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  addressLine,
  BEYOND_CODE,
  ConnectPhoneBody,
  ConnectPhoneButton,
  EXPIRED_LINE,
  LOOPBACK_LINE,
  PHONE_SCOPES,
  PROFILE_LINE,
  STAYS_VALID,
  TAILSCALE_COMMAND,
  TAILSCALE_LINE,
  usedLine,
  withinCode,
  type PhoneScreen,
} from "../src/ConnectPhone.tsx";

const phoneHost: HostInfo = {
  kind: "desktop",
  version: "test",
  devGateway: null,
  setup: { look: true, pair: true, platform: "darwin", phone: true },
};
/** Plainly made up. */
const CODE: PhoneCode = {
  setupId: "setup-1",
  text: "made-up-code-for-pictures",
  qr: JSON.stringify({ setupCode: "made-up-code-for-pictures", access: "limited" }),
  expiresAtMs: Date.UTC(2026, 10, 30, 1, 30),
  address: { kind: "tailscale", host: "studio.tailnet.example" },
};
const request = (extra: Partial<DeviceRequest> = {}): DeviceRequest => ({
  requestId: "req-1",
  deviceId: "d".repeat(64),
  publicKey: "k".repeat(43),
  name: "Pat's phone",
  platform: "ios",
  app: "gateway-client · ui",
  remoteIp: null,
  origin: null,
  roles: ["operator"],
  scopes: [...INTERACTIVE_SCOPES],
  at: 1,
  blocked: null,
  choices: [],
  spent: false,
  deciding: false,
  ...extra,
});

function render(
  element: ReactElement,
  options: {
    info?: HostInfo;
    connection?: Partial<ClawtrateState["connection"]>;
    requests?: Partial<DeviceRequestsState>;
  } = {},
): string {
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      gatewayUrl: "wss://gateway.example",
      status: "connected",
      canAdmin: true,
      ...options.connection,
    },
    deviceRequests: { ...initialDeviceRequests, access: "admin", ...options.requests },
  };
  const bridge = {
    info: options.info ?? phoneHost,
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }))
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const screen = (shown: PhoneScreen, requests?: Partial<DeviceRequestsState>) =>
  render(
    createElement(ConnectPhoneBody, {
      gateway: "gateway.example",
      screen: shown,
      onMake: () => {},
      onRemove: () => {},
      onClose: () => {},
    }),
    requests ? { requests } : {},
  );
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
    ([, attributes, text]) => /aria-label="([^"]*)"/.exec(attributes!)?.[1] ?? text!,
  );

describe("F-506: the button", () => {
  it("shows on a host that makes codes, for a connected device with admin", () => {
    expect(buttons(render(createElement(ConnectPhoneButton)))).toEqual(["Connect a phone"]);
  });

  it("isn't offered without admin, unconnected, on a read-only host or a host without codes", () => {
    for (const html of [
      render(createElement(ConnectPhoneButton), { connection: { canAdmin: false } }),
      render(createElement(ConnectPhoneButton), { connection: { status: "connecting" } }),
      render(createElement(ConnectPhoneButton), { info: { ...phoneHost, readOnly: true } }),
      render(createElement(ConnectPhoneButton), {
        info: { kind: "web", version: "test", devGateway: null },
      }),
    ])
      expect(html).toBe("");
  });
});

describe("F-506: before a code is made", () => {
  it("says what the phone will be able to do, the four a limited code allows, and nothing more", () => {
    const html = screen({ kind: "offer", error: null });
    expect(PHONE_SCOPES).toEqual([
      "operator.read",
      "operator.write",
      "operator.approvals",
      "operator.questions",
    ]);
    expect(html).toContain("The phone will be able to");
    for (const words of [
      "Read bots, tasks and conversations",
      "Send messages and stop runs",
      "Decide what a bot asks to run",
      "Answer a bot's questions",
    ])
      expect(html).toContain(`<li>${words}</li>`);
    expect(html).not.toContain("Change the gateway's settings");
    expect(html).not.toContain("Approve and remove other devices");
    expect(html).toContain(
      "Make a code here, then scan or paste it in Clawtrate on the phone and approve the phone here. It connects to gateway.example.",
    );
    expect(buttons(html)).toEqual(["Make a code", "Close"]);
    // No code is on screen before one is made.
    expect(html).not.toContain("phone-qr");
  });

  it("says why no code was made when the gateway refused", () => {
    expect(screen({ kind: "offer", error: "missing scope: operator.admin" })).toContain(
      "Clawtrate couldn't make a code: missing scope: operator.admin",
    );
  });
});

describe("F-506: the code", () => {
  it("is a QR drawn here and the code, with when it expires, where it leads and what holding it means", () => {
    const html = screen({ kind: "made", code: CODE });
    expect(html).toContain('aria-label="QR code of the setup code"');
    expect(html).toContain(`<code>${CODE.text}</code>`);
    expect(html).toContain("Expires at ");
    expect(html).toContain("It leads to studio.tailnet.example, a Tailscale name.");
    expect(html).toContain(PHONE_CODE_HOLDING);
    expect(html).toContain(STAYS_VALID);
    expect(STAYS_VALID).toBe(
      "A setup code stays valid until it is used or expires, even after you close where it was shown.",
    );
    expect(buttons(html)).toEqual(["Copy code", "Done"]);
    expect(html).toContain("Waiting for the phone to ask.");
  });

  it("names each kind of address without promising the phone can reach it", () => {
    expect(addressLine({ kind: "tailscale", host: "a.tailnet.example" })).toBe(
      "It leads to a.tailnet.example, a Tailscale name.",
    );
    expect(addressLine({ kind: "encrypted", host: "gateway.example" })).toBe(
      "It leads to gateway.example, an encrypted address.",
    );
    expect(addressLine({ kind: "local", host: "studio.local" })).toBe(
      "It leads to studio.local, a local address that isn't encrypted until pairing.",
    );
  });

  it("isn't on screen once it has expired, or once it was used", () => {
    const expired = screen({ kind: "expired" });
    expect(expired).toContain(EXPIRED_LINE);
    expect(EXPIRED_LINE).toBe("This code has expired.");
    expect(buttons(expired)).toEqual(["Make a new code", "Close"]);
    const used = screen({
      kind: "used",
      use: { used: true, deviceId: "dev-1", name: "Spare tablet", uncertain: false },
      removal: "idle",
    });
    for (const html of [expired, used]) {
      expect(html).not.toContain(CODE.text);
      expect(html).not.toContain("phone-qr");
    }
  });
});

describe("F-506: a code that let a device in by itself", () => {
  it("names the device and offers Remove it", () => {
    const html = screen({
      kind: "used",
      use: { used: true, deviceId: "dev-1", name: "Spare tablet", uncertain: false },
      removal: "idle",
    });
    expect(html).toContain("This code let in Spare tablet (reported) without your approval.");
    expect(html).toContain("If that wasn't your phone, remove it.");
    expect(buttons(html)).toEqual(["Remove it", "Make a new code", "Close"]);
    expect(usedLine(null)).toBe(
      "This code let in a device that gave no name without your approval.",
    );
  });

  it("says it was removed, or why it couldn't be", () => {
    const use = { used: true as const, deviceId: "dev-1", name: null, uncertain: false };
    const removed = screen({ kind: "used", use, removal: "removed" });
    expect(removed).toContain("Removed. That device can no longer connect.");
    expect(buttons(removed)).toEqual(["Make a new code", "Close"]);
    expect(screen({ kind: "used", use, removal: { failed: "The gateway refused." } })).toContain(
      "Clawtrate couldn't remove it: The gateway refused. Remove it in Settings, Machines.",
    );
  });
});

describe("F-506: a gateway that listens only on its own computer", () => {
  it("makes no code and says how to reach it from a phone, as commands for the person to run", () => {
    const html = screen({ kind: "loopback" });
    expect(html).toContain(LOOPBACK_LINE);
    expect(LOOPBACK_LINE).toBe(
      "This gateway listens only on its own computer, so a phone can't reach it. No code was made.",
    );
    expect(html).toContain(TAILSCALE_LINE);
    expect(html).toContain(`<code>${TAILSCALE_COMMAND}</code>`);
    expect(TAILSCALE_COMMAND).toBe(
      "openclaw config set gateway.tailscale.mode serve && openclaw gateway restart",
    );
    expect(html).toContain(PROFILE_LINE);
    expect(html).not.toContain("phone-qr");
  });
});

describe("F-506: devices asking while the code is shown", () => {
  it("one within the code opens the approve sheet with its codes; one asking for more isn't approved here", () => {
    const within = request();
    const beyond = request({ requestId: "req-2", name: "Desk", scopes: [...FULL_SCOPES] });
    expect(withinCode(within)).toBe(true);
    expect(withinCode(beyond)).toBe(false);
    const html = screen({ kind: "made", code: CODE }, { requests: [within, beyond] });
    expect(html).toContain("Devices asking");
    expect(buttons(html)).toContain(
      '<span>Pat\'s phone (reported)</span><span class="device-request-seen">Compare codes</span>',
    );
    expect(html).toContain(`Desk (reported). ${BEYOND_CODE}`);
    expect(BEYOND_CODE).toBe("Asks for more than this code allows, so it isn't approved here.");
  });
});
