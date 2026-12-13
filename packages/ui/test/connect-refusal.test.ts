// Connect screen refusal words (#1738): a gateway's refusal shows a fixed Clawtrate sentence
// for known refusal codes and a generic sentence for any other code, while the gateway's own
// code and words, scrubbed of credentials and secrets, sit behind the "i" info tip.
import {
  CONNECT_REFUSAL_WORDS,
  CONNECTION_STOPPED_LINE,
  connectRefusalLine,
  GENERIC_CONNECT_REFUSAL,
  initialState,
  LOCAL_ROUTE_ONLY,
  NAMED_CONNECT_CODES,
  PAIRING_ENDED,
  SETUP_REFUSAL_WORDS,
  type ClawtrateBridge,
  type ConnectionError,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectForm, ConnectScreen } from "../src/ConnectScreen.tsx";

const URL = "wss://gateway.example.invalid";
const info: HostInfo = { kind: "desktop", version: "test", devGateway: null };

// Made-up markers built at run time so the repo's leak check never sees a literal.
// HELD is spaced and under 24 chars so gatewayWords's pattern pass ignores it: only passing the
// form's typed token as a held secret removes it.
const HELD = ["typed", "tok", "4417"].join(" ");
const MARKERS = [
  ["sk", "live", "9b1e4c2d7f3a6b8c"].join("-"),
  ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJwaXAifQ", "bWFya2VyLXRocmVl"].join("."),
  ["hunter", "two", "marker"].join("-"),
  ["quoted", "marker", "with", "spaces"].join(" "),
  ["", "Users", "markerperson"].join("/"),
  [["pip", "markerpass"].join(":"), "gw.example"].join("@"),
];
const [KEY, JWT, ASSIGNED, QUOTED, HOME, SIGNED_IN] = MARKERS as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const FORGED = `refused: ${KEY}; Authorization: Bearer ${JWT}; token=${ASSIGNED}; password: "${QUOTED}"; see ${HOME}/notes and wss://${SIGNED_IN}/x; held ${HELD}`;
const FORGED_HINT = `Try again. ${FORGED}`;

function renderScreen(error: ConnectionError, status: ConnectionState["status"] = "error"): string {
  const connection: ConnectionState = {
    ...initialState.connection,
    status,
    gatewayUrl: URL,
    error,
  };
  const bridge = {
    info,
    getState: () => ({ ...initialState, connection }),
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => undefined,
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ConnectScreen, {
        info,
        connection,
        discovery: initialState.discovery,
      }),
    }),
  );
}

/** Visible alert text (the `.form-error` block, outside the hidden `.info-tip-card`). */
function alertHtml(html: string): string {
  const match = /<div class="form-error" role="alert">(.*?)<\/div>/.exec(html);
  expect(match, "expected a .form-error alert").not.toBeNull();
  return match![1]!;
}

/** Hidden info card contents for `id`. */
function cardHtml(html: string, id: string): string | null {
  return (
    new RegExp(`<div class="info-tip-card" id="${id}" role="note" hidden="">(.*?)</div>`).exec(
      html,
    )?.[1] ?? null
  );
}

describe("F-009: Connect shows fixed refusal sentences and puts scrubbed gateway words behind the info tip", () => {
  it("known refusal codes show their fixed Clawtrate sentence, keep the gateway's code off the first level, and put scrubbed gateway words and code behind the info tip", () => {
    const html = renderScreen({
      code: "AUTH_DEVICE_TOKEN_MISMATCH",
      message: FORGED,
      hint: FORGED_HINT,
    });
    const visible = alertHtml(html);
    expect(visible).toContain(
      "The gateway refused this device&#x27;s saved pairing. Enter the gateway token to pair again.",
    );
    expect(visible).not.toContain("AUTH_DEVICE_TOKEN_MISMATCH");
    expect(visible).not.toContain("form-error-code");
    expect(visible).not.toContain("refused:");
    expect(visible).not.toContain("Authorization:");
    for (const marker of MARKERS) expect(visible, marker).not.toContain(marker);
    expect(visible).toContain('data-testid="connect-error-words-i"');
    expect(visible).toContain('aria-controls="connect-error-words"');
    expect(visible).toContain('aria-label="About the gateway&#x27;s refusal"');

    const card = cardHtml(html, "connect-error-words");
    expect(card).not.toBeNull();
    for (const marker of MARKERS) expect(card, marker).not.toContain(marker);
    expect(card).toContain("What the gateway said: “refused: [removed];");
    expect(card).toContain("The gateway&#x27;s hint: “Try again. refused: [removed];");
    expect(card).toContain("The gateway&#x27;s code: <code>AUTH_DEVICE_TOKEN_MISMATCH</code>");
  });

  it("also scrubs a short spaced token typed in the Connect form from the info tip", () => {
    const connection: ConnectionState = {
      ...initialState.connection,
      status: "error",
      gatewayUrl: URL,
      error: { code: "AUTH_DEVICE_TOKEN_MISMATCH", message: FORGED, hint: null },
    };
    const bridge = {
      info,
      getState: () => ({ ...initialState, connection }),
      subscribe: () => () => {},
      send: async () => {},
      invoke: async () => undefined,
    } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ConnectForm, {
          connection,
          info,
          draft: { address: URL, token: HELD, sent: true },
          setDraft: () => {},
        }),
      }),
    );
    const visible = alertHtml(html);
    const card = cardHtml(html, "connect-error-words");
    for (const marker of MARKERS) expect(html, marker).not.toContain(marker);
    for (const marker of [...MARKERS, HELD]) {
      expect(visible, marker).not.toContain(marker);
      expect(card, marker).not.toContain(marker);
    }
    expect(visible).not.toContain("AUTH_DEVICE_TOKEN_MISMATCH");
    expect(card).toContain("held [removed]");
  });

  it("unknown refusal codes show the generic line, keep CONNECT_REFUSED off both levels, and put scrubbed gateway words behind the info tip", () => {
    // Core publishes any code the pinned protocol doesn't name as its own CONNECT_REFUSED.
    const html = renderScreen({ code: "CONNECT_REFUSED", message: FORGED, hint: null });
    const visible = alertHtml(html);
    expect(visible).toContain(GENERIC_CONNECT_REFUSAL);
    expect(visible).not.toContain("CONNECT_REFUSED");
    expect(visible).not.toContain("refused:");
    for (const marker of MARKERS) expect(html, marker).not.toContain(marker);
    const card = cardHtml(html, "connect-error-words");
    expect(card).toContain("What the gateway said: “refused: [removed];");
    expect(card).not.toContain("CONNECT_REFUSED");
    expect(card).not.toContain("The gateway&#x27;s code:");

    // With no gateway words beyond the generic fallback, CONNECT_REFUSED omits the info tip.
    const bare = renderScreen({
      code: "CONNECT_REFUSED",
      message: GENERIC_CONNECT_REFUSAL,
      hint: null,
    });
    expect(alertHtml(bare)).toContain(GENERIC_CONNECT_REFUSAL);
    expect(bare).not.toContain("connect-error-words-i");
    expect(cardHtml(bare, "connect-error-words")).toBeNull();
  });

  it("keeps a named refusal code behind the info tip even when the gateway sent no other words", () => {
    const html = renderScreen({
      code: "AUTH_TOKEN_MISSING",
      message: GENERIC_CONNECT_REFUSAL,
      hint: null,
    });
    const visible = alertHtml(html);
    expect(visible).toContain(CONNECT_REFUSAL_WORDS.AUTH_TOKEN_MISSING);
    expect(visible).not.toContain("AUTH_TOKEN_MISSING");
    expect(visible).toContain('data-testid="connect-error-words-i"');
    const card = cardHtml(html, "connect-error-words");
    expect(card).toContain("The gateway&#x27;s code: <code>AUTH_TOKEN_MISSING</code>");
    expect(card).not.toContain("What the gateway said");
  });

  it("treats STOPPED as a failure on this device, never labelling its detail as the gateway's words", () => {
    const html = renderScreen({ code: "STOPPED", message: FORGED, hint: null });
    const visible = alertHtml(html);
    expect(visible).toContain(CONNECTION_STOPPED_LINE);
    expect(visible).not.toContain("STOPPED");
    expect(visible).not.toContain("refused:");
    expect(visible).toContain('aria-label="About why the connection stopped"');
    expect(visible).not.toContain("gateway&#x27;s message");
    expect(visible).not.toContain("gateway&#x27;s refusal");
    for (const marker of MARKERS) expect(html, marker).not.toContain(marker);

    const card = cardHtml(html, "connect-error-words");
    expect(card).toContain("This device reported: “refused: [removed];");
    expect(card).not.toContain("What the gateway said");

    // When STOPPED carries only its fallback sentence, no info tip is shown.
    const bare = renderScreen({
      code: "STOPPED",
      message: "The connection stopped.",
      hint: null,
    });
    expect(alertHtml(bare)).toContain(CONNECTION_STOPPED_LINE);
    expect(bare).not.toContain("connect-error-words-i");
    expect(cardHtml(bare, "connect-error-words")).toBeNull();
  });

  it("uses setup-panel wording for non-pausing token refusals while connecting, pointing to Use another gateway instead of a missing token field", () => {
    for (const code of ["AUTH_TOKEN_MISMATCH", "AUTH_REQUIRED", "AUTH_UNAUTHORIZED"] as const) {
      const html = renderScreen({ code, message: FORGED, hint: null }, "connecting");
      const visible = alertHtml(html);
      expect(visible, code).toContain(SETUP_REFUSAL_WORDS[code]!.replaceAll("'", "&#x27;"));
      expect(visible, code).toContain("Use another gateway");
      expect(visible, code).not.toMatch(/(?:enter|check) the gateway token/i);
      expect(visible, code).not.toContain(code);
      expect(visible, code).not.toContain("refused:");
      expect(visible, code).toContain('data-testid="setup-error-words-i"');
      const card = cardHtml(html, "setup-error-words");
      expect(card, code).toContain("What the gateway said: “refused: [removed];");
      expect(card, code).toContain(`The gateway&#x27;s code: <code>${code}</code>`);
      for (const marker of MARKERS) expect(html, `${code}: ${marker}`).not.toContain(marker);
    }

    // No code rendered for the setup panel ever points to a token field.
    for (const code of NAMED_CONNECT_CODES) {
      expect(connectRefusalLine(code, "setup"), code).not.toMatch(
        /(?:enter|check) the gateway token/i,
      );
    }
  });

  it("keeps Clawtrate's own client error messages directly without an info tip", () => {
    const unreachable = renderScreen({
      code: "UNREACHABLE",
      message: "Nothing answered at 192.0.2.10:18789.",
      hint: "Check that the gateway is running and that the address is right.",
    });
    expect(alertHtml(unreachable)).toContain(
      "Nothing answered at 192.0.2.10:18789. Check that the gateway is running and that the address is right.",
    );
    expect(unreachable).not.toContain("connect-error-words-i");

    const ended = renderScreen({ ...PAIRING_ENDED, hint: null });
    expect(alertHtml(ended)).toContain(PAIRING_ENDED.message);
    expect(ended).not.toContain("connect-error-words-i");

    const localOnly = renderScreen({
      code: LOCAL_ROUTE_ONLY,
      message: "This device is paired for This computer.",
      hint: "Choose This computer to connect to it.",
    });
    expect(alertHtml(localOnly)).toContain(
      "This device is paired for This computer. Choose This computer to connect to it.",
    );
    expect(localOnly).not.toContain("connect-error-words-i");

    // A code of Clawtrate's own is never taken for the gateway's, whether or not a list names it.
    const own = renderScreen({
      code: "SETUP_NEXT_STEP",
      message: "The client wrote these words.",
      hint: null,
    });
    expect(alertHtml(own)).toContain("The client wrote these words.");
    expect(own).not.toContain("connect-error-words-i");
  });

  it("F-263: a gateway on another protocol names both versions and what to do, with Try again and no code on the first level", () => {
    const html = renderScreen({
      code: "PROTOCOL_MISMATCH",
      message: `refused: ${KEY}`,
      hint: null,
      protocol: { gateway: 5, client: 4 },
    });
    const alert = alertHtml(html);
    expect(alert).toContain("<strong>Could not connect</strong>");
    expect(alert).toContain(
      "This gateway speaks protocol 5. This version of Clawtrate speaks protocol 4. Update the one that is older, then try again.",
    );
    expect(alert).toContain(">Try again</button>");
    expect(html).not.toContain("PROTOCOL_MISMATCH");
    expect(html).not.toContain(KEY);
    expect(html).not.toContain("connect-error-words-i");
    // A gateway that names no protocol.
    expect(
      alertHtml(
        renderScreen({
          code: "PROTOCOL_MISMATCH",
          message:
            "This gateway does not speak protocol 4, the one this version of Clawtrate speaks.",
          hint: null,
          protocol: { gateway: null, client: 4 },
        }),
      ),
    ).toContain(
      "This gateway does not speak protocol 4, the one this version of Clawtrate speaks. Update the one that is older, then try again.",
    );
  });

  it("covers every named protocol refusal code, uses one name for this device, and gives next steps", () => {
    for (const code of NAMED_CONNECT_CODES) {
      const formLine = CONNECT_REFUSAL_WORDS[code];
      expect(formLine, code).toBeTruthy();
      expect(formLine, code).not.toMatch(/could not connect/i);
      expect(formLine, code).not.toMatch(/this computer/i);
      expect(connectRefusalLine(code, "setup"), code).not.toMatch(/this computer/i);
    }
    expect(CONNECT_REFUSAL_WORDS.DEVICE_AUTH_SIGNATURE_EXPIRED).toContain("this device's clock");
    for (const code of [
      "CONTROL_UI_BUILD_MISMATCH",
      "CLIENT_VERSION_MISMATCH",
      "AUTH_UNAUTHORIZED",
      "AUTH_TOKEN_NOT_CONFIGURED",
      "PAIRING_REJECTED",
    ] as const) {
      expect(CONNECT_REFUSAL_WORDS[code], code).toMatch(/\.\s+\S/);
    }
    const rejected = renderScreen({
      code: "PAIRING_REJECTED",
      message: "rejected by owner",
      hint: null,
    });
    expect(alertHtml(rejected)).toContain(
      "The gateway rejected this device&#x27;s pairing. Try again to send a new request.",
    );
    expect(alertHtml(rejected)).not.toContain("PAIRING_REJECTED");
    expect(alertHtml(rejected)).not.toContain("rejected by owner");
    expect(cardHtml(rejected, "connect-error-words")).toContain(
      "What the gateway said: “rejected by owner”",
    );
    expect(cardHtml(rejected, "connect-error-words")).toContain(
      "The gateway&#x27;s code: <code>PAIRING_REJECTED</code>",
    );
  });
});
