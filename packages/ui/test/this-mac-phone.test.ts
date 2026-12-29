// Connect a phone on this Mac's own engine, over the same Wi-Fi: when it is offered, the sheet's
// Wi-Fi row (panel 4 for the same Wi-Fi) as it turns on and when it can't, the code's line, the
// phone that joined with it (panel 2), and the Sharing card. Every address, code and pin is made up.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type TailscaleProblem,
  type TunnelState,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  JoinedPanel,
  PhoneCodeSheet,
  marksOnOf,
  PHONE_SHEET_WORDS,
  type ShownPhoneCode,
} from "../src/PhoneCodeSheet.tsx";
import { KEY_WORDS, keyLine } from "../src/EngineKey.tsx";
import {
  computerName,
  joinedWith,
  knownProblem,
  PhoneRow,
  problemLine,
  ThisMacPhoneCards,
  ThisMacSharing,
  TurnOffSharingBody,
  WIFI_WORDS,
  AddressFields,
  addressReady,
  knownTailscale,
  linkHost,
  phoneOffered,
  TAILSCALE_WORDS,
  tailscaleLine,
  tailscaleOffered,
  tailscaleOffLine,
  TurnOffTailscaleBody,
  WifiOffer,
  wifiOffered,
  type TailscaleOffStep,
  type TailscaleStep,
  type WifiScreen,
} from "../src/ThisMacPhone.tsx";

const desktop: HostInfo = { kind: "desktop", version: "test" };
const ADDRESS = [192, 168, 1, 20].join(".");
const PIN = "madeupPIN".padEnd(42, "q") + "A";
const LINK = `clawtrate://pair?host=${ADDRESS}%3A4791&code=MADEUPCODEABCDEFGHIJ&pin=${PIN}`;
const EXPIRES = Date.UTC(2026, 11, 10, 14, 46);

/** The owner's connection, with `extra` over it and the fields `without` names left out. */
const owner = (
  extra: Partial<ConnectionState> = {},
  without: (keyof ConnectionState)[] = [],
): ConnectionState => {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    engine: true,
    computer: "this Mac",
    gatewayName: "homelab.local",
    scopes: ["read", "operate", "manage", "owner"],
    canManage: true,
    lan: { on: false, listening: false },
    ...extra,
  };
  for (const key of without) delete connection[key];
  return connection;
};

function render(element: ReactElement, connection: ConnectionState = owner()): string {
  const state: ClawtrateState = { ...initialState, connection };
  const bridge = {
    info: desktop,
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }))
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

const offer = (screen: WifiScreen) =>
  render(createElement(WifiOffer, { screen, here: "this Mac", onTurnOn() {}, onClose() {} }));

const wifiCode: ShownPhoneCode = {
  link: LINK,
  qr: LINK,
  leads: { kind: "wifi", computer: "homelab" },
  expiresAtMs: EXPIRES,
};

const sheet = (
  code: ShownPhoneCode,
  joined: { deviceId: string; name: string } | null = null,
  making = false,
) =>
  render(
    createElement(PhoneCodeSheet, {
      code,
      machine: "this Mac",
      joined,
      making,
      onNewCode() {},
      onRemove: async () => "removed" as const,
      onClose() {},
    }),
  );

describe("a phone on the same Wi-Fi as this Mac", () => {
  it("is offered only to the desktop app as its own engine's owner, where the engine can listen there", () => {
    expect(wifiOffered(desktop, owner())).toBe(true);
    expect(wifiOffered({ kind: "web" }, owner())).toBe(false);
    expect(wifiOffered(desktop, owner({}, ["lan"]))).toBe(false);
    expect(wifiOffered(desktop, owner({ scopes: ["read", "operate", "manage"] }))).toBe(false);
    expect(wifiOffered(desktop, owner({}, ["engine"]))).toBe(false);
    expect(wifiOffered(desktop, owner({ status: "reconnecting" }))).toBe(false);
    const other = { name: "studio", host: "studio.example.net", current: true, here: "this Mac" };
    expect(wifiOffered(desktop, owner({ otherComputer: other }))).toBe(false);
    expect(wifiOffered(desktop, owner({ otherComputer: { ...other, current: false } }))).toBe(true);
  });

  it("without Tailscale, panel 4 is the same Wi-Fi, with its line, Turn on and its i", () => {
    const html = offer({ kind: "offer" });
    expect(html).toContain("It needs a way to reach this Mac.");
    expect(html).toContain("On the same Wi-Fi");
    expect(html).toContain("Connects when it's on the same Wi-Fi as this Mac.");
    expect(html).toContain(
      "Away from this Wi-Fi it can't reach this Mac. With Tailscale it can, from anywhere.",
    );
    expect(html).toContain(">Turn on</button>");
    expect(html).not.toContain("Turning on…");
  });

  it("reads Turning on… on the row's button while it turns on, with nothing else to press", () => {
    const html = offer({ kind: "turning" });
    expect(html).toContain("Turning on…</button>");
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toContain(">Turn on</button>");
    expect(html).not.toContain("Try again");
  });

  it("says each failure in the table's words, never the engine's, each with Try again", () => {
    const lines = {
      "port-taken":
        "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
      "no-network":
        "This Mac isn't on a Wi-Fi or local network right now. Join one, then press Try again.",
      failed: "Clawtrate couldn't turn this on. Press Try again.",
    };
    const answers = [
      { kind: "port-taken", port: 4791 },
      { kind: "no-network" },
      { kind: "failed" },
    ] as const;
    for (const answer of answers) {
      expect(problemLine(answer, "this Mac")).toBe(lines[answer.kind]);
      const html = offer({ kind: "problem", answer });
      expect(html).toContain(lines[answer.kind]);
      expect(html).toContain(">Try again</button>");
    }
  });

  it("says where a Wi-Fi code leads by this Mac's name, and a Tailscale code by its name", () => {
    // The time is kept whole: no space in it a line could break at.
    const at = new Date(EXPIRES)
      .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      .replace(/\s/g, "\u00a0");
    expect(at).not.toMatch(/[ \u202f]/);
    expect(computerName(owner())).toBe("homelab");
    expect(computerName(owner({ gatewayName: null }))).toBe("this Mac");
    const html = sheet(wifiCode);
    expect(html).toContain("Connect a phone or computer");
    expect(html).toContain("Scan this with Clawtrate on your iPhone");
    expect(html).toContain(`It leads to homelab on your Wi-Fi. Expires at ${at}.`);
    expect(html).toContain(">Copy code</button>");
    expect(html).toContain(">Make a new code</button>");
    const tailscale = sheet({
      ...wifiCode,
      leads: { kind: "tailscale", host: "studio.tailnet.example" },
    });
    expect(tailscale).toContain(
      `It leads to studio.tailnet.example, a Tailscale name. Expires at ${at}.`,
    );
    const typed = sheet({ ...wifiCode, leads: { kind: "address", host: "mac.example.com" } });
    expect(typed).toContain(`It leads to mac.example.com, the address you gave. Expires at ${at}.`);
    // None of the gateway's approving parts.
    expect(html).not.toContain("The phone will ask to");
  });

  it("never shows the pin: only the code's QR and Copy carry it", () => {
    const html = sheet(wifiCode);
    expect(html).not.toContain(PIN);
    expect(html).not.toContain(LINK);
    expect(html).not.toContain(ADDRESS);
  });

  it("turns to panel 2 for the phone that joined with the code on screen, and no other", () => {
    const joined = { codeId: "code-1", deviceId: "device-1", name: "iPhone" };
    expect(joinedWith(joined, "code-1")).toEqual({ deviceId: "device-1", name: "iPhone" });
    expect(joinedWith(joined, "code-2")).toBeNull();
    expect(joinedWith(joined, undefined)).toBeNull();
    expect(joinedWith(undefined, "code-1")).toBeNull();
    const html = sheet(wifiCode, { deviceId: "device-1", name: "iPhone" });
    expect(html).toContain("iPhone is connected");
    expect(html).toContain("It can do everything in Clawtrate on this Mac.");
    expect(html).toContain("If that wasn't yours, remove it.");
    expect(html).toContain(">Remove</button>");
    expect(html).toContain(">Done</button>");
    expect(html).not.toContain(PHONE_SHEET_WORDS.scan);
  });

  it("#3617: a phone that will wait is told where to mark it, by the name it lists this computer by; any other keeps its words", () => {
    const phone = { deviceId: "device-1", name: "iPhone" };
    const waits = { ...wifiCode, marksOn: marksOnOf({ waitsForMark: true }, owner()) };
    const code = sheet(waits);
    expect(code).toContain(
      "Once it has joined, open Settings › Computers › homelab on the iPhone and tap Mark as yours.",
    );
    const joined = sheet(waits, phone);
    expect(joined).toContain(
      "It shows your bots once it's marked as yours. On the iPhone, open Settings › Computers › homelab and tap Mark as yours.",
    );
    expect(joined).not.toContain("It can do everything");
    // A computer that told no name is left out of the way there.
    const unnamed = { ...waits, marksOn: marksOnOf({ waitsForMark: true }, { gatewayName: null }) };
    expect(sheet(unnamed)).toContain("open Settings › Computers on the iPhone and tap");
    // An engine that says nothing, as one before this, leaves the sheet as it is.
    const plain = { ...wifiCode, marksOn: marksOnOf({}, owner()) };
    for (const html of [sheet(plain), sheet(plain, phone)]) expect(html).not.toContain("as yours");
    expect(sheet(plain, phone)).toContain("It can do everything in Clawtrate on this Mac.");
  });

  it("shows Sharing while the Wi-Fi is on, with Turn off sharing…, and none while it's off", () => {
    const cards = (lan: NonNullable<ConnectionState["lan"]>) =>
      render(
        createElement("div", null, [
          createElement(ThisMacPhoneCards, {
            key: 1,
            connection: owner({ lan }),
            owner: "engine-a",
            ask: 0,
            onAsked: () => {},
          }),
          createElement(ThisMacSharing, { key: 2, connection: owner({ lan }) }),
        ]),
        owner({ lan }),
      );
    const off = cards({ on: false, listening: false });
    expect(off).toContain(WIFI_WORDS.phone);
    expect(off).toContain("Makes a setup code to scan or copy.");
    expect(off).toContain(">Make a code</button>");
    expect(off).not.toContain("Reachable on your Wi-Fi");
    const on = cards({ on: true, listening: true });
    expect(on).toContain("Reachable on your Wi-Fi");
    expect(on).toContain("Devices on the same Wi-Fi as this Mac.");
    expect(on).toContain(">Turn off sharing…</button>");
  });

  it("asks before turning sharing off, in the table's words", () => {
    expect(WIFI_WORDS.turnOffTitle).toBe("Turn off sharing?");
    expect(WIFI_WORDS.turnOffLine("this Mac")).toBe(
      "Every phone and other app is removed, and this Mac can no longer be reached from them. Each needs a new setup code afterwards.",
    );
  });

  it("stays open when Turn off sharing failed, says so, and offers Try again beside Cancel", () => {
    const body = (state: "asking" | "busy" | "failed") =>
      render(
        createElement(TurnOffSharingBody, {
          here: "this Mac",
          state,
          onCancel() {},
          onTurnOff() {},
        }),
      );
    const asking = body("asking");
    expect(asking).toContain(">Turn off sharing</button>");
    expect(asking).not.toContain("Couldn't turn off sharing.");
    const failed = body("failed");
    expect(failed).toContain("Couldn't turn off sharing. It may still be on. Press Try again.");
    expect(failed).toContain(">Try again</button>");
    expect(failed).toContain(">Cancel</button>");
    expect(failed).not.toContain(">Turn off sharing</button>");
  });

  it("keeps panel 2 open when Remove failed, says so, and offers Try again", () => {
    const panel = (removal: "removing" | "failed" | null) =>
      render(
        createElement(JoinedPanel, {
          phone: { deviceId: "device-1", name: "iPhone" },
          machine: "this Mac",
          removal,
          onRemove() {},
          onDone() {},
        }),
      );
    expect(panel(null)).toContain("If that wasn't yours, remove it.");
    const failed = panel("failed");
    expect(failed).toContain("Couldn't remove iPhone. It may still be connected. Press Try again.");
    expect(failed).toContain(">Try again</button>");
    expect(failed).toContain("iPhone is connected");
    expect(failed).toContain(">Done</button>");
    expect(failed).not.toContain("If that wasn't yours, remove it.");
  });

  it("reads Making a code… while a code is made, on the row and on the sheet", () => {
    const row = (making: boolean) => render(createElement(PhoneRow, { making, onPress() {} }));
    expect(row(false)).toContain(">Make a code</button>");
    expect(row(true)).toContain(">Making a code…</button>");
    expect(row(true)).toContain('aria-disabled="true"');
    expect(sheet(wifiCode, null, true)).toContain(">Making a code…</button>");
    expect(sheet(wifiCode, null, false)).toContain(">Make a new code</button>");
  });

  it("opens on the refusal it already knows while the Wi-Fi is on and doesn't listen", () => {
    expect(knownProblem({ on: true, listening: false, reason: "port-taken", port: 4791 })).toEqual({
      kind: "port-taken",
      port: 4791,
    });
    expect(knownProblem({ on: true, listening: false, reason: "no-certificate" })).toEqual({
      kind: "no-key",
      why: "gone",
    });
    expect(knownProblem({ on: true, listening: false, reason: "key-unreadable" })).toEqual({
      kind: "no-key",
      why: "unreadable",
    });
    expect(knownProblem({ on: true, listening: false, reason: "failed" })).toEqual({
      kind: "failed",
    });
    // Port taken with no port known is anything else.
    expect(knownProblem({ on: true, listening: false, reason: "port-taken" })).toEqual({
      kind: "failed",
    });
    expect(knownProblem({ on: true, listening: true })).toBeNull();
    expect(knownProblem({ on: false, listening: false })).toBeNull();
    expect(knownProblem({ on: true, listening: false })).toBeNull();
    expect(knownProblem(undefined)).toBeNull();
    const html = offer({ kind: "problem", answer: { kind: "port-taken", port: 4791 } });
    expect(html).toContain(
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    );
    expect(html).toContain(">Try again</button>");
  });

  it("says in grey on the Sharing card that the Wi-Fi isn't reachable, with why", () => {
    const lan = { on: true, listening: false, reason: "port-taken" as const, port: 4791 };
    const html = render(
      createElement(ThisMacSharing, { connection: owner({ lan }) }),
      owner({ lan }),
    );
    expect(html).toContain("Not reachable on your Wi-Fi right now.");
    expect(html).toContain('data-state="not-listening"');
    expect(html).toContain(
      "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.",
    );
    expect(html).not.toContain("Reachable on your Wi-Fi<");
    expect(html).toContain(">Turn off sharing…</button>");
  });

  it("says what stopped it in a plain grey line, never a red box, keeping its alert", () => {
    const problem = offer({ kind: "problem", answer: { kind: "failed" } });
    const off = render(
      createElement(TurnOffSharingBody, {
        here: "this Mac",
        state: "failed",
        onCancel() {},
        onTurnOff() {},
      }),
    );
    const removal = render(
      createElement(JoinedPanel, {
        phone: { deviceId: "device-1", name: "iPhone" },
        machine: "this Mac",
        removal: "failed",
        onRemove() {},
        onDone() {},
      }),
    );
    for (const html of [problem, off, removal]) {
      expect(html).toContain('class="phone-stop" role="alert"');
      expect(html).not.toContain("form-error");
    }
  });

  it("offers Try again on the Sharing card while the Wi-Fi is on and not listening, and only then", () => {
    const card = (lan: NonNullable<ConnectionState["lan"]>) =>
      render(createElement(ThisMacSharing, { connection: owner({ lan }) }), owner({ lan }));
    const stopped = card({ on: true, listening: false, reason: "port-taken", port: 4791 });
    expect(stopped).toContain(">Try again</button>");
    expect(stopped).toContain(">Turn off sharing…</button>");
    expect(card({ on: true, listening: true })).not.toContain("Try again");
  });

  it("folds the typed secure address under the Wi-Fi, as panel 4 had it", () => {
    const folded = offer({ kind: "offer" });
    expect(folded).toContain('aria-expanded="false"');
    expect(folded).toContain("Have a secure address?");
    expect(folded).not.toContain("A secure address for this Mac, if you have one");
    const fields = (text: string, state: "busy" | "failed" | null = null) =>
      render(
        createElement(AddressFields, {
          here: "this Mac",
          text,
          state,
          onText() {},
          onMake() {},
          onNewKey() {},
        }),
      );
    const empty = fields("");
    expect(empty).toContain('placeholder="A secure address for this Mac, if you have one"');
    expect(empty).toContain("It must start with https:// and lead to this Mac.");
    expect(empty).toContain('aria-disabled="true">Make a code</button>');
    expect(fields("https://mac.example.com")).toContain(">Make a code</button>");
    expect(fields("https://mac.example.com")).not.toContain('aria-disabled="true">Make a code');
    expect(fields("https://mac.example.com", "busy")).toContain(">Making a code…</button>");
    expect(fields("https://mac.example.com", "failed")).toContain(">Try again</button>");
    expect(fields("https://mac.example.com", "failed")).toContain(
      "Couldn't make a code. Press Try again.",
    );
    expect(addressReady("https://mac.example.com")).toBe(true);
    expect(addressReady("http://mac.example.com")).toBe(false);
    expect(addressReady("mac.example.com")).toBe(false);
    expect(addressReady("https://")).toBe(false);
  });
});

const TAILNET = "desk-pc.pictures-only.ts.net";
const idle: TunnelState = { looking: false, working: false, available: true, on: false };
const tunnelOn: TunnelState = { ...idle, on: true, ours: true };
/** This PC's engine: no local network, a tunnel. */
const pc = (tunnel: TunnelState = idle, extra: Partial<ConnectionState> = {}) =>
  owner({ computer: "this PC", gatewayName: "desk-pc", gatewayId: "engine-1", tunnel, ...extra }, [
    "lan",
  ]);

const withTailscale = (
  step: TailscaleStep,
  tunnel: TunnelState = idle,
  extra: { wifi?: boolean; busy?: boolean; here?: string } = {},
) =>
  render(
    createElement(WifiOffer, {
      screen: { kind: "offer" },
      here: extra.here ?? "this PC",
      wifi: extra.wifi ?? false,
      busy: extra.busy ?? false,
      tailscale: { step, tunnel, onPress() {} },
      onTurnOn() {},
      onClose() {},
    }),
  );

/** The `<button>` whose label is `label`, as markup. */
const button = (html: string, label: string) =>
  [...html.matchAll(/<button[^>]*>[^<]*<\/button>/g)]
    .map(([each]) => each)
    .find((each) => each.endsWith(`>${label}</button>`));

describe("#2112: a phone With Tailscale, on This PC and This Mac", () => {
  it("is offered on the desktop app's own engine wherever it has a tunnel, with or without Wi-Fi", () => {
    expect(tailscaleOffered(desktop, pc())).toBe(true);
    expect(phoneOffered(desktop, pc())).toBe(true);
    expect(wifiOffered(desktop, pc())).toBe(false);
    // This Mac: both.
    expect(phoneOffered(desktop, owner({ gatewayId: "engine-1", tunnel: idle }))).toBe(true);
    expect(tailscaleOffered(desktop, owner({ gatewayId: "engine-1", tunnel: idle }))).toBe(true);
    // Nowhere else: no tunnel (an engine before it, or a launch that isn't a person's own), the web
    // host, a paired device, no connection, or another computer's bots.
    expect(phoneOffered(desktop, owner({ gatewayId: "engine-1" }, ["lan", "tunnel"]))).toBe(false);
    expect(phoneOffered({ kind: "web" }, pc())).toBe(false);
    expect(phoneOffered(desktop, pc(idle, { scopes: ["read", "operate", "manage"] }))).toBe(false);
    expect(phoneOffered(desktop, pc(idle, { status: "reconnecting" }))).toBe(false);
    expect(phoneOffered(desktop, pc(idle, { gatewayId: null }))).toBe(false);
    const other = { name: "studio", host: "studio.example.net", current: true, here: "this PC" };
    expect(phoneOffered(desktop, pc(idle, { otherComputer: other }))).toBe(false);
  });

  it("on This PC, panel 4 is With Tailscale alone: its line, its i, and Turn on as the one filled button", () => {
    const html = withTailscale({ kind: "idle" });
    expect(html).toContain("It needs a way to reach this PC.");
    expect(html).not.toContain("On the same Wi-Fi");
    expect(html).toContain("With Tailscale");
    expect(html).toContain("Connects from anywhere when it uses Tailscale too.");
    expect(html).toContain(
      "Turn on adds one secure address for this PC to Tailscale. Only devices on your Tailscale network can reach it, and each still needs a setup code.",
    );
    expect(html).toContain('aria-label="About With Tailscale"');
    expect(button(html, "Turn on")).toContain('data-variant="primary"');
    expect(button(html, "Turn on")).toContain("data-b-focus");
    // The typed secure address stays where it was.
    expect(html).toContain("Have a secure address?");
  });

  it("on This Mac, the same Wi-Fi comes first and is the filled button; With Tailscale is grey beside it", () => {
    const html = withTailscale({ kind: "idle" }, idle, { wifi: true, here: "this Mac" });
    expect(html.indexOf("On the same Wi-Fi")).toBeLessThan(html.indexOf("With Tailscale"));
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
    const buttons = [...html.matchAll(/<button[^>]*>Turn on<\/button>/g)].map(([each]) => each);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('data-variant="primary"');
    expect(buttons[1]).not.toContain("data-variant");
  });

  it("reads each state on its button: Turn on, Make a code once on, and the busy words while asked", () => {
    expect(button(withTailscale({ kind: "idle" }), "Turn on")).toBeDefined();
    const on = withTailscale({ kind: "idle" }, tunnelOn);
    expect(on).toContain("It's on, so your devices can connect from anywhere with Tailscale.");
    expect(button(on, "Make a code")).not.toContain("aria-disabled");
    const turning = button(withTailscale({ kind: "busy" }), "Turning on…");
    expect(turning).toContain('aria-disabled="true"');
    expect(button(withTailscale({ kind: "busy" }, tunnelOn), "Making a code…")).toContain(
      'aria-disabled="true"',
    );
    // Another ask of the sheet, or the engine turning its entry on or off: it waits.
    expect(button(withTailscale({ kind: "idle" }, idle, { busy: true }), "Turn on")).toContain(
      'aria-disabled="true"',
    );
    expect(
      button(withTailscale({ kind: "idle" }, { ...idle, working: true }), "Turn on"),
    ).toContain('aria-disabled="true"');
  });

  it("says each failure in the table's words, with Try again, and never calls one a permission", () => {
    const lines: Record<TailscaleProblem, string> = {
      "not-found":
        "Tailscale isn't installed on this PC. Install it and sign in, then press Try again.",
      "not-signed-in": "Tailscale on this PC isn't signed in. Sign in, then press Try again.",
      "not-running": "Tailscale isn't running on this PC. Open it, then press Try again.",
      "no-https":
        "HTTPS certificates are off for your Tailscale network. Turn them on in Tailscale's admin console, then press Try again.",
      version: "Tailscale on this PC is too old. Update it, then press Try again.",
      "not-supported": "Clawtrate can't use Tailscale on this PC.",
      "no-port":
        "Tailscale on this PC already serves something else on ports 443, 8443 and 10000. Free one, then press Try again.",
      pending: "Tailscale is still adding the address. Press Try again in a moment.",
      slow: "Tailscale took too long to answer. Press Try again.",
      refused: "Clawtrate on this PC can't use Tailscale right now. Press Try again.",
      busy: "Clawtrate is still working on your last request. Press Try again in a moment.",
      failed: "Clawtrate couldn't reach Tailscale. Press Try again.",
    };
    for (const [reason, line] of Object.entries(lines) as [TailscaleProblem, string][]) {
      expect(tailscaleLine(reason, "this PC")).toBe(line);
      const html = withTailscale({ kind: "problem", reason });
      expect(html).toContain(
        `<p class="phone-stop" role="alert" data-testid="tailscale-problem">${line}</p>`,
      );
      expect(button(html, "Try again")).toBeDefined();
      expect(line.toLowerCase()).not.toMatch(/permission|allow|access/);
    }
  });

  it("#5752: says a missing key in the key's own words, with Try again only for one that can't be read", () => {
    for (const why of ["gone", "unreadable"] as const) {
      const html = withTailscale({ kind: "no-key", answer: { kind: "no-key", why } });
      expect(html).toContain(
        `<p class="phone-stop" role="alert" data-testid="tailscale-problem">${keyLine({ kind: "no-key", why })}</p>`,
      );
      expect(button(html, "Make a new key")).toBeDefined();
      expect(button(html, "Try again") !== undefined).toBe(why === "unreadable");
    }
  });

  it("opens on why the engine's last look says it can't, also while it looks again", () => {
    expect(knownTailscale({ ...idle, available: false, reason: "not-running" })).toEqual({
      kind: "problem",
      reason: "not-running",
    });
    expect(
      knownTailscale({ ...idle, looking: true, available: false, reason: "not-found" }),
    ).toEqual({ kind: "problem", reason: "not-found" });
    expect(knownTailscale({ ...idle, available: false })).toEqual({ kind: "idle" });
    expect(knownTailscale(idle)).toEqual({ kind: "idle" });
    expect(knownTailscale(undefined)).toEqual({ kind: "idle" });
  });

  it("says where its code leads by the Tailscale name, from the code's own link", () => {
    expect(linkHost(`clawtrate://pair?host=${TAILNET}&code=MADEUPCODEABCDEFGHIJ`)).toBe(TAILNET);
    expect(linkHost("clawtrate://pair?host=pc.example.ts.net%3A8443&code=X")).toBe(
      "pc.example.ts.net:8443",
    );
  });

  it("offers Connect a phone on This PC, and shows nothing of Sharing while Tailscale is off", () => {
    const html = render(
      createElement("div", null, [
        createElement(ThisMacPhoneCards, {
          key: 1,
          connection: pc(),
          owner: "engine-a",
          ask: 0,
          onAsked: () => {},
        }),
        createElement(ThisMacSharing, { key: 2, connection: pc() }),
      ]),
      pc(),
    );
    expect(html).toContain("Connect a phone or computer");
    expect(html).toContain(">Make a code</button>");
    expect(html).not.toContain("Sharing");
  });

  it("puts Tailscale on the Sharing card as its own line, with Turn off Tailscale… apart from Turn off sharing…", () => {
    const card = (connection: ConnectionState) =>
      render(createElement(ThisMacSharing, { connection }), connection);
    const on = card(pc(tunnelOn));
    expect(on).toContain("Reachable with Tailscale");
    expect(on).toContain("Devices on your Tailscale network.");
    expect(on).toContain(">Turn off Tailscale…</button>");
    expect(on).toContain(">Turn off sharing…</button>");
    expect(on).not.toContain("Wi-Fi");
    // Added outside Clawtrate: said so, and no Turn off for it.
    const theirs = card(pc({ ...tunnelOn, ours: false }));
    expect(theirs).toContain("Added outside Clawtrate, so Clawtrate leaves it on.");
    expect(theirs).not.toContain("Turn off Tailscale…");
    expect(theirs).toContain(">Turn off sharing…</button>");
    // While the engine turns it on or off, Turn off waits.
    expect(button(card(pc({ ...tunnelOn, working: true })), "Turn off Tailscale…")).toContain(
      'aria-disabled="true"',
    );
    // This Mac with both on: each way its own line, and one Turn off sharing….
    const both = card(
      owner({ gatewayId: "engine-1", lan: { on: true, listening: true }, tunnel: tunnelOn }),
    );
    expect(both).toContain("Reachable on your Wi-Fi");
    expect(both).toContain("Reachable with Tailscale");
    expect(both.match(/Turn off sharing…/g)).toHaveLength(1);
    expect(card(pc())).toBe("");
  });

  it("asks before Turn off Tailscale, says what came of it, and leaves an entry Clawtrate didn't make", () => {
    const body = (step: TailscaleOffStep) =>
      render(
        createElement(TurnOffTailscaleBody, {
          here: "this PC",
          step,
          onCancel() {},
          onTurnOff() {},
        }),
      );
    const asking = body({ kind: "asking" });
    expect(asking).toContain("Turn off Tailscale?");
    expect(asking).toContain(
      "Devices that connect with Tailscale can't reach this PC until you turn it on again. They aren't removed.",
    );
    expect(button(asking, "Turn off")).toContain('data-tone="danger"');
    expect(button(asking, "Cancel")).toBeDefined();
    expect(button(body({ kind: "busy" }), "Turn off")).toContain('aria-disabled="true"');
    const failed = body({ kind: "ended", answer: { kind: "failed", reason: "failed" } });
    expect(failed).toContain("Couldn't turn off Tailscale. It may still be on. Press Try again.");
    expect(button(failed, "Try again")).toBeDefined();
    expect(button(failed, "Cancel")).toBeDefined();
    const stopped = body({ kind: "ended", answer: { kind: "failed", reason: "not-running" } });
    expect(stopped).toContain("Tailscale isn't running on this PC. Open it, then press Try again.");
    for (const [entry, line] of [
      [
        "changed",
        "The address for this PC was changed outside Clawtrate, so Clawtrate left it as it is.",
      ],
      ["not-ours", "Clawtrate didn't add the address for this PC in Tailscale, so it left it on."],
    ] as const) {
      const left = body({ kind: "ended", answer: { kind: "left", entry } });
      expect(left).toContain(line);
      expect(button(left, "Close")).toBeDefined();
      expect(left).not.toContain("Try again");
      expect(left).not.toContain(">Turn off</button>");
    }
    expect(tailscaleOffLine({ kind: "failed", reason: "slow" }, "this PC")).toBe(
      TAILSCALE_WORDS.turnOffFailed,
    );
  });

  it("#2112: never says off while Tailscale may still add the address after Turn off: the card, the sheet and the question", () => {
    const line =
      "Tailscale may still add the address. If it does within two minutes of you turning it on, Clawtrate removes it.";
    const pending: TunnelState = { ...idle, offPending: true };
    const card = render(createElement(ThisMacSharing, { connection: pc(pending) }), pc(pending));
    expect(card).toContain("Turning off Tailscale…");
    expect(card).toContain(line);
    expect(card).not.toContain("Reachable with Tailscale");
    expect(card).not.toContain("Turn off Tailscale…");
    expect(card).toContain(">Turn off sharing…</button>");
    // The sheet says so in the row's line, and Turn on, the newer wish, stays.
    const sheet = withTailscale({ kind: "idle" }, pending);
    expect(sheet).toContain(line);
    expect(sheet).not.toContain("Connects from anywhere when it uses Tailscale too.");
    expect(button(sheet, "Turn on")).toBeDefined();
    // The question says so, with Close alone.
    const asked = render(
      createElement(TurnOffTailscaleBody, {
        here: "this PC",
        step: { kind: "ended", answer: { kind: "pending" } },
        onCancel() {},
        onTurnOff() {},
      }),
    );
    expect(asked).toContain(line);
    expect(button(asked, "Close")).toBeDefined();
    expect(asked).not.toContain("Try again");
    expect(asked).not.toContain(">Turn off</button>");
  });

  it("#2112: says behind its i that the address stays in Tailscale after Clawtrate quits", () => {
    expect(withTailscale({ kind: "idle" })).toContain(
      "The address stays in Tailscale after you quit Clawtrate, until you turn it off.",
    );
  });

  it.each(["gone", "unreadable"] as const)(
    "#2112: says on, and that no code can be made, while the engine's key is %s, with why under it",
    (why) => {
      const html = withTailscale({ kind: "no-key", answer: { kind: "no-key", why } }, tunnelOn);
      const line = html.indexOf("It's on, but Clawtrate can't make a code without its key.");
      expect(line).toBeGreaterThan(-1);
      expect(html.indexOf(KEY_WORDS.here[why])).toBeGreaterThan(line);
      expect(html).not.toContain("so your devices can connect from anywhere");
    },
  );
});
