// F-506: Connect a phone in Settings, Gateway (docs/design/setup.md §12): what each screen says,
// what the phone will be able to do before a code is made, the code with what holding it means,
// the loopback screen, a used and an expired code, and which waiting devices can be approved here.
import {
  FULL_SCOPES,
  initialDeviceRequests,
  initialState,
  INTERACTIVE_SCOPES,
  MAX_PHONE_CODE_CHARS,
  MAX_PHONE_CODE_READ_FAILURES,
  PHONE_CODE_HOLDING,
  type ClawtrateBridge,
  type ClawtrateState,
  type DeviceRequest,
  type DeviceRequestsState,
  type HostInfo,
  type PhoneCode,
  type PhoneCodeRead,
  type PhoneStamp,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { toQR } from "toqr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { decisionWords, type SheetOutcome } from "../src/DeviceApproval.tsx";
import {
  addressLine,
  APPROVED_ELSEWHERE_LINE,
  APPROVED_LINE,
  BEYOND_CODE,
  ConnectPhoneBody,
  ConnectPhoneButton,
  ENDED_LINE,
  EXPIRED_LINE,
  FAILED_LINE,
  followedOf,
  followPhoneCode,
  LOOPBACK_LINE,
  MISMATCH_LINE,
  PHONE_CODE_POLL_MS,
  PHONE_SCOPES,
  phoneScreenAfter,
  PROFILE_LINE,
  REFUSED_LINE,
  REMOVE_FAILED_LINE,
  STAYS_VALID,
  stillLive,
  TAILSCALE_COMMAND,
  TAILSCALE_LINE,
  TAILSCALE_RUN_LINE,
  UNKNOWN_LINE,
  UNUSABLE_LINE,
  usedLine,
  withinCode,
  type PhoneEvent,
  type PhoneScreen,
} from "../src/ConnectPhone.tsx";

/** A command chip's text as it reads: its words, without the boxes that keep each whole. */
const commandText = (html: string) =>
  [...html.matchAll(/<code>(.*?)<\/code>/g)].map((match) => match[1]!.replace(/<[^>]+>/g, ""));

const phoneHost: HostInfo = {
  kind: "desktop",
  version: "test",
  devGateway: null,
  setup: { look: true, pair: true, platform: "darwin", phone: true },
};
/** Plainly made up. */
/** A marker standing for the gateway's words: it must never be drawn on this screen. */
const MARKER = "marker-of-the-gateway-words";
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
  originDigest: null,
  roles: ["operator"],
  scopes: [...INTERACTIVE_SCOPES],
  at: 1,
  repair: false,
  paired: null,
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
      gatewayId: "g",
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

describe("F-506: the row", () => {
  it("shows on a host that makes codes, for a connected device with admin", () => {
    // The Phone card's row: its name on the left, the page's one filled button, Show code.
    const html = render(createElement(ConnectPhoneButton));
    expect(html).toContain("Connect a phone");
    expect(buttons(html)).toEqual(["Show code"]);
  });

  it("isn't offered without admin, unconnected, before the gateway is named, on a read-only host or a host without codes", () => {
    for (const html of [
      render(createElement(ConnectPhoneButton), { connection: { canAdmin: false } }),
      // Each hello reads the gateway's identity anew: a code asked for before it is refused.
      render(createElement(ConnectPhoneButton), { connection: { gatewayId: null } }),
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
  it("says what the phone will ask for, the four a limited code allows, and nothing more", () => {
    const html = screen({ kind: "offer", error: null });
    expect(PHONE_SCOPES).toEqual([
      "operator.read",
      "operator.write",
      "operator.approvals",
      "operator.questions",
    ]);
    expect(html).toContain("The phone will ask to");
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

  it("says why no code was made in one fixed sentence by the kind of failure, never the gateway's words", () => {
    expect(REFUSED_LINE).toBe("The gateway didn't make a code.");
    expect(FAILED_LINE).toBe("Clawtrate couldn't make a code.");
    expect(screen({ kind: "offer", error: "refused" })).toContain(REFUSED_LINE);
    expect(screen({ kind: "offer", error: "failed" })).toContain(FAILED_LINE);
    // An answer of the gateway's carries no words to draw: the screen keeps only its kind.
    const refused = phoneScreenAfter(
      { kind: "asking" },
      { kind: "answer", answer: { kind: "refused" } },
    );
    expect(refused).toEqual({ kind: "offer", error: "refused" });
    expect(phoneScreenAfter({ kind: "asking" }, { kind: "failed" })).toEqual({
      kind: "offer",
      error: "failed",
    });
  });

  it("a code Clawtrate's phone would refuse is not shown: the screen says what address it needs", () => {
    const shown = phoneScreenAfter(
      { kind: "asking" },
      { kind: "answer", answer: { kind: "unusable-address" } },
    );
    expect(shown).toEqual({ kind: "unusable" });
    const html = screen(shown);
    expect(UNUSABLE_LINE).toBe(
      "A phone can reach this gateway only at an encrypted address or a Tailscale name, so no code is shown.",
    );
    expect(html).toContain(UNUSABLE_LINE);
    expect(html).not.toContain(LOOPBACK_LINE);
    expect(html).not.toContain("phone-qr");
    expect(buttons(html)).toEqual(["Close"]);
  });
});

describe("F-506: the code", () => {
  it("is a QR drawn here and the code, with when it expires, where it leads and what holding it means", () => {
    const html = screen({ kind: "made", code: CODE });
    expect(html).toContain('aria-label="QR code of the setup code"');
    expect(commandText(html)).toContain(CODE.text);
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

  it("the longest code taken can be drawn as a QR with its envelope", () => {
    const longest = "aB0-_".repeat(MAX_PHONE_CODE_CHARS).slice(0, MAX_PHONE_CODE_CHARS);
    const drawn = toQR(JSON.stringify({ setupCode: longest, access: "limited" }));
    expect(drawn.length).toBeGreaterThan(0);
  });

  it("names each kind of address without promising the phone can reach it", () => {
    expect(addressLine({ kind: "tailscale", host: "a.tailnet.example" })).toBe(
      "It leads to a.tailnet.example, a Tailscale name.",
    );
    expect(addressLine({ kind: "encrypted", host: "gateway.example" })).toBe(
      "It leads to gateway.example, an encrypted address.",
    );
  });

  it("isn't on screen once it has expired, or once it was used", () => {
    const expired = screen({ kind: "expired" });
    expect(expired).toContain(EXPIRED_LINE);
    expect(EXPIRED_LINE).toBe("This code has expired.");
    expect(buttons(expired)).toEqual(["Make a new code", "Close"]);
    const used = screen({
      kind: "used",
      setupId: "setup-1",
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
      setupId: "setup-1",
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
    const removed = screen({ kind: "used", setupId: "setup-1", use, removal: "removed" });
    expect(removed).toContain("Removed. That device can no longer connect.");
    expect(buttons(removed)).toEqual(["Make a new code", "Close"]);
    expect(REMOVE_FAILED_LINE).toBe(
      "Clawtrate couldn't remove it. Remove it in Settings, Computer, Paired devices.",
    );
    expect(screen({ kind: "used", setupId: "setup-1", use, removal: "failed" })).toContain(
      REMOVE_FAILED_LINE,
    );
  });

  it("Remove it's answer marks only the screen of the use it was for", () => {
    const use = { used: true as const, deviceId: "dev-1", name: null, uncertain: false };
    const newer = { used: true as const, deviceId: "dev-1", name: null, uncertain: false };
    const removing = phoneScreenAfter(
      { kind: "used", setupId: "setup-1", use, removal: "idle" },
      { kind: "removal", use, removal: "removing" },
    );
    expect(removing).toEqual({ kind: "used", setupId: "setup-1", use, removal: "removing" });
    // A late answer for an earlier screen never marks a newer one.
    const later: PhoneScreen = { kind: "used", setupId: "setup-2", use: newer, removal: "idle" };
    expect(phoneScreenAfter(later, { kind: "removal", use, removal: "removed" })).toBe(later);
    expect(
      phoneScreenAfter({ kind: "made", code: CODE }, { kind: "removal", use, removal: "removed" })
        .kind,
    ).toBe("made");
  });
});

describe("F-506: a gateway that listens only on its own computer", () => {
  it("makes no code and says how to reach it from a phone, as commands for the person to run", () => {
    const html = screen({ kind: "loopback" });
    expect(html).toContain(LOOPBACK_LINE);
    expect(LOOPBACK_LINE).toBe(
      "This gateway listens only on its own computer, so a phone can't reach it. No code was made.",
    );
    // One grey line on the screen; the command and the --profile line behind its "i".
    expect(html).toContain(`<p class="settings-note">${TAILSCALE_LINE} <button`);
    expect(html).toContain('aria-label="About Tailscale Serve"');
    const card = html.slice(html.indexOf('<div class="info-tip-card" id="phone-tailscale"'));
    expect(card).toContain('role="note" hidden=""');
    expect(card).toContain(TAILSCALE_RUN_LINE);
    expect(commandText(card)).toContain(TAILSCALE_COMMAND);
    expect(TAILSCALE_COMMAND).toBe(
      "openclaw config set gateway.bind loopback && openclaw config set gateway.tailscale.mode serve && openclaw gateway restart",
    );
    expect(card).toContain(PROFILE_LINE);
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

describe("F-506: a code leaves the screen", () => {
  const unused = { used: false as const };
  const use = { used: true as const, deviceId: "dev-1", name: "Spare tablet", uncertain: false };
  const other: PhoneCode = { ...CODE, setupId: "setup-2" };

  it("when a phone is approved here while it is shown, saying the phone is connected", () => {
    const after = phoneScreenAfter(
      { kind: "made", code: CODE },
      { kind: "approved", setupId: CODE.setupId },
    );
    expect(after).toEqual({
      kind: "approved",
      watch: { setupId: CODE.setupId, expiresAtMs: CODE.expiresAtMs },
    });
    // An approval's callback retires only the code it was shown with.
    const newer: PhoneScreen = { kind: "made", code: other };
    expect(phoneScreenAfter(newer, { kind: "approved", setupId: CODE.setupId })).toBe(newer);
    const html = screen(after);
    expect(APPROVED_LINE).toBe("The phone is connected.");
    expect(html).toContain(APPROVED_LINE);
    expect(html).not.toContain(CODE.text);
    expect(html).not.toContain("phone-qr");
    expect(buttons(html)).toEqual(["Make a new code", "Close"]);
  });

  it("when its use can't be read the bound's times in a row, saying so; a good read starts again", () => {
    expect(MAX_PHONE_CODE_READ_FAILURES).toBe(3);
    let now: PhoneScreen = { kind: "made", code: CODE };
    for (let i = 1; i < MAX_PHONE_CODE_READ_FAILURES; i++)
      now = phoneScreenAfter(now, { kind: "unread", setupId: CODE.setupId });
    expect(now.kind).toBe("made");
    // A read that answers resets the count.
    now = phoneScreenAfter(now, { kind: "use", setupId: CODE.setupId, use: unused });
    for (let i = 1; i < MAX_PHONE_CODE_READ_FAILURES; i++)
      now = phoneScreenAfter(now, { kind: "unread", setupId: CODE.setupId });
    expect(now.kind).toBe("made");
    // The third failed read in a row.
    now = phoneScreenAfter(now, { kind: "unread", setupId: CODE.setupId });
    expect(now).toEqual({ kind: "unknown" });
    const html = screen(now);
    expect(UNKNOWN_LINE).toBe(
      "Clawtrate can no longer tell whether this code was used, so it isn't shown any more.",
    );
    expect(html).toContain(UNKNOWN_LINE);
    expect(html).not.toContain(CODE.text);
  });

  it("when the connection it came from is no longer the live one", () => {
    const after = phoneScreenAfter({ kind: "made", code: CODE }, { kind: "gone" });
    expect(after).toEqual({ kind: "ended" });
    expect(ENDED_LINE).toBe(
      "The connection this code came from has ended, so the code isn't shown any more.",
    );
    expect(screen(after)).toContain(ENDED_LINE);
    const stamp = { gatewayId: "g", target: 3, hello: 7 };
    const connection = { status: "connected", gatewayId: "g", target: 3, hello: 7 };
    expect(stillLive(stamp, connection)).toBe(true);
    // A reconnect to the same gateway is another connection, whatever the clock said; so is
    // another gateway or target.
    expect(stillLive(stamp, { ...connection, hello: 8 })).toBe(false);
    expect(stillLive(stamp, { ...connection, gatewayId: "h" })).toBe(false);
    expect(stillLive(stamp, { ...connection, target: 4 })).toBe(false);
    expect(stillLive(stamp, { ...connection, status: "connecting" })).toBe(false);
    expect(stillLive({ ...stamp, hello: 0 }, { ...connection, hello: 0 })).toBe(false);
  });

  it("when it is used or expires; an answer about another code changes nothing", () => {
    const shown: PhoneScreen = { kind: "made", code: CODE };
    expect(phoneScreenAfter(shown, { kind: "use", setupId: CODE.setupId, use })).toEqual({
      kind: "used",
      setupId: CODE.setupId,
      use,
      removal: "idle",
    });
    expect(phoneScreenAfter(shown, { kind: "expired", setupId: CODE.setupId })).toEqual({
      kind: "expired",
    });
    for (const event of [
      { kind: "use", setupId: other.setupId, use },
      { kind: "expired", setupId: other.setupId },
      { kind: "unread", setupId: other.setupId },
    ] as const)
      expect(phoneScreenAfter(shown, event)).toBe(shown);
  });

  it("when any device is approved while it is shown, wherever, saying so and offering another", () => {
    const made = phoneScreenAfter(
      { kind: "asking" },
      { kind: "answer", answer: { kind: "made", code: CODE }, approvals: 4 },
    );
    expect(made).toEqual({ kind: "made", code: CODE, approvals: 4 });
    expect(phoneScreenAfter(made, { kind: "approvals", count: 4 })).toBe(made);
    const after = phoneScreenAfter(made, { kind: "approvals", count: 5 });
    expect(after).toEqual({
      kind: "approved-elsewhere",
      watch: { setupId: CODE.setupId, expiresAtMs: CODE.expiresAtMs },
    });
    const html = screen(after);
    expect(APPROVED_ELSEWHERE_LINE).toBe(
      "A device was approved while this code was shown, so the code isn't shown any more.",
    );
    expect(html).toContain(APPROVED_ELSEWHERE_LINE);
    expect(html).not.toContain(CODE.text);
    expect(html).not.toContain("phone-qr");
    expect(buttons(html)).toEqual(["Make a new code", "Close"]);
  });
});

describe("F-506: a code that disagrees with its answer", () => {
  it("is not shown, and the screen says so in one sentence", () => {
    const after = phoneScreenAfter(
      { kind: "asking" },
      { kind: "answer", answer: { kind: "mismatch" } },
    );
    expect(after).toEqual({ kind: "mismatch" });
    const html = screen(after);
    expect(MISMATCH_LINE).toBe(
      "The gateway's answer didn't agree with its own code, so no code is shown.",
    );
    expect(html).toContain(MISMATCH_LINE);
    expect(html).not.toContain("phone-qr");
    expect(buttons(html)).toEqual(["Close"]);
  });

  it("the host's kinds of failure are one fixed sentence too", () => {
    for (const kind of ["gone", "elsewhere", "failed"] as const)
      expect(phoneScreenAfter({ kind: "asking" }, { kind: "answer", answer: { kind } })).toEqual({
        kind: "offer",
        error: "failed",
      });
  });
});

describe("F-506: the approve sheet on this screen says only fixed words", () => {
  it("a refusal, a failed read or a failed removal names none of the gateway's words", () => {
    const words = (decision: SheetOutcome) => decisionWords(decision, "approve", true);
    expect(words({ kind: "refused", message: MARKER })).toBe(
      "The gateway refused. Nothing was approved.",
    );
    expect(words({ kind: "unread", message: MARKER })).toBe(
      "Clawtrate couldn't read the request again before approving it. Nothing was approved.",
    );
    expect(words({ kind: "not-sent", message: MARKER })).toBe(
      "Clawtrate couldn't send this. Nothing was approved.",
    );
    expect(words({ kind: "undo-failed", what: ["scopes"], message: MARKER })).not.toContain(MARKER);
    // Elsewhere the sheet still says the gateway's words.
    expect(decisionWords({ kind: "refused", message: MARKER })).toContain(MARKER);
  });
});

describe("F-506: a code an approval took off is still followed, so the device it let in is named", () => {
  const STAMP: PhoneStamp = { gatewayId: "g", target: 1, hello: 2 };
  const used = { used: true as const, deviceId: "dev-1", name: "Spare tablet", uncertain: false };
  const other: PhoneCode = { ...CODE, setupId: "setup-2", text: "another-made-up-code" };
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * The screen as the view runs it: the reducer, and the follower started for the code
   * `followedOf` names and stopped as soon as it names another or none. `reads` keeps the setup id
   * and the stamp of each read sent.
   */
  function run(start: PhoneScreen, answer: (setupId: string) => Promise<PhoneCodeRead>) {
    const reads: { setupId: string; stamp: PhoneStamp }[] = [];
    let screen = start;
    let following: string | null = null;
    let stop: (() => void) | null = null;
    const sync = () => {
      const followed = followedOf(screen);
      if ((followed?.setupId ?? null) === following) return;
      stop?.();
      stop = null;
      following = followed?.setupId ?? null;
      if (followed)
        stop = followPhoneCode(
          (setupId, stamp) => (reads.push({ setupId, stamp }), answer(setupId)),
          followed,
          STAMP,
          tell,
        );
    };
    const tell = (event: PhoneEvent) => {
      screen = phoneScreenAfter(screen, event);
      sync();
    };
    sync();
    return {
      reads,
      tell,
      get screen() {
        return screen;
      },
      /** What the view's Make a new code does: a new ask, then its answer. */
      make(code: PhoneCode) {
        screen = { kind: "asking" };
        sync();
        tell({ kind: "answer", answer: { kind: "made", code }, approvals: 9 });
      },
    };
  }
  const shown = (): PhoneScreen => ({ kind: "made", code: CODE, approvals: 4 });
  /** The two ways an approval takes the code off: anywhere (the gateway's event or a list read
   * that finds the device paired, both raise the client's count), or from this screen's sheet. */
  const takeOffs: [string, PhoneEvent][] = [
    ["an approval anywhere", { kind: "approvals", count: 5 }],
    ["an approval from this screen's sheet", { kind: "approved", setupId: CODE.setupId }],
  ];
  const holdsCode = (value: unknown) => {
    const text = JSON.stringify(value);
    return text.includes(CODE.text) || text.includes(CODE.qr) || text.includes('"code"');
  };

  for (const [how, takeOff] of takeOffs)
    it(`${how} first, then a read naming the device for this setup id: the used screen with Remove it`, async () => {
      vi.useFakeTimers({ now: CODE.expiresAtMs - 60_000 });
      let use = false;
      const view = run(shown(), async () => ({
        kind: "read",
        use: use ? used : { used: false },
      }));
      view.tell(takeOff);
      expect(view.screen.kind).toBe(
        takeOff.kind === "approved" ? "approved" : "approved-elsewhere",
      );
      expect(view.screen).toEqual({
        kind: view.screen.kind,
        watch: { setupId: CODE.setupId, expiresAtMs: CODE.expiresAtMs },
      });
      await vi.advanceTimersByTimeAsync(PHONE_CODE_POLL_MS);
      expect(view.screen.kind).not.toBe("used");
      use = true;
      await vi.advanceTimersByTimeAsync(PHONE_CODE_POLL_MS);
      expect(view.screen).toEqual({
        kind: "used",
        setupId: CODE.setupId,
        use: used,
        removal: "idle",
      });
      // The same pace, on the same connection, for this code only; nothing after the device is named.
      expect(view.reads).toEqual([
        { setupId: CODE.setupId, stamp: STAMP },
        { setupId: CODE.setupId, stamp: STAMP },
      ]);
      await vi.advanceTimersByTimeAsync(10 * PHONE_CODE_POLL_MS);
      expect(view.reads.length).toBe(2);
      const html = screen(view.screen);
      expect(html).toContain("This code let in Spare tablet (reported) without your approval.");
      expect(buttons(html)).toEqual(["Remove it", "Make a new code", "Close"]);
    });

  it("after an approval nothing in the screen's state holds the code or the QR's content, nor in what is drawn", () => {
    for (const [, takeOff] of takeOffs) {
      const after = phoneScreenAfter(shown(), takeOff);
      expect(Object.keys(after).sort()).toEqual(["kind", "watch"]);
      const watch = followedOf(after)!;
      expect(Object.keys(watch).sort()).toEqual(["expiresAtMs", "setupId"]);
      expect(holdsCode(after)).toBe(false);
      const failed = phoneScreenAfter(after, { kind: "unread", setupId: CODE.setupId });
      expect(holdsCode(failed)).toBe(false);
      const html = screen(after);
      expect(html.includes(CODE.text)).toBe(false);
      expect(html.includes("phone-qr")).toBe(false);
    }
    // The made screen did hold it, so the check can see it.
    expect(holdsCode(shown())).toBe(true);
  });

  it("an unrelated approval and no use named before the expiry: the screen stays, and the reads stop at the expiry", async () => {
    vi.useFakeTimers({ now: CODE.expiresAtMs - 5 * PHONE_CODE_POLL_MS + 1 });
    const view = run(shown(), async () => ({ kind: "read", use: { used: false } }));
    view.tell({ kind: "approvals", count: 5 });
    await vi.advanceTimersByTimeAsync(5 * PHONE_CODE_POLL_MS);
    expect(view.reads.length).toBe(4);
    expect(view.screen).toEqual({ kind: "approved-elsewhere" });
    await vi.advanceTimersByTimeAsync(30 * PHONE_CODE_POLL_MS);
    expect(view.reads.length).toBe(4);
    const html = screen(view.screen);
    expect(html).toContain(APPROVED_ELSEWHERE_LINE);
    expect(buttons(html)).toEqual(["Make a new code", "Close"]);
  });

  it("three failed reads in a row while following end the watch quietly; a good read starts the count again", async () => {
    vi.useFakeTimers({ now: CODE.expiresAtMs - 600_000 });
    const answers: PhoneCodeRead[] = [
      { kind: "failed" },
      { kind: "failed" },
      { kind: "read", use: { used: false } },
      { kind: "failed" },
      { kind: "gone" },
    ];
    const view = run(shown(), async () => {
      const next = answers.shift();
      if (next) return next;
      throw new Error("made up");
    });
    view.tell({ kind: "approvals", count: 5 });
    await vi.advanceTimersByTimeAsync(5 * PHONE_CODE_POLL_MS);
    expect(followedOf(view.screen)).toEqual({
      setupId: CODE.setupId,
      expiresAtMs: CODE.expiresAtMs,
      failures: 2,
    });
    await vi.advanceTimersByTimeAsync(PHONE_CODE_POLL_MS);
    expect(view.reads.length).toBe(6);
    expect(view.screen).toEqual({ kind: "approved-elsewhere" });
    await vi.advanceTimersByTimeAsync(30 * PHONE_CODE_POLL_MS);
    expect(view.reads.length).toBe(6);
    expect(screen(view.screen)).toContain(APPROVED_ELSEWHERE_LINE);
  });

  it("Make a new code ends the old watch, and a late answer for the old code does nothing to the new one", async () => {
    vi.useFakeTimers({ now: CODE.expiresAtMs - 600_000 });
    let late: ((read: PhoneCodeRead) => void) | null = null;
    const view = run(shown(), (setupId) =>
      setupId === CODE.setupId
        ? new Promise<PhoneCodeRead>((resolve) => (late = resolve))
        : Promise.resolve({ kind: "read", use: { used: false } }),
    );
    view.tell({ kind: "approvals", count: 5 });
    await vi.advanceTimersByTimeAsync(PHONE_CODE_POLL_MS);
    expect(view.reads.map((read) => read.setupId)).toEqual([CODE.setupId]);
    view.make(other);
    late!({ kind: "read", use: used });
    await vi.advanceTimersByTimeAsync(3 * PHONE_CODE_POLL_MS);
    expect(view.screen.kind === "made" && view.screen.code === other).toBe(true);
    expect(view.reads.map((read) => read.setupId)).toEqual([
      CODE.setupId,
      other.setupId,
      other.setupId,
      other.setupId,
    ]);
    // And by the reducer alone: an answer about the old code changes nothing.
    const newer: PhoneScreen = { kind: "made", code: other };
    for (const event of [
      { kind: "use", setupId: CODE.setupId, use: used },
      { kind: "unread", setupId: CODE.setupId },
      { kind: "expired", setupId: CODE.setupId },
    ] as const)
      expect(phoneScreenAfter(newer, event)).toBe(newer);
  });

  it("a connection that ends or is replaced ends the watch, and nothing more is sent", async () => {
    vi.useFakeTimers({ now: CODE.expiresAtMs - 600_000 });
    const ending = run(shown(), async () => ({ kind: "ended" }));
    ending.tell({ kind: "approvals", count: 5 });
    await vi.advanceTimersByTimeAsync(10 * PHONE_CODE_POLL_MS);
    expect(ending.reads.length).toBe(1);
    expect(ending.screen).toEqual({ kind: "approved-elsewhere" });
    // Replaced: the view sees the connection is no longer the live one and says so.
    const replaced = run(shown(), async () => ({ kind: "read", use: { used: false } }));
    replaced.tell({ kind: "approved", setupId: CODE.setupId });
    await vi.advanceTimersByTimeAsync(PHONE_CODE_POLL_MS);
    replaced.tell({ kind: "gone" });
    await vi.advanceTimersByTimeAsync(10 * PHONE_CODE_POLL_MS);
    expect(replaced.reads.length).toBe(1);
    expect(replaced.screen).toEqual({ kind: "approved" });
    expect(screen(replaced.screen)).toContain(APPROVED_LINE);
  });
});
