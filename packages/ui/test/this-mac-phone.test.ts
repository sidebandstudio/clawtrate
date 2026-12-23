// Connect a phone on this Mac's own engine, over the same Wi-Fi: when it is offered, the sheet's
// Wi-Fi row (panel 4 for the same Wi-Fi) as it turns on and when it can't, the code's line, the
// phone that joined with it (panel 2), and the Sharing card. Every address, code and pin is made up.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  JoinedPanel,
  PhoneCodeSheet,
  PHONE_SHEET_WORDS,
  type ShownPhoneCode,
} from "../src/PhoneCodeSheet.tsx";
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
  WifiOffer,
  wifiOffered,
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
    expect(html).toContain("A phone needs a way to reach this Mac.");
    expect(html).toContain("On the same Wi-Fi");
    expect(html).toContain("Your phone connects when it's on the same Wi-Fi as this Mac.");
    expect(html).toContain(
      "Away from this Wi-Fi your phone can't reach this Mac. With Tailscale it can, from anywhere.",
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
        "Another program on this Mac is using port 4791. Close it, then press Try again.",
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
    expect(html).toContain("Connect a phone");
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
    expect(html).toContain("If that wasn't your phone, remove it.");
    expect(html).toContain(">Remove</button>");
    expect(html).toContain(">Done</button>");
    expect(html).not.toContain(PHONE_SHEET_WORDS.scan);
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
    expect(off).toContain("Makes a setup code to scan.");
    expect(off).toContain(">Make a code</button>");
    expect(off).not.toContain("Reachable on your Wi-Fi");
    const on = cards({ on: true, listening: true });
    expect(on).toContain("Reachable on your Wi-Fi");
    expect(on).toContain("Phones on the same Wi-Fi as this Mac.");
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
    expect(panel(null)).toContain("If that wasn't your phone, remove it.");
    const failed = panel("failed");
    expect(failed).toContain("Couldn't remove iPhone. It may still be connected. Press Try again.");
    expect(failed).toContain(">Try again</button>");
    expect(failed).toContain("iPhone is connected");
    expect(failed).toContain(">Done</button>");
    expect(failed).not.toContain("If that wasn't your phone, remove it.");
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
      "Another program on this Mac is using port 4791. Close it, then press Try again.",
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
      "Another program on this Mac is using port 4791. Close it, then press Try again.",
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
      "Couldn't make a code for your phone. Press Try again.",
    );
    expect(addressReady("https://mac.example.com")).toBe(true);
    expect(addressReady("http://mac.example.com")).toBe(false);
    expect(addressReady("mac.example.com")).toBe(false);
    expect(addressReady("https://")).toBe(false);
  });
});
