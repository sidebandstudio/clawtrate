// F-508: a pasted setup code on the desktop (docs/design/setup.md §13): "Have a setup code?" on
// the first screen, its only change, and nothing on Another computer; the field, the line for what
// the host found, and how a connect ended, each a fixed sentence. While the gateway's owner
// approves, the pairing screen shows; nothing here ever says a device was approved.
import {
  initialSetupState,
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type SetupCodeFailure,
  type SetupCodeUse,
  type SetupState,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import {
  CodeProgress,
  connectFor,
  failureLine,
  FULL_ACCESS_LINE,
  NOT_CONNECTED_LINE,
  PasteCode,
  readLine,
  retryCode,
  shownReading,
  UNREAD_LINE,
} from "../src/setup/CodeScreens.tsx";
import { SetupFlow, type SetupView } from "../src/setup/Setup.tsx";

const info: HostInfo = {
  kind: "desktop",
  version: "test",
  devGateway: null,
  setup: { look: true, pair: true, platform: "darwin", code: true },
};

const clean = (html: string) =>
  html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

function flow(
  view: SetupView,
  setup: SetupState = initialSetupState,
  host: HostInfo = info,
  connection: ConnectionState = initialState.connection,
) {
  return clean(
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: { info: host } as ClawtrateBridge,
        children: createElement(SetupFlow, {
          view,
          onView: () => {},
          setup,
          connection,
          info: host,
        }),
      }),
    ),
  );
}

const withCode = (code: SetupCodeUse): SetupState => ({ ...initialSetupState, code });

describe("F-508: where a setup code is offered", () => {
  it("the first screen offers Have a setup code? beside Advanced, on a host that takes codes", () => {
    const html = flow("first");
    expect(html).toContain("Have a setup code?");
    expect(html.indexOf("Have a setup code?")).toBeLessThan(html.indexOf(">Advanced<"));
    expect(
      flow("first", initialSetupState, { ...info, setup: { ...info.setup!, code: false } }),
    ).not.toContain("Have a setup code?");
  });

  it("the link is the first screen's only change, and Another computer doesn't change at all", () => {
    const without = { ...info, setup: { ...info.setup!, code: false } };
    const link = /<button[^>]*>Have a setup code\?<\/button>/;
    const first = flow("first");
    expect(link.test(first)).toBe(true);
    expect(first.replace(link, "")).toBe(flow("first", initialSetupState, without));
    expect(flow("another")).toBe(flow("another", initialSetupState, without));
    expect(flow("another")).not.toContain("setup code");
  });
});

describe("F-508: the field", () => {
  it("has its title, its label and placeholder, and Connect waits for a code the host can use", () => {
    const html = flow("code");
    expect(html).toContain("Use a setup code");
    expect(html).toContain('<label for="setup-code">Setup code</label>');
    expect(html).toContain('placeholder="Paste a setup code"');
    expect(html).toContain('rows="3"');
    expect(html).toMatch(/<button type="submit"[^>]*aria-disabled="true"[^>]*>Connect<\/button>/);
    expect(
      clean(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: { info } as ClawtrateBridge,
            children: createElement(PasteCode, { onBack: () => {}, text: "", setText: () => {} }),
          }),
        ),
      ),
    ).not.toContain("encrypted connection");
  });

  it("says what the host found, in the design's words", () => {
    expect(
      readLine({
        kind: "ready",
        host: "gateway.example",
        expiresAtMs: Date.UTC(2026, 0, 1),
        readId: "read-1",
      }),
    ).toMatch(/^Connects to gateway\.example, over an encrypted connection\. Expires at .+\.$/);
    const unsafe =
      "That address can't be used safely. Clawtrate needs an encrypted address that isn't this computer's own.";
    expect(readLine({ kind: "cleartext" })).toBe(unsafe);
    expect(readLine({ kind: "unsafe-address" })).toBe(unsafe);
    expect(readLine({ kind: "expired" })).toBe(
      "This code has expired. Make a new one on the gateway's computer.",
    );
    expect(readLine({ kind: "invalid" })).toBe("That isn't a setup code Clawtrate can use.");
    expect(FULL_ACCESS_LINE).toBe(
      "This code gives full access, which Clawtrate doesn't take. Ask for a limited code.",
    );
    expect(readLine({ kind: "full-access" })).toBe(FULL_ACCESS_LINE);
    // A port other than 443 is named, as it is dialled.
    expect(
      readLine({
        kind: "ready",
        host: "gateway.example:8443",
        expiresAtMs: Date.UTC(2026, 0, 1),
        readId: "read-1",
      }),
    ).toMatch(/^Connects to gateway\.example:8443, over an encrypted connection\./);
  });

  it("the line and Connect are for exactly the text the read was made from; editing takes both away at once", () => {
    const ready = {
      kind: "ready" as const,
      host: "gateway.example",
      expiresAtMs: Date.UTC(2026, 0, 1),
      readId: "read-a",
    };
    const reading = { text: "code-a", answer: ready };
    expect(shownReading("code-a", reading)).toBe(ready);
    expect(shownReading("  code-a\n", reading)).toBe(ready);
    expect(connectFor(shownReading("code-a", reading))).toEqual({
      type: "setupConnectCode",
      readId: "read-a",
    });
    // Code B pasted, its read not yet answered: no line, and no Connect.
    expect(shownReading("code-b", reading)).toBeNull();
    expect(connectFor(shownReading("code-b", reading))).toBeNull();
    expect(shownReading("", reading)).toBeNull();
    expect(connectFor({ kind: "invalid" })).toBeNull();
  });

  it("a read or a Connect the host didn't do is one fixed sentence, never anyone's words", () => {
    expect(UNREAD_LINE).toBe("Clawtrate couldn't read this code.");
    for (const kind of ["elsewhere", "gone", "failed"] as const)
      expect(readLine({ kind })).toBe(UNREAD_LINE);
    expect(NOT_CONNECTED_LINE).toBe(failureLine("failed", "gateway.example"));
  });
});

describe("F-508: a connect with the code", () => {
  it("while it goes, names where it goes", () => {
    const html = flow(
      "code",
      withCode({ phase: "connecting", host: "gateway.example", failure: null }),
    );
    expect(html).toContain("Connecting to gateway.example");
    expect(html).toContain("Sending the code to the gateway.");
  });

  it("each way it ends without a pairing has one sentence, and never says approved", () => {
    const lines = {
      "code-refused": "This code didn't work. Ask for a fresh one.",
      "used-here": "This code was already used here. Ask for a fresh one.",
      "other-address": "You already tried this code at another address. Ask for a fresh one.",
      expired: "This code has expired. Make a new one on the gateway's computer.",
      unreachable: "Nothing answered at gateway.example. You can try this code again.",
      "pairing-ended": "This request is no longer pending.",
      "too-old": "This OpenClaw is too old for Clawtrate.",
      failed: "Clawtrate couldn't connect with this code.",
    } as const;
    for (const [failure, line] of Object.entries(lines)) {
      expect(failureLine(failure as keyof typeof lines, "gateway.example")).toBe(line);
      const html = flow(
        "code",
        withCode({
          phase: "failed",
          host: "gateway.example",
          failure: failure as keyof typeof lines,
        }),
      );
      expect(html).toContain(line);
      expect(html).toContain("Use another code");
      expect(html.toLowerCase()).not.toContain("approved");
    }
  });

  it("only a failure the gateway refused nothing in offers Try again with the same code", () => {
    const progress = (failure: SetupCodeFailure) =>
      clean(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: { info } as ClawtrateBridge,
            children: createElement(CodeProgress, {
              code: { phase: "failed", host: "gateway.example", failure },
              text: "made-up-code",
              onBack: () => {},
              onAnother: () => {},
            }),
          }),
        ),
      );
    const unreachable = progress("unreachable");
    expect(unreachable).toMatch(/data-variant="primary"[^>]*>Try again<\/button>/);
    // The other way out stays, grey beside it: one filled button on the screen.
    expect(unreachable).toMatch(
      /<button type="button" class="button" data-size="lg">Use another code/,
    );
    for (const failure of ["code-refused", "used-here", "other-address", "expired"] as const) {
      const html = progress(failure);
      expect(html).not.toContain("Try again");
      expect(html).toMatch(/data-variant="primary"[^>]*>Use another code<\/button>/);
    }
  });

  it("two quick presses of Try again send one connect and cancel no attempt", async () => {
    const sent: string[] = [];
    let reads: ((read: { kind: "ready"; readId: string }) => void)[] = [];
    const answerRead = (read: { kind: "ready"; readId: string }) => {
      for (const resolve of reads) resolve(read);
      reads = [];
    };
    let connects = 0;
    const bridge = {
      info,
      invoke: (command: { type: string }) => {
        sent.push(command.type);
        if (command.type === "setupReadCode") return new Promise((resolve) => reads.push(resolve));
        // A later connect finds the first press's attempt holding the code.
        if (command.type === "setupConnectCode")
          return Promise.resolve({ kind: connects++ === 0 ? "connected" : "busy" });
        return Promise.resolve(undefined);
      },
    } as unknown as ClawtrateBridge;
    const running = { current: false };
    const first = retryCode(bridge, "made-up-code", running);
    const second = retryCode(bridge, "made-up-code", running);
    answerRead({ kind: "ready", readId: "read-1" });
    await Promise.all([first, second]);
    expect(sent).toEqual(["setupReadCode", "setupConnectCode"]);
    // A press after the first has finished is a retry of its own again.
    const third = retryCode(bridge, "made-up-code", running);
    answerRead({ kind: "ready", readId: "read-2" });
    await third;
    expect(sent.slice(2)).toEqual(["setupReadCode", "setupConnectCode"]);
  });

  it("a pairing that waits shows the pairing screen, not the setup flow", () => {
    const pairing: ConnectionState = {
      ...initialState.connection,
      status: "pairing",
      gatewayUrl: "wss://gateway.example",
      deviceId: "d".repeat(64),
      pairing: {
        requestId: "request-example",
        deviceId: "d".repeat(64),
        message: "pairing required",
        code: "K7QF-2MXA",
        approveCommand: "openclaw devices approve request-example",
        approveNote: null,
        requestedScopes: ["operator.read"],
      },
    };
    const html = clean(
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge: { info } as ClawtrateBridge,
          children: createElement(ConnectScreen, {
            info,
            setup: withCode({ phase: "waiting", host: "gateway.example", failure: null }),
            connection: pairing,
            discovery: initialState.discovery,
          }),
        }),
      ),
    );
    expect(html).toContain("Approve this device");
    expect(html).not.toContain("Use a setup code");
  });
});
